import type { Platform } from "../music/provider.js";

/**
 * Parsing helpers for picking an exact song or playlist in !play / !add /
 * !playnext / !playlist queries:
 *  - A song reference: an explicit `id <id>` / `id:<id>` or supported platform URL
 *  - A selection index: "#N" referencing the Nth result of the previous !search
 *  - A playlist reference: a supported playlist URL
 */

export interface SongRef {
  id: string;
  /**
   * Platform inferred from a URL. `null` means the platform was not encoded in
   * the reference (e.g. a bare `id:`), so the caller falls back to the
   * command's source flag / default provider.
   */
  platform: Platform | null;
}

export interface PlaylistRef {
  id: string;
  platform: Platform;
}

/** Drop the [URL]...[/URL] or [URL=...]...[/URL] BBCode that TeamSpeak wraps around pasted links. */
export function stripUrlBBCode(text: string): string {
  return (text ?? "").replace(/\[\/?url(?:=[^\]]*)?\]/gi, " ");
}

/**
 * Could this token plausibly be an explicit track ID on a supported source?
 *   - Numeric IDs (e.g. Subsonic/Jellyfin numeric IDs)
 *   - 11+ char alphanumeric/dash/underscore IDs (YouTube 11-char IDs, Jellyfin GUIDs)
 */
function looksLikeSongId(token: string): boolean {
  return /^(?:\d+|[0-9A-Za-z_-]{11,})$/.test(token);
}

const YOUTUBE_ID_RE = /^[0-9A-Za-z_-]{11}$/;

function extractHttpUrl(text: string): { raw: string; parsed: URL } | null {
  const urlMatch = /https?:\/\/[^\s\]"'<>]+/i.exec(text);
  if (!urlMatch) return null;
  const cleaned = urlMatch[0].replace(/[.,;)\]]+$/, "");
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return { raw: cleaned, parsed };
  } catch {
    return null;
  }
}

function isSoundCloudHost(host: string): boolean {
  return host === "soundcloud.com" || host === "m.soundcloud.com" || host === "on.soundcloud.com";
}

function isSoundCloudSetUrl(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (host !== "soundcloud.com" && host !== "m.soundcloud.com") return false;
  return /^\/[^/]+\/sets\/[^/]+/i.test(parsed.pathname);
}

/** Extract a YouTube video ID from watch, short, music, shorts, live, or embed URLs. */
function extractYouTubeVideoId(text: string): string | null {
  const found = extractHttpUrl(text);
  if (!found) return null;
  const { parsed } = found;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (host === "youtu.be") {
    const id = parsed.pathname.replace(/^\/+/, "").split("/")[0] ?? "";
    return YOUTUBE_ID_RE.test(id) ? id : null;
  }
  if (host === "youtube.com" || host === "m.youtube.com" || host === "music.youtube.com") {
    const v = parsed.searchParams.get("v") ?? "";
    if (YOUTUBE_ID_RE.test(v)) return v;
    const pathMatch = /^\/(?:shorts|embed|live|v)\/([0-9A-Za-z_-]{11})(?:[/?#]|$)/.exec(parsed.pathname);
    if (pathMatch) return pathMatch[1];
  }
  return null;
}

/**
 * Detect an explicit song reference in a query:
 *   - `id <id>` / `id:<id>` -> platform from flags/default (`null`)
 *   - YouTube watch / short / music / shorts / embed URL -> `{ id, platform: "youtube" }`
 *   - SoundCloud track / short URL -> `{ id: url, platform: "soundcloud" }`
 *   - Any other HTTP(S) URL (direct stream, radio, Bandcamp, Vimeo, etc.) -> `{ id: url, platform: "stream" }`
 * Returns `null` for plain search terms or non-HTTP(S) schemes.
 */
export function parseSongRef(raw: string): SongRef | null {
  const q = stripUrlBBCode(raw).trim();
  if (!q) return null;

  const idPrefix = /^id(:\s*|\s+)(\S+)$/i.exec(q);
  if (idPrefix) {
    const id = idPrefix[2].replace(/[.,;)\]]+$/, "");
    if (idPrefix[1].startsWith(":") || looksLikeSongId(id)) {
      return { id, platform: null };
    }
  }

  const ytId = extractYouTubeVideoId(q);
  if (ytId) {
    return { id: ytId, platform: "youtube" };
  }

  const httpUrl = extractHttpUrl(q);
  if (httpUrl) {
    const host = httpUrl.parsed.hostname.toLowerCase().replace(/^www\./, "");
    if (isSoundCloudHost(host) && !isSoundCloudSetUrl(httpUrl.parsed)) {
      return { id: httpUrl.raw, platform: "soundcloud" };
    }
    return { id: httpUrl.raw, platform: "stream" };
  }

  return null;
}

/**
 * Detect a "#N" selection token (1-based) referencing the previous !search.
 * Returns the positive integer, or `null` when the query is not a selection.
 */
export function parseSelectionIndex(raw: string): number | null {
  const m = /^#\s*(\d+)$/.exec((raw ?? "").trim());
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Detect a supported playlist URL (YouTube playlist or SoundCloud set, with or
 * without TeamSpeak [URL] BBCode).
 * Returns `null` for plain playlist names or bare IDs.
 */
export function parsePlaylistRef(raw: string): PlaylistRef | null {
  const q = stripUrlBBCode(raw).trim();
  if (!q) return null;

  const found = extractHttpUrl(q);
  if (!found) return null;
  const { raw: url, parsed } = found;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (
    host === "youtube.com" ||
    host === "m.youtube.com" ||
    host === "music.youtube.com" ||
    host === "youtu.be"
  ) {
    const list = parsed.searchParams.get("list") ?? "";
    if (/^[\w-]+$/.test(list)) {
      return { id: list, platform: "youtube" };
    }
  }

  if (isSoundCloudSetUrl(parsed)) {
    return { id: url, platform: "soundcloud" };
  }

  return null;
}

/**
 * Detect a URL that points strictly to a playlist/set (not a concrete YouTube
 * watch/short video that happens to carry `&list=...`).
 * Used by !play, !add, /play-url, and /resolve-url so watch URLs stay single tracks.
 */
export function parsePurePlaylistRef(raw: string): PlaylistRef | null {
  const playlistRef = parsePlaylistRef(raw);
  if (!playlistRef) return null;
  const songRef = parseSongRef(raw);
  if (playlistRef.platform === "youtube" && songRef?.platform === "youtube") {
    return null;
  }
  return playlistRef;
}
