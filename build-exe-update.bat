@echo off
rem Builds the latest Aircraft Data Cleaner from this repo and makes a SECOND copy of the
rem desktop app with it ("Aircraft Data Cleaner (Updated)"). The installed version in
rem C:\Program Files is NOT changed. Also creates a Desktop shortcut and a zip for other PCs.
setlocal
cd /d "%~dp0"

set "INSTALLED=C:\Program Files\Aircraft Data Cleaner"
set "TARGET=%LOCALAPPDATA%\Programs\Aircraft Data Cleaner (Updated)"
set "ZIP=%~dp0portable\Aircraft-Data-Cleaner-Updated.zip"

rem Find Node.js and pnpm even if this window was opened before they were installed
set "PATH=%SystemRoot%\System32;%SystemRoot%;%SystemRoot%\System32\WindowsPowerShell\v1.0;%PATH%;%ProgramFiles%\nodejs;%APPDATA%\npm;%LOCALAPPDATA%\pnpm"

if not exist "%INSTALLED%\Aircraft Data Cleaner.exe" (echo ERROR: Installed app not found in "%INSTALLED%" & goto :fail)
call node -v >nul 2>nul || (echo ERROR: Node.js not found. Install it from https://nodejs.org & goto :fail)
call pnpm -v >nul 2>nul || (echo ERROR: pnpm not found. Run:  npm install -g pnpm & goto :fail)

if not exist node_modules (
  echo [1/5] Installing dependencies...
  call pnpm install || goto :fail
) else (
  echo [1/5] Dependencies already installed.
)

echo [2/5] Building the web interface...
set PORT=5000
set BASE_PATH=/
set NODE_ENV=production
call pnpm --filter @workspace/ch53-data-cleaner run build || goto :fail
set PORT=
set NODE_ENV=

echo [3/5] Building the server...
call pnpm --filter @workspace/api-server run build || goto :fail

echo [4/5] Creating the updated app copy...
tasklist /fi "imagename eq Aircraft Data Cleaner.exe" | find /i "Aircraft Data Cleaner.exe" >nul && (echo Please close Aircraft Data Cleaner first, then run this again. & goto :fail)
if exist "%TARGET%" rmdir /s /q "%TARGET%"
xcopy /e /i /q /y "%INSTALLED%" "%TARGET%" >nul || goto :fail
rmdir /s /q "%TARGET%\resources\server"
rmdir /s /q "%TARGET%\resources\web"
xcopy /e /i /q /y "artifacts\api-server\dist" "%TARGET%\resources\server" >nul || goto :fail
xcopy /e /i /q /y "artifacts\ch53-data-cleaner\dist\public" "%TARGET%\resources\web" >nul || goto :fail

powershell -NoProfile -Command ^
  "$d=[Environment]::GetFolderPath('Desktop'); $s=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $d 'Aircraft Data Cleaner (Updated).lnk')); $s.TargetPath='%TARGET%\Aircraft Data Cleaner.exe'; $s.WorkingDirectory='%TARGET%'; $s.Save()" || goto :fail

echo [5/5] Zipping it for other PCs...
if not exist "%~dp0portable" mkdir "%~dp0portable"
powershell -NoProfile -Command "Compress-Archive -Path '%TARGET%' -DestinationPath '%ZIP%' -Force" || goto :fail

echo.
echo Done.
echo   New app:  %TARGET%
echo   Shortcut: "Aircraft Data Cleaner (Updated)" on your Desktop
echo   Zip:      %ZIP%
echo Your old version in C:\Program Files is unchanged.
pause
exit /b 0

:fail
echo.
echo Stopped - see the messages above.
pause
exit /b 1
