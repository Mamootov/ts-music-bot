import { SHARED_QUEUE_OWNER, type BotDatabase } from "./database.js";

export type AutoplayMode = "off" | "related" | "saved";

export interface RoomSettings {
  fairQueue: boolean;
  loudnessNormalization: boolean;
  autoplayQueueId: number | null;
  autoplayMode: AutoplayMode;
}

export const DEFAULT_ROOM_SETTINGS: Readonly<RoomSettings> = Object.freeze({
  fairQueue: false,
  loudnessNormalization: false,
  autoplayQueueId: null,
  autoplayMode: "off",
});

function isAutoplayMode(value: unknown): value is AutoplayMode {
  return value === "off" || value === "related" || value === "saved";
}

function normalizeStoredMode(rawMode: unknown, autoplayQueueId: number | null): AutoplayMode {
  if (rawMode === "related") return "related";
  if (rawMode === "saved") return autoplayQueueId !== null ? "saved" : "off";
  if (rawMode === "off") return "off";
  return autoplayQueueId !== null ? "saved" : "off";
}

export function readRoomSettings(database: BotDatabase, botId: string): RoomSettings {
  const row = database.db.prepare(`
    SELECT fairQueue, loudnessNormalization, autoplayQueueId, autoplayMode FROM room_settings WHERE botId = ?
  `).get(botId) as {
    fairQueue: number;
    loudnessNormalization: number;
    autoplayQueueId: number | null;
    autoplayMode?: string | null;
  } | undefined;
  const autoplayQueueId = row?.autoplayQueueId ?? null;
  return {
    fairQueue: row?.fairQueue === 1,
    loudnessNormalization: row?.loudnessNormalization === 1,
    autoplayQueueId,
    autoplayMode: normalizeStoredMode(row?.autoplayMode, autoplayQueueId),
  };
}

export function saveRoomSettings(
  database: BotDatabase,
  botId: string,
  input: Partial<RoomSettings> | null,
  savedQueuesEnabled: boolean,
): RoomSettings | null {
  if (!input || typeof input.fairQueue !== "boolean" || typeof input.loudnessNormalization !== "boolean") return null;

  let mode: AutoplayMode;
  if (input.autoplayMode === undefined) {
    mode = input.autoplayQueueId !== null && input.autoplayQueueId !== undefined ? "saved" : "off";
  } else if (isAutoplayMode(input.autoplayMode)) {
    mode = input.autoplayMode;
  } else {
    return null;
  }

  let id: number | null = null;
  if (mode === "saved") {
    id = input.autoplayQueueId ?? null;
    if (!savedQueuesEnabled || typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return null;
    const queue = database.getSavedQueue(id);
    if (!queue?.songs.length || queue.ownerId !== SHARED_QUEUE_OWNER) return null;
  }

  database.db.prepare(`
    INSERT INTO room_settings (botId, fairQueue, loudnessNormalization, autoplayQueueId, autoplayMode)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (botId) DO UPDATE SET
      fairQueue = excluded.fairQueue,
      loudnessNormalization = excluded.loudnessNormalization,
      autoplayQueueId = excluded.autoplayQueueId,
      autoplayMode = excluded.autoplayMode
  `).run(botId, Number(input.fairQueue), Number(input.loudnessNormalization), id, mode);
  return readRoomSettings(database, botId);
}

export function saveAutoplayMode(
  database: BotDatabase,
  botId: string,
  mode: AutoplayMode,
  savedQueuesEnabled: boolean,
  autoplayQueueId?: number | null,
): RoomSettings | null {
  const current = readRoomSettings(database, botId);
  const nextQueueId = mode === "saved"
    ? (autoplayQueueId === undefined ? current.autoplayQueueId : autoplayQueueId)
    : null;
  return saveRoomSettings(
    database,
    botId,
    {
      ...current,
      autoplayMode: mode,
      autoplayQueueId: nextQueueId,
    },
    savedQueuesEnabled,
  );
}
