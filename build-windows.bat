@echo off
REM Builds the FaceCast Recorder installer on Windows.
REM   build-windows.bat          -> dist\FaceCast-Recorder-Setup-1.0.0.exe (signed if a certificate is configured)
REM   build-windows.bat store    -> dist\FaceCast-Recorder-1.0.0.appx for the Microsoft Store
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 20 or newer is required. Download it from https://nodejs.org and run this again.
  pause
  exit /b 1
)

echo Installing dependencies...
call npm install
if errorlevel 1 goto :fail

if /i "%~1"=="store" (
  call npm run dist:store
) else (
  call npm run dist
)
if errorlevel 1 goto :fail

echo.
echo Done. Your installer is in the dist folder.
start "" "%~dp0dist"
exit /b 0

:fail
echo.
echo Build failed. Scroll up for the error.
pause
exit /b 1
