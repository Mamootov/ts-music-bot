import { Router } from "express";
import type { BotDatabase } from "../../data/database.js";
import type { Logger } from "../../logger.js";

export function createFavoritesRouter(database: BotDatabase, logger: Logger): Router {
  const router = Router();

  // GET /api/favorites — list all favorites for the current user
  router.get("/", (req, res) => {
    const userId = req.user!.id;
    const favorites = database.getFavorites(userId);
    res.json({ favorites });
  });

  // POST /api/favorites — add a favorite playlist
  router.post("/", (req, res) => {
    const userId = req.user!.id;
    const { platform, playlistId, name, coverUrl, songCount } = req.body ?? {};
    if (!platform || !playlistId || !name) {
      res.status(400).json({ error: "platform, playlistId, name are required" });
      return;
    }
    try {
      database.addFavorite(userId, {
        platform,
        playlistId,
        name,
        coverUrl: coverUrl ?? "",
        songCount: songCount ?? 0,
      });
      logger.info({ userId, platform, playlistId, name }, "Playlist favorited");
      res.json({ success: true });
    } catch (err: unknown) {
      const e = err as { code?: string };
      if (e?.code === "SQLITE_CONSTRAINT_UNIQUE") {
        res.status(409).json({ error: "already favorited" });
        return;
      }
      logger.error({ err }, "Failed to add favorite");
      res.status(500).json({ error: "internal error" });
    }
  });

  // GET /api/favorites/tracks — list all favorite tracks for the current user
  router.get("/tracks", (req, res) => {
    const userId = req.user!.id;
    const tracks = database.getFavoriteTracks(userId);
    res.json({ tracks });
  });

  // POST /api/favorites/tracks — add a favorite track
  router.post("/tracks", (req, res) => {
    const userId = req.user!.id;
    const { platform, songId, name, artist, album, duration, coverUrl } = req.body ?? {};
    if (
      typeof platform !== "string" || !platform.trim() ||
      typeof songId !== "string" || !songId.trim() ||
      typeof name !== "string" || !name.trim()
    ) {
      res.status(400).json({ error: "platform, songId, and name are required" });
      return;
    }
    try {
      const track = database.addFavoriteTrack(userId, {
        platform: platform.trim(),
        songId: songId.trim(),
        name: name.trim(),
        artist: typeof artist === "string" ? artist : "",
        album: typeof album === "string" ? album : "",
        duration: typeof duration === "number" && Number.isFinite(duration) && duration > 0 ? duration : 0,
        coverUrl: typeof coverUrl === "string" ? coverUrl : "",
      });
      logger.info({ userId, platform, songId, name }, "Track favorited");
      res.json({ success: true, track });
    } catch (err: unknown) {
      const e = err as { code?: string };
      if (e?.code === "SQLITE_CONSTRAINT_UNIQUE") {
        res.status(409).json({ error: "already favorited" });
        return;
      }
      logger.error({ err }, "Failed to add favorite track");
      res.status(500).json({ error: "internal error" });
    }
  });

  // DELETE /api/favorites/tracks — remove a favorite track by platform + songId
  router.delete("/tracks", (req, res) => {
    const userId = req.user!.id;
    const rawPlatform = typeof req.query.platform === "string" ? req.query.platform : req.body?.platform;
    const rawSongId = typeof req.query.songId === "string" ? req.query.songId : req.body?.songId;
    const platform = typeof rawPlatform === "string" ? rawPlatform.trim() : "";
    const songId = typeof rawSongId === "string" ? rawSongId.trim() : "";
    if (!platform || !songId) {
      res.status(400).json({ error: "platform and songId are required" });
      return;
    }
    const removed = database.removeFavoriteTrack(userId, songId, platform);
    if (!removed) {
      res.status(404).json({ error: "favorite track not found" });
      return;
    }
    logger.info({ userId, platform, songId }, "Track unfavorited");
    res.json({ success: true });
  });

  // DELETE /api/favorites/tracks/:id — remove a favorite track owned by the current user
  router.delete("/tracks/:id", (req, res) => {
    const userId = req.user!.id;
    const favId = parseInt(req.params.id, 10);
    if (!/^\d+$/.test(req.params.id) || isNaN(favId)) {
      res.status(400).json({ error: "invalid id" });
      return;
    }
    const removed = database.removeFavoriteTrackById(userId, favId);
    if (!removed) {
      res.status(404).json({ error: "favorite track not found" });
      return;
    }
    logger.info({ userId, favId }, "Track unfavorited");
    res.json({ success: true });
  });

  // GET /api/favorites/check?platform=youtube&playlistId=xxx — check favorite status
  router.get("/check", (req, res) => {
    const userId = req.user!.id;
    const { platform, playlistId } = req.query;
    if (typeof platform !== "string" || typeof playlistId !== "string") {
      res.status(400).json({ error: "platform and playlistId required" });
      return;
    }
    const favorited = database.isFavorited(userId, playlistId, platform);
    res.json({ favorited });
  });

  // DELETE /api/favorites/:id — remove a favorite owned by the current user
  router.delete("/:id", (req, res) => {
    const userId = req.user!.id;
    const favId = parseInt(req.params.id, 10);
    if (isNaN(favId)) {
      res.status(400).json({ error: "invalid id" });
      return;
    }
    const favorites = database.getFavorites(userId);
    const fav = favorites.find((f) => f.id === favId);
    if (!fav) {
      res.status(404).json({ error: "favorite not found" });
      return;
    }
    database.removeFavorite(userId, fav.playlistId, fav.platform);
    logger.info({ userId, playlistId: fav.playlistId, platform: fav.platform }, "Playlist unfavorited");
    res.json({ success: true });
  });

  return router;
}
