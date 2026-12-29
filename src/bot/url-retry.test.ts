import { describe, expect, it, vi } from "vitest";
import { SongUrlUnavailable, toPlayFailure } from "../music/provider.js";
import type { PlayFailureCode, SongUrlResult } from "../music/provider.js";
import {
  MAX_URL_RETRIES,
  DEFAULT_URL_RETRY_BACKOFF_MS,
  QUALITY_SWITCH_BACKOFF_MS,
  normalizeRetryCount,
  resolveUrlWithRetry,
  blocksProviderForAdvance,
} from "./url-retry.js";

const ok = (url = "https://cdn.example/track.mp3"): SongUrlResult => ({ url });

function recordingSleep() {
  const delays: number[] = [];
  return { delays, sleep: async (ms: number) => void delays.push(ms) };
}

describe("normalizeRetryCount", () => {
  it("accepts 0..MAX, clamps out-of-range, and treats non-numbers as zero", () => {
    expect(normalizeRetryCount(0)).toBe(0);
    expect(normalizeRetryCount(2.9)).toBe(2);
    expect(normalizeRetryCount(-3)).toBe(0);
    expect(normalizeRetryCount(99)).toBe(MAX_URL_RETRIES);
    expect(normalizeRetryCount(undefined)).toBe(0);
    expect(normalizeRetryCount("3")).toBe(0);
    expect(normalizeRetryCount(Number.NaN)).toBe(0);
  });
});

describe("blocksProviderForAdvance", () => {
  it("blocks advance on environment/proxy/disabled failures but not per-track failures", () => {
    expect(blocksProviderForAdvance("ytdlp_missing")).toBe(true);
    expect(blocksProviderForAdvance("ffmpeg_missing")).toBe(true);
    expect(blocksProviderForAdvance("proxy_error")).toBe(true);
    expect(blocksProviderForAdvance("source_disabled")).toBe(true);
    expect(blocksProviderForAdvance("not_found")).toBe(false);
    expect(blocksProviderForAdvance("unsupported_url")).toBe(false);
    expect(blocksProviderForAdvance("drm_protected")).toBe(false);
    expect(blocksProviderForAdvance("unknown")).toBe(false);
  });
});

describe("resolveUrlWithRetry", () => {
  it.each(["ytdlp_missing", "ffmpeg_missing", "proxy_error", "unsupported_url", "source_disabled", "drm_protected"] as PlayFailureCode[])(
    "stops immediately on deterministic failure (%s)",
    async (code) => {
      const error = new SongUrlUnavailable({
        platform: "youtube",
        songId: "vid1",
        code,
        message: `Failure: ${code}`,
      });
      const resolve = vi.fn(async () => { throw error; });
      const onExhausted = vi.fn();
      const { sleep, delays } = recordingSleep();

      expect(await resolveUrlWithRetry({ retries: 5, fallbacks: ["192"], resolve, onExhausted, sleep })).toBeNull();
      expect(resolve).toHaveBeenCalledTimes(1);
      expect(delays).toEqual([]);
      expect(onExhausted).toHaveBeenCalledExactlyOnceWith({ error, quality: undefined });
    },
  );

  it("retries transient null/thrown errors up to 1 + retries attempts", async () => {
    const resolve = vi
      .fn<() => Promise<SongUrlResult | null>>()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("ECONNRESET"))
      .mockResolvedValueOnce(ok());
    const { sleep, delays } = recordingSleep();

    const result = await resolveUrlWithRetry({ retries: 2, resolve, sleep });
    expect(result).toEqual(ok());
    expect(resolve).toHaveBeenCalledTimes(3);
    expect(delays).toEqual([DEFAULT_URL_RETRY_BACKOFF_MS, DEFAULT_URL_RETRY_BACKOFF_MS * 2]);
  });

  it("sweeps fallback qualities with short switch delay", async () => {
    const seen: Array<string | undefined> = [];
    const { sleep, delays } = recordingSleep();
    const result = await resolveUrlWithRetry({
      retries: 1,
      resolve: async (quality) => {
        seen.push(quality);
        return quality === "128" ? ok("https://cdn.example/128.mp3") : null;
      },
      fallbacks: ["192", "128"],
      sleep,
    });

    expect(result?.url).toBe("https://cdn.example/128.mp3");
    expect(seen).toEqual([undefined, undefined, "192", "128"]);
    expect(delays).toEqual([
      DEFAULT_URL_RETRY_BACKOFF_MS,
      QUALITY_SWITCH_BACKOFF_MS,
      QUALITY_SWITCH_BACKOFF_MS,
    ]);
  });

  it("aborts cleanly when cancelled and suppresses onExhausted", async () => {
    const onExhausted = vi.fn();
    let cancelled = false;
    const result = await resolveUrlWithRetry({
      retries: 3,
      resolve: async () => null,
      isCancelled: () => cancelled,
      sleep: async () => { cancelled = true; },
      onExhausted,
    });
    expect(result).toBeNull();
    expect(onExhausted).not.toHaveBeenCalled();
  });

  it("passes last error to onExhausted and maps through toPlayFailure", async () => {
    const err = new SongUrlUnavailable({
      platform: "youtube",
      songId: "abc",
      code: "network_blocked",
      message: "Could not reach YouTube.",
    });
    const seen: Array<{ quality?: string; error: unknown }> = [];
    const { sleep } = recordingSleep();
    await resolveUrlWithRetry({
      retries: 1,
      resolve: async () => { throw err; },
      sleep,
      onExhausted: (info) => seen.push(info),
    });
    expect(seen).toHaveLength(1);
    expect(toPlayFailure("youtube", "abc", seen[0].error)).toEqual(err.failure);
  });
});
