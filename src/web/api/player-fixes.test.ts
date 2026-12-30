import { describe, it, expect, vi } from "vitest";
import express from "express";
import request from "supertest";
import pino from "pino";
import { createPlayerRouter } from "./player.js";
import { createBotRouter } from "./bot.js";
import { PlayQueue } from "../../audio/queue.js";
import { getDefaultConfig } from "../../data/config.js";

const logger = pino({ level: "silent" });

function makeAppWithBot(bot: any, user: any, config = getDefaultConfig(), spotifyBridge?: any) {
  const manager = {
    getBot: (id: string) => (id === bot.id ? bot : undefined),
    getAllBots: () => [bot],
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as any).user = user;
    next();
  });
  app.use("/api/player", createPlayerRouter(manager as any, logger, undefined, config, spotifyBridge));
  return app;
}

const adminUser = {
  id: "u-admin",
  username: "admin",
  role: "admin" as const,
  bots: "all" as const,
  capabilities: new Set<string>(),
};

describe("Player API fixes (#9, #15, #16, #18, #19)", () => {
  it("#9: add-song, play-next-song, and add-by-id emit stateChange when playing", async () => {
    const queue = new PlayQueue();
    queue.add({ id: "playing-1", name: "Now", artist: "Art", album: "", duration: 60, coverUrl: "", platform: "youtube" });
    queue.play();

    const emit = vi.fn();
    const bot = {
      id: "bot-1",
      isConnected: () => true,
      isLocalAudioEnabled: () => true,
      isPlayerIdle: () => false,
      getQueueManager: () => queue,
      getPlayer: () => ({ getState: () => "playing", resetFailures: vi.fn() }),
      runExclusive: async <T>(fn: () => Promise<T>) => fn(),
      resolveAndPlay: vi.fn(async () => true),
      getProviderFor: () => ({
        platform: "youtube",
        getSongDetail: async (id: string) => ({
          id,
          name: `Song ${id}`,
          artist: "Art",
          album: "",
          duration: 60,
          coverUrl: "",
          platform: "youtube",
        }),
      }),
      emit,
    };

    const app = makeAppWithBot(bot, adminUser);

    await request(app)
      .post("/api/player/bot-1/add-song")
      .send({ song: { id: "s2", name: "Two", artist: "Art", album: "", duration: 60, coverUrl: "", platform: "youtube" } })
      .expect(200);
    await request(app)
      .post("/api/player/bot-1/play-next-song")
      .send({ song: { id: "s3", name: "Three", artist: "Art", album: "", duration: 60, coverUrl: "", platform: "youtube" } })
      .expect(200);
    await request(app)
      .post("/api/player/bot-1/add-by-id")
      .send({ songId: "s4", platform: "youtube" })
      .expect(200);

    expect(emit).toHaveBeenCalledTimes(3);
    expect(emit).toHaveBeenCalledWith("stateChange");
  });

  it("#15: play-now-song does not mutate queue or currentIndex when URL resolution fails", async () => {
    const queue = new PlayQueue();
    queue.add({ id: "orig", name: "Original", artist: "Art", album: "", duration: 60, coverUrl: "", platform: "youtube" });
    queue.play();

    const bot = {
      id: "bot-1",
      isConnected: () => true,
      isLocalAudioEnabled: () => true,
      getQueueManager: () => queue,
      getPlayer: () => ({ getState: () => "playing", resetFailures: vi.fn() }),
      runExclusive: async <T>(fn: () => Promise<T>) => fn(),
      // Simulate failed URL lookup: onReady callback is NOT invoked
      resolveAndPlay: vi.fn(async (_song: any, onFailure?: (f: any) => void, _onReady?: () => void) => {
        onFailure?.({ platform: "youtube", songId: "bad", code: "not_found", message: "Track unavailable" });
        return false;
      }),
      emit: vi.fn(),
    };

    const app = makeAppWithBot(bot, adminUser);
    const res = await request(app)
      .post("/api/player/bot-1/play-now-song")
      .send({ song: { id: "bad", name: "Broken", artist: "Art", album: "", duration: 60, coverUrl: "", platform: "youtube" } })
      .expect(200);

    expect(res.body.ok).toBe(false);
    expect(queue.list().map((s) => s.id)).toEqual(["orig"]);
    expect(queue.current()?.id).toBe("orig");
  });

  it("#16: add-by-id plays the newly added index when idle instead of rewinding to index 0", async () => {
    const queue = new PlayQueue();
    queue.add({ id: "old-1", name: "Old 1", artist: "Art", album: "", duration: 60, coverUrl: "", platform: "youtube" });
    queue.add({ id: "old-2", name: "Old 2", artist: "Art", album: "", duration: 60, coverUrl: "", platform: "youtube" });

    const playedSongs: string[] = [];
    const bot = {
      id: "bot-1",
      isConnected: () => true,
      isLocalAudioEnabled: () => true,
      isPlayerIdle: () => true,
      getQueueManager: () => queue,
      getPlayer: () => ({ getState: () => "idle", resetFailures: vi.fn() }),
      runExclusive: async <T>(fn: () => Promise<T>) => fn(),
      resolveAndPlay: vi.fn(async (song: any) => {
        playedSongs.push(song.id);
        return true;
      }),
      getProviderFor: () => ({
        platform: "youtube",
        getSongDetail: async (id: string) => ({
          id,
          name: "New Song",
          artist: "Art",
          album: "",
          duration: 60,
          coverUrl: "",
          platform: "youtube",
        }),
      }),
      emit: vi.fn(),
    };

    const app = makeAppWithBot(bot, adminUser);
    const res = await request(app)
      .post("/api/player/bot-1/add-by-id")
      .send({ songId: "new-3", platform: "youtube" })
      .expect(200);

    expect(res.body.ok).toBe(true);
    expect(playedSongs).toEqual(["new-3"]);
    expect(queue.getCurrentIndex()).toBe(2);
    expect(queue.current()?.id).toBe("new-3");
  });

  it("#18: POST /play and /add prevent flag injection via query text", async () => {
    const received: any[] = [];
    const bot = {
      id: "bot-1",
      isConnected: () => true,
      isLocalAudioEnabled: () => true,
      executeCommand: vi.fn(async (cmd: any) => {
        received.push(cmd);
        return "ok";
      }),
    };
    const app = makeAppWithBot(bot, adminUser);

    await request(app)
      .post("/api/player/bot-1/play")
      .send({ query: "Track -u -j Remix", platform: "youtube" })
      .expect(200);
    await request(app)
      .post("/api/player/bot-1/add")
      .send({ query: "Song -s Live", platform: "youtube" })
      .expect(200);

    expect(received[0].args).toBe("Track -u -j Remix");
    expect(Array.from(received[0].flags)).toEqual(["y"]);
    expect(received[1].args).toBe("Song -s Live");
    expect(Array.from(received[1].flags)).toEqual(["y"]);
  });

  it("#19: POST /play-url authorizes queue-only users for enqueue, appends playlist URLs without wiping queue, and detects disconnected/error replies", async () => {
    const received: any[] = [];
    let connected = true;
    const bot = {
      id: "bot-1",
      isConnected: () => connected,
      isLocalAudioEnabled: () => true,
      executeCommand: vi.fn(async (cmd: any) => {
        received.push(cmd);
        if (cmd.args.includes("missing")) return "No playlists found for: missing";
        return cmd.flags.has("a") ? "Appended 5 songs to queue." : "Now playing: Track";
      }),
    };

    const queueMember = {
      id: "u-mem",
      username: "member",
      role: "member" as const,
      bots: new Set(["bot-1"]),
      capabilities: new Set(["player.queue"]),
    };
    const guestAdder = {
      id: "guest",
      username: "Guest",
      role: "guest" as const,
      bots: new Set(["bot-1"]),
      capabilities: new Set<string>(),
      guest: { addToQueue: true, playNow: false, playCollection: false },
    };

    // Queue-only member CAN enqueue a playlist URL, and receives `-a` append flag!
    const memberApp = makeAppWithBot(bot, queueMember);
    const enqueuePl = await request(memberApp)
      .post("/api/player/bot-1/play-url")
      .send({ url: "https://www.youtube.com/playlist?list=PL12345", enqueue: true })
      .expect(200);
    expect(enqueuePl.body.ok).toBe(true);
    expect(received[0].name).toBe("playlist");
    expect(received[0].flags.has("a")).toBe(true);

    // Queue-only member CANNOT play-now (enqueue: false)
    await request(memberApp)
      .post("/api/player/bot-1/play-url")
      .send({ url: "https://youtu.be/dQw4w9WgXcQ", enqueue: false })
      .expect(403);

    // Guest with addToQueue CAN enqueue, CANNOT play-now
    const guestApp = makeAppWithBot(bot, guestAdder);
    await request(guestApp)
      .post("/api/player/bot-1/play-url")
      .send({ url: "https://youtu.be/dQw4w9WgXcQ", enqueue: true })
      .expect(200);
    await request(guestApp)
      .post("/api/player/bot-1/play-url")
      .send({ url: "https://youtu.be/dQw4w9WgXcQ", enqueue: false })
      .expect(403);

    // YouTube watch URL with &list=... stays a single-video !play under playNow (not a full playlist)
    const guestPlayNow: any = {
      id: "guest-playnow",
      username: "Guest",
      role: "guest",
      capabilities: new Set(),
      guest: { playNow: true, playCollection: false },
      bots: "all",
    };
    const guestPlayNowApp = makeAppWithBot(bot, guestPlayNow);
    const prevCount = received.length;
    const watchWithList = await request(guestPlayNowApp)
      .post("/api/player/bot-1/play-url")
      .send({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ", enqueue: false })
      .expect(200);
    expect(watchWithList.body.ok).toBe(true);
    expect(received[prevCount].name).toBe("play");

    // Error replies like "No playlists found..." and disconnected bot report ok: false
    const adminApp = makeAppWithBot(bot, adminUser);
    const notFoundRes = await request(adminApp)
      .post("/api/player/bot-1/play-url")
      .send({ url: "https://soundcloud.com/a/sets/missing", enqueue: true })
      .expect(200);
    expect(notFoundRes.body.ok).toBe(false);

    connected = false;
    const offlineRes = await request(adminApp)
      .post("/api/player/bot-1/play-url")
      .send({ url: "https://youtu.be/dQw4w9WgXcQ", enqueue: false })
      .expect(200);
    expect(offlineRes.body).toEqual({ ok: false, message: "Bot is not connected to TeamSpeak." });
  });

  it("POST /play-url enforces Spotify authorization (direct playlist, short link expansion, enqueue, and disabled sources)", async () => {
    const received: any[] = [];
    const bot = {
      id: "bot-1",
      isConnected: () => true,
      isLocalAudioEnabled: () => true,
      executeCommand: vi.fn(async (cmd: any) => {
        received.push(cmd);
        return cmd.flags.has("a") ? "Appended 3 Spotify tracks to queue." : "Now playing: Track";
      }),
    };
    const spotifyBridge = {
      expandShortUrl: vi.fn(async (url: string) =>
        url.includes("plShort")
          ? { kind: "playlist", id: "pl999", url: "https://open.spotify.com/playlist/pl999" }
          : { kind: "track", id: "trk999", url: "https://open.spotify.com/track/trk999" },
      ),
    };

    const guestPlayNow = {
      id: "g-play",
      username: "Guest",
      role: "guest" as const,
      bots: "all" as const,
      capabilities: new Set<string>(),
      guest: { playNow: true, playCollection: false, addToQueue: false },
    };
    const guestCollection = {
      ...guestPlayNow,
      id: "g-col",
      guest: { playNow: true, playCollection: true, addToQueue: false },
    };
    const queueMember = {
      id: "m-q",
      username: "member",
      role: "member" as const,
      bots: new Set(["bot-1"]),
      capabilities: new Set(["player.queue"]),
    };

    const playNowApp = makeAppWithBot(bot, guestPlayNow, getDefaultConfig(), spotifyBridge);
    // Single Spotify track allowed for guest playNow
    await request(playNowApp)
      .post("/api/player/bot-1/play-url")
      .send({ url: "https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b", enqueue: false })
      .expect(200);
    expect(received.at(-1).name).toBe("play");

    // Direct Spotify playlist blocked for guest lacking playCollection
    await request(playNowApp)
      .post("/api/player/bot-1/play-url")
      .send({ url: "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M", enqueue: false })
      .expect(403);

    // Short spotify.link expanding to playlist blocked with 403 for guest lacking playCollection
    await request(playNowApp)
      .post("/api/player/bot-1/play-url")
      .send({ url: "https://spotify.link/plShort", enqueue: false })
      .expect(403);
    expect(spotifyBridge.expandShortUrl).toHaveBeenCalledWith("https://spotify.link/plShort");

    // Guest with playCollection can play Spotify playlist
    const colApp = makeAppWithBot(bot, guestCollection, getDefaultConfig(), spotifyBridge);
    const colRes = await request(colApp)
      .post("/api/player/bot-1/play-url")
      .send({ url: "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M", enqueue: false })
      .expect(200);
    expect(colRes.body.ok).toBe(true);
    expect(received.at(-1).name).toBe("playlist");
    expect(received.at(-1).flags.has("a")).toBe(false);

    // Queue-only member can enqueue Spotify playlist with -a
    const memberApp = makeAppWithBot(bot, queueMember, getDefaultConfig(), spotifyBridge);
    await request(memberApp)
      .post("/api/player/bot-1/play-url")
      .send({ url: "https://open.spotify.com/intl-en/playlist/37i9dQZF1DXcBWIGoYBM5M", enqueue: true })
      .expect(200);
    expect(received.at(-1).name).toBe("playlist");
    expect(received.at(-1).flags.has("a")).toBe(true);

    // Both YouTube and SoundCloud disabled -> 403
    const noSourcesCfg = getDefaultConfig();
    noSourcesCfg.enabledProviders = ["stream"];
    const adminNoSources = makeAppWithBot(bot, adminUser, noSourcesCfg, spotifyBridge);
    await request(adminNoSources)
      .post("/api/player/bot-1/play-url")
      .send({ url: "https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b", enqueue: false })
      .expect(403);
  });
});

describe("Bot API live channel move on PUT /api/bot/:id", () => {
  it("moves a connected bot immediately when channel/channelPassword changes and surfaces moveError on failure", async () => {
    const joinChannel = vi.fn(async () => {});
    const fakeBot = {
      id: "bot-1",
      isConnected: () => true,
      joinChannel,
    };
    const updateBot = vi.fn(() => ({
      channelChanged: true,
      reconnectRequired: false,
      targetChannel: "Music Room",
      channelPassword: "secret",
    }));
    const botManager = {
      getBot: (id: string) => (id === "bot-1" ? fakeBot : undefined),
      getAllBots: () => [fakeBot],
      updateBot,
    };

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as any).user = adminUser;
      next();
    });
    app.use(
      "/api/bot",
      createBotRouter(
        botManager as any,
        getDefaultConfig(),
        "/tmp/nonexistent-config.json",
        logger,
        { getBotInstances: () => [] } as any,
        { read: () => null } as any,
      ),
    );

    const okRes = await request(app)
      .put("/api/bot/bot-1")
      .send({ defaultChannel: "  Music Room  ", channelPassword: "secret" })
      .expect(200);
    expect(okRes.body).toEqual({ success: true, moved: true });
    expect(joinChannel).toHaveBeenCalledWith("Music Room", "secret");

    // Failed move (e.g. invalid channel password) saves config and returns moveError
    joinChannel.mockRejectedValueOnce(new Error("invalid channel password (id=781)"));
    const failRes = await request(app)
      .put("/api/bot/bot-1")
      .send({ defaultChannel: "Music Room", channelPassword: "wrong" })
      .expect(200);
    expect(failRes.body.success).toBe(true);
    expect(failRes.body.moved).toBe(false);
    expect(failRes.body.moveError).toContain("invalid channel password");
  });
});

describe("Player API POST /queue/reorder", () => {
  it("reorders queue items, emits stateChange, validates bounds, and enforces player.queue RBAC", async () => {
    const queue = new PlayQueue();
    queue.add({ id: "s1", name: "One", artist: "Art", album: "", duration: 60, coverUrl: "", platform: "youtube" });
    queue.add({ id: "s2", name: "Two", artist: "Art", album: "", duration: 60, coverUrl: "", platform: "youtube" });
    queue.add({ id: "s3", name: "Three", artist: "Art", album: "", duration: 60, coverUrl: "", platform: "youtube" });
    queue.play();

    const emit = vi.fn();
    const bot = {
      id: "bot-1",
      isConnected: () => true,
      getQueueManager: () => queue,
      getQueue: () => queue.list(),
      runExclusive: async <T>(fn: () => Promise<T>) => fn(),
      emit,
    };

    const guestApp = makeAppWithBot(bot, {
      id: "guest",
      username: "Guest",
      role: "guest",
      bots: "all",
      capabilities: new Set<string>(),
      guest: { addToQueue: true, removeClear: true },
    });
    await request(guestApp).post("/api/player/bot-1/queue/reorder").send({ fromIndex: 2, toIndex: 1 }).expect(403);

    const noCapMemberApp = makeAppWithBot(bot, {
      id: "m1",
      username: "alice",
      role: "member",
      bots: new Set(["bot-1"]),
      capabilities: new Set(["player.control"]),
    });
    await request(noCapMemberApp).post("/api/player/bot-1/queue/reorder").send({ fromIndex: 2, toIndex: 1 }).expect(403);

    const queueMemberApp = makeAppWithBot(bot, {
      id: "m2",
      username: "bob",
      role: "member",
      bots: new Set(["bot-1"]),
      capabilities: new Set(["player.queue"]),
    });
    await request(queueMemberApp).post("/api/player/bot-1/queue/reorder").send({ fromIndex: -1, toIndex: 1 }).expect(400);
    await request(queueMemberApp).post("/api/player/bot-1/queue/reorder").send({ fromIndex: 0, toIndex: 9 }).expect(400);

    const okRes = await request(queueMemberApp)
      .post("/api/player/bot-1/queue/reorder")
      .send({ fromIndex: 2, toIndex: 1 })
      .expect(200);
    expect(okRes.body.ok).toBe(true);
    expect(okRes.body.currentIndex).toBe(0);
    expect(okRes.body.queue.map((s: any) => s.id)).toEqual(["s1", "s3", "s2"]);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith("stateChange");

    // Same-index no-op returns 200 without spurious stateChange emission
    await request(queueMemberApp)
      .post("/api/player/bot-1/queue/reorder")
      .send({ fromIndex: 1, toIndex: 1 })
      .expect(200);
    expect(emit).toHaveBeenCalledTimes(1);
  });
});

describe("Player API POST /autoplay", () => {
  it("enforces RBAC, validates mode/autoplayQueueId, and delegates to bot.setAutoplayMode", async () => {
    const setAutoplayMode = vi.fn((mode: string, autoplayQueueId?: number | null) => {
      if (mode === "saved" && !autoplayQueueId) {
        throw new Error("Saved-queue autoplay requires saved queues to be enabled and a valid shared saved queue.");
      }
      return {
        fairQueue: false,
        loudnessNormalization: false,
        autoplayMode: mode,
        autoplayQueueId: autoplayQueueId ?? null,
      };
    });
    const bot = {
      id: "bot-1",
      isConnected: () => true,
      setAutoplayMode,
      getStatus: () => ({ id: "bot-1", autoplayMode: "related", autoplayEnabled: true }),
    };

    const guestBlocked = makeAppWithBot(bot, {
      id: "guest",
      username: "Guest",
      role: "guest",
      bots: "all",
      capabilities: new Set<string>(),
      guest: { playMode: false },
    });
    await request(guestBlocked).post("/api/player/bot-1/autoplay").send({ mode: "related" }).expect(403);

    const guestAllowed = makeAppWithBot(bot, {
      id: "guest",
      username: "Guest",
      role: "guest",
      bots: "all",
      capabilities: new Set<string>(),
      guest: { playMode: true },
    });
    const okRes = await request(guestAllowed)
      .post("/api/player/bot-1/autoplay")
      .send({ mode: "related" })
      .expect(200);
    expect(okRes.body).toMatchObject({ ok: true, mode: "related", autoplayQueueId: null });
    expect(setAutoplayMode).toHaveBeenCalledWith("related", undefined);

    const memberNoCap = makeAppWithBot(bot, {
      id: "m1",
      username: "alice",
      role: "member",
      bots: new Set(["bot-1"]),
      capabilities: new Set(["player.queue"]),
    });
    await request(memberNoCap).post("/api/player/bot-1/autoplay").send({ mode: "off" }).expect(403);

    const adminApp = makeAppWithBot(bot, adminUser);
    await request(adminApp).post("/api/player/bot-1/autoplay").send({ mode: "invalid" }).expect(400);
    await request(adminApp).post("/api/player/bot-1/autoplay").send({ mode: "saved", autoplayQueueId: -5 }).expect(400);
    await request(adminApp).post("/api/player/bot-1/autoplay").send({ mode: "saved" }).expect(400);
    await request(adminApp).post("/api/player/bot-1/autoplay").send({ mode: "off" }).expect(200);
    expect(setAutoplayMode).toHaveBeenLastCalledWith("off", undefined);
  });
});
