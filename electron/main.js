// Electron main process: starts the Python backend, then opens the chat window.
const { app, BrowserWindow, ipcMain, shell, Menu } = require("electron");
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const net = require("net");
const path = require("path");

const isWin = process.platform === "win32";
const backendDir = app.isPackaged
  ? path.join(process.resourcesPath, "backend")
  : path.join(__dirname, "..", "backend");

let win = null;
let backend = null;
let backendLog = "";
const token = crypto.randomBytes(24).toString("hex");
let backendReady; // Promise<{url, token}>

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

function findPython() {
  if (process.env.NOVA_PYTHON) return process.env.NOVA_PYTHON;
  const venv = isWin
    ? path.join(backendDir, ".venv", "Scripts", "python.exe")
    : path.join(backendDir, ".venv", "bin", "python");
  if (fs.existsSync(venv)) return venv;
  return isWin ? "python" : "python3";
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function ping(url) {
  return new Promise((resolve) => {
    const req = http.get(url + "/api/health", (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.setTimeout(1000, () => { req.destroy(); resolve(false); });
  });
}

async function startBackend() {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const python = findPython();

  backend = spawn(python, ["server.py", "--port", String(port)], {
    cwd: backendDir,
    env: {
      ...process.env,
      NOVA_TOKEN: token,
      NOVA_DATA_DIR: path.join(app.getPath("userData"), "data"),
      PYTHONUNBUFFERED: "1",
      PYTHONIOENCODING: "utf-8",
    },
    windowsHide: true,
  });

  let exited = null;
  const keep = (chunk) => { backendLog = (backendLog + chunk.toString()).slice(-6000); };
  backend.stdout.on("data", keep);
  backend.stderr.on("data", keep);
  backend.on("error", (err) => { exited = `Could not start Python (${python}): ${err.message}`; });
  backend.on("exit", (code) => { exited = exited || `Python backend exited with code ${code}.`; backend = null; });

  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    if (exited) throw new Error(exited + "\n\n" + backendLog);
    if (await ping(url)) return { url, token };
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("The Python backend did not start within 45 seconds.\n\n" + backendLog);
}

function stopBackend() {
  if (backend) {
    backend.kill();
    backend = null;
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 940,
    minHeight: 560,
    frame: false,
    backgroundColor: "#313338",
    title: "Nova Chat",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
  if (process.argv.includes("--dev")) win.webContents.openDevTools({ mode: "detach" });

  // Links in chat replies open in the system browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith("file://")) {
      e.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    }
  });

  const sendMax = () => win && win.webContents.send("win:maximized", win.isMaximized());
  win.on("maximize", sendMax);
  win.on("unmaximize", sendMax);
  win.on("closed", () => { win = null; });
}

ipcMain.handle("backend:info", async () => backendReady);
ipcMain.handle("backend:restart", async () => {
  stopBackend();
  backendLog = "";
  backendReady = startBackend();
  return backendReady;
});
ipcMain.on("win:minimize", () => win && win.minimize());
ipcMain.on("win:maximize", () => win && (win.isMaximized() ? win.unmaximize() : win.maximize()));
ipcMain.on("win:close", () => win && win.close());
ipcMain.handle("win:isMaximized", () => !!win && win.isMaximized());
ipcMain.on("open:external", (_e, url) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); });

app.on("second-instance", () => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  backendReady = startBackend();
  backendReady.catch(() => {}); // the renderer shows the error
  createWindow();
});

app.on("window-all-closed", () => {
  stopBackend();
  app.quit();
});
app.on("before-quit", stopBackend);
