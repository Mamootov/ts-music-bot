# Changelog

[Back to README](README.md) · [Command Reference](docs/COMMANDS.md)

## Unreleased (Global Fork)

Forked from [`ZHANGTIANYAO1/teamspeak-music-bot`](https://github.com/ZHANGTIANYAO1/teamspeak-music-bot) `v1.18.1` (MIT License) and re-architected as a clean, cross-platform, English-only TeamSpeak 3 & TeamSpeak 6 music bot for free global audio sources.

### Added
- **Free Global Audio Sources**:
  - Dedicated **SoundCloud** provider (`-s` flag, search, track URLs, sets) via `yt-dlp`.
  - **Direct Audio / HLS / Radio Stream** provider (`stream`) supporting `.mp3`, `.ogg`, `.opus`, `.flac`, `.aac`, `.m4a`, `.wav`, `.m3u8`, `.pls`, Icecast/Shoutcast radio, and generic `yt-dlp` sites.
  - Cross-platform `yt-dlp` downloader (`npm run setup:ytdlp`) with HTTP/SOCKS5 proxy support.
- **Centralized HTTP / SOCKS5 Proxy Runtime**:
  - Single global proxy configuration governing `yt-dlp`, FFmpeg (including `seek()`), and HTTP metadata probes, with zero silent direct fallback.
  - Pure-Node loopback HTTP-to-SOCKS5 bridge (`127.0.0.1`) with remote DNS (`socks5h` / RFC 1928) and optional credentials.
  - Live **Test Proxy** endpoint and WebUI controls in Settings.
- **TeamSpeak Poke Commands & Per-Bot Allow-Lists**:
  - Control bots via TeamSpeak pokes with optional `!` prefix and private replies.
  - Fail-closed authorization via per-bot **Allowed Users (TeamSpeak Client UIDs)** and **Allowed Server Groups** (merged with global `adminGroups`).
- **Resilient TeamSpeak Server Resolution**:
  - Automatic public DNS fallback (`8.8.8.8`, `1.1.1.1`, `9.9.9.9`, configurable via `TS_DNS_SERVERS`) when OS/c-ares SRV lookups fail (e.g., Windows virtual adapter `127.0.0.1` DNS bug or broken router/VPN SRV forwarding).
  - Enabled myTeamSpeak **Server Nickname** lookups (`nicknameLookup: true`).
  - Automatic normalization for `host:port`, `[ipv6]:port`, and `ts3server://` bookmark URLs.
- **Cross-Platform Launchers & Localhost-First Defaults**:
  - Added root `run.bat` (Windows) and `run.sh` (Linux/macOS).
  - Default WebUI bind changed to `127.0.0.1:19300` (overridable via `WEB_HOST` / `WEB_PORT` or Settings).

### Changed
- Converted the entire WebUI, backend API responses, chat/poke replies, and scripts to clean English with full UTF-8 support for Persian and international track titles.
- Disabled optional self-hosted Jellyfin and Subsonic sources by default (re-enable anytime in Settings).
- Updated `GET /api/health` to report `ffmpeg` and `yt-dlp` readiness; updated Room Diagnostics accordingly.

### Removed
- Removed China-specific providers and sidecars: NetEase Cloud Music, QQ Music, Kugou, Bilibili, embedded Koa API server (`NeteaseCloudMusicApi`, `@sansenjian/qq-music-api`), and QQ login helper scripts.
- Removed Spotify / librespot integrations and Smart Playlists / Session Recap UI (`ListeningTools.vue`).
- Removed unused `qrcode` frontend dependency and obsolete upstream Chinese docs/scripts.
