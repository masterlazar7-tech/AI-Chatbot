# Nova Chat

A ChatGPT-style AI chatbot as a Windows desktop app.

- **Backend:** Python (FastAPI) calling Claude through the official `anthropic` SDK, with streamed replies.
- **Desktop UI:** Electron, laid out like a modern chat app: server rail, a channel list of your conversations, grouped messages and a user panel.

## Features

- Replies stream in token by token, with Markdown, tables and syntax-highlighted code blocks (each with a copy button)
- A collapsible "Thought process" summary above replies (can be turned off)
- Conversations are saved locally in SQLite, auto-named from your first message, and can be renamed, deleted and searched
- Edit and resend your messages, regenerate the last reply, stop a reply mid-way, retry after errors
- Settings: model (Claude Opus 5.5 / Sonnet 5.5 / Haiku 5.5), effort level, personality (system prompt), display name, avatar colour, dark / midnight / light themes, font size, compact mode
- Keyboard: `Enter` send, `Shift+Enter` new line, `Ctrl+N` new chat, `Ctrl+,` settings, `Esc` stop / close

## Requirements

- Windows 10/11
- Python 3.10+
- Node.js 18+
- A Claude API account (Claude Console)

## Setup (one time)

```powershell
cd nova-chat
powershell -ExecutionPolicy Bypass -File setup.ps1
```

This creates `backend\.venv`, installs the Python packages, and installs Electron and the UI libraries.

Then sign in to the Claude API, using either option:

1. **Browser sign-in (recommended):** run `ant auth login` in a terminal (requires the `ant` CLI).
2. **API key:** open `backend\.env` and set `ANTHROPIC_API_KEY=...`. Get a key from https://platform.claude.com/settings/keys.

## Run

```powershell
npm start
```

or double-click `start.bat`. The app starts the Python backend itself on a random local port and stops it when you close the window.

`npm run dev` does the same and also opens DevTools.

## Build an installer (optional)

```powershell
npm run dist
```

This creates an installer in `dist\`. The installed app still needs Python and the backend packages on the PC. Point it at a specific Python with the `NOVA_PYTHON` environment variable if needed.

## Project layout

```
nova-chat/
├─ backend/
│  ├─ server.py          FastAPI app: conversations API + streaming /chat endpoint (Claude SDK)
│  ├─ db.py              SQLite storage (conversations, messages)
│  ├─ requirements.txt
│  └─ .env.example       copy to .env for an API key
├─ electron/
│  ├─ main.js            starts the backend, creates the frameless window
│  └─ preload.js         safe bridge (window controls, backend URL + token)
├─ renderer/
│  ├─ index.html         UI layout
│  ├─ styles.css         theme and layout
│  └─ renderer.js        chat logic, streaming, Markdown, settings
├─ setup.ps1, start.bat
└─ package.json
```

## How it works

1. Electron picks a free port and a random token, then runs `python backend/server.py --port <port>`.
2. The UI calls the backend over `http://127.0.0.1:<port>`. Every request carries the token, so other programs cannot use the server.
3. `POST /api/conversations/{id}/chat` saves your message and calls `client.beta.messages.stream(...)` with the full history. It streams the thinking summary and the text back as Server-Sent Events.
4. Assistant replies are stored with their exact content blocks, so later turns send the history back unchanged. Prompt caching (`cache_control`) keeps long chats cheaper.
5. On Opus and Sonnet, server-side refusal fallbacks are on (`fallbacks="default"`). If a safety check declines a reply, the API retries on a suitable fallback model within the same request. To turn this off, set `"fallbacks": False` for the model in `MODELS` in `server.py`.

Chats are stored in `%APPDATA%\nova-chat\data\chat.db`.

## Troubleshooting

| Problem | Fix |
|---|---|
| "Could not start the Python backend" | Run `setup.ps1` again; check that `python --version` works |
| "Not signed in to the Claude API" | `ant auth login`, or set `ANTHROPIC_API_KEY` in `backend\.env`, then use **Settings → AI Model → Restart backend** |
| Electron window doesn't open after `npm install` | Run `node node_modules\electron\install.js` (or re-run `setup.ps1`) |
