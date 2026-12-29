import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, saveConfig, migrateLegacyConfig, resolveWebBind } from "./data/config.js";
import { createDatabase } from "./data/database.js";
import { createLogger } from "./logger.js";
import { getFfmpegStatus } from "./audio/player.js";
import { YtDlpRunner } from "./music/ytdlp.js";
import { ProxyRuntime } from "./net/proxy.js";
import { YouTubeProvider } from "./music/youtube.js";
import { SoundCloudProvider } from "./music/soundcloud.js";
import { SpotifyBridge } from "./music/spotify-bridge.js";
import { StreamProvider } from "./music/stream.js";
import { LocalMusicProvider } from "./music/local.js";
import { JellyfinProvider } from "./music/jellyfin.js";
import { SubsonicProvider } from "./music/subsonic.js";
import { createCookieStore } from "./music/auth.js";
import { createAvatarStore } from "./data/avatars.js";
import { createPermissionStore } from "./data/permissions.js";
import { BotManager } from "./bot/manager.js";
import { createWebServer } from "./web/server.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT_DIR, "data");
const CONFIG_PATH = path.join(DATA_DIR, "config.json");
const LEGACY_CONFIG_PATH = path.join(ROOT_DIR, "config.json");
const DB_PATH = path.join(DATA_DIR, "tsmusicbot.db");
const LOG_DIR = path.join(DATA_DIR, "logs");
const COOKIE_DIR = path.join(DATA_DIR, "cookies");
const AVATAR_DIR = path.join(DATA_DIR, "avatars");
const LOCAL_AUDIO_DIR = path.join(DATA_DIR, "local-audio");
const STATIC_DIR = path.join(ROOT_DIR, "web", "dist");

async function main() {
  migrateLegacyConfig(LEGACY_CONFIG_PATH, CONFIG_PATH);
  const config = loadConfig(CONFIG_PATH);
  saveConfig(CONFIG_PATH, config);

  const logger = createLogger(LOG_DIR);

  process.on("uncaughtException", (err) => {
    logger.error({ err }, "Uncaught exception");
  });
  process.on("unhandledRejection", (reason) => {
    logger.error({ reason }, "Unhandled promise rejection");
  });

  const db = createDatabase(DB_PATH);

  const proxyRuntime = new ProxyRuntime(config.proxy, { logger });
  const ytDlpRunner = new YtDlpRunner({ proxyRuntime });
  const ffmpegStatus = getFfmpegStatus();
  const ytdlpStatus = await ytDlpRunner.getStatus();

  if (ffmpegStatus.available) {
    logger.info({ path: ffmpegStatus.path, version: ffmpegStatus.version }, "FFmpeg ready");
  } else {
    logger.warn({ hint: ffmpegStatus.hint }, `FFmpeg missing: ${ffmpegStatus.hint}`);
  }
  if (ytdlpStatus.available) {
    logger.info({ path: ytdlpStatus.path, version: ytdlpStatus.version }, "yt-dlp ready");
  } else {
    logger.warn({ hint: ytdlpStatus.hint }, `yt-dlp missing: ${ytdlpStatus.hint}`);
  }

  const youtubeProvider = new YouTubeProvider(ytDlpRunner);
  const soundcloudProvider = new SoundCloudProvider(ytDlpRunner, proxyRuntime);
  const spotifyBridge = new SpotifyBridge(proxyRuntime);
  const streamProvider = new StreamProvider(ytDlpRunner, proxyRuntime);
  const localProvider = new LocalMusicProvider(LOCAL_AUDIO_DIR);
  const cookieStore = createCookieStore(COOKIE_DIR);
  const avatarStore = createAvatarStore(AVATAR_DIR);

  const jellyfinProvider = new JellyfinProvider(logger);
  const subsonicProvider = new SubsonicProvider(config.subsonic, logger);
  jellyfinProvider.configure(config.jellyfin);
  const jellyfinAuth = cookieStore.load("jellyfin");
  if (jellyfinAuth) jellyfinProvider.setCookie(jellyfinAuth);
  jellyfinProvider.setPersist((serialized) => cookieStore.save("jellyfin", serialized));

  jellyfinProvider.setQuality(config.audioQuality.jellyfin);
  subsonicProvider.setQuality(config.audioQuality.subsonic);

  const permissions = createPermissionStore(db.db);

  const botManager = new BotManager({
    youtubeProvider,
    soundcloudProvider,
    streamProvider,
    localProvider,
    jellyfinProvider,
    subsonicProvider,
    database: db,
    config,
    logger,
    avatarStore,
    permissions,
    configPath: CONFIG_PATH,
    proxyRuntime,
    spotifyBridge,
  });
  await botManager.loadSavedBots();

  const webBind = resolveWebBind(config);
  const webServer = createWebServer({
    host: webBind.host,
    port: webBind.port,
    botManager,
    youtubeProvider,
    soundcloudProvider,
    streamProvider,
    localProvider,
    jellyfinProvider,
    subsonicProvider,
    ytDlpRunner,
    proxyRuntime,
    spotifyBridge,
    database: db,
    avatarStore,
    config,
    configPath: CONFIG_PATH,
    logger,
    cookieStore,
    staticDir: STATIC_DIR,
  });
  await webServer.start();

  logger.info({ webHost: webBind.host, webPort: webBind.port }, "TSMusicBot started");
  const publicUrl = (config.publicUrl ?? "").trim().replace(/\/+$/, "");
  logger.info(
    `WebUI: ${publicUrl || `http://${webBind.host}:${webBind.port}`}`
  );

  const shutdown = () => {
    logger.info("Shutting down...");
    botManager.shutdown();
    webServer.stop();
    void proxyRuntime.stop();
    db.close();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
