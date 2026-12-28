<template>
  <div class="library-page">
    <h1 class="page-title">Library</h1>

    <section v-if="jellyfinAlbums.length > 0" class="section">
      <h2 class="section-title">Recently Added (Jellyfin)</h2>
      <div class="playlist-grid">
        <RouterLink
          v-for="album in jellyfinAlbums"
          :key="album.id"
          :to="{ name: 'album', params: { id: album.id }, query: { platform: 'jellyfin' } }"
          class="playlist-card hover-scale"
        >
          <CoverArt :url="album.coverUrl" :size="160" :radius="10" :show-shadow="true" />
          <div class="playlist-name">{{ album.name }}</div>
          <div class="playlist-count">{{ album.artist }}</div>
        </RouterLink>
      </div>
    </section>

    <section v-if="subsonicAlbums.length > 0" class="section">
      <h2 class="section-title">Recently Added (Subsonic)</h2>
      <div class="playlist-grid">
        <RouterLink
          v-for="album in subsonicAlbums"
          :key="album.id"
          :to="{ name: 'album', params: { id: album.id }, query: { platform: 'subsonic' } }"
          class="playlist-card hover-scale"
        >
          <CoverArt :url="album.coverUrl" :size="160" :radius="10" :show-shadow="true" />
          <div class="playlist-name">{{ album.name }}</div>
          <div class="playlist-count">{{ album.artist }}</div>
        </RouterLink>
      </div>
    </section>

    <!-- Favorites -->
    <section class="section" v-if="store.favoritedPlaylists.length > 0">
      <h2 class="section-title">
        <Icon icon="mdi:heart" style="color: var(--color-primary)" />
        Favorites
        <span class="section-count">{{ store.favoritedPlaylists.length }}</span>
      </h2>
      <div class="playlist-grid">
        <RouterLink
          v-for="fav in store.favoritedPlaylists"
          :key="fav.id"
          :to="`/playlist/${encodeURIComponent(fav.playlistId)}?platform=${fav.platform}`"
          class="playlist-card hover-scale"
        >
          <CoverArt :url="fav.coverUrl" :size="160" :radius="10" :show-shadow="true" />
          <div class="playlist-name">{{ fav.name }}</div>
          <div class="playlist-count">{{ fav.songCount }} tracks</div>
        </RouterLink>
      </div>
    </section>

    <!-- User Playlists -->
    <section class="section" v-if="userAvailable.length > 0">
      <h2 class="section-title">
        My Playlists
        <span v-if="currentUserPlaylists.length > 0" class="section-count">{{ currentUserPlaylists.length }}</span>
        <SourceTabs :model-value="userSourceSafe" @update:model-value="userSource = $event" :sources="userAvailable" />
      </h2>
      <div class="playlist-grid">
        <RouterLink
          v-for="pl in currentUserPlaylists"
          :key="pl.id"
          :to="`/playlist/${encodeURIComponent(pl.id)}?platform=${pl.platform}`"
          class="playlist-card hover-scale"
        >
          <CoverArt :url="pl.coverUrl" :size="160" :radius="10" :show-shadow="true" />
          <div class="playlist-name">{{ pl.name }}</div>
          <div class="playlist-count">{{ pl.songCount }} tracks</div>
        </RouterLink>
      </div>
    </section>

    <!-- Uploaded Local Audio -->
    <section v-if="localAudioEnabled && localSongs.length > 0" class="section">
      <h2 class="section-title">
        Uploaded Local Audio
        <span class="section-count">{{ localSongs.length }}</span>
      </h2>
      <div class="song-list">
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

    <!-- Recently Played -->
    <section v-if="!isLibraryEmpty" class="section">
      <h2 class="section-title">
        Recently Played
        <RouterLink class="history-link" to="/history">View all <Icon icon="mdi:chevron-right" /></RouterLink>
      </h2>
      <div v-if="historyLoading" class="loading">Loading...</div>
      <div v-else-if="history.length === 0" class="empty">No tracks played yet</div>
      <div v-else class="song-list">
        <SongCard
          v-for="(song, i) in history.slice(0, 10)"
          :key="`hist-${song.id}-${i}`"
          :song="song"
          :index="i + 1"
          :active="store.currentSong?.id === song.id"
          @play="store.playSong(song)"
          @playNext="store.playNextSong(song)"
          @add="store.addSong(song)"
        />
      </div>
    </section>

    <div v-if="isLibraryEmpty" class="empty-state">
      <Icon icon="mdi:music-box-outline" class="empty-icon" />
      <div>Search YouTube, SoundCloud, or paste a stream URL to build your listening library.</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue';
import { RouterLink } from 'vue-router';
import { Icon } from '@iconify/vue';
import axios from 'axios';
import { usePlayerStore, type Song, type Source } from '../stores/player.js';
import { loadTabSource, saveTabSource } from '../stores/sourceTabs.js';
import CoverArt from '../components/CoverArt.vue';
import SongCard from '../components/SongCard.vue';
import SourceTabs from '../components/SourceTabs.vue';

const store = usePlayerStore();
const jellyfinAlbums = computed(() => store.enabledProviders.includes('jellyfin') ? store.jellyfinLatestAlbums : []);
const subsonicAlbums = computed(() => store.enabledProviders.includes('subsonic') ? store.subsonicLatestAlbums : []);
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

const isLibraryEmpty = computed(() =>
  !historyLoading.value &&
  jellyfinAlbums.value.length === 0 &&
  subsonicAlbums.value.length === 0 &&
  store.favoritedPlaylists.length === 0 &&
  localSongs.value.length === 0 &&
  userAvailable.value.length === 0 &&
  history.value.length === 0,
);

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
    if (seq === historyRequestSeq) {
      history.value = res.data.history ?? [];
    }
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

watch(
  () => `${store.currentSong?.platform ?? ''}:${store.currentSong?.id ?? ''}`,
  (key, prevKey) => {
    if (!key || key === ':' || key === prevKey) return;
    if (store.activeBotId) void fetchHistory(store.activeBotId);
    if (localAudioEnabled.value) void fetchLocalSongs();
  },
);

onMounted(async () => {
  if (!store.activeBotId) {
    try {
      await store.fetchBots();
    } catch {
      // handled when session hydrates
    }
  }

  await store.fetchHomeData();
  await fetchLocalSongs();
});
</script>

<style lang="scss" scoped>
.history-link {
  display: inline-flex;
  align-items: center;
  margin-left: auto;
  font-size: 14px;
  font-weight: 500;
  color: var(--color-primary);
}

.page-title {
  font-size: var(--fs-hero);
  font-weight: var(--fw-bold);
  margin-bottom: 24px;
}

.section {
  margin-bottom: 36px;
}

.section-title {
  font-size: var(--fs-hero);
  font-weight: var(--fw-bold);
  margin-bottom: 16px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.section-count {
  font-size: var(--fs-sm);
  font-weight: var(--fw-medium);
  color: var(--text-tertiary);
}

.playlist-grid {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 24px;

  @media (max-width: 1200px) { grid-template-columns: repeat(4, 1fr); }
  @media (max-width: 900px) { grid-template-columns: repeat(3, 1fr); }
}

.playlist-card {
  cursor: pointer;
  display: block;
  text-decoration: none;
  color: inherit;
}

.playlist-name {
  margin-top: 8px;
  font-size: var(--fs-sm);
  font-weight: var(--fw-medium);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.playlist-count {
  font-size: var(--fs-xs);
  color: var(--text-tertiary);
  margin-top: 2px;
}

.song-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.loading {
  text-align: center;
  padding: 40px;
  color: var(--text-secondary);
}

.empty {
  text-align: center;
  padding: 40px;
  color: var(--text-tertiary);
  font-size: var(--fs-body);
}

.empty-state {
  text-align: center;
  padding: 80px 20px;
  color: var(--text-tertiary);
  font-size: var(--fs-body);
}

.empty-icon {
  font-size: 48px;
  opacity: 0.3;
  margin-bottom: 16px;
}
</style>
