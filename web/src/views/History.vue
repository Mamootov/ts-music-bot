<template>
  <div class="history-page">
    <div class="page-head">
      <div>
        <h1 class="page-title">History</h1>
        <p class="page-sub">
          Tracks played by <bdi>{{ store.activeBot?.name ?? 'active bot' }}</bdi>.
        </p>
      </div>
      <div v-if="canDelete && history.length > 0" class="head-actions">
        <label class="select-all">
          <input type="checkbox" :checked="allSelected" :disabled="deleting" @change="toggleAll" />
          Select all
        </label>
        <button
          type="button"
          class="btn btn-sm btn-secondary"
          :disabled="deleting || selected.size === 0"
          @click="deleteSelected"
        >
          <Icon icon="mdi:delete-outline" />
          Delete{{ selected.size ? ` (${selected.size})` : '' }}
        </button>
        <button
          type="button"
          class="btn btn-sm btn-danger"
          :disabled="deleting"
          @click="clearAll"
        >
          Clear all
        </button>
      </div>
    </div>

    <p v-if="error" class="history-error" role="alert">{{ error }}</p>
    <div v-if="loading" class="empty-state">Loading play history...</div>
    <div v-else-if="history.length === 0" class="empty-state">No play history yet.</div>

    <div v-else class="track-table">
      <div
        v-for="(song, i) in history"
        :key="song.rowId"
        class="history-row"
        :class="{ selected: selected.has(song.rowId) }"
      >
        <input
          v-if="canDelete"
          type="checkbox"
          class="row-check"
          :aria-label="`Select ${song.name}`"
          :checked="selected.has(song.rowId)"
          :disabled="deleting"
          @change="toggle(song.rowId)"
        />
        <SongCard
          class="row-card"
          :song="song"
          :index="i + 1"
          :active="store.currentSong?.id === song.id && store.currentSong?.platform === song.platform"
          @play="store.playSong(song)"
          @playNext="store.playNextSong(song)"
          @add="store.addSong(song)"
        />
        <button
          v-if="canDelete"
          type="button"
          class="icon-btn row-del"
          title="Delete entry"
          :aria-label="`Delete history entry for ${song.name}`"
          :disabled="deleting"
          @click.stop="deleteHistory([song.rowId])"
        >
          <Icon icon="mdi:close" />
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import axios from 'axios';
import { usePlayerStore, type Song } from '../stores/player.js';
import { useSession } from '../composables/useSession.js';
import SongCard from '../components/SongCard.vue';

const store = usePlayerStore();
const { can, guestCan } = useSession();

type HistorySong = Song & { rowId: number };

const history = ref<HistorySong[]>([]);
const loading = ref(true);
const deleting = ref(false);
const error = ref('');
const selected = ref(new Set<number>());
const canDelete = computed(() => can('player.queue') || guestCan('removeClear'));
let historyVersion = 0;

const allSelected = computed(
  () => history.value.length > 0 && selected.value.size === history.value.length,
);

function toggle(rowId: number) {
  const next = new Set(selected.value);
  if (next.has(rowId)) next.delete(rowId);
  else next.add(rowId);
  selected.value = next;
}

function toggleAll() {
  selected.value = allSelected.value
    ? new Set<number>()
    : new Set(history.value.map((s) => s.rowId));
}

async function deleteHistory(ids: number[] | null) {
  const botId = store.activeBotId;
  if (!botId || !canDelete.value || deleting.value) return;
  const version = historyVersion;
  const url = `/api/player/${encodeURIComponent(botId)}/history`;
  deleting.value = true;
  error.value = '';
  try {
    if (ids?.length === 1) {
      await axios.delete(`${url}/${ids[0]}`);
    } else {
      await axios.delete(url, { data: ids ? { ids } : { all: true } });
    }
    if (version !== historyVersion) return;
    const removed = new Set(ids);
    history.value = ids ? history.value.filter((song) => !removed.has(song.rowId)) : [];
    selected.value = ids ? new Set([...selected.value].filter((id) => !removed.has(id))) : new Set();
    store.recentHistory = history.value;
  } catch {
    if (version === historyVersion) error.value = 'Failed to delete play history. Please try again.';
  } finally {
    if (version === historyVersion) deleting.value = false;
  }
}

function deleteSelected() {
  if (selected.value.size) void deleteHistory([...selected.value]);
}

function clearAll() {
  if (window.confirm('Clear all play history? This action cannot be undone.')) void deleteHistory(null);
}

watch(
  () => store.activeBotId,
  async (botId, _previous, onCleanup) => {
    historyVersion++;
    history.value = [];
    selected.value = new Set();
    deleting.value = false;
    error.value = '';
    loading.value = !!botId;
    if (!botId) return;

    const controller = new AbortController();
    onCleanup(() => controller.abort());
    try {
      const { data } = await axios.get(`/api/player/${encodeURIComponent(botId)}/history`, {
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        history.value = data.history ?? [];
        store.recentHistory = history.value;
      }
    } catch {
      if (!controller.signal.aborted) error.value = 'Failed to load play history.';
    } finally {
      if (!controller.signal.aborted) loading.value = false;
    }
  },
  { immediate: true, flush: 'sync' },
);

onMounted(async () => {
  if (!store.activeBotId) await store.fetchBots();
});
</script>

<style lang="scss" scoped>
.history-page {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.head-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.select-all {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-secondary);
  cursor: pointer;
  user-select: none;
  accent-color: var(--accent);
}

.history-error {
  color: var(--danger);
  font-size: 13px;
  margin: 0;
}

.history-row {
  display: flex;
  align-items: center;
  gap: 6px;
  border-radius: var(--r-md);

  &.selected {
    background: var(--accent-soft);
  }
}

.row-check {
  flex: none;
  margin-inline-start: 8px;
  cursor: pointer;
  accent-color: var(--accent);
}

.row-card {
  flex: 1;
  min-width: 0;
}

.row-del {
  color: var(--text-muted);

  &:hover:not(:disabled) {
    color: var(--danger);
    background: var(--danger-soft);
  }
}
</style>
