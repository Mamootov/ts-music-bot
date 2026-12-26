<template>
  <div class="home">
    <!-- Search Bar -->
    <div class="search-bar" @click="$router.push('/search')">
      <Icon icon="mdi:magnify" class="search-icon" />
      <span class="search-placeholder">Search YouTube, SoundCloud, or paste a stream URL...</span>
    </div>

    <!-- Now Playing -->
    <section v-if="store.currentSong" class="section">
      <h2 class="section-title">Now Playing</h2>
      <div class="now-playing">
        <CoverArt :url="store.currentSong.coverUrl" :size="80" :radius="10" :show-shadow="true" />
        <div class="now-playing-info">
          <div class="now-playing-name">{{ store.currentSong.name }}</div>
          <div class="now-playing-artist">{{ store.currentSong.artist }}{{ store.currentSong.album ? ` · ${store.currentSong.album}` : '' }}</div>
        </div>
      </div>
    </section>

    <!-- Active Sources Overview -->
    <section v-if="visibleSources.length > 0" class="section">
      <h2 class="section-title">Audio Sources</h2>
      <div class="sources-grid">
        <div
          v-for="src in visibleSources"
          :key="src.platform"
          class="source-status-card"
          @click="$router.push({ path: '/search', query: { platform: src.platform } })"
        >
          <div class="source-status-head">
            <span class="source-badge" :class="`badge-${src.platform}`">{{ labelFor(src.platform) }}</span>
            <span class="source-dot" :class="{ ready: src.available }" />
          </div>
          <div class="source-status-msg">{{ src.statusMessage }}</div>
        </div>
      </div>
    </section>

    <!-- Self-hosted recently added albums -->
    <section v-for="section in latestAlbumSections" :key="section.platform" class="section">
      <h2 class="section-title">{{ section.title }}</h2>
      <div class="playlist-grid">
        <RouterLink
          v-for="al in section.albums"
          :key="al.id"
          :to="{ name: 'album', params: { id: al.id }, query: { platform: section.platform } }"
          class="playlist-card hover-scale"
        >
          <CoverArt :url="al.coverUrl" :size="160" :radius="10" :show-shadow="true" />
          <div class="playlist-name">{{ al.name }}</div>
          <div class="playlist-count">{{ al.artist }}</div>
        </RouterLink>
      </div>
    </section>

    <!-- Jellyfin: Most Played -->
    <section class="section" v-if="store.jellyfinMostPlayed.length > 0">
      <h2 class="section-title">Most Played</h2>
      <div class="daily-grid">
        <div
          v-for="song in store.jellyfinMostPlayed"
          :key="song.id"
          class="daily-card hover-scale"
          @click="store.playSong(song)"
        >
          <CoverArt :url="song.coverUrl" :size="120" :radius="10" :show-shadow="true" />
          <div class="daily-name">{{ song.name }}</div>
          <div class="daily-artist">{{ song.artist }}</div>
        </div>
      </div>
    </section>

    <!-- Jellyfin: Favorite Tracks -->
    <section class="section" v-if="store.jellyfinFavorites.length > 0">
      <h2 class="section-title">
        <Icon icon="mdi:star" style="color: var(--brand-jellyfin)" />
        Jellyfin Favorites
      </h2>
      <div class="daily-grid">
        <div
          v-for="song in store.jellyfinFavorites"
          :key="song.id"
          class="daily-card hover-scale"
          @click="store.playSong(song)"
        >
          <CoverArt :url="song.coverUrl" :size="120" :radius="10" :show-shadow="true" />
          <div class="daily-name">{{ song.name }}</div>
          <div class="daily-artist">{{ song.artist }}</div>
        </div>
      </div>
    </section>

    <!-- Jellyfin: Genres -->
    <section class="section" v-if="store.jellyfinGenres.length > 0">
      <h2 class="section-title">Genres</h2>
      <div class="genre-chips">
        <button
          v-for="g in store.jellyfinGenres"
          :key="g.id"
          class="genre-chip"
          @click="store.playJellyfinGenre(g.id)"
        >
          <Icon icon="mdi:music-note" />
          {{ g.name }}
        </button>
      </div>
    </section>

    <!-- Favorited Playlists -->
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

    <!-- User Playlists (Jellyfin / Subsonic) -->
    <section class="section" v-if="userAvailable.length > 0">
      <h2 class="section-title">
        My Playlists
        <span v-if="currentUserPlaylists.length > 0" class="section-count">{{ currentUserPlaylists.length }}</span>
        <SourceTabs :model-value="userSourceSafe" @update:model-value="userSource = $event" :sources="userAvailable" />
      </h2>
      <div class="playlist-grid">
        <RouterLink
          v-for="pl in visibleUserPlaylists"
          :key="pl.id"
          :to="`/playlist/${encodeURIComponent(pl.id)}?platform=${pl.platform}`"
          class="playlist-card hover-scale"
        >
          <CoverArt :url="pl.coverUrl" :size="160" :radius="10" :show-shadow="true" />
          <div class="playlist-name">{{ pl.name }}</div>
          <div class="playlist-count">{{ pl.songCount }} tracks</div>
        </RouterLink>
      </div>
      <button
        v-if="currentUserPlaylists.length > USER_PLAYLIST_LIMIT"
        class="expand-btn"
        @click="userPlaylistsExpanded = !userPlaylistsExpanded"
      >
        <Icon :icon="userPlaylistsExpanded ? 'mdi:chevron-up' : 'mdi:chevron-down'" />
        {{ userPlaylistsExpanded ? 'Show less' : `Show all ${currentUserPlaylists.length} playlists` }}
      </button>
    </section>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue';
import { RouterLink } from 'vue-router';
import { Icon } from '@iconify/vue';
import { usePlayerStore, type Source } from '../stores/player.js';
import { loadTabSource, saveTabSource } from '../stores/sourceTabs.js';
import CoverArt from '../components/CoverArt.vue';
import SourceTabs from '../components/SourceTabs.vue';

const store = usePlayerStore();
const USER_PLAYLIST_LIMIT = 20;
const userPlaylistsExpanded = ref(false);

const SOURCE_LABELS: Record<string, string> = {
  youtube: 'YouTube',
  soundcloud: 'SoundCloud',
  stream: 'Direct Stream',
  local: 'Local Audio',
  jellyfin: 'Jellyfin',
  subsonic: 'Subsonic',
};

function labelFor(platform: string): string {
  return SOURCE_LABELS[platform] ?? platform;
}

const enabled = (p: string) => store.enabledProviders.includes(p);

const visibleSources = computed(() =>
  store.providerStatuses.filter((s) => s.enabled),
);

const latestAlbumSections = computed(() => [
  { platform: 'jellyfin', title: 'Recently Added (Jellyfin)', albums: store.jellyfinLatestAlbums },
  { platform: 'subsonic', title: 'Recently Added (Subsonic)', albums: store.subsonicLatestAlbums },
].filter(({ platform, albums }) => enabled(platform) && albums.length > 0));

const userAvailable = computed<Source[]>(() => store.availableSources);
const userSource = ref<Source>(loadTabSource('home.user', 'jellyfin'));
watch(userSource, (v) => saveTabSource('home.user', v));

const userSourceSafe = computed<Source>(() =>
  userAvailable.value.includes(userSource.value)
    ? userSource.value
    : userAvailable.value[0] ?? 'jellyfin',
);

const currentUserPlaylists = computed(() => store.userPlaylists[userSourceSafe.value] ?? []);
const visibleUserPlaylists = computed(() =>
  userPlaylistsExpanded.value
    ? currentUserPlaylists.value
    : currentUserPlaylists.value.slice(0, USER_PLAYLIST_LIMIT),
);

onMounted(() => {
  store.fetchHomeData();
});
</script>

<style lang="scss" scoped>
.search-bar {
  display: flex;
  align-items: center;
  padding: 12px 20px;
  background: var(--bg-card);
  border-radius: var(--radius-md);
  margin-bottom: 32px;
  cursor: pointer;
  transition: background var(--transition-fast);

  &:hover { background: var(--hover-bg); }
}

.search-icon {
  font-size: 20px;
  opacity: 0.4;
  margin-right: 12px;
}

.search-placeholder {
  opacity: 0.45;
  font-size: 14px;
}

.section {
  margin-bottom: 36px;

  @media (max-width: 768px) {
    margin-bottom: 28px;
  }
}

.section-title {
  font-size: 22px;
  font-weight: 700;
  margin-bottom: 16px;
  display: flex;
  align-items: center;
  gap: 8px;

  @media (max-width: 768px) {
    font-size: 18px;
    margin-bottom: 12px;
  }
}

.section-count {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-tertiary);
}

.sources-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 14px;
}

.source-status-card {
  padding: 14px 16px;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background var(--transition-fast), border-color var(--transition-fast);

  &:hover {
    background: var(--hover-bg);
    border-color: var(--color-primary);
  }
}

.source-status-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
}

.source-badge {
  font-size: 12px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  background: var(--hover-bg);
}

.badge-youtube { background: var(--brand-youtube-12); color: var(--brand-youtube); }
.badge-soundcloud { background: var(--brand-soundcloud-12); color: var(--brand-soundcloud); }
.badge-stream { background: var(--brand-stream-12); color: var(--brand-stream); }
.badge-local { background: var(--color-primary-10); color: var(--color-primary); }
.badge-jellyfin { background: var(--brand-jellyfin-12); color: var(--brand-jellyfin); }
.badge-subsonic { background: var(--brand-subsonic-12); color: var(--brand-subsonic); }

.source-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--text-tertiary);

  &.ready {
    background: var(--color-online);
  }
}

.source-status-msg {
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.4;
}

.expand-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: 100%;
  padding: 10px;
  margin-top: 12px;
  background: var(--bg-card);
  border-radius: var(--radius-md);
  font-size: 13px;
  font-weight: 500;
  color: var(--text-secondary);
  transition: all var(--transition-fast);

  &:hover {
    background: var(--hover-bg);
    color: var(--color-primary);
  }
}

.now-playing {
  display: flex;
  align-items: center;
  gap: 20px;
  padding: 20px;
  background: var(--bg-card);
  border-radius: var(--radius-lg);
}

.now-playing-name {
  font-size: 17px;
  font-weight: 600;
  margin-bottom: 4px;
}

.now-playing-artist {
  font-size: 13px;
  color: var(--text-secondary);
}

.daily-grid {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 20px;

  @media (max-width: 1200px) { grid-template-columns: repeat(4, 1fr); }
  @media (max-width: 900px) { grid-template-columns: repeat(3, 1fr); }
  @media (max-width: 768px) { grid-template-columns: repeat(3, 1fr); gap: 14px; }
}

.daily-card {
  cursor: pointer;
  min-width: 0;
}

.daily-name {
  margin-top: 8px;
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.daily-artist {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.playlist-grid {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 24px;

  @media (max-width: 1200px) { grid-template-columns: repeat(4, 1fr); }
  @media (max-width: 900px) { grid-template-columns: repeat(3, 1fr); }
  @media (max-width: 768px) { grid-template-columns: repeat(3, 1fr); gap: 14px; }
}

.playlist-card {
  cursor: pointer;
  display: block;
  text-decoration: none;
  color: inherit;
}

.playlist-name {
  margin-top: 8px;
  font-size: 13px;
  font-weight: 500;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.playlist-count {
  font-size: 12px;
  color: var(--text-tertiary);
  margin-top: 2px;
}

.genre-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.genre-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 16px;
  background: var(--bg-card);
  border-radius: 999px;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-secondary);
  cursor: pointer;
  transition: all var(--transition-fast);

  &:hover {
    color: var(--brand-jellyfin);
    background: var(--brand-jellyfin-12);
  }
}
</style>
