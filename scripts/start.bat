@echo off
title TSMusicBot
echo Starting TSMusicBot...
echo.

:: Check if node is available
where node >nul 2>&1
if %errorlevel% neq 0 (
    echo Node.js is not installed.
    echo Run scripts\setup.bat first.
    pause
    exit /b 1
)

:: Resolve project root (one level up from scripts/)
cd /d "%~dp0.."

:: Check if dependencies are installed
if not exist "node_modules" (
    echo Dependencies not found. Please run scripts\setup.bat first.
    pause
    exit /b 1
)

:: Check if build output exists
if not exist "dist\index.js" (
    echo Build not found. Please run scripts\setup.bat first.
    pause
    exit /b 1
)

:: Preflight: verify native modules match this Node.js ABI
node scripts\check-native.mjs
if errorlevel 1 (
    echo.
    echo Please run scripts\setup.bat to rebuild the native modules.
    pause
    exit /b 1
)

:: Start the application
echo WebUI: http://127.0.0.1:19300
echo Press Ctrl+C to stop.
echo.
node dist/index.js

pause
