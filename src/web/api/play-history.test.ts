import express from "express";
import pino from "pino";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDatabase, type BotDatabase } from "../../data/database.js";
import { createPlayerRouter } from "./player.js";

describe("play history deletion", () => {
  let db: BotDatabase;
  let app: express.Express;
  let firstId: number;
  let secondId: number;

  beforeEach(() => {
    db = createDatabase(":memory:");
    for (const botId of ["first", "second"]) {
      db.addPlayHistory({ botId, songId: "song", songName: "Example", artist: "", album: "", coverUrl: "", platform: "youtube" });
    }
    firstId = db.getPlayHistory("first", 1)[0].id;
    secondId = db.getPlayHistory("second", 1)[0].id;
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = { id: "u", username: "member", role: "member", capabilities: new Set(["player.queue"]), bots: new Set(["first"]) };
      next();
    });
    const bots = { getBot: (id: string) => ({ id }) } as unknown as Parameters<typeof createPlayerRouter>[0];
    app.use("/player", createPlayerRouter(bots, pino({ level: "silent" }), db));
  });

  afterEach(() => db.close());

  it("rejects malformed and ambiguous selections without deleting a row", async () => {
    await request(app).delete(`/player/first/history/${firstId}x`).expect(400);
    await request(app).delete("/player/first/history").send({ ids: [firstId, "bad"] }).expect(400);
    await request(app).delete("/player/first/history").send({ all: true, ids: [firstId] }).expect(400);
    expect(db.getPlayHistory("first", 10)).toHaveLength(1);
  });

  it("keeps song IDs compatible and scopes deletion to the authorized bot", async () => {
    const response = await request(app).get("/player/first/history").expect(200);
    expect(response.body.history[0]).toMatchObject({ id: "song", rowId: firstId });
    await request(app).delete("/player/second/history").send({ all: true }).expect(403);
    await request(app).delete("/player/first/history").send({ ids: [firstId, firstId, secondId] }).expect(200, { deleted: 1 });
    expect(db.getPlayHistory("second", 10)).toHaveLength(1);
  });

  it("filters orphaned local history entries missing from disk and sweeps on history deletion", async () => {
    const cleanupQueuedLocalSongs = vi.fn();
    const localFiles = new Set(["present-local"]);
    const localBot = {
      id: "first",
      cleanupQueuedLocalSongs,
      listening: { clearRecap: vi.fn() },
      getProviderFor: (platform: string) =>
        platform === "local" ? { hasSong: (id: string) => localFiles.has(id) } : undefined,
    };
    const localApp = express();
    localApp.use(express.json());
    localApp.use((req, _res, next) => {
      req.user = { id: "u", username: "member", role: "member", capabilities: new Set(["player.queue"]), bots: new Set(["first"]) };
      next();
    });
    localApp.use("/player", createPlayerRouter(
      { getBot: (id: string) => (id === "first" ? localBot : undefined) } as unknown as Parameters<typeof createPlayerRouter>[0],
      pino({ level: "silent" }),
      db,
    ));

    db.addPlayHistory({ botId: "first", songId: "present-local", songName: "Present", artist: "Local Upload", album: "", coverUrl: "", platform: "local" });
    db.addPlayHistory({ botId: "first", songId: "missing-local", songName: "Missing", artist: "Local Upload", album: "", coverUrl: "", platform: "local" });

    const res = await request(localApp).get("/player/first/history").expect(200);
    expect(res.body.history.map((h: { id: string }) => h.id)).toEqual(["present-local", "song"]);

    const presentRowId = res.body.history[0].rowId;
    await request(localApp).delete(`/player/first/history/${presentRowId}`).expect(200, { deleted: 1 });
    expect(cleanupQueuedLocalSongs).toHaveBeenCalledWith("history_deleted");

    await request(localApp).delete("/player/first/history").send({ all: true }).expect(200);
    expect(cleanupQueuedLocalSongs).toHaveBeenCalledTimes(2);
  });
});
