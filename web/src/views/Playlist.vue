<template>
  <div class="playlist-page">
    <button type="button" class="back-btn" @click="$router.back()">
      <Icon icon="mdi:arrow-left" />
      Back
    </button>

    <div v-if="loading" class="empty-state">Loading {{ kind }}...</div>

    <template v-else-if="playlist">
      <div class="playlist-hero">
        <CoverArt :url="playlist.coverUrl" :size="176" :radius="10" class="hero-art" />
        <div class="playlist-meta">
          <div class="playlist-kicker">
            <span class="source-dot" :class="`src-${platform}`" />
            <span>{{ PLATFORM_LABELS[platform] ?? platform }}</span>
            <span class="meta-sep">·</span>
            <span>{{ kind === 'album' ? 'Album' : 'Playlist' }}</span>
          </div>
          <h1 class="playlist-title"><bdi>{{ playlist.name }}</bdi></h1>
          <p v-if="playlist.description" class="playlist-desc"><bdi>{{ playlist.description }}</bdi></p>
          <div class="playlist-stats mono">
            {{ songs.length }} {{ songs.length === 1 ? 'track' : 'tracks' }}
          </div>
          <div class="playlist-actions">
            <button v-if="canPlayAll" type="button" class="btn btn-accent" @click="playAll">
              <Icon icon="mdi:play" />
              Play all
            </button>
            <button
              v-if="kind === 'playlist' && !isGuest"
              type="button"
              class="btn btn-secondary"
              :class="{ favorited }"
              @click="toggleFavorite"
            >
              <Icon :icon="favorited ? 'mdi:heart' : 'mdi:heart-outline'" />
              {{ favorited ? 'Favorited' : 'Favorite' }}
            </button>
          </div>
        </div>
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
          v-for="(song, i) in songs"
          :key="`${song.platform}-${song.id}-${i}`"
          :song="song"
          :index="i + 1"
          :active="store.currentSong?.id === song.id && store.currentSong?.platform === song.platform"
          @play="store.playSong(song)"
          @playNext="store.playNextSong(song)"
          @add="store.addSong(song)"
        />
      </div>
    </template>

    <div v-else class="empty-state">
      {{ kind === 'album' ? 'Album' : 'Playlist' }} not found or failed to load.
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { Icon } from '@iconify/vue';
import axios from 'axios';
import { usePlayerStore, type Platform, type Song } from '../stores/player.js';
import { useSession } from '../composables/useSession.js';
import { PLATFORM_LABELS } from '../utils/trackDisplay.js';
import CoverArt from '../components/CoverArt.vue';
import SongCard from '../components/SongCard.vue';

const store = usePlayerStore();
const route = useRoute();
const { guestCan, isGuest } = useSession();

const canPlayAll = computed(() => store.canUsePlayback('player.control') || guestCan('playCollection'));

interface PlaylistDetail {
  id: string;
  name: string;
  description: string;
  coverUrl: string;
  songCount: number;
}

const kind = computed(() => (route.meta.kind as string) ?? 'playlist');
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

  const detailUrl =
    currentKind === 'album'
      ? `/api/music/album/${encodedId}/detail`
      : `/api/music/playlist/${encodedId}/detail`;
  const songsUrl =
    currentKind === 'album'
      ? `/api/music/album/${encodedId}`
      : `/api/music/playlist/${encodedId}`;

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
    playlist.value = {
      id,
      name: currentKind === 'album' ? (songList[0]?.album || 'Album') : 'Playlist',
      description: '',
      coverUrl: songList[0]?.coverUrl ?? '',
      songCount: songList.length,
    };
  } else {
    playlist.value = null;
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
    if (fav) await store.removeFavorite(fav.id);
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
.playlist-page {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.back-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-secondary);
  width: fit-content;

  &:hover {
    color: var(--text-primary);
  }
}

.playlist-hero {
  display: flex;
  align-items: center;
  gap: 24px;

  @media (max-width: 768px) {
    flex-direction: column;
    align-items: flex-start;
    gap: 16px;
  }
}

.hero-art {
  box-shadow: var(--shadow-art);
}

.playlist-meta {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.playlist-kicker {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-secondary);
}

.playlist-title {
  font-size: 26px;
  font-weight: 600;
  margin: 0;
  line-height: 1.25;
}

.playlist-desc {
  font-size: 13px;
  color: var(--text-secondary);
  margin: 0;
  max-width: 600px;
}

.playlist-stats {
  font-size: 12px;
  color: var(--text-muted);
}

.playlist-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 4px;
}

.favorited {
  color: var(--accent-ink);
  border-color: var(--accent-border);
}
</style>
