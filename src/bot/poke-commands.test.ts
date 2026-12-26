import { describe, it, expect, vi } from "vitest";
import {
  BotInstance,
  COMMAND_DENIED_MESSAGE,
  POKE_DENIED_MESSAGE,
  POKE_USAGE_HINT,
  POKE_TRUNCATION_NOTE,
} from "./instance.js";
import { PlayQueue } from "../audio/queue.js";
import { getDefaultConfig, type BotConfig } from "../data/config.js";
import { SongUrlUnavailable, type MusicProvider, type Song } from "../music/provider.js";
import type { TS3PokeEvent } from "../ts-protocol/client.js";

const CJK_RE = /[\u4e00-\u9fff]/;

function makeSong(overrides: Partial<Song> = {}): Song {
  return {
    id: "dQw4w9WgXcQ",
    name: "Never Gonna Give You Up",
    artist: "Rick Astley",
    album: "YouTube",
    duration: 213,
    coverUrl: "",
    platform: "youtube",
    ...overrides,
  };
}

function makePokeBot(opts: {
  config?: Partial<BotConfig>;
  allowedGroups?: number[];
  allowedUsers?: string[];
  serverGroups?: string[];
  youtube?: Partial<MusicProvider>;
} = {}) {
  const config: BotConfig = {
    ...getDefaultConfig(),
    ...(opts.config ?? {}),
  };
  const queue = new PlayQueue();
  let playerState: "idle" | "playing" | "paused" = "idle";
  let volume = 75;
  const player = {
    getState: vi.fn(() => playerState),
    getVolume: vi.fn(() => volume),
    setVolume: vi.fn((v: number) => { volume = v; }),
    getElapsed: vi.fn(() => 10),
    getPlaybackSessionId: vi.fn(() => 1),
    play: vi.fn(() => { playerState = "playing"; }),
    pause: vi.fn(() => { if (playerState === "playing") playerState = "paused"; }),
    resume: vi.fn(() => { if (playerState === "paused") playerState = "playing"; }),
    stop: vi.fn(() => { playerState = "idle"; }),
    stopWithFade: vi.fn(() => { playerState = "idle"; }),
    resetFailures: vi.fn(),
  };

  const youtubeProvider = {
    platform: "youtube",
    search: vi.fn(async (q: string) => ({
      songs: [makeSong({ id: "vid1", name: `Result for ${q}`, artist: "YT Artist" })],
      playlists: [],
      albums: [],
    })),
    getSongDetail: vi.fn(async (id: string) => makeSong({ id, name: `Video ${id}` })),
    getSongUrl: vi.fn(async () => ({ url: "https://cdn.example/audio.webm" })),
    getPlaylistSongs: vi.fn(async () => []),
    getAlbumSongs: vi.fn(async () => []),
    getLyrics: vi.fn(async () => []),
    ...opts.youtube,
  } as unknown as MusicProvider;

  const sentMessages: Array<{ text: string; targetMode?: number; targetId?: number }> = [];
  const tsClient = {
    sendTextMessage: vi.fn(async (text: string, targetMode?: number, targetId?: number) => {
      sentMessages.push({ text, targetMode, targetId });
    }),
    getClientsInChannel: vi.fn(async () => [{ id: 1 }]),
    getClientServerGroups: vi.fn(async () => opts.serverGroups ?? []),
    joinChannel: vi.fn(async () => {}),
    getClientId: () => 1,
    getChannelId: () => 5n,
  };

  const bot = Object.assign(Object.create(BotInstance.prototype), {
    id: "bot-poke-test",
    name: "MusicBot",
    connected: true,
    lifecycleGeneration: 0,
    config,
    queue,
    player,
    tsClient,
    youtubeProvider,
    allowedGroups: opts.allowedGroups ?? [],
    allowedUsers: opts.allowedUsers ?? [],
    voteSkipUsers: new Set<string>(),
    lastSearchResults: [] as Song[],
    isAdvancing: false,
    autoPaused: false,
    streamRecovery: null,
    database: {
      addPlayHistory: vi.fn(),
      setPlayerSettings: vi.fn(),
      listSavedQueues: vi.fn(() => []),
      getSavedQueue: vi.fn(() => null),
      saveQueue: vi.fn(),
    },
    profileManager: {
      onSongChange: vi.fn(async () => {}),
    },
    logger: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    },
    emit: vi.fn(),
  });

  const invokePoke = async (
    message: string,
    overrides: Partial<TS3PokeEvent> = {},
  ) => {
    const ev: TS3PokeEvent = {
      invokerName: "Alice",
      invokerId: "10",
      invokerUid: "uid-alice=",
      message,
      ...overrides,
    };
    await (bot as unknown as { handlePoke(e: TS3PokeEvent): Promise<void> }).handlePoke(ev);
    return ev;
  };

  return { bot, invokePoke, sentMessages, tsClient, player, queue, youtubeProvider };
}

describe("BotInstance poke command handling (US3)", () => {
  it("fails closed when allowedGroups, adminGroups, and allowedUsers are all empty", async () => {
    const { invokePoke, sentMessages, tsClient, youtubeProvider } = makePokeBot({
      allowedGroups: [],
      allowedUsers: [],
      config: { adminGroups: [] },
      serverGroups: ["6"],
    });

    await invokePoke("play Bohemian Rhapsody");

    expect(youtubeProvider.search).not.toHaveBeenCalled();
    expect(tsClient.getClientServerGroups).not.toHaveBeenCalled();
    expect(sentMessages).toEqual([
      {
        text: POKE_DENIED_MESSAGE,
        targetMode: 1,
        targetId: 10,
      },
    ]);
    expect(POKE_DENIED_MESSAGE).toBe(
      "Access denied. Poke commands require an allowed server group or user allow-list entry.",
    );
  });

  it("allows immediately on per-bot allowedUsers UID match without querying getClientServerGroups", async () => {
    const { invokePoke, sentMessages, tsClient } = makePokeBot({
      allowedUsers: ["uid-alice="],
      allowedGroups: [6],
    });

    const start = performance.now();
    await invokePoke("play Never Gonna Give You Up");
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(1000);
    expect(tsClient.getClientServerGroups).not.toHaveBeenCalled();
    expect(sentMessages.length).toBeGreaterThan(0);
    expect(sentMessages[0].targetMode).toBe(1);
    expect(sentMessages[0].targetId).toBe(10);
    expect(sentMessages[0].text).toContain("Now playing:");
    expect(sentMessages[0].text).not.toMatch(CJK_RE);
  });

  it("allows poke via per-bot allowedGroups using getClientServerGroups (including off-channel users)", async () => {
    const { invokePoke, sentMessages, tsClient } = makePokeBot({
      allowedGroups: [12],
      serverGroups: ["12"],
    });

    await invokePoke("!pause", { invokerId: "99", invokerUid: "uid-offchannel=" });

    expect(tsClient.getClientServerGroups).toHaveBeenCalledWith(99);
    expect(sentMessages).toEqual([
      {
        text: "Paused",
        targetMode: 1,
        targetId: 99,
      },
    ]);
  });

  it("allows poke via global config.adminGroups unioned with bot.allowedGroups", async () => {
    const { invokePoke, sentMessages, tsClient } = makePokeBot({
      allowedGroups: [],
      config: { adminGroups: [6] },
      serverGroups: ["6"],
    });

    await invokePoke("stop", { invokerId: "55", invokerUid: "uid-admin=" });

    expect(tsClient.getClientServerGroups).toHaveBeenCalledWith(55);
    expect(sentMessages).toEqual([
      {
        text: "Stopped and queue cleared",
        targetMode: 1,
        targetId: 55,
      },
    ]);
  });

  it("enforces config.adminGroups on admin poke commands when adminGroups is non-empty", async () => {
    const { invokePoke, sentMessages, player } = makePokeBot({
      allowedUsers: ["uid-dj="],
      config: { adminGroups: [6] },
      serverGroups: ["8"], // NOT in adminGroups [6]
    });

    await invokePoke("stop", { invokerId: "77", invokerUid: "uid-dj=" });

    expect(player.stopWithFade).not.toHaveBeenCalled();
    expect(sentMessages).toEqual([
      {
        text: COMMAND_DENIED_MESSAGE,
        targetMode: 1,
        targetId: 77,
      },
    ]);
  });

  it("sends the English usage hint privately on empty or unrecognized poke from an authorized user", async () => {
    const { invokePoke, sentMessages } = makePokeBot({
      allowedUsers: ["uid-alice="],
    });

    await invokePoke("");
    await invokePoke("hey can you play something?");

    expect(POKE_USAGE_HINT).toBe(
      "Usage: poke me with a command like 'play <song or URL>', 'skip', 'pause', or 'help' (the ! prefix is optional).",
    );
    expect(sentMessages).toEqual([
      { text: POKE_USAGE_HINT, targetMode: 1, targetId: 10 },
      { text: POKE_USAGE_HINT, targetMode: 1, targetId: 10 },
    ]);
  });

  it("routes long poke replies privately in chunks via splitTextIntoChunks", async () => {
    const longSongs = Array.from({ length: 8 }, (_, idx) =>
      makeSong({
        id: `vid_${idx}`,
        name: `A Very Long Track Title Number ${idx + 1} ${"x".repeat(120)}`,
        artist: "Long Artist Name",
      }),
    );
    const { invokePoke, sentMessages } = makePokeBot({
      allowedUsers: ["uid-alice="],
      youtube: {
        search: vi.fn(async () => ({ songs: longSongs, playlists: [], albums: [] })),
      },
    });

    await invokePoke("search symphony");

    expect(sentMessages.length).toBeGreaterThan(1);
    for (const m of sentMessages) {
      expect(m.targetMode).toBe(1);
      expect(m.targetId).toBe(10);
      expect(Buffer.byteLength(m.text, "utf8")).toBeLessThanOrEqual(1024);
      expect(m.text).not.toMatch(CJK_RE);
    }
  });

  it("appends the ~100-char TeamSpeak truncation note when a failed poke had rawLength >= 96", async () => {
    const { invokePoke, sentMessages } = makePokeBot({
      allowedUsers: ["uid-alice="],
      youtube: {
        getSongDetail: vi.fn(async () => null),
        search: vi.fn(async () => ({ songs: [], playlists: [], albums: [] })),
      },
    });

    const longPoke = `play https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1234567890123456789012345678901234567890123456`;
    expect(longPoke.length).toBeGreaterThanOrEqual(96);

    await invokePoke(longPoke);

    expect(POKE_TRUNCATION_NOTE).toBe(
      "Note: TeamSpeak limits poke length (~100 chars). Use channel or private chat for long URLs.",
    );
    expect(sentMessages.length).toBe(1);
    expect(sentMessages[0].targetMode).toBe(1);
    expect(sentMessages[0].text).toContain(POKE_TRUNCATION_NOTE);
  });

  it("also appends truncation note when a >= 96 char poke throws SongUrlUnavailable", async () => {
    const { invokePoke, sentMessages } = makePokeBot({
      allowedUsers: ["uid-alice="],
      youtube: {
        getSongDetail: vi.fn(async () => {
          throw new SongUrlUnavailable({
            platform: "youtube",
            songId: "bad",
            code: "unsupported_url",
            message: "Unsupported URL or no playable audio stream found.",
          });
        }),
      },
    });

    const longUrlPoke = `play https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=${"a".repeat(60)}`;
    expect(longUrlPoke.length).toBeGreaterThanOrEqual(96);

    await invokePoke(longUrlPoke);

    expect(sentMessages[0].text).toContain("Unsupported URL");
    expect(sentMessages[0].text).toContain(POKE_TRUNCATION_NOTE);
  });

  it("supports live allow-list updates via updateAllowLists without reconnect", async () => {
    const { bot, invokePoke, sentMessages } = makePokeBot({
      allowedUsers: [],
      allowedGroups: [],
    });

    await invokePoke("pause");
    expect(sentMessages[0].text).toBe(POKE_DENIED_MESSAGE);

    bot.updateAllowLists([], ["uid-alice="]);
    await invokePoke("pause");
    expect(sentMessages[1]).toEqual({
      text: "Paused",
      targetMode: 1,
      targetId: 10,
    });
  });
});
