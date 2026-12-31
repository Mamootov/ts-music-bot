import { describe, it, expect, afterEach } from "vitest";
import { join } from "node:path";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { BotManager } from "./manager.js";
import { createDatabase, SHARED_QUEUE_OWNER, type BotDatabase } from "../data/database.js";
import { createPermissionStore } from "../data/permissions.js";
import { getDefaultConfig, loadConfig, saveConfig, type BotConfig } from "../data/config.js";
import { LocalMusicProvider } from "../music/local.js";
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

describe("BotManager — persisted local audio reference preservation", () => {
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

  function seedLocalFile(uploadDir: string, id: string) {
    const filePath = join(uploadDir, `${id}.mp3`);
    writeFileSync(filePath, Buffer.alloc(64, 7));
    return {
      id,
      name: `Track ${id}`,
      artist: "Local Upload",
      album: "Local Audio",
      duration: 120,
      coverUrl: "",
      platform: "local" as const,
      filePath,
      originalName: `${id}.mp3`,
      uploadedAt: "2026-12-31T00:00:00.000Z",
      size: 64,
      mimeType: "audio/mpeg",
    };
  }

  it("preserves played local files referenced in history, favorites, saved queues, and snapshots across disconnect/restart, then sweeps once unreferenced", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tsmusicbot-local-refs-"));
    const uploadDir = join(dir, "local-audio");
    mkdirSync(uploadDir, { recursive: true });
    dirs.push(dir);
    const configPath = join(dir, "config.json");
    const config = getDefaultConfig();
    saveConfig(configPath, config);
    db = createDatabase(":memory:");
    const permissions = createPermissionStore(db.db);

    const hist = seedLocalFile(uploadDir, "hist-1");
    const fav = seedLocalFile(uploadDir, "fav-1");
    const saved = seedLocalFile(uploadDir, "saved-1");
    const snap = seedLocalFile(uploadDir, "snap-1");
    const orphan = seedLocalFile(uploadDir, "orphan-1");
    writeFileSync(
      join(uploadDir, "index.json"),
      JSON.stringify([hist, fav, saved, snap, orphan]),
      "utf8",
    );

    const localProvider = new LocalMusicProvider(uploadDir);
    const manager = new BotManager({
      youtubeProvider: { platform: "youtube" } as unknown as MusicProvider,
      localProvider,
      database: db,
      config,
      logger: stubLogger,
      avatarStore: { read: () => null } as unknown as AvatarStore,
      permissions,
      configPath,
    });

    const bot = await manager.createBot({
      name: "Local Bot",
      serverAddress: "127.0.0.1",
      serverPort: 9987,
      nickname: "LocalBot",
    });

    // Simulate all five files having been played at least once.
    for (const rec of [hist, fav, saved, snap, orphan]) {
      await localProvider.getSongUrl(rec.id);
    }

    // Persist references across all four DB tables.
    db.addPlayHistory({
      botId: bot.id,
      songId: hist.id,
      songName: hist.name,
      artist: hist.artist,
      album: hist.album,
      platform: "local",
      coverUrl: "",
    });
    db.db
      .prepare("INSERT INTO users (id, username, passwordHash, createdAt, updatedAt, role) VALUES (?, ?, '!', 0, 0, 'admin')")
      .run("u-1", "alice");
    db.addFavoriteTrack("u-1", {
      platform: "local",
      songId: fav.id,
      name: fav.name,
      artist: fav.artist,
      album: fav.album,
      duration: fav.duration,
      coverUrl: "",
    });
    const savedQueue = db.saveQueue(SHARED_QUEUE_OWNER, "Local Mix", [
      { id: saved.id, name: saved.name, artist: saved.artist, album: saved.album, duration: saved.duration, coverUrl: "", platform: "local" },
    ]);
    db.saveQueueState({
      botId: bot.id,
      songs: [{ id: snap.id, name: snap.name, artist: snap.artist, album: snap.album, duration: snap.duration, coverUrl: "", platform: "local" }],
      currentIndex: 0,
      mode: "seq",
      isFmMode: false,
      fmPlatform: "",
    });

    // Disconnect + shutdown clear in-memory queues and trigger sweepLocalAudio("disconnected").
    bot.disconnect();
    manager.shutdown();

    expect(existsSync(hist.filePath)).toBe(true);
    expect(existsSync(fav.filePath)).toBe(true);
    expect(existsSync(saved.filePath)).toBe(true);
    expect(existsSync(snap.filePath)).toBe(true);
    expect(existsSync(orphan.filePath)).toBe(false);

    // After process restart, a fresh LocalMusicProvider still finds and plays all persisted files.
    const reloaded = new LocalMusicProvider(uploadDir);
    expect(reloaded.hasSong(hist.id)).toBe(true);
    expect((await reloaded.getSongUrl(hist.id))?.url).toBe(hist.filePath);
    expect((await reloaded.getSongUrl(fav.id))?.url).toBe(fav.filePath);
    expect((await reloaded.getSongUrl(saved.id))?.url).toBe(saved.filePath);
    expect((await reloaded.getSongUrl(snap.id))?.url).toBe(snap.filePath);

    // Once all DB references are removed, sweepUnreferenced reclaims them cleanly.
    const manager2 = new BotManager({
      youtubeProvider: { platform: "youtube" } as unknown as MusicProvider,
      localProvider: reloaded,
      database: db,
      config,
      logger: stubLogger,
      avatarStore: { read: () => null } as unknown as AvatarStore,
      permissions,
      configPath,
    });
    expect(manager2.getReferencedLocalSongIds().size).toBe(4);
    db.clearPlayHistory(bot.id);
    db.removeFavoriteTrack("u-1", fav.id, "local");
    db.deleteSavedQueue(savedQueue.id);
    db.clearQueueState(bot.id);

    expect(reloaded.sweepUnreferenced().sort()).toEqual([fav.id, hist.id, saved.id, snap.id]);
    expect(existsSync(hist.filePath)).toBe(false);
    expect(existsSync(fav.filePath)).toBe(false);
    expect(existsSync(saved.filePath)).toBe(false);
    expect(existsSync(snap.filePath)).toBe(false);
    manager2.shutdown();
  });
});
