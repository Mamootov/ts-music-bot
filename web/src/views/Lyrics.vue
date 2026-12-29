<template>
  <div class="lyrics-page" :style="bgStyle">
    <div class="lyrics-overlay" />
    <button type="button" class="back-btn" @click="goBack">
      <Icon icon="mdi:arrow-left" />
      Back
    </button>

    <div v-if="currentSong" class="lyrics-content">
      <div class="lyrics-left">
        <CoverArt :url="currentSong.coverUrl" :size="240" :radius="12" class="lyrics-art" />
        <div class="song-meta">
          <div class="song-name"><bdi>{{ currentSong.name }}</bdi></div>
          <div class="song-artist"><bdi>{{ currentSong.artist }}</bdi></div>
          <div v-if="canSeek && !unsynced && lines.length > 0" class="seek-hint">
            Click any line to seek
          </div>
        </div>
      </div>

      <div class="lyrics-right" :class="{ 'lyrics-untimed': unsynced }">
        <div v-if="loading" class="lyrics-empty">Loading lyrics...</div>
        <div v-else-if="lines.length === 0" class="lyrics-empty">No lyrics available</div>
        <div v-else-if="unsynced" class="lyrics-plain"><bdi>{{ plainLyrics }}</bdi></div>
        <div v-else ref="scrollContainer" class="lyrics-scroll">
          <div
            class="lyrics-inner"
            :style="{
              transform: `translateY(${scrollOffset}px)`,
              transition: 'transform 0.55s cubic-bezier(0.22, 1, 0.36, 1)',
            }"
          >
            <div class="lyrics-spacer" />
            <div
              v-for="(line, i) in lines"
              :key="i"
              :ref="(el) => { if (el) lineRefs[i] = el as HTMLElement; }"
              class="lyrics-line"
              :class="{ active: i === activeLine, seekable: canSeek }"
              @click="seekToLine(i)"
            >
              <div class="lyrics-text"><bdi>{{ line.text }}</bdi></div>
              <div v-if="line.translation" class="lyrics-translation"><bdi>{{ line.translation }}</bdi></div>
            </div>
            <div class="lyrics-spacer" />
          </div>
        </div>
      </div>
    </div>

    <div v-else class="no-song">Nothing is currently playing</div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import axios from 'axios';
import { usePlayerStore } from '../stores/player.js';
import { useSession } from '../composables/useSession.js';
import CoverArt from '../components/CoverArt.vue';

const router = useRouter();
const store = usePlayerStore();
const { guestCan } = useSession();
const currentSong = computed(() => store.currentSong);
const canTransport = computed(() => store.canUsePlayback('player.control') || guestCan('transport'));
const canSeek = computed(() => canTransport.value && (currentSong.value?.duration ?? 0) > 0);

function goBack() {
  if (window.history.length > 1) router.back();
  else void router.push('/');
}

interface LyricLine {
  time: number;
  text: string;
  translation?: string;
  synced?: boolean;
}

const lines = ref<LyricLine[]>([]);
const unsynced = computed(() => lines.value[0]?.synced === false);
const plainLyrics = computed(() => lines.value.map((line) => line.text).join('\n'));
const activeLine = ref(-1);
const loading = ref(false);
const scrollContainer = ref<HTMLElement | null>(null);
const lineRefs = ref<Record<number, HTMLElement>>({});
const scrollOffset = ref(0);
let syncTimer: ReturnType<typeof setInterval> | null = null;
let fetchSeq = 0;

const bgStyle = computed(() => {
  if (currentSong.value?.coverUrl) {
    return {
      backgroundImage: `url(${currentSong.value.coverUrl})`,
      backgroundSize: 'cover',
      backgroundPosition: 'center',
    };
  }
  return {};
});

async function fetchLyrics() {
  const seq = ++fetchSeq;
  if (!currentSong.value) {
    lines.value = [];
    return;
  }
  loading.value = true;
  lines.value = [];
  activeLine.value = -1;
  scrollOffset.value = 0;

  try {
    const res = await axios.get(`/api/music/lyrics/${encodeURIComponent(currentSong.value.id)}`, {
      params: { platform: currentSong.value.platform },
    });
    if (seq !== fetchSeq) return;
    lines.value = res.data.lyrics || [];
  } catch {
    if (seq !== fetchSeq) return;
    lines.value = [];
  } finally {
    if (seq === fetchSeq) {
      loading.value = false;
      syncLyrics();
    }
  }
}

function findActiveLine(elapsed: number): number {
  if (lines.value.length === 0) return -1;
  let idx = -1;
  for (let i = 0; i < lines.value.length; i++) {
    if (lines.value[i].time <= elapsed) idx = i;
    else break;
  }
  return idx;
}

function scrollToActiveLine(idx: number) {
  const el = lineRefs.value[idx];
  const container = scrollContainer.value;
  if (!el || !container) return;
  const containerHeight = container.clientHeight;
  scrollOffset.value = -(el.offsetTop - containerHeight / 2 + el.offsetHeight / 2);
}

function syncLyrics() {
  if (unsynced.value || lines.value.length === 0) return;
  const idx = findActiveLine(store.liveElapsed());
  if (idx !== activeLine.value && idx >= 0) {
    activeLine.value = idx;
    scrollToActiveLine(idx);
  }
}

async function seekToLine(index: number) {
  const line = lines.value[index];
  activeLine.value = index;
  scrollToActiveLine(index);
  if (!canSeek.value || !line || !Number.isFinite(line.time) || line.time < 0) return;
  try {
    await store.seek(line.time);
  } catch {
    store.notify('Failed to seek track', 'error');
  }
}

function startSync() {
  stopSync();
  syncLyrics();
  syncTimer = setInterval(syncLyrics, 400);
}

function stopSync() {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
}

watch(currentSong, () => {
  void fetchLyrics();
  lineRefs.value = {};
});

watch(
  () => store.isPlaying,
  (playing) => {
    if (playing) startSync();
    else stopSync();
  },
  { immediate: true },
);

onMounted(() => {
  if (currentSong.value) void fetchLyrics();
  if (store.isPlaying) startSync();
});

onUnmounted(stopSync);
</script>

<style lang="scss" scoped>
.lyrics-page {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: var(--player-h);
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-rail);

  @media (max-width: 768px) {
    bottom: 124px;
  }
}

.lyrics-overlay {
  position: absolute;
  inset: 0;
  background: rgba(12, 14, 17, 0.84);
  backdrop-filter: blur(56px);
  -webkit-backdrop-filter: blur(56px);
}

.back-btn {
  position: absolute;
  top: 20px;
  left: 20px;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 12px;
  border-radius: var(--r-full);
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(255, 255, 255, 0.12);
  font-size: 13px;
  color: #eef0f4;

  &:hover {
    background: rgba(255, 255, 255, 0.14);
  }
}

.lyrics-content {
  position: relative;
  z-index: 1;
  display: flex;
  gap: 56px;
  max-width: 960px;
  width: 100%;
  padding: 40px;
  height: 78vh;

  @media (max-width: 768px) {
    flex-direction: column;
    gap: 20px;
    padding: 64px 20px 20px;
    height: 100%;
  }
}

.lyrics-left {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 20px;
  flex-shrink: 0;

  @media (max-width: 768px) {
    flex-direction: row;
    justify-content: flex-start;

    :deep(.cover-art) {
      width: 68px !important;
      height: 68px !important;
    }
  }
}

.lyrics-art {
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.5);
}

.song-meta {
  text-align: center;
  max-width: 260px;

  @media (max-width: 768px) {
    text-align: start;
    max-width: none;
    min-width: 0;
  }
}

.song-name {
  font-size: 18px;
  font-weight: 600;
  color: #eef0f4;
  margin-bottom: 4px;
}

.song-artist {
  font-size: 13px;
  color: rgba(238, 240, 244, 0.65);
}

.seek-hint {
  margin-top: 8px;
  font-size: 11px;
  color: rgba(238, 240, 244, 0.45);
}

.lyrics-right {
  flex: 1;
  overflow: hidden;
  position: relative;
  min-height: 0;

  &:not(.lyrics-untimed) {
    mask-image: linear-gradient(transparent 0%, black 15%, black 85%, transparent 100%);
    -webkit-mask-image: linear-gradient(transparent 0%, black 15%, black 85%, transparent 100%);
  }
}

.lyrics-scroll {
  height: 100%;
  overflow: hidden;
  position: relative;
}

.lyrics-plain {
  height: 100%;
  overflow-y: auto;
  padding: 16px 0;
  color: rgba(238, 240, 244, 0.85);
  font-size: 18px;
  line-height: 1.9;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.lyrics-spacer {
  height: 40%;
}

.lyrics-line {
  padding: 8px 0;
  transition: opacity 0.3s var(--ease-out);

  &.seekable {
    cursor: pointer;
  }

  .lyrics-text {
    font-size: 18px;
    line-height: 1.65;
    color: rgba(238, 240, 244, 0.34);
    transition: color 0.3s var(--ease-out), font-size 0.3s var(--ease-out);
  }

  .lyrics-translation {
    font-size: 14px;
    color: rgba(238, 240, 244, 0.22);
    margin-top: 2px;
  }

  &.active {
    .lyrics-text {
      font-size: 22px;
      font-weight: 600;
      color: #ffffff;
    }

    .lyrics-translation {
      color: rgba(238, 240, 244, 0.65);
    }
  }

  &:hover:not(.active) .lyrics-text {
    color: rgba(238, 240, 244, 0.62);
  }
}

.lyrics-empty,
.no-song {
  position: relative;
  z-index: 1;
  color: rgba(238, 240, 244, 0.55);
  font-size: 14px;
  text-align: center;
  padding: 60px 0;
}
</style>
