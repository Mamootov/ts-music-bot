import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import {
  BotInstance,
  type BotInstanceOptions,
} from "./instance.js";
import type { MusicProvider } from "../music/provider.js";
import type { SubsonicProvider } from "../music/subsonic.js";
import {
  normalizeAllowedGroups,
  normalizeAllowedUsers,
  type BotDatabase,
  type BotInstance as SavedBotInstance,
} from "../data/database.js";
import { saveConfig, type BotConfig } from "../data/config.js";
import type { Logger } from "../logger.js";
import type { ServerProtocol } from "../ts-protocol/client.js";
import type { AvatarStore } from "../data/avatars.js";
import type { PermissionStore } from "../data/permissions.js";
import { ManagedVoiceClientRegistry } from "./managed-voice-clients.js";
import { formatConnectionError } from "./connection-errors.js";
import type { ProxyRuntime } from "../net/proxy.js";
import type { SpotifyBridge } from "../music/spotify-bridge.js";

/**
 * Run bot.connect() with a hard deadline. If the handshake hangs (e.g. the
 * server silently drops the connection after initivexpand2), we tear the
 * instance down instead of waiting for the library's 60s idle timeout, so
 * the HTTP /start call returns promptly and the UI doesn't lock up.
 */
async function connectWithTimeout(
  bot: BotInstance,
  ms: number,
  logger: Logger,
  context?: { host?: string; port?: number },
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`connect timeout after ${ms}ms`)),
      ms
    );
  });
  try {
    await Promise.race([bot.connect(), timeout]);
  } catch (err) {
    const formatted = formatConnectionError(err, context);
    logger.warn(
      { err: formatted, botId: bot.id },
      "Connect failed or timed out — tearing down instance"
    );
    try {
      bot.disconnect();
    } catch {
      // ignore teardown errors
    }
    throw formatted;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface CreateBotParams {
  name: string;
  serverAddress: string;
  serverPort: number;
  queryPort?: number;
  nickname: string;
  defaultChannel?: string;
  channelId?: string;
  channelPassword?: string;
  autoStart?: boolean;
  /** Force TS3 or TS6 protocol; omit, "", or "unknown" for auto-detect. */
  serverProtocol?: ServerProtocol | "";
  /** API key for TS6 HTTP Query (port 10080/10443). */
  ts6ApiKey?: string;
  /** Password required to join the TS server. */
  serverPassword?: string;
  /** TeamSpeak Server Group IDs allowed to control this bot via poke. */
  allowedGroups?: number[];
  /** TeamSpeak client UIDs allowed to control this bot via poke. */
  allowedUsers?: string[];
}

export interface UpdateBotParams extends Partial<CreateBotParams> {
  clearChannelPassword?: boolean;
  clearServerPassword?: boolean;
  clearTs6ApiKey?: boolean;
}

export interface BotManagerOptions {
  youtubeProvider: MusicProvider;
  soundcloudProvider?: MusicProvider;
  streamProvider?: MusicProvider;
  localProvider?: MusicProvider;
  jellyfinProvider?: MusicProvider;
  subsonicProvider?: SubsonicProvider;
  database: BotDatabase;
  config: BotConfig;
  logger: Logger;
  avatarStore: AvatarStore;
  permissions: PermissionStore;
  configPath: string;
  proxyRuntime?: ProxyRuntime;
  spotifyBridge?: SpotifyBridge;
}

export class BotManager extends EventEmitter {
  private bots = new Map<string, BotInstance>();
  private readonly managedVoiceClients = new ManagedVoiceClientRegistry();
  private youtubeProvider: MusicProvider;
  private soundcloudProvider?: MusicProvider;
  private streamProvider?: MusicProvider;
  private localProvider?: MusicProvider;
  private jellyfinProvider?: MusicProvider;
  private readonly subsonicProvider?: SubsonicProvider;
  private database: BotDatabase;
  private config: BotConfig;
  private logger: Logger;
  private avatarStore: AvatarStore;
  private permissions: PermissionStore;
  private configPath: string;
  private proxyRuntime?: ProxyRuntime;
  private spotifyBridge?: SpotifyBridge;

  constructor(options: BotManagerOptions) {
    super();
    this.youtubeProvider = options.youtubeProvider;
    this.soundcloudProvider = options.soundcloudProvider;
    this.streamProvider = options.streamProvider;
    this.localProvider = options.localProvider;
    this.jellyfinProvider = options.jellyfinProvider;
    this.subsonicProvider = options.subsonicProvider;
    // Let the local provider see which uploads are still referenced by any
    // bot's queue, so it never deletes a file another queue/bot still needs.
    const referenceable = this.localProvider as Partial<{
      setInUseResolver: (resolver: () => Set<string>) => void;
    }> | undefined;
    referenceable?.setInUseResolver?.(() => this.getReferencedLocalSongIds());
    this.database = options.database;
    this.config = options.config;
    this.logger = options.logger;
    this.avatarStore = options.avatarStore;
    this.permissions = options.permissions;
    this.configPath = options.configPath;
    this.proxyRuntime = options.proxyRuntime;
    this.spotifyBridge = options.spotifyBridge;
  }

  private buildBotInstance(
    id: string,
    name: string,
    tsOptions: BotInstanceOptions["tsOptions"],
    allowedGroups?: number[],
    allowedUsers?: string[],
  ): BotInstance {
    return new BotInstance({
      id,
      name,
      tsOptions,
      youtubeProvider: this.youtubeProvider,
      soundcloudProvider: this.soundcloudProvider,
      streamProvider: this.streamProvider,
      localProvider: this.localProvider,
      jellyfinProvider: this.jellyfinProvider,
      subsonicProvider: this.subsonicProvider,
      database: this.database,
      config: this.config,
      logger: this.logger,
      avatarStore: this.avatarStore,
      managedVoiceClients: this.managedVoiceClients,
      allowedGroups: normalizeAllowedGroups(allowedGroups),
      allowedUsers: normalizeAllowedUsers(allowedUsers),
      proxyRuntime: this.proxyRuntime,
      spotifyBridge: this.spotifyBridge,
    });
  }

  async createBot(params: CreateBotParams): Promise<BotInstance> {
    const id = crypto.randomUUID();
    const allowedGroups = normalizeAllowedGroups(params.allowedGroups);
    const allowedUsers = normalizeAllowedUsers(params.allowedUsers);

    const defaultChannel = params.defaultChannel?.trim() ?? "";
    const channelId = params.channelId?.trim() ?? "";

    const bot = this.buildBotInstance(
      id,
      params.name,
      {
        host: params.serverAddress,
        port: params.serverPort,
        queryPort: params.queryPort ?? (params.serverProtocol === "ts6" ? 10080 : 10011),
        nickname: params.nickname,
        defaultChannel: defaultChannel || undefined,
        channelId: channelId || undefined,
        channelPassword: params.channelPassword,
        serverPassword: params.serverPassword,
        serverProtocol: (params.serverProtocol || undefined) as ServerProtocol | undefined,
        ts6ApiKey: params.ts6ApiKey,
      },
      allowedGroups,
      allowedUsers,
    );

    this.bots.set(id, bot);
    this.emit("botInstance", bot);

    this.database.saveBotInstance({
      id,
      name: params.name,
      serverAddress: params.serverAddress,
      serverPort: params.serverPort,
      nickname: params.nickname,
      defaultChannel,
      channelId,
      channelPassword: params.channelPassword ?? "",
      autoStart: params.autoStart ?? false,
      serverProtocol: params.serverProtocol ?? "",
      ts6ApiKey: params.ts6ApiKey ?? "",
      serverPassword: params.serverPassword ?? "",
      allowedGroups,
      allowedUsers,
    });

    this.logger.info({ botId: id, name: params.name }, "Bot instance created");
    return bot;
  }

  async removeBot(id: string): Promise<void> {
    const bot = this.bots.get(id);
    if (bot) {
      bot.disconnect();
      this.bots.delete(id);
    }
    this.database.deleteBotInstance(id);
    this.permissions.pruneBot(id);
    // Prune the deleted bot from the guest scope allow-list (mirrors permissions.pruneBot).
    if (Array.isArray(this.config.guestMode.bots) && this.config.guestMode.bots.includes(id)) {
      this.config.guestMode.bots = this.config.guestMode.bots.filter((b) => b !== id);
      saveConfig(this.configPath, this.config);
    }
    this.emit("botInstanceRemoved", id);
    this.logger.info({ botId: id }, "Bot instance removed");
  }

  updateBot(id: string, params: UpdateBotParams): {
    channelChanged: boolean;
    reconnectRequired: boolean;
    targetChannel: string;
    channelPassword: string;
  } {
    const instances = this.database.getBotInstances();
    const existing = instances.find((i) => i.id === id);
    if (!existing) throw new Error(`Bot ${id} not found`);

    const allowedGroups = params.allowedGroups !== undefined
      ? normalizeAllowedGroups(params.allowedGroups)
      : normalizeAllowedGroups(existing.allowedGroups);
    const allowedUsers = params.allowedUsers !== undefined
      ? normalizeAllowedUsers(params.allowedUsers)
      : normalizeAllowedUsers(existing.allowedUsers);

    const nextServerAddress = params.serverAddress ?? existing.serverAddress;
    const nextServerPort = params.serverPort ?? existing.serverPort;
    const nextNickname = params.nickname ?? existing.nickname;
    const nextDefaultChannel = params.defaultChannel !== undefined
      ? params.defaultChannel.trim()
      : existing.defaultChannel;
    const nextChannelId = params.channelId !== undefined
      ? params.channelId.trim()
      : existing.channelId;
    const nextChannelPassword = params.clearChannelPassword === true
      ? ""
      : typeof params.channelPassword === "string" && params.channelPassword.length > 0
        ? params.channelPassword
        : existing.channelPassword;
    const nextServerProtocol = params.serverProtocol ?? existing.serverProtocol;
    const nextServerPassword = params.clearServerPassword === true
      ? ""
      : typeof params.serverPassword === "string" && params.serverPassword.length > 0
        ? params.serverPassword
        : existing.serverPassword;
    const nextTs6ApiKey = params.clearTs6ApiKey === true
      ? ""
      : typeof params.ts6ApiKey === "string" && params.ts6ApiKey.length > 0
        ? params.ts6ApiKey
        : existing.ts6ApiKey;

    const reconnectRequired =
      nextServerAddress !== existing.serverAddress ||
      nextServerPort !== existing.serverPort ||
      nextNickname !== existing.nickname ||
      nextServerProtocol !== existing.serverProtocol ||
      nextServerPassword !== existing.serverPassword;

    const channelPasswordSubmitted =
      typeof params.channelPassword === "string" && params.channelPassword.length > 0;
    const channelChanged =
      nextDefaultChannel !== existing.defaultChannel ||
      nextChannelId !== existing.channelId ||
      nextChannelPassword !== existing.channelPassword ||
      channelPasswordSubmitted;

    this.database.saveBotInstance({
      ...existing,
      name: params.name ?? existing.name,
      serverAddress: nextServerAddress,
      serverPort: nextServerPort,
      nickname: nextNickname,
      defaultChannel: nextDefaultChannel,
      channelId: nextChannelId,
      channelPassword: nextChannelPassword,
      autoStart: params.autoStart ?? existing.autoStart,
      serverProtocol: nextServerProtocol,
      ts6ApiKey: nextTs6ApiKey,
      serverPassword: nextServerPassword,
      allowedGroups,
      allowedUsers,
    });
    // Update in-memory name and poke allow-lists immediately
    const bot = this.bots.get(id);
    if (bot) {
      if (params.name) {
        bot.name = params.name;
      }
      if (params.allowedGroups !== undefined || params.allowedUsers !== undefined) {
        bot.updateAllowLists(allowedGroups, allowedUsers);
      }
    }
    this.logger.info({ botId: id, channelChanged, reconnectRequired }, "Bot instance config updated");
    return {
      channelChanged,
      reconnectRequired,
      targetChannel: nextChannelId || nextDefaultChannel,
      channelPassword: nextChannelPassword,
    };
  }

  getBotConfig(id: string): SavedBotInstance | undefined {
    return this.database.getBotInstances().find((i) => i.id === id);
  }

  getBot(id: string): BotInstance | undefined {
    return this.bots.get(id);
  }

  getAllBots(): BotInstance[] {
    return Array.from(this.bots.values());
  }

  /** Local upload ids still referenced by any bot's live queue or persisted
   *  history, favorites, saved queues, and queue snapshots. The local provider
   *  uses this to avoid deleting a file that can still be replayed or restored. */
  getReferencedLocalSongIds(): Set<string> {
    const ids = new Set<string>();
    for (const bot of this.bots.values()) {
      for (const song of bot.getQueueManager().list()) {
        if (song.platform === "local") ids.add(song.id);
      }
    }
    if (typeof this.database?.getReferencedLocalSongIds === "function") {
      for (const id of this.database.getReferencedLocalSongIds()) {
        ids.add(id);
      }
    }
    return ids;
  }

  async startBot(id: string): Promise<void> {
    const oldBot = this.bots.get(id);
    if (!oldBot) throw new Error(`Bot ${id} not found`);

    oldBot.disconnect();

    // Reload config from database so updated settings (channel, nickname, etc.) take effect
    const saved = this.database.getBotInstances().find((i) => i.id === id);
    if (saved) {
      const proto = saved.serverProtocol as "ts3" | "ts6" | "" | undefined;
      const bot = this.buildBotInstance(
        saved.id,
        saved.name,
        {
          host: saved.serverAddress,
          port: saved.serverPort,
          queryPort: proto === "ts6" ? 10080 : 10011,
          nickname: saved.nickname,
          // Reuse the stored identity so server groups assigned to this bot
          // survive restarts — without this the TS server sees a new UID
          // each connect and strips all previously granted groups.
          identity: saved.identity || undefined,
          defaultChannel: saved.defaultChannel || undefined,
          channelId: saved.channelId || undefined,
          channelPassword: saved.channelPassword || undefined,
          serverPassword: saved.serverPassword || undefined,
          serverProtocol: proto === "ts3" || proto === "ts6" ? proto : undefined,
          ts6ApiKey: saved.ts6ApiKey || undefined,
        },
        saved.allowedGroups,
        saved.allowedUsers,
      );
      this.bots.set(id, bot);
      this.emit("botInstance", bot);
      await connectWithTimeout(bot, 15_000, this.logger, {
        host: saved.serverAddress,
        port: saved.serverPort,
      });
      // Re-read the latest DB row so concurrent updateBot() edits are preserved,
      // and persist autoStart=true alongside any newly generated identity in one write.
      const latest = this.database.getBotInstances().find((i) => i.id === id) ?? saved;
      const identity = bot.getIdentityExport();
      this.database.saveBotInstance({
        ...latest,
        autoStart: true,
        ...(identity ? { identity } : {}),
      });
    } else {
      await connectWithTimeout(oldBot, 15_000, this.logger);
    }
  }

  stopBot(id: string): void {
    const bot = this.bots.get(id);
    if (!bot) throw new Error(`Bot ${id} not found`);
    bot.disconnect();

    // Mark as not autoStart so it stays stopped on restart
    const saved = this.database.getBotInstances().find((i) => i.id === id);
    if (saved) {
      this.database.saveBotInstance({ ...saved, autoStart: false });
    }
  }

  async loadSavedBots(): Promise<void> {
    const savedInstances = this.database.getBotInstances();
    for (const saved of savedInstances) {
      const proto = saved.serverProtocol as "ts3" | "ts6" | "" | undefined;
      const bot = this.buildBotInstance(
        saved.id,
        saved.name,
        {
          host: saved.serverAddress,
          port: saved.serverPort,
          queryPort: proto === "ts6" ? 10080 : 10011,
          nickname: saved.nickname,
          identity: saved.identity || undefined,
          defaultChannel: saved.defaultChannel || undefined,
          channelId: saved.channelId || undefined,
          channelPassword: saved.channelPassword || undefined,
          serverPassword: saved.serverPassword || undefined,
          serverProtocol: proto === "ts3" || proto === "ts6" ? proto : undefined,
          ts6ApiKey: saved.ts6ApiKey || undefined,
        },
        saved.allowedGroups,
        saved.allowedUsers,
      );

      this.bots.set(saved.id, bot);
      this.emit("botInstance", bot);

      // Only auto-connect bots that have autoStart enabled
      if (saved.autoStart) {
        bot.connect().then(() => {
          // Persist identity after successful connection for future restarts
          this.persistBotIdentity(saved.id, bot);
          this.logger.info(
            { botId: saved.id, name: saved.name },
            "Auto-connected saved bot"
          );
        }).catch((err) => {
          const formatted = formatConnectionError(err, {
            host: saved.serverAddress,
            port: saved.serverPort,
          });
          try {
            bot.disconnect();
          } catch {
            // ignore teardown errors
          }
          this.logger.error(
            { err: formatted, botId: saved.id, name: saved.name },
            `Failed to auto-connect bot: ${formatted.message}`
          );
        });

        // Stagger connections to avoid overwhelming the TS server
        await new Promise((resolve) => setTimeout(resolve, 1000));
      } else {
        this.logger.info(
          { botId: saved.id, name: saved.name },
          "Loaded bot (autoStart disabled, not connecting)"
        );
      }
    }

    this.logger.info(
      { count: savedInstances.length },
      "Loaded saved bot instances"
    );
  }

  private persistBotIdentity(botId: string, bot: BotInstance): void {
    const identity = bot.getIdentityExport();
    if (!identity) return;
    const latest = this.database.getBotInstances().find((i) => i.id === botId);
    if (!latest || identity === latest.identity) return;
    this.database.saveBotInstance({ ...latest, identity });
  }

  shutdown(): void {
    for (const bot of this.bots.values()) {
      bot.disconnect();
    }
    this.bots.clear();
  }
}
