#!/usr/bin/env bash
set -euo pipefail

cd "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js 22.12+ LTS is required. Download it from https://nodejs.org/"
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "[INFO] Installing dependencies..."
  npm install
fi

if [ ! -f "dist/index.js" ]; then
  echo "[INFO] Building TSMusicBot..."
  npm run build
fi

echo "WebUI: http://127.0.0.1:19300"
echo "Press Ctrl+C to stop."
echo ""
exec npm start
