import { defineStore } from 'pinia';
import axios from 'axios';
import { resolveScopedBot } from './scope.js';
import { useSession } from '../composables/useSession.js';
import { DEFAULT_ACCENT, normalizeAccent, readGuestAccent, saveGuestAccent } from '../styles/accent.js';
import { applyDocumentTheme, observeSystemTheme, readThemePreference, resolveTheme, type ThemePreference } from '../styles/theme.js';

export type Platform = 'youtube' | 'soundcloud' | 'stream' | 'local' | 'jellyfin' | 'subsonic';
export type Source = Platform;
export type AutoplayMode = 'off' | 'related' | 'saved';

export interface Song {
  id: string;
  name: string;
  artist: string;
  album: string;
  duration: number;
  coverUrl: string;
  platform: Platform;
  requestedBy?: string;
  isAutoplay?: boolean;
  playedAt?: string;
}

export interface ProviderStatusInfo {
  platform: Platform;
  enabled: boolean;
  available: boolean;
  statusMessage: string;
}

export interface AlbumItem {
  id: string;
  name: string;
  artist: string;
  coverUrl: string;
  songCount: number;
  platform: string;
}

export interface BotStatus {
  id: string;
  name: string;
  connected: boolean;
  playing: boolean;
  paused: boolean;
  currentSong: Song | null;
  currentIndex?: number;
  queueSize: number;
  volume: number;
  playMode: string;
  elapsed?: number;
  effectiveDuration?: number;
  channelId?: string;
  channelName?: string;
  fairQueue?: boolean;
  loudnessNormalization?: boolean;
  autoplayEnabled?: boolean;
  autoplayMode?: AutoplayMode;
  resolvedPlatform?: string;
}

export interface TsChannel {
  id: string;
  name: string;
  parentId: string;
  hasPassword: boolean;
}

export interface FavoriteTrack {
  id: number;
  userId: string;
  platform: Platform;
  songId: string;
  name: string;
  artist: string;
  album: string;
  duration: number;
  coverUrl: string;
  createdAt: string;
}

export interface PlaylistItem {
  id: string;
  name: string;
  coverUrl: string;
  songCount: number;
  platform: string;
}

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

export interface TimingState {
  serverElapsed: number;
  serverSyncTime: number;
  wasPlaying: boolean;
  lastPolledElapsed?: number;
}

const HOME_CACHE_TTL = 5 * 60 * 1000;

function defaultTiming(): TimingState {
  return { serverElapsed: 0, serverSyncTime: 0, wasPlaying: false };
}

/**
 * Interpolate the live elapsed seconds from the last server anchor.
 * Kept out of Pinia getters so per-frame animation loops always get a fresh clock.
 */
export function interpolateElapsed(
  timing: TimingState,
  isPaused: boolean,
  maxDuration: number,
): number {
  if (!timing.wasPlaying || timing.serverSyncTime === 0 || isPaused) {
    return Math.min(timing.serverElapsed, maxDuration);
  }
  return Math.min(
    timing.serverElapsed + (Date.now() - timing.serverSyncTime) / 1000,
    maxDuration,
  );
}

export const usePlayerStore = defineStore('player', {
  state: () => ({
    bots: [] as BotStatus[],
    activeBotId: null as string | null,
    scopedBotId: null as string | null,
    queues: {} as Record<string, Song[]>,
    timings: {} as Record<string, TimingState>,
    themePreference: readThemePreference(),
    theme: resolveTheme(readThemePreference()),
    accentColor: DEFAULT_ACCENT,

    enabledProviders: [] as string[],
    providerStatuses: [] as ProviderStatusInfo[],
    defaultSource: 'youtube' as string,
    savedQueuesEnabled: false,

    // Optional self-hosted media server caches
    userPlaylists: { jellyfin: [] as PlaylistItem[], subsonic: [] as PlaylistItem[] } as Record<string, PlaylistItem[]>,
    jellyfinLatestAlbums: [] as AlbumItem[],
    jellyfinMostPlayed: [] as Song[],
    jellyfinFavorites: [] as Song[],
    jellyfinGenres: [] as { id: string; name: string }[],
    subsonicLatestAlbums: [] as AlbumItem[],
    authStatus: { jellyfin: false, subsonic: false } as Record<string, boolean>,
    lastFetchTime: 0,

    favoritedPlaylists: [] as FavoritePlaylist[],
    favoriteTracks: [] as FavoriteTrack[],
    recentHistory: [] as Song[],
    savedQueuesCount: 0,
    queueOpen: true,
    railTab: 'queue' as 'queue' | 'lyrics',
    mobileSheetOpen: false,
    pendingResolvedUrl: null as {
      url: string;
      songs: Song[];
      sourceKind?: string;
      collectionName?: string;
    } | null,
    notification: null as { id: number; message: string; type: 'error' | 'info' } | null,
  }),

  getters: {
    canUsePlayback(): (capability: 'player.control' | 'player.queue') => boolean {
      return (capability) => useSession().canUsePlayback(capability, this.activeBotId);
    },
    activeBot(): BotStatus | null {
      return this.bots.find((b) => b.id === this.activeBotId) ?? this.bots[0] ?? null;
    },
    isScoped(): boolean {
      return this.scopedBotId !== null;
    },
    currentSong(): Song | null {
      return this.activeBot?.currentSong ?? null;
    },
    isPlaying(): boolean {
      return this.activeBot?.playing ?? false;
    },
    isPaused(): boolean {
      return this.activeBot?.paused ?? false;
    },
    queue(): Song[] {
      const botId = this.activeBotId ?? this.bots[0]?.id;
      if (!botId) return [];
      return this.queues[botId] ?? [];
    },
    elapsed(): number {
      const botId = this.activeBotId ?? this.bots[0]?.id;
      if (!botId || !this.activeBot?.currentSong) return 0;
      const timing = this.timings[botId] ?? defaultTiming();
      const maxDuration = this.activeBot.currentSong.duration || Infinity;
      return interpolateElapsed(timing, this.isPaused, maxDuration);
    },
    availableSources(): Source[] {
      const s: Source[] = [];
      if (this.enabledProviders.includes('jellyfin') && this.authStatus.jellyfin) s.push('jellyfin');
      if (this.enabledProviders.includes('subsonic') && this.authStatus.subsonic) s.push('subsonic');
      return s;
    },
    sourceEnabled(): (platform: string) => boolean {
      return (platform: string) => this.enabledProviders.includes(platform);
    },
  },

  actions: {
    liveElapsed(): number {
      const botId = this.activeBotId ?? this.bots[0]?.id;
      if (!botId || !this.activeBot?.currentSong) return 0;
      const timing = this.timings[botId] ?? defaultTiming();
      const maxDuration = this.activeBot.currentSong.duration || Infinity;
      return interpolateElapsed(timing, this.isPaused, maxDuration);
    },

    _getTiming(botId: string): TimingState {
      if (!this.timings[botId]) {
        this.timings[botId] = defaultTiming();
      }
      return this.timings[botId];
    },

    _setTiming(botId: string, partial: Partial<TimingState>) {
      const current = this._getTiming(botId);
      this.timings[botId] = { ...current, ...partial };
    },

    getQueueForBot(botId: string): Song[] {
      return this.queues[botId] ?? [];
    },

    setActiveBotId(id: string) {
      if (this.scopedBotId !== null && id !== this.scopedBotId) return;
      this.activeBotId = id;
      if (!this.queues[id]) {
        this.fetchQueue();
      }
    },

    setScope(id: string) {
      this.scopedBotId = id;
      this.activeBotId = id;
      if (!this.queues[id]) {
        this.fetchQueue();
      }
    },

    clearScope() {
      this.scopedBotId = null;
    },

    resetSessionState() {
      this.bots = [];
      this.activeBotId = null;
      this.scopedBotId = null;
      this.queues = {};
      this.timings = {};
      this.enabledProviders = [];
      this.providerStatuses = [];
      this.userPlaylists = { jellyfin: [], subsonic: [] };
      this.jellyfinLatestAlbums = [];
      this.jellyfinMostPlayed = [];
      this.jellyfinFavorites = [];
      this.jellyfinGenres = [];
      this.subsonicLatestAlbums = [];
      this.authStatus = { jellyfin: false, subsonic: false };
      this.favoritedPlaylists = [];
      this.favoriteTracks = [];
      this.recentHistory = [];
      this.savedQueuesCount = 0;
      this.mobileSheetOpen = false;
      this.pendingResolvedUrl = null;
      this.savedQueuesEnabled = false;
      this.lastFetchTime = 0;
    },

    applyScopeFromQuery(requestedId: string | null) {
      const r = resolveScopedBot(requestedId, this.bots.map((b) => b.id));
      if (r) {
        this.setScope(r);
      } else if (requestedId) {
        this.clearScope();
      }
    },

    updateBotStatus(botId: string, status: BotStatus) {
      const prev = this.bots.find((b) => b.id === botId);
      const prevSongId = prev?.currentSong?.id;

      const index = this.bots.findIndex((b) => b.id === botId);
      if (index >= 0) {
        this.bots[index] = status;
      } else {
        this.bots.push(status);
      }

      if (status.elapsed !== undefined) {
        this._setTiming(botId, {
          serverElapsed: status.elapsed,
          serverSyncTime: Date.now(),
          wasPlaying: status.playing && !status.paused,
          lastPolledElapsed: undefined,
        });
      }

      if (status.currentSong?.id !== prevSongId) {
        this._setTiming(botId, {
          serverElapsed: status.elapsed ?? 0,
          serverSyncTime: Date.now(),
          wasPlaying: status.playing && !status.paused,
          lastPolledElapsed: undefined,
        });
      }
    },

    removeBotStatus(botId: string) {
      this.bots = this.bots.filter((b) => b.id !== botId);
      delete this.queues[botId];
      delete this.timings[botId];
      if (this.scopedBotId === botId) {
        this.clearScope();
      }
    },

    setQueue(botId: string, queue: Song[]) {
      this.queues[botId] = queue;
    },

    setThemePreference(preference: ThemePreference) {
      this.themePreference = preference;
      try { localStorage.setItem('theme', preference); } catch { /* ignore */ }
      this.theme = resolveTheme(preference);
      applyDocumentTheme(this.theme);
    },

    loadTheme() {
      this.themePreference = readThemePreference();
      this.theme = resolveTheme(this.themePreference);
      applyDocumentTheme(this.theme);
      return observeSystemTheme((dark) => {
        if (this.themePreference !== 'system') return;
        this.theme = resolveTheme('system', dark);
        applyDocumentTheme(this.theme);
      });
    },

    setAccentColor(value: string) {
      const color = normalizeAccent(value);
      if (!color) return;
      this.accentColor = color;
    },

    saveGuestAccentColor() {
      saveGuestAccent(this.accentColor);
    },

    loadAccentColor(value?: string | null) {
      const session = useSession();
      this.accentColor = !session.currentUser.value || session.isGuest.value
        ? readGuestAccent()
        : normalizeAccent(value ?? '') ?? DEFAULT_ACCENT;
    },

    async startBotInstance(id: string) {
      await axios.post(`/api/bot/${id}/start`);
    },

    async stopBotInstance(id: string) {
      await axios.post(`/api/bot/${id}/stop`);
    },

    async fetchBots() {
      const res = await axios.get('/api/bot');
      this.bots = res.data.bots;
      if (!this.activeBotId && this.bots.length > 0) {
        this.activeBotId = this.bots[0].id;
      }
      for (const bot of this.bots) {
        if (bot.elapsed !== undefined) {
          this._setTiming(bot.id, {
            serverElapsed: bot.elapsed,
            serverSyncTime: Date.now(),
            wasPlaying: bot.playing && !bot.paused,
            lastPolledElapsed: undefined,
          });
        }
      }
    },

    async syncElapsed(botId?: string) {
      botId ??= this.activeBotId ?? undefined;
      if (!botId || !this.bots.some(bot => bot.id === botId && bot.playing && !bot.paused)) return;
      const timing = this.timings[botId];
      try {
        const res = await axios.get(`/api/player/${botId}/elapsed`);
        if (this.timings[botId] !== timing) return;
        const elapsed = res.data.elapsed;
        if (!Number.isFinite(elapsed)) return;
        this._setTiming(botId, {
          serverElapsed: elapsed,
          serverSyncTime: Date.now(),
          wasPlaying: timing?.lastPolledElapsed !== elapsed,
          lastPolledElapsed: elapsed,
        });
      } catch {
        // ignore
      }
    },

    async fetchQueue() {
      if (this.activeBotId) await this.fetchQueueForBot(this.activeBotId);
    },

    async fetchQueueForBot(botId: string) {
      try {
        const res = await axios.get(`/api/player/${botId}/queue`);
        this.queues[botId] = res.data.queue ?? [];
        if (res.data?.status && typeof res.data.status.id === 'string') {
          this.updateBotStatus(botId, res.data.status);
        }
      } catch {
        // ignore
      }
    },

    _syncAfterAction() {
      if (!this.activeBotId) return;
      this._setTiming(this.activeBotId, {
        serverSyncTime: Date.now(),
        wasPlaying: true,
      });
      setTimeout(() => this.syncElapsed(), 500);
    },

    async playAtIndex(index: number) {
      const botId = this.activeBotId;
      if (!botId) return;
      try {
        const res = await axios.post(`/api/player/${botId}/play-at`, { index });
        if (res.data?.ok === false && res.data?.message) this.notify(res.data.message, 'error');
        if (res.data?.ok === true) void this.syncElapsed(botId);
      } catch (e: any) {
        const msg = e?.response?.data?.error || e?.response?.data?.message || 'Failed to play track from queue';
        this.notify(msg, 'error');
      }
    },

    async play(query: string, platform: Platform = 'youtube') {
      if (!this.activeBotId) return;
      await axios.post(`/api/player/${this.activeBotId}/play`, { query, platform });
      this._setTiming(this.activeBotId, { serverElapsed: 0 });
      this._syncAfterAction();
    },

    async playUrl(url: string, enqueue = false): Promise<{ ok: boolean; message?: string }> {
      const botId = this.activeBotId;
      if (!botId) return { ok: false, message: 'No active bot selected' };
      try {
        const res = await axios.post(`/api/player/${botId}/play-url`, { url, enqueue });
        const ok = res.data?.ok !== false;
        if (res.data?.message) {
          this.notify(res.data.message, ok ? 'info' : 'error');
        }
        if (ok) {
          void this.syncElapsed(botId);
          void this.fetchQueueForBot(botId);
        }
        return { ok, message: res.data?.message };
      } catch (e: any) {
        const msg = e?.response?.data?.error || e?.response?.data?.message || 'Failed to play URL';
        this.notify(msg, 'error');
        return { ok: false, message: msg };
      }
    },

    toggleQueueRail() {
      const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 1180;
      if (isNarrow) {
        this.mobileSheetOpen = !this.mobileSheetOpen;
        if (this.mobileSheetOpen) void this.fetchQueue();
      } else {
        this.queueOpen = !this.queueOpen;
        if (this.queueOpen) void this.fetchQueue();
      }
    },

    openRailTab(tab: 'queue' | 'lyrics') {
      const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 1180;
      if (isNarrow) {
        if (this.mobileSheetOpen && this.railTab === tab) {
          this.mobileSheetOpen = false;
        } else {
          this.railTab = tab;
          this.mobileSheetOpen = true;
          if (tab === 'queue') void this.fetchQueue();
        }
      } else {
        if (this.queueOpen && this.railTab === tab) {
          this.queueOpen = false;
        } else {
          this.railTab = tab;
          this.queueOpen = true;
          if (tab === 'queue') void this.fetchQueue();
        }
      }
    },

    closeRail() {
      const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 1180;
      if (isNarrow) {
        this.mobileSheetOpen = false;
      } else {
        this.queueOpen = false;
      }
    },

    async reorderQueue(fromIndex: number, toIndex: number): Promise<boolean> {
      const botId = this.activeBotId;
      if (!botId) return false;
      if (fromIndex === toIndex) return true;
      const list = this.queues[botId];
      if (!list || fromIndex < 0 || toIndex < 0 || fromIndex >= list.length || toIndex >= list.length) {
        return false;
      }
      const snapshot = [...list];
      const next = [...list];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      this.queues[botId] = next;
      try {
        const res = await axios.post(`/api/player/${encodeURIComponent(botId)}/queue/reorder`, {
          fromIndex,
          toIndex,
        });
        if (Array.isArray(res.data?.queue)) {
          this.queues[botId] = res.data.queue;
        }
        if (typeof res.data?.currentIndex === 'number') {
          const bot = this.bots.find((b) => b.id === botId);
          if (bot) bot.currentIndex = res.data.currentIndex;
        }
        return true;
      } catch (e: any) {
        this.queues[botId] = snapshot;
        this.notify(e?.response?.data?.error || 'Failed to reorder queue', 'error');
        return false;
      }
    },

    async removeFromQueue(index: number) {
      const botId = this.activeBotId;
      if (!botId) return;
      try {
        await axios.delete(`/api/player/${encodeURIComponent(botId)}/queue/${index + 1}`);
        await this.fetchQueueForBot(botId);
      } catch (e: any) {
        this.notify(e?.response?.data?.error || 'Failed to remove track from queue', 'error');
      }
    },

    async clearQueue() {
      const botId = this.activeBotId;
      if (!botId) return;
      try {
        await axios.post(`/api/player/${encodeURIComponent(botId)}/clear`);
        await this.fetchQueueForBot(botId);
      } catch (e: any) {
        this.notify(e?.response?.data?.error || 'Failed to clear queue', 'error');
      }
    },

    async fetchBotChannels(botId: string): Promise<{
      connected: boolean;
      currentChannelId: string | null;
      currentChannelName: string | null;
      channels: TsChannel[];
    }> {
      const res = await axios.get(`/api/bot/${encodeURIComponent(botId)}/channels`);
      return {
        connected: Boolean(res.data?.connected),
        currentChannelId: res.data?.currentChannelId ?? null,
        currentChannelName: res.data?.currentChannelName ?? null,
        channels: Array.isArray(res.data?.channels) ? res.data.channels : [],
      };
    },

    async moveBotChannel(
      botId: string,
      payload: { channelId?: string; channelName?: string; password?: string },
    ): Promise<{ ok: boolean; channelName?: string | null; error?: string }> {
      try {
        const res = await axios.post(`/api/bot/${encodeURIComponent(botId)}/channel`, payload);
        if (res.data?.status && typeof res.data.status.id === 'string') {
          this.updateBotStatus(botId, res.data.status);
        } else {
          const bot = this.bots.find((b) => b.id === botId);
          if (bot) {
            if (typeof res.data?.channelId === 'string') bot.channelId = res.data.channelId;
            if (typeof res.data?.channelName === 'string') bot.channelName = res.data.channelName;
          }
        }
        return { ok: true, channelName: res.data?.channelName ?? null };
      } catch (e: any) {
        return {
          ok: false,
          error: e?.response?.data?.error || 'Failed to move bot to channel',
        };
      }
    },

    async fetchRecentHistory(botId?: string | null) {
      const target = botId ?? this.activeBotId;
      if (!target) {
        this.recentHistory = [];
        return;
      }
      try {
        const res = await axios.get(`/api/player/${encodeURIComponent(target)}/history`);
        if ((botId ?? this.activeBotId) === target) {
          this.recentHistory = Array.isArray(res.data?.history) ? res.data.history : [];
        }
      } catch {
        // non-critical
      }
    },

    async fetchSavedQueuesCount() {
      if (!this.savedQueuesEnabled || useSession().isGuest.value) {
        this.savedQueuesCount = 0;
        return;
      }
      try {
        const res = await axios.get('/api/saved-queues');
        this.savedQueuesCount = Array.isArray(res.data?.queues) ? res.data.queues.length : 0;
      } catch {
        this.savedQueuesCount = 0;
      }
    },

    notify(message: string, type: 'error' | 'info' = 'info') {
      this.notification = { id: Date.now(), message, type };
    },

    async playSong(song: Song) {
      const botId = this.activeBotId;
      if (!botId) return;
      const endpoint = useSession().isGuest.value ? 'play-now-song' : 'play-song';
      try {
        const res = await axios.post(`/api/player/${botId}/${endpoint}`, { song });
        if (res.data?.ok === false && res.data?.message) {
          this.notify(res.data.message, 'error');
        }
        if (res.data?.ok === true) {
          void this.syncElapsed(botId);
          void this.fetchQueueForBot(botId);
        }
      } catch (e: any) {
        const msg = e?.response?.data?.error || e?.response?.data?.message || 'Failed to play track';
        this.notify(msg, 'error');
      }
    },

    async playNextSong(song: Song) {
      const botId = this.activeBotId;
      if (!botId) return;
      try {
        const res = await axios.post(`/api/player/${botId}/play-next-song`, { song });
        if (res.data?.message) {
          this.notify(res.data.message, res.data.ok === false ? 'error' : 'info');
        }
        void this.fetchQueueForBot(botId);
      } catch (e: any) {
        const msg = e?.response?.data?.error || e?.response?.data?.message || 'Failed to queue track next';
        this.notify(msg, 'error');
      }
    },

    async addToQueue(query: string, platform: Platform = 'youtube') {
      const botId = this.activeBotId;
      if (!botId) return;
      try {
        const res = await axios.post(`/api/player/${botId}/add`, { query, platform });
        if (res.data?.message) this.notify(res.data.message, res.data.ok === false ? 'error' : 'info');
        void this.fetchQueueForBot(botId);
      } catch (e: any) {
        const msg = e?.response?.data?.error || e?.response?.data?.message || 'Failed to add track to queue';
        this.notify(msg, 'error');
      }
    },

    async addToQueueById(songId: string, platform: Platform = 'youtube') {
      const botId = this.activeBotId;
      if (!botId) return;
      try {
        const res = await axios.post(`/api/player/${botId}/add-by-id`, { songId, platform });
        if (res.data?.message) this.notify(res.data.message, res.data.ok === false ? 'error' : 'info');
        void this.fetchQueueForBot(botId);
      } catch (e: any) {
        const msg = e?.response?.data?.error || e?.response?.data?.message || 'Failed to add track to queue';
        this.notify(msg, 'error');
      }
    },

    async addSong(song: Song) {
      if (!this.activeBotId) return;
      try {
        const res = await axios.post(`/api/player/${this.activeBotId}/add-song`, { song });
        if (res.data?.message) {
          this.notify(res.data.message, res.data.ok === false ? 'error' : 'info');
        }
        void this.fetchQueue();
      } catch (e: any) {
        const msg = e?.response?.data?.error || e?.response?.data?.message || 'Failed to add track to queue';
        this.notify(msg, 'error');
      }
    },

    async playPlaylist(playlistId: string, platform: Platform = 'youtube') {
      const botId = this.activeBotId;
      if (!botId) return;
      try {
        const res = await axios.post(`/api/player/${botId}/play-playlist`, { playlistId, platform });
        if (res.data?.message) {
          this.notify(res.data.message, res.data.ok === false ? 'error' : 'info');
        }
        if (res.data?.ok === true) void this.syncElapsed(botId);
      } catch (e: any) {
        this.notify(
          e?.response?.status === 403 ? 'No permission to play an entire playlist' : 'Failed to play playlist',
          'error',
        );
      }
    },

    async playAlbum(albumId: string, platform: Platform = 'youtube') {
      const botId = this.activeBotId;
      if (!botId) return;
      try {
        const res = await axios.post(`/api/player/${botId}/play-album`, { albumId, platform });
        if (res.data?.message) {
          this.notify(res.data.message, res.data.ok === false ? 'error' : 'info');
        }
        if (res.data?.ok === true) void this.syncElapsed(botId);
      } catch (e: any) {
        this.notify(
          e?.response?.status === 403 ? 'No permission to play an entire album' : 'Failed to play album',
          'error',
        );
      }
    },

    async playArtist(artistId: string, platform: Platform = 'youtube') {
      const botId = this.activeBotId;
      if (!botId) return;
      this.notify('Loading artist tracks...', 'info');
      try {
        const res = await axios.post(
          `/api/player/${botId}/play-artist`,
          { artistId, platform },
        );
        if (res.data?.message) {
          this.notify(res.data.message, res.data.ok === false ? 'error' : 'info');
        }
        if (res.data?.ok === true) void this.syncElapsed(botId);
      } catch (e: any) {
        const status = e?.response?.status;
        this.notify(
          status === 403
            ? 'No permission to play artist catalog'
            : status === 501
              ? 'This source does not support artist catalog playback'
              : 'Failed to play artist tracks',
          'error',
        );
      }
    },

    async pause() {
      if (!this.activeBotId) return;
      this._setTiming(this.activeBotId, {
        serverElapsed: this.liveElapsed(),
        wasPlaying: false,
      });
      await axios.post(`/api/player/${this.activeBotId}/pause`);
    },

    async resume() {
      if (!this.activeBotId) return;
      await axios.post(`/api/player/${this.activeBotId}/resume`);
      this._setTiming(this.activeBotId, {
        serverSyncTime: Date.now(),
        wasPlaying: true,
      });
      setTimeout(() => this.syncElapsed(), 300);
    },

    async next() {
      const botId = this.activeBotId;
      if (!botId) return;
      try {
        const res = await axios.post(`/api/player/${botId}/next`);
        if (res.data?.ok === false && res.data?.message) this.notify(res.data.message, 'error');
        if (res.data?.ok === true) void this.syncElapsed(botId);
      } catch (e: any) {
        const msg = e?.response?.data?.error || e?.response?.data?.message || 'Failed to skip track';
        this.notify(msg, 'error');
      }
    },

    async prev() {
      const botId = this.activeBotId;
      if (!botId) return;
      try {
        await axios.post(`/api/player/${botId}/prev`);
        this._setTiming(botId, { serverElapsed: 0 });
        this._syncAfterAction();
      } catch (e: any) {
        const msg = e?.response?.data?.error || e?.response?.data?.message || 'Failed to play previous track';
        this.notify(msg, 'error');
      }
    },

    async stop() {
      if (!this.activeBotId) return;
      await axios.post(`/api/player/${this.activeBotId}/stop`);
      this._setTiming(this.activeBotId, {
        serverElapsed: 0,
        serverSyncTime: 0,
        wasPlaying: false,
      });
    },

    async seek(position: number) {
      if (!this.activeBotId) return;
      const botId = this.activeBotId;
      await axios.post(`/api/player/${botId}/seek`, { position });
      const active = this.isPlaying && !this.isPaused;
      this._setTiming(botId, {
        serverElapsed: position,
        serverSyncTime: Date.now(),
        wasPlaying: active,
        lastPolledElapsed: undefined,
      });
      if (active) setTimeout(() => this.syncElapsed(botId), 500);
    },

    async setVolume(volume: number) {
      if (!this.activeBotId) return;
      await axios.post(`/api/player/${this.activeBotId}/volume`, { volume });
      const bot = this.bots.find((b) => b.id === this.activeBotId);
      if (bot) bot.volume = volume;
    },

    async setMode(mode: string) {
      if (!this.activeBotId) return;
      await axios.post(`/api/player/${this.activeBotId}/mode`, { mode });
      const bot = this.bots.find((b) => b.id === this.activeBotId);
      if (bot) bot.playMode = mode;
    },

    async setAutoplayMode(mode: AutoplayMode, autoplayQueueId?: number | null): Promise<boolean> {
      const botId = this.activeBotId;
      if (!botId) return false;
      try {
        const res = await axios.post(`/api/player/${encodeURIComponent(botId)}/autoplay`, {
          mode,
          ...(autoplayQueueId !== undefined ? { autoplayQueueId } : {}),
        });
        if (res.data?.status && typeof res.data.status.id === 'string') {
          this.updateBotStatus(botId, res.data.status);
        } else {
          const bot = this.bots.find((b) => b.id === botId);
          if (bot) {
            bot.autoplayMode = mode;
            bot.autoplayEnabled = mode !== 'off';
          }
        }
        void this.fetchQueueForBot(botId);
        return true;
      } catch (e: any) {
        this.notify(e?.response?.data?.error || 'Failed to update autoplay mode', 'error');
        return false;
      }
    },

    async fetchFavorites() {
      try {
        const res = await axios.get('/api/favorites');
        this.favoritedPlaylists = res.data.favorites ?? [];
      } catch {
        // not critical
      }
    },

    async addFavorite(playlist: { platform: string; playlistId: string; name: string; coverUrl: string; songCount: number }) {
      try {
        await axios.post('/api/favorites', playlist);
        await this.fetchFavorites();
        this.notify('Added to favorites', 'info');
      } catch (err: any) {
        if (err?.response?.status === 409) {
          await this.fetchFavorites();
          return;
        }
        this.notify('Failed to add favorite', 'error');
      }
    },

    async removeFavorite(id: number) {
      try {
        await axios.delete(`/api/favorites/${id}`);
        await this.fetchFavorites();
        this.notify('Removed from favorites', 'info');
      } catch (err: any) {
        if (err?.response?.status === 404) {
          await this.fetchFavorites();
          return;
        }
        this.notify('Failed to remove favorite', 'error');
      }
    },

    isFavorited(playlistId: string, platform: string): boolean {
      return this.favoritedPlaylists.some((f) => f.playlistId === playlistId && f.platform === platform);
    },

    async fetchFavoriteTracks() {
      if (useSession().isGuest.value) {
        this.favoriteTracks = [];
        return;
      }
      try {
        const res = await axios.get('/api/favorites/tracks');
        this.favoriteTracks = Array.isArray(res.data?.tracks) ? res.data.tracks : [];
      } catch {
        // not critical
      }
    },

    isTrackFavorited(songId: string, platform: string): boolean {
      return this.favoriteTracks.some((t) => t.songId === songId && t.platform === platform);
    },

    async toggleFavoriteTrack(song: Song): Promise<boolean> {
      if (useSession().isGuest.value) {
        this.notify('Sign in to save favorite tracks', 'info');
        return false;
      }
      const existing = this.favoriteTracks.find(
        (t) => t.songId === song.id && t.platform === song.platform,
      );
      if (existing) {
        try {
          await axios.delete(`/api/favorites/tracks/${existing.id}`);
          this.favoriteTracks = this.favoriteTracks.filter((t) => t.id !== existing.id);
          this.notify('Removed from favorites', 'info');
          return false;
        } catch {
          await this.fetchFavoriteTracks();
          this.notify('Failed to update favorite', 'error');
          return true;
        }
      }
      try {
        const res = await axios.post('/api/favorites/tracks', {
          platform: song.platform,
          songId: song.id,
          name: song.name,
          artist: song.artist,
          album: song.album,
          duration: song.duration,
          coverUrl: song.coverUrl,
        });
        if (res.data?.track) {
          this.favoriteTracks = [res.data.track as FavoriteTrack, ...this.favoriteTracks];
        } else {
          await this.fetchFavoriteTracks();
        }
        this.notify('Saved to favorites', 'info');
        return true;
      } catch (err: any) {
        if (err?.response?.status === 409) {
          await this.fetchFavoriteTracks();
          return true;
        }
        this.notify(err?.response?.data?.error || 'Failed to save favorite', 'error');
        return false;
      }
    },

    async fetchBotSettings() {
      try {
        const res = await axios.get('/api/bot/settings');
        this.savedQueuesEnabled = res.data?.savedQueuesEnabled === true;
        if (this.savedQueuesEnabled) void this.fetchSavedQueuesCount();
      } catch {
        // guests receive 403
      }
    },

    setProviders(enabled: string[], preferred?: string | null, statuses?: ProviderStatusInfo[]) {
      this.enabledProviders = enabled;
      if (Array.isArray(statuses)) {
        this.providerStatuses = statuses;
      }
      if (!enabled.includes('jellyfin')) {
        this.authStatus.jellyfin = false;
        this.userPlaylists.jellyfin = [];
        this.jellyfinLatestAlbums = [];
        this.jellyfinMostPlayed = [];
        this.jellyfinFavorites = [];
        this.jellyfinGenres = [];
      }
      if (!enabled.includes('subsonic')) {
        this.authStatus.subsonic = false;
        this.userPlaylists.subsonic = [];
        this.subsonicLatestAlbums = [];
      }
      if (preferred) this.defaultSource = preferred;
      else if (!enabled.includes(this.defaultSource)) this.defaultSource = enabled[0] ?? 'youtube';
    },

    async fetchProviders() {
      const previous = this.enabledProviders;
      try {
        const res = await axios.get('/api/music/providers');
        if (previous === this.enabledProviders) {
          this.setProviders(
            res.data.enabled ?? [],
            res.data.default ?? res.data.defaultPlatform,
            res.data.providers,
          );
        }
      } catch {
        // keep previous values
      }
    },

    async fetchHomeData() {
      await this.fetchProviders();
      const has = (p: string) => this.enabledProviders.includes(p);
      const skip = Promise.reject(new Error('provider disabled'));
      skip.catch(() => {});

      const [jfAuthRes, subsonicAuthRes] = await Promise.allSettled([
        has('jellyfin') ? axios.get('/api/auth/status', { params: { platform: 'jellyfin' } }) : skip,
        has('subsonic') ? axios.get('/api/auth/status', { params: { platform: 'subsonic' } }) : skip,
      ]);
      const newAuth = {
        jellyfin: jfAuthRes.status === 'fulfilled' && !!jfAuthRes.value.data?.loggedIn,
        subsonic: subsonicAuthRes.status === 'fulfilled' && !!subsonicAuthRes.value.data?.loggedIn,
      };
      const authChanged =
        newAuth.jellyfin !== this.authStatus.jellyfin ||
        newAuth.subsonic !== this.authStatus.subsonic;
      this.authStatus.jellyfin = newAuth.jellyfin;
      this.authStatus.subsonic = newAuth.subsonic;

      this.fetchFavorites();
      this.fetchFavoriteTracks();

      if (
        !authChanged &&
        this.lastFetchTime > 0 &&
        Date.now() - this.lastFetchTime < HOME_CACHE_TTL
      ) {
        return;
      }

      const emptyPlaylists = { data: { playlists: [] } };
      const emptySongs = { data: { songs: [] } };
      const jellyfinPromises = has('jellyfin')
        ? [
            axios.get('/api/music/jellyfin/latest-albums', { params: { limit: 12 } }),
            axios.get('/api/music/jellyfin/most-played', { params: { limit: 12 } }),
            axios.get('/api/music/jellyfin/favorites', { params: { limit: 12 } }),
            axios.get('/api/music/jellyfin/genres'),
            axios.get('/api/music/user/playlists', { params: { platform: 'jellyfin' } }),
          ]
        : [
            Promise.resolve({ data: { albums: [] } }),
            Promise.resolve(emptySongs),
            Promise.resolve(emptySongs),
            Promise.resolve({ data: { genres: [] } }),
            Promise.resolve(emptyPlaylists),
          ];

      const results = await Promise.allSettled([
        ...jellyfinPromises,
        has('subsonic')
          ? axios.get('/api/music/subsonic/latest-albums', { params: { limit: 10 } })
          : Promise.resolve({ data: { albums: [] } }),
        newAuth.subsonic
          ? axios.get('/api/music/user/playlists', { params: { platform: 'subsonic' } })
          : Promise.resolve(emptyPlaylists),
      ]);

      const [jfLatest, jfMost, jfFav, jfGenres, jfUserPL, subsonicLatest, subsonicUserPL] = results;

      this.jellyfinLatestAlbums =
        jfLatest.status === 'fulfilled' ? (jfLatest.value.data.albums ?? []) : [];
      this.jellyfinMostPlayed =
        jfMost.status === 'fulfilled' ? (jfMost.value.data.songs ?? []) : [];
      this.jellyfinFavorites =
        jfFav.status === 'fulfilled' ? (jfFav.value.data.songs ?? []) : [];
      this.jellyfinGenres =
        jfGenres.status === 'fulfilled' ? (jfGenres.value.data.genres ?? []) : [];
      this.userPlaylists.jellyfin =
        jfUserPL.status === 'fulfilled' ? (jfUserPL.value.data.playlists ?? []) : [];
      this.subsonicLatestAlbums =
        subsonicLatest.status === 'fulfilled' ? (subsonicLatest.value.data.albums ?? []) : [];
      this.userPlaylists.subsonic =
        subsonicUserPL.status === 'fulfilled' ? (subsonicUserPL.value.data.playlists ?? []) : [];

      this.lastFetchTime = Date.now();
    },

    async playJellyfinGenre(genreId: string) {
      if (!this.activeBotId) return;
      try {
        const res = await axios.get(`/api/music/jellyfin/genre/${genreId}/songs`, {
          params: { limit: 30 },
        });
        const songs: Song[] = res.data.songs ?? [];
        if (songs.length === 0) {
          this.notify('No tracks found in this genre', 'info');
          return;
        }
        await this.playSong(songs[0]);
        for (const song of songs.slice(1)) {
          await this.addSong(song);
        }
        this.notify(`Queued ${songs.length} tracks`, 'info');
        this.fetchQueue();
      } catch {
        this.notify('Failed to play genre', 'error');
      }
    },
  },
});
