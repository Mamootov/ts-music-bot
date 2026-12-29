<template>
  <div class="search-page">
    <div class="page-head">
      <div>
        <h1 class="page-title">Search</h1>
        <p class="page-sub">Search YouTube, SoundCloud, and libraries — or paste a direct link / drop audio files.</p>
      </div>
    </div>

    <!-- Search + URL Toolbar -->
    <section class="search-controls">
      <div class="search-row">
        <div class="search-box">
          <Icon icon="mdi:magnify" class="search-ico" />
          <input
            ref="searchInput"
            v-model="query"
            class="search-field"
            type="search"
            placeholder="Track, artist, album, or paste Spotify / YouTube / SoundCloud / stream URL..."
            @focus="historyOpen = true"
            @blur="historyOpen = false"
            @keydown.enter.prevent="doSearch"
          />
          <button v-if="query" type="button" class="clear-btn" aria-label="Clear search" @click="clearSearch()">
            <Icon icon="mdi:close" />
          </button>

          <div v-if="historyOpen && historyEntries.length" class="history-dropdown">
            <div class="history-dropdown-head">
              <span>Recent searches</span>
              <button type="button" class="text-link" @mousedown.prevent @click="clearAllHistory">Clear</button>
            </div>
            <div
              v-for="h in historyEntries"
              :key="`${h.platform}:${h.q}`"
              class="history-dropdown-item"
              @mousedown.prevent="applyHistory(h)"
            >
              <Icon icon="mdi:history" class="hist-ico" />
              <span class="hist-query"><bdi>{{ h.q }}</bdi></span>
              <span class="source-tag">
                <span class="source-dot" :class="`src-${h.platform}`" />
                <span>{{ badgeLabel(h.platform) }}</span>
              </span>
              <button
                type="button"
                class="hist-rm"
                aria-label="Remove search"
                @mousedown.prevent.stop="removeHistoryEntry(h)"
              >
                <Icon icon="mdi:close" />
              </button>
            </div>
          </div>
        </div>

        <button type="button" class="btn btn-accent" :disabled="loading || !query.trim()" @click="doSearch">
          {{ loading ? 'Searching...' : isUrlQuery ? 'Resolve' : 'Search' }}
        </button>
        <template v-if="isUrlQuery && store.activeBotId">
          <button
            v-if="canPlayUrl"
            type="button"
            class="btn btn-secondary"
            :disabled="urlBusy"
            @click="playDirectUrl(query, false)"
          >
            <Icon icon="mdi:play" />
            Play URL
          </button>
          <button
            v-if="canQueueUrl"
            type="button"
            class="btn btn-secondary"
            :disabled="urlBusy"
            @click="playDirectUrl(query, true)"
          >
            <Icon icon="mdi:playlist-plus" />
            Enqueue
          </button>
        </template>
      </div>

      <!-- Compact Local Audio Upload Strip -->
      <div
        v-if="canUpload"
        class="local-upload"
        :class="{ dragging: isDragging, uploading }"
        @dragenter.prevent="isDragging = true"
        @dragover.prevent="isDragging = true"
        @dragleave.prevent="isDragging = false"
        @drop.prevent="handleDrop"
      >
        <Icon icon="mdi:tray-arrow-up" class="upload-ico" />
        <div class="upload-copy">
          <div class="upload-title">Upload local audio or video files</div>
          <div class="upload-sub">Drop MP3, FLAC, WAV, M4A, OGG, Opus, WebM, MP4 here (audio extracted automatically).</div>
        </div>
        <button type="button" class="btn btn-sm btn-secondary" :disabled="uploading" @click="fileInput?.click()">
          {{ uploading ? 'Uploading...' : 'Choose files' }}
        </button>
        <input
          ref="fileInput"
          class="hidden-input"
          type="file"
          multiple
          accept="audio/*,video/*,.mp3,.flac,.wav,.m4a,.aac,.ogg,.opus,.webm,.wma,.alac,.aiff,.ape,.mp4,.mov,.avi,.mkv,.flv,.wmv,.m4v,.mpg,.mpeg,.3gp,.ts,.m2ts,.ogv"
          @change="handleFileSelect"
        />
      </div>
      <div v-if="uploadStopped" class="feedback-line error" role="alert">
        Upload stopped. Check your sign-in status and upload permissions.
      </div>
      <div v-else-if="canUpload && uploadMessage" class="feedback-line" :class="uploadMessageType">
        {{ uploadMessage }}
      </div>
    </section>

    <!-- Resolved collection banner -->
    <div v-if="resolvedBanner" class="resolved-banner">
      <div class="resolved-copy">
        <span class="source-dot" :class="resolvedDotClass" />
        <span><bdi>{{ resolvedBanner }}</bdi></span>
      </div>
      <button type="button" class="text-link" @click="resolvedBanner = ''">Dismiss</button>
    </div>

    <div v-if="loading" class="empty-state" role="status">Searching sources...</div>

    <!-- Source Status Strip -->
    <div v-if="!loading && (visibleSourceStatuses.length || searchError)" class="status-strip">
      <ul v-if="visibleSourceStatuses.length" class="source-status-list" aria-label="Source search status" aria-live="polite">
        <li v-for="source in visibleSourceStatuses" :key="source.platform" :class="source.status">
          <span class="source-dot" :class="`src-${source.platform}`" />
          <strong>{{ badgeLabel(source.platform) }}</strong>
          <span v-if="source.status === 'success'">{{ resultCount(source) }}</span>
          <span v-else>{{ statusLabel(source.status) }}</span>
          <span class="mono">{{ source.elapsedMs }}ms</span>
        </li>
      </ul>
      <button
        v-if="retryableSources.length"
        type="button"
        class="btn btn-sm btn-secondary"
        :disabled="retrying"
        @click="retryFailedSources"
      >
        {{ retrying ? 'Retrying...' : 'Retry failed sources' }}
      </button>
      <div v-if="searchError" role="status" class="feedback-line error">{{ searchError }}</div>
    </div>

    <!-- Results -->
    <template v-if="!loading && (allSongs.length || allAlbums.length || allPlaylists.length || allArtists.length)">
      <!-- Source filter tabs -->
      <div class="tabs" role="tablist" aria-label="Audio source filter">
        <button
          v-if="sourceEnabled('youtube')"
          type="button"
          class="tab-btn"
          :class="{ active: selectedSource === 'youtube' }"
          @click="selectedSource = 'youtube'"
        >
          <span class="source-dot src-youtube" />
          YouTube
          <span v-if="countForSource('youtube') > 0" class="mono tab-count">{{ countForSource('youtube') }}</span>
        </button>
        <button
          v-if="sourceEnabled('soundcloud')"
          type="button"
          class="tab-btn"
          :class="{ active: selectedSource === 'soundcloud' }"
          @click="selectedSource = 'soundcloud'"
        >
          <span class="source-dot src-soundcloud" />
          SoundCloud
          <span v-if="countForSource('soundcloud') > 0" class="mono tab-count">{{ countForSource('soundcloud') }}</span>
        </button>
        <button
          v-if="hasStreamSongs"
          type="button"
          class="tab-btn"
          :class="{ active: selectedSource === 'stream' }"
          @click="selectedSource = 'stream'"
        >
          <span class="source-dot src-stream" />
          Stream
        </button>
        <button
          v-if="hasLocalSongs"
          type="button"
          class="tab-btn"
          :class="{ active: selectedSource === 'local' }"
          @click="selectedSource = 'local'"
        >
          <span class="source-dot src-local" />
          Local
        </button>
        <button
          v-if="sourceEnabled('jellyfin')"
          type="button"
          class="tab-btn"
          :class="{ active: selectedSource === 'jellyfin' }"
          @click="selectedSource = 'jellyfin'"
        >
          <span class="source-dot src-jellyfin" />
          Jellyfin
        </button>
        <button
          v-if="sourceEnabled('subsonic')"
          type="button"
          class="tab-btn"
          :class="{ active: selectedSource === 'subsonic' }"
          @click="selectedSource = 'subsonic'"
        >
          <span class="source-dot src-subsonic" />
          Subsonic
        </button>
      </div>

      <!-- Artists Row -->
      <section v-if="filteredArtists.length" class="artist-row">
        <RouterLink
          v-for="ar in filteredArtists"
          :key="`${ar.platform}-${ar.id}`"
          :to="`/artist/${encodeURIComponent(ar.id)}?platform=${ar.platform}`"
          class="artist-chip"
        >
          <img
            v-if="ar.avatarUrl"
            class="artist-avatar"
            :src="ar.avatarUrl"
            :alt="ar.name"
            loading="lazy"
            referrerpolicy="no-referrer"
          />
          <div v-else class="artist-avatar fallback">
            <Icon icon="mdi:account-music-outline" />
          </div>
          <div class="artist-meta">
            <div class="artist-name"><bdi>{{ ar.name }}</bdi></div>
            <div v-if="ar.songCount" class="artist-sub">{{ ar.songCount }} tracks</div>
          </div>
        </RouterLink>
      </section>

      <!-- Collection sub-tabs (Jellyfin / Subsonic) -->
      <div v-if="supportsCollections" class="sub-tabs">
        <button
          type="button"
          class="sub-pill"
          :class="{ active: activeTab === 'songs' }"
          @click="activeTab = 'songs'"
        >
          Tracks <span class="mono">{{ filteredSongs.length }}</span>
        </button>
        <button
          type="button"
          class="sub-pill"
          :class="{ active: activeTab === 'albums' }"
          @click="activeTab = 'albums'"
        >
          Albums <span class="mono">{{ filteredAlbums.length }}</span>
        </button>
        <button
          type="button"
          class="sub-pill"
          :class="{ active: activeTab === 'playlists' }"
          @click="activeTab = 'playlists'"
        >
          Playlists <span class="mono">{{ filteredPlaylists.length }}</span>
        </button>
      </div>

      <!-- Albums Grid -->
      <section v-if="activeTab === 'albums' && filteredAlbums.length" class="media-grid">
        <RouterLink
          v-for="al in filteredAlbums"
          :key="`${al.platform}-${al.id}`"
          :to="`/album/${encodeURIComponent(al.id)}?platform=${al.platform}`"
          class="media-card hover-scale"
        >
          <CoverArt :url="al.coverUrl" :size="152" :radius="8" class="media-cover" />
          <div class="media-name"><bdi>{{ al.name }}</bdi></div>
          <div class="media-sub"><bdi>{{ al.artist }}</bdi></div>
        </RouterLink>
      </section>

      <!-- Playlists Grid -->
      <section v-if="activeTab === 'playlists' && filteredPlaylists.length" class="media-grid">
        <RouterLink
          v-for="pl in filteredPlaylists"
          :key="`${pl.platform}-${pl.id}`"
          :to="`/playlist/${encodeURIComponent(pl.id)}?platform=${pl.platform}`"
          class="media-card hover-scale"
        >
          <div class="media-thumb-wrap">
            <CoverArt :url="pl.coverUrl" :size="152" :radius="8" class="media-cover" />
            <button
              v-if="!session.isGuest.value"
              type="button"
              class="fav-badge"
              :class="{ favorited: isFav(pl) }"
              :aria-label="isFav(pl) ? 'Remove favorite playlist' : 'Favorite playlist'"
              @click.prevent.stop="toggleFavPlaylist(pl)"
            >
              <Icon :icon="isFav(pl) ? 'mdi:heart' : 'mdi:heart-outline'" />
            </button>
          </div>
          <div class="media-name"><bdi>{{ pl.name }}</bdi></div>
        </RouterLink>
      </section>

      <!-- Tracks Table -->
      <section v-if="activeTab === 'songs' && filteredSongs.length" class="track-table">
        <div class="track-header">
          <span style="text-align:center">#</span>
          <span>Title</span>
          <span>Artist</span>
          <span class="col-source">Source</span>
          <span />
          <span style="text-align:end">Time</span>
          <span />
        </div>
        <SongCard
          v-for="(song, i) in filteredSongs"
          :key="`${song.platform}-${song.id}`"
          :song="song"
          :index="i + 1"
          :active="store.currentSong?.id === song.id && store.currentSong?.platform === song.platform"
          @play="store.playSong(song)"
          @playNext="store.playNextSong(song)"
          @add="store.addSong(song)"
        />
      </section>

      <div v-if="showLoadMore" class="load-more-wrap">
        <button type="button" class="btn btn-secondary" :disabled="currentLoadingMore" @click="loadMore">
          {{ currentLoadingMore ? 'Loading...' : 'Load more' }}
        </button>
      </div>
    </template>

    <!-- Initial / Idle Search State -->
    <div v-else-if="!loading && !searched" class="search-intro">
      <section v-if="historyEntries.length" class="section">
        <div class="section-head">
          <h2 class="section-title">Recent searches</h2>
          <button type="button" class="text-link" @click="clearAllHistory">Clear all</button>
        </div>
        <div class="history-chips">
          <button
            v-for="h in historyEntries"
            :key="`tag-${h.platform}:${h.q}`"
            type="button"
            class="chip-btn"
            @click="applyHistory(h)"
          >
            <Icon icon="mdi:history" />
            <bdi>{{ h.q }}</bdi>
          </button>
        </div>
      </section>

      <section v-if="localAudioEnabled && storedLocalSongs.length" class="section">
        <div class="section-head">
          <h2 class="section-title">Uploaded local audio</h2>
          <span class="section-meta">{{ storedLocalSongs.length }}</span>
        </div>
        <div class="track-table">
          <SongCard
            v-for="(s, i) in storedLocalSongs"
            :key="`local-${s.id}`"
            :song="s"
            :index="i + 1"
            :active="store.currentSong?.id === s.id"
            @play="store.playSong(s)"
            @playNext="store.playNextSong(s)"
            @add="store.addSong(s)"
          />
        </div>
      </section>
    </div>

    <div v-else-if="!loading && !searchError && !retryableSources.length" class="empty-state">
      No matching results found.
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import axios from 'axios';
import { usePlayerStore, type Song } from '../stores/player.js';
import { useSession } from '../composables/useSession.js';
import SongCard from '../components/SongCard.vue';
import CoverArt from '../components/CoverArt.vue';
import { useLocalUpload } from './useLocalUpload.js';
import { hasMore, mergeDedup, nextOffset } from './searchPagination.js';
import {
  createSearchRequests,
  failedSearchSources,
  updateSearchSourceStatuses,
  type SearchSource,
  type SearchSourceStatus,
} from './searchRequest.js';
import {
  clearStoredHistory,
  loadHistory,
  pushHistory,
  removeHistory,
  saveHistory,
  type SearchHistoryEntry,
} from './searchHistory.js';
import { isCollectionUrl, PLATFORM_LABELS, sourceMeta } from '../utils/trackDisplay.js';

const PAGE_SIZE = 20;
const SOURCE_STORAGE_KEY = 'search-source';
const SEARCH_SOURCES: SearchSource[] = ['youtube', 'soundcloud', 'stream', 'local', 'jellyfin', 'subsonic'];

const store = usePlayerStore();
const session = useSession();
const { refreshPermissions } = session;
const route = useRoute();
const router = useRouter();

type TabType = 'songs' | 'albums' | 'playlists';
interface Album { id: string; name: string; artist: string; coverUrl: string; songCount?: number; platform: string; }
interface Playlist { id: string; name: string; coverUrl: string; songCount?: number; platform: string; }
interface Artist { id: string; name: string; avatarUrl: string; platform: string; songCount?: number; albumCount?: number; }
interface UnifiedSearchResult {
  songs?: Song[];
  albums?: Album[];
  playlists?: Playlist[];
  artists?: Artist[];
  sources?: SearchSourceStatus[];
}

function loadSource(): SearchSource {
  try {
    const stored = localStorage.getItem(SOURCE_STORAGE_KEY);
    if (SEARCH_SOURCES.includes(stored as SearchSource)) return stored as SearchSource;
  } catch { /* ignore */ }
  return 'youtube';
}

const searchInput = ref<HTMLInputElement | null>(null);
const query = ref(typeof route.query.q === 'string' ? route.query.q : '');
const activeTab = ref<TabType>('songs');
const selectedSource = ref<SearchSource>(loadSource());

const allSongs = ref<Song[]>([]);
const allAlbums = ref<Album[]>([]);
const allPlaylists = ref<Playlist[]>([]);
const allArtists = ref<Artist[]>([]);
const historyEntries = ref<SearchHistoryEntry[]>([]);
const historyOpen = ref(false);
const hasMoreMap = ref<Record<string, boolean>>({});
const loadingMore = ref<Record<TabType, boolean>>({ songs: false, albums: false, playlists: false });
const loading = ref(false);
const searched = ref(false);
const sourceStatuses = ref<SearchSourceStatus[]>([]);
const retrying = ref(false);
const searchError = ref('');
const resolvedBanner = ref('');
const resolvedDotClass = ref('src-youtube');
const searchRequests = createSearchRequests();

const uploading = ref(false);
const uploadStopped = ref(false);
const uploadMessage = ref('');
const uploadMessageType = ref<'info' | 'error'>('info');
const fileInput = ref<HTMLInputElement | null>(null);
const urlBusy = ref(false);
const storedLocalSongs = ref<Song[]>([]);

const localAudioEnabled = computed(() => store.enabledProviders.includes('local'));
const { canUpload, isDragging, handleDrop, handleFileSelect } = useLocalUpload(
  localAudioEnabled,
  uploadLocalFiles,
);

const isUrlQuery = computed(() => /^https?:\/\/\S+/i.test(query.value.trim()));
const canPlayUrl = computed(() => {
  if (store.canUsePlayback('player.control')) return true;
  return isCollectionUrl(query.value)
    ? session.guestCan('playCollection')
    : session.guestCan('playNow');
});
const canQueueUrl = computed(() => store.canUsePlayback('player.queue') || session.guestCan('addToQueue'));
const filteredSongs = computed(() => allSongs.value.filter((s) => s.platform === selectedSource.value));
const filteredAlbums = computed(() => allAlbums.value.filter((a) => a.platform === selectedSource.value));
const filteredPlaylists = computed(() => allPlaylists.value.filter((p) => p.platform === selectedSource.value));
const filteredArtists = computed(() => allArtists.value.filter((a) => a.platform === selectedSource.value));
const hasLocalSongs = computed(() => localAudioEnabled.value && allSongs.value.some((s) => s.platform === 'local'));
const hasStreamSongs = computed(() => allSongs.value.some((s) => s.platform === 'stream'));
const supportsCollections = computed(
  () => selectedSource.value === 'jellyfin' || selectedSource.value === 'subsonic',
);

function countForSource(platform: string): number {
  return allSongs.value.filter((s) => s.platform === platform).length;
}

function sourceEnabled(p: string): boolean {
  if (p === 'subsonic' || p === 'jellyfin') return store.enabledProviders.includes(p);
  return store.enabledProviders.length === 0 || store.enabledProviders.includes(p);
}

const visibleSourceStatuses = computed(() =>
  sourceStatuses.value.filter(({ platform }) =>
    platform === 'local' ? localAudioEnabled.value : sourceEnabled(platform),
  ),
);
const retryableSources = computed(() => failedSearchSources(visibleSourceStatuses.value));

function resultCount({ counts }: SearchSourceStatus): number {
  return counts.songs + counts.albums + counts.playlists + counts.artists;
}

function statusLabel(status: SearchSourceStatus['status']): string {
  if (status === 'timeout') return 'Timed out';
  if (status === 'proxy_error') return 'Proxy error';
  return 'Failed';
}

function badgeLabel(platform: string): string {
  return PLATFORM_LABELS[platform] ?? platform;
}

function fixupSelectedSource() {
  const fromQuery = typeof route.query.platform === 'string' ? route.query.platform : '';
  if (SEARCH_SOURCES.includes(fromQuery as SearchSource) && sourceEnabled(fromQuery)) {
    selectedSource.value = fromQuery as SearchSource;
    return;
  }
  if (sourceEnabled(selectedSource.value)) return;
  const def = store.defaultSource as SearchSource;
  selectedSource.value =
    SEARCH_SOURCES.includes(def) && sourceEnabled(def)
      ? def
      : SEARCH_SOURCES.find((s) => s !== 'local' && s !== 'stream' && sourceEnabled(s)) ?? 'youtube';
}

function pageKey(type: TabType, source: string): string {
  return `${type}:${source}`;
}

const currentItems = computed(() => {
  if (activeTab.value === 'albums') return filteredAlbums.value;
  if (activeTab.value === 'playlists') return filteredPlaylists.value;
  return filteredSongs.value;
});
const currentLoadingMore = computed(() => loadingMore.value[activeTab.value]);
const currentHasMore = computed(() => hasMoreMap.value[pageKey(activeTab.value, selectedSource.value)] ?? false);
const showLoadMore = computed(() => currentItems.value.length > 0 && currentHasMore.value);

function resetPagination() {
  hasMoreMap.value = {};
  loadingMore.value = { songs: false, albums: false, playlists: false };
}

function setHasMore(type: TabType, source: string, returnedCount: number) {
  hasMoreMap.value = { ...hasMoreMap.value, [pageKey(type, source)]: hasMore(returnedCount, PAGE_SIZE) };
}

function recordInitialHasMore(items: { platform: string }[], type: TabType) {
  const counts: Record<string, number> = {};
  for (const it of items) counts[it.platform] = (counts[it.platform] ?? 0) + 1;
  const next = { ...hasMoreMap.value };
  for (const [source, count] of Object.entries(counts)) {
    next[pageKey(type, source)] = hasMore(count, PAGE_SIZE);
  }
  hasMoreMap.value = next;
}

async function loadMore() {
  const request = searchRequests.current();
  if (!request) return;
  const type = activeTab.value;
  const source = selectedSource.value;
  if (loadingMore.value[type] || !currentHasMore.value) return;
  const offset = nextOffset(currentItems.value.length, PAGE_SIZE);
  loadingMore.value = { ...loadingMore.value, [type]: true };
  try {
    const res = await axios.get('/api/music/search', {
      params: { q: request.query, platform: source, limit: PAGE_SIZE, offset },
      signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (type === 'albums') {
      const incoming = (res.data.albums ?? []) as Album[];
      allAlbums.value = mergeDedup(allAlbums.value, incoming);
      setHasMore(type, source, incoming.length);
    } else if (type === 'playlists') {
      const incoming = (res.data.playlists ?? []) as Playlist[];
      allPlaylists.value = mergeDedup(allPlaylists.value, incoming);
      setHasMore(type, source, incoming.length);
    } else {
      const incoming = (res.data.songs ?? []) as Song[];
      allSongs.value = mergeDedup(allSongs.value, incoming);
      setHasMore(type, source, incoming.length);
    }
  } catch { /* retryable */ } finally {
    if (!request.signal.aborted) loadingMore.value = { ...loadingMore.value, [type]: false };
  }
}

watch(selectedSource, (src) => {
  try { localStorage.setItem(SOURCE_STORAGE_KEY, src); } catch { /* ignore */ }
  if (!supportsCollections.value && activeTab.value !== 'songs') activeTab.value = 'songs';
});

function isFav(pl: { id: string; platform: string }): boolean {
  return store.isFavorited(pl.id, pl.platform);
}

async function toggleFavPlaylist(pl: { id: string; platform: string; name: string; coverUrl: string; songCount?: number }) {
  if (isFav(pl)) {
    const fav = store.favoritedPlaylists.find((f) => f.playlistId === pl.id && f.platform === pl.platform);
    if (fav) await store.removeFavorite(fav.id);
  } else {
    await store.addFavorite({
      platform: pl.platform,
      playlistId: pl.id,
      name: pl.name,
      coverUrl: pl.coverUrl,
      songCount: pl.songCount ?? 0,
    });
  }
}

async function loadLocalSongs() {
  if (!localAudioEnabled.value) {
    storedLocalSongs.value = [];
    return;
  }
  try {
    const { data } = await axios.get<{ songs?: Song[] }>('/api/music/local/list');
    storedLocalSongs.value = Array.isArray(data?.songs) ? data.songs : [];
  } catch {
    storedLocalSongs.value = [];
  }
}

function applyResolvedPayload(payload: { songs: Song[]; sourceKind?: string; collectionName?: string }) {
  allSongs.value = mergeDedup(payload.songs, allSongs.value);
  if (payload.songs.length > 0) {
    resolvedDotClass.value = sourceMeta(payload.songs[0]).dotClass;
    if (SEARCH_SOURCES.includes(payload.songs[0].platform as SearchSource)) {
      selectedSource.value = payload.songs[0].platform as SearchSource;
    }
  }
  activeTab.value = 'songs';
  searched.value = true;
  if (payload.collectionName) {
    resolvedBanner.value = `Resolved ${payload.collectionName} (${payload.songs.length} tracks)`;
  } else if (payload.songs.length > 0) {
    resolvedBanner.value = `Resolved ${payload.songs.length} track${payload.songs.length === 1 ? '' : 's'} from URL`;
  }
}

async function resolveUrlIntoResults(targetUrl: string) {
  const { data } = await axios.post<{
    songs?: Song[];
    song?: Song;
    sourceKind?: string;
    collectionName?: string;
  }>('/api/music/resolve-url', { url: targetUrl });
  const songs = Array.isArray(data.songs) ? data.songs : data.song ? [data.song] : [];
  applyResolvedPayload({ songs, sourceKind: data.sourceKind, collectionName: data.collectionName });
  return songs;
}

async function playDirectUrl(raw: string, enqueue: boolean) {
  const url = raw.trim();
  if (!url || !store.activeBotId || urlBusy.value) return;
  urlBusy.value = true;
  try {
    const res = await store.playUrl(url, enqueue);
    if (res.ok) query.value = '';
  } finally {
    urlBusy.value = false;
  }
}

async function doSearch() {
  const keyword = query.value.trim();
  if (!keyword) return;
  historyOpen.value = false;
  if (/^https?:\/\//i.test(keyword)) {
    loading.value = true;
    searchError.value = '';
    try {
      await resolveUrlIntoResults(keyword);
    } catch (err: any) {
      searchError.value = err?.response?.data?.error || 'Unsupported URL or no playable audio stream found.';
    } finally {
      loading.value = false;
    }
    return;
  }
  const request = searchRequests.start(keyword);
  recordHistory();
  resetSearchResults();
  loading.value = true;
  searched.value = true;
  activeTab.value = 'songs';
  if (route.query.q !== keyword) void router.replace({ query: { q: keyword } });
  try {
    const { data } = await axios.get<UnifiedSearchResult>('/api/music/search/all', {
      params: { q: request.query, limit: PAGE_SIZE },
      signal: request.signal,
    });
    if (request.signal.aborted) return;
    sourceStatuses.value = data.sources ?? [];
    appendSearchResults(data);
    if (filteredSongs.value.length === 0 && (data.songs?.length ?? 0) > 0) {
      const firstPlatform = data.songs![0].platform as SearchSource;
      if (SEARCH_SOURCES.includes(firstPlatform)) selectedSource.value = firstPlatform;
    }
  } catch {
    if (!request.signal.aborted) searchError.value = 'Search failed. Please try again.';
  } finally {
    if (!request.signal.aborted) loading.value = false;
  }
}

async function retryFailedSources() {
  const request = searchRequests.current();
  const sources = retryableSources.value;
  if (!request || retrying.value || !sources.length) return;
  retrying.value = true;
  searchError.value = '';
  try {
    const { data } = await axios.get<UnifiedSearchResult>('/api/music/search/all', {
      params: { q: request.query, limit: PAGE_SIZE, sources: sources.join(',') },
      signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (!data.sources) {
      searchError.value = 'Unable to retry failed sources right now.';
      return;
    }
    const retried = new Set<string>(
      data.sources.filter((s) => sources.includes(s.platform)).map((s) => s.platform),
    );
    sourceStatuses.value = updateSearchSourceStatuses(sourceStatuses.value, sources, data.sources);
    appendSearchResults({
      songs: data.songs?.filter((item) => retried.has(item.platform)),
      albums: data.albums?.filter((item) => retried.has(item.platform)),
      playlists: data.playlists?.filter((item) => retried.has(item.platform)),
      artists: data.artists?.filter((item) => retried.has(item.platform)),
    });
  } catch {
    if (!request.signal.aborted) searchError.value = 'Retry failed. Please try again.';
  } finally {
    if (!request.signal.aborted) retrying.value = false;
  }
}

function appendSearchResults({ songs = [], albums = [], playlists = [], artists = [] }: UnifiedSearchResult) {
  allSongs.value = mergeDedup(allSongs.value, songs);
  allAlbums.value = mergeDedup(allAlbums.value, albums);
  allPlaylists.value = mergeDedup(allPlaylists.value, playlists);
  allArtists.value = mergeDedup(allArtists.value, artists);
  recordInitialHasMore(songs, 'songs');
  recordInitialHasMore(albums, 'albums');
  recordInitialHasMore(playlists, 'playlists');
}

function resetSearchResults() {
  allSongs.value = [];
  allAlbums.value = [];
  allPlaylists.value = [];
  allArtists.value = [];
  sourceStatuses.value = [];
  searchError.value = '';
  resolvedBanner.value = '';
  retrying.value = false;
  resetPagination();
}

function clearSearch() {
  query.value = '';
  searchRequests.cancel();
  loading.value = false;
  searched.value = false;
  resetSearchResults();
  if (route.query.q !== undefined) void router.replace({ query: { ...route.query, q: undefined } });
}

watch(
  () => route.query.q,
  (value) => {
    if (route.name !== 'search') return;
    const keyword = typeof value === 'string' ? value.trim() : '';
    if (keyword && keyword === searchRequests.current()?.query) return;
    if (!keyword) clearSearch();
    else {
      query.value = keyword;
      void doSearch();
    }
  },
);

watch(
  () => store.pendingResolvedUrl,
  (pending) => {
    if (!pending) return;
    query.value = pending.url;
    resetSearchResults();
    applyResolvedPayload(pending);
    store.pendingResolvedUrl = null;
  },
  { immediate: true },
);

function recordHistory() {
  historyEntries.value = pushHistory(historyEntries.value, query.value, selectedSource.value);
  saveHistory(historyEntries.value);
}

function applyHistory(entry: SearchHistoryEntry) {
  historyOpen.value = false;
  query.value = entry.q;
  if (SEARCH_SOURCES.includes(entry.platform as SearchSource) && sourceEnabled(entry.platform)) {
    selectedSource.value = entry.platform as SearchSource;
  }
  void doSearch();
}

function removeHistoryEntry(entry: SearchHistoryEntry) {
  historyEntries.value = removeHistory(historyEntries.value, entry.q, entry.platform);
  saveHistory(historyEntries.value);
}

function clearAllHistory() {
  historyEntries.value = [];
  clearStoredHistory();
}

const UPLOAD_MAX_MB = 500;
const UPLOAD_MAX_BYTES = UPLOAD_MAX_MB * 1024 * 1024;

function isMediaFile(file: File): boolean {
  return (
    file.type.startsWith('audio/') ||
    file.type.startsWith('video/') ||
    /\.(mp3|flac|wav|m4a|aac|ogg|opus|webm|wma|alac|aiff|ape|mp4|mov|avi|mkv|flv|wmv|m4v|mpg|mpeg|3gp|ts|m2ts|ogv)$/i.test(
      file.name,
    )
  );
}

async function uploadLocalFiles(fileList: File[]) {
  if (uploading.value || !canUpload.value) return;
  uploadStopped.value = false;
  const candidates = fileList.filter(isMediaFile);
  if (candidates.length === 0) {
    uploadMessageType.value = 'error';
    uploadMessage.value = 'No supported audio or video files selected.';
    return;
  }
  const files = candidates.filter((f) => f.size <= UPLOAD_MAX_BYTES);
  const oversize = candidates.filter((f) => f.size > UPLOAD_MAX_BYTES);
  if (files.length === 0) {
    uploadMessageType.value = 'error';
    uploadMessage.value = `File too large (max ${UPLOAD_MAX_MB} MB): ${oversize[0].name}`;
    return;
  }
  uploading.value = true;
  uploadMessageType.value = 'info';
  uploadMessage.value = `Uploading ${files.length} file${files.length === 1 ? '' : 's'}...`;

  const uploaded: Song[] = [];
  const failed: string[] = oversize.map((f) => `${f.name}: exceeds ${UPLOAD_MAX_MB} MB limit`);
  for (const [i, file] of files.entries()) {
    if (!canUpload.value) {
      uploadStopped.value = true;
      break;
    }
    const label = files.length > 1 ? ` (${i + 1}/${files.length})` : '';
    try {
      const res = await axios.post('/api/music/local/upload', file, {
        headers: {
          'Content-Type': file.type || 'application/octet-stream',
          'X-Filename': encodeURIComponent(file.name),
        },
        maxBodyLength: Infinity,
        onUploadProgress: (e) => {
          if (!e.total) return;
          const pct = Math.round((e.loaded / e.total) * 100);
          uploadMessageType.value = 'info';
          uploadMessage.value = `${pct >= 100 ? 'Processing' : `Uploading ${pct}%`}${label}: ${file.name}`;
        },
      });
      if (res.data?.song) uploaded.push(res.data.song as Song);
    } catch (err: any) {
      if (err?.response?.status === 401 || err?.response?.status === 403) {
        uploadStopped.value = true;
        void refreshPermissions().catch(() => {});
        void store.fetchProviders();
        break;
      }
      failed.push(`${file.name}: ${err?.response?.data?.error || 'Upload failed'}`);
    }
  }

  if (uploaded.length > 0) {
    const uploadedKeys = new Set(uploaded.map((s) => `${s.platform}-${s.id}`));
    allSongs.value = [
      ...uploaded,
      ...allSongs.value.filter((s) => !uploadedKeys.has(`${s.platform}-${s.id}`)),
    ];
    selectedSource.value = 'local';
    activeTab.value = 'songs';
    searched.value = true;
    uploadMessageType.value = failed.length ? 'error' : 'info';
    uploadMessage.value = failed.length
      ? `Uploaded ${uploaded.length}, failed ${failed.length}: ${failed[0]}`
      : `Uploaded ${uploaded.length} local audio track${uploaded.length === 1 ? '' : 's'}`;
    void loadLocalSongs();
  } else {
    uploadMessageType.value = 'error';
    uploadMessage.value = failed[0] || 'Upload failed';
  }
  uploading.value = false;
}

watch(localAudioEnabled, () => {
  void loadLocalSongs();
});

onMounted(async () => {
  historyEntries.value = loadHistory();
  if (query.value && !allSongs.value.length) void doSearch();
  await store.fetchProviders();
  fixupSelectedSource();
  void loadLocalSongs();
});

onBeforeUnmount(() => searchRequests.cancel());
</script>

<style lang="scss" scoped>
.search-page {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.search-controls {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.search-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.search-box {
  position: relative;
  flex: 1;
  min-width: 240px;
  height: 40px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 12px;
  border-radius: var(--r-md);
  background: var(--bg-surface);
  border: 1px solid var(--border-default);

  &:focus-within {
    border-color: var(--accent);
    background: var(--bg-elevated);
  }
}

.search-ico {
  font-size: 18px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.search-field {
  flex: 1;
  min-width: 0;
  font-size: 14px;
  color: var(--text-primary);

  &::placeholder {
    color: var(--text-muted);
  }

  &::-webkit-search-cancel-button {
    display: none;
  }
}

.clear-btn {
  width: 24px;
  height: 24px;
  border-radius: var(--r-full);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);

  &:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
}

.history-dropdown {
  position: absolute;
  top: calc(100% + 6px);
  inset-inline-start: 0;
  inset-inline-end: 0;
  background: var(--bg-elevated);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow-pop);
  padding: 8px;
  z-index: 40;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.history-dropdown-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 8px 6px;
  font-size: 12px;
  color: var(--text-muted);
}

.history-dropdown-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 8px;
  border-radius: var(--r-sm);
  cursor: pointer;

  &:hover {
    background: var(--bg-hover);
  }
}

.hist-ico {
  color: var(--text-muted);
  font-size: 15px;
}

.hist-query {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hist-rm {
  color: var(--text-muted);
  font-size: 14px;
  padding: 2px;

  &:hover {
    color: var(--danger);
  }
}

.local-upload {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border-radius: var(--r-lg);
  border: 1px dashed var(--border-default);
  background: var(--bg-surface);
  transition: border-color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out);

  &.dragging {
    border-color: var(--accent);
    background: var(--accent-soft);
  }
}

.upload-ico {
  font-size: 22px;
  color: var(--accent-ink);
  flex-shrink: 0;
}

.upload-copy {
  flex: 1;
  min-width: 0;
}

.upload-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
}

.upload-sub {
  font-size: 12px;
  color: var(--text-muted);
}

.hidden-input {
  display: none;
}

.feedback-line {
  font-size: 12px;
  color: var(--text-secondary);

  &.error {
    color: var(--danger);
  }
}

.resolved-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-radius: var(--r-md);
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  font-size: 13px;
}

.resolved-copy {
  display: flex;
  align-items: center;
  gap: 8px;
}

.status-strip {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.source-status-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;

  li {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border-radius: var(--r-full);
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    font-size: 12px;
    color: var(--text-secondary);

    &.timeout,
    &.error,
    &.proxy_error {
      border-color: rgba(229, 72, 77, 0.35);
      color: var(--danger);
    }
  }
}

.tab-count {
  font-size: 11px;
  color: var(--text-muted);
}

.artist-row {
  display: flex;
  gap: 10px;
  overflow-x: auto;
  padding-bottom: 4px;
}

.artist-chip {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px 8px 8px;
  border-radius: var(--r-full);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  flex-shrink: 0;
  transition: background-color var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out);

  &:hover {
    background: var(--bg-elevated);
    border-color: var(--border-default);
  }
}

.artist-avatar {
  width: 36px;
  height: 36px;
  border-radius: var(--r-full);
  object-fit: cover;

  &.fallback {
    display: grid;
    place-items: center;
    background: var(--bg-elevated);
    color: var(--text-muted);
    font-size: 18px;
  }
}

.artist-name {
  font-size: 13px;
  font-weight: 500;
}

.artist-sub {
  font-size: 11px;
  color: var(--text-muted);
}

.sub-tabs {
  display: flex;
  align-items: center;
  gap: 6px;
}

.sub-pill {
  height: 30px;
  padding: 0 12px;
  border-radius: var(--r-full);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
  color: var(--text-secondary);
  display: inline-flex;
  align-items: center;
  gap: 6px;

  &.active {
    background: var(--accent-soft);
    border-color: var(--accent-border);
    color: var(--accent-ink);
  }
}

.media-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(152px, 1fr));
  gap: 16px;
}

.media-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.media-thumb-wrap {
  position: relative;
}

.media-cover {
  width: 100% !important;
  height: auto !important;
  aspect-ratio: 1 / 1;
}

.fav-badge {
  position: absolute;
  top: 8px;
  inset-inline-end: 8px;
  width: 30px;
  height: 30px;
  border-radius: var(--r-full);
  background: rgba(12, 14, 17, 0.72);
  color: #eef0f4;
  display: grid;
  place-items: center;
  font-size: 16px;

  &.favorited {
    color: var(--accent);
  }
}

.media-name {
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.media-sub {
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.load-more-wrap {
  display: flex;
  justify-content: center;
  padding-top: 8px;
}

.search-intro {
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.history-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.chip-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border-radius: var(--r-full);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
  color: var(--text-secondary);

  &:hover {
    background: var(--bg-elevated);
    border-color: var(--border-default);
    color: var(--text-primary);
  }
}

.text-link {
  font-size: 12px;
  color: var(--text-secondary);

  &:hover {
    color: var(--text-primary);
  }
}
</style>
