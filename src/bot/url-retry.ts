import { SongUrlUnavailable } from "../music/provider.js";
import type { PlayFailureCode, SongUrlResult } from "../music/provider.js";

/** Failures that apply to the whole provider/environment for the current queue transition. */
export function blocksProviderForAdvance(code: PlayFailureCode | undefined): boolean {
  return (
    code === "ytdlp_missing" ||
    code === "ffmpeg_missing" ||
    code === "proxy_error" ||
    code === "source_disabled"
  );
}

/** Failures that cannot succeed by retrying immediately. */
function isDeterministicFailure(code: PlayFailureCode): boolean {
  return (
    code === "ytdlp_missing" ||
    code === "ffmpeg_missing" ||
    code === "proxy_error" ||
    code === "unsupported_url" ||
    code === "drm_protected" ||
    code === "source_disabled"
  );
}

/** Upper bound on retries per quality level, whatever the config says. */
export const MAX_URL_RETRIES = 5;

/** Default delay before retrying the same quality; grows linearly (250, 500 ...). */
export const DEFAULT_URL_RETRY_BACKOFF_MS = 250;

/** Short delay before trying the next fallback quality level. */
export const QUALITY_SWITCH_BACKOFF_MS = 120;

/** Normalize a config value into a usable retry count (0..MAX_URL_RETRIES). */
export function normalizeRetryCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.min(MAX_URL_RETRIES, Math.max(0, Math.trunc(value)));
}

export interface ResolveUrlWithRetryOptions {
  /** Extra attempts per quality level after the first. 0 = one attempt each. */
  retries: unknown;
  /** Resolve one URL. `undefined` means "the provider's configured quality". */
  resolve: (quality?: string) => Promise<SongUrlResult | null>;
  /** Lower quality levels to try after the primary budget is spent. */
  fallbacks?: string[];
  /** Checked before every attempt — stop / disconnect aborts the budget. */
  isCancelled?: () => boolean;
  backoffMs?: number;
  /** Called once per failed attempt (logging hook). */
  onAttemptFailed?: (info: {
    attempt: number;
    total: number;
    quality?: string;
    error?: unknown;
  }) => void;
  /** Called once when the budget is spent (never on cancellation). */
  onExhausted?: (info: { quality?: string; error: unknown }) => void;
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

export async function resolveUrlWithRetry(
  opts: ResolveUrlWithRetryOptions,
): Promise<SongUrlResult | null> {
  const retries = normalizeRetryCount(opts.retries);
  const backoffMs = opts.backoffMs ?? DEFAULT_URL_RETRY_BACKOFF_MS;
  const sleep =
    opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const plan: Array<{ quality?: string; fallback: boolean }> = [];
  for (let i = 0; i <= retries; i++) plan.push({ quality: undefined, fallback: false });
  for (const quality of opts.fallbacks ?? []) plan.push({ quality, fallback: true });

  let sameQualityAttempt = 0;
  let lastError: unknown;
  let lastQuality: string | undefined;

  for (let i = 0; i < plan.length; i++) {
    const step = plan[i];
    if (opts.isCancelled?.()) return null;

    if (i > 0) {
      const wait = step.fallback
        ? QUALITY_SWITCH_BACKOFF_MS
        : backoffMs * sameQualityAttempt;
      if (wait > 0) await sleep(wait);
      if (opts.isCancelled?.()) return null;
    }

    let error: unknown;
    let result: SongUrlResult | null = null;
    try {
      result = await opts.resolve(step.quality);
    } catch (err) {
      error = err;
    }
    if (opts.isCancelled?.()) return null;
    if (result?.url) return result;
    lastError = error;
    lastQuality = step.quality;
    opts.onAttemptFailed?.({ attempt: i + 1, total: plan.length, quality: step.quality, error });
    if (error instanceof SongUrlUnavailable && isDeterministicFailure(error.failure.code)) break;
    sameQualityAttempt = step.fallback ? 0 : sameQualityAttempt + 1;
  }

  opts.onExhausted?.({ quality: lastQuality, error: lastError });
  return null;
}
