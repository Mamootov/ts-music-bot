import { describe, expect, it } from 'vitest';
import { createSearchRequests, failedSearchSources, updateSearchSourceStatuses, type SearchSourceStatus } from './searchRequest.js';

describe('aggregate search requests', () => {
  it('invalidates an old initial search, retry and page when the next search starts', () => {
    const requests = createSearchRequests();
    const initial = requests.start('first');
    const retry = requests.current();
    const page = requests.current();
    const next = requests.start('next');

    expect([initial, retry, page].every((request) => request?.signal.aborted)).toBe(true);
    expect(requests.current()).toEqual(next);
    expect(next.signal.aborted).toBe(false);
    requests.cancel();
    expect(next.signal.aborted).toBe(true);
    expect(requests.current()).toBeUndefined();
  });

  it('selects only failed sources and updates them while preserving successful results', () => {
    const status = (platform: SearchSourceStatus['platform'], outcome: SearchSourceStatus['status']): SearchSourceStatus => ({
      platform, status: outcome, elapsedMs: 20, counts: { songs: 0, albums: 0, playlists: 0, artists: 0 },
    });
    const youtube = status('youtube', 'success');
    const local = status('local', 'error');
    const soundcloud = status('soundcloud', 'timeout');
    const initial = [youtube, soundcloud, local];
    const requested = failedSearchSources(initial);
    expect(requested).toEqual(['soundcloud', 'local']);

    const recovered = status('soundcloud', 'success');
    const latest = updateSearchSourceStatuses(initial, requested, [recovered, status('youtube', 'error')]);
    expect(latest).toEqual([youtube, recovered]);
    expect(failedSearchSources(latest)).toEqual([]);
  });
});
