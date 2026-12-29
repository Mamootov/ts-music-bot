<template>
  <div class="saved-queues-page">
    <div class="page-head">
      <div>
        <h1 class="page-title">Saved queues</h1>
        <p class="page-sub">Reusable track lists for quick loading or room autoplay.</p>
      </div>
    </div>

    <div v-if="disabled" class="empty-state">
      Saved queues are disabled. Enable "Saved queues" in Settings → Music &amp; audio to use this page.
    </div>

    <template v-else>
      <section class="save-card">
        <div class="save-card-head">
          <div>
            <h2 class="save-title">Save current queue</h2>
            <p class="save-hint">
              Snapshot <strong><bdi>{{ activeBotName }}</bdi></strong>'s live queue for later playback.
            </p>
          </div>
        </div>
        <form class="save-row" @submit.prevent="onSave">
          <input
            v-model="newName"
            class="text-input save-input"
            type="text"
            placeholder="Queue name (e.g. Late Night Synthwave)"
            maxlength="80"
          />
          <label class="shared-check">
            <input v-model="newShared" type="checkbox" />
            Shared with room
          </label>
          <button type="submit" class="btn btn-accent" :disabled="!canSave || saving">
            {{ saving ? 'Saving...' : 'Save queue' }}
          </button>
        </form>
      </section>

      <div v-if="loading" class="empty-state">Loading saved queues...</div>
      <div v-else-if="queues.length === 0" class="empty-state">No saved queues yet.</div>

      <div v-else class="saved-grid">
        <div v-for="q in queues" :key="q.id" class="saved-card">
          <div class="saved-card-top">
            <div class="saved-title-wrap">
              <h3 class="saved-name"><bdi>{{ q.name }}</bdi></h3>
              <div class="saved-meta mono">
                {{ q.songCount }} {{ q.songCount === 1 ? 'track' : 'tracks' }}
              </div>
            </div>
            <span class="status-pill" :class="{ ok: isShared(q) }">
              {{ isShared(q) ? 'Shared' : 'Private' }}
            </span>
          </div>
          <div class="saved-card-foot">
            <button
              type="button"
              class="btn btn-sm btn-accent"
              :disabled="!canReplace || busyId === q.id"
              @click="onLoad(q, 'replace')"
            >
              Load
            </button>
            <button
              type="button"
              class="btn btn-sm btn-secondary"
              :disabled="!canAppend || busyId === q.id"
              @click="onLoad(q, 'append')"
            >
              Append
            </button>
            <button
              type="button"
              class="btn btn-sm btn-ghost delete-btn"
              :disabled="busyId === q.id"
              @click="onDelete(q)"
            >
              Delete
            </button>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { usePlayerStore } from '../stores/player.js';
import { useSavedQueues } from '../composables/useSavedQueues.js';
import { isShared, type SavedQueueMeta } from '../composables/savedQueues.js';
import { useSession } from '../composables/useSession.js';

const store = usePlayerStore();
const { canControlBot } = useSession();
const { queues, loading, disabled, list, save, load, remove } = useSavedQueues();

const newName = ref('');
const newShared = ref(false);
const saving = ref(false);
const busyId = ref<number | null>(null);

const activeBotId = computed(() => store.activeBotId);
const activeBotName = computed(() => store.activeBot?.name ?? 'no bot selected');
const canSave = computed(
  () => !!activeBotId.value && canControlBot(activeBotId.value) && newName.value.trim().length > 0,
);
const canAppend = computed(() => store.canUsePlayback('player.queue'));
const canReplace = computed(() => canAppend.value && store.canUsePlayback('player.control'));

async function onSave() {
  if (!canSave.value || saving.value) return;
  saving.value = true;
  try {
    const trimmed = newName.value.trim();
    await save(activeBotId.value!, trimmed, newShared.value);
    store.savedQueuesCount = queues.value.length;
    store.notify(`Saved "${trimmed}"`, 'info');
    newName.value = '';
    newShared.value = false;
  } catch (e: unknown) {
    const msg = (e as { response?: { data?: { error?: string } } })?.response?.data?.error;
    store.notify(msg || 'Failed to save queue', 'error');
  } finally {
    saving.value = false;
  }
}

async function onLoad(q: SavedQueueMeta, mode: 'replace' | 'append') {
  if (!activeBotId.value || !(mode === 'append' ? canAppend.value : canReplace.value)) return;
  busyId.value = q.id;
  try {
    const res = await load(q.id, activeBotId.value, mode);
    if (res.ok === false && res.message) {
      store.notify(res.message, 'error');
    } else {
      store.notify(
        mode === 'append'
          ? `Appended "${q.name}" (${res.loaded} tracks)`
          : `Loaded "${q.name}" (${res.loaded} tracks)`,
        'info',
      );
    }
    void store.fetchQueue();
  } catch (e: unknown) {
    const err = e as { response?: { data?: { error?: string; message?: string } } };
    store.notify(err?.response?.data?.error || err?.response?.data?.message || 'Failed to load queue', 'error');
  } finally {
    busyId.value = null;
  }
}

async function onDelete(q: SavedQueueMeta) {
  busyId.value = q.id;
  try {
    await remove(q.id);
    store.savedQueuesCount = queues.value.length;
    store.notify(`Deleted "${q.name}"`, 'info');
  } catch {
    store.notify('Failed to delete queue', 'error');
  } finally {
    busyId.value = null;
  }
}

onMounted(async () => {
  if (!store.activeBotId) await store.fetchBots();
  await list();
  store.savedQueuesCount = queues.value.length;
});
</script>

<style lang="scss" scoped>
.saved-queues-page {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.save-card {
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--r-lg);
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.save-title {
  font-size: 14px;
  font-weight: 600;
  margin: 0;
  color: var(--text-primary);
}

.save-hint {
  font-size: 12px;
  color: var(--text-secondary);
  margin: 4px 0 0;
}

.save-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.save-input {
  flex: 1;
  min-width: 200px;
}

.shared-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-secondary);
  white-space: nowrap;
  cursor: pointer;
  accent-color: var(--accent);
}

.saved-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;

  @media (max-width: 1180px) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  @media (max-width: 768px) {
    grid-template-columns: 1fr;
  }
}

.saved-card {
  padding: 16px;
  border-radius: var(--r-lg);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 14px;
  transition: border-color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out);

  &:hover {
    border-color: var(--border-default);
    background: var(--bg-elevated);
  }
}

.saved-card-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.saved-title-wrap {
  min-width: 0;
}

.saved-name {
  font-size: 14px;
  font-weight: 600;
  margin: 0;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.saved-meta {
  font-size: 12px;
  color: var(--text-muted);
  margin-top: 2px;
}

.saved-card-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.delete-btn {
  margin-inline-start: auto;

  &:hover:not(:disabled) {
    color: var(--danger);
    background: var(--danger-soft);
  }
}
</style>
