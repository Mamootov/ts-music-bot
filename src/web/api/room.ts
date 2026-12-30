import { Router } from "express";
import { getFfmpegStatus } from "../../audio/player.js";
import type { YtDlpRunner } from "../../music/ytdlp.js";
import type { BotManager } from "../../bot/manager.js";
import { isProviderEnabled, type BotConfig } from "../../data/config.js";
import { SHARED_QUEUE_OWNER, type BotDatabase } from "../../data/database.js";
import { readRoomSettings, saveRoomSettings } from "../../data/room-settings.js";
import { APP_VERSION } from "../../version.js";
import { requireAdmin } from "../middleware/requireAdmin.js";
import { requirePermission, requireBotAccess } from "../middleware/requirePermission.js";

export function createRoomRouter(
  manager: BotManager,
  database: BotDatabase,
  config: BotConfig,
  ytDlpRunner?: Pick<YtDlpRunner, "getStatus">,
) {
  const router = Router();
  router.use("/:id/room", requireBotAccess("id"), (req, res, next) => {
    if (!manager.getBot(req.params.id)) {
      res.status(404).json({ error: "Bot is not loaded" });
      return;
    }
    next();
  });

  const room = (id: string) => ({
    settings: readRoomSettings(database, id),
    savedQueuesEnabled: config.savedQueuesEnabled,
    queues: config.savedQueuesEnabled
      ? database.listSavedQueues(SHARED_QUEUE_OWNER, false).map(({ id, name, songCount }) => ({ id, name, songCount }))
      : [],
  });

  router.get("/:id/room", requirePermission("bot.manage"), (req, res) => {
    res.json(room(req.params.id));
  });

  router.put("/:id/room", requirePermission("bot.manage"), (req, res) => {
    const settings = saveRoomSettings(database, req.params.id, req.body, config.savedQueuesEnabled);
    if (!settings) {
      res.status(400).json({ error: "Invalid room settings. Choose a valid autoplay mode (and a shared saved queue when using saved-queue autoplay)." });
      return;
    }
    const bot = manager.getBot(req.params.id)!;
    bot.updateRoomSettings(settings);
    res.json(room(req.params.id));
  });

  router.get("/:id/room/diagnostics", requireAdmin, async (req, res) => {
    const ffmpeg = getFfmpegStatus();
    const ytdlp = ytDlpRunner
      ? await ytDlpRunner.getStatus()
      : { available: false, hint: "yt-dlp status check is not wired." };
    const bot = manager.getBot(String(req.params.id));
    if (!bot) {
      res.sendStatus(404);
      return;
    }
    const { connected, playing, paused, volume, queueSize } = bot.getStatus();
    const report = bot.listening.snapshot();
    const sourceEnabled = report.source.platform ? isProviderEnabled(config, report.source.platform) : null;
    // Explicit allowlist. Do not send BotStatus (includes currentSong) or raw FFmpeg/TS errors.
    res.set("Cache-Control", "no-store").json({
      version: APP_VERSION,
      checkedAt: new Date().toISOString(),
      connected,
      playing,
      paused,
      volume,
      queueSize,
      ffmpegAvailable: ffmpeg.available,
      ytdlpAvailable: ytdlp.available,
      binaries: { ffmpeg, ytdlp },
      encryptedVoice: process.env.TEAMSPEAK_ENCRYPTED_VOICE === "1",
      sourceEnabled,
      ...report,
    });
  });

  router.post("/:id/room/test-tone", requireAdmin, async (req, res) => {
    if (req.body?.confirmed !== true) {
      res.status(400).json({ error: "Please confirm playing a test tone in the channel" });
      return;
    }
    const bot = manager.getBot(String(req.params.id))!;
    const result = await bot.testTone();
    res.status(result === "sent" ? 200 : 409).json({ result });
  });

  return router;
}
