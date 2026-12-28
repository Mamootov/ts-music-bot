import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { accessSync, chmodSync, constants, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createOpusEncoder, PCM_FRAME_BYTES, type Encoder } from "./encoder.js";
import type { Logger } from "../logger.js";
import type { BinaryStatus, PlaybackHttpHeaders } from "../music/provider.js";
import { collectFfmpegDiagnostics, type FfmpegDiagnostics, type FfmpegFailureKind } from "./ffmpeg-diagnostics.js";

const require = createRequire(import.meta.url);
const ffmpegStaticPath: string | null = require("ffmpeg-static");

export const FFMPEG_MISSING_HINT =
  "FFmpeg is not installed or not found. Install FFmpeg on PATH or place it in the bin/ folder.";

/** Global PID tracker to prevent orphaned FFmpeg child processes on track changes. */
const globalActivePids = new Set<number>();

function isExecutable(binPath: string): boolean {
  try {
    accessSync(binPath, constants.X_OK);
    return true;
  } catch {
    try {
      chmodSync(binPath, 0o755);
      accessSync(binPath, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }
}

function probeFfmpeg(bin: string): { ok: boolean; version?: string } {
  try {
    const output = execFileSync(bin, ["-version"], {
      timeout: 5000,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    }).toString("utf-8");
    const firstLine = output.split(/\r?\n/)[0]?.trim() || "";
    const match = firstLine.match(/ffmpeg\s+version\s+(\S+)/i);
    return { ok: true, version: match?.[1] || firstLine.slice(0, 60) || undefined };
  } catch {
    return { ok: false };
  }
}

function resolveFfmpegCandidate(cwd: string = process.cwd()): { path: string; version?: string } | null {
  // 1. Project-local bin/ffmpeg[.exe]
  const localBin = join(cwd, "bin", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
  if (existsSync(localBin) && isExecutable(localBin)) {
    const probe = probeFfmpeg(localBin);
    if (probe.ok) return { path: localBin, version: probe.version };
  }

  // 2. System PATH
  const pathProbe = probeFfmpeg("ffmpeg");
  if (pathProbe.ok) return { path: "ffmpeg", version: pathProbe.version };

  // 3. Bundled ffmpeg-static
  const isWinPath = ffmpegStaticPath ? /\\/.test(ffmpegStaticPath) || ffmpegStaticPath.endsWith(".exe") : false;
  const onWindows = process.platform === "win32";
  if (ffmpegStaticPath && onWindows === isWinPath && existsSync(ffmpegStaticPath) && isExecutable(ffmpegStaticPath)) {
    const staticProbe = probeFfmpeg(ffmpegStaticPath);
    if (staticProbe.ok) return { path: ffmpegStaticPath, version: staticProbe.version };
  }

  return null;
}

let cachedFfmpeg: { path: string; version?: string } | null = null;

export function getFfmpegCommand(): string {
  if (!cachedFfmpeg) {
    cachedFfmpeg = resolveFfmpegCandidate();
  }
  return cachedFfmpeg?.path ?? "ffmpeg";
}

export function getFfmpegStatus(cwd: string = process.cwd()): BinaryStatus {
  const found = resolveFfmpegCandidate(cwd);
  if (found) {
    cachedFfmpeg = found;
    return {
      available: true,
      path: found.path,
      version: found.version,
    };
  }
  return {
    available: false,
    hint: FFMPEG_MISSING_HINT,
  };
}

function safeFfmpegSpawnError(err: Error): Error {
  const allowedCodes = new Set(["ENOENT", "EACCES", "EPERM", "ENOEXEC", "EMFILE", "ENFILE", "ENOMEM", "EAGAIN", "EINVAL"]);
  const code = (err as NodeJS.ErrnoException).code;
  const safeCode = typeof code === "string" && allowedCodes.has(code) ? code : undefined;
  const safeError = new Error(`FFmpeg failed to start${safeCode ? ` (${safeCode})` : ""}`);
  if (safeCode) Object.assign(safeError, { code: safeCode });
  return safeError;
}

export function cleanupTempDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // best-effort
  }
}

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (normalized === "localhost" || normalized === "::1" || normalized === "0.0.0.0") {
    return true;
  }
  return /^127(?:\.\d{1,3}){3}$/.test(normalized);
}

function shouldApplyProxyToUrl(url: string, httpProxyUrl?: string | null): boolean {
  if (!httpProxyUrl || !httpProxyUrl.trim()) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return !isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
}

export function buildFfmpegArgs(
  url: string,
  seekSeconds: number,
  httpHeaders?: PlaybackHttpHeaders,
  loudnessNormalization = false,
  httpProxyUrl?: string | null,
): string[] {
  const args: string[] = ["-nostats"];
  let httpHostname: string | null = null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      httpHostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
    }
  } catch {
    // Local file paths and malformed URLs do not get HTTP input flags.
  }
  const isHttp = httpHostname !== null;
  const useProxy = isHttp && !isLoopbackHostname(httpHostname!) && Boolean(httpProxyUrl?.trim());
  const finiteProviderStream = isHttp && httpHeaders !== undefined;

  if (finiteProviderStream) {
    args.push(
      "-protocol_whitelist", "http,https,tcp,tls,httpproxy",
      "-user_agent", httpHeaders.userAgent, "-headers", `Accept: ${httpHeaders.accept}\r\n`,
    );
  }

  if (useProxy) {
    args.push("-http_proxy", httpProxyUrl!.trim());
  }

  // Omit reconnect retry loops when routing through a proxy so a broken/unreachable
  // proxy (HTTP 502 / connection refused) fails immediately instead of stalling 30s.
  if (isHttp && !useProxy) {
    args.push("-reconnect", "1");
    if (!finiteProviderStream) {
      args.push("-reconnect_streamed", "1");
    }
    args.push(
      "-reconnect_delay_max", "30",
      "-reconnect_on_network_error", "1",
      "-reconnect_on_http_error", finiteProviderStream ? "5xx" : "4xx,5xx",
    );
  }

  args.push("-i", url);
  if (seekSeconds > 0) args.push("-ss", String(seekSeconds));
  if (loudnessNormalization) args.push("-af", "loudnorm=I=-16:TP=-1.5:LRA=11");
  args.push("-f", "s16le", "-ar", "48000", "-ac", "2", "-acodec", "pcm_s16le", "-");

  return args;
}

export function buildFfmpegEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  delete env.NO_PROXY;
  delete env.no_proxy;
  delete env.HTTP_PROXY;
  delete env.http_proxy;
  delete env.HTTPS_PROXY;
  delete env.https_proxy;
  delete env.ALL_PROXY;
  delete env.all_proxy;
  return env;
}

/**
 * Decide whether to end the current track when FFmpeg is still alive but has
 * produced no decodable audio for `emptyAttempts` consecutive frame ticks.
 */
export function shouldEndOnStall(
  emptyAttempts: number,
  isNearEnd: boolean,
  maxEmptyAttempts: number,
  maxStallAttempts: number,
): boolean {
  if (isNearEnd && emptyAttempts >= maxEmptyAttempts) return true;
  if (emptyAttempts >= maxStallAttempts) return true;
  return false;
}

/**
 * Maps a 0-100 volume value to a linear PCM gain factor.
 * Continuous and strictly monotonic over [0,100]: 0 at vol 0 and 1.0 at vol 100.
 */
export function volumeToFactor(volume: number): number {
  const x = Math.max(0, Math.min(100, volume)) / 100;
  return 0.2 * x + 0.8 * Math.pow(x, 8);
}

export interface PlayerEvents {
  frame: (opusFrame: Buffer, decodedMs?: number) => void;
  trackEnd: (reason?: "clean-eof") => void;
  error: (err: Error) => void;
}

export type PlayerState = "idle" | "playing" | "paused";

const FRAME_DURATION_MS = 20;

export class AudioPlayer extends EventEmitter {
  private ffmpeg: ChildProcess | null = null;
  private ffmpegDiagnostics: FfmpegDiagnostics | null = null;
  private readonly intentionalCleanup = new WeakSet<ChildProcess>();
  private encoder: Encoder;
  private state: PlayerState = "idle";
  private volume = 75;
  private loudnessNormalization = false;
  private duckingRampStartGain = 1;
  private duckingTargetGain = 1;
  private duckingRampStartedAt = 0;
  private duckingRampDurationMs = 0;
  private pcmBuffer: Buffer = Buffer.alloc(0);
  private transitionSilence = false;
  private pauseFrames = 0;
  private resumeSilenceFrames = 0;
  private stopAfterPauseTail = false;
  private transportRampStart: number | null = null;
  private transportRampEnd: number | null = null;
  private transportRampFrom = 1;
  private transportRampTo = 1;
  private logger: Logger;
  private frameLoopRunning = false;
  private nextFrameTime = 0;
  private currentUrl = "";
  private currentHttpHeaders?: PlaybackHttpHeaders;
  private currentHttpProxyUrl: string | null = null;
  private seekOffset = 0;
  private framesPlayed = 0;
  private sessionId = 0;
  private static readonly BUFFER_HIGH_WATER = 640 * 1024;
  private static readonly BUFFER_LOW_WATER = 256 * 1024;
  private ffmpegPaused = false;
  private ffmpegExitedCleanly = false;
  private spawnFailed = false;
  private consecutiveFailures = 0;
  private static readonly MAX_CONSECUTIVE_FAILURES = 3;
  private healthyFrames = 0;
  private static readonly HEALTHY_FRAME_RESET = 50; // ~1 second of audio
  private emptyFrameAttempts = 0;
  private static readonly MAX_EMPTY_ATTEMPTS = 250; // ~5s at 20ms/frame
  private static readonly MAX_STALL_ATTEMPTS = 3000; // ~60s stall watchdog
  private currentSongDuration = 0; // seconds (0 = live / unknown)

  constructor(logger: Logger) {
    super();
    this.encoder = createOpusEncoder();
    this.logger = logger;
  }

  /** Applies to newly opened FFmpeg inputs. The current playback process keeps its filter. */
  setLoudnessNormalization(enabled: boolean): void {
    this.loudnessNormalization = enabled;
  }

  play(
    url: string,
    seekSeconds = 0,
    songDuration = 0,
    httpHeaders?: PlaybackHttpHeaders,
    httpProxyUrl?: string | null,
  ): void {
    this.stop(true);

    const currentSessionId = this.sessionId;
    this.currentUrl = url;
    this.currentHttpHeaders = httpHeaders;
    this.currentHttpProxyUrl = httpProxyUrl?.trim() ? httpProxyUrl.trim() : null;
    this.seekOffset = seekSeconds;
    this.framesPlayed = 0;
    this.healthyFrames = 0;
    this.ffmpegPaused = false;
    this.spawnFailed = false;
    this.emptyFrameAttempts = 0;
    this.currentSongDuration = songDuration;

    if (this.consecutiveFailures >= AudioPlayer.MAX_CONSECUTIVE_FAILURES) {
      this.logger.error({ failures: this.consecutiveFailures }, "FFmpeg failures limit reached");
      this.stop();
      this.emit("error", new Error("ffmpeg unavailable"));
      return;
    }

    const useProxy = shouldApplyProxyToUrl(url, this.currentHttpProxyUrl);
    const args = buildFfmpegArgs(
      url,
      seekSeconds,
      httpHeaders,
      this.loudnessNormalization,
      this.currentHttpProxyUrl,
    );

    const ffmpegBin = getFfmpegCommand();
    const env = buildFfmpegEnv();
    this.ffmpeg = spawn(ffmpegBin, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env,
    });
    const child = this.ffmpeg;
    const diagnostics = collectFfmpegDiagnostics(child.stderr, { usingProxy: useProxy });
    this.ffmpegDiagnostics = diagnostics;

    const currentPid = this.ffmpeg.pid;
    if (currentPid) {
      globalActivePids.add(currentPid);
      this.logger.debug({ pid: currentPid, sessionId: currentSessionId }, "FFmpeg spawned");
    }

    this.ffmpeg.stdout!.on("data", (chunk: Buffer) => {
      if (this.sessionId !== currentSessionId) {
        return;
      }

      this.pcmBuffer = Buffer.concat([this.pcmBuffer, chunk]);
      if (this.pcmBuffer.length > AudioPlayer.BUFFER_HIGH_WATER && !this.ffmpegPaused && this.ffmpeg?.stdout) {
        this.ffmpeg.stdout.pause();
        this.ffmpegPaused = true;
      }
    });

    this.ffmpeg.on("exit", (code, signal) => {
      if (currentPid) globalActivePids.delete(currentPid);

      if (this.sessionId === currentSessionId) {
        this.ffmpeg = null;
        this.ffmpegExitedCleanly = code === 0 && signal === null;
      }
    });

    this.ffmpeg.on("close", (code, signal) => {
      const context = { pid: currentPid, sessionId: currentSessionId, code, signal };
      if (!this.intentionalCleanup.has(child) && ((typeof code === "number" && code !== 0) || signal !== null)) {
        this.logger.warn({ ...context, stderr: diagnostics.getTail() }, "FFmpeg exited");
      } else {
        this.logger.info(context, "FFmpeg exited");
      }
    });

    this.ffmpeg.on("error", (err) => {
      if (this.sessionId === currentSessionId) {
        this.spawnFailed = true;
        this.consecutiveFailures++;
        this.emit("error", safeFfmpegSpawnError(err));
      }
    });

    this.state = "playing";
    this.startFrameLoop();
  }

  stopWithFade(): void {
    if (this.state === "idle") {
      this.stop();
      return;
    }
    this.stopAfterPauseTail = true;
    if (this.state === "playing") {
      this.pauseFrames = 9;
      this.setTransportRamp(0, 0, 5);
      this.state = "paused";
    } else if (this.pauseFrames === 0) {
      this.stop();
    }
  }

  stop(keepAlive = false): void {
    const wasRunning = this.frameLoopRunning;
    const deadline = this.nextFrameTime;
    const wasStoppingFade = this.stopAfterPauseTail;
    this.transitionSilence = keepAlive;
    this.stopAfterPauseTail = false;
    this.sessionId++;
    this.frameLoopRunning = false;

    this.pcmBuffer = Buffer.alloc(0);
    this.ffmpegDiagnostics = null;

    if (this.ffmpeg) {
      const procToKill = this.ffmpeg;
      const pidToKill = procToKill.pid;
      this.ffmpeg = null;

      if (pidToKill) {
        this.forceCleanup(procToKill, pidToKill);
      }
    }

    this.ffmpegPaused = false;
    this.spawnFailed = false;
    this.ffmpegExitedCleanly = false;
    this.state = "idle";
    this.currentUrl = "";
    this.currentHttpHeaders = undefined;
    this.currentHttpProxyUrl = null;
    this.seekOffset = 0;
    this.framesPlayed = 0;
    this.healthyFrames = 0;
    this.pauseFrames = 0;
    this.resumeSilenceFrames = 0;
    this.transportRampStart = null;
    this.transportRampEnd = null;
    this.transportRampFrom = 1;
    this.transportRampTo = 1;
    if (keepAlive) {
      this.frameLoopRunning = true;
      this.nextFrameTime = wasRunning ? Math.max(performance.now(), deadline - FRAME_DURATION_MS) : performance.now();
      this.scheduleNextFrame();
    }
    if (wasStoppingFade && !keepAlive) {
      this.emit("stopped");
    }
  }

  private forceCleanup(proc: ChildProcess, pid: number): void {
    this.intentionalCleanup.add(proc);
    if (!globalActivePids.has(pid)) return;

    try {
      proc.kill("SIGTERM");
    } catch { /* ignore */ }

    const killTimeout = setTimeout(() => {
      try {
        process.kill(pid, 0);
        process.kill(pid, "SIGKILL");
      } catch {
        // already exited
      } finally {
        globalActivePids.delete(pid);
      }
    }, 1500);

    proc.unref();
    proc.once("exit", () => {
      clearTimeout(killTimeout);
      globalActivePids.delete(pid);
    });
  }

  private startFrameLoop(): void {
    if (this.frameLoopRunning) return;
    this.frameLoopRunning = true;
    this.nextFrameTime = performance.now();
    this.scheduleNextFrame();
  }

  private scheduleNextFrame(): void {
    if (!this.frameLoopRunning) return;
    const loopSessionId = this.sessionId;
    this.nextFrameTime += FRAME_DURATION_MS;
    const delay = Math.max(0, this.nextFrameTime - performance.now());

    setTimeout(() => {
      if (loopSessionId !== this.sessionId || !this.frameLoopRunning) return;

      const framesBeforeTick = this.framesPlayed;
      if (this.state === "paused") {
        if (this.pauseFrames > 0) {
          this.pauseFrames--;
          if (this.pauseFrames > 3) this.sendNextFrame();
          else this.emitSilenceFrame(false);
        } else {
          this.nextFrameTime = performance.now();
          if (this.stopAfterPauseTail) {
            this.stop();
            return;
          }
        }
      } else if (this.state === "idle" && this.transitionSilence) {
        this.emitSilenceFrame(false);
      } else if (this.state === "playing" && this.resumeSilenceFrames > 0) {
        this.resumeSilenceFrames--;
        this.emitSilenceFrame(false);
      } else if (this.state === "playing") {
        this.sendNextFrame();
      }
      const frameSent = this.framesPlayed > framesBeforeTick;

      const elapsed = this.getElapsed();
      // Only use the short 5-second end-of-track cutoff for finite tracks that are
      // actually near their known duration. Live/direct streams (duration <= 0)
      // must use the full 60-second stall watchdog so buffering/jitter doesn't kill them.
      const isNearEnd = this.currentSongDuration > 0 && (this.currentSongDuration - elapsed) <= 5;

      if (this.state === "playing" && !frameSent && this.ffmpeg !== null && this.pcmBuffer.length < PCM_FRAME_BYTES) {
        this.emptyFrameAttempts++;

        if (
          shouldEndOnStall(
            this.emptyFrameAttempts,
            isNearEnd,
            AudioPlayer.MAX_EMPTY_ATTEMPTS,
            AudioPlayer.MAX_STALL_ATTEMPTS,
          )
        ) {
          this.logger.info({
            sessionId: this.sessionId,
            emptyAttempts: this.emptyFrameAttempts,
            bufferSize: this.pcmBuffer.length,
            elapsed: Math.round(elapsed),
            duration: this.currentSongDuration,
            remaining: Math.round(this.currentSongDuration - elapsed),
            nearEnd: isNearEnd,
            stderr: this.ffmpegDiagnostics?.getTail() ?? "",
          }, "FFmpeg stopped outputting data, ending track");
          this.frameLoopRunning = false;
          this.state = "idle";
          if (this.ffmpeg) {
            const procToKill = this.ffmpeg;
            const pidToKill = procToKill.pid;
            this.ffmpeg = null;
            if (pidToKill) {
              this.forceCleanup(procToKill, pidToKill);
            }
          }
          this.consecutiveFailures = 0;
          this.emit("trackEnd");
          return;
        }
      } else {
        this.emptyFrameAttempts = 0;
      }

      if (this.state === "playing" && !this.ffmpeg && this.pcmBuffer.length < PCM_FRAME_BYTES) {
        this.frameLoopRunning = false;
        this.state = "idle";
        if (!this.spawnFailed) {
          this.consecutiveFailures = 0;
          this.emit("trackEnd", this.ffmpegExitedCleanly ? "clean-eof" : undefined);
        }
        return;
      }
      this.scheduleNextFrame();
    }, delay);
  }

  private sendNextFrame(): void {
    if (this.pcmBuffer.length < PCM_FRAME_BYTES) {
      if (this.ffmpeg || this.transitionSilence) this.emitSilenceFrame(false);
      return;
    }
    this.transitionSilence = false;
    const pcmFrame = this.pcmBuffer.subarray(0, PCM_FRAME_BYTES);
    this.pcmBuffer = this.pcmBuffer.subarray(PCM_FRAME_BYTES);

    if (this.ffmpegPaused && this.pcmBuffer.length < AudioPlayer.BUFFER_LOW_WATER) {
      if (this.ffmpeg?.stdout) {
        this.ffmpeg.stdout.resume();
        this.ffmpegPaused = false;
      }
    }

    try {
      const adjusted = this.applyVolume(pcmFrame);
      const opusFrame = this.encoder.encode(adjusted);
      this.emit("frame", opusFrame, FRAME_DURATION_MS);
      this.framesPlayed++;
      this.healthyFrames++;
      if (this.healthyFrames >= AudioPlayer.HEALTHY_FRAME_RESET) {
        this.consecutiveFailures = 0;
        this.healthyFrames = 0;
      }
    } catch (err) {
      this.emit("error", err as Error);
    }
  }

  private emitSilenceFrame(advanceTimeline = true): void {
    try {
      const opusFrame = this.encoder.encode(Buffer.alloc(PCM_FRAME_BYTES));
      this.emit("frame", opusFrame);
      if (advanceTimeline) this.framesPlayed++;
    } catch (err) {
      this.emit("error", err as Error);
    }
  }

  private applyVolume(pcm: Buffer): Buffer {
    const baseFactor = volumeToFactor(this.volume);
    const now = performance.now();
    const startDuckingGain = this.duckingGainAt(now);
    const endDuckingGain = this.duckingGainAt(now + FRAME_DURATION_MS);
    const startTransportGain = this.transportGainAt(now);
    const endTransportGain = this.transportGainAt(now + FRAME_DURATION_MS);
    const startFactor = baseFactor * startDuckingGain * startTransportGain;
    const endFactor = baseFactor * endDuckingGain * endTransportGain;

    if (startFactor >= 1 && endFactor >= 1) {
      return Buffer.from(pcm);
    }

    const out = Buffer.alloc(pcm.length);
    if (startFactor === endFactor) {
      for (let i = 0; i < pcm.length; i += 2) {
        const sample = Math.round(pcm.readInt16LE(i) * startFactor);
        out.writeInt16LE(Math.max(-32768, Math.min(32767, sample)), i);
      }
      return out;
    }

    const stereoFrames = Math.max(1, Math.ceil(pcm.length / 4));
    for (let i = 0; i < pcm.length; i += 2) {
      const frameIndex = Math.floor(i / 4);
      const progress = stereoFrames === 1 ? 0 : frameIndex / (stereoFrames - 1);
      const factor = startFactor + (endFactor - startFactor) * progress;
      const sample = Math.round(pcm.readInt16LE(i) * factor);
      out.writeInt16LE(Math.max(-32768, Math.min(32767, sample)), i);
    }
    return out;
  }

  private setTransportRamp(target: number, delayFrames = 0, durationFrames = 3): void {
    const now = performance.now();
    const from = this.transportGainAt(now);
    this.transportRampStart = now + FRAME_DURATION_MS * delayFrames;
    this.transportRampEnd = this.transportRampStart + FRAME_DURATION_MS * durationFrames;
    this.transportRampFrom = from;
    this.transportRampTo = target;
  }

  private transportGainAt(at: number): number {
    if (this.transportRampStart === null || this.transportRampEnd === null) return this.transportRampTo;
    const progress = Math.max(0, Math.min(1, (at - this.transportRampStart) / (this.transportRampEnd - this.transportRampStart)));
    if (progress >= 1) {
      this.transportRampStart = null;
      this.transportRampEnd = null;
    }
    return this.transportRampFrom + (this.transportRampTo - this.transportRampFrom) * progress;
  }

  private duckingGainAt(at: number): number {
    if (this.duckingRampDurationMs <= 0) return this.duckingTargetGain;

    const progress = Math.max(
      0,
      Math.min(1, (at - this.duckingRampStartedAt) / this.duckingRampDurationMs),
    );
    return (
      this.duckingRampStartGain +
      (this.duckingTargetGain - this.duckingRampStartGain) * progress
    );
  }

  getElapsed(): number {
    return this.seekOffset + (this.framesPlayed * FRAME_DURATION_MS) / 1000;
  }

  seek(seconds: number, httpProxyUrlOverride?: string | null): void {
    if (this.currentUrl && !this.stopAfterPauseTail && Number.isFinite(seconds) && seconds >= 0) {
      const paused = this.state === "paused";
      const proxyUrl =
        httpProxyUrlOverride !== undefined ? httpProxyUrlOverride : this.currentHttpProxyUrl;
      this.play(
        this.currentUrl,
        seconds,
        this.currentSongDuration,
        this.currentHttpHeaders,
        proxyUrl,
      );
      if (paused && this.state === "playing") this.pause();
    }
  }

  pause(): void {
    if (this.state === "playing") {
      this.pauseFrames = 9;
      this.setTransportRamp(0, 0, 5);
      this.state = "paused";
    }
  }

  resume(): void {
    if (this.state === "paused" && !this.stopAfterPauseTail) {
      this.pauseFrames = 0;
      this.resumeSilenceFrames = 3;
      this.setTransportRamp(1, 3, 5);
      this.state = "playing";
    }
  }

  resetFailures(): void { this.consecutiveFailures = 0; }
  setVolume(vol: number): void { this.volume = Math.max(0, Math.min(100, vol)); }
  getVolume(): number { return this.volume; }

  setDuckingGain(gain: number, rampMs = 0): void {
    if (!Number.isFinite(gain)) return;

    const now = performance.now();
    const currentGain = this.duckingGainAt(now);
    const targetGain = Math.max(0, Math.min(1, gain));
    const duration = Number.isFinite(rampMs) ? Math.max(0, rampMs) : 0;

    this.duckingRampStartGain = currentGain;
    this.duckingTargetGain = targetGain;
    this.duckingRampStartedAt = now;
    this.duckingRampDurationMs =
      duration > 0 && currentGain !== targetGain ? duration : 0;
  }

  getDuckingGain(): number { return this.duckingGainAt(performance.now()); }
  getState(): PlayerState { return this.state; }
  isStopping(): boolean { return this.stopAfterPauseTail; }
  getPlaybackSessionId(): number { return this.sessionId; }
  getLastFailureKind(): FfmpegFailureKind { return this.ffmpegDiagnostics?.getFailureKind() ?? null; }
  getLastDiagnosticSummary(): string | null { return this.ffmpegDiagnostics?.getSummary() ?? null; }
}
