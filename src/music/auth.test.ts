import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCookieStore } from "./auth.js";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cookie-store-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("cookie store", () => {
  it("persists and loads the jellyfin credential blob untouched", () => {
    const blob = JSON.stringify({ accessToken: "a=b", userId: "u1", deviceId: "d1" });
    const store = createCookieStore(dir);
    store.save("jellyfin", blob);
    expect(store.load("jellyfin")).toBe(blob);
  });

  it("returns an empty string for a missing or corrupt file", () => {
    const store = createCookieStore(dir);
    expect(store.load("jellyfin")).toBe("");
    fs.writeFileSync(path.join(dir, "jellyfin.json"), "{not json", "utf-8");
    expect(store.load("jellyfin")).toBe("");
  });

  it("ignores a well-formed JSON file with a non-string cookie", () => {
    fs.writeFileSync(path.join(dir, "jellyfin.json"), JSON.stringify({ cookie: { invalid: true } }));
    expect(createCookieStore(dir).load("jellyfin")).toBe("");
  });
});
