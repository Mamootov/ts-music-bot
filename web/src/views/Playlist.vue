<template>
  <div class="playlist-page">
    <button class="back-btn" @click="$router.back()">
      <Icon icon="mdi:arrow-left" />
      Back
    </button>
    <div v-if="loading" class="loading">Loading...</div>

    <template v-else-if="playlist">
      <!-- Hero Header -->
      <div class="playlist-hero">
        <CoverArt :url="playlist.coverUrl" :size="200" :radius="14" :show-shadow="true" />
        <div class="playlist-meta">
          <h1 class="playlist-title">{{ playlist.name }}</h1>
          <p class="playlist-desc" v-if="playlist.description">{{ playlist.description }}</p>
          <div class="playlist-stats">
            {{ songs.length }} {{ songs.length === 1 ? 'track' : 'tracks' }}
          </div>
          <div class="playlist-actions">
            <button v-if="canPlayAll" class="play-all-btn" @click="playAll">
              <Icon icon="mdi:play" />
              Play All
            </button>
            <button
              v-if="kind === 'playlist'"
              class="fav-btn"
              :class="{ favorited }"
              @click="toggleFavorite"
            >
              <Icon :icon="favorited ? 'mdi:heart' : 'mdi:heart-outline'" />
              {{ favorited ? 'Favorited' : 'Favorite' }}
            </button>
          </div>
        </div>
      </div>

      <!-- Song List -->
      <div class="song-list">
        <SongCard
          v-for="(song, i) in songs"
          :key="song.id"
          :song="song"
          :index="i + 1"
          :active="store.currentSong?.id === song.id"
          @play="store.playSong(song)"
          @playNext="store.playNextSong(song)"
          @add="store.addSong(song)"
        />
      </div>
    </template>

    <div v-else class="loading">{{ kind === 'album' ? 'Album' : 'Playlist' }} not found or failed to load</div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { useRoute } from 'vue-router';
import { Icon } from '@iconify/vue';
import axios from 'axios';
import { usePlayerStore, type Platform, type Song } from '../stores/player.js';
import { useSession } from '../composables/useSession.js';
import CoverArt from '../components/CoverArt.vue';
import SongCard from '../components/SongCard.vue';

const store = usePlayerStore();
const route = useRoute();
const { guestCan } = useSession();

// "Play all" loads + plays the whole collection (clears the queue). Members
// need player.control; guests need the playCollection flag (issue #103).
const canPlayAll = computed(() => store.canUsePlayback('player.control') || guestCan('playCollection'));

// Song type imported above.

interface PlaylistDetail {
  id: string;
  name: string;
  description: string;
  coverUrl: string;
  songCount: number;
}

const kind = computed(() => (route.meta.kind as string) ?? 'playlist'); // 'playlist' | 'album'
const rawId = computed(() => String(route.params.id ?? ''));
const platform = computed(() => ((route.query.platform as string) || 'youtube') as Platform);

const playlist = ref<PlaylistDetail | null>(null);
const songs = ref<Song[]>([]);
const loading = ref(true);
const favorited = computed(() => kind.value === 'playlist' && store.isFavorited(rawId.value, platform.value));

let loadSeq = 0;

async function playAll() {
  if (kind.value === 'album') {
    await store.playAlbum(rawId.value, platform.value);
  } else {
    await store.playPlaylist(rawId.value, platform.value);
  }
}

async function loadCollection() {
  const seq = ++loadSeq;
  const id = rawId.value;
  const encodedId = encodeURIComponent(id);
  const plat = platform.value;
  const currentKind = kind.value;

  loading.value = true;
  playlist.value = null;
  songs.value = [];

  if (!id) {
    loading.value = false;
    return;
  }

  const detailUrl = currentKind === 'album'
    ? `/api/music/album/${encodedId}/detail`
    : `/api/music/playlist/${encodedId}/detail`;
  const songsUrl = currentKind === 'album'
    ? `/api/music/album/${encodedId}`
    : `/api/music/playlist/${encodedId}`;

  // allSettled so we still show tracks if the optional detail call 404s.
  const [detailRes, songsRes] = await Promise.allSettled([
    axios.get(detailUrl, { params: { platform: plat } }),
    axios.get(songsUrl, { params: { platform: plat } }),
  ]);

  if (seq !== loadSeq) return;

  const detail = detailRes.status === 'fulfilled' ? detailRes.value.data?.playlist : null;
  const songList = songsRes.status === 'fulfilled' ? (songsRes.value.data?.songs ?? []) : [];

  if (detail) {
    playlist.value = detail;
  } else if (songList.length > 0) {
    const fallbackName = currentKind === 'album'
      ? (songList[0]?.album || 'Album')
      : 'Playlist';
    playlist.value = {
      id,
      name: fallbackName,
      description: '',
      coverUrl: songList[0]?.coverUrl ?? '',
      songCount: songList.length,
    };
  } else {
    playlist.value = null;
    if (detailRes.status === 'rejected') {
      console.error('Failed to load detail:', (detailRes.reason as any)?.response?.status, (detailRes.reason as any)?.message);
    }
  }
  songs.value = songList;
  loading.value = false;
}

watch([rawId, platform, kind], () => {
  void loadCollection();
}, { immediate: true });

async function toggleFavorite() {
  const id = rawId.value;
  const plat = platform.value;
  if (favorited.value) {
    const fav = store.favoritedPlaylists.find((f) => f.playlistId === id && f.platform === plat);
    if (fav) {
      await store.removeFavorite(fav.id);
    }
  } else {
    await store.addFavorite({
      platform: plat,
      playlistId: id,
      name: playlist.value?.name ?? 'Untitled Playlist',
      coverUrl: playlist.value?.coverUrl ?? '',
      songCount: songs.value.length,
    });
  }
}
</script>

<style lang="scss" scoped>
.back-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  opacity: 0.7;
  margin-bottom: 16px;
  transition: opacity var(--transition-fast);
  &:hover { opacity: 1; }
}

.playlist-hero {
  display: flex;
  gap: 32px;
  margin-bottom: 36px;
}

.playlist-meta {
  display: flex;
  flex-direction: column;
  justify-content: center;
}

.playlist-title {
  font-size: 28px;
  font-weight: 800;
  margin-bottom: 8px;
}

.playlist-desc {
  font-size: 13px;
  color: var(--text-secondary);
  margin-bottom: 8px;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.playlist-stats {
  font-size: 12px;
  color: var(--text-tertiary);
  margin-bottom: 16px;
}

.play-all-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 28px;
  background: var(--color-primary);
  color: var(--color-on-primary);
  border-radius: var(--radius-lg);
  font-size: 14px;
  font-weight: 600;
  width: fit-content;
  transition: transform var(--transition-fast);

  &:hover { transform: scale(1.04); }
  &:active { transform: scale(0.96); }
}

.playlist-actions {
  display: flex;
  align-items: center;
  gap: 12px;
}

.fav-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 20px;
  background: transparent;
  color: var(--text-secondary);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-lg);
  font-size: 14px;
  font-weight: 500;
  transition: all var(--transition-fast);
  cursor: pointer;

  &:hover {
    color: var(--color-primary);
    border-color: var(--color-primary);
    background: var(--color-primary-8);
  }

  &.favorited {
    color: #e74c3c;
    border-color: #e74c3c;
    background: rgba(231, 76, 60, 0.08);

    &:hover {
      background: rgba(231, 76, 60, 0.15);
    }
  }
}

.song-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.loading {
  text-align: center;
  padding: 60px;
  color: var(--text-secondary);
}
</style>
