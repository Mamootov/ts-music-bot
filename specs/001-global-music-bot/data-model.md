# Data Model: Global TeamSpeak Music Bot

**Feature Branch**: `001-global-music-bot`  
**Date**: 2026-12-26  
**Spec**: [spec.md](./spec.md)

This document defines the domain entities, persistence schemas (SQLite + `data/config.json`), validation rules, and key state transitions.

---

## 1. Persistent Configuration (`data/config.json`)

Managed atomically via `src/data/config.ts` (`loadConfig` / `saveConfig`).

### `BotConfig`

| Field | Type | Default | Validation / Constraints |
| --- | --- | --- | --- |
| `webHost` | `string` | `"127.0.0.1"` | Non-empty bind address; env override `WEB_HOST` |
| `webPort` | `number` | `19300` | Integer `1..65535`; env override `WEB_PORT` |
| `locale` | `"en"` | `"en"` | Fixed to `"en"` (English-only WebUI & replies) |
| `theme` | `"dark" \| "light"` | `"dark"` | Enum `"dark" \| "light"` |
| `commandPrefix` | `string` | `"!"` | Non-empty trimmed string, length `1..8` |
| `commandAliases` | `Record<string, string>` | `{ p: "play", s: "skip", n: "next" }` | Map of lowercase alias → canonical command name |
| `adminGroups` | `number[]` | `[]` | Global TS Server Group Allow-list; non-negative integers |
| `autoPauseOnEmpty` | `boolean` | `false` | Strict boolean; opt-in empty-channel auto-pause |
| `voiceDucking` | `{ enabled: boolean; volumePercent: number }` | `{ enabled: false, volumePercent: 30 }` | `volumePercent` finite `0..100` |
| `idleTimeoutMinutes` | `number` | `0` | Non-negative number (`0` = disabled) |
| `localAudioEnabled` | `boolean` | `true` | Strict boolean |
| `savedQueuesEnabled` | `boolean` | `false` | Strict boolean |
| `playKeepsQueue` | `boolean` | `false` | Strict boolean (`false` = `!play` replaces queue) |
| `playUrlRetries` | `number` | `2` | Integer `0..5` |
| `publicUrl` | `string` | `""` | Optional share-link origin |
| `trustProxy` | `boolean` | `false` | Express reverse-proxy header trust |
| `proxy` | `ProxyConfig` | `{ enabled: false, protocol: "http", host: "", port: 7890, username: "", password: "" }` | See `ProxyConfig` below |
| `enabledProviders` | `GateableProvider[]` | `["youtube", "soundcloud", "stream"]` | Subset of `["youtube", "soundcloud", "stream", "jellyfin", "subsonic"]` |
| `defaultPlatform` | `GateableProvider \| null` | `null` | Must be in `enabledProviders` if non-null; falls back to `"youtube"` |
| `audioQuality` | `{ jellyfin: string; subsonic: string }` | `{ jellyfin: "direct", subsonic: "direct" }` | Retained only for optional self-hosted sources |
| `jellyfin` | `JellyfinConfig` | empty strings | Optional, inactive unless `"jellyfin"` is in `enabledProviders` |
| `subsonic` | `SubsonicConfig` | empty strings | Optional, inactive unless `"subsonic"` is in `enabledProviders` |
| `guestMode` | `GuestModeConfig` | `{ enabled: false, ... }` | Retained disabled by default (Out of Scope for expansion) |

**Removed from upstream `BotConfig`**: `neteaseApiPort`, `qqMusicApiPort`, `perUserMusicAccounts`, `spotify`, and `netease`/`qq`/`bilibili`/`kugou` entries from `GATEABLE_PROVIDERS` and `audioQuality`.

### `ProxyConfig`

| Field | Type | Default | Validation / Constraints |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `false` | Strict boolean |
| `protocol` | `"http" \| "socks5"` | `"http"` | Must be `"http"` or `"socks5"` |
| `host` | `string` | `""` | Trimmed hostname or IP; required non-empty when `enabled === true` |
| `port` | `number` | `7890` | Integer `1..65535`; required valid when `enabled === true` |
| `username` | `string` | `""` | Optional proxy auth username |
| `password` | `string` | `""` | Write-only secret; never returned raw in REST GET (exposed only as `hasPassword: boolean`) and never logged |

---

## 2. Relational Entities (SQLite — `data/tsmusicbot.db`)

Managed via `better-sqlite3` in `src/data/database.ts`. Existing tables for `users`, `sessions`, `api_keys`, `user_audit`, `user_permissions`, `user_bot_access`, `play_history`, `saved_queues`, `queue_state`, and `room_settings` remain intact so upstream multi-instance, auth, history, and room diagnostics keep working cleanly.

### `BotInstance` (`bot_instances` table)

| Column / Field | SQL Type | TS Type | Notes & Validation |
| --- | --- | --- | --- |
| `id` | `TEXT PRIMARY KEY` | `string` (UUID) | Immutable instance identifier |
| `name` | `TEXT NOT NULL` | `string` | Display name in WebUI (non-empty) |
| `serverAddress` | `TEXT NOT NULL` | `string` | Hostname or IP of TS3/TS6 server |
| `serverPort` | `INTEGER NOT NULL` | `number` | Voice UDP port (default `9987`, `1..65535`) |
| `nickname` | `TEXT NOT NULL` | `string` | Bot nickname shown in TeamSpeak |
| `defaultChannel` | `TEXT NOT NULL` | `string` | Optional channel name |
| `channelId` | `TEXT NOT NULL DEFAULT ''` | `string` | Numeric channel ID (takes precedence over `defaultChannel`) |
| `channelPassword` | `TEXT NOT NULL` | `string` | Optional channel password (masked/write-only in API responses where appropriate) |
| `serverPassword` | `TEXT NOT NULL DEFAULT ''` | `string` | Optional TS server password |
| `serverProtocol` | `TEXT NOT NULL DEFAULT ''` | `"" \| "ts3" \| "ts6"` | Empty = auto-detect (`detectServerProtocol`) |
| `ts6ApiKey` | `TEXT NOT NULL DEFAULT ''` | `string` | Optional API key for TS6 HTTP Query |
| `autoStart` | `INTEGER NOT NULL DEFAULT 0` | `boolean` | Connect automatically at process boot |
| `identity` | `TEXT` | `string \| undefined` | Persisted TS identity keypair (auto-generated on first connect) |
| `volume` | `INTEGER NOT NULL DEFAULT 75` | `number` | Integer `0..100` |
| `play_mode` | `TEXT NOT NULL DEFAULT 'seq'` | `"seq" \| "loop" \| "random" \| "rloop"` | Persisted queue playback mode |
| **`allowed_groups`** *(NEW)* | `TEXT NOT NULL DEFAULT '[]'` | `number[]` | JSON array of non-negative TS Server Group IDs allowed to control this bot via poke (merged with global `config.adminGroups` for poke authorization; does not restrict channel chat) |
| **`allowed_users`** *(NEW)* | `TEXT NOT NULL DEFAULT '[]'` | `string[]` | JSON array of trimmed, unique TeamSpeak client UIDs explicitly allowed to control this bot via poke (does not restrict channel chat) |
| `profile_*_enabled`, `custom_avatar_path` | existing cols | `ProfileConfig` / `string \| null` | Preserved intact |

**Schema migration (`migrateSchema`)**:
- Add `allowed_groups TEXT NOT NULL DEFAULT '[]'` if absent.
- Add `allowed_users TEXT NOT NULL DEFAULT '[]'` if absent.
- Non-destructive: existing rows default to `[]` (fail-closed for pokes until configured).

**Obsolete tables no longer populated or exposed**: `smart_playlists`, `user_music_cookies`, `user_music_prefs`, `music_accounts`, `music_account_grants` (kept untouched on disk if migrating an older DB, but unused by the pruned runtime).

---

## 3. Runtime Domain Entities

### `Platform` & `Source`

```ts
export type Platform =
  | "youtube"
  | "soundcloud"
  | "stream"
  | "local"
  | "jellyfin"
  | "subsonic";
```

| Field | Type | Description |
| --- | --- | --- |
| `platform` | `Platform` | Canonical source identifier |
| `enabled` | `boolean` | Controlled by `config.enabledProviders` or `config.localAudioEnabled` |
| `available` | `boolean` | Runtime readiness (e.g., `yt-dlp` reachable for `youtube`/`soundcloud`, `ffmpeg` reachable for `stream`/`local`) |
| `statusMessage` | `string` | English diagnostic status (e.g., `"Ready (yt-dlp 2026.xx)"` or `"yt-dlp not found — install or place in bin/"`) |

### `Track` (`Song` / `QueuedSong`)

| Field | Type | Constraints |
| --- | --- | --- |
| `id` | `string` | Provider-specific opaque ID (YouTube video ID, SoundCloud URL/ID, direct URL, local file UUID, etc.) |
| `name` | `string` | Track or stream title (UTF-8, supports Persian & international text) |
| `artist` | `string` | Channel, uploader, artist, or stream host |
| `album` | `string` | Optional collection/platform label |
| `duration` | `number` | Seconds (`0` for live streams / internet radio) |
| `coverUrl` | `string` | Optional thumbnail URL (empty string if none) |
| `platform` | `Platform` | Source platform |
| `url` | `string \| undefined` | Lazily resolved playable stream URL or local path |
| `requestedBy` | `string \| undefined` | Display nickname of requester |
| `requesterKey` | `string \| undefined` | Stable key for fair queue (`teamspeak:<uid>` or `web:<userId>`) |

### `Queue` (`PlayQueue`)

- Holds ordered `QueuedSong[]`, `currentIndex` (`-1` when empty/unstarted), `mode` (`seq | loop | random | rloop`), and optional `fairQueue` ordering.
- **Relationships**: Strictly `1:1` with a `BotInstance`.

### `Command` (`ParsedCommand` + `CommandContext`)

| Field | Type | Description |
| --- | --- | --- |
| `name` | `string` | Lowercase canonical command name after alias resolution |
| `args` | `string` | Joined non-flag argument text |
| `rawArgs` | `string[]` | Individual argument tokens |
| `flags` | `Set<string>` | Single-letter source flags (`-y`, `-s`, `-j`, `-u`, `-a`) |
| `origin` | `"channel" \| "private" \| "poke" \| "web"` | Where the command arrived |
| `invokerId` | `string` | TeamSpeak client ID (for private replies) |
| `invokerUid` | `string` | TeamSpeak unique identity (checked against `allowedUsers`) |
| `invokerName` | `string` | TeamSpeak nickname |
| `rawLength` | `number` | Original message length (used to detect poke truncation near 100 chars) |

### `PlayFailureCode`

Pruned and English-standardized failure codes replacing Chinese platform codes:
- `"ytdlp_missing"` — `yt-dlp` binary missing or not executable
- `"ffmpeg_missing"` — `ffmpeg` binary missing or not executable
- `"proxy_error"` — configured HTTP/SOCKS5 proxy unreachable, refused connection, or auth failed
- `"network_blocked"` — upstream unreachable/timed out without proxy (prompts user to check network/proxy settings)
- `"unsupported_url"` — URL is not a supported audio stream or extractor site
- `"source_disabled"` — requested source is disabled in configuration
- `"not_found"` — track/playlist/ID unavailable or removed
- `"unknown"` — unexpected resolver/decoder failure

---

## 4. State Transitions

### `BotInstance` Connection Lifecycle
`disconnected` → (`connect()`) → `connecting` (protocol detect TS3/TS6 + ECDH handshake + channel join) → `connected` → (`disconnect()` / socket drop) → `disconnected` (stops player, clears transient voice state, preserves saved queue snapshot if enabled).

### `AudioPlayer` Playback Lifecycle
`idle` → (`play(url)` spawns FFmpeg with optional `-http_proxy`) → `playing` ⇄ (`pause()` / `resume()`) → `paused` → (`stop()` / clean EOF / stall / error) → `idle` (emits `trackEnd` or `error` to advance `PlayQueue`).

### `ProxyRuntime` Bridge Lifecycle
`stopped` → (`protocol === "socks5" && enabled` on first media/FFmpeg request) → `listening(127.0.0.1:<ephemeralPort>)` → (`proxy config updated` or `process shutdown`) → `stopped` (destroys active sockets cleanly).
