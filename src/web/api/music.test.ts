import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import express from "express";
import cookieParser from "cookie-parser";
import request from "supertest";
import pino from "pino";
import { AxiosError } from "axios";
import { existsSync, mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SongUrlUnavailable, type MusicProvider, type SearchResult } from "../../music/provider.js";
import { SubsonicProvider } from "../../music/subsonic.js";
import { getDefaultConfig, loadConfig, type BotConfig } from "../../data/config.js";
import { createDatabase, type BotDatabase } from "../../data/database.js";
import { createUserStore, GUEST_USER_ID } from "../../data/users.js";
import { createSessionStore } from "../../data/sessions.js";
import { createPermissionStore } from "../../data/permissions.js";
import { createRequireAuth } from "../middleware/requireAuth.js";
import { SESSION_COOKIE_NAME } from "../auth/validateSession.js";
import { createMusicRouter, createLocalUploadBody } from "./music.js";

const empty: SearchResult = { songs: [], albums: [], playlists: [] };

function fakeProvider(platform: MusicProvider["platform"]): MusicProvider {
  return {
    platform,
    search: vi.fn().mockResolvedValue(empty),
  } as unknown as MusicProvider;
}

describe("music router GET /search offset pagination", () => {
  let app: express.Express;
  let youtube: MusicProvider;

  beforeEach(() => {
    youtube = fakeProvider("youtube");
    const router = createMusicRouter({
      youtubeProvider: youtube,
      logger: pino({ level: "silent" }),
    });
    app = express();
    app.use("/api/music", router);
  });

  it("parses offset and passes it as the 3rd arg to provider.search", async () => {
    const res = await request(app).get("/api/music/search?q=hello&limit=20&offset=20");
    expect(res.status).toBe(200);
    expect(youtube.search).toHaveBeenCalledWith("hello", 20, 20);
  });

  it("defaults a missing offset to 0", async () => {
    const res = await request(app).get("/api/music/search?q=hello&limit=20");
    expect(res.status).toBe(200);
    expect(youtube.search).toHaveBeenCalledWith("hello", 20, 0);
  });

  it("clamps a negative offset to 0", async () => {
    const res = await request(app).get("/api/music/search?q=hello&limit=20&offset=-5");
    expect(res.status).toBe(200);
    expect(youtube.search).toHaveBeenCalledWith("hello", 20, 0);
  });

  it("keeps provider request credentials out of search errors", async () => {
    const logger = pino({ level: "silent" });
    const logError = vi.spyOn(logger, "error");
    const privateCookie = "TOKEN=test-private-session";
    vi.mocked(youtube.search).mockRejectedValueOnce(new AxiosError(`Provider request failed: ${privateCookie}`));
    const route = express();
    route.use("/api/music", createMusicRouter({ youtubeProvider: youtube, logger }));
    const res = await request(route).get("/api/music/search?q=test").expect(500);
    expect(res.text).not.toContain(privateCookie);
    expect(JSON.stringify(logError.mock.calls)).not.toContain(privateCookie);
  });
});

describe("music router provider gating (enabledProviders) + jellyfin endpoints", () => {
  function jellyfinFake(): MusicProvider {
    return {
      platform: "jellyfin",
      search: vi.fn().mockResolvedValue(empty),
      getQuality: vi.fn().mockReturnValue("direct"),
      getLatestAlbums: vi
        .fn()
        .mockResolvedValue([{ id: "a1", name: "Album", platform: "jellyfin" }]),
      getFavoriteSongs: vi.fn().mockResolvedValue([]),
    } as unknown as MusicProvider;
  }

  function mount(config: BotConfig) {
    const youtube = fakeProvider("youtube");
    const soundcloud = fakeProvider("soundcloud");
    const jellyfin = jellyfinFake();
    const router = createMusicRouter({
      youtubeProvider: youtube,
      soundcloudProvider: soundcloud,
      jellyfinProvider: jellyfin,
      logger: pino({ level: "silent" }),
      config,
    });
    const app = express();
    app.use("/api/music", router);
    return { app, youtube, soundcloud, jellyfin };
  }

  it("routes a platform-less /search to the default platform (youtube)", async () => {
    const { app, youtube, jellyfin } = mount(getDefaultConfig());
    const res = await request(app).get("/api/music/search?q=hello");
    expect(res.status).toBe(200);
    expect(youtube.search).toHaveBeenCalledWith("hello", 20, 0);
    expect(jellyfin.search).not.toHaveBeenCalled();
  });

  it("rejects a disabled platform with 400 without calling its provider", async () => {
    const { app, jellyfin } = mount(getDefaultConfig());
    const res = await request(app).get("/api/music/search?q=hello&platform=jellyfin");
    expect(res.status).toBe(400);
    expect(jellyfin.search).not.toHaveBeenCalled();
  });

  it("allows an explicitly enabled jellyfin platform", async () => {
    const config = getDefaultConfig();
    config.enabledProviders = [...config.enabledProviders, "jellyfin"];
    const { app, jellyfin } = mount(config);
    const res = await request(app).get("/api/music/search?q=hello&platform=jellyfin");
    expect(res.status).toBe(200);
    expect(jellyfin.search).toHaveBeenCalledWith("hello", 20, 0);
  });

  it("GET /providers reports enabled sources and the default platform", async () => {
    const { app } = mount(getDefaultConfig());
    const res = await request(app).get("/api/music/providers");
    expect(res.status).toBe(200);
    expect(res.body.default).toBe("youtube");
    expect(res.body.enabled).toContain("youtube");
    expect(res.body.enabled).toContain("soundcloud");
    expect(res.body.enabled).toContain("stream");
    expect(res.body.enabled).toContain("local");
    expect(res.body.enabled).not.toContain("jellyfin");
  });

  it("GET /providers reports a configured defaultPlatform override (#126)", async () => {
    const config = getDefaultConfig();
    config.defaultPlatform = "soundcloud";
    const { app } = mount(config);
    const res = await request(app).get("/api/music/providers");
    expect(res.status).toBe(200);
    expect(res.body.default).toBe("soundcloud");
  });

  it("routes a platform-less /search to the configured defaultPlatform (#126)", async () => {
    const config = getDefaultConfig();
    config.defaultPlatform = "soundcloud";
    const { app, youtube, soundcloud } = mount(config);
    const res = await request(app).get("/api/music/search?q=hello");
    expect(res.status).toBe(200);
    expect(youtube.search).not.toHaveBeenCalled();
    expect(soundcloud.search).toHaveBeenCalledWith("hello", 20, 0);
  });

  function configWithJellyfin() {
    const config = getDefaultConfig();
    config.enabledProviders = [...config.enabledProviders, "jellyfin"];
    return config;
  }

  it("GET /jellyfin/latest-albums returns provider data", async () => {
    const { app, jellyfin } = mount(configWithJellyfin());
    const res = await request(app).get("/api/music/jellyfin/latest-albums?limit=5");
    expect(res.status).toBe(200);
    expect(
      (jellyfin as unknown as { getLatestAlbums: ReturnType<typeof vi.fn> }).getLatestAlbums,
    ).toHaveBeenCalledWith(5);
    expect(res.body.albums).toHaveLength(1);
  });

  it("GET /jellyfin/latest-albums is 400 when jellyfin is disabled (the default)", async () => {
    const { app } = mount(getDefaultConfig());
    const res = await request(app).get("/api/music/jellyfin/latest-albums");
    expect(res.status).toBe(400);
  });

  it("GET /jellyfin/favorites denies unauthenticated/guest access", async () => {
    const { app } = mount(configWithJellyfin());
    const res = await request(app).get("/api/music/jellyfin/favorites");
    expect(res.status).toBe(401);
  });
});

it("exposes Subsonic search, artists, covers and recent albums only when enabled", async () => {
  const config = getDefaultConfig();
  const artist = { id: "artist/1", name: "Artist", platform: "subsonic", avatarUrl: "" };
  const song = { id: "track-1", platform: "subsonic", coverUrl: "/api/music/subsonic/cover?id=track-1" };
  const album = { id: "album/1", name: "Album", artist: "Artist", songCount: 1, platform: "subsonic", coverUrl: song.coverUrl };
  const latestAlbums = "/api/music/subsonic/latest-albums";
  const subsonic = Object.assign(fakeProvider("subsonic"), {
    getCover: vi.fn().mockResolvedValue({ data: Buffer.from("cover"), contentType: "image/png" }),
    getArtistDetail: vi.fn().mockResolvedValue(artist),
    getArtistSongs: vi.fn().mockResolvedValue([song]),
    getArtistAlbums: vi.fn().mockResolvedValue([]),
    getLatestAlbums: vi.fn().mockResolvedValue([album]),
  });
  vi.mocked(subsonic.search).mockResolvedValue({ ...empty, songs: [song], artists: [artist] } as SearchResult);
  const app = express();
  app.use("/api/music", createMusicRouter({
    youtubeProvider: fakeProvider("youtube"),
    subsonicProvider: subsonic,
    logger: pino({ level: "silent" }),
    config,
  }));

  const disabled = await request(app).get("/api/music/providers").expect(200);
  expect(disabled.body.enabled).not.toContain("subsonic");
  await request(app).get("/api/music/search?q=hello&platform=subsonic").expect(400);
  const artistUrl = `/api/music/artist/${encodeURIComponent(artist.id)}?platform=subsonic`;
  await request(app).get(artistUrl).expect(400);
  await request(app).get(song.coverUrl).expect(400);
  await request(app).get(latestAlbums).expect(400);
  await request(app).get("/api/music/search/all?q=hello").expect(200);
  expect(subsonic.search).not.toHaveBeenCalled();
  expect(subsonic.getArtistDetail).not.toHaveBeenCalled();
  expect(subsonic.getCover).not.toHaveBeenCalled();
  expect(subsonic.getLatestAlbums).not.toHaveBeenCalled();

  config.enabledProviders = ["subsonic"];
  const enabledRes = await request(app).get("/api/music/providers").expect(200);
  expect(enabledRes.body).toMatchObject({
    enabled: ["local", "subsonic"],
    default: "subsonic",
    defaultPlatform: "subsonic",
  });
  expect(enabledRes.body.providers).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        platform: "subsonic",
        enabled: true,
        available: expect.any(Boolean),
        statusMessage: expect.any(String),
      }),
    ]),
  );
  const search = await request(app).get("/api/music/search/all?q=hello").expect(200);
  expect(search.body).toMatchObject({ songs: [song], albums: [], playlists: [], artists: [artist] });
  expect(search.body.sources).toEqual([{
    platform: "subsonic", status: "success", elapsedMs: expect.any(Number),
    counts: { songs: 1, albums: 0, playlists: 0, artists: 1 },
  }]);
  await request(app).get(artistUrl).expect(200, { artist, songs: [song], albums: [] });
  expect(subsonic.getArtistDetail).toHaveBeenCalledWith(artist.id);
  await request(app).get(song.coverUrl).expect("Content-Type", /image\/png/).expect(200);
  expect(subsonic.getCover).toHaveBeenCalledWith("track-1");
  await request(app).get(`${latestAlbums}?limit=5`).expect(200, { albums: [album] });
  expect(subsonic.getLatestAlbums).toHaveBeenLastCalledWith(5);
  await request(app).get(`${latestAlbums}?limit=-5`).expect(200, { albums: [album] });
  expect(subsonic.getLatestAlbums).toHaveBeenLastCalledWith(undefined);
});

describe("music router POST /quality — persistence (#125)", () => {
  let tmpDir: string;
  let configPath: string;
  let config: BotConfig;
  let botDb: BotDatabase;
  let app: express.Express;
  let cookie: string;
  let jellyfin: MusicProvider;
  let subsonic: SubsonicProvider;

  function jellyfinQualityProvider(): MusicProvider {
    let q = "direct";
    const tiers = new Set(["direct", "320", "192", "128"]);
    return {
      platform: "jellyfin",
      search: vi.fn().mockResolvedValue(empty),
      getQuality: vi.fn(() => q),
      setQuality: vi.fn((v: string) => { if (tiers.has(v)) q = v; }),
    } as unknown as MusicProvider;
  }

  beforeEach(async () => {
    botDb = createDatabase(":memory:");
    const users = createUserStore(botDb.db);
    const sessions = createSessionStore(botDb.db);
    const admin = await users.createUser("admin", "pw-admin", "admin");
    cookie = `${SESSION_COOKIE_NAME}=${sessions.createSession(admin.id).token}`;

    tmpDir = mkdtempSync(join(tmpdir(), "musicquality-"));
    configPath = join(tmpDir, "config.json");
    config = getDefaultConfig();
    subsonic = new SubsonicProvider(config.subsonic);
    jellyfin = jellyfinQualityProvider();

    app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use("/api", createRequireAuth(sessions, createPermissionStore(botDb.db), () => getDefaultConfig().guestMode));
    app.use(
      "/api/music",
      createMusicRouter({
        youtubeProvider: fakeProvider("youtube"),
        jellyfinProvider: jellyfin,
        subsonicProvider: subsonic,
        logger: pino({ level: "silent" }),
        config,
        configPath,
      }),
    );
  });

  afterEach(() => {
    botDb.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("persists a Jellyfin quality change to config.json", async () => {
    const res = await request(app)
      .post("/api/music/quality")
      .set("Cookie", cookie)
      .send({ platform: "jellyfin", quality: "320" });
    expect(res.status).toBe(200);
    expect(jellyfin.setQuality).toHaveBeenCalledWith("320");
    expect(config.audioQuality.jellyfin).toBe("320");
    const onDisk = JSON.parse(readFileSync(configPath, "utf-8"));
    expect(onDisk.audioQuality.jellyfin).toBe("320");
    expect(loadConfig(configPath).audioQuality.jellyfin).toBe("320");
  });

  it("rejects an invalid Subsonic quality without applying or persisting it", async () => {
    config.enabledProviders.push("subsonic");
    const previous = { ...config.audioQuality };
    await request(app)
      .post("/api/music/quality")
      .set("Cookie", cookie)
      .send({ platform: "subsonic", quality: "128" })
      .expect(400);
    expect(jellyfin.setQuality).not.toHaveBeenCalled();
    expect(config.audioQuality).toEqual(previous);
    expect(existsSync(configPath)).toBe(false);
  });

  it("sets, persists and reads the Subsonic-specific quality", async () => {
    await request(app).post("/api/music/quality").set("Cookie", cookie)
      .send({ platform: "subsonic", quality: "higher" }).expect(400);
    expect(subsonic.getQuality()).toBe("direct");
    config.enabledProviders.push("subsonic");
    await request(app).post("/api/music/quality").set("Cookie", cookie)
      .send({ platform: "subsonic", quality: "higher" }).expect(200, { success: true, quality: "higher" });
    expect(subsonic.getQuality()).toBe("higher");
    expect(loadConfig(configPath).audioQuality.subsonic).toBe("higher");
    const response = await request(app).get("/api/music/quality").set("Cookie", cookie).expect(200);
    expect(response.body.subsonic).toBe("higher");
    expect(jellyfin.setQuality).not.toHaveBeenCalled();
  });

  it("preserves private library quality when changing unsupported broadcast quality", async () => {
    config.enabledProviders.push("subsonic");
    const res = await request(app)
      .post("/api/music/quality")
      .set("Cookie", cookie)
      .send({ quality: "lossless" });
    expect(res.status).toBe(200);
    expect(config.audioQuality.jellyfin).toBe("direct");
    expect(config.audioQuality.subsonic).toBe("direct");
    expect(subsonic.getQuality()).toBe("direct");
  });
});

describe("music router POST /local/upload — content types and size cap (#149)", () => {
  let app: express.Express;
  let config: BotConfig;
  let botDb: BotDatabase;
  let cookie: string;
  let uploadAudio: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    botDb = createDatabase(":memory:");
    const users = createUserStore(botDb.db);
    const sessions = createSessionStore(botDb.db);
    const admin = await users.createUser("admin", "pw-admin", "admin");
    cookie = `${SESSION_COOKIE_NAME}=${sessions.createSession(admin.id).token}`;

    uploadAudio = vi.fn(async (input: { originalName: string }) => ({
      id: "local-1", name: input.originalName, artist: "Local Upload", album: "Local Audio",
      duration: 1, coverUrl: "", platform: "local",
    }));
    const local = { platform: "local", search: vi.fn().mockResolvedValue(empty), uploadAudio } as unknown as MusicProvider;

    config = getDefaultConfig();
    app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use("/api", createRequireAuth(sessions, createPermissionStore(botDb.db), () => config.guestMode));
    app.use("/api/music", createMusicRouter({
      youtubeProvider: fakeProvider("youtube"),
      localProvider: local,
      logger: pino({ level: "silent" }),
      config,
    }));
  });

  afterEach(() => botDb.close());

  const post = (contentType: string, body: Buffer, name = "clip.mp4") =>
    request(app)
      .post("/api/music/local/upload")
      .set("Cookie", cookie)
      .set("Content-Type", contentType)
      .set("X-Filename", encodeURIComponent(name))
      .send(body);

  it.each([
    { addToQueue: true, uploadLocalAudio: false, status: 403 },
    { addToQueue: false, uploadLocalAudio: false, status: 403 },
    { addToQueue: false, uploadLocalAudio: true, status: 200 },
    { addToQueue: true, uploadLocalAudio: true, status: 200 },
  ])("guest audio and video uploads with %o", async ({ addToQueue, uploadLocalAudio, status }) => {
    config.guestMode.enabled = true;
    Object.assign(config.guestMode.permissions, { addToQueue, uploadLocalAudio });
    cookie = `${SESSION_COOKIE_NAME}=${createSessionStore(botDb.db).createSession(GUEST_USER_ID).token}`;
    await post("audio/mpeg", Buffer.from("audio"), "song.mp3").expect(status);
    await post("video/mp4", Buffer.from("video")).expect(status);
    expect(uploadAudio).toHaveBeenCalledTimes(status === 200 ? 2 : 0);

    if (!uploadLocalAudio) {
      await post("audio/mpeg", Buffer.from("audio")).set("Content-Encoding", "invalid").expect(403);
    }
  });

  it("reports a disabled local source to guests and blocks even permitted uploads", async () => {
    config.guestMode.enabled = true;
    config.guestMode.permissions.uploadLocalAudio = true;
    config.localAudioEnabled = false;
    cookie = `${SESSION_COOKIE_NAME}=${createSessionStore(botDb.db).createSession(GUEST_USER_ID).token}`;
    const providers = await request(app).get("/api/music/providers").set("Cookie", cookie).expect(200);
    expect(providers.body.enabled).not.toContain("local");
    await post("video/mp4", Buffer.from("video")).set("Content-Encoding", "invalid").expect(403);
    expect(uploadAudio).not.toHaveBeenCalled();
  });

  it("still requires player.queue for members", async () => {
    const member = await createUserStore(botDb.db).createUser("user", "pw-member", "member");
    cookie = `${SESSION_COOKIE_NAME}=${createSessionStore(botDb.db).createSession(member.id).token}`;
    const permissions = createPermissionStore(botDb.db);
    permissions.setPermissions(member.id, { capabilities: ["player.control"], bots: "all" });
    await post("audio/mpeg", Buffer.from("audio")).expect(403);
    permissions.setPermissions(member.id, { capabilities: ["player.queue"], bots: "all" });
    await post("audio/mpeg", Buffer.from("audio")).expect(200);
    expect(uploadAudio).toHaveBeenCalledOnce();
  });

  it("accepts the video MIME types browsers actually send", async () => {
    for (const ct of ["video/mp4", "video/quicktime", "video/x-msvideo", "video/x-matroska", "video/webm"]) {
      uploadAudio.mockClear();
      const res = await post(ct, Buffer.from("fake video bytes"));
      expect(res.status, `content-type ${ct}`).toBe(200);
      expect(uploadAudio).toHaveBeenCalledOnce();
      expect(res.body.song.platform).toBe("local");
    }
  });

  it("still accepts audio and octet-stream bodies", async () => {
    for (const ct of ["audio/mpeg", "audio/flac", "application/octet-stream"]) {
      uploadAudio.mockClear();
      const res = await post(ct, Buffer.from("fake audio"), "tune.mp3");
      expect(res.status, `content-type ${ct}`).toBe(200);
      expect(uploadAudio).toHaveBeenCalledOnce();
    }
  });

  it("passes the decoded UTF-8 filename and content type through to the provider", async () => {
    await post("video/mp4", Buffer.from("bytes"), "آهنگ من.mp4");
    expect(uploadAudio).toHaveBeenCalledWith(
      expect.objectContaining({ originalName: "آهنگ من.mp4", mimeType: "video/mp4" }),
    );
  });

  it("surfaces a provider rejection as a 400 with its message", async () => {
    uploadAudio.mockRejectedValueOnce(new Error("This video contains no audio track."));
    const res = await post("video/mp4", Buffer.from("bytes"));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("This video contains no audio track.");
  });

  it("requires authentication", async () => {
    const res = await request(app)
      .post("/api/music/local/upload")
      .set("Content-Type", "video/mp4")
      .send(Buffer.from("bytes"));
    expect(res.status).toBe(401);
  });

  it("rejects an oversize body as JSON, not an HTML stack trace", async () => {
    const tiny = express();
    const reached = vi.fn();
    tiny.post("/u", createLocalUploadBody("1kb"), (_req, res) => { reached(); res.json({ ok: true }); });

    const res = await request(tiny)
      .post("/u")
      .set("Content-Type", "video/mp4")
      .send(Buffer.alloc(4096, 1));

    expect(res.status).toBe(413);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.body.error).toContain("File too large");
    expect(res.text).not.toMatch(/node_modules|<\/pre>|at read/);
    expect(reached).not.toHaveBeenCalled();
  });

  it("lets a body under the cap through the same middleware", async () => {
    const tiny = express();
    tiny.post("/u", createLocalUploadBody("1kb"), (req, res) => {
      res.json({ bytes: (req.body as Buffer).length });
    });
    const res = await request(tiny)
      .post("/u")
      .set("Content-Type", "video/mp4")
      .send(Buffer.alloc(512, 1));
    expect(res.status).toBe(200);
    expect(res.body.bytes).toBe(512);
  });

  it("rejects local uploads when the feature is switched off", async () => {
    const off = getDefaultConfig();
    off.localAudioEnabled = false;
    const users = createUserStore(botDb.db);
    const sessions = createSessionStore(botDb.db);
    const a2 = await users.createUser("admin2", "pw-admin2", "admin");
    const c2 = `${SESSION_COOKIE_NAME}=${sessions.createSession(a2.id).token}`;
    const app2 = express();
    app2.use(cookieParser());
    app2.use("/api", createRequireAuth(sessions, createPermissionStore(botDb.db), () => getDefaultConfig().guestMode));
    app2.use("/api/music", createMusicRouter({
      youtubeProvider: fakeProvider("youtube"),
      localProvider: { platform: "local", search: vi.fn(), uploadAudio } as unknown as MusicProvider,
      logger: pino({ level: "silent" }),
      config: off,
    }));
    const res = await request(app2)
      .post("/api/music/local/upload")
      .set("Cookie", c2)
      .set("Content-Type", "video/mp4")
      .send(Buffer.from("bytes"));
    expect(res.status).toBe(403);
    expect(uploadAudio).not.toHaveBeenCalled();
  });
});

describe("music router GET /artist/:id", () => {
  function artistProvider(overrides: Record<string, unknown> = {}): MusicProvider {
    return {
      platform: "jellyfin",
      search: vi.fn().mockResolvedValue(empty),
      getArtistDetail: vi.fn().mockResolvedValue({
        id: "6452",
        name: "Adele",
        avatarUrl: "http://p/1.jpg",
        platform: "jellyfin",
        description: "English singer",
      }),
      getArtistSongs: vi.fn().mockResolvedValue([
        { id: "1", name: "Hello", artist: "Adele", album: "25", duration: 295, coverUrl: "c", platform: "jellyfin" },
      ]),
      getArtistAlbums: vi.fn().mockResolvedValue([
        { id: "a1", name: "25", artist: "Adele", coverUrl: "c", songCount: 11, platform: "jellyfin" },
      ]),
      ...overrides,
    } as unknown as MusicProvider;
  }

  function mount(jellyfin: MusicProvider, youtube: MusicProvider = fakeProvider("youtube")) {
    const app = express();
    app.use("/api/music", createMusicRouter({
      youtubeProvider: youtube,
      jellyfinProvider: jellyfin,
      logger: pino({ level: "silent" }),
    }));
    return app;
  }

  it("returns artist detail, songs and albums for the requested platform", async () => {
    const jellyfin = artistProvider();
    const res = await request(mount(jellyfin)).get("/api/music/artist/6452?platform=jellyfin");

    expect(res.status).toBe(200);
    expect(res.body.artist).toMatchObject({ id: "6452", name: "Adele", description: "English singer" });
    expect(res.body.songs).toHaveLength(1);
    expect(res.body.albums).toHaveLength(1);
    expect(jellyfin.getArtistDetail).toHaveBeenCalledWith("6452");
    expect(jellyfin.getArtistSongs).toHaveBeenCalledWith("6452");
    expect(jellyfin.getArtistAlbums).toHaveBeenCalledWith("6452");
  });

  it("404s when the provider has no such artist", async () => {
    const jellyfin = artistProvider({ getArtistDetail: vi.fn().mockResolvedValue(null) });
    const res = await request(mount(jellyfin)).get("/api/music/artist/999?platform=jellyfin");
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Artist not found");
  });

  it("501s when the provider does not support artists at all", async () => {
    const res = await request(mount(fakeProvider("jellyfin"))).get("/api/music/artist/1?platform=jellyfin");
    expect(res.status).toBe(501);
    expect(res.body.error).toBe("Not supported by this provider");
  });

  it("degrades each leg independently — a failing songs/albums call still returns the hero", async () => {
    const jellyfin = artistProvider({
      getArtistSongs: vi.fn().mockRejectedValue(new Error("boom")),
      getArtistAlbums: vi.fn().mockRejectedValue(new Error("boom")),
    });
    const res = await request(mount(jellyfin)).get("/api/music/artist/6452?platform=jellyfin");

    expect(res.status).toBe(200);
    expect(res.body.artist.name).toBe("Adele");
    expect(res.body.songs).toEqual([]);
    expect(res.body.albums).toEqual([]);
  });

  it("tolerates a provider that only implements getArtistDetail", async () => {
    const jellyfin = artistProvider({ getArtistSongs: undefined, getArtistAlbums: undefined });
    const res = await request(mount(jellyfin)).get("/api/music/artist/6452?platform=jellyfin");

    expect(res.status).toBe(200);
    expect(res.body.songs).toEqual([]);
    expect(res.body.albums).toEqual([]);
  });
});

describe("music router GET /search/all source outcomes", () => {
  function mount({ localAudioEnabled = false } = {}) {
    const youtube = fakeProvider("youtube");
    const soundcloud = fakeProvider("soundcloud");
    const jellyfin = fakeProvider("jellyfin");
    const local = fakeProvider("local");
    const config = getDefaultConfig();
    config.enabledProviders = ["youtube", "soundcloud"];
    config.localAudioEnabled = localAudioEnabled;
    const app = express();
    app.use("/api/music", createMusicRouter({
      youtubeProvider: youtube,
      soundcloudProvider: soundcloud,
      jellyfinProvider: jellyfin,
      localProvider: local,
      logger: pino({ level: "silent" }),
      config,
    }));
    return { app, youtube, soundcloud, jellyfin, local };
  }

  it("returns merged arrays and distinguishes an empty result from a failed source", async () => {
    const { app, soundcloud, jellyfin, local } = mount();
    const secret = "provider-private-token";
    vi.mocked(soundcloud.search).mockRejectedValueOnce(new Error(secret));
    const res = await request(app).get("/api/music/search/all?q=hello").expect(200);
    const counts = { songs: 0, albums: 0, playlists: 0, artists: 0 };
    expect(res.body).toEqual({
      ...empty, artists: [], sources: [
        { platform: "youtube", status: "success", elapsedMs: expect.any(Number), counts },
        { platform: "soundcloud", status: "error", elapsedMs: expect.any(Number), counts },
      ],
    });
    expect(res.text).not.toContain(secret);
    expect(jellyfin.search).not.toHaveBeenCalled();
    expect(local.search).not.toHaveBeenCalled();
  });

  it("runs only the specified enabled sources on retry", async () => {
    const { app, youtube, soundcloud, jellyfin, local } = mount({ localAudioEnabled: true });
    const res = await request(app).get("/api/music/search/all?q=hello&sources=soundcloud,jellyfin,soundcloud").expect(200);
    expect(res.body.sources.map((source: { platform: string }) => source.platform)).toEqual(["soundcloud"]);
    expect(soundcloud.search).toHaveBeenCalledTimes(1);
    expect(youtube.search).not.toHaveBeenCalled();
    expect(jellyfin.search).not.toHaveBeenCalled();
    expect(local.search).not.toHaveBeenCalled();
    await request(app).get("/api/music/search/all?q=hello&sources=spotify").expect(400);
    expect(soundcloud.search).toHaveBeenCalledTimes(1);
  });

  it("returns settled results when another provider exceeds its deadline", async () => {
    const { app, youtube, soundcloud } = mount();
    const song = { id: "1", name: "Song", artist: "Artist", album: "", coverUrl: "", duration: 42, platform: "youtube" } as const;
    vi.mocked(youtube.search).mockResolvedValueOnce({ ...empty, songs: [song] });
    vi.mocked(soundcloud.search).mockReturnValueOnce(new Promise(() => {}));
    const res = await request(app).get("/api/music/search/all?q=hello").expect(200);
    expect(res.body.songs).toEqual([song]);
    expect(res.body.sources).toMatchObject([
      { platform: "youtube", status: "success", counts: { songs: 1 } },
      { platform: "soundcloud", status: "timeout", counts: { songs: 0 } },
    ]);
    expect(res.body.sources[1].elapsedMs).toBeGreaterThan(res.body.sources[0].elapsedMs);
  }, 10_000);

  it("reports proxy_error status in unified search when a provider fails due to proxy_error (T054)", async () => {
    const { app, soundcloud } = mount();
    const { SongUrlUnavailable } = await import("../../music/provider.js");
    vi.mocked(soundcloud.search).mockRejectedValueOnce(
      new SongUrlUnavailable({
        platform: "soundcloud",
        songId: "",
        code: "proxy_error",
        message: "Proxy connection failed (socks5://127.0.0.1:1080).",
      }),
    );
    const res = await request(app).get("/api/music/search/all?q=hello").expect(200);
    expect(res.body.sources).toMatchObject([
      { platform: "youtube", status: "success" },
      { platform: "soundcloud", status: "proxy_error" },
    ]);
  });
});

describe("music router POST /resolve-url and GET /local/list (T054)", () => {
  it("resolves YouTube, SoundCloud track/set, and direct stream URLs, and rejects non-HTTP schemes", async () => {
    const config = getDefaultConfig();
    const ytSong = { id: "dQw4w9WgXcQ", name: "Rick", artist: "Rick Astley", album: "YouTube", duration: 213, coverUrl: "", platform: "youtube" as const };
    const scSong = { id: "https://soundcloud.com/a/b", name: "SC Track", artist: "Artist", album: "SoundCloud", duration: 180, coverUrl: "", platform: "soundcloud" as const };
    const radioSong = { id: "https://ice1.somafm.com/live.mp3", name: "Live Radio", artist: "somafm", album: "Stream", duration: 0, coverUrl: "", platform: "stream" as const };
    const localSongs = [{ id: "loc-1", name: "Uploaded.mp3", artist: "Local", album: "Local", duration: 95, coverUrl: "", platform: "local" as const }];

    const youtubeProvider = {
      ...fakeProvider("youtube"),
      getSongDetail: vi.fn().mockResolvedValue(ytSong),
      getPlaylistSongs: vi.fn().mockResolvedValue([ytSong]),
    } as unknown as MusicProvider;
    const soundcloudProvider = {
      ...fakeProvider("soundcloud"),
      getSongDetail: vi.fn().mockResolvedValue(scSong),
      getPlaylistSongs: vi.fn().mockResolvedValue([scSong]),
    } as unknown as MusicProvider;
    const streamProvider = {
      ...fakeProvider("stream"),
      getSongDetail: vi.fn().mockResolvedValue(radioSong),
    } as unknown as MusicProvider;
    const localProvider = {
      ...fakeProvider("local"),
      listSongs: vi.fn().mockReturnValue(localSongs),
    } as unknown as MusicProvider;

    const app = express();
    app.use(express.json());
    app.use(
      "/api/music",
      createMusicRouter({
        youtubeProvider,
        soundcloudProvider,
        streamProvider,
        localProvider,
        logger: pino({ level: "silent" }),
        config,
      }),
    );

    const ytRes = await request(app)
      .post("/api/music/resolve-url")
      .send({ url: "https://youtu.be/dQw4w9WgXcQ" })
      .expect(200);
    expect(ytRes.body).toMatchObject({ platform: "youtube", isPlaylist: false, song: ytSong, songs: [ytSong] });

    const scSetRes = await request(app)
      .post("/api/music/resolve-url")
      .send({ url: "https://soundcloud.com/a/sets/mix" })
      .expect(200);
    expect(scSetRes.body).toMatchObject({ platform: "soundcloud", isPlaylist: true, songs: [scSong] });

    const streamRes = await request(app)
      .post("/api/music/resolve-url")
      .send({ url: "https://ice1.somafm.com/live.mp3" })
      .expect(200);
    expect(streamRes.body).toMatchObject({ platform: "stream", isPlaylist: false, song: radioSong });

    const badRes = await request(app)
      .post("/api/music/resolve-url")
      .send({ url: "file:///etc/passwd" })
      .expect(400);
    expect(badRes.body.error).toContain("Unsupported URL");

    const localList = await request(app).get("/api/music/local/list").expect(200);
    expect(localList.body).toEqual({ songs: localSongs });
  });

  it("POST /api/player/:botId/play-url plays/enqueues HTTP(S) URLs and rejects invalid schemes or disabled sources (T054)", async () => {
    const { createPlayerRouter } = await import("./player.js");
    const executeCommand = vi.fn(async () => "Now playing: Live Radio - somafm");
    const fakeBot = {
      id: "bot-1",
      executeCommand,
      isLocalAudioEnabled: () => true,
    };
    const fakeManager = {
      getBot: (id: string) => (id === "bot-1" ? fakeBot : undefined),
    };
    const config = getDefaultConfig();
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = { id: "1", username: "admin", role: "admin", bots: "all", capabilities: new Set() } as any;
      next();
    });
    app.use("/api/player", createPlayerRouter(fakeManager as any, pino({ level: "silent" }), undefined, config));

    const playRes = await request(app)
      .post("/api/player/bot-1/play-url")
      .send({ url: "https://ice1.somafm.com/live.mp3" })
      .expect(200);
    expect(playRes.body).toEqual({ ok: true, message: "Now playing: Live Radio - somafm" });
    expect(executeCommand).toHaveBeenCalledTimes(1);

    const badRes = await request(app)
      .post("/api/player/bot-1/play-url")
      .send({ url: "ftp://files.example.com/song.mp3" })
      .expect(400);
    expect(badRes.body.error).toContain("Unsupported URL");

    // Disabled stream source returns 403
    config.enabledProviders = ["youtube"];
    await request(app)
      .post("/api/player/bot-1/play-url")
      .send({ url: "https://ice1.somafm.com/live.mp3" })
      .expect(403);
  });

  it("GET /api/music/jellyfin/cover proxies Jellyfin cover art without exposing api_key", async () => {
    const img = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const getCover = vi.fn(async (itemId: string, tag?: string) =>
      itemId === "i1" ? { data: img, contentType: "image/png", tag } : null,
    );
    const config = getDefaultConfig();
    config.enabledProviders = ["youtube", "jellyfin"];
    const app = express();
    app.use(express.json());
    app.use(
      "/api/music",
      createMusicRouter({
        youtubeProvider: { platform: "youtube", search: vi.fn(), getSongDetail: vi.fn(), getSongUrl: vi.fn() } as any,
        jellyfinProvider: { platform: "jellyfin", getCover } as any,
        logger: pino({ level: "silent" }),
        config,
        configPath: "",
      }),
    );

    const okRes = await request(app).get("/api/music/jellyfin/cover?itemId=i1&tag=tag1").expect(200);
    expect(okRes.headers["content-type"]).toContain("image/png");
    expect(okRes.headers["cache-control"]).toBe("private, max-age=300");
    expect(Buffer.from(okRes.body)).toEqual(img);
    expect(getCover).toHaveBeenCalledWith("i1", "tag1");

    await request(app).get("/api/music/jellyfin/cover").expect(400);
    await request(app).get("/api/music/jellyfin/cover?itemId=missing").expect(404);
  });

  it("POST /api/music/resolve-url resolves Spotify tracks and playlists via spotifyBridge and maps disabled/error cases", async () => {
    const config = getDefaultConfig();
    const spotifyBridge = {
      resolve: vi.fn(async (ref: any) => {
        if (ref.id === "missing123456") {
          throw new SongUrlUnavailable({
            platform: "stream",
            songId: ref.url,
            code: "not_found",
            message: "Spotify track, playlist, or album is private, unavailable, or not found.",
          });
        }
        return ref.kind === "playlist"
          ? {
              kind: "playlist",
              id: ref.id,
              name: "My List",
              coverUrl: "",
              tracks: [
                { id: "t1", uri: "spotify:track:t1", title: "One", artist: "A", album: "My List", duration: 100, coverUrl: "" },
                { id: "t2", uri: "spotify:track:t2", title: "Two", artist: "B", album: "My List", duration: 120, coverUrl: "" },
              ],
            }
          : {
              kind: "track",
              id: ref.id,
              name: "Single",
              coverUrl: "",
              tracks: [
                { id: ref.id, uri: `spotify:track:${ref.id}`, title: "Single", artist: "Artist", album: "Spotify", duration: 180, coverUrl: "" },
              ],
            };
      }),
    };
    const app = express();
    app.use(express.json());
    app.use(
      "/api/music",
      createMusicRouter({
        youtubeProvider: fakeProvider("youtube"),
        soundcloudProvider: fakeProvider("soundcloud"),
        spotifyBridge: spotifyBridge as any,
        logger: pino({ level: "silent" }),
        config,
      }),
    );

    const trackRes = await request(app)
      .post("/api/music/resolve-url")
      .send({ url: "https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b" })
      .expect(200);
    expect(trackRes.body).toMatchObject({ platform: "youtube", isPlaylist: false });
    expect(trackRes.body.song.id).toBe("spotify:track:0VjIjW4GlUZAMYd2vXMi3b");

    const plRes = await request(app)
      .post("/api/music/resolve-url")
      .send({ url: "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M" })
      .expect(200);
    expect(plRes.body).toMatchObject({ platform: "youtube", isPlaylist: true });
    expect(plRes.body.songs).toHaveLength(2);

    await request(app)
      .post("/api/music/resolve-url")
      .send({ url: "https://open.spotify.com/track/missing123456" })
      .expect(404);

    config.enabledProviders = ["stream"];
    await request(app)
      .post("/api/music/resolve-url")
      .send({ url: "https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b" })
      .expect(403);
  });
});
