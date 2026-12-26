# Implementation Plan: Global TeamSpeak Music Bot

**Branch**: `001-global-music-bot` | **Date**: 2026-12-26 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/001-global-music-bot/spec.md`

## Summary

Fork and prune `ZHANGTIANYAO1/teamspeak-music-bot` (v1.18.1) into a lean, cross-platform, English-only TeamSpeak 3 & TeamSpeak 6 music bot for local use alongside a normal voice client. We preserve the proven headless protocol core (`@honeybbq/teamspeak`), real-time Opus audio pipeline (`src/audio`), multi-instance manager (`BotManager`), and room playback diagnostics, while:
1. Removing all China-specific music providers (NetEase, QQ, Kugou, Bilibili), embedded Koa API servers, QQ login scripts, multi-account cookie pools, smart playlists, and Spotify/librespot integrations.
2. Standardizing on free audio sources: **YouTube** (default), **SoundCloud**, **direct HTTP/HLS streams & generic `yt-dlp` URLs** (`stream`), and **local audio files** (with optional self-hosted Jellyfin/Subsonic kept disabled by default).
3. Adding **TeamSpeak Poke command support** (accepting commands with or without `!` and replying privately) strictly gated by a **Server Group Allow-list + per-bot User Allow-list** (TeamSpeak client UIDs).
4. Adding a **centralized HTTP/SOCKS5 proxy layer** (`src/net/proxy.ts`) with an in-process loopback HTTP-to-SOCKS5 tunnel so both `yt-dlp` and `FFmpeg` route 100% of outbound media traffic through HTTP or SOCKS5 with zero silent bypass.
5. Re-binding the English-only WebUI to `127.0.0.1:19300` by default, removing OS-specific runtime paths/China mirrors, and adding cross-platform binary checks and optional `run.bat`/`run.sh` convenience wrappers.

## Technical Context

**Language/Version**: TypeScript (Node.js `^22.12.0 || >=24.0.0`, ESM) + Vue 3 / Vite 6 (frontend)  
**Primary Dependencies**: `@honeybbq/teamspeak@1.0.0-beta.31`, `@discordjs/opus`, `better-sqlite3`, `express@5`, `ws`, `cookie-parser`, `bcryptjs`, `ffmpeg-static`, `pino`, `tweetnacl`, `axios`; external CLI `yt-dlp` (and optional system `ffmpeg`)  
**Storage**: SQLite (`data/tsmusicbot.db` via `better-sqlite3`, WAL mode) + atomic JSON config (`data/config.json`)  
**Testing**: Vitest 4 (`npm test`), Supertest (HTTP integration tests), `vue-tsc` + `tsc` (`npm run build`), plus automated CJK character gate  
**Target Platform**: Cross-platform desktop/local runtime (Windows, Linux, macOS) connecting to local or remote TS3/TS6 servers  
**Project Type**: Single-process Node.js web service + embedded Vue 3 SPA + headless TeamSpeak UDP voice client  
**Performance Goals**: `!play` / poke `play` to first audible audio `<= 5 s` on working direct/proxied connection; poke command acknowledgment `<= 2 s` (excluding upstream media fetch); steady 20 ms Opus frame pacing (`48 kHz` stereo)  
**Constraints**: Single Node process; loopback-only default bind (`127.0.0.1:19300`); zero China-specific runtime dependencies; zero CJK characters in active UI/chat strings; zero silent proxy bypass; no OS-specific runtime paths  
**Scale/Scope**: Personal/small-team TeamSpeak server (1 to a few concurrent bot instances on one machine, local admin WebUI, <= 1,000 tracks per queue)

## Constitution Check

*GATE: Evaluated before Phase 0 research and re-verified after Phase 1 design.*

| Principle / Constraint | Pre-Research Gate | Post-Design Status | Verification Notes |
| --- | --- | --- | --- |
| **I. Simplicity First** | PASS | PASS | Single Node process; deletes NetEase, QQ, Kugou, Bilibili, Spotify, embedded Koa servers, multi-account pools, and smart playlists outright instead of hiding behind flags. |
| **II. No China-Specific Runtime Dependencies** | PASS | PASS | Drops `NeteaseCloudMusicApi`, `@sansenjian/qq-music-api`, `koa*`, QQ Python scripts, and China CDN defaults; English-only UI/replies verified by automated CJK test. |
| **III. Free Sources Only** | PASS | PASS | YouTube (default), SoundCloud, direct HTTP/HLS & generic `yt-dlp` sites (`stream`), local audio; optional Jellyfin/Subsonic disabled by default; Spotify removed. |
| **IV. Proxy-Aware Networking** | PASS | PASS | Single `ProxyConfig` (HTTP/SOCKS5) applied across `yt-dlp`, FFmpeg (via loopback SOCKS5→HTTP bridge), and Node HTTP probes; fails loudly with zero direct fallback. |
| **V. Cross-Platform, Local-First** | PASS | PASS | Runs via `npm start` on Windows/Linux/macOS; deletes Windows-only `playViaPowerShellDownload`; binds `127.0.0.1:19300`; adds thin optional `run.bat` and `run.sh`. |
| **VI. Keep the Protocol Core Intact** | PASS | PASS | `src/ts-protocol` receives only an additive `sdkClient.on("poked", ...)` listener; `src/audio` retains Opus pacing/queue intact, adding only `-http_proxy` arg support and removing dead NetEase/Spotify hooks. |
| **VII. Tested Changes** | PASS | PASS | Obsolete provider tests deleted with modules; new unit/integration tests planned for poke parsing/auth, loopback SOCKS5 bridge, proxy fail-loud, SoundCloud/stream routing, and zero-CJK gate. |
| **VIII. Version Control Discipline** | PASS | PASS | Zero commits or pushes executed; `upstream` remote preserved; zero code changes made during planning. |
| **Additional Constraints** | PASS | PASS | MIT attribution retained; proxy/server secrets masked in API and omitted from logs; explicit `yt-dlp`/`ffmpeg` health diagnostics + `scripts/setup-ytdlp.mjs`. |

**Gate Result**: **ALL PASS** (0 violations).

## Project Structure

### Documentation (this feature)

```text
specs/001-global-music-bot/
├── plan.md                         # This file (/speckit-plan output)
├── research.md                     # Phase 0 technical decisions & findings
├── data-model.md                   # Phase 1 config, SQLite schema, entities & states
├── quickstart.md                   # Phase 1 cross-platform setup & validation guide
├── checklists/
│   └── requirements.md             # Spec quality checklist (16/16 passing)
├── contracts/
│   ├── teamspeak-commands.md       # Chat, private message, and poke command contract
│   └── http-ws-api.md              # Localhost REST API and WebSocket contract
└── tasks.md                        # Phase 2 output (/speckit-tasks)
```

### Source Code (repository root)

```text
ts-music-bot/
├── package.json                    # [MODIFY] Prune 8 China/unused deps; add setup:ytdlp script
├── run.bat                         # [ADD] Thin optional Windows launcher -> npm start
├── run.sh                          # [ADD] Thin optional Linux/macOS launcher -> npm start
├── scripts/
│   ├── check-native.mjs            # [MODIFY] Translate output to English
│   ├── download-binaries.mjs       # [MODIFY] Remove China mirror default & Chinese strings
│   ├── setup-ytdlp.mjs             # [ADD] Cross-platform optional yt-dlp installer into bin/
│   ├── enable-encrypted-voice.mjs  # [KEEP] Unchanged
│   ├── check-encrypted-voice.mjs   # [KEEP] Unchanged
│   └── (qq_*.py, test_jdymusic*, test_netease*) # [DELETE]
├── src/
│   ├── index.ts                    # [MODIFY] Remove China/Spotify/apiServer wiring; init ProxyRuntime + binary checks
│   ├── net/
│   │   ├── proxy.ts                # [ADD] ProxyConfig runtime + pure-Node loopback HTTP→SOCKS5 bridge
│   │   └── proxy.test.ts           # [ADD] Unit tests with local mock HTTP & SOCKS5 servers
│   ├── ts-protocol/
│   │   ├── client.ts               # [MODIFY] Minimal additive "poked" event listener + TS3PokeEvent
│   │   └── (rest of ts-protocol/)  # [KEEP] Protocol detect, voice, HTTP query, open-protocol (default "en")
│   ├── audio/
│   │   ├── player.ts               # [MODIFY] Pass -http_proxy from ProxyRuntime; remove NetEase PowerShell & Spotify hooks
│   │   ├── encoder.ts              # [KEEP] Opus 48kHz stereo encoder (verify Node 24 compat)
│   │   ├── queue.ts                # [KEEP] Queue engine (remove dead platform refs / Chinese comments)
│   │   └── ffmpeg-diagnostics.ts   # [MODIFY] Add proxy/binary failure classification in English
│   ├── music/
│   │   ├── provider.ts             # [MODIFY] Clean Platform union & English PlayFailure codes/messages
│   │   ├── ytdlp.ts                # [ADD] Shared yt-dlp runner (bin/ + PATH check, proxy arg, error classifier)
│   │   ├── youtube.ts              # [MODIFY] Use YtDlpRunner; support playlist & direct watch/short URLs
│   │   ├── soundcloud.ts           # [ADD] SoundCloudProvider via YtDlpRunner (scsearch + track/set URLs)
│   │   ├── stream.ts               # [ADD] Direct HTTP/HLS radio + generic public yt-dlp URL provider
│   │   ├── local.ts                # [KEEP/MODIFY] Translate error strings to English
│   │   ├── jellyfin.ts             # [KEEP/MODIFY] Optional (disabled by default); English errors
│   │   ├── subsonic.ts             # [KEEP/MODIFY] Optional (disabled by default); English errors
│   │   ├── auth.ts                 # [MODIFY] Retain only optional Jellyfin persistence
│   │   └── (netease, qq*, kugou, bilibili, api-server*, cookie-normalize, spotify/) # [DELETE]
│   ├── bot/
│   │   ├── commands.ts             # [MODIFY] Add parsePokeCommand + allow-list authorization (groups + UIDs)
│   │   ├── song-ref.ts             # [MODIFY] Recognize YouTube, SoundCloud, and general HTTP(S) stream URLs
│   │   ├── instance.ts             # [MODIFY] Wire "poked" handler, YouTube default, English replies; remove China/Spotify
│   │   ├── manager.ts              # [MODIFY] Prune removed providers; thread ProxyRuntime & per-bot allow-lists
│   │   └── (auto-pause, listening, profile, voice-ducking, text-chunk, url-retry) # [KEEP/MODIFY] English messages
│   ├── data/
│   │   ├── config.ts               # [MODIFY] Add webHost ("127.0.0.1"), webPort (19300), proxy; default YouTube; prune China/Spotify
│   │   ├── database.ts             # [MODIFY] Add allowed_groups & allowed_users migration on bot_instances; drop dead queries
│   │   └── (users, sessions, permissions, api-keys, audit, avatars, room-settings) # [KEEP]
│   │   └── smart-playlists.ts      # [DELETE]
│   └── web/
│       ├── server.ts               # [MODIFY] Bind (port, host) with EADDRINUSE clarity; remove deleted routers; expose binary health
│       ├── websocket.ts            # [KEEP]
│       └── api/
│           ├── bot.ts              # [MODIFY] Expose/validate proxy settings + proxy test + per-bot allow-lists; English errors
│           ├── music.ts            # [MODIFY] YouTube/SoundCloud/Stream/Local search + /resolve-url; English errors
│           ├── player.ts           # [MODIFY] Default YouTube, /play-url; English errors
│           ├── auth.ts             # [MODIFY] Prune QR/SMS/China login routes; keep source availability status
│           └── (spotify, personal-music, music-accounts, provider-scope) # [DELETE]
└── web/src/
    ├── router/index.ts             # [KEEP/MODIFY] Clean routes
    ├── views/                      # [MODIFY] English-only rewrite; add Proxy & Allow-list controls in Settings.vue; URL input in Search.vue
    ├── components/                 # [MODIFY] English-only; delete BilibiliPartModal, ListeningTools, MusicAccountPool, PersonalMusicAccount
    ├── composables/                # [MODIFY] Delete useSpotifySettings.ts
    └── stores/                     # [MODIFY] Update SourceTabs/player defaults to YouTube/SoundCloud/Stream/Local
```

**Structure Decision**: Preserve the existing monorepo layout (`src/` backend + `web/` Vue 3 SPA + `scripts/`) from the upstream fork so diffs stay reviewable, upstream protocol updates remain easy to inspect, and `npm run build` / `npm test` keep working with zero build-system overhaul.

## Key Design Decisions (Cross-Referenced)

1. **Poke Handling & Access Control** — See [research.md §R1](./research.md#r1-teamspeak-poke-event--authorization-pipeline) and [teamspeak-commands.md](./contracts/teamspeak-commands.md). Uses `@honeybbq/teamspeak`'s native `"poked"` event, optional `!` prefix parsing, per-bot `allowedUsers` (TS UIDs) + `allowedGroups` merged with global `adminGroups`, fail-closed default, and private chunked replies.
2. **Unified Proxy Layer (HTTP + SOCKS5)** — See [research.md §R2](./research.md#r2-centralized-http--socks5-proxy-architecture-zero-silent-bypass) and [data-model.md §1](./data-model.md#proxyconfig). Routes `yt-dlp` via `--proxy`, FFmpeg via `-http_proxy` (direct for HTTP, or through our pure-Node loopback HTTP→SOCKS5 bridge for SOCKS5), and Node probes via the same bridge; fails loudly on proxy error with zero direct fallback.
3. **Free Sources & URL Routing** — See [research.md §R3](./research.md#r3-free-audio-sources-url-routing--upstream-pruning) and [http-ws-api.md §3](./contracts/http-ws-api.md#3-music-sources--search-apimusic). Shared `YtDlpRunner` serves YouTube (default), SoundCloud (`-s`), and generic public sites, paired with direct HTTP/HLS stream detection in `StreamProvider` and retained local file uploads.
4. **Cross-Platform Startup & De-Localization** — See [research.md §R4–R6](./research.md#r4-cross-platform-runtime-native-modules--binary-tooling) and [quickstart.md](./quickstart.md). Default bind `127.0.0.1:19300`, English-only UI/replies with automated zero-CJK regression test, explicit `yt-dlp`/`ffmpeg` diagnostics, and optional thin `run.bat`/`run.sh`.

## Complexity Tracking

No Constitution violations require justification.

| Design Note | Why Chosen | Simpler Alternative Rejected Because |
| --- | --- | --- |
| Pure-Node loopback HTTP→SOCKS5 bridge (`src/net/proxy.ts`, ~100 LOC, zero external deps) | FFmpeg does not natively support SOCKS5; the bridge lets FFmpeg seek, play HLS radio, and reconnect over SOCKS5 identically to HTTP proxies with zero silent bypass. | Piping `yt-dlp -o - \| ffmpeg -i pipe:0` breaks seeking (`-ss`) and fails to proxy direct HTTP/HLS radio streams (User Story 6). |
