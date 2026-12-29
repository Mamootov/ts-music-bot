export interface TrackLike {
  id: string;
  platform: string;
}

export interface SourceMeta {
  dotClass: string;
  label: string;
  routeNote: string | null;
}

export interface DetectedUrl {
  kind: 'spotify' | 'soundcloud' | 'youtube' | 'stream';
  title: string;
  note: string;
  dotClass: string;
}

export const PLATFORM_LABELS: Record<string, string> = {
  youtube: 'YouTube',
  soundcloud: 'SoundCloud',
  spotify: 'Spotify',
  stream: 'Direct Stream',
  local: 'Local Audio',
  jellyfin: 'Jellyfin',
  subsonic: 'Subsonic',
};

export function formatDuration(seconds: number | undefined | null): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) {
    return 'Live';
  }
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatClock(seconds: number | undefined | null): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) {
    return '0:00';
  }
  return formatDuration(seconds);
}

export function sourceMeta(song: TrackLike, resolvedPlatform?: string): SourceMeta {
  const isSpotifyBridge = song.id.startsWith('spotify:');
  const targetLabel = PLATFORM_LABELS[resolvedPlatform || song.platform] ?? (resolvedPlatform || song.platform);

  if (isSpotifyBridge) {
    return {
      dotClass: 'src-spotify',
      label: `Spotify → ${targetLabel}`,
      routeNote: `Bridged from Spotify via ${targetLabel}`,
    };
  }

  if (resolvedPlatform && resolvedPlatform !== song.platform) {
    const originLabel = PLATFORM_LABELS[song.platform] ?? song.platform;
    return {
      dotClass: `src-${song.platform}`,
      label: `${originLabel} → ${targetLabel}`,
      routeNote: `Resolved via ${targetLabel} fallback`,
    };
  }

  const label = PLATFORM_LABELS[song.platform] ?? song.platform;
  const dotClass =
    song.platform in PLATFORM_LABELS ? `src-${song.platform}` : 'src-youtube';
  return {
    dotClass,
    label,
    routeNote: null,
  };
}

export function detectOmnibarUrl(raw: string): DetectedUrl | null {
  const v = raw.trim();
  if (!/^https?:\/\/\S+/i.test(v)) return null;

  let host = '';
  let path = '';
  try {
    const u = new URL(v);
    host = u.hostname.toLowerCase();
    path = u.pathname.toLowerCase();
  } catch {
    return null;
  }

  if (host === 'open.spotify.com' || host.endsWith('.spotify.com') || host === 'spotify.link' || host === 'spoti.fi') {
    const isPlaylist = path.includes('/playlist/');
    const isAlbum = path.includes('/album/');
    return {
      kind: 'spotify',
      title: isPlaylist
        ? 'Spotify playlist detected'
        : isAlbum
          ? 'Spotify album detected'
          : 'Spotify link detected',
      note: 'Metadata bridged via YouTube / SoundCloud automatically — no Spotify API key required.',
      dotClass: 'src-spotify',
    };
  }

  if (host === 'soundcloud.com' || host.endsWith('.soundcloud.com') || host === 'on.soundcloud.com') {
    return {
      kind: 'soundcloud',
      title: 'SoundCloud link detected',
      note: 'Plays directly via yt-dlp with automatic YouTube fallback on DRM-restricted previews.',
      dotClass: 'src-soundcloud',
    };
  }

  if (
    host === 'youtube.com' ||
    host.endsWith('.youtube.com') ||
    host === 'youtu.be'
  ) {
    const isPlaylist = path.includes('/playlist') || /[?&]list=/i.test(v);
    return {
      kind: 'youtube',
      title: isPlaylist ? 'YouTube playlist / mix detected' : 'YouTube link detected',
      note: 'Play immediately, append to queue, or inspect resolved tracks.',
      dotClass: 'src-youtube',
    };
  }

  return {
    kind: 'stream',
    title: 'Direct audio or stream URL detected',
    note: 'Supports HTTP/HLS radio streams, Bandcamp, and public audio links.',
    dotClass: 'src-stream',
  };
}

export interface TsChannelLike {
  id: string;
  name: string;
  parentId: string;
  hasPassword: boolean;
}

export interface FormattedChannelOption {
  id: string;
  label: string;
  depth: number;
  hasPassword: boolean;
}

export function isCollectionUrl(raw: string): boolean {
  const v = raw.trim();
  if (!/^https?:\/\/\S+/i.test(v)) return false;
  try {
    const u = new URL(v);
    const host = u.hostname.toLowerCase();
    const path = u.pathname.toLowerCase();
    if (host === 'open.spotify.com' || host.endsWith('.spotify.com')) {
      return path.includes('/playlist/') || path.includes('/album/');
    }
    if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be') {
      return path.includes('/playlist') || (u.searchParams.has('list') && !u.searchParams.has('v'));
    }
    if (host === 'soundcloud.com' || host.endsWith('.soundcloud.com')) {
      return path.includes('/sets/');
    }
  } catch {
    return false;
  }
  return false;
}

export function formatChannelOptions(channels: readonly TsChannelLike[]): FormattedChannelOption[] {
  const byId = new Map(channels.map((ch) => [ch.id, ch]));
  const depthOf = (ch: TsChannelLike): number => {
    let depth = 0;
    let parentId = ch.parentId;
    const seen = new Set<string>([ch.id]);
    while (parentId && parentId !== '0' && !seen.has(parentId) && depth < 8) {
      const parent = byId.get(parentId);
      if (!parent) break;
      seen.add(parentId);
      depth += 1;
      parentId = parent.parentId;
    }
    return depth;
  };
  return channels.map((ch) => {
    const depth = depthOf(ch);
    const prefix = depth > 0 ? `${'\u00A0\u00A0'.repeat(depth - 1)}└ ` : '';
    const suffix = ch.hasPassword ? ' (password)' : '';
    return {
      id: ch.id,
      label: `${prefix}${ch.name}${suffix}`,
      depth,
      hasPassword: ch.hasPassword,
    };
  });
}

export function platformTintRgb(platform?: string, songId?: string): string {
  if (songId && songId.startsWith('spotify:')) {
    return '20, 184, 166';
  }
  switch (platform) {
    case 'youtube':
      return '229, 72, 77';
    case 'soundcloud':
      return '249, 115, 22';
    case 'jellyfin':
      return '168, 85, 247';
    case 'subsonic':
      return '20, 184, 166';
    case 'stream':
      return '56, 189, 248';
    case 'local':
      return '148, 163, 184';
    default:
      return '29, 185, 84';
  }
}

export function isShuffleMode(mode: string | undefined): boolean {
  return mode === 'random' || mode === 'rloop';
}

export function isRepeatMode(mode: string | undefined): boolean {
  return mode === 'loop' || mode === 'rloop';
}

export function toggleShuffleMode(mode: string | undefined): 'seq' | 'loop' | 'random' | 'rloop' {
  switch (mode) {
    case 'loop':
      return 'rloop';
    case 'rloop':
      return 'loop';
    case 'random':
      return 'seq';
    default:
      return 'random';
  }
}

export function toggleRepeatMode(mode: string | undefined): 'seq' | 'loop' | 'random' | 'rloop' {
  switch (mode) {
    case 'random':
      return 'rloop';
    case 'rloop':
      return 'random';
    case 'loop':
      return 'seq';
    default:
      return 'loop';
  }
}

export function userInitials(name: string | undefined | null): string {
  const cleaned = (name ?? '').trim();
  if (!cleaned) return '?';
  const parts = cleaned.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}
