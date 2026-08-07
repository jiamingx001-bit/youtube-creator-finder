@echo off
chcp 65001 >nul
title YouTube Creator Finder Launcher
cd /d "%~dp0"

echo ============================================
echo   YouTube Creator Finder - starting...
echo ============================================
echo.

REM Make sure Node is on PATH (covers fresh installs / odd shells)
set "PATH=%PATH%;C:\Program Files\nodejs"

REM Check Node exists
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found. Install it first: winget install OpenJS.NodeJS.LTS
  pause
  exit /b 1
)

echo Starting backend  (http://localhost:3011) ...
start "YT Backend"  cmd /k "cd /d "%~dp0" && npm run dev:backend"

echo Starting frontend (http://localhost:3000) ...
start "YT Frontend" cmd /k "cd /d "%~dp0" && npm run dev:frontend"

echo.
echo Waiting for the frontend to come up, then opening browser...
REM Poll port 3000 up to ~30s before opening the browser
set /a tries=0
:waitloop
set /a tries+=1
powershell -NoProfile -Command "try { (Invoke-WebRequest http://localhost:3000/ -UseBasicParsing -TimeoutSec 2) ^| Out-Null; exit 0 } catch { exit 1 }" >nul 2>nul
if not errorlevel 1 goto ready
if %tries% geq 15 goto ready
timeout /t 2 >nul
goto waitloop

:ready
start "" "http://localhost:3000"
echo.
echo Done. Two server windows are running.
echo Close those windows to stop the servers.
echo You can close THIS window now.
timeout /t 5 >nul
