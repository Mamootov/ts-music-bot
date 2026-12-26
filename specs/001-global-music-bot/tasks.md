# Tasks: Global TeamSpeak Music Bot

**Input**: Design documents from `/specs/001-global-music-bot/`  
**Prerequisites**: `plan.md` (required), `spec.md` (required for user stories), `research.md`, `data-model.md`, `contracts/teamspeak-commands.md`, `contracts/http-ws-api.md`, `quickstart.md`  
**Tests**: Automated Vitest unit and Supertest integration tests are INCLUDED per Constitution Principle VII ("Tested Changes"), `SC-003` (zero-CJK regression gate), `SC-004` (zero China-specific packages), and `SC-005` (100% test pass + clean production build). When a module, provider, or UI feature is removed, its dedicated tests are deleted in the same task.

**Organization**: Tasks are grouped by user story (in priority order `P1` → `P2` → `P3`) to enable independent implementation and verification of each increment.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (strictly disjoint files, no unmet dependencies on incomplete tasks in the same wave)
- **[Story]**: Which user story this task belongs to (`[US1]`–`[US6]`; omitted for Setup, Foundational, and Polish phases)
- Every task names exact repository file paths and quotes `data-model.md` / contract constraints verbatim

## Path Conventions

- **Backend**: `src/` (TypeScript ESM, compiled to `dist/` via `tsc`; colocated Vitest tests `*.test.ts`)
- **Frontend**: `web/src/` + `web/index.html` + `web/vite.config.ts` (Vue 3 / Vite 6 SPA, built to `web/dist/`)
- **Scripts & Launchers**: `scripts/`, plus root `run.bat` and `run.sh`

---

## Phase 1: Setup (Pruning China/Spotify Bloat & Cross-Platform Tooling)

**Purpose**: Strip all China-specific runtime dependencies, paid Spotify backend integrations, dead upstream sidecars, China helper scripts, and Chinese script strings so Phase 2 starts from a clean, lean repository footprint (`FR-001`, `FR-002`, `SC-004`). Frontend component deletions (`BilibiliPartModal.vue`, `MusicAccountPool.vue`, `PersonalMusicAccount.vue`, `useSpotifySettings.ts`) are intentionally paired with their importers in Phase 6 (`T042`, `T044`) so `npm run build` (`tsc && npm run build:web`) stays green from the Phase 2 checkpoint onward.

- [X] T001 Prune the 8 China-specific and unused dependencies (`NeteaseCloudMusicApi`, `@sansenjian/qq-music-api`, `koa`, `@koa/router`, `koa-bodyparser`, `koa-static`, `ts3-nodejs-library`, `yt-dlp-wrap`) from `package.json`, remove dead `ts3-nodejs-library` transitive entries (`cpu-features@0.0.10`, `ssh2@1.17.0`) from `"allowScripts"`, update `"description"` to English, add `"setup:ytdlp": "node scripts/setup-ytdlp.mjs"` under `"scripts"`, and regenerate `package-lock.json` via `npm install`
- [X] T002 [P] Delete China-specific music providers, embedded Koa API sidecar, cookie normalizer, type declaration, and their dedicated tests: `src/music/netease.ts`, `src/music/netease.test.ts`, `src/music/netease-playlist-budget.test.ts`, `src/music/qq.ts`, `src/music/qq.test.ts`, `src/music/qq-login.ts`, `src/music/qq-login.test.ts`, `src/music/qq-session.ts`, `src/music/qq-session.test.ts`, `src/music/kugou.ts`, `src/music/kugou.test.ts`, `src/music/bilibili.ts`, `src/music/bilibili.test.ts`, `src/music/api-server.ts`, `src/music/api-server.test.ts`, `src/music/api-server-child.ts`, `src/music/api-server-runtime.ts`, `src/music/api-server-runtime.test.ts`, `src/music/cookie-normalize.ts`, `src/music/cookie-normalize.test.ts`, and `src/types/qq-music-api.d.ts`
- [X] T003 [P] Delete paid Spotify/librespot integration (`src/music/spotify/backend.ts`, `src/music/spotify/backend-select.ts`, `src/music/spotify/backend-select.test.ts`, `src/music/spotify/binary.ts`, `src/music/spotify/binary.test.ts`, `src/music/spotify/connect-api.ts`, `src/music/spotify/connect-api.test.ts`, `src/music/spotify/controller.ts`, `src/music/spotify/controller.test.ts`, `src/music/spotify/go-librespot.ts`, `src/music/spotify/go-librespot.test.ts`, `src/music/spotify/go-librespot-api.ts`, `src/music/spotify/go-librespot-api.test.ts`, `src/music/spotify/go-librespot-config.ts`, `src/music/spotify/go-librespot-config.test.ts`, `src/music/spotify/provider.ts`, `src/music/spotify/provider.test.ts`, `src/music/spotify/rust-librespot.ts`, `src/music/spotify/rust-librespot.test.ts`, `src/music/spotify/spotify-oauth.ts`, `src/music/spotify/spotify-oauth.test.ts`, `src/music/spotify/webapi.ts`, `src/music/spotify/webapi.test.ts`), obsolete multi-account/Spotify routers (`src/web/api/spotify.ts`, `src/web/api/spotify.test.ts`, `src/web/api/personal-music.ts`, `src/web/api/personal-music.test.ts`, `src/web/api/music-accounts.ts`, `src/web/api/music-accounts.test.ts`, `src/web/api/provider-scope.ts`, `src/web/api/provider-scope.test.ts`), and `src/data/smart-playlists.ts`
- [X] T004 [P] Delete standalone obsolete China helper scripts and upstream China scratch files: `scripts/qq_browser_login.py`, `scripts/qq_verify_entitlement.py`, `scripts/test_jdymusic_powershell.mjs`, `scripts/test_netease_ua_fix.mjs`, `test-integration.ts`, `test-visible.ts`, and `pr57.diff`
- [X] T005 [P] Translate `scripts/check-native.mjs` output to English-only and update `scripts/download-binaries.mjs` to remove the `cdn.npmmirror.com` China mirror default and all Chinese strings

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Update shared domain contracts, configuration, SQLite schema, audio/retry core, and strip dead imports/routes across the backend so the pruned codebase passes `npx tsc --noEmit`, `npm run build`, and `npm test` before any user story implementation begins.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete.

- [X] T006 Update `src/music/provider.ts` to set `Platform = "youtube" | "soundcloud" | "stream" | "local" | "jellyfin" | "subsonic"`, replace `PlayFailureCode` with `"ytdlp_missing" | "ffmpeg_missing" | "proxy_error" | "network_blocked" | "unsupported_url" | "source_disabled" | "not_found" | "unknown"`, remove `RISK_CONTROL_CODE`, `RiskControlError`, `playbackRequestFailure`, and NetEase/QQ `vip`/Chinese comments, and update `toPlayFailure` to return concise English failure messages
- [X] T007 [P] Simplify `src/music/auth.ts` (`CookieStore`) to retain only `"jellyfin"` credential persistence (removing `cookie-normalize` and `qq-session` imports and Chinese comments) and update `src/music/auth.test.ts` (depends on T006)
- [X] T008 [P] Update `src/data/config.ts` and `src/data/config.test.ts` per `data-model.md §1`: add `webHost: string` (default `"127.0.0.1"`, non-empty bind address, env override `WEB_HOST`); change `webPort: number` default to `19300` (integer `1..65535`, env override `WEB_PORT`); fix `locale` to `"en"` (English-only WebUI & replies); retain `theme` (`"dark" | "light"`, default `"dark"`), `commandPrefix` (non-empty trimmed string, length `1..8`, default `"!"`), `commandAliases` (default `{ p: "play", s: "skip", n: "next" }`), `adminGroups: number[]` (non-negative integers, default `[]`), `autoPauseOnEmpty: boolean` (strict boolean, default `false`), `voiceDucking: { enabled: boolean; volumePercent: number }` (`volumePercent` finite `0..100`, default `{ enabled: false, volumePercent: 30 }`), `idleTimeoutMinutes: number` (non-negative number, `0` = disabled, default `0`), `localAudioEnabled: boolean` (strict boolean, default `true`), `savedQueuesEnabled: boolean` (strict boolean, default `false`), `playKeepsQueue: boolean` (strict boolean, default `false`), `playUrlRetries: number` (integer `0..5`, default `2`), `publicUrl: string` (default `""`, optional share-link origin), `trustProxy: boolean` (default `false`); add `ProxyConfig` (`enabled: boolean` strict boolean default `false`, `protocol: "http" | "socks5"` default `"http"`, `host: string` trimmed hostname or IP required non-empty when `enabled === true` default `""`, `port: number` integer `1..65535` required valid when `enabled === true` default `7890`, `username: string` optional default `""`, `password: string` write-only secret never returned raw in REST GET and never logged default `""`); set `GATEABLE_PROVIDERS = ["youtube", "soundcloud", "stream", "jellyfin", "subsonic"]`, default `enabledProviders: ["youtube", "soundcloud", "stream"]`, `defaultPlatform: GateableProvider | null` defaulting to `null` (must be in `enabledProviders` if non-null; falls back to `"youtube"` in `defaultPlatform()`), `audioQuality: { jellyfin: "direct", subsonic: "direct" }`, and optional `jellyfin`/`subsonic` configs (inactive unless listed in `enabledProviders`); remove `neteaseApiPort`, `qqMusicApiPort`, `perUserMusicAccounts`, and `spotify` (depends on T006)
- [X] T009 [P] Update `src/data/database.ts` and `src/data/database.test.ts` per `data-model.md §2`: extend `BotInstance` with `allowedGroups: number[]` (JSON array of non-negative TS Server Group IDs, default `[]`) and `allowedUsers: string[]` (JSON array of trimmed, unique TeamSpeak client UIDs, default `[]`) alongside existing constraints (`name`/`serverAddress`/`nickname` non-empty, `serverPort` default `9987` integer `1..65535`, `serverProtocol` `"" | "ts3" | "ts6"`, `volume` integer `0..100` default `75`, `play_mode` `"seq" | "loop" | "random" | "rloop"` default `"seq"`); add non-destructive `migrateSchema` columns `allowed_groups TEXT NOT NULL DEFAULT '[]'` and `allowed_users TEXT NOT NULL DEFAULT '[]'` on `bot_instances`; persist/hydrate both fields in `saveBotInstance`/`getBotInstances`; update `ensureGuestUser` so a legacy Chinese guest row migrates to `GUEST_USERNAME` (`"Guest"`); remove unused music-account pool and per-user cookie methods while leaving legacy tables untouched on disk (depends on T006)
- [X] T010 [P] Clean `src/audio/player.ts`, `src/audio/queue.ts`, `src/audio/ffmpeg-diagnostics.ts`, and `src/bot/url-retry.ts` while preserving Opus encoding (`src/audio/encoder.ts`), 20 ms frame pacing, and queue mechanics intact (`FR-018`): remove Windows-only `shouldUsePowerShellDownload`/`playViaPowerShellDownload`, Bilibili header/seek branches, NetEase `music.126.net`/`music.163.com` header branch, and dead Spotify `playPcmStream`/`detachExternalStream`/`externalMode` code from `src/audio/player.ts`; add cross-platform `bin/ffmpeg[.exe]` → `PATH` → `ffmpeg-static` resolution and `getFfmpegStatus()` returning `{ available: boolean, path?: string, version?: string, hint?: string }` (hint `"FFmpeg is not installed or not found. Install FFmpeg on PATH or place it in the bin/ folder."`); add optional `httpProxyUrl?: string | null` parameter to `buildFfmpegArgs` and `AudioPlayer.play()` (persisted in `this.currentHttpProxyUrl` so `seek()` never drops `-http_proxy`, emitting `-http_proxy <url>` and stripping conflicting `NO_PROXY`/`no_proxy` env vars for non-loopback HTTP(S) inputs, and preventing 30 s `-reconnect_on_http_error` retry loops when a proxy fails); add English failure classification scaffolding in `src/audio/ffmpeg-diagnostics.ts` (inspecting raw stderr lines for proxy/network error markers before URL redaction so `getTail()` still omits URLs/credentials); remove dead platform/risk-control refs from `src/audio/queue.ts` and `src/bot/url-retry.ts`; update `src/audio/player.test.ts`, `src/audio/queue.test.ts`, `src/audio/ffmpeg-diagnostics.test.ts`, and `src/bot/url-retry.test.ts` (depends on T006)
- [X] T011 [P] Remove deleted platform references and translate all user-facing strings to English across retained optional providers and shared core modules: `src/music/local.ts`, `src/music/local.test.ts`, `src/music/jellyfin.ts`, `src/music/jellyfin.test.ts`, `src/music/subsonic.ts`, `src/music/subsonic.test.ts`, `src/bot/listening.ts`, `src/bot/profile.ts`, `src/bot/profile.test.ts`, `src/ts-protocol/open-protocol.ts` (default locale `"en"`), `src/ts-protocol/open-protocol.test.ts`, and `src/data/users.ts` (change `GUEST_USERNAME` from the legacy Chinese guest label to `"Guest"` and update `src/data/sessions.test.ts` and `src/web/middleware/requireAuth.test.ts`) (depends on T006)
- [X] T012 Strip removed China/Spotify provider imports, Personal FM (`startFm`), parameters, and dead branches from `src/bot/instance.ts` and `src/bot/manager.ts` (plumbing per-bot `allowedGroups`/`allowedUsers` through `CreateBotParams`, `BotManager`, and `BotInstanceOptions`, keeping multi-instance lifecycle and `youtube`/`local`/optional `jellyfin`/`subsonic` slots), and update `src/bot/manager.test.ts`, `src/bot/instance.test.ts`, `src/bot/instance-recovery.test.ts`, `src/bot/room-playback.test.ts`, and `src/bot/voice-failure.test.ts` (depends on T006–T011)
- [X] T013 Strip removed China/Spotify/personal-music/music-accounts/provider-scope/smart-playlist/recap routers, dead `/bilibili/popular`, `/bilibili/parts`, `/fm`, `/room/smart*`, and `/room/recap` endpoints, and deleted provider arguments from `src/web/server.ts`, `src/web/api/room.ts`, `src/web/api/auth.ts`, `src/web/api/bot.ts`, `src/web/api/music.ts`, `src/web/api/player.ts`, `src/web/api/favorites.ts`, and `src/index.ts`, and update affected existing tests (deleting the obsolete `describe("smart playlists")` and recap test suites from `src/web/api/room.test.ts` and updating fixtures in `src/web/api/auth.test.ts`, `src/web/api/bot.test.ts`, `src/web/api/music.test.ts`, `src/web/api/play-artist.test.ts`, `src/web/api/play-history.test.ts`, `src/web/api/saved-queues.test.ts`, `src/web/api/permissions-enforcement.test.ts`, `src/web/api/temporary-dj.test.ts`) so `npx tsc --noEmit`, `npm run build`, and `npm test` all pass (depends on T012)

**Checkpoint**: Foundation ready — zero China/Spotify code compiles in the backend, `npx tsc --noEmit`, `npm run build` (backend + frontend), and `npm test` all pass, and user story implementation can begin.

---

## Phase 3: User Story 1 - Cross-Platform Local Launch & First YouTube Playback (Priority: P1) 🎯 MVP

**Goal**: Enable the operator on Windows, Linux, or macOS to start the bot locally (`npm start` or optional `run.bat`/`run.sh`), inspect `yt-dlp` and `ffmpeg` binary health with clear English remediation hints, connect to a TS3 or TS6 server as a separate headless identity (with multi-instance support intact and clear English failure reporting for unreachable server, wrong server/channel password, or duplicate identity), and play YouTube tracks by search query or direct YouTube URL (`!play <query or URL>`).

**Independent Test**: Run `npm start` (or `run.bat`/`run.sh`), verify `GET /api/health` on `http://127.0.0.1:19300` reports `binaries.ffmpeg` and `binaries.ytdlp` status, start a bot instance against a TS3/TS6 server, issue `!play <query>` and `!play <youtube URL>`, confirm YouTube resolves by default, and confirm missing `yt-dlp`/`ffmpeg` or TS auth/duplicate-identity failures surface clear English remediation messages instead of silent empty results.

### Tests for User Story 1 ⚠️

> **NOTE: Write these tests FIRST, ensure they FAIL before implementing T018–T023.**

- [X] T014 [P] [US1] Create `src/music/ytdlp.test.ts` covering `bin/yt-dlp[.exe]` vs `PATH` binary resolution, `getStatus()` returning `{ available, path?, version?, hint? }`, non-caching of missing-binary failures so newly installed binaries are detected without restart, and stderr classification into `SongUrlUnavailable` codes (`ytdlp_missing`, `network_blocked`, `not_found`, `unsupported_url`)
- [X] T015 [P] [US1] Create `src/music/youtube.test.ts` covering `YouTubeProvider` keyword search (`ytsearchN:` with offset slicing), direct video detail & audio URL resolution, YouTube playlist extraction, and propagation of `SongUrlUnavailable` errors (missing `yt-dlp`, blocked network) instead of returning silent empty results
- [X] T016 [P] [US1] Rewrite `src/bot/song-ref.test.ts` to assert TeamSpeak `[URL]...[/URL]` BBCode stripping, YouTube watch (`youtube.com/watch?v=`), short (`youtu.be/`), YouTube Music (`music.youtube.com/watch?v=`), Shorts (`youtube.com/shorts/`), YouTube playlist (`list=`), `id <id>`/`id:<id>`, and `#N` selection tokens, while verifying removed NetEase/QQ/Bilibili URLs are no longer matched as Chinese platforms
- [X] T017 [P] [US1] Create `src/bot/connection-errors.test.ts` verifying clear English error classification and safe offline recovery (no process crash or silent infinite reconnect loop) for unreachable TeamSpeak server, wrong server or channel password, and duplicate bot identity already connected (`spec.md` Edge Cases)

### Implementation for User Story 1

- [X] T018 [P] [US1] Create shared `YtDlpRunner` in `src/music/ytdlp.ts` implementing cross-platform `bin/yt-dlp.exe` / `bin/yt-dlp` → `PATH` discovery, `getStatus(): Promise<BinaryStatus>` (hint: `"yt-dlp is not installed or not found. Run 'npm run setup:ytdlp' or place yt-dlp in the bin/ folder."`), `run(args, options)` with optional proxy argument provider hook, and structured English error classification (`ytdlp_missing`, `proxy_error`, `network_blocked`, `unsupported_url`, `not_found`)
- [X] T019 [P] [US1] Refactor `src/bot/song-ref.ts` to delete NetEase/QQ/Bilibili URL parsers and Chinese share-short-link helpers (`findShareShortLink`/`resolveShareLink`), strip `[URL]...[/URL]` BBCode in `parseSongRef` and `parsePlaylistRef`, and parse YouTube video URLs (`youtube.com/watch?v=`, `youtu.be/`, `music.youtube.com/watch?v=`, `youtube.com/shorts/`) and YouTube playlists (`list=`)
- [X] T020 [US1] Refactor `src/music/youtube.ts` (`YouTubeProvider`) to delegate all subprocess calls to `YtDlpRunner` (injectable via constructor for tests), support keyword search, direct watch/short video detail & stream URL extraction, and playlist loading, and propagate typed `SongUrlUnavailable` errors instead of swallowing them (depends on T018)
- [X] T021 [US1] Wire the single shared `YtDlpRunner` and `YouTubeProvider` (eliminating all 3 standalone `new YouTubeProvider()` instantiations in `src/bot/manager.ts`, `src/web/api/music.ts`, and `src/web/api/auth.ts`) across `src/index.ts`, `src/bot/manager.ts`, `src/bot/instance.ts`, `src/web/server.ts`, `src/web/api/bot.ts`, `src/web/api/room.ts`, `src/web/api/music.ts`, and `src/web/api/auth.ts`; classify and surface clear English failure messages for unreachable server, wrong server/channel password, and duplicate bot identity collision without silent infinite loops; log startup `ffmpeg` + `yt-dlp` `BinaryStatus` and `http://${config.webHost}:${config.webPort}` in `src/index.ts`; bind `server.listen(options.port, options.host)` using `config.webHost` (`127.0.0.1`) and `config.webPort` (`19300`) and expose `binaries: { ffmpeg, ytdlp }` on `GET /api/health` in `src/web/server.ts` (depends on T018, T019, T020)
- [X] T022 [P] [US1] Create cross-platform `scripts/setup-ytdlp.mjs` downloading the official GitHub release binary for the active OS/architecture (`yt-dlp.exe`, `yt-dlp_linux`, `yt-dlp_linux_aarch64`, `yt-dlp_macos`) into `bin/` (applying `chmod 0o755` on Unix, respecting `HTTPS_PROXY`/`HTTP_PROXY` or saved `data/config.json` proxy, and printing concise English progress/verification output)
- [X] T023 [P] [US1] Create thin optional convenience launchers `run.bat` (Windows) and `run.sh` (Linux/macOS) that build if `dist/index.js` is absent and execute `npm start`, and clean Chinese strings, China mirror (`npmmirror.com`) / `jdymusic` PowerShell blocks, and stale `http://localhost:3000` URLs (updating to `http://127.0.0.1:19300`) in `scripts/start.bat`, `scripts/setup.bat`, `scripts/setup.sh`, and `scripts/install.sh`

**Checkpoint**: User Story 1 (MVP) is complete and independently testable — `npm test && npm run build` pass, the bot starts locally on Windows/Linux/macOS bound to `127.0.0.1:19300`, reports `ffmpeg`/`yt-dlp` health, connects to TS3/TS6, and plays YouTube tracks by query or URL.

---

## Phase 4: User Story 2 - TeamSpeak Chat Playback Control (Priority: P1)

**Goal**: Deliver full, English-only TeamSpeak channel chat and private message playback control (`!play`/`!p`, `!add`, `!playnext`/`!pn`, `!search`/`!find`, `!skip`/`!next`/`!s`/`!n`, `!prev`, `!pause`, `!resume`, `!stop`, `!clear`, `!remove`, `!queue`/`!list`, `!now`, `!vol`, `!mode`, `!move`, `!playlist`, `!vote`, `!help`, and optional `!save`/`!load`/`!queues`) with clean allow-list admin gating and zero Chinese replies.

**Independent Test**: Execute automated chat command tests covering channel chat (`targetMode = 2`) and private message (`targetMode = 1`) for every supported command, volume range validation (`0..100`), admin-command allow-list gating, opt-in empty-channel auto-pause behavior (`FR-017`), and standardized English error replies with zero CJK characters.

### Tests for User Story 2 ⚠️

> **NOTE: Write these tests FIRST, ensure they FAIL before implementing T026–T027.**

- [X] T024 [P] [US2] Expand `src/bot/commands.test.ts` to verify default aliases (`p`, `s`, `n`, `pn`, `find`, `list`), source flags (`-y`, `-s`, `-j`, `-u`), `isPokeAllowed(invokerUid, invokerGroups, effectivePokeGroups, allowedUsers)` (UID exact match, group ID string/number match, fail-closed when all poke allow-lists are empty), and `canRunCommand` for channel admin commands (`stop`, `clear`, `remove`, `move`, `vol`, `mode`) gated solely by `config.adminGroups` (remaining open to channel members when `config.adminGroups` is empty even if per-bot poke allow-lists are populated)
- [X] T025 [P] [US2] Create `src/bot/chat-commands.test.ts` testing channel chat (`targetMode = 2`) and private message (`targetMode = 1`) execution for `!play`/`!p`, `!add`, `!playnext`, `!search`, `!skip`/`!next`, `!prev`, `!pause`, `!resume`, `!stop`, `!clear`, `!remove`, `!queue`, `!now`, `!vol` (`0..100` valid + out-of-range hint), `!mode` (`seq | loop | random | rloop`), `!move`, `!vote`, `!help`, disabled saved-queues message (`"Saved queues are disabled in settings."`), private-message authorization (allowing channel occupants or poke-allow-listed users, and denying out-of-channel non-allow-listed users including fail-closed on `getClientsInChannel` error), standardized error messages (`contracts/teamspeak-commands.md §4`), and zero CJK characters in every emitted reply

### Implementation for User Story 2

- [X] T026 [US2] Implement `isPokeAllowed(invokerUid, invokerGroups, effectivePokeGroups, allowedUsers)` in `src/bot/commands.ts` (trimmed UID exact match checked first, then normalized server-group ID intersection against `bot.allowedGroups ∪ config.adminGroups`, returning `false` when all lists are empty) and keep `canRunCommand` gating channel admin commands (`stop`, `clear`, `remove`, `move`, `vol`, `mode`) strictly by `config.adminGroups` (open to channel members when `config.adminGroups` is empty, decoupled from per-bot poke allow-lists per `contracts/teamspeak-commands.md §2`)
- [X] T027 [US2] Rewrite all TeamSpeak chat command handlers, `!help` text, source flag mapping (`-y`, `-s`, `-j`, `-u`; default YouTube), `!vol <0-100>` validation, private-message permission check (allow channel occupants OR `isPokeAllowed`, failing closed if channel lookup fails), `COMMAND_DENIED_MESSAGE` (`"Access denied. This command requires an allowed server group."`), and standardized error replies (`contracts/teamspeak-commands.md §4`) to English-only in `src/bot/instance.ts`, preserving existing optional empty-channel `autoPauseOnEmpty` behavior (`FR-017`) (depends on T026)

**Checkpoint**: User Stories 1 AND 2 both work independently — channel chat and private messages provide complete English playback control.

---

## Phase 5: User Story 3 - Poke Command Control (Priority: P2)

**Goal**: Handle incoming TeamSpeak client pokes as bot commands (accepting both unprefixed `play <query>` and prefixed `!skip`), strictly restricted to users in the bot's User Allow-list (TeamSpeak client UIDs) or `bot.allowedGroups ∪ config.adminGroups` (failing closed when both are empty), replying privately in chunked English messages (`FR-009`, `FR-010`, `SC-006`).

**Independent Test**: Dispatch synthetic `"poked"` events through `TS3Client` and `BotInstance` covering fail-closed empty lists, UID allow-list match (no `getClientServerGroups` round-trip), server-group allow-list match (including off-channel users), prefixed and unprefixed commands, empty/unknown poke usage hints, truncated pokes (`>= 96` chars), self-poke ignore, and REST CRUD persistence + live update of `allowedGroups`/`allowedUsers`.

### Tests for User Story 3 ⚠️

> **NOTE: Write these tests FIRST, ensure they FAIL before implementing T031–T034.**

- [X] T028 [P] [US3] Create `src/ts-protocol/client-poke.test.ts` verifying `TS3Client` binds `sdkClient.on("poked", ...)`, emits typed `TS3PokeEvent` (`invokerName`, `invokerId`, `invokerUid`, `message`), and ignores self-pokes (`ev.invokerID === this.clientId`)
- [X] T029 [P] [US3] Add unit tests in `src/bot/commands.test.ts` for `parsePokeCommand(message, prefix, aliases)` verifying unprefixed (`play song`, `vol 50`, `skip`), prefixed (`!play song`, `!pause`), alias resolution (`p song`, `n`, `s`), flag extraction (`play -s query`), empty/whitespace input, and unrecognized command returning `null`
- [X] T030 [P] [US3] Create `src/bot/poke-commands.test.ts` verifying: fail-closed rejection when `allowedGroups`, `adminGroups`, and `allowedUsers` are all empty; immediate allow on per-bot `allowedUsers` UID match without calling `getClientServerGroups`; allow via `bot.allowedGroups` or global `config.adminGroups` using `getClientServerGroups`; private denial reply (`"Access denied. Poke commands require an allowed server group or user allow-list entry."`); private usage hint on empty/unrecognized poke from an authorized user (`"Usage: poke me with a command like 'play <song or URL>', 'skip', 'pause', or 'help' (the ! prefix is optional)."`); private reply routing (`targetMode = 1`) chunked via `splitTextIntoChunks` with sub-second local dispatch latency (`SC-006`); and appended truncation note (`"Note: TeamSpeak limits poke length (~100 chars). Use channel or private chat for long URLs."`) when a failed poke had `rawLength >= 96`

### Implementation for User Story 3

- [X] T031 [P] [US3] Add minimal additive `TS3PokeEvent` interface, `toTS3PokeEvent` mapper, and `sdkClient.on("poked", ...)` listener (ignoring self-pokes where `ev.invokerID === this.clientId`) in `src/ts-protocol/client.ts` without modifying handshake, encryption, or voice transport logic (Constitution Principle VI)
- [X] T032 [P] [US3] Implement `parsePokeCommand(message, prefix, aliases)` and canonical known-command set validation in `src/bot/commands.ts` accepting both prefixed and unprefixed commands
- [X] T033 [US3] Wire `tsClient.on("poked", ...)` and `updateAllowLists(allowedGroups, allowedUsers)` in `src/bot/instance.ts` and plumb live allow-list updates through `BotManager.updateBot` in `src/bot/manager.ts`: enforce fail-closed `isPokeAllowed` authorization (UID check first without network query, then `getClientServerGroups(invokerId)` against `union(bot.allowedGroups, config.adminGroups)`), execute parsed commands via the shared command dispatcher without affecting channel-chat admin gating, send all responses privately via `sendTextMessage(chunk, 1, invokerId)`, return the English usage hint on empty/unrecognized pokes, and append the ~100-char truncation note when a failed poke had `rawLength >= 96` (depends on T031, T032)
- [X] T034 [US3] Expose and validate bot instance CRUD fields on `POST /api/bot`, `GET /api/bot/:id/config`, and `PUT /api/bot/:id` in `src/web/api/bot.ts` per `data-model.md §2` and `contracts/http-ws-api.md §2`: required non-empty `name`/`serverAddress`/`nickname`, `serverPort` (integer `1..65535`, default `9987`), `serverProtocol` (`"" | "ts3" | "ts6"`), `ts6ApiKey` (write-only, never returned in GET), `autoStart` (boolean), `allowedGroups` (array of non-negative integers), and `allowedUsers` (array of trimmed unique non-empty TS client UID strings), pushing live allow-list updates via `botManager.updateBot` without reconnect, and add endpoint tests in `src/web/api/bot.test.ts` (depends on T033)

**Checkpoint**: User Stories 1, 2, AND 3 all work independently — authorized teammates can poke the bot with or without `!` and receive private English replies while unauthorized pokes fail closed.

---

## Phase 6: User Story 4 - Localhost WebUI Control & Settings (Priority: P2)

**Goal**: Deliver an English-only, loopback-bound (`127.0.0.1:19300` default) Vue 3 WebUI with admin auth, full multi-instance management (including per-bot allow-lists), proxy settings form, search/queue/playback/volume controls, English room diagnostics (`ffmpeg` + `yt-dlp` + voice frame indicators + test tone), UTF-8 rendering/search for Persian and international titles, and zero Chinese text across all active WebUI files and REST API errors (`FR-005`, `FR-006`, `FR-012`, `FR-013`, `FR-014`).

**Independent Test**: Run `npm run build` (`tsc && npm run build:web`), verify `src/web/server.test.ts` confirms loopback binding (`127.0.0.1:19300`), `EADDRINUSE` clarity, and `404` on deleted endpoints, and verify all frontend unit tests and English UI views, queue controls (enqueue, play-next, jump-to-index, remove, clear), settings, and diagnostics render cleanly with zero CJK characters.

### Tests for User Story 4 ⚠️

> **NOTE: Write these tests FIRST, ensure they FAIL before implementing T037–T045.**

- [X] T035 [P] [US4] Create `src/web/server.test.ts` verifying default loopback binding (`127.0.0.1` + configurable port), `WEB_HOST`/`WEB_PORT` env override precedence, actionable `EADDRINUSE` error naming occupied `host:port` and `webPort`/`WEB_PORT`, `GET /api/health` returning `{ status: "ok", version, binaries: { ffmpeg, ytdlp } }`, and `404` on all removed upstream routes (`/api/spotify/status`, `/api/me/music/status`, `/api/music-accounts`, `/api/auth/qrcode`, `/api/bot/:id/room/smart`, `/api/bot/:id/room/recap`, `/api/music/bilibili/popular`, `/api/player/:botId/fm`)
- [X] T036 [P] [US4] Update all frontend unit tests (`web/src/components/roomDiagnostics.test.ts`, `web/src/stores/elapsed.test.ts`, `web/src/views/Artist.layout.test.ts`, `web/src/views/searchHistory.test.ts`, `web/src/views/searchPagination.test.ts`, `web/src/views/searchRequest.test.ts`) to assert English diagnostic/layout headings and pruned free-source identifiers (`youtube`, `soundcloud`, `stream`, `local`)

### Implementation for User Story 4 — Backend REST & Diagnostics

- [X] T037 [P] [US4] Enhance `src/web/server.ts` with explicit `EADDRINUSE` error handling naming occupied `host:port` and `webPort`/`WEB_PORT` (keeping `src/web/websocket.ts` upstream event types `init`/`stateChange`/`botConnected`/`botDisconnected`/`botRemoved` untouched per `contracts/http-ws-api.md §5`), and translate all remaining REST error messages/comments and legacy Chinese guest username fallbacks to English (`"Guest"`) in `src/web/api/api-keys.ts`, `src/web/api/users.ts`, `src/web/api/saved-queues.ts`, and `src/web/api/favorites.ts`
- [X] T038 [P] [US4] Update `GET /api/bot/settings` and `POST /api/bot/settings` in `src/web/api/bot.ts` per `contracts/http-ws-api.md §2`: expose and validate `webHost` (non-empty string), `webPort` (integer `1..65535`, returning `restartRequired: true` when `webHost` or `webPort` changes), masked `proxy` (`{ enabled, protocol, host, port, username, hasPassword }`, preserving stored password on unchanged host+port+username unless `clearPassword: true`), `enabledProviders`, `defaultPlatform`, `adminGroups`, `autoPauseOnEmpty`, `voiceDucking`, `localAudioEnabled`, `savedQueuesEnabled`, `playKeepsQueue`, `playUrlRetries`, and optional masked `jellyfin`/`subsonic`, and translate all validation errors to English
- [X] T039 [P] [US4] Update `src/web/api/room.ts` and `src/web/api/room.test.ts` to extend `GET /api/bot/:id/room/diagnostics` with `ytdlpAvailable` and `binaries: { ffmpeg, ytdlp }` (consuming the `ytDlpRunner` already plumbed in T021), keep the canonical `GET`/`PUT /api/bot/:id/room`, `GET /api/bot/:id/room/diagnostics`, and `POST /api/bot/:id/room/test-tone` paths under `requireBotAccess("id")`, and translate all room/diagnostics/test-tone error strings to English
- [X] T040 [P] [US4] Update `src/web/api/music.ts`, `src/web/api/player.ts`, and `src/web/api/auth.ts` using canonical upstream paths (`contracts/http-ws-api.md §3–4`, zero duplicate aliases): update `GET /api/music/providers` to return `{ platform, enabled, available, statusMessage }` per platform and default `"youtube"`; prune QR/SMS/China cookie login endpoints (`/qrcode`, `/qrcode/status`, `/qq/refresh`, `/sms/*`, `/cookie`) from `src/web/api/auth.ts` while retaining `/status` and optional Jellyfin/Subsonic test endpoints; update `src/web/api/player.ts` to default `"youtube"`, gate all disabled sources in `rejectDisabledSource`, replace the legacy Chinese guest fallback username with `"Guest"`, and translate all remaining REST responses/errors to English

### Implementation for User Story 4 — Frontend SPA (English-Only, Free Sources, Settings & Diagnostics)

- [X] T041 [US4] Update `web/index.html` (`<html lang="en">`, removing China CDN comments while keeping `meta name="referrer" content="same-origin"`), update `web/vite.config.ts` dev proxy targets from `localhost:3000` to `127.0.0.1:19300`, clean `web/src/styles/variables.scss` (remove China/Spotify brand tokens and CJK font names, add `--brand-soundcloud` and `--brand-stream`), and refactor frontend stores, composables, and styles (`web/src/stores/player.ts`, `web/src/stores/sourceTabs.ts`, `web/src/composables/useSession.ts`, `web/src/composables/useSavedQueues.ts`, `web/src/styles/accent.ts`, `web/src/styles/mobile.scss`) to use the pruned free-source union (`youtube`, `soundcloud`, `stream`, `local`, optional `jellyfin`/`subsonic`), default to `"youtube"`, remove China/Spotify state, and translate all labels/toasts to English
- [X] T042 [P] [US4] Delete `web/src/components/BilibiliPartModal.vue`, remove `<BilibiliPartModal />` from `web/src/App.vue`, and rewrite core shared UI components to English-only without China/Spotify references in `web/src/App.vue`, `web/src/components/Navbar.vue`, `web/src/components/Player.vue`, `web/src/components/Queue.vue`, `web/src/components/SongCard.vue`, `web/src/components/SourceTabs.vue`, `web/src/components/Toast.vue`, `web/src/components/AccentColorPicker.vue`, `web/src/components/AvatarUpload.vue`, `web/src/components/CustomAvatarRow.vue`, and `web/src/components/TemporaryDjEditor.vue` (depends on T041)
- [X] T043 [P] [US4] Rewrite `web/src/components/RoomControls.vue` and `web/src/components/roomDiagnostics.ts` in English-only (displaying `ffmpeg` and `yt-dlp` readiness, source resolution, decoder health, voice frame counts, and Test Tone trigger), and delete `web/src/components/ListeningTools.vue` (removing both Out-of-Scope Smart Playlists and Session Recap UI) (depends on T041)
- [X] T044 [P] [US4] Delete `web/src/components/MusicAccountPool.vue`, `web/src/components/PersonalMusicAccount.vue`, `web/src/composables/useSpotifySettings.ts`, and `web/src/composables/useSpotifySettings.test.ts`, and rewrite `web/src/views/Settings.vue` and `web/src/views/Setup.vue` in English-only: remove all China platform login (NetEase/QQ/Kugou/Bilibili), Spotify, and Personal Music Account / Account Pool panels; add **Proxy Settings** form (enabled toggle, `HTTP`/`SOCKS5` selector, host, port, username, write-only password + clear-password toggle, and **Test Proxy** button); add per-bot **Server Protocol** (`Auto`/`TS3`/`TS6`), **Allowed Server Groups (Poke)**, and **Allowed Users (TeamSpeak Client UIDs for Poke)** editors in bot create/edit modals; and display a restart-required banner when `webHost` or `webPort` is changed (depends on T038, T041)
- [X] T045 [P] [US4] Rewrite remaining WebUI views in English-only defaulting to YouTube/SoundCloud/Stream/Local in `web/src/views/Home.vue` (removing NetEase/QQ/Kugou Personal FM, Daily Recommend, Recommend Playlists, and Bilibili Popular sections), `web/src/views/History.vue` (removing the `ListeningTools` import and the `recap`/`smart` tabs so it renders simple Play History cleanly), `web/src/views/Search.vue`, `web/src/views/searchRequest.ts`, `web/src/views/searchPagination.ts`, `web/src/views/Library.vue`, `web/src/views/Playlist.vue`, `web/src/views/Artist.vue`, `web/src/views/Lyrics.vue`, `web/src/views/SavedQueues.vue`, `web/src/views/Login.vue`, `web/src/views/FirstRunSetup.vue`, and `web/src/views/BotRedirect.vue` (preserving full UTF-8 rendering and search for Persian and international titles with no i18n/RTL switcher) (depends on T041)

**Checkpoint**: User Story 4 is complete — the English-only localhost WebUI builds cleanly (`npm run build`), passes all frontend & backend tests (`npm test`), binds `127.0.0.1:19300`, manages multiple bot instances and allow-lists, and exposes English playback diagnostics.

---

## Phase 7: User Story 5 - Centralized Proxy Support for Media Fetches (Priority: P2)

**Goal**: Route 100% of outbound media search, stream resolution, metadata probes, and FFmpeg audio downloads (including `seek()`) through a single HTTP or SOCKS5 `ProxyConfig` (using a zero-dependency pure-Node loopback HTTP→SOCKS5 tunnel for FFmpeg/Node when `protocol === "socks5"`), connect directly when disabled, bypass local/loopback targets, support live reconfiguration and `POST /api/bot/settings/proxy/test`, and fail loudly with zero silent direct fallback on proxy error (`FR-011`, `SC-007`).

**Independent Test**: Run `src/net/proxy.test.ts` against local mock HTTP and RFC 1928/1929 SOCKS5 servers (both healthy and closed ports), plus `YtDlpRunner`, `AudioPlayer` (including `seek()`), `ffmpeg-diagnostics`, and `/api/bot/settings/proxy/test` tests verifying zero direct fallback, masked passwords, and clean bridge teardown.

### Tests for User Story 5 ⚠️

> **NOTE: Write these tests FIRST, ensure they FAIL before implementing T048–T051.**

- [X] T046 [P] [US5] Create `src/net/proxy.test.ts` with local in-process mock HTTP proxy and mock RFC 1928/1929 SOCKS5 servers verifying: `validateProxyConfig` rules (`protocol` `"http" | "socks5"`, non-empty `host` and `port` `1..65535` required when `enabled === true`); `getYtDlpProxyArg()` returning `http://...` or `socks5h://...` (remote DNS); loopback HTTP→SOCKS5 bridge bound on `127.0.0.1:0` handling HTTP `CONNECT` tunneling (HTTPS) and plain HTTP forward requests with optional username/password auth; immediate HTTP `502 Bad Gateway` fail-loud when upstream SOCKS5 is unreachable (zero direct fallback); loopback/local bypass; clean `stop()` socket destruction; and `maskProxyConfig` never exposing raw `password`
- [X] T047 [P] [US5] Add proxy propagation, fail-loud, and secret-redaction tests in `src/music/ytdlp.test.ts`, `src/audio/player.test.ts`, `src/audio/ffmpeg-diagnostics.test.ts`, and `src/web/api/bot.test.ts` verifying: `--proxy` injection into `yt-dlp`; `-http_proxy` (direct HTTP proxy or loopback SOCKS5 bridge URL) injected into FFmpeg on both `play()` and `seek()` with `NO_PROXY`/`no_proxy` stripped for remote URLs and no 30 s reconnect hang on proxy `502`/refused failure; `collectFfmpegDiagnostics` detecting proxy connection failure before URL redaction while redacting proxy URLs/credentials from `getTail()`; unreachable proxy mapped to `PlayFailureCode: "proxy_error"` with `"Proxy connection failed (<protocol>://<host>:<port>). Check that your proxy is running and reachable."`; `POST /api/bot/settings` live-reconfiguring `ProxyRuntime` without restart; and `POST /api/bot/settings/proxy/test` returning `{ ok, latencyMs?, error? }` without mutating saved config

### Implementation for User Story 5

- [X] T048 [US5] Implement `src/net/proxy.ts` (`ProxyRuntime`, `validateProxyConfig`, `maskProxyConfig`, `formatProxyLabel`) with a zero-dependency pure-Node (`node:http` + `node:net`) loopback HTTP-to-SOCKS5 bridge bound strictly to `127.0.0.1:0` implementing RFC 1928 `CONNECT` (domain ATYP `0x03` for remote DNS) and optional RFC 1929 username/password auth, exposing `getYtDlpProxyArg()`, `getFfmpegHttpProxyUrl()`, `fetchWithProxy(url, init)` (bypassing proxy for loopback/local targets), `testConnectivity(candidateConfig?)`, `reconfigure(newConfig)`, and `stop()` (destroying active sockets cleanly)
- [X] T049 [P] [US5] Integrate `ProxyRuntime` into `src/music/ytdlp.ts`, `src/audio/player.ts`, `src/audio/ffmpeg-diagnostics.ts`, `src/bot/manager.ts`, and `src/bot/instance.ts`: pass `--proxy <url>` on every `yt-dlp` invocation; pass `-http_proxy <url>` on every remote FFmpeg `play()` and `seek()` (resolving `getFfmpegHttpProxyUrl()`, stripping `NO_PROXY`/`no_proxy`, bypassing local/loopback targets, and failing promptly on proxy `502`/refused without 30 s reconnect loops); detect proxy failure markers before URL/credential redaction in `src/audio/ffmpeg-diagnostics.ts`; and classify proxy failures to `PlayFailureCode: "proxy_error"` with `"Proxy connection failed (<protocol>://<host>:<port>). Check that your proxy is running and reachable."` and zero direct fallback (depends on T048)
- [X] T050 [P] [US5] Add `POST /api/bot/settings/proxy/test` (requiring `bot.manage`, returning `{ ok: boolean, latencyMs?: number, error?: string }` without mutating config) and live `proxyRuntime.reconfigure(config.proxy)` on `POST /api/bot/settings` in `src/web/api/bot.ts`, add `proxyRuntime` to `WebServerOptions` in `src/web/server.ts`, and ensure proxy URLs/credentials are redacted/omitted in `src/logger.ts` (depends on T048)
- [X] T051 [US5] Instantiate `ProxyRuntime` from `config.proxy` in `src/index.ts`, pass it to `YtDlpRunner`, `BotManager`, and `createWebServer`, and call `proxyRuntime.stop()` during `SIGINT`/`SIGTERM` shutdown (depends on T049, T050)

**Checkpoint**: User Story 5 is complete — HTTP and SOCKS5 proxies govern 100% of `yt-dlp`, FFmpeg (including `seek()`), and HTTP probe traffic across both chat/poke and WebUI with live reconfiguration, connectivity testing, and zero silent direct fallback.

---

## Phase 8: User Story 6 - Additional Free Audio Sources (Priority: P3)

**Goal**: Support SoundCloud (`-s` search + track/set URLs via `YtDlpRunner`), direct HTTP/HLS audio streams & internet radio URLs (`stream` provider with extension/content-type/Icecast probing and `duration: 0` live handling), generic public `yt-dlp` extractor sites (Bandcamp, Twitch, Vimeo, Mixcloud, etc.), local audio uploads/playback/listing, and WebUI URL resolution (`POST /api/music/resolve-url` and `POST /api/player/:botId/play-url`), all respecting centralized `ProxyRuntime` and failing cleanly without disrupting current playback (`FR-004`).

**Independent Test**: Run unit/integration tests for SoundCloud search/URL/set, `StreamProvider` direct MP3/HLS/Icecast detection + non-HTTP scheme rejection + generic `yt-dlp` extraction + malformed URL rejection, local file upload/listing, and WebUI URL resolve/play endpoints.

### Tests for User Story 6 ⚠️

> **NOTE: Write these tests FIRST, ensure they FAIL before implementing T055–T059.**

- [X] T052 [P] [US6] Create `src/music/soundcloud.test.ts` covering `SoundCloudProvider` search (`scsearchN:` with offset slicing), track URL & metadata extraction, SoundCloud set/playlist loading, proxy forwarding via `YtDlpRunner`, and structured English error propagation (`ytdlp_missing`, `proxy_error`, `network_blocked`)
- [X] T053 [P] [US6] Create `src/music/stream.test.ts` covering `StreamProvider`: rejection of non-HTTP(S) schemes (`file:`, `ftp:`, `javascript:`); direct audio/HLS extension recognition (`.mp3`, `.ogg`, `.opus`, `.flac`, `.aac`, `.m4a`, `.wav`, `.m3u8`, `.pls`); proxied HTTP `HEAD`/range probe detection (`audio/*`, `application/ogg`, `application/vnd.apple.mpegurl`, `application/x-mpegurl`, Icecast/Shoutcast `icy-*` headers) returning `duration: 0` for live streams; generic public site fallback to `YtDlpRunner` (`--dump-single-json` / `--get-url -f bestaudio/best`); and `PlayFailureCode: "unsupported_url"` (`"Unsupported URL or no playable audio stream found: <url>"`) for malformed or non-audio URLs
- [X] T054 [P] [US6] Expand `src/bot/song-ref.test.ts`, `src/web/api/music.test.ts`, and `src/bot/chat-commands.test.ts` to cover SoundCloud track/set URLs (`soundcloud.com/`, `on.soundcloud.com/`), general `http(s)://` URLs routing to `"stream"`, `POST /api/music/resolve-url`, `GET /api/music/local/list`, unified search (`GET /api/music/search/all`), `POST /api/player/:botId/play-url`, and verifying malformed/non-audio URLs fail cleanly without interrupting an active track

### Implementation for User Story 6

- [X] T055 [P] [US6] Implement `SoundCloudProvider` in `src/music/soundcloud.ts` backed by `YtDlpRunner` (`scsearchN:` search with offset pagination, track detail & audio URL resolution, set/playlist expansion, and `getAuthStatus()` reporting `yt-dlp` availability)
- [X] T056 [P] [US6] Implement `StreamProvider` in `src/music/stream.ts` enforcing HTTP(S)-only schemes, detecting direct HTTP/HLS/radio streams by file extension or `ProxyRuntime.fetchWithProxy()` `HEAD`/range content-type and Icecast `icy-*` header probes (`duration: 0` for live streams), delegating other public HTTP(S) URLs to `YtDlpRunner` (`--dump-single-json` / `--get-url -f bestaudio/best`), and throwing `SongUrlUnavailable` (`unsupported_url`, `proxy_error`, `ytdlp_missing`) for unsupported or malformed URLs
- [X] T057 [US6] Extend `src/bot/song-ref.ts` to recognize SoundCloud track URLs (`soundcloud.com/`, `on.soundcloud.com/`), SoundCloud set URLs in `parsePlaylistRef`, and general `http(s)://` URLs routed to `platform: "stream"`, and wire `SoundCloudProvider` (`-s`) and `StreamProvider` across `src/index.ts`, `src/bot/manager.ts`, and `src/bot/instance.ts` (ensuring malformed URL resolution failures never interrupt active playback or leave zombie FFmpeg processes, and live streams transition cleanly on `!stop`/`!skip`) (depends on T055, T056)
- [X] T058 [US6] Add `listSongs()` in `src/music/local.ts`, implement `POST /api/music/resolve-url`, `GET /api/music/local/list`, and unified search on canonical `GET /api/music/search/all` (across enabled `youtube`, `soundcloud`, optional `jellyfin`/`subsonic`, and `local`, raising `UNIFIED_SEARCH_TIMEOUT_MS` for proxied `yt-dlp` and reporting per-source `success | timeout | error | proxy_error` + `elapsedMs`) in `src/web/api/music.ts`, implement `POST /api/player/:botId/play-url` (and URL support on `POST /add`) in `src/web/api/player.ts`, and thread `soundcloudProvider` and `streamProvider` through `src/web/server.ts` (depends on T055, T056, T057)
- [X] T059 [US6] Add direct URL paste-and-play / enqueue control (calling `POST /api/music/resolve-url` and `POST /api/player/:botId/play-url` for YouTube, SoundCloud, direct HTTP/HLS radio, and generic public URLs) and verify local audio upload/listing in `web/src/views/Search.vue`, `web/src/views/useLocalUpload.ts`, and `web/src/views/useLocalUpload.test.ts` (depends on T058)

**Checkpoint**: All 6 user stories are independently implemented and verified — YouTube, SoundCloud, direct HTTP/HLS radio streams, generic `yt-dlp` sites, and local audio files all play cleanly via chat, poke, and WebUI, directly or through HTTP/SOCKS5 proxy.

---

## Phase 9: Polish & Cross-Cutting Concerns

**Purpose**: Lock in regression gates (`SC-003`, `SC-004`, `SC-005`), cross-platform documentation, MIT attribution verification, native module ABI checks, and full end-to-end validation against `quickstart.md`.

- [X] T060 [P] Create automated regression gate test `src/no-china-cjk-gate.test.ts` verifying: (1) zero CJK characters (`[\u4e00-\u9fff]`) in all active non-test files under `web/src/`, `web/index.html`, `src/`, `scripts/check-native.mjs`, `scripts/download-binaries.mjs`, `scripts/setup-ytdlp.mjs`, `scripts/start.bat`, `scripts/setup.bat`, `scripts/setup.sh`, `scripts/install.sh`, `run.bat`, and `run.sh` (explicitly excluding `scripts/lib/console-log.mjs`, which retains CJK punctuation stripping for legacy Windows console fallback) (`SC-003`), and (2) zero China-specific runtime packages (`NeteaseCloudMusicApi`, `@sansenjian/qq-music-api`, `koa`, `@koa/router`, `koa-bodyparser`, `koa-static`) in `package.json` (`SC-004`)
- [X] T061 [P] Rewrite `README.md` in English covering Windows/Linux/macOS local setup (`npm install`, `npm run setup:ytdlp`, `npm start`, optional `run.bat`/`run.sh`), headless TS3/TS6 connection alongside a normal TeamSpeak client, chat & poke commands with Server Group / User UID allow-lists, centralized HTTP/SOCKS5 proxy setup, free audio sources, retaining MIT license attribution to `ZHANGTIANYAO1/teamspeak-music-bot` (verifying `LICENSE` remains intact), and passing `node scripts/check-docs.mjs`
- [X] T062 [P] Audit native addon compatibility (`@discordjs/opus` and `better-sqlite3`) in `src/audio/encoder.ts` and `scripts/check-native.mjs` against the local Node.js runtime (`^22.12.0 || >=24.0.0`, `research.md §R4`), ensuring `npm run check:native` passes or surfaces clear English remediation steps
- [X] T063 Run full verification gates (`npm run check:native`, `node scripts/check-docs.mjs`, `npm test`, `npm run build`) and execute startup & quickstart validation checks from `specs/001-global-music-bot/quickstart.md` confirming `http://127.0.0.1:19300` loopback bind, binary health reporting, zero embedded sidecar ports (`3001`/`3200`), and exit code `0` (`SC-001`, `SC-005`)

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup — T001–T005)**: No dependencies — start immediately.
- **Phase 2 (Foundational — T006–T013)**: Depends on Phase 1 completion — **BLOCKS all user stories** because every story compiles against the pruned `Platform`, `BotConfig`, `BotDatabase`, `AudioPlayer`, `BotManager`, and `WebServer` contracts.
- **Phases 3–8 (User Stories — T014–T059)**: All depend on Phase 2 completion.
  - Recommended single-developer order follows priority: **US1 (P1, MVP)** → **US2 (P1)** → **US3 (P2)** → **US4 (P2)** → **US5 (P2)** → **US6 (P3)**.
  - Cross-story integration notes:
    - **US1 (P1)** introduces shared `YtDlpRunner` (`src/music/ytdlp.ts`), wires the shared `YouTubeProvider` through `BotManager` and `WebServer`, and updates `src/bot/song-ref.ts`; **US4** consumes `ytDlpRunner`/`youtubeProvider` in room diagnostics & `/api/music/providers`, **US5** attaches `ProxyRuntime` to `YtDlpRunner` and `AudioPlayer`, and **US6** builds `SoundCloudProvider` and `StreamProvider` on top of `YtDlpRunner` and `ProxyRuntime`.
    - **US2 (P1)** introduces `isPokeAllowed` in `src/bot/commands.ts` and English command replies in `src/bot/instance.ts`; **US3 (P2)** layers `parsePokeCommand` and `"poked"` handling onto those helpers.
    - **US4 (P2)**, **US3 (P2)**, and **US5 (P2)** each add separate endpoints/fields to `src/web/api/bot.ts`; if executed concurrently by multiple developers, coordinate merges on `src/web/api/bot.ts`.
- **Phase 9 (Polish — T060–T063)**: Depends on all desired user stories (Phases 3–8) completing.

### Within Each User Story

- Automated tests (`⚠️`) MUST be written first and verified to FAIL before implementing production code.
- Pure modules/models/utilities before service/instance wiring.
- Backend API routes before frontend views consuming them.
- Verify `npm test` and `npm run build` remain green at every story checkpoint (Constitution Principle VII).

### Parallel Opportunities

- **Phase 1**: T002, T003, T004, T005 touch disjoint files and can execute simultaneously alongside T001.
- **Phase 2**: T007, T008, T009, T010, T011 all touch disjoint modules and can run in parallel immediately after T006 establishes `Platform` and `PlayFailureCode`.
- **Phase 3 (US1)**: Tests T014, T015, T016, T017 in parallel; implementation T018, T019, T022, T023 in parallel.
- **Phase 4 (US2)**: Tests T024 and T025 in parallel.
- **Phase 5 (US3)**: Tests T028, T029, T030 in parallel; implementation T031 and T032 in parallel (followed sequentially by T033 → T034).
- **Phase 6 (US4)**: Tests T035, T036 in parallel; backend REST T037, T038, T039, T040 in parallel; frontend T042, T043, T044, T045 in parallel after T041 (with T044 also waiting on T038).
- **Phase 7 (US5)**: Tests T046, T047 in parallel; integration T049, T050 in parallel after T048 (followed by T051).
- **Phase 8 (US6)**: Tests T052, T053, T054 in parallel; providers T055, T056 in parallel.
- **Phase 9 (Polish)**: T060, T061, T062 in parallel before final gate T063.

---

## Parallel Execution Examples by User Story

### User Story 1 (MVP)

```text
# Wave 1 — Write US1 tests in parallel:
T014 [P] [US1] Create src/music/ytdlp.test.ts
T015 [P] [US1] Create src/music/youtube.test.ts
T016 [P] [US1] Rewrite src/bot/song-ref.test.ts
T017 [P] [US1] Create src/bot/connection-errors.test.ts

# Wave 2 — Build independent modules & scripts in parallel:
T018 [P] [US1] Create YtDlpRunner in src/music/ytdlp.ts
T019 [P] [US1] Refactor YouTube URL parsing in src/bot/song-ref.ts
T022 [P] [US1] Create scripts/setup-ytdlp.mjs
T023 [P] [US1] Create run.bat, run.sh and clean scripts/start.bat, setup.bat, setup.sh, install.sh
```

### User Story 2

```text
# Wave 1 — Write US2 tests in parallel:
T024 [P] [US2] Expand src/bot/commands.test.ts
T025 [P] [US2] Create src/bot/chat-commands.test.ts
```

### User Story 3

```text
# Wave 1 — Write US3 tests in parallel:
T028 [P] [US3] Create src/ts-protocol/client-poke.test.ts
T029 [P] [US3] Add parsePokeCommand tests in src/bot/commands.test.ts
T030 [P] [US3] Create src/bot/poke-commands.test.ts

# Wave 2 — Implement protocol hook and parser in parallel:
T031 [P] [US3] Add TS3PokeEvent and "poked" listener in src/ts-protocol/client.ts
T032 [P] [US3] Implement parsePokeCommand in src/bot/commands.ts
```

### User Story 4

```text
# Wave 1 — Backend REST endpoints in parallel (all disjoint files):
T037 [P] [US4] Loopback EADDRINUSE & English errors in server.ts, api-keys/users/saved-queues/favorites
T038 [P] [US4] Global settings & masked proxy in src/web/api/bot.ts
T039 [P] [US4] Room diagnostics + binary status in src/web/api/room.ts
T040 [P] [US4] /api/music/providers YouTube default, pruned auth, & English player routes in music.ts, player.ts, auth.ts

# Wave 2 — Frontend views & components in parallel (after T041; T044 also after T038):
T042 [P] [US4] Delete BilibiliPartModal.vue & rewrite English core components (App, Navbar, Player, Queue, SongCard, SourceTabs, Toast, etc.)
T043 [P] [US4] English RoomControls + roomDiagnostics & delete ListeningTools.vue
T044 [P] [US4] Delete MusicAccountPool/PersonalMusicAccount/useSpotifySettings & rewrite Settings.vue + Setup.vue
T045 [P] [US4] English Home, simple History (no ListeningTools/recap/smart), Search, Library, Playlist, Artist, Lyrics, SavedQueues, Login, FirstRunSetup
```

### User Story 5

```text
# Wave 1 — Write proxy tests in parallel:
T046 [P] [US5] Create src/net/proxy.test.ts with local mock HTTP + SOCKS5 servers
T047 [P] [US5] Add proxy propagation, seek, & fail-loud tests in ytdlp.test.ts, player.test.ts, ffmpeg-diagnostics.test.ts, bot.test.ts

# Wave 2 — Wire ProxyRuntime into media and web layers in parallel (after T048, disjoint files):
T049 [P] [US5] Wire ProxyRuntime into src/music/ytdlp.ts, src/audio/player.ts, src/audio/ffmpeg-diagnostics.ts, src/bot/manager.ts, src/bot/instance.ts
T050 [P] [US5] Add POST /api/bot/settings/proxy/test & live reconfigure in src/web/api/bot.ts, src/web/server.ts, src/logger.ts
```

### User Story 6

```text
# Wave 1 — Write US6 tests in parallel:
T052 [P] [US6] Create src/music/soundcloud.test.ts
T053 [P] [US6] Create src/music/stream.test.ts
T054 [P] [US6] Expand song-ref.test.ts, music.test.ts, and chat-commands.test.ts

# Wave 2 — Implement SoundCloud and Stream providers in parallel:
T055 [P] [US6] Implement SoundCloudProvider in src/music/soundcloud.ts
T056 [P] [US6] Implement StreamProvider in src/music/stream.ts
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete **Phase 1: Setup** (`T001`–`T005`) — remove all China/Spotify backend packages, providers, and helper scripts.
2. Complete **Phase 2: Foundational** (`T006`–`T013`) — green `tsc`, `npm run build`, and `npm test` baseline on pruned domain/config/DB/audio layers.
3. Complete **Phase 3: User Story 1** (`T014`–`T023`) — shared `YtDlpRunner` & `YouTubeProvider`, YouTube URL recognition, TS connection failure handling, startup binary checks, `127.0.0.1:19300` bind, `setup:ytdlp`, and `run.bat`/`run.sh`.
4. **STOP and VALIDATE**: Run `npm test && npm run build`, start the bot locally on `127.0.0.1:19300`, connect to TS3/TS6, and play a YouTube track with `!play`.

### Incremental Delivery

1. **Setup + Foundational (`T001`–`T013`)** → Lean, China-free, Spotify-free compiling & building baseline.
2. **+ US1 (`T014`–`T023`)** → Working local TS3/TS6 bot with default YouTube playback (MVP).
3. **+ US2 (`T024`–`T027`)** → Complete English channel & private chat playback commands.
4. **+ US3 (`T028`–`T034`)** → Allow-list-gated TeamSpeak poke command support.
5. **+ US4 (`T035`–`T045`)** → English-only localhost WebUI with multi-instance controls, allow-list & proxy forms, and diagnostics.
6. **+ US5 (`T046`–`T051`)** → Centralized HTTP & SOCKS5 proxy runtime with zero silent direct fallback (including `seek()` and WebUI search).
7. **+ US6 (`T052`–`T059`)** → SoundCloud, direct HTTP/HLS radio streams, generic `yt-dlp` sites, and local files.
8. **+ Polish (`T060`–`T063`)** → Automated zero-CJK / zero-China-deps gate, README, Node ABI check, docs link check, and quickstart validation.

### Parallel Team Strategy

With multiple contributors once Phase 2 completes:
- **Track A**: US1 (`T014`–`T023`) → US5 (`T046`–`T051`) → US6 (`T052`–`T059`) (media, proxy, and audio sources)
- **Track B**: US2 (`T024`–`T027`) → US3 (`T028`–`T034`) (TeamSpeak chat, poke, and allow-list commands)
- **Track C**: US4 (`T035`–`T045`) (localhost REST API and English-only Vue 3 SPA; coordinate `src/web/api/bot.ts` merges with US3/US5)

---

## Notes

- `[P]` tasks operate on strictly disjoint files with no unmet dependencies in the same wave.
- Every task includes exact file paths and concrete constraints so implementation can proceed directly in `/speckit-implement`.
- Constitution Principle VII: run `npm test` and `npm run build` at every checkpoint; never skip or weaken existing tests to make changes pass.
- Constitution Principle VIII: **do not run `git commit` or `git push` automatically** — leave changes in the working tree for explicit user review and approval before committing.
- Preserve upstream MIT license notices (`LICENSE`) and attribution to `ZHANGTIANYAO1/teamspeak-music-bot`.
