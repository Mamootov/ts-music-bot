# Quickstart & End-to-End Validation Guide

**Feature Branch**: `001-global-music-bot`  
**Date**: 2026-12-26  
**References**: [spec.md](./spec.md) · [data-model.md](./data-model.md) · [teamspeak-commands.md](./contracts/teamspeak-commands.md) · [http-ws-api.md](./contracts/http-ws-api.md)

Use this guide after implementation to verify every user story and success criterion on Windows, Linux, or macOS.

---

## 1. Prerequisites

- **Node.js**: v22.12+ (22 LTS recommended) or v24+
- **FFmpeg**: bundled via `ffmpeg-static` or installed on system `PATH` / placed in `bin/`
- **yt-dlp**: installed on system `PATH`, placed in `bin/yt-dlp` (`bin/yt-dlp.exe` on Windows), or downloaded via `npm run setup:ytdlp`
- **TeamSpeak Server**: TS3 or TS6 server reachable from your machine (plus your normal TeamSpeak client open in the same channel to listen and test commands)

---

## 2. Clean Install & Build (Cross-Platform)

```bash
# 1. Install backend and frontend dependencies
npm install
npm --prefix web install

# 2. (Optional) Download yt-dlp into bin/ if not already on PATH
npm run setup:ytdlp

# 3. Verify native addons, tests, and production build
npm run check:native
npm test
npm run build
```

**Expected**:
- Zero China-specific packages in `package.json` (`SC-004`).
- `npm test` and `npm run build` exit with code `0` (`SC-005`).

---

## 3. Start Locally

- **Cross-platform canonical command**:
  ```bash
  npm start
  ```
- **Optional convenience wrappers**:
  - Windows: double-click `run.bat` (or `.\run.bat`)
  - Linux / macOS: `./run.sh`

**Expected startup logs**:
- WebUI listening on `http://127.0.0.1:19300` (loopback-only by default).
- Binary health summary showing `ffmpeg` and `yt-dlp` availability.
- Zero embedded NetEase/QQ sidecar ports (`3001`/`3200`) bound.

---

## 4. End-to-End Validation Scenarios

### Scenario A — First-Run Setup & YouTube Playback (US1, SC-001, SC-002)
1. Open `http://127.0.0.1:19300` in your browser and create the admin account.
2. Go to **Settings → Bots → Create Bot**, enter your TS3 or TS6 server address, voice port (`9987`), nickname, and target channel, then click **Start**.
3. Confirm your normal TeamSpeak client and the music bot appear together in the same channel as separate identities.
4. In channel chat, send `!play lofi hip hop`.
5. **Verify**: Audio becomes audible within 5 seconds on a working connection, and the bot replies in English.

### Scenario B — Chat Playback Controls (US2)
1. Send `!add <another song>`, `!queue`, `!now`, `!vol 50`, `!pause`, `!resume`, `!skip`, `!help`, and `!stop` in channel chat.
2. Send `!now` in a private message to the bot.
3. **Verify**: Every command updates playback state as defined in [teamspeak-commands.md](./contracts/teamspeak-commands.md) and replies strictly in English.

### Scenario C — Poke Commands & Allow-List Security (US3, SC-006)
1. With both Server Group Allow-list and Bot User Allow-list empty, poke the bot from a second TeamSpeak user with `play test song`.
2. **Verify**: The bot rejects the poke with a private English denial message (fail closed).
3. In WebUI **Settings → Bots → Edit Bot**, add that user's TeamSpeak UID to **Allowed Users** (or add their server group ID to **Allowed Server Groups**) and save.
4. Poke the bot with `play <song>` (no `!`), `!pause`, `resume`, and `!skip`.
5. **Verify**: Each command executes and sends a private English confirmation within 2 seconds (excluding upstream fetch).
6. Poke the bot with empty text or gibberish.
7. **Verify**: Bot stays stable and replies privately with a brief usage hint referencing `!help`.

### Scenario D — Centralized Proxy & No Silent Bypass (US5, SC-007)
1. Open **Settings → Proxy**, enable proxy with a working HTTP (`http://127.0.0.1:<port>`) or SOCKS5 (`socks5://127.0.0.1:<port>`) proxy, click **Test Proxy**, and save.
2. Search and play a YouTube track (both via WebUI and `!play`).
3. **Verify**: Both search (`yt-dlp`) and audio streaming (`FFmpeg`) succeed through the proxy.
4. Point the proxy port to a closed local port (e.g., `127.0.0.1:1`), save, and run `!play test`.
5. **Verify**: The bot fails loudly with a clear English proxy error message and does NOT silently connect directly.

### Scenario E — Additional Free Sources (US6)
1. Send `!play -s <track name>` or paste a SoundCloud URL → plays audibly.
2. Send `!play <direct MP3 or HLS .m3u8 internet radio URL>` → plays continuously and responds cleanly to `!stop` / `!skip`.
3. Upload a local `.mp3`/`.wav` file in the WebUI Search/Local page and play it → plays audibly.
4. Paste a public URL supported by `yt-dlp` (e.g., Bandcamp/Twitch/Vimeo) → extracts and plays audio, or returns a clear English error if unavailable.

### Scenario F — Diagnostics & Zero Chinese Audit (US4, SC-003, SC-004)
1. Open **Settings → Bots → Diagnostics** in the WebUI and trigger **Send Test Tone** while idle.
2. Inspect all WebUI tabs (Home, Search, Queue, History, Settings) and verify zero Chinese characters appear anywhere, while searching/playing a song with a Persian title renders UTF-8 properly.
3. Run automated verification gates:
   ```bash
   # Verify zero CJK characters in active WebUI and backend reply code
   npm test
   npm run build
   ```
