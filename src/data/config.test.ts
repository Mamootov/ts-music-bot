import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { join } from "node:path";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
} from "node:fs";
import { tmpdir } from "node:os";
import {
  getDefaultConfig,
  loadConfig,
  saveConfig,
  migrateLegacyConfig,
  defaultPlatform,
  mergeSubsonicConfig,
  isProviderEnabled,
  resolveWebBind,
  GATEABLE_PROVIDERS,
} from "./config.js";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    readFileSync: vi.fn(actual.readFileSync),
    writeFileSync: vi.fn(actual.writeFileSync),
    renameSync: vi.fn(actual.renameSync),
  };
});

describe("mergeSubsonicConfig", () => {
  const stored = { serverUrl: "https://music.example.com/library", username: "listener", password: "stored-password" };

  it("keeps the saved password when the normalized server and username are unchanged", () => {
    expect(mergeSubsonicConfig(stored, {})).toEqual(stored);
    expect(mergeSubsonicConfig(stored, {
      serverUrl: " https://music.example.com/library/rest/ ", username: " listener ", password: "",
    })).toEqual({ ...stored, serverUrl: "https://music.example.com/library/rest" });
  });

  it.each([
    { setting: "server host", input: { serverUrl: "https://other.example.com/library" } },
    { setting: "server base path", input: { serverUrl: "https://music.example.com/other" } },
    { setting: "username", input: { username: "other-listener" } },
  ])("clears the saved password when only the $setting changes", ({ input }) => {
    expect(mergeSubsonicConfig(stored, { ...input, password: "" })).toEqual({ ...stored, ...input, password: "" });
  });

  it("uses a supplied password for a changed account", () => {
    const input = { username: "other-listener", password: " new password " };
    expect(mergeSubsonicConfig(stored, input)).toEqual({ ...stored, ...input });
  });
});

describe("resolveWebBind", () => {
  it("returns configured host and port by default", () => {
    expect(resolveWebBind({ webHost: "127.0.0.1", webPort: 19300 }, {})).toEqual({
      host: "127.0.0.1",
      port: 19300,
    });
  });

  it("applies WEB_HOST and WEB_PORT overrides when valid", () => {
    expect(resolveWebBind({ webHost: "127.0.0.1", webPort: 19300 }, { WEB_HOST: "0.0.0.0", WEB_PORT: "28123" })).toEqual({
      host: "0.0.0.0",
      port: 28123,
    });
  });

  it("ignores invalid WEB_PORT values", () => {
    expect(resolveWebBind({ webHost: "127.0.0.1", webPort: 19300 }, { WEB_PORT: "99999" })).toEqual({
      host: "127.0.0.1",
      port: 19300,
    });
    expect(resolveWebBind({ webHost: "127.0.0.1", webPort: 19300 }, { WEB_PORT: "abc" })).toEqual({
      host: "127.0.0.1",
      port: 19300,
    });
  });
});

describe("config", () => {
  const dirs: string[] = [];

  function makeTmpDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "tsmusicbot-test-"));
    dirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const d of dirs) {
      rmSync(d, { recursive: true, force: true });
    }
    dirs.length = 0;
  });

  it.each(["false", "true", 1, null])("rejects non-boolean guest and local switches (%j) even with upload permission", (value) => {
    const path = join(makeTmpDir(), "config.json");
    writeFileSync(path, JSON.stringify({
      guestMode: { enabled: value, permissions: { uploadLocalAudio: true } },
      localAudioEnabled: value,
    }));
    const config = loadConfig(path);
    expect.soft(config.guestMode.enabled).toBe(false);
    expect(isProviderEnabled(config, "local")).toBe(false);
  });

  it("keeps local playback and the existing queue policy on upgrade without granting uploads", () => {
    const path = join(makeTmpDir(), "config.json");
    writeFileSync(path, JSON.stringify({
      guestMode: { enabled: true, bots: ["room"], permissions: { addToQueue: false, playNext: true } },
    }));
    const config = loadConfig(path);
    expect(isProviderEnabled(config, "local")).toBe(true);
    expect(config.guestMode).toMatchObject({
      enabled: true, bots: ["room"], permissions: { addToQueue: false, playNext: true, uploadLocalAudio: false },
    });
  });

  it("returns default config when file does not exist", () => {
    const config = loadConfig("/nonexistent/path/config.json");
    expect(config).toEqual(getDefaultConfig());
    expect(config.webHost).toBe("127.0.0.1");
    expect(config.webPort).toBe(19300);
    expect(config.locale).toBe("en");
  });

  it("defaults to free global sources with self-hosted libraries opt-in", () => {
    const config = getDefaultConfig();
    expect(GATEABLE_PROVIDERS).toEqual(["youtube", "soundcloud", "stream", "jellyfin", "subsonic"]);
    expect(config.enabledProviders).toEqual(["youtube", "soundcloud", "stream"]);
    expect(config.enabledProviders).not.toContain("jellyfin");
    expect(config.enabledProviders).not.toContain("subsonic");
    expect(defaultPlatform(config)).toBe("youtube");
  });

  it("forces locale to en and drops removed China/Spotify keys on load", () => {
    const path = join(makeTmpDir(), "config.json");
    writeFileSync(
      path,
      JSON.stringify({
        locale: "zh",
        neteaseApiPort: 3001,
        qqMusicApiPort: 3200,
        perUserMusicAccounts: true,
        spotify: { enabled: true },
        enabledProviders: ["netease", "qq", "youtube"],
      }),
    );
    const config = loadConfig(path);
    expect(config.locale).toBe("en");
    expect(config.enabledProviders).toEqual(["youtube"]);
    expect("neteaseApiPort" in config).toBe(false);
    expect("qqMusicApiPort" in config).toBe(false);
    expect("perUserMusicAccounts" in config).toBe(false);
    expect("spotify" in config).toBe(false);
  });

  it("falls back to default global enabledProviders when legacy config contains only removed China providers (#33)", () => {
    const legacyPath = join(makeTmpDir(), "legacy-providers.json");
    writeFileSync(
      legacyPath,
      JSON.stringify({ enabledProviders: ["netease", "qq", "bilibili", "kugou"] }),
    );
    const migrated = loadConfig(legacyPath);
    expect(migrated.enabledProviders).toEqual(["youtube", "soundcloud", "stream"]);

    // Explicit empty array stays empty (intentional disable-all)
    const emptyPath = join(makeTmpDir(), "empty-providers.json");
    writeFileSync(emptyPath, JSON.stringify({ enabledProviders: [] }));
    expect(loadConfig(emptyPath).enabledProviders).toEqual([]);
  });

  it("defaults proxy to disabled HTTP proxy and sanitizes malformed proxy fields", () => {
    const defaults = getDefaultConfig();
    expect(defaults.proxy).toEqual({
      enabled: false,
      protocol: "http",
      host: "",
      port: 7890,
      username: "",
      password: "",
    });

    const path = join(makeTmpDir(), "config.json");
    writeFileSync(
      path,
      JSON.stringify({
        proxy: {
          enabled: "yes",
          protocol: "ftp",
          host: "  127.0.0.1  ",
          port: 99999,
          username: 42,
          password: null,
        },
      }),
    );
    const loaded = loadConfig(path);
    expect(loaded.proxy).toEqual({
      enabled: false,
      protocol: "http",
      host: "127.0.0.1",
      port: 7890,
      username: "",
      password: "",
    });
  });

  it("preserves valid SOCKS5 proxy config across save/load", () => {
    const path = join(makeTmpDir(), "config.json");
    const cfg = getDefaultConfig();
    cfg.proxy = {
      enabled: true,
      protocol: "socks5",
      host: "127.0.0.1",
      port: 1080,
      username: "user",
      password: "secret",
    };
    saveConfig(path, cfg);
    expect(loadConfig(path).proxy).toEqual(cfg.proxy);
  });

  it("defaults voice ducking to disabled at 30 percent", () => {
    expect(getDefaultConfig().voiceDucking).toEqual({
      enabled: false,
      volumePercent: 30,
    });
  });

  it("fills voiceDucking defaults for legacy and partial configs", () => {
    const dir = makeTmpDir();
    const legacyPath = join(dir, "legacy.json");
    writeFileSync(legacyPath, JSON.stringify({ webPort: 4000 }));
    expect(loadConfig(legacyPath).voiceDucking).toEqual({
      enabled: false,
      volumePercent: 30,
    });

    const partialPath = join(dir, "partial.json");
    writeFileSync(partialPath, JSON.stringify({ voiceDucking: { enabled: true } }));
    expect(loadConfig(partialPath).voiceDucking).toEqual({
      enabled: true,
      volumePercent: 30,
    });
  });

  it("loadConfig preserves valid voiceDucking values including range endpoints", () => {
    const dir = makeTmpDir();
    for (const volumePercent of [0, 37.5, 100]) {
      const path = join(dir, `voice-ducking-${volumePercent}.json`);
      writeFileSync(
        path,
        JSON.stringify({ voiceDucking: { enabled: true, volumePercent } }),
      );
      expect(loadConfig(path).voiceDucking).toEqual({ enabled: true, volumePercent });
    }
  });

  it("loadConfig strictly sanitizes malformed voiceDucking values", () => {
    const dir = makeTmpDir();
    const malformed: Array<{ name: string; json: string }> = [
      { name: "null-block", json: JSON.stringify({ voiceDucking: null }) },
      { name: "array-block", json: JSON.stringify({ voiceDucking: [true, 10] }) },
      { name: "string-block", json: JSON.stringify({ voiceDucking: "on" }) },
      { name: "wrong-types", json: JSON.stringify({ voiceDucking: { enabled: "yes", volumePercent: "25" } }) },
      { name: "below-range", json: JSON.stringify({ voiceDucking: { enabled: true, volumePercent: -1 } }) },
      { name: "above-range", json: JSON.stringify({ voiceDucking: { enabled: true, volumePercent: 101 } }) },
      { name: "non-finite", json: '{"voiceDucking":{"enabled":true,"volumePercent":1e309}}' },
    ];

    for (const testCase of malformed) {
      const path = join(dir, `${testCase.name}.json`);
      writeFileSync(path, testCase.json);
      const loaded = loadConfig(path).voiceDucking;
      if (testCase.name === "below-range" || testCase.name === "above-range" || testCase.name === "non-finite") {
        expect(loaded).toEqual({ enabled: true, volumePercent: 30 });
      } else {
        expect(loaded).toEqual({ enabled: false, volumePercent: 30 });
      }
    }
  });

  it("never infers Subsonic opt-in from credentials or a stale default", () => {
    const path = join(makeTmpDir(), "config.json");
    const subsonic = { serverUrl: "https://music.example", username: "alice", password: "test" };
    for (const enabledProviders of [undefined, null, [], ["youtube"]]) {
      writeFileSync(path, JSON.stringify({ subsonic, enabledProviders, defaultPlatform: "subsonic" }));
      const config = loadConfig(path);
      expect(config.subsonic).toEqual(subsonic);
      expect(config.enabledProviders).not.toContain("subsonic");
      expect(config.defaultPlatform).toBeNull();
      expect(defaultPlatform(config)).not.toBe("subsonic");
    }
  });

  it("defaultPlatform follows priority order and honors explicit enabled preference", () => {
    const config = getDefaultConfig();
    expect(defaultPlatform(config)).toBe("youtube");

    config.defaultPlatform = "soundcloud";
    expect(defaultPlatform(config)).toBe("soundcloud");

    config.defaultPlatform = "jellyfin";
    expect(defaultPlatform(config)).toBe("youtube");

    config.enabledProviders = [...config.enabledProviders, "jellyfin"];
    expect(defaultPlatform(config)).toBe("jellyfin");

    config.defaultPlatform = null;
    config.enabledProviders = ["jellyfin"];
    expect(defaultPlatform(config)).toBe("jellyfin");

    config.enabledProviders = [];
    expect(defaultPlatform(config)).toBe("youtube");
  });

  it("loadConfig keeps valid enabled defaultPlatform and nulls invalid ones", () => {
    const dir = makeTmpDir();
    const pValid = join(dir, "valid.json");
    writeFileSync(pValid, JSON.stringify({ defaultPlatform: "soundcloud" }));
    expect(loadConfig(pValid).defaultPlatform).toBe("soundcloud");

    const p1 = join(dir, "c1.json");
    writeFileSync(p1, JSON.stringify({ defaultPlatform: "bogus" }));
    expect(loadConfig(p1).defaultPlatform).toBeNull();

    const p2 = join(dir, "c2.json");
    writeFileSync(p2, JSON.stringify({ enabledProviders: ["youtube"], defaultPlatform: "soundcloud" }));
    expect(loadConfig(p2).defaultPlatform).toBeNull();

    const p3 = join(dir, "c3.json");
    writeFileSync(p3, JSON.stringify({ defaultPlatform: 42 }));
    expect(loadConfig(p3).defaultPlatform).toBeNull();
  });

  it("defaults and round-trips audioQuality for retained self-hosted libraries", () => {
    const config = getDefaultConfig();
    expect(config.audioQuality).toEqual({
      jellyfin: "direct",
      subsonic: "direct",
    });

    const dir = makeTmpDir();
    const path = join(dir, "config.json");
    config.audioQuality = { jellyfin: "320", subsonic: "higher" };
    saveConfig(path, config);
    expect(loadConfig(path).audioQuality).toEqual({ jellyfin: "320", subsonic: "higher" });
  });

  it("creates config file on save and merges partial config with defaults", () => {
    const dir = makeTmpDir();
    const path = join(dir, "sub", "config.json");
    const config = getDefaultConfig();
    saveConfig(path, config);
    expect(loadConfig(path)).toEqual(config);

    const partialPath = join(dir, "partial.json");
    writeFileSync(partialPath, JSON.stringify({ webPort: 8080, webHost: "0.0.0.0" }), "utf-8");
    const loaded = loadConfig(partialPath);
    expect(loaded.webPort).toBe(8080);
    expect(loaded.webHost).toBe("0.0.0.0");
    expect(loaded.locale).toBe("en");
    expect(loaded.theme).toBe("dark");
    expect(loaded.commandPrefix).toBe("!");
    expect(loaded.autoPauseOnEmpty).toBe(false);
  });

  it("migrates a legacy root config into the data dir", () => {
    const root = makeTmpDir();
    const legacyPath = join(root, "config.json");
    const newPath = join(root, "data", "config.json");
    writeFileSync(legacyPath, JSON.stringify({ webPort: 4242, publicUrl: "http://x" }), "utf-8");

    expect(migrateLegacyConfig(legacyPath, newPath)).toBe(true);
    expect(existsSync(newPath)).toBe(true);
    expect(existsSync(legacyPath)).toBe(false);
    const loaded = loadConfig(newPath);
    expect(loaded.webPort).toBe(4242);
    expect(loaded.publicUrl).toBe("http://x");
  });

  it("does NOT overwrite an existing data-dir config during migration", () => {
    const root = makeTmpDir();
    const legacyPath = join(root, "config.json");
    const newPath = join(root, "data", "config.json");
    writeFileSync(legacyPath, JSON.stringify({ webPort: 1111 }), "utf-8");
    saveConfig(newPath, { ...getDefaultConfig(), webPort: 2222 });

    expect(migrateLegacyConfig(legacyPath, newPath)).toBe(false);
    expect(loadConfig(newPath).webPort).toBe(2222);
    expect(existsSync(legacyPath)).toBe(true);
  });
});

describe("guestMode config", () => {
  function loadGuestMode(raw: unknown) {
    const dir = mkdtempSync(join(tmpdir(), "tsmb-cfg-"));
    const p = join(dir, "config.json");
    writeFileSync(p, JSON.stringify(raw));
    try {
      return loadConfig(p).guestMode;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("normalizes bots and strictly coerces permissions", () => {
    expect(loadGuestMode({ guestMode: { bots: 5 } }).bots).toBe("all");
    expect(loadGuestMode({ guestMode: { bots: ["a", 2, "b"] } }).bots).toEqual(["a", "b"]);
    const gm = loadGuestMode({ guestMode: { permissions: { skip: 1, playNext: true } } });
    expect(gm.permissions.skip).toBe(false);
    expect(gm.permissions.playNext).toBe(true);
  });
});

describe("adminGroups normalization", () => {
  function loadAdminGroups(raw: unknown) {
    const dir = mkdtempSync(join(tmpdir(), "tsmb-cfg-"));
    const p = join(dir, "config.json");
    writeFileSync(p, JSON.stringify(raw));
    try {
      return loadConfig(p).adminGroups;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("keeps non-negative integers and filters invalid values", () => {
    expect(loadAdminGroups({})).toEqual([]);
    expect(loadAdminGroups({ adminGroups: [6, 8] })).toEqual([6, 8]);
    expect(loadAdminGroups({ adminGroups: [6, -1, 2.5, "8", null] })).toEqual([6]);
    expect(loadAdminGroups({ adminGroups: "6" })).toEqual([]);
  });
});

describe("saveConfig atomic write", () => {
  const dirs: string[] = [];
  function makeTmpDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "tsmb-atomic-"));
    dirs.push(dir);
    return dir;
  }
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  it("writes via a same-dir temp file then renameSync onto the final path", () => {
    const dir = makeTmpDir();
    const path = join(dir, "config.json");
    saveConfig(path, getDefaultConfig());
    expect(vi.mocked(renameSync)).toHaveBeenCalled();
    const [from, to] = vi.mocked(renameSync).mock.calls[0] as [string, string];
    expect(to).toBe(path);
    expect(String(from)).not.toBe(path);
    expect(readdirSync(dir).filter((f) => f.includes(".tmp"))).toEqual([]);
  });

  it("cleans up the temp file when rename fails", () => {
    const dir = makeTmpDir();
    const path = join(dir, "config.json");
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw new Error("rename boom");
    });
    expect(() => saveConfig(path, getDefaultConfig())).toThrow(/rename boom/);
    expect(readdirSync(dir).filter((f) => f.includes(".tmp"))).toEqual([]);
  });
});

describe("loadConfig error handling", () => {
  const dirs: string[] = [];
  function makeTmpDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "tsmb-load-"));
    dirs.push(dir);
    return dir;
  }
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  it("rethrows non-ENOENT read errors instead of returning defaults", () => {
    const dir = makeTmpDir();
    const path = join(dir, "config.json");
    saveConfig(path, { ...getDefaultConfig(), adminPassword: "keep-me" });
    vi.mocked(readFileSync).mockImplementationOnce(() => {
      const err = new Error("EBUSY: resource busy") as NodeJS.ErrnoException;
      err.code = "EBUSY";
      throw err;
    });
    expect(() => loadConfig(path)).toThrow(/EBUSY/);
    expect(loadConfig(path).adminPassword).toBe("keep-me");
  });

  it("backs up corrupt JSON and non-object JSON to *.corrupt-*", () => {
    for (const content of ["{ not: valid", "null", "[]", "42"]) {
      const dir = makeTmpDir();
      const path = join(dir, "config.json");
      writeFileSync(path, content, "utf-8");
      const loaded = loadConfig(path);
      expect(loaded).toEqual(getDefaultConfig());
      const backups = readdirSync(dir).filter((f) => f.includes(".corrupt-"));
      expect(backups.length).toBeGreaterThan(0);
      expect(readFileSync(join(dir, backups[0]), "utf-8")).toBe(content);
    }
  });
});
