import { describe, it, expect, beforeEach } from "vitest";
import {
  SEARCH_HISTORY_MAX,
  SEARCH_HISTORY_STORAGE_KEY,
  clearStoredHistory,
  historyForPlatform,
  loadHistory,
  parseHistory,
  pushHistory,
  removeHistory,
  sameEntry,
  saveHistory,
  serializeHistory,
  type SearchHistoryEntry,
} from "./searchHistory.js";

function memoryStorage(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    dump: () => Object.fromEntries(map),
  };
}

const entry = (q: string, platform = "youtube", at = 1): SearchHistoryEntry => ({ q, platform, at });

describe("search history", () => {
  let storage: ReturnType<typeof memoryStorage>;

  beforeEach(() => {
    storage = memoryStorage();
  });

  describe("pushHistory", () => {
    it("prepends the newest query including UTF-8 queries", () => {
      const list = pushHistory([entry("old")], "همایون شجریان", "youtube", 2);
      expect(list.map((e) => e.q)).toEqual(["همایون شجریان", "old"]);
    });

    it("trims the query and ignores blank input", () => {
      expect(pushHistory([], "  hello  ", "youtube", 2)[0].q).toBe("hello");
      expect(pushHistory([entry("keep")], "   ", "youtube", 2)).toEqual([entry("keep")]);
      expect(pushHistory([], "", "youtube", 2)).toEqual([]);
    });

    it("moves a repeated query to the front instead of duplicating it", () => {
      const list = pushHistory([entry("b", "youtube", 2), entry("a", "youtube", 1)], "a", "youtube", 3);
      expect(list.map((e) => e.q)).toEqual(["a", "b"]);
      expect(list[0].at).toBe(3);
    });

    it("matches repeated queries case-insensitively", () => {
      const list = pushHistory([entry("Hello", "youtube", 1)], "hello", "youtube", 2);
      expect(list).toHaveLength(1);
      expect(list[0].q).toBe("hello");
    });

    it("keeps the same query from a different source as its own entry", () => {
      const list = pushHistory([entry("hello", "youtube", 1)], "hello", "soundcloud", 2);
      expect(list).toHaveLength(2);
      expect(list.map((e) => e.platform)).toEqual(["soundcloud", "youtube"]);
    });

    it("caps the list at SEARCH_HISTORY_MAX, dropping the oldest", () => {
      let list: SearchHistoryEntry[] = [];
      for (let i = 1; i <= SEARCH_HISTORY_MAX + 3; i++) {
        list = pushHistory(list, `q${i}`, "youtube", i);
      }
      expect(list).toHaveLength(SEARCH_HISTORY_MAX);
      expect(list[0].q).toBe(`q${SEARCH_HISTORY_MAX + 3}`);
      expect(list.at(-1)?.q).toBe("q4");
    });

    it("does not mutate the input list", () => {
      const list = [entry("a")];
      pushHistory(list, "b", "youtube", 2);
      expect(list.map((e) => e.q)).toEqual(["a"]);
    });
  });

  describe("removeHistory", () => {
    it("removes only the matching query+source pair", () => {
      const list = [entry("a", "youtube"), entry("a", "soundcloud"), entry("b", "youtube")];
      expect(removeHistory(list, "a", "youtube").map((e) => `${e.platform}:${e.q}`)).toEqual([
        "soundcloud:a",
        "youtube:b",
      ]);
    });

    it("is case-insensitive on the query", () => {
      expect(removeHistory([entry("Hello")], "hello", "youtube")).toEqual([]);
    });
  });

  describe("historyForPlatform", () => {
    it("returns only the selected source, newest first", () => {
      const list = [entry("a", "soundcloud", 3), entry("b", "youtube", 2), entry("c", "youtube", 1)];
      expect(historyForPlatform(list, "youtube").map((e) => e.q)).toEqual(["b", "c"]);
      expect(historyForPlatform(list, "local")).toEqual([]);
    });
  });

  describe("parse/serialize", () => {
    it("round-trips a list", () => {
      const list = [entry("a"), entry("b", "soundcloud", 5)];
      expect(parseHistory(serializeHistory(list))).toEqual(list);
    });

    it("returns [] for malformed or non-array payloads", () => {
      expect(parseHistory(null)).toEqual([]);
      expect(parseHistory("")).toEqual([]);
      expect(parseHistory("{not json")).toEqual([]);
      expect(parseHistory('{"q":"a"}')).toEqual([]);
    });

    it("drops entries that are missing required fields", () => {
      const raw = JSON.stringify([
        { q: "ok", platform: "youtube", at: 1 },
        { q: "", platform: "youtube", at: 2 },
        { q: "no-platform", platform: "", at: 3 },
        { q: "no-time", platform: "soundcloud" },
        { q: "not-an-object", platform: 5, at: 4 },
      ]);
      expect(parseHistory(raw).map((e) => e.q)).toEqual(["ok"]);
    });

    it("truncates over-long stored payloads to the cap", () => {
      const raw = JSON.stringify(
        Array.from({ length: SEARCH_HISTORY_MAX + 5 }, (_, i) => entry(`q${i}`, "youtube", i)),
      );
      expect(parseHistory(raw)).toHaveLength(SEARCH_HISTORY_MAX);
    });
  });

  describe("storage helpers", () => {
    it("round-trips through the injected storage", () => {
      saveHistory([entry("persisted", "soundcloud", 9)], storage);
      expect(loadHistory(storage)).toEqual([entry("persisted", "soundcloud", 9)]);
      expect(Object.keys(storage.dump())).toEqual([SEARCH_HISTORY_STORAGE_KEY]);
    });

    it("loads [] when the key is absent", () => {
      expect(loadHistory(storage)).toEqual([]);
    });

    it("loads [] instead of throwing on corrupt storage", () => {
      const bad = memoryStorage({ [SEARCH_HISTORY_STORAGE_KEY]: "}{" });
      expect(loadHistory(bad)).toEqual([]);
    });

    it("clearStoredHistory removes the key", () => {
      saveHistory([entry("a")], storage);
      clearStoredHistory(storage);
      expect(storage.dump()).toEqual({});
      expect(loadHistory(storage)).toEqual([]);
    });

    it("survives a storage that throws on every access", () => {
      const hostile = {
        getItem: () => {
          throw new Error("denied");
        },
        setItem: () => {
          throw new Error("denied");
        },
        removeItem: () => {
          throw new Error("denied");
        },
      };
      expect(loadHistory(hostile)).toEqual([]);
      expect(() => saveHistory([entry("a")], hostile)).not.toThrow();
      expect(() => clearStoredHistory(hostile)).not.toThrow();
    });

    it("tolerates a null storage (SSR / privacy mode)", () => {
      expect(loadHistory(null)).toEqual([]);
      expect(() => saveHistory([entry("a")], null)).not.toThrow();
    });
  });

  describe("sameEntry", () => {
    it("compares platform and case-insensitive query", () => {
      expect(sameEntry(entry("Hello", "soundcloud"), " hello ", "soundcloud")).toBe(true);
      expect(sameEntry(entry("Hello", "soundcloud"), "hello", "youtube")).toBe(false);
    });
  });
});
