# Phase 0 Research: Global TeamSpeak Music Bot

**Feature Branch**: `001-global-music-bot`  
**Date**: 2026-12-26  
**Spec**: [spec.md](./spec.md)

This document resolves all technical unknowns discovered during codebase inspection of the upstream fork (`ZHANGTIANYAO1/teamspeak-music-bot` v1.18.1) and records architectural decisions before implementation.

---

## R1. TeamSpeak Poke Event & Authorization Pipeline

### Findings
- `@honeybbq/teamspeak@1.0.0-beta.31` (already pinned in `package.json`) natively exposes a typed `"poked"` event on `Client` (`EventMap["poked"]: PokeEvent` in `dist/client/types.d.ts` and `dist/core/events.d.ts`):
  ```ts
  export interface PokeEvent {
    readonly invokerName: string;
    readonly invokerUID: UID;
    readonly invokerID: ClientID;
    readonly message: string;
  }
  ```
- Upstream `src/ts-protocol/client.ts` currently subscribes to `"textMessage"`, `"pluginCommand"`, `"voiceData"`, `"disconnected"`, `"clientEnter"`, `"clientLeave"`, and `"clientMoved"`, but does not subscribe to `"poked"`.
- Upstream `TS3Client.getClientServerGroups(clid)` already resolves a sender's current TeamSpeak server groups server-wide via `getClientProperties` (works even when the sender is outside the bot's channel) and fails closed (`[]`) on query failure.
- TeamSpeak caps incoming poke payloads (typically 100 bytes/characters). Pasted long URLs may arrive truncated.

### Decision
- Extend `src/ts-protocol/client.ts` minimally (Constitution VI) to listen on `sdkClient.on("poked", ...)`, ignore self-pokes (`ev.invokerID === this.clientId`), and emit a typed `"poked"` event (`TS3PokeEvent`).
- Add `parsePokeCommand(message, prefix, aliases)` in `src/bot/commands.ts` that accepts both prefixed (`!skip`) and unprefixed (`play <query>`) inputs, mapping empty or unknown inputs to a concise English hint pointing to `!help`.
- Enforce FR-009 / FR-010 via an authoritative authorization helper `isPokeAllowed(invokerUid, invokerGroups, allowedGroups, allowedUsers)`:
  - Combine per-bot `allowedGroups` with global `config.adminGroups` as the effective Server Group Allow-list.
  - Check `allowedUsers` (per-bot TeamSpeak client UIDs, trimmed exact match) first — if matched, allow immediately without a network query.
  - Otherwise, if the effective Server Group Allow-list is non-empty, call `tsClient.getClientServerGroups(clid)` and allow iff any group matches.
  - When both lists are empty, deny by default (fail closed).
- Always send poke replies as private messages (`sendTextMessage(chunk, 1, invokerId)`), chunked via `splitTextIntoChunks`. If a failed poke command had length >= 96 characters (likely TeamSpeak poke truncation), append a short hint recommending channel or private chat for long URLs.

### Rationale
Reuses `@honeybbq/teamspeak`'s first-class `"poked"` event and existing server-wide group lookup without touching protocol encryption or packet transport. Checking UIDs before group queries avoids unnecessary round trips and stays resilient when `getClientProperties` is throttled.

### Alternatives Considered
- **Listen on raw `"notification"` (`notifyclientpoke`)**: Unnecessary because the SDK already parses and types `"poked"` first.
- **Store user allow-list only globally in `config.json`**: Rejected because FR-009 and `Key Entities` specify an explicit per-bot User Allow-list (stored on each `Bot Instance`), allowing different bots/channels to have distinct authorized users.

---

## R2. Centralized HTTP & SOCKS5 Proxy Architecture (Zero Silent Bypass)

### Findings
- `yt-dlp` natively supports `http://`, `https://`, `socks5://`, and `socks5h://` via `--proxy <url>`.
- **Critical FFmpeg constraint**: Standard `ffmpeg` builds (including `ffmpeg-static`) support HTTP/HTTPS proxies (`-http_proxy` / `http_proxy` env var) for HTTP(S) inputs, but **do not natively support `socks5://`**. Passing a resolved CDN URL to FFmpeg when the user configured a SOCKS5 proxy would bypass the proxy directly, violating FR-011 and SC-007.
- Upstream `src/audio/player.ts` does not pass any proxy argument to FFmpeg, and upstream `src/music/youtube.ts` only inherits shell `HTTP_PROXY`/`HTTPS_PROXY` env vars without validating proxy reachability or handling SOCKS5 for audio playback.

### Decision
- Introduce a small, self-contained `src/net/proxy.ts` module (~120 LOC, zero extra npm dependencies) owning:
  1. `ProxyConfig` validation, URL formatting (using `socks5h://` for `yt-dlp` so DNS resolves remotely through the proxy), and secret masking (`hasPassword` for WebUI/logs).
  2. An on-demand **loopback HTTP-to-SOCKS5 bridge** bound strictly to `127.0.0.1:0` (ephemeral port), using pure Node `node:http` + `node:net` implementing RFC 1928 (SOCKS5 `CONNECT`, domain-name ATYP `0x03` for remote DNS) and optional RFC 1929 username/password authentication. It handles both HTTP `CONNECT` (HTTPS tunneling) and plain HTTP forward requests.
  3. A unified `ProxyRuntime` exposing:
     - `getYtDlpProxyArg(): string | null` — returns `http(s)://...` or `socks5h://...` directly for `yt-dlp --proxy`.
     - `getFfmpegHttpProxyUrl(): Promise<string | null>` — returns the configured HTTP proxy URL directly, or lazily starts/returns the loopback bridge `http://127.0.0.1:<port>` when `protocol === "socks5"`.
     - `getHttpDispatcher()` / `fetchWithProxy()` — routes Node HTTP probes (direct stream HEAD/GET checks, cover art fetches, optional self-hosted probes) through the HTTP proxy or loopback bridge via Node's built-in `undici` / `http.request` proxy path.
     - `stop()` — closes the loopback bridge cleanly on shutdown or proxy reconfiguration.
- **No silent bypass (FR-011 / SC-007)**:
  - When `proxy.enabled` is true, explicitly pass `--proxy` to `yt-dlp` and `-http_proxy` to FFmpeg, and strip conflicting `no_proxy` env vars for remote URLs.
  - If the upstream HTTP or SOCKS5 proxy is unreachable, the loopback bridge returns HTTP `502 Bad Gateway` immediately, `yt-dlp` exits non-zero with connection-refused/proxy stderr, and error classifiers map these directly to a typed `PlayFailureCode: "proxy_error"` with an actionable English message (never returning empty search results silently).
  - Never route local file paths (`local` provider) or loopback addresses (`127.0.0.1`/`localhost`) through the external proxy.

### Rationale
A loopback HTTP-to-SOCKS5 bridge keeps `AudioPlayer` and FFmpeg's full native feature set (seeking `-ss`, HLS `.m3u8` segments, `-reconnect` recovery, `loudnorm`) completely intact across both HTTP and SOCKS5 proxies without adding external proxy dependencies or piping hacks.

### Alternatives Considered
- **Pipe `yt-dlp -o -` into `ffmpeg -i pipe:0`**: Breaks FFmpeg input seeking (`-ss`), complicates stall/EOF recovery, and still does not solve SOCKS5 proxying for direct HTTP/HLS radio streams (User Story 6).
- **Third-party `socks-proxy-agent` / `proxy-chain` npm packages**: Still cannot make FFmpeg speak SOCKS5 directly without a local HTTP listener, while adding extra runtime dependencies.

---

## R3. Free Audio Sources, URL Routing & Upstream Pruning

### Findings
- Upstream `src/music/` contains 4 China-specific providers (`netease`, `qq`, `kugou`, `bilibili`), an embedded Koa sidecar manager (`api-server*.ts`), QQ managed session/login scripts, and a multi-stage Spotify/librespot integration (`src/music/spotify/*`).
- Upstream `src/web/api/` also mounts `spotify.ts`, `personal-music.ts`, `music-accounts.ts`, and `provider-scope.ts`, all dedicated to multi-account cookie pools for Chinese platforms and Spotify OAuth.
- Upstream `src/data/smart-playlists.ts` implements smart playlist rules (explicitly Out of Scope in `spec.md`).
- Upstream `src/bot/song-ref.ts` only recognizes NetEase, QQ, and Bilibili URLs — it does **not** recognize direct YouTube watch/short URLs, SoundCloud URLs, or direct HTTP/HLS radio stream URLs for `!play` / `!add`!

### Decision
- **Remove completely** (Constitution I, II, III):
  - Providers & services: `src/music/netease.ts`, `src/music/qq.ts`, `src/music/qq-login.ts`, `src/music/qq-session.ts`, `src/music/kugou.ts`, `src/music/bilibili.ts`, `src/music/api-server*.ts`, `src/music/cookie-normalize.ts`, `src/music/spotify/**`, `src/types/qq-music-api.d.ts`.
  - Obsolete web routes & data modules: `src/web/api/spotify.ts`, `src/web/api/personal-music.ts`, `src/web/api/music-accounts.ts`, `src/web/api/provider-scope.ts`, `src/data/smart-playlists.ts`.
  - Obsolete scripts: `scripts/qq_browser_login.py`, `scripts/qq_verify_entitlement.py`, `scripts/test_jdymusic_powershell.mjs`, `scripts/test_netease_ua_fix.mjs`.
  - Obsolete WebUI components: `BilibiliPartModal.vue`, `MusicAccountPool.vue`, `PersonalMusicAccount.vue`, `useSpotifySettings.ts`, and QR/SMS/VIP account sections inside `Settings.vue` and `Home.vue`.
  - All corresponding unit tests for deleted modules.
- **Pruned & clean `Platform` union**:
  ```ts
  export type Platform =
    | "youtube"
    | "soundcloud"
    | "stream"    // Direct HTTP/HLS audio streams, internet radio, and generic yt-dlp sites
    | "local"
    | "jellyfin"  // Optional self-hosted, disabled by default
    | "subsonic"; // Optional self-hosted, disabled by default
  ```
- **Shared `YtDlpRunner` (`src/music/ytdlp.ts`)**:
  - Centralizes binary discovery (`bin/yt-dlp[.exe]` then `PATH`), version/availability diagnostics, proxy flag injection (`--proxy`), and structured error classification (`ytdlp_missing`, `proxy_error`, `network_blocked`, `unsupported_url`).
  - Powers `YouTubeProvider` (default source, flag `-y`), `SoundCloudProvider` (`scsearchN:`, flag `-s`), and generic public URL extraction inside `StreamProvider` (`src/music/stream.ts`).
- **`StreamProvider` (`src/music/stream.ts`)**:
  - Handles pasted `http://` or `https://` URLs not matched by YouTube/SoundCloud:
    1. Rejects non-HTTP(S) schemes (`file:`, `ftp:`, `javascript:`).
    2. Checks if the URL is a direct audio/HLS/radio stream (known audio/playlist extensions `.mp3`, `.ogg`, `.opus`, `.flac`, `.aac`, `.m4a`, `.wav`, `.m3u8`, `.pls` OR lightweight HTTP `HEAD`/range probe returning `audio/*`, `application/ogg`, `application/vnd.apple.mpegurl`, `application/x-mpegurl`, or Icecast/Shoutcast headers). If direct, returns it directly for FFmpeg playback (with `duration: 0` for live radio).
    3. Otherwise delegates to `YtDlpRunner` (`--dump-single-json` / `--get-url -f bestaudio/best`) to support Bandcamp, Twitch, Vimeo, Mixcloud, and other public extractor sites.
- **Updated `parseSongRef` / `parsePlaylistRef` (`src/bot/song-ref.ts`)**:
  - Strips TeamSpeak `[URL]...[/URL]` BBCode.
  - Recognizes YouTube video URLs (`youtube.com/watch?v=`, `youtu.be/`, `music.youtube.com/watch?v=`, `youtube.com/shorts/`), YouTube playlists (`list=`), SoundCloud track/set URLs (`soundcloud.com/`, `on.soundcloud.com/`), and any general `http(s)://` URL (routed to `"stream"`).
- **Retain optional self-hosted adapters (`jellyfin`, `subsonic`)**:
  - Kept disabled by default (`enabledProviders: ["youtube", "soundcloud", "stream"]`), Chinese error messages translated to English, proxy-optional.

### Rationale
Consolidating all `yt-dlp` invocation into one runner prevents duplicated subprocess, timeout, and proxy logic across YouTube, SoundCloud, and generic sites, while removing ~30 files of dead Chinese/Spotify plumbing.

### Alternatives Considered
- **Separate `soundcloud-downloader` npm library**: Unnecessary fragility (SoundCloud client_id scraping frequently breaks); `yt-dlp` maintains active SoundCloud extractors and automatically inherits proxy routing.

---

## R4. Cross-Platform Runtime, Native Modules & Binary Tooling

### Findings
- Target runtimes: Node.js `>=22.12.0` (22 LTS and 24+) on Windows, Linux, and macOS.
- Upstream `src/audio/player.ts` contains Windows-only `shouldUsePowerShellDownload` / `playViaPowerShellDownload` specifically for NetEase's `jdymusic` CDN — dead code once NetEase is removed.
- Upstream `scripts/download-binaries.mjs` defaults to China's `cdn.npmmirror.com` and outputs Chinese messages.
- **Node 24 native module caveat**: Upstream `scripts/download-binaries.mjs` explicitly notes `@discordjs/opus@0.10.0` lacks prebuilt binaries for Node 24 (ABI 137). Meanwhile `@discordjs/opus@0.11.0` and `better-sqlite3@13.2.0` exist on npm, and `opusscript@0.1.1` provides a pure JS/WASM Opus encoder with the same 48kHz stereo 20ms frame contract.
- `better-sqlite3` is used across 9 well-tested data modules (`database.ts`, `users.ts`, `sessions.ts`, `permissions.ts`, `api-keys.ts`, `audit.ts`, `room-settings.ts`).

### Decision
- **Keep `better-sqlite3`** (zero risky DB rewrite; works cross-platform with prebuilds on Node 22 and 24).
- **Opus encoder resilience (`src/audio/encoder.ts`)**: Keep `@discordjs/opus` as primary encoder (checking latest compatible version during implementation), and evaluate/document `opusscript` WASM fallback only if `@discordjs/opus` fails to load on a platform/ABI without build tools so `npm start` never breaks unexpectedly on Node 24.
- **Remove Windows-only NetEase PowerShell downloader** from `src/audio/player.ts`.
- **Cross-platform binary resolution & setup (FR-015, FR-016)**:
  - Check `bin/yt-dlp[.exe]` then `PATH` for `yt-dlp`; check `bin/ffmpeg[.exe]`, `PATH`, then `ffmpeg-static` for `ffmpeg`.
  - Report startup binary health (and expose it in WebUI diagnostics) with clear English remediation instructions when missing or outdated.
  - Add a cross-platform `scripts/setup-ytdlp.mjs` (`npm run setup:ytdlp`) fetching the official GitHub release binary for the current OS/arch (`yt-dlp.exe`, `yt-dlp_linux`, `yt-dlp_linux_aarch64`, `yt-dlp_macos`) into `bin/` (respecting configured/env proxy).
  - Translate `scripts/check-native.mjs` to English and remove `cdn.npmmirror.com` China mirror default from binary helper scripts.
  - Provide thin optional startup wrappers: `run.bat` (Windows) and `run.sh` (Linux/macOS) invoking `npm start` (building first if `dist/` is absent), while `npm start` remains the canonical cross-platform command.

### Rationale
Eliminates every OS-specific code path and China mirror assumption while keeping cross-platform installation smooth on Windows, Linux, and macOS.

### Alternatives Considered
- **Migrate `better-sqlite3` to `node:sqlite`**: `node:sqlite` is still evolving across Node 22/24 and lacks identical synchronous transaction helpers used across 9 upstream modules; rewriting it adds churn with no user benefit.

---

## R5. Localhost WebUI Binding, Security & English-Only De-Localization

### Findings
- Upstream `src/web/server.ts` calls `server.listen(options.port)` (binding all interfaces) with default `webPort: 3000`.
- Empirical CJK audit of the repository found Chinese characters in 32 non-test backend files (`src/`) and 35 non-test frontend files (`web/src/`), with `Settings.vue` (365 lines) and `Search.vue` (54 lines) containing the bulk.
- `web/src/stores/player.ts`, `web/src/components/roomDiagnostics.ts`, and `src/bot/instance.ts` also return Chinese user-facing messages.
- Upstream `src/data/config.ts` defaults `locale: "zh"`.

### Decision
- Add `webHost` to `BotConfig` defaulting to `"127.0.0.1"` (overridable by `WEB_HOST` env var) and change default `webPort` to `19300` (overridable by `WEB_PORT` env var).
- Call `server.listen(options.port, options.host, ...)` and handle `EADDRINUSE` explicitly with a clear English error naming the occupied host/port and `webPort`/`WEB_PORT`.
- Keep admin login (`FirstRunSetup.vue` + `Login.vue` + cookie session + CSRF + security headers).
- Default `locale` to `"en"` everywhere (including `OpenProtocolManager`, which uses `"en"` command descriptions).
- Remove Chinese/Spotify/Personal-Account/Smart-Playlist UI sections and translate all remaining active `web/src/` views/components and `src/` user-facing replies/errors to concise English.
- Add an automated Vitest/script check verifying zero CJK characters (`[\u4e00-\u9fff]`) remain across active `web/src/` and user-facing reply modules in `src/` (SC-003).

### Rationale
Directly satisfies FR-005, FR-006, FR-012, and SC-003 while preserving UTF-8 rendering and search for Persian and international song titles.

---

## R6. Dependency Pruning (`package.json`)

### Findings
Static usage scan across `src/` revealed:
- **China-specific dependencies to remove**: `NeteaseCloudMusicApi`, `@sansenjian/qq-music-api`, `koa`, `@koa/router`, `koa-bodyparser`, `koa-static`.
- **Already-unused dead dependencies to remove**: `ts3-nodejs-library` (0 imports in `src/`), `yt-dlp-wrap` (0 imports in `src/`).
- **Retained core dependencies**: `@honeybbq/teamspeak`, `@discordjs/opus`, `better-sqlite3`, `express`, `cookie-parser`, `ws`, `bcryptjs`, `ffmpeg-static`, `pino`, `tweetnacl` (used by `src/ts-protocol/identity.ts`), `axios` (or native `fetch` — keep `axios` only where still used, e.g., Jellyfin/Subsonic/stream probes, or consolidate cleanly), `chalk`.

### Decision
Prune all 8 China-specific and unused packages from `package.json`, regenerate `package-lock.json` during implementation, and verify zero China-specific entries remain (SC-004).
