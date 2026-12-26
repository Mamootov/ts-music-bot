import { describe, it, expect } from "vitest";
import { parseCommand, parsePokeCommand, canRunCommand, isAdminCommand, isPokeAllowed } from "./commands.js";

describe("Command Parser", () => {
  it("parses simple command including UTF-8 queries", () => {
    const result = parseCommand("!play همایون شجریان", "!");
    expect(result).not.toBeNull();
    expect(result!.name).toBe("play");
    expect(result!.args).toBe("همایون شجریان");
    expect(result!.rawArgs).toEqual(["همایون", "شجریان"]);
  });

  it("parses command with source flags (-y, -s, -j, -u)", () => {
    for (const flag of ["y", "s", "j", "u"]) {
      const result = parseCommand(`!play -${flag} Pink Floyd`, "!");
      expect(result!.name).toBe("play");
      expect(result!.flags.has(flag)).toBe(true);
      expect(result!.args).toBe("Pink Floyd");
    }
  });

  it("returns null for non-command messages", () => {
    expect(parseCommand("hello world", "!")).toBeNull();
    expect(parseCommand("", "!")).toBeNull();
  });

  it("handles custom prefix", () => {
    const result = parseCommand("/play test", "/");
    expect(result!.name).toBe("play");
    expect(result!.args).toBe("test");
  });

  it("resolves default aliases (p, s, n) and built-in command aliases (pn, find, list)", () => {
    const aliases = { p: "play", s: "skip", n: "next" };
    expect(parseCommand("!p Bohemian Rhapsody", "!", aliases)).toMatchObject({
      name: "play",
      args: "Bohemian Rhapsody",
    });
    expect(parseCommand("!s", "!", aliases)).toMatchObject({ name: "skip" });
    expect(parseCommand("!n", "!", aliases)).toMatchObject({ name: "next" });
    expect(parseCommand("!pn song", "!", aliases)).toMatchObject({ name: "pn", args: "song" });
    expect(parseCommand("!find jazz", "!", aliases)).toMatchObject({ name: "find", args: "jazz" });
    expect(parseCommand("!list", "!", aliases)).toMatchObject({ name: "list" });
  });

  it("parses command with no args", () => {
    const result = parseCommand("!pause", "!");
    expect(result!.name).toBe("pause");
    expect(result!.args).toBe("");
    expect(result!.rawArgs).toEqual([]);
  });

  it("parses vol, mode, and remove commands", () => {
    expect(parseCommand("!vol 80", "!")).toMatchObject({ name: "vol", args: "80" });
    expect(parseCommand("!mode loop", "!")).toMatchObject({ name: "mode", args: "loop" });
    expect(parseCommand("!remove 3", "!")).toMatchObject({ name: "remove", args: "3" });
  });
});

describe("isAdminCommand classification", () => {
  it("treats stop/clear/remove/move/vol/mode as admin", () => {
    for (const c of ["stop", "clear", "remove", "move", "vol", "mode"]) {
      expect(isAdminCommand(c)).toBe(true);
    }
  });

  it("treats play, skip, pause, resume, queue, now, vote, help as NOT admin", () => {
    for (const c of ["play", "add", "playnext", "skip", "pause", "resume", "queue", "now", "vote", "help"]) {
      expect(isAdminCommand(c)).toBe(false);
    }
  });
});

describe("canRunCommand (channel chat admin gate)", () => {
  it("allows any public command regardless of groups", () => {
    expect(canRunCommand("play", [], [6])).toBe(true);
    expect(canRunCommand("skip", [], [6])).toBe(true);
  });

  it("allows admin commands when config.adminGroups is empty (decoupled from per-bot poke allow-lists)", () => {
    expect(canRunCommand("stop", [], [])).toBe(true);
    expect(canRunCommand("vol", [], [])).toBe(true);
    expect(canRunCommand("clear", [], [])).toBe(true);
  });

  it("allows admin command when an invoker group matches (string vs number)", () => {
    expect(canRunCommand("stop", ["6"], [6])).toBe(true);
    expect(canRunCommand("stop", [6], [6])).toBe(true);
    expect(canRunCommand("vol", ["8", "6"], [6])).toBe(true);
  });

  it("denies admin command when no invoker group matches or groups are empty", () => {
    expect(canRunCommand("stop", ["8"], [6])).toBe(false);
    expect(canRunCommand("clear", [], [6])).toBe(false);
  });
});

describe("isPokeAllowed (fail-closed poke/DM allow-list check)", () => {
  it("fails closed (returns false) when both effectivePokeGroups and allowedUsers are empty", () => {
    expect(isPokeAllowed("uid-alice=", ["6", "8"], [], [])).toBe(false);
    expect(isPokeAllowed("", [], [], [])).toBe(false);
  });

  it("allows exact trimmed UID match in allowedUsers even with empty groups", () => {
    expect(isPokeAllowed("uid-alice=", [], [], ["uid-alice="])).toBe(true);
    expect(isPokeAllowed("  uid-alice=  ", [], [], [" uid-alice= "])).toBe(true);
    expect(isPokeAllowed("uid-bob=", [], [], ["uid-alice="])).toBe(false);
    expect(isPokeAllowed("", [], [], [""])).toBe(false);
  });

  it("allows normalized server group match (string or number) against effectivePokeGroups", () => {
    expect(isPokeAllowed("uid-bob=", ["6"], [6, 12], [])).toBe(true);
    expect(isPokeAllowed("uid-bob=", [12], [6, 12], [])).toBe(true);
    expect(isPokeAllowed("uid-bob=", ["99"], [6, 12], [])).toBe(false);
  });
});

describe("parsePokeCommand (prefixed and unprefixed poke grammar)", () => {
  const aliases = { p: "play", s: "skip", n: "next" };

  it("parses unprefixed known commands with and without arguments", () => {
    expect(parsePokeCommand("play Pink Floyd", "!", aliases)).toEqual({
      name: "play",
      args: "Pink Floyd",
      rawArgs: ["Pink", "Floyd"],
      flags: new Set(),
    });
    expect(parsePokeCommand("vol 50", "!", aliases)).toEqual({
      name: "vol",
      args: "50",
      rawArgs: ["50"],
      flags: new Set(),
    });
    expect(parsePokeCommand("skip", "!", aliases)).toEqual({
      name: "skip",
      args: "",
      rawArgs: [],
      flags: new Set(),
    });
    expect(parsePokeCommand("HELP", "!", aliases)).toEqual({
      name: "help",
      args: "",
      rawArgs: [],
      flags: new Set(),
    });
  });

  it("parses prefixed commands identically to channel chat", () => {
    expect(parsePokeCommand("!play Bohemian Rhapsody", "!", aliases)).toEqual({
      name: "play",
      args: "Bohemian Rhapsody",
      rawArgs: ["Bohemian", "Rhapsody"],
      flags: new Set(),
    });
    expect(parsePokeCommand("!pause", "!", aliases)).toEqual({
      name: "pause",
      args: "",
      rawArgs: [],
      flags: new Set(),
    });
  });

  it("resolves configured aliases and built-in aliases with or without prefix", () => {
    expect(parsePokeCommand("p song title", "!", aliases)).toMatchObject({
      name: "play",
      args: "song title",
    });
    expect(parsePokeCommand("n", "!", aliases)).toMatchObject({ name: "next" });
    expect(parsePokeCommand("s", "!", aliases)).toMatchObject({ name: "skip" });
    expect(parsePokeCommand("pn next track", "!", aliases)).toMatchObject({
      name: "pn",
      args: "next track",
    });
    expect(parsePokeCommand("find lofi", "!", aliases)).toMatchObject({
      name: "find",
      args: "lofi",
    });
    expect(parsePokeCommand("list", "!", aliases)).toMatchObject({ name: "list" });
  });

  it("extracts single-letter flags from poke commands", () => {
    const parsed = parsePokeCommand("play -s chill beats", "!", aliases);
    expect(parsed).not.toBeNull();
    expect(parsed!.name).toBe("play");
    expect(parsed!.flags.has("s")).toBe(true);
    expect(parsed!.args).toBe("chill beats");
  });

  it("returns null for empty, whitespace-only, prefix-only, or unrecognized poke text", () => {
    expect(parsePokeCommand("", "!", aliases)).toBeNull();
    expect(parsePokeCommand("   \t  ", "!", aliases)).toBeNull();
    expect(parsePokeCommand("!", "!", aliases)).toBeNull();
    expect(parsePokeCommand("hey bot are you awake?", "!", aliases)).toBeNull();
    expect(parsePokeCommand("!nonexistent arg", "!", aliases)).toBeNull();
  });
});
