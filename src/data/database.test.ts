import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createDatabase, SHARED_QUEUE_OWNER, type BotDatabase, type BotInstance, type PlayHistoryEntry } from "./database.js";
import { createUserStore, GUEST_USER_ID, GUEST_USERNAME } from "./users.js";

describe("database", () => {
  let botDb: BotDatabase;

  beforeEach(() => {
    botDb = createDatabase(":memory:");
  });

  afterEach(() => {
    botDb.close();
  });

  it("creates tables on init", () => {
    const tables = botDb.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all() as Array<{ name: string }>;
    const names = tables.map((t) => t.name);
    expect(names).toContain("play_history");
    expect(names).toContain("bot_instances");
    expect(names).toContain("users");
    expect(names).toContain("sessions");
    expect(names).toContain("user_audit");
  });

  it("migrates existing accounts and preserves their accent across database reopen", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tsmb-accent-"));
    const path = join(dir, "test.db");
    let db = createDatabase(path);
    try {
      const user = await createUserStore(db.db).createUser("alice", "test-password", "member");
      db.db.exec("ALTER TABLE users DROP COLUMN accentColor");
      db.close();
      db = createDatabase(path);
      const users = createUserStore(db.db);
      expect(users.getAccentColor(user.id)).toBe("#335eea");
      users.setAccentColor(user.id, "#0891b2");
      db.close();
      db = createDatabase(path);
      expect(createUserStore(db.db).getAccentColor(user.id)).toBe("#0891b2");
      expect(createUserStore(db.db).findById(user.id)?.username).toBe("alice");
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("records, deduplicates, and deletes play history", () => {
    botDb.addPlayHistory({
      botId: "bot1",
      songId: "song1",
      songName: "Test Song",
      artist: "Test Artist",
      album: "Test Album",
      platform: "youtube",
      coverUrl: "https://example.com/cover.jpg",
      requestedBy: "alice",
    });

    botDb.addPlayHistory({
      botId: "bot1",
      songId: "song2",
      songName: "Another Song",
      artist: "Another Artist",
      album: "Another Album",
      platform: "soundcloud",
      coverUrl: "https://example.com/cover2.jpg",
    });

    const history = botDb.getPlayHistory("bot1", 10);
    expect(history).toHaveLength(2);
    expect(history[0].songName).toBe("Another Song");
    expect(history[1].songName).toBe("Test Song");
    expect(history[1].requestedBy).toBe("alice");
  });

  it("keeps one history row per song when the same track replays", () => {
    const entry: PlayHistoryEntry = {
      botId: "bot1",
      songId: "song1",
      songName: "Loop Song",
      artist: "Loop Artist",
      album: "Loop Album",
      platform: "youtube",
      coverUrl: "https://example.com/loop.jpg",
      requestedBy: "alice",
    };
    botDb.addPlayHistory(entry);
    const firstId = botDb.getPlayHistory("bot1", 10)[0].id;

    for (let i = 0; i < 9; i += 1) {
      botDb.addPlayHistory({ ...entry, requestedBy: `user${i}` });
    }

    const history = botDb.getPlayHistory("bot1", 10);
    expect(history).toHaveLength(1);
    expect(history[0].id).toBe(firstId);
    expect(history[0].requestedBy).toBe("user8");
  });

  it("keeps id-less tracks apart without returning synthetic provider IDs", () => {
    const base: PlayHistoryEntry = {
      botId: "bot1",
      songId: "",
      songName: "First",
      artist: "Unknown",
      album: "",
      platform: "youtube",
      coverUrl: "",
    };

    botDb.addPlayHistory(base);
    botDb.addPlayHistory({ ...base, songName: "Second" });
    botDb.addPlayHistory({ ...base, songId: "title:First|Unknown", songName: "Real provider ID" });
    botDb.addPlayHistory(base);

    const history = botDb.getPlayHistory("bot1", 10);
    expect(history.map(({ songName, songId }) => [songName, songId])).toEqual([
      ["First", ""], ["Real provider ID", "title:First|Unknown"], ["Second", ""],
    ]);
  });

  it("does not blank out metadata or requester when a replay carries empty fields", () => {
    const full: PlayHistoryEntry = {
      botId: "bot1",
      songId: "stub",
      songName: "Real Title",
      artist: "Real Artist",
      album: "Real Album",
      platform: "stream",
      coverUrl: "https://example.com/cover.jpg",
      requestedBy: "alice",
    };
    botDb.addPlayHistory(full);
    botDb.addPlayHistory({ ...full, songName: "", artist: "", album: "", coverUrl: "", requestedBy: undefined });

    const row = botDb.getPlayHistory("bot1", 10)[0];
    expect(row.songName).toBe("Real Title");
    expect(row.artist).toBe("Real Artist");
    expect(row.album).toBe("Real Album");
    expect(row.coverUrl).toBe("https://example.com/cover.jpg");
    expect(row.requestedBy).toBe("alice");
  });

  it("preserves existing play records on reopen and deletes all of a selected song's rows together", () => {
    const dir = mkdtempSync(join(tmpdir(), "tsbot-history-"));
    const file = join(dir, "bot.db");
    try {
      const seeded = new Database(file);
      seeded.exec(`CREATE TABLE play_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT, botId TEXT NOT NULL, songId TEXT NOT NULL,
        songName TEXT NOT NULL, artist TEXT NOT NULL, album TEXT NOT NULL, platform TEXT NOT NULL,
        coverUrl TEXT NOT NULL, requestedBy TEXT NOT NULL DEFAULT '',
        playedAt TEXT NOT NULL DEFAULT (datetime('now'))
      )`);
      const insert = seeded.prepare(
        "INSERT INTO play_history (botId, songId, songName, artist, album, platform, coverUrl, requestedBy) VALUES (?, ?, ?, '', '', ?, '', ?)"
      );
      insert.run("bot1", "legacy", "Known title", "youtube", "alice");
      insert.run("bot1", "legacy", "", "youtube", "");
      insert.run("bot1", "legacy", "Different provider", "soundcloud", "bob");
      insert.run("bot2", "legacy", "Different bot", "youtube", "bob");
      seeded.close();

      const reopened = createDatabase(file);
      try {
        const rows = reopened.getPlayHistory("bot1", 10);
        expect(rows).toHaveLength(2);
        const latest = rows.find(row => row.platform === "youtube")!;
        expect(latest).toMatchObject({ id: 2, songName: "Known title", requestedBy: "alice" });
        expect(reopened.deletePlayHistory("bot1", [latest.id, 1, 4])).toBe(1);
        expect(reopened.getPlayHistory("bot1", 10).map(row => row.platform)).toEqual(["soundcloud"]);
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("saves, hydrates, and updates bot instances including allowedGroups and allowedUsers", () => {
    const instance: BotInstance = {
      id: "bot1",
      name: "Music Bot",
      serverAddress: "localhost",
      serverPort: 9987,
      nickname: "MusicBot",
      defaultChannel: "Music",
      channelId: "",
      channelPassword: "",
      autoStart: true,
      serverProtocol: "ts6",
      ts6ApiKey: "",
      serverPassword: "",
      allowedGroups: [6, 10, 6],
      allowedUsers: ["  uid-abc=  ", "uid-xyz=", "uid-abc=", ""],
    };

    botDb.saveBotInstance(instance);
    const instances = botDb.getBotInstances();
    expect(instances).toHaveLength(1);
    expect(instances[0]).toMatchObject({
      ...instance,
      allowedGroups: [6, 10],
      allowedUsers: ["uid-abc=", "uid-xyz="],
    });

    botDb.saveBotInstance({
      ...instance,
      nickname: "UpdatedBot",
      autoStart: false,
      allowedGroups: [],
      allowedUsers: ["uid-only="],
    });
    const updated = botDb.getBotInstances();
    expect(updated).toHaveLength(1);
    expect(updated[0].nickname).toBe("UpdatedBot");
    expect(updated[0].autoStart).toBe(false);
    expect(updated[0].allowedGroups).toEqual([]);
    expect(updated[0].allowedUsers).toEqual(["uid-only="]);
  });

  it("migrates allowed_groups and allowed_users onto a legacy bot_instances table defaulting to []", () => {
    const dir = mkdtempSync(join(tmpdir(), "tsmb-mig-"));
    const p = join(dir, "legacy.db");
    const legacy = createDatabase(p);
    legacy.db.exec("DROP TABLE bot_instances");
    legacy.db.exec(`CREATE TABLE bot_instances (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, serverAddress TEXT NOT NULL,
      serverPort INTEGER NOT NULL, nickname TEXT NOT NULL, defaultChannel TEXT NOT NULL,
      channelId TEXT NOT NULL DEFAULT '', channelPassword TEXT NOT NULL,
      autoStart INTEGER NOT NULL DEFAULT 0, serverProtocol TEXT NOT NULL DEFAULT '',
      ts6ApiKey TEXT NOT NULL DEFAULT '', serverPassword TEXT NOT NULL DEFAULT '', identity TEXT
    )`);
    legacy.db
      .prepare("INSERT INTO bot_instances (id, name, serverAddress, serverPort, nickname, defaultChannel, channelPassword) VALUES (?, 'B', 'x', 9987, 'n', '', '')")
      .run("legacy-bot");
    legacy.close();

    const reopened = createDatabase(p);
    try {
      const cols = (reopened.db.prepare("PRAGMA table_info(bot_instances)").all() as Array<{ name: string }>).map((c) => c.name);
      expect(cols).toContain("volume");
      expect(cols).toContain("play_mode");
      expect(cols).toContain("allowed_groups");
      expect(cols).toContain("allowed_users");
      expect(reopened.getPlayerSettings("legacy-bot")).toEqual({ volume: 75, playMode: "seq" });
      const loaded = reopened.getBotInstances().find((b) => b.id === "legacy-bot")!;
      expect(loaded.allowedGroups).toEqual([]);
      expect(loaded.allowedUsers).toEqual([]);
    } finally {
      reopened.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("persists and restores per-bot player settings (volume + play mode)", () => {
    const inst: BotInstance = {
      id: "bot-ps",
      name: "B",
      serverAddress: "x",
      serverPort: 9987,
      nickname: "n",
      defaultChannel: "",
      channelId: "",
      channelPassword: "",
      autoStart: false,
      serverProtocol: "",
      ts6ApiKey: "",
      serverPassword: "",
    };
    botDb.saveBotInstance(inst);
    expect(botDb.getPlayerSettings("bot-ps")).toEqual({ volume: 75, playMode: "seq" });
    botDb.saveVolume("bot-ps", 42);
    botDb.savePlayMode("bot-ps", "rloop");
    expect(botDb.getPlayerSettings("bot-ps")).toEqual({ volume: 42, playMode: "rloop" });
    botDb.saveBotInstance({ ...inst, autoStart: true });
    expect(botDb.getPlayerSettings("bot-ps")).toEqual({ volume: 42, playMode: "rloop" });
  });

  const sq = (id: string) => ({
    id,
    name: id,
    artist: "",
    album: "",
    platform: "youtube" as const,
    coverUrl: "",
    duration: 1,
  });

  describe("saved_queues", () => {
    it("upserts by (ownerId, name), strips url, enforces caps, and lists shared queues", () => {
      botDb.saveQueue("u1", "night", [sq("a"), sq("b")]);
      const again = botDb.saveQueue("u1", "night", [{ ...sq("c"), url: "http://example.com/a.mp3" } as never]);
      expect(again.songCount).toBe(1);
      const full = botDb.getSavedQueue(again.id)!;
      expect(full.songs.map((s) => s.id)).toEqual(["c"]);
      expect((full.songs[0] as { url?: string }).url).toBeUndefined();

      botDb.saveQueue(SHARED_QUEUE_OWNER, "party", [sq("b")]);
      expect(botDb.listSavedQueues("u1", false).map((q) => q.name)).toEqual(["night"]);
      expect(botDb.listSavedQueues("u1", true).map((q) => q.name).sort()).toEqual(["night", "party"]);

      expect(() =>
        botDb.saveQueue("u1", "big", Array.from({ length: 1001 }, (_, i) => sq("s" + i))),
      ).toThrow(/1000/);
    });
  });

  describe("queue_state", () => {
    it("upserts, reads back, degrades corrupt JSON, and clears per bot", () => {
      botDb.saveQueueState({ botId: "b1", songs: [sq("a"), sq("b")], currentIndex: 1, mode: "seq", isFmMode: false, fmPlatform: "" });
      const st = botDb.getQueueState("b1")!;
      expect(st.songs.map((s) => s.id)).toEqual(["a", "b"]);
      expect(st.currentIndex).toBe(1);
      botDb.db.prepare("UPDATE queue_state SET songs='{' WHERE botId=?").run("b1");
      expect(botDb.getQueueState("b1")!.songs).toEqual([]);
      botDb.clearQueueState("b1");
      expect(botDb.getQueueState("b1")).toBeNull();
    });
  });
});

describe("guest principal migration", () => {
  it("creates Guest principal idempotently and migrates legacy Chinese guest username to Guest", () => {
    const dir = mkdtempSync(join(tmpdir(), "tsmb-db-"));
    const p = join(dir, "t.db");
    try {
      const a = createDatabase(p);
      // Simulate legacy Chinese guest username on disk
      a.db.prepare("UPDATE users SET username = ? WHERE id = ?").run("\u6e38\u5ba2", GUEST_USER_ID);
      a.close();

      const b = createDatabase(p);
      const row = b.db
        .prepare("SELECT id, username, role FROM users WHERE id = ?")
        .get(GUEST_USER_ID) as { id: string; username: string; role: string } | undefined;
      expect(row).toEqual({ id: GUEST_USER_ID, username: GUEST_USERNAME, role: "guest" });
      expect(GUEST_USERNAME).toBe("Guest");
      const users = createUserStore(b.db);
      expect(users.countUsers()).toBe(0);
      b.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
