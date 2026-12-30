import type { Song } from "./provider.js";

const GENERIC_ARTISTS = new Set([
  "youtube",
  "soundcloud",
  "unknown",
  "unknown artist",
  "spotify",
  "stream",
  "local",
  "various artists",
]);

const NOISE_BRACKET_RE =
  /\s*[(\[]\s*(?:official(?:\s+(?:music|lyric|audio|hd|4k))*\s*(?:video|audio|mv|visualizer|clip)?|lyrics?(?:\s+video)?|audio(?:\s+only)?|music\s+video|visualizer|hd|4k|hq|mv|explicit|clean|remaster(?:ed)?(?:\s+\d{4})?|full\s+song|full\s+audio|live\s+at\s+[^)\]]+)\s*[)\]]/giu;

const FEAT_RE = /(?:^|[\s([\-])(?:feat|ft|featuring)\.?\s+[^()[\]\-–—|]+/giu;

const UNAVAILABLE_TITLE_RE =
  /^(?:\[(?:deleted|private)\s+video\]|(?:deleted|private)\s+video|unavailable|video\s+unavailable)$/i;

const MIN_AUTOPLAY_DURATION_SEC = 30;
const MAX_AUTOPLAY_DURATION_SEC = 900;
const LONG_SEED_THRESHOLD_SEC = 600;

function stripNoise(value: string): string {
  return value
    .replace(NOISE_BRACKET_RE, " ")
    .replace(FEAT_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanArtistName(artist: string): string {
  const trimmed = artist.replace(/\s*-\s*topic$/i, "").trim();
  if (!trimmed || GENERIC_ARTISTS.has(trimmed.toLowerCase())) return "";
  return trimmed;
}

function normalizeTokenText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Produce a Unicode-safe (English, Persian/Arabic, etc.) comparison key for
 * deduplicating related-track suggestions across providers and upload variants.
 */
export function normalizeTrackFingerprint(artist: string, title: string): string {
  const normArtist = normalizeTokenText(stripNoise(cleanArtistName(artist)));
  let normTitle = normalizeTokenText(stripNoise(title));
  if (!normTitle) return "";
  if (normArtist && normTitle.startsWith(`${normArtist} `) && normTitle.length > normArtist.length + 1) {
    normTitle = normTitle.slice(normArtist.length).trim();
  }
  return normArtist ? `${normArtist}|${normTitle}` : normTitle;
}

/**
 * Return true when a track is unsuitable for automatic radio queueing
 * (missing metadata, deleted/private placeholders, short clips, or long mixes).
 */
export function isBadAutoplayCandidate(candidate: Song, seed?: Song): boolean {
  const id = candidate.id?.trim();
  const name = candidate.name?.trim();
  if (!id || !name) return true;
  if (UNAVAILABLE_TITLE_RE.test(name)) return true;

  const duration = Number.isFinite(candidate.duration) ? candidate.duration : 0;
  if (duration > 0 && duration < MIN_AUTOPLAY_DURATION_SEC) return true;

  const seedDuration = seed && Number.isFinite(seed.duration) ? seed.duration : 0;
  if (duration > MAX_AUTOPLAY_DURATION_SEC && seedDuration <= LONG_SEED_THRESHOLD_SEC) {
    return true;
  }
  return false;
}

export function buildRelatedSearchQuery(seed: Song): string {
  const cleanTitle = stripNoise(seed.name ?? "");
  const artist = cleanArtistName(seed.artist ?? "");
  if (!cleanTitle || cleanTitle.toLowerCase() === "unknown") {
    return artist;
  }
  if (!artist) return cleanTitle;
  const lowerTitle = cleanTitle.toLowerCase();
  const lowerArtist = artist.toLowerCase();
  if (lowerTitle.includes(lowerArtist)) return cleanTitle;
  return `${artist} ${cleanTitle}`;
}

export interface FilterRelatedOptions {
  seed?: Song;
  seenIds?: ReadonlySet<string>;
  seenFingerprints?: ReadonlySet<string>;
  limit?: number;
}

export function relatedTrackKey(song: Pick<Song, "platform" | "id">): string {
  return `${song.platform}:${song.id.trim()}`;
}

export function filterRelatedCandidates(
  candidates: Song[],
  options: FilterRelatedOptions = {},
): Song[] {
  const limit = Math.max(0, options.limit ?? 10);
  if (limit === 0) return [];

  const seed = options.seed;
  const seedKey = seed?.id ? relatedTrackKey(seed) : "";
  const seedFp = seed ? normalizeTrackFingerprint(seed.artist, seed.name) : "";
  const batchIds = new Set<string>();
  const batchFps = new Set<string>();
  const out: Song[] = [];

  for (const candidate of candidates) {
    if (isBadAutoplayCandidate(candidate, seed)) continue;
    const rawId = candidate.id.trim();
    const key = relatedTrackKey(candidate);
    if (seedKey && key === seedKey) continue;
    if (options.seenIds?.has(key) || options.seenIds?.has(rawId)) continue;
    if (batchIds.has(key)) continue;

    const fp = normalizeTrackFingerprint(candidate.artist, candidate.name);
    if (fp) {
      if (seedFp && fp === seedFp) continue;
      if (options.seenFingerprints?.has(fp)) continue;
      if (batchFps.has(fp)) continue;
      batchFps.add(fp);
    }

    batchIds.add(key);
    out.push({ ...candidate, id: rawId, name: candidate.name.trim() });
    if (out.length >= limit) break;
  }

  return out;
}
