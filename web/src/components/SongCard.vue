<template>
  <div
    class="track-row"
    :class="{ 'is-playing': active, 'can-play': showPlay }"
    @click="onRowClick"
    @dblclick="showPlay && emit('play')"
  >
    <div class="track-num">
      <span class="row-num-text">{{ index }}</span>
      <button
        v-if="showPlay"
        type="button"
        class="row-play-ico"
        aria-label="Play track"
        @click.stop="emit('play')"
      >
        <Icon :icon="active && store.isPlaying ? 'mdi:volume-high' : 'mdi:play'" />
      </button>
    </div>

    <div class="track-main">
      <CoverArt :url="song.coverUrl" :size="36" :radius="6" />
      <div class="track-title-col">
        <div class="track-title">
          <bdi>{{ song.name }}</bdi>
        </div>
        <div class="track-sub-row">
          <span class="track-album track-artist-mobile"><bdi>{{ song.artist || 'Unknown artist' }}</bdi></span>
          <span v-if="song.album" class="track-album track-album-desktop"><bdi>{{ song.album }}</bdi></span>
          <span v-if="song.requestedBy" class="requester-tag">
            <bdi>{{ song.requestedBy }}</bdi>
          </span>
        </div>
      </div>
    </div>

    <div class="track-artist col-artist">
      <bdi>{{ song.artist || '—' }}</bdi>
    </div>

    <div class="source-tag col-source" :title="meta.routeNote || meta.label">
      <span class="source-dot" :class="meta.dotClass" />
      <span class="meta-trunc">{{ meta.label }}</span>
    </div>

    <div class="col-like">
      <button
        v-if="!isGuest"
        type="button"
        class="icon-btn track-like"
        :class="{ liked }"
        :title="liked ? 'Remove from favorites' : 'Save to favorites'"
        :aria-label="liked ? 'Remove from favorites' : 'Save to favorites'"
        @click.stop="store.toggleFavoriteTrack(song)"
      >
        <Icon :icon="liked ? 'mdi:heart' : 'mdi:heart-outline'" />
      </button>
    </div>

    <div class="track-dur mono">{{ formatDuration(song.duration) }}</div>

    <div class="track-actions" @click.stop>
      <button
        v-if="showPlayNext"
        type="button"
        class="icon-btn"
        title="Play next"
        aria-label="Play next"
        @click="emit('playNext')"
      >
        <Icon icon="mdi:playlist-play" />
      </button>
      <button
        v-if="showAdd"
        type="button"
        class="icon-btn"
        title="Add to queue"
        aria-label="Add to queue"
        @click="emit('add')"
      >
        <Icon icon="mdi:playlist-plus" />
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { Icon } from '@iconify/vue';
import CoverArt from './CoverArt.vue';
import { usePlayerStore, type Song } from '../stores/player.js';
import { useSession } from '../composables/useSession.js';
import { formatDuration, sourceMeta } from '../utils/trackDisplay.js';

const props = defineProps<{
  song: Song;
  index: number;
  active?: boolean;
}>();

const emit = defineEmits<{
  play: [];
  playNext: [];
  add: [];
}>();

const store = usePlayerStore();
const { guestCan, isGuest } = useSession();

const showPlay = computed(() => store.canUsePlayback('player.control') || guestCan('playNow'));
const showPlayNext = computed(() => store.canUsePlayback('player.control') || guestCan('playNext'));
const showAdd = computed(() => store.canUsePlayback('player.queue') || guestCan('addToQueue'));
const liked = computed(() => store.isTrackFavorited(props.song.id, props.song.platform));
const meta = computed(() => sourceMeta(props.song));

function isTouchClick(e: MouseEvent): boolean {
  const pointerType = (e as PointerEvent).pointerType;
  if (pointerType) return pointerType === 'touch' || pointerType === 'pen';
  return window.matchMedia?.('(pointer: coarse)').matches ?? false;
}

function onRowClick(e: MouseEvent) {
  if (!showPlay.value || !isTouchClick(e)) return;
  emit('play');
}
</script>

<style lang="scss" scoped>
.track-row {
  display: grid;
  grid-template-columns: 36px minmax(0, 2.1fr) minmax(0, 1.1fr) 136px 36px 64px 72px;
  align-items: center;
  gap: 10px;
  padding: 0 12px;
  height: 52px;
  border-radius: var(--r-md);
  transition: background-color var(--dur-fast) var(--ease-out);
  cursor: pointer;

  &:hover {
    background: var(--bg-hover);

    .track-like,
    .track-actions {
      opacity: 1;
    }
  }

  &.can-play:hover {
    .row-num-text {
      display: none;
    }

    .row-play-ico {
      display: inline-flex;
      color: var(--text-primary);
    }
  }

  &:focus-within {
    .track-like,
    .track-actions {
      opacity: 1;
    }
  }

  &.is-playing {
    background: var(--bg-active);

    .row-num-text,
    .track-title {
      color: var(--accent-ink);
    }
  }
}

.track-num {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  color: var(--text-muted);
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: var(--r-sm);
}

.row-play-ico {
  display: none;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  font-size: 16px;
}

.track-main {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.track-title-col {
  min-width: 0;
  flex: 1;
}

.track-title {
  font-size: 14px;
  font-weight: 500;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.track-sub-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.track-album {
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.track-artist-mobile {
  display: none;
}

.requester-tag {
  font-size: 11px;
  color: var(--text-secondary);
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  border-radius: 4px;
  padding: 0 5px;
  line-height: 1.5;
  flex-shrink: 0;
  max-width: 96px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.track-artist {
  font-size: 13px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.col-like {
  display: flex;
  justify-content: center;
}

.track-like {
  opacity: 0;
  font-size: 16px;
  transition: opacity var(--dur-fast) var(--ease-out);

  &.liked {
    opacity: 1;
  }
}

.track-dur {
  font-size: 12px;
  color: var(--text-muted);
  text-align: end;
}

.track-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
  opacity: 0;
  transition: opacity var(--dur-fast) var(--ease-out);
}

@media (pointer: coarse) {
  .track-actions,
  .track-like {
    opacity: 1;
  }
}

@media (max-width: 1180px) {
  .track-row {
    grid-template-columns: 32px minmax(0, 2fr) minmax(0, 1fr) 34px 60px 68px;
  }

  .col-source {
    display: none;
  }
}

@media (max-width: 768px) {
  .track-row {
    grid-template-columns: minmax(0, 1fr) auto auto;
    height: 56px;
    padding: 0 6px;
    gap: 8px;
  }

  .track-num,
  .col-artist,
  .col-source,
  .col-like {
    display: none;
  }

  .track-artist-mobile {
    display: inline;
  }

  .track-album-desktop {
    display: none;
  }

  .track-actions {
    opacity: 1;
  }
}
</style>
