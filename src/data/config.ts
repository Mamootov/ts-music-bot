import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  copyFileSync,
  rmSync,
  renameSync,
} from "node:fs";
import { dirname } from "node:path";
import type { BotAccess, GuestPermissions } from "./permissions.js";
import { GUEST_PERMISSION_FLAGS } from "./permissions.js";

export interface GuestModeConfig {
  enabled: boolean;
  bots: BotAccess; // "all" | string[]
  permissions: GuestPermissions;
}

export interface ProxyConfig {
  enabled: boolean;
  protocol: "http" | "socks5";
  host: string;
  port: number;
  username: string;
  password: string;
}

export interface JellyfinConfig {
  /** Base URL of the Jellyfin server, e.g. "https://jellyfin.example.com". */
  serverUrl: string;
  authMode: "userpass" | "apikey";
  username: string;
  password: string;
  apiKey: string;
  userId: string;
}

export interface SubsonicConfig {
  serverUrl: string;
  username: string;
  password: string;
}

export function subsonicRestUrl(serverUrl: string): URL | null {
  const url = URL.parse(serverUrl);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    return null;
  }
  url.pathname = url.pathname.replace(/\/+$/, "").replace(/\/rest$/, "") + "/rest/";
  return url;
}

export function mergeSubsonicConfig(stored: SubsonicConfig, input: Partial<SubsonicConfig>): SubsonicConfig {
  const serverUrl = typeof input.serverUrl === "string"
    ? input.serverUrl.trim().replace(/\/+$/, "")
    : stored.serverUrl;
  const username = typeof input.username === "string" ? input.username.trim() : stored.username;
  const restUrl = subsonicRestUrl(serverUrl)?.href;
  const sameAccount = username === stored.username && (
    serverUrl === stored.serverUrl || (restUrl !== undefined && restUrl === subsonicRestUrl(stored.serverUrl)?.href)
  );
  const password = typeof input.password === "string" && input.password.length > 0
    ? input.password
    : sameAccount ? stored.password : "";
  return { serverUrl, username, password };
}

/** Per-provider audio quality retained for optional self-hosted libraries. */
export interface AudioQualityConfig {
  jellyfin: string;
  subsonic: string;
}

export interface VoiceDuckingConfig {
  enabled: boolean;
  /** Percentage of the normal playback volume retained while someone speaks. */
  volumePercent: number;
}

/**
 * Providers gated by `enabledProviders`.
 * "local" is governed by `localAudioEnabled`.
 */
export const GATEABLE_PROVIDERS = [
  "youtube",
  "soundcloud",
  "stream",
  "jellyfin",
  "subsonic",
] as const;
export type GateableProvider = (typeof GATEABLE_PROVIDERS)[number];

/** Whether a platform may be used for search/playback under the current config. */
export function isProviderEnabled(config: BotConfig, platform: string): boolean {
  if (platform === "local") return config.localAudioEnabled !== false;
  return config.enabledProviders.includes(platform as GateableProvider);
}

/**
 * The default platform for !play/!add/!playlist and REST/WebUI calls that omit a platform.
 * Honors an explicit enabled `config.defaultPlatform`, otherwise falls back in priority order
 * with `"youtube"` as the primary default.
 */
export function defaultPlatform(config: BotConfig): GateableProvider {
  const pref = config.defaultPlatform;
  if (pref && config.enabledProviders.includes(pref)) return pref;
  for (const p of ["youtube", "soundcloud", "stream", "jellyfin", "subsonic"] as const) {
    if (config.enabledProviders.includes(p)) return p;
  }
  return "youtube";
}

export interface BotConfig {
  webHost: string;
  webPort: number;
  locale: "en";
  theme: "dark" | "light";
  commandPrefix: string;
  commandAliases: Record<string, string>;
  adminPassword: string;
  adminGroups: number[];
  autoReturnDelay: number;
  autoPauseOnEmpty: boolean;
  /** Lower music volume while voice from another client is being received. */
  voiceDucking: VoiceDuckingConfig;
  idleTimeoutMinutes: number;
  /** Enable uploading and playback of server-stored local audio files. */
  localAudioEnabled: boolean;
  /** Enable named save/load of queues (chat + web) and auto-restore across restarts. */
  savedQueuesEnabled: boolean;
  /** When true, immediate !play / play-song inserts after the current track instead of clearing the queue. */
  playKeepsQueue: boolean;
  /** Extra attempts to re-resolve a playable URL before reporting failure (0..5). */
  playUrlRetries: number;
  /** Optional public base URL used when generating share links. */
  publicUrl: string;
  /** When true, Express trusts X-Forwarded-* headers from a reverse proxy. */
  trustProxy: boolean;
  /** Single global HTTP/SOCKS5 proxy configuration for outbound media fetches. */
  proxy: ProxyConfig;
  guestMode: GuestModeConfig;
  jellyfin: JellyfinConfig;
  subsonic: SubsonicConfig;
  audioQuality: AudioQualityConfig;
  enabledProviders: GateableProvider[];
  defaultPlatform: GateableProvider | null;
}

export function getDefaultConfig(): BotConfig {
  return {
    webHost: "127.0.0.1",
    webPort: 19300,
    locale: "en",
    theme: "dark",
    commandPrefix: "!",
    commandAliases: { p: "play", s: "skip", n: "next" },
    adminPassword: "",
    adminGroups: [],
    autoReturnDelay: 300,
    autoPauseOnEmpty: false,
    voiceDucking: {
      enabled: false,
      volumePercent: 30,
    },
    idleTimeoutMinutes: 0,
    localAudioEnabled: true,
    savedQueuesEnabled: false,
    playKeepsQueue: false,
    playUrlRetries: 2,
    publicUrl: "",
    trustProxy: false,
    proxy: {
      enabled: false,
      protocol: "http",
      host: "",
      port: 7890,
      username: "",
      password: "",
    },
    guestMode: {
      enabled: false,
      bots: "all",
      permissions: {
        addToQueue: true,
        uploadLocalAudio: false,
        playNext: false,
        playNow: false,
        skip: false,
        transport: false,
        removeClear: false,
        playMode: false,
        playCollection: false,
      },
    },
    subsonic: { serverUrl: "", username: "", password: "" },
    jellyfin: {
      serverUrl: "",
      authMode: "userpass",
      username: "",
      password: "",
      apiKey: "",
      userId: "",
    },
    audioQuality: {
      jellyfin: "direct",
      subsonic: "direct",
    },
    enabledProviders: ["youtube", "soundcloud", "stream"],
    defaultPlatform: null,
  };
}

/** Resolve effective HTTP bind host and port with WEB_HOST / WEB_PORT env overrides. */
export function resolveWebBind(
  config: Pick<BotConfig, "webHost" | "webPort">,
  env: NodeJS.ProcessEnv = process.env,
): { host: string; port: number } {
  const envHost = typeof env.WEB_HOST === "string" ? env.WEB_HOST.trim() : "";
  const host = envHost || config.webHost || "127.0.0.1";

  let port = config.webPort;
  if (typeof env.WEB_PORT === "string" && env.WEB_PORT.trim() !== "") {
    const parsed = Number(env.WEB_PORT.trim());
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
      port = parsed;
    }
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    port = 19300;
  }
  return { host, port };
}

function backupCorruptConfig(path: string): void {
  const backup = `${path}.corrupt-${Date.now()}`;
  try {
    renameSync(path, backup);
  } catch {
    copyFileSync(path, backup);
  }
}

export function loadConfig(path: string): BotConfig {
  const defaults = getDefaultConfig();

  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return defaults;
    }
    throw err;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    backupCorruptConfig(path);
    return defaults;
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    backupCorruptConfig(path);
    return defaults;
  }
  const partial = parsed as Record<string, unknown>;

  const rawWebHost = typeof partial.webHost === "string" ? partial.webHost.trim() : "";
  const webHost = rawWebHost || defaults.webHost;

  const rawWebPort = partial.webPort;
  const webPort =
    typeof rawWebPort === "number" && Number.isInteger(rawWebPort) && rawWebPort >= 1 && rawWebPort <= 65535
      ? rawWebPort
      : defaults.webPort;

  const theme: "dark" | "light" = partial.theme === "light" ? "light" : "dark";

  const rawPrefix = typeof partial.commandPrefix === "string" ? partial.commandPrefix.trim() : "";
  const commandPrefix = rawPrefix.length >= 1 && rawPrefix.length <= 8 ? rawPrefix : defaults.commandPrefix;

  const commandAliases: Record<string, string> = { ...defaults.commandAliases };
  if (
    partial.commandAliases !== null &&
    typeof partial.commandAliases === "object" &&
    !Array.isArray(partial.commandAliases)
  ) {
    const cleaned: Record<string, string> = {};
    for (const [k, v] of Object.entries(partial.commandAliases as Record<string, unknown>)) {
      if (typeof k === "string" && k.trim() && typeof v === "string" && v.trim()) {
        cleaned[k.trim().toLowerCase()] = v.trim().toLowerCase();
      }
    }
    if (Object.keys(cleaned).length > 0) {
      Object.assign(commandAliases, cleaned);
    }
  }

  const adminPassword = typeof partial.adminPassword === "string" ? partial.adminPassword : defaults.adminPassword;

  const adminGroups = Array.isArray(partial.adminGroups)
    ? partial.adminGroups.filter(
        (g): g is number => typeof g === "number" && Number.isInteger(g) && g >= 0,
      )
    : defaults.adminGroups;

  const rawAutoReturn = partial.autoReturnDelay;
  const autoReturnDelay =
    typeof rawAutoReturn === "number" && Number.isFinite(rawAutoReturn) && rawAutoReturn >= 0
      ? rawAutoReturn
      : defaults.autoReturnDelay;

  const autoPauseOnEmpty = partial.autoPauseOnEmpty === true;

  const rawIdleTimeout = partial.idleTimeoutMinutes;
  const idleTimeoutMinutes =
    typeof rawIdleTimeout === "number" && Number.isFinite(rawIdleTimeout) && rawIdleTimeout >= 0
      ? rawIdleTimeout
      : defaults.idleTimeoutMinutes;

  const publicUrl = typeof partial.publicUrl === "string" ? partial.publicUrl : defaults.publicUrl;
  const trustProxy = partial.trustProxy === true;

  const rawGm = partial.guestMode;
  const partialGm = (
    rawGm !== null && typeof rawGm === "object" && !Array.isArray(rawGm) ? rawGm : {}
  ) as Partial<GuestModeConfig>;
  const gm: GuestModeConfig = {
    enabled: partialGm.enabled === true,
    bots:
      partialGm.bots === "all"
        ? "all"
        : Array.isArray(partialGm.bots)
          ? partialGm.bots.filter((id): id is string => typeof id === "string")
          : defaults.guestMode.bots,
    permissions: { ...defaults.guestMode.permissions },
  };
  const partialPerms = partialGm.permissions;
  if (
    partialPerms !== null &&
    typeof partialPerms === "object" &&
    !Array.isArray(partialPerms)
  ) {
    Object.assign(gm.permissions, partialPerms);
  }
  for (const f of GUEST_PERMISSION_FLAGS) {
    gm.permissions[f] = gm.permissions[f] === true;
  }

  const rawProxy = partial.proxy;
  const partialProxy = (
    rawProxy !== null && typeof rawProxy === "object" && !Array.isArray(rawProxy) ? rawProxy : {}
  ) as Partial<ProxyConfig>;
  const proxyHost = typeof partialProxy.host === "string" ? partialProxy.host.trim() : defaults.proxy.host;
  const rawProxyPort = partialProxy.port;
  const proxyPort =
    typeof rawProxyPort === "number" && Number.isInteger(rawProxyPort) && rawProxyPort >= 1 && rawProxyPort <= 65535
      ? rawProxyPort
      : defaults.proxy.port;
  const proxy: ProxyConfig = {
    enabled: partialProxy.enabled === true,
    protocol: partialProxy.protocol === "socks5" ? "socks5" : "http",
    host: proxyHost,
    port: proxyPort,
    username: typeof partialProxy.username === "string" ? partialProxy.username : "",
    password: typeof partialProxy.password === "string" ? partialProxy.password : "",
  };

  const rawJf = partial.jellyfin;
  const partialJf = (
    rawJf !== null && typeof rawJf === "object" && !Array.isArray(rawJf) ? rawJf : {}
  ) as Partial<JellyfinConfig>;
  const jellyfin: JellyfinConfig = {
    serverUrl:
      typeof partialJf.serverUrl === "string"
        ? partialJf.serverUrl.trim().replace(/\/+$/, "")
        : defaults.jellyfin.serverUrl,
    authMode: partialJf.authMode === "apikey" ? "apikey" : defaults.jellyfin.authMode,
    username: typeof partialJf.username === "string" ? partialJf.username : defaults.jellyfin.username,
    password: typeof partialJf.password === "string" ? partialJf.password : defaults.jellyfin.password,
    apiKey: typeof partialJf.apiKey === "string" ? partialJf.apiKey : defaults.jellyfin.apiKey,
    userId: typeof partialJf.userId === "string" ? partialJf.userId : defaults.jellyfin.userId,
  };

  const rawSub = partial.subsonic;
  const partialSub = (
    rawSub !== null && typeof rawSub === "object" && !Array.isArray(rawSub) ? rawSub : {}
  ) as Partial<SubsonicConfig>;
  const configuredSubsonic = mergeSubsonicConfig(defaults.subsonic, partialSub);

  const enabledProviders = (() => {
    if (!Array.isArray(partial.enabledProviders)) return [...defaults.enabledProviders];
    const filtered = partial.enabledProviders.filter((p): p is GateableProvider =>
      (GATEABLE_PROVIDERS as readonly string[]).includes(p as string),
    );
    // Legacy configs containing only removed providers (e.g. ["netease", "qq"])
    // should migrate to the global defaults rather than disabling every source.
    if (partial.enabledProviders.length > 0 && filtered.length === 0) {
      return [...defaults.enabledProviders];
    }
    return filtered;
  })();

  const savedQueuesEnabled = partial.savedQueuesEnabled === true;
  const playKeepsQueue = partial.playKeepsQueue === true;

  const rawRetries = partial.playUrlRetries;
  const playUrlRetries =
    typeof rawRetries === "number" && Number.isFinite(rawRetries)
      ? Math.min(5, Math.max(0, Math.trunc(rawRetries)))
      : defaults.playUrlRetries;

  const rawVoiceDucking = partial.voiceDucking;
  const partialVoiceDucking =
    rawVoiceDucking !== null &&
    typeof rawVoiceDucking === "object" &&
    !Array.isArray(rawVoiceDucking)
      ? (rawVoiceDucking as Partial<VoiceDuckingConfig>)
      : {};
  const rawVolumePercent = partialVoiceDucking.volumePercent;
  const voiceDucking: VoiceDuckingConfig = {
    enabled:
      typeof partialVoiceDucking.enabled === "boolean"
        ? partialVoiceDucking.enabled
        : defaults.voiceDucking.enabled,
    volumePercent:
      typeof rawVolumePercent === "number" &&
      Number.isFinite(rawVolumePercent) &&
      rawVolumePercent >= 0 &&
      rawVolumePercent <= 100
        ? rawVolumePercent
        : defaults.voiceDucking.volumePercent,
  };

  const storedDefault = partial.defaultPlatform as string | null | undefined;
  const defaultPlatformPref: GateableProvider | null =
    typeof storedDefault === "string" &&
    (GATEABLE_PROVIDERS as readonly string[]).includes(storedDefault) &&
    enabledProviders.includes(storedDefault as GateableProvider)
      ? (storedDefault as GateableProvider)
      : null;

  const rawAq = partial.audioQuality;
  const partialAq = (
    rawAq !== null && typeof rawAq === "object" && !Array.isArray(rawAq) ? rawAq : {}
  ) as Partial<AudioQualityConfig>;
  const coerceQuality = (v: unknown, fallback: string): string =>
    typeof v === "string" && v.trim() ? v : fallback;
  const audioQuality: AudioQualityConfig = {
    jellyfin: coerceQuality(partialAq.jellyfin, defaults.audioQuality.jellyfin),
    subsonic: coerceQuality(partialAq.subsonic, defaults.audioQuality.subsonic),
  };

  return {
    webHost,
    webPort,
    locale: "en",
    theme,
    commandPrefix,
    commandAliases,
    adminPassword,
    adminGroups,
    autoReturnDelay,
    autoPauseOnEmpty,
    voiceDucking,
    idleTimeoutMinutes,
    localAudioEnabled:
      partial.localAudioEnabled === undefined
        ? defaults.localAudioEnabled
        : partial.localAudioEnabled === true,
    savedQueuesEnabled,
    playKeepsQueue,
    playUrlRetries,
    publicUrl,
    trustProxy,
    proxy,
    guestMode: gm,
    jellyfin,
    subsonic: configuredSubsonic,
    audioQuality,
    enabledProviders,
    defaultPlatform: defaultPlatformPref,
  };
}

export function saveConfig(path: string, config: BotConfig): void {
  mkdirSync(dirname(path), { recursive: true });
  const json = JSON.stringify(config, null, 2);

  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, json, "utf-8");
    renameSync(tmp, path);
  } catch (err) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* best-effort cleanup */
    }
    throw err;
  }
}

export function migrateLegacyConfig(legacyPath: string, newPath: string): boolean {
  try {
    if (legacyPath === newPath) return false;
    if (existsSync(newPath)) return false;
    if (!existsSync(legacyPath)) return false;
    mkdirSync(dirname(newPath), { recursive: true });
    copyFileSync(legacyPath, newPath);
    try {
      rmSync(legacyPath);
    } catch {
      /* leave legacy file if it can't be removed */
    }
    return true;
  } catch {
    return false;
  }
}
