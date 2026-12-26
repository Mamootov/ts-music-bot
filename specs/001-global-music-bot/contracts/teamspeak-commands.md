# Contract: TeamSpeak Chat & Poke Commands

**Feature Branch**: `001-global-music-bot`  
**Date**: 2026-12-26

This contract defines all TeamSpeak user interactions (channel chat, private message, and client poke), command grammar, authorization rules, and English reply behavior.

---

## 1. Input Channels & Reply Routing

| Origin | Prefix Required? | Reply Target | Chunking |
| --- | --- | --- | --- |
| **Channel Chat** (`targetMode = 2`) | Yes (default `!`, configurable via `commandPrefix`) | Channel chat (`targetMode = 2`) | Split via `splitTextIntoChunks` under TS message byte limit |
| **Private Message** (`targetMode = 1`) | Yes (default `!`) | Private message to `invokerId` (`targetMode = 1`) | Split via `splitTextIntoChunks` |
| **Client Poke** (`poked` event) | **Optional** — accepts both `play <query>` and `!play <query>` | **Always** private message to `invokerId` (`targetMode = 1`) | Split via `splitTextIntoChunks` |

- Self-messages and self-pokes (`invokerId === bot.clientId`) MUST be ignored.
- TeamSpeak `[URL]...[/URL]` BBCode wrapping pasted links MUST be stripped before URL parsing.

---

## 2. Authorization Matrix (FR-009, FR-010)

Let:
- `effectivePokeGroups = union(bot.allowedGroups, config.adminGroups)`
- `allowedUsers = bot.allowedUsers` (TeamSpeak client UIDs)
- `isPokeAllowed(invoker)`:
  1. Returns `true` immediately if `invoker.uid` is in `allowedUsers`.
  2. Else if `effectivePokeGroups.length > 0`, resolves current server-wide groups via `getClientServerGroups(invoker.id)` and returns `true` iff any group ID matches `effectivePokeGroups`.
  3. Else returns `false` (fail closed).
- `isChannelAdminAllowed(invoker)`:
  1. Returns `true` immediately if `config.adminGroups` is empty (unrestricted channel mode — adding entries to a bot's poke allow-lists does **not** lock out channel listeners).
  2. Else resolves current server-wide groups via `getClientServerGroups(invoker.id)` and returns `true` iff any group ID matches `config.adminGroups`.

| Origin | Standard Playback Commands | Administrative Commands (`stop`, `clear`, `remove`, `move`, `vol`, `mode`) |
| --- | --- | --- |
| **Channel Chat** | Allowed for any user in the bot's current channel | Allowed if `config.adminGroups` is empty, OR `isChannelAdminAllowed(invoker)` is `true` |
| **Private Message** | Allowed for users in the bot's current channel OR `isPokeAllowed(invoker)` (fail closed if channel lookup fails) | Allowed if sender passes Private Message access AND `isChannelAdminAllowed(invoker)` is `true` |
| **Client Poke** | **Strictly requires `isPokeAllowed(invoker) === true`** (denied by default when all poke allow-lists are empty) | **Strictly requires `isPokeAllowed(invoker) === true`** (when `config.adminGroups` is non-empty, administrative commands additionally require `isChannelAdminAllowed(invoker) === true`) |

### Denial & Edge-Case Replies (English)
- Unauthorized poke: `"Access denied. Poke commands require an allowed server group or user allow-list entry."` (sent privately).
- Unauthorized admin command: `"Access denied. This command requires an allowed server group."`
- Empty poke or unrecognized poke text (from an authorized user): `"Usage: poke me with a command like 'play <song or URL>', 'skip', 'pause', or 'help' (the ! prefix is optional)."`
- Truncated poke detection (poke length >= 96 chars and resolution fails): append `"Note: TeamSpeak limits poke length (~100 chars). Use channel or private chat for long URLs."`

---

## 3. Command Reference

All replies MUST be in English with zero Chinese characters.

### Playback & Queue Commands (Standard)

| Command | Aliases | Arguments | Behavior |
| --- | --- | --- | --- |
| `!play` | `!p` | `<query \| URL \| #N \| id <id>> [-y\|-s\|-j\|-u]` | Resolves track (YouTube by default, or inferred from URL / source flag) and starts playing immediately (replaces queue unless `playKeepsQueue` is enabled). |
| `!add` | — | `<query \| URL \| #N \| id <id>> [-y\|-s\|-j\|-u]` | Appends track to the end of the queue; starts playing immediately if the bot is idle. |
| `!playnext` | `!pn` | `<query \| URL \| #N \| id <id>> [-y\|-s\|-j\|-u]` | Inserts track immediately after the current track; starts immediately if idle. |
| `!search` | `!find` | `<query> [-y\|-s\|-j\|-u]` | Searches the selected/default source (up to 8 results) and caches results for `!play #N` / `!add #N`. |
| `!skip` | `!next`, `!s`, `!n` | — | Advances playback to the next track in the queue. |
| `!prev` | — | — | Returns to the previous playable track in the queue. |
| `!pause` | — | — | Pauses current playback (clears auto-pause state). |
| `!resume` | — | — | Resumes paused playback. |
| `!now` | — | — | Shows current track title, artist, source, elapsed/total duration, and playback state. |
| `!queue` | `!list` | — | Shows current track and upcoming tracks with 1-based positions. |
| `!playlist` | — | `<URL or ID> [-y\|-s\|-j\|-u]` | Loads a YouTube/SoundCloud/self-hosted playlist into the queue and begins playback. |
| `!vote` | — | — | Records a vote to skip from the sender (`invokerUid`); skips when >= 50% of listeners in the channel vote. |
| `!help` | — | — | Lists enabled commands, source flags, and poke usage in English. |

### Administrative Commands

| Command | Aliases | Arguments | Behavior |
| --- | --- | --- | --- |
| `!stop` | — | — | Stops playback, fades/closes decoder, and clears the queue. |
| `!clear` | — | — | Clears upcoming tracks in the queue. |
| `!remove` | — | `<position>` | Removes the track at 1-based queue position. |
| `!vol` | — | `<0-100>` | Sets and persists output volume percentage (`0..100`). |
| `!mode` | — | `<seq \| loop \| random \| rloop>` | Sets and persists queue playback mode. |
| `!move` | — | `<channel name or ID>` | Moves the bot to the specified TeamSpeak channel. |

### Optional Saved-Queue Commands (when `savedQueuesEnabled` is on)
- `!save <name>` — Saves current queue to shared bucket.
- `!load [-a] <name>` — Loads saved queue (`-a` appends instead of replacing).
- `!queues` — Lists saved queues.
- When disabled, replies `"Saved queues are disabled in settings."`

### Source Flags
- `-y` → `youtube` (default)
- `-s` → `soundcloud`
- `-j` → `jellyfin` (only if enabled)
- `-u` → `subsonic` (only if enabled)
- Any pasted `http://` or `https://` URL auto-routes: YouTube URL → `youtube`, SoundCloud URL → `soundcloud`, direct audio/HLS/radio or other extractor site URL → `stream`.

---

## 4. Standardized Error Replies

| Condition | Reply Format |
| --- | --- |
| Missing `yt-dlp` | `"yt-dlp is not installed or not found. Run 'npm run setup:ytdlp' or place yt-dlp in the bin/ folder."` |
| Missing `ffmpeg` | `"FFmpeg is not installed or not found. Install FFmpeg on PATH or place it in the bin/ folder."` |
| Proxy failure | `"Proxy connection failed (<protocol>://<host>:<port>). Check that your proxy is running and reachable."` |
| Blocked / network timeout (no proxy) | `"Could not reach <source>. If it is blocked on your network, configure an HTTP or SOCKS5 proxy in Settings."` |
| Unsupported URL | `"Unsupported URL or no playable audio stream found: <url>"` |
| Bot offline | `"Bot is not connected to TeamSpeak."` |
