import { describe, expect, it } from 'vitest';
import {
  detectOmnibarUrl,
  formatChannelOptions,
  formatClock,
  formatDuration,
  isCollectionUrl,
  isRepeatMode,
  isShuffleMode,
  platformTintRgb,
  sourceMeta,
  toggleRepeatMode,
  toggleShuffleMode,
  userInitials,
} from './trackDisplay.js';

describe('trackDisplay helpers', () => {
  it('formats durations and live/zero values cleanly', () => {
    expect(formatDuration(0)).toBe('Live');
    expect(formatDuration(-5)).toBe('Live');
    expect(formatDuration(Number.NaN)).toBe('Live');
    expect(formatDuration(65)).toBe('1:05');
    expect(formatDuration(3661)).toBe('1:01:01');
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(192)).toBe('3:12');
  });

  it('attributes Spotify bridge and fallback routes accurately', () => {
    expect(sourceMeta({ id: 'spotify:track:abc', platform: 'youtube' })).toEqual({
      dotClass: 'src-spotify',
      label: 'Spotify → YouTube',
      routeNote: 'Bridged from Spotify via YouTube',
    });

    expect(sourceMeta({ id: 'sc-123', platform: 'soundcloud' }, 'youtube')).toEqual({
      dotClass: 'src-soundcloud',
      label: 'SoundCloud → YouTube',
      routeNote: 'Resolved via YouTube fallback',
    });

    expect(sourceMeta({ id: 'yt-1', platform: 'youtube' }, 'youtube')).toEqual({
      dotClass: 'src-youtube',
      label: 'YouTube',
      routeNote: null,
    });
  });

  it('detects Spotify, SoundCloud, YouTube, and direct stream URLs', () => {
    expect(detectOmnibarUrl('hello world')).toBeNull();
    expect(detectOmnibarUrl('https://open.spotify.com/playlist/37i9dQZF1DX4WYpdgoIcn6')?.kind).toBe('spotify');
    expect(detectOmnibarUrl('https://spotify.link/abc123')?.kind).toBe('spotify');
    expect(detectOmnibarUrl('https://soundcloud.com/artist/track')?.kind).toBe('soundcloud');
    expect(detectOmnibarUrl('https://youtu.be/dQw4w9WgXcQ')?.kind).toBe('youtube');
    expect(detectOmnibarUrl('https://music.youtube.com/watch?v=abc')?.kind).toBe('youtube');
    expect(detectOmnibarUrl('https://ice1.somafm.com/groovesalad-128-mp3')?.kind).toBe('stream');
  });

  it('maps shuffle and repeat toggles bijectively across all 4 play modes', () => {
    expect(toggleShuffleMode('seq')).toBe('random');
    expect(toggleShuffleMode('random')).toBe('seq');
    expect(toggleShuffleMode('loop')).toBe('rloop');
    expect(toggleShuffleMode('rloop')).toBe('loop');

    expect(toggleRepeatMode('seq')).toBe('loop');
    expect(toggleRepeatMode('loop')).toBe('seq');
    expect(toggleRepeatMode('random')).toBe('rloop');
    expect(toggleRepeatMode('rloop')).toBe('random');

    expect(isShuffleMode('random')).toBe(true);
    expect(isShuffleMode('rloop')).toBe(true);
    expect(isShuffleMode('loop')).toBe(false);
    expect(isRepeatMode('loop')).toBe(true);
    expect(isRepeatMode('rloop')).toBe(true);
    expect(isRepeatMode('seq')).toBe(false);
  });

  it('computes initials, collection URL detection, channel tree indentation, and platform tints', () => {
    expect(userInitials('Mamootov')).toBe('MA');
    expect(userInitials('studio admin')).toBe('SA');
    expect(userInitials('')).toBe('?');
    expect(platformTintRgb('youtube')).toBe('229, 72, 77');
    expect(platformTintRgb('youtube', 'spotify:track:abc')).toBe('20, 184, 166');
    expect(platformTintRgb(undefined)).toBe('29, 185, 84');

    expect(isCollectionUrl('https://open.spotify.com/playlist/37i9dQZF1DX4WYpdgoIcn6')).toBe(true);
    expect(isCollectionUrl('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT')).toBe(false);
    expect(isCollectionUrl('https://youtube.com/playlist?list=PL123')).toBe(true);
    expect(isCollectionUrl('https://youtube.com/watch?v=abc&list=PL123')).toBe(false);
    expect(isCollectionUrl('https://soundcloud.com/user/sets/mix')).toBe(true);

    const formatted = formatChannelOptions([
      { id: '1', name: 'Root', parentId: '0', hasPassword: false },
      { id: '2', name: 'Chill', parentId: '1', hasPassword: true },
      { id: '3', name: 'Deep', parentId: '2', hasPassword: false },
    ]);
    expect(formatted.map((c) => [c.depth, c.label])).toEqual([
      [0, 'Root'],
      [1, '└ Chill (password)'],
      [2, '\u00A0\u00A0└ Deep'],
    ]);
  });
});
