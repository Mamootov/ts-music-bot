import { execFile } from "node:child_process";
import { existsSync as fsExistsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  SongUrlUnavailable,
  type BinaryStatus,
  type Platform,
  type PlayFailure,
} from "./provider.js";
import type { ProxyRuntime } from "../net/proxy.js";

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_BIN_DIR = join(__dirname, "..", "..", "bin");

export const YTDLP_MISSING_HINT =
  "yt-dlp is not installed or not found. Run 'npm run setup:ytdlp' or place yt-dlp in the bin/ folder.";

export type YtDlpExecFn = (
  file: string,
  args: string[],
  options: {
    timeout: number;
    env: NodeJS.ProcessEnv;
    maxBuffer: number;
    windowsHide?: boolean;
  },
) => Promise<{ stdout: string; stderr: string }>;

const defaultExec: YtDlpExecFn = async (file, args, options) => {
  const res = await execFileAsync(file, args, options);
  return {
    stdout: String(res.stdout ?? ""),
    stderr: String(res.stderr ?? ""),
  };
};

export interface YtDlpRunnerOptions {
  binDir?: string;
  platform?: NodeJS.Platform;
  exec?: YtDlpExecFn;
  existsSync?: (targetPath: string) => boolean;
  /** Returns active HTTP/SOCKS5 proxy URL (e.g. from ProxyRuntime) or null when disabled. */
  getProxyUrl?: () => string | null;
  /** Returns credential-free display label like "socks5://127.0.0.1:1080" for error messages. */
  getProxyDisplay?: () => string | null;
  /** Optional centralized ProxyRuntime to wire automatically. */
  proxyRuntime?: Pick<ProxyRuntime, "getYtDlpProxyArg" | "getProxyLabel">;
}

export interface YtDlpRunOptions {
  timeoutMs?: number;
  platform?: Platform;
  source?: string;
  songId?: string;
  targetUrl?: string;
}

function stripProxyEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...env };
  for (const key of [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
  ]) {
    delete next[key];
  }
  return next;
}

function redactCredentials(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)([^@\s/]+)@/gi, "$1***@");
}

function formatProxyLabel(proxyUrl: string | null, proxyDisplay?: string | null): string {
  if (proxyDisplay) return proxyDisplay;
  if (!proxyUrl) return "";
  try {
    const parsed = new URL(proxyUrl);
    return `${parsed.protocol}//${parsed.hostname}${parsed.port ? `:${parsed.port}` : ""}`;
  } catch {
    return "";
  }
}

export function classifyYtDlpError(
  error: unknown,
  context: {
    platform?: Platform;
    source?: string;
    songId?: string;
    targetUrl?: string;
    proxyUrl?: string | null;
    proxyDisplay?: string | null;
  } = {},
): PlayFailure {
  const platform = context.platform ?? "youtube";
  const songId = context.songId ?? "";
  const source = context.source ?? platform;
  const errObj = (error && typeof error === "object" ? error : {}) as {
    code?: unknown;
    killed?: unknown;
    signal?: unknown;
    stderr?: unknown;
    message?: unknown;
  };
  const errCode = typeof errObj.code === "string" ? errObj.code : "";
  const stderr = typeof errObj.stderr === "string" ? errObj.stderr : "";
  const message = typeof errObj.message === "string" ? errObj.message : String(error ?? "");
  // Node's execFile prepends "Command failed: yt-dlp --proxy socks5h://... <args>\n" to err.message.
  // Strip that command-echo line before classification so "--proxy socks5h://..." never triggers
  // false-positive proxy_error classifications on ordinary extractor failures (404, private video, etc.).
  const sanitizedMessage = message.replace(/^Command failed:[^\r\n]*(?:\r?\n)?/i, "");
  const diagnostic = stderr.trim() ? `${stderr}\n${sanitizedMessage}` : sanitizedMessage;
  const lower = diagnostic.toLowerCase();

  // 1) Binary missing
  if (
    errCode === "ENOENT" ||
    lower.includes("enoent") ||
    message.toLowerCase().includes("enoent") ||
    lower.includes("not recognized as an internal or external command")
  ) {
    return {
      platform,
      songId,
      code: "ytdlp_missing",
      message: YTDLP_MISSING_HINT,
    };
  }

  // 2) Explicit proxy transport/auth failures (specific signatures that cannot collide with extractor errors)
  const hasProxy = Boolean(context.proxyUrl);
  const proxyFailure = (): PlayFailure => {
    const label = formatProxyLabel(context.proxyUrl ?? null, context.proxyDisplay);
    return {
      platform,
      songId,
      code: "proxy_error",
      message: label
        ? `Proxy connection failed (${label}). Check that your proxy is running and reachable.`
        : "Proxy connection failed. Check that your proxy is running and reachable.",
    };
  };
  if (
    hasProxy &&
    (lower.includes("proxyerror") ||
      lower.includes("unable to connect to proxy") ||
      lower.includes("failed to connect to proxy") ||
      lower.includes("tunnel connection failed") ||
      lower.includes("socksconnectionerror") ||
      lower.includes("socksproxyerror") ||
      lower.includes("pysocks") ||
      lower.includes("general socks server failure") ||
      lower.includes("socks error") ||
      lower.includes("proxy connection") ||
      lower.includes("proxy authentication required") ||
      lower.includes("http error 407") ||
      lower.includes("502 bad gateway"))
  ) {
    return proxyFailure();
  }

  // 2.5) DRM-protected tracks (deterministic, do not retry)
  if (
    lower.includes("drm protected") ||
    lower.includes("drm protection") ||
    lower.includes("is drm-protected")
  ) {
    return {
      platform,
      songId,
      code: "drm_protected",
      message: `This track is DRM-protected on ${source} and cannot be streamed directly.`,
    };
  }

  // 3) Unsupported URL or no playable streams
  if (
    lower.includes("unsupported url") ||
    lower.includes("no video formats found") ||
    lower.includes("no audio formats found") ||
    lower.includes("requested format is not available")
  ) {
    const label = context.targetUrl || songId || source;
    return {
      platform,
      songId,
      code: "unsupported_url",
      message: `Unsupported URL or no playable audio stream found: ${label}`,
    };
  }

  // 4) Not found / private / removed / 404
  if (
    lower.includes("video unavailable") ||
    lower.includes("private video") ||
    lower.includes("this video is not available") ||
    lower.includes("has been removed") ||
    lower.includes("does not exist") ||
    lower.includes("http error 404") ||
    lower.includes("track not found") ||
    lower.includes("unable to extract")
  ) {
    return {
      platform,
      songId,
      code: "not_found",
      message: `Track or playlist not found on ${source}.`,
    };
  }

  // 5) Transport / timeout failure when a proxy is configured
  if (
    hasProxy &&
    (lower.includes("connection refused") ||
      lower.includes("timed out") ||
      lower.includes("connection reset") ||
      lower.includes("network is unreachable") ||
      lower.includes("unable to download webpage") ||
      errObj.killed === true)
  ) {
    return proxyFailure();
  }

  // 6) Network unreachable / blocked / timeout (without proxy)
  if (
    errObj.killed === true ||
    errObj.signal === "SIGTERM" ||
    errCode === "ETIMEDOUT" ||
    errCode === "ECONNREFUSED" ||
    errCode === "ECONNRESET" ||
    errCode === "ENOTFOUND" ||
    errCode === "EAI_AGAIN" ||
    lower.includes("timed out") ||
    lower.includes("network is unreachable") ||
    lower.includes("connection refused") ||
    lower.includes("connection reset") ||
    lower.includes("failed to resolve") ||
    lower.includes("name or service not known") ||
    lower.includes("temporary failure in name resolution") ||
    lower.includes("unable to download webpage") ||
    lower.includes("ssl:") ||
    lower.includes("http error 403") ||
    lower.includes("http error 429")
  ) {
    return {
      platform,
      songId,
      code: "network_blocked",
      message: `Could not reach ${source}. If it is blocked on your network, configure an HTTP or SOCKS5 proxy in Settings.`,
    };
  }

  const summaryLine = redactCredentials(
    stderr.trim().split(/\r?\n/).filter(Boolean).pop() ?? sanitizedMessage.trim() ?? message,
  ).slice(0, 180);
  return {
    platform,
    songId,
    code: "unknown",
    message: summaryLine ? `${source} extraction failed: ${summaryLine}` : `${source} extraction failed.`,
  };
}

export class YtDlpRunner {
  private readonly binDir: string;
  private readonly platform: NodeJS.Platform;
  private readonly exec: YtDlpExecFn;
  private readonly existsSync: (targetPath: string) => boolean;
  private getProxyUrlFn?: () => string | null;
  private getProxyDisplayFn?: () => string | null;
  private cachedStatus: BinaryStatus | null = null;
  private pendingCheck: Promise<BinaryStatus> | null = null;

  constructor(options: YtDlpRunnerOptions = {}) {
    this.binDir = options.binDir ?? DEFAULT_BIN_DIR;
    this.platform = options.platform ?? process.platform;
    this.exec = options.exec ?? defaultExec;
    this.existsSync = options.existsSync ?? fsExistsSync;
    this.getProxyUrlFn = options.getProxyUrl;
    this.getProxyDisplayFn = options.getProxyDisplay;
    if (options.proxyRuntime) {
      this.attachProxyRuntime(options.proxyRuntime);
    }
  }

  attachProxyRuntime(proxyRuntime?: Pick<ProxyRuntime, "getYtDlpProxyArg" | "getProxyLabel">): void {
    if (!proxyRuntime) {
      this.getProxyUrlFn = undefined;
      this.getProxyDisplayFn = undefined;
      return;
    }
    this.getProxyUrlFn = () => proxyRuntime.getYtDlpProxyArg();
    this.getProxyDisplayFn = () => proxyRuntime.getProxyLabel();
  }

  setProxyProvider(
    getProxyUrl?: () => string | null,
    getProxyDisplay?: () => string | null,
  ): void {
    this.getProxyUrlFn = getProxyUrl;
    this.getProxyDisplayFn = getProxyDisplay;
  }

  resolveBinary(): string {
    const exe = this.platform === "win32" ? "yt-dlp.exe" : "yt-dlp";
    const primary = join(this.binDir, exe);
    if (this.existsSync(primary)) return primary;
    if (this.platform === "win32") {
      const alt = join(this.binDir, "yt-dlp");
      if (this.existsSync(alt)) return alt;
    }
    return exe;
  }

  /**
   * Detect yt-dlp availability and version. Positive results are cached;
   * missing-binary results are NEVER cached so installing yt-dlp while running
   * takes effect immediately without restarting the bot.
   */
  async getStatus(): Promise<BinaryStatus> {
    if (this.cachedStatus?.available) return this.cachedStatus;
    if (this.pendingCheck) return this.pendingCheck;
    this.pendingCheck = (async (): Promise<BinaryStatus> => {
      const binary = this.resolveBinary();
      try {
        const { stdout } = await this.exec(binary, ["--version"], {
          timeout: 5_000,
          env: { ...process.env },
          maxBuffer: 16 * 1024,
          windowsHide: true,
        });
        const version = stdout.trim().split(/\r?\n/)[0]?.trim() || undefined;
        const status: BinaryStatus = {
          available: true,
          path: binary,
          ...(version ? { version } : {}),
        };
        this.cachedStatus = status;
        return status;
      } catch {
        return {
          available: false,
          hint: YTDLP_MISSING_HINT,
        };
      } finally {
        this.pendingCheck = null;
      }
    })();
    return this.pendingCheck;
  }

  resetCache(): void {
    this.cachedStatus = null;
    this.pendingCheck = null;
  }

  async run(args: string[], options: YtDlpRunOptions = {}): Promise<string> {
    const binary = this.resolveBinary();
    const proxyUrl = this.getProxyUrlFn?.() ?? null;
    const proxyDisplay = this.getProxyDisplayFn?.() ?? null;
    const finalArgs = proxyUrl ? ["--proxy", proxyUrl, ...args] : [...args];
    const env = stripProxyEnv(process.env);
    const timeoutMs = options.timeoutMs ?? 30_000;

    try {
      const { stdout } = await this.exec(binary, finalArgs, {
        timeout: timeoutMs,
        env,
        maxBuffer: 10 * 1024 * 1024,
        windowsHide: true,
      });
      return stdout;
    } catch (err) {
      if (err instanceof SongUrlUnavailable) throw err;
      throw new SongUrlUnavailable(
        classifyYtDlpError(err, {
          platform: options.platform,
          source: options.source,
          songId: options.songId,
          targetUrl: options.targetUrl,
          proxyUrl,
          proxyDisplay,
        }),
      );
    }
  }
}
