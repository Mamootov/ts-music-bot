import path from "node:path";
import {
  SongUrlUnavailable,
  type MusicProvider,
  type Song,
  type SongUrlResult,
  type Playlist,
  type SearchResult,
  type LyricLine,
  type QrCodeResult,
  type AuthStatus,
} from "./provider.js";
import { YtDlpRunner } from "./ytdlp.js";
import { ProxyConnectionError, type ProxyRuntime } from "../net/proxy.js";
import { getFfmpegStatus } from "../audio/player.js";

const DIRECT_AUDIO_EXTENSIONS = new Set([
  ".mp3",
  ".ogg",
  ".opus",
  ".flac",
  ".aac",
  ".m4a",
  ".wav",
  ".m3u8",
  ".pls",
]);

const DIRECT_CONTENT_TYPES = [
  "audio/",
  "application/ogg",
  "application/vnd.apple.mpegurl",
  "application/x-mpegurl",
  "audio/x-mpegurl",
  "audio/x-scpls",
];

const ICECAST_HEADER_NAMES = ["icy-name", "icy-br", "icy-genre", "icy-metaint", "icy-description"];

interface YtDlpGenericJson {
  id?: string;
  title?: string;
  uploader?: string;
  artist?: string;
  channel?: string;
  duration?: number;
  thumbnail?: string;
  webpage_url?: string;
  url?: string;
  is_live?: boolean;
  entries?: YtDlpGenericJson[];
}

export type StreamProxyClient = Pick<ProxyRuntime, "fetchWithProxy" | "isEnabled">;

function unsupportedUrlError(rawUrl: string): SongUrlUnavailable {
  return new SongUrlUnavailable({
    platform: "stream",
    songId: rawUrl,
    code: "unsupported_url",
    message: `Unsupported URL or no playable audio stream found: ${rawUrl}`,
  });
}

function parseHttpUrl(rawUrl: string): URL {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) throw unsupportedUrlError(rawUrl);
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw unsupportedUrlError(rawUrl);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw unsupportedUrlError(rawUrl);
  }
  return parsed;
}

function hasDirectAudioExtension(parsed: URL): boolean {
  const ext = path.extname(parsed.pathname).toLowerCase();
  return DIRECT_AUDIO_EXTENSIONS.has(ext);
}

function isDirectAudioHeaders(headers: Headers): boolean {
  const contentType = (headers.get("content-type") ?? "").toLowerCase().split(";")[0].trim();
  if (contentType && DIRECT_CONTENT_TYPES.some((prefix) => contentType.startsWith(prefix))) {
    return true;
  }
  return ICECAST_HEADER_NAMES.some((h) => headers.has(h));
}

function fallbackTitleFromUrl(parsed: URL): string {
  const base = path.basename(parsed.pathname);
  if (base && base !== "/") {
    try {
      const decoded = decodeURIComponent(base).replace(/\.[^.]+$/, "").trim();
      if (decoded) return decoded;
    } catch {
      const clean = base.replace(/\.[^.]+$/, "").trim();
      if (clean) return clean;
    }
  }
  return parsed.hostname;
}

function directSongFromProbe(url: string, parsed: URL, headers?: Headers | null): Song {
  const icyName = headers?.get("icy-name")?.trim();
  const icyGenre = headers?.get("icy-genre")?.trim();
  return {
    id: url,
    name: icyName || fallbackTitleFromUrl(parsed),
    artist: icyGenre || parsed.hostname,
    album: "Stream",
    duration: 0,
    coverUrl: "",
    platform: "stream",
  };
}

function genericEntryToSong(entry: YtDlpGenericJson, fallbackUrl: string, fallbackHost: string): Song {
  const id = String(entry.webpage_url ?? entry.url ?? fallbackUrl).trim() || fallbackUrl;
  const duration = entry.is_live ? 0 : Math.round(entry.duration ?? 0);
  return {
    id,
    name: entry.title ?? fallbackHost,
    artist: entry.artist ?? entry.uploader ?? entry.channel ?? fallbackHost,
    album: "Stream",
    duration: Number.isFinite(duration) && duration >= 0 ? duration : 0,
    coverUrl: entry.thumbnail ?? "",
    platform: "stream",
  };
}

export class StreamProvider implements MusicProvider {
  readonly platform = "stream" as const;
  private quality = "bestaudio";
  private readonly ytdlp: YtDlpRunner;
  private readonly proxyClient?: StreamProxyClient;
  /** Remember URLs confirmed to be direct HTTP/HLS/Icecast audio streams so getSongUrl skips yt-dlp. */
  private readonly knownDirectUrls = new Set<string>();

  constructor(ytdlp?: YtDlpRunner, proxyClient?: StreamProxyClient) {
    this.ytdlp = ytdlp ?? new YtDlpRunner();
    this.proxyClient = proxyClient;
  }

  private async doFetch(url: string, init: RequestInit & { timeoutMs?: number }): Promise<Response> {
    if (this.proxyClient) {
      return this.proxyClient.fetchWithProxy(url, init);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("Probe timed out")), init.timeoutMs ?? 6_000);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  private async probeHeaders(url: string): Promise<Headers | null> {
    try {
      const headRes = await this.doFetch(url, {
        method: "HEAD",
        timeoutMs: 6_000,
      });
      if (headRes.ok) {
        return headRes.headers;
      }
      if ([403, 405, 501].includes(headRes.status)) {
        const rangeRes = await this.doFetch(url, {
          method: "GET",
          headers: { Range: "bytes=0-1023", "Icy-MetaData": "1" },
          timeoutMs: 6_000,
        });
        if (rangeRes.ok || rangeRes.status === 206) {
          return rangeRes.headers;
        }
      }
      return null;
    } catch (err) {
      if (err instanceof ProxyConnectionError) {
        throw new SongUrlUnavailable({
          platform: "stream",
          songId: url,
          code: "proxy_error",
          message: err.message,
        });
      }
      return null;
    }
  }

  async resolveUrl(rawUrl: string): Promise<{ songs: Song[]; isPlaylist: boolean }> {
    const parsed = parseHttpUrl(rawUrl);
    const url = rawUrl.trim();

    if (hasDirectAudioExtension(parsed)) {
      this.knownDirectUrls.add(url);
      // Optional best-effort header probe for Icecast metadata / proxy fail-loud
      const headers = this.proxyClient?.isEnabled() ? await this.probeHeaders(url) : null;
      return {
        songs: [directSongFromProbe(url, parsed, headers)],
        isPlaylist: false,
      };
    }

    const headers = await this.probeHeaders(url);
    if (headers && isDirectAudioHeaders(headers)) {
      this.knownDirectUrls.add(url);
      return {
        songs: [directSongFromProbe(url, parsed, headers)],
        isPlaylist: false,
      };
    }

    // Fallback to generic yt-dlp extractor (Bandcamp, Twitch, Vimeo, Mixcloud, etc.)
    const raw = await this.ytdlp.run(
      [url, "--dump-single-json", "--no-warnings", "--quiet"],
      {
        timeoutMs: 45_000,
        platform: "stream",
        source: "stream",
        songId: url,
        targetUrl: url,
      },
    );
    const trimmedOut = raw.trim();
    if (!trimmedOut) {
      throw unsupportedUrlError(url);
    }

    let payload: YtDlpGenericJson;
    try {
      payload = JSON.parse(trimmedOut) as YtDlpGenericJson;
    } catch {
      throw unsupportedUrlError(url);
    }

    if (Array.isArray(payload.entries) && payload.entries.length > 0) {
      const songs = payload.entries
        .filter((e): e is YtDlpGenericJson => Boolean(e))
        .map((e) => genericEntryToSong(e, url, parsed.hostname));
      if (songs.length === 0) throw unsupportedUrlError(url);
      return { songs, isPlaylist: songs.length > 1 };
    }

    if (!payload.title && !payload.url && !payload.webpage_url) {
      throw unsupportedUrlError(url);
    }

    return {
      songs: [genericEntryToSong(payload, url, parsed.hostname)],
      isPlaylist: false,
    };
  }

  async search(_query: string, _limit = 5, _offset = 0): Promise<SearchResult> {
    return { songs: [], playlists: [], albums: [] };
  }

  async getSongDetail(songId: string): Promise<Song | null> {
    const resolved = await this.resolveUrl(songId);
    return resolved.songs[0] ?? null;
  }

  async getSongUrl(songId: string): Promise<SongUrlResult | null> {
    const parsed = parseHttpUrl(songId);
    const url = songId.trim();

    if (hasDirectAudioExtension(parsed) || this.knownDirectUrls.has(url)) {
      return { url };
    }

    const headers = await this.probeHeaders(url);
    if (headers && isDirectAudioHeaders(headers)) {
      this.knownDirectUrls.add(url);
      return { url };
    }

    const raw = await this.ytdlp.run(
      [url, "--get-url", "-f", "bestaudio/best", "--no-warnings", "--quiet"],
      {
        timeoutMs: 45_000,
        platform: "stream",
        source: "stream",
        songId: url,
        targetUrl: url,
      },
    );
    const audioUrl = raw.trim().split(/\r?\n/)[0]?.trim();
    if (!audioUrl) {
      throw unsupportedUrlError(url);
    }
    return { url: audioUrl };
  }

  setQuality(quality: string): void {
    this.quality = quality;
  }

  getQuality(): string {
    return this.quality;
  }

  async getPlaylistSongs(playlistId: string): Promise<Song[]> {
    const resolved = await this.resolveUrl(playlistId);
    return resolved.songs;
  }

  async getRecommendPlaylists(): Promise<Playlist[]> {
    return [];
  }

  async getAlbumSongs(_albumId: string): Promise<Song[]> {
    return [];
  }

  async getLyrics(_songId: string): Promise<LyricLine[]> {
    return [];
  }

  async getQrCode(): Promise<QrCodeResult> {
    return { qrUrl: "", key: "" };
  }

  async checkQrCodeStatus(
    _key: string,
  ): Promise<"waiting" | "scanned" | "confirmed" | "expired"> {
    return "expired";
  }

  setCookie(_cookie: string): void {}
  getCookie(): string {
    return "";
  }

  async getAuthStatus(): Promise<AuthStatus> {
    const ffmpeg = getFfmpegStatus();
    if (ffmpeg.available) {
      return {
        loggedIn: true,
        nickname: "Direct Stream / Radio",
        statusMessage: "Ready (HTTP/HLS/Radio & generic URLs)",
      };
    }
    return {
      loggedIn: false,
      nickname: "Direct Stream (FFmpeg missing)",
      statusMessage: ffmpeg.hint,
    };
  }
}
