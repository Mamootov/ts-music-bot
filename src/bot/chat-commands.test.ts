import { describe, it, expect, vi } from "vitest";
import { BotInstance, COMMAND_DENIED_MESSAGE } from "./instance.js";
import { PlayQueue, PlayMode } from "../audio/queue.js";
import { getDefaultConfig, type BotConfig } from "../data/config.js";
import { SongUrlUnavailable, type MusicProvider, type Song } from "../music/provider.js";
import type { TS3TextMessage } from "../ts-protocol/client.js";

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

function makeChatBot(opts: {
  config?: Partial<BotConfig>;
  allowedGroups?: number[];
  allowedUsers?: string[];
  channelClients?: Array<{ id: number; uid?: string }>;
  channelLookupThrows?: boolean;
  serverGroups?: string[];
  youtube?: Partial<MusicProvider>;
  soundcloud?: Partial<MusicProvider>;
} = {}) {
  const config: BotConfig = {
    ...getDefaultConfig(),
    ...(opts.config ?? {}),
  };
  const queue = new PlayQueue();
  let playerState: "idle" | "playing" | "paused" = "idle";
  let volume = 75;
  let elapsed = 42;
  const player = {
    getState: vi.fn(() => playerState),
    getVolume: vi.fn(() => volume),
    setVolume: vi.fn((v: number) => { volume = v; }),
    getElapsed: vi.fn(() => elapsed),
    getPlaybackSessionId: vi.fn(() => 1),
    play: vi.fn(() => { playerState = "playing"; }),
    pause: vi.fn(() => { if (playerState === "playing") playerState = "paused"; }),
    resume: vi.fn(() => { if (playerState === "paused") playerState = "playing"; }),
    stop: vi.fn(() => { playerState = "idle"; }),
    stopWithFade: vi.fn(() => { playerState = "idle"; }),
    resetFailures: vi.fn(),
  };

  const ytSong = makeSong();
  const youtubeProvider = {
    platform: "youtube",
    search: vi.fn(async (q: string) => ({
      songs: [makeSong({ id: "vid1", name: `Result for ${q}`, artist: "YT Artist" })],
      playlists: [],
      albums: [],
    })),
    getSongDetail: vi.fn(async (id: string) => makeSong({ id, name: `Video ${id}` })),
    getSongUrl: vi.fn(async () => ({ url: "https://cdn.example/audio.webm" })),
    getPlaylistSongs: vi.fn(async () => [ytSong]),
    getAlbumSongs: vi.fn(async () => []),
    getLyrics: vi.fn(async () => []),
    ...opts.youtube,
  } as unknown as MusicProvider;

  const soundcloudProvider = {
    platform: "soundcloud",
    search: vi.fn(async (q: string) => ({
      songs: [makeSong({ id: "sc1", name: `SC ${q}`, artist: "SC Artist", platform: "soundcloud" })],
      playlists: [],
      albums: [],
    })),
    getSongDetail: vi.fn(async (id: string) => makeSong({ id, name: `SC ${id}`, platform: "soundcloud" })),
    getSongUrl: vi.fn(async () => ({ url: "https://cdn.example/sc.mp3" })),
    getPlaylistSongs: vi.fn(async () => []),
    getAlbumSongs: vi.fn(async () => []),
    getLyrics: vi.fn(async () => []),
    ...opts.soundcloud,
  } as unknown as MusicProvider;

  const sentMessages: Array<{ text: string; targetMode?: number; targetId?: number }> = [];
  const tsClient = {
    sendTextMessage: vi.fn(async (text: string, targetMode?: number, targetId?: number) => {
      sentMessages.push({ text, targetMode, targetId });
    }),
    getClientsInChannel: vi.fn(async () => {
      if (opts.channelLookupThrows) throw new Error("clientlist failed");
      return opts.channelClients ?? [{ id: 1 }, { id: 10 }, { id: 20 }];
    }),
    getClientServerGroups: vi.fn(async () => opts.serverGroups ?? []),
    joinChannel: vi.fn(async () => {}),
    getClientId: () => 1,
    getChannelId: () => 5n,
  };

  const bot = Object.assign(Object.create(BotInstance.prototype), {
    id: "bot-chat-test",
    name: "MusicBot",
    connected: true,
    lifecycleGeneration: 0,
    config,
    queue,
    player,
    tsClient,
    youtubeProvider,
    soundcloudProvider,
    allowedGroups: opts.allowedGroups ?? [],
    allowedUsers: opts.allowedUsers ?? [],
    voteSkipUsers: new Set<string>(),
    lastSearchResults: [] as Song[],
    isAdvancing: false,
    autoPaused: false,
    streamRecovery: null,
    database: {
      addPlayHistory: vi.fn(),
      saveVolume: vi.fn(),
      savePlayMode: vi.fn(),
      saveQueue: vi.fn(),
      listSavedQueues: vi.fn(() => []),
      getSavedQueue: vi.fn(() => null),
    },
    profileManager: { onSongChange: vi.fn(async () => {}) },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    emit: vi.fn(),
  }) as BotInstance & {
    tsClient: typeof tsClient;
    player: typeof player;
    queue: PlayQueue;
    youtubeProvider: MusicProvider;
    soundcloudProvider: MusicProvider;
  };

  const send = async (message: string, over: Partial<TS3TextMessage> = {}) => {
    const before = sentMessages.length;
    await (bot as any).handleTextMessage({
      invokerName: "Listener",
      invokerId: "10",
      invokerUid: "uid-listener=",
      message,
      targetMode: 2,
      invokerGroups: [],
      ...over,
    } satisfies TS3TextMessage);
    const replies = sentMessages.slice(before);
    for (const r of replies) {
      expect(r.text, `Unexpected CJK in reply: ${r.text}`).not.toMatch(CJK_RE);
    }
    return replies;
  };

  return { bot, send, sentMessages, tsClient, player, queue, youtubeProvider, soundcloudProvider };
}

describe("TeamSpeak channel chat playback control (US2)", () => {
  it("supports full playback lifecycle commands in English with zero CJK", async () => {
    const { send, tsClient, queue } = makeChatBot();

    // !play and !p alias
    const rPlay = await send("!p Daft Punk");
    expect(rPlay[0].text).toContain("Now playing:");
    expect(rPlay[0].text).toContain("Result for Daft Punk");

    // !add and !playnext (!pn)
    const rAdd = await send("!add -s Chill Beats");
    expect(rAdd[0].text).toContain("Added to queue:");
    expect(rAdd[0].text).toContain("SC Chill Beats");

    const rPn = await send("!pn Radiohead");
    expect(rPn[0].text).toContain("Up next:");
    expect(queue.list().map((s) => s.name)).toEqual([
      "Result for Daft Punk",
      "Result for Radiohead",
      "SC Chill Beats",
    ]);

    // !search / !find
    const rSearch = await send("!find Pink Floyd");
    expect(rSearch[0].text).toContain("Search results");
    expect(rSearch[0].text).toContain("1. Result for Pink Floyd");

    // !queue / !list
    const rQueue = await send("!list");
    expect(rQueue[0].text).toContain("Queue (3");

    // !now
    const rNow = await send("!now");
    expect(rNow[0].text).toContain("Now playing:");
    expect(rNow[0].text).toContain("youtube");
    expect(rNow[0].text).toMatch(/\d+:\d{2}/);

    // !pause / !resume
    expect((await send("!pause"))[0].text).toBe("Paused");
    expect((await send("!resume"))[0].text).toBe("Resumed");

    // !skip / !next / !s / !n and !prev
    expect((await send("!s"))[0].text).toContain("Now playing: Result for Radiohead");
    expect((await send("!prev"))[0].text).toContain("Now playing: Result for Daft Punk");

    // !vol valid & out-of-range
    expect((await send("!vol 45"))[0].text).toBe("Volume set to 45%");
    expect((await send("!vol 150"))[0].text).toContain("0-100");
    expect((await send("!vol -5"))[0].text).toContain("0-100");

    // !mode
    expect((await send("!mode loop"))[0].text).toContain("loop");
    expect(queue.getMode()).toBe(PlayMode.Loop);

    // !remove
    expect((await send("!remove 2"))[0].text).toContain("Removed:");

    // !move
    expect((await send("!move Music Room"))[0].text).toContain("Music Room");
    expect(tsClient.joinChannel).toHaveBeenCalledWith("Music Room");

    // !vote
    const rVote = await send("!vote");
    expect(rVote[0].text).toMatch(/Vote passed|Vote to skip/i);

    // !clear and !stop
    expect((await send("!clear"))[0].text).toBe("Queue cleared");
    expect((await send("!stop"))[0].text).toBe("Stopped and queue cleared");

    // !help
    const rHelp = await send("!help");
    expect(rHelp[0].text).toContain("!play");
    expect(rHelp[0].text).toContain("-y=youtube");
    expect(rHelp[0].text).toContain("-s=soundcloud");

    // Saved queues disabled by default
    expect((await send("!save mix"))[0].text).toBe("Saved queues are disabled in settings.");
    expect((await send("!queues"))[0].text).toBe("Saved queues are disabled in settings.");
  });

  it("enforces adminGroups on admin commands and leaves channel open when adminGroups is empty even if bot.allowedGroups is set", async () => {
    const open = makeChatBot({ config: { adminGroups: [] }, allowedGroups: [99] });
    expect((await open.send("!stop"))[0].text).toBe("Stopped and queue cleared");

    const restricted = makeChatBot({ config: { adminGroups: [6] }, serverGroups: ["8"] });
    const denied = await restricted.send("!stop");
    expect(denied[0].text).toBe(COMMAND_DENIED_MESSAGE);
    expect(COMMAND_DENIED_MESSAGE).toBe("Access denied. This command requires an allowed server group.");
  });

  it("enforces Private Message authorization (channel occupant OR poke allow-list; fail closed on lookup error)", async () => {
    // 1) In-channel sender via PM -> allowed, replies privately (targetMode = 1)
    const inChannel = makeChatBot({ channelClients: [{ id: 1 }, { id: 10 }] });
    const pmOk = await inChannel.send("!help", { targetMode: 1, invokerId: "10", invokerUid: "uid-in=" });
    expect(pmOk[0].targetMode).toBe(1);
    expect(pmOk[0].targetId).toBe(10);
    expect(pmOk[0].text).toContain("!play");

    // 2) Out-of-channel sender NOT in any allow-list -> denied privately
    const outDenied = makeChatBot({ channelClients: [{ id: 1 }, { id: 10 }] });
    const pmDenied = await outDenied.send("!play test", { targetMode: 1, invokerId: "77", invokerUid: "uid-stranger=" });
    expect(pmDenied[0].targetMode).toBe(1);
    expect(pmDenied[0].targetId).toBe(77);
    expect(pmDenied[0].text).toMatch(/access denied/i);

    // 3) Out-of-channel sender in bot.allowedUsers -> allowed
    const outUidAllowed = makeChatBot({
      channelClients: [{ id: 1 }, { id: 10 }],
      allowedUsers: ["uid-vip="],
    });
    const pmVip = await outUidAllowed.send("!help", { targetMode: 1, invokerId: "77", invokerUid: "uid-vip=" });
    expect(pmVip[0].text).toContain("!play");

    // 4) Out-of-channel sender in bot.allowedGroups -> allowed via server group lookup
    const outGroupAllowed = makeChatBot({
      channelClients: [{ id: 1 }, { id: 10 }],
      allowedGroups: [15],
      serverGroups: ["15"],
    });
    const pmGroup = await outGroupAllowed.send("!help", { targetMode: 1, invokerId: "77", invokerUid: "uid-grp=" });
    expect(pmGroup[0].text).toContain("!play");

    // 5) Fail closed when getClientsInChannel throws and user is not allow-listed
    const failClosed = makeChatBot({ channelLookupThrows: true });
    const pmErr = await failClosed.send("!play test", { targetMode: 1, invokerId: "10", invokerUid: "uid-unknown=" });
    expect(pmErr[0].text).toMatch(/access denied/i);
  });

  it("surfaces standardized English error replies from provider failures", async () => {
    const { send } = makeChatBot({
      youtube: {
        search: vi.fn(async () => {
          throw new SongUrlUnavailable({
            platform: "youtube",
            songId: "",
            code: "ytdlp_missing",
            message: "yt-dlp is not installed or not found. Run 'npm run setup:ytdlp' or place yt-dlp in the bin/ folder.",
          });
        }),
      },
    });
    const replies = await send("!play test");
    expect(replies[0].text).toContain("npm run setup:ytdlp");
  });

  it("handles SoundCloud URLs, direct stream URLs, and fails cleanly on malformed/unsupported URLs without disrupting active playback (T054)", async () => {
    const streamProvider = {
      platform: "stream",
      search: vi.fn(async () => ({ songs: [], playlists: [], albums: [] })),
      getSongDetail: vi.fn(async (url: string) => {
        if (url.includes("invalid-page")) {
          throw new SongUrlUnavailable({
            platform: "stream",
            songId: url,
            code: "unsupported_url",
            message: `Unsupported URL or no playable audio stream found: ${url}`,
          });
        }
        return makeSong({ id: url, name: "Live Radio", artist: "Radio", duration: 0, platform: "stream" });
      }),
      getSongUrl: vi.fn(async (url: string) => ({ url })),
      getPlaylistSongs: vi.fn(async () => []),
      getAlbumSongs: vi.fn(async () => []),
      getLyrics: vi.fn(async () => []),
    } as unknown as MusicProvider;

    const { bot, send, player, queue } = makeChatBot();
    (bot as any).streamProvider = streamProvider;

    // 1) Play a valid track first
    const rPlay = await send("!play https://youtu.be/dQw4w9WgXcQ");
    expect(rPlay[0].text).toContain("Now playing");
    expect(player.getState()).toBe("playing");
    const activeTrackId = queue.current()?.id;
    const stopCallsBefore = player.stop.mock.calls.length;

    // 2) Attempt to play an unsupported URL -> fails cleanly WITHOUT stopping active track or clearing queue
    const rBad = await send("!play https://example.com/invalid-page");
    expect(rBad[0].text).toContain("Unsupported URL or no playable audio stream found: https://example.com/invalid-page");
    expect(player.getState()).toBe("playing");
    expect(queue.current()?.id).toBe(activeTrackId);
    expect(player.stop.mock.calls.length).toBe(stopCallsBefore);

    // 3) Play a live direct stream URL -> starts cleanly and !stop transitions cleanly back to idle
    const rLive = await send("!play https://ice1.somafm.com/live.mp3");
    expect(rLive[0].text).toContain("Live Radio");
    expect(queue.current()?.platform).toBe("stream");
    expect(queue.current()?.duration).toBe(0);
    await send("!stop");
    expect(player.getState()).toBe("idle");
  });
});
