import { describe, expect, it } from 'vitest';
import { diagnose, type Report } from './roomDiagnostics.js';

const CJK_RE = /[\u4e00-\u9fff]/;

const report: Report = {
  version: '1.18.1', checkedAt: 'now', connected: true, playing: true, paused: false, volume: 70,
  queueSize: 1, encryptedVoice: false, ffmpegAvailable: true, ytdlpAvailable: true, toneActive: false, decodeFailed: false,
  sourceEnabled: true, source: { platform: 'youtube', status: 'ready' },
  last10s: { decoded: 100, accepted: 100, retrying: 0, failed: 0, unavailable: 0, padding: 0 },
};

describe('playback diagnosis (English-only)', () => {
  it('distinguishes voice faults from missing decoded frames and listener confirmation', () => {
    const disconnected = diagnose({ ...report, connected: false });
    const voiceFail = diagnose({ ...report, last10s: { ...report.last10s, failed: 1 } });
    const noDecode = diagnose({ ...report, last10s: { ...report.last10s, decoded: 0, accepted: 0, padding: 100 } });
    const healthy = diagnose(report);

    expect(disconnected).toMatch(/not connected/i);
    expect(voiceFail).toMatch(/voice/i);
    expect(noDecode).toMatch(/decoded|decoder/i);
    expect(healthy).toMatch(/listener|test tone/i);
    for (const msg of [disconnected, voiceFail, noDecode, healthy]) {
      expect(msg).not.toMatch(CJK_RE);
    }
  });

  it('explains disabled source, proxy/binary, volume, pause and dependency problems in English', () => {
    const disabled = diagnose({ ...report, sourceEnabled: false });
    const proxyErr = diagnose({ ...report, source: { platform: 'youtube', status: 'proxy_error' } });
    const muted = diagnose({ ...report, volume: 0 });
    const paused = diagnose({ ...report, paused: true });
    const noFfmpeg = diagnose({ ...report, ffmpegAvailable: false });
    const noYtdlp = diagnose({ ...report, ytdlpAvailable: false, source: { platform: 'youtube', status: 'ytdlp_missing' } });

    expect(disabled).toMatch(/disabled/i);
    expect(proxyErr).toMatch(/proxy/i);
    expect(muted).toMatch(/volume/i);
    expect(paused).toMatch(/paused/i);
    expect(noFfmpeg).toMatch(/FFmpeg/);
    expect(noYtdlp).toMatch(/yt-dlp/i);
    for (const msg of [disabled, proxyErr, muted, paused, noFfmpeg, noYtdlp]) {
      expect(msg).not.toMatch(CJK_RE);
    }
  });
});
