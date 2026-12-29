<template>
  <div class="artist-page">
    <button type="button" class="back-btn" @click="$router.back()">
      <Icon icon="mdi:arrow-left" />
      Back
    </button>

    <div v-if="loading" class="empty-state">Loading...</div>

    <template v-else-if="artist">
      <div class="artist-hero">
        <div class="artist-portrait-wrap">
          <img
            v-if="artist.avatarUrl"
            class="artist-portrait"
            :src="artist.avatarUrl"
            :alt="artist.name"
            referrerpolicy="no-referrer"
          />
          <div v-else class="artist-portrait artist-portrait-fallback">
            <Icon icon="mdi:account-music-outline" />
          </div>
        </div>
        <div class="artist-meta">
          <div class="artist-platform">
            <span class="source-dot" :class="`src-${platform}`" />
            <span>{{ platformLabel }}</span>
          </div>
          <h1 class="artist-title"><bdi>{{ artist.name }}</bdi></h1>
          <div v-if="artist.aliases?.length" class="artist-aliases">
            <bdi>{{ artist.aliases.join(' / ') }}</bdi>
          </div>
          <div class="artist-stats mono">
            <span v-if="hotSongs.length">{{ songSectionLabel }}: {{ hotSongs.length }}</span>
            <span v-if="albums.length">{{ albums.length }} albums</span>
            <span v-if="artist.songCount">{{ artist.songCount }} total tracks</span>
          </div>
          <p v-if="artist.description" class="artist-desc"><bdi>{{ artist.description }}</bdi></p>
          <div class="artist-actions">
            <button
              v-if="canPlayAll"
              type="button"
              class="btn btn-accent"
              :disabled="!artist"
              title="Play artist tracks"
              @click="playAll"
            >
              <Icon icon="mdi:play" />
              Play
            </button>
            <button
              v-if="canShuffle"
              type="button"
              class="btn btn-secondary"
              :disabled="!artist"
              title="Shuffle artist tracks"
              @click="shuffleAll"
            >
              <Icon icon="mdi:shuffle" />
              Shuffle
            </button>
          </div>
        </div>
      </div>

      <section v-if="hotSongs.length" class="section">
        <h2 class="section-title">{{ songSectionLabel }}</h2>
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
            v-for="(song, i) in visibleSongs"
            :key="song.id"
            :song="song"
            :index="i + 1"
            :active="store.currentSong?.id === song.id"
            @play="store.playSong(song)"
            @playNext="store.playNextSong(song)"
            @add="store.addSong(song)"
          />
        </div>
        <button v-if="hotSongs.length > visibleCount" type="button" class="btn btn-sm btn-secondary more-btn" @click="expanded = true">
          Show all {{ hotSongs.length }} tracks
        </button>
      </section>

      <section v-if="albums.length" class="section">
        <h2 class="section-title">Albums</h2>
        <div class="album-row">
          <RouterLink
            v-for="al in albums"
            :key="al.id"
            :to="`/album/${encodeURIComponent(al.id)}?platform=${al.platform}`"
            class="album-card hover-scale"
          >
            <CoverArt :url="al.coverUrl" :size="150" :radius="8" />
            <div class="album-name"><bdi>{{ al.name }}</bdi></div>
            <div v-if="al.songCount" class="album-sub">{{ al.songCount }} tracks</div>
          </RouterLink>
        </div>
      </section>
    </template>

    <div v-else class="empty-state">Artist not found or failed to load.</div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import { Icon } from '@iconify/vue';
import axios from 'axios';
import { usePlayerStore, type Platform, type Song } from '../stores/player.js';
import { useSession } from '../composables/useSession.js';
import CoverArt from '../components/CoverArt.vue';
import SongCard from '../components/SongCard.vue';

interface ArtistDetail {
  id: string;
  name: string;
  avatarUrl: string;
  aliases?: string[];
  songCount?: number;
  albumCount?: number;
  platform: string;
  description?: string;
}

interface Album {
  id: string;
  name: string;
  artist: string;
  coverUrl: string;
  songCount?: number;
  platform: string;
}

/** Hot songs shown before the "Show all" expander. */
const HOT_SONG_PREVIEW = 10;

const store = usePlayerStore();
const route = useRoute();
const { guestCan } = useSession();

const canPlayAll = computed(() => store.canUsePlayback('player.control') || guestCan('playCollection'));
const canShuffle = computed(
  () => canPlayAll.value && (store.canUsePlayback('player.control') || guestCan('playMode')),
);

const artist = ref<ArtistDetail | null>(null);
const hotSongs = ref<Song[]>([]);
const albums = ref<Album[]>([]);
const loading = ref(true);
const expanded = ref(false);
let artistRequest = 0;

const platform = computed(() => ((route.query.platform as string) || 'subsonic') as Platform);
const isSubsonic = computed(() => platform.value === 'subsonic');
const platformLabel = computed(() => {
  const labels: Record<string, string> = {
    youtube: 'YouTube',
    soundcloud: 'SoundCloud',
    stream: 'Direct Stream',
    local: 'Local Audio',
    jellyfin: 'Jellyfin',
    subsonic: 'Subsonic',
  };
  return labels[platform.value] ?? platform.value;
});
const songSectionLabel = computed(() => (isSubsonic.value ? 'Tracks' : 'Top Tracks'));

const visibleCount = computed(() =>
  expanded.value ? hotSongs.value.length : Math.min(HOT_SONG_PREVIEW, hotSongs.value.length),
);
const visibleSongs = computed(() => hotSongs.value.slice(0, visibleCount.value));

function artistId(): string {
  return route.params.id as string;
}

async function playAll() {
  await store.playArtist(artistId(), platform.value);
}

async function shuffleAll() {
  if (!canShuffle.value) return;
  try {
    await store.setMode('random');
    await store.playArtist(artistId(), platform.value);
  } catch (err: any) {
    store.notify(
      err?.response?.status === 403 ? 'No permission to switch to shuffle mode' : 'Failed to enable shuffle mode',
      'error',
    );
  }
}

async function loadArtist() {
  const request = ++artistRequest;
  loading.value = true;
  artist.value = null;
  hotSongs.value = [];
  albums.value = [];
  expanded.value = false;
  try {
    const res = await axios.get(`/api/music/artist/${encodeURIComponent(artistId())}`, {
      params: { platform: platform.value },
    });
    if (request !== artistRequest) return;
    artist.value = res.data?.artist ?? null;
    hotSongs.value = res.data?.songs ?? [];
    albums.value = res.data?.albums ?? [];
  } catch {
    if (request !== artistRequest) return;
    artist.value = null;
  } finally {
    if (request === artistRequest) loading.value = false;
  }
}

onMounted(loadArtist);
watch(() => `${route.params.id}|${route.query.platform ?? ''}`, loadArtist);
</script>

<style lang="scss" scoped>
.artist-page {
  display: flex;
  flex-direction: column;
  gap: 24px;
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

.artist-hero {
  display: flex;
  align-items: center;
  gap: 28px;

  @media (max-width: 768px) {
    flex-direction: column;
    align-items: flex-start;
    gap: 16px;
  }
}

.artist-portrait {
  width: 156px;
  height: 156px;
  border-radius: 50%;
  object-fit: cover;
  border: 1px solid var(--border-default);
  box-shadow: var(--shadow-art);
}

.artist-portrait-fallback {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 64px;
  color: var(--text-muted);
  background: var(--bg-surface);
}

.artist-meta {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.artist-platform {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-secondary);
}

.artist-title {
  font-size: 28px;
  font-weight: 600;
  margin: 0;
  line-height: 1.25;
}

.artist-aliases {
  font-size: 13px;
  color: var(--text-secondary);
}

.artist-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 12px;
  color: var(--text-muted);
}

.artist-desc {
  font-size: 13px;
  color: var(--text-secondary);
  margin: 4px 0 0;
  max-width: 640px;
}

.artist-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 6px;
}

.more-btn {
  width: fit-content;
}

.album-row {
  display: flex;
  gap: 16px;
  overflow-x: auto;
  padding-bottom: 6px;
}

.album-card {
  flex: 0 0 auto;
  width: 150px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.album-name {
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.album-sub {
  font-size: 12px;
  color: var(--text-muted);
}
</style>
