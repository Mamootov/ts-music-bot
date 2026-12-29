export interface BinaryStatus {
  available: boolean;
  path?: string;
  version?: string;
  hint?: string;
}

export interface Report {
  version: string;
  checkedAt: string;
  connected: boolean;
  playing: boolean;
  paused: boolean;
  volume: number;
  queueSize: number;
  encryptedVoice: boolean;
  ffmpegAvailable: boolean;
  ytdlpAvailable?: boolean;
  binaries?: {
    ffmpeg: BinaryStatus;
    ytdlp: BinaryStatus;
  };
  source: { platform: string; status: string };
  sourceEnabled: boolean | null;
  decodeFailed: boolean;
  last10s: { decoded: number; accepted: number; padding: number; retrying: number; failed: number; unavailable: number };
  toneActive: boolean;
}

const messages: Record<string, string> = {
  ytdlp_missing: "yt-dlp is not installed or not found. Run 'npm run setup:ytdlp' or place yt-dlp in the bin/ folder.",
  ffmpeg_missing: 'FFmpeg is not installed or not found. Install FFmpeg on PATH or place it in the bin/ folder.',
  proxy_error: 'Proxy connection failed. Check that your HTTP/SOCKS5 proxy in Settings is running and reachable.',
  network_blocked: 'Could not reach the audio source. If it is blocked on your network, configure a proxy in Settings.',
  unsupported_url: 'Unsupported URL or no playable audio stream was found.',
  drm_protected: 'This track is DRM-protected on the source platform and cannot be played directly.',
  upstream_request_failed: 'Upstream source request failed. Check network or proxy connectivity.',
  unknown: 'Could not obtain a playable audio stream. Try another track or check source availability.',
  resolving: 'Resolving audio stream URL; check diagnostics again in a moment.',
};

export function diagnose(r: Report): string {
  if (!r.connected) return 'Not connected to TeamSpeak. Check the server address, port, and channel settings.';
  if (!r.volume) return 'Bot output volume is set to 0%. Increase the volume to hear audio.';
  if (r.sourceEnabled === false || r.source.status === 'disabled') {
    return 'The requested audio source is disabled in Settings. Enable it or choose an enabled source.';
  }
  const f = r.last10s;
  if (f.failed || f.unavailable || f.retrying) {
    return 'Voice frame transmission fault detected. Check network connectivity and TeamSpeak voice transport.';
  }
  if (r.paused) return 'Playback is paused. Resume playback or check the auto-pause on empty channel setting.';
  if (messages[r.source.status]) return messages[r.source.status];
  if (!r.ffmpegAvailable) return 'FFmpeg is unavailable. Install FFmpeg on PATH or place it in bin/ with execute permissions.';
  if (r.ytdlpAvailable === false && (r.source.platform === 'youtube' || r.source.platform === 'soundcloud')) {
    return "yt-dlp is unavailable. Run 'npm run setup:ytdlp' or place yt-dlp in bin/.";
  }
  if (r.decodeFailed) return 'The last audio decoder process exited unexpectedly. Check FFmpeg and stream/proxy health.';
  if (!r.playing) return 'Bot is idle. Use Send 3s Test Tone to verify the TeamSpeak voice path.';
  if (!f.decoded) return 'No audio frames were decoded in the last 10 seconds. Check FFmpeg and stream/proxy connectivity.';
  return 'Audio frames are being submitted to TeamSpeak. Confirm with a listener or run a test tone; if silent, check talk power, channel encryption, and local mute.';
}
