import express from "express";
import http from "node:http";
import path from "node:path";
import cookieParser from "cookie-parser";
import { WebSocketServer } from "ws";
import type { BotManager } from "../bot/manager.js";
import type { MusicProvider } from "../music/provider.js";
import type { BotDatabase } from "../data/database.js";
import type { BotConfig, GuestModeConfig } from "../data/config.js";
import type { Logger } from "../logger.js";
import { APP_VERSION } from "../version.js";
import { getFfmpegStatus } from "../audio/player.js";
import { YtDlpRunner } from "../music/ytdlp.js";
import type { ProxyRuntime } from "../net/proxy.js";
import type { CookieStore } from "../music/auth.js";
import type { AvatarStore } from "../data/avatars.js";
import { createBotRouter } from "./api/bot.js";
import { createMusicRouter } from "./api/music.js";
import { createPlayerRouter } from "./api/player.js";
import { createAuthRouter } from "./api/auth.js";
import { createSessionRouter } from "./api/session.js";
import { createUsersRouter } from "./api/users.js";
import { createAuditStore } from "../data/audit.js";
import { createAuditRouter } from "./api/audit.js";
import { createFavoritesRouter } from "./api/favorites.js";
import { createSavedQueuesRouter } from "./api/saved-queues.js";
import { createApiKeysRouter } from "./api/api-keys.js";
import type { JellyfinProvider } from "../music/jellyfin.js";
import type { SubsonicProvider } from "../music/subsonic.js";
import type { SpotifyBridge } from "../music/spotify-bridge.js";
import { setupWebSocket } from "./websocket.js";
import { createUserStore } from "../data/users.js";
import { createSessionStore } from "../data/sessions.js";
import { createApiKeyStore } from "../data/api-keys.js";
import { createPermissionStore } from "../data/permissions.js";
import { createRequireAuth } from "./middleware/requireAuth.js";
import { requireAdmin } from "./middleware/requireAdmin.js";
import { requireNotGuest } from "./middleware/requireNotGuest.js";
import { csrfOriginCheck } from "./middleware/csrf.js";
import { createRateLimit } from "./middleware/rateLimit.js";
import { validateSessionFromHeaders } from "./auth/validateSession.js";

const SESSION_CLEANUP_INTERVAL_MS = 60 * 60 * 1000; // 1 hour

export interface WebServerOptions {
  host?: string;
  port: number;
  botManager: BotManager;
  youtubeProvider: MusicProvider;
  soundcloudProvider?: MusicProvider;
  streamProvider?: MusicProvider;
  localProvider?: MusicProvider;
  jellyfinProvider?: MusicProvider;
  subsonicProvider?: SubsonicProvider;
  ytDlpRunner?: YtDlpRunner;
  proxyRuntime?: ProxyRuntime;
  spotifyBridge?: SpotifyBridge;
  database: BotDatabase;
  config: BotConfig;
  configPath: string;
  logger: Logger;
  cookieStore?: CookieStore;
  avatarStore: AvatarStore;
  staticDir?: string;
}

export interface WebServer {
  start(): Promise<void>;
  stop(): void;
}

export function createWebServer(options: WebServerOptions): WebServer {
  const app = express();
  const server = http.createServer(app);
  const logger = options.logger.child({ component: "web" });
  const host = (options.host ?? options.config.webHost ?? "127.0.0.1").trim() || "127.0.0.1";
  const ytDlpRunner = options.ytDlpRunner ?? new YtDlpRunner();

  if (options.config.trustProxy) {
    app.set("trust proxy", true);
  }

  app.use((_req, res, next) => {
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    next();
  });

  app.use(express.json({ limit: "400kb" }));
  app.use(cookieParser());

  const users = createUserStore(options.database.db);
  const sessions = createSessionStore(options.database.db);
  const audit = createAuditStore(options.database.db);
  const permissions = createPermissionStore(options.database.db);
  const apiKeys = createApiKeyStore(options.database.db);

  // ─── Public routes (no auth, no CSRF) ───────────────────────────────────
  app.get("/robots.txt", (_req, res) => {
    res.type("text/plain").send("User-agent: *\nDisallow: /\n");
  });

  app.get("/api/health", async (_req, res) => {
    const ffmpeg = getFfmpegStatus();
    const ytdlp = await ytDlpRunner.getStatus();
    res.json({
      status: "ok",
      version: APP_VERSION,
      binaries: { ffmpeg, ytdlp },
    });
  });

  app.get("/api/config/public-url", (_req, res) => {
    const raw = (options.config.publicUrl ?? "").trim();
    res.json({ publicUrl: raw ? raw.replace(/\/+$/, "") : null });
  });

  // Same-origin CSRF check applies to all mutating /api/* routes including
  // /api/session/* (GET/HEAD/OPTIONS are safe methods and pass through).
  app.use("/api", csrfOriginCheck);

  const loginLimit = createRateLimit({ capacity: 5, refillPerSec: 5 / 60 });
  const setupLimit = createRateLimit({ capacity: 3, refillPerSec: 3 / 60 });
  app.use("/api/session/login", loginLimit);
  app.use("/api/session/setup", setupLimit);

  app.use("/api/session", createSessionRouter(users, sessions, audit, logger, permissions, () => options.config.guestMode, apiKeys));

  // ─── Gates for everything else under /api ───────────────────────────────
  const requireAuth = createRequireAuth(sessions, permissions, () => options.config.guestMode, apiKeys);
  app.use("/api", requireAuth);

  // ─── Protected routes ───────────────────────────────────────────────────
  let onGuestPolicyChanged: (cfg: GuestModeConfig) => void = () => {};
  let onUserScopeChanged: (userId: string, bots: "all" | string[] | null) => void = () => {};
  app.use(
    "/api/bot",
    createBotRouter(
      options.botManager,
      options.config,
      options.configPath,
      logger,
      options.database,
      options.avatarStore,
      (cfg) => onGuestPolicyChanged(cfg),
      options.jellyfinProvider as JellyfinProvider | undefined,
      options.subsonicProvider,
      ytDlpRunner,
      options.proxyRuntime,
    )
  );
  app.use(
    "/api/music",
    createMusicRouter({
      youtubeProvider: options.youtubeProvider,
      soundcloudProvider: options.soundcloudProvider,
      streamProvider: options.streamProvider,
      localProvider: options.localProvider,
      jellyfinProvider: options.jellyfinProvider,
      subsonicProvider: options.subsonicProvider,
      spotifyBridge: options.spotifyBridge,
      ytDlpRunner,
      logger,
      config: options.config,
      configPath: options.configPath,
    })
  );
  app.use("/api/player", createPlayerRouter(
    options.botManager,
    logger,
    options.database,
    options.config,
    options.spotifyBridge,
  ));
  app.use(
    "/api/auth",
    createAuthRouter({
      youtubeProvider: options.youtubeProvider,
      soundcloudProvider: options.soundcloudProvider,
      streamProvider: options.streamProvider,
      jellyfinProvider: options.jellyfinProvider,
      subsonicProvider: options.subsonicProvider,
      logger,
      cookieStore: options.cookieStore,
      config: options.config,
    })
  );
  app.use("/api/favorites", requireNotGuest, createFavoritesRouter(options.database, logger));
  app.use(
    "/api/saved-queues",
    requireNotGuest,
    createSavedQueuesRouter(
      options.database,
      options.botManager,
      () => options.config.savedQueuesEnabled,
      logger,
    ),
  );

  // admin-only routes
  app.use(
    "/api/users",
    requireAdmin,
    createUsersRouter(
      users,
      sessions,
      audit,
      logger,
      permissions,
      apiKeys,
      options.botManager,
      (userId, bots) => onUserScopeChanged(userId, bots),
    ),
  );
  app.use("/api/audit", requireAdmin, createAuditRouter(audit));

  // API-key management — interactive sessions only
  app.use("/api/keys", requireNotGuest, createApiKeysRouter(apiKeys, audit, logger));

  // ─── Static SPA (public) ────────────────────────────────────────────────
  if (options.staticDir) {
    app.use(express.static(options.staticDir));
    app.get(/^(?!\/api|\/ws)/, (_req, res) => {
      res.sendFile(path.join(options.staticDir!, "index.html"));
    });
  }

  // ─── WebSocket with manual upgrade auth ────────────────────────────────
  const wss = new WebSocketServer({ noServer: true });
  wss.on("error", (err) => {
    logger.error({ err }, "WebSocket server error");
  });
  server.on("upgrade", (req, socket, head) => {
    if (req.url !== "/ws") {
      socket.destroy();
      return;
    }
    const reqHost = req.headers.host;
    const originHeader = req.headers.origin;
    if (originHeader) {
      let originHost: string | null = null;
      try {
        originHost = new URL(originHeader).host;
      } catch {
        // fall through; treat as missing/invalid origin
      }
      if (!originHost || originHost !== reqHost) {
        socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
    }
    const result = validateSessionFromHeaders(req.headers.cookie as string | undefined, sessions);
    if (!result) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    if (result.role === "guest" && !options.config.guestMode.enabled) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    let botScope: "all" | Set<string>;
    if (result.role === "guest") {
      const guestBots = options.config.guestMode.bots;
      botScope = guestBots === "all" ? "all" : new Set(guestBots);
    } else if (result.role === "admin") {
      botScope = "all";
    } else {
      const memberBots = permissions.getBotAccess(result.userId);
      botScope = memberBots === "all" ? "all" : new Set(memberBots);
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const w = ws as unknown as { userId: string; isGuest: boolean; botScope: "all" | Set<string> };
      w.userId = result.userId;
      w.isGuest = result.role === "guest";
      w.botScope = botScope;
      wss.emit("connection", ws, req);
    });
  });
  const controller = setupWebSocket(wss, options.botManager, logger);
  onGuestPolicyChanged = controller.refreshGuestPolicy;
  onUserScopeChanged = controller.refreshUserScope;

  let cleanupTimer: ReturnType<typeof setInterval> | null = null;

  return {
    async start(): Promise<void> {
      return new Promise((resolve, reject) => {
        const onStartupError = (err: NodeJS.ErrnoException) => {
          server.off("listening", onListening);
          if (err.code === "EADDRINUSE") {
            const wrapped = new Error(
              `Port ${host}:${options.port} is already in use (EADDRINUSE). Change webPort in data/config.json or set the WEB_PORT environment variable.`,
            ) as NodeJS.ErrnoException;
            wrapped.code = "EADDRINUSE";
            wrapped.cause = err;
            logger.error({ err, host, port: options.port }, wrapped.message);
            reject(wrapped);
            return;
          }
          logger.error({ err, host, port: options.port }, "HTTP server failed to bind");
          reject(err);
        };
        const onListening = () => {
          server.off("error", onStartupError);
          server.on("error", (err) => {
            logger.error({ err }, "HTTP server error");
          });
          logger.info({ host, port: options.port }, "Web server started");
          cleanupTimer = setInterval(() => {
            try {
              sessions.cleanupExpired();
            } catch (err) {
              logger.error({ err }, "session cleanup failed");
            }
          }, SESSION_CLEANUP_INTERVAL_MS);
          resolve();
        };
        server.once("error", onStartupError);
        server.once("listening", onListening);
        server.listen(options.port, host);
      });
    },
    stop(): void {
      if (cleanupTimer) {
        clearInterval(cleanupTimer);
        cleanupTimer = null;
      }
      controller.cleanup();
      wss.close();
      server.close();
    },
  };
}
