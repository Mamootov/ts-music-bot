import { describe, it, expect, vi } from "vitest";
import path from "node:path";
import { YtDlpRunner, YTDLP_MISSING_HINT, type YtDlpExecFn } from "./ytdlp.js";
import { SongUrlUnavailable } from "./provider.js";

describe("YtDlpRunner binary resolution and health", () => {
  it("prefers bin/yt-dlp.exe on Windows when present and falls back to PATH otherwise", () => {
    const binDir = path.join("C:", "app", "bin");
    const winBin = path.join(binDir, "yt-dlp.exe");

    const withLocal = new YtDlpRunner({
      binDir,
      platform: "win32",
      existsSync: (p) => p === winBin,
    });
    expect(withLocal.resolveBinary()).toBe(winBin);

    const withoutLocal = new YtDlpRunner({
      binDir,
      platform: "win32",
      existsSync: () => false,
    });
    expect(withoutLocal.resolveBinary()).toBe("yt-dlp.exe");
  });

  it("prefers bin/yt-dlp on Linux/macOS when present and falls back to PATH otherwise", () => {
    const binDir = "/opt/ts-music-bot/bin";
    const unixBin = path.join(binDir, "yt-dlp");

    const withLocal = new YtDlpRunner({
      binDir,
      platform: "linux",
      existsSync: (p) => p === unixBin,
    });
    expect(withLocal.resolveBinary()).toBe(unixBin);

    const withoutLocal = new YtDlpRunner({
      binDir,
      platform: "darwin",
      existsSync: () => false,
    });
    expect(withoutLocal.resolveBinary()).toBe("yt-dlp");
  });

  it("returns structured BinaryStatus with version when available and exact hint when missing", async () => {
    const missingExec = vi.fn<YtDlpExecFn>().mockRejectedValue(
      Object.assign(new Error("spawn yt-dlp ENOENT"), { code: "ENOENT" }),
    );
    const missingRunner = new YtDlpRunner({
      platform: "linux",
      existsSync: () => false,
      exec: missingExec,
    });
    const missing = await missingRunner.getStatus();
    expect(missing).toEqual({
      available: false,
      hint: YTDLP_MISSING_HINT,
    });
    expect(missing.hint).toBe(
      "yt-dlp is not installed or not found. Run 'npm run setup:ytdlp' or place yt-dlp in the bin/ folder.",
    );

    // Does NOT cache missing-binary failure — a subsequent check after installation succeeds without restart.
    missingExec.mockResolvedValueOnce({ stdout: "2026.03.17\n", stderr: "" });
    const recovered = await missingRunner.getStatus();
    expect(recovered).toEqual({
      available: true,
      path: "yt-dlp",
      version: "2026.03.17",
    });

    // Positive result IS cached so repeated health checks don't respawn yt-dlp unnecessarily.
    const cached = await missingRunner.getStatus();
    expect(cached).toEqual(recovered);
    expect(missingExec).toHaveBeenCalledTimes(2);
  });
});

describe("YtDlpRunner error classification", () => {
  function makeFailingRunner(err: Error & { code?: string; stderr?: string; killed?: boolean }) {
    const exec = vi.fn<YtDlpExecFn>().mockRejectedValue(err);
    return new YtDlpRunner({
      platform: "linux",
      existsSync: () => false,
      exec,
    });
  }

  it("classifies ENOENT as ytdlp_missing with remediation hint", async () => {
    const runner = makeFailingRunner(
      Object.assign(new Error("spawn yt-dlp ENOENT"), { code: "ENOENT" }),
    );
    await expect(
      runner.run(["https://www.youtube.com/watch?v=dQw4w9WgXcQ"], {
        source: "YouTube",
        songId: "dQw4w9WgXcQ",
      }),
    ).rejects.toMatchObject({
      name: "SongUrlUnavailable",
      failure: {
        code: "ytdlp_missing",
        message: YTDLP_MISSING_HINT,
      },
    });
  });

  it("classifies network timeout / blocked errors as network_blocked with proxy hint", async () => {
    const runner = makeFailingRunner(
      Object.assign(new Error("Command failed"), {
        stderr: "ERROR: Unable to download webpage: <urlopen error [Errno 101] Network is unreachable>",
      }),
    );
    try {
      await runner.run(["https://www.youtube.com/watch?v=abc"], { source: "YouTube", songId: "abc" });
      expect.unreachable("should throw");
    } catch (err) {
      expect(err).toBeInstanceOf(SongUrlUnavailable);
      const failure = (err as SongUrlUnavailable).failure;
      expect(failure.code).toBe("network_blocked");
      expect(failure.message).toContain("Could not reach YouTube");
      expect(failure.message).toContain("HTTP or SOCKS5 proxy in Settings");
    }
  });

  it("classifies unavailable / private / 404 tracks as not_found", async () => {
    const runner = makeFailingRunner(
      Object.assign(new Error("Command failed"), {
        stderr: "ERROR: [youtube] xyz: Video unavailable. This video is private",
      }),
    );
    await expect(
      runner.run(["https://www.youtube.com/watch?v=xyz"], { source: "YouTube", songId: "xyz" }),
    ).rejects.toMatchObject({
      name: "SongUrlUnavailable",
      failure: { code: "not_found" },
    });
  });

  it("classifies unsupported URLs as unsupported_url", async () => {
    const runner = makeFailingRunner(
      Object.assign(new Error("Command failed"), {
        stderr: "ERROR: Unsupported URL: https://example.com/page",
      }),
    );
    await expect(
      runner.run(["https://example.com/page"], {
        source: "stream",
        targetUrl: "https://example.com/page",
      }),
    ).rejects.toMatchObject({
      name: "SongUrlUnavailable",
      failure: {
        code: "unsupported_url",
        message: "Unsupported URL or no playable audio stream found: https://example.com/page",
      },
    });
  });

  it("injects --proxy into yt-dlp, strips ambient proxy env vars, and classifies proxy failures without leaking credentials (T047)", async () => {
    const exec = vi.fn<YtDlpExecFn>().mockResolvedValueOnce({ stdout: "ok\n", stderr: "" });
    const runner = new YtDlpRunner({
      platform: "linux",
      existsSync: () => false,
      exec,
      getProxyUrl: () => "socks5h://alice:super-secret@127.0.0.1:1080",
      getProxyDisplay: () => "socks5://127.0.0.1:1080",
    });

    process.env.NO_PROXY = "*";
    process.env.HTTP_PROXY = "http://stale-env-proxy:9999";
    try {
      await runner.run(["--get-url", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"], {
        source: "YouTube",
        songId: "dQw4w9WgXcQ",
      });
    } finally {
      delete process.env.NO_PROXY;
      delete process.env.HTTP_PROXY;
    }

    expect(exec).toHaveBeenCalledTimes(1);
    const [, passedArgs, passedOpts] = exec.mock.calls[0];
    expect(passedArgs.slice(0, 2)).toEqual(["--proxy", "socks5h://alice:super-secret@127.0.0.1:1080"]);
    expect(passedOpts.env.NO_PROXY).toBeUndefined();
    expect(passedOpts.env.HTTP_PROXY).toBeUndefined();

    // Unreachable proxy maps to proxy_error with exact credential-free message
    exec.mockRejectedValueOnce(
      Object.assign(new Error("Command failed"), {
        stderr:
          "ERROR: Unable to download webpage: ProxyError('Cannot connect to proxy socks5h://alice:super-secret@127.0.0.1:1080: Connection refused')",
      }),
    );

    try {
      await runner.run(["https://www.youtube.com/watch?v=dQw4w9WgXcQ"], {
        source: "YouTube",
        songId: "dQw4w9WgXcQ",
      });
      expect.unreachable("should throw proxy_error");
    } catch (err) {
      expect(err).toBeInstanceOf(SongUrlUnavailable);
      const failure = (err as SongUrlUnavailable).failure;
      expect(failure.code).toBe("proxy_error");
      expect(failure.message).toBe(
        "Proxy connection failed (socks5://127.0.0.1:1080). Check that your proxy is running and reachable.",
      );
      expect(failure.message).not.toContain("super-secret");
      expect(failure.message).not.toContain("alice");
    }
  });

  it("does not misclassify extractor failures as proxy_error when SOCKS5 --proxy appears in execFile err.message", async () => {
    const exec = vi.fn<YtDlpExecFn>();
    const runner = new YtDlpRunner({
      platform: "linux",
      existsSync: () => false,
      exec,
      getProxyUrl: () => "socks5h://alice:secret@127.0.0.1:1080",
      getProxyDisplay: () => "socks5://127.0.0.1:1080",
    });

    // 1) Unsupported URL under SOCKS5 proxy
    exec.mockRejectedValueOnce(
      Object.assign(
        new Error(
          "Command failed: yt-dlp --proxy socks5h://alice:secret@127.0.0.1:1080 https://example.com/nope\nERROR: Unsupported URL: https://example.com/nope",
        ),
        { stderr: "ERROR: Unsupported URL: https://example.com/nope" },
      ),
    );
    await expect(
      runner.run(["https://example.com/nope"], {
        source: "stream",
        targetUrl: "https://example.com/nope",
      }),
    ).rejects.toMatchObject({
      name: "SongUrlUnavailable",
      failure: { code: "unsupported_url" },
    });

    // 2) Private/404 video under SOCKS5 proxy
    exec.mockRejectedValueOnce(
      Object.assign(
        new Error(
          "Command failed: yt-dlp --proxy socks5h://alice:secret@127.0.0.1:1080 https://www.youtube.com/watch?v=priv",
        ),
        { stderr: "ERROR: [youtube] priv: Video unavailable. This video is private" },
      ),
    );
    await expect(
      runner.run(["https://www.youtube.com/watch?v=priv"], {
        source: "YouTube",
        songId: "priv",
      }),
    ).rejects.toMatchObject({
      name: "SongUrlUnavailable",
      failure: { code: "not_found" },
    });

    // 3) Unrecognized extractor error under SOCKS5 proxy (not proxy_error, credentials redacted)
    exec.mockRejectedValueOnce(
      Object.assign(
        new Error(
          "Command failed: yt-dlp --proxy socks5h://alice:secret@127.0.0.1:1080 https://www.youtube.com/watch?v=bot",
        ),
        { stderr: "ERROR: [youtube] bot: Sign in to confirm you're not a bot" },
      ),
    );
    try {
      await runner.run(["https://www.youtube.com/watch?v=bot"], {
        source: "YouTube",
        songId: "bot",
      });
      expect.unreachable("should throw");
    } catch (err) {
      expect(err).toBeInstanceOf(SongUrlUnavailable);
      const failure = (err as SongUrlUnavailable).failure;
      expect(failure.code).toBe("unknown");
      expect(failure.message).not.toContain("secret");
      expect(failure.message).not.toContain("Proxy connection failed");
    }

    // 4) Real SOCKSConnectionError still classifies as proxy_error
    exec.mockRejectedValueOnce(
      Object.assign(
        new Error("Command failed: yt-dlp --proxy socks5h://alice:secret@127.0.0.1:1080 https://youtu.be/x"),
        { stderr: "ERROR: Unable to download webpage: SOCKSConnectionError('Cannot reach SOCKS5 proxy')" },
      ),
    );
    await expect(
      runner.run(["https://youtu.be/x"], { source: "YouTube", songId: "x" }),
    ).rejects.toMatchObject({
      name: "SongUrlUnavailable",
      failure: { code: "proxy_error" },
    });
  });

  it("classifies SoundCloud and Spotify DRM-protected errors as drm_protected even when SOCKS5 --proxy is in err.message", async () => {
    const exec = vi.fn<YtDlpExecFn>();
    const runner = new YtDlpRunner({
      platform: "linux",
      existsSync: () => false,
      exec,
      getProxyUrl: () => "socks5h://alice:secret@127.0.0.1:1080",
      getProxyDisplay: () => "socks5://127.0.0.1:1080",
    });

    exec.mockRejectedValueOnce(
      Object.assign(
        new Error("Command failed: yt-dlp --proxy socks5h://alice:secret@127.0.0.1:1080 https://soundcloud.com/theweeknd/blinding-lights"),
        { stderr: "ERROR: [soundcloud] 123456: This video is DRM protected" },
      ),
    );
    try {
      await runner.run(["https://soundcloud.com/theweeknd/blinding-lights"], {
        source: "SoundCloud",
        songId: "https://soundcloud.com/theweeknd/blinding-lights",
      });
      expect.unreachable("should throw drm_protected");
    } catch (err) {
      expect(err).toBeInstanceOf(SongUrlUnavailable);
      const failure = (err as SongUrlUnavailable).failure;
      expect(failure.code).toBe("drm_protected");
      expect(failure.message.toLowerCase()).toContain("drm");
      expect(failure.message).not.toContain("secret");
      expect(failure.message).not.toContain("Proxy connection failed");
    }

    exec.mockRejectedValueOnce(
      Object.assign(
        new Error("Command failed"),
        {
          stderr:
            "ERROR: [spotify] Please DO NOT open an issue, unless you have evidence that the video is not DRM protected",
        },
      ),
    );
    await expect(
      runner.run(["https://open.spotify.com/track/abc123"], {
        source: "stream",
        targetUrl: "https://open.spotify.com/track/abc123",
      }),
    ).rejects.toMatchObject({
      name: "SongUrlUnavailable",
      failure: { code: "drm_protected" },
    });

    exec.mockRejectedValueOnce(
      Object.assign(new Error("Command failed"), {
        stderr: "ERROR: Content blocked by DRM protection",
      }),
    );
    await expect(
      runner.run(["https://example.com/drm"], { source: "stream" }),
    ).rejects.toMatchObject({
      name: "SongUrlUnavailable",
      failure: { code: "drm_protected" },
    });
  });

  it("strips ambient HTTP_PROXY/HTTPS_PROXY/ALL_PROXY/NO_PROXY env vars even when in-app proxy is disabled (#31)", async () => {
    const exec = vi.fn<YtDlpExecFn>().mockResolvedValueOnce({ stdout: "ok\n", stderr: "" });
    const runner = new YtDlpRunner({
      platform: "linux",
      existsSync: () => false,
      exec,
      getProxyUrl: () => null,
    });

    const saved = {
      HTTP_PROXY: process.env.HTTP_PROXY,
      HTTPS_PROXY: process.env.HTTPS_PROXY,
      ALL_PROXY: process.env.ALL_PROXY,
      NO_PROXY: process.env.NO_PROXY,
      http_proxy: process.env.http_proxy,
      https_proxy: process.env.https_proxy,
    };
    process.env.HTTP_PROXY = "http://ambient:8080";
    process.env.HTTPS_PROXY = "http://ambient:8443";
    process.env.ALL_PROXY = "socks5://ambient:1080";
    process.env.NO_PROXY = "localhost";
    process.env.http_proxy = "http://ambient-lower:8080";
    process.env.https_proxy = "http://ambient-lower:8443";
    try {
      await runner.run(["--get-url", "https://example.com/song"]);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }

    const [, passedArgs, passedOpts] = exec.mock.calls[0];
    expect(passedArgs).not.toContain("--proxy");
    expect(passedOpts.env.HTTP_PROXY).toBeUndefined();
    expect(passedOpts.env.HTTPS_PROXY).toBeUndefined();
    expect(passedOpts.env.ALL_PROXY).toBeUndefined();
    expect(passedOpts.env.NO_PROXY).toBeUndefined();
    expect(passedOpts.env.http_proxy).toBeUndefined();
    expect(passedOpts.env.https_proxy).toBeUndefined();
  });
});
