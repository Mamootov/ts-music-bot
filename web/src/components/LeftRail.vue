<template>
  <aside class="left-rail" aria-label="Sidebar">
    <RouterLink to="/" class="brand">
      <div class="brand-mark" aria-hidden="true">
        <svg class="brand-ico" viewBox="0 0 24 24">
          <path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2" />
        </svg>
      </div>
      <span class="brand-name">TSMusicBot</span>
    </RouterLink>

    <!-- Bots Section -->
    <section v-if="displayedBots.length > 0 || store.isScoped" class="rail-section" aria-label="Bots">
      <div class="rail-heading">
        <span>{{ store.isScoped ? 'Active bot' : displayedBots.length === 1 ? 'Bot' : 'Bots' }}</span>
        <span v-if="!store.isScoped && displayedBots.length > 1" class="rail-heading-count mono">
          {{ onlineCount }}/{{ displayedBots.length }}
        </span>
      </div>

      <!-- Scoped (dedicated link) mode -->
      <div v-if="store.isScoped" class="single-bot-card">
        <div class="bot-item-top">
          <div class="bot-name-wrap">
            <span class="status-dot" :class="dotClass(activeBot)" />
            <span class="bot-name"><bdi>{{ activeBot?.name ?? 'Scoped Bot' }}</bdi></span>
          </div>
          <span class="bot-state-text" :class="{ 'on-air': isOnAir(activeBot) }">
            {{ stateText(activeBot) }}
          </span>
        </div>
        <div class="single-bot-meta">
          <span class="meta-trunc">
            <template v-if="activeBot?.channelName">#{{ activeBot.channelName }}</template>
            <template v-else>{{ activeBot?.connected ? 'Connected' : 'Disconnected' }}</template>
          </span>
          <span v-if="hasTemporaryDj" class="dj-pill" title="Temporary DJ active on this bot">DJ</span>
        </div>
        <div class="scope-row">
          <span class="scope-chip">Scoped link</span>
          <button type="button" class="scope-exit-link" @click="exitScope">Show all</button>
        </div>
      </div>

      <!-- Single controllable bot -->
      <div v-else-if="displayedBots.length === 1" class="single-bot-card">
        <div class="bot-item-top">
          <div class="bot-name-wrap">
            <span class="status-dot" :class="dotClass(displayedBots[0])" />
            <span class="bot-name"><bdi>{{ displayedBots[0].name }}</bdi></span>
          </div>
          <span class="bot-state-text" :class="{ 'on-air': isOnAir(displayedBots[0]) }">
            {{ stateText(displayedBots[0]) }}
          </span>
        </div>
        <div class="single-bot-meta">
          <span class="meta-trunc">
            <template v-if="displayedBots[0].channelName">#{{ displayedBots[0].channelName }}</template>
            <template v-else>{{ displayedBots[0].connected ? 'Connected' : 'Offline' }}</template>
            <template v-if="displayedBots[0].currentSong">
              · <bdi>{{ displayedBots[0].currentSong.name }}</bdi>
            </template>
          </span>
        </div>
        <div class="bot-card-actions">
          <button
            v-if="session.can('bot.manage')"
            type="button"
            class="mini-action"
            :class="{ danger: displayedBots[0].connected }"
            :disabled="togglingBots[displayedBots[0].id]"
            @click="togglePower(displayedBots[0])"
          >
            <Icon :icon="displayedBots[0].connected ? 'mdi:power-plug-off-outline' : 'mdi:power-plug-outline'" />
            {{ displayedBots[0].connected ? 'Disconnect' : 'Connect' }}
          </button>
          <button
            type="button"
            class="mini-action icon-only"
            title="Copy direct bot link"
            aria-label="Copy direct bot link"
            @click="copyBotLink(displayedBots[0].id)"
          >
            <Icon icon="mdi:link-variant" />
          </button>
        </div>
      </div>

      <!-- Multiple controllable bots -->
      <div v-else class="bot-list">
        <div
          v-for="bot in displayedBots"
          :key="bot.id"
          class="bot-item"
          :class="{ active: bot.id === store.activeBotId }"
          role="button"
          tabindex="0"
          @click="selectBot(bot.id)"
          @keydown.enter.prevent="selectBot(bot.id)"
          @keydown.space.prevent="selectBot(bot.id)"
        >
          <div class="bot-item-top">
            <div class="bot-name-wrap">
              <span class="status-dot" :class="dotClass(bot)" />
              <span class="bot-name"><bdi>{{ bot.name }}</bdi></span>
              <span v-if="session.hasTemporaryDjFor(bot.id)" class="dj-pill" title="Temporary DJ">DJ</span>
            </div>
            <span class="bot-state-text" :class="{ 'on-air': isOnAir(bot) }">
              {{ stateText(bot) }}
            </span>
          </div>
          <div class="bot-sub">
            <span v-if="bot.channelName" class="meta-keep">#{{ bot.channelName }}</span>
            <span v-if="bot.channelName && bot.currentSong" class="meta-sep">·</span>
            <span v-if="bot.currentSong" class="meta-trunc"><bdi>{{ bot.currentSong.name }}</bdi></span>
            <span v-else-if="!bot.connected" class="meta-trunc">Disconnected</span>
            <span v-else-if="!bot.channelName" class="meta-trunc">Idle</span>
          </div>
          <div class="bot-hover-actions" @click.stop>
            <button
              v-if="session.can('bot.manage')"
              type="button"
              class="mini-icon-btn"
              :disabled="togglingBots[bot.id]"
              :title="bot.connected ? 'Disconnect bot' : 'Connect bot'"
              @click="togglePower(bot)"
            >
              <Icon :icon="bot.connected ? 'mdi:power-plug-off-outline' : 'mdi:power-plug-outline'" />
            </button>
            <button
              type="button"
              class="mini-icon-btn"
              title="Copy direct bot link"
              @click="copyBotLink(bot.id)"
            >
              <Icon icon="mdi:link-variant" />
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- Primary Navigation -->
    <section class="rail-section" aria-label="Navigation">
      <div class="rail-heading">Navigation</div>
      <nav class="rail-nav">
        <RouterLink to="/" class="nav-btn" :class="{ active: route.path === '/' }">
          <span class="nav-btn-left">
            <Icon icon="mdi:radio" class="nav-ico" />
            <span>Deck</span>
          </span>
        </RouterLink>
        <RouterLink to="/search" class="nav-btn" :class="{ active: route.path === '/search' }">
          <span class="nav-btn-left">
            <Icon icon="mdi:magnify" class="nav-ico" />
            <span>Search</span>
          </span>
        </RouterLink>
        <RouterLink to="/library" class="nav-btn" :class="{ active: route.path === '/library' }">
          <span class="nav-btn-left">
            <Icon icon="mdi:music-box-multiple-outline" class="nav-ico" />
            <span>Library</span>
          </span>
          <span v-if="libraryCount > 0" class="nav-count">{{ libraryCount }}</span>
        </RouterLink>
        <RouterLink to="/history" class="nav-btn" :class="{ active: route.path === '/history' }">
          <span class="nav-btn-left">
            <Icon icon="mdi:history" class="nav-ico" />
            <span>History</span>
          </span>
          <span v-if="store.recentHistory.length > 0" class="nav-count">{{ store.recentHistory.length }}</span>
        </RouterLink>
        <RouterLink
          v-if="store.savedQueuesEnabled && !session.isGuest.value"
          to="/saved-queues"
          class="nav-btn"
          :class="{ active: route.path === '/saved-queues' }"
        >
          <span class="nav-btn-left">
            <Icon icon="mdi:playlist-star" class="nav-ico" />
            <span>Saved queues</span>
          </span>
          <span v-if="store.savedQueuesCount > 0" class="nav-count">{{ store.savedQueuesCount }}</span>
        </RouterLink>
        <RouterLink to="/settings" class="nav-btn" :class="{ active: route.path.startsWith('/settings') }">
          <span class="nav-btn-left">
            <Icon icon="mdi:cog-outline" class="nav-ico" />
            <span>Settings</span>
          </span>
        </RouterLink>
      </nav>
    </section>

    <!-- User Footer -->
    <div v-if="session.currentUser.value" class="rail-footer">
      <div class="user-row">
        <div class="user-meta">
          <div class="avatar-initials" aria-hidden="true">{{ initials }}</div>
          <div class="user-text">
            <div class="user-name"><bdi>{{ session.currentUser.value.username }}</bdi></div>
            <div class="user-role">{{ roleLabel }}</div>
          </div>
        </div>
        <div class="user-actions">
          <button
            type="button"
            class="icon-btn"
            :title="store.theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'"
            :aria-label="store.theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'"
            @click="toggleQuickTheme"
          >
            <Icon :icon="store.theme === 'dark' ? 'mdi:weather-sunny' : 'mdi:weather-night'" />
          </button>
          <button
            type="button"
            class="icon-btn"
            title="Sign out"
            aria-label="Sign out"
            @click="onLogout"
          >
            <Icon icon="mdi:logout" />
          </button>
        </div>
      </div>
    </div>

    <!-- Direct Bot Link Dialog -->
    <Teleport to="body">
      <div v-if="linkDialog.open" class="link-dialog-backdrop" @click="closeLinkDialog">
        <div class="link-dialog" role="dialog" aria-modal="true" :aria-label="`Direct link for ${linkDialog.name}`" @click.stop>
          <div class="link-dialog-title">Direct link for <bdi>{{ linkDialog.name }}</bdi></div>
          <p class="link-dialog-hint">Opens TSMusicBot locked directly to this bot instance.</p>
          <input
            ref="linkInputRef"
            class="text-input mono"
            :value="linkDialog.url"
            readonly
            @focus="($event.target as HTMLInputElement).select()"
          />
          <div class="link-dialog-actions">
            <button type="button" class="btn btn-sm btn-secondary" @click="closeLinkDialog">Close</button>
            <button type="button" class="btn btn-sm btn-primary" @click="copyLinkFromDialog">
              {{ linkDialog.copied ? 'Copied' : 'Copy link' }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </aside>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import { usePlayerStore, type BotStatus } from '../stores/player.js';
import { useSession } from '../composables/useSession.js';
import { userInitials } from '../utils/trackDisplay.js';

const store = usePlayerStore();
const session = useSession();
const route = useRoute();
const router = useRouter();

const togglingBots = ref<Record<string, boolean>>({});
const publicBaseUrl = ref<string | null>(null);
const linkInputRef = ref<HTMLInputElement | null>(null);
const linkDialog = reactive({ open: false, url: '', name: '', copied: false });

const controllableBots = computed(() =>
  store.bots.filter((b) => session.canControlBot(b.id)),
);
const displayedBots = computed(() =>
  store.isScoped
    ? controllableBots.value.filter((b) => b.id === store.scopedBotId)
    : controllableBots.value,
);
const activeBot = computed(() => store.activeBot);
const hasTemporaryDj = computed(() => session.hasTemporaryDjFor(store.activeBotId));
const onlineCount = computed(() => displayedBots.value.filter((b) => b.connected).length);
const libraryCount = computed(() => store.favoriteTracks.length + store.favoritedPlaylists.length);

const initials = computed(() => userInitials(session.currentUser.value?.username));
const roleLabel = computed(() => {
  const role = session.currentUser.value?.role;
  if (role === 'admin') return 'Admin';
  if (role === 'guest') return 'Guest';
  return hasTemporaryDj.value ? 'Member · Temp DJ' : 'Member';
});

function isOnAir(bot: BotStatus | null | undefined): boolean {
  return Boolean(bot?.connected && bot.playing && !bot.paused);
}

function dotClass(bot: BotStatus | null | undefined): string {
  if (!bot?.connected) return 'offline';
  if (bot.paused) return 'paused';
  if (bot.playing) return 'online';
  return '';
}

function stateText(bot: BotStatus | null | undefined): string {
  if (!bot?.connected) return 'Offline';
  if (bot.playing && !bot.paused) return 'On air';
  if (bot.paused) return 'Paused';
  return 'Idle';
}

function selectBot(id: string) {
  store.setActiveBotId(id);
}

function exitScope() {
  store.clearScope();
  void router.push('/');
}

function toggleQuickTheme() {
  store.setThemePreference(store.theme === 'dark' ? 'light' : 'dark');
}

async function onLogout() {
  await session.logout();
  void router.replace({ name: 'login' });
}

async function togglePower(bot: BotStatus) {
  if (togglingBots.value[bot.id]) return;
  togglingBots.value[bot.id] = true;
  try {
    if (bot.connected) {
      await store.stopBotInstance(bot.id);
    } else {
      await store.startBotInstance(bot.id);
    }
  } catch (err: any) {
    store.notify(err?.response?.data?.error || `Failed to toggle ${bot.name}`, 'error');
  } finally {
    togglingBots.value[bot.id] = false;
  }
}

function resolveBaseUrl(): string {
  const base = publicBaseUrl.value;
  if (base && /^https?:\/\//i.test(base)) return base.replace(/\/+$/, '');
  return window.location.origin;
}

async function tryClipboardWrite(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

async function copyBotLink(id: string) {
  const bot = store.bots.find((b) => b.id === id);
  const url = `${resolveBaseUrl()}/bot/${id}`;
  linkDialog.url = url;
  linkDialog.name = bot?.name ?? 'Bot';
  linkDialog.copied = false;
  linkDialog.open = true;
  const ok = await tryClipboardWrite(url);
  if (ok) linkDialog.copied = true;
  await nextTick();
  linkInputRef.value?.focus();
  linkInputRef.value?.select();
}

async function copyLinkFromDialog() {
  const ok = await tryClipboardWrite(linkDialog.url);
  if (ok) {
    linkDialog.copied = true;
    store.notify('Direct link copied', 'info');
  } else {
    linkInputRef.value?.focus();
    linkInputRef.value?.select();
  }
}

function closeLinkDialog() {
  linkDialog.open = false;
}

onMounted(async () => {
  try {
    const res = await fetch('/api/config/public-url');
    if (res.ok) {
      const data = (await res.json()) as { publicUrl?: string | null };
      if (data.publicUrl) publicBaseUrl.value = data.publicUrl;
    }
  } catch {
    // ignore
  }
});
</script>

<style lang="scss" scoped>
.left-rail {
  grid-area: rail;
  background: var(--bg-rail);
  border-inline-end: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  padding: 16px 12px 12px;
  gap: 20px;
  min-height: 0;
  overflow-y: auto;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 8px;
  height: 32px;
}

.brand-mark {
  width: 24px;
  height: 24px;
  border-radius: var(--r-sm);
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  display: grid;
  place-items: center;
  color: var(--accent-ink);
  flex-shrink: 0;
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
  color: var(--text-primary);
  letter-spacing: -0.01em;
}

.rail-section {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.rail-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-muted);
  padding: 0 8px 4px;
}

.rail-heading-count {
  font-size: 11px;
}

.bot-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.bot-item {
  position: relative;
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border-radius: var(--r-md);
  text-align: start;
  border: 1px solid transparent;
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out);

  &:hover {
    background: var(--bg-hover);
    .bot-hover-actions {
      opacity: 1;
      pointer-events: auto;
    }
  }

  &.active {
    background: var(--bg-surface);
    border-color: var(--border-default);
  }
}

.bot-item-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.bot-name-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.bot-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bot-state-text {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;

  &.on-air {
    color: var(--online);
  }
}

.bot-sub {
  font-size: 12px;
  color: var(--text-secondary);
  padding-inline-start: 14px;
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}

.bot-hover-actions {
  position: absolute;
  top: 6px;
  inset-inline-end: 6px;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: var(--r-sm);
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--dur-fast) var(--ease-out);
}

.mini-icon-btn {
  width: 24px;
  height: 24px;
  border-radius: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  color: var(--text-secondary);

  &:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
}

.single-bot-card {
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.single-bot-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--text-secondary);
}

.bot-card-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.mini-action {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  padding: 0 8px;
  border-radius: var(--r-sm);
  background: var(--bg-rail);
  border: 1px solid var(--border-default);
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
  transition: background-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);

  &:hover:not(:disabled) {
    background: var(--bg-elevated);
    color: var(--text-primary);
  }

  &.danger:hover:not(:disabled) {
    color: var(--danger);
    border-color: rgba(229, 72, 77, 0.35);
  }

  &.icon-only {
    flex: 0 0 28px;
    padding: 0;
  }
}

.dj-pill {
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 600;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--accent-soft);
  color: var(--accent-ink);
  flex-shrink: 0;
}

.scope-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.scope-chip {
  display: inline-flex;
  align-items: center;
  font-size: 11px;
  color: var(--accent-ink);
  background: var(--accent-soft);
  border-radius: var(--r-sm);
  padding: 2px 8px;
}

.scope-exit-link {
  font-size: 12px;
  color: var(--text-secondary);

  &:hover {
    color: var(--text-primary);
    text-decoration: underline;
  }
}

.rail-nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.nav-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 36px;
  padding: 0 10px;
  border-radius: var(--r-md);
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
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

    .nav-ico {
      color: var(--text-primary);
    }
  }
}

.nav-btn-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.nav-ico {
  font-size: 17px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.nav-count {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  color: var(--text-muted);
}

.rail-footer {
  margin-top: auto;
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
}

.user-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 6px;
}

.user-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.avatar-initials {
  width: 28px;
  height: 28px;
  border-radius: var(--r-full);
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  color: var(--text-primary);
  font-size: 11px;
  font-weight: 600;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.user-text {
  min-width: 0;
}

.user-name {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.25;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.user-role {
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.25;
}

.user-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.link-dialog-backdrop {
  position: fixed;
  inset: 0;
  background: var(--scrim);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 150;
  padding: 16px;
}

.link-dialog {
  width: 100%;
  max-width: 420px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  border-radius: var(--r-xl);
  box-shadow: var(--shadow-pop);
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.link-dialog-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
}

.link-dialog-hint {
  font-size: 12px;
  color: var(--text-secondary);
  margin: 0;
}

.link-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}

@media (max-width: 768px) {
  .left-rail {
    display: none;
  }
}
</style>
