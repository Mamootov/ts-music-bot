<template>
  <div class="library-page">
    <div class="page-head">
      <div>
        <h1 class="page-title">Library</h1>
        <p class="page-sub">Your saved tracks, playlists, local uploads, and connected media servers.</p>
      </div>
      <RouterLink v-if="localAudioEnabled" to="/search" class="btn btn-sm btn-secondary">
        <Icon icon="mdi:tray-arrow-up" />
        Upload audio
      </RouterLink>
    </div>

    <div class="tabs" role="tablist">
      <button
        type="button"
        role="tab"
        class="tab-btn"
        :class="{ active: activeTab === 'favorites' }"
        @click="activeTab = 'favorites'"
      >
        Favorites
        <span v-if="favoritesTotal > 0" class="mono tab-badge">{{ favoritesTotal }}</span>
      </button>
      <button
        v-if="localAudioEnabled"
        type="button"
        role="tab"
        class="tab-btn"
        :class="{ active: activeTab === 'local' }"
        @click="activeTab = 'local'"
      >
        Local uploads
        <span v-if="localSongs.length > 0" class="mono tab-badge">{{ localSongs.length }}</span>
      </button>
      <button
        v-if="store.savedQueuesEnabled && !session.isGuest.value"
        type="button"
        role="tab"
        class="tab-btn"
        :class="{ active: activeTab === 'queues' }"
        @click="activeTab = 'queues'"
      >
        Saved queues
        <span v-if="savedQueuesApi.queues.value.length > 0" class="mono tab-badge">
          {{ savedQueuesApi.queues.value.length }}
        </span>
      </button>
      <button
        type="button"
        role="tab"
        class="tab-btn"
        :class="{ active: activeTab === 'history' }"
        @click="activeTab = 'history'"
      >
        History
      </button>
      <button
        v-if="hasSelfHosted"
        type="button"
        role="tab"
        class="tab-btn"
        :class="{ active: activeTab === 'servers' }"
        @click="activeTab = 'servers'"
      >
        Media servers
      </button>
    </div>

    <!-- Favorites Tab -->
    <template v-if="activeTab === 'favorites'">
      <section v-if="favoriteTrackSongs.length > 0" class="section">
        <div class="section-head">
          <h2 class="section-title">Favorite tracks</h2>
          <span class="section-meta">{{ favoriteTrackSongs.length }}</span>
        </div>
        <div class="track-table">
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
            v-for="(song, i) in favoriteTrackSongs"
            :key="`fav-track-${song.platform}-${song.id}`"
            :song="song"
            :index="i + 1"
            :active="store.currentSong?.id === song.id && store.currentSong?.platform === song.platform"
            @play="store.playSong(song)"
            @playNext="store.playNextSong(song)"
            @add="store.addSong(song)"
          />
        </div>
      </section>

      <section v-if="store.favoritedPlaylists.length > 0" class="section">
        <div class="section-head">
          <h2 class="section-title">Favorited playlists</h2>
          <span class="section-meta">{{ store.favoritedPlaylists.length }}</span>
        </div>
        <div class="media-grid">
          <RouterLink
            v-for="fav in store.favoritedPlaylists"
            :key="fav.id"
            :to="`/playlist/${encodeURIComponent(fav.playlistId)}?platform=${fav.platform}`"
            class="media-card hover-scale"
          >
            <CoverArt :url="fav.coverUrl" :size="152" :radius="8" class="media-cover" />
            <div class="media-name"><bdi>{{ fav.name }}</bdi></div>
            <div class="media-sub">{{ fav.songCount }} tracks</div>
          </RouterLink>
        </div>
      </section>

      <div v-if="favoritesTotal === 0" class="empty-state">
        {{ session.isGuest.value ? 'Sign in to save favorite tracks and playlists.' : 'No favorites yet. Click the heart on any track or playlist to save it here.' }}
      </div>
    </template>

    <!-- Local Uploads Tab -->
    <template v-else-if="activeTab === 'local'">
      <section v-if="localSongs.length > 0" class="section">
        <div class="track-table">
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
            v-for="(song, i) in localSongs"
            :key="`local-${song.id}`"
            :song="song"
            :index="i + 1"
            :active="store.currentSong?.id === song.id"
            @play="store.playSong(song)"
            @playNext="store.playNextSong(song)"
            @add="store.addSong(song)"
          />
        </div>
      </section>
      <div v-else class="empty-state">
        No local audio files uploaded yet. Drag and drop audio/video files anywhere or upload from Search.
      </div>
    </template>

    <!-- Saved Queues Tab -->
    <template v-else-if="activeTab === 'queues'">
      <div v-if="savedQueuesApi.loading.value" class="empty-state">Loading saved queues...</div>
      <div v-else-if="savedQueuesApi.queues.value.length === 0" class="empty-state">
        No saved queues yet. Save the current queue from the Queue panel or Saved Queues page.
      </div>
      <div v-else class="saved-grid">
        <div v-for="q in savedQueuesApi.queues.value" :key="q.id" class="saved-card">
          <div>
            <h3 class="saved-name"><bdi>{{ q.name }}</bdi></h3>
            <div class="saved-meta">
              {{ q.songCount }} {{ q.songCount === 1 ? 'track' : 'tracks' }} · {{ isShared(q) ? 'Shared' : 'Private' }}
            </div>
          </div>
          <div class="saved-card-foot">
            <button
              type="button"
              class="btn btn-sm btn-accent"
              :disabled="!canReplaceQueue"
              @click="loadQueue(q.id, q.name, 'replace')"
            >
              Load
            </button>
            <button
              type="button"
              class="btn btn-sm btn-secondary"
              :disabled="!canAppendQueue"
              @click="loadQueue(q.id, q.name, 'append')"
            >
              Append
            </button>
          </div>
        </div>
      </div>
    </template>

    <!-- History Tab -->
    <template v-else-if="activeTab === 'history'">
      <div class="section-head">
        <h2 class="section-title">Recently played</h2>
        <RouterLink to="/history" class="section-link">Manage full history</RouterLink>
      </div>
      <div v-if="historyLoading" class="empty-state">Loading history...</div>
      <div v-else-if="history.length === 0" class="empty-state">No tracks played yet.</div>
      <div v-else class="track-table">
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
          v-for="(song, i) in history.slice(0, 20)"
          :key="`hist-${song.id}-${i}`"
          :song="song"
          :index="i + 1"
          :active="store.currentSong?.id === song.id"
          @play="store.playSong(song)"
          @playNext="store.playNextSong(song)"
          @add="store.addSong(song)"
        />
      </div>
    </template>

    <!-- Self-Hosted Media Servers Tab -->
    <template v-else-if="activeTab === 'servers'">
      <section v-if="jellyfinAlbums.length > 0" class="section">
        <h2 class="section-title">Recently added (Jellyfin)</h2>
        <div class="media-grid">
          <RouterLink
            v-for="album in jellyfinAlbums"
            :key="album.id"
            :to="{ name: 'album', params: { id: album.id }, query: { platform: 'jellyfin' } }"
            class="media-card hover-scale"
          >
            <CoverArt :url="album.coverUrl" :size="152" :radius="8" class="media-cover" />
            <div class="media-name"><bdi>{{ album.name }}</bdi></div>
            <div class="media-sub"><bdi>{{ album.artist }}</bdi></div>
          </RouterLink>
        </div>
      </section>

      <section v-if="subsonicAlbums.length > 0" class="section">
        <h2 class="section-title">Recently added (Subsonic)</h2>
        <div class="media-grid">
          <RouterLink
            v-for="album in subsonicAlbums"
            :key="album.id"
            :to="{ name: 'album', params: { id: album.id }, query: { platform: 'subsonic' } }"
            class="media-card hover-scale"
          >
            <CoverArt :url="album.coverUrl" :size="152" :radius="8" class="media-cover" />
            <div class="media-name"><bdi>{{ album.name }}</bdi></div>
            <div class="media-sub"><bdi>{{ album.artist }}</bdi></div>
          </RouterLink>
        </div>
      </section>

      <section v-if="userAvailable.length > 0 && currentUserPlaylists.length > 0" class="section">
        <h2 class="section-title">
          My playlists
          <SourceTabs
            :model-value="userSourceSafe"
            :sources="userAvailable"
            @update:model-value="userSource = $event"
          />
        </h2>
        <div class="media-grid">
          <RouterLink
            v-for="pl in currentUserPlaylists"
            :key="pl.id"
            :to="`/playlist/${encodeURIComponent(pl.id)}?platform=${pl.platform}`"
            class="media-card hover-scale"
          >
            <CoverArt :url="pl.coverUrl" :size="152" :radius="8" class="media-cover" />
            <div class="media-name"><bdi>{{ pl.name }}</bdi></div>
            <div class="media-sub">{{ pl.songCount }} tracks</div>
          </RouterLink>
        </div>
      </section>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import { Icon } from '@iconify/vue';
import axios from 'axios';
import { usePlayerStore, type Song, type Source } from '../stores/player.js';
import { useSession } from '../composables/useSession.js';
import { useSavedQueues } from '../composables/useSavedQueues.js';
import { isShared } from '../composables/savedQueues.js';
import { loadTabSource, saveTabSource } from '../stores/sourceTabs.js';
import CoverArt from '../components/CoverArt.vue';
import SongCard from '../components/SongCard.vue';
import SourceTabs from '../components/SourceTabs.vue';

const store = usePlayerStore();
const session = useSession();
const savedQueuesApi = useSavedQueues();

type LibraryTab = 'favorites' | 'local' | 'queues' | 'history' | 'servers';
const activeTab = ref<LibraryTab>('favorites');

const jellyfinAlbums = computed(() =>
  store.enabledProviders.includes('jellyfin') ? store.jellyfinLatestAlbums : [],
);
const subsonicAlbums = computed(() =>
  store.enabledProviders.includes('subsonic') ? store.subsonicLatestAlbums : [],
);
const localAudioEnabled = computed(() => store.enabledProviders.includes('local'));

const history = ref<Song[]>([]);
const historyLoading = ref(true);
const localSongs = ref<Song[]>([]);

const userAvailable = computed<Source[]>(() => store.availableSources);
const userSource = ref<Source>(loadTabSource('library.user', 'jellyfin'));
watch(userSource, (v) => saveTabSource('library.user', v));
const userSourceSafe = computed<Source>(() =>
  userAvailable.value.includes(userSource.value)
    ? userSource.value
    : userAvailable.value[0] ?? 'jellyfin',
);
const currentUserPlaylists = computed(() => store.userPlaylists[userSourceSafe.value] ?? []);

const hasSelfHosted = computed(
  () => jellyfinAlbums.value.length > 0 || subsonicAlbums.value.length > 0 || userAvailable.value.length > 0,
);

const favoriteTrackSongs = computed<Song[]>(() =>
  store.favoriteTracks.map((t) => ({
    id: t.songId,
    name: t.name,
    artist: t.artist,
    album: t.album,
    duration: t.duration,
    coverUrl: t.coverUrl,
    platform: t.platform,
  })),
);

const favoritesTotal = computed(
  () => favoriteTrackSongs.value.length + store.favoritedPlaylists.length,
);

const canAppendQueue = computed(() => store.canUsePlayback('player.queue'));
const canReplaceQueue = computed(
  () => canAppendQueue.value && store.canUsePlayback('player.control'),
);

async function loadQueue(id: number, name: string, mode: 'replace' | 'append') {
  if (!store.activeBotId) return;
  try {
    const res = await savedQueuesApi.load(id, store.activeBotId, mode);
    store.notify(
      res.message ||
        (mode === 'append'
          ? `Appended "${name}" (${res.loaded} tracks)`
          : `Loaded "${name}" (${res.loaded} tracks)`),
      res.ok === false ? 'error' : 'info',
    );
    void store.fetchQueue();
  } catch (e: any) {
    store.notify(e?.response?.data?.error || 'Failed to load queue', 'error');
  }
}

async function fetchLocalSongs() {
  if (!localAudioEnabled.value) {
    localSongs.value = [];
    return;
  }
  try {
    const res = await axios.get<{ songs?: Song[] }>('/api/music/local/list');
    localSongs.value = Array.isArray(res.data?.songs) ? res.data.songs : [];
  } catch {
    localSongs.value = [];
  }
}

let historyRequestSeq = 0;
async function fetchHistory(botId: string | null) {
  const seq = ++historyRequestSeq;
  if (!botId) {
    history.value = [];
    historyLoading.value = false;
    return;
  }
  historyLoading.value = true;
  try {
    const res = await axios.get(`/api/player/${encodeURIComponent(botId)}/history`);
    if (seq === historyRequestSeq) history.value = res.data.history ?? [];
  } catch {
    if (seq === historyRequestSeq) history.value = [];
  } finally {
    if (seq === historyRequestSeq) historyLoading.value = false;
  }
}

watch(
  () => store.activeBotId,
  (botId) => {
    void fetchHistory(botId);
  },
  { immediate: true },
);

watch(localAudioEnabled, () => {
  void fetchLocalSongs();
});

onMounted(async () => {
  if (!store.activeBotId) {
    try {
      await store.fetchBots();
    } catch {
      // handled on hydration
    }
  }
  await store.fetchHomeData();
  await fetchLocalSongs();
  if (store.savedQueuesEnabled && !session.isGuest.value) {
    void savedQueuesApi.list();
  }
});
</script>

<style lang="scss" scoped>
.library-page {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.tab-badge {
  font-size: 11px;
  color: var(--text-muted);
}

.section-link {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);

  &:hover {
    color: var(--text-primary);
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

.media-cover {
  width: 100% !important;
  height: auto !important;
  aspect-ratio: 1 / 1;
}

.media-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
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

.saved-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;

  @media (max-width: 1180px) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  @media (max-width: 768px) {
    grid-template-columns: 1fr;
  }
}

.saved-card {
  padding: 16px;
  border-radius: var(--r-lg);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 12px;
  transition: border-color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out);

  &:hover {
    border-color: var(--border-default);
    background: var(--bg-elevated);
  }
}

.saved-name {
  font-size: 14px;
  font-weight: 500;
  margin: 0;
  color: var(--text-primary);
}

.saved-meta {
  font-size: 12px;
  color: var(--text-muted);
  margin-top: 2px;
}

.saved-card-foot {
  display: flex;
  align-items: center;
  gap: 8px;
}
</style>
