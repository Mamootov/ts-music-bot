import { EventEmitter } from "node:events";
import { ClientType } from "@honeybbq/teamspeak";
import {
  TS3Client,
  type TS3ClientOptions,
  type TS3PluginCommand,
  type TS3PokeEvent,
  type TS3TextMessage,
  type TS3VoiceActivity,
  type TS3VoiceSendFailure,
} from "../ts-protocol/client.js";
import { OpenProtocolManager } from "../ts-protocol/open-protocol.js";
import { AudioPlayer } from "../audio/player.js";
import {
  DEFAULT_ROOM_SETTINGS,
  readRoomSettings,
  saveAutoplayMode,
  type AutoplayMode,
  type RoomSettings,
} from "../data/room-settings.js";
import { ListeningSession } from "./listening.js";
import { blocksProviderForAdvance, resolveUrlWithRetry } from "./url-retry.js";
import { SongUrlUnavailable, toPlayFailure } from "../music/provider.js";
import { PlayQueue, PlayMode, queueRequesterKey, withQueueRequester, type QueuedSong } from "../audio/queue.js";
import type { MusicProvider, Platform, PlayFailure, Song, SongUrlResult } from "../music/provider.js";
import {
  parseCommand,
  parsePokeCommand,
  canRunCommand,
  isPokeAllowed,
  type ParsedCommand,
} from "./commands.js";
import {
  parseSongRef,
  parseSelectionIndex,
  parsePlaylistRef,
  parsePurePlaylistRef,
  parseSpotifyRef,
  isSpotifyCollectionRef,
} from "./song-ref.js";
import { splitTextIntoChunks } from "./text-chunk.js";
import type { Logger } from "../logger.js";
import {
  SHARED_QUEUE_OWNER,
  normalizeAllowedGroups,
  normalizeAllowedUsers,
  type BotDatabase,
  type StoredSong,
} from "../data/database.js";
import {
  isProviderEnabled,
  defaultPlatform,
  type BotConfig,
  type VoiceDuckingConfig,
} from "../data/config.js";
import type { JellyfinPlaybackReporter } from "../music/jellyfin.js";
import type { SubsonicProvider } from "../music/subsonic.js";
import { resolveSoundCloudPublicMetadata, type SoundCloudPublicMetadata } from "../music/soundcloud.js";
import { buildTrackSearchQuery, pickBestTrackMatch } from "../music/track-match.js";
import { filterRelatedCandidates, normalizeTrackFingerprint, relatedTrackKey } from "../music/related.js";
import {
  SpotifyBridge,
  isSpotifyBridgedSongId,
  spotifyTrackToSong,
  type SpotifyResolvedCollection,
} from "../music/spotify-bridge.js";
import { BotProfileManager } from "./profile.js";
import type { AvatarStore } from "../data/avatars.js";
import {
  decideOccupancyAction,
  occupancyFromClientList,
  shouldResumeOnReturn,
} from "./auto-pause.js";
import { VoiceDuckingController } from "./voice-ducking.js";
import {
  ManagedVoiceClientRegistry,
  type ManagedVoiceClientOwnerToken,
  type ManagedVoiceClientScope,
} from "./managed-voice-clients.js";
import { formatProxyErrorMessage, type ProxyRuntime } from "../net/proxy.js";

/** Reply sent when a non-admin invokes an admin-only chat command. */
export const COMMAND_DENIED_MESSAGE = "Access denied. This command requires an allowed server group.";
/** Reply sent when an unauthorized off-channel user sends a private message command. */
export const PM_DENIED_MESSAGE =
  "Access denied. Private commands require being in the bot's channel or an allow-list entry.";
/** Reply sent privately when an unauthorized user pokes the bot. */
export const POKE_DENIED_MESSAGE =
  "Access denied. Poke commands require an allowed server group or user allow-list entry.";
/** Reply sent privately when an authorized user sends an empty or unrecognized poke. */
export const POKE_USAGE_HINT =
  "Usage: poke me with a command like 'play <song or URL>', 'skip', 'pause', or 'help' (the ! prefix is optional).";
/** Appended to failed poke replies when the incoming poke approached TeamSpeak's ~100-char limit. */
export const POKE_TRUNCATION_NOTE =
  "Note: TeamSpeak limits poke length (~100 chars). Use channel or private chat for long URLs.";

const POKE_FAILURE_PREFIXES = [
  "No song found",
  "No results found",
  "Cannot play:",
  "Could not ",
  "Unsupported URL",
  "Failed to ",
  "Invalid ",
  "Error:",
  "Playlist ",
  "Playlist/album ",
  "No songs ",
  "Spotify ",
  "This track is DRM-protected",
];

function isPokeFailureReply(reply: string): boolean {
  return POKE_FAILURE_PREFIXES.some((prefix) => reply.startsWith(prefix));
}

function formatDurationClock(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

async function startTrackForCommand(bot: BotInstance, song: QueuedSong | null): Promise<string | undefined> {
  if (!song) return "No track to play";
  let reason: string | undefined;
  const started = await bot.resolveAndPlay(song, failure => { reason = failure.message; });
  if (!started) return reason ? `Cannot play: ${song.name} — ${reason}` : `Cannot play: ${song.name}`;
}

function serializeBotWork<T>(bot: unknown, fn: () => Promise<T>): Promise<T> {
  const b = bot as { runExclusive?: <R>(work: () => Promise<R>) => Promise<R>; playGate?: Promise<unknown> };
  return typeof b?.runExclusive === "function" && Boolean(b.playGate)
    ? b.runExclusive(fn)
    : fn();
}

/** Maps the persisted / command-line play-mode string to the PlayMode enum.
 *  Shared by the !mode command and the restart-restore path (#125). */
const PLAY_MODE_BY_VALUE: Record<string, PlayMode> = {
  seq: PlayMode.Sequential,
  loop: PlayMode.Loop,
  random: PlayMode.Random,
  rloop: PlayMode.RandomLoop,
};

// Keep a disconnected bot id classified as managed briefly so UDP packets
// already in flight cannot make another local bot duck during teardown.
const MANAGED_VOICE_CLIENT_RELEASE_GRACE_MS = 1_000;
const SUBSONIC_SCROBBLE_MIN_MS = 30_000;
const SUBSONIC_SCROBBLE_MAX_MS = 4 * 60_000;
const AUTOPLAY_LOOKAHEAD_COUNT = 2;
const RELATED_AUTOPLAY_CACHE_TTL_MS = 5 * 60_000;
const RELATED_AUTOPLAY_CACHE_MAX = 30;
const AUTOPLAY_SEEN_LIMIT = 60;

interface ResolvedPlayback {
  song: QueuedSong;
  url: string;
  quality?: string;
  /** Underlying playable source when resolved through a DRM fallback or Spotify bridge. */
  resolvedSource?: {
    platform: Platform;
    id: string;
  };
  scrobble?: {
    report: (submission: boolean) => Promise<void>;
    listenedMs: number;
    thresholdMs: number;
    nowPlaying?: Promise<void>;
  };
}

export interface BotInstanceOptions {
  id: string;
  name: string;
  tsOptions: TS3ClientOptions;
  youtubeProvider: MusicProvider;
  soundcloudProvider?: MusicProvider;
  streamProvider?: MusicProvider;
  localProvider?: MusicProvider;
  jellyfinProvider?: MusicProvider;
  subsonicProvider?: SubsonicProvider;
  database: BotDatabase;
  config: BotConfig;
  logger: Logger;
  avatarStore: AvatarStore;
  /** Shared across one manager so its bots do not trigger one another. */
  managedVoiceClients?: ManagedVoiceClientRegistry;
  /** TeamSpeak Server Group IDs allowed to control this bot via poke. */
  allowedGroups?: number[];
  /** TeamSpeak client UIDs allowed to control this bot via poke. */
  allowedUsers?: string[];
  /** Centralized HTTP/SOCKS5 proxy runtime for outbound FFmpeg & media fetches. */
  proxyRuntime?: ProxyRuntime;
  /** Shared accountless Spotify metadata bridge (zero Premium, zero API key). */
  spotifyBridge?: SpotifyBridge;
}

export interface BotStatus {
  id: string;
  name: string;
  connected: boolean;
  playing: boolean;
  paused: boolean;
  currentSong: QueuedSong | null;
  currentIndex?: number;
  queueSize: number;
  volume: number;
  playMode: PlayMode;
  elapsed: number; // ground truth elapsed seconds from frame count
  /** Effective playback duration (seconds). Falls back to currentSong.duration when absent. */
  effectiveDuration?: number;
  /** Current TeamSpeak channel ID when connected (or configured target). */
  channelId?: string;
  /** Current TeamSpeak channel display name when available. */
  channelName?: string;
  /** Room playback feature indicators (non-sensitive booleans for live UI status). */
  fairQueue?: boolean;
  loudnessNormalization?: boolean;
  autoplayEnabled?: boolean;
  autoplayMode?: AutoplayMode;
  /** Actual resolved playback source when bridged (e.g. Spotify or SoundCloud DRM fallback). */
  resolvedPlatform?: Platform;
}

async function sendTextReply(
  tsClient: Pick<TS3Client, "sendTextMessage">,
  msg: TS3TextMessage,
  text: string,
): Promise<void> {
  if (msg.targetMode === 1) {
    const targetClientId = Number(msg.invokerId);
    if (Number.isInteger(targetClientId) && targetClientId > 0) {
      await tsClient.sendTextMessage(text, 1, targetClientId);
    }
    return;
  }
  await tsClient.sendTextMessage(text);
}

export class BotInstance extends EventEmitter {
  readonly id: string;
  name: string;

  private tsClient: TS3Client;
  private openProtocol: OpenProtocolManager;
  private player: AudioPlayer;
  private voiceDucking: VoiceDuckingController;
  private managedVoiceClients: ManagedVoiceClientRegistry;
  private readonly configuredVoiceServerScope: ManagedVoiceClientScope;
  private voiceServerScope: ManagedVoiceClientScope;
  private registeredVoiceClientId = 0;
  private registeredVoiceClientOwner: ManagedVoiceClientOwnerToken | null = null;
  private registeredVoiceClientScope: ManagedVoiceClientScope | null = null;
  private registeredVoiceClientUid: string | null = null;
  private queue: PlayQueue;
  private youtubeProvider: MusicProvider;
  private soundcloudProvider?: MusicProvider;
  private streamProvider?: MusicProvider;
  private localProvider?: MusicProvider;
  private jellyfinProvider?: MusicProvider;
  private subsonicProvider?: SubsonicProvider;
  private subsonicSession?: symbol;
  private allowedGroups: number[];
  private allowedUsers: string[];
  private database: BotDatabase;
  private config: BotConfig;
  private roomSettings: RoomSettings = { ...DEFAULT_ROOM_SETTINGS };
  readonly listening = new ListeningSession();

  updateRoomSettings(settings: RoomSettings): void {
    const prevMode = this.effectiveAutoplayMode();
    const changed =
      settings.fairQueue !== this.roomSettings.fairQueue ||
      settings.loudnessNormalization !== this.roomSettings.loudnessNormalization ||
      settings.autoplayQueueId !== this.roomSettings.autoplayQueueId ||
      settings.autoplayMode !== this.roomSettings.autoplayMode;
    this.roomSettings = { ...settings };
    this.player.setLoudnessNormalization(settings.loudnessNormalization);
    this.applyQueuePolicy();
    const nextMode = this.effectiveAutoplayMode();
    if (nextMode !== "related") {
      this.relatedAutoplayToken = undefined;
      if (prevMode === "related" || (this.queue?.pendingAutoplayCount?.() ?? 0) > 0) {
        this.queue?.clearPendingAutoplay?.();
      }
    } else if (this.connected && this.queue?.current?.()) {
      this.scheduleRelatedAutoplayRefill();
    }
    if (changed) this.emit("stateChange");
  }

  /** Persist and immediately apply a room autoplay mode change. */
  setAutoplayMode(mode: AutoplayMode, autoplayQueueId?: number | null): RoomSettings {
    const updated = saveAutoplayMode(
      this.database,
      this.id,
      mode,
      Boolean(this.config?.savedQueuesEnabled),
      autoplayQueueId,
    );
    if (!updated) {
      throw new Error(
        mode === "saved"
          ? "Saved-queue autoplay requires saved queues to be enabled and a valid shared saved queue."
          : "Invalid autoplay mode.",
      );
    }
    this.updateRoomSettings(updated);
    return updated;
  }

  onCommandPrefixChanged(): void {
    this.openProtocol?.scheduleAnnounce();
  }

  testTone() {
    const channel = this.tsClient.getChannelId();
    const generation = this.lifecycleGeneration;
    return this.listening.testTone(
      () => this.connected && channel > 0n && this.tsClient.getChannelId() === channel &&
        this.lifecycleGeneration === generation && this.player.getState() === "idle" &&
        !this.isAdvancing && !this.streamRecovery?.inFlight && !this.streamRecovery?.pauseRequested,
      frame => this.tsClient.sendVoiceData(frame),
    );
  }
  private logger: Logger;
  private avatarStore: AvatarStore;
  private proxyRuntime?: ProxyRuntime;
  private spotifyBridge?: SpotifyBridge;
  private connected = false;
  /** Fences async work and timers from earlier TeamSpeak connections. */
  private lifecycleGeneration = 0;
  private occupancyRequest = 0;
  private disconnectEmitted = false;
  private voteSkipUsers = new Set<string>();
  private isAdvancing = false;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private idleTimerStartedAt: number | null = null;
  private channelUserCount = 0;
  private autoPaused = false;
  private profileManager: BotProfileManager;
  private autoplayRequest?: { listeners?: Set<number> };
  private autoplayCursor?: { queueId: number; updatedAt: string; index: number };
  private relatedAutoplayToken?: symbol;
  private relatedAutoplayInFlight = false;
  private relatedAutoplayCache = new Map<string, { fetchedAt: number; songs: Song[] }>();
  private autoplaySeenIds = new Set<string>();
  private autoplaySeenFingerprints = new Set<string>();
  /** Results of the most recent !search, for "#N" selection (issue #90). */
  private lastSearchResults: Song[] = [];
  private playbackRequest?: symbol;
  /** Count of in-flight resolveAndPlay() lookups (so isPlayerIdle stays accurate after playback ends). */
  private pendingPlaybackResolves = 0;
  /** Effective playback duration for the current track; assigned in resolveAndPlay. */
  private effectiveDuration: number | undefined;
  /** Format metadata belongs to the selected queue entry and its current URL. */
  private currentStream?: ResolvedPlayback;
  /** Resume attempts for the current song's stream (#161); see resumeInterruptedStream. */
  private streamRecovery: {
    song: QueuedSong;
    attempts: number;
    position: number;
    session: number;
    generation: number;
    pauseRequested: boolean;
    inFlight: boolean;
    failedHosts: Set<string>;
  } | null = null;
  private playGate: Promise<unknown> = Promise.resolve();
  /** Per-bot Jellyfin playback-report session (start / ~10s progress / stop).
   *  null when the wired provider has no reporting capability. */
  private jellyfinReporter: JellyfinPlaybackReporter | null = null;
  /** Debounce handle for the live-queue snapshot writer (Feature 2, #119). */
  private snapshotTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: BotInstanceOptions) {
    super();
    this.id = options.id;
    this.name = options.name;
    this.youtubeProvider = options.youtubeProvider;
    this.soundcloudProvider = options.soundcloudProvider;
    this.streamProvider = options.streamProvider;
    this.localProvider = options.localProvider;
    this.jellyfinProvider = options.jellyfinProvider;
    this.subsonicProvider = options.subsonicProvider;
    this.allowedGroups = normalizeAllowedGroups(options.allowedGroups);
    this.allowedUsers = normalizeAllowedUsers(options.allowedUsers);
    this.database = options.database;
    this.config = options.config;
    this.logger = options.logger.child({ botId: this.id });
    this.avatarStore = options.avatarStore;
    this.proxyRuntime = options.proxyRuntime;
    this.spotifyBridge = options.spotifyBridge ?? new SpotifyBridge(options.proxyRuntime);

    this.tsClient = new TS3Client(options.tsOptions, this.logger);
    this.openProtocol = new OpenProtocolManager({
      transport: this.tsClient,
      getConfig: () => ({
        locale: this.config.locale,
        commandPrefix: this.config.commandPrefix,
      }),
      logger: this.logger,
    });
    this.player = new AudioPlayer(this.logger);
    this.voiceDucking = new VoiceDuckingController(
      this.player,
      this.config.voiceDucking ?? { enabled: false, volumePercent: 30 },
    );
    this.managedVoiceClients =
      options.managedVoiceClients ?? new ManagedVoiceClientRegistry();
    this.configuredVoiceServerScope = {
      host: options.tsOptions.host,
      voicePort: options.tsOptions.port,
    };
    this.voiceServerScope = { ...this.configuredVoiceServerScope };
    this.queue = new PlayQueue();
    if (this.database.db) this.updateRoomSettings(readRoomSettings(this.database, this.id));

    // Restore persisted per-bot player settings (#125): volume + play mode
    // survive restarts. getPlayerSettings returns validated values (the in-memory
    // defaults when the row/column is absent), so this is a harmless no-op for a
    // brand-new bot and reproduces the saved state for an existing one.
    try {
      const settings = this.database.getPlayerSettings(this.id);
      this.player.setVolume(settings.volume);
      const restoredMode = PLAY_MODE_BY_VALUE[settings.playMode];
      if (restoredMode) this.queue.setMode(restoredMode);
    } catch (err) {
      this.logger.warn({ err }, "Failed to restore player settings — using defaults");
    }

    // Structural typing (like localProvider.sweepUnreferenced): only the real
    // JellyfinProvider exposes createPlaybackReporter / getProfileCover.
    const jfReportable = this.jellyfinProvider as (MusicProvider & {
      createPlaybackReporter?: () => JellyfinPlaybackReporter;
      getProfileCover?: (coverUrl: string) => Promise<Buffer | null>;
    }) | undefined;
    this.jellyfinReporter = jfReportable?.createPlaybackReporter?.() ?? null;

    const profileConfig = this.database.getProfileConfig(this.id);
    this.profileManager = new BotProfileManager(
      this.tsClient,
      this.logger,
      profileConfig,
      options.tsOptions.nickname,
      (coverUrl) => isProviderEnabled(this.config, "subsonic")
        ? this.subsonicProvider?.getProfileCover(coverUrl) : undefined,
      (coverUrl) => isProviderEnabled(this.config, "jellyfin")
        ? jfReportable?.getProfileCover?.(coverUrl) : undefined,
      this.proxyRuntime,
    );

    // Best-effort: a corrupted/locked avatar file must not block bot startup.
    try {
      const relPath = this.database.getCustomAvatarPath(this.id);
      if (relPath) {
        const buf = this.avatarStore.read(relPath);
        // loadCustomAvatar, NOT setCustomAvatar (#148): we are still in the
        // constructor, so tsClient has not connected. setCustomAvatar would
        // start a file transfer right here and fail. profileManager.onConnect()
        // uploads it for real once the handshake completes.
        // `length > 0` because avatarStore.write is delete-then-write, so a
        // crash mid-write leaves a 0-byte file that is truthy as a Buffer.
        if (buf && buf.length > 0) this.profileManager.loadCustomAvatar(buf);
      }
    } catch (err) {
      this.logger.warn({ err }, "Failed to load custom avatar — skipping");
    }

    this.setupPlayerEvents();
    this.setupTsEvents();

    // Feature 2 (#119): persist a debounced snapshot of the live queue whenever
    // it changes, so it can be restored + resumed after a restart. Inert unless
    // config.savedQueuesEnabled is on (checked inside the scheduler).
    this.on("stateChange", () => this.scheduleQueueSnapshot());
  }

  private setupPlayerEvents(): void {
    this.player.on("frame", (opusFrame: Buffer, decodedMs?: number) => {
      const result = this.tsClient.sendVoiceData(opusFrame);
      this.listening?.frame(result, decodedMs);
      const playback = this.currentStream;
      if (decodedMs && result === "accepted" && playback?.scrobble && this.connected &&
          this.queue.current() === playback.song && this.player.getState() === "playing") {
        const scrobble = playback.scrobble;
        scrobble.listenedMs += decodedMs;
        scrobble.nowPlaying ??= scrobble.report(false).catch(() => {
          this.logger.debug({ songId: playback.song.id }, "Subsonic now playing report failed");
        });
        if (scrobble.listenedMs >= scrobble.thresholdMs) this.submitSubsonicPlay(playback);
      }
      // A terminal fault can outlive a pause, queue change, or URL recovery.
      // Retry the actual send first so a repaired transport can clear it.
      if (result === "failed" && this.connected && this.player.getState() === "playing") {
        this.logger.warn("Voice transport is still failing; playback paused");
        this.cmdPause();
      }
    });

    this.player.on("trackEnd", (reason?: "clean-eof") => {
      const endedSong = this.queue.current();
      const endedSession = this.player.getPlaybackSessionId();
      const endedRequest = this.playbackRequest;
      const playback = this.currentStream;
      const failureKind = this.player.getLastFailureKind?.() ?? null;
      if (reason !== "clean-eof" && failureKind === "proxy_error") {
        const proxyMsg = formatProxyErrorMessage(this.proxyRuntime?.getConfig() ?? this.config.proxy);
        if (endedSong) this.listening?.sourceResult(endedSong.platform, "proxy_error");
        this.listening?.finish("failed");
        this.logger.warn({ songId: endedSong?.id, reason: proxyMsg }, "FFmpeg playback aborted due to proxy error");
        this.emit("stateChange");
        return;
      }
      const checkAutoplay =
        reason === "clean-eof" &&
        (this.roomAutoplayQueueId() !== null ||
          (typeof this.effectiveAutoplayMode === "function" && this.effectiveAutoplayMode() === "related"));
      const elapsed = checkAutoplay ? this.player.getElapsed() : 0;
      const duration = this.effectiveDuration ?? endedSong?.duration ?? 0;
      const naturalEnd = elapsed > 0 &&
        (duration <= 0 || duration - elapsed <= Math.min(30, Math.max(1, duration * 0.05)));
      if (reason === "clean-eof" && this.connected && playback?.scrobble && playback.song === endedSong &&
          this.player.getState() === "idle") {
        const durationMs = (this.effectiveDuration ?? playback.song.duration) * 1000;
        // Short tracks may finish before the 30-second threshold. Allow a
        // small rounding tolerance while still requiring almost all the audio.
        const toleranceMs = Math.min(1_000, durationMs / 10);
        if (durationMs > 0 && durationMs <= SUBSONIC_SCROBBLE_MIN_MS &&
            playback.scrobble.listenedMs >= durationMs - toleranceMs) this.submitSubsonicPlay(playback);
      }
      this.resumeInterruptedStream()
        .catch(() => {
          this.logger.warn({ sessionId: endedSession, reason: "recovery-error" }, "Stream resume failed");
          return false;
        })
        .then((resumed) => {
          if (resumed) return;
          // A pending command may replace, stop, or restart the same queue
          // song before this continuation. Only advance the session that ended.
          if (
            !this.connected ||
            this.queue.current() !== endedSong ||
            this.player.getPlaybackSessionId() !== endedSession ||
            this.player.getState() !== "idle" ||
            (naturalEnd && this.playbackRequest !== endedRequest) ||
            (this.streamRecovery?.song === endedSong && this.streamRecovery.session === endedSession &&
              (this.streamRecovery.pauseRequested || this.streamRecovery.inFlight))
          ) return;
          this.listening?.finish(reason === "clean-eof" ? "finished" : "failed");
          this.logger.debug("Track ended, advancing queue");
          return naturalEnd ? this.playNext(3, undefined, true) : this.playNext();
        })
        .catch((err) => {
          this.logger.error({ err }, "playNext failed after trackEnd");
        });
    });

    this.player.on("stopped", () => {
      this.emit("stateChange");
    });

    this.player.on("error", (err: Error) => {
      this.listening?.finish("failed");
      this.logger.error({ err }, "Player error");
      this.playNext().catch((err2) => {
        this.logger.error({ err: err2 }, "playNext failed after player error");
      });
    });
  }

  updateAllowLists(allowedGroups: number[], allowedUsers: string[]): void {
    this.allowedGroups = normalizeAllowedGroups(allowedGroups);
    this.allowedUsers = normalizeAllowedUsers(allowedUsers);
  }

  getAllowedGroups(): number[] {
    return [...this.allowedGroups];
  }

  getAllowedUsers(): string[] {
    return [...this.allowedUsers];
  }

  isLocalAudioEnabled(): boolean {
    return this.config.localAudioEnabled !== false;
  }

  /**
   * Reference-aware cleanup of uploaded local audio files. Delegates to the
   * local provider, which deletes a file only when it has been played AND is
   * no longer referenced by ANY bot's queue — so loop replays, prev, the song
   * being re-started, and the same upload queued on another bot are all safe.
   * Call this AFTER the queue mutation, so released songs are unreferenced
   * (and deleted) while songs that remain queued are preserved.
   */
  cleanupQueuedLocalSongs(reason: string): void {
    this.sweepLocalAudio(reason);
  }

  private sweepLocalAudio(reason: string): void {
    const provider = this.localProvider as (MusicProvider & {
      sweepUnreferenced?: () => string[];
    }) | undefined;
    if (!provider || typeof provider.sweepUnreferenced !== "function") return;
    try {
      const deleted = provider.sweepUnreferenced();
      if (deleted.length) {
        this.logger.info({ count: deleted.length, reason }, "Cleaned up local audio files");
      }
    } catch (err) {
      this.logger.warn({ err, reason }, "Local audio cleanup failed");
    }
  }

  private isSameSong(a: QueuedSong | Song | null | undefined, b: QueuedSong | Song | null | undefined): boolean {
    return !!a && !!b && a.platform === b.platform && a.id === b.id;
  }

  private setupTsEvents(): void {
    this.tsClient.on("voiceSendFailed", (failure: TS3VoiceSendFailure) => {
      if (!this.connected) return;
      const recovery = this.streamRecovery;
      const pendingRecovery = this.player.getState() === "idle" && recovery &&
        recovery.song === this.queue.current() && recovery.generation === this.lifecycleGeneration &&
        recovery.session === this.player.getPlaybackSessionId();
      if (this.player.getState() !== "playing" && !pendingRecovery) return;
      this.logger.warn(
        { code: failure.code, consecutiveFailures: failure.consecutiveFailures, durationMs: failure.durationMs },
        "Voice transmission failed; playback paused. Restore the connection before resuming",
      );
      // Preserve the queue and seek position. Use the normal pause path so
      // occupancy cannot resume a broken transport.
      this.cmdPause();
    });

    this.tsClient.on("textMessage", (msg: TS3TextMessage) => {
      this.handleTextMessage(msg).catch((err) => {
        this.logger.error({ err }, "Unhandled error in text message handler");
      });
    });

    this.tsClient.on("poked", (ev: TS3PokeEvent) => {
      this.handlePoke(ev).catch((err) => {
        this.logger.error({ err }, "Unhandled error in poke handler");
      });
    });

    this.tsClient.on("pluginCommand", (cmd: TS3PluginCommand) => {
      this.openProtocol?.handlePluginCommand(cmd).catch((err) => {
        this.logger.debug({ err }, "OpenProtocol plugin command handler failed");
      });
    });

    this.tsClient.on("disconnected", () => {
      // Always reset local state — covers the case where connect() never
      // completed (hanging handshake → 60s library idle timeout) and
      // this.connected was never flipped to true. Previously this handler
      // short-circuited on !this.connected, leaving player stuck as "playing".
      this.lifecycleGeneration++;
      this.connected = false;
      this.pendingPlaybackResolves = 0;
      this.autoplayRequest = undefined;
      this.relatedAutoplayToken = undefined;
      this.listening?.finish("stopped");
      this.openProtocol?.reset();
      this._cancelIdleTimer();
      this.unregisterManagedVoiceClient(MANAGED_VOICE_CLIENT_RELEASE_GRACE_MS);
      this.voiceDucking.reset(true);
      // Cancel any pending live-queue snapshot BEFORE clearing the queue: a
      // debounced snapshot firing after clear() would persist an empty queue
      // (clearQueueState), wiping the state we want to restore on reconnect —
      // and since a manual stop→start reuses the same botId, that would clobber
      // the new instance's restored row (#119).
      if (this.snapshotTimer) {
        clearTimeout(this.snapshotTimer);
        this.snapshotTimer = null;
      }
      this.player.stop();
      this.jellyfinReporter?.onStop();
      this.queue.clear();
      this.sweepLocalAudio("disconnected");
      // A lifecycle change must not leave a stale auto-resume armed.
      this.autoPaused = false;
      // Only emit externally once per lifecycle so clients don't see a
      // duplicate "disconnected" after an explicit disconnect() call.
      if (this.disconnectEmitted) return;
      this.disconnectEmitted = true;
      this.emit("disconnected");
    });

    this.tsClient.on("connected", () => {
      this.lifecycleGeneration++;
      this._cancelIdleTimer();
      // Fresh connection — clear any stale auto-pause flag from a prior session.
      this.autoPaused = false;
      this._startIdlePoller();
      this._startJellyfinReportPoller();
      this.openProtocol?.scheduleAnnounce();
    });

    this.tsClient.on("voiceActivity", (activity: TS3VoiceActivity) => {
      if (!this.connected) return;
      if (
        this.managedVoiceClients.hasClientUid(activity.clientUid) ||
        this.managedVoiceClients.has(this.voiceServerScope, activity.clientId)
      ) {
        return;
      }
      this.voiceDucking.handleVoiceActivity(activity.clientId);
    });

    // React near-instantly to channel membership changes. The 30s idle
    // poller remains the fallback if any of these events are missed.
    //
    // Enter and move events can confirm a listener's arrival even if the
    // occupancy query fails. Only arrivals in this channel can resume playback.
    this.tsClient.on("clientEnter", (event: { id: number; channelID: bigint }) => {
      this._resumeIfReturning(event.id, event.channelID);
      void this.refreshOccupancy();
    });
    this.tsClient.on("clientLeave", (event: { id: number; fromChannelID?: bigint }) => {
      this.noteAutoplayDeparture(event.id, event.fromChannelID);
      this.voiceDucking.removeSpeaker(event.id);
      void this.refreshOccupancy();
    });
    this.tsClient.on("clientMoved", (event: { id: number; targetChannelID: bigint; fromChannelID?: bigint }) => {
      if (event.id === this.tsClient.getClientId()) {
        this.autoplayRequest = undefined;
        // Moving the bot invalidates every activity deadline from its old
        // channel even if no individual leave events arrive.
        this.voiceDucking.reset(false);
        // Carry the now-playing channel description over to the new
        // channel instead of leaving it stale in the old one (#159).
        this.profileManager.onChannelMoved(event.targetChannelID).catch((err) => {
          this.logger.warn({ err }, "Channel description move update failed");
        });
        this.openProtocol?.scheduleAnnounce();
        this.emit?.("stateChange");
      } else {
        if (this.autoplayRequest && event.targetChannelID !== this.tsClient.getChannelId()) {
          this.noteAutoplayDeparture(event.id, event.fromChannelID);
        }
        this.voiceDucking.removeSpeaker(event.id);
        this._resumeIfReturning(event.id, event.targetChannelID);
      }
      void this.refreshOccupancy();
    });
  }

  private noteAutoplayDeparture(clientId: number, fromChannelId?: bigint): void {
    const request = this.autoplayRequest;
    if (!request || (fromChannelId && fromChannelId !== this.tsClient.getChannelId())) return;
    const listeners = request.listeners;
    // The in-flight client list may predate this leave event. Until it
    // returns, a potentially relevant departure makes it unsafe to use.
    if (!listeners || (listeners.delete(clientId) && listeners.size === 0)) this.autoplayRequest = undefined;
  }

  private registerManagedVoiceClient(): void {
    this.unregisterManagedVoiceClient();
    const clientId = this.tsClient.getClientId();
    if (!Number.isSafeInteger(clientId) || clientId <= 0) return;

    const owner = {};
    const scope = { ...this.voiceServerScope };
    const clientUid = this.tsClient.getClientUid();
    if (this.managedVoiceClients.register(scope, clientId, owner, clientUid)) {
      this.registeredVoiceClientId = clientId;
      this.registeredVoiceClientOwner = owner;
      this.registeredVoiceClientScope = scope;
      this.registeredVoiceClientUid = clientUid;
    }
  }

  private unregisterManagedVoiceClient(graceMs = 0): void {
    const clientId = this.registeredVoiceClientId;
    const owner = this.registeredVoiceClientOwner;
    const clientUid = this.registeredVoiceClientUid ?? undefined;
    const scope = this.registeredVoiceClientScope
      ? { ...this.registeredVoiceClientScope }
      : { ...this.voiceServerScope };
    this.registeredVoiceClientId = 0;
    this.registeredVoiceClientOwner = null;
    this.registeredVoiceClientScope = null;
    this.registeredVoiceClientUid = null;
    if (clientId <= 0 || owner === null) return;

    const unregister = () => {
      this.managedVoiceClients.unregister(scope, clientId, owner, clientUid);
    };
    if (graceMs > 0) {
      const timer = setTimeout(unregister, graceMs);
      timer.unref?.();
    } else {
      unregister();
    }
  }

  /** Resume an automatic pause after a listener arrives in the bot's channel. */
  private _resumeIfReturning(listenerId: number, channelId: bigint): void {
    if (!this.connected || listenerId <= 0 || listenerId === this.tsClient.getClientId() ||
        channelId === 0n || channelId !== this.tsClient.getChannelId()) return;
    if (shouldResumeOnReturn(this.autoPaused, this.player.getState())) {
      this.handleOccupancy(1);
    }
  }

  private async refreshOccupancy(): Promise<void> {
    if (!this.connected) return;
    const request = ++this.occupancyRequest;
    const generation = this.lifecycleGeneration;
    const client = this.tsClient;
    try {
      const clients = await client.getClientsInChannel();
      if (!this.connected || this.lifecycleGeneration !== generation ||
          this.occupancyRequest !== request || this.tsClient !== client) return;
      // A 0-length result means the clientlist query failed (the bot is always
      // in its own channel) — occupancy is unknown, so don't act. Acting on it
      // would mis-read it as "empty" and falsely auto-pause / idle-disconnect.
      const userCount = occupancyFromClientList(clients.length);
      if (userCount !== null) this.handleOccupancy(userCount);
    } catch {
      // ignore — the 30s poll is the fallback
    }
  }

  async connect(): Promise<void> {
    this.lifecycleGeneration++;
    this._cancelIdleTimer();
    this.disconnectEmitted = false;
    await this.tsClient.connect();
    const resolvedEndpoint = this.tsClient.getResolvedVoiceEndpoint();
    this.voiceServerScope = {
      host:
        resolvedEndpoint?.host ?? this.configuredVoiceServerScope.host,
      voicePort:
        resolvedEndpoint?.port ?? this.configuredVoiceServerScope.voicePort,
    };
    // Race guard: if disconnect() was called while the handshake was
    // awaiting, don't flip connected back to true — that would leave the
    // bot in an inconsistent state (externally "connected" but the tsClient
    // has already been torn down).
    if (this.disconnectEmitted) {
      throw new Error("Connect aborted by concurrent disconnect");
    }
    this.connected = true;
    // Register only after the outer lifecycle race guard succeeds. The TS
    // wrapper emits its own "connected" event before connect() resolves, so
    // registering in that callback could let a cancelled, late handshake
    // overwrite a newer instance that reused the same client id.
    this.voiceDucking.reset(true);
    this.registerManagedVoiceClient();
    this.profileManager.onConnect();
    this.emit("connected");
    // Feature 2 (#119): restore + resume the live queue persisted before the
    // last shutdown. Best-effort and gated on savedQueuesEnabled; runs after
    // the bot is fully connected so resolveAndPlay can actually push audio.
    void this.restoreQueueFromSnapshot();
  }

  disconnect(): void {
    this.listening?.finish("stopped");
    this.lifecycleGeneration++;
    this.pendingPlaybackResolves = 0;
    this.relatedAutoplayToken = undefined;
    this._cancelIdleTimer();
    this.voiceDucking.reset(true);
    // Cancel any pending live-queue snapshot before clearing so it can't fire
    // afterwards and persist an empty queue over the state we keep for restore
    // (#119). The disconnected handler cancels too, but do it here as well for
    // the path where tsClient.disconnect() doesn't re-emit "disconnected".
    if (this.snapshotTimer) {
      clearTimeout(this.snapshotTimer);
      this.snapshotTimer = null;
    }
    this.player.stop();
    this.jellyfinReporter?.onStop();
    this.queue.clear();
    this.sweepLocalAudio("disconnected");
    this.connected = false;
    if (!this.disconnectEmitted) {
      this.disconnectEmitted = true;
      this.emit("disconnected");
    }
    this.openProtocol?.reset();
    this.tsClient.disconnect();
    // Stop outbound PCM and initiate the TeamSpeak disconnect before removing
    // our id from the shared registry, minimizing the window in which another
    // managed bot could mistake our final packet for a human speaker.
    this.unregisterManagedVoiceClient(MANAGED_VOICE_CLIENT_RELEASE_GRACE_MS);
  }

  /** Update idleTimeoutMinutes from settings API. */
  updateIdleTimeout(minutes: number): void {
    this.config.idleTimeoutMinutes = minutes;
    if (minutes <= 0) {
      this._cancelIdleTimer();
      return;
    }
    if (this.idleTimer !== null) {
      const startedAt = this.idleTimerStartedAt ?? Date.now();
      const remainingMs = minutes * 60 * 1000 - (Date.now() - startedAt);
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
      if (!this.connected) {
        this.idleTimerStartedAt = null;
        return;
      }
      if (remainingMs <= 0) {
        this.idleTimerStartedAt = null;
        this.logger.info({ idleMinutes: minutes }, "Channel empty, disconnecting due to idle timeout");
        this.disconnect();
        return;
      }
      const generation = this.lifecycleGeneration;
      this.idleTimerStartedAt = startedAt;
      this.idleTimer = setTimeout(() => {
        this.idleTimer = null;
        this.idleTimerStartedAt = null;
        if (!this.connected || this.lifecycleGeneration !== generation) return;
        this.logger.info({ idleMinutes: minutes }, "Channel empty, disconnecting due to idle timeout");
        this.disconnect();
      }, remainingMs);
    } else if (this.connected && typeof this.refreshOccupancy === "function") {
      void this.refreshOccupancy();
    }
  }

  /** Update autoPauseOnEmpty from settings API. */
  updateAutoPause(enabled: boolean): void {
    this.config.autoPauseOnEmpty = enabled;
    if (!enabled && this.autoPaused && this.player.getState() === "paused") {
      this.player.resume();
      this.autoPaused = false;
      this.emit("stateChange");
    }
  }

  /** Apply future queue decisions and invalidate any pending fallback. */
  applyQueuePolicy(): void {
    this.queue.setFair(this.roomSettings?.fairQueue === true);
    this.autoplayRequest = undefined;
    if (this.autoplayCursor?.queueId !== this.roomAutoplayQueueId()) this.autoplayCursor = undefined;
  }

  /** Hot-apply voice ducking without mutating the user's base player volume. */
  updateVoiceDucking(settings: VoiceDuckingConfig): void {
    this.config.voiceDucking = { ...settings };
    this.voiceDucking.updateSettings(settings);
  }

  private _startIdlePoller(): void {
    const generation = this.lifecycleGeneration;
    // Poll channel occupancy every 30 seconds
    const poll = async () => {
      if (!this.connected || this.lifecycleGeneration !== generation) return;
      await this.refreshOccupancy();
      if (this.connected && this.lifecycleGeneration === generation) setTimeout(poll, 30_000);
    };
    setTimeout(poll, 30_000);
  }

  private handleOccupancy(userCount: number): void {
    // idle-disconnect (unchanged behavior)
    if (userCount <= 0) {
      this.autoplayRequest = undefined;
      this._scheduleIdleCheck();
    }
    else this._cancelIdleTimer();
    // auto-pause
    const action = decideOccupancyAction(
      this.player.getState(),
      this.autoPaused,
      this.config.autoPauseOnEmpty,
      userCount,
    );
    if (action === "pause") {
      this.player.pause();
      this.autoPaused = true;
      this.emit("stateChange");
    } else if (action === "resume") {
      this.player.resume();
      this.autoPaused = false;
      this.emit("stateChange");
    }
  }

  /**
   * ~10s Jellyfin progress reporting, following the _startIdlePoller pattern:
   * a self-rescheduling timeout guarded by this.connected, so it needs no
   * explicit teardown. When the current track is not (or no longer) a jellyfin
   * item, onStop() idempotently closes any open report session.
   */
  private _startJellyfinReportPoller(): void {
    if (!this.jellyfinReporter) return;
    const generation = this.lifecycleGeneration;
    const tick = () => {
      if (!this.connected || this.lifecycleGeneration !== generation) return;
      const reporter = this.jellyfinReporter!;
      const current = this.queue.current();
      const state = this.player.getState();
      if (current?.platform === "jellyfin" && (state === "playing" || state === "paused")) {
        reporter.onTick(current.id, this.player.getElapsed(), state === "paused");
      } else {
        reporter.onStop();
      }
      if (this.connected && this.lifecycleGeneration === generation) {
        setTimeout(tick, 10_000);
      }
    };
    setTimeout(tick, 10_000);
  }

  private _scheduleIdleCheck(): void {
    if (this.idleTimer !== null) return; // Countdown already active
    const minutes = this.config.idleTimeoutMinutes ?? 0;
    if (!this.connected || minutes <= 0) return;
    const generation = this.lifecycleGeneration;
    this.idleTimerStartedAt = Date.now();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      this.idleTimerStartedAt = null;
      if (!this.connected || this.lifecycleGeneration !== generation) return;
      this.logger.info({ idleMinutes: minutes }, "Channel empty, disconnecting due to idle timeout");
      this.disconnect();
    }, minutes * 60 * 1000);
  }

  private _cancelIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.idleTimerStartedAt = null;
  }

  private async handleTextMessage(msg: TS3TextMessage): Promise<void> {
    const parsed = parseCommand(
      msg.message,
      this.config.commandPrefix,
      this.config.commandAliases
    );
    if (!parsed) return;

    // A numeric invoker ID only belongs to this TeamSpeak connection.
    const generation = this.lifecycleGeneration;
    const isCurrent = () => this.lifecycleGeneration === generation;

    if (msg.targetMode === 1) {
      const pmAllowed = await this.isPrivateMessageAllowed(msg);
      if (!isCurrent()) return;
      if (!pmAllowed) {
        this.logger.info(
          { command: parsed.name, invoker: msg.invokerName },
          "Private command denied: sender not in channel or allow-list"
        );
        try {
          await sendTextReply(this.tsClient, msg, PM_DENIED_MESSAGE);
        } catch (sendErr) {
          this.logger.error({ err: sendErr }, "Failed to send private-command-denied message");
        }
        return;
      }
    }

    const allowed = await this.isCommandAllowed(parsed.name, msg);
    if (!isCurrent()) return;

    if (!allowed) {
      this.logger.info(
        { command: parsed.name, invoker: msg.invokerName },
        "Command denied: invoker not in adminGroups"
      );
      try {
        await sendTextReply(this.tsClient, msg, COMMAND_DENIED_MESSAGE);
      } catch (sendErr) {
        this.logger.error({ err: sendErr }, "Failed to send permission-denied message to chat");
      }
      return;
    }

    this.logger.info(
      { command: parsed.name, args: parsed.args, invoker: msg.invokerName },
      "Command received"
    );

    try {
      const response = await this.executeCommand(parsed, msg);
      if (response) {
        // A single long reply (e.g. full lyrics) would exceed TeamSpeak's
        // per-message byte cap, so split it and send the chunks in order.
        for (const chunk of splitTextIntoChunks(response)) {
          if (!isCurrent()) return;
          await sendTextReply(this.tsClient, msg, chunk);
        }
      }
    } catch (err) {
      if (!isCurrent()) return;
      this.logger.error({ err, command: parsed.name }, "Command execution error");
      const replyText = err instanceof SongUrlUnavailable
        ? err.failure.message
        : `Error: ${(err as Error).message}`;
      try {
        await sendTextReply(this.tsClient, msg, replyText);
      } catch (sendErr) {
        this.logger.error({ err: sendErr }, "Failed to send error message to chat");
      }
    }
  }

  private async handlePoke(ev: TS3PokeEvent): Promise<void> {
    const generation = this.lifecycleGeneration;
    const isCurrent = () => this.lifecycleGeneration === generation;
    const syntheticMsg: TS3TextMessage = {
      invokerName: ev.invokerName,
      invokerId: ev.invokerId,
      invokerUid: ev.invokerUid,
      message: ev.message,
      targetMode: 1,
      invokerGroups: [],
    };

    const sendPrivate = async (text: string) => {
      for (const chunk of splitTextIntoChunks(text)) {
        if (!isCurrent()) return;
        await sendTextReply(this.tsClient, syntheticMsg, chunk);
      }
    };

    const pokeAllowed = await this.isPokeInvokerAllowed(ev.invokerId, ev.invokerUid);
    if (!isCurrent()) return;
    if (!pokeAllowed) {
      this.logger.info(
        { invoker: ev.invokerName, invokerUid: ev.invokerUid },
        "Poke command denied: invoker not in poke allow-list",
      );
      try {
        await sendPrivate(POKE_DENIED_MESSAGE);
      } catch (sendErr) {
        this.logger.error({ err: sendErr }, "Failed to send poke-denied message");
      }
      return;
    }

    const parsed = parsePokeCommand(
      ev.message,
      this.config.commandPrefix,
      this.config.commandAliases,
    );
    if (!parsed) {
      try {
        await sendPrivate(POKE_USAGE_HINT);
      } catch (sendErr) {
        this.logger.error({ err: sendErr }, "Failed to send poke usage hint");
      }
      return;
    }

    const adminAllowed = await this.isCommandAllowed(parsed.name, syntheticMsg);
    if (!isCurrent()) return;
    if (!adminAllowed) {
      this.logger.info(
        { command: parsed.name, invoker: ev.invokerName },
        "Poke admin command denied: invoker not in adminGroups",
      );
      try {
        await sendPrivate(COMMAND_DENIED_MESSAGE);
      } catch (sendErr) {
        this.logger.error({ err: sendErr }, "Failed to send poke admin-denied message");
      }
      return;
    }

    this.logger.info(
      { command: parsed.name, args: parsed.args, invoker: ev.invokerName },
      "Poke command received",
    );

    const maybeTruncated = (ev.message ?? "").length >= 96;
    try {
      const response = await this.executeCommand(parsed, syntheticMsg);
      if (response) {
        const finalReply = maybeTruncated && isPokeFailureReply(response)
          ? `${response}\n${POKE_TRUNCATION_NOTE}`
          : response;
        await sendPrivate(finalReply);
      }
    } catch (err) {
      if (!isCurrent()) return;
      this.logger.error({ err, command: parsed.name }, "Poke command execution error");
      const baseText = err instanceof SongUrlUnavailable
        ? err.failure.message
        : `Error: ${(err as Error).message}`;
      const replyText = maybeTruncated
        ? `${baseText}\n${POKE_TRUNCATION_NOTE}`
        : baseText;
      try {
        await sendPrivate(replyText);
      } catch (sendErr) {
        this.logger.error({ err: sendErr }, "Failed to send poke error reply");
      }
    }
  }

  private getEffectivePokeGroups(): number[] {
    const merged = new Set<number>();
    for (const g of this.allowedGroups ?? []) merged.add(g);
    for (const g of this.config?.adminGroups ?? []) merged.add(g);
    return Array.from(merged);
  }

  private async isPokeInvokerAllowed(invokerId: string, invokerUid: string): Promise<boolean> {
    const allowedUsers = this.allowedUsers ?? [];
    if (isPokeAllowed(invokerUid, [], [], allowedUsers)) {
      return true;
    }
    const effectiveGroups = this.getEffectivePokeGroups();
    if (effectiveGroups.length === 0) return false;
    const groups = await this.lookupInvokerGroups(invokerId);
    return isPokeAllowed(invokerUid, groups, effectiveGroups, []);
  }

  private async isPrivateMessageAllowed(msg: TS3TextMessage): Promise<boolean> {
    if (await this.isPokeInvokerAllowed(msg.invokerId, msg.invokerUid)) {
      return true;
    }
    const clid = Number(msg.invokerId);
    if (!Number.isFinite(clid) || clid <= 0) return false;
    try {
      const clients = await this.tsClient.getClientsInChannel();
      if (!Array.isArray(clients) || clients.length === 0) return false;
      return clients.some((c) => Number(c.id) === clid);
    } catch {
      return false;
    }
  }

  /**
   * Decide whether a chat command may run for this sender. Reads adminGroups
   * live from this.config. Public commands and the enforcement-off case are
   * allowed with NO query. For an ENFORCED admin command we resolve the
   * sender's CURRENT server groups with a targeted server-wide lookup rather
   * than trusting the text event's cached groups — those are empty for
   * out-of-channel senders and stale after a live promotion/demotion. Fails
   * closed when the groups can't be determined.
   */
  private async isCommandAllowed(commandName: string, msg: TS3TextMessage): Promise<boolean> {
    const adminGroups = this.config.adminGroups;
    // Public command, or enforcement off → allow without any lookup.
    // (canRunCommand with empty groups is true iff the command is public OR
    // adminGroups is empty.)
    if (canRunCommand(commandName, [], adminGroups)) return true;
    // Enforced admin command: authoritative decision uses freshly-resolved,
    // server-wide groups. Fail closed if they can't be determined.
    const groups = await this.lookupInvokerGroups(msg.invokerId);
    return canRunCommand(commandName, groups, adminGroups);
  }

  /**
   * Resolve the sender's current server groups by client id, server-wide.
   * Returns [] on a bad id or query failure (→ fail-closed deny upstream).
   */
  private async lookupInvokerGroups(invokerId: string): Promise<string[]> {
    const clid = Number(invokerId);
    if (!Number.isFinite(clid) || clid <= 0) return [];
    try {
      return await this.tsClient.getClientServerGroups(clid);
    } catch {
      return [];
    }
  }

  async executeCommand(
    cmd: ParsedCommand,
    msg?: TS3TextMessage,
    requesterName = this.requesterNameFromMessage(msg),
    requesterKey = msg?.invokerUid ? queueRequesterKey("teamspeak", msg.invokerUid) : undefined,
  ): Promise<string | null> {
    // Reject commands that would push audio when the bot isn't connected:
    // otherwise ffmpeg spawns and voice goes to a half-initialized or
    // torn-down TS client, leaving player.state="playing" on a disconnected
    // bot. Config-only commands (vol, mode, clear, stop, queue, now) are
    // still allowed so the UI stays usable while the bot is offline.
    const AUDIO_COMMANDS = new Set([
      "play",
      "add",
      "playnext",
      "pn",
      "next",
      "skip",
      "prev",
      "playlist",
      "album",
      "artist",
      "load",
    ]);
    if (!this.connected && AUDIO_COMMANDS.has(cmd.name)) {
      throw new Error("Bot is not connected to TeamSpeak.");
    }
    const SERIALIZED_COMMANDS = new Set([
      "play",
      "add",
      "playnext",
      "pn",
      "pause",
      "resume",
      "stop",
      "next",
      "skip",
      "prev",
      "clear",
      "remove",
      "playlist",
      "album",
      "artist",
      "load",
    ]);
    const dispatch = async (): Promise<string | null> => {
      switch (cmd.name) {
        case "search":
        case "find":
          return this.cmdSearch(cmd);
        case "play":
          return this.cmdPlay(cmd, requesterName, requesterKey);
        case "add":
          return this.cmdAdd(cmd, requesterName, requesterKey);
        case "playnext":
        case "pn":
          return this.cmdPlayNext(cmd, requesterName, requesterKey);
        case "pause":
          return this.cmdPause();
        case "resume":
          return this.cmdResume();
        case "stop":
          return this.cmdStop();
        case "next":
        case "skip":
          return (await this.skipToNext()).message;
        case "prev":
          return this.cmdPrev();
        case "vol":
          return this.cmdVol(cmd);
        case "now":
          return this.cmdNow();
        case "queue":
        case "list":
          return this.cmdQueue();
        case "clear":
          return this.cmdClear();
        case "remove":
          return this.cmdRemove(cmd);
        case "mode":
          return this.cmdMode(cmd);
        case "autoplay":
          return this.cmdAutoplay(cmd);
        case "playlist":
          return this.cmdPlaylist(cmd, requesterName, requesterKey);
        case "album":
          return this.cmdAlbum(cmd, requesterName, requesterKey);
        case "artist":
          return this.cmdArtist(cmd, requesterName, requesterKey);
        case "vote":
          return this.cmdVote(msg);
        case "lyrics":
          return this.cmdLyrics();
        case "move":
          return this.cmdMove(cmd);
        case "follow":
          return this.cmdFollow(msg);
        case "save":
          return this.cmdSaveQueue(cmd);
        case "load":
          return this.cmdLoadQueue(cmd, requesterName, requesterKey);
        case "queues":
          return this.cmdListQueues();
        case "help":
          return this.cmdHelp();
        default:
          return `Unknown command: ${cmd.name}. Type ${this.config.commandPrefix}help for help.`;
      }
    };
    return SERIALIZED_COMMANDS.has(cmd.name) ? serializeBotWork(this, dispatch) : dispatch();
  }

  /**
   * True when no track is actively playing, paused (excluding stop-fade tail),
   * or mid-resolution for startup.
   */
  isPlayerIdle(): boolean {
    const state = this.player.getState();
    const isStoppingFade = typeof this.player.isStopping === "function" && this.player.isStopping();
    return (state === "idle" || isStoppingFade) && (this.pendingPlaybackResolves ?? 0) === 0;
  }

  getProviderFor(platform: Platform): MusicProvider {
    if (platform === "youtube") return this.youtubeProvider;
    if (platform === "soundcloud") {
      if (!this.soundcloudProvider) throw new Error("SoundCloud source is not configured.");
      return this.soundcloudProvider;
    }
    if (platform === "stream") {
      if (!this.streamProvider) throw new Error("Direct stream source is not configured.");
      return this.streamProvider;
    }
    if (platform === "local") {
      if (!this.localProvider) throw new Error("Local audio source is not configured.");
      return this.localProvider;
    }
    if (platform === "jellyfin") {
      if (!this.jellyfinProvider) throw new Error("Jellyfin source is not configured.");
      return this.jellyfinProvider;
    }
    if (platform === "subsonic") {
      this.assertProviderEnabled(platform);
      if (!this.subsonicProvider) throw new Error("Subsonic source is not configured.");
      return this.subsonicProvider;
    }
    throw new Error(`Unsupported music source: ${String(platform)}`);
  }

  /** Revoke old stream URLs on disable or server/account change, including
   *  a pending URL lookup. Leave the queue and unrelated playback intact. */
  invalidateSubsonicPlayback(): void {
    this.subsonicSession = Symbol();
    if (this.lastSearchResults?.some(song => song.platform === "subsonic")) this.lastSearchResults = [];
    if (this.streamRecovery?.song.platform === "subsonic") this.streamRecovery = null;
    if (this.currentStream?.song.platform !== "subsonic") return;
    this.currentStream = undefined;
    this.listening?.finish("stopped");
    this.effectiveDuration = undefined;
    this.player.stop();
    this.autoPaused = false;
    void this.profileManager.onSongChange(null).catch(() => this.logger.warn("Profile restore failed"));
    this.emit("stateChange");
  }

  /** Friendly gate for user-selected platforms (flags / URLs / REST params). */
  assertProviderEnabled(platform: Platform): void {
    if (!isProviderEnabled(this.config, platform)) {
      throw new Error(
        `Source "${platform}" is disabled in settings.`,
      );
    }
  }

  /** Chat-command source flags. No flag → the configured default platform
   *  (youtube in the default config; otherwise the first enabled source by
   *  fixed priority — see defaultPlatform()). */
  private static readonly FLAG_PLATFORMS: ReadonlyArray<[string, Platform]> = [
    ["y", "youtube"],
    ["s", "soundcloud"],
    ["j", "jellyfin"],
    ["u", "subsonic"],
  ];

  private getProvider(flags: Set<string>): MusicProvider {
    for (const [flag, platform] of BotInstance.FLAG_PLATFORMS) {
      if (flags.has(flag)) {
        this.assertProviderEnabled(platform);
        return this.getProviderFor(platform);
      }
    }
    const def = defaultPlatform(this.config);
    this.assertProviderEnabled(def);
    return this.getProviderFor(def);
  }

  private requesterNameFromMessage(msg?: TS3TextMessage): string | undefined {
    const name = msg?.invokerName?.trim();
    return name || undefined;
  }

  private withRequester<T extends Song | QueuedSong>(
    song: T,
    requesterName?: string,
    requesterKey?: string,
  ): T & { requestedBy?: string } {
    return withQueueRequester(song, requesterName, requesterKey);
  }

  getSpotifyBridge(): SpotifyBridge {
    if (!this.spotifyBridge) {
      this.spotifyBridge = new SpotifyBridge(this.proxyRuntime);
    }
    return this.spotifyBridge;
  }

  private getSpotifyPlaybackPlatform(): "youtube" | "soundcloud" | null {
    if (!this.config || isProviderEnabled(this.config, "youtube")) return "youtube";
    if (this.soundcloudProvider && isProviderEnabled(this.config, "soundcloud")) return "soundcloud";
    return null;
  }

  private isPlaceholderTitle(value?: string): boolean {
    const clean = (value ?? "").trim().toLowerCase();
    return !clean || clean === "unknown";
  }

  private isPlaceholderArtist(value?: string): boolean {
    const clean = (value ?? "").trim().toLowerCase();
    return !clean || clean === "unknown" || clean === "unknown artist" || clean === "soundcloud";
  }

  private async resolveStreamWithProvider(
    provider: MusicProvider,
    platform: Platform,
    songId: string,
    isCancelled: () => boolean,
    opts: {
      songName: string;
      onSubsonicScrobble?: (report: (submission: boolean) => Promise<void>) => void;
    },
  ): Promise<{
    result: SongUrlResult | null;
    selectedQuality?: string;
    failure?: PlayFailure;
  }> {
    let selectedQuality: string | undefined;
    let failure: PlayFailure | undefined;
    const result = await resolveUrlWithRetry({
      retries: this.config?.playUrlRetries,
      resolve: (quality) => {
        selectedQuality = quality;
        if (platform === "subsonic" && this.subsonicProvider) {
          opts.onSubsonicScrobble?.(this.subsonicProvider.createScrobble(songId));
        }
        return provider.getSongUrl(songId, quality);
      },
      fallbacks: provider.getFallbackQualities?.() ?? [],
      isCancelled,
      onAttemptFailed: ({ attempt, total, quality, error }) => {
        const fields = { songId, name: opts.songName, attempt, total, quality };
        if (error) {
          this.logger.warn({ ...fields, err: error }, "URL resolve attempt failed");
        } else if (attempt < total) {
          this.logger.debug(fields, "URL resolve returned no URL — retrying");
        }
      },
      onExhausted: ({ quality, error }) => {
        failure = error
          ? toPlayFailure(provider.platform, songId, error)
          : {
              platform: provider.platform,
              songId,
              code: "unknown",
              message: `No playable audio URL available (${quality ?? "default"}).`,
            };
      },
    });
    return { result, selectedQuality, failure };
  }

  private async resolveSoundCloudDrmFallback(
    song: QueuedSong,
    drmFailure: PlayFailure,
    isCancelled: () => boolean,
  ): Promise<
    | { ok: true; result: SongUrlResult; resolvedSource: { platform: Platform; id: string }; selectedQuality?: string }
    | { ok: false; cancelled?: boolean; failure?: PlayFailure }
  > {
    if (!this.youtubeProvider || (this.config && !isProviderEnabled(this.config, "youtube"))) {
      return { ok: false, failure: drmFailure };
    }

    const isTitlePlaceholder = typeof this.isPlaceholderTitle === "function"
      ? this.isPlaceholderTitle.bind(this)
      : BotInstance.prototype.isPlaceholderTitle.bind(this);
    const isArtistPlaceholder = typeof this.isPlaceholderArtist === "function"
      ? this.isPlaceholderArtist.bind(this)
      : BotInstance.prototype.isPlaceholderArtist.bind(this);
    const resolveStream = typeof this.resolveStreamWithProvider === "function"
      ? this.resolveStreamWithProvider.bind(this)
      : BotInstance.prototype.resolveStreamWithProvider.bind(this);

    let meta: SoundCloudPublicMetadata | null = null;
    const needsMeta = isTitlePlaceholder(song.name) || isArtistPlaceholder(song.artist);
    if (needsMeta) {
      const scProvider = this.soundcloudProvider as (MusicProvider & {
        resolvePublicMetadata?: (id: string) => Promise<SoundCloudPublicMetadata | null>;
      }) | undefined;
      try {
        meta = typeof scProvider?.resolvePublicMetadata === "function"
          ? await scProvider.resolvePublicMetadata(song.id)
          : await resolveSoundCloudPublicMetadata(song.id, this.proxyRuntime);
      } catch (err) {
        if (isCancelled()) return { ok: false, cancelled: true };
        const failure = toPlayFailure("soundcloud", song.id, err);
        if (blocksProviderForAdvance(failure.code)) {
          return { ok: false, failure };
        }
      }
      if (isCancelled()) return { ok: false, cancelled: true };
    }

    const title = isTitlePlaceholder(song.name) ? (meta?.title ?? "") : song.name.trim();
    const artist = isArtistPlaceholder(song.artist) ? (meta?.artist ?? "") : song.artist.trim();
    if (!title) {
      return { ok: false, failure: drmFailure };
    }

    const query = buildTrackSearchQuery(title, artist);
    let searchSongs: Song[] = [];
    try {
      const searchRes = await this.youtubeProvider.search(query, 5);
      searchSongs = searchRes.songs ?? [];
    } catch (err) {
      if (isCancelled()) return { ok: false, cancelled: true };
      const failure = toPlayFailure("youtube", song.id, err);
      if (blocksProviderForAdvance(failure.code)) {
        return { ok: false, failure };
      }
      return { ok: false, failure: drmFailure };
    }
    if (isCancelled()) return { ok: false, cancelled: true };

    const match = pickBestTrackMatch({ title, artist, duration: song.duration }, searchSongs);
    if (!match) {
      return { ok: false, failure: drmFailure };
    }

    const yt = await resolveStream(
      this.youtubeProvider,
      "youtube",
      match.id,
      isCancelled,
      { songName: title },
    );
    if (isCancelled()) return { ok: false, cancelled: true };
    if (yt.result?.url) {
      if (isTitlePlaceholder(song.name)) song.name = title || match.name;
      if (isArtistPlaceholder(song.artist)) song.artist = artist || match.artist;
      if (!song.coverUrl) song.coverUrl = meta?.coverUrl || match.coverUrl;
      if (!song.duration && match.duration > 0) song.duration = match.duration;
      this.logger.info(
        { songId: song.id, youtubeId: match.id, title: song.name, artist: song.artist },
        "Resolved DRM-protected SoundCloud track via YouTube fallback",
      );
      return {
        ok: true,
        result: yt.result,
        resolvedSource: { platform: "youtube", id: match.id },
        selectedQuality: yt.selectedQuality,
      };
    }

    if (yt.failure && blocksProviderForAdvance(yt.failure.code)) {
      return { ok: false, failure: yt.failure };
    }
    return { ok: false, failure: drmFailure };
  }

  private async resolveBridgedSpotifyTrack(
    song: QueuedSong,
    isCancelled: () => boolean,
  ): Promise<
    | { ok: true; result: SongUrlResult; resolvedSource: { platform: Platform; id: string }; selectedQuality?: string }
    | { ok: false; cancelled?: boolean; failure?: PlayFailure }
  > {
    const bridge = this.getSpotifyBridge();
    const candidates: Array<{ platform: "youtube" | "soundcloud"; provider: MusicProvider }> = [];
    if (this.youtubeProvider && (!this.config || isProviderEnabled(this.config, "youtube"))) {
      candidates.push({ platform: "youtube", provider: this.youtubeProvider });
    }
    if (this.soundcloudProvider && (!this.config || isProviderEnabled(this.config, "soundcloud"))) {
      candidates.push({ platform: "soundcloud", provider: this.soundcloudProvider });
    }
    if (candidates.length === 0) {
      return {
        ok: false,
        failure: {
          platform: song.platform,
          songId: song.id,
          code: "source_disabled",
          message: "Spotify links require YouTube or SoundCloud to be enabled in settings.",
        },
      };
    }

    // Try cached match first when its provider is still enabled
    const cached = bridge.getCachedMatch(song.id);
    if (cached) {
      const cachedProvider = candidates.find((c) => c.platform === cached.platform)?.provider;
      if (cachedProvider) {
        const hit = await this.resolveStreamWithProvider(
          cachedProvider,
          cached.platform,
          cached.id,
          isCancelled,
          { songName: song.name },
        );
        if (isCancelled()) return { ok: false, cancelled: true };
        if (hit.result?.url) {
          song.platform = cached.platform;
          if (!song.duration && cached.duration > 0) song.duration = cached.duration;
          if (!song.coverUrl && cached.coverUrl) song.coverUrl = cached.coverUrl;
          return {
            ok: true,
            result: hit.result,
            resolvedSource: { platform: cached.platform, id: cached.id },
            selectedQuality: hit.selectedQuality,
          };
        }
        if (hit.failure && blocksProviderForAdvance(hit.failure.code)) {
          return { ok: false, failure: hit.failure };
        }
        bridge.deleteCachedMatch(song.id);
      }
    }

    const query = buildTrackSearchQuery(song.name, song.artist);
    let lastFailure: PlayFailure | undefined;

    for (const { platform, provider } of candidates) {
      let searchSongs: Song[] = [];
      try {
        const searchRes = await provider.search(query, 5);
        searchSongs = searchRes.songs ?? [];
      } catch (err) {
        if (isCancelled()) return { ok: false, cancelled: true };
        const failure = toPlayFailure(platform, song.id, err);
        if (blocksProviderForAdvance(failure.code)) {
          return { ok: false, failure };
        }
        lastFailure = failure;
        continue;
      }
      if (isCancelled()) return { ok: false, cancelled: true };

      const match = pickBestTrackMatch(
        { title: song.name, artist: song.artist, duration: song.duration },
        searchSongs,
      );
      if (!match) continue;

      const resolved = await this.resolveStreamWithProvider(
        provider,
        platform,
        match.id,
        isCancelled,
        { songName: song.name },
      );
      if (isCancelled()) return { ok: false, cancelled: true };
      if (resolved.result?.url) {
        bridge.setCachedMatch(song.id, {
          platform,
          id: match.id,
          duration: match.duration,
          coverUrl: match.coverUrl,
        });
        song.platform = platform;
        if (!song.duration && match.duration > 0) song.duration = match.duration;
        if (!song.coverUrl && match.coverUrl) song.coverUrl = match.coverUrl;
        return {
          ok: true,
          result: resolved.result,
          resolvedSource: { platform, id: match.id },
          selectedQuality: resolved.selectedQuality,
        };
      }

      if (resolved.failure && blocksProviderForAdvance(resolved.failure.code)) {
        return { ok: false, failure: resolved.failure };
      }
      lastFailure = resolved.failure;
    }

    return {
      ok: false,
      failure: lastFailure ?? {
        platform: candidates[0].platform,
        songId: song.id,
        code: "not_found",
        message: `No matching audio stream found for "${song.name}".`,
      },
    };
  }

  /** Resolve the URL and start playback if this request still owns the queue. */
  async resolveAndPlay(
    song: QueuedSong,
    onFailure?: (failure: PlayFailure) => void,
    commitQueue?: () => void,
    stillWanted?: () => boolean,
  ): Promise<boolean> {
    if (!stillWanted) this.autoplayRequest = undefined;
    const request = Symbol();
    this.playbackRequest = request;
    this.pendingPlaybackResolves = (this.pendingPlaybackResolves ?? 0) + 1;
    let resolveTracked = true;
    const finishResolveTracking = () => {
      if (!resolveTracked) return;
      resolveTracked = false;
      this.pendingPlaybackResolves = Math.max(0, (this.pendingPlaybackResolves ?? 1) - 1);
    };
    const generation = this.lifecycleGeneration;
    const current = this.queue.current();
    const subsonicSession = this.subsonicSession;
    const isCancelled = () => !this.connected || this.lifecycleGeneration !== generation ||
      (song.platform === "subsonic" && this.subsonicSession !== subsonicSession) ||
      this.playbackRequest !== request || this.queue.current() !== current ||
      (stillWanted !== undefined && !stillWanted());
    this.listening?.sourceResult(song.platform, "resolving");
    const fail = (message: string) => {
      this.listening?.sourceResult(song.platform, "unknown");
      onFailure?.({ platform: song.platform, songId: song.id, code: "unknown", message });
    };
    if (!this.connected) {
      finishResolveTracking();
      fail("Bot is not connected to TeamSpeak.");
      return false;
    }
    if (song.platform === "local" && !this.isLocalAudioEnabled()) {
      finishResolveTracking();
      fail("Local audio playback is disabled in settings.");
      this.listening?.sourceResult(song.platform, "disabled");
      return false;
    }
    try {
      let result: SongUrlResult | null = null;
      let selectedQuality: string | undefined;
      let reportSubsonicPlay: ((submission: boolean) => Promise<void>) | undefined;
      let resolvedSource: { platform: Platform; id: string } | undefined;
      let finalFailure: PlayFailure | undefined;

      const resolveBridged = typeof this.resolveBridgedSpotifyTrack === "function"
        ? this.resolveBridgedSpotifyTrack.bind(this)
        : BotInstance.prototype.resolveBridgedSpotifyTrack.bind(this);
      const resolveStream = typeof this.resolveStreamWithProvider === "function"
        ? this.resolveStreamWithProvider.bind(this)
        : BotInstance.prototype.resolveStreamWithProvider.bind(this);
      const resolveScDrm = typeof this.resolveSoundCloudDrmFallback === "function"
        ? this.resolveSoundCloudDrmFallback.bind(this)
        : BotInstance.prototype.resolveSoundCloudDrmFallback.bind(this);

      if (isSpotifyBridgedSongId(song.id)) {
        const bridged = await resolveBridged(song, isCancelled);
        if (!bridged.ok) {
          if (bridged.cancelled || isCancelled()) return false;
          finalFailure = bridged.failure;
        } else {
          result = bridged.result;
          selectedQuality = bridged.selectedQuality;
          resolvedSource = bridged.resolvedSource;
        }
      } else {
        const provider = this.getProviderFor(song.platform);
        const primary = await resolveStream(
          provider,
          song.platform,
          song.id,
          isCancelled,
          {
            songName: song.name,
            onSubsonicScrobble: (report) => { reportSubsonicPlay = report; },
          },
        );
        result = primary.result;
        selectedQuality = primary.selectedQuality;
        finalFailure = primary.failure;

        if (!result?.url && !isCancelled() && song.platform === "soundcloud" && finalFailure?.code === "drm_protected") {
          const fallback = await resolveScDrm(song, finalFailure, isCancelled);
          if (fallback.ok) {
            result = fallback.result;
            selectedQuality = fallback.selectedQuality;
            resolvedSource = fallback.resolvedSource;
            finalFailure = undefined;
          } else if (fallback.cancelled) {
            return false;
          } else {
            finalFailure = fallback.failure ?? finalFailure;
          }
        }
      }

      if (isCancelled()) return false;
      if (!result?.url) {
        const failure = finalFailure ?? {
          platform: song.platform,
          songId: song.id,
          code: "unknown" as const,
          message: `No playable audio URL available (${selectedQuality ?? "default"}).`,
        };
        this.listening?.sourceResult(song.platform, failure.code);
        onFailure?.(failure);
        this.logger.warn(
          {
            songId: song.id,
            name: song.name,
            platform: failure.platform,
            code: failure.code,
            quality: selectedQuality ?? "default",
            upstream: failure.upstream,
            reason: failure.message,
          },
          "No URL available, skipping",
        );
        return false;
      }

      if (commitQueue) this.player.resetFailures();
      this.effectiveDuration = song.duration;
      const httpProxyUrl = this.proxyRuntime?.isEnabled()
        ? await this.proxyRuntime.getFfmpegHttpProxyUrl()
        : null;
      if (isCancelled()) return false;
      this.playResolvedStream(result, 0, this.effectiveDuration, httpProxyUrl);
      // OpenSubsonic and Jellyfin stream URLs carry reusable authentication
      // credentials (`api_key` / token) and must stay out of queued song objects
      // broadcast over WebSocket / REST APIs.
      if (song.platform !== "subsonic" && song.platform !== "jellyfin") song.url = result.url;
      const duration = this.effectiveDuration ?? 0;
      this.currentStream = {
        song,
        url: result.url,
        quality: result.quality ?? selectedQuality,
        ...(resolvedSource ? { resolvedSource } : {}),
        scrobble: reportSubsonicPlay && {
          report: reportSubsonicPlay, listenedMs: 0,
          thresholdMs: Math.min(
            SUBSONIC_SCROBBLE_MAX_MS,
            Math.max(SUBSONIC_SCROBBLE_MIN_MS, Number.isFinite(duration) ? duration * 500 : 0),
          ),
        },
      };
    } catch (err) {
      if (isCancelled()) return false;
      this.logger.error({ err, songId: song.id }, "Failed to resolve URL");
      const failure = toPlayFailure(song.platform, song.id, err);
      this.listening?.sourceResult(song.platform, this.config?.enabledProviders && !isProviderEnabled(this.config, song.platform) ? "disabled" : failure.code);
      onFailure?.(failure);
      return false;
    } finally {
      finishResolveTracking();
      if (this.playbackRequest === request) this.listening?.endLookup();
    }

    // A direct play request commits its queue only after playback starts.
    commitQueue?.();
    this.listening?.start(song);
    this.voteSkipUsers.clear();
    // Playback has started. Failures in bookkeeping must not skip a track
    // or turn an otherwise successful playback request into an error.
    this.autoPaused = false;
    try {
      if (song.platform === "jellyfin") this.jellyfinReporter?.onTrackStart(song.id);
      else this.jellyfinReporter?.onStop();
    } catch (err) {
      this.logger.warn({ err, songId: song.id }, "Failed to report playback session");
    }
    try {
      this.database.addPlayHistory({
        botId: this.id,
        songId: song.id,
        songName: song.name,
        duration: song.duration,
        artist: song.artist,
        album: song.album,
        platform: song.platform,
        coverUrl: song.coverUrl,
        requestedBy: song.requestedBy,
      });
    } catch (err) {
      this.logger.warn({ err, songId: song.id }, "Failed to save play history");
    }
    this.emit("stateChange");
    if (typeof this.recordAutoplaySeen === "function") {
      this.recordAutoplaySeen(song);
      if (this.currentStream?.song === song && this.currentStream.resolvedSource) {
        this.recordAutoplaySeen({
          ...song,
          platform: this.currentStream.resolvedSource.platform,
          id: this.currentStream.resolvedSource.id,
        });
      }
    }
    if (typeof this.scheduleRelatedAutoplayRefill === "function") {
      this.scheduleRelatedAutoplayRefill();
    }
    // Profile uploads can outlive a short track. Let the queue advance while
    // the profile manager's generation checks discard superseded updates.
    void this.syncProfileToSong(song);
    return true;
  }

  private playResolvedStream(
    result: SongUrlResult,
    position: number,
    duration: number,
    httpProxyUrl: string | null = null,
  ): void {
    if (httpProxyUrl) {
      this.player.play(result.url, position, duration, result.httpHeaders, httpProxyUrl);
    } else if (result.httpHeaders) {
      this.player.play(result.url, position, duration, result.httpHeaders);
    } else {
      this.player.play(result.url, position, duration);
    }
  }

  private submitSubsonicPlay(playback: ResolvedPlayback): void {
    const scrobble = playback.scrobble;
    if (!scrobble?.nowPlaying) return;
    // URL renewal reuses this playback object, preserving both the listening
    // time and the submission decision across decoder sessions.
    playback.scrobble = undefined;
    const session = this.subsonicSession;
    void scrobble.nowPlaying.then(() => {
      if (session === this.subsonicSession && isProviderEnabled(this.config, "subsonic")) return scrobble.report(true);
    }).catch(() => {
      this.logger.debug({ songId: playback.song.id }, "Subsonic playback submission failed");
    });
  }

  private static readonly RESUMABLE_PLATFORMS: ReadonlySet<Platform> = new Set(["youtube", "soundcloud", "subsonic"]);
  /** A track that ends within this many seconds of its duration ended normally. */
  private static readonly STREAM_END_TOLERANCE_S = 30;
  private static readonly MAX_STREAM_RESUMES = 3;
  private static readonly MAX_STREAM_URL_LOOKUPS = 3;

  /**
   * Renew an interrupted finite CDN stream and seek to the audio clock at EOF.
   * The existing recovery budget bounds restarts that make no progress.
   *
   * Returns true when it handled the end (resumed, or a newer track has
   * already taken over), false when the caller should advance the queue.
   */
  private async resumeInterruptedStream(): Promise<boolean> {
    const song = this.queue.current();
    if (!song || !this.connected) {
      return false;
    }
    const playback = this.currentStream?.song === song &&
      ((song.platform === "subsonic" || song.platform === "jellyfin") || this.currentStream.url === song.url)
      ? this.currentStream : undefined;
    const refreshPlatform = playback?.resolvedSource?.platform ?? song.platform;
    const refreshSongId = playback?.resolvedSource?.id ?? song.id;
    if (isSpotifyBridgedSongId(refreshSongId) || !BotInstance.RESUMABLE_PLATFORMS.has(refreshPlatform)) {
      return false;
    }
    const subsonic = refreshPlatform === "subsonic";
    if (subsonic && !isProviderEnabled(this.config, refreshPlatform)) return false;
    const sourceUrl = playback?.url ?? song.url;
    const source = sourceUrl ? URL.parse(sourceUrl) : null;
    const duration = this.effectiveDuration ?? song.duration;
    const position = this.player.getElapsed();
    const endedSession = this.player.getPlaybackSessionId();
    if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(position) || position <= 0 ||
        duration - position <= BotInstance.STREAM_END_TOLERANCE_S) {
      return false;
    }
    if (source?.protocol !== "http:" && source?.protocol !== "https:") return false;
    if (this.player.getState() !== "idle") return true;
    const generation = this.lifecycleGeneration;

    const recovery = this.streamRecovery;
    if (
      !recovery ||
      recovery.song !== song ||
      recovery.session !== endedSession ||
      recovery.generation !== generation ||
      position - recovery.position > BotInstance.STREAM_END_TOLERANCE_S
    ) {
      this.streamRecovery = {
        song, attempts: 0, position, session: endedSession, generation,
        pauseRequested: false, inFlight: false, failedHosts: new Set(),
      };
    }
    const state = this.streamRecovery!;
    if (state.inFlight) return true;
    if (state.attempts >= BotInstance.MAX_STREAM_RESUMES) {
      this.logger.warn(
        { songId: song.id, position, duration, attempts: state.attempts },
        "Stream keeps ending early — giving up and advancing",
      );
      this.streamRecovery = null;
      return false;
    }
    state.position = position;

    this.logger.warn(
      { platform: song.platform, songId: song.id, position, duration, attempt: state.attempts + 1 },
      "Stream ended before the track did — resuming with a fresh URL",
    );
    state.inFlight = true;
    const isCurrent = () => this.connected && this.lifecycleGeneration === generation &&
      this.streamRecovery === state && this.queue.current() === song &&
      this.player.getPlaybackSessionId() === endedSession && this.player.getState() === "idle";
    const cancelled = () => {
      if (this.streamRecovery === state) this.streamRecovery = null;
      return true;
    };
    try {
      for (let lookup = 0; lookup < BotInstance.MAX_STREAM_URL_LOOKUPS; lookup++) {
        if (!isCurrent()) return cancelled();
        if (lookup > 0) {
          await new Promise<void>(resolve => setTimeout(resolve, lookup * 1000));
          if (!isCurrent()) return cancelled();
        }
        let result: Awaited<ReturnType<MusicProvider["getSongUrl"]>> = null;
        let reason = "no-url";
        try {
          result = await this.getProviderFor(refreshPlatform).getSongUrl(
            refreshSongId, playback?.quality, { refresh: true },
          );
        } catch (err) {
          if (!isCurrent()) return cancelled();
          if (blocksProviderForAdvance(toPlayFailure(refreshPlatform, refreshSongId, err).code)) return false;
          reason = "lookup-error";
        }
        // Skip, stop, reconnect, or a new playback session supersedes the lookup.
        if (!isCurrent()) return cancelled();
        if (result?.url) {
          const stream = URL.parse(result.url);
          if (stream?.protocol !== "http:" && stream?.protocol !== "https:") {
            this.logger.warn({ platform: refreshPlatform, songId: refreshSongId }, "Fresh URL cannot resume the full track");
            return false;
          }
          // Lookup retries do not consume the actual decoder resume budget.
          state.attempts++;
          if (song.platform !== "subsonic" && song.platform !== "jellyfin") song.url = result.url;
          if (playback) playback.url = result.url;
          const httpProxyUrl = this.proxyRuntime?.isEnabled()
            ? await this.proxyRuntime.getFfmpegHttpProxyUrl()
            : null;
          if (!isCurrent()) return cancelled();
          this.playResolvedStream(result, position, duration, httpProxyUrl);
          state.session = this.player.getPlaybackSessionId();
          if (state.pauseRequested) this.player.pause();
          this.emit("stateChange");
          return true;
        }
        this.logger.warn(
          { platform: song.platform, sessionId: endedSession, position, duration, lookupAttempt: lookup + 1, reason },
          "Fresh stream URL lookup failed",
        );
      }
      return false;
    } finally {
      state.inFlight = false;
    }
  }

  private async syncProfileToSong(song: QueuedSong | null): Promise<void> {
    try {
      await this.profileManager.onSongChange(song);
    } catch (err) {
      this.logger.warn({ err }, "Profile update failed after song change");
    }
  }

  /**
   * Resolve a !play/!add/!playnext argument into a single Song, supporting three
   * forms (issue #90):
   *   1) "#N"           — the Nth result of the previous !search
   *   2) id <id> / URL  — an exact song (disambiguates same-name songs)
   *   3) plain text     — search, returning the single most-popular hit (legacy)
   */
  private async resolvePlayQuery(cmd: ParsedCommand): Promise<{ song?: Song; error?: string }> {
    const args = (cmd.args ?? "").trim();
    const p = this.config.commandPrefix;

    // 1) "#N" — pick from the previous !search.
    const sel = parseSelectionIndex(args);
    if (sel !== null) {
      if (this.lastSearchResults.length === 0)
        return { error: `No recent search. Use ${p}search <name> first.` };
      if (sel > this.lastSearchResults.length)
        return { error: `Invalid selection #${sel}. ${p}search returned ${this.lastSearchResults.length} results.` };
      const song = this.lastSearchResults[sel - 1];
      if (song.platform === "subsonic") this.assertProviderEnabled(song.platform);
      return { song };
    }

    // 1.5) Public Spotify URL (accountless metadata bridge)
    const spotifyRef = parseSpotifyRef(args);
    if (spotifyRef) {
      const targetPlatform = this.getSpotifyPlaybackPlatform();
      if (!targetPlatform) {
        return { error: "Spotify links require YouTube or SoundCloud to be enabled in settings." };
      }
      const resolved = await this.getSpotifyBridge().resolve(spotifyRef);
      if (resolved.kind !== "track") {
        return {
          error: `Spotify ${resolved.kind} URLs must be loaded with ${p}playlist <url> or ${p}add <url>.`,
        };
      }
      return { song: spotifyTrackToSong(resolved.tracks[0], targetPlatform) };
    }

    // 2) id/URL — fetch that exact song.
    const ref = parseSongRef(args);
    if (ref) {
      if (ref.platform) this.assertProviderEnabled(ref.platform);
      const provider = ref.platform ? this.getProviderFor(ref.platform) : this.getProvider(cmd.flags);
      let song: Song | null = null;
      try {
        song = await provider.getSongDetail(ref.id);
      } catch (err) {
        if (
          provider.platform === "soundcloud" &&
          err instanceof SongUrlUnavailable &&
          err.failure.code === "drm_protected" &&
          (!this.config || isProviderEnabled(this.config, "youtube"))
        ) {
          const meta = await resolveSoundCloudPublicMetadata(ref.id, this.proxyRuntime);
          if (meta?.title) {
            return {
              song: {
                id: ref.id,
                name: meta.title,
                artist: meta.artist || "SoundCloud",
                album: "SoundCloud",
                duration: 0,
                coverUrl: meta.coverUrl ?? "",
                platform: "soundcloud",
              },
            };
          }
        }
        throw err;
      }
      if (!song) return { error: `No song found for ${ref.platform ?? provider.platform} id: ${ref.id}` };
      return { song: { ...song, platform: provider.platform } };
    }

    // 3) Plain search term — single most-popular hit (historical behavior).
    const provider = this.getProvider(cmd.flags);
    const result = await provider.search(args, 1);
    if (result.songs.length === 0) return { error: `No results found for: ${args}` };
    const song = result.songs[0];
    return { song: { ...song, platform: provider.platform } };
  }

  private async cmdSearch(cmd: ParsedCommand): Promise<string> {
    const p = this.config.commandPrefix;
    if (!cmd.args) return `Usage: ${p}search <query> [-y|-s|-j|-u]`;
    const provider = this.getProvider(cmd.flags);
    const result = await provider.search(cmd.args, 8);
    if (result.songs.length === 0) return `No results found for: ${cmd.args}`;
    this.lastSearchResults = result.songs.map((s) => ({ ...s, platform: provider.platform }));
    const lines = this.lastSearchResults.map(
      (s, i) => `${i + 1}. ${s.name} - ${s.artist}${s.album ? ` (${s.album})` : ""} [id:${s.id}]`,
    );
    return [
      `Search results (use ${p}play #N or ${p}add #N to select):`,
      ...lines,
    ].join("\n");
  }

  private isPurePlaylistUrl(rawArgs: string): boolean {
    return parsePurePlaylistRef(rawArgs) !== null;
  }

  private async loadSpotifyCollection(
    resolved: SpotifyResolvedCollection,
    mode: "replace" | "append",
    requesterName?: string,
    requesterKey?: string,
  ): Promise<string> {
    const targetPlatform = this.getSpotifyPlaybackPlatform();
    if (!targetPlatform) {
      return "Spotify links require YouTube or SoundCloud to be enabled in settings.";
    }
    const songs = resolved.tracks.map((track) =>
      this.withRequester(spotifyTrackToSong(track, targetPlatform), requesterName, requesterKey),
    );
    if (songs.length === 0) {
      return "Spotify track, playlist, or album is private, unavailable, or not found.";
    }

    const startFirstLazily = async (first: QueuedSong | null, label: string): Promise<string> => {
      if (!first) return "No track to play";
      this.player.resetFailures();
      let failure: PlayFailure | undefined;
      const capture = (reason: PlayFailure) => { failure = reason; };
      let started = await this.resolveAndPlay(first, capture);
      if (!started && failure && !blocksProviderForAdvance(failure.code) && this.queue.current() === first) {
        started = await this.playNext(5, capture);
      }
      this.emit("stateChange");
      if (!started) {
        return failure?.message
          ? `Cannot play: ${first.name} — ${failure.message}`
          : `Cannot play: ${first.name}`;
      }
      const playing = this.queue.current() ?? first;
      return `${label}. Now playing: ${playing.name} - ${playing.artist}`;
    };

    if (mode === "append") {
      const wasIdle = typeof this.isPlayerIdle === "function"
        ? this.isPlayerIdle()
        : this.player.getState() === "idle";
      const firstIndex = this.queue.size();
      this.queue.addMany(songs);
      if (wasIdle) {
        const first = this.queue.playAt(firstIndex);
        return startFirstLazily(first, `Appended ${songs.length} Spotify ${songs.length === 1 ? "track" : "tracks"}`);
      }
      this.emit("stateChange");
      return `Appended ${songs.length} Spotify ${songs.length === 1 ? "track" : "tracks"} to queue.`;
    }

    this.listening?.finish("skipped");
    this.player.stop();
    this.queue.clear();
    this.queue.addMany(songs);
    this.sweepLocalAudio("queue_replaced");
    const first = this.queue.play();
    return startFirstLazily(first, `Loaded ${songs.length} Spotify ${songs.length === 1 ? "track" : "tracks"}`);
  }

  private async cmdPlay(cmd: ParsedCommand, requesterName?: string, requesterKey?: string): Promise<string> {
    if (!cmd.args) return `Usage: ${this.config.commandPrefix}play <song name | #N | id <id> | URL>`;
    if (this.isPurePlaylistUrl(cmd.args)) {
      return this.cmdPlaylist(cmd, requesterName, requesterKey);
    }
    const spotifyRef = parseSpotifyRef(cmd.args);
    if (spotifyRef) {
      const targetPlatform = this.getSpotifyPlaybackPlatform();
      if (!targetPlatform) {
        return "Spotify links require YouTube or SoundCloud to be enabled in settings.";
      }
      const resolved = await this.getSpotifyBridge().resolve(spotifyRef);
      if (resolved.kind !== "track") {
        return this.loadSpotifyCollection(resolved, "replace", requesterName, requesterKey);
      }
      const song0 = spotifyTrackToSong(resolved.tracks[0], targetPlatform);
      let why: string | undefined;
      const ok = await this.playSingleSong(song0, requesterName, (failure, currentTrackContinues) => {
        why = currentTrackContinues
          ? `Could not restart ${song0.name}. The current track is still playing: ${failure.message}`
          : `Cannot play: ${song0.name} — ${failure.message}`;
      }, requesterKey);
      if (!ok) return why ?? `Cannot play: ${song0.name}`;
      const active = this.queue?.current() ?? song0;
      return `Now playing: ${active.name} - ${active.artist}`;
    }
    const { song, error } = await this.resolvePlayQuery(cmd);
    if (error) return error;
    const song0 = song!;
    let why: string | undefined;
    const ok = await this.playSingleSong(song0, requesterName, (failure, currentTrackContinues) => {
      why = currentTrackContinues
        ? `Could not restart ${song0.name}. The current track is still playing: ${failure.message}`
        : `Cannot play: ${song0.name} — ${failure.message}`;
    }, requesterKey);
    if (!ok) return why ?? `Cannot play: ${song0.name}`;
    const active = this.queue?.current() ?? song0;
    return `Now playing: ${active.name} - ${active.artist}`;
  }

  /** Start the requested song before mutating the queue. */
  async playSingleSong(
    song: QueuedSong,
    requesterName?: string,
    onFailure?: (failure: PlayFailure, currentTrackContinues?: boolean) => void,
    requesterKey?: string,
  ): Promise<boolean> {
    const requested = this.withRequester(song, requesterName, requesterKey);
    const previous = this.queue.current();
    const previousSession = this.isSameSong(previous, requested) ? this.player.getPlaybackSessionId() : undefined;
    const keepQueue = this.config.playKeepsQueue && !this.queue.isEmpty();
    let failure: PlayFailure | undefined;
    const started = await this.resolveAndPlay(requested, reason => { failure = reason; }, () => {
      if (keepQueue) {
        const currentIndex = this.queue.getCurrentIndex();
        const index = currentIndex < 0 ? this.queue.size() : currentIndex + 1;
        this.queue.addNext(requested);
        this.queue.playAt(index);
      } else {
        this.queue.clear();
        this.queue.add(requested);
        this.queue.play();
      }
    });
    if (!started) {
      const currentTrackContinues = previousSession !== undefined &&
        this.queue.current() === previous && this.player.getPlaybackSessionId() === previousSession &&
        this.player.getState() === "playing";
      onFailure?.(failure ?? {
        platform: song.platform,
        songId: song.id,
        code: "unknown",
        message: "Playback request cancelled.",
      }, currentTrackContinues);
      return false;
    }
    if (!keepQueue) this.sweepLocalAudio("replaced");
    return true;
  }

  /**
   * Load a saved song list into this bot's queue (#119). `replace` clears +
   * plays from the first track; `append` adds to the end and only starts
   * playing if the bot was idle (never interrupts a playing track). Loaded
   * songs are re-tagged with the loader's name so play-history attribution
   * stays correct.
   */
  async loadSavedQueue(
    songs: StoredSong[],
    mode: "replace" | "append",
    requesterName?: string,
    requesterKey?: string,
  ): Promise<string | undefined> {
    return serializeBotWork(this, () =>
      (typeof this.loadSavedQueueUnlocked === "function"
        ? this.loadSavedQueueUnlocked.bind(this)
        : BotInstance.prototype.loadSavedQueueUnlocked.bind(this))(
        songs,
        mode,
        requesterName,
        requesterKey,
      ),
    );
  }

  private async loadSavedQueueUnlocked(
    songs: StoredSong[],
    mode: "replace" | "append",
    requesterName?: string,
    requesterKey?: string,
  ): Promise<string | undefined> {
    const tagged = songs.map((s) =>
      this.withRequester(s, requesterName, requesterKey),
    );
    let failure: string | undefined;
    if (mode === "replace") {
      this.listening?.finish("skipped");
      this.player.stop();
      this.queue.clear();
      this.queue.addMany(tagged);
      this.sweepLocalAudio("queue_replaced");
      const first = this.queue.play();
      this.player.resetFailures();
      if (first) failure = await startTrackForCommand(this, first);
    } else {
      const wasIdle = typeof this.isPlayerIdle === "function"
        ? this.isPlayerIdle()
        : this.player.getState() === "idle";
      this.queue.addMany(tagged);
      if (wasIdle && tagged.length > 0) {
        this.queue.playAt(this.queue.list().indexOf(tagged[0]));
        this.player.resetFailures();
        failure = await startTrackForCommand(this, this.queue.current());
      }
    }
    this.emit("stateChange");
    return failure;
  }

  private async cmdAdd(cmd: ParsedCommand, requesterName?: string, requesterKey?: string): Promise<string> {
    if (!cmd.args) return `Usage: ${this.config.commandPrefix}add <song name | #N | id <id> | URL>`;
    if (this.isPurePlaylistUrl(cmd.args)) {
      const appendCmd: ParsedCommand = {
        ...cmd,
        name: "playlist",
        flags: new Set([...cmd.flags, "a"]),
      };
      return this.cmdPlaylist(appendCmd, requesterName, requesterKey);
    }
    const spotifyRef = parseSpotifyRef(cmd.args);
    if (spotifyRef) {
      const targetPlatform = this.getSpotifyPlaybackPlatform();
      if (!targetPlatform) {
        return "Spotify links require YouTube or SoundCloud to be enabled in settings.";
      }
      const resolved = await this.getSpotifyBridge().resolve(spotifyRef);
      if (resolved.kind !== "track") {
        return this.loadSpotifyCollection(resolved, "append", requesterName, requesterKey);
      }
      const s = spotifyTrackToSong(resolved.tracks[0], targetPlatform);
      const wasIdle = typeof this.isPlayerIdle === "function"
        ? this.isPlayerIdle()
        : this.player.getState() === "idle";
      const index = this.queue.add(this.withRequester(s, requesterName, requesterKey));
      if (wasIdle) {
        this.queue.playAt(index);
        this.player.resetFailures();
        const failure = await startTrackForCommand(this, this.queue.current());
        this.emit("stateChange");
        const active = this.queue.current() ?? s;
        return failure ?? `Now playing: ${active.name} - ${active.artist}`;
      }
      this.emit("stateChange");
      return `Added to queue: ${s.name} - ${s.artist} (position ${index + 1})`;
    }
    const { song, error } = await this.resolvePlayQuery(cmd);
    if (error) return error;
    const s = song!;

    const wasIdle = typeof this.isPlayerIdle === "function"
      ? this.isPlayerIdle()
      : this.player.getState() === "idle";
    const index = this.queue.add(this.withRequester(s, requesterName, requesterKey));

    // If nothing was playing, start this newly-added song immediately.
    // Matches /api/player/:id/add-by-id behavior so both add paths feel
    // the same to the user (add to idle bot → plays now).
    if (wasIdle) {
      this.queue.playAt(index);
      this.player.resetFailures();
      const failure = await startTrackForCommand(this, this.queue.current());
      this.emit("stateChange");
      const active = this.queue.current() ?? s;
      return failure ?? `Now playing: ${active.name} - ${active.artist}`;
    }

    this.emit("stateChange");
    return `Added to queue: ${s.name} - ${s.artist} (position ${index + 1})`;
  }

  private async cmdPlayNext(cmd: ParsedCommand, requesterName?: string, requesterKey?: string): Promise<string> {
    if (!cmd.args) return `Usage: ${this.config.commandPrefix}playnext <song name | #N | id <id> | URL>`;
    if (this.isPurePlaylistUrl(cmd.args)) {
      return `Playlist URLs cannot be inserted with playnext. Use ${this.config.commandPrefix}playlist <url> or ${this.config.commandPrefix}add <url>.`;
    }
    const spotifyRef = parseSpotifyRef(cmd.args);
    if (spotifyRef) {
      if (isSpotifyCollectionRef(spotifyRef)) {
        return `Playlist/album URLs cannot be inserted with playnext. Use ${this.config.commandPrefix}playlist <url> or ${this.config.commandPrefix}add <url>.`;
      }
      const targetPlatform = this.getSpotifyPlaybackPlatform();
      if (!targetPlatform) {
        return "Spotify links require YouTube or SoundCloud to be enabled in settings.";
      }
      const resolved = await this.getSpotifyBridge().resolve(spotifyRef);
      if (resolved.kind !== "track") {
        return `Playlist/album URLs cannot be inserted with playnext. Use ${this.config.commandPrefix}playlist <url> or ${this.config.commandPrefix}add <url>.`;
      }
      const s = spotifyTrackToSong(resolved.tracks[0], targetPlatform);
      const wasIdle = typeof this.isPlayerIdle === "function"
        ? this.isPlayerIdle()
        : this.player.getState() === "idle";
      const insertedAt =
        this.queue.getCurrentIndex() < 0
          ? this.queue.size()
          : this.queue.getCurrentIndex() + 1;
      this.queue.addNext(this.withRequester(s, requesterName, requesterKey));
      if (wasIdle) {
        this.queue.playAt(insertedAt);
        this.player.resetFailures();
        const failure = await startTrackForCommand(this, this.queue.current());
        this.emit("stateChange");
        const active = this.queue.current() ?? s;
        return failure ?? `Now playing: ${active.name} - ${active.artist}`;
      }
      this.emit("stateChange");
      return `Up next: ${s.name} - ${s.artist}`;
    }
    const { song, error } = await this.resolvePlayQuery(cmd);
    if (error) return error;
    const s = song!;

    const wasIdle = typeof this.isPlayerIdle === "function"
      ? this.isPlayerIdle()
      : this.player.getState() === "idle";
    // Capture the slot addNext WILL insert at, before mutating the queue.
    // addNext pushes when currentIndex<0 (slot = size); otherwise splices
    // at currentIndex+1. Using size-1 after addNext was wrong when the
    // queue had stale currentIndex>=0 while the player was idle (e.g.,
    // after natural track end without queue.clear()).
    const insertedAt =
      this.queue.getCurrentIndex() < 0
        ? this.queue.size()
        : this.queue.getCurrentIndex() + 1;
    this.queue.addNext(this.withRequester(s, requesterName, requesterKey));

    if (wasIdle) {
      this.queue.playAt(insertedAt);
      this.player.resetFailures();
      const failure = await startTrackForCommand(this, this.queue.current());
      this.emit("stateChange");
      const active = this.queue.current() ?? s;
      return failure ?? `Now playing: ${active.name} - ${active.artist}`;
    }

    this.emit("stateChange");
    return `Up next: ${s.name} - ${s.artist}`;
  }

  private cmdPause(): string {
    this.autoplayRequest = undefined;
    const recovery = this.streamRecovery;
    if (recovery && recovery.song === this.queue.current() && this.player.getState() === "idle") {
      recovery.pauseRequested = true;
    }
    this.player.pause();
    // User-initiated pause — clear auto-pause so occupancy won't auto-resume it.
    this.autoPaused = false;
    this.emit("stateChange");
    return "Paused";
  }

  private cmdResume(): string {
    const recovery = this.streamRecovery;
    const retryInterrupted = recovery && recovery.song === this.queue.current() &&
      recovery.session === this.player.getPlaybackSessionId() && !recovery.inFlight &&
      recovery.pauseRequested && this.player.getState() === "idle";
    if (recovery) recovery.pauseRequested = false;
    this.player.resume();
    // A lookup that failed while paused has no stream to resume. Re-enter
    // the bounded end/recovery handler instead of reporting success forever idle.
    if (retryInterrupted) this.player.emit("trackEnd");
    // User-initiated resume — drop any auto-pause flag.
    this.autoPaused = false;
    this.emit("stateChange");
    return "Resumed";
  }

  private cmdStop(): string {
    this.playbackRequest = undefined;
    this.autoplayRequest = undefined;
    this.autoplayCursor = undefined;
    this.relatedAutoplayToken = undefined;
    this.listening?.finish("stopped");
    this.player.stopWithFade();
    this.jellyfinReporter?.onStop();
    this.autoPaused = false;
    this.queue.clear();
    this.sweepLocalAudio("stopped");
    this.profileManager.onSongChange(null).catch((err) => {
      this.logger.warn({ err }, "Profile restore failed on stop");
    });
    this.emit("stateChange");
    return "Stopped and queue cleared";
  }

  async skipToNext(): Promise<{ ok: boolean; message: string }> {
    this.autoplayRequest = undefined;
    if (!this.connected) throw new Error("Bot is not connected to TeamSpeak.");
    if (this.isAdvancing) return { ok: false, message: "Already advancing to the next track, please wait." };
    let reason: string | undefined;
    const started = await this.playNext(3, failure => { reason = failure.message; });
    const current = this.queue.current();
    if (started && current) {
      return { ok: true, message: `Now playing: ${current.name} - ${current.artist}` };
    }
    return { ok: false, message: reason ?? (current ? "No playable next track in queue." : "Queue is empty.") };
  }

  private async cmdPrev(): Promise<string> {
    // Retry-skip up to 4 attempts: history can include failed songs
    // that playNext's auto-advance retry-skipped past, so a single
    // prev would otherwise land on an unplayable song and leave the
    // queue's currentIndex stuck mid-failure.
    for (let i = 0; i < 4; i++) {
      const prev = this.queue.prev();
      if (!prev) return "No previous song";
      const ok = await this.resolveAndPlay(prev);
      if (ok) return `Now playing: ${prev.name} - ${prev.artist}`;
    }
    return "Cannot play any previous songs (all failed to resolve)";
  }

  private cmdVol(cmd: ParsedCommand): string {
    const vol = parseInt(cmd.args, 10);
    if (isNaN(vol) || vol < 0 || vol > 100) return "Usage: !vol <0-100>";
    this.player.setVolume(vol);
    // Persist so the volume survives a restart (#125). Both the chat !vol command
    // and the WebUI/REST volume endpoint funnel through here, so one write covers
    // every entry point. Only volume is written — play mode is saved independently.
    this.persistVolume();
    this.emit("stateChange");
    return `Volume set to ${vol}%`;
  }

  /** Persist the current volume (#125). Best-effort: a DB error must never break
   *  the volume change itself. */
  private persistVolume(): void {
    try {
      this.database.saveVolume(this.id, this.player.getVolume());
    } catch (err) {
      this.logger.warn({ err }, "Failed to persist volume");
    }
  }

  /** Persist the current play mode (#125). Best-effort, mirrors persistVolume.
   *  Called ONLY from the explicit !mode command — NOT from FM/artist mode, whose
   *  Random/Loop switch is a transient side effect that must not overwrite the
   *  user's saved preference. */
  private persistPlayMode(): void {
    try {
      this.database.savePlayMode(this.id, this.queue.getMode());
    } catch (err) {
      this.logger.warn({ err }, "Failed to persist play mode");
    }
  }

  private cmdNow(): string {
    const song = this.queue.current();
    if (!song) return "Nothing is playing.";
    const state = this.player.getState();
    const elapsed = formatDurationClock(this.player.getElapsed());
    const totalSeconds = this.effectiveDuration ?? song.duration ?? 0;
    const durationPart = totalSeconds > 0
      ? `${elapsed} / ${formatDurationClock(totalSeconds)}`
      : `${elapsed} / Live`;
    return `Now playing: ${song.name} - ${song.artist} [${durationPart}] (${song.platform}, ${state})`;
  }

  private cmdQueue(): string {
    const songs = this.queue.list();
    if (songs.length === 0) return "Queue is empty";
    const currentIdx = this.queue.getCurrentIndex();
    const lines = songs.map((s, i) => {
      const marker = i === currentIdx ? "▶ " : "  ";
      return `${marker}${i + 1}. ${s.name} - ${s.artist}`;
    });
    return `Queue (${songs.length} songs, mode: ${this.queue.getMode()}):\n${lines.join("\n")}`;
  }

  private cmdClear(): string {
    this.playbackRequest = undefined;
    this.relatedAutoplayToken = undefined;
    this.listening?.finish("stopped");
    this.player.stop();
    this.jellyfinReporter?.onStop();
    this.queue.clear();
    this.sweepLocalAudio("queue_cleared");
    this.profileManager.onSongChange(null).catch((err) => {
      this.logger.warn({ err }, "Profile restore failed on clear");
    });
    this.emit("stateChange");
    return "Queue cleared";
  }

  private async cmdRemove(cmd: ParsedCommand): Promise<string> {
    const index = parseInt(cmd.args, 10) - 1;
    if (isNaN(index) || index < 0) return `Usage: ${this.config.commandPrefix}remove <position>`;
    const wasCurrent = index === this.queue.getCurrentIndex();
    const wasActive =
      this.player.getState() !== "idle" || (this.pendingPlaybackResolves ?? 0) > 0;
    const removed = this.queue.remove(index);
    if (!removed) return "Invalid queue position.";
    if (typeof this.recordAutoplaySeen === "function") this.recordAutoplaySeen(removed);

    if (wasCurrent) {
      this.playbackRequest = undefined;
      this.listening?.finish("skipped");
      const canAdvance = wasActive && this.connected && !this.isAdvancing;
      if (this.player.getState() !== "idle") {
        this.player.stop(canAdvance);
      }
      this.jellyfinReporter?.onStop();
      // Sweep ONLY AFTER stopping playback so an active local file isn't deleted mid-stream.
      this.sweepLocalAudio("removed_from_queue");

      if (canAdvance) {
        const advanced = await this.playNext();
        if (advanced) {
          const next = this.queue.current();
          return next
            ? `Removed: ${removed.name}. Now playing: ${next.name}`
            : `Removed: ${removed.name}`;
        }
        this.player.stop();
        this.queue.resetCurrent();
        this.profileManager.onSongChange(null).catch((err) => {
          this.logger.warn({ err }, "Profile restore failed after removing current track");
        });
        this.emit("stateChange");
        return `Removed: ${removed.name}`;
      }

      this.queue.resetCurrent();
      this.emit("stateChange");
      return `Removed: ${removed.name}`;
    }

    // Sweep after the entry is gone — the file is deleted only if no other
    // queue position (or bot) still references this upload.
    this.sweepLocalAudio("removed_from_queue");
    if (typeof this.scheduleRelatedAutoplayRefill === "function") {
      this.scheduleRelatedAutoplayRefill();
    }
    this.emit("stateChange");
    return `Removed: ${removed.name}`;
  }

  private cmdMode(cmd: ParsedCommand): string {
    const mode = PLAY_MODE_BY_VALUE[cmd.args];
    if (mode === undefined) return "Usage: !mode <seq|loop|random|rloop>";
    this.queue.setMode(mode);
    // Persist so the play mode survives a restart (#125). The chat !mode command
    // and the WebUI/REST mode endpoint both funnel through here.
    this.persistPlayMode();
    if (mode === PlayMode.Loop || mode === PlayMode.RandomLoop) {
      this.relatedAutoplayToken = undefined;
      this.queue.clearPendingAutoplay?.();
    } else if (typeof this.scheduleRelatedAutoplayRefill === "function") {
      this.scheduleRelatedAutoplayRefill();
    }
    this.emit("stateChange");
    return `Play mode set to: ${cmd.args}`;
  }

  private cmdAutoplay(cmd: ParsedCommand): string {
    const arg = cmd.args.trim().toLowerCase();
    const current = this.effectiveAutoplayMode();
    if (!arg || arg === "status") {
      if (current === "related") return "Autoplay mode: related (YouTube & SoundCloud).";
      if (current === "saved") return "Autoplay mode: saved queue.";
      return "Autoplay mode: off.";
    }
    if (arg === "on" || arg === "related") {
      this.setAutoplayMode("related");
      return "Autoplay enabled: related tracks (YouTube & SoundCloud).";
    }
    if (arg === "off") {
      this.setAutoplayMode("off");
      return "Autoplay disabled.";
    }
    if (arg === "toggle") {
      const next: AutoplayMode = current === "off" ? "related" : "off";
      this.setAutoplayMode(next);
      return next === "related"
        ? "Autoplay enabled: related tracks (YouTube & SoundCloud)."
        : "Autoplay disabled.";
    }
    if (arg === "saved") {
      if (this.roomSettings?.autoplayQueueId && this.config?.savedQueuesEnabled) {
        this.setAutoplayMode("saved", this.roomSettings.autoplayQueueId);
        return "Autoplay mode set to saved queue.";
      }
      return "Select a shared saved queue in Room controls in the WebUI to use saved-queue autoplay.";
    }
    return `Usage: ${this.config.commandPrefix}autoplay <on|off|toggle|related|saved|status>`;
  }

  private async cmdPlaylist(cmd: ParsedCommand, requesterName?: string, requesterKey?: string): Promise<string> {
    if (!cmd.args) return `Usage: ${this.config.commandPrefix}playlist <playlist URL or ID>`;

    const spotifyRef = parseSpotifyRef(cmd.args);
    if (spotifyRef) {
      const resolved = await this.getSpotifyBridge().resolve(spotifyRef);
      return this.loadSpotifyCollection(
        resolved,
        cmd.flags.has("a") ? "append" : "replace",
        requesterName,
        requesterKey,
      );
    }

    // A playlist link (#160) names its own platform, so it wins over flags.
    const ref = parsePlaylistRef(cmd.args);
    if (ref) this.assertProviderEnabled(ref.platform);
    const provider = ref ? this.getProviderFor(ref.platform) : this.getProvider(cmd.flags);

    // Determine if input is a direct ID (numeric / Jellyfin GUID) or a name search
    const explicitId = provider.platform === "subsonic" ? /^id:\s*(\S+)$/i.exec(cmd.args)?.[1] : undefined;
    const id = explicitId ?? this.extractId(cmd.args);
    const isDirectId = this.looksLikeCollectionId(cmd.args);

    let playlistId: string;

    if (ref) {
      playlistId = ref.id;
    } else if (isDirectId || id !== cmd.args) {
      // Input is a direct ID or URL containing an ID — use existing logic
      playlistId = id;
    } else {
      // Name-based search
      const result = await provider.search(cmd.args);
      let playlists = result.playlists ?? [];

      // Also search user's personal playlists if supported
      if (provider.getUserPlaylists) {
        try {
          const userPlaylists = await provider.getUserPlaylists();
          const query = cmd.args.toLowerCase();
          const matched = userPlaylists.filter(
            p => p.name.toLowerCase().includes(query)
          );
          playlists = [...playlists, ...matched];
        } catch {
          // User playlists unavailable — continue with public results
        }
      }

      if (playlists.length === 0)
        return `No playlists found for: ${cmd.args}`;
      playlistId = playlists[0].id;
    }

    const songs = await provider.getPlaylistSongs(playlistId);
    if (songs.length === 0) return "Playlist is empty or not found";

    if (cmd.flags.has("a")) {
      const wasIdle = typeof this.isPlayerIdle === "function"
        ? this.isPlayerIdle()
        : this.player.getState() === "idle";
      const firstIndex = this.queue.size();
      for (const song of songs) {
        this.queue.add(this.withRequester({ ...song, platform: provider.platform }, requesterName, requesterKey));
      }
      if (wasIdle) {
        const first = this.queue.playAt(firstIndex);
        this.player.resetFailures();
        const failure = await startTrackForCommand(this, first);
        this.emit("stateChange");
        return failure ?? `Appended ${songs.length} songs. Now playing: ${first?.name ?? "unknown"}`;
      }
      this.emit("stateChange");
      return `Appended ${songs.length} songs to queue.`;
    }

    this.listening?.finish("skipped");
    this.player.stop();
    this.queue.clear();
    for (const song of songs) {
      this.queue.add(this.withRequester({ ...song, platform: provider.platform }, requesterName, requesterKey));
    }
    const first = this.queue.play();
    const failure = await startTrackForCommand(this, first);
    this.sweepLocalAudio("queue_replaced");
    this.emit("stateChange");
    return failure ?? `Loaded ${songs.length} songs. Now playing: ${first?.name ?? "unknown"}`;
  }

  private async cmdAlbum(cmd: ParsedCommand, requesterName?: string, requesterKey?: string): Promise<string> {
    if (!cmd.args) return `Usage: ${this.config.commandPrefix}album <album name or ID>`;
    const spotifyRef = parseSpotifyRef(cmd.args);
    if (spotifyRef) {
      const resolved = await this.getSpotifyBridge().resolve(spotifyRef);
      return this.loadSpotifyCollection(
        resolved,
        cmd.flags.has("a") ? "append" : "replace",
        requesterName,
        requesterKey,
      );
    }
    const provider = this.getProvider(cmd.flags);

    const explicitId = provider.platform === "subsonic" ? /^id:\s*(\S+)$/i.exec(cmd.args)?.[1] : undefined;
    const id = explicitId ?? this.extractId(cmd.args);
    const isDirectId = this.looksLikeCollectionId(cmd.args);

    let albumId: string;

    if (isDirectId || id !== cmd.args) {
      // Input is a direct ID (numeric / Jellyfin GUID) or URL containing an ID — use directly
      albumId = id;
    } else {
      // Name-based search
      const result = await provider.search(cmd.args);
      const albums = result.albums ?? [];
      if (albums.length === 0)
        return `No albums found for: ${cmd.args}`;
      albumId = albums[0].id;
    }

    const songs = await provider.getAlbumSongs(albumId);
    if (songs.length === 0) return "Album is empty or not found";

    this.listening?.finish("skipped");
    this.player.stop();
    this.queue.clear();
    for (const song of songs) {
      this.queue.add(this.withRequester({ ...song, platform: provider.platform }, requesterName, requesterKey));
    }
    const first = this.queue.play();
    const failure = await startTrackForCommand(this, first);
    this.sweepLocalAudio("queue_replaced");
    this.emit("stateChange");
    return failure ?? `Loaded ${songs.length} songs. Now playing: ${first?.name ?? "unknown"}`;
  }

  private async cmdArtist(cmd: ParsedCommand, requesterName?: string, requesterKey?: string): Promise<string> {
    if (!cmd.args) return `Usage: ${this.config.commandPrefix}artist <artist name>`;
    const provider = this.getProvider(cmd.flags);
    const result = await provider.search(cmd.args, 50);
    if (result.songs.length === 0)
      return `No results found for artist: ${cmd.args}`;

    const query = cmd.args.toLowerCase();
    let filtered = result.songs.filter(
      s => s.artist.toLowerCase().includes(query)
    );

    // Fallback to unfiltered results if filtering drops everything
    if (filtered.length === 0) {
      filtered = result.songs.slice(0, 20);
    }

    this.listening?.finish("skipped");
    this.player.stop();
    this.queue.clear();
    for (const song of filtered) {
      this.queue.add(this.withRequester({ ...song, platform: provider.platform }, requesterName, requesterKey));
    }
    this.queue.setMode(PlayMode.Loop);
    this.player.resetFailures();

    const first = this.queue.play();
    const failure = await startTrackForCommand(this, first);
    this.sweepLocalAudio("queue_replaced");
    this.emit("stateChange");
    return failure ?? `Artist mode: ${cmd.args} — ${filtered.length} songs loaded. Now playing: ${first?.name ?? "unknown"}`;
  }

  private async cmdVote(msg?: TS3TextMessage): Promise<string> {
    if (!msg) return "Vote can only be used in TeamSpeak";
    this.voteSkipUsers.add(msg.invokerUid);
    const clients = await this.tsClient.getClientsInChannel();
    const totalUsers = clients.length - 1; // exclude the bot itself
    // At least 1 vote is always required — otherwise a single voter in an
    // otherwise empty channel (or a transient clients.length=1 race) could
    // unanimously "win" with needed=0.
    const needed = Math.max(1, Math.ceil(totalUsers / 2));
    const votes = this.voteSkipUsers.size;

    if (votes >= needed) {
      this.voteSkipUsers.clear();
      this.playNext().catch((err) => {
        this.logger.error({ err }, "playNext failed after vote skip");
      });
      return `Vote passed (${votes}/${needed}). Skipping to next song.`;
    }
    return `Vote to skip: ${votes}/${needed} (need ${needed - votes} more)`;
  }

  private async cmdLyrics(): Promise<string> {
    const song = this.queue.current();
    if (!song) return "Nothing is playing";
    const provider = this.getProviderFor(song.platform);
    const lyrics = await provider.getLyrics(song.id);
    if (lyrics.length === 0) return "No lyrics available";
    // Include the FULL lyrics (the send path chunks them under the message
    // cap). Cap only to avoid pathological spam — far above any normal song.
    const MAX_LYRIC_LINES = 200;
    const lines = lyrics.slice(0, MAX_LYRIC_LINES).map((l) => l.text);
    return `Lyrics for ${song.name}:\n${lines.join("\n")}`;
  }

  private async cmdMove(cmd: ParsedCommand): Promise<string> {
    if (!cmd.args) return "Usage: !move <channel name or ID>";
    try {
      await this.tsClient.joinChannel(cmd.args);
      return `Moved to channel: ${cmd.args}`;
    } catch (err) {
      return `Failed to move to channel "${cmd.args}": ${(err as Error).message}`;
    }
  }

  private async cmdFollow(msg?: TS3TextMessage): Promise<string> {
    if (!msg) return "Follow can only be used in TeamSpeak";
    const clid = Number(msg.invokerId);
    if (!Number.isSafeInteger(clid) || clid <= 0) {
      return "Could not determine your current channel.";
    }
    const channelId = await this.tsClient.getClientChannelId?.(clid);
    if (!channelId) {
      return "Could not find your current channel.";
    }
    try {
      await this.tsClient.joinChannel(channelId);
      return "Moved to your channel";
    } catch (err) {
      return `Failed to join your channel: ${(err as Error).message}`;
    }
  }

  // ─── Saved queues (chat side, #119) ──────────────────────────────────────
  // TeamSpeak users have no WebUI account, so chat save/load always uses the
  // reserved SHARED_QUEUE_OWNER bucket. All three commands are inert unless
  // the admin enabled savedQueuesEnabled.

  private savedQueuesGuard(): string | null {
    return this.config.savedQueuesEnabled ? null : "Saved queues are disabled in settings.";
  }

  private cmdSaveQueue(cmd: ParsedCommand): string {
    const off = this.savedQueuesGuard();
    if (off) return off;
    const name = cmd.args.trim();
    if (!name) return `Usage: ${this.config.commandPrefix}save <name>`;
    const songs = this.queue.list();
    if (songs.length === 0) return "Queue is empty; nothing to save.";
    try {
      const saved = this.database.saveQueue(SHARED_QUEUE_OWNER, name, songs);
      return `Saved queue "${name}" (${saved.songCount} tracks).`;
    } catch (err) {
      return `Failed to save queue: ${(err as Error).message}`;
    }
  }

  private async cmdLoadQueue(cmd: ParsedCommand, requesterName?: string, requesterKey?: string): Promise<string> {
    const off = this.savedQueuesGuard();
    if (off) return off;
    const name = cmd.args.trim();
    if (!name) return `Usage: ${this.config.commandPrefix}load [-a] <name>`;
    const meta = this.database
      .listSavedQueues(SHARED_QUEUE_OWNER, false)
      .find((q) => q.name === name);
    const full = meta ? this.database.getSavedQueue(meta.id) : null;
    if (!full) return `Saved queue not found: "${name}".`;
    const mode = cmd.flags.has("a") ? "append" : "replace";
    const loader = typeof this.loadSavedQueueUnlocked === "function"
      ? this.loadSavedQueueUnlocked.bind(this)
      : this.loadSavedQueue.bind(this);
    const failure = requesterName || requesterKey
      ? await loader(full.songs, mode, requesterName, requesterKey)
      : await loader(full.songs, mode);
    if (typeof failure === "string" && failure) {
      return mode === "append"
        ? `Appended "${name}" (${full.songs.length} tracks) to queue, but failed to start playback: ${failure}`
        : `Loaded "${name}" (${full.songs.length} tracks), but failed to start playback: ${failure}`;
    }
    return mode === "append"
      ? `Appended "${name}" (${full.songs.length} tracks) to queue.`
      : `Loaded "${name}" (${full.songs.length} tracks).`;
  }

  private cmdListQueues(): string {
    const off = this.savedQueuesGuard();
    if (off) return off;
    const list = this.database.listSavedQueues(SHARED_QUEUE_OWNER, false);
    if (list.length === 0) return "No saved queues yet.";
    return ["Saved queues:", ...list.map((q) => `- ${q.name} (${q.songCount} tracks)`)].join("\n");
  }

  // ─── Live-queue persistence (Feature 2, #119) ────────────────────────────

  /** Synchronous snapshot writer. Persists the live queue (or clears the row
   *  when empty). Best-effort — a DB failure logs and never interrupts play. */
  private persistQueueSnapshot(): void {
    if (!this.config.savedQueuesEnabled) return;
    try {
      const snap = this.queue.snapshot();
      if (snap.songs.length === 0) {
        this.database.clearQueueState(this.id);
        return;
      }
      this.database.saveQueueState({
        botId: this.id,
        songs: snap.songs,
        currentIndex: snap.currentIndex,
        mode: snap.mode,
        isFmMode: false,
        fmPlatform: "",
      });
    } catch (err) {
      this.logger.warn({ err }, "queue snapshot persist failed");
    }
  }

  /** Debounce the snapshot writer (~1s) off the stateChange firehose. */
  private scheduleQueueSnapshot(): void {
    if (!this.config.savedQueuesEnabled) return;
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.snapshotTimer = setTimeout(() => this.persistQueueSnapshot(), 1000);
    // Don't keep the event loop alive just for a pending snapshot.
    this.snapshotTimer.unref?.();
  }

  /** Restore + resume the live queue after (re)connect. Best-effort: resumes
   *  the current track from its START (URLs are re-resolved; no persisted
   *  elapsed). */
  private async restoreQueueFromSnapshot(): Promise<void> {
    if (!this.config.savedQueuesEnabled) return;
    let st;
    try {
      st = this.database.getQueueState(this.id);
    } catch (err) {
      this.logger.warn({ err }, "queue snapshot restore failed to read state");
      return;
    }
    if (!st || st.songs.length === 0) return;
    const resumeCurrent = this.queue.restore({
      songs: st.songs,
      currentIndex: st.currentIndex,
      mode: st.mode as PlayMode,
    });
    const current = this.queue.current();
    if (current && resumeCurrent) {
      this.player.resetFailures();
      await this.resolveAndPlay(current);
    }
    this.logger.info(
      { count: st.songs.length, index: st.currentIndex },
      "Restored live queue from snapshot",
    );
  }

  private cmdHelp(): string {
    const p = this.config.commandPrefix;
    const def = defaultPlatform(this.config);
    // Only advertise source flags whose provider is actually enabled.
    const flagHelp = BotInstance.FLAG_PLATFORMS.filter(([, platform]) =>
      isProviderEnabled(this.config, platform),
    )
      .map(([flag, platform]) => `-${flag}=${platform}`)
      .join(" ");
    return [
      "TSMusicBot Commands:",
      `${p}play <query|URL>  — Search or play URL (default source: ${def})`,
      ...(flagHelp ? [`  Source flags: ${flagHelp}`] : []),
      `${p}search <query>    — List top matches (select with ${p}play #N or ${p}add #N)`,
      `${p}add <query|URL>   — Append track to queue`,
      `${p}playnext <query>  — Insert as next track (alias: ${p}pn)`,
      `${p}pause / ${p}resume — Pause or resume playback`,
      `${p}skip / ${p}prev   — Skip to next or previous track (aliases: ${p}next, ${p}s, ${p}n)`,
      `${p}stop              — Stop playback and clear queue`,
      `${p}vol <0-100>       — Set output volume`,
      `${p}queue             — Show current queue (alias: ${p}list)`,
      `${p}clear             — Clear queue`,
      `${p}remove <pos>      — Remove track at 1-based queue position`,
      `${p}mode <seq|loop|random|rloop> — Set queue playback mode`,
      `${p}autoplay <on|off|toggle|related|saved|status> — Configure autoplay`,
      `${p}playlist <URL|ID> — Load a playlist into the queue`,
      `${p}move <channel>    — Move bot to a channel`,
      ...(this.config.savedQueuesEnabled
        ? [
            `${p}save <name>       — Save current queue`,
            `${p}load [-a] <name>  — Load a saved queue (-a appends)`,
            `${p}queues            — List saved queues`,
          ]
        : []),
      `${p}vote              — Vote to skip current track`,
      `${p}now               — Show current track info`,
      `${p}help              — Show this help message`,
      `Poke control: Authorized users can poke the bot with any command (prefix ${p} is optional).`,
    ].join("\n");
  }

  /**
   * Advance the queue and play the next song. If the resolved URL fails,
   * skips up to `maxRetries` more songs looking for a playable one. Public so
   * REST endpoints that seed the queue can fall back to this retry-skip
   * behavior.
   *
   * Returns true if a song actually started playing, false otherwise.
   */
  async playNext(maxRetries = 3, onFailure?: (failure: PlayFailure) => void, naturalEnd = false): Promise<boolean> {
    if (this.isAdvancing || !this.connected) return false;
    this.isAdvancing = true;
    this.listening?.finish("skipped");
    let started = false;
    const blockedProviders = new Set<string>();
    const captureFailure = (failure: PlayFailure) => {
      if (blocksProviderForAdvance(failure.code)) blockedProviders.add(failure.platform);
      onFailure?.(failure);
    };
    const nextCandidate = (): QueuedSong | null => {
      if (blockedProviders.size === 0) return this.queue.next();
      const sequential = this.queue.getMode() === PlayMode.Sequential;
      const currentIndex = this.queue.getCurrentIndex();
      if (!this.queue.list().some((track, index) =>
        (!sequential || index > currentIndex) && !blockedProviders.has(track.platform),
      )) return null;
      // Do not spend URL attempts on a blocked source. Allow for crossing a
      // shuffle boundary, but always terminate in looping modes.
      for (let i = 0; i < this.queue.size() * 2; i++) {
        const candidate = this.queue.next();
        if (!candidate || !blockedProviders.has(candidate.platform)) return candidate;
      }
      return null;
    };
    const generation = this.lifecycleGeneration;
    const initialPlaybackRequest = this.playbackRequest;
    const enteredTransitionSilence = this.player.getState() !== "idle";
    const stopTransitionSilenceIfIdle = () => {
      if (
        enteredTransitionSilence &&
        this.playbackRequest === initialPlaybackRequest &&
        this.player.getState() === "idle"
      ) {
        this.player.stop();
      }
    };
    const unchanged = (song: QueuedSong, request: symbol | undefined) =>
      this.connected && this.lifecycleGeneration === generation &&
      this.queue.current() === song && this.playbackRequest === request;
    try {
      this.relatedAutoplayToken = undefined;
      if (enteredTransitionSilence) this.player.stop(true);
      this.voteSkipUsers.clear();
      const next = this.queue.next();
      if (next) {
        const playback = this.resolveAndPlay(next, captureFailure);
        const request = this.playbackRequest;
        started = await playback;
        if (!started && !unchanged(next, request)) return false;
        if (!started) {
          for (let i = 0; i < maxRetries && this.connected; i++) {
            const retry = nextCandidate();
            if (!retry) break;
            const retryPlayback = this.resolveAndPlay(retry, captureFailure);
            const retryRequest = this.playbackRequest;
            if (await retryPlayback) {
              started = true;
              break;
            }
            if (!unchanged(retry, retryRequest)) return false;
          }
        }
        if (!started) {
          this.player.stop();
          this.profileManager.onSongChange(null).catch(() => {});
        }
      } else {
        const autoplayMode =
          typeof this.effectiveAutoplayMode === "function"
            ? this.effectiveAutoplayMode()
            : (this.roomAutoplayQueueId() !== null ? "saved" : "off");
        if (autoplayMode === "related") {
          const fallback = await this.startRelatedAutoplay(maxRetries, captureFailure);
          if (fallback === "cancelled") {
            stopTransitionSilenceIfIdle();
            return false;
          }
          if (fallback === "started") {
            this.emit("stateChange");
            return true;
          }
        } else if (naturalEnd && this.roomAutoplayQueueId() !== null) {
          const fallback = await this.startRoomAutoplay();
          if (fallback === "cancelled") {
            stopTransitionSilenceIfIdle();
            return false;
          }
          if (fallback === "started") {
            this.emit("stateChange");
            return true;
          }
        }
        this.player.stop();
        this.profileManager.onSongChange(null).catch(() => {});
      }
      this.emit("stateChange");
      return started;
    } finally {
      // Reference-aware sweep: a finished local song that still sits in the
      // queue (sequential history, loop/repeat, or queued on another bot) is
      // preserved; only uploads no longer referenced anywhere are deleted.
      this.sweepLocalAudio("playback_finished");
      this.isAdvancing = false;
    }
  }

  private roomAutoplayQueueId(): number | null {
    if (this.roomSettings?.autoplayMode && this.roomSettings.autoplayMode !== "saved") return null;
    return this.config?.savedQueuesEnabled ? this.roomSettings?.autoplayQueueId ?? null : null;
  }

  private effectiveAutoplayMode(): AutoplayMode {
    const mode = this.roomSettings?.autoplayMode;
    if (mode === "related") return "related";
    if (mode === "saved") return this.roomAutoplayQueueId() !== null ? "saved" : "off";
    if (mode === "off") return "off";
    return this.roomAutoplayQueueId() !== null ? "saved" : "off";
  }

  private recordAutoplaySeen(song: Song | QueuedSong | null | undefined): void {
    if (!song?.id) return;
    this.autoplaySeenIds ??= new Set();
    this.autoplaySeenFingerprints ??= new Set();

    const key = relatedTrackKey(song);
    if (this.autoplaySeenIds.has(key)) this.autoplaySeenIds.delete(key);
    this.autoplaySeenIds.add(key);
    while (this.autoplaySeenIds.size > AUTOPLAY_SEEN_LIMIT) {
      const oldest = this.autoplaySeenIds.values().next().value;
      if (oldest === undefined) break;
      this.autoplaySeenIds.delete(oldest);
    }

    const fp = normalizeTrackFingerprint(song.artist ?? "", song.name ?? "");
    if (fp) {
      if (this.autoplaySeenFingerprints.has(fp)) this.autoplaySeenFingerprints.delete(fp);
      this.autoplaySeenFingerprints.add(fp);
      while (this.autoplaySeenFingerprints.size > AUTOPLAY_SEEN_LIMIT) {
        const oldest = this.autoplaySeenFingerprints.values().next().value;
        if (oldest === undefined) break;
        this.autoplaySeenFingerprints.delete(oldest);
      }
    }
  }

  private buildAutoplayExclusionSets(seed?: Song): { ids: Set<string>; fingerprints: Set<string> } {
    const ids = new Set<string>(this.autoplaySeenIds ?? []);
    const fingerprints = new Set<string>(this.autoplaySeenFingerprints ?? []);
    for (const queued of this.queue?.list?.() ?? []) {
      if (queued?.id) ids.add(relatedTrackKey(queued));
      const fp = normalizeTrackFingerprint(queued?.artist ?? "", queued?.name ?? "");
      if (fp) fingerprints.add(fp);
    }
    if (seed?.id) {
      ids.add(relatedTrackKey(seed));
      const seedFp = normalizeTrackFingerprint(seed.artist ?? "", seed.name ?? "");
      if (seedFp) fingerprints.add(seedFp);
      if (this.currentStream?.song === seed && this.currentStream.resolvedSource) {
        ids.add(relatedTrackKey(this.currentStream.resolvedSource));
      }
    }
    return { ids, fingerprints };
  }

  private pickRelatedAutoplayCandidates(seed: Song): Array<{ provider: MusicProvider; effectiveSeed: Song }> {
    const resolved =
      this.currentStream?.song === seed && this.currentStream.resolvedSource
        ? this.currentStream.resolvedSource
        : undefined;
    const preferredPlatform =
      resolved?.platform === "youtube" || resolved?.platform === "soundcloud"
        ? resolved.platform
        : seed.platform === "youtube" || seed.platform === "soundcloud"
          ? seed.platform
          : undefined;

    const getRelatedProvider = (platform: "youtube" | "soundcloud"): MusicProvider | undefined => {
      if (!isProviderEnabled(this.config, platform)) return undefined;
      const provider = platform === "youtube" ? this.youtubeProvider : this.soundcloudProvider;
      return provider && typeof provider.getRelatedSongs === "function" ? provider : undefined;
    };

    const order: Array<"youtube" | "soundcloud"> =
      preferredPlatform === "soundcloud"
        ? ["soundcloud", "youtube"]
        : ["youtube", "soundcloud"];

    const picks: Array<{ provider: MusicProvider; effectiveSeed: Song }> = [];
    for (const platform of order) {
      const provider = getRelatedProvider(platform);
      if (!provider) continue;
      const effectiveSeed: Song =
        resolved && resolved.platform === platform
          ? { ...seed, platform, id: resolved.id }
          : seed.platform === platform
            ? seed
            : seed;
      picks.push({ provider, effectiveSeed });
    }
    return picks;
  }

  private async hasHumanVoiceListeners(): Promise<boolean> {
    if (typeof this.tsClient?.getClientsInChannel !== "function") return true;
    try {
      const clients = await this.tsClient.getClientsInChannel();
      const selfId = this.tsClient.getClientId();
      if (!clients.some((client) => Number(client.id) === selfId)) return false;
      return clients.some(
        (client) =>
          client.type === ClientType.Voice &&
          Number(client.id) !== selfId &&
          !this.managedVoiceClients?.hasClientUid?.(client.uid) &&
          !this.managedVoiceClients?.has?.(this.voiceServerScope, Number(client.id)),
      );
    } catch {
      return false;
    }
  }

  private getCachedRelated(cacheKey: string): Song[] | null {
    this.relatedAutoplayCache ??= new Map();
    const entry = this.relatedAutoplayCache.get(cacheKey);
    if (!entry) return null;
    if (Date.now() - entry.fetchedAt > RELATED_AUTOPLAY_CACHE_TTL_MS) {
      this.relatedAutoplayCache.delete(cacheKey);
      return null;
    }
    return entry.songs;
  }

  private setCachedRelated(cacheKey: string, songs: Song[]): void {
    this.relatedAutoplayCache ??= new Map();
    if (this.relatedAutoplayCache.has(cacheKey)) {
      this.relatedAutoplayCache.delete(cacheKey);
    }
    this.relatedAutoplayCache.set(cacheKey, { fetchedAt: Date.now(), songs });
    while (this.relatedAutoplayCache.size > RELATED_AUTOPLAY_CACHE_MAX) {
      const oldest = this.relatedAutoplayCache.keys().next().value;
      if (oldest === undefined) break;
      this.relatedAutoplayCache.delete(oldest);
    }
  }

  private async fetchRelatedCandidates(seed: Song, needed: number): Promise<Song[]> {
    const picks = this.pickRelatedAutoplayCandidates(seed);
    if (picks.length === 0 || needed <= 0) return [];

    const { ids, fingerprints } = this.buildAutoplayExclusionSets(seed);
    const collected: Song[] = [];

    for (const { provider, effectiveSeed } of picks) {
      const remaining = needed - collected.length;
      if (remaining <= 0) break;

      const cacheKey = `${provider.platform}:${effectiveSeed.platform}:${effectiveSeed.id}`;
      let rawSongs = this.getCachedRelated(cacheKey);
      if (!rawSongs) {
        try {
          rawSongs = await provider.getRelatedSongs!(effectiveSeed, {
            limit: 12,
            excludeIds: new Set([relatedTrackKey(effectiveSeed)]),
          });
          if (rawSongs.length > 0) this.setCachedRelated(cacheKey, rawSongs);
        } catch (err) {
          this.logger.debug(
            { err, platform: provider.platform, songId: effectiveSeed.id },
            "Related autoplay lookup failed",
          );
          rawSongs = [];
        }
      }

      const filtered = filterRelatedCandidates(rawSongs, {
        seed: effectiveSeed,
        seenIds: ids,
        seenFingerprints: fingerprints,
        limit: remaining,
      });
      for (const song of filtered) {
        ids.add(relatedTrackKey(song));
        const fp = normalizeTrackFingerprint(song.artist, song.name);
        if (fp) fingerprints.add(fp);
        collected.push(song);
      }
    }

    return collected;
  }

  private scheduleRelatedAutoplayRefill(): void {
    if (!this.connected || this.autoPaused || this.relatedAutoplayInFlight) return;
    if (this.effectiveAutoplayMode() !== "related") return;
    if (
      typeof this.queue?.getMode !== "function" ||
      typeof this.queue?.pendingCount !== "function" ||
      typeof this.queue?.addAutoplay !== "function"
    ) {
      return;
    }
    if (!this.youtubeProvider && !this.soundcloudProvider) return;
    const mode = this.queue.getMode();
    if (mode === PlayMode.Loop || mode === PlayMode.RandomLoop) return;
    const seed = this.queue.current();
    if (!seed) return;
    if (this.queue.pendingCount() >= AUTOPLAY_LOOKAHEAD_COUNT) return;

    const token = Symbol("relatedAutoplay");
    this.relatedAutoplayToken = token;
    const generation = this.lifecycleGeneration;
    const isStillValid = () =>
      this.relatedAutoplayToken === token &&
      !this.relatedAutoplayInFlight &&
      this.connected &&
      this.lifecycleGeneration === generation &&
      !this.autoPaused &&
      this.effectiveAutoplayMode() === "related" &&
      this.queue.getMode() !== PlayMode.Loop &&
      this.queue.getMode() !== PlayMode.RandomLoop &&
      this.queue.current() === seed;

    void (async () => {
      try {
        const hasListeners = await this.hasHumanVoiceListeners();
        if (!hasListeners || !isStillValid()) return;
        const needed = AUTOPLAY_LOOKAHEAD_COUNT - this.queue.pendingCount();
        if (needed <= 0) return;

        const candidates = await this.fetchRelatedCandidates(seed, needed);
        if (!isStillValid() || candidates.length === 0) return;
        const stillNeeded = AUTOPLAY_LOOKAHEAD_COUNT - this.queue.pendingCount();
        if (stillNeeded <= 0) return;

        const { ids, fingerprints } = this.buildAutoplayExclusionSets(seed);
        const fresh = filterRelatedCandidates(candidates, {
          seed,
          seenIds: ids,
          seenFingerprints: fingerprints,
          limit: stillNeeded,
        });
        if (fresh.length === 0) return;

        for (const candidate of fresh) {
          this.queue.addAutoplay(this.withRequester(candidate, "Autoplay"));
        }
        this.emit("stateChange");
      } catch (err) {
        this.logger.debug({ err }, "Related autoplay lookahead refill failed");
      } finally {
        if (this.relatedAutoplayToken === token) {
          this.relatedAutoplayToken = undefined;
        }
      }
    })();
  }

  private async startRelatedAutoplay(
    maxRetries: number,
    onFailure?: (failure: PlayFailure) => void,
  ): Promise<"started" | "unavailable" | "cancelled"> {
    this.relatedAutoplayToken = undefined;
    if (this.autoPaused) return "unavailable";
    const mode = this.queue.getMode();
    if (mode === PlayMode.Loop || mode === PlayMode.RandomLoop) return "unavailable";
    const seed = this.queue.current();
    if (!seed) return "unavailable";

    this.relatedAutoplayInFlight = true;
    try {
      const generation = this.lifecycleGeneration;
      const mutation = this.queue.getMutation();
      const isCurrent = () =>
        this.connected &&
        this.lifecycleGeneration === generation &&
        !this.autoPaused &&
        this.effectiveAutoplayMode() === "related" &&
        this.queue.getMutation() === mutation;

      if (!(await this.hasHumanVoiceListeners())) {
        return this.connected && this.lifecycleGeneration === generation ? "unavailable" : "cancelled";
      }
      if (!isCurrent()) return "cancelled";

      const candidates = await this.fetchRelatedCandidates(seed, AUTOPLAY_LOOKAHEAD_COUNT);
      if (!isCurrent()) return "cancelled";
      if (candidates.length === 0) return "unavailable";

      const addedCount = candidates.length;
      for (const candidate of candidates) {
        this.queue.addAutoplay(this.withRequester(candidate, "Autoplay"));
      }

      const attempts = Math.min(Math.max(1, maxRetries), addedCount);
      for (let i = 0; i < attempts && this.connected && this.lifecycleGeneration === generation; i++) {
        const next = this.queue.next();
        if (!next) break;
        const playback = this.resolveAndPlay(next, onFailure);
        const request = this.playbackRequest;
        if (await playback) return "started";
        if (!this.connected || this.lifecycleGeneration !== generation || this.playbackRequest !== request) {
          return "cancelled";
        }
      }
      return "unavailable";
    } finally {
      this.relatedAutoplayInFlight = false;
    }
  }

  private async startRoomAutoplay(): Promise<"started" | "unavailable" | "cancelled"> {
    const queueId = this.roomAutoplayQueueId();
    if (queueId === null || this.autoPaused) return "unavailable";
    const request: { listeners?: Set<number> } = {};
    this.autoplayRequest = request;
    const mutation = this.queue.getMutation();
    const generation = this.lifecycleGeneration;
    const channelId = this.tsClient.getChannelId();
    const isCurrent = () => this.autoplayRequest === request &&
      this.connected && this.lifecycleGeneration === generation &&
      this.tsClient.getChannelId() === channelId && this.roomAutoplayQueueId() === queueId &&
      this.queue.getMutation() === mutation && this.player.getState() === "idle";
    try {
      const clients = await this.tsClient.getClientsInChannel();
      if (!isCurrent()) return "cancelled";
      const selfId = this.tsClient.getClientId();
      // Without the bot itself the response does not describe its channel.
      if (!clients.some(client => Number(client.id) === selfId)) return "unavailable";
      request.listeners = new Set(clients
        .filter(client => client.type === ClientType.Voice && Number(client.id) !== selfId &&
          !this.managedVoiceClients.hasClientUid(client.uid) &&
          !this.managedVoiceClients.has(this.voiceServerScope, Number(client.id)))
        .map(client => Number(client.id)));
      if (request.listeners.size === 0) return "unavailable";
      const saved = this.database.getSavedQueue(queueId);
      if (!saved || saved.ownerId !== SHARED_QUEUE_OWNER || saved.songs.length === 0) return "unavailable";
      const cursor = this.autoplayCursor;
      const start = cursor?.queueId === queueId && cursor.updatedAt === saved.updatedAt ? cursor.index : 0;
      const blocked = new Set<string>();
      let attempts = 0;
      for (let offset = 0; offset < saved.songs.length && attempts < 4; offset++) {
        const index = (start + offset) % saved.songs.length;
        const candidate = saved.songs[index];
        if (!candidate?.id || candidate.platform === "local" || blocked.has(candidate.platform) ||
            !isProviderEnabled(this.config, candidate.platform)) continue;
        attempts++;
        const song = this.withRequester(candidate, "Autoplay");
        const canStart = () => isCurrent() && isProviderEnabled(this.config, song.platform);
        const started = await this.resolveAndPlay(song, failure => {
          if (blocksProviderForAdvance(failure.code)) blocked.add(failure.platform);
        }, () => {
          this.queue.playAutoplay(song);
          this.autoplayCursor = { queueId, updatedAt: saved.updatedAt, index: index + 1 };
        }, canStart);
        if (started) return "started";
        if (!isCurrent()) return "cancelled";
      }
      return "unavailable";
    } catch {
      return isCurrent() ? "unavailable" : "cancelled";
    } finally {
      if (this.autoplayRequest === request) this.autoplayRequest = undefined;
    }
  }

  private extractId(input: string): string {
    const trimmed = input.trim();
    if (!/^https?:\/\//i.test(trimmed)) return input;
    const match = trimmed.match(/[?&]id=(\d+)/);
    if (match) return match[1];
    const pathMatch = trimmed.match(/\/(\d+)/);
    if (pathMatch) return pathMatch[1];
    return input;
  }

  /** Direct collection ids: numeric or Jellyfin GUID ItemIds
   *  (32 hex chars, optionally dashed) — never treat those as name searches. */
  private looksLikeCollectionId(raw: string): boolean {
    const t = raw.trim();
    return (
      /^\d+$/.test(t) ||
      /^[0-9a-fA-F]{32}$/.test(t) ||
      /^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$/.test(t)
    );
  }

  /** Serialize queue-mutation + play sequences so concurrent requests can't
   *  interleave (audible track must match queue.currentIndex). */
  runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.playGate.then(fn, fn);
    this.playGate = next.catch(() => {});
    return next;
  }

  getStatus(): BotStatus {
    const playerState = this.player.getState();
    const isStoppingFade = typeof this.player.isStopping === "function" && this.player.isStopping();
    const recovery = this.streamRecovery;
    const recoveryPaused = playerState === "idle" && recovery?.pauseRequested &&
      recovery.song === this.queue.current() && recovery.generation === this.lifecycleGeneration &&
      recovery.session === this.player.getPlaybackSessionId();
    const currentSong = this.queue.current();
    const rawCid = this.connected && typeof this.tsClient?.getChannelId === "function" ? this.tsClient.getChannelId() : 0n;
    const channelId = rawCid > 0n ? rawCid.toString() : undefined;
    const channelName = this.connected && typeof this.tsClient?.getChannelName === "function" ? this.tsClient.getChannelName() : undefined;
    const resolvedPlatform =
      currentSong && this.currentStream?.song === currentSong
        ? this.currentStream.resolvedSource?.platform
        : undefined;
    return {
      id: this.id,
      name: this.name,
      connected: this.connected,
      playing: playerState === "playing",
      paused: (playerState === "paused" && !isStoppingFade) || !!recoveryPaused,
      currentSong,
      currentIndex: this.queue.getCurrentIndex(),
      queueSize: this.queue.size(),
      volume: this.player.getVolume(),
      playMode: this.queue.getMode(),
      elapsed: this.player.getElapsed(),
      effectiveDuration: this.effectiveDuration,
      ...(channelId ? { channelId } : {}),
      ...(channelName ? { channelName } : {}),
      ...(this.roomSettings
        ? {
            fairQueue: this.roomSettings.fairQueue,
            loudnessNormalization: this.roomSettings.loudnessNormalization,
            autoplayEnabled:
              (typeof this.effectiveAutoplayMode === "function"
                ? this.effectiveAutoplayMode()
                : (this.roomAutoplayQueueId() !== null ? "saved" : "off")) !== "off",
            autoplayMode:
              typeof this.effectiveAutoplayMode === "function"
                ? this.effectiveAutoplayMode()
                : (this.roomAutoplayQueueId() !== null ? "saved" : "off"),
          }
        : {}),
      ...(resolvedPlatform ? { resolvedPlatform } : {}),
    };
  }

  async listChannels(): Promise<Array<{ id: string; name: string; parentId: string; hasPassword: boolean }>> {
    if (!this.connected || typeof this.tsClient?.listChannels !== "function") return [];
    return this.tsClient.listChannels();
  }

  async joinChannel(channelName: string, password?: string): Promise<void> {
    await this.tsClient.joinChannel(channelName, password);
    this.emit("stateChange");
  }

  getQueue(): QueuedSong[] {
    return this.queue.list();
  }

  getPlayer(): AudioPlayer {
    return this.player;
  }

  /** Seek current playback position (seconds). */
  async seek(seconds: number): Promise<void> {
    if (this.proxyRuntime) {
      const override = this.proxyRuntime.isEnabled()
        ? await this.proxyRuntime.getFfmpegHttpProxyUrl()
        : null;
      this.player.seek(seconds, override);
      return;
    }
    this.player.seek(seconds);
  }

  getQueueManager(): PlayQueue {
    return this.queue;
  }

  isConnected(): boolean {
    return this.connected;
  }

  getProfileManager(): BotProfileManager {
    return this.profileManager;
  }

  getIdentityExport(): string | undefined {
    return this.tsClient.getIdentityExport();
  }
}
