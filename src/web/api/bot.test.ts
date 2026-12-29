import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import express from "express";
import cookieParser from "cookie-parser";
import request from "supertest";
import pino from "pino";
import { mkdirSync, mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDatabase, type BotDatabase } from "../../data/database.js";
import { createUserStore } from "../../data/users.js";
import { createSessionStore } from "../../data/sessions.js";
import { createAvatarStore } from "../../data/avatars.js";
import { createRequireAuth } from "../middleware/requireAuth.js";
import { createPermissionStore } from "../../data/permissions.js";
import { createBotRouter } from "./bot.js";
import {
  getDefaultConfig,
  loadConfig,
  type BotConfig,
  type JellyfinConfig,
  type SubsonicConfig,
  type VoiceDuckingConfig,
} from "../../data/config.js";
import { SESSION_COOKIE_NAME } from "../auth/validateSession.js";
import type { BotManager } from "../../bot/manager.js";

/** Records live settings updates so the tests can assert per-bot propagation. */
function makeFakeBot() {
  return {
    idleTimeoutCalls: [] as number[],
    autoPauseCalls: [] as boolean[],
    voiceDuckingCalls: [] as VoiceDuckingConfig[],
    updateIdleTimeout(minutes: number) {
      this.idleTimeoutCalls.push(minutes);
    },
    updateAutoPause(enabled: boolean) {
      this.autoPauseCalls.push(enabled);
    },
    updateVoiceDucking(settings: VoiceDuckingConfig) {
      this.voiceDuckingCalls.push({ ...settings });
    },
  };
}

describe("bot router /settings", () => {
  let botDb: BotDatabase;
  let app: express.Express;
  let cookie: string;
  let config: BotConfig;
  let configPath: string;
  let tmpDir: string;
  let fakeBots: ReturnType<typeof makeFakeBot>[];

  beforeEach(async () => {
    botDb = createDatabase(":memory:");
    const users = createUserStore(botDb.db);
    const sessions = createSessionStore(botDb.db);
    const alice = await users.createUser("alice", "pw-alice", "admin");
    cookie = `${SESSION_COOKIE_NAME}=${sessions.createSession(alice.id).token}`;

    tmpDir = mkdtempSync(join(tmpdir(), "botsettings-"));
    configPath = join(tmpDir, "config.json");
    config = { ...getDefaultConfig(), idleTimeoutMinutes: 15, autoPauseOnEmpty: true };

    fakeBots = [makeFakeBot(), makeFakeBot()];
    const fakeManager = {
      getAllBots: () => fakeBots,
    } as unknown as BotManager;
    const avatarStore = createAvatarStore(tmpDir);

    app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use("/api", createRequireAuth(sessions, createPermissionStore(botDb.db), () => getDefaultConfig().guestMode));
    app.use(
      "/api/bot",
      createBotRouter(fakeManager, config, configPath, pino({ level: "silent" }), botDb, avatarStore),
    );
  });

  afterEach(() => {
    botDb.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("requires auth", async () => {
    const res = await request(app).get("/api/bot/settings");
    expect(res.status).toBe(401);
  });

  it("GET /settings includes autoPauseOnEmpty reflecting config", async () => {
    const res = await request(app).get("/api/bot/settings").set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(res.body.idleTimeoutMinutes).toBe(15);
    expect(res.body.autoPauseOnEmpty).toBe(true);
  });

  it("GET /settings includes voiceDucking with safe defaults", async () => {
    const res = await request(app).get("/api/bot/settings").set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(res.body.voiceDucking).toEqual({ enabled: false, volumePercent: 30 });
  });

  it("POST /settings safely partial-merges, persists and hot-applies voiceDucking", async () => {
    const enable = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ voiceDucking: { enabled: true } });
    expect(enable.status).toBe(200);
    expect(enable.body.voiceDucking).toEqual({ enabled: true, volumePercent: 30 });

    const setVolume = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ voiceDucking: { volumePercent: 42.5 } });
    expect(setVolume.status).toBe(200);
    expect(config.voiceDucking).toEqual({ enabled: true, volumePercent: 42.5 });

    for (const bot of fakeBots) {
      expect(bot.voiceDuckingCalls).toEqual([
        { enabled: true, volumePercent: 30 },
        { enabled: true, volumePercent: 42.5 },
      ]);
    }

    const persisted = JSON.parse(readFileSync(configPath, "utf-8"));
    expect(persisted.voiceDucking).toEqual({ enabled: true, volumePercent: 42.5 });
    const followUp = await request(app).get("/api/bot/settings").set("Cookie", cookie);
    expect(followUp.body.voiceDucking).toEqual({ enabled: true, volumePercent: 42.5 });
  });

  it("POST /settings ignores malformed voiceDucking fields and non-object blocks", async () => {
    config.voiceDucking = { enabled: true, volumePercent: 25 };
    const invalidFields = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ voiceDucking: { enabled: "yes", volumePercent: 101 } });
    expect(invalidFields.status).toBe(200);
    expect(config.voiceDucking).toEqual({ enabled: true, volumePercent: 25 });

    const arrayBlock = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ voiceDucking: [{ enabled: false, volumePercent: 0 }] });
    expect(arrayBlock.status).toBe(200);
    expect(config.voiceDucking).toEqual({ enabled: true, volumePercent: 25 });
    for (const bot of fakeBots) {
      expect(bot.voiceDuckingCalls).toEqual([{ enabled: true, volumePercent: 25 }]);
    }
  });

  it("POST /settings with autoPauseOnEmpty:false persists and propagates to bots", async () => {
    const res = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ autoPauseOnEmpty: false });
    expect(res.status).toBe(200);

    // in-memory config mutated
    expect(config.autoPauseOnEmpty).toBe(false);

    // propagated to every live bot
    for (const bot of fakeBots) {
      expect(bot.autoPauseCalls).toEqual([false]);
    }

    // follow-up GET reflects the new value
    const followUp = await request(app).get("/api/bot/settings").set("Cookie", cookie);
    expect(followUp.body.autoPauseOnEmpty).toBe(false);
  });

  it("POST /settings still handles idleTimeoutMinutes (no regression)", async () => {
    const res = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ idleTimeoutMinutes: 42 });
    expect(res.status).toBe(200);
    expect(config.idleTimeoutMinutes).toBe(42);
    for (const bot of fakeBots) {
      expect(bot.idleTimeoutCalls).toEqual([42]);
    }
    const followUp = await request(app).get("/api/bot/settings").set("Cookie", cookie);
    expect(followUp.body.idleTimeoutMinutes).toBe(42);
  });

  it("POST /settings handles both fields together", async () => {
    const res = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ idleTimeoutMinutes: 7, autoPauseOnEmpty: false });
    expect(res.status).toBe(200);
    expect(config.idleTimeoutMinutes).toBe(7);
    expect(config.autoPauseOnEmpty).toBe(false);
    for (const bot of fakeBots) {
      expect(bot.idleTimeoutCalls).toEqual([7]);
      expect(bot.autoPauseCalls).toEqual([false]);
    }
  });

  it("POST /settings with only autoPauseOnEmpty does not touch idleTimeout bots", async () => {
    const res = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ autoPauseOnEmpty: false });
    expect(res.status).toBe(200);
    for (const bot of fakeBots) {
      expect(bot.idleTimeoutCalls).toEqual([]);
      expect(bot.autoPauseCalls).toEqual([false]);
    }
  });

  it("POST /settings ignores non-boolean autoPauseOnEmpty without 400", async () => {
    const res = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ idleTimeoutMinutes: 5, autoPauseOnEmpty: "yes" });
    expect(res.status).toBe(200);
    // idleTimeout still applied
    expect(config.idleTimeoutMinutes).toBe(5);
    // autoPause left at its prior value, not propagated
    expect(config.autoPauseOnEmpty).toBe(true);
    for (const bot of fakeBots) {
      expect(bot.autoPauseCalls).toEqual([]);
    }
  });

  it("GET /settings includes adminGroups reflecting config", async () => {
    config.adminGroups = [6, 8];
    const res = await request(app).get("/api/bot/settings").set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(res.body.adminGroups).toEqual([6, 8]);
  });

  it("POST /settings persists a validated adminGroups and GET returns it", async () => {
    const res = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ adminGroups: [6, 8] });
    expect(res.status).toBe(200);
    expect(res.body.adminGroups).toEqual([6, 8]);
    expect(config.adminGroups).toEqual([6, 8]);
    const followUp = await request(app).get("/api/bot/settings").set("Cookie", cookie);
    expect(followUp.body.adminGroups).toEqual([6, 8]);
  });

  it("POST /settings filters invalid adminGroups entries (negative, non-integer, non-number)", async () => {
    const res = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ adminGroups: [6, -1, 2.5, "x", 8] });
    expect(res.status).toBe(200);
    expect(config.adminGroups).toEqual([6, 8]);
  });

  it("POST /settings ignores a non-array adminGroups (leaves config unchanged)", async () => {
    config.adminGroups = [6];
    const res = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ adminGroups: "6" });
    expect(res.status).toBe(200);
    expect(config.adminGroups).toEqual([6]);
  });

  it("GET /settings echoes savedQueuesEnabled + playKeepsQueue (default false)", async () => {
    const res = await request(app).get("/api/bot/settings").set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(res.body.savedQueuesEnabled).toBe(false);
    expect(res.body.playKeepsQueue).toBe(false);
  });

  it("POST /settings persists savedQueuesEnabled and playKeepsQueue", async () => {
    const res = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ savedQueuesEnabled: true, playKeepsQueue: true });
    expect(res.status).toBe(200);
    expect(res.body.savedQueuesEnabled).toBe(true);
    expect(res.body.playKeepsQueue).toBe(true);
    expect(config.savedQueuesEnabled).toBe(true);
    expect(config.playKeepsQueue).toBe(true);

    const get = await request(app).get("/api/bot/settings").set("Cookie", cookie);
    expect(get.body.savedQueuesEnabled).toBe(true);
    expect(get.body.playKeepsQueue).toBe(true);
  });

  it("POST /settings ignores non-boolean savedQueuesEnabled without 400", async () => {
    const res = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ savedQueuesEnabled: "nope" });
    expect(res.status).toBe(200);
    expect(config.savedQueuesEnabled).toBe(false); // unchanged from default
  });
});

describe("bot router /settings guest-mode gating + persistence", () => {
  let tmpDir: string;
  let configPath: string;
  let config: BotConfig;
  let botDb: BotDatabase;
  const onGuestPolicyChanged = vi.fn();

  beforeEach(() => {
    onGuestPolicyChanged.mockClear();
    botDb = createDatabase(":memory:");
    tmpDir = mkdtempSync(join(tmpdir(), "botsettings-gm-"));
    configPath = join(tmpDir, "config.json");
    config = getDefaultConfig();
  });

  afterEach(() => {
    botDb.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  /** Mounts createBotRouter with an injected req.user (no session/cookie). */
  function mountBot(injectUser: () => unknown, bot = makeFakeBot()): express.Express {
    const fakeManager = { getAllBots: () => [bot] } as unknown as BotManager;
    const avatarStore = createAvatarStore(tmpDir);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as { user?: unknown }).user = injectUser(); next(); });
    app.use(
      "/api/bot",
      createBotRouter(fakeManager, config, configPath, pino({ level: "silent" }), botDb, avatarStore, onGuestPolicyChanged),
    );
    return app;
  }

  it("GET /settings is 403 for guests and includes guestMode for admins", async () => {
    const guestApp = mountBot(() => ({ role: "guest", guest: { uploadLocalAudio: true } }));
    expect((await request(guestApp).get("/api/bot/settings")).status).toBe(403);
    const adminApp = mountBot(() => ({ role: "admin" }));
    const res = await request(adminApp).get("/api/bot/settings");
    expect(res.status).toBe(200);
    expect(res.body.guestMode).toBeDefined();
    expect(res.body.guestMode.enabled).toBe(false);
  });

  it.each([
    ["enabled", { guestMode: { enabled: true } }],
    ["bots", { guestMode: { bots: ["bot1"] } }],
    ["permissions", { guestMode: { permissions: { playNext: true } } }],
    ["mixed settings", { idleTimeoutMinutes: 12, guestMode: { enabled: true } }],
    ["mixed upload permission", { localAudioEnabled: false, guestMode: { permissions: { uploadLocalAudio: true } } }],
    ["null guestMode", { idleTimeoutMinutes: 12, guestMode: null }],
  ] as const)("rejects guestMode writes (%s) from members with bot.manage before any changes", async (_, body) => {
    const memberApp = mountBot(() => ({ role: "member", capabilities: new Set(["bot.manage"]) }));
    const before = structuredClone(config);

    await request(memberApp).post("/api/bot/settings").send(body).expect(403);

    expect(config).toEqual(before);
    expect(existsSync(configPath)).toBe(false);
    expect(onGuestPolicyChanged).not.toHaveBeenCalled();
  });

  it("allows members with bot.manage to save ordinary settings without refreshing guest policy", async () => {
    const memberApp = mountBot(() => ({ role: "member", capabilities: new Set(["bot.manage"]) }));
    await request(memberApp).post("/api/bot/settings").send({ idleTimeoutMinutes: 12 }).expect(200);
    expect(config.idleTimeoutMinutes).toBe(12);
    expect(JSON.parse(readFileSync(configPath, "utf-8")).idleTimeoutMinutes).toBe(12);
    expect(onGuestPolicyChanged).not.toHaveBeenCalled();
  });

  it("keeps guest uploads and other live settings unchanged when the config write fails", async () => {
    const bot = makeFakeBot();
    const app = mountBot(() => ({ role: "admin" }), bot);
    config.guestMode.enabled = true;
    config.localAudioEnabled = false;
    const before = structuredClone(config);
    mkdirSync(configPath); // The atomic rename cannot replace a directory with a file.

    const res = await request(app).post("/api/bot/settings").send({
      localAudioEnabled: true,
      guestMode: { bots: ["bot1"], permissions: { uploadLocalAudio: true, addToQueue: false } },
      idleTimeoutMinutes: 12,
      voiceDucking: { enabled: true },
      jellyfin: { serverUrl: "https://library.example" },
      enabledProviders: ["youtube"],
    }).expect(500);

    expect(config).toEqual(before);
    expect(onGuestPolicyChanged).not.toHaveBeenCalled();
    expect(bot.idleTimeoutCalls).toEqual([]);
    expect(bot.voiceDuckingCalls).toEqual([]);
    expect(res.body.error).toBeTruthy();
    expect(res.body.error).not.toContain(configPath);
  });

  it("persists and applies an admin's guestMode changes alongside ordinary settings", async () => {
    const adminApp = mountBot(() => ({ role: "admin" }));
    const { guestMode, voiceDucking, jellyfin } = config;
    const permissions = guestMode.permissions;
    const res = await request(adminApp).post("/api/bot/settings").send({
      idleTimeoutMinutes: 12,
      guestMode: { enabled: true, bots: ["bot1"], permissions: { playNext: true, uploadLocalAudio: true } },
      voiceDucking: { enabled: true },
      jellyfin: { serverUrl: "https://library.example" },
    });
    expect(res.status).toBe(200);
    expect(res.body.guestMode.enabled).toBe(true);
    expect(res.body.guestMode.bots).toEqual(["bot1"]);
    expect(res.body.guestMode.permissions.playNext).toBe(true);
    expect(res.body.guestMode.permissions.addToQueue).toBe(true);
    expect(guestMode.enabled).toBe(true);
    expect(permissions.uploadLocalAudio).toBe(true);
    expect(voiceDucking.enabled).toBe(true);
    expect(jellyfin.serverUrl).toBe("https://library.example");
    expect(config.guestMode).toEqual(res.body.guestMode);
    const persisted = JSON.parse(readFileSync(configPath, "utf-8"));
    expect(persisted.idleTimeoutMinutes).toBe(12);
    expect(persisted.guestMode).toEqual(res.body.guestMode);
    expect(onGuestPolicyChanged).toHaveBeenCalledExactlyOnceWith(res.body.guestMode);
  });

  it("persists upload-only access independently of queue access across reloads", async () => {
    const app = mountBot(() => ({ role: "admin" }));
    const permissions = { uploadLocalAudio: true, addToQueue: false };
    const saved = await request(app).post("/api/bot/settings").send({ guestMode: { permissions } }).expect(200);
    expect(saved.body.guestMode.permissions).toMatchObject(permissions);
    expect(loadConfig(configPath).guestMode.permissions).toMatchObject(permissions);
  });

  it("keeps uploads on for unrelated edits but disables them for an explicit invalid value", async () => {
    const app = mountBot(() => ({ role: "admin" }));
    config.guestMode.permissions.uploadLocalAudio = true;
    await request(app).post("/api/bot/settings").send({ guestMode: { permissions: { skip: true } } }).expect(200);
    expect(loadConfig(configPath).guestMode.permissions.uploadLocalAudio).toBe(true);
    await request(app).post("/api/bot/settings").send({ guestMode: { permissions: { uploadLocalAudio: "true" } } }).expect(200);
    expect(loadConfig(configPath).guestMode.permissions.uploadLocalAudio).toBe(false);
  });

  it("POST /settings is 403 for a member lacking bot.manage", async () => {
    const memberApp = mountBot(() => ({ role: "member", capabilities: new Set([]) }));
    const res = await request(memberApp)
      .post("/api/bot/settings")
      .send({ idleTimeoutMinutes: 10 });
    expect(res.status).toBe(403);
    expect(config.idleTimeoutMinutes).toBe(0);
  });
});

describe("bot router /settings jellyfin block + enabledProviders", () => {
  let tmpDir: string;
  let configPath: string;
  let config: BotConfig;
  let botDb: BotDatabase;
  let configureCalls: JellyfinConfig[];
  let subsonicConfigureCalls: SubsonicConfig[];
  const invalidateSubsonicPlayback = vi.fn();

  beforeEach(() => {
    botDb = createDatabase(":memory:");
    tmpDir = mkdtempSync(join(tmpdir(), "botsettings-jf-"));
    configPath = join(tmpDir, "config.json");
    config = getDefaultConfig();
    configureCalls = [];
    subsonicConfigureCalls = [];
    invalidateSubsonicPlayback.mockClear();
  });

  afterEach(() => {
    botDb.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  function mountBot(user: unknown = { role: "admin" }): express.Express {
    const fakeManager = { getAllBots: () => [{ invalidateSubsonicPlayback }] } as unknown as BotManager;
    const avatarStore = createAvatarStore(tmpDir);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as { user?: unknown }).user = user; next(); });
    app.use(
      "/api/bot",
      createBotRouter(
        fakeManager, config, configPath, pino({ level: "silent" }), botDb, avatarStore,
        undefined,
        { configure: (cfg: JellyfinConfig) => configureCalls.push({ ...cfg }) },
        { configure: (cfg: SubsonicConfig) => subsonicConfigureCalls.push({ ...cfg }) },
      ),
    );
    return app;
  }

  it("hides private Subsonic connection details from callers without bot.manage", async () => {
    config.subsonic = { serverUrl: "https://music.example", username: "private", password: "secret" };
    const member = mountBot({ role: "member", capabilities: new Set() });
    const response = await request(member).get("/api/bot/settings").expect(200);
    expect(response.body.subsonic).toBeUndefined();
    await request(member).post("/api/bot/settings").send({ enabledProviders: ["subsonic"] }).expect(403);
    expect(config.enabledProviders).not.toContain("subsonic");
  });

  it("invalidates active Subsonic playback even for an enabledProviders-only change", async () => {
    config.subsonic = { serverUrl: "https://music.example", username: "private", password: "secret" };
    config.enabledProviders.push("subsonic");
    await request(mountBot()).post("/api/bot/settings").send({ enabledProviders: ["youtube"] }).expect(200);
    expect(invalidateSubsonicPlayback).toHaveBeenCalledTimes(1);
    expect(config.subsonic.password).toBe("secret");
  });

  it("hot-configures Subsonic, masks credentials, and toggles that source independently", async () => {
    const app = mountBot();
    const originalSources = [...config.enabledProviders];
    const connection = { serverUrl: "https://music.example.com/rest", username: "listener", password: "secret" };
    const enabled = await request(app).post("/api/bot/settings")
      .send({ subsonic: connection, enabledProviders: [...originalSources, "subsonic"], defaultPlatform: "subsonic" })
      .expect(200);
    expect(enabled.body.enabledProviders).toEqual([...originalSources, "subsonic"]);
    expect(enabled.body.defaultPlatform).toBe("subsonic");
    expect(enabled.body.subsonic).toEqual({
      serverUrl: connection.serverUrl, username: connection.username, hasPassword: true,
    });
    const settings = await request(app).get("/api/bot/settings").expect(200);
    expect(settings.body.subsonic).toEqual(enabled.body.subsonic);
    expect(subsonicConfigureCalls).toEqual([connection]);
    expect(JSON.parse(readFileSync(configPath, "utf-8")).subsonic).toEqual(connection);

    await request(app).post("/api/bot/settings")
      .send({ subsonic: { serverUrl: "https://other.example.com", password: "" } }).expect(400);
    expect(subsonicConfigureCalls).toHaveLength(1);

    const untouched = await request(app).post("/api/bot/settings")
      .send({ subsonic: { password: "" } }).expect(200);
    expect(untouched.body.enabledProviders).toEqual([...originalSources, "subsonic"]);

    const disabled = await request(app).post("/api/bot/settings")
      .send({ subsonic: { password: "" }, enabledProviders: originalSources }).expect(200);
    expect(disabled.body.enabledProviders).toEqual(originalSources);
    expect(disabled.body.defaultPlatform).toBeNull();
    expect(subsonicConfigureCalls[1]).toEqual(connection);
  });

  it("GET /settings exposes a masked jellyfin block (no password/apiKey echo)", async () => {
    config.jellyfin.serverUrl = "https://jf.example.com";
    config.jellyfin.password = "secret";
    const res = await request(mountBot()).get("/api/bot/settings");
    expect(res.status).toBe(200);
    expect(res.body.jellyfin).toEqual({
      serverUrl: "https://jf.example.com",
      authMode: "userpass",
      username: "",
      userId: "",
      hasPassword: true,
      hasApiKey: false,
    });
    expect(res.body.enabledProviders).toEqual(["youtube", "soundcloud", "stream"]);
  });

  it("POST /settings merges jellyfin, keeps stored secrets on blank, hot-configures", async () => {
    config.jellyfin.password = "stored-pw";
    const app = mountBot();
    const res = await request(app).post("/api/bot/settings").send({
      jellyfin: { serverUrl: "https://jf.example.com///", username: "bob", password: "" },
    });
    expect(res.status).toBe(200);
    expect(config.jellyfin.serverUrl).toBe("https://jf.example.com");
    expect(config.jellyfin.username).toBe("bob");
    expect(config.jellyfin.password).toBe("stored-pw");
    expect(res.body.jellyfin.hasPassword).toBe(true);
    expect(configureCalls).toHaveLength(1);
    expect(configureCalls[0].serverUrl).toBe("https://jf.example.com");
    expect(configureCalls[0].password).toBe("stored-pw");
    const onDisk = JSON.parse(readFileSync(configPath, "utf-8"));
    expect(onDisk.jellyfin.username).toBe("bob");
  });

  it("POST /settings filters enabledProviders to known providers", async () => {
    const res = await request(mountBot()).post("/api/bot/settings").send({
      enabledProviders: ["jellyfin", "youtube", "bogus", 42],
    });
    expect(res.status).toBe(200);
    expect(res.body.enabledProviders).toEqual(["jellyfin", "youtube"]);
    expect(config.enabledProviders).toEqual(["jellyfin", "youtube"]);
    expect(configureCalls).toHaveLength(0);
  });

  it("GET /settings exposes defaultPlatform (null by default)", async () => {
    const res = await request(mountBot()).get("/api/bot/settings");
    expect(res.status).toBe(200);
    expect(res.body.defaultPlatform).toBeNull();
  });

  it("POST /settings sets an enabled defaultPlatform and persists it", async () => {
    const res = await request(mountBot()).post("/api/bot/settings").send({
      defaultPlatform: "soundcloud",
    });
    expect(res.status).toBe(200);
    expect(res.body.defaultPlatform).toBe("soundcloud");
    expect(config.defaultPlatform).toBe("soundcloud");
    const onDisk = JSON.parse(readFileSync(configPath, "utf-8"));
    expect(onDisk.defaultPlatform).toBe("soundcloud");
  });

  it("POST /settings ignores an unknown or disabled defaultPlatform", async () => {
    const app = mountBot();
    await request(app).post("/api/bot/settings").send({ defaultPlatform: "jellyfin" });
    expect(config.defaultPlatform).toBeNull();
    await request(app).post("/api/bot/settings").send({ defaultPlatform: "bogus" });
    expect(config.defaultPlatform).toBeNull();
  });

  it("POST /settings clears defaultPlatform with null", async () => {
    const app = mountBot();
    await request(app).post("/api/bot/settings").send({ defaultPlatform: "soundcloud" });
    expect(config.defaultPlatform).toBe("soundcloud");
    const res = await request(app).post("/api/bot/settings").send({ defaultPlatform: null });
    expect(res.body.defaultPlatform).toBeNull();
    expect(config.defaultPlatform).toBeNull();
  });

  it("POST /settings drops a default whose source gets disabled in the same request", async () => {
    const app = mountBot();
    await request(app).post("/api/bot/settings").send({ defaultPlatform: "soundcloud" });
    expect(config.defaultPlatform).toBe("soundcloud");
    const res = await request(app).post("/api/bot/settings").send({
      enabledProviders: ["youtube", "stream"],
    });
    expect(res.body.defaultPlatform).toBeNull();
    expect(config.defaultPlatform).toBeNull();
  });
});

describe("bot router CRUD & allow-list validation (T034)", () => {
  let botDb: BotDatabase;
  let tmpDir: string;
  let configPath: string;
  let config: BotConfig;
  let cookie: string;
  let savedConfig: Record<string, unknown> | null;
  let createdPayloads: unknown[];
  let updatedPayloads: Array<{ id: string; patch: unknown }>;
  let app: express.Express;

  beforeEach(async () => {
    botDb = createDatabase(":memory:");
    const users = createUserStore(botDb.db);
    const sessions = createSessionStore(botDb.db);
    const admin = await users.createUser("admin", "pw-admin", "admin");
    cookie = `${SESSION_COOKIE_NAME}=${sessions.createSession(admin.id).token}`;
    tmpDir = mkdtempSync(join(tmpdir(), "botcrud-"));
    configPath = join(tmpDir, "config.json");
    config = getDefaultConfig();
    createdPayloads = [];
    updatedPayloads = [];
    savedConfig = {
      id: "bot-1",
      name: "Main",
      serverAddress: "ts.example.com",
      serverPort: 9987,
      nickname: "MusicBot",
      defaultChannel: "",
      channelId: "",
      channelPassword: "",
      serverPassword: "",
      serverProtocol: "ts6",
      ts6ApiKey: "super-secret-api-key",
      identity: "private-identity-blob",
      autoStart: false,
      allowedGroups: [6, 12],
      allowedUsers: ["uid-alice="],
    };

    const fakeManager = {
      getAllBots: () => [],
      getBot: (id: string) =>
        id === "bot-1"
          ? { getStatus: () => ({ id: "bot-1", name: "Main", connected: true }) }
          : undefined,
      getBotConfig: (id: string) => (id === "bot-1" ? savedConfig : null),
      createBot: vi.fn(async (params: unknown) => {
        createdPayloads.push(params);
        return { getStatus: () => ({ id: "bot-new", ...(params as object) }) };
      }),
      updateBot: vi.fn((id: string, patch: unknown) => {
        updatedPayloads.push({ id, patch });
      }),
    } as unknown as BotManager;

    app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use("/api", createRequireAuth(sessions, createPermissionStore(botDb.db), () => config.guestMode));
    app.use(
      "/api/bot",
      createBotRouter(fakeManager, config, configPath, pino({ level: "silent" }), botDb, createAvatarStore(tmpDir)),
    );
  });

  afterEach(() => {
    botDb.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("POST /api/bot creates a bot with defaults and normalized allow-lists", async () => {
    const res = await request(app)
      .post("/api/bot")
      .set("Cookie", cookie)
      .send({
        name: " Main Bot ",
        serverAddress: " ts.example.com ",
        nickname: " Music ",
        serverProtocol: "ts6",
        ts6ApiKey: "secret-key",
        autoStart: true,
        allowedGroups: [6, 12, 6],
        allowedUsers: [" uid-alice= ", "uid-bob=", "uid-alice=", "   "],
      });

    expect(res.status).toBe(201);
    expect(createdPayloads).toEqual([
      expect.objectContaining({
        name: "Main Bot",
        serverAddress: "ts.example.com",
        serverPort: 9987,
        nickname: "Music",
        serverProtocol: "ts6",
        ts6ApiKey: "secret-key",
        autoStart: true,
        allowedGroups: [6, 12],
        allowedUsers: ["uid-alice=", "uid-bob="],
      }),
    ]);
  });

  it("POST /api/bot rejects invalid serverPort, serverProtocol, autoStart, and allow-lists", async () => {
    const base = { name: "Bot", serverAddress: "127.0.0.1", nickname: "Bot" };
    for (const bad of [
      { ...base, name: "   " },
      { ...base, serverPort: 0 },
      { ...base, serverPort: 70000 },
      { ...base, serverPort: 9987.5 },
      { ...base, serverProtocol: "ts4" },
      { ...base, autoStart: "true" },
      { ...base, allowedGroups: [-1] },
      { ...base, allowedGroups: "6" },
      { ...base, allowedUsers: [123] },
    ]) {
      const res = await request(app).post("/api/bot").set("Cookie", cookie).send(bad);
      expect(res.status).toBe(400);
      expect(typeof res.body.error).toBe("string");
    }
    expect(createdPayloads).toHaveLength(0);
  });

  it("GET /api/bot/:id/config strips ts6ApiKey, serverPassword, channelPassword, and identity while exposing boolean presence flags", async () => {
    savedConfig!.serverPassword = "secret-server-pw";
    savedConfig!.channelPassword = "secret-channel-pw";
    const res = await request(app).get("/api/bot/bot-1/config").set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(res.body.ts6ApiKey).toBeUndefined();
    expect(res.body.serverPassword).toBeUndefined();
    expect(res.body.channelPassword).toBeUndefined();
    expect(res.body.identity).toBeUndefined();
    expect(res.body.hasTs6ApiKey).toBe(true);
    expect(res.body.hasServerPassword).toBe(true);
    expect(res.body.hasChannelPassword).toBe(true);
    expect(res.body.allowedGroups).toEqual([6, 12]);
    expect(res.body.allowedUsers).toEqual(["uid-alice="]);
  });

  it("PUT /api/bot/:id preserves secrets when blank and forwards explicit clear flags (#30)", async () => {
    const res = await request(app)
      .put("/api/bot/bot-1")
      .set("Cookie", cookie)
      .send({
        channelPassword: "",
        serverPassword: "",
        clearChannelPassword: true,
      });
    expect(res.status).toBe(200);
    expect(updatedPayloads).toEqual([
      {
        id: "bot-1",
        patch: expect.objectContaining({
          channelPassword: undefined,
          serverPassword: undefined,
          clearChannelPassword: true,
          clearServerPassword: false,
        }),
      },
    ]);
  });

  it("PUT /api/bot/:id validates and forwards live allow-list updates via botManager.updateBot", async () => {
    const invalid = await request(app)
      .put("/api/bot/bot-1")
      .set("Cookie", cookie)
      .send({ allowedGroups: [-2] });
    expect(invalid.status).toBe(400);

    const res = await request(app)
      .put("/api/bot/bot-1")
      .set("Cookie", cookie)
      .send({
        serverPort: 10001,
        serverProtocol: "ts3",
        allowedGroups: [6, 9],
        allowedUsers: [" uid-new= "],
      });
    expect(res.status).toBe(200);
    expect(updatedPayloads).toEqual([
      {
        id: "bot-1",
        patch: expect.objectContaining({
          serverPort: 10001,
          serverProtocol: "ts3",
          allowedGroups: [6, 9],
          allowedUsers: ["uid-new="],
        }),
      },
    ]);
  });

  it("POST /api/bot/settings validates webHost/webPort and returns restartRequired when changed", async () => {
    const badHost = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ webHost: "   " });
    expect(badHost.status).toBe(400);

    const badPort = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ webPort: 70000 });
    expect(badPort.status).toBe(400);

    const unchanged = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ webHost: "127.0.0.1", webPort: 19300 });
    expect(unchanged.status).toBe(200);
    expect(unchanged.body.restartRequired).toBeUndefined();

    const changed = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ webHost: "127.0.0.2", webPort: 19400 });
    expect(changed.status).toBe(200);
    expect(changed.body.webHost).toBe("127.0.0.2");
    expect(changed.body.webPort).toBe(19400);
    expect(changed.body.restartRequired).toBe(true);
  });

  it("POST /api/bot/settings validates proxy, masks password, preserves password on unchanged host+port+username, and clears on change or clearPassword", async () => {
    const missingHost = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ proxy: { enabled: true, protocol: "socks5", host: "", port: 1080 } });
    expect(missingHost.status).toBe(400);

    const badProto = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ proxy: { enabled: false, protocol: "ftp", host: "127.0.0.1", port: 1080 } });
    expect(badProto.status).toBe(400);

    const saved = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({
        proxy: {
          enabled: true,
          protocol: "socks5",
          host: "127.0.0.1",
          port: 1080,
          username: "alice",
          password: "secret-proxy-password",
        },
      });
    expect(saved.status).toBe(200);
    expect(saved.body.proxy).toEqual({
      enabled: true,
      protocol: "socks5",
      host: "127.0.0.1",
      port: 1080,
      username: "alice",
      hasPassword: true,
    });
    expect(saved.body.proxy.password).toBeUndefined();
    expect(config.proxy.password).toBe("secret-proxy-password");

    // Same host+port+username with blank password preserves stored password
    const preserved = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({
        proxy: { enabled: true, protocol: "http", host: "127.0.0.1", port: 1080, username: "alice", password: "" },
      });
    expect(preserved.status).toBe(200);
    expect(preserved.body.proxy.hasPassword).toBe(true);
    expect(config.proxy.password).toBe("secret-proxy-password");

    // clearPassword: true removes stored password
    const cleared = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ proxy: { clearPassword: true } });
    expect(cleared.status).toBe(200);
    expect(cleared.body.proxy.hasPassword).toBe(false);
    expect(config.proxy.password).toBe("");

    // Changing host clears stored password unless new password provided
    config.proxy.password = "temp-secret";
    const hostChanged = await request(app)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({ proxy: { host: "10.0.0.2" } });
    expect(hostChanged.status).toBe(200);
    expect(hostChanged.body.proxy.hasPassword).toBe(false);
    expect(config.proxy.password).toBe("");
  });

  it("live-reconfigures ProxyRuntime on POST /api/bot/settings and exposes non-mutating POST /api/bot/settings/proxy/test (T047)", async () => {
    const reconfigure = vi.fn(async () => {});
    const testConnectivity = vi.fn(async () => ({ ok: true, latencyMs: 42 }));
    const fakeProxyRuntime = { reconfigure, testConnectivity };

    const proxyApp = express();
    proxyApp.use(express.json());
    proxyApp.use(cookieParser());
    const sessions = createSessionStore(botDb.db);
    const permissions = createPermissionStore(botDb.db);
    const users = createUserStore(botDb.db);
    const member = await users.createUser("member-proxy", "pw-member-1", "member");
    const memberCookie = `${SESSION_COOKIE_NAME}=${sessions.createSession(member.id).token}`;
    proxyApp.use("/api", createRequireAuth(sessions, permissions, () => config.guestMode));
    proxyApp.use(
      "/api/bot",
      createBotRouter(
        { getAllBots: () => [], getBot: () => undefined } as unknown as BotManager,
        config,
        configPath,
        pino({ level: "silent" }),
        botDb,
        createAvatarStore(tmpDir),
        undefined,
        undefined,
        undefined,
        undefined,
        fakeProxyRuntime as any,
      ),
    );

    // Non-manager gets 403 on proxy test
    const forbidden = await request(proxyApp)
      .post("/api/bot/settings/proxy/test")
      .set("Cookie", memberCookie)
      .send({ protocol: "http", host: "127.0.0.1", port: 7890 });
    expect(forbidden.status).toBe(403);

    // Updating proxy settings triggers live proxyRuntime.reconfigure without restart
    const updateRes = await request(proxyApp)
      .post("/api/bot/settings")
      .set("Cookie", cookie)
      .send({
        proxy: {
          enabled: true,
          protocol: "socks5",
          host: "127.0.0.1",
          port: 1080,
          username: "alice",
          password: "saved-password",
        },
      });
    expect(updateRes.status).toBe(200);
    expect(reconfigure).toHaveBeenCalledTimes(1);
    expect(reconfigure).toHaveBeenCalledWith({
      enabled: true,
      protocol: "socks5",
      host: "127.0.0.1",
      port: 1080,
      username: "alice",
      password: "saved-password",
    });

    // POST /api/bot/settings/proxy/test tests candidate without mutating saved config
    const testRes = await request(proxyApp)
      .post("/api/bot/settings/proxy/test")
      .set("Cookie", cookie)
      .send({
        protocol: "http",
        host: "127.0.0.1",
        port: 9090,
        username: "bob",
        password: "candidate-password",
      });
    expect(testRes.status).toBe(200);
    expect(testRes.body).toEqual({ ok: true, latencyMs: 42 });
    expect(testConnectivity).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: true,
        protocol: "http",
        host: "127.0.0.1",
        port: 9090,
        username: "bob",
        password: "candidate-password",
      }),
    );
    // Saved config remains untouched!
    expect(config.proxy.protocol).toBe("socks5");
    expect(config.proxy.port).toBe(1080);
    expect(config.proxy.password).toBe("saved-password");
  });

  it("exposes and updates commandPrefix via GET/POST /api/bot/settings and notifies bots", async () => {
    const onCommandPrefixChanged = vi.fn();
    const fakeManager = {
      getAllBots: () => [{ onCommandPrefixChanged }],
      getBot: () => undefined,
    } as unknown as BotManager;
    const prefixApp = express();
    prefixApp.use(express.json());
    prefixApp.use((req, _res, next) => {
      (req as { user?: unknown }).user = { id: "a", username: "admin", role: "admin", bots: "all", capabilities: new Set() };
      next();
    });
    prefixApp.use(
      "/api/bot",
      createBotRouter(fakeManager, config, configPath, pino({ level: "silent" }), botDb, createAvatarStore(tmpDir)),
    );

    const initial = await request(prefixApp).get("/api/bot/settings").expect(200);
    expect(initial.body.commandPrefix).toBe("!");

    await request(prefixApp).post("/api/bot/settings").send({ commandPrefix: "   " }).expect(400);
    await request(prefixApp).post("/api/bot/settings").send({ commandPrefix: "! play" }).expect(400);
    await request(prefixApp).post("/api/bot/settings").send({ commandPrefix: "123456789" }).expect(400);

    const updated = await request(prefixApp).post("/api/bot/settings").send({ commandPrefix: "." }).expect(200);
    expect(updated.body.commandPrefix).toBe(".");
    expect(config.commandPrefix).toBe(".");
    expect(onCommandPrefixChanged).toHaveBeenCalledTimes(1);
    expect(JSON.parse(readFileSync(configPath, "utf-8")).commandPrefix).toBe(".");
  });

  it("lists TeamSpeak channels via GET /:id/channels and moves bot via POST /:id/channel with RBAC", async () => {
    let currentChannelId = "10";
    let currentChannelName = "Lobby";
    const joinChannel = vi.fn(async (target: string) => {
      if (target === "bad") throw new Error("Channel not found");
      currentChannelId = target === "22" ? "22" : "30";
      currentChannelName = target === "22" ? "Music Room" : target;
    });
    const bot = {
      id: "bot-1",
      isConnected: () => true,
      listChannels: vi.fn(async () => [
        { id: "10", name: "Lobby", parentId: "0", hasPassword: false },
        { id: "22", name: "Music Room", parentId: "0", hasPassword: true },
      ]),
      joinChannel,
      getStatus: () => ({
        id: "bot-1",
        name: "Main",
        connected: true,
        channelId: currentChannelId,
        channelName: currentChannelName,
      }),
    };
    const fakeManager = {
      getAllBots: () => [bot],
      getBot: (id: string) => (id === "bot-1" ? bot : undefined),
    } as unknown as BotManager;

    const mountWithUser = (user: unknown) => {
      const chApp = express();
      chApp.use(express.json());
      chApp.use((req, _res, next) => { (req as { user?: unknown }).user = user; next(); });
      chApp.use(
        "/api/bot",
        createBotRouter(fakeManager, config, configPath, pino({ level: "silent" }), botDb, createAvatarStore(tmpDir)),
      );
      return chApp;
    };

    // Member without bot.manage gets 403
    const memberApp = mountWithUser({ id: "m", username: "m", role: "member", bots: "all", capabilities: new Set(["player.control"]) });
    await request(memberApp).get("/api/bot/bot-1/channels").expect(403);
    await request(memberApp).post("/api/bot/bot-1/channel").send({ channelId: "22" }).expect(403);

    // Admin lists channels & moves live
    const adminApp = mountWithUser({ id: "a", username: "admin", role: "admin", bots: "all", capabilities: new Set() });
    const listRes = await request(adminApp).get("/api/bot/bot-1/channels").expect(200);
    expect(listRes.body).toEqual({
      connected: true,
      currentChannelId: "10",
      currentChannelName: "Lobby",
      channels: [
        { id: "10", name: "Lobby", parentId: "0", hasPassword: false },
        { id: "22", name: "Music Room", parentId: "0", hasPassword: true },
      ],
    });

    await request(adminApp).post("/api/bot/bot-1/channel").send({}).expect(400);
    const moveRes = await request(adminApp)
      .post("/api/bot/bot-1/channel")
      .send({ channelId: "22", password: "secret" })
      .expect(200);
    expect(joinChannel).toHaveBeenCalledWith("22", "secret");
    expect(moveRes.body).toEqual({ ok: true, channelId: "22", channelName: "Music Room" });

    const errRes = await request(adminApp).post("/api/bot/bot-1/channel").send({ channelName: "bad" }).expect(400);
    expect(errRes.body.error).toContain("Channel not found");
  });
});
