import { describe, it, expect, afterEach } from "vitest";
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import {
  ProxyRuntime,
  validateProxyConfig,
  maskProxyConfig,
  formatProxyLabel,
  formatProxyErrorMessage,
  isLocalOrLoopbackTarget,
  ProxyConnectionError,
} from "./proxy.js";
import type { ProxyConfig } from "../data/config.js";

function baseProxy(overrides: Partial<ProxyConfig> = {}): ProxyConfig {
  return {
    enabled: false,
    protocol: "http",
    host: "",
    port: 7890,
    username: "",
    password: "",
    ...overrides,
  };
}

/** Find an unused ephemeral port on 127.0.0.1 and close it immediately so connections fail with ECONNREFUSED. */
async function getClosedLoopbackPort(): Promise<number> {
  const srv = net.createServer();
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const port = (srv.address() as AddressInfo).port;
  await new Promise<void>((resolve) => srv.close(() => resolve()));
  return port;
}

/**
 * Minimal in-process RFC 1928 / RFC 1929 SOCKS5 server.
 * Records every handshake (auth credentials, ATYP, target host/port) and
 * forwards accepted tunnels to a local target server (so tests can use a
 * non-loopback domain like `media.mock.test` and verify remote DNS ATYP 0x03).
 */
async function startMockSocks5Server(options: {
  requireAuth?: { username: string; password: string };
  forwardToPort: number;
  replyCode?: number;
}): Promise<{
  port: number;
  requests: Array<{ atyp: number; host: string; port: number; username?: string; password?: string }>;
  close: () => Promise<void>;
}> {
  const requests: Array<{ atyp: number; host: string; port: number; username?: string; password?: string }> = [];
  const sockets = new Set<net.Socket>();

  const server = net.createServer((client) => {
    sockets.add(client);
    client.once("close", () => sockets.delete(client));

    let buf: Buffer = Buffer.alloc(0);
    let stage: "greeting" | "auth" | "connect" | "piped" = "greeting";
    let authUser: string | undefined;
    let authPass: string | undefined;

    const processData = () => {
      if (stage === "greeting") {
        if (buf.length < 2) return;
        const nmethods = buf[1];
        if (buf.length < 2 + nmethods) return;
        const methods = buf.subarray(2, 2 + nmethods);
        buf = buf.subarray(2 + nmethods);

        if (options.requireAuth) {
          if (methods.includes(0x02)) {
            client.write(Buffer.from([0x05, 0x02]));
            stage = "auth";
          } else {
            client.write(Buffer.from([0x05, 0xff]));
            client.end();
            return;
          }
        } else {
          client.write(Buffer.from([0x05, 0x00]));
          stage = "connect";
        }
      }

      if (stage === "auth") {
        if (buf.length < 2) return;
        const ulen = buf[1];
        if (buf.length < 2 + ulen + 1) return;
        const plen = buf[2 + ulen];
        if (buf.length < 2 + ulen + 1 + plen) return;
        authUser = buf.subarray(2, 2 + ulen).toString("utf8");
        authPass = buf.subarray(3 + ulen, 3 + ulen + plen).toString("utf8");
        buf = buf.subarray(3 + ulen + plen);

        const ok =
          authUser === options.requireAuth?.username &&
          authPass === options.requireAuth?.password;
        client.write(Buffer.from([0x01, ok ? 0x00 : 0x01]));
        if (!ok) {
          client.end();
          return;
        }
        stage = "connect";
      }

      if (stage === "connect") {
        if (buf.length < 4) return;
        const atyp = buf[3];
        let host = "";
        let offset = 4;
        if (atyp === 0x03) {
          if (buf.length < 5) return;
          const len = buf[4];
          if (buf.length < 5 + len + 2) return;
          host = buf.subarray(5, 5 + len).toString("utf8");
          offset = 5 + len;
        } else if (atyp === 0x01) {
          if (buf.length < 10) return;
          host = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`;
          offset = 8;
        } else {
          client.write(Buffer.from([0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          client.end();
          return;
        }
        const targetPort = buf.readUInt16BE(offset);
        buf = buf.subarray(offset + 2);
        requests.push({ atyp, host, port: targetPort, username: authUser, password: authPass });

        if (options.replyCode && options.replyCode !== 0x00) {
          client.write(Buffer.from([0x05, options.replyCode, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          client.end();
          return;
        }

        stage = "piped";
        const upstream = net.createConnection({ host: "127.0.0.1", port: options.forwardToPort }, () => {
          sockets.add(upstream);
          upstream.once("close", () => sockets.delete(upstream));
          // Reply succeeded with bound 127.0.0.1:0
          client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
          if (buf.length > 0) {
            upstream.write(buf);
            buf = Buffer.alloc(0);
          }
          client.pipe(upstream);
          upstream.pipe(client);
        });
        upstream.on("error", () => client.destroy());
        client.on("error", () => upstream.destroy());
        upstream.on("close", () => { if (!client.destroyed) client.destroy(); });
        client.on("close", () => { if (!upstream.destroyed) upstream.destroy(); });
      }
    };

    client.on("data", (chunk: Buffer) => {
      if (stage === "piped") return;
      buf = Buffer.concat([buf, chunk]);
      processData();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    requests,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** Minimal in-process HTTP proxy supporting plain HTTP forward + CONNECT tunnels + optional Proxy-Authorization. */
async function startMockHttpProxy(options: {
  requireAuth?: { username: string; password: string };
  forwardConnectToPort?: number;
} = {}): Promise<{
  port: number;
  seenUrls: string[];
  seenConnects: string[];
  close: () => Promise<void>;
}> {
  const seenUrls: string[] = [];
  const seenConnects: string[] = [];
  const sockets = new Set<net.Socket>();
  const expectedAuth = options.requireAuth
    ? `Basic ${Buffer.from(`${options.requireAuth.username}:${options.requireAuth.password}`).toString("base64")}`
    : null;

  const server = http.createServer((req, res) => {
    if (expectedAuth && req.headers["proxy-authorization"] !== expectedAuth) {
      res.writeHead(407, { "Proxy-Authenticate": 'Basic realm="mock"' });
      res.end("Proxy Auth Required");
      return;
    }
    seenUrls.push(req.url ?? "");
    res.writeHead(200, { "Content-Type": "application/json", "X-Via": "mock-http-proxy" });
    res.end(JSON.stringify({ proxied: true, url: req.url, method: req.method }));
  });

  server.on("connect", (req, rawClientSocket, head) => {
    const clientSocket = rawClientSocket as net.Socket;
    sockets.add(clientSocket);
    clientSocket.once("close", () => sockets.delete(clientSocket));
    if (expectedAuth && req.headers["proxy-authorization"] !== expectedAuth) {
      clientSocket.write("HTTP/1.1 407 Proxy Authentication Required\r\nConnection: close\r\n\r\n");
      clientSocket.destroy();
      return;
    }
    seenConnects.push(req.url ?? "");
    if (!options.forwardConnectToPort) {
      clientSocket.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
      clientSocket.destroy();
      return;
    }
    const upstream = net.createConnection({ host: "127.0.0.1", port: options.forwardConnectToPort }, () => {
      sockets.add(upstream);
      upstream.once("close", () => sockets.delete(upstream));
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      clientSocket.pipe(upstream);
      upstream.pipe(clientSocket);
    });
    upstream.on("error", () => clientSocket.destroy());
    clientSocket.on("error", () => upstream.destroy());
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    seenUrls,
    seenConnects,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe("proxy validation, masking, and helpers (T046)", () => {
  it("validates protocol, host, and port when enabled and permits blank host when disabled", () => {
    expect(validateProxyConfig({ enabled: false, protocol: "http", host: "", port: 7890 }).ok).toBe(true);
    expect(validateProxyConfig({ enabled: true, protocol: "http", host: "", port: 7890 }).ok).toBe(false);
    expect(validateProxyConfig({ enabled: true, protocol: "socks5", host: "127.0.0.1", port: 0 }).ok).toBe(false);
    expect(validateProxyConfig({ enabled: true, protocol: "socks5", host: "127.0.0.1", port: 70000 }).ok).toBe(false);
    expect(validateProxyConfig({ enabled: true, protocol: "ftp" as any, host: "127.0.0.1", port: 1080 }).ok).toBe(false);

    const valid = validateProxyConfig({
      enabled: true,
      protocol: "socks5",
      host: "  127.0.0.1  ",
      port: 1080,
      username: " alice ",
      password: "secret",
    });
    expect(valid.ok).toBe(true);
    expect(valid.value).toEqual({
      enabled: true,
      protocol: "socks5",
      host: "127.0.0.1",
      port: 1080,
      username: "alice",
      password: "secret",
    });
  });

  it("never exposes raw password in maskProxyConfig, formatProxyLabel, or formatProxyErrorMessage", () => {
    const cfg = baseProxy({
      enabled: true,
      protocol: "socks5",
      host: "proxy.local",
      port: 1080,
      username: "alice",
      password: "super-secret-password",
    });
    const masked = maskProxyConfig(cfg);
    expect(masked).toEqual({
      enabled: true,
      protocol: "socks5",
      host: "proxy.local",
      port: 1080,
      username: "alice",
      hasPassword: true,
    });
    expect((masked as unknown as Record<string, unknown>).password).toBeUndefined();
    expect(JSON.stringify(masked)).not.toContain("super-secret-password");

    expect(formatProxyLabel(cfg)).toBe("socks5://proxy.local:1080");
    expect(formatProxyErrorMessage(cfg)).toBe(
      "Proxy connection failed (socks5://proxy.local:1080). Check that your proxy is running and reachable.",
    );
  });

  it("identifies loopback and local targets accurately", () => {
    expect(isLocalOrLoopbackTarget("http://127.0.0.1:19300/api/health")).toBe(true);
    expect(isLocalOrLoopbackTarget("http://localhost:8080/audio.mp3")).toBe(true);
    expect(isLocalOrLoopbackTarget("http://[::1]:9000/stream")).toBe(true);
    expect(isLocalOrLoopbackTarget("file:///tmp/song.mp3")).toBe(true);
    expect(isLocalOrLoopbackTarget("https://www.youtube.com/watch?v=abc")).toBe(false);
    expect(isLocalOrLoopbackTarget("http://media.mock.test/stream.mp3")).toBe(false);
  });
});

describe("ProxyRuntime yt-dlp args, HTTP proxy, and loopback HTTP->SOCKS5 bridge (T046)", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it("formats getYtDlpProxyArg as http:// or socks5h:// (remote DNS) with encoded credentials and returns null when disabled", async () => {
    const disabled = new ProxyRuntime(baseProxy({ enabled: false, host: "127.0.0.1", port: 1080 }));
    expect(disabled.getYtDlpProxyArg()).toBeNull();
    expect(await disabled.getFfmpegHttpProxyUrl()).toBeNull();

    const httpRuntime = new ProxyRuntime(
      baseProxy({
        enabled: true,
        protocol: "http",
        host: "127.0.0.1",
        port: 7890,
        username: "user@one",
        password: "p:w/secret",
      }),
    );
    expect(httpRuntime.getYtDlpProxyArg()).toBe("http://user%40one:p%3Aw%2Fsecret@127.0.0.1:7890");
    expect(await httpRuntime.getFfmpegHttpProxyUrl()).toBe("http://user%40one:p%3Aw%2Fsecret@127.0.0.1:7890");

    const socksRuntime = new ProxyRuntime(
      baseProxy({
        enabled: true,
        protocol: "socks5",
        host: "127.0.0.1",
        port: 1080,
        username: "bob",
        password: "secret",
      }),
    );
    cleanups.push(() => socksRuntime.stop());
    expect(socksRuntime.getYtDlpProxyArg()).toBe("socks5h://bob:secret@127.0.0.1:1080");
  });

  it("routes fetchWithProxy through an HTTP proxy with auth and bypasses loopback targets", async () => {
    const mockProxy = await startMockHttpProxy({
      requireAuth: { username: "alice", password: "pw" },
    });
    cleanups.push(() => mockProxy.close());

    // Local echo server to prove loopback targets bypass the proxy
    const localTarget = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("direct-loopback-ok");
    });
    await new Promise<void>((resolve) => localTarget.listen(0, "127.0.0.1", resolve));
    const localPort = (localTarget.address() as AddressInfo).port;
    cleanups.push(() => new Promise<void>((resolve) => localTarget.close(() => resolve())));

    const runtime = new ProxyRuntime(
      baseProxy({
        enabled: true,
        protocol: "http",
        host: "127.0.0.1",
        port: mockProxy.port,
        username: "alice",
        password: "pw",
      }),
    );
    cleanups.push(() => runtime.stop());

    // Remote URL goes through the HTTP proxy
    const proxiedRes = await runtime.fetchWithProxy("http://media.mock.test/stream.mp3");
    expect(proxiedRes.status).toBe(200);
    expect(await proxiedRes.json()).toMatchObject({ proxied: true, url: "http://media.mock.test/stream.mp3" });
    expect(mockProxy.seenUrls).toEqual(["http://media.mock.test/stream.mp3"]);

    // Loopback URL bypasses the proxy and reaches localTarget directly
    const localRes = await runtime.fetchWithProxy(`http://127.0.0.1:${localPort}/health`);
    expect(localRes.status).toBe(200);
    expect(await localRes.text()).toBe("direct-loopback-ok");
    expect(mockProxy.seenUrls).toEqual(["http://media.mock.test/stream.mp3"]);
  });

  it("binds loopback HTTP->SOCKS5 bridge on 127.0.0.1:0, forwards plain HTTP + CONNECT tunnels using ATYP 0x03 remote DNS and RFC 1929 auth, and destroys sockets on stop()", async () => {
    // Target server receiving forwarded HTTP & tunneled TCP traffic from mock SOCKS5
    const targetServer = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "audio/mpeg", "icy-name": "Mock Radio" });
      res.end(`ok:${req.method}:${req.url}`);
    });
    await new Promise<void>((resolve) => targetServer.listen(0, "127.0.0.1", resolve));
    const targetPort = (targetServer.address() as AddressInfo).port;
    cleanups.push(() => new Promise<void>((resolve) => targetServer.close(() => resolve())));

    const socks = await startMockSocks5Server({
      requireAuth: { username: "socksuser", password: "sockspass" },
      forwardToPort: targetPort,
    });
    cleanups.push(() => socks.close());

    const runtime = new ProxyRuntime(
      baseProxy({
        enabled: true,
        protocol: "socks5",
        host: "127.0.0.1",
        port: socks.port,
        username: "socksuser",
        password: "sockspass",
      }),
    );
    cleanups.push(() => runtime.stop());

    const bridgeUrl = await runtime.getFfmpegHttpProxyUrl();
    expect(bridgeUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const bridgePort = Number(new URL(bridgeUrl!).port);

    // 1) Plain HTTP forward via bridge (like FFmpeg fetching an HTTP stream)
    const plainRes = await runtime.fetchWithProxy("http://radio.mock.test:8000/live.mp3");
    expect(plainRes.status).toBe(200);
    expect(plainRes.headers.get("icy-name")).toBe("Mock Radio");
    expect(await plainRes.text()).toBe("ok:GET:/live.mp3");
    expect(socks.requests[0]).toEqual({
      atyp: 0x03, // domain name for remote DNS
      host: "radio.mock.test",
      port: 8000,
      username: "socksuser",
      password: "sockspass",
    });

    // 2) HTTP CONNECT tunnel via bridge (like FFmpeg fetching HTTPS through -http_proxy)
    const connectOutcome = await new Promise<string>((resolve, reject) => {
      const sock = net.createConnection({ host: "127.0.0.1", port: bridgePort }, () => {
        sock.write("CONNECT secure.mock.test:443 HTTP/1.1\r\nHost: secure.mock.test:443\r\n\r\n");
      });
      let received = "";
      let tunneled = false;
      sock.on("data", (chunk) => {
        received += chunk.toString("utf8");
        if (!tunneled && received.includes("200 Connection Established\r\n\r\n")) {
          tunneled = true;
          received = "";
          sock.write("GET /tunneled HTTP/1.1\r\nHost: secure.mock.test\r\nConnection: close\r\n\r\n");
        }
      });
      sock.on("end", () => resolve(received));
      sock.on("error", reject);
    });
    expect(connectOutcome).toContain("ok:GET:/tunneled");
    expect(socks.requests[1]).toEqual({
      atyp: 0x03,
      host: "secure.mock.test",
      port: 443,
      username: "socksuser",
      password: "sockspass",
    });

    // 3) Clean stop() closes the loopback bridge so subsequent connections are refused
    await runtime.stop();
    await expect(
      new Promise<void>((resolve, reject) => {
        const probe = net.createConnection({ host: "127.0.0.1", port: bridgePort }, () => {
          probe.destroy();
          resolve();
        });
        probe.on("error", reject);
      }),
    ).rejects.toThrow();
  });

  it("fails loudly with immediate HTTP 502 Bad Gateway when upstream SOCKS5 is unreachable (zero direct fallback)", async () => {
    const deadPort = await getClosedLoopbackPort();
    const runtime = new ProxyRuntime(
      baseProxy({
        enabled: true,
        protocol: "socks5",
        host: "127.0.0.1",
        port: deadPort,
      }),
    );
    cleanups.push(() => runtime.stop());

    const bridgeUrl = await runtime.getFfmpegHttpProxyUrl();
    const bridgePort = Number(new URL(bridgeUrl!).port);

    // CONNECT to bridge must return HTTP 502 Bad Gateway immediately
    const connectStatus = await new Promise<string>((resolve, reject) => {
      const sock = net.createConnection({ host: "127.0.0.1", port: bridgePort }, () => {
        sock.write("CONNECT unreachable.mock.test:443 HTTP/1.1\r\nHost: unreachable.mock.test:443\r\n\r\n");
      });
      let data = "";
      sock.on("data", (chunk) => {
        data += chunk.toString("utf8");
      });
      sock.on("end", () => resolve(data));
      sock.on("close", () => resolve(data));
      sock.on("error", reject);
    });
    expect(connectStatus).toContain("502 Bad Gateway");

    // Plain HTTP request to bridge must return 502 Bad Gateway
    const plainStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        { host: "127.0.0.1", port: bridgePort, method: "GET", path: "http://unreachable.mock.test/audio.mp3" },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(plainStatus).toBe(502);

    // fetchWithProxy fails loudly with ProxyConnectionError and never falls back direct
    await expect(runtime.fetchWithProxy("http://unreachable.mock.test/audio.mp3")).rejects.toThrow(
      ProxyConnectionError,
    );

    // testConnectivity reports { ok: false, error } without throwing
    const testResult = await runtime.testConnectivity(undefined, {
      testUrl: "http://unreachable.mock.test/probe",
      timeoutMs: 2000,
    });
    expect(testResult.ok).toBe(false);
    expect(testResult.error).toContain(`socks5://127.0.0.1:${deadPort}`);
  });

  it("testConnectivity succeeds against a healthy mock HTTP proxy without mutating runtime config", async () => {
    const mockProxy = await startMockHttpProxy();
    cleanups.push(() => mockProxy.close());

    const runtime = new ProxyRuntime(baseProxy({ enabled: false, host: "", port: 7890 }));
    cleanups.push(() => runtime.stop());

    const result = await runtime.testConnectivity(
      { enabled: true, protocol: "http", host: "127.0.0.1", port: mockProxy.port },
      { testUrl: "http://probe.mock.test/generate_204", timeoutMs: 2000 },
    );
    expect(result.ok).toBe(true);
    expect(typeof result.latencyMs).toBe("number");
    // Runtime's saved config was NOT mutated
    expect(runtime.isEnabled()).toBe(false);
    expect(runtime.getConfig().host).toBe("");
  });

  it("headersOnly resolves immediately on infinite live radio streams behind a SOCKS5 proxy without timing out", async () => {
    const timers = new Set<ReturnType<typeof setInterval>>();
    let serverSawClose = false;
    const radioServer = http.createServer((_req, res) => {
      // Simulate an Icecast/Shoutcast stream that ignores Range and streams forever (never calls res.end)
      res.writeHead(200, {
        "Content-Type": "audio/mpeg",
        "icy-name": "Infinite Live FM",
        "icy-genre": "Electronic",
      });
      res.write(Buffer.alloc(512, 0xaa));
      const iv = setInterval(() => {
        if (!res.writableEnded && !res.destroyed) {
          res.write(Buffer.alloc(512, 0xbb));
        }
      }, 25);
      timers.add(iv);
      res.on("close", () => {
        serverSawClose = true;
        clearInterval(iv);
        timers.delete(iv);
      });
    });
    await new Promise<void>((resolve) => radioServer.listen(0, "127.0.0.1", resolve));
    const radioPort = (radioServer.address() as AddressInfo).port;
    cleanups.push(async () => {
      for (const iv of timers) clearInterval(iv);
      timers.clear();
      await new Promise<void>((resolve) => radioServer.close(() => resolve()));
    });

    const socks = await startMockSocks5Server({ forwardToPort: radioPort });
    cleanups.push(() => socks.close());

    const runtime = new ProxyRuntime(
      baseProxy({
        enabled: true,
        protocol: "socks5",
        host: "127.0.0.1",
        port: socks.port,
      }),
    );
    cleanups.push(() => runtime.stop());

    const started = Date.now();
    const res = await runtime.fetchWithProxy("http://icecast.mock.test:8000/live", {
      method: "GET",
      headers: { Range: "bytes=0-1023", "Icy-MetaData": "1" },
      timeoutMs: 3000,
      headersOnly: true,
    });
    const elapsed = Date.now() - started;

    expect(res.status).toBe(200);
    expect(res.headers.get("icy-name")).toBe("Infinite Live FM");
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
    expect(elapsed).toBeLessThan(2000);

    // Bounded maxResponseBytes also caps infinite responses without hanging
    const bounded = await runtime.fetchWithProxy("http://icecast.mock.test:8000/live", {
      method: "GET",
      timeoutMs: 3000,
      maxResponseBytes: 256,
    });
    const body = Buffer.from(await bounded.arrayBuffer());
    expect(body.length).toBe(256);

    // Zero maxResponseBytes resolves immediately without hanging
    const zeroBounded = await runtime.fetchWithProxy("http://icecast.mock.test:8000/live", {
      method: "GET",
      timeoutMs: 3000,
      maxResponseBytes: 0,
    });
    expect(zeroBounded.status).toBe(200);
    expect((await zeroBounded.arrayBuffer()).byteLength).toBe(0);

    // Give the torn-down sockets a brief tick to close on the server side
    await new Promise((r) => setTimeout(r, 50));
    expect(serverSawClose).toBe(true);
  });

  it("closes a superseded SOCKS5 bridge if stop() or reconfigure() runs while listen() is still in flight", async () => {
    const runtime = new ProxyRuntime(
      baseProxy({
        enabled: true,
        protocol: "socks5",
        host: "127.0.0.1",
        port: 1080,
      }),
    );
    cleanups.push(() => runtime.stop());

    // Start bridge creation and immediately stop/reconfigure before server.listen callback resolves
    const pendingBridge = runtime.getFfmpegHttpProxyUrl();
    const stopPromise = runtime.reconfigure(baseProxy({ enabled: false, protocol: "http", host: "", port: 7890 }));

    await expect(pendingBridge).rejects.toThrow(/cancelled/i);
    await stopPromise;

    // Runtime must NOT retain a zombie bridgeServer or bridgePort
    expect(runtime.getActiveFfmpegHttpProxyUrlSync()).toBeNull();
    expect((runtime as any).bridgeServer).toBeNull();
    expect((runtime as any).bridgePort).toBeNull();
  });
});
