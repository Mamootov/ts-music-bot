<template>
  <header class="topbar">
    <!-- Unified URL-Aware Omnibar -->
    <div ref="omnibarWrapRef" class="omnibar-wrap">
      <div class="omnibar" :class="{ 'url-mode': Boolean(detectedUrl) }">
        <Icon icon="mdi:magnify" class="omni-ico" />
        <input
          ref="omnibarInputRef"
          v-model="queryText"
          type="search"
          autocomplete="off"
          spellcheck="false"
          placeholder="Search YouTube, SoundCloud, libraries — or paste a Spotify / stream URL..."
          aria-label="Search tracks or paste a URL"
          @focus="omnibarFocused = true"
          @input="omnibarFocused = true"
          @keydown.enter.prevent="onOmnibarEnter"
          @keydown.esc="onOmnibarEsc"
        />
        <button
          v-if="queryText"
          type="button"
          class="omnibar-clear"
          aria-label="Clear search"
          @click="clearOmnibar"
        >
          <Icon icon="mdi:close" />
        </button>
        <span v-else class="kbd">Ctrl K</span>
        <button
          v-if="canUpload"
          type="button"
          class="omnibar-upload"
          :disabled="uploading"
          title="Upload local audio or video files"
          aria-label="Upload local audio or video files"
          @click="openQuickUpload"
        >
          <Icon :icon="uploading ? 'mdi:loading' : 'mdi:tray-arrow-up'" :class="{ spin: uploading }" />
        </button>
        <input
          v-if="canUpload"
          ref="quickUploadRef"
          type="file"
          multiple
          class="sr-only-input"
          accept="audio/*,video/*,.mp3,.flac,.wav,.m4a,.aac,.ogg,.opus,.webm,.wma,.alac,.aiff,.ape,.mp4,.mov,.avi,.mkv,.flv,.wmv,.m4v,.mpg,.mpeg,.3gp,.ts,.m2ts,.ogv"
          @change="onQuickUploadFiles"
        />
      </div>

      <!-- URL Detection Popover -->
      <div v-if="detectedUrl && omnibarFocused" class="url-popover" role="region" aria-label="Detected link actions">
        <div>
          <div class="url-detected">
            <span class="source-dot" :class="detectedUrl.dotClass" />
            <span>{{ detectedUrl.title }}</span>
          </div>
          <div class="url-note">{{ detectedUrl.note }}</div>
        </div>
        <div class="url-actions">
          <button
            v-if="canPlayNow"
            type="button"
            class="btn btn-sm btn-accent"
            :disabled="urlBusy || !store.activeBotId"
            @click="runUrlAction('play')"
          >
            <Icon icon="mdi:play" />
            {{ urlBusy ? 'Working...' : 'Play now' }}
          </button>
          <button
            v-if="canQueue"
            type="button"
            class="btn btn-sm btn-secondary"
            :disabled="urlBusy || !store.activeBotId"
            @click="runUrlAction('enqueue')"
          >
            <Icon icon="mdi:playlist-plus" />
            Add to queue
          </button>
          <button
            type="button"
            class="btn btn-sm btn-ghost"
            :disabled="urlBusy"
            @click="runUrlAction('inspect')"
          >
            Inspect tracks
          </button>
        </div>
      </div>
    </div>

    <!-- Right: Room Status Pill + Popover -->
    <div class="topbar-right">
      <div ref="roomWrapRef" class="room-pill-wrap">
        <button
          type="button"
          class="room-pill"
          :aria-expanded="roomOpen"
          aria-haspopup="dialog"
          @click="toggleRoomPopover"
        >
          <span class="status-dot" :class="botDotClass" />
          <span class="room-pill-state">{{ botStateLabel }}</span>
          <template v-if="activeBot?.channelName">
            <span class="room-pill-sep">·</span>
            <span class="room-pill-chan"><bdi>#{{ activeBot.channelName }}</bdi></span>
          </template>
          <template v-else-if="activeBot">
            <span class="room-pill-sep">·</span>
            <span class="room-pill-chan"><bdi>{{ activeBot.name }}</bdi></span>
          </template>
          <span v-if="activeBot?.loudnessNormalization" class="room-pill-tag">R128</span>
          <span v-if="activeBot?.fairQueue" class="room-pill-tag">Fair</span>
          <span v-if="autoplayActive" class="room-pill-tag">Auto</span>
          <Icon icon="mdi:chevron-down" class="room-pill-chev" :class="{ open: roomOpen }" />
        </button>

        <!-- Room Controls & Diagnostics Popover -->
        <div v-if="roomOpen" class="room-popover" role="dialog" aria-label="Room controls and diagnostics">
          <!-- Mobile Bot Switcher (when LeftRail is hidden) -->
          <div v-if="!store.isScoped && controllableBots.length > 1" class="mobile-bot-switch">
            <label class="field-label" for="mobile-bot-select">Active bot</label>
            <select
              id="mobile-bot-select"
              class="select-input"
              :value="store.activeBotId ?? ''"
              @change="onMobileBotChange"
            >
              <option v-for="b in controllableBots" :key="b.id" :value="b.id">
                {{ b.name }}{{ b.channelName ? ` (#${b.channelName})` : '' }} — {{ b.connected ? (b.playing && !b.paused ? 'On air' : b.paused ? 'Paused' : 'Idle') : 'Offline' }}
              </option>
            </select>
          </div>

          <div v-if="!activeBot" class="pop-empty">
            No bot instance selected. Add one in Settings.
          </div>

          <!-- Read-only view for non-managers -->
          <template v-else-if="!canManageBot">
            <div class="diag-list">
              <div class="diag-item">
                <span class="diag-k">Bot</span>
                <span class="diag-v"><bdi>{{ activeBot.name }}</bdi></span>
              </div>
              <div class="diag-item">
                <span class="diag-k">Channel</span>
                <span class="diag-v"><bdi>{{ activeBot.channelName ? `#${activeBot.channelName}` : '—' }}</bdi></span>
              </div>
              <div class="diag-item">
                <span class="diag-k">Status</span>
                <span class="diag-v" :class="{ ok: activeBot.connected }">{{ botStateLabel }}</span>
              </div>
              <div class="diag-item">
                <span class="diag-k">Loudness norm (R128)</span>
                <span class="diag-v">{{ activeBot.loudnessNormalization ? 'On' : 'Off' }}</span>
              </div>
              <div class="diag-item">
                <span class="diag-k">Fair queue</span>
                <span class="diag-v">{{ activeBot.fairQueue ? 'On' : 'Off' }}</span>
              </div>
              <div class="diag-item">
                <span class="diag-k">Autoplay</span>
                <span class="diag-v">{{ autoplayStatusLabel }}</span>
              </div>
            </div>
          </template>

          <!-- Manager / Admin Controls -->
          <template v-else>
            <div v-if="session.isAdmin.value" class="pop-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                class="pop-tab"
                :class="{ active: popTab === 'controls' }"
                :aria-selected="popTab === 'controls'"
                @click="popTab = 'controls'"
              >
                Room controls
              </button>
              <button
                type="button"
                role="tab"
                class="pop-tab"
                :class="{ active: popTab === 'diagnostics' }"
                :aria-selected="popTab === 'diagnostics'"
                @click="openDiagnosticsTab"
              >
                Diagnostics
              </button>
            </div>

            <!-- Room Controls Tab -->
            <div v-if="popTab === 'controls'" class="pop-body">
              <!-- Live TeamSpeak Channel Switcher -->
              <div class="field-row">
                <label class="field-label" for="room-channel-select">TeamSpeak channel</label>
                <div v-if="!activeBot.connected" class="field-hint">
                  Bot is disconnected. Connect it to browse and switch channels live.
                </div>
                <div v-else-if="channelsLoading" class="field-hint">Loading channels...</div>
                <template v-else>
                  <div class="channel-move-row">
                    <select
                      id="room-channel-select"
                      v-model="selectedChannelId"
                      class="select-input"
                      :disabled="channelMoving || channels.length === 0"
                    >
                      <option v-if="channels.length === 0" value="">No channels listed</option>
                      <option v-for="ch in formattedChannels" :key="ch.id" :value="ch.id">
                        {{ ch.label }}
                      </option>
                    </select>
                    <button
                      type="button"
                      class="btn btn-sm btn-secondary btn-rect"
                      :disabled="channelMoving || !selectedChannelId || selectedChannelId === currentChannelId"
                      @click="onMoveChannel"
                    >
                      {{ channelMoving ? '...' : 'Move' }}
                    </button>
                  </div>
                  <input
                    v-if="selectedChannelNeedsPassword"
                    v-model="channelPassword"
                    type="password"
                    class="text-input"
                    placeholder="Channel password"
                    autocomplete="off"
                    @keydown.enter.prevent="onMoveChannel"
                  />
                </template>
              </div>

              <hr class="pop-divider" />

              <!-- Room Settings Toggles -->
              <div v-if="roomLoading && !roomData" class="field-hint">Loading room settings...</div>
              <template v-else-if="roomData">
                <div class="toggle-row">
                  <div>
                    <div class="toggle-title">Loudness normalization</div>
                    <div class="toggle-desc">EBU R128 balance across tracks</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    class="switch"
                    :class="{ on: roomData.settings.loudnessNormalization }"
                    :aria-checked="roomData.settings.loudnessNormalization"
                    :disabled="roomSaving"
                    @click="toggleRoomSetting('loudnessNormalization')"
                  />
                </div>

                <div class="toggle-row">
                  <div>
                    <div class="toggle-title">Fair queue</div>
                    <div class="toggle-desc">Round-robin requests per user</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    class="switch"
                    :class="{ on: roomData.settings.fairQueue }"
                    :aria-checked="roomData.settings.fairQueue"
                    :disabled="roomSaving"
                    @click="toggleRoomSetting('fairQueue')"
                  />
                </div>

                <div class="field-row">
                  <label class="field-label" for="room-autoplay-mode">Autoplay mode</label>
                  <select
                    id="room-autoplay-mode"
                    class="select-input"
                    :value="roomData.settings.autoplayMode"
                    :disabled="roomSaving"
                    @change="onAutoplayModeChange"
                  >
                    <option value="off">Off</option>
                    <option value="related">Related tracks (YouTube &amp; SoundCloud)</option>
                    <option value="saved">Saved queue</option>
                  </select>
                </div>

                <div v-if="roomData.settings.autoplayMode === 'saved'" class="field-row">
                  <label class="field-label" for="room-autoplay-select">Saved queue</label>
                  <select
                    id="room-autoplay-select"
                    class="select-input"
                    :value="roomData.settings.autoplayQueueId ?? ''"
                    :disabled="roomSaving || !roomData.savedQueuesEnabled || roomData.queues.length === 0"
                    @change="onAutoplayQueueChange"
                  >
                    <option value="">Select a shared queue...</option>
                    <option v-for="q in roomData.queues" :key="q.id" :value="String(q.id)">
                      {{ q.name }} · {{ q.songCount }} tracks
                    </option>
                  </select>
                  <p v-if="!roomData.savedQueuesEnabled" class="field-hint">
                    Enable Saved Queues in Settings to use saved-queue autoplay.
                  </p>
                  <p v-else-if="roomData.queues.length === 0" class="field-hint">
                    Save a shared queue first to play it on autoplay.
                  </p>
                </div>
              </template>

              <p v-if="popNotice" class="pop-notice" role="status">{{ popNotice }}</p>
            </div>

            <!-- Diagnostics Tab (Admin Only) -->
            <div v-else-if="session.isAdmin.value" class="pop-body">
              <div v-if="diagLoading" class="field-hint">Running diagnostics...</div>
              <template v-else-if="diagReport">
                <div class="diag-summary">{{ diagnose(diagReport) }}</div>
                <div class="diag-list">
                  <div class="diag-item">
                    <span class="diag-k">TeamSpeak</span>
                    <span class="diag-v" :class="{ ok: diagReport.connected }">
                      {{ diagReport.connected ? 'Connected' : 'Disconnected' }}
                    </span>
                  </div>
                  <div class="diag-item">
                    <span class="diag-k">FFmpeg</span>
                    <span class="diag-v" :class="{ ok: diagReport.ffmpegAvailable }">
                      {{ diagReport.ffmpegAvailable ? 'Ready' : 'Missing' }}
                    </span>
                  </div>
                  <div class="diag-item">
                    <span class="diag-k">yt-dlp</span>
                    <span class="diag-v" :class="{ ok: diagReport.ytdlpAvailable === true }">
                      {{ diagReport.ytdlpAvailable === true ? 'Ready' : diagReport.ytdlpAvailable === false ? 'Missing' : 'Unknown' }}
                    </span>
                  </div>
                  <div class="diag-item">
                    <span class="diag-k">Voice encryption</span>
                    <span class="diag-v">{{ diagReport.encryptedVoice ? 'On' : 'Off' }}</span>
                  </div>
                  <div class="diag-item">
                    <span class="diag-k">Frames (10s)</span>
                    <span class="diag-v">{{ diagReport.last10s.decoded }} dec / {{ diagReport.last10s.accepted }} sent</span>
                  </div>
                  <div class="diag-item">
                    <span class="diag-k">Last source</span>
                    <span class="diag-v">{{ diagReport.source.platform || 'None' }} ({{ diagReport.source.status || 'idle' }})</span>
                  </div>
                </div>
                <div class="pop-actions">
                  <button
                    type="button"
                    class="btn btn-sm btn-secondary"
                    :disabled="toneBusy || !diagReport.connected || diagReport.playing || diagReport.paused || diagReport.toneActive"
                    @click="sendTestTone"
                  >
                    {{ toneBusy ? 'Sending...' : 'Send 3s test tone' }}
                  </button>
                  <button type="button" class="btn btn-sm btn-ghost" @click="copyDiagnostics">
                    Copy JSON
                  </button>
                </div>
              </template>
              <p v-if="popNotice" class="pop-notice" role="status">{{ popNotice }}</p>
            </div>
          </template>
        </div>
      </div>
    </div>
  </header>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import axios from 'axios';
import { usePlayerStore, type AutoplayMode, type Song, type TsChannel } from '../stores/player.js';
import { useSession } from '../composables/useSession.js';
import { diagnose, type Report } from './roomDiagnostics.js';
import { detectOmnibarUrl, formatChannelOptions, isCollectionUrl } from '../utils/trackDisplay.js';

interface RoomPayload {
  settings: {
    fairQueue: boolean;
    loudnessNormalization: boolean;
    autoplayQueueId: number | null;
    autoplayMode: AutoplayMode;
  };
  savedQueuesEnabled: boolean;
  queues: { id: number; name: string; songCount: number }[];
}

const store = usePlayerStore();
const session = useSession();
const route = useRoute();
const router = useRouter();

const omnibarWrapRef = ref<HTMLElement | null>(null);
const omnibarInputRef = ref<HTMLInputElement | null>(null);
const roomWrapRef = ref<HTMLElement | null>(null);
const quickUploadRef = ref<HTMLInputElement | null>(null);

const queryText = ref(typeof route.query.q === 'string' ? route.query.q : '');
const omnibarFocused = ref(false);
const urlBusy = ref(false);
const uploading = ref(false);

const roomOpen = ref(false);
const popTab = ref<'controls' | 'diagnostics'>('controls');
const roomData = ref<RoomPayload | null>(null);
const roomLoading = ref(false);
const roomSaving = ref(false);
const channels = ref<TsChannel[]>([]);
const channelsLoading = ref(false);
const currentChannelId = ref<string | null>(null);
const selectedChannelId = ref('');
const channelPassword = ref('');
const channelMoving = ref(false);
const diagReport = ref<Report | null>(null);
const diagLoading = ref(false);
const toneBusy = ref(false);
const popNotice = ref('');

const activeBot = computed(() => store.activeBot);
const controllableBots = computed(() => store.bots.filter((b) => session.canControlBot(b.id)));
const canManageBot = computed(() => session.can('bot.manage'));
const canUpload = computed(() => {
  if (!store.enabledProviders.includes('local')) return false;
  return session.isGuest.value ? session.guestCan('uploadLocalAudio') : session.can('player.queue');
});
const canPlayNow = computed(() => {
  if (store.canUsePlayback('player.control')) return true;
  return isCollectionUrl(queryText.value)
    ? session.guestCan('playCollection')
    : session.guestCan('playNow');
});
const canQueue = computed(() => store.canUsePlayback('player.queue') || session.guestCan('addToQueue'));
const detectedUrl = computed(() => detectOmnibarUrl(queryText.value));
const formattedChannels = computed(() => formatChannelOptions(channels.value));

const botDotClass = computed(() => {
  const bot = activeBot.value;
  if (!bot?.connected) return 'offline';
  if (bot.paused) return 'paused';
  if (bot.playing) return 'online';
  return '';
});

const botStateLabel = computed(() => {
  const bot = activeBot.value;
  if (!bot) return 'No bot';
  if (!bot.connected) return 'Offline';
  if (bot.playing && !bot.paused) return 'On air';
  if (bot.paused) return 'Paused';
  return 'Idle';
});

const autoplayMode = computed<AutoplayMode>(() => {
  const m = activeBot.value?.autoplayMode;
  if (m === 'off' || m === 'related' || m === 'saved') return m;
  return activeBot.value?.autoplayEnabled ? 'saved' : 'off';
});

const autoplayActive = computed(() => autoplayMode.value !== 'off');

const autoplayStatusLabel = computed(() => {
  if (autoplayMode.value === 'related') return 'Related tracks';
  if (autoplayMode.value === 'saved') return 'Saved queue';
  return 'Off';
});

const selectedChannelNeedsPassword = computed(() => {
  const ch = channels.value.find((c) => c.id === selectedChannelId.value);
  return Boolean(ch?.hasPassword && ch.id !== currentChannelId.value);
});

watch(
  () => route.query.q,
  (val) => {
    if (route.name === 'search') {
      const next = typeof val === 'string' ? val : '';
      if (next !== queryText.value) queryText.value = next;
    }
  },
);

watch(
  () => `${store.activeBotId ?? ''}|${activeBot.value?.connected ? '1' : '0'}`,
  () => {
    if (roomOpen.value) {
      void loadRoomControls();
      if (popTab.value === 'diagnostics' && session.isAdmin.value) {
        void loadDiagnostics();
      }
    }
  },
);

function openQuickUpload() {
  quickUploadRef.value?.click();
}

async function onQuickUploadFiles(e: Event) {
  const input = e.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';
  if (files.length === 0 || uploading.value) return;
  uploading.value = true;
  store.notify(`Uploading ${files.length} file${files.length === 1 ? '' : 's'}...`, 'info');
  let okCount = 0;
  for (const file of files) {
    try {
      await axios.post('/api/music/local/upload', file, {
        headers: {
          'Content-Type': file.type || 'application/octet-stream',
          'X-Filename': encodeURIComponent(file.name),
        },
        maxBodyLength: Infinity,
      });
      okCount += 1;
    } catch (err: any) {
      store.notify(err?.response?.data?.error || `Failed to upload ${file.name}`, 'error');
    }
  }
  uploading.value = false;
  if (okCount > 0) {
    store.notify(`Uploaded ${okCount} local track${okCount === 1 ? '' : 's'}`, 'info');
  }
}

function focusOmnibar() {
  omnibarInputRef.value?.focus();
  omnibarInputRef.value?.select();
}

function clearOmnibar() {
  queryText.value = '';
  if (route.name === 'search' && route.query.q) {
    void router.replace({ path: '/search', query: { ...route.query, q: undefined } });
  }
  omnibarInputRef.value?.focus();
}

function onOmnibarEsc() {
  omnibarFocused.value = false;
  omnibarInputRef.value?.blur();
}

async function onOmnibarEnter() {
  const trimmed = queryText.value.trim();
  if (!trimmed) return;
  if (detectedUrl.value) {
    if (canPlayNow.value && store.activeBotId) {
      await runUrlAction('play');
    } else {
      await runUrlAction('inspect');
    }
    return;
  }
  omnibarFocused.value = false;
  await router.push({ path: '/search', query: { q: trimmed } });
}

async function runUrlAction(action: 'play' | 'enqueue' | 'inspect') {
  const url = queryText.value.trim();
  if (!url || urlBusy.value) return;
  urlBusy.value = true;
  try {
    if (action === 'play' || action === 'enqueue') {
      const res = await store.playUrl(url, action === 'enqueue');
      if (res.ok) {
        queryText.value = '';
        omnibarFocused.value = false;
      }
    } else {
      const { data } = await axios.post<{
        songs?: Song[];
        song?: Song;
        sourceKind?: string;
        collectionName?: string;
      }>('/api/music/resolve-url', { url });
      const songs = Array.isArray(data.songs) ? data.songs : data.song ? [data.song] : [];
      store.pendingResolvedUrl = {
        url,
        songs,
        sourceKind: data.sourceKind,
        collectionName: data.collectionName,
      };
      omnibarFocused.value = false;
      await router.push('/search');
    }
  } catch (e: any) {
    store.notify(e?.response?.data?.error || 'Could not resolve URL', 'error');
  } finally {
    urlBusy.value = false;
  }
}

function onMobileBotChange(e: Event) {
  const id = (e.target as HTMLSelectElement).value;
  if (id) store.setActiveBotId(id);
}

async function toggleRoomPopover() {
  roomOpen.value = !roomOpen.value;
  if (roomOpen.value) {
    popTab.value = 'controls';
    popNotice.value = '';
    if (canManageBot.value && activeBot.value) {
      void loadRoomControls();
    }
  }
}

async function loadRoomControls() {
  const botId = store.activeBotId;
  if (!botId || !canManageBot.value) return;
  roomLoading.value = true;
  channelsLoading.value = true;
  popNotice.value = '';
  const [roomRes, chanRes] = await Promise.allSettled([
    axios.get<RoomPayload>(`/api/bot/${encodeURIComponent(botId)}/room`),
    store.fetchBotChannels(botId),
  ]);
  if (roomRes.status === 'fulfilled') {
    const data = roomRes.value.data;
    if (!data.settings.autoplayMode) {
      data.settings.autoplayMode = data.settings.autoplayQueueId ? 'saved' : 'off';
    }
    if (!data.savedQueuesEnabled && data.settings.autoplayMode === 'saved') {
      data.settings.autoplayQueueId = null;
      data.settings.autoplayMode = 'off';
    }
    roomData.value = data;
  } else {
    roomData.value = null;
  }
  if (chanRes.status === 'fulfilled') {
    channels.value = chanRes.value.channels;
    currentChannelId.value = chanRes.value.currentChannelId;
    selectedChannelId.value = chanRes.value.currentChannelId ?? chanRes.value.channels[0]?.id ?? '';
    channelPassword.value = '';
  } else {
    channels.value = [];
  }
  roomLoading.value = false;
  channelsLoading.value = false;
}

async function onMoveChannel() {
  const botId = store.activeBotId;
  if (!botId || !selectedChannelId.value || channelMoving.value) return;
  channelMoving.value = true;
  popNotice.value = '';
  const res = await store.moveBotChannel(botId, {
    channelId: selectedChannelId.value,
    ...(channelPassword.value ? { password: channelPassword.value } : {}),
  });
  if (res.ok) {
    currentChannelId.value = selectedChannelId.value;
    channelPassword.value = '';
    store.notify(res.channelName ? `Moved to #${res.channelName}` : 'Moved to channel', 'info');
  } else {
    popNotice.value = res.error || 'Could not move channel';
  }
  channelMoving.value = false;
}

async function saveRoomSettings() {
  const botId = store.activeBotId;
  if (!botId || !roomData.value || roomSaving.value) return;
  roomSaving.value = true;
  popNotice.value = '';
  try {
    const { data } = await axios.put<RoomPayload>(
      `/api/bot/${encodeURIComponent(botId)}/room`,
      roomData.value.settings,
    );
    roomData.value = data;
    popNotice.value = 'Room settings updated.';
  } catch (e: any) {
    popNotice.value = e?.response?.data?.error || 'Failed to save room settings.';
    void loadRoomControls();
  } finally {
    roomSaving.value = false;
  }
}

function toggleRoomSetting(key: 'fairQueue' | 'loudnessNormalization') {
  if (!roomData.value) return;
  roomData.value.settings[key] = !roomData.value.settings[key];
  void saveRoomSettings();
}

function onAutoplayModeChange(e: Event) {
  if (!roomData.value) return;
  const mode = (e.target as HTMLSelectElement).value as AutoplayMode;
  roomData.value.settings.autoplayMode = mode;
  if (mode === 'saved') {
    if (!roomData.value.settings.autoplayQueueId && roomData.value.queues.length > 0 && roomData.value.savedQueuesEnabled) {
      roomData.value.settings.autoplayQueueId = roomData.value.queues[0].id;
    }
    if (!roomData.value.savedQueuesEnabled || !roomData.value.settings.autoplayQueueId) {
      return;
    }
  } else {
    roomData.value.settings.autoplayQueueId = null;
  }
  void saveRoomSettings();
}

function onAutoplayQueueChange(e: Event) {
  if (!roomData.value) return;
  const val = (e.target as HTMLSelectElement).value;
  roomData.value.settings.autoplayQueueId = val ? Number(val) : null;
  if (val) {
    roomData.value.settings.autoplayMode = 'saved';
    void saveRoomSettings();
  }
}

function openDiagnosticsTab() {
  popTab.value = 'diagnostics';
  void loadDiagnostics();
}

async function loadDiagnostics() {
  const botId = store.activeBotId;
  if (!botId || !session.isAdmin.value) return;
  diagLoading.value = true;
  popNotice.value = '';
  try {
    const { data } = await axios.get<Report>(`/api/bot/${encodeURIComponent(botId)}/room/diagnostics`);
    diagReport.value = data;
  } catch {
    diagReport.value = null;
    popNotice.value = 'Unable to load diagnostics.';
  } finally {
    diagLoading.value = false;
  }
}

async function sendTestTone() {
  const bot = activeBot.value;
  if (!bot || toneBusy.value) return;
  if (!window.confirm(`Play a 3-second quiet test tone in "${bot.name}"'s TeamSpeak channel?`)) return;
  toneBusy.value = true;
  popNotice.value = 'Sending test tone...';
  try {
    await axios.post(`/api/bot/${encodeURIComponent(bot.id)}/room/test-tone`, { confirmed: true });
    popNotice.value = 'Test tone sent.';
  } catch {
    popNotice.value = 'Test tone failed. Ensure the bot is connected and idle.';
  } finally {
    toneBusy.value = false;
  }
}

async function copyDiagnostics() {
  if (!diagReport.value) return;
  try {
    await navigator.clipboard.writeText(JSON.stringify(diagReport.value, null, 2));
    store.notify('Sanitized diagnostics copied', 'info');
  } catch {
    popNotice.value = 'Clipboard unavailable.';
  }
}

function onDocumentClick(e: MouseEvent) {
  const target = e.target as Node;
  if (omnibarWrapRef.value && !omnibarWrapRef.value.contains(target)) {
    omnibarFocused.value = false;
  }
  if (roomWrapRef.value && !roomWrapRef.value.contains(target)) {
    roomOpen.value = false;
  }
}

function onFocusEvent() {
  focusOmnibar();
}

onMounted(() => {
  document.addEventListener('click', onDocumentClick);
  window.addEventListener('tsmb:focus-omnibar', onFocusEvent);
});

onUnmounted(() => {
  document.removeEventListener('click', onDocumentClick);
  window.removeEventListener('tsmb:focus-omnibar', onFocusEvent);
});

defineExpose({ focusOmnibar });
</script>

<style lang="scss" scoped>
.topbar {
  grid-area: topbar;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 0 24px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-canvas);
  position: relative;
  z-index: 30;
  min-width: 0;
}

.omnibar-wrap {
  position: relative;
  flex: 1;
  min-width: 0;
  max-width: 560px;
}

.omnibar {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 36px;
  padding: 0 8px 0 12px;
  border-radius: var(--r-full);
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  transition:
    border-color var(--dur-fast) var(--ease-out),
    background-color var(--dur-fast) var(--ease-out);

  &:focus-within {
    border-color: var(--border-strong);
    background: var(--bg-elevated);
  }

  &.url-mode {
    border-color: var(--accent-border);
  }

  input {
    flex: 1;
    min-width: 0;
    font-size: 13px;
    color: var(--text-primary);

    &::placeholder {
      color: var(--text-muted);
    }

    &::-webkit-search-cancel-button {
      display: none;
    }
  }
}

.omni-ico {
  font-size: 17px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.kbd {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  border-radius: var(--r-sm);
  padding: 1px 6px;
  line-height: 1.4;
  flex-shrink: 0;
}

.omnibar-clear {
  width: 24px;
  height: 24px;
  border-radius: var(--r-full);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  font-size: 15px;

  &:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
}

.omnibar-upload {
  width: 26px;
  height: 26px;
  border-radius: var(--r-full);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--text-secondary);
  font-size: 16px;
  flex-shrink: 0;
  transition: background-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);

  &:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  .spin {
    animation: spin360 1s linear infinite;
  }
}

.sr-only-input {
  display: none;
}

@keyframes spin360 {
  to {
    transform: rotate(360deg);
  }
}

.url-popover {
  position: absolute;
  top: calc(100% + 8px);
  inset-inline-start: 0;
  inset-inline-end: 0;
  background: var(--bg-elevated);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow-pop);
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  z-index: 60;
  animation: popIn var(--dur-med) var(--ease-out);
}

.url-detected {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
}

.url-note {
  font-size: 12px;
  color: var(--text-secondary);
  margin-top: 2px;
}

.url-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.topbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.room-pill-wrap {
  position: relative;
}

.room-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 12px;
  border-radius: var(--r-full);
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  font-size: 13px;
  color: var(--text-primary);
  white-space: nowrap;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out);

  &:hover {
    background: var(--bg-elevated);
    border-color: var(--border-strong);
  }
}

.room-pill-sep {
  color: var(--text-muted);
}

.room-pill-chan {
  color: var(--text-secondary);
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.room-pill-tag {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
}

.room-pill-chev {
  font-size: 16px;
  color: var(--text-muted);
  transition: transform var(--dur-fast) var(--ease-out);

  &.open {
    transform: rotate(180deg);
  }
}

.room-popover {
  position: absolute;
  top: calc(100% + 8px);
  inset-inline-end: 0;
  width: 344px;
  max-height: min(76vh, 520px);
  overflow-y: auto;
  background: var(--bg-elevated);
  border-radius: var(--r-xl);
  box-shadow: var(--shadow-pop);
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  z-index: 60;
  animation: popIn var(--dur-med) var(--ease-out);
}

.mobile-bot-switch {
  display: none;
  flex-direction: column;
  gap: 6px;
}

.pop-tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 4px;
  background: var(--bg-rail);
  border-radius: var(--r-md);
  border: 1px solid var(--border-subtle);
}

.pop-tab {
  height: 28px;
  border-radius: var(--r-sm);
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out);

  &.active {
    background: var(--bg-surface);
    color: var(--text-primary);
  }
}

.pop-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.pop-divider {
  border: 0;
  height: 1px;
  background: var(--border-subtle);
  margin: 0;
}

.pop-empty {
  font-size: 13px;
  color: var(--text-muted);
  text-align: center;
  padding: 12px 0;
}

.channel-move-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.diag-summary {
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-primary);
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
}

.diag-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.diag-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 10px;
  border-radius: var(--r-md);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
}

.diag-k {
  color: var(--text-secondary);
}

.diag-v {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);

  &.ok {
    color: var(--online);
  }
}

.pop-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.pop-notice {
  font-size: 12px;
  color: var(--text-secondary);
  margin: 0;
}

@media (max-width: 768px) {
  .topbar {
    padding: 0 12px;
    gap: 8px;
  }

  .omnibar {
    padding: 0 6px 0 10px;
    gap: 6px;
  }

  .kbd,
  .room-pill-chan,
  .room-pill-sep,
  .room-pill-tag {
    display: none;
  }

  .room-pill {
    padding: 0 10px;
    height: 34px;
    font-size: 12px;
  }

  .room-popover {
    width: calc(100vw - 24px);
    max-width: 360px;
  }

  .mobile-bot-switch {
    display: flex;
  }
}
</style>
