<template>
  <div class="cover-art" :style="{ width: size + 'px', height: size + 'px', borderRadius: radius + 'px' }">
    <img
      v-if="url && !errored"
      :src="url"
      alt=""
      class="cover-img"
      :style="{ borderRadius: radius + 'px' }"
      loading="lazy"
      referrerpolicy="no-referrer"
      @error="errored = true"
    />
    <div v-else class="cover-placeholder" :style="{ borderRadius: radius + 'px' }">
      <svg viewBox="0 0 24 24" class="placeholder-icon" aria-hidden="true">
        <path
          fill="currentColor"
          d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"
        />
      </svg>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';

const props = withDefaults(
  defineProps<{
    url: string;
    size?: number;
    radius?: number;
    showShadow?: boolean;
  }>(),
  {
    size: 48,
    radius: 6,
    showShadow: false,
  },
);

const errored = ref(false);

watch(
  () => props.url,
  () => {
    errored.value = false;
  },
);
</script>

<style lang="scss" scoped>
.cover-art {
  position: relative;
  flex-shrink: 0;
  overflow: hidden;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}

.cover-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.cover-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-elevated);
}

.placeholder-icon {
  width: 40%;
  height: 40%;
  color: var(--text-muted);
  opacity: 0.55;
}
</style>
