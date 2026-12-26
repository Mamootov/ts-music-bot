# TSMusicBot — Global TeamSpeak 3 & TeamSpeak 6 Music Bot

A clean, English-only, locally run TeamSpeak 3 / TeamSpeak 6 headless music bot powered by **YouTube**, **SoundCloud**, **direct HTTP/HLS internet radio & public audio URLs** (`yt-dlp` + `ffmpeg`), **local audio uploads**, and optional self-hosted **Jellyfin / Subsonic** libraries — with centralized **HTTP / SOCKS5 proxy support**, **TeamSpeak channel/private chat & poke commands**, and a localhost-bound **WebUI**.

> Derived from the open-source MIT project [`ZHANGTIANYAO1/teamspeak-music-bot`](https://github.com/ZHANGTIANYAO1/teamspeak-music-bot), stripped of China-specific sidecar APIs and localized into an international, zero-account, plug-and-play personal music bot.

---

## Key Features

- **Headless TeamSpeak 3 & TeamSpeak 6 Client**: Connects directly as an independent voice client (UDP voice + Opus audio) so you can run the bot on your own machine right alongside your normal TeamSpeak client.
- **Resilient Server Resolution**: Supports TeamSpeak **SRV** (`_ts3._udp`), **TSDNS**, **Server Nicknames** (`named.myteamspeak.com`), `host:port`, and `ts3server://` links — with automatic public DNS fallback (`8.8.8.8`, `1.1.1.1`, `9.9.9.9`, overridable via `TS_DNS_SERVERS`) when OS/router SRV lookups fail on Windows or behind VPNs.
- **Free Global Audio Sources (No API Keys or Paid Subscriptions)**:
  - **YouTube** (`-y`, default) — keyword search, video URLs, Shorts, and playlists via `yt-dlp`.
  - **SoundCloud** (`-s`) — keyword search, track URLs (`soundcloud.com`, `on.soundcloud.com`), and sets via `yt-dlp`.
  - **Direct Audio / HLS / Radio Streams & Public Sites** — play `.mp3`, `.ogg`, `.opus`, `.flac`, `.aac`, `.m4a`, `.wav`, `.m3u8`, `.pls`, Icecast/Shoutcast live radio streams, and generic public `yt-dlp` sites (Bandcamp, Twitch, Vimeo, Mixcloud, etc.).
  - **Local Audio Uploads** — drag-and-drop audio or video files in the WebUI (video containers automatically remux only the audio track).
  - **Optional Self-Hosted Libraries** — disabled by default; enable Jellyfin (`-j`) or Subsonic (`-u`) in Settings if desired.
- **Full UTF-8 Support**: Search, display, and play Persian and international track titles without encoding issues.
- **TeamSpeak Chat & Poke Controls**:
  - Control playback from channel chat, private messages, or **TeamSpeak pokes** (the `!` prefix is optional in pokes).
  - Fine-grained per-bot **Poke Allow-Lists**: authorize teammates by **TeamSpeak Server Group IDs** and/or **TeamSpeak Client UIDs** (fail-closed by default).
- **Centralized HTTP / SOCKS5 Proxy Support**:
  - One global proxy setting governs 100% of `yt-dlp` lookups, HTTP/HLS metadata probes, and FFmpeg audio downloads (including `seek()`).
  - Built-in zero-dependency loopback HTTP-to-SOCKS5 bridge (`127.0.0.1` ephemeral port) with remote DNS (`socks5h` / RFC 1928 ATYP `0x03`) and optional authentication.
  - Fails loudly with zero silent direct fallback when the configured proxy is unreachable, and includes a live **Test Proxy** button in Settings.
- **Localhost WebUI (`http://127.0.0.1:19300`)**:
  - Multi-instance management, live queue controls, room loudness normalization & diagnostics (`ffmpeg` + `yt-dlp` readiness + voice test tone), and write-only secret handling.

---

## Quick Start (Windows, Linux, macOS)

### Prerequisites

- **Node.js**: `>=22.12.0` (Node 22 LTS recommended) or `>=24.0.0`.
- **FFmpeg**: Bundled automatically via `ffmpeg-static`, or install system `ffmpeg` on `PATH` / inside `bin/`.
- **yt-dlp**: Installed automatically with `npm run setup:ytdlp` (saved into `bin/`) or system `yt-dlp` on `PATH`.

### 1. Clone, Install Dependencies & `yt-dlp`

```bash
git clone https://github.com/Mamootov/ts-music-bot.git
cd ts-music-bot
npm install
npm install --prefix web
npm run setup:ytdlp
npm run build
```

Verify native modules (`@discordjs/opus` and `better-sqlite3`):

```bash
npm run check:native
```

If you switched Node.js versions after installing, run `npm rebuild` (or re-run `scripts\setup.bat` on Windows / `bash scripts/setup.sh` on Linux/macOS).

### 2. Launch the Bot

**Option A — npm (all platforms)**:

```bash
npm start
```

**Option B — One-click launcher scripts**:
- **Windows**: Double-click `run.bat` (or run `run.bat` in PowerShell / Command Prompt).
- **Linux / macOS**: Run `./run.sh` (or `bash run.sh`).

**Option C — Docker**:

```bash
docker compose -f scripts/docker/docker-compose.yml up -d --build
```

Open the WebUI in your browser at:

```text
http://127.0.0.1:19300
```

> Override the bind address or port anytime with `WEB_HOST` and `WEB_PORT` environment variables (e.g., `WEB_PORT=19400 npm start`), or configure them under **Settings → WebUI Server** in the dashboard.

### 3. First-Run Setup & Connect to TeamSpeak

1. Create your local admin account on the first-run screen.
2. Open **Settings → Bot Instances → New Bot**.
3. Enter your TeamSpeak server address, UDP voice port (default `9987`), nickname, optional channel name/ID & server/channel passwords, and protocol (`Auto`, `TS3`, or `TS6`).
4. Click **Start** to connect the bot to your TeamSpeak channel. You can stay connected with your regular TeamSpeak client at the same time.

---

## TeamSpeak Chat & Poke Commands

Default prefix: `!` (configurable in `data/config.json`).

### Playback & Queue Commands

| Command | Aliases / Flags | Description |
| --- | --- | --- |
| `!play <query \| #N \| id <id> \| URL>` | `!p`, `-y` / `-s` / `-j` / `-u` | Play a track or URL immediately |
| `!add <query \| #N \| id <id> \| URL>` | `-y` / `-s` / `-j` / `-u` | Append track to queue (starts if idle) |
| `!playnext <query \| #N \| URL>` | `!pn`, `-y` / `-s` / `-j` / `-u` | Insert track next in queue |
| `!search <query>` | `!find`, `-y` / `-s` / `-j` / `-u` | Search and pick with `!play #N` / `!add #N` |
| `!playlist <URL \| ID>` | `-y` / `-s` / `-j` / `-u` | Load a YouTube playlist, SoundCloud set, or library playlist |
| `!skip` / `!next` | `!s`, `!n` | Skip to the next track |
| `!prev` | — | Return to the previous track |
| `!pause` / `!resume` | — | Pause or resume playback |
| `!stop` | — | Stop playback and clear the queue |
| `!vol <0-100>` | — | Set output volume (0–100%) |
| `!mode <seq \| loop \| random \| rloop>` | — | Set playback loop/shuffle mode |
| `!queue` | `!list` | Show the current queue |
| `!now` | — | Show the currently playing track |
| `!remove <pos>` | — | Remove a track at 1-based queue position |
| `!clear` | — | Clear upcoming tracks |
| `!vote` | — | Vote to skip the current track |
| `!move <channel>` | — | Move the bot to a channel (by name or ID) |
| `!follow` | — | Move the bot to your current channel |
| `!save` / `!load [-a]` / `!queues` | — | Save, load, or list shared queues (when enabled in Settings) |
| `!help` | — | Show available commands |

See [docs/COMMANDS.md](docs/COMMANDS.md) for the full command and access-control reference, and [CHANGELOG.md](CHANGELOG.md) for release notes.

### Controlling the Bot via TeamSpeak Poke

Teammates do not need to share a channel chat window to control the bot — they can **poke** the bot directly:

- The `!` prefix is **optional** in pokes: both `play Daft Punk` and `!play Daft Punk`, `skip`, `pause`, `vol 50`, and `help` work.
- All poke responses are delivered privately back to the sender.
- **Authorization (Fail-Closed by Default)**: Open **Settings → Bot Instances → Edit Bot** and configure:
  - **Allowed Server Groups (Poke)**: TeamSpeak Server Group IDs (e.g. `6, 12`). Global `adminGroups` are also merged for poke authorization.
  - **Allowed Users (TeamSpeak Client UIDs)**: Exact TeamSpeak unique IDs (e.g. `abc123XYZ=`), verified immediately without extra queries.
- **Poke Length Note**: TeamSpeak limits pokes to ~100 characters. For long URLs, send the command in channel chat or private message instead.

---

## Centralized Proxy Configuration (HTTP & SOCKS5)

If YouTube, SoundCloud, or internet radio streams are blocked or throttled on your network:

1. Open **Settings → Proxy** in the WebUI.
2. Enable the proxy, choose **HTTP** or **SOCKS5**, and enter your host, port, and optional username/password.
3. Click **Test Proxy** to verify connectivity and measure latency before saving.
4. Click **Save Proxy Settings** — changes apply live without restarting the bot.

- Localhost / loopback requests and local uploaded audio automatically bypass the proxy.
- If the proxy is unreachable or authentication fails, playback fails immediately with a clear error message and never silently falls back to a direct connection.

---

## Diagnostics & Health Endpoint

- Check runtime health anytime at `GET http://127.0.0.1:19300/api/health` (returns `{ status: "ok", version, binaries: { ffmpeg, ytdlp } }`).
- Open the **Room Controls / Diagnostics** panel in the WebUI to inspect `ffmpeg` and `yt-dlp` status, decoder health, voice frames sent, and run a **Test Tone** directly in your TeamSpeak channel.

---

## Development & Testing

```bash
npm run check:native      # Verify @discordjs/opus & better-sqlite3 ABI
node scripts/check-docs.mjs
npm test                  # Run backend & frontend Vitest suites
npm run build             # Type-check & build backend + Vue 3 SPA
```

---

## License & Attribution

Released under the [MIT License](LICENSE).

Originally forked and adapted from [`ZHANGTIANYAO1/teamspeak-music-bot`](https://github.com/ZHANGTIANYAO1/teamspeak-music-bot) (MIT License). All original copyright and MIT license terms are preserved in [LICENSE](LICENSE).
