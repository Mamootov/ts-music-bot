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

interface YtDlpSoundCloudEntry {
  id?: string;
  title?: string;
  uploader?: string;
  artist?: string;
  creator?: string;
  duration?: number;
  thumbnail?: string;
  webpage_url?: string;
  url?: string;
}

function resolveEntryId(entry: YtDlpSoundCloudEntry): string {
  const candidate = entry.webpage_url ?? entry.url ?? entry.id ?? "";
  return String(candidate).trim();
}

function entryToSong(entry: YtDlpSoundCloudEntry): Song {
  return {
    id: resolveEntryId(entry),
    name: entry.title ?? "Unknown",
    artist: entry.artist ?? entry.uploader ?? entry.creator ?? "SoundCloud",
    album: "SoundCloud",
    duration: Math.round(entry.duration ?? 0),
    coverUrl: entry.thumbnail ?? "",
    platform: "soundcloud",
  };
}

function toSoundCloudUrl(idOrUrl: string): string {
  const trimmed = idOrUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://api.soundcloud.com/tracks/${trimmed}`;
}

export class SoundCloudProvider implements MusicProvider {
  readonly platform = "soundcloud" as const;
  private quality = "bestaudio";
  private readonly ytdlp: YtDlpRunner;

  constructor(ytdlp?: YtDlpRunner) {
    this.ytdlp = ytdlp ?? new YtDlpRunner();
  }

  async search(query: string, limit = 5, offset = 0): Promise<SearchResult> {
    const total = Math.max(1, offset + limit);
    const raw = await this.ytdlp.run(
      [
        `scsearch${total}:${query}`,
        "--dump-json",
        "--flat-playlist",
        "--no-warnings",
        "--quiet",
      ],
      { platform: "soundcloud", source: "SoundCloud" },
    );
    const lines = raw.trim().split(/\r?\n/).filter(Boolean);
    const songs: Song[] = lines
      .slice(offset, offset + limit)
      .map((line) => entryToSong(JSON.parse(line) as YtDlpSoundCloudEntry));
    return { songs, playlists: [], albums: [] };
  }

  async getSongUrl(songId: string): Promise<SongUrlResult | null> {
    const url = toSoundCloudUrl(songId);
    const raw = await this.ytdlp.run(
      [
        url,
        "--get-url",
        "-f",
        "bestaudio/best",
        "--no-warnings",
        "--quiet",
      ],
      {
        timeoutMs: 45_000,
        platform: "soundcloud",
        source: "SoundCloud",
        songId,
        targetUrl: url,
      },
    );
    const audioUrl = raw.trim().split(/\r?\n/)[0]?.trim();
    return audioUrl ? { url: audioUrl } : null;
  }

  setQuality(quality: string): void {
    this.quality = quality;
  }

  getQuality(): string {
    return this.quality;
  }

  async getSongDetail(songId: string): Promise<Song | null> {
    const url = toSoundCloudUrl(songId);
    const raw = await this.ytdlp.run(
      [url, "--dump-json", "--no-warnings", "--quiet"],
      {
        platform: "soundcloud",
        source: "SoundCloud",
        songId,
        targetUrl: url,
      },
    );
    const firstLine = raw.trim().split(/\r?\n/).find(Boolean);
    if (!firstLine) return null;
    return entryToSong(JSON.parse(firstLine) as YtDlpSoundCloudEntry);
  }

  async getPlaylistSongs(playlistId: string): Promise<Song[]> {
    const url = toSoundCloudUrl(playlistId);
    const raw = await this.ytdlp.run(
      [url, "--dump-json", "--flat-playlist", "--no-warnings", "--quiet"],
      {
        timeoutMs: 60_000,
        platform: "soundcloud",
        source: "SoundCloud",
        songId: playlistId,
        targetUrl: url,
      },
    );
    const lines = raw.trim().split(/\r?\n/).filter(Boolean);
    return lines.map((line) => entryToSong(JSON.parse(line) as YtDlpSoundCloudEntry));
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
    const status = await this.ytdlp.getStatus();
    if (status.available) {
      return {
        loggedIn: true,
        nickname: status.version ? `SoundCloud (yt-dlp ${status.version})` : "SoundCloud (yt-dlp)",
        statusMessage: status.version ? `yt-dlp ${status.version}` : "Ready",
      };
    }
    return {
      loggedIn: false,
      nickname: "SoundCloud (yt-dlp not installed)",
      statusMessage: status.hint,
    };
  }
}

export { SongUrlUnavailable };
