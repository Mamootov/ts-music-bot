import express, { Router, type Response } from "express";
import { SongUrlUnavailable, type MusicProvider, type Song, type Album, type SearchResult } from "../../music/provider.js";
import { musicRequestError } from "../../music/request-error.js";
import { isSubsonicQuality, type SubsonicProvider } from "../../music/subsonic.js";
import type { Logger } from "../../logger.js";
import { isProviderEnabled, defaultPlatform, saveConfig, type BotConfig } from "../../data/config.js";
import { getFfmpegStatus } from "../../audio/player.js";
import type { YtDlpRunner } from "../../music/ytdlp.js";
import { parsePurePlaylistRef, parseSongRef, parseSpotifyRef } from "../../bot/song-ref.js";
import { SpotifyBridge, spotifyTrackToSong } from "../../music/spotify-bridge.js";
import { requirePermission } from "../middleware/requirePermission.js";
import { requireNotGuest } from "../middleware/requireNotGuest.js";
import { authorize } from "../middleware/authorize.js";

/**
 * Body cap for a local upload. express.raw buffers the whole body in memory,
 * so this is also the peak RAM one upload can cost — raised from 200mb for
 * video (#149), which is far bigger than audio for the same song, but kept
 * well short of "any video file at all" for that reason. Only the audio track
 * survives to disk.
 */
export const LOCAL_UPLOAD_LIMIT = "500mb";

export function createLocalUploadBody(limit: string): express.RequestHandler {
  const raw = express.raw({
    type: ["audio/*", "video/*", "application/octet-stream"],
    limit,
  });
  return (req, res, next) => {
    raw(req, res, (err?: unknown) => {
      if (!err) {
        next();
        return;
      }
      const e = err as { type?: string; status?: number };
      if (e?.type === "entity.too.large" || e?.status === 413) {
        res.status(413).json({ error: `File too large. Maximum size is ${limit}.` });
        return;
      }
      next(err);
    });
  };
}

const localUploadBody = createLocalUploadBody(LOCAL_UPLOAD_LIMIT);

const UNIFIED_SEARCH_TIMEOUT_MS = 8_000;
const PROXIED_UNIFIED_SEARCH_TIMEOUT_MS = 18_000;
const SEARCH_TIMEOUT = Symbol("search timeout");

async function searchWithDeadline(
  search: () => Promise<SearchResult>,
  timeoutMs: number,
): Promise<{
  status: "success" | "timeout" | "error" | "proxy_error";
  elapsedMs: number;
  result?: SearchResult;
}> {
  const started = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const elapsedMs = () => Math.round(performance.now() - started);
  try {
    const result = await Promise.race([
      new Promise<typeof SEARCH_TIMEOUT>((resolve) => {
        timer = setTimeout(() => resolve(SEARCH_TIMEOUT), timeoutMs);
      }),
      search(),
    ]);
    if (result === SEARCH_TIMEOUT) return { status: "timeout", elapsedMs: elapsedMs() };
    return { status: "success", elapsedMs: elapsedMs(), result };
  } catch (err) {
    if (err instanceof SongUrlUnavailable && err.failure.code === "proxy_error") {
      return { status: "proxy_error", elapsedMs: elapsedMs() };
    }
    const code = (err as { code?: unknown } | null)?.code;
    if (code === "proxy_error") {
      return { status: "proxy_error", elapsedMs: elapsedMs() };
    }
    const status = code === "ECONNABORTED" || code === "ETIMEDOUT" ? "timeout" : "error";
    return { status, elapsedMs: elapsedMs() };
  } finally {
    clearTimeout(timer);
  }
}

export interface MusicRouterOptions {
  youtubeProvider: MusicProvider;
  soundcloudProvider?: MusicProvider;
  streamProvider?: MusicProvider;
  localProvider?: MusicProvider;
  jellyfinProvider?: MusicProvider;
  subsonicProvider?: MusicProvider & Pick<SubsonicProvider, "getCover" | "getLatestAlbums">;
  spotifyBridge?: SpotifyBridge;
  ytDlpRunner?: Pick<YtDlpRunner, "getStatus">;
  unifiedSearchTimeoutMs?: number;
  logger: Logger;
  config?: BotConfig;
  configPath?: string;
}

export function createMusicRouter(options: MusicRouterOptions): Router {
  const {
    youtubeProvider,
    soundcloudProvider,
    streamProvider,
    localProvider,
    jellyfinProvider,
    subsonicProvider,
    spotifyBridge,
    ytDlpRunner,
    unifiedSearchTimeoutMs,
    logger,
    config,
    configPath,
  } = options;

  const router = Router();

  function isLocalAudioEnabled(): boolean {
    return config?.localAudioEnabled !== false;
  }

  function getProvider(platform?: string): MusicProvider | undefined {
    if (!platform || platform === "youtube") return youtubeProvider;
    if (platform === "soundcloud") return soundcloudProvider;
    if (platform === "stream") return streamProvider;
    if (platform === "local") return localProvider;
    if (platform === "jellyfin") return jellyfinProvider;
    if (platform === "subsonic") return subsonicProvider;
    return undefined;
  }

  /**
   * Provider gating for user-supplied platform params. No platform -> the
   * configured default (youtube by default). A disabled platform gets a 400
   * and null back. Without a config (unit-test routers), non-Subsonic
   * configured providers stay enabled.
   */
  function resolveProvider(platform: unknown, res: Response): MusicProvider | null {
    const requested = typeof platform === "string" && platform ? platform : undefined;
    const target = requested ?? (config ? defaultPlatform(config) : "youtube");
    if (config ? !isProviderEnabled(config, target) : target === "subsonic") {
      res.status(400).json({ error: `Source "${target}" is disabled in settings.` });
      return null;
    }
    const provider = getProvider(target);
    if (!provider) {
      res.status(501).json({ error: `Source "${target}" is not configured.` });
      return null;
    }
    return provider;
  }

  router.post(
    "/local/upload",
    authorize({ capability: "player.queue", guestFlag: "uploadLocalAudio" }),
    (_req, res, next) => {
      if (!isLocalAudioEnabled()) {
        res.status(403).json({ error: "Local audio playback is disabled in settings." });
        return;
      }
      next();
    },
    localUploadBody,
    async (req, res) => {
      try {
        if (!localProvider) {
          res.status(501).json({ error: "Local upload is not configured" });
          return;
        }
        const uploadCapable = localProvider as MusicProvider & {
          uploadAudio?: (input: { buffer: Buffer; originalName: string; mimeType?: string }) => Promise<unknown>;
        };
        if (typeof uploadCapable.uploadAudio !== "function") {
          res.status(501).json({ error: "Local upload is not supported" });
          return;
        }
        if (!Buffer.isBuffer(req.body)) {
          res.status(400).json({ error: "raw audio body is required" });
          return;
        }
        const headerName = req.header("x-filename") || req.header("x-file-name") || "audio";
        let originalName = headerName;
        try {
          originalName = decodeURIComponent(headerName);
        } catch {
          // Keep the raw header value if it is not URI encoded.
        }
        const song = await uploadCapable.uploadAudio({
          buffer: req.body,
          originalName,
          mimeType: req.header("content-type") || undefined,
        });
        res.json({ song });
      } catch (err) {
        logger.warn({ err }, "Local audio upload failed");
        res.status(400).json({ error: (err as Error).message });
      }
    },
  );

  router.get("/local/list", async (_req, res) => {
    if (!isLocalAudioEnabled()) {
      res.status(403).json({ error: "Local audio playback is disabled in settings." });
      return;
    }
    if (!localProvider) {
      res.json({ songs: [] });
      return;
    }
    try {
      const listable = localProvider as MusicProvider & { listSongs?: () => Song[] };
      const songs =
        typeof listable.listSongs === "function"
          ? listable.listSongs()
          : (await localProvider.search("", 200, 0)).songs;
      res.json({ songs });
    } catch (err) {
      logger.warn({ err }, "Failed to list local audio files");
      res.status(500).json({ error: "Failed to list local audio files" });
    }
  });

  router.post("/resolve-url", async (req, res) => {
    const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";
    if (!rawUrl) {
      res.status(400).json({ error: "url is required" });
      return;
    }

    const spotifyRef = parseSpotifyRef(rawUrl);
    if (spotifyRef) {
      const playbackPlatform = !config || isProviderEnabled(config, "youtube")
        ? "youtube"
        : soundcloudProvider && isProviderEnabled(config, "soundcloud")
          ? "soundcloud"
          : null;
      if (!playbackPlatform) {
        res.status(403).json({
          error: "Spotify links require YouTube or SoundCloud to be enabled in settings.",
        });
        return;
      }
      const bridge = spotifyBridge ?? new SpotifyBridge();
      try {
        const resolved = await bridge.resolve(spotifyRef);
        const songs = resolved.tracks.map((track) => spotifyTrackToSong(track, playbackPlatform));
        res.json({
          platform: playbackPlatform,
          isPlaylist: resolved.kind !== "track",
          sourceKind: resolved.kind,
          collectionName: resolved.name,
          song: songs[0],
          songs,
        });
      } catch (err) {
        if (err instanceof SongUrlUnavailable) {
          const status = err.failure.code === "not_found"
            ? 404
            : err.failure.code === "unsupported_url"
              ? 400
              : 502;
          res.status(status).json({ error: err.failure.message, code: err.failure.code });
          return;
        }
        res.status(500).json({ error: musicRequestError(err).message });
      }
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
    const provider = resolveProvider(targetPlatform, res);
    if (!provider) return;

    try {
      if (playlistRef) {
        const songs = await provider.getPlaylistSongs(playlistRef.id);
        if (songs.length === 0) {
          res.status(404).json({ error: `No playable tracks found in playlist: ${rawUrl}` });
          return;
        }
        res.json({
          platform: targetPlatform,
          isPlaylist: true,
          song: songs[0],
          songs,
        });
        return;
      }

      const resolvable = provider as MusicProvider & {
        resolveUrl?: (url: string) => Promise<{ songs: Song[]; isPlaylist: boolean }>;
      };
      if (targetPlatform === "stream" && typeof resolvable.resolveUrl === "function") {
        const resolved = await resolvable.resolveUrl(songRef!.id);
        if (!resolved.songs.length) {
          res.status(400).json({
            error: `Unsupported URL or no playable audio stream found: ${rawUrl}`,
          });
          return;
        }
        res.json({
          platform: targetPlatform,
          isPlaylist: resolved.isPlaylist,
          song: resolved.songs[0],
          songs: resolved.songs,
        });
        return;
      }

      const song = await provider.getSongDetail(songRef!.id);
      if (!song) {
        res.status(404).json({ error: `Track not found for URL: ${rawUrl}` });
        return;
      }
      const normalized = { ...song, platform: provider.platform };
      res.json({
        platform: targetPlatform,
        isPlaylist: false,
        song: normalized,
        songs: [normalized],
      });
    } catch (err) {
      if (err instanceof SongUrlUnavailable) {
        const status =
          err.failure.code === "unsupported_url"
            ? 400
            : err.failure.code === "not_found"
              ? 404
              : err.failure.code === "ytdlp_missing" || err.failure.code === "ffmpeg_missing"
                ? 503
                : 502;
        res.status(status).json({ error: err.failure.message, code: err.failure.code });
        return;
      }
      const error = musicRequestError(err);
      logger.warn({ err: error }, "URL resolution failed");
      res.status(502).json({ error: error.message });
    }
  });

  router.get("/search", async (req, res) => {
    try {
      const { q, platform, limit, offset } = req.query;
      if (!q) {
        res.status(400).json({ error: "q (query) is required" });
        return;
      }
      if (platform === "local" && !isLocalAudioEnabled()) {
        res.json({ songs: [], playlists: [], albums: [] });
        return;
      }
      const provider = resolveProvider(platform, res);
      if (!provider) return;
      const parsedOffset = Math.max(0, parseInt(offset as string) || 0);
      const result = await provider.search(
        q as string,
        parseInt(limit as string) || 20,
        parsedOffset,
      );
      res.json(result);
    } catch (err) {
      const error = musicRequestError(err);
      logger.error({ err: error }, "Search failed");
      res.status(500).json({ error: error.message });
    }
  });

  router.get("/search/all", async (req, res) => {
    try {
      const { q, limit, sources } = req.query;
      if (typeof q !== "string" || !q) {
        res.status(400).json({ error: "q (query) is required" });
        return;
      }
      const parsedLimit = parseInt(limit as string) || 20;
      const providers = {
        youtube: youtubeProvider,
        soundcloud: soundcloudProvider,
        local: localProvider,
        jellyfin: jellyfinProvider,
        subsonic: subsonicProvider,
      };
      const selected = typeof sources === "string" ? sources.split(",").map((name) => name.trim()) : undefined;
      if (sources !== undefined && (!selected || selected.some((name) => !Object.hasOwn(providers, name)))) {
        res.status(400).json({ error: "sources must list unified search platforms" });
        return;
      }
      const enabled = (platform: string) => config ? isProviderEnabled(config, platform) : platform !== "subsonic";
      const searchDeadlineMs =
        unifiedSearchTimeoutMs ??
        (config?.proxy?.enabled ? PROXIED_UNIFIED_SEARCH_TIMEOUT_MS : UNIFIED_SEARCH_TIMEOUT_MS);
      const results = await Promise.all(Object.entries(providers).map(async ([platform, provider]) => {
        if (!provider || !enabled(platform) || (selected && !selected.includes(platform))) return null;
        const { result, status, elapsedMs } = await searchWithDeadline(
          () => provider.search(q, parsedLimit, 0, { reportFailures: true }),
          searchDeadlineMs,
        );
        const supportsArtists = platform === "subsonic";
        const supportsCollections = supportsArtists || platform === "jellyfin";
        const songs = result?.songs ?? [];
        const albums = supportsCollections ? result?.albums ?? [] : [];
        const playlists = supportsCollections ? result?.playlists ?? [] : [];
        const artists = supportsArtists ? result?.artists ?? [] : [];
        const counts = { songs: songs.length, albums: albums.length, playlists: playlists.length, artists: artists.length };
        return { songs, albums, playlists, artists, source: { platform, status, elapsedMs, counts } };
      }));
      const searched = results.filter((result) => result !== null);
      res.json({
        songs: searched.flatMap((result) => result.songs),
        albums: searched.flatMap((result) => result.albums),
        playlists: searched.flatMap((result) => result.playlists),
        artists: searched.flatMap((result) => result.artists),
        sources: searched.map((result) => result.source),
      });
    } catch (err) {
      const error = musicRequestError(err);
      logger.error({ err: error }, "Unified search failed");
      res.status(500).json({ error: error.message });
    }
  });

  router.get("/song/:id", async (req, res) => {
    try {
      if (req.query.platform === "local" && !isLocalAudioEnabled()) {
        res.status(403).json({ error: "Local audio playback is disabled in settings." });
        return;
      }
      const provider = resolveProvider(req.query.platform, res);
      if (!provider) return;
      const song = await provider.getSongDetail(req.params.id);
      if (!song) {
        res.status(404).json({ error: "Song not found" });
        return;
      }
      res.json(song);
    } catch (err) {
      res.status(500).json({ error: musicRequestError(err).message });
    }
  });

  router.get("/playlist/:id", async (req, res) => {
    try {
      const provider = resolveProvider(req.query.platform, res);
      if (!provider) return;
      const songs = await provider.getPlaylistSongs(req.params.id);
      res.json({ songs });
    } catch (err) {
      res.status(500).json({ error: musicRequestError(err).message });
    }
  });

  router.get("/recommend/playlists", async (req, res) => {
    try {
      const provider = resolveProvider(req.query.platform, res);
      if (!provider) return;
      const playlists = await provider.getRecommendPlaylists();
      res.json({ playlists });
    } catch (err) {
      res.status(500).json({ error: musicRequestError(err).message });
    }
  });

  router.get("/album/:id", async (req, res) => {
    try {
      const provider = resolveProvider(req.query.platform, res);
      if (!provider) return;
      const songs = await provider.getAlbumSongs(req.params.id);
      res.json({ songs });
    } catch (err) {
      res.status(500).json({ error: musicRequestError(err).message });
    }
  });

  router.get("/lyrics/:id", async (req, res) => {
    try {
      const provider = resolveProvider(req.query.platform, res);
      if (!provider) return;
      const lyrics = await provider.getLyrics(req.params.id);
      res.json({ lyrics });
    } catch (err) {
      res.status(500).json({ error: musicRequestError(err).message });
    }
  });

  router.get("/artist/:id", async (req, res) => {
    try {
      const provider = resolveProvider(req.query.platform, res);
      if (!provider) return;
      if (!provider.getArtistDetail) {
        res.status(501).json({ error: "Not supported by this provider" });
        return;
      }
      const [artist, songs, albums] = await Promise.all([
        provider.getArtistDetail(req.params.id).catch(() => null),
        provider.getArtistSongs
          ? provider.getArtistSongs(req.params.id).catch(() => [] as Song[])
          : Promise.resolve([] as Song[]),
        provider.getArtistAlbums
          ? provider.getArtistAlbums(req.params.id).catch(() => [] as Album[])
          : Promise.resolve([] as Album[]),
      ]);
      if (!artist) {
        res.status(404).json({ error: "Artist not found" });
        return;
      }
      res.json({ artist, songs, albums });
    } catch (err) {
      res.status(500).json({ error: musicRequestError(err).message });
    }
  });

  router.get("/user/playlists", requireNotGuest, async (req, res) => {
    try {
      const provider = resolveProvider(req.query.platform, res);
      if (!provider) return;
      if (!provider.getUserPlaylists) {
        res.status(501).json({ error: "Not supported by this provider" });
        return;
      }
      const playlists = await provider.getUserPlaylists();
      res.json({ playlists });
    } catch (err) {
      const error = musicRequestError(err);
      logger.error({ err: error }, "Get user playlists failed");
      res.status(500).json({ error: error.message });
    }
  });

  router.get("/playlist/:id/detail", async (req, res) => {
    try {
      const provider = resolveProvider(req.query.platform, res);
      if (!provider) return;
      if (!provider.getPlaylistDetail) {
        res.status(501).json({ error: "Not supported by this provider" });
        return;
      }
      const detail = await provider.getPlaylistDetail(req.params.id);
      if (!detail) {
        res.status(404).json({ error: "Playlist not found" });
        return;
      }
      res.json({ playlist: detail });
    } catch (err) {
      const error = musicRequestError(err);
      logger.error({ err: error }, "Get playlist detail failed");
      res.status(500).json({ error: error.message });
    }
  });

  router.get("/providers", async (_req, res) => {
    const ALL_PLATFORMS = [
      "youtube",
      "soundcloud",
      "stream",
      "local",
      "jellyfin",
      "subsonic",
    ] as const;
    const ffmpeg = getFfmpegStatus();
    const ytdlp = ytDlpRunner ? await ytDlpRunner.getStatus() : undefined;
    const ytAuth = ytdlp === undefined && typeof youtubeProvider.getAuthStatus === "function"
      ? await youtubeProvider.getAuthStatus().catch(() => ({ loggedIn: true }))
      : undefined;
    const ytdlpReady = ytdlp ? ytdlp.available : ytAuth?.loggedIn !== false;
    const ytdlpVersion = ytdlp?.version;

    const providers = await Promise.all(
      ALL_PLATFORMS.map(async (platform) => {
        const enabled =
          (platform !== "subsonic" || Boolean(subsonicProvider && config)) &&
          (!config || isProviderEnabled(config, platform));
        if (platform === "youtube" || platform === "soundcloud") {
          const configured = platform === "youtube" ? true : Boolean(soundcloudProvider);
          const available = configured && ytdlpReady;
          const statusMessage = !configured
            ? `${platform === "soundcloud" ? "SoundCloud" : "YouTube"} source is not configured`
            : ytdlpReady
              ? ytdlpVersion
                ? `Ready (yt-dlp ${ytdlpVersion})`
                : "Ready"
              : ytdlp?.hint ?? "yt-dlp not found — run 'npm run setup:ytdlp' or place yt-dlp in bin/";
          return { platform, enabled, available, statusMessage };
        }
        if (platform === "stream" || platform === "local") {
          const configured = platform === "stream" ? Boolean(streamProvider) : Boolean(localProvider);
          const available = (platform === "stream" ? configured : configured) && ffmpeg.available;
          const statusMessage = !configured
            ? `${platform === "stream" ? "Direct stream" : "Local audio"} source is not configured`
            : ffmpeg.available
              ? "Ready"
              : ffmpeg.hint ?? "FFmpeg not found — install FFmpeg on PATH or place it in bin/";
          return { platform, enabled, available, statusMessage };
        }
        const provider = platform === "jellyfin" ? jellyfinProvider : subsonicProvider;
        if (!provider) {
          return {
            platform,
            enabled,
            available: false,
            statusMessage: `${platform === "jellyfin" ? "Jellyfin" : "Subsonic"} is not configured`,
          };
        }
        const auth = typeof provider.getAuthStatus === "function"
          ? await provider.getAuthStatus().catch(() => ({ loggedIn: false }))
          : { loggedIn: false };
        return {
          platform,
          enabled,
          available: Boolean(auth.loggedIn),
          statusMessage: auth.loggedIn
            ? "Connected"
            : `${platform === "jellyfin" ? "Jellyfin" : "Subsonic"} server not configured`,
        };
      }),
    );

    const def = config ? defaultPlatform(config) : "youtube";
    res.json({
      enabled: providers.filter((p) => p.enabled).map((p) => p.platform),
      default: def,
      defaultPlatform: def,
      providers,
    });
  });

  router.get("/subsonic/latest-albums", async (req, res) => {
    if (!resolveProvider("subsonic", res) || !subsonicProvider) return;
    const requested = typeof req.query.limit === "string" ? Number(req.query.limit) : NaN;
    const limit = Number.isSafeInteger(requested) && requested > 0 ? requested : undefined;
    try {
      res.json({ albums: await subsonicProvider.getLatestAlbums(limit) });
    } catch (err) {
      const error = musicRequestError(err);
      logger.error({ err: error }, "Subsonic latest albums failed");
      res.status(502).json({ error: error.message });
    }
  });

  router.get("/subsonic/cover", async (req, res) => {
    if (!resolveProvider("subsonic", res) || !subsonicProvider) return;
    if (typeof req.query.id !== "string") {
      res.sendStatus(400);
      return;
    }
    try {
      const cover = await subsonicProvider.getCover(req.query.id);
      if (!cover) {
        res.sendStatus(404);
        return;
      }
      res
        .set("Cache-Control", "private, max-age=300")
        .set("X-Content-Type-Options", "nosniff")
        .type(cover.contentType)
        .send(cover.data);
    } catch {
      res.sendStatus(502);
    }
  });

  type JellyfinHomeProvider = MusicProvider & {
    getLatestAlbums?: (limit?: number) => Promise<Album[]>;
    getMostPlayed?: (limit?: number) => Promise<Song[]>;
    getFavoriteSongs?: (limit?: number) => Promise<Song[]>;
    getGenres?: (limit?: number) => Promise<{ id: string; name: string }[]>;
    getGenreSongs?: (genreId: string, limit?: number) => Promise<Song[]>;
    getCover?: (itemId: string, tag?: string, maxWidth?: number) => Promise<{ data: Buffer; contentType: string } | null>;
  };
  const jellyfinHome = jellyfinProvider as JellyfinHomeProvider | undefined;

  function jellyfinOrReject(res: Response): JellyfinHomeProvider | null {
    if (!jellyfinHome) {
      res.status(501).json({ error: "Jellyfin provider is not configured" });
      return null;
    }
    if (config && !isProviderEnabled(config, "jellyfin")) {
      res.status(400).json({ error: 'Source "jellyfin" is disabled in settings.' });
      return null;
    }
    return jellyfinHome;
  }

  router.get("/jellyfin/cover", async (req, res) => {
    const p = jellyfinOrReject(res);
    if (!p || typeof p.getCover !== "function") {
      if (p) res.sendStatus(501);
      return;
    }
    const itemId = typeof req.query.itemId === "string" ? req.query.itemId : "";
    const tag = typeof req.query.tag === "string" && req.query.tag ? req.query.tag : undefined;
    if (!itemId) {
      res.sendStatus(400);
      return;
    }
    try {
      const cover = await p.getCover(itemId, tag);
      if (!cover) {
        res.sendStatus(404);
        return;
      }
      res
        .set("Cache-Control", "private, max-age=300")
        .set("X-Content-Type-Options", "nosniff")
        .type(cover.contentType)
        .send(cover.data);
    } catch {
      res.sendStatus(502);
    }
  });

  router.get("/jellyfin/latest-albums", async (req, res) => {
    try {
      const p = jellyfinOrReject(res);
      if (!p) return;
      const limit = parseInt(req.query.limit as string) || 12;
      res.json({ albums: (await p.getLatestAlbums?.(limit)) ?? [] });
    } catch (err) {
      logger.error({ err }, "Jellyfin latest albums failed");
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get("/jellyfin/most-played", async (req, res) => {
    try {
      const p = jellyfinOrReject(res);
      if (!p) return;
      const limit = parseInt(req.query.limit as string) || 12;
      res.json({ songs: (await p.getMostPlayed?.(limit)) ?? [] });
    } catch (err) {
      logger.error({ err }, "Jellyfin most played failed");
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get("/jellyfin/favorites", requireNotGuest, async (req, res) => {
    try {
      const p = jellyfinOrReject(res);
      if (!p) return;
      const limit = parseInt(req.query.limit as string) || 100;
      res.json({ songs: (await p.getFavoriteSongs?.(limit)) ?? [] });
    } catch (err) {
      logger.error({ err }, "Jellyfin favorites failed");
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get("/jellyfin/genres", async (req, res) => {
    try {
      const p = jellyfinOrReject(res);
      if (!p) return;
      const limit = parseInt(req.query.limit as string) || 30;
      res.json({ genres: (await p.getGenres?.(limit)) ?? [] });
    } catch (err) {
      logger.error({ err }, "Jellyfin genres failed");
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get("/jellyfin/genre/:id/songs", async (req, res) => {
    try {
      const p = jellyfinOrReject(res);
      if (!p) return;
      const limit = parseInt(req.query.limit as string) || 100;
      res.json({ songs: (await p.getGenreSongs?.(req.params.id, limit)) ?? [] });
    } catch (err) {
      logger.error({ err }, "Jellyfin genre songs failed");
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get("/quality", requireNotGuest, (_req, res) => {
    res.json({
      local: localProvider?.getQuality() ?? "original",
      jellyfin: jellyfinProvider?.getQuality() ?? config?.audioQuality.jellyfin ?? "direct",
      subsonic: subsonicProvider?.getQuality() ?? config?.audioQuality.subsonic ?? "direct",
    });
  });

  router.post("/quality", requirePermission("quality"), (req, res) => {
    const { quality, platform } = req.body;
    if (platform === "subsonic") {
      if (!config || !isProviderEnabled(config, platform)) {
        res.status(400).json({ error: "Subsonic source is disabled in settings." });
        return;
      }
      if (!isSubsonicQuality(quality)) {
        res.status(400).json({ error: "Invalid Subsonic audio quality option." });
        return;
      }
      if (!subsonicProvider) {
        res.status(501).json({ error: "Subsonic source is not configured." });
        return;
      }
    }
    if (!quality) {
      res.status(400).json({ error: "quality is required" });
      return;
    }
    if ((!platform || platform === "jellyfin") && jellyfinProvider) {
      jellyfinProvider.setQuality(quality);
    }
    if (platform === "subsonic") {
      subsonicProvider?.setQuality(quality);
    }

    if (config && configPath) {
      config.audioQuality = {
        jellyfin: jellyfinProvider?.getQuality() ?? config.audioQuality.jellyfin,
        subsonic: subsonicProvider?.getQuality() ?? config.audioQuality.subsonic,
      };
      try {
        saveConfig(configPath, config);
      } catch (err) {
        logger.warn({ err }, "Failed to persist audio quality");
      }
    }

    logger.info({ quality, platform }, "Audio quality changed");
    res.json({ success: true, quality });
  });

  return router;
}
