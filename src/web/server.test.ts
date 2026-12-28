import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import http from "node:http";
import net from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { createWebServer, type WebServer } from "./server.js";
import { createDatabase, type BotDatabase } from "../data/database.js";
import { createUserStore } from "../data/users.js";
import { createSessionStore } from "../data/sessions.js";
import { createAvatarStore } from "../data/avatars.js";
import { getDefaultConfig, resolveWebBind, type BotConfig } from "../data/config.js";
import { SESSION_COOKIE_NAME } from "./auth/validateSession.js";
import type { BotManager } from "../bot/manager.js";
import type { MusicProvider } from "../music/provider.js";
import type { YtDlpRunner } from "../music/ytdlp.js";

function reservePort(): Promise<{ server: net.Server; port: number }> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      if (!addr || typeof addr === "string") {
        s.close();
        reject(new Error("failed to allocate port"));
        return;
      }
      resolve({ server: s, port: addr.port });
    });
  });
}

function httpRequest(
  port: number,
  path: string,
  opts: { method?: string; cookie?: string; origin?: string | null; body?: unknown } = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const payload = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
    const originHeader =
      opts.origin === null
        ? {}
        : opts.origin !== undefined
          ? { Origin: opts.origin }
          : opts.method && opts.method !== "GET"
            ? { Origin: `http://127.0.0.1:${port}` }
            : {};
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: opts.method ?? "GET",
        headers: {
          ...(opts.cookie ? { Cookie: opts.cookie } : {}),
          ...originHeader,
          ...(payload !== undefined
            ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
            : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") });
        });
      },
    );
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

describe("WebServer localhost binding, health, EADDRINUSE, and pruned routes (T035)", () => {
  let db: BotDatabase;
  let tmpDir: string;
  let config: BotConfig;
  let configPath: string;
  let webServer: WebServer | null = null;
  let adminCookie: string;

  const makeMockProvider = (): MusicProvider =>
    ({
      platform: "youtube",
      search: vi.fn(async () => ({ songs: [], playlists: [], albums: [] })),
      getSongDetail: vi.fn(async () => null),
      getSongUrl: vi.fn(async () => null),
      getPlaylistSongs: vi.fn(async () => []),
      getAlbumSongs: vi.fn(async () => []),
      getLyrics: vi.fn(async () => []),
      getRecommendPlaylists: vi.fn(async () => []),
      getAuthStatus: vi.fn(async () => ({ loggedIn: true })),
      getQuality: () => "standard",
      setQuality: () => {},
    }) as unknown as MusicProvider;

  const makeMockManager = (): BotManager =>
    ({
      getAllBots: () => [],
      getBot: () => undefined,
      getBotConfig: () => null,
      on: vi.fn(),
      off: vi.fn(),
      removeListener: vi.fn(),
    }) as unknown as BotManager;

  beforeEach(async () => {
    db = createDatabase(":memory:");
    tmpDir = mkdtempSync(join(tmpdir(), "webserver-test-"));
    configPath = join(tmpDir, "config.json");
    config = getDefaultConfig();

    const users = createUserStore(db.db);
    const sessions = createSessionStore(db.db);
    const admin = await users.createUser("admin", "pw-admin-123", "admin");
    adminCookie = `${SESSION_COOKIE_NAME}=${sessions.createSession(admin.id).token}`;
  });

  afterEach(() => {
    webServer?.stop();
    webServer = null;
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it("defaults to loopback 127.0.0.1:19300 and honors WEB_HOST/WEB_PORT env override precedence", () => {
    expect(resolveWebBind(config, {})).toEqual({ host: "127.0.0.1", port: 19300 });
    expect(
      resolveWebBind({ ...config, webHost: "127.0.0.2", webPort: 19400 }, {}),
    ).toEqual({ host: "127.0.0.2", port: 19400 });
    expect(
      resolveWebBind(
        { ...config, webHost: "127.0.0.2", webPort: 19400 },
        { WEB_HOST: "0.0.0.0", WEB_PORT: "28080" },
      ),
    ).toEqual({ host: "0.0.0.0", port: 28080 });
  });

  it("exposes GET /api/health with version and binary readiness, and returns 404 on all removed upstream routes", async () => {
    const reserved = await reservePort();
    const port = reserved.port;
    await new Promise<void>((r) => reserved.server.close(() => r()));

    const ytDlpRunner = {
      getStatus: vi.fn(async () => ({
        available: true,
        path: "yt-dlp",
        version: "2026.01.01",
      })),
    } as unknown as YtDlpRunner;

    webServer = createWebServer({
      host: "127.0.0.1",
      port,
      botManager: makeMockManager(),
      youtubeProvider: makeMockProvider(),
      ytDlpRunner,
      database: db,
      config,
      configPath,
      logger: pino({ level: "silent" }),
      avatarStore: createAvatarStore(tmpDir),
    });
    await webServer.start();

    const health = await httpRequest(port, "/api/health");
    expect(health.status).toBe(200);
    const body = JSON.parse(health.body);
    expect(body.status).toBe("ok");
    expect(typeof body.version).toBe("string");
    expect(body.binaries).toBeDefined();
    expect(typeof body.binaries.ffmpeg.available).toBe("boolean");
    expect(body.binaries.ytdlp).toEqual({
      available: true,
      path: "yt-dlp",
      version: "2026.01.01",
    });

    const removedRoutes: Array<{ method: string; path: string }> = [
      { method: "GET", path: "/api/spotify/status" },
      { method: "GET", path: "/api/me/music/status" },
      { method: "GET", path: "/api/music-accounts" },
      { method: "GET", path: "/api/auth/qrcode" },
      { method: "GET", path: "/api/bot/bot-1/room/smart" },
      { method: "GET", path: "/api/bot/bot-1/room/recap" },
      { method: "GET", path: "/api/music/bilibili/popular" },
      { method: "POST", path: "/api/player/bot-1/fm" },
    ];
    for (const route of removedRoutes) {
      const res = await httpRequest(port, route.path, {
        method: route.method,
        cookie: adminCookie,
      });
      expect(res.status, `${route.method} ${route.path} should be 404`).toBe(404);
    }
  });

  it("throws an actionable EADDRINUSE error naming host:port and webPort/WEB_PORT", async () => {
    const blocker = await reservePort();
    try {
      webServer = createWebServer({
        host: "127.0.0.1",
        port: blocker.port,
        botManager: makeMockManager(),
        youtubeProvider: makeMockProvider(),
        database: db,
        config,
        configPath,
        logger: pino({ level: "silent" }),
        avatarStore: createAvatarStore(tmpDir),
      });

      await expect(webServer.start()).rejects.toThrow(
        new RegExp(`127\\.0\\.0\\.1:${blocker.port}.*(webPort|WEB_PORT)`),
      );
    } finally {
      await new Promise<void>((r) => blocker.server.close(() => r()));
    }
  });

  it("enforces csrfOriginCheck on mutating /api/session endpoints while allowing safe GETs and same-origin requests (#32)", async () => {
    const reserved = await reservePort();
    const port = reserved.port;
    await new Promise<void>((r) => reserved.server.close(() => r()));

    webServer = createWebServer({
      host: "127.0.0.1",
      port,
      botManager: makeMockManager(),
      youtubeProvider: makeMockProvider(),
      database: db,
      config,
      configPath,
      logger: pino({ level: "silent" }),
      avatarStore: createAvatarStore(tmpDir),
    });
    await webServer.start();

    // Safe GET session routes work without Origin
    expect((await httpRequest(port, "/api/session/needs-setup")).status).toBe(200);
    expect((await httpRequest(port, "/api/session/me", { cookie: adminCookie })).status).toBe(200);

    // Cross-origin and missing-origin mutating session requests are rejected with 403
    for (const reqSpec of [
      { method: "POST", path: "/api/session/logout", origin: "https://evil.example" },
      { method: "POST", path: "/api/session/logout", origin: null },
      { method: "PUT", path: "/api/session/preferences", origin: "https://evil.example", body: { accentColor: "#112233" } },
      { method: "POST", path: "/api/session/change-password", origin: "https://evil.example", body: { oldPassword: "pw-admin-123", newPassword: "new-password-123" } },
      { method: "POST", path: "/api/session/guest", origin: "https://evil.example" },
    ]) {
      const res = await httpRequest(port, reqSpec.path, {
        method: reqSpec.method,
        cookie: adminCookie,
        origin: reqSpec.origin,
        body: reqSpec.body,
      });
      expect(res.status, `${reqSpec.method} ${reqSpec.path} origin=${reqSpec.origin}`).toBe(403);
      expect(JSON.parse(res.body)).toEqual({ error: "bad origin" });
    }

    // Same-origin mutating session request succeeds
    const sameOriginPref = await httpRequest(port, "/api/session/preferences", {
      method: "PUT",
      cookie: adminCookie,
      origin: `http://127.0.0.1:${port}`,
      body: { accentColor: "#112233" },
    });
    expect(sameOriginPref.status).toBe(200);
    expect(JSON.parse(sameOriginPref.body)).toEqual({ accentColor: "#112233" });
  });
});
