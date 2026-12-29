import type { Song } from "./provider.js";

export interface TrackMatchTarget {
  title: string;
  artist?: string;
  duration?: number;
}

const GENERIC_ARTISTS = new Set([
  "",
  "unknown",
  "unknown artist",
  "soundcloud",
  "youtube",
  "spotify",
  "stream",
]);

const TOPIC_SUFFIX_RE = /\s*-\s*topic$/i;
const ARTIST_SPLIT_RE = /\s*(?:,|&|\/|\bfeat\.?\b|\bft\.?\b|\bx\b)\s*/i;
const TOKEN_RE = /\p{L}[\p{L}\p{N}]*|\p{N}+/gu;

const SOFT_VARIANT_TERMS = [
  "live",
  "concert",
  "acoustic",
  "unplugged",
  "session",
  "tiny desk",
] as const;

const HARD_VARIANT_TERMS = [
  "remix",
  "slowed",
  "reverb",
  "sped up",
  "nightcore",
  "8d",
  "instrumental",
  "karaoke",
  "cover",
  "bass boosted",
  "reaction",
  "tutorial",
  "1 hour",
  "loop",
] as const;

function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}+/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(value: string): string[] {
  const normalized = normalizeText(value);
  return normalized ? (normalized.match(TOKEN_RE) ?? []) : [];
}

function isGenericArtist(artist?: string): boolean {
  if (!artist) return true;
  return GENERIC_ARTISTS.has(normalizeText(artist));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsPhrase(haystackNormalized: string, phrase: string): boolean {
  const normPhrase = normalizeText(phrase);
  if (!normPhrase) return false;
  if (/^[a-z0-9 ]+$/.test(normPhrase)) {
    return new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(normPhrase)}(?:$|[^a-z0-9])`, "i").test(
      haystackNormalized,
    );
  }
  return haystackNormalized.includes(normPhrase);
}

/**
 * Build a clean search query suitable for YouTube / SoundCloud matching.
 * Omits placeholder artists ("Unknown", "SoundCloud", "Spotify", etc.) and
 * avoids duplicating an artist name already present in the track title.
 */
export function buildTrackSearchQuery(title: string, artist?: string): string {
  const cleanTitle = title.replace(/\s+/g, " ").trim();
  const cleanArtist = (artist ?? "").replace(/\s+/g, " ").trim();
  if (!cleanTitle) return cleanArtist;
  if (isGenericArtist(cleanArtist)) return cleanTitle;

  const normTitle = normalizeText(cleanTitle);
  const normArtist = normalizeText(cleanArtist);
  if (normArtist && normTitle.includes(normArtist)) {
    return cleanTitle;
  }
  return `${cleanArtist} - ${cleanTitle}`;
}

/**
 * Score a search candidate against target track metadata.
 * Favors clean studio / Topic / Official Audio matches with close duration,
 * and penalizes live/remix/slowed/karaoke/1-hour variants unless requested.
 * Returns `-Infinity` when zero target title tokens match the candidate title.
 */
export function scoreTrackCandidate(target: TrackMatchTarget, candidate: Song): number {
  const targetTitleTokens = tokenize(target.title);
  if (targetTitleTokens.length === 0) return -Infinity;

  const candidateTitleTokens = new Set(tokenize(candidate.name));
  const uniqueTargetTitleTokens = [...new Set(targetTitleTokens)];
  let titleMatched = 0;
  for (const tok of uniqueTargetTitleTokens) {
    if (candidateTitleTokens.has(tok)) titleMatched++;
  }
  if (titleMatched === 0) return -Infinity;

  const titleRatio = titleMatched / uniqueTargetTitleTokens.length;
  let score = titleRatio * 50;

  const normCandidateArtist = normalizeText(candidate.artist);
  const normCandidateTitle = normalizeText(candidate.name);
  const normTargetTitle = normalizeText(target.title);

  // Artist overlap (0..30 pts)
  if (!isGenericArtist(target.artist)) {
    const artistTokens = new Set<string>();
    for (const part of target.artist!.split(ARTIST_SPLIT_RE)) {
      for (const tok of tokenize(part)) {
        artistTokens.add(tok);
      }
    }
    if (artistTokens.size > 0) {
      const candidateArtistPool = new Set([
        ...tokenize(candidate.artist.replace(TOPIC_SUFFIX_RE, "")),
        ...candidateTitleTokens,
      ]);
      let artistMatched = 0;
      for (const tok of artistTokens) {
        if (candidateArtistPool.has(tok)) artistMatched++;
      }
      score += (artistMatched / artistTokens.size) * 30;
    }
  }

  // Prefer clean studio / Topic / Official Audio releases
  if (TOPIC_SUFFIX_RE.test(candidate.artist.trim())) {
    score += 12;
  }
  if (
    containsPhrase(normCandidateTitle, "official audio") ||
    /\(\s*audio\s*\)|\[\s*audio\s*\]/i.test(normCandidateTitle)
  ) {
    score += 8;
  } else if (
    containsPhrase(normCandidateTitle, "official video") ||
    containsPhrase(normCandidateTitle, "official music video") ||
    containsPhrase(normCandidateTitle, "lyric")
  ) {
    score += 3;
  }

  // Penalize unwanted variants unless explicitly present in the target title
  const targetHasAny = (term: string) =>
    containsPhrase(normTargetTitle, term) ||
    (!isGenericArtist(target.artist) && containsPhrase(normalizeText(target.artist!), term));

  for (const term of SOFT_VARIANT_TERMS) {
    if (containsPhrase(normCandidateTitle, term) && !targetHasAny(term)) {
      score -= 18;
      break;
    }
  }
  for (const term of HARD_VARIANT_TERMS) {
    if (
      (containsPhrase(normCandidateTitle, term) || containsPhrase(normCandidateArtist, term)) &&
      !targetHasAny(term)
    ) {
      score -= 22;
      break;
    }
  }

  // Duration proximity bonus / penalty
  const targetDuration = typeof target.duration === "number" && Number.isFinite(target.duration) ? target.duration : 0;
  const candidateDuration = typeof candidate.duration === "number" && Number.isFinite(candidate.duration) ? candidate.duration : 0;
  if (targetDuration > 0 && candidateDuration > 0) {
    const diff = Math.abs(candidateDuration - targetDuration);
    if (diff <= 5) {
      score += 20;
    } else if (diff <= 15) {
      score += 12;
    } else if (diff <= 30) {
      score += 5;
    } else if (candidateDuration > Math.max(targetDuration * 3, targetDuration + 600)) {
      score -= 50;
    } else if (diff > 90) {
      score -= 25;
    }
  }

  return score;
}

const MIN_ACCEPTABLE_MATCH_SCORE = 15;

export function pickBestTrackMatch(target: TrackMatchTarget, candidates: readonly Song[]): Song | null {
  let best: Song | null = null;
  let bestScore = -Infinity;

  for (const candidate of candidates) {
    if (!candidate || typeof candidate.id !== "string" || !candidate.id.trim()) continue;
    const score = scoreTrackCandidate(target, candidate);
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }

  return best && bestScore >= MIN_ACCEPTABLE_MATCH_SCORE ? best : null;
}
