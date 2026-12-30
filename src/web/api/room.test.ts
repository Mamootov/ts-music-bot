import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createSavedQueuesRouter } from "./saved-queues.js";
import pino from "pino";
import request from "supertest";
import { createRoomRouter } from "./room.js";
import { getDefaultConfig } from "../../data/config.js";
import { createDatabase, SHARED_QUEUE_OWNER, type BotDatabase } from "../../data/database.js";
import { DEFAULT_ROOM_SETTINGS, readRoomSettings } from "../../data/room-settings.js";
import { ListeningSession } from "../../bot/listening.js";
import type { BotManager } from "../../bot/manager.js";
import type { Song } from "../../music/provider.js";

const song: Song = { id: "a", name: "dawn", album: "demo", artist: "Azure", platform: "youtube", duration: 40, coverUrl: "" };
let db: BotDatabase;
let app: express.Express;
let config = getDefaultConfig();
const bot = {
  updateRoomSettings: vi.fn(),
  testTone: vi.fn(async () => "sent"),
  listening: new ListeningSession(),
  getStatus: () => ({ connected: true, playing: true, paused: false, volume: 75, queueSize: 1, currentSong: { url: "private-url" } }),
  getProviderFor: vi.fn(() => ({ getPlaylistSongs: async () => [{ ...song, platform: "subsonic", id: "library" }] })),
};

beforeEach(() => {
  vi.clearAllMocks();
  db = createDatabase(":memory:");
  for (const id of ["r", "s"]) {
    db.saveBotInstance({
      id, name: id, nickname: "private-name", serverAddress: "private-host", serverPort: 9987,
      defaultChannel: "", channelId: "", channelPassword: "", serverPassword: "", serverProtocol: "", ts6ApiKey: "", autoStart: false,
    });
    db.db.prepare("INSERT INTO users (id,username,passwordHash,createdAt,updatedAt,role) VALUES (?,?,?,0,0,'member')").run(id, id, "unused");
  }
  config = getDefaultConfig();
  bot.listening = new ListeningSession();
  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = req.headers.member ? { id: String(req.headers.member), username: "private-name", role: "member", bots: new Set(["r"]) }
      : req.headers.guest ? { id: "guest", username: "guest", role: "guest", bots: new Set(["r"]) }
      : { id: "r", username: "private-name", role: "admin" };
    next();
  });
  const manager = { getBot: (id: string) => ["r", "s"].includes(id) ? bot : undefined } as unknown as BotManager;
  app.use(createRoomRouter(manager, db, config));
  app.use("/saved", createSavedQueuesRouter(db, manager, () => true, pino({ level: "silent" })));
});
afterEach(() => db.close());

describe("room playback options", () => {
  it("upgrades without opting rooms into new behavior or losing history", () => {
    const dir = mkdtempSync(join(tmpdir(), "room-upgrade-"));
    const path = join(dir, "upgrade.db");
    let disk = createDatabase(path);
    try {
      disk.saveBotInstance(db.getBotInstances().find(b => b.id === "r")!);
      const entry = { botId: "r", songId: "17", songName: "Keep", album: "", artist: "Singer", coverUrl: "", platform: "youtube" as const };
      disk.addPlayHistory(entry);
      disk.db.exec("DROP TABLE room_settings; DROP TABLE IF EXISTS smart_playlists; DROP TABLE temporary_dj_grants; ALTER TABLE play_history DROP COLUMN duration");
      disk.close();
      disk = createDatabase(path);
      expect(readRoomSettings(disk, "r")).toEqual(DEFAULT_ROOM_SETTINGS);
      expect(disk.getPlayHistory("r", 1)[0]).toMatchObject({ songName: "Keep", duration: 0 });
      disk.addPlayHistory({ ...entry, duration: 180 });
      disk.addPlayHistory(entry);
      expect(disk.getPlayHistory("r", 1)[0].duration).toBe(180);
    } finally {
      if (disk.db.open) disk.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps existing and new rooms opt-in, isolates settings, handles deleted playlists", async () => {
    const shared = db.saveQueue(SHARED_QUEUE_OWNER, "mix", [song]);
    const privateQ = db.saveQueue("r", "private", [song]);
    const room = { fairQueue: true, loudnessNormalization: true, autoplayQueueId: shared.id, autoplayMode: "saved" as const };
    expect((await request(app).get("/r/room")).body.settings).toEqual(DEFAULT_ROOM_SETTINGS);
    await request(app).put("/r/room").send(room).expect(400);
    // Related autoplay works even when savedQueuesEnabled is false
    const related = { fairQueue: false, loudnessNormalization: false, autoplayQueueId: null, autoplayMode: "related" as const };
    await request(app).put("/r/room").send(related).expect(200);
    expect(readRoomSettings(db, "r")).toEqual(related);
    config.savedQueuesEnabled = true;
    await request(app).put("/r/room").send({ ...room, autoplayQueueId: privateQ.id }).expect(400);
    await request(app).put("/r/room").send({ ...room, autoplayMode: "bogus" }).expect(400);
    await request(app).put("/r/room").send({ ...room, fairQueue: "true" }).expect(400);
    await request(app).put("/r/room").set("member", "r").send(room).expect(403);
    await request(app).put("/r/room").send(room).expect(200);
    expect(bot.updateRoomSettings).toHaveBeenCalledWith(room);
    expect(readRoomSettings(db, "r")).toEqual(room);
    expect(readRoomSettings(db, "s")).toEqual(DEFAULT_ROOM_SETTINGS);
    await request(app).delete("/saved/" + shared.id).expect(200);
    expect(bot.updateRoomSettings).toHaveBeenLastCalledWith({ ...room, autoplayQueueId: null, autoplayMode: "off" });
    expect(readRoomSettings(db, "r")).toMatchObject({ autoplayQueueId: null, autoplayMode: "off" });
    await request(app).put("/r/room").send(DEFAULT_ROOM_SETTINGS).expect(200);
    expect(readRoomSettings(db, "r")).toEqual(DEFAULT_ROOM_SETTINGS);
  });

  it("migrates legacy room_settings without autoplayMode by backfilling saved where autoplayQueueId is set", () => {
    const dir = mkdtempSync(join(tmpdir(), "room-autoplay-mig-"));
    const path = join(dir, "legacy.db");
    let disk = createDatabase(path);
    try {
      for (const id of ["r", "s"]) {
        disk.saveBotInstance(db.getBotInstances().find(b => b.id === id)!);
      }
      const shared = disk.saveQueue(SHARED_QUEUE_OWNER, "station", [song]);
      disk.db.exec(`
        DROP TABLE room_settings;
        CREATE TABLE room_settings (
          botId TEXT PRIMARY KEY REFERENCES bot_instances(id) ON DELETE CASCADE,
          fairQueue INTEGER NOT NULL DEFAULT 0,
          loudnessNormalization INTEGER NOT NULL DEFAULT 0,
          autoplayQueueId INTEGER REFERENCES saved_queues(id) ON DELETE SET NULL
        );
      `);
      disk.db.prepare("INSERT INTO room_settings (botId, fairQueue, loudnessNormalization, autoplayQueueId) VALUES ('r', 1, 0, ?)").run(shared.id);
      disk.db.prepare("INSERT INTO room_settings (botId, fairQueue, loudnessNormalization, autoplayQueueId) VALUES ('s', 0, 1, NULL)").run();
      disk.close();
      disk = createDatabase(path);
      expect(readRoomSettings(disk, "r")).toEqual({
        fairQueue: true,
        loudnessNormalization: false,
        autoplayQueueId: shared.id,
        autoplayMode: "saved",
      });
      expect(readRoomSettings(disk, "s")).toEqual({
        fairQueue: false,
        loudnessNormalization: true,
        autoplayQueueId: null,
        autoplayMode: "off",
      });
    } finally {
      if (disk.db.open) disk.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("permits explicit administrator tests only, never returns raw status or track metadata", async () => {
    bot.listening.start({ ...song, name: "private-title" });
    bot.listening.frame("accepted", 20);
    await request(app).get("/r/room/diagnostics").set("member", "r").expect(403);
    await request(app).post("/r/room/test-tone").set("member", "r").send({ confirmed: true }).expect(403);
    await request(app).post("/r/room/test-tone").send({}).expect(400);
    expect(bot.testTone).not.toHaveBeenCalled();
    await request(app).post("/r/room/test-tone").send({ confirmed: true }).expect(200);
    const res = await request(app).get("/r/room/diagnostics").expect(200);
    expect(res.text).not.toContain("private-");
    expect(res.body.last10s).toMatchObject({ accepted: 1, decoded: 1 });
    expect(typeof res.body.ffmpegAvailable).toBe("boolean");
    expect(typeof res.body.ytdlpAvailable).toBe("boolean");
    expect(res.body.binaries).toMatchObject({
      ffmpeg: { available: expect.any(Boolean) },
      ytdlp: { available: expect.any(Boolean) },
    });
    // Removed recap and smart-playlist endpoints return 404
    await request(app).get("/r/room/recap").expect(404);
    await request(app).get("/r/room/smart").expect(404);
  });
});
