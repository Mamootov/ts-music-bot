import { Router } from "express";
import type { MusicProvider } from "../../music/provider.js";
import { musicRequestError } from "../../music/request-error.js";
import type { CookieStore } from "../../music/auth.js";
import type { Logger } from "../../logger.js";
import type { BotConfig, JellyfinConfig } from "../../data/config.js";
import { isProviderEnabled, mergeSubsonicConfig } from "../../data/config.js";
import type { SubsonicProvider } from "../../music/subsonic.js";
import { requirePermission } from "../middleware/requirePermission.js";
import { requireNotGuest } from "../middleware/requireNotGuest.js";

export interface AuthRouterOptions {
  youtubeProvider: MusicProvider;
  soundcloudProvider?: MusicProvider;
  streamProvider?: MusicProvider;
  jellyfinProvider?: MusicProvider;
  subsonicProvider?: Pick<SubsonicProvider, "getAuthStatus" | "testConnection">;
  logger: Logger;
  cookieStore?: CookieStore;
  config?: BotConfig;
}

export function createAuthRouter(options: AuthRouterOptions): Router {
  const {
    youtubeProvider,
    soundcloudProvider,
    streamProvider,
    jellyfinProvider,
    subsonicProvider,
    logger,
    config,
  } = options;

  const router = Router();

  function getProvider(platform?: string): MusicProvider | undefined {
    if (!platform || platform === "youtube") return youtubeProvider;
    if (platform === "soundcloud") return soundcloudProvider;
    if (platform === "stream") return streamProvider;
    if (platform === "jellyfin") return jellyfinProvider;
    return undefined;
  }

  router.get("/status", requireNotGuest, async (req, res) => {
    try {
      const platform = (typeof req.query.platform === "string" && req.query.platform) || "youtube";
      if (platform === "subsonic") {
        const status = subsonicProvider && config && isProviderEnabled(config, platform)
          ? await subsonicProvider.getAuthStatus()
          : { loggedIn: false };
        res.json({ platform, ...status });
        return;
      }
      const provider = getProvider(platform);
      if (!provider) {
        res.json({ platform, loggedIn: false });
        return;
      }
      const status = await provider.getAuthStatus();
      logger.debug({ platform, loggedIn: status.loggedIn }, "Auth status check");
      res.json({ platform: provider.platform, source: "shared", ...status });
    } catch (err) {
      const error = musicRequestError(err);
      logger.error({ err: error }, "Auth status check failed");
      res.status(500).json({ error: error.message });
    }
  });

  // Jellyfin has no QR/cookie flow — the connection is admin-configured. This
  // round-trips /System/Info so Settings can verify form values BEFORE saving.
  // Empty/missing credential fields fall back to the stored config, so a
  // masked (not re-entered) password still tests the live setup.
  router.post("/jellyfin/test", requirePermission("platform.auth"), async (req, res) => {
    const testable = jellyfinProvider as
      | (MusicProvider & {
          testConnection?: (
            candidate?: JellyfinConfig,
          ) => Promise<{ ok: boolean; serverName?: string; version?: string; error?: string }>;
        })
      | undefined;
    if (!testable?.testConnection) {
      res.status(501).json({ error: "Jellyfin provider is not configured" });
      return;
    }
    try {
      const body = (req.body ?? {}) as Partial<JellyfinConfig>;
      const stored = config?.jellyfin;
      const str = (v: unknown, fallback: string) =>
        typeof v === "string" && v.trim() !== "" ? v.trim() : fallback;
      const candidate: JellyfinConfig = {
        serverUrl: str(body.serverUrl, stored?.serverUrl ?? ""),
        authMode:
          body.authMode === "apikey" || body.authMode === "userpass"
            ? body.authMode
            : stored?.authMode ?? "userpass",
        username: str(body.username, stored?.username ?? ""),
        password: str(body.password, stored?.password ?? ""),
        apiKey: str(body.apiKey, stored?.apiKey ?? ""),
        userId: str(body.userId, stored?.userId ?? ""),
      };
      res.json(await testable.testConnection(candidate));
    } catch (err) {
      logger.error({ err }, "Jellyfin test connection failed");
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post("/subsonic/test", requirePermission("bot.manage"), async (req, res) => {
    if (!subsonicProvider || !config) {
      res.status(501).json({ error: "Subsonic provider is not configured" });
      return;
    }
    const candidate = mergeSubsonicConfig(config.subsonic, req.body ?? {});
    res.json(await subsonicProvider.testConnection(candidate));
  });

  return router;
}
