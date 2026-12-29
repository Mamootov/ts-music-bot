export const DEFAULT_ACCENT = '#1db954';
export const ACCENT_COOKIE = 'tsmb_accent';

export function readGuestAccent(): string {
  const value = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${ACCENT_COOKIE}=`));
  return normalizeAccent(value?.slice(ACCENT_COOKIE.length + 1) ?? '') ?? DEFAULT_ACCENT;
}

export function saveGuestAccent(color: string): void {
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${ACCENT_COOKIE}=${color}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
}

export const ACCENT_PRESETS = [
  { name: 'Spotify Emerald', color: DEFAULT_ACCENT },
  { name: 'TeamSpeak Cobalt', color: '#3b82f6' },
  { name: 'Studio Teal', color: '#14b8a6' },
  { name: 'Broadcast Amber', color: '#f59e0b' },
  { name: 'Crimson', color: '#f43f5e' },
  { name: 'Classic Blue', color: '#335eea' },
] as const;

const PRESET_INK_DARK: Record<string, string> = {
  '#1db954': '#34d399',
  '#3b82f6': '#60a5fa',
  '#14b8a6': '#2dd4bf',
  '#f59e0b': '#fbbf24',
  '#f43f5e': '#fb7185',
  '#335eea': '#7696ff',
};

const PRESET_INK_LIGHT: Record<string, string> = {
  '#1db954': '#15803d',
  '#3b82f6': '#2563eb',
  '#14b8a6': '#0f766e',
  '#f59e0b': '#b45309',
  '#f43f5e': '#be123c',
  '#335eea': '#2747c6',
};

export function normalizeAccent(value: string): string | null {
  const hex = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(hex)) return hex;
  if (/^#[0-9a-f]{3}$/.test(hex)) return '#' + [...hex.slice(1)].map((c) => c + c).join('');
  return null;
}

export function accentTokens(value: string, theme: 'dark' | 'light' = 'dark'): Record<string, string> {
  const color = normalizeAccent(value) ?? DEFAULT_ACCENT;
  const rgb = [1, 3, 5].map((offset) => parseInt(color.slice(offset, offset + 2), 16));
  const linear = rgb.map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  const luminance = linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  const onAccent = luminance > 0.179 ? '#000000' : '#ffffff';
  const tint = (amount: number) =>
    '#' +
    rgb
      .map((channel) => Math.round(channel + (255 - channel) * amount).toString(16).padStart(2, '0'))
      .join('');
  const shade = (amount: number) =>
    '#' +
    rgb
      .map((channel) => Math.round(channel * (1 - amount)).toString(16).padStart(2, '0'))
      .join('');

  const accentInk =
    theme === 'light'
      ? (PRESET_INK_LIGHT[color] ?? (luminance > 0.35 ? shade(0.35) : color))
      : (PRESET_INK_DARK[color] ?? (luminance < 0.25 ? tint(0.3) : color));

  const accentSurface =
    theme === 'light' && color === '#1db954' ? '#169c46' : color;
  const accentOn =
    theme === 'light' && color === '#1db954' ? '#ffffff' : onAccent;

  return {
    '--color-primary': color,
    '--color-on-primary': onAccent,
    '--color-primary-bg': tint(0.9),
    '--color-primary-8': `rgba(${rgb.join(', ')}, 0.08)`,
    '--color-primary-10': `rgba(${rgb.join(', ')}, 0.10)`,
    '--color-primary-12': `rgba(${rgb.join(', ')}, 0.12)`,
    '--color-primary-15': `rgba(${rgb.join(', ')}, 0.15)`,
    '--gradient-fm': `linear-gradient(135deg, ${color}, ${color === DEFAULT_ACCENT ? '#14b8a6' : tint(0.2)})`,
    '--accent': accentSurface,
    '--accent-ink': accentInk,
    '--accent-on': accentOn,
    '--accent-soft': `rgba(${rgb.join(', ')}, 0.14)`,
    '--accent-border': `rgba(${rgb.join(', ')}, 0.36)`,
  };
}
