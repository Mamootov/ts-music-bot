import { describe, it, expect, vi } from "vitest";
import { YouTubeProvider } from "./youtube.js";
import type { YtDlpRunner } from "./ytdlp.js";
import { SongUrlUnavailable } from "./provider.js";

function makeMockRunner() {
  return {
    run: vi.fn(),
    getStatus: vi.fn(),
    resolveBinary: vi.fn(() => "yt-dlp"),
    resetCache: vi.fn(),
  } as unknown as YtDlpRunner & {
    run: ReturnType<typeof vi.fn>;
    getStatus: ReturnType<typeof vi.fn>;
  };
}

describe("YouTubeProvider", () => {
  it("performs keyword search with ytsearchN: and slices offset cleanly", async () => {
    const runner = makeMockRunner();
    const lines = [
      JSON.stringify({ id: "vid1", title: "Track One", uploader: "Artist 1", duration: 180, thumbnail: "https://i.ytimg.com/1.jpg" }),
      JSON.stringify({ id: "vid2", title: "Track Two", channel: "Artist 2", duration: 240, thumbnail: "https://i.ytimg.com/2.jpg" }),
      JSON.stringify({ id: "vid3", title: "آهنگ فارسی", uploader: "خواننده", duration: 215, thumbnail: "https://i.ytimg.com/3.jpg" }),
    ].join("\n");
    runner.run.mockResolvedValueOnce(lines);

    const provider = new YouTubeProvider(runner);
    const res = await provider.search("test query", 2, 1);

    expect(runner.run).toHaveBeenCalledWith(
      expect.arrayContaining(["ytsearch3:test query", "--dump-json", "--flat-playlist"]),
      expect.objectContaining({ source: "YouTube" }),
    );
    expect(res.songs).toEqual([
      {
        id: "vid2",
        name: "Track Two",
        artist: "Artist 2",
        album: "YouTube",
        duration: 240,
        coverUrl: "https://i.ytimg.com/2.jpg",
        platform: "youtube",
      },
      {
        id: "vid3",
        name: "آهنگ فارسی",
        artist: "خواننده",
        album: "YouTube",
        duration: 215,
        coverUrl: "https://i.ytimg.com/3.jpg",
        platform: "youtube",
      },
    ]);
  });

  it("resolves video detail and direct audio stream URL", async () => {
    const runner = makeMockRunner();
    runner.run
      .mockResolvedValueOnce(JSON.stringify({
        id: "dQw4w9WgXcQ",
        title: "Never Gonna Give You Up",
        uploader: "Rick Astley",
        duration: 213,
        thumbnail: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
      }))
      .mockResolvedValueOnce("https://rr1---sn.googlevideo.com/videoplayback?id=1\n");

    const provider = new YouTubeProvider(runner);
    const detail = await provider.getSongDetail("dQw4w9WgXcQ");
    expect(detail).toMatchObject({
      id: "dQw4w9WgXcQ",
      name: "Never Gonna Give You Up",
      artist: "Rick Astley",
      duration: 213,
      platform: "youtube",
    });

    const urlResult = await provider.getSongUrl("dQw4w9WgXcQ");
    expect(urlResult).toEqual({
      url: "https://rr1---sn.googlevideo.com/videoplayback?id=1",
    });
  });

  it("extracts YouTube playlists by ID or URL", async () => {
    const runner = makeMockRunner();
    runner.run.mockResolvedValueOnce(
      [
        JSON.stringify({ id: "a1", title: "First", uploader: "Chan", duration: 100 }),
        JSON.stringify({ id: "a2", title: "Second", uploader: "Chan", duration: 200 }),
      ].join("\n"),
    );

    const provider = new YouTubeProvider(runner);
    const songs = await provider.getPlaylistSongs("PL12345");
    expect(runner.run).toHaveBeenCalledWith(
      expect.arrayContaining(["https://www.youtube.com/playlist?list=PL12345", "--flat-playlist"]),
      expect.objectContaining({ source: "YouTube" }),
    );
    expect(songs.map((s) => s.id)).toEqual(["a1", "a2"]);
  });

  it("propagates SongUrlUnavailable errors instead of swallowing them into empty results", async () => {
    const runner = makeMockRunner();
    const missingErr = new SongUrlUnavailable({
      platform: "youtube",
      songId: "",
      code: "ytdlp_missing",
      message: "yt-dlp is not installed or not found. Run 'npm run setup:ytdlp' or place yt-dlp in the bin/ folder.",
    });
    const blockedErr = new SongUrlUnavailable({
      platform: "youtube",
      songId: "dQw4w9WgXcQ",
      code: "network_blocked",
      message: "Could not reach YouTube. If it is blocked on your network, configure an HTTP or SOCKS5 proxy in Settings.",
    });

    const provider = new YouTubeProvider(runner);

    runner.run.mockRejectedValueOnce(missingErr);
    await expect(provider.search("hello")).rejects.toThrow(SongUrlUnavailable);

    runner.run.mockRejectedValueOnce(blockedErr);
    await expect(provider.getSongUrl("dQw4w9WgXcQ")).rejects.toMatchObject({
      failure: { code: "network_blocked" },
    });

    runner.run.mockRejectedValueOnce(missingErr);
    await expect(provider.getSongDetail("dQw4w9WgXcQ")).rejects.toMatchObject({
      failure: { code: "ytdlp_missing" },
    });

    runner.run.mockRejectedValueOnce(blockedErr);
    await expect(provider.getPlaylistSongs("PL123")).rejects.toMatchObject({
      failure: { code: "network_blocked" },
    });
  });

  it("reports binary status cleanly in getAuthStatus()", async () => {
    const runner = makeMockRunner();
    runner.getStatus.mockResolvedValueOnce({ available: true, path: "bin/yt-dlp", version: "2026.03.17" });
    const provider = new YouTubeProvider(runner);
    expect(await provider.getAuthStatus()).toMatchObject({
      loggedIn: true,
      statusMessage: expect.stringContaining("2026.03.17"),
    });

    runner.getStatus.mockResolvedValueOnce({
      available: false,
      hint: "yt-dlp is not installed or not found. Run 'npm run setup:ytdlp' or place yt-dlp in the bin/ folder.",
    });
    expect(await provider.getAuthStatus()).toMatchObject({
      loggedIn: false,
      statusMessage: expect.stringContaining("setup:ytdlp"),
    });
  });
});
