<template>
  <section class="dj-editor" aria-label="Temporary DJ Access">
    <p class="dj-hint">Temporarily allow this member to control playback and manage the queue on an accessible bot.</p>
    <p v-if="activeGrant" class="dj-status" role="status">
      {{ bots.find(bot => bot.id === activeGrant?.botId)?.name ?? activeGrant.botId }}
      · expires {{ new Date(activeGrant.expiresAt).toLocaleString() }}
    </p>
    <p v-else-if="loading">Loading grants...</p>
    <p v-else-if="!loadFailed">No active temporary DJ grant.</p>
    <form v-if="!loading && !loadFailed" class="dj-form" @submit.prevent="grantDj">
      <label>
        Bot
        <select v-model="botId" :disabled="busy || eligibleBots.length === 0" required>
          <option value="" disabled>{{ eligibleBots.length ? 'Select a bot' : 'No accessible bots for this member' }}</option>
          <option v-for="bot in eligibleBots" :key="bot.id" :value="bot.id">{{ bot.name }}</option>
        </select>
      </label>
      <label>
        Duration (minutes)
        <input v-model.number="minutes" type="number" min="1" max="1440" step="1" :disabled="busy" required />
      </label>
      <button type="submit" class="primary" :disabled="busy || !canSubmit">
        {{ activeGrant ? 'Update Grant' : 'Grant Temporary DJ' }}
      </button>
      <button v-if="activeGrant" type="button" :disabled="busy" @click="revokeDj">Revoke</button>
    </form>
    <p v-if="error" class="dj-error" role="alert">{{ error }}</p>
    <button v-if="loadFailed" type="button" @click="load">Retry</button>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';

interface DjGrant {
  botId: string;
  expiresAt: number;
}

interface DjGrantResponse {
  grant: DjGrant | null;
  bots: 'all' | string[];
  serverTime: number;
}

const props = defineProps<{ memberId: string; bots: Array<{ id: string; name: string }> }>();
const endpoint = `/api/users/${encodeURIComponent(props.memberId)}/dj-grant`;
const activeGrant = ref<DjGrant | null>(null);
const botAccess = ref<'all' | string[]>([]);
const botId = ref('');
const minutes = ref(30);
const busy = ref(false);
const loading = ref(true);
const loadFailed = ref(false);
const error = ref('');
const abort = new AbortController();
let expiryTimer: ReturnType<typeof setTimeout> | undefined;

const eligibleBots = computed(() => {
  const access = botAccess.value;
  return props.bots.filter(bot => access === 'all' || access.includes(bot.id));
});
const canSubmit = computed(() => eligibleBots.value.some(bot => bot.id === botId.value)
  && Number.isSafeInteger(minutes.value) && minutes.value >= 1 && minutes.value <= 1440);

function showGrant(grant: DjGrant | null, serverTime = Date.now()) {
  clearTimeout(expiryTimer);
  activeGrant.value = grant;
  if (grant) {
    expiryTimer = setTimeout(() => { activeGrant.value = null; }, Math.max(0, grant.expiresAt - serverTime));
  }
}

async function send(method: 'GET' | 'PUT' | 'DELETE', body?: { botId: string; durationMinutes: number }) {
  const res = await fetch(endpoint, {
    method,
    signal: abort.signal,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    throw new Error(detail.error ?? `HTTP ${res.status}`);
  }
  return res.status === 204 ? null : await res.json() as DjGrantResponse;
}

async function load() {
  loading.value = true;
  loadFailed.value = false;
  error.value = '';
  try {
    const data = await send('GET');
    if (!data || abort.signal.aborted) return;
    botAccess.value = data.bots;
    showGrant(data.grant, data.serverTime);
    botId.value = data.grant?.botId ?? eligibleBots.value[0]?.id ?? '';
  } catch {
    if (abort.signal.aborted) return;
    loadFailed.value = true;
    error.value = 'Failed to load temporary DJ grant.';
  } finally {
    loading.value = false;
  }
}

async function grantDj() {
  if (!canSubmit.value || busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    const data = await send('PUT', { botId: botId.value, durationMinutes: minutes.value });
    if (data && !abort.signal.aborted) {
      botAccess.value = data.bots;
      showGrant(data.grant, data.serverTime);
    }
  } catch (err) {
    if (!abort.signal.aborted) error.value = `Grant failed: ${(err as Error).message}`;
  } finally {
    busy.value = false;
  }
}

async function revokeDj() {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    await send('DELETE');
    if (!abort.signal.aborted) showGrant(null);
  } catch (err) {
    if (!abort.signal.aborted) error.value = `Revoke failed: ${(err as Error).message}`;
  } finally {
    busy.value = false;
  }
}

onMounted(load);
onUnmounted(() => {
  abort.abort();
  clearTimeout(expiryTimer);
});
</script>

<style scoped>
.dj-editor {
  display: grid;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--r-md);
  background: var(--bg-surface);
  font-size: 12px;
}

.dj-editor p { margin: 0; }
.dj-hint { color: var(--text-secondary); }
.dj-status { font-weight: 500; color: var(--accent-ink); }
.dj-error { color: var(--danger); }

.dj-form {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 8px;
}

.dj-form label {
  display: grid;
  gap: 4px;
  color: var(--text-secondary);
  font-weight: 500;
}

.dj-editor :is(select, input, button) {
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--border-default);
  border-radius: var(--r-sm);
  background: var(--bg-rail);
  color: var(--text-primary);
  font: inherit;
}

.dj-form input { width: 88px; }
.dj-editor button { width: fit-content; cursor: pointer; }
.dj-editor button.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-on);
}

.dj-editor button:disabled { opacity: .45; cursor: not-allowed; }
</style>
