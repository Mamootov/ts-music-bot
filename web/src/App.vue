<template>
  <div class="app" :data-theme="theme" :style="[accentStyle, { '--stage-tint': stageTint }]">
    <!-- Chrome-free layout for public / setup routes -->
    <template v-if="isChromeFree">
      <RouterView />
      <Toast />
    </template>

    <!-- Studio Deck 3-Pane Console -->
    <div
      v-else
      class="shell"
      :class="{
        'queue-closed': !playerStore.queueOpen,
        'sheet-open': playerStore.mobileSheetOpen,
      }"
      @dragenter="onWindowDragEnter"
      @dragover.prevent="onWindowDragOver"
      @dragleave="onWindowDragLeave"
      @drop.prevent="onWindowDrop"
    >
      <LeftRail />
      <TopBar />

      <main class="stage" :class="{ 'has-ambient': showAmbient }">
        <div class="stage-ambient" aria-hidden="true" />
        <div class="stage-inner">
          <RouterView />
        </div>
      </main>

      <RightRail />
      <Player />

      <!-- Mobile Bottom Tab Bar -->
      <nav class="m-tabbar" aria-label="Primary navigation">
        <RouterLink to="/" class="m-tab" :class="{ active: route.path === '/' }">
          <Icon icon="mdi:radio" class="tab-icon" />
          <span class="tab-label">Deck</span>
        </RouterLink>
        <RouterLink to="/search" class="m-tab" :class="{ active: route.path === '/search' }">
          <Icon icon="mdi:magnify" class="tab-icon" />
          <span class="tab-label">Search</span>
        </RouterLink>
        <RouterLink to="/library" class="m-tab" :class="{ active: route.path === '/library' }">
          <Icon icon="mdi:music-box-multiple-outline" class="tab-icon" />
          <span class="tab-label">Library</span>
        </RouterLink>
        <RouterLink to="/settings" class="m-tab" :class="{ active: route.path.startsWith('/settings') }">
          <Icon icon="mdi:cog-outline" class="tab-icon" />
          <span class="tab-label">Settings</span>
        </RouterLink>
      </nav>

      <!-- Mobile / Tablet Right-Rail Scrim -->
      <div
        class="sheet-scrim"
        :class="{ open: playerStore.mobileSheetOpen }"
        aria-hidden="true"
        @click="playerStore.mobileSheetOpen = false"
      />

      <!-- Global Drag & Drop Audio Upload Overlay -->
      <div v-if="globalDragging && canGlobalUpload" class="drop-overlay show" aria-live="polite">
        <div class="drop-box">
          <Icon icon="mdi:tray-arrow-up" class="drop-ico" />
          <div class="drop-title">Drop audio or video files to upload</div>
          <div class="drop-sub">MP3, FLAC, WAV, M4A, OGG, Opus, WebM, MP4 — added to Local Audio library</div>
        </div>
      </div>

      <Toast />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import axios from 'axios';
import { usePlayerStore, type Song } from './stores/player.js';
import { useWebSocket } from './composables/useWebSocket.js';
import { useSession } from './composables/useSession.js';
import { accentTokens } from './styles/accent.js';
import { platformTintRgb } from './utils/trackDisplay.js';
import LeftRail from './components/LeftRail.vue';
import TopBar from './components/TopBar.vue';
import RightRail from './components/RightRail.vue';
import Player from './components/Player.vue';
import Toast from './components/Toast.vue';

const playerStore = usePlayerStore();
const session = useSession();
const route = useRoute();
const router = useRouter();
const { connect, disconnect } = useWebSocket();

const theme = computed(() => playerStore.theme);
const accentStyle = computed(() => accentTokens(playerStore.accentColor, theme.value));

watch(
  accentStyle,
  (tokens) => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement.style;
    for (const [key, val] of Object.entries(tokens)) {
      root.setProperty(key, val);
    }
  },
  { immediate: true },
);
const isChromeFree = computed(() => {
  const name = String(route.name ?? '');
  return !session.isAuthenticated.value || name === 'login' || name === 'first-run' || name === 'setup';
});
const showAmbient = computed(() => route.name === 'home');

// Dynamic ambient tint extracted gently from current artwork, falling back to platform hue
const stageTint = ref(platformTintRgb());

function sampleImageTint(url: string, fallback: string) {
  if (!url) {
    stageTint.value = fallback;
    return;
  }
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.referrerPolicy = 'no-referrer';
  img.onload = () => {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 16;
      canvas.height = 16;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, 16, 16);
      const data = ctx.getImageData(0, 0, 16, 16).data;
      let r = 0;
      let g = 0;
      let b = 0;
      let count = 0;
      for (let i = 0; i < data.length; i += 4) {
        const alpha = data[i + 3];
        if (alpha < 128) continue;
        const max = Math.max(data[i], data[i + 1], data[i + 2]);
        const min = Math.min(data[i], data[i + 1], data[i + 2]);
        // Weight slightly saturated, mid-luminance pixels for clean ambiance
        const weight = max - min > 24 && max > 32 && min < 225 ? 3 : 1;
        r += data[i] * weight;
        g += data[i + 1] * weight;
        b += data[i + 2] * weight;
        count += weight;
      }
      if (count > 0) {
        stageTint.value = `${Math.round(r / count)}, ${Math.round(g / count)}, ${Math.round(b / count)}`;
      }
    } catch {
      stageTint.value = fallback;
    }
  };
  img.onerror = () => {
    stageTint.value = fallback;
  };
  img.src = url;
}

watch(
  () => `${playerStore.currentSong?.coverUrl ?? ''}|${playerStore.currentSong?.platform ?? ''}|${playerStore.currentSong?.id ?? ''}`,
  () => {
    const song = playerStore.currentSong;
    const fallback = platformTintRgb(song?.platform, song?.id);
    stageTint.value = fallback;
    if (song?.coverUrl) sampleImageTint(song.coverUrl, fallback);
  },
  { immediate: true },
);

watch(
  () => `${session.currentUser.value?.id ?? ''}:${session.currentUser.value?.accentColor ?? ''}`,
  () => {
    playerStore.loadAccentColor(session.currentUser.value?.accentColor);
  },
  { immediate: true },
);

// Close mobile sheet on navigation
watch(
  () => route.fullPath,
  () => {
    playerStore.mobileSheetOpen = false;
  },
);

// Refresh recent history when track or bot changes
watch(
  () => `${playerStore.activeBotId ?? ''}|${playerStore.currentSong?.id ?? ''}`,
  () => {
    if (session.isAuthenticated.value && playerStore.activeBotId) {
      void playerStore.fetchRecentHistory(playerStore.activeBotId);
    }
  },
);

// Global drag-and-drop local audio upload
const globalDragging = ref(false);
let dragDepth = 0;

const canGlobalUpload = computed(() => {
  if (!playerStore.enabledProviders.includes('local')) return false;
  return session.isGuest.value
    ? session.guestCan('uploadLocalAudio')
    : session.can('player.queue');
});

function hasFiles(e: DragEvent): boolean {
  return Boolean(e.dataTransfer?.types?.includes('Files'));
}

function onWindowDragEnter(e: DragEvent) {
  if (!canGlobalUpload.value || !hasFiles(e)) return;
  dragDepth += 1;
  globalDragging.value = true;
}

function onWindowDragOver(e: DragEvent) {
  if (!canGlobalUpload.value || !hasFiles(e)) return;
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
}

function onWindowDragLeave(e: DragEvent) {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) globalDragging.value = false;
}

async function onWindowDrop(e: DragEvent) {
  dragDepth = 0;
  globalDragging.value = false;
  if (!canGlobalUpload.value) return;
  // Let Search view's dedicated dropzone handle drops when already on /search
  if (route.name === 'search') return;
  const files = Array.from(e.dataTransfer?.files ?? []).filter(
    (f) =>
      f.type.startsWith('audio/') ||
      f.type.startsWith('video/') ||
      /\.(mp3|flac|wav|m4a|aac|ogg|opus|webm|wma|alac|aiff|ape|mp4|mov|avi|mkv|flv|wmv|m4v|mpg|mpeg|3gp|ts|m2ts|ogv)$/i.test(
        f.name,
      ),
  );
  if (files.length === 0) return;

  playerStore.notify(`Uploading ${files.length} file${files.length === 1 ? '' : 's'}...`, 'info');
  const uploaded: Song[] = [];
  for (const file of files) {
    try {
      const res = await axios.post('/api/music/local/upload', file, {
        headers: {
          'Content-Type': file.type || 'application/octet-stream',
          'X-Filename': encodeURIComponent(file.name),
        },
        maxBodyLength: Infinity,
      });
      if (res.data?.song) uploaded.push(res.data.song as Song);
    } catch (err: any) {
      playerStore.notify(err?.response?.data?.error || `Failed to upload ${file.name}`, 'error');
    }
  }
  if (uploaded.length > 0) {
    playerStore.notify(
      `Uploaded ${uploaded.length} local track${uploaded.length === 1 ? '' : 's'}`,
      'info',
    );
  }
}

// Global keyboard shortcuts
function isEditableTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

function onKeyDown(e: KeyboardEvent) {
  if (isChromeFree.value) return;

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    window.dispatchEvent(new CustomEvent('tsmb:focus-omnibar'));
    return;
  }

  if (e.key === 'Escape' && playerStore.mobileSheetOpen) {
    playerStore.mobileSheetOpen = false;
    return;
  }

  if (isEditableTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;

  if (e.key === '/') {
    e.preventDefault();
    window.dispatchEvent(new CustomEvent('tsmb:focus-omnibar'));
  } else if (e.key === ' ') {
    const canTransport =
      playerStore.canUsePlayback('player.control') || session.guestCan('transport');
    if (canTransport && playerStore.activeBot?.connected) {
      e.preventDefault();
      if (playerStore.isPlaying) {
        void playerStore.pause();
      } else if (!playerStore.currentSong && playerStore.queue.length > 0 && playerStore.canUsePlayback('player.control')) {
        void playerStore.playAtIndex(0);
      } else if (playerStore.currentSong) {
        void playerStore.resume();
      }
    }
  } else if (e.key.toLowerCase() === 'q') {
    e.preventDefault();
    playerStore.openRailTab('queue');
  } else if (e.key.toLowerCase() === 'l') {
    e.preventDefault();
    playerStore.openRailTab('lyrics');
  }
}

let stopThemeSync: (() => void) | undefined;
let syncTimer: ReturnType<typeof setInterval> | null = null;
let hydrationSeq = 0;

async function hydrateForAuthenticatedSession() {
  const seq = ++hydrationSeq;
  connect();
  if (!session.isGuest.value) {
    void playerStore.fetchFavorites();
    void playerStore.fetchFavoriteTracks();
    void playerStore.fetchBotSettings();
  }
  void playerStore.fetchProviders();
  try {
    await playerStore.fetchBots();
  } catch {
    return;
  }
  if (seq !== hydrationSeq) return;
  const routeBot = router.currentRoute.value.query.bot;
  const qBot = typeof routeBot === 'string' ? routeBot : null;
  playerStore.applyScopeFromQuery(qBot);
  if (playerStore.activeBotId) {
    void playerStore.fetchQueueForBot(playerStore.activeBotId);
    void playerStore.fetchRecentHistory(playerStore.activeBotId);
  }
}

watch(
  () => `${session.currentUser.value?.id ?? ''}:${session.currentUser.value?.role ?? ''}`,
  (identity, previous) => {
    if (identity === ':') {
      hydrationSeq++;
      disconnect();
      if (previous && previous !== ':') {
        playerStore.resetSessionState();
      }
      return;
    }
    void hydrateForAuthenticatedSession();
  },
  { immediate: true },
);

onMounted(() => {
  stopThemeSync = playerStore.loadTheme();
  syncTimer = setInterval(() => playerStore.syncElapsed(), 3000);
  window.addEventListener('keydown', onKeyDown);
});

onUnmounted(() => {
  stopThemeSync?.();
  disconnect();
  if (syncTimer) clearInterval(syncTimer);
  window.removeEventListener('keydown', onKeyDown);
});
</script>

<style lang="scss">
.app {
  height: 100%;
  min-height: 100vh;
  background: var(--bg-canvas);
  color: var(--text-primary);
}

.shell {
  display: grid;
  grid-template-columns: var(--rail-w) minmax(0, 1fr) var(--queue-w);
  grid-template-rows: var(--topbar-h) minmax(0, 1fr) var(--player-h);
  grid-template-areas:
    'rail topbar queue'
    'rail stage  queue'
    'player player player';
  height: 100vh;
  height: 100dvh;
  width: 100%;
  overflow: hidden;
  background: var(--bg-canvas);
  transition:
    background-color var(--dur-med) var(--ease-out),
    color var(--dur-med) var(--ease-out);
}

.shell.queue-closed {
  grid-template-columns: var(--rail-w) minmax(0, 1fr) 0px;

  .queue-rail {
    opacity: 0;
    pointer-events: none;
    border-inline-start-color: transparent;
    overflow: hidden;
  }
}

.stage {
  grid-area: stage;
  overflow-y: auto;
  overflow-x: hidden;
  min-width: 0;
  min-height: 0;
  position: relative;
  background: var(--bg-canvas);
}

.stage-ambient {
  position: absolute;
  top: 0;
  inset-inline-start: 0;
  inset-inline-end: 0;
  height: 280px;
  pointer-events: none;
  background: linear-gradient(
    180deg,
    rgba(var(--stage-tint), var(--tint-alpha)) 0%,
    rgba(var(--stage-tint), 0.04) 55%,
    transparent 100%
  );
  transition: background var(--dur-med) var(--ease-out), opacity var(--dur-med) var(--ease-out);
  opacity: 0;
  z-index: 0;
}

.stage.has-ambient .stage-ambient {
  opacity: 1;
}

.stage-inner {
  position: relative;
  z-index: 1;
  max-width: 1120px;
  min-width: 0;
  padding: 24px 32px 84px;
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.m-tabbar {
  display: none;
  height: 60px;
  padding-bottom: env(safe-area-inset-bottom, 0);
  background: var(--bg-rail);
  border-top: 1px solid var(--border-subtle);
  z-index: 45;
  grid-template-columns: repeat(4, 1fr);
}

.m-tab {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  font-size: 11px;
  color: var(--text-muted);
  min-height: 44px;

  &.active {
    color: var(--text-primary);
  }

  .tab-icon {
    font-size: 20px;
  }

  .tab-label {
    font-size: 10px;
    font-weight: 500;
  }
}

.sheet-scrim {
  display: none;
  position: fixed;
  inset: 0;
  background: var(--scrim);
  z-index: 65;

  &.open {
    display: block;
  }
}

.drop-overlay {
  position: fixed;
  inset: 0;
  z-index: 150;
  background: var(--scrim);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  pointer-events: none;
}

.drop-box {
  width: 100%;
  max-width: 420px;
  padding: 36px 24px;
  border-radius: var(--r-xl);
  background: var(--bg-surface);
  border: 1.5px dashed var(--accent);
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.drop-ico {
  font-size: 36px;
  color: var(--accent-ink);
}

.drop-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
}

.drop-sub {
  font-size: 12px;
  color: var(--text-secondary);
}

@media (max-width: 1180px) {
  .shell,
  .shell.queue-closed {
    grid-template-columns: var(--rail-w) minmax(0, 1fr);
    grid-template-areas:
      'rail topbar'
      'rail stage'
      'player player';
  }

  .shell .queue-rail,
  .shell.queue-closed .queue-rail {
    position: fixed;
    top: 0;
    bottom: var(--player-h);
    inset-inline-end: 0;
    width: 320px;
    max-width: 92vw;
    z-index: 70;
    box-shadow: var(--shadow-pop);
    transform: translateX(100%);
    visibility: hidden;
    opacity: 1;
    pointer-events: none;
    border-inline-start: 1px solid var(--border-subtle);
    transition: transform var(--dur-med) var(--ease-out), visibility var(--dur-med) var(--ease-out);
  }

  .shell.sheet-open .queue-rail,
  .shell.queue-closed.sheet-open .queue-rail {
    transform: translateX(0);
    visibility: visible;
    pointer-events: auto;
  }
}

@media (max-width: 768px) {
  .shell,
  .shell.queue-closed {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: 56px minmax(0, 1fr) 64px 60px;
    grid-template-areas:
      'topbar'
      'stage'
      'player'
      'tabbar';
  }

  .stage-inner {
    padding: 16px 16px 40px;
    gap: 20px;
  }

  .shell .queue-rail,
  .shell.queue-closed .queue-rail {
    top: auto;
    bottom: 60px;
    inset-inline-start: 0;
    inset-inline-end: 0;
    width: 100%;
    max-width: 100%;
    height: 70vh;
    border-inline-start: 0;
    border-top: 1px solid var(--border-default);
    border-radius: var(--r-xl) var(--r-xl) 0 0;
    transform: translateY(calc(100% + 60px));
    visibility: hidden;
  }

  .shell.sheet-open .queue-rail,
  .shell.queue-closed.sheet-open .queue-rail {
    transform: translateY(0);
    visibility: visible;
  }

  .m-tabbar {
    display: grid;
    grid-area: tabbar;
  }
}
</style>
