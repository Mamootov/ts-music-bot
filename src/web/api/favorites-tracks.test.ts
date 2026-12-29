import { describe, it, expect, beforeEach, afterEach } from "vitest";
import express from "express";
import request from "supertest";
import pino from "pino";
import { createDatabase, type BotDatabase } from "../../data/database.js";
import { createUserStore } from "../../data/users.js";
import { createFavoritesRouter } from "./favorites.js";
import { requireNotGuest } from "../middleware/requireNotGuest.js";

describe("favorites /tracks router & persistence", () => {
  let db: BotDatabase;
  let aliceId: string;
  let bobId: string;

  beforeEach(async () => {
    db = createDatabase(":memory:");
    const users = createUserStore(db.db);
    aliceId = (await users.createUser("alice", "pw-alice-123", "member")).id;
    bobId = (await users.createUser("bob", "pw-bob-123", "member")).id;
  });

  afterEach(() => {
    db.close();
  });

  function mount(user: { id: string; username: string; role: "admin" | "member" | "guest" }) {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as any).user = user;
      next();
    });
    app.use("/api/favorites", requireNotGuest, createFavoritesRouter(db, pino({ level: "silent" })));
    return app;
  }

  it("blocks guests with 403 and isolates favorite tracks per user", async () => {
    const guestApp = mount({ id: "__guest__", username: "Guest", role: "guest" });
    await request(guestApp).get("/api/favorites/tracks").expect(403);
    await request(guestApp)
      .post("/api/favorites/tracks")
      .send({ platform: "youtube", songId: "yt1", name: "Track 1" })
      .expect(403);

    const aliceApp = mount({ id: aliceId, username: "alice", role: "member" });
    const bobApp = mount({ id: bobId, username: "bob", role: "member" });

    // Validation
    await request(aliceApp).post("/api/favorites/tracks").send({ platform: "youtube" }).expect(400);

    // Add Persian + English favorite tracks
    const addRes = await request(aliceApp)
      .post("/api/favorites/tracks")
      .send({
        platform: "youtube",
        songId: "spotify:track:abc",
        name: "باران تویی",
        artist: "چارتار",
        album: "باران تویی",
        duration: 234,
        coverUrl: "https://example.com/art.jpg",
      })
      .expect(200);
    expect(addRes.body.success).toBe(true);
    expect(addRes.body.track).toMatchObject({
      platform: "youtube",
      songId: "spotify:track:abc",
      name: "باران تویی",
      artist: "چارتار",
      duration: 234,
    });

    // Duplicate returns 409
    await request(aliceApp)
      .post("/api/favorites/tracks")
      .send({ platform: "youtube", songId: "spotify:track:abc", name: "باران تویی" })
      .expect(409);

    // Bob does not see Alice's favorites and cannot delete Alice's row by ID
    const bobList = await request(bobApp).get("/api/favorites/tracks").expect(200);
    expect(bobList.body.tracks).toEqual([]);
    await request(bobApp).delete(`/api/favorites/tracks/${addRes.body.track.id}`).expect(404);

    // Alice lists and deletes by platform+songId (whitespace-only rejected with 400)
    await request(aliceApp)
      .delete("/api/favorites/tracks")
      .query({ platform: "   ", songId: "spotify:track:abc" })
      .expect(400);
    const aliceList = await request(aliceApp).get("/api/favorites/tracks").expect(200);
    expect(aliceList.body.tracks).toHaveLength(1);
    await request(aliceApp)
      .delete("/api/favorites/tracks")
      .query({ platform: " youtube ", songId: " spotify:track:abc " })
      .expect(200);
    expect((await request(aliceApp).get("/api/favorites/tracks").expect(200)).body.tracks).toEqual([]);

    // Re-add and delete by numeric ID
    const added2 = await request(aliceApp)
      .post("/api/favorites/tracks")
      .send({ platform: "soundcloud", songId: "sc-1", name: "Blinding Lights", artist: "The Weeknd", duration: 201 })
      .expect(200);
    await request(aliceApp).delete(`/api/favorites/tracks/${added2.body.track.id}`).expect(200);
    await request(aliceApp).delete(`/api/favorites/tracks/${added2.body.track.id}`).expect(404);
  });
});
