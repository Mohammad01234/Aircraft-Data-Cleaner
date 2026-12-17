@echo off
rem Starts Aircraft Data Cleaner and opens it in the browser.
rem Keep this window open while you use the app; close it to stop the app.
setlocal
cd /d "%~dp0"
set PORT=5000
set NODE_ENV=production
set "STATIC_DIR=%~dp0web"

set "NODE=%~dp0node\node.exe"
if not exist "%NODE%" set "NODE=node"

start "" /b powershell -NoProfile -Command "Start-Sleep -Seconds 3; Start-Process 'http://localhost:%PORT%/'"
echo Aircraft Data Cleaner is running at http://localhost:%PORT%/
echo Close this window to stop it.
"%NODE%" "%~dp0server\index.mjs"
pause
