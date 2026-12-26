import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";

const MAX_LINE_CHARS = 2048;
const MAX_TAIL_CHARS = 4096;

export type FfmpegFailureKind = "proxy_error" | "network_blocked" | null;

export interface FfmpegDiagnosticsOptions {
  usingProxy?: boolean;
}

export interface FfmpegDiagnostics {
  getTail(): string;
  getFailureKind(): FfmpegFailureKind;
  getSummary(): string | null;
}

const EXPLICIT_PROXY_PATTERN =
  /(?:httpproxy|proxy\s+authentication|http\s+error\s+407|proxy\s+connect|failed\s+to\s+connect\s+to\s+proxy|unable\s+to\s+tunnel\s+through\s+proxy)/i;

const PROXY_ACTIVE_FAILURE_PATTERN =
  /(?:connection\s+refused|connection\s+timed\s+out|connection\s+reset|failed\s+to\s+resolve\s+hostname|http\s+error\s+502|502\s+bad\s+gateway|http\s+error\s+407|http\s+error\s+503|network\s+is\s+unreachable|host\s+is\s+unreachable|broken\s+pipe|end\s+of\s+file|input\/output\s+error|cannot\s+assign\s+requested\s+address)/i;

const NETWORK_BLOCKED_PATTERN =
  /(?:connection\s+timed\s+out|connection\s+refused|connection\s+reset|failed\s+to\s+resolve\s+hostname|network\s+is\s+unreachable|host\s+is\s+unreachable|tls\s+fatal\s+alert|ssl\s+error|server\s+returned\s+403|http\s+error\s+403)/i;

/**
 * Drain independently of the PCM pipe: unread stderr can block FFmpeg even
 * when stdout is being consumed. Classifies proxy/network failures from raw
 * lines before redaction so getTail() still omits URLs and credentials.
 */
export function collectFfmpegDiagnostics(
  stderr: Readable | null,
  options: FfmpegDiagnosticsOptions = {},
): FfmpegDiagnostics {
  const usingProxy = options.usingProxy === true;
  let tail = "";
  let pending = "";
  let discardLine = false;
  let suppressHeaderContinuation = false;
  let previousCR = false;
  let failureKind: FfmpegFailureKind = null;
  let summary: string | null = null;
  const decoder = new StringDecoder("utf8");

  const classifyRawLine = (line: string): void => {
    if (EXPLICIT_PROXY_PATTERN.test(line)) {
      failureKind = "proxy_error";
      summary = "FFmpeg failed to connect through the configured proxy.";
      return;
    }
    if (usingProxy && PROXY_ACTIVE_FAILURE_PATTERN.test(line)) {
      failureKind = "proxy_error";
      summary = "FFmpeg failed to fetch audio through the configured proxy.";
      return;
    }
    if (!usingProxy && failureKind === null && NETWORK_BLOCKED_PATTERN.test(line)) {
      failureKind = "network_blocked";
      summary = "FFmpeg could not reach the remote audio server.";
    }
  };

  const append = (text: string): void => {
    if (text) previousCR = false;
    if (discardLine) return;
    if (pending.length + text.length > MAX_LINE_CHARS) {
      pending = "";
      discardLine = true;
      return;
    }
    pending += text;
  };

  const finishLine = (): void => {
    if (discardLine) {
      tail = (tail + "[oversized diagnostic line omitted]\n").slice(-MAX_TAIL_CHARS);
      suppressHeaderContinuation = true;
    } else if (pending) {
      const line = pending
        .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
        .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
      classifyRawLine(line);
      const authHeader = /\b(?:cookie|set-cookie|authorization|proxy-authorization)\s*[:=]/i.test(line);
      if (authHeader || (suppressHeaderContinuation && /^\s/.test(line))) {
        tail = (tail + "[authentication header omitted]\n").slice(-MAX_TAIL_CHARS);
        suppressHeaderContinuation = true;
      } else {
        suppressHeaderContinuation = false;
        const sanitized = line
          .replace(/\b[a-z][a-z\d+.-]*:\/\/[\s\S]*/i, "[URL omitted]")
          .replace(/\?[\s\S]*/, "?[query omitted]")
          .replace(/\bBearer\s+[\s\S]*/i, "Bearer [omitted]");
        tail = (tail + sanitized + "\n").slice(-MAX_TAIL_CHARS);
      }
    } else {
      suppressHeaderContinuation = false;
    }
    pending = "";
    discardLine = false;
  };

  const consume = (text: string): void => {
    const separators = /[\r\n]/g;
    let start = 0;
    for (let match = separators.exec(text); match; match = separators.exec(text)) {
      append(text.slice(start, match.index));
      if (match[0] === "\n" && previousCR) {
        previousCR = false;
      } else {
        finishLine();
        previousCR = match[0] === "\r";
      }
      start = match.index + 1;
    }
    append(text.slice(start));
  };

  stderr?.on("data", (chunk: Buffer) => consume(decoder.write(chunk)));
  stderr?.on("end", () => {
    consume(decoder.end());
    finishLine();
  });
  stderr?.resume();

  return {
    getTail: () => tail.trimEnd(),
    getFailureKind: () => failureKind,
    getSummary: () => summary,
  };
}
