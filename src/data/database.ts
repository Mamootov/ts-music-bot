import Database from "better-sqlite3";
import { CAPABILITIES, BOTS_ALL } from "./permissions.js";
import { GUEST_USER_ID, GUEST_USERNAME } from "./users.js";
import type { QueuedSong } from "../audio/queue.js";

/** Reserved owner id for chat-saved / opt-in-shared queues. */
export const SHARED_QUEUE_OWNER = "__shared__";
/** Cap per owner (private user OR the shared bucket). */
export const MAX_SAVED_QUEUES = 50;
/** Cap per saved queue / persisted live-queue snapshot. */
export const MAX_QUEUE_SONGS = 1000;

/** A stored song is a QueuedSong minus the lazily-resolved `url`. */
export type StoredSong = Omit<QueuedSong, "url">;

/** Saved-queue row without the songs blob — for list views. */
export interface SavedQueueMeta {
  id: number;
  ownerId: string;
  name: string;
  songCount: number;
  createdAt: string;
  updatedAt: string;
}

/** Full saved queue, including its songs. */
export interface SavedQueue extends SavedQueueMeta {
  songs: StoredSong[];
}

/** One-row-per-bot persisted live-queue state. */
export interface QueueStateRow {
  botId: string;
  songs: StoredSong[];
  currentIndex: number;
  mode: string;
  isFmMode: boolean;
  fmPlatform: string;
}

export interface PlayHistoryEntry {
  botId: string;
  songId: string;
  songName: string;
  duration?: number;
  artist: string;
  album: string;
  platform: QueuedSong["platform"];
  coverUrl: string;
  requestedBy?: string;
}

export interface PlayHistoryRecord extends PlayHistoryEntry {
  id: number;
  playedAt: string;
}

export interface BotInstance {
  id: string;
  name: string;
  serverAddress: string;
  serverPort: number;
  nickname: string;
  defaultChannel: string;
  channelId: string;
  channelPassword: string;
  autoStart: boolean;
  /** "ts3" | "ts6" | "" (empty = auto-detect) */
  serverProtocol: string;
  /** API key for TS6 HTTP Query */
  ts6ApiKey: string;
  /** Password to join the TS server (server password) */
  serverPassword: string;
  identity?: string;
  /** TeamSpeak Server Group IDs allowed to control this bot via poke. */
  allowedGroups?: number[];
  /** TeamSpeak client UIDs explicitly allowed to control this bot via poke. */
  allowedUsers?: string[];
}

export interface ProfileConfig {
  avatarEnabled: boolean;
  descriptionEnabled: boolean;
  nicknameEnabled: boolean;
  awayStatusEnabled: boolean;
  channelDescEnabled: boolean;
  nowPlayingMsgEnabled: boolean;
}

export const DEFAULT_PROFILE_CONFIG: ProfileConfig = {
  avatarEnabled: true,
  descriptionEnabled: true,
  nicknameEnabled: true,
  awayStatusEnabled: true,
  channelDescEnabled: true,
  nowPlayingMsgEnabled: true,
};

export interface PlayerSettings {
  /** 0-100. */
  volume: number;
  /** PlayMode string: "seq" | "loop" | "random" | "rloop". */
  playMode: string;
}

const PLAY_MODES = new Set(["seq", "loop", "random", "rloop"]);

export const DEFAULT_PLAYER_SETTINGS: PlayerSettings = {
  volume: 75,
  playMode: "seq",
};

export interface FavoritePlaylist {
  id: number;
  userId: string;
  platform: string;
  playlistId: string;
  name: string;
  coverUrl: string;
  songCount: number;
  createdAt: string;
}

export interface FavoriteTrack {
  id: number;
  userId: string;
  platform: string;
  songId: string;
  name: string;
  artist: string;
  album: string;
  duration: number;
  coverUrl: string;
  createdAt: string;
}

export interface BotDatabase {
  db: Database.Database;
  addPlayHistory(entry: PlayHistoryEntry): void;
  getPlayHistory(botId: string, limit: number): PlayHistoryRecord[];
  /** Deletes the selected songs and their legacy repeats for one bot. Returns songs removed. */
  deletePlayHistory(botId: string, ids: number[]): number;
  /** Deletes every history row of one bot. Returns affected rows. */
  clearPlayHistory(botId: string): number;
  saveBotInstance(instance: BotInstance): void;
  getBotInstances(): BotInstance[];
  deleteBotInstance(id: string): boolean;
  getProfileConfig(botId: string): ProfileConfig;
  saveProfileConfig(botId: string, config: ProfileConfig): void;
  getPlayerSettings(botId: string): PlayerSettings;
  saveVolume(botId: string, volume: number): void;
  savePlayMode(botId: string, playMode: string): void;
  getCustomAvatarPath(botId: string): string | null;
  setCustomAvatarPath(botId: string, path: string | null): void;
  addFavorite(userId: string, playlist: { platform: string; playlistId: string; name: string; coverUrl: string; songCount: number }): void;
  removeFavorite(userId: string, playlistId: string, platform: string): boolean;
  getFavorites(userId: string): FavoritePlaylist[];
  isFavorited(userId: string, playlistId: string, platform: string): boolean;
  addFavoriteTrack(userId: string, track: { platform: string; songId: string; name: string; artist: string; album: string; duration: number; coverUrl: string }): FavoriteTrack;
  removeFavoriteTrack(userId: string, songId: string, platform: string): boolean;
  removeFavoriteTrackById(userId: string, id: number): boolean;
  getFavoriteTracks(userId: string): FavoriteTrack[];
  isTrackFavorited(userId: string, songId: string, platform: string): boolean;
  saveQueue(ownerId: string, name: string, songs: StoredSong[]): SavedQueue;
  listSavedQueues(ownerId: string, includeShared: boolean): SavedQueueMeta[];
  getSavedQueue(id: number): SavedQueue | null;
  deleteSavedQueue(id: number): boolean;
  saveQueueState(state: QueueStateRow): void;
  getQueueState(botId: string): QueueStateRow | null;
  clearQueueState(botId: string): void;
  /** Local upload song IDs still referenced in persisted history, favorites, saved queues, or snapshots. */
  getReferencedLocalSongIds(): Set<string>;
  close(): void;
}

export function normalizeAllowedGroups(input: unknown): number[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<number>();
  for (const item of input) {
    if (typeof item === "number" && Number.isInteger(item) && item >= 0) {
      seen.add(item);
    }
  }
  return [...seen];
}

export function normalizeAllowedUsers(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  for (const item of input) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed) seen.add(trimmed);
    }
  }
  return [...seen];
}

function parseJsonArray<T>(raw: unknown, normalizer: (input: unknown) => T[]): T[] {
  if (typeof raw !== "string") return [];
  try {
    return normalizer(JSON.parse(raw));
  } catch {
    return [];
  }
}

function migrateSchema(db: Database.Database): void {
  const columns = db.prepare("PRAGMA table_info(bot_instances)").all() as Array<{ name: string }>;
  const names = columns.map((c) => c.name);
  if (!names.includes("identity")) {
    db.exec("ALTER TABLE bot_instances ADD COLUMN identity TEXT");
  }
  if (!names.includes("serverProtocol")) {
    db.exec("ALTER TABLE bot_instances ADD COLUMN serverProtocol TEXT NOT NULL DEFAULT ''");
  }
  if (!names.includes("ts6ApiKey")) {
    db.exec("ALTER TABLE bot_instances ADD COLUMN ts6ApiKey TEXT NOT NULL DEFAULT ''");
  }
  if (!names.includes("serverPassword")) {
    db.exec("ALTER TABLE bot_instances ADD COLUMN serverPassword TEXT NOT NULL DEFAULT ''");
  }
  if (!names.includes("channelId")) {
    db.exec("ALTER TABLE bot_instances ADD COLUMN channelId TEXT NOT NULL DEFAULT ''");
  }
  const profileCols = [
    "profile_avatar_enabled",
    "profile_description_enabled",
    "profile_nickname_enabled",
    "profile_away_enabled",
    "profile_channel_desc_enabled",
    "profile_now_playing_enabled",
  ];
  for (const col of profileCols) {
    if (!names.includes(col)) {
      db.exec(`ALTER TABLE bot_instances ADD COLUMN ${col} INTEGER NOT NULL DEFAULT 1`);
    }
  }
  if (!names.includes("custom_avatar_path")) {
    db.exec("ALTER TABLE bot_instances ADD COLUMN custom_avatar_path TEXT");
  }
  if (!names.includes("volume")) {
    db.exec("ALTER TABLE bot_instances ADD COLUMN volume INTEGER NOT NULL DEFAULT 75");
  }
  if (!names.includes("play_mode")) {
    db.exec("ALTER TABLE bot_instances ADD COLUMN play_mode TEXT NOT NULL DEFAULT 'seq'");
  }
  if (!names.includes("allowed_groups")) {
    db.exec("ALTER TABLE bot_instances ADD COLUMN allowed_groups TEXT NOT NULL DEFAULT '[]'");
  }
  if (!names.includes("allowed_users")) {
    db.exec("ALTER TABLE bot_instances ADD COLUMN allowed_users TEXT NOT NULL DEFAULT '[]'");
  }

  const userColumns = db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>;
  const userColNames = userColumns.map((c) => c.name);
  if (!userColNames.includes("role")) {
    db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'admin'");
  }
  if (!userColNames.includes("accentColor")) {
    db.exec("ALTER TABLE users ADD COLUMN accentColor TEXT NOT NULL DEFAULT '#335eea'");
  }

  const roomColNames = (db.prepare("PRAGMA table_info(room_settings)").all() as Array<{ name: string }>).map((c) => c.name);
  if (roomColNames.length > 0 && !roomColNames.includes("autoplayMode")) {
    db.exec("ALTER TABLE room_settings ADD COLUMN autoplayMode TEXT NOT NULL DEFAULT 'off'");
    db.exec("UPDATE room_settings SET autoplayMode = 'saved' WHERE autoplayQueueId IS NOT NULL");
  }

  const historyColumns = db.prepare("PRAGMA table_info(play_history)").all() as Array<{ name: string }>;
  const historyColNames = historyColumns.map((c) => c.name);
  if (!historyColNames.includes("duration")) {
    db.exec("ALTER TABLE play_history ADD COLUMN duration REAL NOT NULL DEFAULT 0");
  }
  if (!historyColNames.includes("requestedBy")) {
    db.exec("ALTER TABLE play_history ADD COLUMN requestedBy TEXT NOT NULL DEFAULT ''");
  }
  if (!historyColNames.includes("lastPlayedOrder")) {
    db.exec("ALTER TABLE play_history ADD COLUMN lastPlayedOrder INTEGER");
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_play_history_order ON play_history (botId, ${historyOrder()} DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_play_history_identity ON play_history (
      botId, platform, ${historySongKey()}, ${historyOrder()} DESC, id DESC
    );
  `);
}

function initTables(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS play_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      botId TEXT NOT NULL,
      songId TEXT NOT NULL,
      songName TEXT NOT NULL,
      artist TEXT NOT NULL,
      album TEXT NOT NULL,
      platform TEXT NOT NULL,
      coverUrl TEXT NOT NULL,
      requestedBy TEXT NOT NULL DEFAULT '',
      playedAt TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS bot_instances (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      serverAddress TEXT NOT NULL,
      serverPort INTEGER NOT NULL,
      nickname TEXT NOT NULL,
      defaultChannel TEXT NOT NULL,
      channelId TEXT NOT NULL DEFAULT '',
      channelPassword TEXT NOT NULL,
      autoStart INTEGER NOT NULL DEFAULT 0,
      serverProtocol TEXT NOT NULL DEFAULT '',
      ts6ApiKey TEXT NOT NULL DEFAULT '',
      serverPassword TEXT NOT NULL DEFAULT '',
      volume INTEGER NOT NULL DEFAULT 75,
      play_mode TEXT NOT NULL DEFAULT 'seq',
      allowed_groups TEXT NOT NULL DEFAULT '[]',
      allowed_users TEXT NOT NULL DEFAULT '[]',
      identity TEXT
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      passwordHash TEXT NOT NULL,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL,
      role TEXT NOT NULL DEFAULT 'admin'
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL,
      createdAt INTEGER NOT NULL,
      expiresAt INTEGER NOT NULL,
      lastSeenAt INTEGER NOT NULL,
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_userId ON sessions(userId);
    CREATE INDEX IF NOT EXISTS idx_sessions_expiresAt ON sessions(expiresAt);

    CREATE TABLE IF NOT EXISTS api_keys (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL,
      name TEXT NOT NULL,
      keyHash TEXT NOT NULL UNIQUE,
      keyPrefix TEXT NOT NULL,
      createdAt INTEGER NOT NULL,
      lastUsedAt INTEGER,
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_api_keys_userId ON api_keys(userId);

    CREATE TABLE IF NOT EXISTS user_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp INTEGER NOT NULL,
      actorId TEXT,
      actorUsername TEXT,
      targetUserId TEXT,
      targetUsername TEXT,
      action TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_user_audit_timestamp ON user_audit(timestamp DESC);

    CREATE TABLE IF NOT EXISTS favorite_playlists (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      userId TEXT NOT NULL,
      platform TEXT NOT NULL,
      playlistId TEXT NOT NULL,
      name TEXT NOT NULL,
      coverUrl TEXT NOT NULL DEFAULT '',
      songCount INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE(userId, platform, playlistId)
    );
    CREATE INDEX IF NOT EXISTS idx_favorites_userId ON favorite_playlists(userId);

    CREATE TABLE IF NOT EXISTS favorite_tracks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      userId TEXT NOT NULL,
      platform TEXT NOT NULL,
      songId TEXT NOT NULL,
      name TEXT NOT NULL,
      artist TEXT NOT NULL DEFAULT '',
      album TEXT NOT NULL DEFAULT '',
      duration REAL NOT NULL DEFAULT 0,
      coverUrl TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE(userId, platform, songId)
    );
    CREATE INDEX IF NOT EXISTS idx_favorite_tracks_userId ON favorite_tracks(userId);

    CREATE TABLE IF NOT EXISTS user_permissions (
      userId     TEXT NOT NULL,
      permission TEXT NOT NULL,
      PRIMARY KEY (userId, permission),
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS user_bot_access (
      userId TEXT NOT NULL,
      botId  TEXT NOT NULL,
      PRIMARY KEY (userId, botId),
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_user_bot_access_userId ON user_bot_access(userId);

    CREATE TABLE IF NOT EXISTS temporary_dj_grants (
      userId TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      botId TEXT NOT NULL REFERENCES bot_instances(id) ON DELETE CASCADE,
      expiresAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_temporary_dj_grants_botId ON temporary_dj_grants(botId);

    CREATE TABLE IF NOT EXISTS saved_queues (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      ownerId   TEXT NOT NULL,
      name      TEXT NOT NULL,
      songs     TEXT NOT NULL,
      songCount INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(ownerId, name)
    );
    CREATE INDEX IF NOT EXISTS idx_saved_queues_ownerId ON saved_queues(ownerId);

    CREATE TABLE IF NOT EXISTS room_settings (
      botId TEXT PRIMARY KEY REFERENCES bot_instances(id) ON DELETE CASCADE,
      fairQueue INTEGER NOT NULL DEFAULT 0,
      loudnessNormalization INTEGER NOT NULL DEFAULT 0,
      autoplayQueueId INTEGER REFERENCES saved_queues(id) ON DELETE SET NULL,
      autoplayMode TEXT NOT NULL DEFAULT 'off'
    );

    CREATE TABLE IF NOT EXISTS queue_state (
      botId        TEXT PRIMARY KEY,
      songs        TEXT NOT NULL,
      currentIndex INTEGER NOT NULL,
      mode         TEXT NOT NULL,
      isFmMode     INTEGER NOT NULL DEFAULT 0,
      fmPlatform   TEXT NOT NULL DEFAULT '',
      updatedAt    TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

export function backfillMemberPermissions(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT)`);
  const done = db.prepare("SELECT value FROM schema_meta WHERE key = 'perm_backfill_done'").get();
  if (done) return;
  const members = db.prepare("SELECT id FROM users WHERE role = 'member'").all() as { id: string }[];
  const insCap = db.prepare("INSERT OR IGNORE INTO user_permissions (userId, permission) VALUES (?, ?)");
  const tokens = [...CAPABILITIES, BOTS_ALL];
  const tx = db.transaction(() => {
    for (const m of members) {
      for (const t of tokens) insCap.run(m.id, t);
    }
    db.prepare("INSERT INTO schema_meta (key, value) VALUES ('perm_backfill_done', ?)").run(String(members.length));
  });
  tx();
}

export function ensureGuestUser(db: Database.Database): void {
  const now = Date.now();
  db.prepare(
    "INSERT OR IGNORE INTO users (id, username, passwordHash, createdAt, updatedAt, role) VALUES (?, ?, '!', ?, ?, 'guest')"
  ).run(GUEST_USER_ID, GUEST_USERNAME, now, now);

  const existing = db
    .prepare("SELECT username FROM users WHERE id = ? AND role = 'guest'")
    .get(GUEST_USER_ID) as { username: string } | undefined;
  if (existing && existing.username !== GUEST_USERNAME) {
    const collision = db
      .prepare("SELECT id FROM users WHERE username = ? COLLATE NOCASE AND id != ?")
      .get(GUEST_USERNAME, GUEST_USER_ID);
    if (!collision) {
      db.prepare("UPDATE users SET username = ?, updatedAt = ? WHERE id = ? AND role = 'guest'").run(
        GUEST_USERNAME,
        now,
        GUEST_USER_ID,
      );
    }
  }
}

function historySongKey(prefix = ""): string {
  return `CASE
    WHEN TRIM(${prefix}songId) <> '' THEN json_array('id', ${prefix}songId)
    WHEN TRIM(${prefix}songName) <> '' AND (TRIM(${prefix}artist) <> '' OR TRIM(${prefix}album) <> '')
      THEN json_array('metadata', ${prefix}songName, ${prefix}artist, ${prefix}album)
  END`;
}

function historyOrder(prefix = ""): string {
  return `COALESCE(${prefix}lastPlayedOrder, ${prefix}id)`;
}

const historyFields = ["songName", "artist", "album", "coverUrl", "requestedBy"] as const;
type HistoryField = (typeof historyFields)[number];

function hasHistoryValue(_field: HistoryField, value: string): string {
  return `TRIM(${value}) <> ''`;
}

export function createDatabase(dbPath: string): BotDatabase {
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  initTables(db);
  db.transaction(() => migrateSchema(db)).immediate();
  backfillMemberPermissions(db);
  ensureGuestUser(db);

  const now = "strftime('%Y-%m-%d %H:%M:%f', 'now')";
  const nextHistoryOrder = db.prepare(`
    SELECT COALESCE(MAX(${historyOrder()}), 0) + 1 AS value FROM play_history WHERE botId = ?
  `);
  const findHistoryRow = db.prepare(`
    WITH incoming(songId, songName, artist, album) AS (VALUES (@songId, @songName, @artist, @album))
    SELECT history.id FROM play_history AS history
    WHERE history.botId = @botId AND history.platform = @platform
      AND ${historySongKey("history.")} = (SELECT ${historySongKey("incoming.")} FROM incoming)
    ORDER BY ${historyOrder("history.")} DESC, history.id DESC LIMIT 1
  `);
  const insertHistory = db.prepare(`
    INSERT INTO play_history (botId, songId, songName, artist, album, platform, coverUrl, requestedBy, playedAt, lastPlayedOrder, duration)
    VALUES (@botId, @songId, @songName, @artist, @album, @platform, @coverUrl, @requestedBy, ${now}, @order, @duration)
  `);
  const refreshHistory = db.prepare(`
    UPDATE play_history SET playedAt = ${now}, lastPlayedOrder = @order,
      duration = CASE WHEN @duration > 0 THEN @duration ELSE duration END,
      ${historyFields.map(field => `${field} = CASE WHEN ${hasHistoryValue(field, `@${field}`)} THEN @${field} ELSE ${field} END`).join(",\n      ")}
    WHERE id = @id
  `);
  const addHistory = db.transaction((record: PlayHistoryEntry) => {
    const existing = findHistoryRow.get(record) as { id: number } | undefined;
    const { value: order } = nextHistoryOrder.get(record.botId) as { value: number };
    const duration = typeof record.duration === "number" && Number.isFinite(record.duration) && record.duration > 0 ? record.duration : 0;
    const values = { ...record, duration, requestedBy: record.requestedBy ?? "", order };
    if (existing) refreshHistory.run({ ...values, id: existing.id });
    else insertHistory.run(values);
  });

  const sameSong = (a: string, b: string) =>
    `${a}.botId = ${b}.botId AND ${a}.platform = ${b}.platform AND ${historySongKey(`${a}.`)} = ${historySongKey(`${b}.`)}`;
  const projectedFields = historyFields.map(field => `
    CASE WHEN ${hasHistoryValue(field, `latest.${field}`)} THEN latest.${field}
      ELSE COALESCE((
        SELECT previous.${field} FROM play_history AS previous
        WHERE ${sameSong("previous", "latest")} AND ${hasHistoryValue(field, `previous.${field}`)}
        ORDER BY ${historyOrder("previous.")} DESC, previous.id DESC LIMIT 1
      ), latest.${field}) END AS ${field}`);
  const selectHistory = db.prepare(`
    WITH latest AS (
      SELECT history.* FROM play_history AS history
      WHERE history.botId = ? AND NOT EXISTS (
        SELECT 1 FROM play_history AS newer
        WHERE ${sameSong("newer", "history")}
          AND (${historyOrder("newer.")}, newer.id) > (${historyOrder("history.")}, history.id)
      )
      ORDER BY ${historyOrder("history.")} DESC, history.id DESC LIMIT ?
    )
    SELECT latest.id, latest.botId, latest.songId, latest.platform, latest.playedAt, latest.duration,
      ${projectedFields.join(",")}
    FROM latest ORDER BY ${historyOrder("latest.")} DESC, latest.id DESC
  `);

  const selectHistoryTarget = db.prepare(`SELECT platform, ${historySongKey()} AS songKey FROM play_history WHERE botId = ? AND id = ?`);
  const deleteHistoryGroup = db.prepare(`DELETE FROM play_history WHERE botId = ? AND platform = ? AND ${historySongKey()} = ?`);
  const deleteHistoryRow = db.prepare("DELETE FROM play_history WHERE botId = ? AND id = ?");
  const deleteHistoryAll = db.prepare("DELETE FROM play_history WHERE botId = ?");

  const upsertInstance = db.prepare(`
    INSERT INTO bot_instances (id, name, serverAddress, serverPort, nickname, defaultChannel, channelId, channelPassword, autoStart, serverProtocol, ts6ApiKey, serverPassword, identity, allowed_groups, allowed_users)
    VALUES (@id, @name, @serverAddress, @serverPort, @nickname, @defaultChannel, @channelId, @channelPassword, @autoStart, @serverProtocol, @ts6ApiKey, @serverPassword, @identity, @allowedGroups, @allowedUsers)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      serverAddress = excluded.serverAddress,
      serverPort = excluded.serverPort,
      nickname = excluded.nickname,
      defaultChannel = excluded.defaultChannel,
      channelId = excluded.channelId,
      channelPassword = excluded.channelPassword,
      autoStart = excluded.autoStart,
      serverProtocol = excluded.serverProtocol,
      ts6ApiKey = excluded.ts6ApiKey,
      serverPassword = excluded.serverPassword,
      identity = excluded.identity,
      allowed_groups = excluded.allowed_groups,
      allowed_users = excluded.allowed_users
  `);

  const selectInstances = db.prepare(`SELECT * FROM bot_instances`);
  const deleteInstance = db.prepare(`DELETE FROM bot_instances WHERE id = ?`);

  const selectProfileConfig = db.prepare(`
    SELECT profile_avatar_enabled, profile_description_enabled,
           profile_nickname_enabled, profile_away_enabled,
           profile_channel_desc_enabled, profile_now_playing_enabled
    FROM bot_instances WHERE id = ?
  `);

  const updateProfileConfig = db.prepare(`
    UPDATE bot_instances SET
      profile_avatar_enabled = @avatar,
      profile_description_enabled = @description,
      profile_nickname_enabled = @nickname,
      profile_away_enabled = @away,
      profile_channel_desc_enabled = @channelDesc,
      profile_now_playing_enabled = @nowPlaying
    WHERE id = @id
  `);

  const selectPlayerSettings = db.prepare(
    `SELECT volume, play_mode FROM bot_instances WHERE id = ?`,
  );
  const updateVolume = db.prepare(`UPDATE bot_instances SET volume = ? WHERE id = ?`);
  const updatePlayMode = db.prepare(`UPDATE bot_instances SET play_mode = ? WHERE id = ?`);

  const selectCustomAvatar = db.prepare(`SELECT custom_avatar_path FROM bot_instances WHERE id = ?`);
  const updateCustomAvatar = db.prepare(`UPDATE bot_instances SET custom_avatar_path = ? WHERE id = ?`);

  const insertFavorite = db.prepare(`
    INSERT INTO favorite_playlists (userId, platform, playlistId, name, coverUrl, songCount)
    VALUES (@userId, @platform, @playlistId, @name, @coverUrl, @songCount)
  `);
  const deleteFavorite = db.prepare(`
    DELETE FROM favorite_playlists WHERE userId = ? AND playlistId = ? AND platform = ?
  `);
  const selectFavorites = db.prepare(`
    SELECT id, userId, platform, playlistId, name, coverUrl, songCount, createdAt
    FROM favorite_playlists WHERE userId = ? ORDER BY createdAt DESC
  `);
  const checkFavorited = db.prepare(`
    SELECT 1 FROM favorite_playlists WHERE userId = ? AND playlistId = ? AND platform = ?
  `);

  const insertFavoriteTrack = db.prepare(`
    INSERT INTO favorite_tracks (userId, platform, songId, name, artist, album, duration, coverUrl)
    VALUES (@userId, @platform, @songId, @name, @artist, @album, @duration, @coverUrl)
  `);
  const selectFavoriteTrackByKey = db.prepare(`
    SELECT id, userId, platform, songId, name, artist, album, duration, coverUrl, createdAt
    FROM favorite_tracks WHERE userId = ? AND platform = ? AND songId = ?
  `);
  const deleteFavoriteTrack = db.prepare(`
    DELETE FROM favorite_tracks WHERE userId = ? AND songId = ? AND platform = ?
  `);
  const deleteFavoriteTrackByIdStmt = db.prepare(`
    DELETE FROM favorite_tracks WHERE userId = ? AND id = ?
  `);
  const selectFavoriteTracks = db.prepare(`
    SELECT id, userId, platform, songId, name, artist, album, duration, coverUrl, createdAt
    FROM favorite_tracks WHERE userId = ? ORDER BY createdAt DESC, id DESC
  `);
  const checkTrackFavorited = db.prepare(`
    SELECT 1 FROM favorite_tracks WHERE userId = ? AND songId = ? AND platform = ?
  `);

  const parseSongs = (raw: string): StoredSong[] => {
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? (v as StoredSong[]) : [];
    } catch {
      return [];
    }
  };
  const rowToSavedMeta = (r: {
    id: number; ownerId: string; name: string; songCount: number; createdAt: string; updatedAt: string;
  }): SavedQueueMeta => ({
    id: r.id,
    ownerId: r.ownerId,
    name: r.name,
    songCount: r.songCount,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  });

  const upsertSavedQueue = db.prepare(`
    INSERT INTO saved_queues (ownerId, name, songs, songCount)
    VALUES (@ownerId, @name, @songs, @songCount)
    ON CONFLICT(ownerId, name) DO UPDATE SET
      songs = excluded.songs,
      songCount = excluded.songCount,
      updatedAt = datetime('now')
  `);
  const selectSavedQueueByOwnerName = db.prepare(
    "SELECT * FROM saved_queues WHERE ownerId = ? AND name = ?",
  );
  const selectSavedQueueIdByOwnerName = db.prepare(
    "SELECT id FROM saved_queues WHERE ownerId = ? AND name = ?",
  );
  const countSavedQueues = db.prepare(
    "SELECT COUNT(*) AS c FROM saved_queues WHERE ownerId = ?",
  );
  const listSavedQueuesOwn = db.prepare(
    "SELECT id, ownerId, name, songCount, createdAt, updatedAt FROM saved_queues WHERE ownerId = ? ORDER BY updatedAt DESC",
  );
  const listSavedQueuesShared = db.prepare(
    "SELECT id, ownerId, name, songCount, createdAt, updatedAt FROM saved_queues WHERE ownerId = ? OR ownerId = ? ORDER BY updatedAt DESC",
  );
  const selectSavedQueueById = db.prepare("SELECT * FROM saved_queues WHERE id = ?");
  const deleteSavedQueueById = db.prepare("DELETE FROM saved_queues WHERE id = ?");

  const upsertQueueState = db.prepare(`
    INSERT INTO queue_state (botId, songs, currentIndex, mode, isFmMode, fmPlatform, updatedAt)
    VALUES (@botId, @songs, @currentIndex, @mode, @isFmMode, @fmPlatform, datetime('now'))
    ON CONFLICT(botId) DO UPDATE SET
      songs = excluded.songs,
      currentIndex = excluded.currentIndex,
      mode = excluded.mode,
      isFmMode = excluded.isFmMode,
      fmPlatform = excluded.fmPlatform,
      updatedAt = datetime('now')
  `);
  const selectQueueState = db.prepare("SELECT * FROM queue_state WHERE botId = ?");
  const deleteQueueState = db.prepare("DELETE FROM queue_state WHERE botId = ?");
  const selectLocalHistoryIds = db.prepare(
    "SELECT DISTINCT songId FROM play_history WHERE platform = 'local' AND TRIM(songId) <> ''",
  );
  const selectLocalFavoriteIds = db.prepare(
    "SELECT DISTINCT songId FROM favorite_tracks WHERE platform = 'local' AND TRIM(songId) <> ''",
  );
  const selectLocalSavedQueues = db.prepare(
    `SELECT songs FROM saved_queues WHERE songs LIKE '%"local"%'`,
  );
  const selectLocalQueueStates = db.prepare(
    `SELECT songs FROM queue_state WHERE songs LIKE '%"local"%'`,
  );

  return {
    db,

    addPlayHistory(record) {
      addHistory.immediate(record);
    },

    getPlayHistory(botId, limit) {
      return selectHistory.all(botId, limit) as PlayHistoryRecord[];
    },

    deletePlayHistory(botId, ids) {
      const remove = db.transaction(() => {
        let deleted = 0;
        for (const id of ids) {
          const target = selectHistoryTarget.get(botId, id) as { platform: string; songKey: string | null } | undefined;
          if (!target) continue;
          if (target.songKey === null) deleteHistoryRow.run(botId, id);
          else deleteHistoryGroup.run(botId, target.platform, target.songKey);
          deleted++;
        }
        return deleted;
      });
      return remove.immediate();
    },

    clearPlayHistory(botId) {
      return deleteHistoryAll.run(botId).changes;
    },

    saveBotInstance(instance) {
      const allowedGroups = normalizeAllowedGroups(instance.allowedGroups);
      const allowedUsers = normalizeAllowedUsers(instance.allowedUsers);
      upsertInstance.run({
        id: instance.id,
        name: instance.name,
        serverAddress: instance.serverAddress,
        serverPort: instance.serverPort,
        nickname: instance.nickname,
        defaultChannel: instance.defaultChannel,
        channelId: instance.channelId,
        channelPassword: instance.channelPassword,
        autoStart: instance.autoStart ? 1 : 0,
        serverProtocol: instance.serverProtocol ?? "",
        ts6ApiKey: instance.ts6ApiKey ?? "",
        serverPassword: instance.serverPassword ?? "",
        identity: instance.identity ?? null,
        allowedGroups: JSON.stringify(allowedGroups),
        allowedUsers: JSON.stringify(allowedUsers),
      });
    },

    getBotInstances() {
      const rows = selectInstances.all() as Array<Record<string, unknown>>;
      return rows.map((r) => ({
        id: String(r.id),
        name: String(r.name),
        serverAddress: String(r.serverAddress),
        serverPort: Number(r.serverPort),
        nickname: String(r.nickname),
        defaultChannel: String(r.defaultChannel ?? ""),
        channelId: String(r.channelId ?? ""),
        channelPassword: String(r.channelPassword ?? ""),
        autoStart: Number(r.autoStart) === 1,
        serverProtocol: String(r.serverProtocol ?? ""),
        ts6ApiKey: String(r.ts6ApiKey ?? ""),
        serverPassword: String(r.serverPassword ?? ""),
        identity: typeof r.identity === "string" ? r.identity : undefined,
        allowedGroups: parseJsonArray(r.allowed_groups, normalizeAllowedGroups),
        allowedUsers: parseJsonArray(r.allowed_users, normalizeAllowedUsers),
      }));
    },

    deleteBotInstance(id) {
      const result = deleteInstance.run(id);
      return result.changes > 0;
    },

    getProfileConfig(botId) {
      const row = selectProfileConfig.get(botId) as Record<string, number> | undefined;
      if (!row) return { ...DEFAULT_PROFILE_CONFIG };
      return {
        avatarEnabled: row.profile_avatar_enabled === 1,
        descriptionEnabled: row.profile_description_enabled === 1,
        nicknameEnabled: row.profile_nickname_enabled === 1,
        awayStatusEnabled: row.profile_away_enabled === 1,
        channelDescEnabled: row.profile_channel_desc_enabled === 1,
        nowPlayingMsgEnabled: row.profile_now_playing_enabled === 1,
      };
    },

    saveProfileConfig(botId, config) {
      updateProfileConfig.run({
        id: botId,
        avatar: config.avatarEnabled ? 1 : 0,
        description: config.descriptionEnabled ? 1 : 0,
        nickname: config.nicknameEnabled ? 1 : 0,
        away: config.awayStatusEnabled ? 1 : 0,
        channelDesc: config.channelDescEnabled ? 1 : 0,
        nowPlaying: config.nowPlayingMsgEnabled ? 1 : 0,
      });
    },

    getPlayerSettings(botId) {
      const row = selectPlayerSettings.get(botId) as
        | { volume: number | null; play_mode: string | null }
        | undefined;
      if (!row) return { ...DEFAULT_PLAYER_SETTINGS };
      const rawVol = typeof row.volume === "number" ? row.volume : DEFAULT_PLAYER_SETTINGS.volume;
      const volume = Number.isFinite(rawVol)
        ? Math.max(0, Math.min(100, Math.round(rawVol)))
        : DEFAULT_PLAYER_SETTINGS.volume;
      const playMode =
        typeof row.play_mode === "string" && PLAY_MODES.has(row.play_mode)
          ? row.play_mode
          : DEFAULT_PLAYER_SETTINGS.playMode;
      return { volume, playMode };
    },

    saveVolume(botId, volume) {
      const clamped = Math.max(0, Math.min(100, Math.round(volume)));
      updateVolume.run(clamped, botId);
    },

    savePlayMode(botId, playMode) {
      if (!PLAY_MODES.has(playMode)) return;
      updatePlayMode.run(playMode, botId);
    },

    getCustomAvatarPath(botId) {
      const row = selectCustomAvatar.get(botId) as { custom_avatar_path: string | null } | undefined;
      return row?.custom_avatar_path ?? null;
    },
    setCustomAvatarPath(botId, path) {
      updateCustomAvatar.run(path, botId);
    },

    addFavorite(userId, playlist) {
      insertFavorite.run({ userId, ...playlist });
    },

    removeFavorite(userId, playlistId, platform) {
      const result = deleteFavorite.run(userId, playlistId, platform);
      return result.changes > 0;
    },

    getFavorites(userId) {
      return selectFavorites.all(userId) as FavoritePlaylist[];
    },

    isFavorited(userId, playlistId, platform) {
      const row = checkFavorited.get(userId, playlistId, platform);
      return row !== undefined;
    },

    addFavoriteTrack(userId, track) {
      insertFavoriteTrack.run({
        userId,
        platform: track.platform,
        songId: track.songId,
        name: track.name,
        artist: track.artist,
        album: track.album,
        duration: Number.isFinite(track.duration) && track.duration > 0 ? track.duration : 0,
        coverUrl: track.coverUrl,
      });
      return selectFavoriteTrackByKey.get(userId, track.platform, track.songId) as FavoriteTrack;
    },

    removeFavoriteTrack(userId, songId, platform) {
      return deleteFavoriteTrack.run(userId, songId, platform).changes > 0;
    },

    removeFavoriteTrackById(userId, id) {
      return deleteFavoriteTrackByIdStmt.run(userId, id).changes > 0;
    },

    getFavoriteTracks(userId) {
      return selectFavoriteTracks.all(userId) as FavoriteTrack[];
    },

    isTrackFavorited(userId, songId, platform) {
      return checkTrackFavorited.get(userId, songId, platform) !== undefined;
    },

    saveQueue(ownerId, name, songs) {
      if (songs.length > MAX_QUEUE_SONGS) {
        throw new Error(`Save failed: track count exceeds limit of ${MAX_QUEUE_SONGS}`);
      }
      const stripped: StoredSong[] = songs.map((s) => {
        const { url: _url, ...rest } = s as QueuedSong;
        return rest;
      });
      const existing = selectSavedQueueIdByOwnerName.get(ownerId, name) as
        | { id: number }
        | undefined;
      if (!existing) {
        const { c } = countSavedQueues.get(ownerId) as { c: number };
        if (c >= MAX_SAVED_QUEUES) {
          throw new Error(`Save failed: saved queue count exceeds limit of ${MAX_SAVED_QUEUES}`);
        }
      }
      upsertSavedQueue.run({
        ownerId,
        name,
        songs: JSON.stringify(stripped),
        songCount: stripped.length,
      });
      const row = selectSavedQueueByOwnerName.get(ownerId, name) as SavedQueueMeta;
      return { ...rowToSavedMeta(row), songs: stripped };
    },

    listSavedQueues(ownerId, includeShared) {
      const rows = includeShared
        ? (listSavedQueuesShared.all(ownerId, SHARED_QUEUE_OWNER) as SavedQueueMeta[])
        : (listSavedQueuesOwn.all(ownerId) as SavedQueueMeta[]);
      return rows.map(rowToSavedMeta);
    },

    getSavedQueue(id) {
      const row = selectSavedQueueById.get(id) as
        | (SavedQueueMeta & { songs: string })
        | undefined;
      if (!row) return null;
      return { ...rowToSavedMeta(row), songs: parseSongs(row.songs) };
    },

    deleteSavedQueue(id) {
      return deleteSavedQueueById.run(id).changes > 0;
    },

    saveQueueState(state) {
      upsertQueueState.run({
        botId: state.botId,
        songs: JSON.stringify(state.songs),
        currentIndex: state.currentIndex,
        mode: state.mode,
        isFmMode: state.isFmMode ? 1 : 0,
        fmPlatform: state.fmPlatform,
      });
    },

    getQueueState(botId) {
      const r = selectQueueState.get(botId) as
        | { botId: string; songs: string; currentIndex: number; mode: string; isFmMode: number; fmPlatform: string }
        | undefined;
      if (!r) return null;
      return {
        botId: r.botId,
        songs: parseSongs(r.songs),
        currentIndex: r.currentIndex,
        mode: r.mode,
        isFmMode: r.isFmMode === 1,
        fmPlatform: r.fmPlatform,
      };
    },

    clearQueueState(botId) {
      deleteQueueState.run(botId);
    },

    getReferencedLocalSongIds() {
      const ids = new Set<string>();
      for (const row of selectLocalHistoryIds.all() as Array<{ songId: string }>) {
        const id = row.songId.trim();
        if (id) ids.add(id);
      }
      for (const row of selectLocalFavoriteIds.all() as Array<{ songId: string }>) {
        const id = row.songId.trim();
        if (id) ids.add(id);
      }
      for (const row of [
        ...(selectLocalSavedQueues.all() as Array<{ songs: string }>),
        ...(selectLocalQueueStates.all() as Array<{ songs: string }>),
      ]) {
        for (const song of parseSongs(row.songs)) {
          if (song.platform === "local" && typeof song.id === "string") {
            const id = song.id.trim();
            if (id) ids.add(id);
          }
        }
      }
      return ids;
    },

    close() {
      db.close();
    },
  };
}
