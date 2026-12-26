@echo off
title TSMusicBot
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js 22.12+ LTS is required. Download it from https://nodejs.org/
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo [INFO] Installing dependencies...
    call npm install
    if errorlevel 1 exit /b 1
)

if not exist "dist\index.js" (
    echo [INFO] Building TSMusicBot...
    call npm run build
    if errorlevel 1 exit /b 1
)

echo WebUI: http://127.0.0.1:19300
echo Press Ctrl+C to stop.
echo.
call npm start
