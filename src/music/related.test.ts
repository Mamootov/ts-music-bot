import { describe, it, expect, vi } from "vitest";
import {
  buildRelatedSearchQuery,
  filterRelatedCandidates,
  isBadAutoplayCandidate,
  normalizeTrackFingerprint,
} from "./related.js";
import { YouTubeProvider } from "./youtube.js";
import { SoundCloudProvider } from "./soundcloud.js";
import { SongUrlUnavailable, type Song } from "./provider.js";

function song(overrides: Partial<Song> = {}): Song {
  return {
    id: "id-1",
    name: "Test Track",
    artist: "Test Artist",
    album: "Test Album",
    duration: 210,
    coverUrl: "",
    platform: "youtube",
    ...overrides,
  };
}

describe("related track helpers", () => {
  it("normalizes English and Persian fingerprints and strips upload noise", () => {
    const a = normalizeTrackFingerprint("The Weeknd - Topic", "Blinding Lights (Official Video) [4K]");
    const b = normalizeTrackFingerprint("The Weeknd", "The Weeknd - Blinding Lights (Official Audio) feat. Rosalía");
    expect(a).toBe(b);
    expect(a).toContain("weeknd");
    expect(a).toContain("blinding lights");

    const faA = normalizeTrackFingerprint("محسن چاوشی", "کجایی (Official Audio)");
    const faB = normalizeTrackFingerprint("محسن چاوشی", "کجایی [Lyrics]");
    expect(faA).toBe(faB);
    expect(faA).toBe("محسن چاوشی|کجایی");
  });

  it("rejects unsuitable autoplay candidates and respects long seed tracks", () => {
    expect(isBadAutoplayCandidate(song({ id: "" }))).toBe(true);
    expect(isBadAutoplayCandidate(song({ name: "[Deleted video]" }))).toBe(true);
    expect(isBadAutoplayCandidate(song({ name: "[Private video]" }))).toBe(true);
    expect(isBadAutoplayCandidate(song({ duration: 18 }))).toBe(true);
    expect(isBadAutoplayCandidate(song({ duration: 1200 }), song({ duration: 220 }))).toBe(true);
    expect(isBadAutoplayCandidate(song({ duration: 1200 }), song({ duration: 850 }))).toBe(false);
    expect(isBadAutoplayCandidate(song({ duration: 215 }), song({ duration: 220 }))).toBe(false);
  });

  it("filters duplicates, seed matches, seen items, and enforces limit", () => {
    const seed = song({ id: "seed1", name: "Blinding Lights", artist: "The Weeknd" });
    const candidates: Song[] = [
      song({ id: "seed1", name: "Blinding Lights", artist: "The Weeknd" }),
      song({ id: "dup-fp", name: "Blinding Lights (Official Video)", artist: "The Weeknd" }),
      song({ id: "seen-1", name: "Save Your Tears", artist: "The Weeknd" }),
      song({ id: "short", name: "Teaser", artist: "Artist", duration: 12 }),
      song({ id: "ok-1", name: "Starboy", artist: "The Weeknd" }),
      song({ id: "ok-1-dup", name: "Starboy [Lyrics]", artist: "The Weeknd" }),
      song({ id: "ok-2", name: "After Hours", artist: "The Weeknd" }),
      song({ id: "ok-3", name: "Die For You", artist: "The Weeknd" }),
    ];
    const filtered = filterRelatedCandidates(candidates, {
      seed,
      seenIds: new Set(["youtube:seen-1"]),
      limit: 2,
    });
    expect(filtered.map((s) => s.id)).toEqual(["ok-1", "ok-2"]);
    expect(buildRelatedSearchQuery(seed)).toBe("The Weeknd Blinding Lights");
  });
});

describe("YouTubeProvider.getRelatedSongs", () => {
  it("uses RD mix playlist and filters seed/unavailable tracks", async () => {
    const ytdlp = {
      run: vi.fn(async () =>
        [
          JSON.stringify({ id: "dQw4w9WgXcQ", title: "Seed Song", uploader: "Artist", duration: 200 }),
          JSON.stringify({ id: "deleted1234", title: "[Deleted video]", uploader: "Artist", duration: 180 }),
          JSON.stringify({ id: "relTrack001", title: "Next Vibe", uploader: "Other", duration: 195 }),
          JSON.stringify({ id: "relTrack002", title: "Third Vibe", uploader: "Third", duration: 220 }),
        ].join("\n"),
      ),
    };
    const provider = new YouTubeProvider(ytdlp as any);
    const seed = song({ id: "dQw4w9WgXcQ", name: "Seed Song", artist: "Artist", platform: "youtube" });
    const related = await provider.getRelatedSongs(seed, { limit: 2 });

    expect(ytdlp.run).toHaveBeenCalledTimes(1);
    const args = (ytdlp.run.mock.calls as unknown as [string[]][])[0][0];
    expect(args[0]).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ");
    expect(args).toContain("--flat-playlist");
    expect(args).toContain("--playlist-end");
    expect(related.map((s) => s.id)).toEqual(["relTrack001", "relTrack002"]);
  });

  it("falls back to ytsearch on non-blocking RD errors and rethrows proxy_error", async () => {
    const ytdlp = {
      run: vi
        .fn()
        .mockRejectedValueOnce(new Error("RD mix unavailable"))
        .mockResolvedValueOnce(
          JSON.stringify({ id: "fallback001", title: "Search Related", uploader: "Singer", duration: 205 }),
        ),
    };
    const provider = new YouTubeProvider(ytdlp as any);
    const seed = song({ id: "abcDEF12345", name: "Seed Song", artist: "Artist", platform: "youtube" });
    const related = await provider.getRelatedSongs(seed, { limit: 3 });

    expect(ytdlp.run).toHaveBeenCalledTimes(2);
    expect((ytdlp.run.mock.calls as unknown as [string[]][])[1][0][0]).toMatch(/^ytsearch\d+:Artist Seed Song$/);
    expect(related.map((s) => s.id)).toEqual(["fallback001"]);

    ytdlp.run.mockRejectedValueOnce(
      new SongUrlUnavailable({
        platform: "youtube",
        songId: "abcDEF12345",
        code: "proxy_error",
        message: "Proxy unreachable",
      }),
    );
    await expect(provider.getRelatedSongs(seed, { limit: 2 })).rejects.toThrow("Proxy unreachable");
  });
});

describe("SoundCloudProvider.getRelatedSongs", () => {
  it("queries /recommended, repairs Unknown titles via URL slug, falls back to scsearch, and rethrows proxy_error", async () => {
    const ytdlp = {
      run: vi.fn(async () =>
        [
          JSON.stringify({
            id: "123",
            webpage_url: "https://soundcloud.com/theweeknd/starboy",
            title: "Unknown",
            duration: 230,
          }),
          JSON.stringify({
            id: "456",
            webpage_url: "https://soundcloud.com/daftpunk/get-lucky",
            title: "Get Lucky",
            uploader: "Daft Punk",
            duration: 248,
          }),
        ].join("\n"),
      ),
    };
    const provider = new SoundCloudProvider(ytdlp as any);
    const seed = song({
      id: "https://soundcloud.com/theweeknd/blinding-lights",
      name: "Blinding Lights",
      artist: "The Weeknd",
      platform: "soundcloud",
    });

    const related = await provider.getRelatedSongs(seed, { limit: 2 });
    const firstArgs = (ytdlp.run.mock.calls as unknown as [string[]][])[0][0];
    expect(firstArgs[0]).toBe("https://soundcloud.com/theweeknd/blinding-lights/recommended");
    expect(related).toHaveLength(2);
    expect(related[0]).toMatchObject({ name: "starboy", artist: "theweeknd" });
    expect(related[1]).toMatchObject({ name: "Get Lucky", artist: "Daft Punk" });

    // Non-blocking error falls back to scsearch
    ytdlp.run
      .mockRejectedValueOnce(new Error("recommended unavailable"))
      .mockResolvedValueOnce(
        JSON.stringify({
          webpage_url: "https://soundcloud.com/other/related-track",
          title: "Related Track",
          uploader: "Other",
          duration: 190,
        }),
      );
    const fallback = await provider.getRelatedSongs(seed, { limit: 2 });
    expect((ytdlp.run.mock.calls as unknown as [string[]][])[2][0][0]).toMatch(/^scsearch\d+:The Weeknd Blinding Lights$/);
    expect(fallback.map((s) => s.id)).toEqual(["https://soundcloud.com/other/related-track"]);

    // Blocking proxy_error propagates
    ytdlp.run.mockRejectedValueOnce(
      new SongUrlUnavailable({
        platform: "soundcloud",
        songId: seed.id,
        code: "proxy_error",
        message: "Proxy down",
      }),
    );
    await expect(provider.getRelatedSongs(seed, { limit: 2 })).rejects.toThrow("Proxy down");
  });
});
