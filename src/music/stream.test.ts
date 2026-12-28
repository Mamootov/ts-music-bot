import { describe, it, expect, vi } from "vitest";
import { StreamProvider, parsePlsPlaylist } from "./stream.js";
import { YtDlpRunner, type YtDlpExecFn } from "./ytdlp.js";
import { SongUrlUnavailable } from "./provider.js";
import { ProxyConnectionError } from "../net/proxy.js";

function makeRunner(execImpl: YtDlpExecFn = async () => ({ stdout: "", stderr: "" })) {
  const exec = vi.fn<YtDlpExecFn>(execImpl);
  const runner = new YtDlpRunner({
    platform: "linux",
    existsSync: () => false,
    exec,
  });
  return { runner, exec };
}

describe("StreamProvider (T053)", () => {
  it("rejects non-HTTP(S) schemes (file:, ftp:, javascript:) and malformed URLs with unsupported_url", async () => {
    const { runner, exec } = makeRunner();
    const fetchWithProxy = vi.fn();
    const provider = new StreamProvider(runner, {
      fetchWithProxy,
      isEnabled: () => false,
    });

    for (const badUrl of [
      "file:///etc/passwd",
      "ftp://files.example.com/audio.mp3",
      "javascript:alert(1)",
      "not-a-url-at-all",
      "",
    ]) {
      await expect(provider.getSongDetail(badUrl)).rejects.toMatchObject({
        name: "SongUrlUnavailable",
        failure: {
          code: "unsupported_url",
          message: `Unsupported URL or no playable audio stream found: ${badUrl}`,
        },
      });
      await expect(provider.getSongUrl(badUrl)).rejects.toMatchObject({
        name: "SongUrlUnavailable",
        failure: { code: "unsupported_url" },
      });
    }
    expect(exec).not.toHaveBeenCalled();
    expect(fetchWithProxy).not.toHaveBeenCalled();
  });

  it("recognizes direct audio and HLS extensions directly without invoking yt-dlp", async () => {
    const { runner, exec } = makeRunner();
    const fetchWithProxy = vi.fn(async () => new Response(null, { status: 200, headers: { "content-type": "audio/mpeg" } }));
    const provider = new StreamProvider(runner, {
      fetchWithProxy,
      isEnabled: () => false,
    });

    for (const ext of [".mp3", ".ogg", ".opus", ".flac", ".aac", ".m4a", ".wav", ".m3u8"]) {
      const url = `https://media.example.com/tracks/sample${ext}`;
      const detail = await provider.getSongDetail(url);
      expect(detail).toMatchObject({
        id: url,
        platform: "stream",
        duration: 0,
      });
      const resolved = await provider.getSongUrl(url);
      expect(resolved).toEqual({ url });
    }
    expect(exec).not.toHaveBeenCalled();
  });

  it("parses .pls playlists into playable HTTP stream URLs instead of passing raw .pls to FFmpeg", async () => {
    const plsText = [
      "[playlist]",
      "NumberOfEntries=2",
      "File2=http://ice2.somafm.com/groovesalad-128-mp3",
      "Title2=Backup Stream",
      "File1=http://ice1.somafm.com/groovesalad-128-mp3",
      "Title1=SomaFM Groove Salad",
      "Version=2",
    ].join("\r\n");

    expect(parsePlsPlaylist(plsText)).toEqual([
      { url: "http://ice1.somafm.com/groovesalad-128-mp3", title: "SomaFM Groove Salad" },
      { url: "http://ice2.somafm.com/groovesalad-128-mp3", title: "Backup Stream" },
    ]);

    const { runner, exec } = makeRunner();
    const fetchWithProxy = vi.fn(async () =>
      new Response(plsText, {
        status: 200,
        headers: { "content-type": "audio/x-scpls" },
      }),
    );
    const provider = new StreamProvider(runner, {
      fetchWithProxy,
      isEnabled: () => false,
    });

    const resolved = await provider.resolveUrl("https://somafm.com/groovesalad.pls");
    expect(resolved.isPlaylist).toBe(true);
    expect(resolved.songs).toHaveLength(2);
    expect(resolved.songs[0]).toMatchObject({
      id: "http://ice1.somafm.com/groovesalad-128-mp3",
      name: "SomaFM Groove Salad",
      platform: "stream",
    });

    // getSongUrl on either the resolved stream ID or the original .pls URL returns the underlying stream URL
    expect(await provider.getSongUrl(resolved.songs[0].id)).toEqual({
      url: "http://ice1.somafm.com/groovesalad-128-mp3",
    });
    expect(await provider.getSongUrl("https://somafm.com/groovesalad.pls")).toEqual({
      url: "http://ice1.somafm.com/groovesalad-128-mp3",
    });
    expect(exec).not.toHaveBeenCalled();

    // Empty / invalid .pls fails cleanly with unsupported_url
    fetchWithProxy.mockResolvedValueOnce(
      new Response("[playlist]\nNumberOfEntries=0\n", { status: 200, headers: { "content-type": "audio/x-scpls" } }),
    );
    await expect(provider.resolveUrl("https://somafm.com/empty.pls")).rejects.toMatchObject({
      name: "SongUrlUnavailable",
      failure: { code: "unsupported_url" },
    });
  });

  it("requests headersOnly on probeHeaders and cancels unproxied range response bodies to prevent socket leaks", async () => {
    const { runner } = makeRunner();
    const cancelSpy = vi.fn(async () => {});
    const fetchWithProxy = vi.fn(async (_url: string, init?: { method?: string; headersOnly?: boolean }) => {
      expect(init?.headersOnly).toBe(true);
      if (init?.method === "HEAD") {
        return new Response(null, { status: 405 });
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "audio/mpeg", "icy-name": "Cancel Test FM" }),
        body: { cancel: cancelSpy },
      } as unknown as Response;
    });

    const provider = new StreamProvider(runner, {
      fetchWithProxy,
      isEnabled: () => true,
    });

    const detail = await provider.getSongDetail("https://ice.example.com/live");
    expect(detail?.name).toBe("Cancel Test FM");
    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });

  it("detects extensionless direct audio, HLS, and Icecast/Shoutcast radio streams via proxied HEAD/range probe with duration: 0", async () => {
    const { runner, exec } = makeRunner();
    const fetchWithProxy = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/radio")) {
        // Simulate server rejecting HEAD with 405, succeeding on Range GET with Icecast headers
        if (init?.method === "HEAD") {
          return new Response(null, { status: 405 });
        }
        return new Response(null, {
          status: 200,
          headers: {
            "content-type": "audio/mpeg",
            "icy-name": "SomaFM Groove Salad",
            "icy-genre": "Ambient",
          },
        });
      }
      if (url.includes("/hls")) {
        return new Response(null, {
          status: 200,
          headers: { "content-type": "application/vnd.apple.mpegurl" },
        });
      }
      if (url.includes("/ogg")) {
        return new Response(null, {
          status: 200,
          headers: { "content-type": "application/ogg" },
        });
      }
      return new Response("<html>not audio</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    });

    const provider = new StreamProvider(runner, {
      fetchWithProxy,
      isEnabled: () => true,
    });

    const radio = await provider.getSongDetail("https://ice1.somafm.com/radio");
    expect(radio).toMatchObject({
      id: "https://ice1.somafm.com/radio",
      name: "SomaFM Groove Salad",
      artist: "Ambient",
      duration: 0,
      platform: "stream",
    });

    const hls = await provider.getSongDetail("https://stream.example.com/hls");
    expect(hls).toMatchObject({ id: "https://stream.example.com/hls", duration: 0, platform: "stream" });

    const ogg = await provider.getSongDetail("https://stream.example.com/ogg");
    expect(ogg).toMatchObject({ id: "https://stream.example.com/ogg", duration: 0, platform: "stream" });

    expect(exec).not.toHaveBeenCalled();
  });

  it("falls back to YtDlpRunner for generic public extractor sites (Bandcamp, Twitch, Vimeo) and returns unsupported_url for non-audio pages", async () => {
    const { runner, exec } = makeRunner(async (_bin, args) => {
      const target = args.find((a) => a.startsWith("http")) ?? "";
      if (target.includes("bandcamp.com")) {
        if (args.includes("--get-url")) {
          return { stdout: "https://t4.bcbits.com/stream/12345.mp3\n", stderr: "" };
        }
        return {
          stdout: JSON.stringify({
            id: "bc-1",
            title: "Midnight Synth",
            uploader: "Indie Band",
            duration: 245,
            webpage_url: "https://indie.bandcamp.com/track/midnight-synth",
            thumbnail: "https://f4.bcbits.com/img/cover.jpg",
          }),
          stderr: "",
        };
      }
      throw Object.assign(new Error("Command failed"), {
        stderr: `ERROR: Unsupported URL: ${target}`,
      });
    });

    const fetchWithProxy = vi.fn(async () =>
      new Response("<html></html>", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }),
    );
    const provider = new StreamProvider(runner, {
      fetchWithProxy,
      isEnabled: () => false,
    });

    const bcDetail = await provider.getSongDetail("https://indie.bandcamp.com/track/midnight-synth");
    expect(bcDetail).toMatchObject({
      id: "https://indie.bandcamp.com/track/midnight-synth",
      name: "Midnight Synth",
      artist: "Indie Band",
      duration: 245,
      platform: "stream",
    });

    const bcUrl = await provider.getSongUrl("https://indie.bandcamp.com/track/midnight-synth");
    expect(bcUrl).toEqual({ url: "https://t4.bcbits.com/stream/12345.mp3" });
    expect(exec).toHaveBeenCalledTimes(2);

    // Non-audio HTML page fails cleanly with unsupported_url
    await expect(provider.getSongDetail("https://example.com/about")).rejects.toMatchObject({
      name: "SongUrlUnavailable",
      failure: {
        code: "unsupported_url",
        message: "Unsupported URL or no playable audio stream found: https://example.com/about",
      },
    });
  });

  it("propagates proxy_error immediately without direct fallback when proxied probe fails", async () => {
    const { runner, exec } = makeRunner();
    const fetchWithProxy = vi.fn(async () => {
      throw new ProxyConnectionError({ protocol: "socks5", host: "127.0.0.1", port: 1080 });
    });
    const provider = new StreamProvider(runner, {
      fetchWithProxy,
      isEnabled: () => true,
    });

    try {
      await provider.getSongDetail("https://radio.example.com/live");
      expect.unreachable("should throw proxy_error");
    } catch (err) {
      expect(err).toBeInstanceOf(SongUrlUnavailable);
      expect((err as SongUrlUnavailable).failure).toMatchObject({
        code: "proxy_error",
        message: "Proxy connection failed (socks5://127.0.0.1:1080). Check that your proxy is running and reachable.",
      });
    }
    expect(exec).not.toHaveBeenCalled();
  });
});
