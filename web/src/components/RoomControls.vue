<template>
  <details class="room" @toggle="toggle">
    <summary>Room Playback Settings{{ isAdmin ? ' & Diagnostics' : '' }}</summary>
    <div v-if="room" class="options">
      <label>
        <input type="checkbox" v-model="room.settings.fairQueue" />
        <span>Fair Queue<small>Round-robin requests per user; Play Next insertions keep priority.</small></span>
      </label>
      <label>
        <input type="checkbox" v-model="room.settings.loudnessNormalization" />
        <span>Loudness Normalization (EBU R128)<small>Uses FFmpeg to balance loudness across tracks starting on the next decode. Slightly increases CPU usage.</small></span>
      </label>
      <label class="autoplay">
        <span>Autoplay When Queue Ends<small>{{ room.savedQueuesEnabled ? 'Select a shared saved queue to play when the queue finishes. Manual stop does not trigger autoplay.' : 'Enable Saved Queues in Playback Settings first.' }}</small></span>
        <select v-model="room.settings.autoplayQueueId" :disabled="!room.savedQueuesEnabled">
          <option :value="null">Off</option>
          <option v-for="q in room.queues" :key="q.id" :value="q.id">{{ q.name }} · {{ q.songCount }} tracks</option>
        </select>
      </label>
      <div class="actions">
        <button class="primary" :disabled="busy" @click="save">Save Room Settings</button>
        <button v-if="isAdmin" :disabled="busy" @click="check">Run Diagnostics</button>
        <button :disabled="busy" @click="load">Reload</button>
      </div>
    </div>
    <div v-if="report && isAdmin" class="report">
      <strong>{{ diagnose(report) }}</strong>
      <div class="stats">
        <span>TeamSpeak · {{ report.connected ? 'Connected' : 'Disconnected' }}</span>
        <span>FFmpeg · {{ report.ffmpegAvailable ? 'Ready' : 'Missing' }}</span>
        <span>yt-dlp · {{ report.ytdlpAvailable === true ? 'Ready' : report.ytdlpAvailable === false ? 'Missing' : 'Unknown' }}</span>
        <span>Last Source · {{ report.source.platform || 'None' }} ({{ report.source.status || 'idle' }})</span>
        <span>Voice Encryption · {{ report.encryptedVoice ? 'On' : 'Off' }}</span>
        <span>Volume · {{ report.volume }}%</span>
        <span>Last 10s · Decoded {{ report.last10s.decoded }} / Sent {{ report.last10s.accepted }} frames</span>
      </div>
      <div class="actions">
        <button :disabled="busy || !report.connected || report.playing || report.paused || report.toneActive" @click="testTone">Send 3s Test Tone</button>
        <button @click="copy">Copy Sanitized Report</button>
      </div>
      <details><summary>Inspect JSON Report</summary><pre>{{ preview }}</pre></details>
    </div>
    <p v-if="notice" role="status">{{ notice }}</p>
  </details>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import axios from 'axios';
import { useSession } from '../composables/useSession.js';
import { diagnose, type Report } from './roomDiagnostics.js';

const props = defineProps<{ botId: string; name: string }>();
const { isAdmin } = useSession();

type Room = {
  settings: { fairQueue: boolean; loudnessNormalization: boolean; autoplayQueueId: number | null };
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
    if (!data.savedQueuesEnabled) data.settings.autoplayQueueId = null;
    room.value = data;
  } catch {
    room.value = undefined;
    notice.value = 'Failed to load room settings. Try reloading.';
  } finally {
    busy.value = false;
  }
}

async function save() {
  if (!room.value) return;
  busy.value = true;
  try {
    room.value = (await axios.put<Room>(url, room.value.settings)).data;
    notice.value = `Saved room settings for "${props.name}".`;
  } catch {
    notice.value = 'Failed to save room settings. Check permissions and selected saved queue.';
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
    notice.value = 'Test tone sent. Ask a listener in the channel to confirm they heard it.';
  } catch {
    notice.value = 'Test tone did not play. Ensure the bot is connected and idle, then re-run diagnostics.';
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

<style scoped>
.room { padding: 8px 12px; font-size: 14px; }
summary { cursor: pointer; font-weight: 600; padding: 6px 0; }
.options, .report { display: grid; gap: 16px; margin: 12px 0; }
.report { padding: 16px; background: var(--bg-secondary); border-radius: 12px; line-height: 1.6; }
.stats { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,180px),1fr)); gap: 6px; font-size: 13px; }
label, .actions { display: flex; align-items: center; gap: 12px; }
.actions, .autoplay { flex-wrap: wrap; }
.autoplay { justify-content: space-between; }
input { width: 18px; height: 18px; flex-shrink: 0; accent-color: var(--color-primary); }
small { display: block; margin-top: 4px; color: var(--text-secondary); line-height: 1.6; }
button, select { background: var(--hover-bg); border-radius: 8px; color: inherit; font-size: 13px; padding: 8px 12px; max-width: 100%; }
option { background: var(--bg-secondary); }
button.primary { background: var(--color-primary); color: white; }
:disabled { opacity: .5; cursor: not-allowed; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }
p { font-size: 13px; margin: 10px 0; }
</style>
