#!/usr/bin/env bash
set -euo pipefail

#
# TSMusicBot Setup Script (Linux/macOS)
# - Checks Node.js 22.12+ LTS and npm
# - Installs backend and frontend dependencies
# - Verifies native binaries (@discordjs/opus, better-sqlite3)
# - Builds backend and WebUI
#

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
LOG_FILE="$PROJECT_DIR/setup.log"

echo "============================================"
echo "  TSMusicBot - First-Time Setup (Linux/macOS)"
echo "============================================"
echo ""
echo "Log file: $LOG_FILE"
echo ""

if ! command -v node &>/dev/null; then
    echo "[ERROR] Node.js not found. Please install Node.js 22.12+ LTS from https://nodejs.org/"
    exit 1
fi
echo "[OK] Node.js $(node -v)"

if ! node -e 'const v=process.versions.node.split(".").map(Number); process.exit((v[0]===22&&v[1]>=12)||v[0]>=24?0:1)'; then
    echo "[ERROR] Node.js $(node -v) is not supported. Use Node 22.12+ LTS or newer (https://nodejs.org/)."
    exit 1
fi

if ! command -v npm &>/dev/null; then
    echo "[ERROR] npm not found."
    exit 1
fi
echo "[OK] npm v$(npm -v)"
echo ""

echo "---- 1/4: Installing backend dependencies ----"
cd "$PROJECT_DIR"
npm install 2>&1 | tee -a "$LOG_FILE"
echo "[OK] Backend dependencies installed."
echo ""

echo "---- 2/4: Checking native binaries ----"
if ! node scripts/check-native.mjs; then
    set +e
    node scripts/download-binaries.mjs 2>&1 | tee -a "$LOG_FILE"
    BIN_STATUS=${PIPESTATUS[0]}
    set -e
    if [ "$BIN_STATUS" -ne 0 ]; then
        echo ""
        echo "[ERROR] Required native modules (@discordjs/opus / better-sqlite3) failed to load."
        echo "        Log: $LOG_FILE"
        exit 1
    fi
fi
echo "[OK] Native binaries ready for $(node -v)."
echo ""

echo "---- 3/4: Installing web panel dependencies ----"
if [ -f "web/package.json" ]; then
    cd "$PROJECT_DIR/web"
    npm install 2>&1 | tee -a "$LOG_FILE"
    cd "$PROJECT_DIR"
    echo "[OK] Web panel dependencies installed."
else
    echo "[SKIP] web/package.json not found."
fi
echo ""

echo "---- 4/4: Building project ----"
npm run build 2>&1 | tee -a "$LOG_FILE"

if [ ! -f "dist/index.js" ] || [ ! -f "web/dist/index.html" ]; then
    echo "[ERROR] Build completed but expected output files are missing."
    exit 1
fi
echo "[OK] Build outputs verified."
echo ""

echo "============================================"
echo "  Setup Complete!"
echo "============================================"
echo ""
echo "Next steps:"
echo "  1. Optional: npm run setup:ytdlp  (installs yt-dlp into bin/)"
echo "  2. Start:    npm start  (or ./run.sh)"
echo "  3. Open:     http://127.0.0.1:19300"
echo ""
echo "Setup log: $LOG_FILE"
echo ""
