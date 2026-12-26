# Contract: Localhost WebUI HTTP & WebSocket API

**Feature Branch**: `001-global-music-bot`  
**Date**: 2026-12-26

Default bind: `http://127.0.0.1:19300` (configurable via `config.webHost` / `config.webPort` and env `WEB_HOST` / `WEB_PORT`).  
All non-public `/api/*` endpoints require session cookie (or API key) authentication plus same-origin CSRF protection. All JSON error messages MUST be in English.

---

## 1. Public Endpoints

| Method | Path | Response |
| --- | --- | --- |
| `GET` | `/api/health` | `{ status: "ok", version: string, binaries: { ffmpeg: BinaryStatus, ytdlp: BinaryStatus } }` |
| `GET` | `/api/session/status` | `{ needsSetup: boolean, authenticated: boolean, user?: { id, username, role } }` |
| `POST` | `/api/session/setup` | First-run admin account creation (rate-limited) |
| `POST` | `/api/session/login` | Session login returning `HttpOnly` cookie (rate-limited) |
| `POST` | `/api/session/logout` | Clears active session |

Where `BinaryStatus` is `{ available: boolean, path?: string, version?: string, hint?: string }`.

---

## 2. Bot Instance & Global Settings (`/api/bot`)

### Bot CRUD & Lifecycle
| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/bot` | List bot instances visible to current user with live `BotStatus` |
| `POST` | `/api/bot` | Create bot instance (`name`, `serverAddress`, `serverPort`, `nickname`, `defaultChannel`, `channelId`, `channelPassword`, `serverPassword`, `serverProtocol`, `ts6ApiKey`, `autoStart`, `allowedGroups`, `allowedUsers`) |
| `PUT` | `/api/bot/:id` | Update bot connection config and/or allow-lists (`allowedGroups: number[]`, `allowedUsers: string[]`) |
| `DELETE` | `/api/bot/:id` | Disconnect and remove bot instance |
| `POST` | `/api/bot/:id/start` | Connect bot to TS3/TS6 server (with handshake timeout) |
| `POST` | `/api/bot/:id/stop` | Disconnect bot cleanly |
| `GET` | `/api/bot/:id/room/diagnostics` | Room playback diagnostics (source resolution, decoder health, voice frames sent, `ffmpeg` + `yt-dlp` binary status) |
| `POST` | `/api/bot/:id/room/test-tone` | Play short test tone in the bot's channel to verify voice path |
| `GET` / `PUT` | `/api/bot/:id/room` | Room playback settings (fair queue, EBU R128 loudness normalization, autoplay saved queue) |

### Global Settings & Proxy (`GET / POST /api/bot/settings`)
- `GET /api/bot/settings` returns:
  ```json
  {
    "webHost": "127.0.0.1",
    "webPort": 19300,
    "idleTimeoutMinutes": 0,
    "autoPauseOnEmpty": false,
    "voiceDucking": { "enabled": false, "volumePercent": 30 },
    "localAudioEnabled": true,
    "savedQueuesEnabled": false,
    "playKeepsQueue": false,
    "playUrlRetries": 2,
    "adminGroups": [],
    "enabledProviders": ["youtube", "soundcloud", "stream"],
    "defaultPlatform": null,
    "proxy": {
      "enabled": false,
      "protocol": "http",
      "host": "",
      "port": 7890,
      "username": "",
      "hasPassword": false
    },
    "jellyfin": { "serverUrl": "", "authMode": "userpass", "username": "", "userId": "", "hasPassword": false, "hasApiKey": false },
    "subsonic": { "serverUrl": "", "username": "", "hasPassword": false }
  }
  ```
- `POST /api/bot/settings` (requires `bot.manage`):
  - Validates and atomically persists partial updates to `data/config.json`.
  - When `proxy` is updated: validates `protocol` (`"http" | "socks5"`), `host` (required non-empty if `enabled: true`), `port` (`1..65535`), preserves existing `password` if omitted/blank on same host+port+username unless `clearPassword: true` is passed, and reconfigures the live `ProxyRuntime` (tearing down any stale SOCKS5 loopback bridge) without requiring a restart.
  - Note: `webHost` and `webPort` changes take effect on next server restart (returned with `restartRequired: true` when changed).
- `POST /api/bot/settings/proxy/test` (requires `bot.manage`):
  - Tests connectivity through the configured (or submitted) HTTP/SOCKS5 proxy without mutating saved config; returns `{ ok: boolean, latencyMs?: number, error?: string }`.

---

## 3. Music Sources & Search (`/api/music`)

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/music/providers` | Lists supported sources (`youtube`, `soundcloud`, `stream`, `local`, optional `jellyfin`/`subsonic`) with `enabled`, `available`, `statusMessage`, and `defaultPlatform` |
| `GET` | `/api/music/search?q=<query>&platform=<youtube\|soundcloud\|jellyfin\|subsonic>&limit=<n>&offset=<n>` | Searches selected source (default `youtube`) |
| `GET` | `/api/music/search/all?q=<query>&limit=<n>` | Unified search across enabled searchable sources with per-source status (`success`, `timeout`, `error`, `proxy_error`) and `elapsedMs` |
| `POST` | `/api/music/resolve-url` | Body `{ url: string }` — resolves a YouTube, SoundCloud, direct HTTP/HLS radio, or generic `yt-dlp` URL into a normalized `Song` (or `Song[]` for playlists) so the WebUI can play or enqueue arbitrary URLs |
| `POST` | `/api/music/local/upload` | Raw audio/video upload (same body cap, remuxes audio track only), returns normalized `Song` (`platform: "local"`) |
| `GET` | `/api/music/playlist/:id?platform=...` | Fetches playlist tracks (YouTube, SoundCloud, Jellyfin, Subsonic) |
| `GET` | `/api/music/local/list` | Lists currently stored local audio files |

---

## 4. Player Controls (`/api/player/:botId`)

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/player/:botId/play` | Play a `Song` (or query) immediately |
| `POST` | `/api/player/:botId/play-url` | Resolve and play a URL (YouTube, SoundCloud, direct stream/radio, or generic site) |
| `POST` | `/api/player/:botId/add` | Append a `Song` (or resolved URL) to the queue |
| `POST` | `/api/player/:botId/play-next-song` | Insert a `Song` next in the queue |
| `POST` | `/api/player/:botId/pause` | Pause playback |
| `POST` | `/api/player/:botId/resume` | Resume playback |
| `POST` | `/api/player/:botId/stop` | Stop playback and clear queue |
| `POST` | `/api/player/:botId/next` | Skip to next track |
| `POST` | `/api/player/:botId/prev` | Return to previous track |
| `POST` | `/api/player/:botId/seek` | Body `{ position: number }` — seek within finite tracks (seconds) |
| `POST` | `/api/player/:botId/volume` | Body `{ volume: number }` (`0..100`) — set and persist volume |
| `POST` | `/api/player/:botId/mode` | Body `{ mode: "seq" \| "loop" \| "random" \| "rloop" }` |
| `GET` | `/api/player/:botId/queue` | Current queue and index |
| `DELETE` | `/api/player/:botId/queue/:index` | Remove track at index |
| `POST` | `/api/player/:botId/clear` | Clear upcoming queue |
| `GET` / `PUT` | `/api/player/:botId/profile` | Nickname/avatar/description/away/channel-description profile flags |
| `GET` | `/api/player/:botId/history` | Play history (deduplicated) |
| `DELETE` | `/api/player/:botId/history` | Delete selected or all history rows |

---

## 5. WebSocket Protocol (`/ws`)

Authenticated upgrade on `/ws` (same-origin + valid session cookie), preserving upstream WebSocket message types intact:
- **Server → Client events**:
  - `{ type: "init", bots: BotStatus[] }`
  - `{ type: "stateChange", botId: string, status: BotStatus, queue: QueuedSong[] }`
  - `{ type: "botConnected", botId: string, status: BotStatus }`
  - `{ type: "botDisconnected", botId: string, status: BotStatus }`
  - `{ type: "botRemoved", botId: string }`

---

## 6. Removed Upstream Endpoints

The following upstream China-specific, Spotify, smart-playlist, and session-recap routes MUST be deleted and return 404:
- `/api/spotify/*`
- `/api/me/music/*`
- `/api/music-accounts/*`
- `/api/auth/qrcode`, `/api/auth/qrcode/status`, `/api/auth/sms/*`, `/api/auth/cookie` (for NetEase/QQ/Kugou/Bilibili)
- `/api/bot/:id/room/smart*`
- `/api/bot/:id/room/recap`
