<template>
  <Transition name="toast">
    <div v-if="visible && current" class="toast-wrap" role="status" aria-live="polite">
      <div class="toast" :class="`toast--${current.type}`">
        <Icon :icon="current.type === 'error' ? 'mdi:alert-circle-outline' : 'mdi:check-circle-outline'" class="toast-icon" />
        <span class="toast-msg"><bdi>{{ current.message }}</bdi></span>
        <button type="button" class="toast-close" aria-label="Dismiss" @click="visible = false">
          <Icon icon="mdi:close" />
        </button>
      </div>
    </div>
  </Transition>
</template>

<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import { usePlayerStore } from '../stores/player.js';

const store = usePlayerStore();
const visible = ref(false);
const current = ref<{ id: number; message: string; type: 'error' | 'info' } | null>(null);
let timer: ReturnType<typeof setTimeout> | null = null;

watch(
  () => store.notification?.id,
  () => {
    if (!store.notification) return;
    current.value = store.notification;
    visible.value = true;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      visible.value = false;
    }, current.value.type === 'error' ? 5000 : 3200);
  },
);

onUnmounted(() => {
  if (timer) clearTimeout(timer);
});
</script>

<style lang="scss" scoped>
.toast-wrap {
  position: fixed;
  left: 50%;
  bottom: calc(var(--player-h) + 20px);
  transform: translateX(-50%);
  z-index: 140;
  pointer-events: none;

  @media (max-width: 768px) {
    bottom: 136px;
    width: calc(100vw - 24px);
    display: flex;
    justify-content: center;
  }
}

.toast {
  pointer-events: auto;
  background: var(--bg-elevated);
  color: var(--text-primary);
  border: 1px solid var(--border-default);
  box-shadow: var(--shadow-pop);
  border-radius: var(--r-full);
  padding: 8px 12px 8px 14px;
  font-size: 13px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: min(92vw, 480px);
}

.toast--error {
  border-color: rgba(229, 72, 77, 0.45);
  .toast-icon {
    color: var(--danger);
  }
}

.toast--info .toast-icon {
  color: var(--accent-ink);
}

.toast-icon {
  font-size: 16px;
  flex-shrink: 0;
}

.toast-msg {
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
}

.toast-close {
  width: 22px;
  height: 22px;
  border-radius: var(--r-full);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  font-size: 14px;
  flex-shrink: 0;

  &:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
}

.toast-enter-active,
.toast-leave-active {
  transition: opacity var(--dur-med) var(--ease-out), transform var(--dur-med) var(--ease-out);
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(8px);
}
</style>
