import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import pino from "pino";
import {
  buildFfmpegArgs,
  getFfmpegCommand,
  getFfmpegStatus,
  cleanupTempDir,
  shouldEndOnStall,
  volumeToFactor,
  AudioPlayer,
} from "./player.js";
import type { Logger } from "../logger.js";

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

describe("buildFfmpegArgs", () => {
  it("optionally raises quiet tracks with real FFmpeg while preserving the PCM format", () => {
    const ffmpeg = getFfmpegCommand();
    const dir = mkdtempSync(join(tmpdir(), "tsbot-loudness-"));
    const file = join(dir, "quiet.wav");
    try {
      const generated = spawnSync(ffmpeg, [
        "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=4",
        "-af", "volume=0.1", file,
      ], { timeout: 5000 });
      expect(generated.status, generated.stderr?.toString()).toBe(0);

      const originalArgs = buildFfmpegArgs(file, 0);
      expect(originalArgs).not.toContain("-af");
      const normalizedArgs = buildFfmpegArgs(file, 0, undefined, true);
      const original = spawnSync(ffmpeg, originalArgs, { timeout: 5000 });
      const normalized = spawnSync(ffmpeg, normalizedArgs, { timeout: 5000 });
      expect(original.status, original.stderr?.toString()).toBe(0);
      expect(normalized.status, normalized.stderr?.toString()).toBe(0);
      const frameBytes = 48000 * 2 * 2;
      expect(original.stdout.length).toBe(4 * frameBytes);
      expect(normalized.stdout.length).toBe(original.stdout.length);

      function rmsLastSecond(pcm: Buffer): number {
        let energy = 0;
        for (let i = pcm.length - frameBytes; i < pcm.length; i += 2) {
          energy += pcm.readInt16LE(i) ** 2;
        }
        return Math.sqrt(energy / (frameBytes / 2));
      }
      expect(rmsLastSecond(normalized.stdout)).toBeGreaterThan(3 * rmsLastSecond(original.stdout));
    } finally {
      cleanupTempDir(dir);
    }
  });

  it("sends provider HTTP headers before opening a stream", () => {
    const url = "https://music.example.com/rest/stream.view";
    const args = buildFfmpegArgs(url, 0, { userAgent: "tsmusicbot/1.0", accept: "application/json, */*" });
    expect(args.slice(args.indexOf("-user_agent"), args.indexOf("-user_agent") + 4)).toEqual([
      "-user_agent", "tsmusicbot/1.0", "-headers", "Accept: application/json, */*\r\n",
    ]);
    expect(args.indexOf("-headers")).toBeLessThan(args.indexOf("-i"));
  });

  it("keeps normal EOF and limits input protocols for finite provider HTTP streams", () => {
    const args = buildFfmpegArgs("https://music.example.com/rest/stream.view", 0, {
      userAgent: "tsmusicbot/1.0", accept: "application/json, */*",
    });
    expect(args).not.toContain("-reconnect_at_eof");
    expect(args).not.toContain("-reconnect_streamed");
    expect(args[args.indexOf("-reconnect_on_http_error") + 1]).toBe("5xx");
    expect(args[args.indexOf("-protocol_whitelist") + 1]).toBe("http,https,tcp,tls,httpproxy");
  });

  it("does not set custom headers for generic URLs", () => {
    const args = buildFfmpegArgs("https://example.com/song.mp3", 0);
    expect(args).not.toContain("-headers");
  });

  it("disables periodic progress stats for both network and file inputs", () => {
    for (const input of ["https://example.com/song.mp3", "C:/temp/song.audio"]) {
      expect(buildFfmpegArgs(input, 0)).toContain("-nostats");
    }
  });

  it("includes resilient reconnect flags for unproxied remote HTTP URLs", () => {
    const args = buildFfmpegArgs("https://example.com/song.mp3", 0);
    expect(args).toContain("-reconnect");
    expect(args).toContain("-reconnect_streamed");
    expect(args).toContain("-reconnect_delay_max");
    expect(args).toContain("-reconnect_on_network_error");
    expect(args).toContain("-reconnect_on_http_error");
    const idx = args.indexOf("-reconnect_delay_max");
    expect(Number(args[idx + 1])).toBeGreaterThanOrEqual(30);
  });

  it("injects -http_proxy before -i and omits 30s reconnect loops when proxying remote HTTP URLs", () => {
    const args = buildFfmpegArgs("https://example.com/song.mp3", 0, undefined, false, "http://127.0.0.1:7890");
    const proxyIdx = args.indexOf("-http_proxy");
    expect(proxyIdx).toBeGreaterThan(-1);
    expect(args[proxyIdx + 1]).toBe("http://127.0.0.1:7890");
    expect(proxyIdx).toBeLessThan(args.indexOf("-i"));
    expect(args).not.toContain("-reconnect_on_http_error");
    expect(args).not.toContain("-reconnect_on_network_error");
  });

  it("bypasses -http_proxy for local file paths and loopback URLs", () => {
    expect(buildFfmpegArgs("C:/temp/song.mp3", 0, undefined, false, "http://127.0.0.1:7890")).not.toContain("-http_proxy");
    expect(buildFfmpegArgs("http://127.0.0.1:8096/audio.mp3", 0, undefined, false, "http://127.0.0.1:7890")).not.toContain("-http_proxy");
    expect(buildFfmpegArgs("http://localhost:8096/audio.mp3", 0, undefined, false, "http://127.0.0.1:7890")).not.toContain("-http_proxy");
  });

  it("inserts -ss after -i when seekSeconds > 0 and omits it when 0", () => {
    const args = buildFfmpegArgs("https://example.com/song.mp3", 42);
    const ssIdx = args.indexOf("-ss");
    const iIdx = args.indexOf("-i");
    expect(ssIdx).toBeGreaterThan(iIdx);
    expect(args[ssIdx + 1]).toBe("42");

    expect(buildFfmpegArgs("https://example.com/song.mp3", 0)).not.toContain("-ss");
  });

  it("omits HTTP-only flags when input is a local file path", () => {
    const args = buildFfmpegArgs("C:/temp/song.mp3", 0);
    expect(args).not.toContain("-reconnect");
    expect(args).not.toContain("-reconnect_on_network_error");
    expect(args).not.toContain("-reconnect_on_http_error");
    expect(args).not.toContain("-headers");
    expect(args[args.indexOf("-i") + 1]).toBe("C:/temp/song.mp3");
  });

  it("ends args with the PCM output spec", () => {
    const url = "https://example.com/song.mp3";
    const args = buildFfmpegArgs(url, 0);
    expect(args[args.indexOf("-i") + 1]).toBe(url);
    expect(args).toContain("-f");
    expect(args).toContain("s16le");
    expect(args[args.length - 1]).toBe("-");
  });
});

describe("getFfmpegStatus", () => {
  it("reports available ffmpeg on the local machine", () => {
    const status = getFfmpegStatus();
    expect(status.available).toBe(true);
    expect(status.path).toBeTruthy();
  });
});

describe("volumeToFactor", () => {
  it("is 0 at vol 0, 1.0 at vol 100, clamps out-of-range, and is strictly monotonic", () => {
    expect(volumeToFactor(0)).toBe(0);
    expect(volumeToFactor(100)).toBe(1);
    expect(volumeToFactor(-20)).toBe(0);
    expect(volumeToFactor(150)).toBe(1);
    for (let v = 0; v < 100; v++) {
      expect(volumeToFactor(v + 1)).toBeGreaterThan(volumeToFactor(v));
    }
    expect(volumeToFactor(99) - volumeToFactor(80)).toBeGreaterThan(0.3);
    expect(volumeToFactor(100) - volumeToFactor(99)).toBeLessThan(0.1);
    expect(volumeToFactor(50)).toBeLessThan(0.12);
  });
});

describe("cleanupTempDir", () => {
  it("removes a directory and tolerates missing paths", () => {
    const dir = mkdtempSync(join(tmpdir(), "tsbot-test-"));
    writeFileSync(join(dir, "song.mp3"), "fake-bytes");
    expect(existsSync(dir)).toBe(true);
    cleanupTempDir(dir);
    expect(existsSync(dir)).toBe(false);
    expect(() => cleanupTempDir(dir)).not.toThrow();
  });
});

describe("shouldEndOnStall", () => {
  const MAX_EMPTY = 250;
  const MAX_STALL = 3000;

  it("ends quickly near the end and only after the long stall watchdog mid-track", () => {
    expect(shouldEndOnStall(MAX_EMPTY, true, MAX_EMPTY, MAX_STALL)).toBe(true);
    expect(shouldEndOnStall(MAX_EMPTY - 1, true, MAX_EMPTY, MAX_STALL)).toBe(false);
    expect(shouldEndOnStall(MAX_EMPTY, false, MAX_EMPTY, MAX_STALL)).toBe(false);
    expect(shouldEndOnStall(MAX_STALL - 1, false, MAX_EMPTY, MAX_STALL)).toBe(false);
    expect(shouldEndOnStall(MAX_STALL, false, MAX_EMPTY, MAX_STALL)).toBe(true);
  });
});

const silentLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child() {
    return silentLogger;
  },
} as unknown as Logger;

describe("AudioPlayer FFmpeg stderr & proxy handling", () => {
  const producer = `
    const pressure = 'decoder diagnostic\\n'.repeat(180000);
    process.stderr.write(pressure, () => {
      process.stderr.write('HTTP error 403 for https://user:password@cdn.example/audio?token=signed-secret#fragment-secret\\n');
      process.stderr.write('Cookie: cookie-secret\\nAuthorization: Bearer bearer-secret\\n');
      process.stderr.write('final decoder failure', () => {
        process.stdout.write(Buffer.alloc(7680), () => process.exit(1));
      });
    });
  `;

  function recordedLogger() {
    const records: Array<{ level: string; fields: Record<string, unknown>; message: string }> = [];
    const capture = (level: string) => (fields: Record<string, unknown>, message: string) => {
      records.push({ level, fields, message });
    };
    return {
      records,
      logger: { ...silentLogger, info: capture("info"), warn: capture("warn") } as unknown as Logger,
    };
  }

  async function pipeProducer(script: string) {
    const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    let child!: ChildProcess;
    let requestedArgs: readonly string[] = [];
    let closed!: Promise<number | null>;
    vi.mocked(spawn).mockImplementationOnce((_command, args, options) => {
      requestedArgs = args ?? [];
      child = actual.spawn(process.execPath, ["-e", script], options);
      closed = new Promise((resolve) => child.once("close", resolve));
      return child;
    });
    return {
      get child() { return child; },
      get args() { return requestedArgs; },
      get closed() { return closed; },
    };
  }

  it("preserves -http_proxy and strips NO_PROXY/no_proxy on both play() and seek()", () => {
    const origNoProxy = process.env.NO_PROXY;
    const origLowerNoProxy = process.env.no_proxy;
    process.env.NO_PROXY = "*";
    process.env.no_proxy = "*";

    const makeChild = () => Object.assign(new EventEmitter(), {
      pid: undefined, stdout: new PassThrough(), stderr: new PassThrough(),
    });
    const first = makeChild();
    const second = makeChild();
    const calls: Array<{ args: readonly string[]; env?: NodeJS.ProcessEnv }> = [];
    vi.mocked(spawn)
      .mockImplementationOnce((_cmd, args, opts) => {
        calls.push({ args: args ?? [], env: opts?.env });
        return first as unknown as ChildProcess;
      })
      .mockImplementationOnce((_cmd, args, opts) => {
        calls.push({ args: args ?? [], env: opts?.env });
        return second as unknown as ChildProcess;
      });

    const player = new AudioPlayer(silentLogger);
    try {
      player.play("https://cdn.example/audio.mp3", 0, 180, undefined, "http://127.0.0.1:18888");
      player.seek(35);

      expect(calls).toHaveLength(2);
      for (const call of calls) {
        expect(call.args).toContain("-http_proxy");
        expect(call.args[call.args.indexOf("-http_proxy") + 1]).toBe("http://127.0.0.1:18888");
        expect(call.env?.NO_PROXY).toBeUndefined();
        expect(call.env?.no_proxy).toBeUndefined();
      }
      expect(calls[1].args).toContain("-ss");
      expect(calls[1].args[calls[1].args.indexOf("-ss") + 1]).toBe("35");
    } finally {
      player.stop();
      first.stdout.destroy();
      first.stderr.destroy();
      second.stdout.destroy();
      second.stderr.destroy();
      if (origNoProxy === undefined) delete process.env.NO_PROXY; else process.env.NO_PROXY = origNoProxy;
      if (origLowerNoProxy === undefined) delete process.env.no_proxy; else process.env.no_proxy = origLowerNoProxy;
    }
  });

  it.each([[0, "clean-eof"], [1, undefined]] as const)(
    "marks decoded frames and distinguishes a clean EOF from a decoder failure (%s)",
    (code, reason) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
      const child = Object.assign(new EventEmitter(), {
        pid: undefined, stdout: new PassThrough(), stderr: new PassThrough(),
      });
      vi.mocked(spawn).mockReturnValueOnce(child as unknown as ChildProcess);
      const player = new AudioPlayer(silentLogger);
      const durations: (number | undefined)[] = [];
      const onEnd = vi.fn();
      player.on("frame", (_frame, duration?: number) => durations.push(duration));
      player.on("trackEnd", onEnd);
      try {
        player.play("https://cdn.example/audio");
        vi.advanceTimersByTime(20);
        child.stdout.write(Buffer.alloc(3840));
        child.emit("exit", code, null);
        vi.advanceTimersByTime(40);
        expect(durations).toEqual([undefined, 20]);
        expect(onEnd).toHaveBeenCalledExactlyOnceWith(reason);
      } finally {
        player.stop();
        child.stdout.destroy();
        child.stderr.destroy();
        vi.useRealTimers();
      }
    },
  );

  it("drains child stderr so a large diagnostic write cannot block PCM output", async () => {
    const { records, logger } = recordedLogger();
    const producerProcess = await pipeProducer(producer);
    const player = new AudioPlayer(logger);
    let frameCount = 0;
    player.on("frame", () => frameCount++);
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      player.play("https://cdn.example/audio?token=input-secret");
      const outcome = await Promise.race([
        producerProcess.closed,
        new Promise<string>((resolve) => {
          deadline = setTimeout(() => resolve("stderr blocked audio output"), 1500);
        }),
      ]);
      expect(outcome).toBe(1);
      expect(producerProcess.args).toContain("-nostats");
      await vi.waitFor(() => expect(frameCount).toBeGreaterThan(0));
      const exit = records.find((record) => record.message === "FFmpeg exited");
      expect(exit?.fields.stderr).toContain("final decoder failure");
      expect(exit?.fields.stderr).toContain("HTTP error 403");
      const logged = JSON.stringify(records);
      for (const secret of ["password", "signed-secret", "fragment-secret", "cookie-secret", "bearer-secret", "input-secret"]) {
        expect(logged).not.toContain(secret);
      }
      expect(String(exit?.fields.stderr).length).toBeLessThanOrEqual(4096);
    } finally {
      if (deadline) clearTimeout(deadline);
      player.stop();
      if (producerProcess.child.exitCode === null) producerProcess.child.kill("SIGKILL");
      await producerProcess.closed;
    }
  });

  it("does not expose input credentials through serialized spawn errors", async () => {
    const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    let child!: ChildProcess;
    let closed!: Promise<void>;
    vi.mocked(spawn).mockImplementationOnce((_command, args, options) => {
      child = actual.spawn(join(tmpdir(), "tsbot-ffmpeg-does-not-exist"), args, options);
      closed = new Promise((resolve) => child.once("close", () => resolve()));
      return child;
    });
    const player = new AudioPlayer(silentLogger);
    const emitted = new Promise<Error>((resolve) => player.once("error", resolve));
    try {
      player.play("https://user:spawn-password@cdn.example/audio?token=spawn-secret");
      const error = await emitted;
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toContain("ENOENT");
      const serialized = JSON.stringify(pino.stdSerializers.err(error));
      expect(serialized).not.toContain("spawn-secret");
      expect(serialized).not.toContain("spawn-password");
      await closed;
    } finally {
      player.stop();
    }
  });

  it("logs intentional stop signals at info level", async () => {
    const { records, logger } = recordedLogger();
    const producerProcess = await pipeProducer("process.stdout.write(Buffer.from([0])); setInterval(() => {}, 1000);");
    const player = new AudioPlayer(logger);
    try {
      player.play("https://cdn.example/audio");
      await new Promise<void>((resolve) => producerProcess.child.stdout!.once("data", () => resolve()));
      player.stop();
      await producerProcess.closed;
      const exit = records.find((record) => record.message === "FFmpeg exited");
      expect(exit?.level).toBe("info");
    } finally {
      player.stop();
      if (producerProcess.child.exitCode === null) producerProcess.child.kill("SIGKILL");
      await producerProcess.closed;
    }
  });

  it("reports a sanitized diagnostic tail when a child exits from an unexpected signal", async () => {
    const { records, logger } = recordedLogger();
    const child = Object.assign(new EventEmitter(), {
      pid: undefined, stdout: new PassThrough(), stderr: new PassThrough(),
    });
    vi.mocked(spawn).mockReturnValueOnce(child as unknown as ChildProcess);
    const player = new AudioPlayer(logger);
    try {
      player.play("https://cdn.example/audio");
      child.stderr.write("decoder crashed for https://cdn.example/audio?token=signal-secret");
      const ended = new Promise<void>((resolve) => child.stderr.once("end", resolve));
      child.stderr.end();
      await ended;
      child.emit("exit", null, "SIGSEGV");
      child.emit("close", null, "SIGSEGV");
      const exit = records.find((record) => record.message === "FFmpeg exited");
      expect(exit?.level).toBe("warn");
      expect(exit?.fields.signal).toBe("SIGSEGV");
      expect(exit?.fields.stderr).toContain("decoder crashed");
      expect(JSON.stringify(records)).not.toContain("signal-secret");
    } finally {
      player.stop();
      child.stdout.destroy();
      child.stderr.destroy();
    }
  });
});

function applyPlayerVolume(player: AudioPlayer, pcm: Buffer): Buffer {
  return (player as unknown as { applyVolume(input: Buffer): Buffer }).applyVolume(pcm);
}

function stereoPcm(sample: number, frames = 2): Buffer {
  const pcm = Buffer.alloc(frames * 4);
  for (let offset = 0; offset < pcm.length; offset += 2) {
    pcm.writeInt16LE(sample, offset);
  }
  return pcm;
}

describe("AudioPlayer transient ducking gain", () => {
  it("layers ducking on the PCM path without changing base volume", () => {
    const player = new AudioPlayer(silentLogger);
    player.setVolume(100);
    player.setDuckingGain(0.3);
    const adjusted = applyPlayerVolume(player, stereoPcm(10_000));
    expect(adjusted.readInt16LE(0)).toBe(3_000);
    expect(adjusted.readInt16LE(2)).toBe(3_000);
    expect(player.getVolume()).toBe(100);
    expect(player.getDuckingGain()).toBe(0.3);
  });

  it("interpolates ramps smoothly across each stereo PCM frame", () => {
    let now = 100;
    const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => now);
    try {
      const player = new AudioPlayer(silentLogger);
      player.setVolume(100);
      player.setDuckingGain(0.2, 100);
      now = 150;
      expect(player.getDuckingGain()).toBeCloseTo(0.6, 8);
      const adjusted = applyPlayerVolume(player, stereoPcm(10_000));
      expect(adjusted.readInt16LE(0)).toBe(6_000);
      expect(adjusted.readInt16LE(4)).toBe(4_400);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

const FRAME_BYTES = 3840;

describe("AudioPlayer stall/EOF end-detection is gated on playing state", () => {
  const FAKE_TIMER_OPTS: Parameters<typeof vi.useFakeTimers>[0] = {
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"],
  };

  function makeStalledPlaying(duration = 0): AudioPlayer {
    const player = new AudioPlayer(silentLogger);
    const p = player as unknown as {
      ffmpeg: unknown;
      currentSongDuration: number;
      pcmBuffer: Buffer;
      emptyFrameAttempts: number;
      framesPlayed: number;
      state: string;
      startFrameLoop(): void;
    };
    p.ffmpeg = { pid: undefined };
    p.currentSongDuration = duration;
    p.pcmBuffer = Buffer.alloc(0);
    p.emptyFrameAttempts = 0;
    p.framesPlayed = 0;
    p.state = "playing";
    p.startFrameLoop();
    return player;
  }

  it.each([0, 4020])("keeps emitting one full PCM frame per tick beyond 60 seconds with duration %s", (duration) => {
    vi.useFakeTimers(FAKE_TIMER_OPTS);
    const player = makeStalledPlaying(duration);
    let ended = 0;
    let frames = 0;
    player.on("trackEnd", () => ended++);
    player.on("frame", () => frames++);
    try {
      const internal = player as unknown as { pcmBuffer: Buffer };
      const frame = Buffer.alloc(FRAME_BYTES);
      for (let tick = 0; tick < 3100; tick++) {
        internal.pcmBuffer = frame;
        vi.advanceTimersByTime(20);
      }
      expect(frames).toBe(3100);
      expect(player.getElapsed()).toBe(62);
      expect(ended).toBe(0);
      expect(player.getState()).toBe("playing");
    } finally {
      player.stop();
      vi.useRealTimers();
    }
  });

  it("does NOT emit trackEnd while paused past the stall threshold", () => {
    vi.useFakeTimers(FAKE_TIMER_OPTS);
    try {
      const player = makeStalledPlaying();
      let ended = 0;
      player.on("trackEnd", () => ended++);
      player.pause();
      vi.advanceTimersByTime(20 * 300);
      expect(ended).toBe(0);
      expect(player.getState()).toBe("paused");
      player.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does NOT kill live streams (duration=0) after 5s of buffering, only after the 60s stall watchdog", () => {
    vi.useFakeTimers(FAKE_TIMER_OPTS);
    try {
      const player = makeStalledPlaying(0);
      let ended = 0;
      player.on("trackEnd", () => ended++);
      // 6 seconds (300 ticks) must NOT kill a live stream (duration === 0)
      vi.advanceTimersByTime(20 * 300);
      expect(ended).toBe(0);
      expect(player.getState()).toBe("playing");

      // Full 60s stall watchdog (3000 total empty ticks) DOES end a genuinely stalled stream
      vi.advanceTimersByTime(20 * 2705);
      expect(ended).toBe(1);
      expect(player.getState()).toBe("idle");
      player.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("still ends finite tracks near their duration after the short 5s EOF window", () => {
    vi.useFakeTimers(FAKE_TIMER_OPTS);
    try {
      const player = makeStalledPlaying(4); // remaining <= 5s -> isNearEnd = true
      let ended = 0;
      player.on("trackEnd", () => ended++);
      vi.advanceTimersByTime(20 * 260);
      expect(ended).toBe(1);
      expect(player.getState()).toBe("idle");
      player.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stopWithFade marks player as stopping during fade tail and emits stopped upon reaching idle", () => {
    vi.useFakeTimers(FAKE_TIMER_OPTS);
    try {
      const player = makeStalledPlaying(120);
      let stoppedEvents = 0;
      player.on("stopped", () => stoppedEvents++);

      player.stopWithFade();
      expect(player.isStopping()).toBe(true);
      expect(stoppedEvents).toBe(0);

      // After fade tail (~9-10 frames = ~200ms), transitions to idle and emits "stopped"
      vi.advanceTimersByTime(20 * 12);
      expect(player.getState()).toBe("idle");
      expect(player.isStopping()).toBe(false);
      expect(stoppedEvents).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores resume() during stopWithFade() and does not emit stopped on keepAlive transition stop(true)", () => {
    vi.useFakeTimers(FAKE_TIMER_OPTS);
    try {
      const player = makeStalledPlaying(120);
      let stoppedEvents = 0;
      player.on("stopped", () => stoppedEvents++);

      player.stopWithFade();
      expect(player.isStopping()).toBe(true);
      player.resume();
      // Must NOT resurrect playback during stop fade
      expect(player.getState()).toBe("paused");
      expect(player.isStopping()).toBe(true);

      // Transitioning directly to a new track via stop(true) suppresses idle "stopped" event
      player.stop(true);
      expect(stoppedEvents).toBe(0);
      player.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("AudioPlayer proxy propagation on play() and seek() (T047)", () => {
  it("injects -http_proxy on both play() and seek(), strips NO_PROXY/no_proxy, and omits reconnect loops for fail-fast proxy errors", () => {
    const children: Array<EventEmitter & { pid: undefined; stdout: PassThrough; stderr: PassThrough }> = [];
    const spawnCalls: Array<{ args: string[]; env?: NodeJS.ProcessEnv }> = [];
    vi.mocked(spawn).mockImplementation((_bin, args, opts) => {
      const child = Object.assign(new EventEmitter(), {
        pid: undefined,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
      });
      children.push(child);
      spawnCalls.push({ args: [...(args ?? [])], env: opts?.env });
      return child as unknown as ChildProcess;
    });

    process.env.NO_PROXY = "*";
    process.env.no_proxy = "example.com";
    const player = new AudioPlayer(silentLogger);
    try {
      player.play("https://cdn.example/track.webm", 0, 180, undefined, "http://127.0.0.1:45123");
      expect(spawnCalls).toHaveLength(1);
      expect(spawnCalls[0].args).toContain("-http_proxy");
      expect(spawnCalls[0].args[spawnCalls[0].args.indexOf("-http_proxy") + 1]).toBe("http://127.0.0.1:45123");
      expect(spawnCalls[0].args).not.toContain("-reconnect");
      expect(spawnCalls[0].args).not.toContain("-reconnect_delay_max");
      expect(spawnCalls[0].env?.NO_PROXY).toBeUndefined();
      expect(spawnCalls[0].env?.no_proxy).toBeUndefined();

      // seek() MUST preserve -http_proxy and stripped env
      player.seek(42);
      expect(spawnCalls).toHaveLength(2);
      expect(spawnCalls[1].args).toContain("-http_proxy");
      expect(spawnCalls[1].args[spawnCalls[1].args.indexOf("-http_proxy") + 1]).toBe("http://127.0.0.1:45123");
      expect(spawnCalls[1].args).toContain("-ss");
      expect(spawnCalls[1].args[spawnCalls[1].args.indexOf("-ss") + 1]).toBe("42");
      expect(spawnCalls[1].args).not.toContain("-reconnect");
      expect(spawnCalls[1].env?.NO_PROXY).toBeUndefined();
      expect(spawnCalls[1].env?.no_proxy).toBeUndefined();

      // Simulate immediate 502 Bad Gateway from broken proxy
      children[1].stderr.write("HTTP error 502 Bad Gateway\n");
      children[1].stderr.end();
      expect(player.getLastFailureKind()).toBe("proxy_error");
    } finally {
      delete process.env.NO_PROXY;
      delete process.env.no_proxy;
      player.stop();
      for (const c of children) {
        c.stdout.destroy();
        c.stderr.destroy();
      }
      vi.mocked(spawn).mockReset();
    }
  });

  it("bypasses -http_proxy for local file paths and loopback URLs", () => {
    const args1 = buildFfmpegArgs("/tmp/local-audio.mp3", 0, undefined, false, "http://127.0.0.1:7890");
    expect(args1).not.toContain("-http_proxy");

    const args2 = buildFfmpegArgs("http://127.0.0.1:8080/stream.mp3", 0, undefined, false, "http://127.0.0.1:7890");
    expect(args2).not.toContain("-http_proxy");

    const args3 = buildFfmpegArgs("https://media.example.com/stream.mp3", 15, undefined, false, "http://127.0.0.1:7890");
    expect(args3).toContain("-http_proxy");
    expect(args3).not.toContain("-reconnect");
  });

  it("strips ambient proxy env vars from FFmpeg even when in-app proxy is off or targeting loopback (#31)", () => {
    const spawnCalls: Array<{ args: readonly string[]; env?: NodeJS.ProcessEnv }> = [];
    const children: Array<EventEmitter & { stdout: PassThrough; stderr: PassThrough; kill: ReturnType<typeof vi.fn> }> = [];
    vi.mocked(spawn).mockImplementation((_cmd, args, opts) => {
      const child = Object.assign(new EventEmitter(), {
        pid: undefined,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: vi.fn(),
      });
      children.push(child);
      spawnCalls.push({ args: args ?? [], env: opts?.env });
      return child as unknown as ChildProcess;
    });

    const saved = {
      HTTP_PROXY: process.env.HTTP_PROXY,
      HTTPS_PROXY: process.env.HTTPS_PROXY,
      ALL_PROXY: process.env.ALL_PROXY,
      NO_PROXY: process.env.NO_PROXY,
      http_proxy: process.env.http_proxy,
      https_proxy: process.env.https_proxy,
      all_proxy: process.env.all_proxy,
      no_proxy: process.env.no_proxy,
    };
    process.env.HTTP_PROXY = "http://ambient:8080";
    process.env.HTTPS_PROXY = "http://ambient:8443";
    process.env.ALL_PROXY = "socks5://ambient:1080";
    process.env.NO_PROXY = "*";
    process.env.http_proxy = "http://ambient:8080";
    process.env.https_proxy = "http://ambient:8443";
    process.env.all_proxy = "socks5://ambient:1080";
    process.env.no_proxy = "*";

    const player = new AudioPlayer(silentLogger);
    try {
      // 1) In-app proxy disabled
      player.play("https://cdn.example/track.mp3", 0, 120, undefined, null);
      // 2) Loopback URL with in-app proxy configured (bypassed)
      player.play("http://127.0.0.1:8080/local-stream.mp3", 0, 120, undefined, "http://127.0.0.1:7890");

      expect(spawnCalls).toHaveLength(2);
      for (const call of spawnCalls) {
        expect(call.args).not.toContain("-http_proxy");
        expect(call.env).toBeDefined();
        expect(call.env?.HTTP_PROXY).toBeUndefined();
        expect(call.env?.HTTPS_PROXY).toBeUndefined();
        expect(call.env?.ALL_PROXY).toBeUndefined();
        expect(call.env?.NO_PROXY).toBeUndefined();
        expect(call.env?.http_proxy).toBeUndefined();
        expect(call.env?.https_proxy).toBeUndefined();
        expect(call.env?.all_proxy).toBeUndefined();
        expect(call.env?.no_proxy).toBeUndefined();
      }
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      player.stop();
      for (const c of children) {
        c.stdout.destroy();
        c.stderr.destroy();
      }
      vi.mocked(spawn).mockReset();
    }
  });
});
