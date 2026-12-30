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
import { ProxyConnectionError, type ProxyRuntime } from "../net/proxy.js";

export type SoundCloudProxyClient = Pick<ProxyRuntime, "fetchWithProxy" | "isEnabled">;

export interface SoundCloudPublicMetadata {
  title: string;
  artist: string;
  coverUrl?: string;
}

const RESERVED_SC_FIRST_SEGMENTS = new Set([
  "sets",
  "tracks",
  "playlists",
  "discover",
  "you",
  "search",
  "stream",
  "charts",
  "upload",
]);

const RESERVED_SC_SECOND_SEGMENTS = new Set([
  "sets",
  "tracks",
  "likes",
  "reposts",
  "following",
  "followers",
  "albums",
  "popular-tracks",
]);

function humanizeSlug(segment: string): string {
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    // keep raw segment if percent-encoding is malformed
  }
  return decoded.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Derive fallback artist/title metadata from a standard SoundCloud track URL
 * (`https://soundcloud.com/<artist>/<track-slug>`).
 */
export function parseSoundCloudUrlSlug(rawUrl: string): SoundCloudPublicMetadata | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (host !== "soundcloud.com" && host !== "m.soundcloud.com") {
    return null;
  }
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length < 2) return null;
  const artistSeg = segments[0].toLowerCase();
  const trackSeg = segments[1].toLowerCase();
  if (RESERVED_SC_FIRST_SEGMENTS.has(artistSeg) || RESERVED_SC_SECOND_SEGMENTS.has(trackSeg)) {
    return null;
  }
  const artist = humanizeSlug(segments[0]);
  const title = humanizeSlug(segments[1]);
  if (!title) return null;
  return { title, artist };
}

function stripTrailingByAuthor(title: string, authorName: string): string {
  if (!authorName) return title;
  const suffix = ` by ${authorName}`;
  if (title.toLowerCase().endsWith(suffix.toLowerCase())) {
    const trimmed = title.slice(0, title.length - suffix.length).trim();
    if (trimmed) return trimmed;
  }
  return title;
}

/**
 * Resolve public SoundCloud metadata using oEmbed (routed strictly through
 * `proxyClient.fetchWithProxy()` when supplied), falling back to URL slug parsing
 * on non-proxy errors or non-200 responses.
 */
export async function resolveSoundCloudPublicMetadata(
  rawUrl: string,
  proxyClient?: SoundCloudProxyClient,
): Promise<SoundCloudPublicMetadata | null> {
  const trimmedUrl = rawUrl.trim();
  const slug = parseSoundCloudUrlSlug(trimmedUrl);
  const oembedUrl = `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(trimmedUrl)}`;

  try {
    let res: Response;
    if (proxyClient) {
      res = await proxyClient.fetchWithProxy(oembedUrl, {
        method: "GET",
        timeoutMs: 8_000,
        maxResponseBytes: 256 * 1024,
        headers: {
          Accept: "application/json",
          "User-Agent": "Mozilla/5.0 (compatible; TSMusicBot/1.0)",
        },
      });
    } else {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error("oEmbed probe timed out")), 8_000);
      try {
        res = await fetch(oembedUrl, {
          method: "GET",
          signal: controller.signal,
          headers: {
            Accept: "application/json",
            "User-Agent": "Mozilla/5.0 (compatible; TSMusicBot/1.0)",
          },
        });
      } finally {
        clearTimeout(timer);
      }
    }

    if (res.ok) {
      const data = (await res.json()) as {
        title?: unknown;
        author_name?: unknown;
        thumbnail_url?: unknown;
      };
      const rawTitle = typeof data?.title === "string" ? data.title.trim() : "";
      if (rawTitle) {
        const authorName = typeof data.author_name === "string" ? data.author_name.trim() : "";
        const cleanTitle = stripTrailingByAuthor(rawTitle, authorName);
        const coverUrl = typeof data.thumbnail_url === "string" ? data.thumbnail_url.trim() : "";
        return {
          title: cleanTitle,
          artist: authorName || slug?.artist || "",
          ...(coverUrl ? { coverUrl } : {}),
        };
      }
    } else {
      void res.body?.cancel().catch(() => {});
    }
  } catch (err) {
    if (err instanceof ProxyConnectionError) {
      throw new SongUrlUnavailable({
        platform: "soundcloud",
        songId: trimmedUrl,
        code: "proxy_error",
        message: err.message,
      });
    }
    // Non-proxy oEmbed failure falls back to URL slug parsing below
  }

  return slug;
}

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
    name: entry.title?.trim() || "Unknown",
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

function entryToSongWithSlugFallback(entry: YtDlpSoundCloudEntry): Song {
  const song = entryToSong(entry);
  if (song.id && (song.name === "Unknown" || song.artist === "SoundCloud")) {
    const slug = parseSoundCloudUrlSlug(song.id);
    if (slug) {
      if (song.name === "Unknown" && slug.title) song.name = slug.title;
      if (song.artist === "SoundCloud" && slug.artist) song.artist = slug.artist;
    }
  }
  return song;
}

function buildSoundCloudRecommendedUrl(songId: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(toSoundCloudUrl(songId));
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (host !== "soundcloud.com" && host !== "m.soundcloud.com") return null;
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length < 2) return null;
  if (
    RESERVED_SC_FIRST_SEGMENTS.has(segments[0].toLowerCase()) ||
    RESERVED_SC_SECOND_SEGMENTS.has(segments[1].toLowerCase())
  ) {
    return null;
  }
  return `https://soundcloud.com/${segments[0]}/${segments[1]}/recommended`;
}

function parseSoundCloudJsonLines(raw: string): Song[] {
  const songs: Song[] = [];
  for (const line of raw.trim().split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      songs.push(entryToSongWithSlugFallback(JSON.parse(line) as YtDlpSoundCloudEntry));
    } catch {
      // skip malformed yt-dlp entry line
    }
  }
  return songs;
}

export class SoundCloudProvider implements MusicProvider {
  readonly platform = "soundcloud" as const;
  private quality = "bestaudio";
  private readonly ytdlp: YtDlpRunner;
  private readonly proxyClient?: SoundCloudProxyClient;

  constructor(ytdlp?: YtDlpRunner, proxyClient?: SoundCloudProxyClient) {
    this.ytdlp = ytdlp ?? new YtDlpRunner();
    this.proxyClient = proxyClient;
  }

  resolvePublicMetadata(songId: string): Promise<SoundCloudPublicMetadata | null> {
    return resolveSoundCloudPublicMetadata(toSoundCloudUrl(songId), this.proxyClient);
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
    try {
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
    } catch (err) {
      if (err instanceof SongUrlUnavailable && err.failure.code === "drm_protected") {
        const meta = await resolveSoundCloudPublicMetadata(url, this.proxyClient);
        if (meta?.title) {
          return {
            id: url,
            name: meta.title,
            artist: meta.artist || "SoundCloud",
            album: "SoundCloud",
            duration: 0,
            coverUrl: meta.coverUrl ?? "",
            platform: "soundcloud",
          };
        }
      }
      throw err;
    }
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

  async getRelatedSongs(seed: Song, options?: RelatedSongsOptions): Promise<Song[]> {
    const limit = Math.max(1, Math.min(25, options?.limit ?? 10));
    const fetchCount = Math.min(25, limit + 6);

    if (seed.platform === "soundcloud") {
      const recUrl = buildSoundCloudRecommendedUrl(seed.id);
      if (recUrl) {
        try {
          const raw = await this.ytdlp.run(
            [
              recUrl,
              "--dump-json",
              "--flat-playlist",
              "--playlist-end",
              String(fetchCount),
              "--no-warnings",
              "--quiet",
            ],
            {
              timeoutMs: 25_000,
              platform: "soundcloud",
              source: "SoundCloud",
              songId: seed.id,
              targetUrl: recUrl,
            },
          );
          const filtered = filterRelatedCandidates(parseSoundCloudJsonLines(raw), {
            seed,
            seenIds: options?.excludeIds,
            limit,
          });
          if (filtered.length > 0) return filtered;
        } catch (err) {
          if (blocksProviderForAdvance(toPlayFailure("soundcloud", seed.id, err).code)) {
            throw err;
          }
          // Fall through to query search when /recommended is unavailable.
        }
      }
    }

    let seedForQuery = seed;
    if (seed.platform === "soundcloud" && (!seed.name || seed.name === "Unknown")) {
      const slug = parseSoundCloudUrlSlug(seed.id);
      if (slug) {
        seedForQuery = { ...seed, name: slug.title, artist: slug.artist || seed.artist };
      }
    }
    const query = buildRelatedSearchQuery(seedForQuery);
    if (!query) return [];
    const total = Math.max(1, fetchCount);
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
    return filterRelatedCandidates(parseSoundCloudJsonLines(raw), {
      seed: seedForQuery,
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
