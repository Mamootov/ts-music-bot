@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
title TSMusicBot Setup

:: ============================================================
::  TSMusicBot Setup Script (Windows)
::  - Checks Node.js and npm
::  - Installs backend and frontend dependencies
::  - Verifies native binaries (@discordjs/opus, better-sqlite3)
::  - Builds backend and WebUI
:: ============================================================

set "SCRIPT_VERSION=3.0"
set "MIN_NODE_MAJOR=22"
set "LOG_FILE=%~dp0..\setup.log"

cd /d "%~dp0.." || (
    echo [FATAL] Cannot change to project directory.
    pause
    exit /b 1
)

set "PROJECT_ROOT=%cd%"

echo. > "%LOG_FILE%"
call :log "TSMusicBot Setup v%SCRIPT_VERSION% started at %date% %time%"
call :log "Project root: %PROJECT_ROOT%"

echo ============================================
echo   TSMusicBot - First-Time Setup (Windows)
echo   Version %SCRIPT_VERSION%
echo ============================================
echo.
echo Log file: %LOG_FILE%
echo.

call :step "1/5" "Checking Node.js and npm"

where node >nul 2>&1
if errorlevel 1 (
    call :error "Node.js not found in PATH."
    echo Please install Node.js %MIN_NODE_MAJOR%.12+ LTS from https://nodejs.org/
    pause
    exit /b 1
)

for /f "delims=" %%v in ('node --version 2^>nul') do set "NODE_VER=%%v"
echo [OK] Node.js found: %NODE_VER%

node -e "const v=process.versions.node.split('.').map(Number); process.exit((v[0]===22&&v[1]>=12)||v[0]>=24?0:1)"
if errorlevel 1 (
    call :error "Node.js %NODE_VER% is not supported. Use Node 22.12+ LTS or newer."
    echo Download: https://nodejs.org/
    pause
    exit /b 1
)

where npm >nul 2>&1
if errorlevel 1 (
    call :error "npm not found."
    pause
    exit /b 1
)
for /f "delims=" %%v in ('npm --version 2^>nul') do set "NPM_VER=%%v"
echo [OK] npm found: %NPM_VER%
echo.

call :step "2/5" "Installing backend dependencies"
call npm install >>"%LOG_FILE%" 2>&1
if errorlevel 1 (
    call :error "Backend npm install failed. Check %LOG_FILE%"
    pause
    exit /b 1
)
echo [OK] Backend dependencies installed.
echo.

call :step "3/5" "Verifying native binaries"
node scripts\check-native.mjs
if errorlevel 1 (
    echo [WARN] Native modules need download or rebuild...
    set "TSMB_BINARY_LOG_STDOUT=1"
    node scripts\download-binaries.mjs >>"%LOG_FILE%"
    set "BIN_RESULT=!errorlevel!"
    set "TSMB_BINARY_LOG_STDOUT="
    if not "!BIN_RESULT!"=="0" (
        call :error "Required native modules (@discordjs/opus, better-sqlite3) failed to load. Check %LOG_FILE%"
        pause
        exit /b 1
    )
)
echo [OK] Native binaries ready for %NODE_VER%.
echo.

call :step "4/5" "Installing frontend dependencies"
if not exist "web\package.json" (
    call :error "web\package.json not found."
    pause
    exit /b 1
)
pushd web >nul
call npm install >>"%LOG_FILE%" 2>&1
set "WEB_INSTALL_RESULT=!errorlevel!"
popd >nul
if !WEB_INSTALL_RESULT! neq 0 (
    call :error "Frontend npm install failed. Check %LOG_FILE%"
    pause
    exit /b 1
)
echo [OK] Frontend dependencies installed.
echo.

call :step "5/5" "Building project"
call npm run build >>"%LOG_FILE%" 2>&1
if errorlevel 1 (
    call :error "Build failed. Check %LOG_FILE%"
    pause
    exit /b 1
)
if not exist "dist\index.js" (
    call :error "dist\index.js missing after build."
    pause
    exit /b 1
)
if not exist "web\dist\index.html" (
    call :error "web\dist\index.html missing after build."
    pause
    exit /b 1
)
echo [OK] Build succeeded.
echo.

echo ============================================
echo   Setup Complete!
echo ============================================
echo.
echo Next steps:
echo   1. Optional: run "npm run setup:ytdlp" to install yt-dlp into bin\
echo   2. Start:    npm start  (or double-click run.bat)
echo   3. Open:     http://127.0.0.1:19300
echo.
pause
exit /b 0

:step
echo ---- Step %~1: %~2 ----
call :log "---- Step %~1: %~2 ----"
goto :eof

:error
echo.
echo [ERROR] %~1
call :log "[ERROR] %~1"
goto :eof

:log
echo [%time%] %~1 >> "%LOG_FILE%"
goto :eof
