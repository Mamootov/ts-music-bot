<template>
  <div class="avatar-upload">
    <div class="preview" :class="{ empty: !previewUrl }">
      <img v-if="previewUrl" :src="previewUrl" alt="avatar" />
      <Icon v-else icon="mdi:account-circle-outline" />
    </div>
    <div class="actions">
      <input
        ref="fileInput"
        type="file"
        accept="image/png,image/jpeg,image/webp"
        class="hidden"
        @change="onFile"
      />
      <button type="button" class="btn-sm" @click="fileInput?.click()">
        {{ previewUrl ? 'Replace' : 'Upload' }}
      </button>
      <button v-if="previewUrl" type="button" class="btn-sm btn-danger" @click="clear">
        Remove
      </button>
    </div>
    <p v-if="error" class="hint error">{{ error }}</p>
    <p v-else class="hint">PNG / JPG / WebP, max 200 KB</p>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import { Icon } from '@iconify/vue';

const props = defineProps<{ modelValue: string | null }>();
const emit = defineEmits<{ 'update:modelValue': [value: string | null] }>();

const previewUrl = ref<string | null>(props.modelValue);
const error = ref<string | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);

watch(() => props.modelValue, (v) => { previewUrl.value = v; });

function onFile(ev: Event) {
  const file = (ev.target as HTMLInputElement).files?.[0];
  if (!file) return;
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    error.value = 'Only PNG / JPG / WebP images are supported';
    return;
  }
  if (file.size > 200 * 1024) {
    error.value = `Image is ${(file.size / 1024).toFixed(0)} KB, exceeding the 200 KB limit`;
    return;
  }
  error.value = null;
  const reader = new FileReader();
  reader.onload = () => {
    const dataUrl = reader.result as string;
    previewUrl.value = dataUrl;
    emit('update:modelValue', dataUrl);
  };
  reader.readAsDataURL(file);
}

function clear() {
  previewUrl.value = null;
  emit('update:modelValue', null);
  if (fileInput.value) fileInput.value.value = '';
}
</script>

<style lang="scss" scoped>
.avatar-upload { display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }

.preview {
  width: 72px; height: 72px; border-radius: 50%;
  background: var(--bg-rail); border: 1px solid var(--border-default);
  display: flex; align-items: center; justify-content: center;
  overflow: hidden;

  img { width: 100%; height: 100%; object-fit: cover; }
  &.empty :deep(svg) { font-size: 40px; color: var(--text-muted); }
}

.actions { display: flex; gap: 8px; }
.hidden { display: none; }

.btn-sm {
  height: 30px;
  padding: 0 12px;
  background: var(--bg-rail);
  border: 1px solid var(--border-default);
  border-radius: var(--r-full);
  font-size: 12px;
  font-weight: 500;
  color: var(--text-primary);
  transition: all var(--dur-fast) var(--ease-out);
  &:hover { background: var(--bg-elevated); border-color: var(--border-strong); }
}

.btn-danger {
  color: var(--danger);
  &:hover { background: var(--danger-soft); border-color: rgba(229, 72, 77, 0.35); }
}

.hint { font-size: 12px; color: var(--text-muted); margin: 0; }
.hint.error { color: var(--danger); }
</style>
