<template>
  <footer class="player-bar" aria-label="Playback controls">
    <!-- Mobile thin top progress strip -->
    <div v-if="currentSong" class="mobile-progress-strip" aria-hidden="true">
      <div class="mobile-progress-fill" :style="{ width: displayPct + '%' }" />
    </div>

    <!-- Left: Current Track -->
    <div class="p-now">
      <div
        class="p-art-trigger"
        role="button"
        tabindex="0"
        :title="currentSong ? 'Open lyrics' : 'Open queue'"
        @click="currentSong ? store.openRailTab('lyrics') : store.toggleQueueRail()"
        @keydown.enter.prevent="currentSong ? store.openRailTab('lyrics') : store.toggleQueueRail()"
      >
        <CoverArt :url="currentSong?.coverUrl ?? ''" :size="44" :radius="6" />
      </div>

      <div class="p-meta">
        <template v-if="currentSong">
          <div class="p-title" :title="currentSong.name">
            <bdi>{{ currentSong.name }}</bdi>
          </div>
          <div class="p-sub">
            <span class="meta-trunc"><bdi>{{ currentSong.artist || 'Unknown artist' }}</bdi></span>
            <span class="meta-sep">·</span>
            <span class="meta-keep p-source">{{ trackSource.label }}</span>
          </div>
        </template>
        <template v-else>
          <div class="p-title p-idle-title">{{ activeBot?.name || 'TSMusicBot' }}</div>
          <div class="p-sub">
            <span class="meta-trunc">
              {{ activeBot?.connected ? (activeBot.channelName ? `Idle in #${activeBot.channelName}` : 'Connected · Idle') : 'Offline' }}
            </span>
          </div>
        </template>
      </div>

      <button
        v-if="currentSong && !isGuest"
        type="button"
        class="icon-btn p-like-bar"
        :class="{ liked: currentLiked }"
        :title="currentLiked ? 'Remove from favorites' : 'Save to favorites'"
        :aria-label="currentLiked ? 'Remove from favorites' : 'Save to favorites'"
        @click="store.toggleFavoriteTrack(currentSong)"
      >
        <Icon :icon="currentLiked ? 'mdi:heart' : 'mdi:heart-outline'" />
      </button>
    </div>

    <!-- Center: Transport & Scrub -->
    <div class="p-center">
      <div v-if="hasAnyTransport" class="p-controls">
        <button
          v-if="canModeCtl"
          type="button"
          class="icon-btn p-ctrl-extra"
          :class="{ active: shuffleOn }"
          :title="shuffleOn ? 'Shuffle on' : 'Shuffle off'"
          aria-label="Toggle shuffle"
          @click="toggleShuffle"
        >
          <Icon icon="mdi:shuffle" />
        </button>

        <button
          v-if="canControl"
          type="button"
          class="icon-btn p-ctrl-extra"
          :disabled="!activeBot?.connected"
          title="Previous track"
          aria-label="Previous track"
          @click="store.prev()"
        >
          <Icon icon="mdi:skip-previous" />
        </button>

        <button
          v-if="canTransport"
          type="button"
          class="p-play"
          :disabled="!activeBot?.connected || (!currentSong && (!canControl || queueCount === 0))"
          :title="store.isPlaying ? 'Pause' : 'Play'"
          :aria-label="store.isPlaying ? 'Pause' : 'Play'"
          @click="togglePlay"
        >
          <Icon :icon="store.isPlaying ? 'mdi:pause' : 'mdi:play'" />
        </button>

        <button
          v-if="canSkip"
          type="button"
          class="icon-btn"
          :disabled="!activeBot?.connected || (!currentSong && queueCount === 0)"
          title="Next track"
          aria-label="Next track"
          @click="store.next()"
        >
          <Icon icon="mdi:skip-next" />
        </button>

        <button
          v-if="canModeCtl"
          type="button"
          class="icon-btn p-ctrl-extra"
          :class="{ active: repeatOn }"
          :title="repeatOn ? 'Repeat queue on' : 'Repeat queue off'"
          aria-label="Toggle repeat"
          @click="toggleRepeat"
        >
          <Icon icon="mdi:repeat" />
        </button>

        <button
          v-if="canModeCtl"
          type="button"
          class="icon-btn p-ctrl-extra"
          :class="{ active: autoplayOn }"
          :title="autoplayTitle"
          :aria-pressed="autoplayOn"
          aria-label="Toggle autoplay"
          @click="toggleAutoplay"
        >
          <Icon icon="mdi:all-inclusive" />
        </button>
      </div>

      <div v-else class="p-guest-label">
        <span class="status-dot" :class="activeBot?.connected ? 'online' : 'offline'" />
        <span>
          {{ activeBot?.channelName ? `Listening in #${activeBot.channelName}` : 'Live session' }} · Read-only
        </span>
      </div>

      <div class="p-scrub">
        <span class="p-time start mono">{{ formatClock(displaySeconds) }}</span>
        <div class="range-track" :class="{ readonly: !canSeek }">
          <input
            type="range"
            min="0"
            :max="Math.max(1, effectiveDuration)"
            step="0.5"
            :value="displaySeconds"
            :disabled="!canSeek"
            class="range-input"
            :style="{ '--pct': `${displayPct}%` }"
            aria-label="Playback position"
            @pointerdown="onScrubStart"
            @input="onScrubInput"
            @change="onScrubCommit"
            @pointerup="onScrubEnd"
            @pointercancel="onScrubCancel"
          />
        </div>
        <span class="p-time mono">{{ currentSong ? formatDuration(effectiveDuration) : '0:00' }}</span>
      </div>
    </div>

    <!-- Right: Volume + Lyrics + Queue -->
    <div class="p-right">
      <div v-if="canTransport" class="vol-group">
        <button
          type="button"
          class="icon-btn"
          :title="volumeDisplay === 0 ? 'Unmute' : 'Mute'"
          aria-label="Mute or unmute"
          @click="toggleMute"
        >
          <Icon :icon="volumeIcon" />
        </button>
        <div class="range-track">
          <input
            type="range"
            min="0"
            max="100"
            :value="volumeDisplay"
            class="range-input always-thumb"
            :style="{ '--pct': `${volumeDisplay}%` }"
            aria-label="Bot output volume"
            @input="onVolumeInput"
            @change="onVolumeChange"
            @pointerup="onVolumeRelease"
            @pointercancel="onVolumeRelease"
            @blur="onVolumeRelease"
          />
        </div>
        <span class="vol-pct mono">{{ volumeDisplay }}</span>
      </div>

      <button
        type="button"
        class="icon-btn btn-lyrics-bar"
        :class="{ active: railActive && store.railTab === 'lyrics' }"
        title="Synced lyrics (L)"
        aria-label="Toggle lyrics panel"
        @click="store.openRailTab('lyrics')"
      >
        <Icon icon="mdi:microphone-variant" />
      </button>

      <button
        type="button"
        class="icon-btn queue-btn"
        :class="{ active: railActive && store.railTab === 'queue' }"
        title="Play queue (Q)"
        aria-label="Toggle queue panel"
        @click="store.openRailTab('queue')"
      >
        <Icon icon="mdi:playlist-music-outline" />
        <span v-if="queueCount > 0" class="q-badge mono">{{ queueCount }}</span>
      </button>
    </div>
  </footer>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import { usePlayerStore } from '../stores/player.js';
import { useSession } from '../composables/useSession.js';
import { useDecoupledSlider } from '../composables/useDecoupledSlider.js';
import CoverArt from './CoverArt.vue';
import {
  formatClock,
  formatDuration,
  isRepeatMode,
  isShuffleMode,
  sourceMeta,
  toggleRepeatMode,
  toggleShuffleMode,
} from '../utils/trackDisplay.js';

const store = usePlayerStore();
const { guestCan, isGuest } = useSession();

const canControl = computed(() => store.canUsePlayback('player.control'));
const canTransport = computed(() => store.canUsePlayback('player.control') || guestCan('transport'));
const canSkip = computed(() => store.canUsePlayback('player.control') || guestCan('skip'));
const canModeCtl = computed(() => store.canUsePlayback('player.control') || guestCan('playMode'));
const hasAnyTransport = computed(
  () => canControl.value || canTransport.value || canSkip.value || canModeCtl.value,
);

const activeBot = computed(() => store.activeBot);
const currentSong = computed(() => store.currentSong);
const queueCount = computed(() => Math.max(store.queue.length, activeBot.value?.queueSize ?? 0));
const effectiveDuration = computed(() => {
  const eff = activeBot.value?.effectiveDuration;
  if (typeof eff === 'number' && Number.isFinite(eff) && eff > 0) return eff;
  const dur = currentSong.value?.duration ?? 0;
  return Number.isFinite(dur) && dur > 0 ? dur : 0;
});
const canSeek = computed(() => canTransport.value && effectiveDuration.value > 0);
const currentLiked = computed(() =>
  currentSong.value ? store.isTrackFavorited(currentSong.value.id, currentSong.value.platform) : false,
);
const trackSource = computed(() =>
  currentSong.value
    ? sourceMeta(currentSong.value, activeBot.value?.resolvedPlatform)
    : { dotClass: '', label: '', routeNote: null },
);

const shuffleOn = computed(() => isShuffleMode(activeBot.value?.playMode));
const repeatOn = computed(() => isRepeatMode(activeBot.value?.playMode));
const autoplayMode = computed(() => {
  const m = activeBot.value?.autoplayMode;
  if (m === 'off' || m === 'related' || m === 'saved') return m;
  return activeBot.value?.autoplayEnabled ? 'saved' : 'off';
});
const autoplayOn = computed(() => autoplayMode.value !== 'off');
const autoplayTitle = computed(() => {
  if (autoplayMode.value === 'related') return 'Autoplay: Related tracks (click to turn off)';
  if (autoplayMode.value === 'saved') return 'Autoplay: Saved queue (click to turn off)';
  return 'Autoplay off (click for related tracks)';
});

const isNarrowViewport = ref(
  typeof window !== 'undefined' ? window.matchMedia('(max-width: 1180px)').matches : false,
);
let narrowMediaQuery: MediaQueryList | null = null;
function onNarrowMediaChange(e: MediaQueryListEvent) {
  isNarrowViewport.value = e.matches;
}

const railActive = computed(() =>
  isNarrowViewport.value ? store.mobileSheetOpen : store.queueOpen,
);

// Live elapsed animation loop + decoupled seek
const liveElapsed = ref(0);
const scrubbing = ref(false);
const scrubTarget = ref(0);
const scrubCommitting = ref(false);
let rafId: number | null = null;
let scrubEndTimer: ReturnType<typeof setTimeout> | null = null;

function tick() {
  if (!scrubbing.value) {
    liveElapsed.value = store.liveElapsed();
  }
  rafId = requestAnimationFrame(tick);
}

const displaySeconds = computed(() => (scrubbing.value ? scrubTarget.value : liveElapsed.value));
const displayPct = computed(() => {
  const dur = effectiveDuration.value;
  if (dur <= 0) return 0;
  return Math.max(0, Math.min(100, (displaySeconds.value / dur) * 100));
});

function onScrubStart() {
  if (!canSeek.value) return;
  if (scrubEndTimer) {
    clearTimeout(scrubEndTimer);
    scrubEndTimer = null;
  }
  scrubbing.value = true;
  scrubTarget.value = liveElapsed.value;
}

function onScrubInput(e: Event) {
  if (!canSeek.value) return;
  if (scrubEndTimer) {
    clearTimeout(scrubEndTimer);
    scrubEndTimer = null;
  }
  scrubbing.value = true;
  scrubTarget.value = Number((e.target as HTMLInputElement).value);
}

async function onScrubCommit(e: Event) {
  if (scrubEndTimer) {
    clearTimeout(scrubEndTimer);
    scrubEndTimer = null;
  }
  if (!canSeek.value) {
    scrubbing.value = false;
    return;
  }
  const target = Number((e.target as HTMLInputElement).value);
  scrubTarget.value = target;
  scrubCommitting.value = true;
  try {
    await store.seek(target);
    liveElapsed.value = target;
  } catch {
    store.notify('Failed to seek track', 'error');
  } finally {
    scrubCommitting.value = false;
    scrubbing.value = false;
  }
}

function onScrubEnd() {
  // Commit runs on @change; only release if no commit started (e.g. pointer released unchanged)
  if (scrubEndTimer) clearTimeout(scrubEndTimer);
  scrubEndTimer = setTimeout(() => {
    scrubEndTimer = null;
    if (!scrubCommitting.value) scrubbing.value = false;
  }, 80);
}

function onScrubCancel() {
  if (scrubEndTimer) {
    clearTimeout(scrubEndTimer);
    scrubEndTimer = null;
  }
  if (!scrubCommitting.value) scrubbing.value = false;
}

watch(currentSong, () => {
  scrubbing.value = false;
});

function togglePlay() {
  if (store.isPlaying) {
    void store.pause();
  } else if (!currentSong.value && queueCount.value > 0 && canControl.value) {
    void store.playAtIndex(0);
  } else if (currentSong.value) {
    void store.resume();
  }
}

function toggleShuffle() {
  void store.setMode(toggleShuffleMode(activeBot.value?.playMode));
}

function toggleRepeat() {
  void store.setMode(toggleRepeatMode(activeBot.value?.playMode));
}

function toggleAutoplay() {
  void store.setAutoplayMode(autoplayOn.value ? 'off' : 'related');
}

// Decoupled volume slider
const lastNonZeroVolume = ref(60);
const {
  display: volumeDisplay,
  onInput: onVolumeInput,
  onChange: onVolumeChange,
  onRelease: onVolumeRelease,
} = useDecoupledSlider(
  () => activeBot.value?.volume,
  (v) => {
    if (v > 0) lastNonZeroVolume.value = v;
    return store.setVolume(v);
  },
);

const volumeIcon = computed(() => {
  const v = volumeDisplay.value;
  if (v <= 0) return 'mdi:volume-off';
  if (v < 45) return 'mdi:volume-medium';
  return 'mdi:volume-high';
});

function toggleMute() {
  if (volumeDisplay.value > 0) {
    lastNonZeroVolume.value = volumeDisplay.value;
    void store.setVolume(0);
  } else {
    void store.setVolume(lastNonZeroVolume.value || 50);
  }
}

onMounted(() => {
  rafId = requestAnimationFrame(tick);
  if (typeof window !== 'undefined' && window.matchMedia) {
    narrowMediaQuery = window.matchMedia('(max-width: 1180px)');
    isNarrowViewport.value = narrowMediaQuery.matches;
    narrowMediaQuery.addEventListener('change', onNarrowMediaChange);
  }
});

onUnmounted(() => {
  if (rafId !== null) cancelAnimationFrame(rafId);
  if (scrubEndTimer) clearTimeout(scrubEndTimer);
  narrowMediaQuery?.removeEventListener('change', onNarrowMediaChange);
});
</script>

<style lang="scss" scoped>
.player-bar {
  grid-area: player;
  position: relative;
  background: var(--bg-rail);
  border-top: 1px solid var(--border-subtle);
  display: grid;
  grid-template-columns: minmax(220px, 1fr) minmax(320px, 1.4fr) minmax(220px, 1fr);
  align-items: center;
  gap: 20px;
  padding: 0 20px;
  z-index: 40;
}

.mobile-progress-strip {
  display: none;
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--border-subtle);
  pointer-events: none;
}

.mobile-progress-fill {
  height: 100%;
  background: var(--accent);
}

.p-now {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.p-art-trigger {
  cursor: pointer;
  flex-shrink: 0;
  border-radius: var(--r-sm);
}

.p-meta {
  min-width: 0;
  flex: 1;
}

.p-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.p-idle-title {
  color: var(--text-secondary);
}

.p-sub {
  font-size: 12px;
  color: var(--text-secondary);
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}

.p-source {
  color: var(--text-muted);
}

.p-center {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.p-controls {
  display: flex;
  align-items: center;
  gap: 8px;
}

.p-play {
  width: 34px;
  height: 34px;
  border-radius: var(--r-full);
  background: var(--play-bg);
  color: var(--play-fg);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 20px;
  transition: opacity var(--dur-fast) var(--ease-out), transform var(--dur-fast) var(--ease-out);

  &:hover:not(:disabled) {
    opacity: 0.9;
  }
}

.p-guest-label {
  font-size: 12px;
  color: var(--text-secondary);
  display: flex;
  align-items: center;
  gap: 8px;
}

.p-scrub {
  width: 100%;
  max-width: 460px;
  display: flex;
  align-items: center;
  gap: 10px;
}

.p-time {
  font-size: 11px;
  color: var(--text-muted);
  width: 38px;
  flex-shrink: 0;

  &.start {
    text-align: end;
  }
}

.range-track {
  flex: 1;
  height: 18px;
  display: flex;
  align-items: center;
  cursor: pointer;

  &.readonly {
    cursor: default;
  }
}

.range-input {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 4px;
  border-radius: var(--r-full);
  background: linear-gradient(
    to right,
    var(--accent) 0%,
    var(--accent) var(--pct, 0%),
    var(--border-default) var(--pct, 0%),
    var(--border-default) 100%
  );
  cursor: pointer;

  &::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 12px;
    height: 12px;
    border-radius: var(--r-full);
    background: var(--text-primary);
    border: 0;
    opacity: 0;
    transition: opacity var(--dur-fast) var(--ease-out);
  }

  &::-moz-range-thumb {
    width: 12px;
    height: 12px;
    border-radius: var(--r-full);
    background: var(--text-primary);
    border: 0;
    opacity: 0;
    transition: opacity var(--dur-fast) var(--ease-out);
  }

  &:disabled {
    cursor: default;

    &::-webkit-slider-thumb,
    &::-moz-range-thumb {
      display: none;
    }
  }
}

.range-track:hover .range-input::-webkit-slider-thumb,
.range-input:focus-visible::-webkit-slider-thumb,
.range-input.always-thumb::-webkit-slider-thumb,
.range-track:hover .range-input::-moz-range-thumb,
.range-input:focus-visible::-moz-range-thumb,
.range-input.always-thumb::-moz-range-thumb {
  opacity: 1;
}

.p-right {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

.vol-group {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 132px;
}

.vol-pct {
  font-size: 11px;
  color: var(--text-muted);
  width: 26px;
  text-align: end;
  flex-shrink: 0;
}

.queue-btn {
  position: relative;
}

.q-badge {
  position: absolute;
  top: 2px;
  inset-inline-end: 1px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: var(--r-full);
  background: var(--accent);
  color: var(--accent-on);
  font-size: 9px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
}

@media (max-width: 768px) {
  .player-bar {
    grid-template-columns: minmax(0, 1fr) auto auto;
    gap: 8px;
    padding: 0 12px;
  }

  .mobile-progress-strip {
    display: block;
  }

  .p-center {
    flex-direction: row;
    gap: 4px;
  }

  .p-scrub,
  .p-ctrl-extra,
  .vol-group,
  .btn-lyrics-bar,
  .p-like-bar,
  .p-guest-label {
    display: none;
  }

  .p-right {
    gap: 2px;
  }
}
</style>
