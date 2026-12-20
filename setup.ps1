# One-time setup for Nova Chat (Windows PowerShell).
# Usage:  powershell -ExecutionPolicy Bypass -File setup.ps1
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

Write-Host "1/3  Creating Python virtual environment in backend\.venv ..."
if (-not (Test-Path "backend\.venv\Scripts\python.exe")) {
    python -m venv backend\.venv
}

Write-Host "2/3  Installing Python packages ..."
& backend\.venv\Scripts\python.exe -m pip install --upgrade pip --quiet
& backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt --quiet

Write-Host "3/3  Installing Electron and UI libraries ..."
npm install --no-fund --no-audit
# npm may skip Electron's download script; run it explicitly so the Electron binary is present.
if (-not (Test-Path "node_modules\electron\dist\electron.exe")) {
    node node_modules\electron\install.js
}
# Fallback: if extraction failed, unzip the downloaded Electron archive from the cache ourselves.
if (-not (Test-Path "node_modules\electron\dist\electron.exe")) {
    $ver = (Get-Content node_modules\electron\package.json | ConvertFrom-Json).version
    $zip = Get-ChildItem "$env:LOCALAPPDATA\electron\Cache" -Recurse -File -Filter "electron-v$ver-win32-*.zip" | Select-Object -First 1
    if ($zip) {
        Remove-Item -Recurse -Force node_modules\electron\dist -ErrorAction SilentlyContinue
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [IO.Compression.ZipFile]::ExtractToDirectory($zip.FullName, (Resolve-Path node_modules\electron).Path + "\dist")
        [IO.File]::WriteAllText((Resolve-Path node_modules\electron).Path + "\path.txt", "electron.exe")
    } else {
        Write-Warning "Electron was not downloaded. Run: node node_modules\electron\install.js"
    }
}

if (-not (Test-Path "backend\.env")) {
    Copy-Item "backend\.env.example" "backend\.env"
}

Write-Host ""
Write-Host "Done. Next:"
Write-Host "  - Sign in:   ant auth login      (or put ANTHROPIC_API_KEY=... in backend\.env)"
Write-Host "  - Start app: npm start           (or double-click start.bat)"
