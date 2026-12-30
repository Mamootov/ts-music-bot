<template>
  <details class="room-details" @toggle="toggle">
    <summary>
      <Icon icon="mdi:chevron-down" class="chev" />
      <span>Room playback settings{{ isAdmin ? ' & diagnostics' : '' }}</span>
    </summary>

    <div class="room-body">
      <div v-if="room" class="room-stack">
        <div class="toggle-row">
          <div>
            <div class="toggle-title">Fair queue</div>
            <div class="toggle-desc">Round-robin requests per user; Play Next insertions keep priority.</div>
          </div>
          <button
            type="button"
            role="switch"
            class="switch"
            :class="{ on: room.settings.fairQueue }"
            :aria-checked="room.settings.fairQueue"
            @click="room.settings.fairQueue = !room.settings.fairQueue"
          />
        </div>

        <div class="toggle-row">
          <div>
            <div class="toggle-title">Loudness normalization (EBU R128)</div>
            <div class="toggle-desc">Balances loudness across tracks starting on the next decode.</div>
          </div>
          <button
            type="button"
            role="switch"
            class="switch"
            :class="{ on: room.settings.loudnessNormalization }"
            :aria-checked="room.settings.loudnessNormalization"
            @click="room.settings.loudnessNormalization = !room.settings.loudnessNormalization"
          />
        </div>

        <div class="field-row">
          <label class="field-label">Autoplay mode</label>
          <select v-model="room.settings.autoplayMode" class="select-input" @change="onAutoplayModeChange">
            <option value="off">Off</option>
            <option value="related">Related tracks (YouTube &amp; SoundCloud)</option>
            <option value="saved">Saved queue</option>
          </select>
          <p class="field-hint">
            <template v-if="room.settings.autoplayMode === 'related'">
              Automatically queues up to 2 related tracks ahead with an Autoplay badge.
            </template>
            <template v-else-if="room.settings.autoplayMode === 'saved'">
              {{ room.savedQueuesEnabled ? 'Select a shared saved queue to play when the queue finishes.' : 'Enable Saved Queues in Music & audio first.' }}
            </template>
            <template v-else>
              Playback stops when the queue ends.
            </template>
          </p>
        </div>

        <div v-if="room.settings.autoplayMode === 'saved'" class="field-row">
          <label class="field-label">Saved queue for autoplay</label>
          <select
            v-model="room.settings.autoplayQueueId"
            class="select-input"
            :disabled="!room.savedQueuesEnabled || room.queues.length === 0"
          >
            <option :value="null">Select a shared queue...</option>
            <option v-for="q in room.queues" :key="q.id" :value="q.id">
              {{ q.name }} · {{ q.songCount }} tracks
            </option>
          </select>
        </div>

        <div class="room-actions">
          <button type="button" class="btn btn-sm btn-accent" :disabled="busy" @click="save">
            Save room settings
          </button>
          <button v-if="isAdmin" type="button" class="btn btn-sm btn-secondary" :disabled="busy" @click="check">
            Run diagnostics
          </button>
          <button type="button" class="btn btn-sm btn-ghost" :disabled="busy" @click="load">
            Reload
          </button>
        </div>
      </div>

      <div v-if="report && isAdmin" class="diag-box">
        <strong class="diag-title">{{ diagnose(report) }}</strong>
        <div class="diag-grid mono">
          <span>TeamSpeak · {{ report.connected ? 'Connected' : 'Disconnected' }}</span>
          <span>FFmpeg · {{ report.ffmpegAvailable ? 'Ready' : 'Missing' }}</span>
          <span>yt-dlp · {{ report.ytdlpAvailable === true ? 'Ready' : report.ytdlpAvailable === false ? 'Missing' : 'Unknown' }}</span>
          <span>Last source · {{ report.source.platform || 'None' }} ({{ report.source.status || 'idle' }})</span>
          <span>Voice encryption · {{ report.encryptedVoice ? 'On' : 'Off' }}</span>
          <span>Volume · {{ report.volume }}%</span>
          <span>Last 10s · {{ report.last10s.decoded }} dec / {{ report.last10s.accepted }} sent</span>
        </div>
        <div class="room-actions">
          <button
            type="button"
            class="btn btn-sm btn-secondary"
            :disabled="busy || !report.connected || report.playing || report.paused || report.toneActive"
            @click="testTone"
          >
            Send 3s test tone
          </button>
          <button type="button" class="btn btn-sm btn-ghost" @click="copy">
            Copy sanitized JSON
          </button>
        </div>
        <details class="json-details">
          <summary>Inspect JSON report</summary>
          <pre class="mono">{{ preview }}</pre>
        </details>
      </div>

      <p v-if="notice" class="room-notice" role="status">{{ notice }}</p>
    </div>
  </details>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { Icon } from '@iconify/vue';
import axios from 'axios';
import { useSession } from '../composables/useSession.js';
import { diagnose, type Report } from './roomDiagnostics.js';

import type { AutoplayMode } from '../stores/player.js';

const props = defineProps<{ botId: string; name: string }>();
const { isAdmin } = useSession();

type Room = {
  settings: {
    fairQueue: boolean;
    loudnessNormalization: boolean;
    autoplayQueueId: number | null;
    autoplayMode: AutoplayMode;
  };
  savedQueuesEnabled: boolean;
  queues: { id: number; name: string; songCount: number }[];
};

const room = ref<Room>();
const busy = ref(false);
const notice = ref('');
const report = ref<Report>();
const url = '/api/bot/' + encodeURIComponent(props.botId) + '/room';
const preview = computed(() => JSON.stringify(report.value, null, 2));

function toggle(event: Event) {
  if ((event.target as HTMLDetailsElement).open && !busy.value) void load();
}

async function load() {
  busy.value = true;
  notice.value = '';
  report.value = undefined;
  try {
    const { data } = await axios.get<Room>(url);
    if (!data.settings.autoplayMode) {
      data.settings.autoplayMode = data.settings.autoplayQueueId ? 'saved' : 'off';
    }
    if (!data.savedQueuesEnabled && data.settings.autoplayMode === 'saved') {
      data.settings.autoplayQueueId = null;
      data.settings.autoplayMode = 'off';
    }
    room.value = data;
  } catch {
    room.value = undefined;
    notice.value = 'Failed to load room settings. Try reloading.';
  } finally {
    busy.value = false;
  }
}

function onAutoplayModeChange() {
  if (!room.value) return;
  if (room.value.settings.autoplayMode === 'saved') {
    if (!room.value.settings.autoplayQueueId && room.value.savedQueuesEnabled && room.value.queues.length > 0) {
      room.value.settings.autoplayQueueId = room.value.queues[0].id;
    }
  } else {
    room.value.settings.autoplayQueueId = null;
  }
}

async function save() {
  if (!room.value) return;
  if (room.value.settings.autoplayMode === 'saved' && (!room.value.savedQueuesEnabled || !room.value.settings.autoplayQueueId)) {
    notice.value = 'Select a shared saved queue before saving saved-queue autoplay.';
    return;
  }
  busy.value = true;
  try {
    room.value = (await axios.put<Room>(url, room.value.settings)).data;
    notice.value = `Saved room settings for "${props.name}".`;
  } catch {
    notice.value = 'Failed to save room settings.';
  } finally {
    busy.value = false;
  }
}

async function check() {
  busy.value = true;
  notice.value = '';
  report.value = undefined;
  try {
    report.value = (await axios.get<Report>(url + '/diagnostics')).data;
  } catch {
    notice.value = 'Unable to load playback diagnostics right now.';
  } finally {
    busy.value = false;
  }
}

async function testTone() {
  if (!confirm(`Play a 3-second quiet test tone in "${props.name}"'s TeamSpeak channel? Everyone in the channel will hear it.`)) return;
  busy.value = true;
  notice.value = 'Sending test tone...';
  try {
    await axios.post(url + '/test-tone', { confirmed: true });
    notice.value = 'Test tone sent.';
  } catch {
    notice.value = 'Test tone did not play. Ensure the bot is connected and idle.';
  } finally {
    busy.value = false;
  }
}

async function copy() {
  try {
    await navigator.clipboard.writeText(preview.value);
    notice.value = 'Copied sanitized diagnostics report.';
  } catch {
    notice.value = 'Expand the JSON report preview to copy manually.';
  }
}
</script>

<style scoped lang="scss">
.room-details {
  > summary {
    list-style: none;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    font-weight: 500;
    color: var(--text-secondary);
    cursor: pointer;
    user-select: none;

    &::-webkit-details-marker {
      display: none;
    }

    &:hover {
      color: var(--text-primary);
    }

    .chev {
      font-size: 16px;
      transition: transform var(--dur-fast) var(--ease-out);
    }
  }

  &[open] > summary .chev {
    transform: rotate(180deg);
  }
}

.room-body {
  padding-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.room-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.room-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.diag-box {
  padding: 14px;
  border-radius: var(--r-md);
  background: var(--bg-rail);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.diag-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
}

.diag-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 6px;
  font-size: 12px;
  color: var(--text-secondary);
}

.json-details {
  summary {
    font-size: 12px;
    color: var(--text-muted);
    cursor: pointer;
  }

  pre {
    margin: 8px 0 0;
    padding: 10px;
    border-radius: var(--r-sm);
    background: var(--bg-canvas);
    font-size: 11px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    color: var(--text-secondary);
  }
}

.room-notice {
  font-size: 12px;
  color: var(--text-secondary);
  margin: 0;
}
</style>
