#!/usr/bin/env node
/**
 * Cross-platform yt-dlp installer.
 * Downloads the official yt-dlp standalone release binary into bin/,
 * marks it executable on Unix, and verifies `yt-dlp --version`.
 *
 * Respects HTTPS_PROXY / HTTP_PROXY environment variables or an enabled
 * proxy entry in data/config.json.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const BIN_DIR = path.join(ROOT_DIR, "bin");
const CONFIG_PATH = path.join(ROOT_DIR, "data", "config.json");

function selectAsset(platform = process.platform, arch = process.arch) {
  if (platform === "win32") {
    return { asset: "yt-dlp.exe", filename: "yt-dlp.exe" };
  }
  if (platform === "darwin") {
    return { asset: "yt-dlp_macos", filename: "yt-dlp" };
  }
  if (platform === "linux" && arch === "arm64") {
    return { asset: "yt-dlp_linux_aarch64", filename: "yt-dlp" };
  }
  return { asset: "yt-dlp_linux", filename: "yt-dlp" };
}

function readConfiguredProxy() {
  const envProxy = (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || "").trim();
  if (envProxy) {
    try {
      const u = new URL(envProxy);
      return {
        protocol: u.protocol.replace(/:$/, "").toLowerCase(),
        host: u.hostname,
        port: Number(u.port) || (u.protocol === "socks5:" ? 1080 : 8080),
        username: decodeURIComponent(u.username || ""),
        password: decodeURIComponent(u.password || ""),
      };
    } catch {
      return null;
    }
  }
  try {
    if (!existsSync(CONFIG_PATH)) return null;
    const raw = JSON.parse(readFileSync(CONFIG_PATH, "utf-8"));
    const p = raw?.proxy;
    if (p?.enabled && typeof p.host === "string" && p.host.trim() && Number.isInteger(p.port)) {
      return {
        protocol: p.protocol === "socks5" ? "socks5" : "http",
        host: p.host.trim(),
        port: p.port,
        username: typeof p.username === "string" ? p.username : "",
        password: typeof p.password === "string" ? p.password : "",
      };
    }
  } catch {
    // Ignore unreadable config
  }
  return null;
}

function openSocks5Tunnel(proxy, targetHost, targetPort) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(proxy.port, proxy.host);
    socket.setTimeout(20_000, () => {
      socket.destroy(new Error("SOCKS5 proxy handshake timed out"));
    });
    const hasAuth = Boolean(proxy.username || proxy.password);
    let stage = "greeting";
    let buf = Buffer.alloc(0);

    const fail = (err) => {
      socket.destroy();
      reject(err);
    };

    const sendConnect = () => {
      stage = "connect";
      const hostBuf = Buffer.from(targetHost, "utf8");
      const req = Buffer.alloc(7 + hostBuf.length);
      req[0] = 0x05;
      req[1] = 0x01; // CONNECT
      req[2] = 0x00;
      req[3] = 0x03; // DOMAINNAME (remote DNS)
      req[4] = hostBuf.length;
      hostBuf.copy(req, 5);
      req.writeUInt16BE(targetPort, 5 + hostBuf.length);
      socket.write(req);
    };

    socket.once("connect", () => {
      socket.write(hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]));
    });
    socket.on("error", fail);
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (stage === "greeting" && buf.length >= 2) {
        const ver = buf[0];
        const method = buf[1];
        buf = buf.subarray(2);
        if (ver !== 0x05 || method === 0xff) {
          fail(new Error("SOCKS5 proxy rejected authentication methods"));
          return;
        }
        if (method === 0x02) {
          stage = "auth";
          const u = Buffer.from(proxy.username, "utf8");
          const p = Buffer.from(proxy.password, "utf8");
          const authBuf = Buffer.alloc(3 + u.length + p.length);
          authBuf[0] = 0x01;
          authBuf[1] = u.length;
          u.copy(authBuf, 2);
          authBuf[2 + u.length] = p.length;
          p.copy(authBuf, 3 + u.length);
          socket.write(authBuf);
        } else {
          sendConnect();
        }
      }
      if (stage === "auth" && buf.length >= 2) {
        const status = buf[1];
        buf = buf.subarray(2);
        if (status !== 0x00) {
          fail(new Error("SOCKS5 proxy authentication failed"));
          return;
        }
        sendConnect();
      }
      if (stage === "connect" && buf.length >= 4) {
        const rep = buf[1];
        const atyp = buf[3];
        let needed = 4;
        if (atyp === 0x01) needed = 10;
        else if (atyp === 0x04) needed = 22;
        else if (atyp === 0x03) {
          if (buf.length < 5) return;
          needed = 5 + buf[4] + 2;
        }
        if (buf.length < needed) return;
        if (rep !== 0x00) {
          fail(new Error(`SOCKS5 CONNECT failed (code ${rep})`));
          return;
        }
        socket.removeAllListeners("data");
        socket.removeAllListeners("error");
        socket.setTimeout(0);
        resolve(socket);
      }
    });
  });
}

function openHttpConnectTunnel(proxy, targetHost, targetPort) {
  return new Promise((resolve, reject) => {
    const headers = { Host: `${targetHost}:${targetPort}` };
    if (proxy.username || proxy.password) {
      headers["Proxy-Authorization"] =
        "Basic " + Buffer.from(`${proxy.username}:${proxy.password}`).toString("base64");
    }
    const req = http.request({
      host: proxy.host,
      port: proxy.port,
      method: "CONNECT",
      path: `${targetHost}:${targetPort}`,
      headers,
      timeout: 20_000,
    });
    req.once("connect", (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`HTTP proxy CONNECT failed with status ${res.statusCode}`));
        return;
      }
      resolve(socket);
    });
    req.once("error", reject);
    req.once("timeout", () => req.destroy(new Error("HTTP proxy CONNECT timed out")));
    req.end();
  });
}

async function fetchBuffer(urlStr, proxy, redirects = 0) {
  if (redirects > 10) throw new Error("Too many redirects while downloading yt-dlp");
  const target = new URL(urlStr);
  const isHttps = target.protocol === "https:";
  const targetPort = Number(target.port) || (isHttps ? 443 : 80);

  let createConnection;
  if (proxy) {
    const tunnel = proxy.protocol === "socks5"
      ? await openSocks5Tunnel(proxy, target.hostname, targetPort)
      : await openHttpConnectTunnel(proxy, target.hostname, targetPort);
    createConnection = () => (isHttps ? tls.connect({ socket: tunnel, servername: target.hostname }) : tunnel);
  }

  return new Promise((resolve, reject) => {
    const lib = isHttps ? https : http;
    const req = lib.request(
      {
        hostname: target.hostname,
        port: targetPort,
        path: `${target.pathname}${target.search}`,
        method: "GET",
        headers: { "User-Agent": "ts-music-bot-setup/1.0" },
        timeout: 60_000,
        ...(createConnection ? { createConnection } : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, urlStr).toString();
          fetchBuffer(nextUrl, proxy, redirects + 1).then(resolve, reject);
          return;
        }
        if (status !== 200) {
          res.resume();
          reject(new Error(`Download failed with HTTP ${status}`));
          return;
        }
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => resolve(Buffer.concat(chunks)));
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("Download timed out")));
    req.end();
  });
}

async function main() {
  const { asset, filename } = selectAsset();
  const downloadUrl = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset}`;
  const destPath = path.join(BIN_DIR, filename);
  const tmpPath = `${destPath}.download`;
  const proxy = readConfiguredProxy();

  mkdirSync(BIN_DIR, { recursive: true });
  console.log(`[yt-dlp] Platform: ${process.platform}/${process.arch} -> ${asset}`);
  if (proxy) {
    console.log(`[yt-dlp] Using proxy: ${proxy.protocol}://${proxy.host}:${proxy.port}`);
  }
  console.log(`[yt-dlp] Downloading from ${downloadUrl} ...`);

  try {
    const data = await fetchBuffer(downloadUrl, proxy);
    if (data.length < 100_000) {
      throw new Error(`Downloaded file looks unexpectedly small (${data.length} bytes)`);
    }
    writeFileSync(tmpPath, data);
    if (process.platform !== "win32") {
      chmodSync(tmpPath, 0o755);
    }
    renameSync(tmpPath, destPath);
    if (process.platform !== "win32") {
      chmodSync(destPath, 0o755);
    }

    const version = execFileSync(destPath, ["--version"], {
      encoding: "utf-8",
      timeout: 10_000,
      windowsHide: true,
    }).trim();
    console.log(`[yt-dlp] Installed successfully: ${destPath} (version ${version})`);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    console.error(`[yt-dlp] Installation failed: ${err instanceof Error ? err.message : String(err)}`);
    console.error(
      "[yt-dlp] If GitHub is blocked on your network, set HTTPS_PROXY / HTTP_PROXY or configure Proxy Settings in data/config.json and retry, or download yt-dlp manually into the bin/ folder.",
    );
    process.exit(1);
  }
}

main();
