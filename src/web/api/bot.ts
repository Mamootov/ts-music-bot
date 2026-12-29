import { Router } from "express";
import { createRoomRouter } from "./room.js";
import { readRoomSettings } from "../../data/room-settings.js";
import type { BotManager } from "../../bot/manager.js";
import type {
  BotConfig,
  GuestModeConfig,
  JellyfinConfig,
  ProxyConfig,
  SubsonicConfig,
  GateableProvider,
} from "../../data/config.js";
import { saveConfig, GATEABLE_PROVIDERS, isProviderEnabled, mergeSubsonicConfig, subsonicRestUrl } from "../../data/config.js";
import type { Logger } from "../../logger.js";
import {
  normalizeAllowedGroups,
  normalizeAllowedUsers,
  type BotDatabase,
} from "../../data/database.js";
import type { AvatarStore } from "../../data/avatars.js";
import type { YtDlpRunner } from "../../music/ytdlp.js";
import { ProxyRuntime, maskProxyConfig } from "../../net/proxy.js";
import { parseServerAddress } from "../../ts-protocol/voice-endpoint.js";
import { requirePermission, requireBotAccess } from "../middleware/requirePermission.js";
import { requireNotGuest } from "../middleware/requireNotGuest.js";
import { GUEST_PERMISSION_FLAGS } from "../../data/permissions.js";

const VALID_SERVER_PROTOCOLS = new Set(["", "ts3", "ts6"]);

function parseAllowedGroupsInput(
  raw: unknown,
): { value?: number[]; error?: string } {
  if (raw === undefined) return {};
  if (!Array.isArray(raw)) {
    return { error: "allowedGroups must be an array of non-negative integers" };
  }
  const seen = new Set<number>();
  const result: number[] = [];
  for (const item of raw) {
    if (typeof item !== "number" || !Number.isInteger(item) || item < 0) {
      return { error: "allowedGroups must be an array of non-negative integers" };
    }
    if (!seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
  }
  return { value: result };
}

function parseAllowedUsersInput(
  raw: unknown,
): { value?: string[]; error?: string } {
  if (raw === undefined) return {};
  if (!Array.isArray(raw)) {
    return { error: "allowedUsers must be an array of strings" };
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      return { error: "allowedUsers must be an array of strings" };
    }
    const trimmed = item.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
  }
  return { value: result };
}

function validateServerPort(raw: unknown): { value?: number; error?: string } {
  if (raw === undefined) return {};
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1 || raw > 65535) {
    return { error: "serverPort must be an integer between 1 and 65535" };
  }
  return { value: raw };
}

function validateServerProtocol(raw: unknown): { value?: "" | "ts3" | "ts6"; error?: string } {
  if (raw === undefined) return {};
  if (typeof raw !== "string" || !VALID_SERVER_PROTOCOLS.has(raw)) {
    return { error: 'serverProtocol must be "", "ts3", or "ts6"' };
  }
  return { value: raw as "" | "ts3" | "ts6" };
}

function mergeAndValidateProxyInput(
  stored: ProxyConfig,
  raw: unknown,
): { value?: ProxyConfig; error?: string } {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "proxy must be an object" };
  }
  const input = raw as Record<string, unknown>;
  const enabled = input.enabled !== undefined ? input.enabled : stored.enabled;
  if (typeof enabled !== "boolean") {
    return { error: "proxy.enabled must be a boolean" };
  }
  const protocol = input.protocol !== undefined ? input.protocol : stored.protocol;
  if (protocol !== "http" && protocol !== "socks5") {
    return { error: 'proxy.protocol must be "http" or "socks5"' };
  }
  const host =
    input.host !== undefined
      ? typeof input.host === "string"
        ? input.host.trim()
        : null
      : stored.host;
  if (host === null) {
    return { error: "proxy.host must be a string" };
  }
  if (/[\s/\\]/.test(host) || host.includes("://")) {
    return { error: "proxy.host must be a valid hostname or IP address without a scheme" };
  }
  const port = input.port !== undefined ? input.port : stored.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    return { error: "proxy.port must be an integer between 1 and 65535" };
  }
  if (enabled && !host) {
    return { error: "proxy.host is required when proxy is enabled" };
  }
  const username =
    input.username !== undefined
      ? typeof input.username === "string"
        ? input.username.trim()
        : null
      : stored.username;
  if (username === null) {
    return { error: "proxy.username must be a string" };
  }

  let password = "";
  const identityUnchanged =
    host === stored.host && port === stored.port && username === stored.username;
  if (input.clearPassword === true) {
    password = "";
  } else if (typeof input.password === "string" && input.password.length > 0) {
    password = input.password;
  } else if (identityUnchanged) {
    password = stored.password;
  }

  return {
    value: {
      enabled,
      protocol,
      host,
      port,
      username,
      password,
    },
  };
}

export function createBotRouter(
  botManager: BotManager,
  config: BotConfig,
  configPath: string,
  logger: Logger,
  botDb: BotDatabase,
  avatarStore: AvatarStore,
  onGuestPolicyChanged?: (cfg: GuestModeConfig) => void,
  jellyfinProvider?: { configure(cfg: JellyfinConfig): void },
  subsonicProvider?: { configure(cfg: SubsonicConfig): void },
  ytDlpRunner?: Pick<YtDlpRunner, "getStatus">,
  proxyRuntime?: Pick<ProxyRuntime, "reconfigure" | "testConnectivity">,
): Router {
  const router = Router();
  router.use(createRoomRouter(botManager, botDb, config, ytDlpRunner));

  const maskedJellyfin = () => ({
    serverUrl: config.jellyfin.serverUrl,
    authMode: config.jellyfin.authMode,
    username: config.jellyfin.username,
    userId: config.jellyfin.userId,
    hasPassword: config.jellyfin.password.length > 0,
    hasApiKey: config.jellyfin.apiKey.length > 0,
  });

  const maskedSubsonic = () => ({
    serverUrl: config.subsonic.serverUrl,
    username: config.subsonic.username,
    hasPassword: config.subsonic.password.length > 0,
  });

  const maskedProxy = () => maskProxyConfig(config.proxy);

  router.get("/", (req, res) => {
    const all = botManager.getAllBots().map((b) => b.getStatus());
    const u = req.user!;
    const bots =
      u.role === "admin" || u.bots === "all"
        ? all
        : all.filter((b) => u.bots instanceof Set && u.bots.has(b.id));
    res.json({ bots });
  });

  // GET /api/bot/settings — read global bot behavior settings
  // NOTE: must be registered before "/:id" so it isn't shadowed by the param route.
  router.get("/settings", requireNotGuest, (req, res) => {
    const canManage = req.user?.role === "admin" || req.user?.capabilities?.has("bot.manage");
    res.json({
      webHost: config.webHost,
      webPort: config.webPort,
      commandPrefix: config.commandPrefix,
      idleTimeoutMinutes: config.idleTimeoutMinutes ?? 0,
      autoPauseOnEmpty: config.autoPauseOnEmpty,
      voiceDucking: config.voiceDucking,
      localAudioEnabled: config.localAudioEnabled,
      savedQueuesEnabled: config.savedQueuesEnabled,
      playKeepsQueue: config.playKeepsQueue,
      playUrlRetries: config.playUrlRetries ?? 0,
      adminGroups: config.adminGroups ?? [],
      guestMode: config.guestMode,
      proxy: maskedProxy(),
      jellyfin: maskedJellyfin(),
      subsonic: canManage ? maskedSubsonic() : undefined,
      enabledProviders: config.enabledProviders,
      defaultPlatform: config.defaultPlatform,
    });
  });

  // POST /api/bot/settings — update global bot behavior settings
  router.post("/settings", requirePermission("bot.manage"), async (req, res) => {
    // Only admins can change guest policy. Reject mixed requests before applying any settings.
    if (req.body?.guestMode !== undefined && req.user?.role !== "admin") {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    const sub = req.body?.subsonic;
    const subsonic = sub && typeof sub === "object" && !Array.isArray(sub)
      ? mergeSubsonicConfig(config.subsonic, sub)
      : undefined;
    const ep = req.body?.enabledProviders;
    const wasSubsonicEnabled = isProviderEnabled(config, "subsonic");
    const subsonicEnabled = Array.isArray(ep) ? ep.includes("subsonic") : wasSubsonicEnabled;
    const connectionChanged = subsonic && (subsonic.serverUrl !== config.subsonic.serverUrl ||
      subsonic.username !== config.subsonic.username || subsonic.password !== config.subsonic.password);
    if (subsonic?.serverUrl && !subsonicRestUrl(subsonic.serverUrl)) {
      res.status(400).json({ error: "Enter a valid Subsonic HTTP(S) server URL" });
      return;
    }
    if (subsonicEnabled && (subsonic || !wasSubsonicEnabled)) {
      const connection = subsonic ?? config.subsonic;
      if (!subsonicRestUrl(connection.serverUrl) || !connection.username || !connection.password) {
        res.status(400).json({ error: "Enabling Subsonic requires server URL, username, and password" });
        return;
      }
    }

    const {
      webHost,
      webPort,
      commandPrefix,
      proxy,
      idleTimeoutMinutes,
      autoPauseOnEmpty,
      localAudioEnabled,
      voiceDucking,
      guestMode,
      adminGroups,
      playUrlRetries,
    } = req.body;

    let commandPrefixChanged = false;
    let nextCommandPrefix = config.commandPrefix;
    if (commandPrefix !== undefined) {
      if (
        typeof commandPrefix !== "string" ||
        commandPrefix.trim().length < 1 ||
        commandPrefix.trim().length > 8 ||
        /\s/.test(commandPrefix.trim())
      ) {
        res.status(400).json({ error: "commandPrefix must be 1-8 non-whitespace characters" });
        return;
      }
      nextCommandPrefix = commandPrefix.trim();
      if (nextCommandPrefix !== config.commandPrefix) commandPrefixChanged = true;
    }

    let webBindChanged = false;
    let nextWebHost = config.webHost;
    let nextWebPort = config.webPort;
    if (webHost !== undefined) {
      if (typeof webHost !== "string" || !webHost.trim()) {
        res.status(400).json({ error: "webHost must be a non-empty string" });
        return;
      }
      nextWebHost = webHost.trim();
      if (nextWebHost !== config.webHost) webBindChanged = true;
    }
    if (webPort !== undefined) {
      if (typeof webPort !== "number" || !Number.isInteger(webPort) || webPort < 1 || webPort > 65535) {
        res.status(400).json({ error: "webPort must be an integer between 1 and 65535" });
        return;
      }
      nextWebPort = webPort;
      if (nextWebPort !== config.webPort) webBindChanged = true;
    }

    let nextProxy = config.proxy;
    if (proxy !== undefined) {
      const mergedProxy = mergeAndValidateProxyInput(config.proxy, proxy);
      if (mergedProxy.error || !mergedProxy.value) {
        res.status(400).json({ error: mergedProxy.error ?? "Invalid proxy configuration" });
        return;
      }
      nextProxy = mergedProxy.value;
    }

    const hasIdle = idleTimeoutMinutes !== undefined;
    if (hasIdle && (typeof idleTimeoutMinutes !== "number" || idleTimeoutMinutes < 0)) {
      res.status(400).json({ error: "idleTimeoutMinutes must be a non-negative number" });
      return;
    }

    const hasAutoPause = typeof autoPauseOnEmpty === "boolean";
    const hasLocalAudioEnabled = typeof localAudioEnabled === "boolean";
    const hasPlayUrlRetries = playUrlRetries !== undefined;
    if (
      hasPlayUrlRetries &&
      (typeof playUrlRetries !== "number" ||
        !Number.isInteger(playUrlRetries) ||
        playUrlRetries < 0 ||
        playUrlRetries > 5)
    ) {
      res.status(400).json({ error: "playUrlRetries must be an integer 0-5" });
      return;
    }

    const changes: Partial<BotConfig> = {};
    if (webHost !== undefined) changes.webHost = nextWebHost;
    if (webPort !== undefined) changes.webPort = nextWebPort;
    if (commandPrefix !== undefined) changes.commandPrefix = nextCommandPrefix;
    if (proxy !== undefined) changes.proxy = nextProxy;
    if (hasIdle) changes.idleTimeoutMinutes = idleTimeoutMinutes;
    if (hasAutoPause) changes.autoPauseOnEmpty = autoPauseOnEmpty;
    if (hasLocalAudioEnabled) changes.localAudioEnabled = localAudioEnabled;
    if (hasPlayUrlRetries) changes.playUrlRetries = playUrlRetries;

    const nextVoiceDucking = { ...config.voiceDucking };
    const hasVoiceDucking =
      voiceDucking !== null &&
      typeof voiceDucking === "object" &&
      !Array.isArray(voiceDucking);
    if (hasVoiceDucking) {
      if (typeof voiceDucking.enabled === "boolean") {
        nextVoiceDucking.enabled = voiceDucking.enabled;
      }
      if (
        typeof voiceDucking.volumePercent === "number" &&
        Number.isFinite(voiceDucking.volumePercent) &&
        voiceDucking.volumePercent >= 0 &&
        voiceDucking.volumePercent <= 100
      ) {
        nextVoiceDucking.volumePercent = voiceDucking.volumePercent;
      }
    }

    if (typeof req.body.savedQueuesEnabled === "boolean") {
      changes.savedQueuesEnabled = req.body.savedQueuesEnabled;
    }
    if (typeof req.body.playKeepsQueue === "boolean") {
      changes.playKeepsQueue = req.body.playKeepsQueue;
    }

    const gm = { ...config.guestMode, permissions: { ...config.guestMode.permissions } };
    const hasGuestMode = guestMode !== undefined && guestMode !== null && typeof guestMode === "object";
    if (hasGuestMode) {
      if (typeof guestMode.enabled === "boolean") gm.enabled = guestMode.enabled;
      if (guestMode.bots === "all") {
        gm.bots = "all";
      } else if (Array.isArray(guestMode.bots)) {
        gm.bots = guestMode.bots.filter((id: unknown): id is string => typeof id === "string");
      }
      if (guestMode.permissions && typeof guestMode.permissions === "object") {
        for (const f of GUEST_PERMISSION_FLAGS) {
          if (typeof guestMode.permissions[f] === "boolean") {
            gm.permissions[f] = guestMode.permissions[f];
          } else if (f === "uploadLocalAudio" && Object.hasOwn(guestMode.permissions, f)) {
            gm.permissions[f] = false;
          }
        }
      }
    }

    if (Array.isArray(adminGroups)) {
      changes.adminGroups = adminGroups.filter(
        (g: unknown): g is number =>
          typeof g === "number" && Number.isInteger(g) && g >= 0,
      );
    }

    const nextJellyfin = { ...config.jellyfin };
    const jf = req.body?.jellyfin;
    if (jf && typeof jf === "object") {
      const t = nextJellyfin;
      if (typeof jf.serverUrl === "string") {
        t.serverUrl = jf.serverUrl.trim().replace(/\/+$/, "");
      }
      if (jf.authMode === "userpass" || jf.authMode === "apikey") t.authMode = jf.authMode;
      if (typeof jf.username === "string") t.username = jf.username;
      if (typeof jf.password === "string" && jf.password.length > 0) t.password = jf.password;
      if (typeof jf.apiKey === "string" && jf.apiKey.length > 0) t.apiKey = jf.apiKey;
      if (typeof jf.userId === "string") t.userId = jf.userId;
    }

    const enabledProviders = Array.isArray(ep)
      ? ep.filter((p: unknown): p is GateableProvider => (GATEABLE_PROVIDERS as readonly string[]).includes(p as string))
      : config.enabledProviders;

    let defaultPlatform = config.defaultPlatform && enabledProviders.includes(config.defaultPlatform)
      ? config.defaultPlatform : null;
    const dp = req.body.defaultPlatform;
    if (dp === null || dp === "") {
      defaultPlatform = null;
    } else if (typeof dp === "string" && enabledProviders.includes(dp as GateableProvider)) {
      defaultPlatform = dp as GateableProvider;
    }

    changes.enabledProviders = enabledProviders;
    changes.defaultPlatform = defaultPlatform;
    if (subsonic) changes.subsonic = subsonic;
    try {
      saveConfig(configPath, {
        ...config, ...changes, guestMode: gm, voiceDucking: nextVoiceDucking,
        jellyfin: nextJellyfin,
      });
    } catch (err) {
      logger.error({ err }, "Failed to save bot settings");
      res.status(500).json({ error: "Failed to save bot settings" });
      return;
    }

    Object.assign(config, changes);
    const { permissions, ...policy } = gm;
    Object.assign(config.guestMode, policy);
    Object.assign(config.guestMode.permissions, permissions);
    Object.assign(config.voiceDucking, nextVoiceDucking);
    Object.assign(config.jellyfin, nextJellyfin);
    if (connectionChanged || wasSubsonicEnabled !== subsonicEnabled) {
      subsonicProvider?.configure(config.subsonic);
    }

    if (jf && typeof jf === "object") {
      jellyfinProvider?.configure(config.jellyfin);
    }

    if (hasGuestMode) {
      onGuestPolicyChanged?.(config.guestMode);
    }

    if (proxy !== undefined && proxyRuntime) {
      try {
        await proxyRuntime.reconfigure(config.proxy);
      } catch (err) {
        logger.warn({ err }, "Failed to reconfigure live proxy runtime");
      }
    }

    for (const bot of botManager.getAllBots()) {
      if (wasSubsonicEnabled && (!subsonicEnabled || connectionChanged)) bot.invalidateSubsonicPlayback();
      if (hasIdle) bot.updateIdleTimeout(config.idleTimeoutMinutes);
      if (hasAutoPause) bot.updateAutoPause(config.autoPauseOnEmpty);
      if (hasVoiceDucking) bot.updateVoiceDucking(config.voiceDucking);
      if (commandPrefixChanged) bot.onCommandPrefixChanged?.();
      if (typeof req.body.savedQueuesEnabled === "boolean" || Array.isArray(req.body.enabledProviders) || hasLocalAudioEnabled) {
        bot.updateRoomSettings?.(readRoomSettings(botDb, bot.id));
      }
    }

    res.json({
      webHost: config.webHost,
      webPort: config.webPort,
      commandPrefix: config.commandPrefix,
      ...(webBindChanged ? { restartRequired: true } : {}),
      idleTimeoutMinutes: config.idleTimeoutMinutes ?? 0,
      autoPauseOnEmpty: config.autoPauseOnEmpty,
      voiceDucking: config.voiceDucking,
      localAudioEnabled: config.localAudioEnabled,
      savedQueuesEnabled: config.savedQueuesEnabled,
      playKeepsQueue: config.playKeepsQueue,
      playUrlRetries: config.playUrlRetries ?? 0,
      adminGroups: config.adminGroups ?? [],
      guestMode: config.guestMode,
      proxy: maskedProxy(),
      jellyfin: maskedJellyfin(),
      subsonic: maskedSubsonic(),
      enabledProviders: config.enabledProviders,
      defaultPlatform: config.defaultPlatform,
    });
  });

  // POST /api/bot/settings/proxy/test — probe proxy connectivity without mutating saved config
  router.post("/settings/proxy/test", requirePermission("bot.manage"), async (req, res) => {
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    const merged = mergeAndValidateProxyInput(config.proxy, { ...body, enabled: true });
    if (merged.error || !merged.value) {
      res.status(200).json({ ok: false, error: merged.error ?? "Invalid proxy configuration" });
      return;
    }

    try {
      if (proxyRuntime) {
        const result = await proxyRuntime.testConnectivity(merged.value);
        res.json(result);
        return;
      }
      const tempRuntime = new ProxyRuntime(config.proxy, { logger });
      try {
        const result = await tempRuntime.testConnectivity(merged.value);
        res.json(result);
      } finally {
        await tempRuntime.stop();
      }
    } catch (err) {
      logger.warn({ err }, "Proxy connectivity test failed");
      res.json({ ok: false, error: (err as Error).message || "Proxy test failed" });
    }
  });

  router.get("/:id", requireBotAccess("id"), (req, res) => {
    const bot = botManager.getBot(req.params.id);
    if (!bot) {
      res.status(404).json({ error: "Bot not found" });
      return;
    }
    res.json(bot.getStatus());
  });

  router.get("/:id/channels", requirePermission("bot.manage"), requireBotAccess("id"), async (req, res) => {
    const bot = botManager.getBot(req.params.id);
    if (!bot) {
      res.status(404).json({ error: "Bot not found" });
      return;
    }
    const status = bot.getStatus();
    if (!status.connected) {
      res.json({
        connected: false,
        currentChannelId: status.channelId ?? null,
        currentChannelName: status.channelName ?? null,
        channels: [],
      });
      return;
    }
    try {
      const channels = typeof bot.listChannels === "function" ? await bot.listChannels() : [];
      res.json({
        connected: true,
        currentChannelId: status.channelId ?? null,
        currentChannelName: status.channelName ?? null,
        channels,
      });
    } catch (err) {
      logger.warn({ err, botId: req.params.id }, "Failed to list channels");
      res.status(502).json({ error: "Failed to list TeamSpeak channels" });
    }
  });

  router.post("/:id/channel", requirePermission("bot.manage"), requireBotAccess("id"), async (req, res) => {
    const bot = botManager.getBot(req.params.id);
    if (!bot) {
      res.status(404).json({ error: "Bot not found" });
      return;
    }
    const rawId = typeof req.body?.channelId === "string" ? req.body.channelId.trim() : "";
    const rawName = typeof req.body?.channelName === "string" ? req.body.channelName.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : undefined;
    const target = rawId || rawName;
    if (!target) {
      res.status(400).json({ error: "channelId or channelName is required" });
      return;
    }
    if (typeof bot.isConnected === "function" && !bot.isConnected()) {
      res.status(409).json({ error: "Bot is not connected to TeamSpeak" });
      return;
    }
    try {
      await bot.joinChannel(target, password || undefined);
      const status = bot.getStatus();
      res.json({
        ok: true,
        channelId: status.channelId ?? null,
        channelName: status.channelName ?? null,
      });
    } catch (err) {
      logger.warn({ err, botId: req.params.id, target }, "Failed to move bot channel");
      res.status(400).json({ error: (err as Error).message || "Failed to join channel" });
    }
  });

  router.get("/:id/config", requirePermission("bot.manage"), requireBotAccess("id"), (req, res) => {
    const saved = botManager.getBotConfig(req.params.id);
    if (!saved) {
      res.status(404).json({ error: "Bot config not found" });
      return;
    }
    const {
      ts6ApiKey,
      serverPassword,
      channelPassword,
      identity: _identity,
      ...safe
    } = saved as unknown as Record<string, unknown>;
    res.json({
      ...safe,
      hasTs6ApiKey: typeof ts6ApiKey === "string" && ts6ApiKey.length > 0,
      hasServerPassword: typeof serverPassword === "string" && serverPassword.length > 0,
      hasChannelPassword: typeof channelPassword === "string" && channelPassword.length > 0,
      allowedGroups: normalizeAllowedGroups(saved.allowedGroups),
      allowedUsers: normalizeAllowedUsers(saved.allowedUsers),
    });
  });

  router.get("/:id/avatar", requirePermission("bot.manage"), requireBotAccess("id"), (req, res) => {
    const path = botDb.getCustomAvatarPath(req.params.id);
    if (!path) {
      res.status(404).end();
      return;
    }
    const buf = avatarStore.read(path);
    if (!buf) {
      res.status(404).end();
      return;
    }
    const ext = path.split(".").pop() ?? "";
    const mime = ext === "png"
      ? "image/png"
      : ext === "webp"
        ? "image/webp"
        : "image/jpeg";
    res.set("Content-Type", mime);
    res.set("Cache-Control", "no-cache");
    res.send(buf);
  });

  router.put("/:id/avatar", requirePermission("bot.manage"), requireBotAccess("id"), (req, res) => {
    const exists =
      botManager.getBot(req.params.id) ||
      botDb.getBotInstances().some((b) => b.id === req.params.id);
    if (!exists) {
      res.status(404).json({ error: "Bot not found" });
      return;
    }
    const { dataUrl } = req.body as { dataUrl?: string };
    if (typeof dataUrl !== "string") {
      res.status(400).json({ error: "dataUrl required" });
      return;
    }
    const m = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(dataUrl);
    if (!m) {
      res.status(400).json({ error: "dataUrl must be image/png|jpeg|webp base64" });
      return;
    }
    const mime = m[1] as string;
    const buf = Buffer.from(m[2] ?? "", "base64");
    if (buf.length === 0) {
      res.status(400).json({ error: "empty image" });
      return;
    }
    if (buf.length > 200 * 1024) {
      res.status(413).json({ error: "avatar exceeds 200KB limit" });
      return;
    }
    const rel = avatarStore.write(req.params.id, mime, buf);
    botDb.setCustomAvatarPath(req.params.id, rel);
    botManager.getBot(req.params.id)?.getProfileManager().setCustomAvatar(buf);
    res.json({ path: rel });
  });

  router.delete("/:id/avatar", requirePermission("bot.manage"), requireBotAccess("id"), (req, res) => {
    const path = botDb.getCustomAvatarPath(req.params.id);
    if (path) avatarStore.remove(path);
    botDb.setCustomAvatarPath(req.params.id, null);
    botManager.getBot(req.params.id)?.getProfileManager().setCustomAvatar(null);
    res.status(204).end();
  });

  router.post("/", requirePermission("bot.manage"), async (req, res) => {
    try {
      const {
        name,
        serverAddress,
        serverPort,
        nickname,
        defaultChannel,
        channelId,
        channelPassword,
        serverPassword,
        serverProtocol,
        ts6ApiKey,
        autoStart,
        allowedGroups,
        allowedUsers,
      } = req.body ?? {};
      if (
        typeof name !== "string" || !name.trim() ||
        typeof serverAddress !== "string" || !serverAddress.trim() ||
        typeof nickname !== "string" || !nickname.trim()
      ) {
        res
          .status(400)
          .json({ error: "name, serverAddress, and nickname are required" });
        return;
      }
      const portCheck = validateServerPort(serverPort);
      if (portCheck.error) {
        res.status(400).json({ error: portCheck.error });
        return;
      }
      const protoCheck = validateServerProtocol(serverProtocol);
      if (protoCheck.error) {
        res.status(400).json({ error: protoCheck.error });
        return;
      }
      if (autoStart !== undefined && typeof autoStart !== "boolean") {
        res.status(400).json({ error: "autoStart must be a boolean" });
        return;
      }
      const groupsCheck = parseAllowedGroupsInput(allowedGroups);
      if (groupsCheck.error) {
        res.status(400).json({ error: groupsCheck.error });
        return;
      }
      const usersCheck = parseAllowedUsersInput(allowedUsers);
      if (usersCheck.error) {
        res.status(400).json({ error: usersCheck.error });
        return;
      }
      const parsedAddress = parseServerAddress(serverAddress, portCheck.value ?? 9987);
      if (!parsedAddress.host) {
        res.status(400).json({ error: "serverAddress must be a valid hostname, IP, or server nickname" });
        return;
      }
      const bot = await botManager.createBot({
        name: name.trim(),
        serverAddress: parsedAddress.host,
        serverPort: parsedAddress.hasExplicitPort ? parsedAddress.port : (portCheck.value ?? 9987),
        nickname: nickname.trim(),
        defaultChannel: typeof defaultChannel === "string" ? defaultChannel.trim() : undefined,
        channelId: typeof channelId === "string" ? channelId.trim() : undefined,
        channelPassword: typeof channelPassword === "string" ? channelPassword : undefined,
        serverPassword: typeof serverPassword === "string" ? serverPassword : undefined,
        serverProtocol: protoCheck.value,
        ts6ApiKey: typeof ts6ApiKey === "string" ? ts6ApiKey : undefined,
        autoStart: autoStart ?? false,
        allowedGroups: groupsCheck.value ?? [],
        allowedUsers: usersCheck.value ?? [],
      });
      res.status(201).json(bot.getStatus());
    } catch (err) {
      logger.error({ err }, "Failed to create bot");
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.put("/:id", requirePermission("bot.manage"), requireBotAccess("id"), async (req, res) => {
    try {
      const bot = botManager.getBot(req.params.id);
      if (!bot) {
        res.status(404).json({ error: "Bot not found" });
        return;
      }
      const {
        name,
        serverAddress,
        serverPort,
        nickname,
        defaultChannel,
        channelId,
        channelPassword,
        clearChannelPassword,
        serverPassword,
        clearServerPassword,
        serverProtocol,
        ts6ApiKey,
        clearTs6ApiKey,
        autoStart,
        allowedGroups,
        allowedUsers,
      } = req.body ?? {};
      if (name !== undefined && (typeof name !== "string" || !name.trim())) {
        res.status(400).json({ error: "name must be a non-empty string" });
        return;
      }
      if (serverAddress !== undefined && (typeof serverAddress !== "string" || !serverAddress.trim())) {
        res.status(400).json({ error: "serverAddress must be a non-empty string" });
        return;
      }
      if (nickname !== undefined && (typeof nickname !== "string" || !nickname.trim())) {
        res.status(400).json({ error: "nickname must be a non-empty string" });
        return;
      }
      const portCheck = validateServerPort(serverPort);
      if (portCheck.error) {
        res.status(400).json({ error: portCheck.error });
        return;
      }
      const protoCheck = validateServerProtocol(serverProtocol);
      if (protoCheck.error) {
        res.status(400).json({ error: protoCheck.error });
        return;
      }
      if (autoStart !== undefined && typeof autoStart !== "boolean") {
        res.status(400).json({ error: "autoStart must be a boolean" });
        return;
      }
      const groupsCheck = parseAllowedGroupsInput(allowedGroups);
      if (groupsCheck.error) {
        res.status(400).json({ error: groupsCheck.error });
        return;
      }
      const usersCheck = parseAllowedUsersInput(allowedUsers);
      if (usersCheck.error) {
        res.status(400).json({ error: usersCheck.error });
        return;
      }
      const parsedAddress =
        typeof serverAddress === "string"
          ? parseServerAddress(serverAddress, portCheck.value ?? 9987)
          : null;
      if (parsedAddress && !parsedAddress.host) {
        res.status(400).json({ error: "serverAddress must be a valid hostname, IP, or server nickname" });
        return;
      }
      const updateResult = botManager.updateBot(req.params.id, {
        name: typeof name === "string" ? name.trim() : undefined,
        serverAddress: parsedAddress ? parsedAddress.host : undefined,
        serverPort: parsedAddress?.hasExplicitPort ? parsedAddress.port : portCheck.value,
        nickname: typeof nickname === "string" ? nickname.trim() : undefined,
        defaultChannel: typeof defaultChannel === "string" ? defaultChannel.trim() : undefined,
        channelId: typeof channelId === "string" ? channelId.trim() : undefined,
        channelPassword: typeof channelPassword === "string" && channelPassword.length > 0 ? channelPassword : undefined,
        clearChannelPassword: clearChannelPassword === true,
        serverPassword: typeof serverPassword === "string" && serverPassword.length > 0 ? serverPassword : undefined,
        clearServerPassword: clearServerPassword === true,
        serverProtocol: protoCheck.value,
        ts6ApiKey: typeof ts6ApiKey === "string" && ts6ApiKey.length > 0 ? ts6ApiKey : undefined,
        clearTs6ApiKey: clearTs6ApiKey === true,
        autoStart,
        allowedGroups: groupsCheck.value,
        allowedUsers: usersCheck.value,
      });
      // When the bot is already connected and the user changed channel settings without
      // changing server/nickname/protocol, move it into the target channel immediately.
      let moved: boolean | undefined;
      let moveError: string | undefined;
      if (
        updateResult?.channelChanged &&
        !updateResult.reconnectRequired &&
        updateResult.targetChannel &&
        typeof bot.isConnected === "function" &&
        bot.isConnected() &&
        typeof bot.joinChannel === "function"
      ) {
        try {
          await bot.joinChannel(
            updateResult.targetChannel,
            updateResult.channelPassword || undefined,
          );
          moved = true;
        } catch (err) {
          moved = false;
          moveError = (err as Error).message || "Failed to move to channel";
          logger.warn({ err, botId: req.params.id, targetChannel: updateResult.targetChannel }, "Live channel move failed after bot update");
        }
      }
      res.json({
        success: true,
        ...(moved !== undefined ? { moved } : {}),
        ...(moveError ? { moveError } : {}),
      });
    } catch (err) {
      logger.error({ err }, "Failed to update bot");
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.delete("/:id", requirePermission("bot.manage"), requireBotAccess("id"), async (req, res) => {
    try {
      await botManager.removeBot(req.params.id);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post("/:id/start", requirePermission("bot.manage"), requireBotAccess("id"), async (req, res) => {
    try {
      await botManager.startBot(req.params.id);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post("/:id/stop", requirePermission("bot.manage"), requireBotAccess("id"), (req, res) => {
    try {
      botManager.stopBot(req.params.id);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  return router;
}
