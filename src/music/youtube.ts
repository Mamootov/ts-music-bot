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

interface YtDlpEntry {
  id?: string;
  title?: string;
  uploader?: string;
  channel?: string;
  artist?: string;
  duration?: number;
  thumbnail?: string;
}

function entryToSong(entry: YtDlpEntry): Song {
  return {
    id: entry.id ?? "",
    name: entry.title ?? "Unknown",
    artist: entry.artist ?? entry.uploader ?? entry.channel ?? "YouTube",
    album: "YouTube",
    duration: Math.round(entry.duration ?? 0),
    coverUrl: entry.thumbnail ?? "",
    platform: "youtube",
  };
}

export class YouTubeProvider implements MusicProvider {
  readonly platform = "youtube" as const;
  private quality = "bestaudio";
  private readonly ytdlp: YtDlpRunner;

  constructor(ytdlp?: YtDlpRunner) {
    this.ytdlp = ytdlp ?? new YtDlpRunner();
  }

  async search(query: string, limit = 5, offset = 0): Promise<SearchResult> {
    const total = Math.max(1, offset + limit);
    const raw = await this.ytdlp.run(
      [
        `ytsearch${total}:${query}`,
        "--dump-json",
        "--flat-playlist",
        "--no-warnings",
        "--quiet",
      ],
      { platform: "youtube", source: "YouTube" },
    );
    const lines = raw.trim().split(/\r?\n/).filter(Boolean);
    const songs: Song[] = lines
      .slice(offset, offset + limit)
      .map((line) => entryToSong(JSON.parse(line) as YtDlpEntry));
    return { songs, playlists: [], albums: [] };
  }

  async getSongUrl(songId: string): Promise<SongUrlResult | null> {
    const url = songId.startsWith("http")
      ? songId
      : `https://www.youtube.com/watch?v=${songId}`;
    const raw = await this.ytdlp.run(
      [
        url,
        "--get-url",
        "-f",
        "bestaudio[ext=webm]/bestaudio[ext=m4a]/bestaudio",
        "--no-warnings",
        "--quiet",
      ],
      {
        timeoutMs: 45_000,
        platform: "youtube",
        source: "YouTube",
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
    const url = songId.startsWith("http")
      ? songId
      : `https://www.youtube.com/watch?v=${songId}`;
    const raw = await this.ytdlp.run(
      [url, "--dump-json", "--no-warnings", "--quiet"],
      {
        platform: "youtube",
        source: "YouTube",
        songId,
        targetUrl: url,
      },
    );
    const firstLine = raw.trim().split(/\r?\n/).find(Boolean);
    if (!firstLine) return null;
    return entryToSong(JSON.parse(firstLine) as YtDlpEntry);
  }

  async getPlaylistSongs(playlistId: string): Promise<Song[]> {
    const url = playlistId.startsWith("http")
      ? playlistId
      : `https://www.youtube.com/playlist?list=${playlistId}`;
    const raw = await this.ytdlp.run(
      [url, "--dump-json", "--flat-playlist", "--no-warnings", "--quiet"],
      {
        timeoutMs: 60_000,
        platform: "youtube",
        source: "YouTube",
        songId: playlistId,
        targetUrl: url,
      },
    );
    const lines = raw.trim().split(/\r?\n/).filter(Boolean);
    return lines.map((line) => entryToSong(JSON.parse(line) as YtDlpEntry));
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
        nickname: status.version ? `YouTube (yt-dlp ${status.version})` : "YouTube (yt-dlp)",
        statusMessage: status.version ? `yt-dlp ${status.version}` : "Ready",
      };
    }
    return {
      loggedIn: false,
      nickname: "YouTube (yt-dlp not installed)",
      statusMessage: status.hint,
    };
  }
}

export { SongUrlUnavailable };
