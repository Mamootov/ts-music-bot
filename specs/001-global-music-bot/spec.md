# Feature Specification: Global TeamSpeak Music Bot

**Feature Branch**: `001-global-music-bot`

**Created**: 2026-12-25

**Status**: Draft

**Input**: User description: "Fork of TSMusicBot for my own TeamSpeak team. Remove the dependence on China (Chinese platforms and Chinese language). Target TS3 or TS6. Run on my local Windows machine: I talk in a channel with my normal TeamSpeak client while the bot, a second headless identity on the same machine, plays music in that channel. Sources: anything usable for free, even through a proxy. Control: TeamSpeak chat commands, including another user poking the bot with a command, plus a WebUI on my own machine. Keep it simple."

## Clarifications

### Session 2026-12-25

- Q: Should multi-instance support (running multiple bots for different channels in one process) be kept, or simplified to a single bot instance? → A: Keep full upstream multi-instance support (manage one or more independent bot instances from Settings).
- Q: Which TeamSpeak users should be allowed to execute playback commands by poking the bot? → A: Only users belonging to an allowed TeamSpeak server group (Server Group Allow-list) or explicitly added to the bot's User Allow-list (by TeamSpeak client UID).
- Q: Should the WebUI support English only, or English by default with an optional Persian (RTL) language toggle? → A: English-only WebUI (with full UTF-8 display and search support for Persian and other non-Latin track titles; no i18n switcher or RTL layout layer).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Cross-Platform Local Launch & First YouTube Playback (Priority: P1)

As the TeamSpeak server operator on Windows, Linux, or macOS, I want to start the music bot locally on my machine while keeping my normal TeamSpeak client open to talk, configure it to join my TS3 or TS6 server and channel as a separate headless identity, and play a YouTube track using `!play <query or URL>`.

**Why this priority**: This is the core value proposition. Without a simple local startup, TS3/TS6 connection, and working default YouTube playback, the fork is not usable.

**Independent Test**: Start the bot locally via the standard start command (or optional OS launcher), configure a TS3 or TS6 server address and channel, send `!play <song name>` in channel chat, and confirm the bot connects as its own identity and streams audible music into the channel without needing a second GUI TeamSpeak client or virtual audio cable.

**Acceptance Scenarios**:

1. **Given** a configured TS3 or TS6 server and channel on Windows, Linux, or macOS with the required media tools installed, **When** the operator runs the start command (or optional convenience launcher), **Then** the bot starts as a single local process, detects the server version (TS3 or TS6), joins the target channel as a distinct identity, and remains online alongside the operator's normal voice client.
2. **Given** the bot is connected in a channel, **When** a user sends `!play <search query>` in channel chat, **Then** the bot searches YouTube by default, starts playing the top matching track, and replies in English with the track title and status.
3. **Given** the bot is connected in a channel, **When** a user sends `!play <direct YouTube URL>`, **Then** the bot resolves and plays that specific track instead of running a keyword search.
4. **Given** the media extractor or audio decoder is missing on the machine, **When** the bot starts or a playback request arrives, **Then** the user receives a clear English error message naming the missing tool and how to place or install it.

---

### User Story 2 - TeamSpeak Chat Playback Control (Priority: P1)

As a listener in the bot's TeamSpeak channel, I want to control playback using straightforward English chat commands in either channel chat or private message to the bot.

**Why this priority**: Day-to-day music control in TeamSpeak happens in chat; without full basic controls and readable English responses, listeners cannot manage the session.

**Independent Test**: While a queue of tracks is loaded, issue `!add`, `!now`, `!queue`, `!pause`, `!resume`, `!skip`/`!next`, `!vol`, `!stop`, and `!help` from channel chat and private chat, verifying each command updates playback state as expected and returns an English reply.

**Acceptance Scenarios**:

1. **Given** a track is playing, **When** a listener sends `!add <query or URL>`, **Then** the matching track is appended to the queue without interrupting the current track and the bot confirms in English.
2. **Given** tracks are in the queue, **When** a listener sends `!skip` or `!next`, **Then** playback advances to the next queued track; `!pause` pauses playback; `!resume` resumes it; `!stop` stops playback and clears the queue.
3. **Given** playback is active or paused, **When** a listener sends `!now`, `!queue`, or `!help`, **Then** the bot replies in English with the current track, upcoming queue entries, or the list of available commands respectively.
4. **Given** a user adjusts volume via `!vol <0-100>`, **When** the value is within range, **Then** output loudness updates immediately and the bot confirms the new percentage; out-of-range values return a clear usage hint.
5. **Given** a user sends a playback command in private message instead of channel chat, **When** they are permitted to use it, **Then** the bot executes the command and replies privately.

---

### User Story 3 - Poke Command Control (Priority: P2)

As another user on the TeamSpeak server, I want to poke the bot with a command string (such as `play <query>` or `!skip`) so I can control the bot without switching into channel chat or opening a private chat window first.

**Why this priority**: Poking is a fast, familiar TeamSpeak interaction requested explicitly by the operator, and it makes shared listening effortless for teammates.

**Independent Test**: Have a second TeamSpeak client poke the bot with `play <query>`, `!next`, and `vol 50`, and verify the bot executes each valid command and sends a private text reply back to the user who poked it.

**Acceptance Scenarios**:

1. **Given** the bot is online in a channel, **When** an authorized user pokes the bot with `play <query>` (without `!` prefix), **Then** the bot treats it as `!play <query>`, starts playback, and replies privately to that user with the result in English.
2. **Given** the bot is online in a channel, **When** an authorized user pokes the bot with `!pause` or `!skip` (with `!` prefix), **Then** the bot accepts the prefixed form identically and replies privately to the poker.
3. **Given** a user sends an empty poke or unrecognized poke text, **When** the bot processes it, **Then** the bot does not crash or interrupt playback and replies privately with a brief usage hint referencing `!help`.
4. **Given** a user outside the allowed permission rule pokes the bot with a restricted command, **When** the bot checks access, **Then** the command is rejected and the bot sends a polite private denial message.

---

### User Story 4 - Localhost WebUI Control & Settings (Priority: P2)

As the operator, I want a clean local web dashboard running on my own PC (bound to `127.0.0.1` on an uncommon configurable port) where I can search tracks, manage the queue, skip/pause/resume, adjust volume, inspect audio diagnostics, and edit bot connection and proxy settings.

**Why this priority**: Chat is great for quick commands, while a local WebUI makes searching, managing the queue, entering server settings, and troubleshooting silent playback much easier.

**Independent Test**: Open the WebUI in a local browser on the configured port, sign in as admin, configure the bot's TS connection settings, search YouTube, manage the queue (enqueue, play-next, jump to track, remove, clear), control playback and volume, and verify every visible label and error is free of Chinese text.

**Acceptance Scenarios**:

1. **Given** the bot is running with default configuration, **When** the operator opens the local WebUI URL (`http://127.0.0.1:19300` by default), **Then** the dashboard loads only on loopback, prompts for admin authentication after first-run setup, and displays zero Chinese characters across all views.
2. **Given** the operator is signed in to the WebUI, **When** they search for a song, add it to the queue, pause, resume, skip, or change volume, **Then** the TeamSpeak audio stream and connected WebUI state update consistently in real time.
3. **Given** the operator enters or updates TeamSpeak server host, port, password, nickname, channel, or proxy settings in the WebUI, **When** they save and reconnect, **Then** the new settings persist across restarts and are applied to the bot instance.
4. **Given** the bot is connected to a channel with no audible sound, **When** the operator opens room playback diagnostics in the WebUI, **Then** the existing diagnostic indicators report source resolution, decoding, and voice frame activity in English.

---

### User Story 5 - Centralized Proxy Support for Media Fetches (Priority: P2)

As an operator in a region where free music platforms may be blocked or throttled, I want a single proxy configuration (HTTP or SOCKS5) that applies consistently to every outbound media search, stream lookup, metadata request, and audio stream download.

**Why this priority**: Without centralized proxy routing, YouTube and similar free sources fail completely on restricted networks.

**Independent Test**: Configure an HTTP or SOCKS5 proxy address in settings, trigger a YouTube search and playback, and confirm all outbound extractor and audio stream requests traverse the proxy; stop the proxy and confirm playback fails with a clear proxy-unreachable error instead of returning silent empty results.

**Acceptance Scenarios**:

1. **Given** an HTTP or SOCKS5 proxy URL is configured, **When** the bot searches YouTube/SoundCloud, resolves a stream URL, or fetches audio bytes, **Then** all outbound requests are routed through that proxy.
2. **Given** no proxy URL is configured, **When** the bot fetches media or metadata, **Then** all requests connect directly.
3. **Given** a proxy is configured but unreachable or refuses connections, **When** a user searches or plays a track, **Then** the bot reports an actionable error explaining that the proxy failed rather than silently returning "no results".

---

### User Story 6 - Additional Free Audio Sources (Priority: P3)

As a listener, I want to play audio from other free sources beyond YouTube—including SoundCloud, other public sites supported by the media extractor, direct HTTP/HLS audio streams and internet radio URLs, and local audio files—without needing paid subscriptions or Chinese platform accounts.

**Why this priority**: YouTube covers most requests; SoundCloud, direct radio streams, and local files round out free everyday usage without adding bloat.

**Independent Test**: Play a SoundCloud URL/query, a direct MP3/HLS internet radio URL, and a local audio file via chat or WebUI, confirming each plays audibly in the channel with English metadata/status.

**Acceptance Scenarios**:

1. **Given** a user supplies a SoundCloud URL or searches with the SoundCloud source selector, **When** the bot resolves it, **Then** audio plays in the TeamSpeak channel.
2. **Given** a user supplies a direct HTTP/HTTPS audio stream or HLS/radio URL, **When** playback starts, **Then** the stream plays continuously and handles clean stop/skip transitions.
3. **Given** the operator uploads or selects a local audio file in the WebUI, **When** added to the queue, **Then** the audio track plays in the channel.
4. **Given** a user supplies a URL from another public site supported by the media extractor, **When** the bot processes it, **Then** it attempts audio extraction and reports a clear English error if unsupported or unavailable.

---

### Edge Cases

- **TeamSpeak server unreachable or drops connection**: Bot logs the failure clearly, reports offline status in the WebUI, and retries connection cleanly without crashing the Node process.
- **Wrong server or channel password**: Bot surfaces a clear password/authentication failure message in logs and WebUI instead of looping silently forever.
- **Duplicate bot identity already connected**: If the configured identity is already online on the server, the bot reports the collision clearly rather than repeatedly disconnecting the existing session.
- **YouTube blocked without a proxy**: Search/play returns a descriptive error mentioning connectivity failure and pointing to the proxy setting, not a misleading "no songs found".
- **Proxy unreachable or drops mid-stream**: Bot fails loudly with a proxy error message and never silently bypasses the proxy for that request.
- **Outdated or missing `yt-dlp` / `ffmpeg`**: Startup or playback checks report the missing or failing executable with clear steps to install or place it in `bin/`.
- **Empty voice channel**: Existing optional auto-pause behavior may pause playback when no human clients remain in the bot's channel and resume when someone joins (off by default unless enabled).
- **Poke text limits**: Incoming TeamSpeak pokes are capped in length by TeamSpeak itself (typically ~100 characters); long queries or URLs are truncated gracefully and reported back, recommending channel/private chat for long links.
- **Malformed or non-audio direct URL**: Rejected with a clear English error without interrupting the currently playing track or leaving zombie decoder processes.
- **WebUI port already in use**: The server logs a clear conflict error naming the occupied port and configured setting key.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The system MUST remove all China-specific music providers (NetEase Cloud Music, QQ Music, Kugou, Bilibili), their embedded music API server, and their QR/cookie login flows and Python helper scripts.
- **FR-002**: The system MUST remove paid-only streaming integrations (including Spotify Premium and its `librespot` playback backends).
- **FR-003**: The system MUST set YouTube as the default music source for unqualified search queries and `!play` / `!add` commands.
- **FR-004**: The system MUST support free playback sources: YouTube, SoundCloud, other public sites supported by `yt-dlp`, direct HTTP/HLS audio streams and internet radio URLs, and local audio files.
- **FR-005**: The system MUST replace all Chinese user-facing text in WebUI views, components, default labels, TeamSpeak chat/poke replies, and user-visible error messages with English.
- **FR-006**: The WebUI MUST be English-only without a multi-language switcher or RTL layout layer, while preserving full UTF-8 rendering and search support for Persian and other non-Latin track titles, artist names, and queries.
- **FR-007**: The system MUST preserve upstream TeamSpeak 3 and TeamSpeak 6 protocol support and automatic server protocol detection, allowing connection as a standalone headless identity alongside the operator's normal voice client.
- **FR-008**: The system MUST support TeamSpeak chat commands in channel chat and private messages using the default `!` prefix: `!play` (alias `!p`), `!add`, `!skip` (alias `!next`), `!pause`, `!resume`, `!stop`, `!queue`, `!now`, `!vol`, and `!help`.
- **FR-009**: The system MUST handle incoming TeamSpeak poke events as bot commands, accepting text both with and without the `!` prefix (e.g., `play <query>` or `!skip`), executing the command, and replying privately to the user who sent the poke. Poke command execution MUST be restricted exclusively to users who belong to the bot's configured TeamSpeak Server Group Allow-list, the global admin Server Group list, or an explicit per-bot User Allow-list (TeamSpeak client UIDs added to the bot); pokes from all other users MUST be rejected with a polite private denial reply.
- **FR-010**: The system MUST enforce a simple permission model with decoupled poke and channel-admin gates: for channel chat, any user in the bot's current channel may run standard playback commands, while administrative chat commands (`stop`, `clear`, `remove`, `move`, `vol`, `mode`) are gated solely by the optional global admin Server Group list (remaining open to channel members when empty, so populating a per-bot poke allow-list does not lock out channel listeners); for poke commands, access MUST strictly require membership in the poke allow-lists (`FR-009`, fail-closed when empty).
- **FR-011**: The system MUST provide a single configurable proxy setting supporting HTTP and SOCKS5 proxies and apply it uniformly to all outbound media search, stream URL resolution, metadata lookup, and audio fetch requests (with direct connection when unset and no silent direct fallback when a configured proxy fails).
- **FR-012**: The system MUST bind the WebUI to `127.0.0.1` by default on a configurable, high-range uncommon port defaulting to `19300`, while retaining admin login authentication for WebUI access.
- **FR-013**: The system MUST preserve existing room playback diagnostics (source resolution, decoder health, and voice frame send indicators) in the WebUI to help troubleshoot silent playback.
- **FR-014**: The system MUST retain full upstream multi-instance support, allowing the operator to create, configure, and run one or more independent bot instances within a single process from Settings.
- **FR-015**: The system MUST detect missing or unusable `yt-dlp` and `ffmpeg` executables and present clear, actionable English error messages explaining where to place them (including documented `bin/` placement or optional automated download of `yt-dlp` during setup).
- **FR-016**: The system MUST run cross-platform on Windows, Linux, and macOS via standard `npm` commands without OS-specific runtime paths, and MAY ship optional convenience wrappers (`run.bat` for Windows and `run.sh` for Linux/macOS) for local startup.
- **FR-017**: The system MUST retain existing optional empty-channel auto-pause behavior without enabling it unexpectedly by default.
- **FR-018**: The system MUST keep the core TeamSpeak protocol layer, audio pipeline, and queue engine structurally intact, changing them only where required to fulfill FR-001 through FR-017.

### Out of Scope

- Docker hardening, reverse-proxy deployment guides, and production VPS packaging (existing files may remain untouched if non-blocking, but are not prioritized or actively expanded).
- Guest mode and temporary DJ workflows (may remain if harmless and easy to keep working, but are not required).
- Smart playlists and listening-review/session recap analytics.
- Paid music subscriptions (Spotify Premium) or platform-specific developer app registrations.
- Mobile PWA polish and app-store-style manifest refinement.

### Key Entities

- **Bot Instance**: Represents a headless TeamSpeak connection (server host, port, server/channel password, detected TS3/TS6 protocol, nickname, identity, target channel, connection state, volume, optional auto-pause setting, Server Group Allow-list, and explicit User Allow-list of TeamSpeak client UIDs).
- **Track**: Represents a playable audio item (title, creator/artist, duration, source identifier, original query or URL, thumbnail if available, requester identity, and resolved stream reference).
- **Queue**: Ordered list of upcoming tracks for a bot instance, tracking the currently playing item, playback position, and playback state (playing, paused, stopped).
- **Source**: A free audio provider capability (YouTube, SoundCloud, generic extractor site, direct stream/radio URL, or local file) with availability status.
- **Proxy Setting**: Single global outbound proxy configuration (enabled/disabled, protocol HTTP or SOCKS5, host, port, optional credentials) applied to all media and metadata network operations.
- **Command**: A normalized user action (name, arguments, prefix optionality for pokes, origin channel chat / private message / poke / WebUI, invoker identity and server groups) with an English reply target.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Starting from a clean checkout on Windows, Linux, or macOS with Node.js installed, the operator can start the bot, configure their TS3/TS6 server, and hear music in the channel in 10 minutes or less.
- **SC-002**: On a working direct or proxied connection, issuing `!play` or poking `play` for a YouTube track produces audible sound in the TeamSpeak channel within 5 seconds for standard tracks.
- **SC-003**: Automated text search across all active user-facing WebUI source files and TeamSpeak chat/poke command reply strings returns zero Chinese (CJK) characters.
- **SC-004**: The project's runtime dependency manifest contains zero China-specific music platform packages and starts zero embedded third-party music API servers.
- **SC-005**: 100% of automated tests for retained and newly added modules pass, and the production build completes with zero errors.
- **SC-006**: Valid TeamSpeak poke commands execute and return a private acknowledgment to the sender within 2 seconds (excluding upstream media fetch latency).
- **SC-007**: When a proxy is configured, 100% of outbound media search, resolution, and audio fetch attempts use that proxy with zero silent direct-connection fallbacks on failure.

## Assumptions

- The operator runs a separate normal TeamSpeak client on the same machine (Windows, Linux, or macOS) to participate in voice chat.
- No graphical TeamSpeak client or virtual audio cable is needed for the bot.
- Node.js 22.12+ (or 24+) is already installed on the operator's machine.
- The target TeamSpeak 3 or 6 server permits a second connection from the same IP address.
- Existing MIT license notices and upstream project attribution remain preserved.
- Optional self-hosted library adapters (Jellyfin, Subsonic/OpenSubsonic) may remain in the codebase only if disabled by default and adding no extra runtime services.
- Default command prefix in chat is `!`; pokes accept commands both with and without `!`.
- Poke authorization denies by default when the bot's Server Group Allow-list, the bot's User Allow-list, and the global admin Server Group list are all empty, until at least one allowed server group or TeamSpeak user UID is added.
- Standard playback in channel chat remains available to users in the bot's current channel, and administrative chat commands (`stop`, `clear`, `remove`, `move`, `vol`, `mode`) remain open to channel members unless the global admin Server Group list is configured.
- Admin login credentials are created during first-run setup in the local WebUI.
