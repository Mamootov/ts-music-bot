<template>
  <div class="deck-page">
    <!-- Now Playing Hero -->
    <section v-if="currentSong" class="np-hero" aria-label="Now playing">
      <div class="np-cover">
        <CoverArt :url="currentSong.coverUrl" :size="112" :radius="8" />
        <button
          v-if="canTransport"
          type="button"
          class="np-cover-play"
          :aria-label="store.isPlaying ? 'Pause' : 'Play'"
          @click="togglePlay"
        >
          <span class="circle-play">
            <Icon :icon="store.isPlaying ? 'mdi:pause' : 'mdi:play'" />
          </span>
        </button>
      </div>

      <div class="np-body">
        <div class="np-kicker">
          <span class="status-dot" :class="store.isPlaying ? 'online' : 'paused'" />
          <span class="meta-keep">{{ store.isPlaying ? 'On air' : 'Paused' }}</span>
          <template v-if="activeBot?.channelName || activeBot?.name">
            <span class="meta-sep">·</span>
            <span class="meta-trunc">
              <bdi>{{ activeBot.channelName ? `#${activeBot.channelName}` : activeBot.name }}</bdi>
            </span>
          </template>
          <span class="meta-sep">·</span>
          <span class="source-tag">
            <span class="source-dot" :class="currentSource.dotClass" />
            <span>{{ currentSource.label }}</span>
          </span>
        </div>

        <h1 class="np-title" :title="currentSong.name">
          <bdi>{{ currentSong.name }}</bdi>
        </h1>

        <div class="np-artist">
          <span class="meta-trunc"><bdi>{{ currentSong.artist || 'Unknown artist' }}</bdi></span>
          <template v-if="currentSong.album">
            <span class="meta-sep">·</span>
            <span class="meta-trunc"><bdi>{{ currentSong.album }}</bdi></span>
          </template>
        </div>

        <div class="np-meta-row">
          <span v-if="currentSource.routeNote">{{ currentSource.routeNote }}</span>
          <span v-if="currentSong.requestedBy">
            Requested by <bdi>{{ currentSong.requestedBy }}</bdi>
          </span>
          <span class="mono">
            {{ queueCount }} {{ queueCount === 1 ? 'track' : 'tracks' }} in queue
          </span>
        </div>
      </div>

      <div class="np-actions">
        <button
          v-if="!session.isGuest.value"
          type="button"
          class="icon-btn"
          :class="{ liked: currentLiked }"
          :title="currentLiked ? 'Remove from favorites' : 'Save to favorites'"
          :aria-label="currentLiked ? 'Remove from favorites' : 'Save to favorites'"
          @click="store.toggleFavoriteTrack(currentSong)"
        >
          <Icon :icon="currentLiked ? 'mdi:heart' : 'mdi:heart-outline'" />
        </button>
        <button
          type="button"
          class="btn btn-sm btn-secondary"
          @click="store.openRailTab('lyrics')"
        >
          <Icon icon="mdi:microphone-variant" />
          Lyrics
        </button>
        <button
          v-if="canSkip"
          type="button"
          class="btn btn-sm btn-secondary"
          @click="store.next()"
        >
          <Icon icon="mdi:skip-next" />
          Skip
        </button>
      </div>
    </section>

    <!-- Calm Idle Hero when nothing is playing -->
    <section v-else class="idle-hero">
      <div class="idle-hero-body">
        <div class="np-kicker">
          <span class="status-dot" :class="activeBot?.connected ? '' : 'offline'" />
          <span v-if="activeBot">
            <bdi>{{ activeBot.name }}</bdi>
            <template v-if="activeBot.channelName"> · #{{ activeBot.channelName }}</template>
            · {{ activeBot.connected ? 'Idle' : 'Offline' }}
          </span>
          <span v-else>No bot configured</span>
        </div>
        <h1 class="idle-title">
          {{ activeBot ? (activeBot.connected ? 'Deck ready' : 'Bot is offline') : 'Welcome to TSMusicBot' }}
        </h1>
        <p class="idle-sub">
          Search across YouTube, SoundCloud, or your libraries above — or paste any Spotify, YouTube, SoundCloud, or radio URL.
        </p>
      </div>
      <div class="idle-actions">
        <button
          v-if="activeBot && !activeBot.connected && session.can('bot.manage')"
          type="button"
          class="btn btn-accent"
          :disabled="connectingBot"
          @click="connectActiveBot"
        >
          <Icon icon="mdi:power-plug-outline" />
          {{ connectingBot ? 'Connecting...' : 'Connect bot' }}
        </button>
        <button
          v-else-if="!activeBot && session.can('bot.manage')"
          type="button"
          class="btn btn-accent"
          @click="router.push('/settings')"
        >
          Configure a bot
        </button>
        <button type="button" class="btn btn-secondary" @click="focusSearch">
          <Icon icon="mdi:magnify" />
          Search or paste link
        </button>
      </div>
    </section>

    <!-- Spotify-style 2x3 Quick-Pick Grid -->
    <section v-if="quickPicks.length > 0" class="section">
      <div class="section-head">
        <h2 class="section-title">Quick picks</h2>
        <span class="section-meta">{{ quickPicks.length }} ready</span>
      </div>
      <div class="quick-grid">
        <div
          v-for="item in quickPicks"
          :key="item.key"
          class="quick-card"
          role="button"
          tabindex="0"
          @click="openQuickPick(item)"
          @keydown.enter.prevent="openQuickPick(item)"
        >
          <div class="quick-thumb">
            <img
              v-if="item.coverUrl"
              :src="item.coverUrl"
              alt=""
              loading="lazy"
              referrerpolicy="no-referrer"
            />
            <div v-else class="quick-thumb-fallback">
              <Icon :icon="item.icon" />
            </div>
          </div>
          <div class="quick-card-text">
            <div class="quick-card-title"><bdi>{{ item.title }}</bdi></div>
            <div class="quick-card-sub"><bdi>{{ item.subtitle }}</bdi></div>
          </div>
          <button
            v-if="item.onPlay"
            type="button"
            class="card-play"
            :aria-label="`Play ${item.title}`"
            @click.stop="item.onPlay()"
          >
            <Icon icon="mdi:play" />
          </button>
        </div>
      </div>
    </section>

    <!-- Active Sources Strip (when available) -->
    <section v-if="visibleSources.length > 0" class="section">
      <div class="quick-strip">
        <span class="quick-label">Sources</span>
        <button
          v-for="src in visibleSources"
          :key="src.platform"
          type="button"
          class="chip-btn"
          :title="src.statusMessage"
          @click="router.push({ path: '/search', query: { platform: src.platform } })"
        >
          <span class="source-dot" :class="`src-${src.platform}`" />
          <span>{{ PLATFORM_LABELS[src.platform] ?? src.platform }}</span>
          <span v-if="!src.available" class="chip-warn">Unavailable</span>
        </button>
      </div>
    </section>

    <!-- Recently Played Dense Track Table -->
    <section v-if="recentTracks.length > 0" class="section">
      <div class="section-head">
        <h2 class="section-title">Recently played</h2>
        <RouterLink to="/history" class="section-link">View history</RouterLink>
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
          v-for="(song, i) in recentTracks"
          :key="`recent-${song.platform}-${song.id}-${i}`"
          :song="song"
          :index="i + 1"
          :active="currentSong?.id === song.id && currentSong?.platform === song.platform"
          @play="store.playSong(song)"
          @playNext="store.playNextSong(song)"
          @add="store.addSong(song)"
        />
      </div>
    </section>

    <!-- Optional Self-Hosted Albums (Jellyfin / Subsonic) -->
    <section v-for="section in latestAlbumSections" :key="section.platform" class="section">
      <div class="section-head">
        <h2 class="section-title">{{ section.title }}</h2>
        <span class="section-meta">{{ section.albums.length }}</span>
      </div>
      <div class="media-grid">
        <RouterLink
          v-for="al in section.albums"
          :key="al.id"
          :to="{ name: 'album', params: { id: al.id }, query: { platform: section.platform } }"
          class="media-card hover-scale"
        >
          <CoverArt :url="al.coverUrl" :size="152" :radius="8" class="media-cover" />
          <div class="media-name"><bdi>{{ al.name }}</bdi></div>
          <div class="media-sub"><bdi>{{ al.artist }}</bdi></div>
        </RouterLink>
      </div>
    </section>

    <!-- Jellyfin Most Played -->
    <section v-if="store.jellyfinMostPlayed.length > 0" class="section">
      <div class="section-head">
        <h2 class="section-title">Most played (Jellyfin)</h2>
      </div>
      <div class="track-table">
        <SongCard
          v-for="(song, i) in store.jellyfinMostPlayed.slice(0, 8)"
          :key="`jf-most-${song.id}`"
          :song="song"
          :index="i + 1"
          :active="currentSong?.id === song.id"
          @play="store.playSong(song)"
          @playNext="store.playNextSong(song)"
          @add="store.addSong(song)"
        />
      </div>
    </section>

    <!-- Jellyfin Genres -->
    <section v-if="store.jellyfinGenres.length > 0" class="section">
      <div class="section-head">
        <h2 class="section-title">Genres</h2>
      </div>
      <div class="quick-strip">
        <button
          v-for="g in store.jellyfinGenres"
          :key="g.id"
          type="button"
          class="chip-btn"
          @click="store.playJellyfinGenre(g.id)"
        >
          <Icon icon="mdi:music-note-outline" />
          <bdi>{{ g.name }}</bdi>
        </button>
      </div>
    </section>

    <!-- Self-Hosted User Playlists (Jellyfin / Subsonic) -->
    <section v-if="userAvailable.length > 0 && currentUserPlaylists.length > 0" class="section">
      <div class="section-head">
        <h2 class="section-title">
          My playlists
          <SourceTabs
            :model-value="userSourceSafe"
            :sources="userAvailable"
            @update:model-value="userSource = $event"
          />
        </h2>
        <span class="section-meta">{{ currentUserPlaylists.length }}</span>
      </div>
      <div class="media-grid">
        <RouterLink
          v-for="pl in currentUserPlaylists.slice(0, 10)"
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
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import { usePlayerStore, type Platform, type Source } from '../stores/player.js';
import { useSession } from '../composables/useSession.js';
import { useSavedQueues } from '../composables/useSavedQueues.js';
import { loadTabSource, saveTabSource } from '../stores/sourceTabs.js';
import { PLATFORM_LABELS, sourceMeta } from '../utils/trackDisplay.js';
import CoverArt from '../components/CoverArt.vue';
import SongCard from '../components/SongCard.vue';
import SourceTabs from '../components/SourceTabs.vue';

interface QuickPickItem {
  key: string;
  title: string;
  subtitle: string;
  coverUrl: string;
  icon: string;
  to: string | { name: string; params?: Record<string, string>; query?: Record<string, string> };
  onPlay?: () => void;
}

const store = usePlayerStore();
const session = useSession();
const router = useRouter();
const savedQueuesApi = useSavedQueues();

const connectingBot = ref(false);

const activeBot = computed(() => store.activeBot);
const currentSong = computed(() => store.currentSong);
const queueCount = computed(() => Math.max(store.queue.length, activeBot.value?.queueSize ?? 0));
const canTransport = computed(
  () => store.canUsePlayback('player.control') || session.guestCan('transport'),
);
const canSkip = computed(
  () => store.canUsePlayback('player.control') || session.guestCan('skip'),
);
const canPlayCollection = computed(
  () => store.canUsePlayback('player.control') || session.guestCan('playCollection'),
);
const canReplaceQueue = computed(
  () => store.canUsePlayback('player.queue') && store.canUsePlayback('player.control'),
);

const currentLiked = computed(() =>
  currentSong.value ? store.isTrackFavorited(currentSong.value.id, currentSong.value.platform) : false,
);
const currentSource = computed(() =>
  currentSong.value
    ? sourceMeta(currentSong.value, activeBot.value?.resolvedPlatform)
    : { dotClass: '', label: '', routeNote: null },
);

const visibleSources = computed(() => store.providerStatuses.filter((s) => s.enabled));
const recentTracks = computed(() => store.recentHistory.slice(0, 8));

const latestAlbumSections = computed(() =>
  [
    { platform: 'jellyfin', title: 'Recently added (Jellyfin)', albums: store.jellyfinLatestAlbums },
    { platform: 'subsonic', title: 'Recently added (Subsonic)', albums: store.subsonicLatestAlbums },
  ].filter(({ platform, albums }) => store.enabledProviders.includes(platform) && albums.length > 0),
);

const userAvailable = computed<Source[]>(() => store.availableSources);
const userSource = ref<Source>(loadTabSource('home.user', 'jellyfin'));
watch(userSource, (v) => saveTabSource('home.user', v));
const userSourceSafe = computed<Source>(() =>
  userAvailable.value.includes(userSource.value)
    ? userSource.value
    : userAvailable.value[0] ?? 'jellyfin',
);
const currentUserPlaylists = computed(() => store.userPlaylists[userSourceSafe.value] ?? []);

const quickPicks = computed<QuickPickItem[]>(() => {
  const items: QuickPickItem[] = [];

  if (!session.isGuest.value && store.favoriteTracks.length > 0) {
    items.push({
      key: 'fav-tracks',
      title: 'Favorite tracks',
      subtitle: `${store.favoriteTracks.length} saved`,
      coverUrl: store.favoriteTracks[0]?.coverUrl ?? '',
      icon: 'mdi:heart',
      to: '/library',
    });
  }

  for (const q of savedQueuesApi.queues.value.slice(0, 3)) {
    items.push({
      key: `sq-${q.id}`,
      title: q.name,
      subtitle: `Saved queue · ${q.songCount} ${q.songCount === 1 ? 'track' : 'tracks'}`,
      coverUrl: '',
      icon: 'mdi:playlist-star',
      to: '/saved-queues',
      onPlay:
        canReplaceQueue.value && store.activeBotId
          ? async () => {
              try {
                const res = await savedQueuesApi.load(q.id, store.activeBotId!, 'replace');
                store.notify(
                  res.message || `Loaded "${q.name}" (${res.loaded} tracks)`,
                  res.ok === false ? 'error' : 'info',
                );
                void store.fetchQueue();
              } catch {
                store.notify('Failed to load saved queue', 'error');
              }
            }
          : undefined,
    });
  }

  for (const fav of store.favoritedPlaylists) {
    if (items.length >= 6) break;
    items.push({
      key: `fav-pl-${fav.id}`,
      title: fav.name,
      subtitle: `${PLATFORM_LABELS[fav.platform] ?? fav.platform} · ${fav.songCount} tracks`,
      coverUrl: fav.coverUrl,
      icon: 'mdi:playlist-music',
      to: `/playlist/${encodeURIComponent(fav.playlistId)}?platform=${fav.platform}`,
      onPlay: canPlayCollection.value
        ? () => void store.playPlaylist(fav.playlistId, fav.platform as Platform)
        : undefined,
    });
  }

  for (const sec of latestAlbumSections.value) {
    for (const al of sec.albums) {
      if (items.length >= 6) break;
      items.push({
        key: `al-${sec.platform}-${al.id}`,
        title: al.name,
        subtitle: al.artist || PLATFORM_LABELS[sec.platform] || sec.platform,
        coverUrl: al.coverUrl,
        icon: 'mdi:album',
        to: { name: 'album', params: { id: al.id }, query: { platform: sec.platform } },
        onPlay: canPlayCollection.value
          ? () => void store.playAlbum(al.id, sec.platform as Platform)
          : undefined,
      });
    }
  }

  return items.slice(0, 6);
});

function openQuickPick(item: QuickPickItem) {
  void router.push(item.to);
}

function togglePlay() {
  if (store.isPlaying) void store.pause();
  else void store.resume();
}

function focusSearch() {
  window.dispatchEvent(new CustomEvent('tsmb:focus-omnibar'));
}

async function connectActiveBot() {
  if (!activeBot.value || connectingBot.value) return;
  connectingBot.value = true;
  try {
    await store.startBotInstance(activeBot.value.id);
    await store.fetchBots();
  } catch (err: any) {
    store.notify(err?.response?.data?.error || 'Failed to connect bot', 'error');
  } finally {
    connectingBot.value = false;
  }
}

onMounted(async () => {
  void store.fetchHomeData();
  if (store.activeBotId) void store.fetchRecentHistory(store.activeBotId);
  if (store.savedQueuesEnabled && !session.isGuest.value) {
    void savedQueuesApi.list();
  }
});

watch(
  () => store.savedQueuesEnabled,
  (enabled) => {
    if (enabled && !session.isGuest.value) void savedQueuesApi.list();
  },
);
</script>

<style lang="scss" scoped>
.deck-page {
  display: flex;
  flex-direction: column;
  gap: 28px;
}

.np-hero {
  display: grid;
  grid-template-columns: 112px minmax(0, 1fr) auto;
  align-items: center;
  gap: 24px;
  padding: 6px 0 4px;
}

.np-cover {
  width: 112px;
  height: 112px;
  border-radius: var(--r-md);
  overflow: hidden;
  box-shadow: var(--shadow-art);
  position: relative;
  flex-shrink: 0;

  &:hover .np-cover-play,
  &:focus-within .np-cover-play {
    opacity: 1;
  }
}

.np-cover-play {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.36);
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transition: opacity var(--dur-fast) var(--ease-out);
}

.circle-play {
  width: 40px;
  height: 40px;
  border-radius: var(--r-full);
  background: var(--accent);
  color: var(--accent-on);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 22px;
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.35);
}

.np-body {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.np-kicker {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  font-size: 12px;
  color: var(--text-secondary);
  min-width: 0;
}

.np-title {
  font-size: 26px;
  font-weight: 600;
  color: var(--text-primary);
  margin: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  letter-spacing: 0;
  line-height: 1.3;
}

.np-artist {
  font-size: 14px;
  color: var(--text-secondary);
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}

.np-meta-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--text-muted);
  margin-top: 2px;
}

.np-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.idle-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  flex-wrap: wrap;
  padding: 20px 24px;
  border-radius: var(--r-lg);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
}

.idle-hero-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-width: 560px;
}

.idle-title {
  font-size: 22px;
  font-weight: 600;
  color: var(--text-primary);
  margin: 0;
  letter-spacing: -0.02em;
}

.idle-sub {
  font-size: 13px;
  color: var(--text-secondary);
  margin: 0;
}

.idle-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.quick-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.quick-card {
  height: 52px;
  border-radius: var(--r-md);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  display: grid;
  grid-template-columns: 52px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding-inline-end: 10px;
  overflow: hidden;
  text-align: start;
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out);

  &:hover {
    background: var(--bg-elevated);
    border-color: var(--border-default);

    .card-play {
      opacity: 1;
      transform: translateY(0);
    }
  }

  &:focus-within .card-play {
    opacity: 1;
    transform: translateY(0);
  }
}

.quick-thumb {
  width: 52px;
  height: 52px;
  background: var(--bg-elevated);
  overflow: hidden;

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
}

.quick-thumb-fallback {
  width: 100%;
  height: 100%;
  display: grid;
  place-items: center;
  font-size: 20px;
  color: var(--accent-ink);
  background: var(--accent-soft);
}

.quick-card-text {
  min-width: 0;
}

.quick-card-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.quick-card-sub {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.card-play {
  width: 30px;
  height: 30px;
  border-radius: var(--r-full);
  background: var(--accent);
  color: var(--accent-on);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 17px;
  opacity: 0;
  transform: translateY(2px);
  transition:
    opacity var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
}

.quick-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.quick-label {
  font-size: 12px;
  color: var(--text-muted);
  margin-inline-end: 2px;
}

.chip-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  border-radius: var(--r-full);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
  color: var(--text-secondary);
  transition:
    background-color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out);

  &:hover {
    background: var(--bg-elevated);
    border-color: var(--border-default);
    color: var(--text-primary);
  }
}

.chip-warn {
  font-size: 11px;
  color: var(--warning);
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

@media (max-width: 1180px) {
  .quick-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 768px) {
  .np-hero {
    grid-template-columns: 76px minmax(0, 1fr);
    gap: 14px;
  }

  .np-cover {
    width: 76px;
    height: 76px;

    :deep(.cover-art) {
      width: 76px !important;
      height: 76px !important;
    }
  }

  .np-title {
    font-size: 18px;
  }

  .np-actions {
    grid-column: 1 / -1;
    justify-content: flex-start;
  }

  .quick-grid {
    grid-template-columns: 1fr;
    gap: 8px;
  }

  .quick-card .card-play {
    opacity: 1;
    transform: none;
  }
}
</style>
