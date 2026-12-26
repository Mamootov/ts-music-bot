import { describe, it, expect, vi } from "vitest";
import express from "express";
import request from "supertest";
import pino from "pino";
import type { MusicProvider } from "../../music/provider.js";
import { getDefaultConfig, type JellyfinConfig, type SubsonicConfig } from "../../data/config.js";
import type { SubsonicProvider } from "../../music/subsonic.js";
import { createAuthRouter } from "./auth.js";

function fakeProvider(platform: MusicProvider["platform"]): MusicProvider {
  return {
    platform,
    getAuthStatus: vi.fn().mockResolvedValue({ loggedIn: true }),
  } as unknown as MusicProvider;
}

describe("auth router GET /status", () => {
  it("checks YouTube status by default and hides removed QR/cookie endpoints", async () => {
    const youtube = fakeProvider("youtube");
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as { user?: unknown }).user = { role: "admin" }; next(); });
    app.use("/api/auth", createAuthRouter({ youtubeProvider: youtube, logger: pino({ level: "silent" }) }));

    const res = await request(app).get("/api/auth/status").expect(200);
    expect(res.body).toMatchObject({ platform: "youtube", loggedIn: true });
    await request(app).post("/api/auth/qrcode").send({ platform: "youtube" }).expect(404);
    await request(app).post("/api/auth/cookie").send({ platform: "youtube", cookie: "a=1" }).expect(404);
  });
});

describe("auth router POST /jellyfin/test", () => {
  function mount(
    stored: Partial<JellyfinConfig>,
    user: unknown = { role: "admin" },
  ) {
    const config = getDefaultConfig();
    Object.assign(config.jellyfin, stored);
    const testConnection = vi.fn().mockResolvedValue({ ok: true, serverName: "JF" });
    const jellyfin = { platform: "jellyfin", testConnection } as unknown as MusicProvider;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as { user?: unknown }).user = user; next(); });
    app.use(
      "/api/auth",
      createAuthRouter({
        youtubeProvider: fakeProvider("youtube"),
        jellyfinProvider: jellyfin,
        logger: pino({ level: "silent" }),
        config,
      }),
    );
    return { app, testConnection };
  }

  it("fills empty credential fields from the stored config (masked password case)", async () => {
    const { app, testConnection } = mount({
      serverUrl: "https://old.example.com",
      username: "bob",
      password: "stored-pw",
    });
    const res = await request(app)
      .post("/api/auth/jellyfin/test")
      .send({ serverUrl: "https://new.example.com", username: "bob", password: "" });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(testConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        serverUrl: "https://new.example.com",
        username: "bob",
        password: "stored-pw",
      }),
    );
  });

  it("passes freshly entered credentials through", async () => {
    const { app, testConnection } = mount({});
    await request(app).post("/api/auth/jellyfin/test").send({
      serverUrl: "https://jf.example.com",
      authMode: "apikey",
      apiKey: "key123",
      userId: "u1",
    });
    expect(testConnection).toHaveBeenCalledWith(
      expect.objectContaining({ authMode: "apikey", apiKey: "key123", userId: "u1" }),
    );
  });

  it("is 403 for a member lacking platform.auth", async () => {
    const { app, testConnection } = mount({}, { role: "member", capabilities: new Set([]) });
    const res = await request(app).post("/api/auth/jellyfin/test").send({});
    expect(res.status).toBe(403);
    expect(testConnection).not.toHaveBeenCalled();
  });
});

describe("auth router POST /subsonic/test", () => {
  function mount(stored: Partial<SubsonicConfig> = {}, user: unknown = { role: "admin" }, withProvider = true) {
    const config = getDefaultConfig();
    Object.assign(config.subsonic, stored);
    const testConnection = vi.fn().mockResolvedValue({ ok: true, serverName: "navidrome", version: "0.53.3" });
    const subsonic = withProvider
      ? ({ platform: "subsonic", testConnection } as unknown as Pick<SubsonicProvider, "getAuthStatus" | "testConnection">)
      : undefined;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as { user?: unknown }).user = user; next(); });
    app.use(
      "/api/auth",
      createAuthRouter({
        youtubeProvider: fakeProvider("youtube"),
        subsonicProvider: subsonic,
        logger: pino({ level: "silent" }),
        config,
      }),
    );
    return { app, testConnection };
  }

  it("reuses the stored password when the field is left blank", async () => {
    const { app, testConnection } = mount({
      serverUrl: "https://music.example.com", username: "bob", password: "stored-pw",
    });
    const res = await request(app).post("/api/auth/subsonic/test").send({ username: "bob", password: "" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, serverName: "navidrome", version: "0.53.3" });
    expect(testConnection).toHaveBeenCalledWith(expect.objectContaining({
      serverUrl: "https://music.example.com", username: "bob", password: "stored-pw",
    }));
  });

  it("passes temporary credentials through untouched", async () => {
    const { app, testConnection } = mount();
    await request(app).post("/api/auth/subsonic/test")
      .send({ serverUrl: "https://other.example.com", username: "alice", password: "fresh" });
    expect(testConnection).toHaveBeenCalledWith(expect.objectContaining({
      serverUrl: "https://other.example.com", username: "alice", password: "fresh",
    }));
  });

  it("is 403 for a member lacking bot.manage", async () => {
    const { app, testConnection } = mount({}, { role: "member", capabilities: new Set([]) });
    const res = await request(app).post("/api/auth/subsonic/test").send({});
    expect(res.status).toBe(403);
    expect(testConnection).not.toHaveBeenCalled();
  });

  it("is 501 when no Subsonic provider is configured", async () => {
    const { app } = mount({}, { role: "admin" }, false);
    const res = await request(app).post("/api/auth/subsonic/test").send({});
    expect(res.status).toBe(501);
  });
});
