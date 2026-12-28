<template>
  <div class="setup-wizard">
    <div class="steps">
      <div v-for="(label, i) in stepLabels" :key="i" class="step" :class="{ active: currentStep === i, done: currentStep > i }">
        <div class="step-dot">{{ currentStep > i ? '✓' : i + 1 }}</div>
        <div class="step-label">{{ label }}</div>
      </div>
    </div>

    <div v-if="currentStep === 0" class="step-content">
      <h2>Welcome to TSMusicBot</h2>
      <p class="subtitle">Choose your preferred appearance before connecting your first TeamSpeak bot.</p>
      <div class="form-group">
        <label>Theme</label>
        <select v-model="theme" class="input" @change="applyTheme">
          <option value="system">Follow System</option>
          <option value="dark">Dark</option>
          <option value="light">Light</option>
        </select>
      </div>
      <button class="btn-primary" @click="currentStep = 1">Next</button>
    </div>

    <div v-if="currentStep === 1" class="step-content">
      <h2>Connect to TeamSpeak Server</h2>
      <div class="form-group">
        <label>Server Address</label>
        <input v-model="serverAddress" placeholder="ts.example.com or 127.0.0.1" class="input" />
      </div>
      <div class="form-group">
        <label>Voice Port</label>
        <input v-model.number="serverPort" type="number" min="1" max="65535" placeholder="9987" class="input" />
      </div>
      <div class="form-group">
        <label>Server Protocol</label>
        <select v-model="serverProtocol" class="input">
          <option value="">Auto-detect (TS3 / TS6)</option>
          <option value="ts3">TeamSpeak 3</option>
          <option value="ts6">TeamSpeak 6</option>
        </select>
      </div>
      <div class="form-group">
        <label>Bot Nickname</label>
        <input v-model="nickname" placeholder="MusicBot" class="input" />
      </div>
      <div class="form-group">
        <label>Default Channel Name (optional)</label>
        <input v-model="defaultChannel" :disabled="!!channelId" placeholder="Music" class="input" :class="{ disabled: !!channelId }" />
      </div>
      <div class="form-group">
        <label>Default Channel ID (optional)</label>
        <input v-model="channelId" :disabled="!!defaultChannel" placeholder="e.g. 12" class="input" :class="{ disabled: !!defaultChannel }" />
      </div>
      <div class="form-group">
        <label>Channel Password (optional)</label>
        <input v-model="channelPassword" type="password" placeholder="Leave blank if channel has no password" class="input" />
      </div>
      <p v-if="botError" class="test-message">{{ botError }}</p>
      <div class="btn-row">
        <button class="btn-secondary" @click="currentStep = 0">Back</button>
        <button class="btn-primary" @click="createBotAndNext">Next</button>
      </div>
    </div>

    <div v-if="currentStep === 2" class="step-content">
      <h2>Connect Jellyfin (Optional)</h2>
      <p class="subtitle">Connect a self-hosted Jellyfin server as an extra source, or skip to use YouTube, SoundCloud, Direct Streams, and Local Audio right away.</p>
      <div class="form-group">
        <label>Server URL</label>
        <input v-model="jellyfin.serverUrl" placeholder="https://jellyfin.example.com" class="input" />
      </div>
      <div class="form-group">
        <label>Authentication Mode</label>
        <select v-model="jellyfin.authMode" class="input">
          <option value="userpass">Username &amp; Password</option>
          <option value="apikey">API Key</option>
        </select>
      </div>
      <template v-if="jellyfin.authMode === 'userpass'">
        <div class="form-group">
          <label>Username</label>
          <input v-model="jellyfin.username" placeholder="Jellyfin username" class="input" />
        </div>
        <div class="form-group">
          <label>Password</label>
          <input v-model="jellyfin.password" type="password" placeholder="Jellyfin password" class="input" />
        </div>
      </template>
      <template v-else>
        <div class="form-group">
          <label>API Key</label>
          <input v-model="jellyfin.apiKey" type="password" placeholder="Jellyfin API key" class="input" />
        </div>
        <div class="form-group">
          <label>User ID</label>
          <input v-model="jellyfin.userId" placeholder="Jellyfin user ID for this key" class="input" />
        </div>
      </template>
      <p v-if="jellyfinTestMessage" class="test-message" :class="{ ok: jellyfinTestOk }">{{ jellyfinTestMessage }}</p>
      <div class="btn-row">
        <button class="btn-secondary" @click="currentStep = 1">Back</button>
        <button class="btn-secondary" @click="currentStep = 3">Skip</button>
        <button class="btn-secondary" :disabled="jellyfinTesting" @click="testJellyfin">
          {{ jellyfinTesting ? 'Testing...' : 'Test Connection' }}
        </button>
        <button class="btn-primary" :disabled="jellyfinSaving" @click="saveJellyfinAndNext">
          {{ jellyfinSaving ? 'Saving...' : 'Save & Continue' }}
        </button>
      </div>
    </div>

    <div v-if="currentStep === 3" class="step-content done-step">
      <h2>Setup Complete</h2>
      <p class="subtitle">TSMusicBot is ready to stream audio to your TeamSpeak channel.</p>
      <button class="btn-primary" @click="$router.push('/')">Get Started</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive } from 'vue';
import axios from 'axios';
import { usePlayerStore } from '../stores/player.js';
import type { ThemePreference } from '../styles/theme.js';

const store = usePlayerStore();
const currentStep = ref(0);
const stepLabels = ['Welcome', 'TeamSpeak', 'Jellyfin', 'Done'];

const theme = ref<ThemePreference>(store.themePreference);
const serverAddress = ref('');
const serverPort = ref(9987);
const serverProtocol = ref<'' | 'ts3' | 'ts6'>('');
const nickname = ref('MusicBot');
const defaultChannel = ref('');
const channelId = ref('');
const channelPassword = ref('');
const botError = ref('');

function applyTheme() {
  store.setThemePreference(theme.value);
}

const jellyfin = reactive({
  serverUrl: '',
  authMode: 'userpass' as 'userpass' | 'apikey',
  username: '',
  password: '',
  apiKey: '',
  userId: '',
});
const jellyfinTesting = ref(false);
const jellyfinSaving = ref(false);
const jellyfinTestOk = ref(false);
const jellyfinTestMessage = ref('');

async function createBotAndNext() {
  botError.value = '';
  if (!serverAddress.value.trim()) {
    botError.value = 'Server address is required.';
    return;
  }
  try {
    await axios.post('/api/bot', {
      name: `Bot - ${serverAddress.value.trim()}`,
      serverAddress: serverAddress.value.trim(),
      serverPort: serverPort.value || 9987,
      serverProtocol: serverProtocol.value,
      nickname: nickname.value.trim() || 'MusicBot',
      defaultChannel: defaultChannel.value.trim() || undefined,
      channelId: channelId.value.trim() || undefined,
      channelPassword: channelPassword.value || undefined,
      autoStart: true,
    });
    await store.fetchBots();
    currentStep.value = 2;
  } catch (err: any) {
    botError.value = err?.response?.data?.error || (err as Error).message || 'Failed to create bot';
  }
}

async function testJellyfin() {
  jellyfinTesting.value = true;
  jellyfinTestMessage.value = '';
  try {
    const res = await axios.post('/api/auth/jellyfin/test', { ...jellyfin });
    jellyfinTestOk.value = Boolean(res.data?.ok);
    jellyfinTestMessage.value = res.data?.ok
      ? `Connected: ${res.data.serverName ?? 'Jellyfin'} ${res.data.version ?? ''}`
      : `Connection failed: ${res.data?.error ?? 'Unknown error'}`;
  } catch {
    jellyfinTestOk.value = false;
    jellyfinTestMessage.value = 'Test request failed. Check the server URL and try again.';
  } finally {
    jellyfinTesting.value = false;
  }
}

async function saveJellyfinAndNext() {
  jellyfinSaving.value = true;
  try {
    const payload: Record<string, unknown> = { jellyfin: { ...jellyfin } };
    if (jellyfin.serverUrl.trim()) {
      const cur = await axios.get('/api/bot/settings');
      const ep: unknown = cur.data?.enabledProviders;
      if (Array.isArray(ep) && !ep.includes('jellyfin')) {
        payload.enabledProviders = [...ep, 'jellyfin'];
      }
    }
    await axios.post('/api/bot/settings', payload);
    currentStep.value = 3;
  } catch {
    jellyfinTestOk.value = false;
    jellyfinTestMessage.value = 'Failed to save Jellyfin settings. You can configure it later in Settings.';
  } finally {
    jellyfinSaving.value = false;
  }
}
</script>

<style lang="scss" scoped>
.setup-wizard {
  max-width: 560px;
  margin: 0 auto;
  padding-top: 40px;
}

.steps {
  display: flex;
  justify-content: space-between;
  margin-bottom: 48px;
}

.step {
  text-align: center;
  flex: 1;
}

.step-dot {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  font-size: 14px;
  background: var(--hover-bg);
  margin-bottom: 8px;
  opacity: 0.5;
}

.step.active .step-dot {
  background: var(--color-primary);
  color: var(--color-on-primary);
  opacity: 1;
}

.step.done .step-dot {
  background: var(--color-primary);
  color: var(--color-on-primary);
  opacity: 0.7;
}

.step-label {
  font-size: 12px;
  opacity: 0.5;
}

.step.active .step-label { opacity: 1; color: var(--color-primary); }

.step-content h2 {
  font-size: 28px;
  font-weight: 700;
  margin-bottom: 8px;
}

.subtitle {
  color: var(--text-secondary);
  margin-bottom: 32px;
}

.form-group {
  margin-bottom: 20px;

  label {
    display: block;
    font-size: 13px;
    font-weight: 600;
    margin-bottom: 6px;
    opacity: 0.8;
  }
}

.input {
  width: 100%;
  padding: 10px 14px;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  font-size: 14px;
  color: var(--text-primary);
  outline: none;
  font-family: inherit;

  &:focus {
    border-color: var(--color-primary);
  }
  &.disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
}

.btn-primary {
  padding: 10px 32px;
  background: var(--color-primary);
  color: var(--color-on-primary);
  border-radius: var(--radius-md);
  font-size: 14px;
  font-weight: 600;
  transition: transform var(--transition-fast);

  &:hover { transform: scale(1.04); }
  &:active { transform: scale(0.96); }
}

.btn-secondary {
  padding: 10px 32px;
  background: var(--hover-bg);
  border-radius: var(--radius-md);
  font-size: 14px;
  font-weight: 600;
}

.btn-row {
  display: flex;
  gap: 12px;
  margin-top: 32px;
}

.test-message {
  font-size: 13px;
  color: #e67e22;
  margin-top: -6px;

  &.ok { color: var(--color-online, #22c55e); }
}

.done-step {
  text-align: center;
  padding-top: 60px;
}
</style>
