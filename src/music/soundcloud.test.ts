import { describe, it, expect, vi } from "vitest";
import {
  SoundCloudProvider,
  parseSoundCloudUrlSlug,
  resolveSoundCloudPublicMetadata,
} from "./soundcloud.js";
import { YtDlpRunner, YTDLP_MISSING_HINT, type YtDlpExecFn } from "./ytdlp.js";
import { SongUrlUnavailable } from "./provider.js";
import { ProxyConnectionError } from "../net/proxy.js";

function makeRunner(execImpl: YtDlpExecFn, opts: { proxyUrl?: string; proxyDisplay?: string } = {}) {
  const exec = vi.fn<YtDlpExecFn>(execImpl);
  const runner = new YtDlpRunner({
    platform: "linux",
    existsSync: () => false,
    exec,
    getProxyUrl: opts.proxyUrl ? () => opts.proxyUrl! : undefined,
    getProxyDisplay: opts.proxyDisplay ? () => opts.proxyDisplay! : undefined,
  });
  return { runner, exec };
}

describe("SoundCloudProvider (T052)", () => {
  it("searches via scsearchN: with offset slicing and normalizes Song metadata", async () => {
    const lines = [
      JSON.stringify({ id: "101", title: "Track One", uploader: "Artist A", duration: 185.4, webpage_url: "https://soundcloud.com/a/track-one", thumbnail: "https://i1.sndcdn.com/1.jpg" }),
      JSON.stringify({ id: "102", title: "Track Two", uploader: "Artist B", duration: 210, webpage_url: "https://soundcloud.com/b/track-two", thumbnail: "https://i1.sndcdn.com/2.jpg" }),
      JSON.stringify({ id: "103", title: "آهنگ فارسی", uploader: "هنرمند", duration: 240, webpage_url: "https://soundcloud.com/c/persian", thumbnail: "" }),
    ].join("\n");

    const { runner, exec } = makeRunner(async () => ({ stdout: lines + "\n", stderr: "" }));
    const provider = new SoundCloudProvider(runner);

    const res = await provider.search("synthwave", 2, 1);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(exec.mock.calls[0][1]).toEqual([
      "scsearch3:synthwave",
      "--dump-json",
      "--flat-playlist",
      "--no-warnings",
      "--quiet",
    ]);
    expect(res.songs).toEqual([
      {
        id: "https://soundcloud.com/b/track-two",
        name: "Track Two",
        artist: "Artist B",
        album: "SoundCloud",
        duration: 210,
        coverUrl: "https://i1.sndcdn.com/2.jpg",
        platform: "soundcloud",
      },
      {
        id: "https://soundcloud.com/c/persian",
        name: "آهنگ فارسی",
        artist: "هنرمند",
        album: "SoundCloud",
        duration: 240,
        coverUrl: "",
        platform: "soundcloud",
      },
    ]);
  });

  it("resolves track detail, audio stream URL, and sets/playlists while forwarding proxy args", async () => {
    const { runner, exec } = makeRunner(
      async (_bin, args) => {
        if (args.includes("--get-url")) {
          return { stdout: "https://cf-hls-media.sndcdn.com/stream.m3u8\n", stderr: "" };
        }
        if (args.includes("--flat-playlist")) {
          return {
            stdout: [
              JSON.stringify({ id: "s1", title: "Set Track 1", uploader: "DJ", duration: 120, url: "https://soundcloud.com/dj/t1" }),
              JSON.stringify({ id: "s2", title: "Set Track 2", uploader: "DJ", duration: 140, url: "https://soundcloud.com/dj/t2" }),
            ].join("\n"),
            stderr: "",
          };
        }
        return {
          stdout: JSON.stringify({
            id: "s1",
            title: "Single Track",
            uploader: "Artist X",
            duration: 199,
            webpage_url: "https://soundcloud.com/artist-x/single-track",
            thumbnail: "https://i1.sndcdn.com/x.jpg",
          }),
          stderr: "",
        };
      },
      {
        proxyUrl: "socks5h://127.0.0.1:1080",
        proxyDisplay: "socks5://127.0.0.1:1080",
      },
    );

    const provider = new SoundCloudProvider(runner);

    const detail = await provider.getSongDetail("https://soundcloud.com/artist-x/single-track");
    expect(detail).toMatchObject({
      id: "https://soundcloud.com/artist-x/single-track",
      name: "Single Track",
      artist: "Artist X",
      duration: 199,
      platform: "soundcloud",
    });

    const stream = await provider.getSongUrl("https://soundcloud.com/artist-x/single-track");
    expect(stream).toEqual({ url: "https://cf-hls-media.sndcdn.com/stream.m3u8" });
    expect(exec.mock.calls[1][1].slice(0, 2)).toEqual(["--proxy", "socks5h://127.0.0.1:1080"]);

    const setTracks = await provider.getPlaylistSongs("https://soundcloud.com/dj/sets/chill-mix");
    expect(setTracks).toHaveLength(2);
    expect(setTracks[0]).toMatchObject({ id: "https://soundcloud.com/dj/t1", name: "Set Track 1", platform: "soundcloud" });
    expect(setTracks[1]).toMatchObject({ id: "https://soundcloud.com/dj/t2", name: "Set Track 2", platform: "soundcloud" });
  });

  it("propagates structured ytdlp_missing, proxy_error, and network_blocked errors in English", async () => {
    const missing = makeRunner(async () => {
      throw Object.assign(new Error("spawn yt-dlp ENOENT"), { code: "ENOENT" });
    });
    await expect(new SoundCloudProvider(missing.runner).search("test")).rejects.toMatchObject({
      name: "SongUrlUnavailable",
      failure: { code: "ytdlp_missing", message: YTDLP_MISSING_HINT },
    });

    const proxyFail = makeRunner(
      async () => {
        throw Object.assign(new Error("Command failed"), {
          stderr: "ERROR: Unable to download webpage: ProxyError('Connection refused')",
        });
      },
      { proxyUrl: "http://127.0.0.1:7890", proxyDisplay: "http://127.0.0.1:7890" },
    );
    await expect(
      new SoundCloudProvider(proxyFail.runner).getSongUrl("https://soundcloud.com/a/b"),
    ).rejects.toMatchObject({
      name: "SongUrlUnavailable",
      failure: {
        code: "proxy_error",
        message: "Proxy connection failed (http://127.0.0.1:7890). Check that your proxy is running and reachable.",
      },
    });

    const blocked = makeRunner(async () => {
      throw Object.assign(new Error("Command failed"), {
        stderr: "ERROR: Unable to download webpage: <urlopen error timed out>",
      });
    });
    try {
      await new SoundCloudProvider(blocked.runner).search("blocked");
      expect.unreachable("should throw network_blocked");
    } catch (err) {
      expect(err).toBeInstanceOf(SongUrlUnavailable);
      expect((err as SongUrlUnavailable).failure.code).toBe("network_blocked");
      expect((err as SongUrlUnavailable).failure.message).toContain("SoundCloud");
    }
  });

  it("parses SoundCloud URL slugs and rejects sets/short links/non-SoundCloud hosts", () => {
    expect(parseSoundCloudUrlSlug("https://soundcloud.com/theweeknd/blinding-lights")).toEqual({
      title: "blinding lights",
      artist: "theweeknd",
    });
    expect(parseSoundCloudUrlSlug("https://m.soundcloud.com/kanye_west/heartless?si=abc")).toEqual({
      title: "heartless",
      artist: "kanye west",
    });
    expect(parseSoundCloudUrlSlug("https://soundcloud.com/dj/sets/chill-mix")).toBeNull();
    expect(parseSoundCloudUrlSlug("https://on.soundcloud.com/xyz123")).toBeNull();
    expect(parseSoundCloudUrlSlug("https://example.com/artist/track")).toBeNull();
  });

  it("resolves public metadata via proxyClient.fetchWithProxy oEmbed, strips 'by <author>', falls back to slug on 404, and propagates ProxyConnectionError", async () => {
    const fetchWithProxy = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
      new Response(
        JSON.stringify({
          title: "Blinding Lights by The Weeknd",
          author_name: "The Weeknd",
          thumbnail_url: "https://i1.sndcdn.com/blinding.jpg",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const proxyClient = { fetchWithProxy, isEnabled: () => true };

    const meta = await resolveSoundCloudPublicMetadata(
      "https://soundcloud.com/theweeknd/blinding-lights",
      proxyClient,
    );
    expect(fetchWithProxy).toHaveBeenCalledTimes(1);
    expect(fetchWithProxy.mock.calls[0][0]).toContain("https://soundcloud.com/oembed?format=json&url=");
    expect(meta).toEqual({
      title: "Blinding Lights",
      artist: "The Weeknd",
      coverUrl: "https://i1.sndcdn.com/blinding.jpg",
    });

    fetchWithProxy.mockResolvedValueOnce(new Response("Not Found", { status: 404 }));
    const fallback = await resolveSoundCloudPublicMetadata(
      "https://soundcloud.com/kanyewest/heartless",
      proxyClient,
    );
    expect(fallback).toEqual({ title: "heartless", artist: "kanyewest" });

    fetchWithProxy.mockRejectedValueOnce(
      new ProxyConnectionError({ protocol: "socks5", host: "127.0.0.1", port: 1080 }),
    );
    await expect(
      resolveSoundCloudPublicMetadata("https://soundcloud.com/theweeknd/blinding-lights", proxyClient),
    ).rejects.toMatchObject({
      name: "SongUrlUnavailable",
      failure: { code: "proxy_error" },
    });
  });

  it("recovers public metadata in getSongDetail when yt-dlp fails with drm_protected and trims empty titles to Unknown", async () => {
    const fetchWithProxy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          title: "Raindance by Dave",
          author_name: "Dave",
          thumbnail_url: "https://i1.sndcdn.com/raindance.jpg",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const proxyClient = { fetchWithProxy, isEnabled: () => true };

    const drmRunner = makeRunner(async (_bin, args) => {
      if (args.includes("--flat-playlist")) {
        return {
          stdout: JSON.stringify({ id: "1", title: "   ", uploader: "SC", url: "https://soundcloud.com/a/untitled" }) + "\n",
          stderr: "",
        };
      }
      throw Object.assign(new Error("Command failed"), {
        stderr: "ERROR: [soundcloud] 999: This video is DRM protected",
      });
    });

    const provider = new SoundCloudProvider(drmRunner.runner, proxyClient);
    const detail = await provider.getSongDetail("https://soundcloud.com/santandave/raindance");
    expect(detail).toEqual({
      id: "https://soundcloud.com/santandave/raindance",
      name: "Raindance",
      artist: "Dave",
      album: "SoundCloud",
      duration: 0,
      coverUrl: "https://i1.sndcdn.com/raindance.jpg",
      platform: "soundcloud",
    });

    const playlist = await provider.getPlaylistSongs("https://soundcloud.com/a/sets/test");
    expect(playlist[0].name).toBe("Unknown");

    // Unresolvable short link + oEmbed 404 still rethrows drm_protected
    fetchWithProxy.mockResolvedValueOnce(new Response("Not found", { status: 404 }));
    await expect(provider.getSongDetail("https://on.soundcloud.com/drmshort")).rejects.toMatchObject({
      name: "SongUrlUnavailable",
      failure: { code: "drm_protected" },
    });
  });
});
