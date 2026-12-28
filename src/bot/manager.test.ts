import { describe, it, expect, afterEach } from "vitest";
import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { BotManager } from "./manager.js";
import { createDatabase, type BotDatabase } from "../data/database.js";
import { createPermissionStore } from "../data/permissions.js";
import { getDefaultConfig, loadConfig, saveConfig, type BotConfig } from "../data/config.js";
import type { Logger } from "../logger.js";
import type { MusicProvider } from "../music/provider.js";
import type { AvatarStore } from "../data/avatars.js";

const stubLogger = {
  info() {},
  warn() {},
  error() {},
  debug() {},
  child() {
    return stubLogger;
  },
} as unknown as Logger;

describe("BotManager.removeBot — guest scope pruning", () => {
  const dirs: string[] = [];
  let db: BotDatabase;

  function makeTmpConfigPath(): string {
    const dir = mkdtempSync(join(tmpdir(), "tsmusicbot-manager-test-"));
    dirs.push(dir);
    return join(dir, "config.json");
  }

  function makeManager(config: BotConfig, configPath: string): BotManager {
    db = createDatabase(":memory:");
    const permissions = createPermissionStore(db.db);
    saveConfig(configPath, config);
    return new BotManager({
      youtubeProvider: { platform: "youtube" } as unknown as MusicProvider,
      database: db,
      config,
      logger: stubLogger,
      avatarStore: { read: () => null } as unknown as AvatarStore,
      permissions,
      configPath,
    });
  }

  afterEach(() => {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
    for (const d of dirs) {
      rmSync(d, { recursive: true, force: true });
    }
    dirs.length = 0;
  });

  it("prunes a deleted bot from guestMode.bots (array) and persists", async () => {
    const configPath = makeTmpConfigPath();
    const config = getDefaultConfig();
    config.guestMode.bots = ["botA", "botB"];
    const manager = makeManager(config, configPath);

    await manager.removeBot("botA");

    expect(config.guestMode.bots).toEqual(["botB"]);
    expect(loadConfig(configPath).guestMode.bots).toEqual(["botB"]);
  });

  it('leaves guestMode.bots === "all" unchanged (no crash, no change)', async () => {
    const configPath = makeTmpConfigPath();
    const config = getDefaultConfig();
    config.guestMode.bots = "all";
    const manager = makeManager(config, configPath);

    await manager.removeBot("botA");

    expect(config.guestMode.bots).toBe("all");
    expect(loadConfig(configPath).guestMode.bots).toBe("all");
  });
});

describe("BotManager — per-bot allow-list persistence and live updates", () => {
  const dirs: string[] = [];
  let db: BotDatabase | undefined;

  afterEach(() => {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
    db = undefined;
    for (const d of dirs) {
      rmSync(d, { recursive: true, force: true });
    }
    dirs.length = 0;
  });

  it("persists allowedGroups and allowedUsers on createBot, updates live via updateBot, and hydrates on loadSavedBots", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tsmusicbot-allowlist-"));
    dirs.push(dir);
    const configPath = join(dir, "config.json");
    const config = getDefaultConfig();
    saveConfig(configPath, config);
    db = createDatabase(":memory:");
    const permissions = createPermissionStore(db.db);

    const manager = new BotManager({
      youtubeProvider: { platform: "youtube" } as unknown as MusicProvider,
      database: db,
      config,
      logger: stubLogger,
      avatarStore: { read: () => null } as unknown as AvatarStore,
      permissions,
      configPath,
    });

    const bot = await manager.createBot({
      name: "Music Bot 1",
      serverAddress: "127.0.0.1",
      serverPort: 9987,
      nickname: "MusicBot",
      allowedGroups: [6, 12],
      allowedUsers: ["  uid-alice=  ", "uid-bob="],
    });

    expect(bot.getAllowedGroups()).toEqual([6, 12]);
    expect(bot.getAllowedUsers()).toEqual(["uid-alice=", "uid-bob="]);
    expect(manager.getBotConfig(bot.id)).toMatchObject({
      allowedGroups: [6, 12],
      allowedUsers: ["uid-alice=", "uid-bob="],
    });

    manager.updateBot(bot.id, {
      allowedGroups: [9],
      allowedUsers: ["uid-carol="],
    });

    expect(bot.getAllowedGroups()).toEqual([9]);
    expect(bot.getAllowedUsers()).toEqual(["uid-carol="]);
    expect(manager.getBotConfig(bot.id)).toMatchObject({
      allowedGroups: [9],
      allowedUsers: ["uid-carol="],
    });

    bot.disconnect();

    const manager2 = new BotManager({
      youtubeProvider: { platform: "youtube" } as unknown as MusicProvider,
      database: db,
      config,
      logger: stubLogger,
      avatarStore: { read: () => null } as unknown as AvatarStore,
      permissions,
      configPath,
    });
    await manager2.loadSavedBots();
    const restored = manager2.getBot(bot.id)!;
    expect(restored.getAllowedGroups()).toEqual([9]);
    expect(restored.getAllowedUsers()).toEqual(["uid-carol="]);
    manager2.shutdown();
  });

  it("startBot preserves autoStart=true alongside newly generated identity and concurrent updateBot edits", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tsmusicbot-autostart-"));
    dirs.push(dir);
    const configPath = join(dir, "config.json");
    const config = getDefaultConfig();
    saveConfig(configPath, config);
    db = createDatabase(":memory:");
    const permissions = createPermissionStore(db.db);

    const manager = new BotManager({
      youtubeProvider: { platform: "youtube" } as unknown as MusicProvider,
      database: db,
      config,
      logger: stubLogger,
      avatarStore: { read: () => null } as unknown as AvatarStore,
      permissions,
      configPath,
    });

    const created = await manager.createBot({
      name: "Fresh Bot",
      serverAddress: "127.0.0.1",
      serverPort: 9987,
      nickname: "FreshBot",
      autoStart: false,
    });
    expect(manager.getBotConfig(created.id)?.autoStart).toBe(false);

    // Replace buildBotInstance on this manager to simulate a bot that generates a new identity
    // during connect AND experiences a concurrent updateBot() edit while connecting.
    const origBuild = (manager as any).buildBotInstance.bind(manager);
    (manager as any).buildBotInstance = (...args: any[]) => {
      const inst = origBuild(...args);
      inst.connect = async () => {
        manager.updateBot(created.id, { name: "Renamed Mid-Connect" });
      };
      inst.getIdentityExport = () => "NEW_GENERATED_IDENTITY_V1";
      return inst;
    };

    await manager.startBot(created.id);

    const saved = manager.getBotConfig(created.id);
    expect(saved?.autoStart).toBe(true);
    expect(saved?.identity).toBe("NEW_GENERATED_IDENTITY_V1");
    expect(saved?.name).toBe("Renamed Mid-Connect");
    manager.shutdown();
  });

  it("updateBot preserves stored passwords when omitted/blank and clears them only on explicit clear flags (#30)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tsmusicbot-secret-update-"));
    dirs.push(dir);
    const configPath = join(dir, "config.json");
    const config = getDefaultConfig();
    saveConfig(configPath, config);
    db = createDatabase(":memory:");
    const permissions = createPermissionStore(db.db);

    const manager = new BotManager({
      youtubeProvider: { platform: "youtube" } as unknown as MusicProvider,
      database: db,
      config,
      logger: stubLogger,
      avatarStore: { read: () => null } as unknown as AvatarStore,
      permissions,
      configPath,
    });

    const created = await manager.createBot({
      name: "Secret Bot",
      serverAddress: "127.0.0.1",
      serverPort: 9987,
      nickname: "SecretBot",
      defaultChannel: "VIP",
      channelPassword: "chan-secret",
      serverPassword: "srv-secret",
      ts6ApiKey: "ts6-secret",
    });

    // Blank/omitted password fields preserve existing stored secrets without triggering spurious changes
    const keepResult = manager.updateBot(created.id, {
      name: "Renamed Bot",
      channelPassword: "",
      serverPassword: "",
      ts6ApiKey: "",
    });
    expect(keepResult.channelChanged).toBe(false);
    expect(keepResult.reconnectRequired).toBe(false);
    expect(keepResult.channelPassword).toBe("chan-secret");
    expect(manager.getBotConfig(created.id)).toMatchObject({
      name: "Renamed Bot",
      channelPassword: "chan-secret",
      serverPassword: "srv-secret",
      ts6ApiKey: "ts6-secret",
    });

    // Re-submitting the same non-empty channelPassword still marks channelChanged=true so live move retries
    const retryPwResult = manager.updateBot(created.id, {
      channelPassword: "chan-secret",
    });
    expect(retryPwResult.channelChanged).toBe(true);
    expect(retryPwResult.reconnectRequired).toBe(false);
    expect(retryPwResult.channelPassword).toBe("chan-secret");

    // Explicit clear flags clear stored secrets and mark channelChanged/reconnectRequired accurately
    const clearResult = manager.updateBot(created.id, {
      clearChannelPassword: true,
      clearServerPassword: true,
      clearTs6ApiKey: true,
    });
    expect(clearResult.channelChanged).toBe(true);
    expect(clearResult.reconnectRequired).toBe(true);
    expect(clearResult.channelPassword).toBe("");
    expect(manager.getBotConfig(created.id)).toMatchObject({
      channelPassword: "",
      serverPassword: "",
      ts6ApiKey: "",
    });
    manager.shutdown();
  });
});
