@echo off
rem Builds a portable copy of Aircraft Data Cleaner into .\portable
rem and zips it as .\portable\Aircraft-Data-Cleaner.zip (copy that zip to any Windows PC).
setlocal
cd /d "%~dp0"

where node >nul 2>nul || (echo ERROR: Node.js not found. Install it from https://nodejs.org & goto :fail)
where pnpm >nul 2>nul || (echo ERROR: pnpm not found. Run:  npm install -g pnpm & goto :fail)

if not exist node_modules (
  echo [1/4] Installing dependencies...
  call pnpm install || goto :fail
) else (
  echo [1/4] Dependencies already installed.
)

echo [2/4] Building the web interface...
set PORT=5000
set BASE_PATH=/
set NODE_ENV=production
call pnpm --filter @workspace/ch53-data-cleaner run build || goto :fail

echo [3/4] Building the server...
call pnpm --filter @workspace/api-server run build || goto :fail

echo [4/4] Assembling the portable folder...
set "OUT=%~dp0portable\Aircraft-Data-Cleaner"
if exist "%~dp0portable" rmdir /s /q "%~dp0portable"
mkdir "%OUT%\server" "%OUT%\web" "%OUT%\node"
xcopy /e /i /q /y "artifacts\api-server\dist" "%OUT%\server" >nul || goto :fail
xcopy /e /i /q /y "artifacts\ch53-data-cleaner\dist\public" "%OUT%\web" >nul || goto :fail
for /f "delims=" %%N in ('where node') do (
  copy /y "%%N" "%OUT%\node\node.exe" >nul
  goto :nodecopied
)
:nodecopied
copy /y "start-aircraft-data-cleaner.bat" "%OUT%\Start Aircraft Data Cleaner.bat" >nul || goto :fail

powershell -NoProfile -Command "Compress-Archive -Path '%OUT%' -DestinationPath '%~dp0portable\Aircraft-Data-Cleaner.zip' -Force" || goto :fail

echo.
echo Done.
echo   Folder: %OUT%
echo   Zip:    %~dp0portable\Aircraft-Data-Cleaner.zip
echo Copy the zip to the other PC, unzip it, and double-click "Start Aircraft Data Cleaner.bat".
pause
exit /b 0

:fail
echo.
echo Build failed - see the messages above.
pause
exit /b 1
