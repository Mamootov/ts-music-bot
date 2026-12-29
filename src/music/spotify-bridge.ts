import { parseSpotifyRef, type SpotifyRef } from "../bot/song-ref.js";
import { ProxyConnectionError, type ProxyRuntime } from "../net/proxy.js";
import { SongUrlUnavailable, type Song } from "./provider.js";

export type SpotifyProxyClient = Pick<ProxyRuntime, "fetchWithProxy" | "isEnabled">;

export interface SpotifyTrackMetadata {
  id: string;
  uri: string;
  title: string;
  artist: string;
  album: string;
  duration: number; // seconds
  coverUrl: string;
}

export interface SpotifyResolvedCollection {
  kind: "track" | "playlist" | "album";
  id: string;
  name: string;
  coverUrl: string;
  tracks: SpotifyTrackMetadata[];
}

export interface CachedBridgedMatch {
  platform: "youtube" | "soundcloud";
  id: string;
  duration: number;
  coverUrl: string;
}

export interface SpotifyBridgeOptions {
  metadataTtlMs?: number;
  matchTtlMs?: number;
  maxCacheEntries?: number;
  now?: () => number;
}

const DEFAULT_METADATA_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MATCH_TTL_MS = 30 * 60 * 1000;
const DEFAULT_MAX_CACHE_ENTRIES = 200;
const MAX_SHORT_LINK_HOPS = 5;
const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const ALLOWED_SPOTIFY_REDIRECT_HOSTS = new Set([
  "spotify.link",
  "open.spotify.com",
  "play.spotify.com",
  "spotify.app.link",
  "www.spotify.com",
]);

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export function isSpotifyBridgedSongId(id: string): boolean {
  return typeof id === "string" && id.startsWith("spotify:");
}

export function spotifyTrackToSong(
  track: SpotifyTrackMetadata,
  platform: "youtube" | "soundcloud",
): Song {
  return {
    id: track.uri,
    name: track.title,
    artist: track.artist,
    album: track.album,
    duration: track.duration,
    coverUrl: track.coverUrl,
    platform,
  };
}

function cleanText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function extractCoverUrl(obj: Record<string, unknown> | undefined | null): string {
  if (!obj) return "";
  const visual = obj.visualIdentity as { image?: Array<{ url?: unknown }> } | undefined;
  if (Array.isArray(visual?.image)) {
    const url = cleanText(visual.image[0]?.url);
    if (url) return url;
  }
  const coverArt = obj.coverArt as { sources?: Array<{ url?: unknown }> } | undefined;
  if (Array.isArray(coverArt?.sources)) {
    const url = cleanText(coverArt.sources[0]?.url);
    if (url) return url;
  }
  const images = obj.images as Array<{ url?: unknown }> | undefined;
  if (Array.isArray(images)) {
    const url = cleanText(images[0]?.url);
    if (url) return url;
  }
  return "";
}

function extractArtistText(obj: Record<string, unknown>): string {
  const artists = obj.artists as Array<{ name?: unknown }> | undefined;
  if (Array.isArray(artists) && artists.length > 0) {
    const names = artists.map((a) => cleanText(a?.name)).filter(Boolean);
    if (names.length > 0) return names.join(", ");
  }
  return cleanText(obj.subtitle);
}

function extractTrackIdFromUri(uri: unknown): string {
  if (typeof uri !== "string") return "";
  const match = /^spotify:track:([A-Za-z0-9]+)$/i.exec(uri.trim());
  return match ? match[1] : "";
}

function durationMsToSeconds(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return 0;
  return Math.round(raw / 1000);
}

function decodeBase64Utf8(raw: string): string {
  return Buffer.from(raw.replace(/\s+/g, ""), "base64").toString("utf8");
}

function extractEntityFromEmbedHtml(html: string): Record<string, unknown> | null {
  const nextDataMatch = /<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (nextDataMatch?.[1]) {
    try {
      const parsed = JSON.parse(nextDataMatch[1]) as {
        props?: { pageProps?: { state?: { data?: { entity?: unknown } } } };
      };
      const entity = parsed?.props?.pageProps?.state?.data?.entity;
      if (entity && typeof entity === "object" && !Array.isArray(entity)) {
        return entity as Record<string, unknown>;
      }
    } catch {
      // fall through to initial-state script fallback
    }
  }

  const initialStateMatch = /<script\b[^>]*\bid=["']initial-state["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (initialStateMatch?.[1]) {
    try {
      const decoded = decodeBase64Utf8(initialStateMatch[1]);
      const parsed = JSON.parse(decoded) as {
        data?: { entity?: unknown };
        entity?: unknown;
      };
      const entity = parsed?.data?.entity ?? parsed?.entity;
      if (entity && typeof entity === "object" && !Array.isArray(entity)) {
        return entity as Record<string, unknown>;
      }
    } catch {
      // fall through to null
    }
  }

  return null;
}

/**
 * Extract public track/playlist/album metadata from a Spotify embed page HTML document.
 * Pure function exported for deterministic unit testing.
 */
export function parseSpotifyEmbedHtml(
  html: string,
  kind: "track" | "playlist" | "album",
  id: string,
): SpotifyResolvedCollection | null {
  if (!html || typeof html !== "string") return null;
  const entity = extractEntityFromEmbedHtml(html);
  if (!entity) return null;

  const entityName = cleanText(entity.name ?? entity.title);
  const entityCoverUrl = extractCoverUrl(entity);

  if (kind === "track") {
    if (!entityName) return null;
    const rawUri = typeof entity.uri === "string" && entity.uri.startsWith("spotify:")
      ? entity.uri.trim()
      : `spotify:track:${id}`;
    const trackId = extractTrackIdFromUri(rawUri) || id;
    const albumObj = entity.album as { name?: unknown } | undefined;
    const albumName = cleanText(albumObj?.name) || "Spotify";
    const track: SpotifyTrackMetadata = {
      id: trackId,
      uri: rawUri,
      title: entityName,
      artist: extractArtistText(entity) || "Spotify",
      album: albumName,
      duration: durationMsToSeconds(entity.duration),
      coverUrl: entityCoverUrl,
    };
    return {
      kind: "track",
      id,
      name: entityName,
      coverUrl: entityCoverUrl,
      tracks: [track],
    };
  }

  const rawList = entity.trackList;
  if (!Array.isArray(rawList)) return null;

  const tracks: SpotifyTrackMetadata[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const rawItem = rawList[i];
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) continue;
    const item = rawItem as Record<string, unknown>;
    const title = cleanText(item.title ?? item.name);
    if (!title) continue;
    const uriTrackId = extractTrackIdFromUri(item.uri);
    const trackId = uriTrackId || cleanText(item.uid) || `${id}-${i}`;
    const uri = uriTrackId
      ? `spotify:track:${uriTrackId}`
      : `spotify:meta:${id}:${i}`;
    const itemCover = extractCoverUrl(item) || entityCoverUrl;
    tracks.push({
      id: trackId,
      uri,
      title,
      artist: extractArtistText(item) || "Spotify",
      album: entityName || (kind === "album" ? "Spotify Album" : "Spotify Playlist"),
      duration: durationMsToSeconds(item.duration),
      coverUrl: itemCover,
    });
  }

  if (tracks.length === 0) return null;

  return {
    kind,
    id,
    name: entityName || (kind === "album" ? "Spotify Album" : "Spotify Playlist"),
    coverUrl: entityCoverUrl,
    tracks,
  };
}

function parseSpotifyOEmbed(
  payload: unknown,
  id: string,
): SpotifyResolvedCollection | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const data = payload as { title?: unknown; author_name?: unknown; thumbnail_url?: unknown };
  const rawTitle = cleanText(data.title);
  if (!rawTitle) return null;

  let title = rawTitle;
  let artist = cleanText(data.author_name);
  if (!artist) {
    const seoMatch = /^(.+?)\s*[-–—]\s*(?:song(?:\s+and\s+lyrics)?|single|track)\s+by\s+(.+)$/i.exec(rawTitle);
    if (seoMatch) {
      title = cleanText(seoMatch[1]);
      artist = cleanText(seoMatch[2]);
    }
  }
  const coverUrl = cleanText(data.thumbnail_url);
  const track: SpotifyTrackMetadata = {
    id,
    uri: `spotify:track:${id}`,
    title,
    artist: artist || "Spotify",
    album: "Spotify",
    duration: 0,
    coverUrl,
  };
  return {
    kind: "track",
    id,
    name: title,
    coverUrl,
    tracks: [track],
  };
}

function extractSpotifyRefFromHtml(html: string): SpotifyRef | null {
  const refreshMatch = /<meta\b[^>]*http-equiv=["']refresh["'][^>]*content=["'][^"']*url=([^"'>]+)["']/i.exec(html);
  if (refreshMatch?.[1]) {
    const ref = parseSpotifyRef(refreshMatch[1].trim());
    if (ref && ref.kind !== "short") return ref;
  }
  const canonicalMatch = /<link\b[^>]*rel=["']canonical["'][^>]*href=["']([^"']+)["']/i.exec(html);
  if (canonicalMatch?.[1]) {
    const ref = parseSpotifyRef(canonicalMatch[1].trim());
    if (ref && ref.kind !== "short") return ref;
  }
  const urlMatch = /https:\/\/open\.spotify\.com\/(?:intl-[a-z]{2}(?:-[a-z0-9]+)?\/)?(?:track|playlist|album)\/[A-Za-z0-9]{10,40}/i.exec(html);
  if (urlMatch?.[0]) {
    const ref = parseSpotifyRef(urlMatch[0]);
    if (ref && ref.kind !== "short") return ref;
  }
  return null;
}

function spotifyFailure(
  songId: string,
  code: SongUrlUnavailable["failure"]["code"],
  message: string,
): SongUrlUnavailable {
  return new SongUrlUnavailable({
    platform: "stream",
    songId,
    code,
    message,
  });
}

function isAllowedSpotifyRedirectHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^www\./, "");
  return ALLOWED_SPOTIFY_REDIRECT_HOSTS.has(lower) || ALLOWED_SPOTIFY_REDIRECT_HOSTS.has(hostname.toLowerCase());
}

/**
 * Accountless Spotify metadata bridge (no Premium, no API key, no `librespot`).
 * Extracts public track/playlist/album metadata from Spotify embed/oEmbed pages
 * strictly through `ProxyRuntime.fetchWithProxy()` when a proxy runtime is supplied.
 */
export class SpotifyBridge {
  private readonly proxyClient?: SpotifyProxyClient;
  private readonly metadataTtlMs: number;
  private readonly matchTtlMs: number;
  private readonly maxCacheEntries: number;
  private readonly now: () => number;

  private readonly metadataCache = new Map<string, CacheEntry<SpotifyResolvedCollection>>();
  private readonly shortUrlCache = new Map<string, CacheEntry<SpotifyRef>>();
  private readonly matchCache = new Map<string, CacheEntry<CachedBridgedMatch>>();

  constructor(proxyClient?: SpotifyProxyClient, opts: SpotifyBridgeOptions = {}) {
    this.proxyClient = proxyClient;
    this.metadataTtlMs = opts.metadataTtlMs ?? DEFAULT_METADATA_TTL_MS;
    this.matchTtlMs = opts.matchTtlMs ?? DEFAULT_MATCH_TTL_MS;
    this.maxCacheEntries = opts.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES;
    this.now = opts.now ?? (() => Date.now());
  }

  private getCached<T>(map: Map<string, CacheEntry<T>>, key: string): T | null {
    const entry = map.get(key);
    if (!entry) return null;
    if (this.now() >= entry.expiresAt) {
      map.delete(key);
      return null;
    }
    return entry.value;
  }

  private setCached<T>(map: Map<string, CacheEntry<T>>, key: string, value: T, ttlMs: number): void {
    if (ttlMs <= 0) return;
    if (map.has(key)) map.delete(key);
    while (map.size >= this.maxCacheEntries) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
    map.set(key, { value, expiresAt: this.now() + ttlMs });
  }

  getCachedMatch(spotifySongId: string): CachedBridgedMatch | null {
    return this.getCached(this.matchCache, spotifySongId);
  }

  setCachedMatch(spotifySongId: string, match: CachedBridgedMatch): void {
    this.setCached(this.matchCache, spotifySongId, match, this.matchTtlMs);
  }

  deleteCachedMatch(spotifySongId: string): void {
    this.matchCache.delete(spotifySongId);
  }

  private async doFetch(
    url: string,
    init: RequestInit & { timeoutMs?: number; maxResponseBytes?: number },
  ): Promise<Response> {
    try {
      if (this.proxyClient) {
        return await this.proxyClient.fetchWithProxy(url, init);
      }
      const controller = new AbortController();
      const timeoutMs = init.timeoutMs ?? 10_000;
      const timer = setTimeout(() => controller.abort(new Error("Spotify metadata request timed out")), timeoutMs);
      try {
        const { timeoutMs: _timeoutMs, maxResponseBytes, ...nativeInit } = init;
        const res = await fetch(url, { ...nativeInit, signal: controller.signal });
        if (typeof maxResponseBytes === "number" && maxResponseBytes >= 0 && res.body) {
          const reader = res.body.getReader();
          const chunks: Uint8Array[] = [];
          let total = 0;
          try {
            while (total < maxResponseBytes) {
              const { done, value } = await reader.read();
              if (done || !value) break;
              const remaining = maxResponseBytes - total;
              if (value.byteLength >= remaining) {
                chunks.push(value.subarray(0, remaining));
                total = maxResponseBytes;
                break;
              }
              chunks.push(value);
              total += value.byteLength;
            }
          } finally {
            void reader.cancel().catch(() => {});
          }
          return new Response(Buffer.concat(chunks), {
            status: res.status,
            statusText: res.statusText,
            headers: res.headers,
          });
        }
        return res;
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      if (err instanceof ProxyConnectionError) {
        throw spotifyFailure(url, "proxy_error", err.message);
      }
      if (err instanceof SongUrlUnavailable) {
        throw err;
      }
      if (this.proxyClient?.isEnabled()) {
        throw spotifyFailure(url, "proxy_error", "Proxy connection failed while reaching Spotify.");
      }
      throw spotifyFailure(
        url,
        "network_blocked",
        "Could not reach Spotify. If it is blocked on your network, configure an HTTP or SOCKS5 proxy in Settings.",
      );
    }
  }

  private mapHttpError(status: number, songId: string): SongUrlUnavailable {
    if (status === 429) {
      return spotifyFailure(
        songId,
        "network_blocked",
        "Spotify rate-limited metadata requests (HTTP 429). Please wait a moment and try again.",
      );
    }
    if (status === 401 || status === 403 || status === 404) {
      return spotifyFailure(
        songId,
        "not_found",
        "Spotify track, playlist, or album is private, unavailable, or not found.",
      );
    }
    if (status >= 500) {
      return spotifyFailure(
        songId,
        this.proxyClient?.isEnabled() ? "proxy_error" : "network_blocked",
        `Spotify returned HTTP ${status} while fetching metadata.`,
      );
    }
    return spotifyFailure(
      songId,
      "unsupported_url",
      `Unsupported Spotify URL or metadata response (HTTP ${status}).`,
    );
  }

  async expandShortUrl(shortUrl: string): Promise<SpotifyRef> {
    const trimmed = shortUrl.trim();
    const cached = this.getCached(this.shortUrlCache, trimmed);
    if (cached) return cached;

    let currentUrl = trimmed;
    for (let hop = 0; hop < MAX_SHORT_LINK_HOPS; hop++) {
      let parsed: URL;
      try {
        parsed = new URL(currentUrl);
      } catch {
        throw spotifyFailure(trimmed, "unsupported_url", `Invalid Spotify short link: ${trimmed}`);
      }
      if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !isAllowedSpotifyRedirectHost(parsed.hostname)) {
        throw spotifyFailure(
          trimmed,
          "unsupported_url",
          "Spotify short link redirected to an unsupported host.",
        );
      }

      const res = await this.doFetch(currentUrl, {
        method: "GET",
        redirect: "manual",
        timeoutMs: 8_000,
        maxResponseBytes: 128 * 1024,
        headers: {
          "User-Agent": BROWSER_USER_AGENT,
          Accept: "text/html,application/xhtml+xml,*/*",
        },
      });

      if ([301, 302, 303, 307, 308].includes(res.status)) {
        void res.body?.cancel().catch(() => {});
        const location = res.headers.get("location");
        if (!location) {
          throw spotifyFailure(trimmed, "unsupported_url", "Spotify short link redirect had no destination.");
        }
        let nextUrl: URL;
        try {
          nextUrl = new URL(location, currentUrl);
        } catch {
          throw spotifyFailure(trimmed, "unsupported_url", "Spotify short link returned an invalid redirect.");
        }
        if ((nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") || !isAllowedSpotifyRedirectHost(nextUrl.hostname)) {
          throw spotifyFailure(
            trimmed,
            "unsupported_url",
            "Spotify short link redirected to an unsupported host.",
          );
        }
        const resolved = parseSpotifyRef(nextUrl.href);
        if (resolved && resolved.kind !== "short") {
          this.setCached(this.shortUrlCache, trimmed, resolved, this.metadataTtlMs);
          return resolved;
        }
        currentUrl = nextUrl.href;
        continue;
      }

      if (res.status === 429 || res.status === 404 || res.status === 403 || res.status === 401 || res.status >= 500) {
        void res.body?.cancel().catch(() => {});
        throw this.mapHttpError(res.status, trimmed);
      }

      if (res.ok) {
        const html = await res.text();
        const extracted = extractSpotifyRefFromHtml(html);
        if (extracted) {
          this.setCached(this.shortUrlCache, trimmed, extracted, this.metadataTtlMs);
          return extracted;
        }
      } else {
        void res.body?.cancel().catch(() => {});
      }

      throw spotifyFailure(
        trimmed,
        "unsupported_url",
        `Could not resolve Spotify short link to a track, playlist, or album: ${trimmed}`,
      );
    }

    throw spotifyFailure(trimmed, "unsupported_url", "Spotify short link exceeded maximum redirects.");
  }

  async resolve(inputRef: SpotifyRef): Promise<SpotifyResolvedCollection> {
    const ref = inputRef.kind === "short" ? await this.expandShortUrl(inputRef.url) : inputRef;
    if (ref.kind === "short") {
      throw spotifyFailure(inputRef.url, "unsupported_url", `Unsupported Spotify link: ${inputRef.url}`);
    }

    const cacheKey = `${ref.kind}:${ref.id}`;
    const cached = this.getCached(this.metadataCache, cacheKey);
    if (cached) return cached;

    const embedUrl = `https://open.spotify.com/embed/${ref.kind}/${ref.id}`;
    let parsed: SpotifyResolvedCollection | null = null;
    let fatalError: SongUrlUnavailable | null = null;

    try {
      const res = await this.doFetch(embedUrl, {
        method: "GET",
        timeoutMs: 10_000,
        maxResponseBytes: 2 * 1024 * 1024,
        headers: {
          "User-Agent": BROWSER_USER_AGENT,
          "Accept-Language": "en-US,en;q=0.9",
          Accept: "text/html,application/xhtml+xml,*/*",
        },
      });
      if (res.ok) {
        const html = await res.text();
        parsed = parseSpotifyEmbedHtml(html, ref.kind, ref.id);
      } else {
        void res.body?.cancel().catch(() => {});
        const mapped = this.mapHttpError(res.status, ref.url);
        if (res.status === 429 || res.status === 404 || res.status === 403 || res.status === 401 || ref.kind !== "track") {
          fatalError = mapped;
        }
      }
    } catch (err) {
      if (err instanceof SongUrlUnavailable && (err.failure.code === "proxy_error" || ref.kind !== "track")) {
        throw err;
      }
      fatalError = err instanceof SongUrlUnavailable ? err : null;
    }

    if (fatalError) {
      throw fatalError;
    }

    if (!parsed && ref.kind === "track") {
      const oembedUrl = `https://open.spotify.com/oembed?url=${encodeURIComponent(`https://open.spotify.com/track/${ref.id}`)}`;
      const res = await this.doFetch(oembedUrl, {
        method: "GET",
        timeoutMs: 8_000,
        maxResponseBytes: 256 * 1024,
        headers: {
          "User-Agent": BROWSER_USER_AGENT,
          Accept: "application/json",
        },
      });
      if (!res.ok) {
        void res.body?.cancel().catch(() => {});
        throw this.mapHttpError(res.status, ref.url);
      }
      const data = await res.json();
      parsed = parseSpotifyOEmbed(data, ref.id);
    }

    if (!parsed || parsed.tracks.length === 0) {
      throw spotifyFailure(
        ref.url,
        "not_found",
        "Spotify track, playlist, or album is private, unavailable, or not found.",
      );
    }

    this.setCached(this.metadataCache, cacheKey, parsed, this.metadataTtlMs);
    return parsed;
  }
}
