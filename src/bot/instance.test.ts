import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { EventEmitter } from "node:events";
import { BotInstance, COMMAND_DENIED_MESSAGE } from "./instance.js";
import type { BotInstanceOptions } from "./instance.js";
import { PlayQueue, PlayMode, type QueuedSong } from "../audio/queue.js";
import { AudioPlayer } from "../audio/player.js";
import { createDatabase, SHARED_QUEUE_OWNER } from "../data/database.js";
import { parseCommand } from "./commands.js";
import type { TS3TextMessage } from "../ts-protocol/client.js";
import { SongUrlUnavailable, type MusicProvider, type PlayFailure } from "../music/provider.js";
import { SpotifyBridge } from "../music/spotify-bridge.js";
import type { BotDatabase } from "../data/database.js";
import type { AvatarStore } from "../data/avatars.js";
import type { BotConfig } from "../data/config.js";
import { ManagedVoiceClientRegistry } from "./managed-voice-clients.js";

// Constructing a real BotInstance is heavy (spawns a TS3Client, AudioPlayer,
// reads avatars, etc.), and runExclusive only touches a single private field
// (`playGate`). So we exercise the ACTUAL shipped method via its prototype,
// bound to a minimal object carrying just that field. This proves the real
// serializer logic without standing up a full bot.
type Gate = { playGate: Promise<unknown> };
const runExclusive = BotInstance.prototype.runExclusive as <T>(
  this: Gate,
  fn: () => Promise<T>,
) => Promise<T>;

function makeGate(): Gate {
  return { playGate: Promise.resolve() };
}

/** An explicit, timer-free deferred so ordering is deterministic. */
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("BotInstance.runExclusive — serialization", () => {
  it("does not start fnB until fnA settles", async () => {
    const gate = makeGate();
    const order: string[] = [];
    const gateA = deferred();

    const pA = runExclusive.call(gate, async () => {
      order.push("A-start");
      await gateA.promise; // suspend A until we explicitly release it
      order.push("A-end");
    });

    const pB = runExclusive.call(gate, async () => {
      order.push("B-start");
      order.push("B-end");
    });

    // Give the microtask queue a chance: B must NOT have started while A is
    // still suspended on gateA.
    await Promise.resolve();
    await Promise.resolve();
    expect(order).toEqual(["A-start"]);

    gateA.resolve();
    await pA;
    await pB;

    expect(order).toEqual(["A-start", "A-end", "B-start", "B-end"]);
  });

  it("runs fnB even if fnA rejects (chain survives rejection)", async () => {
    const gate = makeGate();
    const order: string[] = [];
    const gateA = deferred();

    const pA = runExclusive.call(gate, async () => {
      order.push("A-start");
      await gateA.promise;
      throw new Error("A blew up");
    });

    const pB = runExclusive.call(gate, async () => {
      order.push("B-start");
      order.push("B-end");
      return "B-result";
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(order).toEqual(["A-start"]);

    gateA.reject(new Error("A blew up"));
    await expect(pA).rejects.toThrow("A blew up");

    // B still runs, only after A has fully settled.
    await expect(pB).resolves.toBe("B-result");
    expect(order).toEqual(["A-start", "B-start", "B-end"]);
  });

  it("preserves call order across three serialized tasks", async () => {
    const gate = makeGate();
    const order: string[] = [];
    const tasks = ["X", "Y", "Z"];
    const promises = tasks.map((t) =>
      runExclusive.call(gate, async () => {
        order.push(`${t}-start`);
        await Promise.resolve();
        order.push(`${t}-end`);
      }),
    );

    await Promise.all(promises);

    expect(order).toEqual([
      "X-start",
      "X-end",
      "Y-start",
      "Y-end",
      "Z-start",
      "Z-end",
    ]);
  });
});

describe("BotInstance voice-ducking lifecycle integration", () => {
  const connect = BotInstance.prototype.connect as unknown as (
    this: Record<string, any>,
  ) => Promise<void>;

  function makeConnectContext(connectPromise: Promise<void>) {
    return {
      disconnectEmitted: false,
      connected: false,
      lifecycleGeneration: 0,
      idleTimer: null,
      _cancelIdleTimer: (BotInstance.prototype as any)._cancelIdleTimer,
      tsClient: {
        connect: vi.fn(() => connectPromise),
        getResolvedVoiceEndpoint: vi.fn(() => ({ host: "203.0.113.20", port: 12000 })),
      },
      configuredVoiceServerScope: {
        host: "voice-alias.example.com",
        voicePort: 9987,
      },
      voiceServerScope: { host: "voice-alias.example.com", voicePort: 9987 },
      voiceDucking: { reset: vi.fn() },
      registerManagedVoiceClient: vi.fn(),
      profileManager: { onConnect: vi.fn() },
      emit: vi.fn(),
      restoreQueueFromSnapshot: vi.fn(async () => {}),
    };
  }

  it("registers its managed client only after a successful outer connect", async () => {
    const ctx = makeConnectContext(Promise.resolve());

    await connect.call(ctx);

    expect(ctx.connected).toBe(true);
    expect(ctx.voiceServerScope).toEqual({ host: "203.0.113.20", voicePort: 12000 });
    expect(ctx.voiceDucking.reset).toHaveBeenCalledWith(true);
    expect(ctx.registerManagedVoiceClient).toHaveBeenCalledOnce();
    expect(ctx.profileManager.onConnect).toHaveBeenCalledOnce();
  });

  it("does not register a late handshake after disconnect aborted it", async () => {
    const handshake = deferred();
    const ctx = makeConnectContext(handshake.promise);

    const result = connect.call(ctx);
    ctx.disconnectEmitted = true;
    handshake.resolve();

    await expect(result).rejects.toThrow("Connect aborted by concurrent disconnect");
    expect(ctx.connected).toBe(false);
    expect(ctx.registerManagedVoiceClient).not.toHaveBeenCalled();
    expect(ctx.voiceDucking.reset).not.toHaveBeenCalled();
  });

  it("falls back to the configured endpoint when identity discovery is unavailable", async () => {
    const ctx = makeConnectContext(Promise.resolve());
    ctx.tsClient.getResolvedVoiceEndpoint.mockReturnValue(null as any);

    await connect.call(ctx);

    expect(ctx.voiceServerScope).toEqual({
      host: "voice-alias.example.com",
      voicePort: 9987,
    });
  });

  it("routes human voice activity but filters another managed bot", () => {
    const tsClient = new EventEmitter() as EventEmitter & {
      getClientId(): number;
    };
    tsClient.getClientId = () => 10;
    const managedVoiceClients = new ManagedVoiceClientRegistry();
    const voiceServerScope = { host: "voice.example.com", voicePort: 9987 };
    managedVoiceClients.register(
      { host: "192.168.1.10", voicePort: 20_000 },
      20,
      {},
      "managed-bot-uid=",
    );
    managedVoiceClients.register(voiceServerScope, 22, {}, "fallback-bot-uid=");
    const handleVoiceActivity = vi.fn();
    const ctx = {
      tsClient,
      connected: true,
      managedVoiceClients,
      voiceServerScope,
      voiceDucking: {
        handleVoiceActivity,
        removeSpeaker: vi.fn(),
        reset: vi.fn(),
      },
    } as Record<string, any>;

    (BotInstance.prototype as any).setupTsEvents.call(ctx);
    tsClient.emit("voiceActivity", {
      clientId: 20,
      codec: 5,
      clientUid: "managed-bot-uid=",
    });
    // If a UID is momentarily unavailable, the scoped client-id registry is
    // retained as a fallback for the common same-endpoint case.
    tsClient.emit("voiceActivity", { clientId: 22, codec: 5 });
    tsClient.emit("voiceActivity", {
      clientId: 21,
      codec: 5,
      clientUid: "human-uid=",
    });

    expect(handleVoiceActivity).toHaveBeenCalledOnce();
    expect(handleVoiceActivity).toHaveBeenCalledWith(21);
  });

  it("keeps a disconnecting bot registered during the in-flight packet grace", () => {
    vi.useFakeTimers();
    try {
      const managedVoiceClients = new ManagedVoiceClientRegistry();
      const voiceServerScope = { host: "voice.example.com", voicePort: 9987 };
      const owner = {};
      managedVoiceClients.register(
        voiceServerScope,
        20,
        owner,
        "managed-bot-uid=",
      );
      const ctx = {
        managedVoiceClients,
        voiceServerScope,
        registeredVoiceClientId: 20,
        registeredVoiceClientOwner: owner,
        registeredVoiceClientScope: voiceServerScope,
        registeredVoiceClientUid: "managed-bot-uid=",
      };

      (BotInstance.prototype as any).unregisterManagedVoiceClient.call(ctx, 1_000);
      // A reconnect may resolve to a new endpoint before the grace expires;
      // cleanup must still target the scope that owned the old client id.
      ctx.voiceServerScope = { host: "other.example.com", voicePort: 9987 };
      expect(managedVoiceClients.has(voiceServerScope, 20)).toBe(true);
      expect(managedVoiceClients.hasClientUid("managed-bot-uid=")).toBe(true);

      vi.advanceTimersByTime(999);
      expect(managedVoiceClients.has(voiceServerScope, 20)).toBe(true);
      vi.advanceTimersByTime(1);
      expect(managedVoiceClients.has(voiceServerScope, 20)).toBe(false);
      expect(managedVoiceClients.hasClientUid("managed-bot-uid=")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

/** Minimal `this` carrying only what handleTextMessage's gate path touches.
 *  The gate methods live on the prototype and are attached here so calls like
 *  `this.isCommandAllowed(...)` resolve against this same object. */
function makeGateCtx(opts: {
  adminGroups?: number[];
  lookupGroups?: string[];
  lookupThrows?: boolean;
}) {
  const ctx: any = {
    config: { commandPrefix: "!", commandAliases: {}, adminGroups: opts.adminGroups ?? [] },
    allowedGroups: [],
    allowedUsers: [],
    logger: { info: vi.fn(), error: vi.fn() },
    tsClient: {
      sendTextMessage: vi.fn(async () => {}),
      getClientsInChannel: vi.fn(async () => [{ id: 1 }, { id: 5 }, { id: 12 }, { id: 22 }]),
      getClientServerGroups: vi.fn(async () => {
        if (opts.lookupThrows) throw new Error("query failed");
        return opts.lookupGroups ?? [];
      }),
    },
    executeCommand: vi.fn(async () => null),
    isCommandAllowed: (BotInstance.prototype as any).isCommandAllowed,
    isPrivateMessageAllowed: (BotInstance.prototype as any).isPrivateMessageAllowed,
    isPokeInvokerAllowed: (BotInstance.prototype as any).isPokeInvokerAllowed,
    getEffectivePokeGroups: (BotInstance.prototype as any).getEffectivePokeGroups,
    lookupInvokerGroups: (BotInstance.prototype as any).lookupInvokerGroups,
  };
  return ctx;
}

function makeMsg(message: string, invokerGroups: string[] = [], invokerId = "5"): TS3TextMessage {
  return { invokerName: "Tester", invokerId, invokerUid: "uid", message, targetMode: 2, invokerGroups };
}

const handleTextMessage = (BotInstance.prototype as any).handleTextMessage as (
  this: unknown,
  msg: TS3TextMessage,
) => Promise<void>;

describe("BotInstance.handleTextMessage — command permission gate", () => {
  it("runs a public command with no group lookup, even under enforcement", async () => {
    const ctx = makeGateCtx({ adminGroups: [6] });
    await handleTextMessage.call(ctx, makeMsg("!play 晴天", ["6"]));
    expect(ctx.executeCommand).toHaveBeenCalledTimes(1);
    expect(ctx.tsClient.getClientServerGroups).not.toHaveBeenCalled();
    expect(ctx.tsClient.sendTextMessage).not.toHaveBeenCalledWith(COMMAND_DENIED_MESSAGE);
  });

  it("runs an admin command with no lookup when enforcement is off", async () => {
    const ctx = makeGateCtx({ adminGroups: [] });
    await handleTextMessage.call(ctx, makeMsg("!stop"));
    expect(ctx.executeCommand).toHaveBeenCalledTimes(1);
    expect(ctx.tsClient.getClientServerGroups).not.toHaveBeenCalled();
  });

  it("allows an enforced admin command when the live lookup returns a matching group", async () => {
    const ctx = makeGateCtx({ adminGroups: [6], lookupGroups: ["6"] });
    await handleTextMessage.call(ctx, makeMsg("!stop"));
    expect(ctx.tsClient.getClientServerGroups).toHaveBeenCalledTimes(1);
    expect(ctx.executeCommand).toHaveBeenCalledTimes(1);
  });

  it("denies an enforced admin command when the live lookup has no matching group", async () => {
    const ctx = makeGateCtx({ adminGroups: [6], lookupGroups: ["8"] });
    await handleTextMessage.call(ctx, makeMsg("!stop"));
    expect(ctx.executeCommand).not.toHaveBeenCalled();
    expect(ctx.tsClient.sendTextMessage).toHaveBeenCalledWith(COMMAND_DENIED_MESSAGE);
  });

  it("fails closed when the live lookup returns no groups", async () => {
    const ctx = makeGateCtx({ adminGroups: [6], lookupGroups: [] });
    await handleTextMessage.call(ctx, makeMsg("!stop"));
    expect(ctx.executeCommand).not.toHaveBeenCalled();
    expect(ctx.tsClient.sendTextMessage).toHaveBeenCalledWith(COMMAND_DENIED_MESSAGE);
  });

  it("fails closed when the live lookup throws", async () => {
    const ctx = makeGateCtx({ adminGroups: [6], lookupThrows: true });
    await handleTextMessage.call(ctx, makeMsg("!stop"));
    expect(ctx.executeCommand).not.toHaveBeenCalled();
    expect(ctx.tsClient.sendTextMessage).toHaveBeenCalledWith(COMMAND_DENIED_MESSAGE);
  });

  it("ignores stale event groups: a demoted sender (cached match) is denied by the live lookup", async () => {
    const ctx = makeGateCtx({ adminGroups: [6], lookupGroups: ["8"] });
    await handleTextMessage.call(ctx, makeMsg("!stop", ["6"]));
    expect(ctx.executeCommand).not.toHaveBeenCalled();
    expect(ctx.tsClient.sendTextMessage).toHaveBeenCalledWith(COMMAND_DENIED_MESSAGE);
  });

  it("uses live groups, not stale event groups: a freshly-promoted sender is allowed", async () => {
    const ctx = makeGateCtx({ adminGroups: [6], lookupGroups: ["6"] });
    await handleTextMessage.call(ctx, makeMsg("!stop", ["8"]));
    expect(ctx.executeCommand).toHaveBeenCalledTimes(1);
  });

  it("resolves out-of-channel senders server-wide: empty event groups but a matching live group → allowed", async () => {
    const ctx = makeGateCtx({ adminGroups: [6], lookupGroups: ["6"] });
    await handleTextMessage.call(ctx, makeMsg("!stop", [], "5"));
    expect(ctx.tsClient.getClientServerGroups).toHaveBeenCalledTimes(1);
    expect(ctx.executeCommand).toHaveBeenCalledTimes(1);
  });
});

describe("BotInstance.getProviderFor — source routing", () => {
  it("routes youtube, soundcloud, stream, local, and jellyfin to injected providers", () => {
    const youtube = { platform: "youtube" } as any;
    const soundcloud = { platform: "soundcloud" } as any;
    const stream = { platform: "stream" } as any;
    const local = { platform: "local" } as any;
    const jellyfin = { platform: "jellyfin" } as any;
    const ctx = {
      youtubeProvider: youtube,
      soundcloudProvider: soundcloud,
      streamProvider: stream,
      localProvider: local,
      jellyfinProvider: jellyfin,
    } as any;
    expect(BotInstance.prototype.getProviderFor.call(ctx, "youtube")).toBe(youtube);
    expect(BotInstance.prototype.getProviderFor.call(ctx, "soundcloud")).toBe(soundcloud);
    expect(BotInstance.prototype.getProviderFor.call(ctx, "stream")).toBe(stream);
    expect(BotInstance.prototype.getProviderFor.call(ctx, "local")).toBe(local);
    expect(BotInstance.prototype.getProviderFor.call(ctx, "jellyfin")).toBe(jellyfin);
  });
});

const resolveAndPlay = BotInstance.prototype.resolveAndPlay as (
  this: unknown,
  song: any,
) => Promise<boolean>;
const setupPlayerEvents = (BotInstance.prototype as any).setupPlayerEvents as (
  this: unknown,
) => void;
const cmdPause = (BotInstance.prototype as any).cmdPause as (this: unknown) => string;
const cmdResume = (BotInstance.prototype as any).cmdResume as (this: unknown) => string;
const playNext = (BotInstance.prototype as any).playNext as (
  this: unknown,
  maxRetries?: number,
) => Promise<boolean>;

function makePlayer() {
  let state: "idle" | "playing" | "paused" = "idle";
  return {
    play: vi.fn((..._args: any[]) => { state = "playing"; }),
    stop: vi.fn(() => { state = "idle"; }),
    pause: vi.fn(() => { if (state === "playing") state = "paused"; }),
    resume: vi.fn(() => { if (state === "paused") state = "playing"; }),
    seek: vi.fn(),
    getState: vi.fn(() => state),
  };
}

function makeResolveCtx(opts: {
  player: ReturnType<typeof makePlayer>;
  url: string;
}) {
  return {
    connected: true,
    config: {},
    id: "bot1",
    voteSkipUsers: new Set<string>(),
    queue: { current: vi.fn(() => null) },
    autoPaused: false,
    effectiveDuration: undefined,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    tsClient: { sendTextMessage: vi.fn(async () => {}) },
    database: { addPlayHistory: vi.fn() },
    player: opts.player,
    playResolvedStream: BotInstance.prototype["playResolvedStream"],
    getProviderFor: vi.fn(() => ({ platform: "youtube", getSongUrl: async () => ({ url: opts.url }) })),
    syncProfileToSong: vi.fn(async () => {}),
    emit: vi.fn(),
  } as any;
}

function sampleSong(platform: "youtube" | "soundcloud" | "subsonic" = "youtube") {
  return {
    id: "abc",
    name: "Song",
    artist: "Artist",
    album: "Album",
    platform,
    coverUrl: "c",
    duration: 200,
    url: "",
  };
}

it("does not start a track whose URL resolved after the queue was cleared", async () => {
  const player = makePlayer();
  const song = sampleSong("youtube");
  const ctx = makeResolveCtx({ player, url: "" });
  ctx.queue.current.mockReturnValue(song);
  ctx.getProviderFor.mockReturnValue({
    platform: "youtube",
    getSongUrl: async () => {
      ctx.queue.current.mockReturnValue(null);
      return { url: "https://example.com/track" };
    },
  });

  expect(await resolveAndPlay.call(ctx, song)).toBe(false);
  expect(player.play).not.toHaveBeenCalled();
});

it("keeps playback successful when saving history fails", async () => {
  const player = makePlayer();
  const ctx = makeResolveCtx({ player, url: "https://example.com/track" });
  ctx.database.addPlayHistory.mockImplementation(() => { throw new Error("Database temporarily unavailable"); });

  expect(await resolveAndPlay.call(ctx, sampleSong("youtube"))).toBe(true);
  expect(player.getState()).toBe("playing");
  expect(ctx.emit).toHaveBeenCalledWith("stateChange");
  expect(ctx.syncProfileToSong).toHaveBeenCalledTimes(1);
});

it("advances again when a track ends during a slow profile upload", async () => {
  const player = Object.assign(new EventEmitter(), makePlayer(), {
    getPlaybackSessionId: vi.fn(() => 1),
  });
  const ctx = makeResolveCtx({ player, url: "https://example.com/track" });
  const queue = new PlayQueue();
  for (const id of ["previous", "short", "following"]) {
    queue.add({ ...sampleSong("youtube"), id });
  }
  queue.play();
  ctx.queue = queue;
  ctx.resumeInterruptedStream = vi.fn(async () => false);
  ctx.resolveAndPlay = resolveAndPlay.bind(ctx);
  ctx.playNext = playNext.bind(ctx);
  ctx.sweepLocalAudio = vi.fn();
  const profileStarted = deferred();
  const finishProfile = deferred();
  ctx.syncProfileToSong.mockImplementationOnce(() => {
    profileStarted.resolve();
    return finishProfile.promise;
  });
  setupPlayerEvents.call(ctx);

  const advancing = ctx.playNext();
  await profileStarted.promise;
  try {
    player.stop();
    player.emit("trackEnd");
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(queue.current()?.id).toBe("following");
  } finally {
    finishProfile.resolve();
    await advancing;
  }
});

it("reports the reason when the next track cannot be started", async () => {
  const current = { ...sampleSong("youtube"), id: "next" };
  const ctx = {
    connected: true,
    queue: { current: () => current },
    playNext: async (_maxRetries: number, report?: (failure: { message: string }) => void) => {
      report?.({ message: "yt-dlp is not installed or not found." });
      return false;
    },
  };
  expect(await BotInstance.prototype.skipToNext.call(ctx as unknown as BotInstance)).toEqual({
    ok: false,
    message: expect.stringContaining("yt-dlp"),
  });
});

describe("queue advancement after a provider-wide failure", () => {
  it.each([
    ["youtube", "ytdlp_missing"],
    ["soundcloud", "proxy_error"],
  ] as const)("skips queued %s tracks without spending retries for other sources", async (platform, code) => {
    const queue = new PlayQueue();
    for (let i = 0; i < 8; i++) queue.add({ ...sampleSong(platform), id: String(i) });
    const available = { ...sampleSong("subsonic"), id: "available" };
    queue.add(available);
    const ctx = {
      connected: true,
      queue,
      player: makePlayer(),
      voteSkipUsers: new Set<string>(),
      resolveAndPlay: vi.fn(async (track: QueuedSong, onFailure: (failure: PlayFailure) => void) => {
        if (track.platform === "subsonic") return true;
        onFailure({ platform, songId: track.id, code, message: "Provider unavailable" });
        return false;
      }),
      profileManager: { onSongChange: vi.fn(async () => {}) },
      sweepLocalAudio: vi.fn(),
      emit: vi.fn(),
    };

    expect(await playNext.call(ctx)).toBe(true);
    expect(ctx.resolveAndPlay.mock.calls.map(([track]) => track.id)).toEqual(["0", "available"]);
    expect(queue.current()?.id).toBe("available");
  });
});

// --- Persisting volume + play mode across restarts (#125) ------------------
const cmdVol = (BotInstance.prototype as any).cmdVol as (this: unknown, cmd: any) => string;
const cmdMode = (BotInstance.prototype as any).cmdMode as (this: unknown, cmd: any) => string;

describe("BotInstance.cmdVol — persistence (#125)", () => {
  function makeVolCtx() {
    let stored = 75;
    return {
      id: "bot1",
      player: {
        setVolume: vi.fn((v: number) => { stored = v; }),
        getVolume: vi.fn(() => stored),
      },
      database: { saveVolume: vi.fn() },
      logger: { warn: vi.fn() },
      emit: vi.fn(),
      // The real private persist helper lives on the prototype; wire it so the
      // test exercises the shipped persistence path end-to-end.
      persistVolume: (BotInstance.prototype as any).persistVolume,
    } as any;
  }

  it("saves the new volume via database.saveVolume (covers chat !vol AND the REST endpoint)", () => {
    const ctx = makeVolCtx();
    const res = cmdVol.call(ctx, { args: "40" });
    expect(res).toBe("Volume set to 40%");
    expect(ctx.player.setVolume).toHaveBeenCalledWith(40);
    expect(ctx.database.saveVolume).toHaveBeenCalledWith("bot1", 40);
    expect(ctx.emit).toHaveBeenCalledWith("stateChange");
  });

  it("does not persist an out-of-range volume", () => {
    const ctx = makeVolCtx();
    const res = cmdVol.call(ctx, { args: "999" });
    expect(res).toBe("Usage: !vol <0-100>");
    expect(ctx.player.setVolume).not.toHaveBeenCalled();
    expect(ctx.database.saveVolume).not.toHaveBeenCalled();
  });

  it("swallows a database error so the volume change still succeeds", () => {
    const ctx = makeVolCtx();
    ctx.database.saveVolume = vi.fn(() => { throw new Error("disk full"); });
    const res = cmdVol.call(ctx, { args: "50" });
    expect(res).toBe("Volume set to 50%");
    expect(ctx.player.setVolume).toHaveBeenCalledWith(50);
    expect(ctx.logger.warn).toHaveBeenCalled();
  });
});

describe("BotInstance.cmdMode — persistence (#125)", () => {
  function makeModeCtx() {
    let mode = "seq";
    return {
      id: "bot1",
      queue: {
        setMode: vi.fn((m: string) => { mode = m; }),
        getMode: vi.fn(() => mode),
      },
      database: { savePlayMode: vi.fn() },
      logger: { warn: vi.fn() },
      emit: vi.fn(),
      persistPlayMode: (BotInstance.prototype as any).persistPlayMode,
    } as any;
  }

  it("saves the new play mode via database.savePlayMode", () => {
    const ctx = makeModeCtx();
    const res = cmdMode.call(ctx, { args: "rloop" });
    expect(res).toBe("Play mode set to: rloop");
    expect(ctx.queue.setMode).toHaveBeenCalledWith("rloop");
    expect(ctx.database.savePlayMode).toHaveBeenCalledWith("bot1", "rloop");
    expect(ctx.emit).toHaveBeenCalledWith("stateChange");
  });

  it("does not persist an unknown mode", () => {
    const ctx = makeModeCtx();
    const res = cmdMode.call(ctx, { args: "bogus" });
    expect(res).toBe("Usage: !mode <seq|loop|random|rloop>");
    expect(ctx.queue.setMode).not.toHaveBeenCalled();
    expect(ctx.database.savePlayMode).not.toHaveBeenCalled();
  });
});

describe("BotInstance — restores persisted player settings on construction (#125)", () => {
  const provider = { platform: "youtube" } as unknown as MusicProvider;
  function makeOptions(id: string, database: BotDatabase): BotInstanceOptions {
    const logger: any = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
    return {
      id,
      name: "RestoreBot",
      tsOptions: { host: "localhost", port: 9987, queryPort: 10011, nickname: "RestoreBot" } as any,
      youtubeProvider: provider,
      database,
      config: {} as unknown as BotConfig,
      logger,
      avatarStore: { read: () => null } as unknown as AvatarStore,
    };
  }

  it("applies the saved volume + play mode from the database", () => {
    const db = createDatabase(":memory:");
    db.saveBotInstance({
      id: "bot-restore", name: "B", serverAddress: "x", serverPort: 9987, nickname: "n",
      defaultChannel: "", channelId: "", channelPassword: "", autoStart: false,
      serverProtocol: "", ts6ApiKey: "", serverPassword: "",
    });
    db.saveVolume("bot-restore", 33);
    db.savePlayMode("bot-restore", "loop");

    const bot = new BotInstance(makeOptions("bot-restore", db));
    const status = bot.getStatus();
    expect(status.volume).toBe(33);
    expect(status.playMode).toBe("loop");
    db.close();
  });

  it("falls back to defaults for a bot with no saved settings", () => {
    const db = createDatabase(":memory:");
    const bot = new BotInstance(makeOptions("brand-new", db));
    const status = bot.getStatus();
    expect(status.volume).toBe(75);
    expect(status.playMode).toBe("seq");
    db.close();
  });
});

describe("BotInstance.handleTextMessage — response chunking (#116)", () => {
  it("splits a long command response into multiple sends, each under the byte cap", async () => {
    const ctx = makeGateCtx({ adminGroups: [] });
    const longResponse = Array.from(
      { length: 200 },
      (_, i) => `歌词 line number ${i} with some content`,
    ).join("\n");
    ctx.executeCommand = vi.fn(async () => longResponse);

    await handleTextMessage.call(ctx, makeMsg("!lyrics"));

    const calls = ctx.tsClient.sendTextMessage.mock.calls;
    expect(calls.length).toBeGreaterThan(1);
    for (const [chunk] of calls) {
      expect(Buffer.byteLength(chunk as string, "utf8")).toBeLessThanOrEqual(900);
    }
  });

  it("sends a short command response as a single message", async () => {
    const ctx = makeGateCtx({ adminGroups: [] });
    ctx.executeCommand = vi.fn(async () => "short reply");

    await handleTextMessage.call(ctx, makeMsg("!lyrics"));

    expect(ctx.tsClient.sendTextMessage).toHaveBeenCalledTimes(1);
    expect(ctx.tsClient.sendTextMessage).toHaveBeenCalledWith("short reply");
  });
});

const cmdLyrics = (BotInstance.prototype as any).cmdLyrics as (
  this: unknown,
) => Promise<string>;

describe("BotInstance.cmdLyrics — full lyrics (#116)", () => {
  it("returns ALL lyric lines, not just the first 10", async () => {
    const lyricLines = Array.from({ length: 30 }, (_, i) => ({
      time: i,
      text: `lyric line ${i}`,
    }));
    const ctx: any = {
      queue: { current: () => ({ id: "s1", name: "Song", platform: "youtube" }) },
      getProviderFor: () => ({ getLyrics: vi.fn(async () => lyricLines) }),
    };

    const out = await cmdLyrics.call(ctx);

    for (const l of lyricLines) {
      expect(out).toContain(l.text);
    }
    expect(out.startsWith("Lyrics for Song:")).toBe(true);
  });

  it("returns 'No lyrics available' when the provider has none", async () => {
    const ctx: any = {
      queue: { current: () => ({ id: "s1", name: "Song", platform: "youtube" }) },
      getProviderFor: () => ({ getLyrics: vi.fn(async () => []) }),
    };
    expect(await cmdLyrics.call(ctx)).toBe("No lyrics available");
  });
});

// ─── Saved queues + live-queue persistence + playKeepsQueue (#119) ─────────
// All exercise the ACTUAL shipped methods via their prototype, bound to a
// minimal ctx — the same lightweight pattern as the cmd* tests above.
const playSingleSong = BotInstance.prototype.playSingleSong as (
  this: unknown,
  song: unknown,
  requesterName?: string,
  onFailure?: (failure: PlayFailure, currentTrackContinues?: boolean) => void,
) => Promise<boolean>;
const loadSavedQueue = BotInstance.prototype.loadSavedQueue as (
  this: unknown,
  songs: unknown[],
  mode: "replace" | "append",
  requesterName?: string,
) => Promise<void>;
const cmdSaveQueue = (BotInstance.prototype as any).cmdSaveQueue as (this: unknown, cmd: any) => string;
const cmdLoadQueue = (BotInstance.prototype as any).cmdLoadQueue as (this: unknown, cmd: any) => Promise<string>;
const cmdListQueues = (BotInstance.prototype as any).cmdListQueues as (this: unknown) => string;
const persistQueueSnapshot = (BotInstance.prototype as any).persistQueueSnapshot as (this: unknown) => void;
const scheduleQueueSnapshot = (BotInstance.prototype as any).scheduleQueueSnapshot as (this: unknown) => void;
const restoreQueueFromSnapshot = (BotInstance.prototype as any).restoreQueueFromSnapshot as (this: unknown) => Promise<void>;

const withRequester = (BotInstance.prototype as any).withRequester;
const isSameSong = (BotInstance.prototype as any).isSameSong;
const savedQueuesGuard = (BotInstance.prototype as any).savedQueuesGuard;

function song119(id: string) {
  return { id, name: id, artist: "", album: "", platform: "youtube" as const, coverUrl: "", duration: 1 };
}
function makePlayer119() {
  let state: "idle" | "playing" | "paused" = "idle";
  return {
    stop: vi.fn(() => { state = "idle"; }),
    resetFailures: vi.fn(),
    getState: vi.fn(() => state),
    _play: () => { state = "playing"; },
  };
}

describe("BotInstance.playSingleSong / playKeepsQueue (#119)", () => {
  function makeCtx(playKeepsQueue: boolean) {
    const queue = new PlayQueue();
    return {
      config: { playKeepsQueue },
      queue,
      player: makePlayer119(),
      withRequester,
      isSameSong,
      sweepLocalAudio: vi.fn(),
      resolveAndPlay: vi.fn(async (_song, _onFailure, commitQueue?: () => void) => {
        commitQueue?.();
        return true;
      }),
    } as any;
  }

  it("clears the queue when playKeepsQueue is false (default)", async () => {
    const ctx = makeCtx(false);
    ctx.queue.add(song119("a"));
    ctx.queue.play();
    const ok = await playSingleSong.call(ctx, song119("b"), "alice");
    expect(ok).toBe(true);
    expect(ctx.queue.list().map((s: any) => s.id)).toEqual(["b"]);
    expect(ctx.queue.current()?.id).toBe("b");
    expect(ctx.sweepLocalAudio).toHaveBeenCalled();
  });

  it("inserts-after-current and keeps the queue when playKeepsQueue is true", async () => {
    const ctx = makeCtx(true);
    ctx.queue.add(song119("a"));
    ctx.queue.add(song119("c"));
    ctx.queue.play(); // current = a (index 0)
    await playSingleSong.call(ctx, song119("b"), "alice");
    expect(ctx.queue.list().map((s: any) => s.id)).toEqual(["a", "b", "c"]);
    expect(ctx.queue.current()?.id).toBe("b");
    expect(ctx.queue.current()?.requestedBy).toBe("alice");
    // Keep-queue mode must not sweep local uploads (nothing was released).
    expect(ctx.sweepLocalAudio).not.toHaveBeenCalled();
  });

  it("falls back to clear-and-play when playKeepsQueue is true but the queue is empty", async () => {
    const ctx = makeCtx(true);
    await playSingleSong.call(ctx, song119("b"), "alice");
    expect(ctx.queue.list().map((s: any) => s.id)).toEqual(["b"]);
    expect(ctx.queue.current()?.id).toBe("b");
  });

  it.each([
    [false, "new"], [false, "old"], [true, "new"], [true, "old"],
  ] as const)("retains the current queue and stream after a failed direct start (keep=%s, requested=%s)", async (keep, id) => {
    const ctx = makeCtx(keep);
    const current = song119("old");
    ctx.queue.add(current);
    ctx.queue.add(song119("following"));
    ctx.queue.play();
    ctx.player._play();
    ctx.player.getPlaybackSessionId = () => 3;
    ctx.resolveAndPlay.mockImplementation(async (_track: QueuedSong, onFailure?: (failure: PlayFailure) => void) => {
      onFailure?.({ platform: "youtube", songId: id, code: "unknown", message: "No URL" });
      return false;
    });
    const failure = vi.fn();

    expect(await playSingleSong.call(ctx, song119(id), "alice", failure)).toBe(false);
    expect(ctx.queue.current()).toBe(current);
    expect(ctx.queue.list().map((song: QueuedSong) => song.id)).toEqual(["old", "following"]);
    expect(ctx.player.stop).not.toHaveBeenCalled();
    expect(ctx.sweepLocalAudio).not.toHaveBeenCalled();
    expect(failure).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: "No URL" }), id === "old");
  });

  function makeRealStartCtx() {
    const queue = new PlayQueue();
    queue.add(song119("old"));
    queue.add(song119("following"));
    queue.play();
    const player = Object.assign(new EventEmitter(), makePlayer(), {
      resetFailures: vi.fn(), getPlaybackSessionId: () => 1,
    });
    const ctx = Object.assign(makeResolveCtx({ player, url: "" }), {
      queue, player, withRequester, isSameSong,
      sweepLocalAudio: vi.fn(),
      resumeInterruptedStream: async () => false,
    });
    ctx.playNext = BotInstance.prototype.playNext.bind(ctx);
    ctx.resolveAndPlay = BotInstance.prototype.resolveAndPlay.bind(ctx);
    setupPlayerEvents.call(ctx);
    return ctx;
  }

  it("looks up a successful direct play once and commits the queue before status publication", async () => {
    const ctx = makeRealStartCtx();
    const getSongUrl = vi.fn(async () => ({ url: "https://example.test/new.mp3" }));
    ctx.getProviderFor.mockReturnValue({ platform: "youtube", getSongUrl });
    ctx.emit.mockImplementation((event: string) => {
      if (event === "stateChange") expect(ctx.queue.current()?.id).toBe("new");
    });

    expect(await playSingleSong.call(ctx, song119("new"), "alice")).toBe(true);
    expect(getSongUrl).toHaveBeenCalledTimes(1);
    expect(ctx.queue.current()).toMatchObject({ id: "new", requestedBy: "alice", url: "https://example.test/new.mp3" });
    expect(ctx.emit).toHaveBeenCalledExactlyOnceWith("stateChange");
  });

  it("lets the current track end normally during an unresolved direct request", async () => {
    const ctx = makeRealStartCtx();
    ctx.player.play("https://example.test/old.mp3");
    ctx.player.play.mockClear();
    const lookupStarted = deferred();
    const directLookup = deferred<{ url: string }>();
    const getSongUrl = vi.fn(async (id: string) => {
      if (id === "new") {
        lookupStarted.resolve();
        return directLookup.promise;
      }
      return { url: "https://example.test/following.mp3" };
    });
    ctx.getProviderFor.mockReturnValue({ platform: "youtube", getSongUrl });
    const request = playSingleSong.call(ctx, song119("new"));
    await lookupStarted.promise;
    expect(ctx.queue.current()?.id).toBe("old");
    expect(ctx.player.getState()).toBe("playing");
    ctx.player.stop();
    ctx.player.emit("trackEnd");
    await new Promise<void>(resolve => setImmediate(resolve));
    directLookup.resolve({ url: "https://example.test/stale.mp3" });

    expect(await request).toBe(false);
    expect(ctx.queue.current()?.id).toBe("following");
    expect(getSongUrl.mock.calls.map(([id]) => id)).toEqual(["new", "following"]);
    expect(ctx.player.play).toHaveBeenCalledExactlyOnceWith("https://example.test/following.mp3", 0, 1);
  });
});

describe("BotInstance.loadSavedQueue (#119)", () => {
  function makeCtx() {
    const player = makePlayer119();
    return {
      queue: new PlayQueue(),
      player,
      withRequester,
      sweepLocalAudio: vi.fn(),
      resolveAndPlay: vi.fn(async () => { player._play(); return true; }),
      emit: vi.fn(),
    } as any;
  }

  it("replace clears + plays from the first track", async () => {
    const ctx = makeCtx();
    ctx.queue.add(song119("old"));
    ctx.queue.play();
    await loadSavedQueue.call(ctx, [song119("a"), song119("b")], "replace", "bob");
    expect(ctx.queue.list().map((s: any) => s.id)).toEqual(["a", "b"]);
    expect(ctx.queue.current()?.id).toBe("a");
    expect(ctx.queue.current()?.requestedBy).toBe("bob");
    expect(ctx.resolveAndPlay).toHaveBeenCalled();
    expect(ctx.emit).toHaveBeenCalledWith("stateChange");
  });

  it("append adds to the end and starts playing only when idle", async () => {
    const ctx = makeCtx();
    // Idle bot with an existing (not playing) queue entry.
    ctx.queue.add(song119("x"));
    await loadSavedQueue.call(ctx, [song119("a"), song119("b")], "append");
    expect(ctx.queue.list().map((s: any) => s.id)).toEqual(["x", "a", "b"]);
    // wasIdle → start the first appended song (index 1).
    expect(ctx.queue.current()?.id).toBe("a");
    expect(ctx.resolveAndPlay).toHaveBeenCalledTimes(1);
  });

  it("append does not interrupt a playing track", async () => {
    const ctx = makeCtx();
    ctx.player._play(); // player is 'playing'
    ctx.queue.add(song119("x"));
    ctx.queue.play(); // current = x
    await loadSavedQueue.call(ctx, [song119("a")], "append");
    expect(ctx.queue.list().map((s: any) => s.id)).toEqual(["x", "a"]);
    expect(ctx.queue.current()?.id).toBe("x");
    expect(ctx.resolveAndPlay).not.toHaveBeenCalled();
  });
});

describe("BotInstance chat save/load/queues (#119)", () => {
  function makeCtx(enabled: boolean, db = createDatabase(":memory:")) {
    const queue = new PlayQueue();
    return {
      config: { savedQueuesEnabled: enabled, commandPrefix: "!" },
      queue,
      database: db,
      savedQueuesGuard,
      loadSavedQueue: vi.fn(async () => {}),
    } as any;
  }

  it("replies 'Saved queues are disabled in settings.' when the feature is disabled", () => {
    const ctx = makeCtx(false);
    expect(cmdSaveQueue.call(ctx, parseCommand("!save night", "!")!)).toBe("Saved queues are disabled in settings.");
    expect(cmdListQueues.call(ctx)).toBe("Saved queues are disabled in settings.");
  });

  it("refuses saving an empty queue", () => {
    const ctx = makeCtx(true);
    expect(cmdSaveQueue.call(ctx, parseCommand("!save night", "!")!)).toBe("Queue is empty; nothing to save.");
  });

  it("saves the current queue to the shared bucket and lists it", () => {
    const ctx = makeCtx(true);
    ctx.queue.add(song119("a"));
    ctx.queue.add(song119("b"));
    const reply = cmdSaveQueue.call(ctx, parseCommand("!save night", "!")!);
    expect(reply).toContain('Saved queue "night"');
    expect(ctx.database.listSavedQueues(SHARED_QUEUE_OWNER, false).map((x: any) => x.name)).toContain("night");
    expect(cmdListQueues.call(ctx)).toContain("night");
  });

  it("loads a saved queue by name (replace by default, -a appends)", async () => {
    const db = createDatabase(":memory:");
    const ctx = makeCtx(true, db);
    db.saveQueue(SHARED_QUEUE_OWNER, "night", [song119("a")]);
    const rep = await cmdLoadQueue.call(ctx, parseCommand("!load night", "!")!);
    expect(rep).toContain('Loaded "night"');
    expect(ctx.loadSavedQueue).toHaveBeenCalledWith(expect.any(Array), "replace");

    const repA = await cmdLoadQueue.call(ctx, parseCommand("!load -a night", "!")!);
    expect(repA).toContain('Appended "night"');
    expect(ctx.loadSavedQueue).toHaveBeenLastCalledWith(expect.any(Array), "append");
  });

  it("reports a missing saved queue", async () => {
    const ctx = makeCtx(true);
    expect(await cmdLoadQueue.call(ctx, parseCommand("!load nope", "!")!)).toContain("Saved queue not found");
  });
});

describe("BotInstance live-queue persistence (#119)", () => {
  function makeCtx(enabled: boolean, db = createDatabase(":memory:")) {
    return {
      id: "bot1",
      config: { savedQueuesEnabled: enabled },
      queue: new PlayQueue(),
      database: db,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      player: makePlayer119(),
      resolveAndPlay: vi.fn(async () => true),
      getProviderFor: vi.fn(() => ({ platform: "youtube" })),
    } as any;
  }

  it("persists a snapshot when enabled", () => {
    const ctx = makeCtx(true);
    ctx.queue.add(song119("a"));
    ctx.queue.play();
    persistQueueSnapshot.call(ctx);
    const st = ctx.database.getQueueState("bot1")!;
    expect(st.songs.map((s: any) => s.id)).toEqual(["a"]);
    expect(st.currentIndex).toBe(0);
  });

  it("does NOT persist when the feature is disabled", () => {
    const ctx = makeCtx(false);
    ctx.queue.add(song119("a"));
    ctx.queue.play();
    persistQueueSnapshot.call(ctx);
    expect(ctx.database.getQueueState("bot1")).toBeNull();
  });

  it("clears the persisted row when the queue is empty", () => {
    const db = createDatabase(":memory:");
    db.saveQueueState({ botId: "bot1", songs: [song119("a")], currentIndex: 0, mode: "seq", isFmMode: false, fmPlatform: "" });
    const ctx = makeCtx(true, db);
    persistQueueSnapshot.call(ctx); // queue is empty
    expect(db.getQueueState("bot1")).toBeNull();
  });

  it("restores and resumes the current track on restore", async () => {
    const db = createDatabase(":memory:");
    db.saveQueueState({ botId: "bot1", songs: [song119("a"), song119("b")], currentIndex: 1, mode: "loop", isFmMode: false, fmPlatform: "" });
    const ctx = makeCtx(true, db);
    await restoreQueueFromSnapshot.call(ctx);
    expect(ctx.queue.list().map((s: any) => s.id)).toEqual(["a", "b"]);
    expect(ctx.queue.getCurrentIndex()).toBe(1);
    expect(ctx.queue.getMode()).toBe(PlayMode.Loop);
    expect(ctx.resolveAndPlay).toHaveBeenCalledTimes(1);
  });

  it("does nothing when the feature is disabled", async () => {
    const db = createDatabase(":memory:");
    db.saveQueueState({ botId: "bot1", songs: [song119("a")], currentIndex: 0, mode: "seq", isFmMode: false, fmPlatform: "" });
    const ctx = makeCtx(false, db);
    await restoreQueueFromSnapshot.call(ctx);
    expect(ctx.queue.list()).toEqual([]);
    expect(ctx.resolveAndPlay).not.toHaveBeenCalled();
  });

  it("a cancelled snapshot timer does not wipe persisted state (disconnect race)", () => {
    vi.useFakeTimers();
    try {
      const db = createDatabase(":memory:");
      db.saveQueueState({ botId: "bot1", songs: [song119("a")], currentIndex: 0, mode: "seq", isFmMode: false, fmPlatform: "" });
      const ctx = makeCtx(true, db);
      ctx.queue.add(song119("a"));
      ctx.queue.play();
      // Debounced snapshot scheduled, then a disconnect clears the queue and
      // cancels the pending timer — the persisted row must survive for restore.
      scheduleQueueSnapshot.call(ctx);
      ctx.queue.clear();
      if (ctx.snapshotTimer) clearTimeout(ctx.snapshotTimer);
      vi.advanceTimersByTime(3000);
      expect(db.getQueueState("bot1")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("cmdPlaylist with a playlist link (#160)", () => {
  const cmdPlaylist = (BotInstance.prototype as any).cmdPlaylist as (
    this: unknown, cmd: { name: string; args: string; rawArgs: string[]; flags: Set<string> },
  ) => Promise<string>;

  function makeCtx() {
    const song = { id: "s1", name: "Song", artist: "A", album: "B", duration: 1, coverUrl: "" };
    const makeProvider = (platform: string) => ({
      platform,
      search: vi.fn().mockResolvedValue({ songs: [], playlists: [] }),
      getPlaylistSongs: vi.fn().mockResolvedValue([song]),
    });
    const providers: Record<string, any> = {
      youtube: makeProvider("youtube"),
      jellyfin: makeProvider("jellyfin"),
    };
    const queued: any[] = [];
    return {
      config: { commandPrefix: "!" },
      providers,
      queued,
      getProvider: vi.fn(() => providers.youtube),
      getProviderFor: vi.fn((p: string) => providers[p]),
      assertProviderEnabled: vi.fn(),
      extractId: (BotInstance.prototype as any).extractId,
      looksLikeCollectionId: (BotInstance.prototype as any).looksLikeCollectionId,
      player: { stop: vi.fn() },
      queue: { clear: vi.fn(), add: (s: any) => queued.push(s), play: () => queued[0] },
      withRequester: (s: any) => s,
      resolveAndPlay: vi.fn(async () => true),
      sweepLocalAudio: vi.fn(),
      emit: vi.fn(),
    };
  }
  const cmd = (args: string, flags: string[] = []) =>
    ({ name: "playlist", args, rawArgs: args.split(" "), flags: new Set(flags) });

  it("loads a YouTube playlist link by its list id instead of name-searching the URL", async () => {
    const ctx = makeCtx();
    const reply = await cmdPlaylist.call(ctx, cmd("https://www.youtube.com/playlist?list=PLabc123"));
    expect(ctx.providers.youtube.getPlaylistSongs).toHaveBeenCalledWith("PLabc123");
    expect(ctx.providers.youtube.search).not.toHaveBeenCalled();
    expect(reply).toMatch(/^Loaded 1 songs/);
  });

  it("reports a refused first track instead of announcing playback", async () => {
    const ctx = makeCtx();
    ctx.resolveAndPlay.mockResolvedValue(false);
    expect(await cmdPlaylist.call(ctx, cmd("2829883282"))).toBe("Cannot play: Song");
  });

  it("checks the link's platform is enabled", async () => {
    const ctx = makeCtx();
    ctx.assertProviderEnabled.mockImplementation(() => { throw new Error('Source "youtube" is disabled in settings.'); });
    await expect(cmdPlaylist.call(ctx, cmd("https://www.youtube.com/playlist?list=PLabc123"))).rejects.toThrow("disabled");
  });

  it("keeps the old behavior for a bare id", async () => {
    const ctx = makeCtx();
    await cmdPlaylist.call(ctx, cmd("2829883282"));
    expect(ctx.providers.youtube.getPlaylistSongs).toHaveBeenCalledWith("2829883282");
  });
});

describe("resumeInterruptedStream — long streams dying mid-play (#161)", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });
  const resumeInterruptedStream = (BotInstance.prototype as any).resumeInterruptedStream as (
    this: unknown,
  ) => Promise<boolean>;

  function makeCtx(opts: { platform?: string; elapsed?: number; duration?: number; url?: string | null } = {}) {
    const song: any = {
      id: "yt1abc", name: "Long", artist: "A", album: "", coverUrl: "",
      platform: opts.platform ?? "youtube", duration: opts.duration ?? 10_000, url: "https://cdn.test/old.m4a",
    };
    let elapsed = opts.elapsed ?? 1000;
    let state: "idle" | "playing" = "idle";
    const provider = {
      getSongUrl: vi.fn(async () => (opts.url === null ? null : { url: opts.url ?? "https://fresh.test/a.m4s" })),
    };
    const ctx: any = {
      song,
      provider,
      connected: true,
      lifecycleGeneration: 0,
      effectiveDuration: song.duration,
      streamRecovery: null,
      queue: { current: vi.fn(() => song) },
      playResolvedStream: BotInstance.prototype["playResolvedStream"],
      player: {
        getElapsed: vi.fn(() => elapsed),
        getState: vi.fn(() => state),
        getPlaybackSessionId: vi.fn(() => 1),
        play: vi.fn(() => { state = "playing"; }),
      },
      getProviderFor: vi.fn(() => provider),
      logger: { warn: vi.fn(), info: vi.fn() },
      emit: vi.fn(),
      setElapsed: (v: number) => { elapsed = v; state = "idle"; },
    };
    return ctx;
  }

  it("re-resolves the URL and resumes at the current position when a stream ends early", async () => {
    const ctx = makeCtx({ elapsed: 1000, duration: 10_000 });
    expect(await resumeInterruptedStream.call(ctx)).toBe(true);
    expect(ctx.provider.getSongUrl).toHaveBeenCalledExactlyOnceWith("yt1abc", undefined, { refresh: true });
    expect(ctx.player.play).toHaveBeenCalledWith("https://fresh.test/a.m4s", 1000, 10_000);
    expect(ctx.song.url).toBe("https://fresh.test/a.m4s");
  });

  it("does nothing near the real end of the track (normal EOF)", async () => {
    const ctx = makeCtx({ elapsed: 9_990, duration: 10_000 });
    expect(await resumeInterruptedStream.call(ctx)).toBe(false);
    expect(ctx.provider.getSongUrl).not.toHaveBeenCalled();
  });

  it("does nothing for non-resumable platforms or an unknown duration", async () => {
    expect(await resumeInterruptedStream.call(makeCtx({ platform: "local" }))).toBe(false);
    const unknown = makeCtx({ duration: 0 });
    unknown.effectiveDuration = 0;
    expect(await resumeInterruptedStream.call(unknown)).toBe(false);
  });

  it("gives up after 3 attempts that make no progress, then lets the queue advance", async () => {
    const ctx = makeCtx({ elapsed: 1000 });
    for (let i = 0; i < 3; i++) {
      ctx.setElapsed(1000);
      expect(await resumeInterruptedStream.call(ctx)).toBe(true);
    }
    ctx.setElapsed(1000);
    expect(await resumeInterruptedStream.call(ctx)).toBe(false);
    expect(ctx.player.play).toHaveBeenCalledTimes(3);
  });

  it("resets the attempt budget once a resume actually plays on for a while", async () => {
    const ctx = makeCtx({ elapsed: 1000 });
    for (let i = 0; i < 3; i++) {
      ctx.setElapsed(1000);
      await resumeInterruptedStream.call(ctx);
    }
    ctx.setElapsed(2000);
    expect(await resumeInterruptedStream.call(ctx)).toBe(true);
  });

  it("falls through to advancing when no fresh URL can be fetched", async () => {
    const ctx = makeCtx({ url: null });
    const recovery = resumeInterruptedStream.call(ctx);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await recovery).toBe(false);
    expect(ctx.provider.getSongUrl).toHaveBeenCalledTimes(3);
    expect(ctx.player.play).not.toHaveBeenCalled();
  });

  it("does not clobber a different track the user started while the URL was resolving", async () => {
    const ctx = makeCtx();
    ctx.provider.getSongUrl.mockImplementation(async () => {
      ctx.queue.current.mockReturnValue({ id: "other" });
      return { url: "https://fresh.test/a.m4s" };
    });
    expect(await resumeInterruptedStream.call(ctx)).toBe(true);
    expect(ctx.player.play).not.toHaveBeenCalled();
  });
});

describe("BotInstance trackEnd — stale playback sessions", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });
  function makeEndedCtx(platform = "youtube", duration = 10_000) {
    const song = {
      id: "ended", name: "Ended", artist: "A", album: "", coverUrl: "",
      platform, duration, url: "https://cdn.test/old.m4a",
    };
    let current: any = song;
    const player = new EventEmitter() as any;
    player.state = "idle";
    player.sessionId = 1;
    player.getState = AudioPlayer.prototype.getState;
    player.getElapsed = () => 1000;
    player.getPlaybackSessionId = AudioPlayer.prototype.getPlaybackSessionId;
    player.pause = AudioPlayer.prototype.pause;
    player.resume = AudioPlayer.prototype.resume;
    player.setTransportRamp = vi.fn();
    player.play = vi.fn(() => { player.sessionId++; player.state = "playing"; });
    const provider = { getSongUrl: vi.fn(async () => ({ url: "https://cdn.test/fresh.m4a" })) };
    const advances: string[] = [];
    const ctx: any = {
      song, provider, player, connected: true, effectiveDuration: duration,
      playResolvedStream: BotInstance.prototype["playResolvedStream"],
      lifecycleGeneration: 0,
      streamRecovery: null, queue: { current: () => current },
      tsClient: { sendVoiceData: vi.fn() },
      logger: { warn: vi.fn(), debug: vi.fn(), error: vi.fn() }, emit: vi.fn(),
      getProviderFor: () => provider,
      playNext: vi.fn(async () => { advances.push(current?.id ?? "empty"); return true; }),
      replace: () => { current = { ...song, id: "replacement" }; player.sessionId++; player.state = "playing"; },
      stop: () => { current = null; player.sessionId++; player.state = "idle"; },
      restartSameSong: () => { player.sessionId++; player.state = "idle"; },
      pause: () => cmdPause.call(ctx),
      resume: () => cmdResume.call(ctx),
      advances,
    };
    ctx.resumeInterruptedStream = (BotInstance.prototype as any).resumeInterruptedStream.bind(ctx);
    setupPlayerEvents.call(ctx);
    return ctx;
  }

  async function flushEvents() {
    await new Promise<void>(resolve => setImmediate(resolve));
  }

  it.each(["local", "youtube"])("an old normal %s EOF never skips a pending replacement", async platform => {
    const ctx = makeEndedCtx(platform, 1000);
    const replacement = Promise.resolve().then(() => ctx.replace());
    ctx.player.emit("trackEnd");
    await replacement;
    await flushEvents();
    expect(ctx.advances).not.toContain("replacement");
  });

  it("normal EOF still advances the ending track when no replacement arrives", async () => {
    const ctx = makeEndedCtx("local", 1000);
    ctx.player.emit("trackEnd");
    await flushEvents();
    expect(ctx.advances).toEqual(["ended"]);
  });

  it("a failed recovery never advances a replacement", async () => {
    const ctx = makeEndedCtx();
    const lookup = deferred<{ url: string }>();
    ctx.provider.getSongUrl.mockReturnValue(lookup.promise);
    ctx.player.emit("trackEnd");
    ctx.replace();
    lookup.reject(new Error("temporary lookup failure"));
    await flushEvents();
    expect(ctx.advances).toEqual([]);
  });

  it.each(["stop", "restartSameSong"])("recovery does not overwrite playback after %s", async action => {
    const ctx = makeEndedCtx();
    const lookup = deferred<{ url: string }>();
    ctx.provider.getSongUrl.mockReturnValue(lookup.promise);
    ctx.player.emit("trackEnd");
    ctx[action]();
    lookup.resolve({ url: "https://cdn.test/fresh.m4a" });
    await flushEvents();
    expect(ctx.player.play).not.toHaveBeenCalled();
    expect(ctx.advances).toEqual([]);
  });

  it("pause during an idle URL lookup is honored by recovered playback, then resume continues", async () => {
    const ctx = makeEndedCtx();
    const lookup = deferred<{ url: string }>();
    ctx.provider.getSongUrl.mockReturnValue(lookup.promise);
    ctx.player.emit("trackEnd");
    ctx.pause();
    expect(ctx.player.getState()).toBe("idle");
    lookup.resolve({ url: "https://cdn.test/fresh.m4a" });
    await flushEvents();
    expect(ctx.player.play).toHaveBeenCalledWith("https://cdn.test/fresh.m4a", 1000, 10_000);
    expect(ctx.player.getState()).toBe("paused");
    expect(ctx.advances).toEqual([]);
    ctx.resume();
    expect(ctx.player.getState()).toBe("playing");
    expect(ctx.player.play).toHaveBeenCalledTimes(1);
  });

  it("resume before a paused recovery lookup completes lets the fresh stream play", async () => {
    const ctx = makeEndedCtx();
    const lookup = deferred<{ url: string }>();
    ctx.provider.getSongUrl.mockReturnValue(lookup.promise);
    ctx.player.emit("trackEnd");
    ctx.pause();
    ctx.resume();
    lookup.resolve({ url: "https://cdn.test/fresh.m4a" });
    await flushEvents();
    expect(ctx.player.getState()).toBe("playing");
    expect(ctx.advances).toEqual([]);
    expect(ctx.provider.getSongUrl).toHaveBeenCalledTimes(1);
    expect(ctx.streamRecovery?.attempts).toBe(1);
  });

  it("resume during a pending lookup cannot start a failing duplicate and skip the song", async () => {
    const ctx = makeEndedCtx();
    const lookup = deferred<{ url: string }>();
    ctx.provider.getSongUrl.mockReturnValueOnce(lookup.promise).mockResolvedValue(null);
    ctx.player.emit("trackEnd");
    ctx.pause();
    ctx.resume();
    await flushEvents();
    expect(ctx.advances).toEqual([]);
    expect(ctx.provider.getSongUrl).toHaveBeenCalledTimes(1);
    lookup.resolve({ url: "https://cdn.test/fresh.m4a" });
    await flushEvents();
    expect(ctx.player.getState()).toBe("playing");
    expect(ctx.streamRecovery?.attempts).toBe(1);
  });

  it("pause while a recovery lookup fails prevents automatic queue advancement", async () => {
    const ctx = makeEndedCtx();
    const lookup = deferred<{ url: string }>();
    ctx.provider.getSongUrl.mockReturnValue(lookup.promise);
    ctx.player.emit("trackEnd");
    ctx.pause();
    lookup.reject(new Error("temporary lookup failure"));
    await flushEvents();
    expect(ctx.advances).toEqual([]);
  });

  it("resume while a paused failed lookup waits for retry continues after its backoff", async () => {
    const ctx = makeEndedCtx();
    const lookup = deferred<{ url: string }>();
    ctx.provider.getSongUrl.mockReturnValue(lookup.promise);
    ctx.player.emit("trackEnd");
    ctx.pause();
    lookup.reject(new Error("temporary lookup failure"));
    await flushEvents();
    ctx.provider.getSongUrl.mockResolvedValue({ url: "https://cdn.test/recovered.m4a" });
    ctx.resume();
    await vi.advanceTimersByTimeAsync(1000);
    expect(ctx.player.getState()).toBe("playing");
    expect(ctx.player.play).toHaveBeenCalledWith("https://cdn.test/recovered.m4a", 1000, 10_000);
    expect(ctx.advances).toEqual([]);
  });

  it("a same-song restart cannot inherit pause intent from an older rejected lookup", async () => {
    const ctx = makeEndedCtx();
    const lookup = deferred<{ url: string }>();
    ctx.provider.getSongUrl.mockReturnValue(lookup.promise);
    ctx.player.emit("trackEnd");
    ctx.pause();
    ctx.restartSameSong();
    lookup.reject(new Error("temporary lookup failure"));
    await flushEvents();
    ctx.provider.getSongUrl.mockResolvedValue({ url: "https://cdn.test/new-recovery.m4a" });
    ctx.player.emit("trackEnd");
    await flushEvents();
    expect(ctx.player.getState()).toBe("playing");
    expect(ctx.advances).toEqual([]);
  });

  it("a failed recovery cannot advance a newer session of the same queue song", async () => {
    const ctx = makeEndedCtx();
    const lookup = deferred<{ url: string }>();
    ctx.provider.getSongUrl.mockReturnValue(lookup.promise);
    ctx.player.emit("trackEnd");
    ctx.restartSameSong();
    lookup.reject(new Error("temporary lookup failure"));
    await flushEvents();
    expect(ctx.advances).toEqual([]);
  });
});

describe("BotInstance — OpenProtocol & command routing", () => {
  it("routes private DM command replies to invokerId and channel replies to the channel", async () => {
    const ctx = makeGateCtx({ adminGroups: [] });
    ctx.executeCommand = vi.fn(async (parsed: { name: string; args: string }) =>
      `ok:${parsed.name}:${parsed.args}`,
    );

    const dm: TS3TextMessage = {
      invokerName: "FlSpeakUser",
      invokerId: "12",
      invokerUid: "uid-fl",
      message: "!play 晴天",
      targetMode: 1,
      invokerGroups: [],
    };
    await handleTextMessage.call(ctx, dm);

    expect(ctx.executeCommand).toHaveBeenCalledTimes(1);
    expect(ctx.tsClient.sendTextMessage).toHaveBeenCalledTimes(1);
    expect(ctx.tsClient.sendTextMessage).toHaveBeenCalledWith("ok:play:晴天", 1, 12);

    ctx.tsClient.sendTextMessage.mockClear();
    await handleTextMessage.call(ctx, makeMsg("!now"));
    expect(ctx.tsClient.sendTextMessage).toHaveBeenCalledWith("ok:now:");
  });

  it("drops a private command reply when the connection changed during execution", async () => {
    const ctx = makeGateCtx({});
    ctx.lifecycleGeneration = 1;
    const executed = deferred();
    const reply = deferred<string>();
    ctx.executeCommand = vi.fn(() => {
      executed.resolve();
      return reply.promise;
    });

    const pending = handleTextMessage.call(ctx, { ...makeMsg("!now"), targetMode: 1 });
    await executed.promise;
    ctx.lifecycleGeneration++;
    reply.resolve("Prior connection's queue");
    await pending;

    expect(ctx.tsClient.sendTextMessage).not.toHaveBeenCalled();
  });

  it("drops a command from a previous connection after the group check", async () => {
    const ctx = makeGateCtx({ adminGroups: [6] });
    ctx.lifecycleGeneration = 1;
    const groups = deferred<string[]>();
    ctx.tsClient.getClientServerGroups.mockReturnValue(groups.promise);

    const pending = handleTextMessage.call(ctx, { ...makeMsg("!stop"), targetMode: 1 });
    expect(ctx.tsClient.getClientServerGroups).toHaveBeenCalled();
    ctx.lifecycleGeneration++;
    groups.resolve(["6"]);
    await pending;

    expect(ctx.executeCommand).not.toHaveBeenCalled();
    expect(ctx.tsClient.sendTextMessage).not.toHaveBeenCalled();
  });

  it("routes permission denied and execution errors privately when triggered via DM", async () => {
    const ctx = makeGateCtx({ adminGroups: [6], lookupGroups: [] });
    const dmStop: TS3TextMessage = {
      invokerName: "Guest",
      invokerId: "22",
      invokerUid: "uid-guest",
      message: "!stop",
      targetMode: 1,
      invokerGroups: [],
    };
    await handleTextMessage.call(ctx, dmStop);
    expect(ctx.tsClient.sendTextMessage).toHaveBeenCalledWith(COMMAND_DENIED_MESSAGE, 1, 22);

    ctx.tsClient.sendTextMessage.mockClear();
    const okCtx = makeGateCtx({ adminGroups: [] });
    okCtx.executeCommand = vi.fn(async () => {
      throw new Error("boom");
    });
    await handleTextMessage.call(okCtx, { ...dmStop, message: "!play x" });
    expect(okCtx.tsClient.sendTextMessage).toHaveBeenCalledWith("Error: boom", 1, 22);
  });

  it("wires connected, clientMoved, pluginCommand, and disconnected to openProtocol", () => {
    const tsClient = new EventEmitter() as EventEmitter & {
      getClientId(): number;
    };
    tsClient.getClientId = () => 99;
    const openProtocol = {
      scheduleAnnounce: vi.fn(),
      handlePluginCommand: vi.fn(async () => {}),
      reset: vi.fn(),
    };
    const ctx = {
      tsClient,
      openProtocol,
      connected: true,
      lifecycleGeneration: 0,
      autoPaused: false,
      idleTimer: null,
      idlePollTimer: null,
      jellyfinPollTimer: null,
      snapshotTimer: null,
      disconnectEmitted: false,
      _cancelIdleTimer: vi.fn(),
      _startIdlePoller: vi.fn(),
      _startJellyfinReportPoller: vi.fn(),
      unregisterManagedVoiceClient: vi.fn(),
      voiceDucking: { reset: vi.fn(), removeSpeaker: vi.fn(), handleVoiceActivity: vi.fn() },
      player: { stop: vi.fn() },
      jellyfinReporter: undefined,
      queue: { clear: vi.fn() },
      sweepLocalAudio: vi.fn(),
      emit: vi.fn(),
      refreshOccupancy: vi.fn(async () => {}),
      _resumeIfReturning: vi.fn(),
      profileManager: { onChannelMoved: vi.fn(async () => {}) },
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    } as Record<string, any>;

    (BotInstance.prototype as any).setupTsEvents.call(ctx);

    tsClient.emit("connected");
    expect(openProtocol.scheduleAnnounce).toHaveBeenCalledTimes(1);

    tsClient.emit("clientMoved", { id: 5, targetChannelID: 10n });
    expect(openProtocol.scheduleAnnounce).toHaveBeenCalledTimes(1);

    tsClient.emit("clientMoved", { id: 99, targetChannelID: 10n });
    expect(openProtocol.scheduleAnnounce).toHaveBeenCalledTimes(2);

    const pluginCmd = {
      name: "tsclient:commands",
      data: JSON.stringify({ v: 1, action: "list_req" }),
      invokerId: 5,
      invokerName: "User",
      invokerUid: "uid-user",
    };
    tsClient.emit("pluginCommand", pluginCmd);
    expect(openProtocol.handlePluginCommand).toHaveBeenCalledWith(pluginCmd);

    tsClient.emit("disconnected");
    expect(openProtocol.reset).toHaveBeenCalledTimes(1);
  });
});

describe("BotInstance !follow and !remove current track fixes", () => {
  it("!follow resolves invoker channel and calls tsClient.joinChannel", async () => {
    const joinChannel = vi.fn(async () => {});
    const getClientChannelId = vi.fn(async (clid: number) => (clid === 42 ? "17" : null));
    const ctx: any = {
      tsClient: { joinChannel, getClientChannelId },
    };

    // Without TS message
    expect(await (BotInstance.prototype as any).cmdFollow.call(ctx, undefined)).toBe(
      "Follow can only be used in TeamSpeak",
    );

    // Invoker found -> moves bot to channel 17
    const okMsg = await (BotInstance.prototype as any).cmdFollow.call(ctx, {
      invokerId: "42",
      invokerName: "Alice",
      invokerUid: "uid-alice",
      message: "!follow",
      targetMode: 2,
      invokerGroups: [],
    });
    expect(getClientChannelId).toHaveBeenCalledWith(42);
    expect(joinChannel).toHaveBeenCalledWith("17");
    expect(okMsg).toBe("Moved to your channel");

    // Invoker channel not found
    const missingMsg = await (BotInstance.prototype as any).cmdFollow.call(ctx, {
      invokerId: "99",
      invokerName: "Ghost",
      invokerUid: "uid-ghost",
      message: "!follow",
      targetMode: 2,
      invokerGroups: [],
    });
    expect(missingMsg).toBe("Could not find your current channel.");

    // joinChannel rejects (e.g. password-protected channel)
    joinChannel.mockRejectedValueOnce(new Error("invalid channel password"));
    const failMsg = await (BotInstance.prototype as any).cmdFollow.call(ctx, {
      invokerId: "42",
      invokerName: "Alice",
      invokerUid: "uid-alice",
      message: "!follow",
      targetMode: 2,
      invokerGroups: [],
    });
    expect(failMsg).toContain("invalid channel password");
  });

  it("!remove on currently playing track stops player before sweeping local audio and advances cleanly", async () => {
    const queue = new PlayQueue();
    queue.add({ id: "a", name: "Song A", artist: "Art", album: "", duration: 60, coverUrl: "", platform: "local" });
    queue.add({ id: "b", name: "Song B", artist: "Art", album: "", duration: 60, coverUrl: "", platform: "local" });
    queue.add({ id: "c", name: "Song C", artist: "Art", album: "", duration: 60, coverUrl: "", platform: "local" });
    queue.playAt(1); // currently playing Song B

    const events: string[] = [];
    const ctx: any = {
      config: { commandPrefix: "!" },
      queue,
      connected: true,
      playbackRequest: Symbol("req"),
      player: {
        getState: () => "playing",
        stop: vi.fn(() => events.push("player.stop")),
      },
      listening: { finish: vi.fn(() => events.push("listening.finish")) },
      jellyfinReporter: { onStop: vi.fn(() => events.push("jellyfin.stop")) },
      sweepLocalAudio: vi.fn(() => events.push("sweepLocalAudio")),
      profileManager: { onSongChange: vi.fn(async () => {}) },
      logger: { warn: vi.fn() },
      emit: vi.fn(),
      playNext: vi.fn(async () => {
        events.push("playNext");
        const next = queue.next();
        return next !== null;
      }),
    };

    const reply = await (BotInstance.prototype as any).cmdRemove.call(ctx, parseCommand("!remove 2", "!")!);
    expect(reply).toBe("Removed: Song B. Now playing: Song C");
    expect(events).toEqual(["listening.finish", "player.stop", "jellyfin.stop", "sweepLocalAudio", "playNext"]);
    expect(queue.list().map((s) => s.id)).toEqual(["a", "c"]);
    expect(queue.current()?.id).toBe("c");
  });

  it("!remove on the last playing track stops playback and clears currentSong instead of pointing to previous track", async () => {
    const queue = new PlayQueue();
    queue.add({ id: "a", name: "Song A", artist: "Art", album: "", duration: 60, coverUrl: "", platform: "youtube" });
    queue.add({ id: "b", name: "Song B", artist: "Art", album: "", duration: 60, coverUrl: "", platform: "youtube" });
    queue.playAt(1); // playing last song B in sequential mode

    const ctx: any = {
      config: { commandPrefix: "!" },
      queue,
      connected: true,
      playbackRequest: Symbol("req"),
      player: {
        getState: () => "playing",
        stop: vi.fn(),
      },
      listening: { finish: vi.fn() },
      jellyfinReporter: { onStop: vi.fn() },
      sweepLocalAudio: vi.fn(),
      profileManager: { onSongChange: vi.fn(async () => {}) },
      logger: { warn: vi.fn() },
      emit: vi.fn(),
      playNext: vi.fn(async () => queue.next() !== null),
    };

    const reply = await (BotInstance.prototype as any).cmdRemove.call(ctx, parseCommand("!remove 2", "!")!);
    expect(reply).toBe("Removed: Song B");
    expect(ctx.player.stop).toHaveBeenCalledWith(true);
    expect(queue.current()).toBeNull();
    expect(ctx.profileManager.onSongChange).toHaveBeenCalledWith(null);
    expect(ctx.emit).toHaveBeenCalledWith("stateChange");
  });
});

describe("BotInstance Medium bug fixes (#10, #13, #17, #21, #22)", () => {
  it("#10: getStatus reports paused=false during stopWithFade tail and isPlayerIdle treats stopping fade as idle", () => {
    const queue = new PlayQueue();
    const ctx: any = {
      id: "b1",
      name: "Bot",
      connected: true,
      lifecycleGeneration: 0,
      effectiveDuration: undefined,
      streamRecovery: null,
      playbackRequest: undefined,
      queue,
      player: {
        getState: () => "paused",
        isStopping: () => true,
        getVolume: () => 50,
        getElapsed: () => 0,
        getPlaybackSessionId: () => 1,
      },
    };
    const status = BotInstance.prototype.getStatus.call(ctx);
    expect(status.paused).toBe(false);
    expect(status.playing).toBe(false);
    expect(status.currentIndex).toBe(-1);
    expect(BotInstance.prototype.isPlayerIdle.call(ctx)).toBe(true);
  });

  it("#13: !move surfaces joinChannel errors instead of returning false success", async () => {
    const ctx: any = {
      tsClient: {
        joinChannel: vi.fn(async () => {
          throw new Error('Channel "GhostRoom" not found');
        }),
      },
    };
    const reply = await (BotInstance.prototype as any).cmdMove.call(ctx, parseCommand("!move GhostRoom", "!")!);
    expect(reply).toContain('Channel "GhostRoom" not found');
    expect(reply).not.toMatch(/^Moved to channel:/);
  });

  it("#17: concurrent !add commands serialize via runExclusive so track 1 plays and track 2 queues", async () => {
    const queue = new PlayQueue();
    let playerState: "idle" | "playing" = "idle";
    const firstLookup = deferred<{ song: any }>();
    let lookupCalls = 0;

    const ctx: any = {
      id: "b1",
      connected: true,
      playGate: Promise.resolve(),
      playbackRequest: undefined,
      config: { commandPrefix: "!" },
      queue,
      player: {
        getState: () => playerState,
        isStopping: () => false,
        resetFailures: vi.fn(),
      },
      withRequester: (s: any) => ({ ...s }),
      requesterNameFromMessage: () => undefined,
      runExclusive: BotInstance.prototype.runExclusive,
      isPlayerIdle: BotInstance.prototype.isPlayerIdle,
      isPurePlaylistUrl: (BotInstance.prototype as any).isPurePlaylistUrl,
      cmdAdd: (BotInstance.prototype as any).cmdAdd,
      resolvePlayQuery: vi.fn(async (cmd: any) => {
        lookupCalls++;
        if (lookupCalls === 1) return firstLookup.promise;
        return {
          song: { id: "s2", name: "Track 2", artist: "Art", album: "", duration: 120, coverUrl: "", platform: "youtube" },
        };
      }),
      resolveAndPlay: vi.fn(async () => {
        playerState = "playing";
        return true;
      }),
      emit: vi.fn(),
    };

    const p1 = BotInstance.prototype.executeCommand.call(ctx, parseCommand("!add Track 1", "!")!);
    const p2 = BotInstance.prototype.executeCommand.call(ctx, parseCommand("!add Track 2", "!")!);

    // Second lookup must not have started while first !add is still serialized
    await Promise.resolve();
    await Promise.resolve();
    expect(lookupCalls).toBe(1);

    firstLookup.resolve({
      song: { id: "s1", name: "Track 1", artist: "Art", album: "", duration: 120, coverUrl: "", platform: "youtube" },
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toContain("Now playing: Track 1");
    expect(r2).toContain("Added to queue: Track 2 - Art (position 2)");
    expect(queue.list().map((s) => s.id)).toEqual(["s1", "s2"]);
    expect(queue.current()?.id).toBe("s1");
    expect(ctx.resolveAndPlay).toHaveBeenCalledTimes(1);
  });

  it("#21: extractId only extracts IDs from HTTP(S) URLs and never mangles non-URL queries like '24/7 lofi'", () => {
    const extractId = (BotInstance.prototype as any).extractId as (input: string) => string;
    expect(extractId("24/7 lofi")).toBe("24/7 lofi");
    expect(extractId("90/00s hits")).toBe("90/00s hits");
    expect(extractId("https://example.com/playlist/12345")).toBe("12345");
    expect(extractId("https://example.com/album?id=6789")).toBe("6789");
  });

  it("#22: !play and !add delegate pure YouTube playlist / SoundCloud set URLs to cmdPlaylist (replace vs append)", async () => {
    const cmdPlaylist = vi.fn(async (cmd: any) =>
      cmd.flags.has("a") ? `appended:${cmd.args}` : `replaced:${cmd.args}`,
    );
    const resolvePlayQuery = vi.fn(async () => ({
      song: { id: "vid1", name: "Video", artist: "Ch", album: "", duration: 60, coverUrl: "", platform: "youtube" },
    }));
    const playSingleSong = vi.fn(async () => true);
    const ctx: any = {
      config: { commandPrefix: "!" },
      isPurePlaylistUrl: (BotInstance.prototype as any).isPurePlaylistUrl,
      cmdPlaylist,
      resolvePlayQuery,
      playSingleSong,
    };

    const ytPl = "https://www.youtube.com/playlist?list=PL123456";
    expect(await (BotInstance.prototype as any).cmdPlay.call(ctx, parseCommand(`!play ${ytPl}`, "!")!)).toBe(`replaced:${ytPl}`);

    const scSet = "https://soundcloud.com/artist/sets/my-mix";
    expect(await (BotInstance.prototype as any).cmdAdd.call(ctx, parseCommand(`!add ${scSet}`, "!")!)).toBe(`appended:${scSet}`);

    // Pure playlist rejected cleanly in !playnext instead of falling through to StreamProvider
    const pnReply = await (BotInstance.prototype as any).cmdPlayNext.call(ctx, parseCommand(`!playnext ${ytPl}`, "!")!);
    expect(pnReply).toContain("Playlist URLs cannot be inserted with playnext");

    // YouTube single video URL with &list= stays a single-video !play
    const ytWatchWithList = "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123456";
    expect(await (BotInstance.prototype as any).cmdPlay.call(ctx, parseCommand(`!play ${ytWatchWithList}`, "!")!)).toBe(
      "Now playing: Video - Ch",
    );
    expect(resolvePlayQuery).toHaveBeenCalledTimes(1);
    expect(playSingleSong).toHaveBeenCalledTimes(1);
  });
});

describe("BotInstance Low / Edge Case fixes (#27, #28, #34)", () => {
  it("#27: _startJellyfinReportPoller stops ticking when lifecycleGeneration advances", () => {
    vi.useFakeTimers();
    try {
      const reporter = { onTick: vi.fn(), onStop: vi.fn(), onTrackStart: vi.fn() };
      const ctx: any = {
        connected: true,
        lifecycleGeneration: 1,
        jellyfinReporter: reporter,
        queue: { current: () => ({ id: "jf1", platform: "jellyfin" }) },
        player: { getState: () => "playing", getElapsed: () => 42 },
      };
      (BotInstance.prototype as any)._startJellyfinReportPoller.call(ctx);

      vi.advanceTimersByTime(10_000);
      expect(reporter.onTick).toHaveBeenCalledTimes(1);

      // Simulate disconnect + reconnect advancing lifecycleGeneration while connected becomes true again
      ctx.lifecycleGeneration = 2;
      vi.advanceTimersByTime(30_000);
      expect(reporter.onTick).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("#28: !load rejects when bot is disconnected and surfaces resolveAndPlay failures", async () => {
    const offlineCtx: any = {
      connected: false,
      requesterNameFromMessage: () => undefined,
    };
    await expect(
      BotInstance.prototype.executeCommand.call(offlineCtx, parseCommand("!load night", "!")!),
    ).rejects.toThrow("Bot is not connected to TeamSpeak.");

    // loadSavedQueue returns failure string when first track cannot start
    const db = createDatabase(":memory:");
    db.saveQueue(SHARED_QUEUE_OWNER, "night", [
      { id: "s1", name: "Broken Track", artist: "Art", album: "", duration: 100, coverUrl: "", platform: "youtube" },
    ]);
    const queue = new PlayQueue();
    const ctx: any = {
      config: { savedQueuesEnabled: true, commandPrefix: "!" },
      database: db,
      queue,
      player: {
        stop: vi.fn(),
        resetFailures: vi.fn(),
        getState: () => "idle",
      },
      withRequester,
      sweepLocalAudio: vi.fn(),
      resolveAndPlay: vi.fn(async (_song: any, onFailure?: (f: any) => void) => {
        onFailure?.({ message: "Video unavailable" });
        return false;
      }),
      emit: vi.fn(),
      savedQueuesGuard,
      loadSavedQueueUnlocked: (BotInstance.prototype as any).loadSavedQueueUnlocked,
    };

    const reply = await cmdLoadQueue.call(ctx, parseCommand("!load night", "!")!);
    expect(reply).toContain("failed to start playback");
    expect(reply).toContain("Broken Track");
    expect(reply).toContain("Video unavailable");
    db.close();
  });

  it("#34: updateIdleTimeout reschedules an active idleTimer shorter, immediately when overdue, or longer", () => {
    vi.useFakeTimers();
    try {
      const disconnect = vi.fn();
      const ctx: any = {
        connected: true,
        lifecycleGeneration: 1,
        config: { idleTimeoutMinutes: 30 },
        idleTimer: null,
        idleTimerStartedAt: null,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
        disconnect,
        _scheduleIdleCheck: (BotInstance.prototype as any)._scheduleIdleCheck,
        _cancelIdleTimer: (BotInstance.prototype as any)._cancelIdleTimer,
        updateIdleTimeout: BotInstance.prototype.updateIdleTimeout,
      };

      // Start 30-minute countdown
      ctx._scheduleIdleCheck();
      // Advance 2 minutes, then shorten timeout to 5 minutes -> should fire in 3 more minutes
      vi.advanceTimersByTime(2 * 60_000);
      ctx.updateIdleTimeout(5);
      vi.advanceTimersByTime(2 * 60_000 + 59_000);
      expect(disconnect).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1_000);
      expect(disconnect).toHaveBeenCalledTimes(1);

      // Reset and test shortening past already-elapsed time -> immediate disconnect
      disconnect.mockClear();
      ctx.config.idleTimeoutMinutes = 30;
      ctx._scheduleIdleCheck();
      vi.advanceTimersByTime(10 * 60_000);
      ctx.updateIdleTimeout(5);
      expect(disconnect).toHaveBeenCalledTimes(1);
      expect(ctx.idleTimer).toBeNull();

      // Reset and test extending an active countdown
      disconnect.mockClear();
      ctx.config.idleTimeoutMinutes = 5;
      ctx._scheduleIdleCheck();
      vi.advanceTimersByTime(4 * 60_000);
      ctx.updateIdleTimeout(10);
      vi.advanceTimersByTime(5 * 60_000); // 9 min total < 10 min
      expect(disconnect).not.toHaveBeenCalled();
      vi.advanceTimersByTime(60_000); // 10 min total
      expect(disconnect).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression (#17/#10): isPlayerIdle returns true after a track plays and finishes naturally so subsequent !add plays", async () => {
    const queue = new PlayQueue();
    let playerState: "idle" | "playing" | "paused" = "idle";
    let releaseFirstLookup!: () => void;
    const firstLookupDone = new Promise<void>((r) => {
      releaseFirstLookup = r;
    });
    const playedUrls: string[] = [];

    const ctx: any = {
      id: "bot-idle-reg",
      connected: true,
      lifecycleGeneration: 1,
      subsonicSession: 0,
      pendingPlaybackResolves: 0,
      playGate: Promise.resolve(),
      config: { commandPrefix: "!", playUrlRetries: 0, enabledProviders: ["youtube"], localAudioEnabled: true },
      queue,
      player: {
        getState: () => playerState,
        isStopping: () => false,
        play: vi.fn((url: string) => {
          playedUrls.push(url);
          playerState = "playing";
        }),
        stop: vi.fn(() => {
          playerState = "idle";
        }),
        resetFailures: vi.fn(),
        getPlaybackSessionId: () => 1,
      },
      voteSkipUsers: new Set(),
      database: { addPlayHistory: vi.fn() },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      emit: vi.fn(),
      syncProfileToSong: vi.fn(async () => {}),
      isLocalAudioEnabled: () => true,
      requesterNameFromMessage: () => undefined,
      withRequester,
      runExclusive: BotInstance.prototype.runExclusive,
      isPlayerIdle: BotInstance.prototype.isPlayerIdle,
      isPurePlaylistUrl: (BotInstance.prototype as any).isPurePlaylistUrl,
      resolveAndPlay: BotInstance.prototype.resolveAndPlay,
      playResolvedStream: (BotInstance.prototype as any).playResolvedStream,
      getProviderFor: () => ({
        platform: "youtube",
        getSongUrl: vi.fn(async (id: string) => {
          if (id === "t1") await firstLookupDone;
          return { url: `https://cdn.example/${id}.webm` };
        }),
      }),
      resolvePlayQuery: vi.fn(async (cmd: any) => ({
        song: {
          id: cmd.args,
          name: cmd.args,
          artist: "Art",
          album: "",
          duration: 60,
          coverUrl: "",
          platform: "youtube",
        },
      })),
      cmdAdd: (BotInstance.prototype as any).cmdAdd,
    };

    // Start track 1: while resolving, isPlayerIdle() must be false
    const song1 = { id: "t1", name: "t1", artist: "Art", album: "", duration: 60, coverUrl: "", platform: "youtube" as const };
    queue.add(song1);
    queue.playAt(0);
    const p1 = ctx.resolveAndPlay(song1);
    expect(ctx.isPlayerIdle()).toBe(false);

    releaseFirstLookup();
    expect(await p1).toBe(true);
    expect(playerState).toBe("playing");
    expect(ctx.isPlayerIdle()).toBe(false);
    // PlaybackRequest remains set (used by onTrackEnd / playNext), then track finishes naturally
    expect(ctx.playbackRequest).toBeDefined();
    playerState = "idle";

    // Regression check: even with playbackRequest still set from track 1, bot is idle now
    expect(ctx.isPlayerIdle()).toBe(true);

    // Subsequent !add must immediately start playing track 2
    const reply = await BotInstance.prototype.executeCommand.call(ctx, parseCommand("!add t2", "!")!);
    expect(reply).toContain("Now playing: t2");
    expect(playedUrls).toEqual(["https://cdn.example/t1.webm", "https://cdn.example/t2.webm"]);
  });

  it("regression (#8): resolveAndPlay does not write Jellyfin authenticated stream URL onto queued song.url", async () => {
    const queue = new PlayQueue();
    const song: any = {
      id: "jf-track-1",
      name: "Secret Track",
      artist: "Artist",
      album: "Album",
      duration: 180,
      coverUrl: "/api/music/jellyfin/cover?itemId=jf-track-1&tag=t1",
      platform: "jellyfin",
    };
    queue.add(song);
    queue.playAt(0);

    const playSpy = vi.fn();
    const ctx: any = {
      id: "bot-jf-secret",
      connected: true,
      lifecycleGeneration: 1,
      subsonicSession: 0,
      pendingPlaybackResolves: 0,
      config: { playUrlRetries: 0, enabledProviders: ["jellyfin"], localAudioEnabled: true },
      queue,
      player: {
        getState: () => "playing",
        play: playSpy,
        resetFailures: vi.fn(),
      },
      voteSkipUsers: new Set(),
      database: { addPlayHistory: vi.fn() },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      emit: vi.fn(),
      syncProfileToSong: vi.fn(async () => {}),
      isLocalAudioEnabled: () => true,
      playResolvedStream: (BotInstance.prototype as any).playResolvedStream,
      getProviderFor: () => ({
        platform: "jellyfin",
        getSongUrl: vi.fn(async () => ({
          url: "https://jf.internal/Audio/jf-track-1/stream?static=true&api_key=SUPER_SECRET_KEY",
        })),
      }),
    };

    const started = await BotInstance.prototype.resolveAndPlay.call(ctx, song);
    expect(started).toBe(true);
    expect(playSpy).toHaveBeenCalledWith(
      "https://jf.internal/Audio/jf-track-1/stream?static=true&api_key=SUPER_SECRET_KEY",
      0,
      180,
    );
    // Must stay server-side in currentStream, NEVER written onto queued song.url
    expect(song.url).toBeUndefined();
    expect(ctx.currentStream?.url).toContain("api_key=SUPER_SECRET_KEY");
  });

  it("regression (#7): cmdRemove stops without keepAlive when disconnected or advancing and handles mid-resolution removal", async () => {
    const queue = new PlayQueue();
    queue.add({ id: "a", name: "Track A", artist: "Art", album: "", duration: 100, coverUrl: "", platform: "youtube" });
    queue.add({ id: "b", name: "Track B", artist: "Art", album: "", duration: 100, coverUrl: "", platform: "youtube" });
    queue.play();

    const stopSpy = vi.fn();
    const playNextSpy = vi.fn(async () => false);
    const ctx: any = {
      connected: false,
      isAdvancing: false,
      pendingPlaybackResolves: 0,
      config: { commandPrefix: "!" },
      queue,
      player: {
        getState: () => "playing",
        stop: stopSpy,
      },
      profileManager: { onSongChange: vi.fn(async () => {}) },
      sweepLocalAudio: vi.fn(),
      playNext: playNextSpy,
      emit: vi.fn(),
    };

    const reply = await (BotInstance.prototype as any).cmdRemove.call(ctx, parseCommand("!remove 1", "!")!);
    expect(reply).toBe("Removed: Track A");
    expect(stopSpy).toHaveBeenCalledWith(false);
    expect(playNextSpy).not.toHaveBeenCalled();
    expect(queue.getCurrentIndex()).toBe(-1);
  });
});

describe("SoundCloud DRM fallback to YouTube", () => {
  it("resolves DRM-protected SoundCloud track via YouTube, repairs Unknown flat-playlist metadata via oEmbed, and tracks resolvedSource", async () => {
    const queue = new PlayQueue();
    const song: QueuedSong = {
      id: "https://soundcloud.com/theweeknd/blinding-lights",
      name: "Unknown",
      artist: "SoundCloud",
      album: "SoundCloud",
      duration: 0,
      coverUrl: "",
      platform: "soundcloud",
    };
    queue.add(song);
    queue.playAt(0);

    const scGetSongUrl = vi.fn(async () => {
      throw new SongUrlUnavailable({
        platform: "soundcloud",
        songId: song.id,
        code: "drm_protected",
        message: "This track is DRM-protected.",
      });
    });
    const scResolveMeta = vi.fn(async () => ({
      title: "Blinding Lights",
      artist: "The Weeknd",
      coverUrl: "https://i1.sndcdn.com/blinding.jpg",
    }));
    const ytSearch = vi.fn(async () => ({
      songs: [
        {
          id: "liveVid",
          name: "Blinding Lights (Live)",
          artist: "The Weeknd",
          album: "YouTube",
          duration: 240,
          coverUrl: "",
          platform: "youtube" as const,
        },
        {
          id: "studioVid",
          name: "Blinding Lights",
          artist: "The Weeknd - Topic",
          album: "YouTube",
          duration: 201,
          coverUrl: "https://i.ytimg.com/studio.jpg",
          platform: "youtube" as const,
        },
      ],
      playlists: [],
      albums: [],
    }));
    const ytGetSongUrl = vi.fn(async (id: string) => ({ url: `https://yt.test/${id}.m4a` }));

    const playSpy = vi.fn();
    const scProvider: any = {
      platform: "soundcloud",
      getSongUrl: scGetSongUrl,
      resolvePublicMetadata: scResolveMeta,
    };
    const ytProvider: any = {
      platform: "youtube",
      search: ytSearch,
      getSongUrl: ytGetSongUrl,
    };

    const ctx: any = {
      id: "bot-drm",
      connected: true,
      lifecycleGeneration: 1,
      subsonicSession: 0,
      pendingPlaybackResolves: 0,
      config: { playUrlRetries: 3, enabledProviders: ["youtube", "soundcloud"], localAudioEnabled: true },
      queue,
      player: { getState: () => "playing", play: playSpy, resetFailures: vi.fn() },
      voteSkipUsers: new Set(),
      database: { addPlayHistory: vi.fn() },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      emit: vi.fn(),
      syncProfileToSong: vi.fn(async () => {}),
      isLocalAudioEnabled: () => true,
      soundcloudProvider: scProvider,
      youtubeProvider: ytProvider,
      playResolvedStream: (BotInstance.prototype as any).playResolvedStream,
      resolveStreamWithProvider: (BotInstance.prototype as any).resolveStreamWithProvider,
      resolveSoundCloudDrmFallback: (BotInstance.prototype as any).resolveSoundCloudDrmFallback,
      isPlaceholderTitle: (BotInstance.prototype as any).isPlaceholderTitle,
      isPlaceholderArtist: (BotInstance.prototype as any).isPlaceholderArtist,
      getProviderFor: (p: string) => (p === "soundcloud" ? scProvider : ytProvider),
    };

    const onFailure = vi.fn();
    const ok = await BotInstance.prototype.resolveAndPlay.call(ctx, song, onFailure);
    expect(ok).toBe(true);
    expect(onFailure).not.toHaveBeenCalled();
    // Deterministic drm_protected failure stopped after 1 attempt (0 retries!)
    expect(scGetSongUrl).toHaveBeenCalledTimes(1);
    expect(scResolveMeta).toHaveBeenCalledWith(song.id);
    expect(ytSearch).toHaveBeenCalledWith("The Weeknd - Blinding Lights", 5);
    expect(ytGetSongUrl).toHaveBeenCalledWith("studioVid", undefined);
    expect(playSpy).toHaveBeenCalledWith("https://yt.test/studioVid.m4a", 0, 201);
    expect(song.name).toBe("Blinding Lights");
    expect(song.artist).toBe("The Weeknd");
    expect(song.coverUrl).toBe("https://i1.sndcdn.com/blinding.jpg");
    expect(song.duration).toBe(201);
    expect(ctx.currentStream?.resolvedSource).toEqual({ platform: "youtube", id: "studioVid" });
  });

  it("falls back to URL slug via resolveSoundCloudPublicMetadata when oEmbed returns 404, and fails cleanly with drm_protected if YouTube is disabled or finds no match", async () => {
    const queue = new PlayQueue();
    const song: QueuedSong = {
      id: "https://soundcloud.com/kanyewest/heartless",
      name: "Unknown",
      artist: "SoundCloud",
      album: "SoundCloud",
      duration: 0,
      coverUrl: "",
      platform: "soundcloud",
    };
    queue.add(song);
    queue.playAt(0);

    const drmErr = new SongUrlUnavailable({
      platform: "soundcloud",
      songId: song.id,
      code: "drm_protected",
      message: "This track is DRM-protected.",
    });
    const fetchWithProxy = vi.fn(async () => new Response("Not Found", { status: 404 }));
    const scProvider: any = { platform: "soundcloud", getSongUrl: vi.fn(async () => { throw drmErr; }) };
    const ytProvider: any = {
      platform: "youtube",
      search: vi.fn(async () => ({ songs: [], playlists: [], albums: [] })),
      getSongUrl: vi.fn(),
    };

    const ctx: any = {
      id: "bot-drm-slug",
      connected: true,
      lifecycleGeneration: 1,
      subsonicSession: 0,
      pendingPlaybackResolves: 0,
      config: { playUrlRetries: 3, enabledProviders: ["youtube", "soundcloud"], localAudioEnabled: true },
      queue,
      player: { getState: () => "idle", play: vi.fn(), resetFailures: vi.fn() },
      voteSkipUsers: new Set(),
      database: { addPlayHistory: vi.fn() },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      emit: vi.fn(),
      syncProfileToSong: vi.fn(async () => {}),
      isLocalAudioEnabled: () => true,
      proxyRuntime: { fetchWithProxy, isEnabled: () => true, getFfmpegHttpProxyUrl: async () => null },
      soundcloudProvider: scProvider,
      youtubeProvider: ytProvider,
      playResolvedStream: (BotInstance.prototype as any).playResolvedStream,
      resolveStreamWithProvider: (BotInstance.prototype as any).resolveStreamWithProvider,
      resolveSoundCloudDrmFallback: (BotInstance.prototype as any).resolveSoundCloudDrmFallback,
      isPlaceholderTitle: (BotInstance.prototype as any).isPlaceholderTitle,
      isPlaceholderArtist: (BotInstance.prototype as any).isPlaceholderArtist,
      getProviderFor: (p: string) => (p === "soundcloud" ? scProvider : ytProvider),
    };

    // Case 1: oEmbed 404 -> falls back to URL slug "kanyewest - heartless", no YouTube match -> drm_protected
    const onFailure = vi.fn();
    expect(await BotInstance.prototype.resolveAndPlay.call(ctx, song, onFailure)).toBe(false);
    expect(fetchWithProxy).toHaveBeenCalledTimes(1);
    expect(ytProvider.search).toHaveBeenCalledWith("kanyewest - heartless", 5);
    expect(scProvider.getSongUrl).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({ code: "drm_protected" }));

    // Case 2: YouTube disabled -> skips YouTube search completely and reports drm_protected
    ctx.config.enabledProviders = ["soundcloud"];
    ytProvider.search.mockClear();
    scProvider.getSongUrl.mockClear();
    onFailure.mockClear();
    expect(await BotInstance.prototype.resolveAndPlay.call(ctx, song, onFailure)).toBe(false);
    expect(ytProvider.search).not.toHaveBeenCalled();
    expect(scProvider.getSongUrl).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({ code: "drm_protected" }));
  });
});

describe("Spotify bridge in BotInstance (lazy playlists, fallback, resume, playnext)", () => {
  function makeSpotifyCtx(opts: { enabledProviders?: string[] } = {}) {
    const queue = new PlayQueue();
    const ytSearch = vi.fn(async (q: string) => ({
      songs: [
        {
          id: `yt_${q.replace(/\W+/g, "_")}`,
          name: q.includes(" - ") ? q.split(" - ")[1] : q,
          artist: q.includes(" - ") ? `${q.split(" - ")[0]} - Topic` : "Artist - Topic",
          album: "YouTube",
          duration: 200,
          coverUrl: "https://i.ytimg.com/thumb.jpg",
          platform: "youtube" as const,
        },
      ],
      playlists: [],
      albums: [],
    }));
    const ytGetSongUrl = vi.fn(async (id: string) => ({ url: `https://yt.test/${id}.m4a` }));
    const scSearch = vi.fn(async (q: string) => ({
      songs: [
        {
          id: `https://soundcloud.com/test/${q.toLowerCase().replace(/\W+/g, "-")}`,
          name: q.includes(" - ") ? q.split(" - ")[1] : q,
          artist: q.includes(" - ") ? q.split(" - ")[0] : "Artist",
          album: "SoundCloud",
          duration: 200,
          coverUrl: "",
          platform: "soundcloud" as const,
        },
      ],
      playlists: [],
      albums: [],
    }));
    const scGetSongUrl = vi.fn(async (id: string) => ({ url: `https://sc.test/stream.m3u8?id=${encodeURIComponent(id)}` }));
    const spotifyBridge = {
      resolve: vi.fn(),
      getCachedMatch: vi.fn(() => null),
      setCachedMatch: vi.fn(),
      deleteCachedMatch: vi.fn(),
    } as unknown as SpotifyBridge & { resolve: ReturnType<typeof vi.fn> };

    let state: "idle" | "playing" = "idle";
    let elapsed = 0;
    const playSpy = vi.fn(() => { state = "playing"; });
    const ctx: any = {
      id: "bot-sp",
      connected: true,
      lifecycleGeneration: 1,
      subsonicSession: 0,
      pendingPlaybackResolves: 0,
      config: {
        commandPrefix: "!",
        playUrlRetries: 0,
        playKeepsQueue: false,
        enabledProviders: opts.enabledProviders ?? ["youtube", "soundcloud"],
        localAudioEnabled: true,
      },
      queue,
      player: {
        getState: () => state,
        isStopping: () => false,
        getElapsed: () => elapsed,
        getPlaybackSessionId: () => 1,
        play: playSpy,
        stop: vi.fn(() => { state = "idle"; }),
        resetFailures: vi.fn(),
      },
      voteSkipUsers: new Set(),
      database: { addPlayHistory: vi.fn() },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      emit: vi.fn(),
      syncProfileToSong: vi.fn(async () => {}),
      sweepLocalAudio: vi.fn(),
      isLocalAudioEnabled: () => true,
      withRequester: (s: any, req?: string) => (req ? { ...s, requestedBy: req } : { ...s }),
      isSameSong: (a: any, b: any) => Boolean(a && b && a.id === b.id && a.platform === b.platform),
      isPurePlaylistUrl: (BotInstance.prototype as any).isPurePlaylistUrl,
      getSpotifyBridge: () => spotifyBridge,
      getSpotifyPlaybackPlatform: (BotInstance.prototype as any).getSpotifyPlaybackPlatform,
      resolveStreamWithProvider: (BotInstance.prototype as any).resolveStreamWithProvider,
      resolveBridgedSpotifyTrack: (BotInstance.prototype as any).resolveBridgedSpotifyTrack,
      playResolvedStream: (BotInstance.prototype as any).playResolvedStream,
      resolveAndPlay: BotInstance.prototype.resolveAndPlay,
      playSingleSong: BotInstance.prototype.playSingleSong,
      loadSpotifyCollection: (BotInstance.prototype as any).loadSpotifyCollection,
      resumeInterruptedStream: (BotInstance.prototype as any).resumeInterruptedStream,
      youtubeProvider: { platform: "youtube", search: ytSearch, getSongUrl: ytGetSongUrl },
      soundcloudProvider: { platform: "soundcloud", search: scSearch, getSongUrl: scGetSongUrl },
      getProviderFor: (p: string) => (p === "youtube" ? ctx.youtubeProvider : ctx.soundcloudProvider),
      setElapsed: (v: number) => { elapsed = v; state = "idle"; },
    };
    return { ctx, queue, spotifyBridge, ytSearch, ytGetSongUrl, scSearch, scGetSongUrl, playSpy };
  }

  it("plays a single Spotify track on YouTube and falls back to SoundCloud when YouTube is disabled", async () => {
    const { ctx, spotifyBridge, ytSearch, scSearch } = makeSpotifyCtx();
    spotifyBridge.resolve.mockResolvedValue({
      kind: "track",
      id: "0VjIjW4GlUZAMYd2vXMi3b",
      name: "Blinding Lights",
      coverUrl: "",
      tracks: [
        {
          id: "0VjIjW4GlUZAMYd2vXMi3b",
          uri: "spotify:track:0VjIjW4GlUZAMYd2vXMi3b",
          title: "Blinding Lights",
          artist: "The Weeknd",
          album: "After Hours",
          duration: 200,
          coverUrl: "",
        },
      ],
    });

    const reply = await (BotInstance.prototype as any).cmdPlay.call(
      ctx,
      parseCommand("!play https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b", "!")!,
    );
    expect(reply).toBe("Now playing: Blinding Lights - The Weeknd");
    expect(ytSearch).toHaveBeenCalledTimes(1);
    expect(scSearch).not.toHaveBeenCalled();

    // Now disable YouTube -> falls back cleanly to SoundCloud
    const scOnly = makeSpotifyCtx({ enabledProviders: ["soundcloud"] });
    scOnly.spotifyBridge.resolve.mockResolvedValue({
      kind: "track",
      id: "0VjIjW4GlUZAMYd2vXMi3c",
      name: "Track Two",
      coverUrl: "",
      tracks: [{ id: "0VjIjW4GlUZAMYd2vXMi3c", uri: "spotify:track:0VjIjW4GlUZAMYd2vXMi3c", title: "Track Two", artist: "Artist Two", album: "Spotify", duration: 190, coverUrl: "" }],
    });
    const scReply = await (BotInstance.prototype as any).cmdPlay.call(
      scOnly.ctx,
      parseCommand("!play https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3c", "!")!,
    );
    expect(scReply).toBe("Now playing: Track Two - Artist Two");
    expect(scOnly.ytSearch).not.toHaveBeenCalled();
    expect(scOnly.scSearch).toHaveBeenCalledTimes(1);
  });

  it("enqueues Spotify playlists lazily (zero upfront search for #2..#N), supports cmdNow/cmdPrev, and resumes via resolvedSource", async () => {
    const { ctx, queue, spotifyBridge, ytSearch, ytGetSongUrl } = makeSpotifyCtx();
    spotifyBridge.resolve.mockResolvedValue({
      kind: "playlist",
      id: "pl1234567890",
      name: "Roadtrip",
      coverUrl: "",
      tracks: [
        { id: "t1", uri: "spotify:track:t1", title: "First Song", artist: "Alpha", album: "Roadtrip", duration: 200, coverUrl: "" },
        { id: "t2", uri: "spotify:track:t2", title: "Second Song", artist: "Beta", album: "Roadtrip", duration: 210, coverUrl: "" },
        { id: "t3", uri: "spotify:track:t3", title: "Third Song", artist: "Gamma", album: "Roadtrip", duration: 220, coverUrl: "" },
      ],
    });

    const reply = await (BotInstance.prototype as any).cmdPlay.call(
      ctx,
      parseCommand("!play https://open.spotify.com/playlist/pl1234567890", "!")!,
    );
    expect(reply).toBe("Loaded 3 Spotify tracks. Now playing: First Song - Alpha");
    expect(queue.size()).toBe(3);
    // ONLY track #1 was resolved via YouTube search!
    expect(ytSearch).toHaveBeenCalledTimes(1);
    expect(ytSearch).toHaveBeenCalledWith("Alpha - First Song", 5);
    expect(ctx.currentStream?.resolvedSource).toEqual({
      platform: "youtube",
      id: "yt_Alpha_First_Song",
    });

    // cmdNow displays bridged metadata cleanly
    expect((BotInstance.prototype as any).cmdNow.call(ctx)).toContain("First Song - Alpha");

    // Interrupted stream resume refreshes the resolved YouTube ID, NEVER spotify:track:t1
    ctx.setElapsed(45);
    ytGetSongUrl.mockClear();
    expect(await ctx.resumeInterruptedStream()).toBe(true);
    expect(ytGetSongUrl).toHaveBeenCalledExactlyOnceWith("yt_Alpha_First_Song", undefined, { refresh: true });

    // Unresolved spotify:track:* without resolvedSource must never be sent to provider.getSongUrl
    ctx.currentStream = undefined;
    queue.playAt(1);
    ctx.setElapsed(30);
    ytGetSongUrl.mockClear();
    expect(await ctx.resumeInterruptedStream()).toBe(false);
    expect(ytGetSongUrl).not.toHaveBeenCalled();

    // Advancing lazily resolves #2 only when played
    await ctx.resolveAndPlay(queue.current()!);
    expect(ytSearch).toHaveBeenCalledTimes(2);
    expect(ytSearch).toHaveBeenLastCalledWith("Beta - Second Song", 5);

    // cmdPrev moves back to #1 and resolves cleanly
    expect(await (BotInstance.prototype as any).cmdPrev.call(ctx)).toBe("Now playing: First Song - Alpha");
  });

  it("rejects Spotify playlist/album URLs in !playnext (direct and short link)", async () => {
    const { ctx, spotifyBridge } = makeSpotifyCtx();
    const directReply = await (BotInstance.prototype as any).cmdPlayNext.call(
      ctx,
      parseCommand("!playnext https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M", "!")!,
    );
    expect(directReply).toContain("Playlist/album URLs cannot be inserted with playnext");

    spotifyBridge.resolve.mockResolvedValueOnce({
      kind: "album",
      id: "alb123",
      name: "Some Album",
      coverUrl: "",
      tracks: [{ id: "t1", uri: "spotify:track:t1", title: "A", artist: "B", album: "Some Album", duration: 100, coverUrl: "" }],
    });
    const shortReply = await (BotInstance.prototype as any).cmdPlayNext.call(
      ctx,
      parseCommand("!playnext https://spotify.link/albumShort", "!")!,
    );
    expect(shortReply).toContain("Playlist/album URLs cannot be inserted with playnext");
  });
});

describe("BotInstance related lookahead autoplay", () => {
  function makeAutoplayCtx(overrides: Record<string, any> = {}) {
    const db = createDatabase(":memory:");
    db.saveBotInstance({
      id: "auto-bot",
      name: "Auto Bot",
      nickname: "AutoBot",
      serverAddress: "127.0.0.1",
      serverPort: 9987,
      defaultChannel: "",
      channelId: "",
      channelPassword: "",
      serverPassword: "",
      serverProtocol: "",
      ts6ApiKey: "",
      autoStart: false,
    });
    const queue = new PlayQueue();
    const ytGetRelated = vi.fn(async () => [
      { id: "yt-r1", name: "Related One", artist: "Artist A", album: "YT", duration: 200, coverUrl: "", platform: "youtube" as const },
      { id: "yt-r2", name: "Related Two", artist: "Artist B", album: "YT", duration: 210, coverUrl: "", platform: "youtube" as const },
      { id: "yt-r3", name: "Related Three", artist: "Artist C", album: "YT", duration: 220, coverUrl: "", platform: "youtube" as const },
    ]);
    const scGetRelated = vi.fn(async () => [
      { id: "https://soundcloud.com/art/sc-1", name: "SC One", artist: "SC Artist", album: "SoundCloud", duration: 190, coverUrl: "", platform: "soundcloud" as const },
      { id: "https://soundcloud.com/art/sc-2", name: "SC Two", artist: "SC Artist 2", album: "SoundCloud", duration: 195, coverUrl: "", platform: "soundcloud" as const },
    ]);
    const ctx: any = {
      id: "auto-bot",
      name: "Auto Bot",
      connected: true,
      autoPaused: false,
      lifecycleGeneration: 1,
      isAdvancing: false,
      database: db,
      config: {
        commandPrefix: "!",
        enabledProviders: ["youtube", "soundcloud"],
        savedQueuesEnabled: false,
      },
      roomSettings: {
        fairQueue: false,
        loudnessNormalization: false,
        autoplayQueueId: null,
        autoplayMode: "related",
      },
      queue,
      player: {
        getState: () => "playing",
        setLoudnessNormalization: vi.fn(),
        stop: vi.fn(),
        stopWithFade: vi.fn(),
        getVolume: () => 75,
        getElapsed: () => 10,
        getPlaybackSessionId: () => 1,
      },
      tsClient: {
        getClientId: () => 1,
        getChannelId: () => 10n,
        getClientsInChannel: vi.fn(async () => [
          { id: 1, type: 0, uid: "bot-uid" },
          { id: 2, type: 0, uid: "human-uid" },
        ]),
      },
      managedVoiceClients: new ManagedVoiceClientRegistry(),
      voiceServerScope: { host: "127.0.0.1", voicePort: 9987 },
      youtubeProvider: { platform: "youtube", getRelatedSongs: ytGetRelated },
      soundcloudProvider: { platform: "soundcloud", getRelatedSongs: scGetRelated },
      listening: { finish: vi.fn() },
      jellyfinReporter: { onStop: vi.fn() },
      sweepLocalAudio: vi.fn(),
      profileManager: { onSongChange: vi.fn(async () => {}) },
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      emit: vi.fn(),
      withRequester: (BotInstance.prototype as any).withRequester,
      applyQueuePolicy: (BotInstance.prototype as any).applyQueuePolicy,
      roomAutoplayQueueId: (BotInstance.prototype as any).roomAutoplayQueueId,
      effectiveAutoplayMode: (BotInstance.prototype as any).effectiveAutoplayMode,
      recordAutoplaySeen: (BotInstance.prototype as any).recordAutoplaySeen,
      buildAutoplayExclusionSets: (BotInstance.prototype as any).buildAutoplayExclusionSets,
      pickRelatedAutoplayCandidates: (BotInstance.prototype as any).pickRelatedAutoplayCandidates,
      hasHumanVoiceListeners: (BotInstance.prototype as any).hasHumanVoiceListeners,
      getCachedRelated: (BotInstance.prototype as any).getCachedRelated,
      setCachedRelated: (BotInstance.prototype as any).setCachedRelated,
      fetchRelatedCandidates: (BotInstance.prototype as any).fetchRelatedCandidates,
      scheduleRelatedAutoplayRefill: (BotInstance.prototype as any).scheduleRelatedAutoplayRefill,
      startRelatedAutoplay: (BotInstance.prototype as any).startRelatedAutoplay,
      updateRoomSettings: BotInstance.prototype.updateRoomSettings,
      setAutoplayMode: BotInstance.prototype.setAutoplayMode,
      relatedAutoplayCache: new Map(),
      autoplaySeenIds: new Set(),
      autoplaySeenFingerprints: new Set(),
      ...overrides,
    };
    return { ctx, db, queue, ytGetRelated, scGetRelated };
  }

  async function flushMicrotasks(rounds = 8) {
    for (let i = 0; i < rounds; i++) {
      await Promise.resolve();
    }
  }

  it("queues 2 lookahead tracks for YouTube, SoundCloud, and Spotify-bridged resolvedSource", async () => {
    const { ctx, db, queue, ytGetRelated, scGetRelated } = makeAutoplayCtx();
    try {
      // YouTube seed
      queue.add({ id: "yt-seed", name: "Seed", artist: "Art", album: "YT", duration: 200, coverUrl: "", platform: "youtube" });
      queue.play();
      ctx.scheduleRelatedAutoplayRefill();
      await flushMicrotasks();
      expect(ytGetRelated).toHaveBeenCalledTimes(1);
      expect(queue.list().slice(1).map((s) => s.id)).toEqual(["yt-r1", "yt-r2"]);
      expect(queue.list().slice(1).every((s) => s.isAutoplay === true && s.requestedBy === "Autoplay")).toBe(true);

      // Manual track inserts BEFORE trailing autoplay tracks
      queue.add({ id: "manual-next", name: "Manual", artist: "User", album: "YT", duration: 180, coverUrl: "", platform: "youtube" });
      expect(queue.list().map((s) => s.id)).toEqual(["yt-seed", "manual-next", "yt-r1", "yt-r2"]);

      // SoundCloud seed prefers SoundCloudProvider
      queue.clear();
      queue.add({
        id: "https://soundcloud.com/artist/seed",
        name: "SC Seed",
        artist: "SC Artist",
        album: "SoundCloud",
        duration: 210,
        coverUrl: "",
        platform: "soundcloud",
      });
      queue.play();
      ctx.scheduleRelatedAutoplayRefill();
      await flushMicrotasks();
      expect(scGetRelated).toHaveBeenCalledTimes(1);
      expect(queue.list().slice(1).map((s) => s.platform)).toEqual(["soundcloud", "soundcloud"]);

      // Spotify-bridged track uses resolvedSource (YouTube) as seed
      queue.clear();
      ytGetRelated.mockClear();
      const bridged: QueuedSong = {
        id: "spotify:track:abc",
        name: "Bridged Track",
        artist: "Pop Star",
        album: "Album",
        duration: 205,
        coverUrl: "",
        platform: "stream",
      };
      queue.add(bridged);
      queue.play();
      ctx.currentStream = { song: bridged, url: "https://cdn/audio", resolvedSource: { platform: "youtube", id: "ytResolved99" } };
      ctx.scheduleRelatedAutoplayRefill();
      await flushMicrotasks();
      expect(ytGetRelated).toHaveBeenCalledTimes(1);
      expect((ytGetRelated.mock.calls as unknown as [{ id: string; platform: string }][])[0][0]).toMatchObject({
        platform: "youtube",
        id: "ytResolved99",
      });
    } finally {
      db.close();
    }
  });

  it("removes a suggested track without re-suggesting it, refills from cache, and cancels cleanly on off/stop", async () => {
    const { ctx, db, queue, ytGetRelated } = makeAutoplayCtx();
    try {
      queue.add({ id: "yt-seed", name: "Seed", artist: "Art", album: "YT", duration: 200, coverUrl: "", platform: "youtube" });
      queue.play();
      ctx.scheduleRelatedAutoplayRefill();
      await flushMicrotasks();
      expect(queue.list().map((s) => s.id)).toEqual(["yt-seed", "yt-r1", "yt-r2"]);

      // Remove position 2 (yt-r1) -> records yt-r1 as seen and refills yt-r3 from cache (no extra yt-dlp call)
      const rmReply = await (BotInstance.prototype as any).cmdRemove.call(ctx, parseCommand("!remove 2", "!")!);
      expect(rmReply).toBe("Removed: Related One");
      await flushMicrotasks();
      expect(ytGetRelated).toHaveBeenCalledTimes(1);
      expect(queue.list().map((s) => s.id)).toEqual(["yt-seed", "yt-r2", "yt-r3"]);

      // !autoplay off clears pending autoplay tracks and persists
      const offReply = (BotInstance.prototype as any).cmdAutoplay.call(ctx, parseCommand("!autoplay off", "!")!);
      expect(offReply).toBe("Autoplay disabled.");
      expect(queue.list().map((s) => s.id)).toEqual(["yt-seed"]);

      // !autoplay on re-enables related autoplay
      const onReply = (BotInstance.prototype as any).cmdAutoplay.call(ctx, parseCommand("!autoplay on", "!")!);
      expect(onReply).toContain("related tracks");
      await flushMicrotasks();
      expect(queue.pendingAutoplayCount()).toBeGreaterThan(0);

      // cmdStop cancels an in-flight lookahead fetch so tracks are never appended after stop
      const pendingLookup = deferred<any[]>();
      ytGetRelated.mockReturnValueOnce(pendingLookup.promise);
      queue.clear();
      ctx.relatedAutoplayCache.clear();
      queue.add({ id: "yt-slow", name: "Slow", artist: "Art", album: "YT", duration: 200, coverUrl: "", platform: "youtube" });
      queue.play();
      ctx.scheduleRelatedAutoplayRefill();
      (BotInstance.prototype as any).cmdStop.call(ctx);
      pendingLookup.resolve([
        { id: "yt-ghost", name: "Ghost", artist: "Art", album: "YT", duration: 200, coverUrl: "", platform: "youtube" },
      ]);
      await flushMicrotasks();
      expect(queue.size()).toBe(0);
    } finally {
      db.close();
    }
  });

  it("prevents in-flight lookahead refill from cancelling playNext()->startRelatedAutoplay() and stops transition silence on real cancel", async () => {
    const lookaheadLookup = deferred<any[]>();
    const playNextLookup = deferred<any[]>();
    let playerState: "idle" | "playing" = "playing";
    const stopSpy = vi.fn((keepAlive?: boolean) => {
      if (!keepAlive) playerState = "idle";
      else playerState = "idle";
    });
    const resolveAndPlay = vi.fn(async () => {
      playerState = "playing";
      return true;
    });
    const { ctx, db, queue, ytGetRelated } = makeAutoplayCtx({
      playNext: BotInstance.prototype.playNext,
      resolveAndPlay,
      voteSkipUsers: new Set(),
      player: {
        getState: () => playerState,
        setLoudnessNormalization: vi.fn(),
        stop: stopSpy,
        stopWithFade: vi.fn(),
        getVolume: () => 75,
        getElapsed: () => 10,
        getPlaybackSessionId: () => 1,
      },
    });
    try {
      queue.add({ id: "yt-seed", name: "Seed", artist: "Art", album: "YT", duration: 200, coverUrl: "", platform: "youtube" });
      queue.play();

      ytGetRelated
        .mockReturnValueOnce(lookaheadLookup.promise)
        .mockReturnValueOnce(playNextLookup.promise);

      // Start background lookahead and let it enter ytGetRelated() before skipping.
      ctx.scheduleRelatedAutoplayRefill();
      await flushMicrotasks();
      expect(ytGetRelated).toHaveBeenCalledTimes(1);

      const nextPromise = ctx.playNext();
      await flushMicrotasks();
      expect(stopSpy).toHaveBeenCalledWith(true);
      expect(ytGetRelated).toHaveBeenCalledTimes(2);

      // Resolving the stale lookahead must NOT append to queue or cancel startRelatedAutoplay().
      lookaheadLookup.resolve([
        { id: "yt-stale", name: "Stale", artist: "Art", album: "YT", duration: 200, coverUrl: "", platform: "youtube" },
      ]);
      await flushMicrotasks();
      expect(queue.list().map((s) => s.id)).toEqual(["yt-seed"]);

      playNextLookup.resolve([
        { id: "yt-fresh", name: "Fresh", artist: "Art", album: "YT", duration: 200, coverUrl: "", platform: "youtube" },
        { id: "yt-fresh-2", name: "Fresh 2", artist: "Art", album: "YT", duration: 210, coverUrl: "", platform: "youtube" },
      ]);
      expect(await nextPromise).toBe(true);
      expect(queue.current()?.id).toBe("yt-fresh");
      expect(resolveAndPlay).toHaveBeenCalledTimes(1);

      // Legitimate cancellation (autoplay turned off mid-lookup, same playbackRequest) stops transition silence.
      ctx.relatedAutoplayCache.clear();
      queue.clear();
      queue.add({ id: "yt-seed-2", name: "Seed 2", artist: "Art", album: "YT", duration: 200, coverUrl: "", platform: "youtube" });
      queue.play();
      playerState = "playing";
      stopSpy.mockClear();
      const cancelLookup = deferred<any[]>();
      ytGetRelated.mockReturnValueOnce(cancelLookup.promise);

      const cancelPromise = ctx.playNext();
      await flushMicrotasks();
      expect(stopSpy).toHaveBeenCalledWith(true);
      ctx.roomSettings.autoplayMode = "off";
      cancelLookup.resolve([
        { id: "yt-never", name: "Never", artist: "Art", album: "YT", duration: 200, coverUrl: "", platform: "youtube" },
      ]);
      expect(await cancelPromise).toBe(false);
      expect(stopSpy).toHaveBeenLastCalledWith();

      // Cancellation after a newer playbackRequest started must NOT call player.stop() on the new playback.
      ctx.roomSettings.autoplayMode = "related";
      ctx.relatedAutoplayCache.clear();
      playerState = "playing";
      stopSpy.mockClear();
      const supersededLookup = deferred<any[]>();
      ytGetRelated.mockReturnValueOnce(supersededLookup.promise);

      const supersededPromise = ctx.playNext();
      await flushMicrotasks();
      expect(stopSpy).toHaveBeenCalledWith(true);
      ctx.playbackRequest = Symbol("new-play");
      ctx.roomSettings.autoplayMode = "off";
      supersededLookup.resolve([
        { id: "yt-superseded", name: "Superseded", artist: "Art", album: "YT", duration: 200, coverUrl: "", platform: "youtube" },
      ]);
      expect(await supersededPromise).toBe(false);
      expect(stopSpy).toHaveBeenCalledTimes(1);
    } finally {
      db.close();
    }
  });
});
