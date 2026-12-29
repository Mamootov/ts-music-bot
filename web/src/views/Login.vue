<template>
  <div class="auth-page">
    <div class="auth-card">
      <div class="auth-brand">
        <div class="brand-mark" aria-hidden="true">
          <svg class="brand-ico" viewBox="0 0 24 24">
            <path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2" />
          </svg>
        </div>
        <span class="brand-name">TSMusicBot</span>
      </div>

      <div>
        <h1>Sign in</h1>
        <p class="auth-hint">Control TeamSpeak audio playback and queues.</p>
      </div>

      <form class="auth-form" @submit.prevent="submit">
        <div class="field-row">
          <label class="field-label" for="login-user">Username</label>
          <input id="login-user" v-model="username" class="text-input" type="text" autocomplete="username" autofocus required />
        </div>
        <div class="field-row">
          <label class="field-label" for="login-pass">Password</label>
          <input id="login-pass" v-model="password" class="text-input" type="password" autocomplete="current-password" required />
        </div>
        <p v-if="error" class="auth-error" role="alert">{{ error }}</p>
        <button type="submit" class="btn btn-accent auth-submit" :disabled="loading">
          {{ loading ? 'Signing in...' : 'Sign in' }}
        </button>
      </form>

      <button
        v-if="session.guestAllowed.value"
        type="button"
        class="btn btn-secondary auth-submit"
        :disabled="loading"
        @click="enterAsGuest"
      >
        Continue as guest
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useSession } from '../composables/useSession.js';

const username = ref('');
const password = ref('');
const error = ref('');
const loading = ref(false);
const router = useRouter();
const route = useRoute();
const session = useSession();

async function submit() {
  error.value = '';
  loading.value = true;
  try {
    await session.login(username.value, password.value);
    const rawNext = typeof route.query.next === 'string' ? route.query.next : '/';
    const next = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/';
    void router.replace(next);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}

async function enterAsGuest() {
  error.value = '';
  loading.value = true;
  try {
    await session.continueAsGuest();
    const rawNext = typeof route.query.next === 'string' ? route.query.next : '/';
    const next = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/';
    void router.replace(next);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
</script>

<style scoped lang="scss">
.auth-page {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--bg-canvas);
}

.auth-card {
  width: 100%;
  max-width: 368px;
  padding: 28px;
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--r-xl);
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.auth-brand {
  display: flex;
  align-items: center;
  gap: 10px;
}

.brand-mark {
  width: 26px;
  height: 26px;
  border-radius: var(--r-sm);
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  display: grid;
  place-items: center;
  color: var(--accent-ink);
}

.brand-ico {
  width: 15px;
  height: 15px;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.8;
  stroke-linecap: round;
}

.brand-name {
  font-size: 14px;
  font-weight: 600;
}

.auth-card h1 {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  letter-spacing: -0.02em;
}

.auth-hint {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.auth-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.auth-submit {
  width: 100%;
  height: 38px;
  border-radius: var(--r-md);
}

.auth-error {
  color: var(--danger);
  font-size: 12px;
  margin: 0;
}
</style>
