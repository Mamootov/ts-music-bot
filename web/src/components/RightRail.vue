<template>
  <aside class="queue-rail" aria-label="Queue and lyrics">
    <div class="queue-head">
      <div class="rail-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          class="rail-tab"
          :class="{ active: store.railTab === 'queue' }"
          :aria-selected="store.railTab === 'queue'"
          @click="store.railTab = 'queue'"
        >
          <span>Queue</span>
          <span v-if="queueEntries.length > 0" class="mono tab-count">{{ queueEntries.length }}</span>
        </button>
        <button
          type="button"
          role="tab"
          class="rail-tab"
          :class="{ active: store.railTab === 'lyrics' }"
          :aria-selected="store.railTab === 'lyrics'"
          @click="store.railTab = 'lyrics'"
        >
          Lyrics
        </button>
      </div>
      <div class="head-end">
        <RouterLink
          v-if="store.railTab === 'lyrics' && store.currentSong"
          to="/lyrics"
          class="icon-btn"
          title="Open full-screen lyrics"
          aria-label="Open full-screen lyrics"
        >
          <Icon icon="mdi:arrow-expand" />
        </RouterLink>
        <button
          type="button"
          class="icon-btn"
          title="Close panel"
          aria-label="Close panel"
          @click="store.closeRail()"
        >
          <Icon icon="mdi:close" />
        </button>
      </div>
    </div>

    <!-- Queue Tab -->
    <template v-if="store.railTab === 'queue'">
      <div class="queue-body">
        <!-- Quick Save Queue Drawer -->
        <form v-if="saveFormOpen" class="quick-save-box" @submit.prevent="submitQuickSave">
          <div class="field-label">Save current queue</div>
          <input
            ref="saveInputRef"
            v-model="saveName"
            type="text"
            class="text-input"
            maxlength="80"
            placeholder="Queue name"
            required
          />
          <div class="quick-save-foot">
            <label class="quick-save-check">
              <input v-model="saveShared" type="checkbox" />
              Shared
            </label>
            <div class="quick-save-btns">
              <button type="button" class="btn btn-sm btn-ghost" @click="saveFormOpen = false">Cancel</button>
              <button type="submit" class="btn btn-sm btn-accent" :disabled="savingQueue || !saveName.trim()">
                {{ savingQueue ? 'Saving...' : 'Save' }}
              </button>
            </div>
          </div>
        </form>

        <!-- Now Playing -->
        <div v-if="nowPlayingItem">
          <div class="q-group-head">
            <span class="q-group-title">Now playing</span>
          </div>
          <div class="q-item current">
            <CoverArt :url="nowPlayingItem.song.coverUrl" :size="36" :radius="6" />
            <div class="q-info">
              <div class="q-title"><bdi>{{ nowPlayingItem.song.name }}</bdi></div>
              <div class="q-sub">
                <span class="meta-trunc"><bdi>{{ nowPlayingItem.song.artist || 'Unknown artist' }}</bdi></span>
                <span v-if="isAutoplayItem(nowPlayingItem.song)" class="q-auto-badge">Autoplay</span>
              </div>
            </div>
            <div class="q-end">
              <span class="q-dur mono">{{ formatDuration(nowPlayingItem.song.duration) }}</span>
            </div>
          </div>
        </div>

        <!-- Up Next -->
        <div>
          <div class="q-group-head">
            <span class="q-group-title">
              {{ upNextItems.length > 0 ? `Up next · ${upNextItems.length}` : 'Up next' }}
            </span>
            <div class="q-group-actions">
              <button
                v-if="canSaveQueue"
                type="button"
                class="text-action"
                @click="openQuickSave"
              >
                Save
              </button>
              <button
                v-if="canClearOrRemove && queueEntries.length > 0"
                type="button"
                class="text-action danger"
                @click="onClearQueue"
              >
                Clear
              </button>
            </div>
          </div>

          <div v-if="upNextItems.length === 0 && earlierItems.length === 0" class="q-empty">
            {{ nowPlayingItem ? 'Queue is empty after this track.' : 'Nothing queued yet. Search or paste a link to begin.' }}
          </div>

          <div v-else-if="upNextItems.length > 0" class="q-list">
            <div
              v-for="(item, idx) in upNextItems"
              :key="`${item.song.platform}-${item.song.id}-${item.queueIndex}`"
              class="q-item"
              :class="{
                dragging: dragFromIndex === item.queueIndex,
                'drop-above': dragOverIndex === item.queueIndex && dragFromIndex !== null && dragFromIndex > item.queueIndex,
                'drop-below': dragOverIndex === item.queueIndex && dragFromIndex !== null && dragFromIndex < item.queueIndex,
                'no-drag': !canReorder,
              }"
              :draggable="canReorder"
              @dragstart="onDragStart($event, item.queueIndex)"
              @dragover.prevent="onDragOver($event, item.queueIndex)"
              @dragleave="onDragLeave($event, item.queueIndex)"
              @drop.prevent="onDrop(item.queueIndex)"
              @dragend="onDragEnd"
              @click="onRowClick($event, item.queueIndex)"
              @dblclick="playIndex(item.queueIndex)"
            >
              <span v-if="canReorder" class="q-drag" aria-hidden="true">
                <Icon icon="mdi:drag-vertical" />
              </span>
              <span v-else class="q-drag-placeholder" />
              <CoverArt :url="item.song.coverUrl" :size="36" :radius="6" />
              <div class="q-info">
                <div class="q-title"><bdi>{{ item.song.name }}</bdi></div>
                <div class="q-sub">
                  <span class="meta-trunc"><bdi>{{ item.song.artist || 'Unknown artist' }}</bdi></span>
                  <span v-if="isAutoplayItem(item.song)" class="q-auto-badge">Autoplay</span>
                  <template v-else-if="item.song.requestedBy">
                    <span class="meta-sep">·</span>
                    <span class="meta-keep"><bdi>{{ item.song.requestedBy }}</bdi></span>
                  </template>
                </div>
              </div>
              <div class="q-end">
                <div v-if="canReorder && upNextItems.length > 1" class="q-touch-move" @click.stop>
                  <button
                    type="button"
                    class="q-move-btn"
                    :disabled="idx === 0"
                    title="Move up"
                    aria-label="Move track up"
                    @click="moveUpNext(item.queueIndex, upNextItems[idx - 1].queueIndex)"
                  >
                    <Icon icon="mdi:chevron-up" />
                  </button>
                  <button
                    type="button"
                    class="q-move-btn"
                    :disabled="idx === upNextItems.length - 1"
                    title="Move down"
                    aria-label="Move track down"
                    @click="moveUpNext(item.queueIndex, upNextItems[idx + 1].queueIndex)"
                  >
                    <Icon icon="mdi:chevron-down" />
                  </button>
                </div>
                <span class="q-dur mono">{{ formatDuration(item.song.duration) }}</span>
                <button
                  v-if="canClearOrRemove"
                  type="button"
                  class="q-rm"
                  title="Remove from queue"
                  aria-label="Remove from queue"
                  @click.stop="store.removeFromQueue(item.queueIndex)"
                >
                  <Icon icon="mdi:close" />
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- Earlier tracks in queue (when currentIndex > 0) -->
        <details v-if="earlierItems.length > 0" class="earlier-disclosure">
          <summary>Earlier in queue ({{ earlierItems.length }})</summary>
          <div class="q-list earlier-list">
            <div
              v-for="item in earlierItems"
              :key="`prev-${item.song.platform}-${item.song.id}-${item.queueIndex}`"
              class="q-item no-drag"
              @click="onRowClick($event, item.queueIndex)"
              @dblclick="playIndex(item.queueIndex)"
            >
              <span class="q-drag-placeholder" />
              <CoverArt :url="item.song.coverUrl" :size="32" :radius="6" />
              <div class="q-info">
                <div class="q-title"><bdi>{{ item.song.name }}</bdi></div>
                <div class="q-sub">
                  <span class="meta-trunc"><bdi>{{ item.song.artist || 'Unknown artist' }}</bdi></span>
                </div>
              </div>
              <div class="q-end">
                <span class="q-dur mono">{{ formatDuration(item.song.duration) }}</span>
                <button
                  v-if="canClearOrRemove"
                  type="button"
                  class="q-rm"
                  title="Remove from queue"
                  aria-label="Remove from queue"
                  @click.stop="store.removeFromQueue(item.queueIndex)"
                >
                  <Icon icon="mdi:close" />
                </button>
              </div>
            </div>
          </div>
        </details>
      </div>

      <div class="queue-foot">
        <div class="q-foot-start">
          <button
            v-if="canModeCtl"
            type="button"
            class="q-auto-toggle"
            :class="{ active: autoplayMode !== 'off' }"
            :aria-pressed="autoplayMode !== 'off'"
            :title="autoplayMode === 'off' ? 'Enable related autoplay' : 'Turn off autoplay'"
            @click="toggleAutoplay"
          >
            <Icon icon="mdi:all-inclusive" />
            <span>{{ autoplayMode === 'saved' ? 'Saved auto' : 'Autoplay' }}</span>
          </button>
          <span v-else-if="autoplayMode !== 'off'" class="q-auto-badge">
            {{ autoplayMode === 'saved' ? 'Saved auto' : 'Autoplay' }}
          </span>
          <span class="q-foot-note">
            <template v-if="store.activeBot?.fairQueue">Fair queue</template>
            <template v-else-if="canReorder">Drag to reorder</template>
            <template v-else>{{ queueEntries.length }} queued</template>
          </span>
        </div>
        <span class="mono">{{ remainingSummary }}</span>
      </div>
    </template>

    <!-- Lyrics Tab -->
    <template v-else>
      <div ref="lyricsScrollRef" class="queue-body lyrics-body">
        <div v-if="!store.currentSong" class="q-empty">
          Play a track to view synced lyrics.
        </div>
        <div v-else-if="lyricsLoading" class="q-empty">Loading lyrics...</div>
        <div v-else-if="lyricLines.length === 0" class="q-empty">
          No lyrics found for <bdi>{{ store.currentSong.name }}</bdi>.
        </div>
        <div v-else-if="lyricsUnsynced" class="lyrics-plain">
          <bdi>{{ plainLyricsText }}</bdi>
        </div>
        <div v-else class="lyrics-list">
          <button
            v-for="(line, idx) in lyricLines"
            :key="idx"
            :ref="(el) => setLyricRef(idx, el)"
            type="button"
            class="lyric-line"
            :class="{ active: idx === activeLyricIndex, seekable: canSeek }"
            @click="onLyricClick(line, idx)"
          >
            <span class="lyric-copy">
              <bdi>{{ line.text }}</bdi>
              <span v-if="line.translation" class="lyric-trans">
                <bdi>{{ line.translation }}</bdi>
              </span>
            </span>
            <span class="lyric-time mono">{{ formatClock(line.time) }}</span>
          </button>
        </div>
      </div>

      <div v-if="store.currentSong && lyricLines.length > 0 && !lyricsUnsynced" class="queue-foot">
        <span>{{ canSeek ? 'Click any line to seek' : 'Synced lyrics' }}</span>
        <span class="mono">{{ formatClock(lyricsElapsed) }}</span>
      </div>
    </template>
  </aside>
</template>

<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import { Icon } from '@iconify/vue';
import axios from 'axios';
import { usePlayerStore, type Song } from '../stores/player.js';
import { useSession } from '../composables/useSession.js';
import CoverArt from './CoverArt.vue';
import { formatClock, formatDuration } from '../utils/trackDisplay.js';

interface QueueEntry {
  song: Song;
  queueIndex: number;
}

interface LyricLine {
  time: number;
  text: string;
  translation?: string;
  synced?: boolean;
}

const store = usePlayerStore();
const session = useSession();

const canControl = computed(() => store.canUsePlayback('player.control'));
const canModeCtl = computed(() => store.canUsePlayback('player.control') || session.guestCan('playMode'));
const canReorder = computed(() => store.canUsePlayback('player.queue'));
const canClearOrRemove = computed(
  () => store.canUsePlayback('player.queue') || session.guestCan('removeClear'),
);
const canTransport = computed(
  () => store.canUsePlayback('player.control') || session.guestCan('transport'),
);
const canSeek = computed(
  () => canTransport.value && (store.currentSong?.duration ?? 0) > 0,
);
const canSaveQueue = computed(
  () =>
    store.savedQueuesEnabled &&
    !session.isGuest.value &&
    Boolean(store.activeBotId) &&
    store.queue.length > 0 &&
    session.canControlBot(store.activeBotId ?? ''),
);

const queueEntries = computed<QueueEntry[]>(() =>
  store.queue.map((song, queueIndex) => ({ song, queueIndex })),
);

const currentIdx = computed(() => {
  const idx = store.activeBot?.currentIndex;
  if (typeof idx === 'number' && idx >= 0 && idx < queueEntries.value.length) return idx;
  if (store.currentSong) {
    const found = queueEntries.value.findIndex(
      (e) => e.song.id === store.currentSong?.id && e.song.platform === store.currentSong?.platform,
    );
    if (found >= 0) return found;
  }
  return -1;
});

const nowPlayingItem = computed<QueueEntry | null>(() => {
  if (currentIdx.value >= 0) return queueEntries.value[currentIdx.value] ?? null;
  if (store.currentSong) return { song: store.currentSong, queueIndex: -1 };
  return null;
});

const upNextItems = computed<QueueEntry[]>(() => {
  if (currentIdx.value >= 0) return queueEntries.value.slice(currentIdx.value + 1);
  return queueEntries.value;
});

const earlierItems = computed<QueueEntry[]>(() => {
  if (currentIdx.value > 0) return queueEntries.value.slice(0, currentIdx.value);
  return [];
});

const autoplayMode = computed(() => {
  const m = store.activeBot?.autoplayMode;
  if (m === 'off' || m === 'related' || m === 'saved') return m;
  return store.activeBot?.autoplayEnabled ? 'saved' : 'off';
});

function isAutoplayItem(song: Song): boolean {
  return Boolean(song.isAutoplay || song.requestedBy === 'Autoplay');
}

function toggleAutoplay() {
  void store.setAutoplayMode(autoplayMode.value === 'off' ? 'related' : 'off');
}

const remainingSummary = computed(() => {
  const totalSeconds = upNextItems.value.reduce(
    (sum, item) => sum + (Number.isFinite(item.song.duration) && item.song.duration > 0 ? item.song.duration : 0),
    0,
  );
  if (totalSeconds <= 0) return upNextItems.value.length > 0 ? `${upNextItems.value.length} tracks` : '0 min';
  const mins = Math.max(1, Math.round(totalSeconds / 60));
  return `${mins} min left`;
});

// Drag-and-drop reorder
const dragFromIndex = ref<number | null>(null);
const dragOverIndex = ref<number | null>(null);

function onDragStart(e: DragEvent, queueIndex: number) {
  if (!canReorder.value) return;
  dragFromIndex.value = queueIndex;
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(queueIndex));
  }
}

function onDragOver(e: DragEvent, queueIndex: number) {
  if (dragFromIndex.value === null) return;
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
  dragOverIndex.value = queueIndex;
}

function onDragLeave(e: DragEvent, queueIndex: number) {
  const current = e.currentTarget as HTMLElement | null;
  const related = e.relatedTarget as Node | null;
  if (current && related && current.contains(related)) return;
  if (dragOverIndex.value === queueIndex) dragOverIndex.value = null;
}

async function moveUpNext(fromIndex: number, toIndex: number) {
  if (!canReorder.value || fromIndex === toIndex) return;
  await store.reorderQueue(fromIndex, toIndex);
}

async function onDrop(targetIndex: number) {
  const from = dragFromIndex.value;
  dragFromIndex.value = null;
  dragOverIndex.value = null;
  if (from === null || from === targetIndex) return;
  await store.reorderQueue(from, targetIndex);
}

function onDragEnd() {
  dragFromIndex.value = null;
  dragOverIndex.value = null;
}

function isTouchClick(e: MouseEvent): boolean {
  const pointerType = (e as PointerEvent).pointerType;
  if (pointerType) return pointerType === 'touch' || pointerType === 'pen';
  return window.matchMedia?.('(pointer: coarse)').matches ?? false;
}

function onRowClick(e: MouseEvent, queueIndex: number) {
  if (!isTouchClick(e)) return;
  void playIndex(queueIndex);
}

async function playIndex(queueIndex: number) {
  if (!canControl.value) return;
  await store.playAtIndex(queueIndex);
  await store.fetchQueue();
}

async function onClearQueue() {
  await store.clearQueue();
}

// Inline Quick Save Queue
const saveFormOpen = ref(false);
const saveName = ref('');
const saveShared = ref(false);
const savingQueue = ref(false);
const saveInputRef = ref<HTMLInputElement | null>(null);

async function openQuickSave() {
  saveFormOpen.value = true;
  saveName.value = '';
  saveShared.value = false;
  await nextTick();
  saveInputRef.value?.focus();
}

async function submitQuickSave() {
  const botId = store.activeBotId;
  if (!botId || !saveName.value.trim() || savingQueue.value) return;
  savingQueue.value = true;
  try {
    await axios.post('/api/saved-queues', {
      botId,
      name: saveName.value.trim(),
      shared: saveShared.value,
    });
    store.notify(`Saved queue "${saveName.value.trim()}"`, 'info');
    saveFormOpen.value = false;
    void store.fetchSavedQueuesCount();
  } catch (e: any) {
    store.notify(e?.response?.data?.error || 'Failed to save queue', 'error');
  } finally {
    savingQueue.value = false;
  }
}

// Lyrics Tab
const lyricLines = ref<LyricLine[]>([]);
const lyricsLoading = ref(false);
const activeLyricIndex = ref(-1);
const lyricsElapsed = ref(0);
const lyricsScrollRef = ref<HTMLElement | null>(null);
const lyricEls = new Map<number, HTMLElement>();
let lyricsTimer: ReturnType<typeof setInterval> | null = null;
let lyricsFetchSeq = 0;

const lyricsUnsynced = computed(() => lyricLines.value[0]?.synced === false);
const plainLyricsText = computed(() => lyricLines.value.map((l) => l.text).join('\n'));

function setLyricRef(idx: number, el: unknown) {
  if (el instanceof HTMLElement) {
    lyricEls.set(idx, el);
  } else {
    lyricEls.delete(idx);
  }
}

async function fetchLyrics() {
  const song = store.currentSong;
  const seq = ++lyricsFetchSeq;
  lyricEls.clear();
  activeLyricIndex.value = -1;
  if (!song) {
    lyricLines.value = [];
    return;
  }
  lyricsLoading.value = true;
  try {
    const res = await axios.get(`/api/music/lyrics/${encodeURIComponent(song.id)}`, {
      params: { platform: song.platform },
    });
    if (seq !== lyricsFetchSeq) return;
    lyricLines.value = Array.isArray(res.data?.lyrics) ? res.data.lyrics : [];
  } catch {
    if (seq === lyricsFetchSeq) lyricLines.value = [];
  } finally {
    if (seq === lyricsFetchSeq) lyricsLoading.value = false;
  }
}

function syncActiveLyric() {
  if (lyricsUnsynced.value || lyricLines.value.length === 0) return;
  const elapsed = store.liveElapsed();
  lyricsElapsed.value = elapsed;
  let idx = -1;
  for (let i = 0; i < lyricLines.value.length; i++) {
    if (lyricLines.value[i].time <= elapsed) idx = i;
    else break;
  }
  if (idx !== activeLyricIndex.value && idx >= 0) {
    activeLyricIndex.value = idx;
    const el = lyricEls.get(idx);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}

async function onLyricClick(line: LyricLine, idx: number) {
  activeLyricIndex.value = idx;
  if (!canSeek.value || !Number.isFinite(line.time) || line.time < 0) return;
  try {
    await store.seek(line.time);
  } catch {
    store.notify('Failed to seek track', 'error');
  }
}

function updateLyricsTimer() {
  if (lyricsTimer) {
    clearInterval(lyricsTimer);
    lyricsTimer = null;
  }
  if (store.railTab === 'lyrics' && store.currentSong && !lyricsUnsynced.value) {
    syncActiveLyric();
    lyricsTimer = setInterval(syncActiveLyric, 400);
  }
}

watch(
  () => `${store.currentSong?.platform ?? ''}:${store.currentSong?.id ?? ''}`,
  () => {
    if (store.railTab === 'lyrics') void fetchLyrics();
    else lyricLines.value = [];
  },
);

watch(
  () => store.railTab,
  (tab) => {
    if (tab === 'lyrics') {
      void fetchLyrics().then(updateLyricsTimer);
    } else {
      updateLyricsTimer();
    }
  },
);

watch([() => store.isPlaying, lyricsUnsynced], updateLyricsTimer);

onUnmounted(() => {
  if (lyricsTimer) clearInterval(lyricsTimer);
});
</script>

<style lang="scss" scoped>
.queue-rail {
  grid-area: queue;
  background: var(--bg-rail);
  border-inline-start: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  transition: opacity var(--dur-med) var(--ease-out), border-color var(--dur-med) var(--ease-out);
}

.queue-head {
  height: var(--topbar-h);
  padding: 0 12px 0 14px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

.rail-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
}

.rail-tab {
  height: 32px;
  padding: 0 10px;
  border-radius: var(--r-md);
  font-size: 13px;
  font-weight: 500;
  color: var(--text-secondary);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out);

  &:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  &.active {
    background: var(--bg-active);
    color: var(--text-primary);
  }
}

.tab-count {
  font-size: 11px;
  color: var(--text-muted);
}

.head-end {
  display: flex;
  align-items: center;
  gap: 2px;
}

.queue-body {
  flex: 1;
  overflow-y: auto;
  padding: 14px 10px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-height: 0;
}

.quick-save-box {
  padding: 12px;
  border-radius: var(--r-md);
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.quick-save-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.quick-save-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-secondary);
  cursor: pointer;
}

.quick-save-btns {
  display: flex;
  align-items: center;
  gap: 4px;
}

.q-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 6px;
  margin-bottom: 6px;
}

.q-group-title {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-muted);
}

.q-group-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.text-action {
  font-size: 12px;
  color: var(--text-secondary);
  transition: color var(--dur-fast) var(--ease-out);

  &:hover {
    color: var(--text-primary);
  }

  &.danger:hover {
    color: var(--danger);
  }
}

.q-empty {
  padding: 20px 10px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.5;
}

.q-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.q-item {
  display: grid;
  grid-template-columns: 16px 36px minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  padding: 6px;
  border-radius: var(--r-md);
  border: 1px solid transparent;
  border-top: 2px solid transparent;
  border-bottom: 2px solid transparent;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out),
    opacity var(--dur-fast) var(--ease-out);
  cursor: grab;
  user-select: none;

  &:active {
    cursor: grabbing;
  }

  &.no-drag {
    cursor: pointer;
    grid-template-columns: 4px 36px minmax(0, 1fr) auto;
  }

  &:hover {
    background: var(--bg-hover);

    .q-drag {
      opacity: 1;
    }

    .q-rm {
      opacity: 1;
    }
  }

  &:focus-within .q-rm {
    opacity: 1;
  }

  &.current {
    background: var(--bg-surface);
    border-color: var(--border-subtle);
    cursor: default;
    grid-template-columns: 36px minmax(0, 1fr) auto;
    padding: 8px;

    .q-title {
      color: var(--accent-ink);
    }
  }

  &.dragging {
    opacity: 0.4;
  }

  &.drop-above {
    border-top-color: var(--accent);
  }

  &.drop-below {
    border-bottom-color: var(--accent);
  }
}

.q-drag {
  color: var(--text-muted);
  display: inline-flex;
  font-size: 16px;
  opacity: 0.4;
}

.q-drag-placeholder {
  width: 4px;
}

.q-info {
  min-width: 0;
}

.q-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.q-sub {
  font-size: 12px;
  color: var(--text-muted);
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}

.q-end {
  display: flex;
  align-items: center;
  gap: 4px;
}

.q-dur {
  font-size: 11px;
  color: var(--text-muted);
}

.q-rm {
  width: 24px;
  height: 24px;
  border-radius: var(--r-sm);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  color: var(--text-muted);
  opacity: 0;
  transition:
    opacity var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    background-color var(--dur-fast) var(--ease-out);

  &:hover {
    color: var(--danger);
    background: var(--danger-soft);
  }
}

.q-touch-move {
  display: none;
  align-items: center;
  gap: 2px;
}

.q-move-btn {
  width: 24px;
  height: 24px;
  border-radius: var(--r-sm);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 16px;
  color: var(--text-secondary);

  &:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
}

@media (max-width: 768px), (pointer: coarse) {
  .q-item {
    grid-template-columns: 36px minmax(0, 1fr) auto;
    cursor: pointer;

    &.no-drag {
      grid-template-columns: 36px minmax(0, 1fr) auto;
    }
  }

  .q-drag,
  .q-drag-placeholder {
    display: none;
  }

  .q-touch-move {
    display: inline-flex;
  }

  .q-rm {
    opacity: 1;
  }
}

.earlier-disclosure {
  border-top: 1px solid var(--border-subtle);
  padding-top: 10px;

  summary {
    font-size: 12px;
    color: var(--text-muted);
    cursor: pointer;
    padding: 0 6px;
    user-select: none;

    &:hover {
      color: var(--text-primary);
    }
  }
}

.earlier-list {
  margin-top: 6px;
  opacity: 0.78;
}

.q-auto-badge {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: var(--r-full);
  background: var(--accent-soft);
  color: var(--accent-ink);
  border: 1px solid var(--accent-border);
  font-size: 10px;
  font-weight: 500;
  line-height: 1.3;
  letter-spacing: 0.01em;
}

.q-foot-start {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.q-foot-note {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.q-auto-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--r-full);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  flex-shrink: 0;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out);

  &:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  &.active {
    background: var(--accent-soft);
    border-color: var(--accent-border);
    color: var(--accent-ink);
  }
}

.queue-foot {
  padding: 10px 14px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.lyrics-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.lyric-line {
  width: 100%;
  text-align: start;
  padding: 8px 10px;
  border-radius: var(--r-md);
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  color: var(--text-muted);
  font-size: 14px;
  line-height: 1.65;
  cursor: default;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out);

  &.seekable {
    cursor: pointer;

    &:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
  }

  &.active {
    background: var(--bg-surface);
    color: var(--text-primary);
    font-weight: 500;

    .lyric-time {
      color: var(--accent-ink);
    }
  }
}

.lyric-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.lyric-trans {
  font-size: 12px;
  color: var(--text-secondary);
  font-weight: 400;
}

.lyric-time {
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.lyrics-plain {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 14px;
  line-height: 1.85;
  color: var(--text-secondary);
  padding: 6px;
}
</style>
