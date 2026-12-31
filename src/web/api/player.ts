import { Router, type Request, type Response } from "express";
import type { BotInstance } from "../../bot/instance.js";
import { blocksProviderForAdvance } from "../../bot/url-retry.js";
import { queueRequesterKey, withQueueRequester, type QueuedSong } from "../../audio/queue.js";
import type { BotManager } from "../../bot/manager.js";
import type { BotDatabase } from "../../data/database.js";
import { isProviderEnabled, type BotConfig } from "../../data/config.js";
import { SongUrlUnavailable, type MusicProvider, type Song, type ArtistSongPage, type PlayFailure } from "../../music/provider.js";
import { musicRequestError } from "../../music/request-error.js";
import { jellyfinQueueSong } from "../../music/jellyfin.js";
import { subsonicQueueSong } from "../../music/subsonic.js";
import type { SpotifyBridge } from "../../music/spotify-bridge.js";
import { GUEST_USERNAME } from "../../data/users.js";
import type { Logger } from "../../logger.js";
import { parseCommand, type ParsedCommand } from "../../bot/commands.js";
import {
  isSpotifyCollectionRef,
  parsePurePlaylistRef,
  parseSongRef,
  parseSpotifyRef,
} from "../../bot/song-ref.js";
import { requireBotAccess } from "../middleware/requirePermission.js";
import { authorize } from "../middleware/authorize.js";

/** Hard cap on how many tracks one "Play All" artist request may queue. */
const MAX_ARTIST_QUEUE = 500;
const ARTIST_QUEUE_PAGE = 100;
const MAX_HISTORY_DELETE_BATCH = 500;

function isHistoryRowId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** Walks every page of an artist's catalogue (best-first, de-duplicated). */
export async function collectArtistSongs(
  fetchPage: (artistId: string, offset?: number, limit?: number) => Promise<ArtistSongPage>,
  artistId: string
): Promise<Song[]> {
  const songs: Song[] = [];
  const seen = new Set<string>();
  for (let offset = 0; offset < MAX_ARTIST_QUEUE; offset += ARTIST_QUEUE_PAGE) {
    const page = await fetchPage(artistId, offset, ARTIST_QUEUE_PAGE);
    for (const song of page.songs) {
      if (!seen.has(song.id)) {
        seen.add(song.id);
        songs.push(song);
        if (songs.length === MAX_ARTIST_QUEUE) return songs;
      }
    }
    if (!page.hasMore || page.songs.length === 0) break;
  }
  return songs;
}

export function createPlayerRouter(
  botManager: BotManager,
  logger: Logger,
  database?: BotDatabase,
  config?: Partial<Pick<BotConfig, "enabledProviders" | "localAudioEnabled">>,
  spotifyBridge?: SpotifyBridge,
): Router {
  const router = Router();
  const queueSong = (song: Song) => {
    if (song?.platform === "subsonic") return subsonicQueueSong(song);
    if (song?.platform === "jellyfin") return jellyfinQueueSong(song);
    return song;
  };

  const PASSTHROUGH = new Set(["youtube", "soundcloud", "stream", "local", "jellyfin", "subsonic"]);
  const providerFor = (bot: any, platform: unknown): MusicProvider =>
    bot.getProviderFor(PASSTHROUGH.has(platform as string) ? platform : "youtube");

  router.use("/:botId", requireBotAccess("botId"));

  router.use("/:botId", (req, res, next) => {
    const bot = botManager.getBot(req.params.botId);
    if (!bot) {
      res.status(404).json({ error: "Bot not found" });
      return;
    }
    (req as any).bot = bot;
    next();
  });

  const whyUnplayable = (song: { name?: string; id?: string }, reason?: string): string => {
    const label = song.name || song.id || "this track";
    return reason ? `Cannot play "${label}": ${reason}` : `Cannot play "${label}"`;
  };

  async function startCollection(
    bot: BotInstance, songs: Song[], platform: Song["platform"], requestedBy: string | undefined, totalCount: number,
    requesterKey?: string,
  ) {
    return bot.runExclusive(async () => {
      bot.listening?.finish("skipped");
      bot.getPlayer().stop();
      bot.getPlayer().resetFailures();
      const queue = bot.getQueueManager();
      queue.clear();
      for (const song of songs) {
        queue.add(withQueueRequester({ ...song, platform }, requestedBy, requesterKey));
      }
      bot.cleanupQueuedLocalSongs?.("queue_replaced");

      const mode = queue.getMode();
      const first: QueuedSong | null = mode === "random" || mode === "rloop"
        ? queue.playAt(Math.floor(Math.random() * queue.size()))
        : queue.play();
      bot.emit("stateChange");

      let failure: PlayFailure | undefined;
      const capture = (reason: PlayFailure) => { failure = reason; };
      let started = first ? await bot.resolveAndPlay(first, capture) : false;
      if (first && !started && failure && !blocksProviderForAdvance(failure.code) && queue.current() === first) {
        started = await bot.playNext(20, capture);
      }

      const playing = queue.current();
      const loaded = songs.length < totalCount
        ? `Loaded ${songs.length}/${totalCount} tracks (remaining unavailable)`
        : `Loaded ${songs.length} tracks`;
      const reason = failure?.message;
      return started && playing
        ? { ok: true, message: `${loaded}. Now playing: ${playing.name}` }
        : { ok: false, message: `${loaded}, but failed to start playback${reason ? `: ${reason}` : "."}` };
    });
  }

  const platformFlagChar = (platform: unknown): string | null => {
    if (platform === "youtube") return "y";
    if (platform === "soundcloud") return "s";
    if (platform === "jellyfin") return "j";
    if (platform === "subsonic") return "u";
    return null;
  };

  const buildCommand = (
    name: string,
    args: string,
    platform?: unknown,
    extraFlags: string[] = [],
  ): ParsedCommand => {
    const flags = new Set<string>(extraFlags);
    const pFlag = platformFlagChar(platform);
    if (pFlag) flags.add(pFlag);
    const trimmed = args.trim();
    return {
      name,
      args: trimmed,
      rawArgs: trimmed ? trimmed.split(/\s+/) : [],
      flags,
    };
  };

  const isBotIdle = (bot: BotInstance): boolean =>
    typeof bot.isPlayerIdle === "function"
      ? bot.isPlayerIdle()
      : bot.getPlayer().getState() === "idle";

  const isCommandFailureReply = (reply: string): boolean =>
    /^(?:Cannot play|Unsupported URL|Proxy connection failed|Could not reach|Could not resolve|No song found|No results found|No playlists found|No albums found|Failed to|Playlist is empty|Playlist URLs cannot|Playlist\/album URLs cannot|Bot is not connected|yt-dlp is not installed|Source |Local audio|Spotify |This track is DRM-protected|Usage:|Invalid |Error:)/i.test(reply);

  const isSpotifyPlaybackAvailable = (): boolean => {
    if (config?.enabledProviders === undefined) return true;
    const cfg = { enabledProviders: config.enabledProviders, localAudioEnabled: config.localAudioEnabled ?? true } as BotConfig;
    return isProviderEnabled(cfg, "youtube") || isProviderEnabled(cfg, "soundcloud");
  };

  function rejectDisabledSource(res: Response, bot: BotInstance, platform: unknown): boolean {
    if (platform === "local" && typeof bot.isLocalAudioEnabled === "function" && !bot.isLocalAudioEnabled()) {
      res.status(403).json({ error: "Local audio playback is disabled in settings." });
      return true;
    }
    if (
      typeof platform === "string" &&
      platform &&
      platform !== "local" &&
      config?.enabledProviders !== undefined &&
      !isProviderEnabled({ enabledProviders: config.enabledProviders, localAudioEnabled: config.localAudioEnabled ?? true } as BotConfig, platform)
    ) {
      res.status(403).json({ error: `Source "${platform}" is disabled in settings.` });
      return true;
    }
    return false;
  }

  function requesterName(req: Request): string {
    const name = req.user?.username;
    return typeof name === "string" && name.trim() ? name.trim() : GUEST_USERNAME;
  }

  function requesterKey(req: Request): string | undefined {
    if (req.user?.role === "guest") return queueRequesterKey("guest");
    if (req.user?.id) return queueRequesterKey("web", req.user.id);
  }

  router.post("/:botId/play", authorize({ roomPlayback: true, capability: "player.control" }), async (req, res) => {
    try {
      const bot = (req as any).bot;
      const { query, platform } = req.body;
      if (rejectDisabledSource(res, bot, platform)) return;
      if (typeof query !== "string" || !query.trim()) {
        res.status(400).json({ error: "query is required" });
        return;
      }
      const cmd = buildCommand("play", query, platform);
      const response = await bot.executeCommand(cmd, undefined, requesterName(req), requesterKey(req));
      res.json({ message: response });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  const authorizePlayUrl = (req: Request<Record<string, string>>, res: Response, next: () => void) => {
    const enqueue = req.body?.enqueue === true;
    const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";
    if (enqueue) {
      return authorize({ roomPlayback: true, capability: "player.queue", guestFlag: "addToQueue" })(req, res, next);
    }
    const isPlaylist = Boolean(
      rawUrl && (parsePurePlaylistRef(rawUrl) || isSpotifyCollectionRef(parseSpotifyRef(rawUrl))),
    );
    return authorize({
      roomPlayback: true,
      capability: "player.control",
      guestFlag: isPlaylist ? "playCollection" : "playNow",
    })(req, res, next);
  };

  router.post("/:botId/play-url", authorizePlayUrl, async (req, res) => {
    try {
      const bot = (req as any).bot;
      const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";
      const enqueue = req.body?.enqueue === true;
      if (!rawUrl) {
        res.status(400).json({ error: "url is required" });
        return;
      }
      const spotifyRef = parseSpotifyRef(rawUrl);
      if (spotifyRef) {
        if (!isSpotifyPlaybackAvailable()) {
          res.status(403).json({
            error: "Spotify links require YouTube or SoundCloud to be enabled in settings.",
          });
          return;
        }
        const bridge = spotifyBridge ?? (typeof bot.getSpotifyBridge === "function" ? bot.getSpotifyBridge() : undefined);
        let effectiveSpotifyRef = spotifyRef;
        if (
          spotifyRef.kind === "short" &&
          !enqueue &&
          req.user?.role === "guest" &&
          !req.user.guest?.playCollection &&
          bridge
        ) {
          effectiveSpotifyRef = await bridge.expandShortUrl(spotifyRef.url);
          if (isSpotifyCollectionRef(effectiveSpotifyRef)) {
            res.status(403).json({ error: "forbidden" });
            return;
          }
        }
        if (typeof bot.isConnected === "function" && !bot.isConnected()) {
          res.json({ ok: false, message: "Bot is not connected to TeamSpeak." });
          return;
        }
        const cmd = isSpotifyCollectionRef(effectiveSpotifyRef)
          ? buildCommand("playlist", rawUrl, undefined, enqueue ? ["a"] : [])
          : buildCommand(enqueue ? "add" : "play", rawUrl);
        const response = await bot.executeCommand(cmd, undefined, requesterName(req), requesterKey(req));
        const reply = typeof response === "string" ? response : "";
        const failed = !reply || isCommandFailureReply(reply);
        res.json({ ok: !failed, message: reply });
        return;
      }

      const playlistRef = parsePurePlaylistRef(rawUrl);
      const songRef = playlistRef ? null : parseSongRef(rawUrl);
      if (!playlistRef && (!songRef || !songRef.platform)) {
        res.status(400).json({
          error: `Unsupported URL or no playable audio stream found: ${rawUrl}`,
        });
        return;
      }
      const targetPlatform = playlistRef?.platform ?? songRef!.platform!;
      if (rejectDisabledSource(res, bot, targetPlatform)) return;

      if (typeof bot.isConnected === "function" && !bot.isConnected()) {
        res.json({ ok: false, message: "Bot is not connected to TeamSpeak." });
        return;
      }

      const cmd = playlistRef
        ? buildCommand("playlist", rawUrl, undefined, enqueue ? ["a"] : [])
        : buildCommand(enqueue ? "add" : "play", rawUrl);
      const response = await bot.executeCommand(cmd, undefined, requesterName(req), requesterKey(req));
      const reply = typeof response === "string" ? response : "";
      const failed = !reply || isCommandFailureReply(reply);
      res.json({ ok: !failed, message: reply });
    } catch (err) {
      if (err instanceof SongUrlUnavailable) {
        res.json({ ok: false, message: err.failure.message });
        return;
      }
      const message = musicRequestError(err).message;
      if (/Bot is not connected/i.test(message)) {
        res.json({ ok: false, message });
        return;
      }
      res.status(500).json({ error: message });
    }
  });

  router.post("/:botId/add", authorize({ roomPlayback: true, capability: "player.queue", guestFlag: "addToQueue" }), async (req, res) => {
    try {
      const bot = (req as any).bot;
      const { query, url, platform } = req.body;
      const target = typeof query === "string" && query.trim() ? query.trim() : typeof url === "string" ? url.trim() : "";
      if (!target) {
        res.status(400).json({ error: "query or url is required" });
        return;
      }
      if (rejectDisabledSource(res, bot, platform)) return;
      const cmd = buildCommand("add", target, platform);
      const response = await bot.executeCommand(cmd, undefined, requesterName(req), requesterKey(req));
      res.json({ message: response });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  const simpleCommand = (cmdStr: string) => async (req: any, res: any) => {
    try {
      const bot = req.bot;
      const cmd = parseCommand(cmdStr, "!")!;
      const response = await bot.executeCommand(cmd);
      res.json({ message: response });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  };

  router.post("/:botId/pause", authorize({ roomPlayback: true, capability: "player.control", guestFlag: "transport" }), simpleCommand("!pause"));
  router.post("/:botId/resume", authorize({ roomPlayback: true, capability: "player.control", guestFlag: "transport" }), simpleCommand("!resume"));
  router.post("/:botId/next", authorize({ roomPlayback: true, capability: "player.control", guestFlag: "skip" }), async (req, res) => {
    try {
      const bot: BotInstance = (req as any).bot;
      const result = typeof bot.runExclusive === "function"
        ? await bot.runExclusive(() => bot.skipToNext())
        : await bot.skipToNext();
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: musicRequestError(err).message });
    }
  });
  router.post("/:botId/prev", authorize({ roomPlayback: true, capability: "player.control" }), simpleCommand("!prev"));
  router.post("/:botId/stop", authorize({ roomPlayback: true, capability: "player.control" }), simpleCommand("!stop"));
  router.post("/:botId/clear", authorize({ roomPlayback: true, capability: "player.queue", guestFlag: "removeClear" }), simpleCommand("!clear"));

  router.post("/:botId/volume", authorize({ roomPlayback: true, capability: "player.control", guestFlag: "transport" }), async (req, res) => {
    try {
      const bot = (req as any).bot;
      const { volume } = req.body;
      if (
        typeof volume !== "number" ||
        !Number.isFinite(volume) ||
        volume < 0 ||
        volume > 100
      ) {
        res
          .status(400)
          .json({ error: "volume must be a number between 0 and 100" });
        return;
      }
      const cmd = parseCommand(`!vol ${Math.round(volume)}`, "!")!;
      const response = await bot.executeCommand(cmd);
      res.json({ message: response });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  const VALID_MODES = new Set(["seq", "loop", "random", "rloop"]);

  router.post("/:botId/mode", authorize({ roomPlayback: true, capability: "player.control", guestFlag: "playMode" }), async (req, res) => {
    try {
      const bot = (req as any).bot;
      const { mode } = req.body;
      if (typeof mode !== "string" || !VALID_MODES.has(mode)) {
        res
          .status(400)
          .json({ error: "mode must be one of: seq, loop, random, rloop" });
        return;
      }
      const cmd = parseCommand(`!mode ${mode}`, "!")!;
      const response = await bot.executeCommand(cmd);
      res.json({ message: response });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  const VALID_AUTOPLAY_MODES = new Set(["off", "related", "saved"]);

  router.post("/:botId/autoplay", authorize({ roomPlayback: true, capability: "player.control", guestFlag: "playMode" }), (req, res) => {
    try {
      const bot: BotInstance = (req as any).bot;
      const { mode, autoplayQueueId } = req.body ?? {};
      if (typeof mode !== "string" || !VALID_AUTOPLAY_MODES.has(mode)) {
        res.status(400).json({ error: "mode must be one of: off, related, saved" });
        return;
      }
      if (
        autoplayQueueId !== undefined &&
        autoplayQueueId !== null &&
        (typeof autoplayQueueId !== "number" || !Number.isSafeInteger(autoplayQueueId) || autoplayQueueId <= 0)
      ) {
        res.status(400).json({ error: "autoplayQueueId must be a positive integer or null" });
        return;
      }
      const settings = bot.setAutoplayMode(mode as "off" | "related" | "saved", autoplayQueueId);
      res.json({
        ok: true,
        mode: settings.autoplayMode,
        autoplayQueueId: settings.autoplayQueueId,
        settings,
        status: bot.getStatus(),
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.get("/:botId/elapsed", (req, res) => {
    const bot = (req as any).bot;
    res.json({ elapsed: bot.getPlayer().getElapsed() });
  });

  router.post("/:botId/seek", authorize({ roomPlayback: true, capability: "player.control", guestFlag: "transport" }), async (req, res) => {
    try {
      const bot = (req as any).bot;
      const { position } = req.body;
      if (typeof position !== "number" || !Number.isFinite(position) || position < 0) {
        res
          .status(400)
          .json({ error: "position must be a finite non-negative number" });
        return;
      }
      await bot.seek(position);
      res.json({ message: `Seeked to ${Math.floor(position)}s`, seekOffset: position });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get("/:botId/queue", (req, res) => {
    const bot = (req as any).bot;
    res.json({ queue: bot.getQueue(), status: bot.getStatus() });
  });

  router.post("/:botId/queue/reorder", authorize({ roomPlayback: true, capability: "player.queue" }), async (req, res) => {
    try {
      const bot: BotInstance = (req as any).bot;
      const { fromIndex, toIndex } = req.body ?? {};
      if (
        !Number.isSafeInteger(fromIndex) ||
        !Number.isSafeInteger(toIndex) ||
        fromIndex < 0 ||
        toIndex < 0
      ) {
        res.status(400).json({ error: "fromIndex and toIndex must be non-negative integers" });
        return;
      }
      const run = typeof bot.runExclusive === "function"
        ? bot.runExclusive.bind(bot)
        : <T>(fn: () => Promise<T>) => fn();
      const result = await run(async () => {
        const queue = bot.getQueueManager();
        if (fromIndex >= queue.size() || toIndex >= queue.size()) {
          return { status: 400 as const, body: { error: "Queue index out of range" } };
        }
        if (fromIndex !== toIndex) {
          queue.move(fromIndex, toIndex);
          bot.emit?.("stateChange");
        }
        return {
          body: {
            ok: true,
            queue: queue.list(),
            currentIndex: queue.getCurrentIndex(),
          },
        };
      });
      if (result.status) {
        res.status(result.status).json(result.body);
        return;
      }
      res.json(result.body);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.delete("/:botId/queue/:index", authorize({ roomPlayback: true, capability: "player.queue", guestFlag: "removeClear" }), async (req, res) => {
    try {
      const bot = (req as any).bot;
      const cmd = parseCommand(`!remove ${req.params.index}`, "!")!;
      const response = await bot.executeCommand(cmd);
      res.json({ message: response });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post("/:botId/play-at", authorize({ roomPlayback: true, capability: "player.control" }), async (req, res) => {
    try {
      const bot: BotInstance = (req as any).bot;
      const { index } = req.body;
      if (!Number.isSafeInteger(index) || index < 0) {
        res.status(400).json({ error: "index must be a non-negative integer" });
        return;
      }
      const result = await bot.runExclusive(async () => {
        const queue = bot.getQueueManager();
        const song = queue.playAt(index);
        if (!song) {
          return { status: 400 as const, body: { error: "Invalid queue index" } };
        }
        const player = bot.getPlayer();
        bot.listening?.finish("skipped");
        player.stop(true);
        player.resetFailures();
        const session = player.getPlaybackSessionId();
        bot.emit("stateChange");
        let reason: string | undefined;
        const ok = await bot.resolveAndPlay(song, failure => { reason = failure.message; });
        if (!ok) {
          if (queue.current() === song && player.getPlaybackSessionId() === session) player.stop();
          return { body: { ok: false, message: whyUnplayable(song, reason) } };
        }
        return { body: { ok: true, message: `Now playing: ${song.name} - ${song.artist}` } };
      });
      if (result.status) {
        res.status(result.status).json(result.body);
        return;
      }
      res.json(result.body);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post("/:botId/playlist", authorize({ roomPlayback: true, capability: "player.queue" }), async (req, res) => {
    try {
      const bot = (req as any).bot;
      const { playlistId, platform } = req.body;
      if (rejectDisabledSource(res, bot, platform)) return;
      const targetArg = platform === "subsonic" ? `id:${playlistId}` : String(playlistId ?? "");
      const cmd = buildCommand("playlist", targetArg, platform);
      const response = await bot.executeCommand(cmd, undefined, requesterName(req), requesterKey(req));
      res.json({ message: response });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post("/:botId/play-playlist", authorize({ roomPlayback: true, capability: "player.control", guestFlag: "playCollection" }), async (req, res) => {
    try {
      const bot = (req as any).bot;
      const { playlistId, platform } = req.body;
      if (rejectDisabledSource(res, bot, platform)) return;
      const provider = providerFor(bot, platform);

      const songs = await provider.getPlaylistSongs(playlistId);
      if (songs.length === 0) {
        res.json({ ok: false, message: "Playlist is empty" });
        return;
      }

      res.json(await startCollection(bot, songs, provider.platform, requesterName(req), songs.length, requesterKey(req)));
    } catch (err) {
      const error = musicRequestError(err);
      logger.error({ err: error }, "Play playlist failed");
      res.status(500).json({ error: error.message });
    }
  });

  router.post("/:botId/play-album", authorize({ roomPlayback: true, capability: "player.control", guestFlag: "playCollection" }), async (req, res) => {
    try {
      const bot = (req as any).bot;
      const { albumId, platform } = req.body;
      if (rejectDisabledSource(res, bot, platform)) return;
      const provider = providerFor(bot, platform);

      const songs = await provider.getAlbumSongs(albumId);
      if (songs.length === 0) {
        res.json({ ok: false, message: "Album is empty" });
        return;
      }

      res.json(await startCollection(bot, songs, provider.platform, requesterName(req), songs.length, requesterKey(req)));
    } catch (err) {
      const error = musicRequestError(err);
      logger.error({ err: error }, "play-album failed");
      res.status(500).json({ error: error.message });
    }
  });

  router.post("/:botId/play-artist", authorize({ roomPlayback: true, capability: "player.control", guestFlag: "playCollection" }), async (req, res) => {
    try {
      const bot = (req as any).bot;
      const { artistId, platform } = req.body;
      if (!artistId) {
        res.status(400).json({ error: "artistId is required" });
        return;
      }
      if (rejectDisabledSource(res, bot, platform)) return;
      const provider = providerFor(bot, platform);
      if (typeof provider.getArtistSongs !== "function") {
        res.status(501).json({ error: "Not supported by this provider" });
        return;
      }
      const fetchPage = provider.getArtistAllSongs?.bind(provider);

      const songs = fetchPage
        ? await collectArtistSongs(fetchPage, artistId)
        : await provider.getArtistSongs(artistId, 50);
      if (songs.length === 0) {
        res.json({ ok: false, message: "No playable songs found for this artist." });
        return;
      }

      res.json(await startCollection(bot, songs, provider.platform, requesterName(req), songs.length, requesterKey(req)));
    } catch (err) {
      const error = musicRequestError(err);
      logger.error({ err: error }, "play-artist failed");
      res.status(500).json({ error: error.message });
    }
  });

  router.post("/:botId/play-song", authorize({ roomPlayback: true, capability: "player.control" }), async (req, res) => {
    try {
      const bot: BotInstance = (req as any).bot;
      const song = queueSong(req.body.song);
      if (!song || !song.id || !song.platform) {
        res.status(400).json({ error: "song object with id and platform is required" });
        return;
      }
      if (rejectDisabledSource(res, bot, song.platform)) return;
      const body = await bot.runExclusive(async () => {
        let errorMessage = whyUnplayable(song);
        const ok = await bot.playSingleSong({ ...song }, requesterName(req), (failure, currentTrackContinues) => {
          errorMessage = currentTrackContinues
            ? `Could not restart "${song.name || song.id}". The current track is still playing: ${failure.message}`
            : whyUnplayable(song, failure.message);
        }, requesterKey(req));
        return ok
          ? { ok: true, message: `Now playing: ${song.name || "Unknown"} - ${song.artist || "Unknown"}` }
          : { ok: false, message: errorMessage };
      });
      res.json(body);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post("/:botId/play-next-song", authorize({ roomPlayback: true, capability: "player.control", guestFlag: "playNext" }), async (req, res) => {
    try {
      const bot = (req as any).bot;
      const song = queueSong(req.body.song);
      if (!song || !song.id || !song.platform) {
        res.status(400).json({ error: "song object with id and platform is required" });
        return;
      }
      if (rejectDisabledSource(res, bot, song.platform)) return;
      const body = await bot.runExclusive(async () => {
        const queue = bot.getQueueManager();
        const wasIdle = isBotIdle(bot);
        const insertedAt =
          queue.getCurrentIndex() < 0 ? queue.size() : queue.getCurrentIndex() + 1;
        queue.addNext(withQueueRequester(song, requesterName(req), requesterKey(req)));

        if (wasIdle) {
          queue.playAt(insertedAt);
          bot.getPlayer().resetFailures();
          let reason: string | undefined;
          const ok = await bot.resolveAndPlay(queue.current()!, (failure: PlayFailure) => { reason = failure.message; });
          if (!ok) {
            bot.emit?.("stateChange");
            return { ok: false, message: whyUnplayable(song, reason) };
          }
          return { ok: true, message: `Now playing: ${song.name || "Unknown"} - ${song.artist || "Unknown"}` };
        }

        bot.emit?.("stateChange");
        return { ok: true, message: `Up next: ${song.name || "Unknown"} - ${song.artist || "Unknown"}` };
      });
      res.json(body);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post("/:botId/play-now-song", authorize({ roomPlayback: true, capability: "player.control", guestFlag: "playNow" }), async (req, res) => {
    try {
      const bot = (req as any).bot;
      const song = queueSong(req.body.song);
      if (!song || !song.id || !song.platform) {
        res.status(400).json({ error: "song object with id and platform is required" });
        return;
      }
      if (rejectDisabledSource(res, bot, song.platform)) return;
      const body = await bot.runExclusive(async () => {
        const requested = withQueueRequester(song, requesterName(req), requesterKey(req));
        let reason: string | undefined;
        // Resolve the audio URL BEFORE mutating queue/currentIndex (matching playSingleSong)
        // so failed resolution never desyncs current track UI from audible playback.
        const ok = await bot.resolveAndPlay(
          requested,
          (failure: PlayFailure) => { reason = failure.message; },
          () => {
            const queue = bot.getQueueManager();
            const insertedAt =
              queue.getCurrentIndex() < 0 ? queue.size() : queue.getCurrentIndex() + 1;
            queue.addNext(requested);
            queue.playAt(insertedAt);
            bot.getPlayer().resetFailures();
          },
        );
        if (!ok) {
          return { ok: false, message: whyUnplayable(song, reason) };
        }
        return { ok: true, message: `Now playing: ${song.name || "Unknown"} - ${song.artist || "Unknown"}` };
      });
      res.json(body);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post("/:botId/add-song", authorize({ roomPlayback: true, capability: "player.queue", guestFlag: "addToQueue" }), async (req, res) => {
    try {
      const bot: BotInstance = (req as any).bot;
      const song = queueSong(req.body.song);
      if (!song || !song.id || !song.platform) {
        res.status(400).json({ error: "song object with id and platform is required" });
        return;
      }
      if (rejectDisabledSource(res, bot, song.platform)) return;
      const body = await bot.runExclusive(async () => {
        const queue = bot.getQueueManager();
        const wasIdle = isBotIdle(bot);
        const index = queue.add(withQueueRequester(song, requesterName(req), requesterKey(req)));

        if (wasIdle) {
          const added = queue.playAt(index)!;
          bot.getPlayer().resetFailures();
          let reason: string | undefined;
          const ok = await bot.resolveAndPlay(added, failure => { reason = failure.message; });
          if (!ok) {
            bot.emit?.("stateChange");
            return { ok: false, message: `Added to queue, but ${whyUnplayable(added, reason)}` };
          }
          return { ok: true, message: `Now playing: ${song.name || "Unknown"} - ${song.artist || "Unknown"}` };
        }

        bot.emit?.("stateChange");
        return { ok: true, message: `Added to queue: ${song.name || "Unknown"} - ${song.artist || "Unknown"} (position ${index + 1})` };
      });
      res.json(body);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post("/:botId/add-by-id", authorize({ roomPlayback: true, capability: "player.queue", guestFlag: "addToQueue" }), async (req, res) => {
    try {
      const bot = (req as any).bot;
      const { songId, platform } = req.body;
      if (rejectDisabledSource(res, bot, platform)) return;
      const provider = providerFor(bot, platform);

      const song = await provider.getSongDetail(songId);
      if (!song) {
        res.json({ ok: false, message: "Song not found" });
        return;
      }

      const body = await bot.runExclusive(async () => {
        const queue = bot.getQueueManager();
        const wasIdle = isBotIdle(bot);
        const index = queue.add(withQueueRequester({ ...song, platform: provider.platform }, requesterName(req), requesterKey(req)));
        if (wasIdle) {
          const added = queue.playAt(index)!;
          bot.getPlayer().resetFailures();
          let reason: string | undefined;
          const ok = await bot.resolveAndPlay(added, (failure: PlayFailure) => { reason = failure.message; });
          if (!ok) {
            bot.emit?.("stateChange");
            return { ok: false, message: `Added to queue, but ${whyUnplayable(added, reason)}` };
          }
          return { ok: true, message: `Now playing: ${song.name} - ${song.artist}` };
        }
        bot.emit?.("stateChange");
        return { ok: true, message: `Added: ${song.name} - ${song.artist} (position ${index + 1})` };
      });
      res.json(body);
    } catch (err) {
      res.status(500).json({ error: musicRequestError(err).message });
    }
  });

  router.get("/:botId/profile", (req, res) => {
    const bot = (req as any).bot;
    res.json(bot.getProfileManager().getConfig());
  });

  router.put("/:botId/profile", authorize({ capability: "bot.manage" }), (req, res) => {
    try {
      const bot = (req as any).bot;
      const pm = bot.getProfileManager();
      pm.updateConfig(req.body);
      if (database) {
        database.saveProfileConfig(bot.id, pm.getConfig());
      }
      res.json(pm.getConfig());
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get("/:botId/history", (req, res) => {
    if (!database) {
      res.json({ history: [] });
      return;
    }
    const limit = parseInt(req.query.limit as string) || 50;
    const records = database.getPlayHistory(req.params.botId, limit);
    const bot = botManager.getBot(req.params.botId);
    let localProvider: { hasSong?: (id: string) => boolean } | undefined;
    try {
      localProvider = bot?.getProviderFor?.("local") as { hasSong?: (id: string) => boolean } | undefined;
    } catch {
      localProvider = undefined;
    }
    const visible = typeof localProvider?.hasSong === "function"
      ? records.filter((r) => r.platform !== "local" || localProvider!.hasSong!(r.songId))
      : records;
    const history = visible.map((r) => ({
      rowId: r.id,
      id: r.songId,
      name: r.songName,
      artist: r.artist,
      album: r.album,
      duration: r.duration ?? 0,
      coverUrl: r.coverUrl,
      platform: r.platform,
      playedAt: r.playedAt,
      requestedBy: r.requestedBy,
    }));
    res.json({ history });
  });

  router.delete(
    "/:botId/history/:rowId",
    authorize({ capability: "player.queue", guestFlag: "removeClear" }),
    (req, res) => {
      if (!database) {
        res.status(404).json({ error: "history unavailable" });
        return;
      }
      const rowId = Number(req.params.rowId);
      if (!/^\d+$/.test(req.params.rowId) || !isHistoryRowId(rowId)) {
        res.status(400).json({ error: "invalid rowId" });
        return;
      }
      const deleted = database.deletePlayHistory(req.params.botId, [rowId]);
      if (deleted > 0) {
        botManager.getBot(req.params.botId)?.cleanupQueuedLocalSongs?.("history_deleted");
      }
      res.json({ deleted });
    }
  );

  router.delete(
    "/:botId/history",
    authorize({ capability: "player.queue", guestFlag: "removeClear" }),
    (req, res) => {
      if (!database) {
        res.status(404).json({ error: "history unavailable" });
        return;
      }
      const body = (req.body ?? {}) as { ids?: unknown; all?: unknown };
      if (body.all === true && body.ids === undefined) {
        const deleted = database.clearPlayHistory(req.params.botId);
        const bot = botManager.getBot(req.params.botId);
        bot?.listening?.clearRecap();
        if (deleted > 0) bot?.cleanupQueuedLocalSongs?.("history_deleted");
        res.json({ deleted });
        return;
      }
      const { ids } = body;
      if (body.all !== undefined || !Array.isArray(ids) || ids.length === 0 ||
          ids.length > MAX_HISTORY_DELETE_BATCH || !ids.every(isHistoryRowId)) {
        res.status(400).json({ error: "Provide 1 to 500 history IDs or all:true" });
        return;
      }
      const deleted = database.deletePlayHistory(req.params.botId, ids);
      if (deleted > 0) {
        botManager.getBot(req.params.botId)?.cleanupQueuedLocalSongs?.("history_deleted");
      }
      res.json({ deleted });
    }
  );

  return router;
}
