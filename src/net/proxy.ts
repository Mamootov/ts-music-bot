import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import type { AddressInfo } from "node:net";
import type { ProxyConfig } from "../data/config.js";
import type { Logger } from "../logger.js";

export interface MaskedProxyConfig {
  enabled: boolean;
  protocol: "http" | "socks5";
  host: string;
  port: number;
  username: string;
  hasPassword: boolean;
}

export interface ProxyValidationResult {
  ok: boolean;
  error?: string;
  value?: ProxyConfig;
}

export interface ProxyTestResult {
  ok: boolean;
  latencyMs?: number;
  error?: string;
}

export interface ProxyRuntimeOptions {
  logger?: Logger;
  testUrl?: string;
  testTimeoutMs?: number;
}

export interface ProxyFetchInit extends RequestInit {
  timeoutMs?: number;
  maxRedirects?: number;
  /** Resolve immediately upon receiving response headers and destroy the underlying body stream. */
  headersOnly?: boolean;
  /** Cap buffered response body bytes and destroy the stream once the cap is reached. */
  maxResponseBytes?: number;
}

const DEFAULT_TEST_URL = "https://www.youtube.com/generate_204";
const DEFAULT_TEST_TIMEOUT_MS = 8_000;
const DEFAULT_TUNNEL_TIMEOUT_MS = 10_000;
const DEFAULT_FETCH_TIMEOUT_MS = 15_000;
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

/** Scrub embedded credentials (`scheme://user:pass@host`) from log/error text. */
export function redactProxySecrets(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)([^@\s/]+)@/gi, "$1***@");
}

export function formatProxyLabel(config: Partial<ProxyConfig> | null | undefined): string {
  if (!config) return "";
  const protocol = config.protocol === "socks5" ? "socks5" : "http";
  const host = typeof config.host === "string" ? config.host.trim() : "";
  const port = typeof config.port === "number" && Number.isInteger(config.port) ? config.port : 0;
  if (!host || port < 1 || port > 65535) return "";
  const formattedHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `${protocol}://${formattedHost}:${port}`;
}

export function formatProxyErrorMessage(config: Partial<ProxyConfig> | null | undefined): string {
  const label = formatProxyLabel(config);
  return label
    ? `Proxy connection failed (${label}). Check that your proxy is running and reachable.`
    : "Proxy connection failed. Check that your proxy is running and reachable.";
}

export class ProxyConnectionError extends Error {
  readonly code = "proxy_error" as const;
  readonly proxyLabel: string;
  readonly detail?: string;

  constructor(config: Partial<ProxyConfig> | null | undefined, detail?: string) {
    super(formatProxyErrorMessage(config));
    this.name = "ProxyConnectionError";
    this.proxyLabel = formatProxyLabel(config);
    this.detail = detail ? redactProxySecrets(detail) : undefined;
  }
}

export function maskProxyConfig(config: Partial<ProxyConfig> | null | undefined): MaskedProxyConfig {
  return {
    enabled: config?.enabled === true,
    protocol: config?.protocol === "socks5" ? "socks5" : "http",
    host: typeof config?.host === "string" ? config.host : "",
    port:
      typeof config?.port === "number" && Number.isInteger(config.port) && config.port >= 1 && config.port <= 65535
        ? config.port
        : 7890,
    username: typeof config?.username === "string" ? config.username : "",
    hasPassword: typeof config?.password === "string" && config.password.length > 0,
  };
}

export function validateProxyConfig(
  input: Partial<ProxyConfig> | null | undefined,
  fallback?: Partial<ProxyConfig>,
): ProxyValidationResult {
  const raw = input ?? {};
  const enabled =
    raw.enabled !== undefined
      ? typeof raw.enabled === "boolean"
        ? raw.enabled
        : null
      : fallback?.enabled === true;
  if (enabled === null) {
    return { ok: false, error: "proxy.enabled must be a boolean" };
  }

  const protocolRaw = raw.protocol !== undefined ? raw.protocol : fallback?.protocol ?? "http";
  if (protocolRaw !== "http" && protocolRaw !== "socks5") {
    return { ok: false, error: 'proxy.protocol must be "http" or "socks5"' };
  }

  const hostRaw = raw.host !== undefined ? raw.host : fallback?.host ?? "";
  if (typeof hostRaw !== "string") {
    return { ok: false, error: "proxy.host must be a string" };
  }
  const host = hostRaw.trim();
  if (/[\s/\\]/.test(host) || host.includes("://")) {
    return { ok: false, error: "proxy.host must be a valid hostname or IP address without a scheme" };
  }

  const portRaw = raw.port !== undefined ? raw.port : fallback?.port ?? 7890;
  if (typeof portRaw !== "number" || !Number.isInteger(portRaw) || portRaw < 1 || portRaw > 65535) {
    return { ok: false, error: "proxy.port must be an integer between 1 and 65535" };
  }

  if (enabled && !host) {
    return { ok: false, error: "proxy.host is required when proxy is enabled" };
  }

  const usernameRaw = raw.username !== undefined ? raw.username : fallback?.username ?? "";
  if (typeof usernameRaw !== "string") {
    return { ok: false, error: "proxy.username must be a string" };
  }
  const username = usernameRaw.trim();

  const passwordRaw = raw.password !== undefined ? raw.password : fallback?.password ?? "";
  if (typeof passwordRaw !== "string") {
    return { ok: false, error: "proxy.password must be a string" };
  }

  return {
    ok: true,
    value: {
      enabled,
      protocol: protocolRaw,
      host,
      port: portRaw,
      username,
      password: passwordRaw,
    },
  };
}

export function isLocalOrLoopbackTarget(urlOrHost: string): boolean {
  const trimmed = urlOrHost.trim();
  if (!trimmed) return true;

  let hostname: string;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return true;
      }
      hostname = parsed.hostname;
    } catch {
      return true;
    }
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    // Non-HTTP scheme such as file:, data:, javascript:
    return true;
  } else {
    hostname = trimmed;
  }

  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (normalized === "localhost" || normalized === "::1" || normalized === "0.0.0.0") {
    return true;
  }
  return /^127(?:\.\d{1,3}){3}$/.test(normalized);
}

function buildCredentialedProxyUrl(scheme: "http" | "socks5h", config: ProxyConfig): string {
  const host = config.host.includes(":") && !config.host.startsWith("[") ? `[${config.host}]` : config.host;
  if (config.username || config.password) {
    const user = encodeURIComponent(config.username);
    const pass = encodeURIComponent(config.password);
    const auth = config.password ? `${user}:${pass}` : user;
    return `${scheme}://${auth}@${host}:${config.port}`;
  }
  return `${scheme}://${host}:${config.port}`;
}

function buildBasicProxyAuthHeader(config: ProxyConfig): string | undefined {
  if (!config.username && !config.password) return undefined;
  return `Basic ${Buffer.from(`${config.username}:${config.password}`).toString("base64")}`;
}

function parseAuthority(authority: string, defaultPort: number): { host: string; port: number } | null {
  const trimmed = authority.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    if (end < 0) return null;
    const host = trimmed.slice(1, end);
    const rest = trimmed.slice(end + 1);
    const port = rest.startsWith(":") ? Number(rest.slice(1)) : defaultPort;
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { host, port };
  }
  const colon = trimmed.lastIndexOf(":");
  if (colon === -1) return { host: trimmed, port: defaultPort };
  const host = trimmed.slice(0, colon);
  const port = Number(trimmed.slice(colon + 1));
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

/**
 * Establish a TCP tunnel through an RFC 1928 / RFC 1929 SOCKS5 proxy using
 * domain ATYP 0x03 so DNS resolution always happens remotely on the proxy.
 */
async function openSocks5Tunnel(
  proxy: ProxyConfig,
  targetHost: string,
  targetPort: number,
  timeoutMs = DEFAULT_TUNNEL_TIMEOUT_MS,
): Promise<{ socket: net.Socket; leftover: Buffer }> {
  const hostBuf = Buffer.from(targetHost.replace(/^\[|\]$/g, ""), "utf8");
  if (hostBuf.length === 0 || hostBuf.length > 255) {
    throw new ProxyConnectionError(proxy, "Invalid target hostname length for SOCKS5");
  }
  const hasAuth = proxy.username.length > 0 || proxy.password.length > 0;
  const userBuf = Buffer.from(proxy.username, "utf8");
  const passBuf = Buffer.from(proxy.password, "utf8");
  if (hasAuth && (userBuf.length > 255 || passBuf.length > 255)) {
    throw new ProxyConnectionError(proxy, "SOCKS5 username/password exceeds 255 bytes");
  }

  return new Promise<{ socket: net.Socket; leftover: Buffer }>((resolve, reject) => {
    let settled = false;
    let stage: "greeting" | "auth" | "reply" = "greeting";
    let buf: Buffer = Buffer.alloc(0);

    const socket = net.createConnection({ host: proxy.host, port: proxy.port });

    const cleanupListeners = () => {
      socket.removeListener("data", onData);
      socket.removeListener("error", onError);
      socket.removeListener("close", onClose);
      socket.removeListener("connect", onConnect);
      socket.removeListener("timeout", onTimeout);
      socket.setTimeout(0);
    };

    const fail = (detail: string) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      socket.destroy();
      reject(new ProxyConnectionError(proxy, detail));
    };

    const sendConnect = () => {
      stage = "reply";
      const req = Buffer.alloc(4 + 1 + hostBuf.length + 2);
      req[0] = 0x05; // VER
      req[1] = 0x01; // CMD: CONNECT
      req[2] = 0x00; // RSV
      req[3] = 0x03; // ATYP: DOMAINNAME (remote DNS)
      req[4] = hostBuf.length;
      hostBuf.copy(req, 5);
      req.writeUInt16BE(targetPort, 5 + hostBuf.length);
      socket.write(req);
    };

    const onConnect = () => {
      if (hasAuth) {
        socket.write(Buffer.from([0x05, 0x02, 0x00, 0x02]));
      } else {
        socket.write(Buffer.from([0x05, 0x01, 0x00]));
      }
    };

    const onTimeout = () => fail("SOCKS5 proxy handshake timed out");
    const onError = (err: Error) => fail(err.message);
    const onClose = () => fail("SOCKS5 proxy closed connection during handshake");

    const onData = (chunk: Buffer) => {
      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);

      if (stage === "greeting") {
        if (buf.length < 2) return;
        const ver = buf[0];
        const method = buf[1];
        buf = buf.subarray(2);
        if (ver !== 0x05) {
          fail(`Unexpected SOCKS version ${ver}`);
          return;
        }
        if (method === 0x00) {
          sendConnect();
        } else if (method === 0x02) {
          if (!hasAuth) {
            fail("SOCKS5 proxy requires authentication");
            return;
          }
          stage = "auth";
          const authReq = Buffer.alloc(3 + userBuf.length + passBuf.length);
          authReq[0] = 0x01; // RFC 1929 subnegotiation version
          authReq[1] = userBuf.length;
          userBuf.copy(authReq, 2);
          authReq[2 + userBuf.length] = passBuf.length;
          passBuf.copy(authReq, 3 + userBuf.length);
          socket.write(authReq);
        } else {
          fail("SOCKS5 proxy rejected authentication methods");
          return;
        }
      }

      if (stage === "auth") {
        if (buf.length < 2) return;
        const status = buf[1];
        buf = buf.subarray(2);
        if (status !== 0x00) {
          fail("SOCKS5 proxy authentication failed");
          return;
        }
        sendConnect();
      }

      if (stage === "reply") {
        if (buf.length < 4) return;
        const ver = buf[0];
        const rep = buf[1];
        const atyp = buf[3];
        if (ver !== 0x05) {
          fail(`Invalid SOCKS5 reply version ${ver}`);
          return;
        }
        if (rep !== 0x00) {
          fail(`SOCKS5 connect rejected with reply code 0x${rep.toString(16)}`);
          return;
        }
        let needed: number;
        if (atyp === 0x01) {
          needed = 4 + 4 + 2;
        } else if (atyp === 0x03) {
          if (buf.length < 5) return;
          needed = 4 + 1 + buf[4] + 2;
        } else if (atyp === 0x04) {
          needed = 4 + 16 + 2;
        } else {
          fail(`Unsupported SOCKS5 bound address type ${atyp}`);
          return;
        }
        if (buf.length < needed) return;

        const leftover = buf.subarray(needed);
        settled = true;
        cleanupListeners();
        resolve({ socket, leftover });
      }
    };

    socket.setTimeout(timeoutMs);
    socket.on("timeout", onTimeout);
    socket.on("error", onError);
    socket.on("close", onClose);
    socket.on("connect", onConnect);
    socket.on("data", onData);
  });
}

function normalizeHeadersToRecord(headers?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  const h = new Headers(headers);
  h.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

function nodeHeadersToWebHeaders(raw: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else {
      headers.set(key, value);
    }
  }
  return headers;
}

/**
 * Open an HTTP CONNECT tunnel to an HTTP proxy (either direct HTTP proxy or our
 * loopback HTTP-to-SOCKS5 bridge) and return the upgraded raw TCP socket.
 */
async function openHttpConnectTunnel(
  proxyHost: string,
  proxyPort: number,
  targetHost: string,
  targetPort: number,
  proxyConfig: ProxyConfig,
  proxyAuthHeader?: string,
  timeoutMs = DEFAULT_TUNNEL_TIMEOUT_MS,
): Promise<{ socket: net.Socket; leftover: Buffer }> {
  const formattedTarget =
    targetHost.includes(":") && !targetHost.startsWith("[") ? `[${targetHost}]:${targetPort}` : `${targetHost}:${targetPort}`;

  return new Promise<{ socket: net.Socket; leftover: Buffer }>((resolve, reject) => {
    let settled = false;
    const req = http.request({
      host: proxyHost,
      port: proxyPort,
      method: "CONNECT",
      path: formattedTarget,
      headers: {
        Host: formattedTarget,
        ...(proxyAuthHeader ? { "Proxy-Authorization": proxyAuthHeader } : {}),
      },
      timeout: timeoutMs,
    });

    const fail = (detail: string) => {
      if (settled) return;
      settled = true;
      req.destroy();
      reject(new ProxyConnectionError(proxyConfig, detail));
    };

    req.once("timeout", () => fail("Proxy CONNECT tunnel timed out"));
    req.once("error", (err) => fail(err.message));
    req.once("connect", (res, socket, head) => {
      if (settled) {
        socket.destroy();
        return;
      }
      if (res.statusCode !== 200) {
        socket.destroy();
        fail(`Proxy CONNECT failed with HTTP ${res.statusCode ?? 0}`);
        return;
      }
      settled = true;
      resolve({ socket, leftover: head });
    });
    req.end();
  });
}

export class ProxyRuntime {
  private config: ProxyConfig;
  private readonly logger?: Logger;
  private readonly defaultTestUrl: string;
  private readonly defaultTestTimeoutMs: number;

  private bridgeServer: http.Server | null = null;
  private bridgePort: number | null = null;
  private bridgeStartPromise: Promise<string> | null = null;
  private bridgeGeneration = 0;
  private readonly activeSockets = new Set<net.Socket>();

  constructor(initialConfig: ProxyConfig, options: ProxyRuntimeOptions = {}) {
    this.config = { ...initialConfig };
    this.logger = options.logger;
    this.defaultTestUrl = options.testUrl ?? DEFAULT_TEST_URL;
    this.defaultTestTimeoutMs = options.testTimeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;
  }

  getConfig(): ProxyConfig {
    return { ...this.config };
  }

  isEnabled(): boolean {
    return (
      this.config.enabled === true &&
      this.config.host.trim().length > 0 &&
      Number.isInteger(this.config.port) &&
      this.config.port >= 1 &&
      this.config.port <= 65535
    );
  }

  getProxyLabel(): string | null {
    return this.isEnabled() ? formatProxyLabel(this.config) : null;
  }

  /**
   * Returns the `--proxy` argument for `yt-dlp`:
   * - `http://[user:pass@]host:port` for HTTP proxies
   * - `socks5h://[user:pass@]host:port` for SOCKS5 proxies (remote DNS)
   * - `null` when proxy is disabled
   */
  getYtDlpProxyArg(): string | null {
    if (!this.isEnabled()) return null;
    if (this.config.protocol === "socks5") {
      return buildCredentialedProxyUrl("socks5h", this.config);
    }
    return buildCredentialedProxyUrl("http", this.config);
  }

  /**
   * Synchronous accessor returning the currently usable FFmpeg `-http_proxy` URL
   * without launching a bridge (useful during `seek()`).
   */
  getActiveFfmpegHttpProxyUrlSync(): string | null {
    if (!this.isEnabled()) return null;
    if (this.config.protocol === "http") {
      return buildCredentialedProxyUrl("http", this.config);
    }
    if (this.bridgeServer && this.bridgePort) {
      return `http://127.0.0.1:${this.bridgePort}`;
    }
    return null;
  }

  /**
   * Returns the `-http_proxy` URL for FFmpeg:
   * - `http://[user:pass@]host:port` when `protocol === "http"`
   * - `http://127.0.0.1:<ephemeralPort>` (loopback HTTP-to-SOCKS5 bridge) when `protocol === "socks5"`
   * - `null` when proxy is disabled
   */
  async getFfmpegHttpProxyUrl(): Promise<string | null> {
    if (!this.isEnabled()) return null;
    if (this.config.protocol === "http") {
      return buildCredentialedProxyUrl("http", this.config);
    }
    return this.ensureSocks5Bridge();
  }

  private trackSocket(socket: net.Socket): void {
    this.activeSockets.add(socket);
    socket.once("close", () => {
      this.activeSockets.delete(socket);
    });
  }

  private async ensureSocks5Bridge(): Promise<string> {
    if (this.bridgeServer && this.bridgePort) {
      return `http://127.0.0.1:${this.bridgePort}`;
    }
    if (this.bridgeStartPromise) {
      return this.bridgeStartPromise;
    }

    const proxySnapshot = { ...this.config };
    const generation = this.bridgeGeneration;
    this.bridgeStartPromise = new Promise<string>((resolve, reject) => {
      const server = http.createServer((req, res) => {
        const rawUrl = req.url ?? "";
        let target: URL;
        try {
          target = new URL(rawUrl);
          if (target.protocol !== "http:") {
            res.writeHead(400, { "Content-Type": "text/plain", Connection: "close" });
            res.end("Only HTTP proxy requests are supported on plain forward path");
            return;
          }
        } catch {
          res.writeHead(400, { "Content-Type": "text/plain", Connection: "close" });
          res.end("Invalid proxy request URL");
          return;
        }

        const targetPort = target.port ? Number(target.port) : 80;
        const headers: Record<string, string | string[] | undefined> = { ...req.headers };
        delete headers["proxy-connection"];
        delete headers["proxy-authorization"];
        headers.host = target.host;
        headers.connection = "close";

        void openSocks5Tunnel(proxySnapshot, target.hostname, targetPort)
          .then(({ socket: upstream, leftover }) => {
            this.trackSocket(upstream);
            if (req.destroyed || res.destroyed || res.writableEnded) {
              upstream.destroy();
              return;
            }
            if (leftover.length > 0) {
              upstream.unshift(leftover);
            }
            const proxyReq = http.request(
              {
                host: target.hostname,
                port: targetPort,
                method: req.method,
                path: `${target.pathname}${target.search}`,
                headers,
                createConnection: () => upstream,
              },
              (proxyRes) => {
                if (res.destroyed || res.writableEnded) {
                  proxyRes.destroy();
                  upstream.destroy();
                  return;
                }
                res.writeHead(proxyRes.statusCode ?? 502, proxyRes.statusMessage, proxyRes.headers);
                proxyRes.pipe(res);
              },
            );
            const abortUpstream = () => {
              if (!proxyReq.destroyed) proxyReq.destroy();
              if (!upstream.destroyed) upstream.destroy();
            };
            proxyReq.on("error", () => {
              if (!res.headersSent) {
                res.writeHead(502, { "Content-Type": "text/plain", Connection: "close" });
                res.end("Proxy connection failed");
              } else {
                res.destroy();
              }
            });
            req.on("aborted", abortUpstream);
            res.on("close", () => {
              if (!res.writableEnded) abortUpstream();
            });
            req.pipe(proxyReq);
          })
          .catch(() => {
            if (!res.headersSent) {
              res.writeHead(502, { "Content-Type": "text/plain", Connection: "close" });
              res.end("Proxy connection failed");
            } else {
              res.destroy();
            }
          });
      });

      server.on("connection", (sock) => {
        this.trackSocket(sock);
      });

      server.on("connect", (req, clientSocket, head) => {
        const netClient = clientSocket as net.Socket;
        this.trackSocket(netClient);
        const parsed = parseAuthority(req.url ?? "", 443);
        if (!parsed) {
          netClient.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
          netClient.destroy();
          return;
        }

        void openSocks5Tunnel(proxySnapshot, parsed.host, parsed.port)
          .then(({ socket: upstream, leftover }) => {
            this.trackSocket(upstream);
            if (netClient.destroyed) {
              upstream.destroy();
              return;
            }
            netClient.write("HTTP/1.1 200 Connection Established\r\n\r\n");
            if (leftover.length > 0) netClient.write(leftover);
            if (head.length > 0) upstream.write(head);

            netClient.pipe(upstream);
            upstream.pipe(netClient);

            const teardown = () => {
              if (!netClient.destroyed) netClient.destroy();
              if (!upstream.destroyed) upstream.destroy();
            };
            netClient.on("error", teardown);
            upstream.on("error", teardown);
            netClient.on("close", () => {
              if (!upstream.destroyed) upstream.destroy();
            });
            upstream.on("close", () => {
              if (!netClient.destroyed) netClient.destroy();
            });
          })
          .catch(() => {
            if (!netClient.destroyed) {
              netClient.write(
                "HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nProxy connection failed\r\n",
              );
              netClient.destroy();
            }
          });
      });

      server.once("error", (err) => {
        if (this.bridgeGeneration === generation) {
          this.bridgeStartPromise = null;
        }
        reject(err);
      });

      server.listen(0, "127.0.0.1", () => {
        if (this.bridgeGeneration !== generation) {
          // reconfigure() or stop() ran while listen() was in flight — close immediately
          // so no zombie bridge server stays bound to stale proxy config.
          try {
            server.closeAllConnections?.();
            server.close();
          } catch {
            // ignore cleanup errors
          }
          reject(new Error("SOCKS5 bridge startup cancelled by reconfiguration or stop"));
          return;
        }
        const addr = server.address() as AddressInfo;
        this.bridgeServer = server;
        this.bridgePort = addr.port;
        this.bridgeStartPromise = null;
        this.logger?.debug({ bridgePort: addr.port, proxy: formatProxyLabel(proxySnapshot) }, "SOCKS5 loopback bridge started");
        resolve(`http://127.0.0.1:${addr.port}`);
      });
    });

    return this.bridgeStartPromise;
  }

  /**
   * Perform an HTTP(S) fetch routed through the active proxy for remote targets,
   * or directly when the proxy is disabled or the target is loopback/local.
   * Never silently falls back to a direct connection if the proxy fails.
   */
  async fetchWithProxy(url: string, init: ProxyFetchInit = {}): Promise<Response> {
    const maxRedirects = init.maxRedirects ?? 5;
    const timeoutMs = init.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
    let currentUrl = url;
    let currentMethod = (init.method ?? "GET").toUpperCase();
    let currentBody = init.body;

    for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount++) {
      if (!this.isEnabled() || isLocalOrLoopbackTarget(currentUrl)) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new Error("Request timed out")), timeoutMs);
        const onExternalAbort = () => controller.abort(init.signal?.reason);
        if (init.signal) {
          if (init.signal.aborted) controller.abort(init.signal.reason);
          else init.signal.addEventListener("abort", onExternalAbort, { once: true });
        }
        try {
          const {
            timeoutMs: _timeoutMs,
            maxRedirects: _maxRedirects,
            headersOnly,
            maxResponseBytes,
            ...nativeInit
          } = init;
          const res = await fetch(currentUrl, {
            ...nativeInit,
            method: currentMethod,
            body: currentBody,
            signal: controller.signal,
          });
          if (headersOnly) {
            void res.body?.cancel().catch(() => {});
            return new Response(null, {
              status: res.status,
              statusText: res.statusText,
              headers: res.headers,
            });
          }
          if (typeof maxResponseBytes === "number" && maxResponseBytes >= 0 && res.body) {
            const reader = res.body.getReader();
            const chunks: Uint8Array[] = [];
            let total = 0;
            try {
              while (total < maxResponseBytes) {
                const { done, value } = await reader.read();
                if (done || !value) break;
                const remaining = maxResponseBytes - total;
                if (value.byteLength >= remaining) {
                  chunks.push(value.subarray(0, remaining));
                  total = maxResponseBytes;
                  break;
                }
                chunks.push(value);
                total += value.byteLength;
              }
            } finally {
              void reader.cancel().catch(() => {});
            }
            const payload = NULL_BODY_STATUSES.has(res.status) || currentMethod === "HEAD"
              ? null
              : Buffer.concat(chunks);
            return new Response(payload, {
              status: res.status,
              statusText: res.statusText,
              headers: res.headers,
            });
          }
          return res;
        } finally {
          clearTimeout(timer);
          init.signal?.removeEventListener("abort", onExternalAbort);
        }
      }

      const response = await this.sendSingleProxiedRequest(
        currentUrl,
        {
          method: currentMethod,
          headers: normalizeHeadersToRecord(init.headers),
          body: currentBody,
          signal: init.signal ?? undefined,
          headersOnly: init.headersOnly,
          maxResponseBytes: init.maxResponseBytes,
        },
        timeoutMs,
      );

      if (
        init.redirect !== "manual" &&
        [301, 302, 303, 307, 308].includes(response.status)
      ) {
        const location = response.headers.get("location");
        if (location) {
          currentUrl = new URL(location, currentUrl).href;
          if (response.status === 303 || ((response.status === 301 || response.status === 302) && currentMethod === "POST")) {
            currentMethod = "GET";
            currentBody = undefined;
          }
          continue;
        }
      }

      return response;
    }

    throw new Error("Too many redirects");
  }

  private async sendSingleProxiedRequest(
    targetUrlStr: string,
    opts: {
      method: string;
      headers: Record<string, string>;
      body?: BodyInit | null;
      signal?: AbortSignal;
      headersOnly?: boolean;
      maxResponseBytes?: number;
    },
    timeoutMs: number,
  ): Promise<Response> {
    const target = new URL(targetUrlStr);
    const proxySnapshot = { ...this.config };
    let proxyHost: string;
    let proxyPort: number;
    let proxyAuthHeader: string | undefined;

    if (proxySnapshot.protocol === "socks5") {
      const bridgeUrl = new URL(await this.ensureSocks5Bridge());
      proxyHost = bridgeUrl.hostname;
      proxyPort = Number(bridgeUrl.port);
    } else {
      proxyHost = proxySnapshot.host;
      proxyPort = proxySnapshot.port;
      proxyAuthHeader = buildBasicProxyAuthHeader(proxySnapshot);
    }

    const bodyBuffer =
      opts.body === undefined || opts.body === null
        ? undefined
        : typeof opts.body === "string"
          ? Buffer.from(opts.body, "utf8")
          : opts.body instanceof Uint8Array
            ? Buffer.from(opts.body)
            : opts.body instanceof ArrayBuffer
              ? Buffer.from(opts.body)
              : Buffer.from(String(opts.body), "utf8");

    if (target.protocol === "http:") {
      return new Promise<Response>((resolve, reject) => {
        let settled = false;
        let onAbort: (() => void) | undefined;
        const finishResolve = (response: Response) => {
          if (settled) return;
          settled = true;
          if (onAbort) opts.signal?.removeEventListener("abort", onAbort);
          resolve(response);
        };
        const finishReject = (err: Error) => {
          if (settled) return;
          settled = true;
          if (onAbort) opts.signal?.removeEventListener("abort", onAbort);
          reject(err);
        };
        const headers: Record<string, string> = {
          ...opts.headers,
          Host: target.host,
          Connection: "close",
          ...(proxyAuthHeader ? { "Proxy-Authorization": proxyAuthHeader } : {}),
          ...(bodyBuffer !== undefined ? { "Content-Length": String(bodyBuffer.length) } : {}),
        };

        const req = http.request(
          {
            host: proxyHost,
            port: proxyPort,
            method: opts.method,
            path: target.href,
            headers,
            timeout: timeoutMs,
          },
          (res) => {
            res.on("error", (err) => {
              finishReject(new ProxyConnectionError(proxySnapshot, err.message));
            });
            const status = res.statusCode ?? 502;
            if (status === 407 || (status === 502 && proxySnapshot.protocol === "socks5")) {
              res.resume();
              finishReject(new ProxyConnectionError(proxySnapshot, `Proxy returned HTTP ${status}`));
              return;
            }
            const webHeaders = nodeHeadersToWebHeaders(res.headers);
            const maxBytes =
              typeof opts.maxResponseBytes === "number" && opts.maxResponseBytes >= 0
                ? opts.maxResponseBytes
                : undefined;
            if (
              opts.headersOnly ||
              opts.method === "HEAD" ||
              NULL_BODY_STATUSES.has(status) ||
              maxBytes === 0
            ) {
              const payload =
                opts.headersOnly || opts.method === "HEAD" || NULL_BODY_STATUSES.has(status)
                  ? null
                  : new Uint8Array(0);
              res.destroy();
              req.destroy();
              finishResolve(
                new Response(payload, {
                  status,
                  statusText: res.statusMessage,
                  headers: webHeaders,
                }),
              );
              return;
            }
            const chunks: Buffer[] = [];
            let receivedBytes = 0;
            res.on("data", (c: Buffer) => {
              if (settled) return;
              if (maxBytes !== undefined) {
                const remaining = maxBytes - receivedBytes;
                if (remaining <= 0) return;
                if (c.length >= remaining) {
                  chunks.push(c.subarray(0, remaining));
                  receivedBytes = maxBytes;
                  res.destroy();
                  req.destroy();
                  finishResolve(
                    new Response(Buffer.concat(chunks), {
                      status,
                      statusText: res.statusMessage,
                      headers: webHeaders,
                    }),
                  );
                  return;
                }
              }
              chunks.push(c);
              receivedBytes += c.length;
            });
            res.on("end", () => {
              finishResolve(
                new Response(Buffer.concat(chunks), {
                  status,
                  statusText: res.statusMessage,
                  headers: webHeaders,
                }),
              );
            });
          },
        );

        onAbort = () => {
          req.destroy();
          finishReject(new Error("Request aborted"));
        };
        if (opts.signal) {
          if (opts.signal.aborted) {
            onAbort();
            return;
          }
          opts.signal.addEventListener("abort", onAbort, { once: true });
        }

        req.once("timeout", () => {
          req.destroy();
          finishReject(new ProxyConnectionError(proxySnapshot, "Proxy request timed out"));
        });
        req.once("error", (err) => {
          finishReject(new ProxyConnectionError(proxySnapshot, err.message));
        });

        if (bodyBuffer !== undefined) req.write(bodyBuffer);
        req.end();
      });
    }

    if (target.protocol === "https:") {
      const targetPort = target.port ? Number(target.port) : 443;
      const { socket: rawSocket, leftover } = await openHttpConnectTunnel(
        proxyHost,
        proxyPort,
        target.hostname,
        targetPort,
        proxySnapshot,
        proxyAuthHeader,
        timeoutMs,
      );
      if (leftover.length > 0) rawSocket.unshift(leftover);

      const tlsSocket = tls.connect({
        socket: rawSocket,
        servername: target.hostname,
      });

      return new Promise<Response>((resolve, reject) => {
        let settled = false;
        let onAbort: (() => void) | undefined;
        const finishResolve = (response: Response) => {
          if (settled) return;
          settled = true;
          if (onAbort) opts.signal?.removeEventListener("abort", onAbort);
          resolve(response);
        };
        const finishReject = (err: Error) => {
          if (settled) return;
          settled = true;
          if (onAbort) opts.signal?.removeEventListener("abort", onAbort);
          reject(err);
        };
        tlsSocket.on("error", (err) => {
          finishReject(new ProxyConnectionError(proxySnapshot, err.message));
        });
        const headers: Record<string, string> = {
          ...opts.headers,
          Host: target.host,
          Connection: "close",
          ...(bodyBuffer !== undefined ? { "Content-Length": String(bodyBuffer.length) } : {}),
        };

        const req = https.request(
          {
            host: target.hostname,
            port: targetPort,
            method: opts.method,
            path: `${target.pathname}${target.search}`,
            headers,
            createConnection: () => tlsSocket,
            timeout: timeoutMs,
          },
          (res) => {
            res.on("error", (err) => {
              finishReject(err);
            });
            const status = res.statusCode ?? 502;
            const webHeaders = nodeHeadersToWebHeaders(res.headers);
            const maxBytes =
              typeof opts.maxResponseBytes === "number" && opts.maxResponseBytes >= 0
                ? opts.maxResponseBytes
                : undefined;
            if (
              opts.headersOnly ||
              opts.method === "HEAD" ||
              NULL_BODY_STATUSES.has(status) ||
              maxBytes === 0
            ) {
              const payload =
                opts.headersOnly || opts.method === "HEAD" || NULL_BODY_STATUSES.has(status)
                  ? null
                  : new Uint8Array(0);
              res.destroy();
              req.destroy();
              tlsSocket.destroy();
              finishResolve(
                new Response(payload, {
                  status,
                  statusText: res.statusMessage,
                  headers: webHeaders,
                }),
              );
              return;
            }
            const chunks: Buffer[] = [];
            let receivedBytes = 0;
            res.on("data", (c: Buffer) => {
              if (settled) return;
              if (maxBytes !== undefined) {
                const remaining = maxBytes - receivedBytes;
                if (remaining <= 0) return;
                if (c.length >= remaining) {
                  chunks.push(c.subarray(0, remaining));
                  receivedBytes = maxBytes;
                  res.destroy();
                  req.destroy();
                  tlsSocket.destroy();
                  finishResolve(
                    new Response(Buffer.concat(chunks), {
                      status,
                      statusText: res.statusMessage,
                      headers: webHeaders,
                    }),
                  );
                  return;
                }
              }
              chunks.push(c);
              receivedBytes += c.length;
            });
            res.on("end", () => {
              finishResolve(
                new Response(Buffer.concat(chunks), {
                  status,
                  statusText: res.statusMessage,
                  headers: webHeaders,
                }),
              );
            });
          },
        );

        onAbort = () => {
          req.destroy();
          tlsSocket.destroy();
          finishReject(new Error("Request aborted"));
        };
        if (opts.signal) {
          if (opts.signal.aborted) {
            onAbort();
            return;
          }
          opts.signal.addEventListener("abort", onAbort, { once: true });
        }

        req.once("timeout", () => {
          req.destroy();
          tlsSocket.destroy();
          finishReject(new ProxyConnectionError(proxySnapshot, "HTTPS request through proxy timed out"));
        });
        req.once("error", (err) => {
          tlsSocket.destroy();
          finishReject(new ProxyConnectionError(proxySnapshot, err.message));
        });

        if (bodyBuffer !== undefined) req.write(bodyBuffer);
        req.end();
      });
    }

    throw new Error(`Unsupported protocol: ${target.protocol}`);
  }

  /**
   * Test connectivity through the current or candidate proxy configuration
   * without mutating this runtime's saved configuration.
   */
  async testConnectivity(
    candidateConfig?: Partial<ProxyConfig>,
    options: { testUrl?: string; timeoutMs?: number } = {},
  ): Promise<ProxyTestResult> {
    const mergedValidation = validateProxyConfig(
      {
        ...(candidateConfig ?? this.config),
        enabled: true,
      },
      this.config,
    );
    if (!mergedValidation.ok || !mergedValidation.value) {
      return { ok: false, error: mergedValidation.error ?? "Invalid proxy configuration" };
    }

    const candidate = mergedValidation.value;
    const probeUrl = options.testUrl ?? this.defaultTestUrl;
    const timeoutMs = options.timeoutMs ?? this.defaultTestTimeoutMs;
    const temp = new ProxyRuntime(candidate);
    const startedAt = performance.now();

    try {
      const response = await temp.fetchWithProxy(probeUrl, {
        method: "GET",
        timeoutMs,
      });
      const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
      if (response.status >= 500) {
        return {
          ok: false,
          latencyMs,
          error: `${formatProxyErrorMessage(candidate)} (HTTP ${response.status})`,
        };
      }
      return { ok: true, latencyMs };
    } catch (err) {
      const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
      const msg =
        err instanceof ProxyConnectionError
          ? err.message
          : formatProxyErrorMessage(candidate);
      return { ok: false, latencyMs, error: msg };
    } finally {
      await temp.stop();
    }
  }

  /**
   * Atomically switch to a new proxy configuration without restarting the server,
   * tearing down any stale SOCKS5 loopback bridge cleanly.
   */
  async reconfigure(newConfig: ProxyConfig): Promise<void> {
    await this.stop();
    this.config = { ...newConfig };
  }

  /** Stop the loopback SOCKS5 bridge (if running) and destroy all tracked sockets. */
  async stop(): Promise<void> {
    this.bridgeGeneration++;
    this.bridgeStartPromise = null;
    for (const sock of this.activeSockets) {
      try {
        sock.destroy();
      } catch {
        // ignore socket cleanup errors
      }
    }
    this.activeSockets.clear();

    const server = this.bridgeServer;
    this.bridgeServer = null;
    this.bridgePort = null;
    if (!server) return;

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}
