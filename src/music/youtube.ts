import {
  SongUrlUnavailable,
  toPlayFailure,
  type MusicProvider,
  type RelatedSongsOptions,
  type Song,
  type SongUrlResult,
  type Playlist,
  type SearchResult,
  type LyricLine,
  type QrCodeResult,
  type AuthStatus,
} from "./provider.js";
import { blocksProviderForAdvance } from "../bot/url-retry.js";
import { buildRelatedSearchQuery, filterRelatedCandidates } from "./related.js";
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

function extractYouTubeVideoId(idOrUrl: string): string | null {
  const trimmed = idOrUrl.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "").replace(/^m\./, "");
    if (host === "youtu.be") {
      const seg = parsed.pathname.split("/").filter(Boolean)[0] ?? "";
      return /^[a-zA-Z0-9_-]{11}$/.test(seg) ? seg : null;
    }
    if (host === "youtube.com" || host === "music.youtube.com") {
      const v = parsed.searchParams.get("v") ?? "";
      if (/^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const parts = parsed.pathname.split("/").filter(Boolean);
      if ((parts[0] === "shorts" || parts[0] === "embed" || parts[0] === "live") && /^[a-zA-Z0-9_-]{11}$/.test(parts[1] ?? "")) {
        return parts[1];
      }
    }
  } catch {
    return null;
  }
  return null;
}

function parseJsonLines(raw: string): Song[] {
  const songs: Song[] = [];
  for (const line of raw.trim().split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      songs.push(entryToSong(JSON.parse(line) as YtDlpEntry));
    } catch {
      // skip malformed yt-dlp entry line
    }
  }
  return songs;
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

  async getRelatedSongs(seed: Song, options?: RelatedSongsOptions): Promise<Song[]> {
    const limit = Math.max(1, Math.min(25, options?.limit ?? 10));
    const fetchCount = Math.min(25, limit + 6);
    const videoId = seed.platform === "youtube" ? extractYouTubeVideoId(seed.id) : null;

    if (videoId) {
      const mixUrl = `https://www.youtube.com/watch?v=${videoId}&list=RD${videoId}`;
      try {
        const raw = await this.ytdlp.run(
          [
            mixUrl,
            "--dump-json",
            "--flat-playlist",
            "--playlist-end",
            String(fetchCount),
            "--no-warnings",
            "--quiet",
          ],
          {
            timeoutMs: 25_000,
            platform: "youtube",
            source: "YouTube",
            songId: videoId,
            targetUrl: mixUrl,
          },
        );
        const filtered = filterRelatedCandidates(parseJsonLines(raw), {
          seed,
          seenIds: options?.excludeIds,
          limit,
        });
        if (filtered.length > 0) return filtered;
      } catch (err) {
        if (blocksProviderForAdvance(toPlayFailure("youtube", videoId, err).code)) {
          throw err;
        }
        // Fall through to query search when the RD mix endpoint is unavailable.
      }
    }

    const query = buildRelatedSearchQuery(seed);
    if (!query) return [];
    const searched = await this.search(query, fetchCount);
    return filterRelatedCandidates(searched.songs, {
      seed,
      seenIds: options?.excludeIds,
      limit,
    });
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
