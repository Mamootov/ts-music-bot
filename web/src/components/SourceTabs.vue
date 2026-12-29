<template>
  <div v-if="sources.length > 0" class="source-tabs">
    <template v-if="sources.length >= 2">
      <button
        v-for="src in sources"
        :key="src"
        type="button"
        class="source-tab"
        :class="{ active: src === modelValue }"
        @click="$emit('update:modelValue', src)"
      >
        {{ LABELS[src] }}
      </button>
    </template>
    <span v-else class="source-tab-label" :title="`Source: ${LABELS[sources[0]]}`">
      {{ LABELS[sources[0]] }}
    </span>
  </div>
</template>

<script setup lang="ts">
import type { Source } from '../stores/player.js';

const LABELS: Record<Source, string> = {
  youtube: 'YouTube',
  soundcloud: 'SoundCloud',
  stream: 'Direct Stream',
  local: 'Local',
  jellyfin: 'Jellyfin',
  subsonic: 'Subsonic',
};

defineProps<{
  modelValue: Source;
  sources: Source[];
}>();

defineEmits<{
  'update:modelValue': [value: Source];
}>();
</script>

<style lang="scss" scoped>
.source-tabs {
  display: inline-flex;
  gap: 4px;
  margin-inline-start: 10px;
  align-items: center;
}

.source-tab {
  padding: 3px 10px;
  min-height: 26px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--r-full);
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out);

  &:hover {
    color: var(--text-primary);
    background: var(--bg-elevated);
  }

  &.active {
    color: var(--accent-ink);
    background: var(--accent-soft);
    border-color: var(--accent-border);
  }
}

.source-tab-label {
  padding: 3px 10px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-muted);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--r-full);
}
</style>
