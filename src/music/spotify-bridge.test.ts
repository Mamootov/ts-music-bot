import { describe, it, expect, vi } from "vitest";
import {
  SpotifyBridge,
  isSpotifyBridgedSongId,
  parseSpotifyEmbedHtml,
  spotifyTrackToSong,
} from "./spotify-bridge.js";
import { buildTrackSearchQuery, pickBestTrackMatch } from "./track-match.js";
import { ProxyConnectionError } from "../net/proxy.js";
import type { Song } from "./provider.js";

function makeNextDataHtml(entity: Record<string, unknown>): string {
  const payload = { props: { pageProps: { state: { data: { entity } } } } };
  return `<!doctype html><html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(payload)}</script></body></html>`;
}

function makeInitialStateHtml(entity: Record<string, unknown>): string {
  const encoded = Buffer.from(JSON.stringify({ data: { entity } }), "utf8").toString("base64");
  return `<!doctype html><html><body><script id="initial-state" type="text/plain">${encoded}</script></body></html>`;
}

function makeSong(overrides: Partial<Song>): Song {
  return {
    id: "vid1",
    name: "Track",
    artist: "Artist",
    album: "YouTube",
    duration: 200,
    coverUrl: "",
    platform: "youtube",
    ...overrides,
  };
}

describe("track-match helpers", () => {
  it("builds clean search queries without duplicating artist or keeping generic placeholders", () => {
    expect(buildTrackSearchQuery("Blinding Lights", "The Weeknd")).toBe("The Weeknd - Blinding Lights");
    expect(buildTrackSearchQuery("The Weeknd - Blinding Lights", "The Weeknd")).toBe("The Weeknd - Blinding Lights");
    expect(buildTrackSearchQuery("Heartless", "Unknown")).toBe("Heartless");
    expect(buildTrackSearchQuery("Raindance", "SoundCloud")).toBe("Raindance");
    expect(buildTrackSearchQuery("Track Title", "Spotify")).toBe("Track Title");
  });

  it("prefers Topic / Official Audio studio matches with close duration over live/remix/slowed/loop variants", () => {
    const target = { title: "Blinding Lights", artist: "The Weeknd", duration: 200 };
    const candidates: Song[] = [
      makeSong({ id: "live1", name: "Blinding Lights (Live at Coachella)", artist: "The Weeknd", duration: 245 }),
      makeSong({ id: "slow1", name: "Blinding Lights (Slowed + Reverb)", artist: "Editz", duration: 230 }),
      makeSong({ id: "loop1", name: "Blinding Lights (1 hour loop)", artist: "Loops", duration: 3600 }),
      makeSong({ id: "remix1", name: "Blinding Lights Remix", artist: "DJ X", duration: 200 }),
      makeSong({ id: "topic1", name: "Blinding Lights", artist: "The Weeknd - Topic", duration: 201 }),
    ];
    expect(pickBestTrackMatch(target, candidates)?.id).toBe("topic1");
  });

  it("matches Persian/Unicode titles and returns null when zero title tokens overlap", () => {
    const target = { title: "آهنگ باران", artist: "همایون شجریان", duration: 240 };
    const candidates: Song[] = [
      makeSong({ id: "other", name: "Something Completely Different", artist: "همایون شجریان", duration: 240 }),
      makeSong({ id: "fa1", name: "آهنگ باران (Official Audio)", artist: "Homayoun Shajarian", duration: 241 }),
    ];
    expect(pickBestTrackMatch(target, candidates)?.id).toBe("fa1");
    expect(pickBestTrackMatch(target, [candidates[0]])).toBeNull();
  });
});

describe("parseSpotifyEmbedHtml", () => {
  it("parses __NEXT_DATA__ track, playlist, and album payloads with nbsp normalization and cover inheritance", () => {
    const trackHtml = makeNextDataHtml({
      uri: "spotify:track:0VjIjW4GlUZAMYd2vXMi3b",
      name: "Blinding Lights",
      artists: [{ name: "The Weeknd" }],
      album: { name: "After Hours" },
      duration: 200040,
      visualIdentity: { image: [{ url: "https://i.scdn.co/image/cover1" }] },
    });
    const parsedTrack = parseSpotifyEmbedHtml(trackHtml, "track", "0VjIjW4GlUZAMYd2vXMi3b");
    expect(parsedTrack).toEqual({
      kind: "track",
      id: "0VjIjW4GlUZAMYd2vXMi3b",
      name: "Blinding Lights",
      coverUrl: "https://i.scdn.co/image/cover1",
      tracks: [
        {
          id: "0VjIjW4GlUZAMYd2vXMi3b",
          uri: "spotify:track:0VjIjW4GlUZAMYd2vXMi3b",
          title: "Blinding Lights",
          artist: "The Weeknd",
          album: "After Hours",
          duration: 200,
          coverUrl: "https://i.scdn.co/image/cover1",
        },
      ],
    });

    const playlistHtml = makeNextDataHtml({
      name: "Night\u00a0Drive",
      coverArt: { sources: [{ url: "https://i.scdn.co/image/playlist-cover" }] },
      trackList: [
        { uri: "spotify:track:trackA123456", title: "Track A", subtitle: "Artist\u00a0A, Artist B", duration: 180000 },
        { uid: "u2", title: "Track B", subtitle: "Artist C", duration: 215000, images: [{ url: "https://i.scdn.co/image/t2" }] },
      ],
    });
    const parsedPlaylist = parseSpotifyEmbedHtml(playlistHtml, "playlist", "37i9dQZF1DXcBWIGoYBM5M");
    expect(parsedPlaylist?.name).toBe("Night Drive");
    expect(parsedPlaylist?.tracks).toEqual([
      {
        id: "trackA123456",
        uri: "spotify:track:trackA123456",
        title: "Track A",
        artist: "Artist A, Artist B",
        album: "Night Drive",
        duration: 180,
        coverUrl: "https://i.scdn.co/image/playlist-cover",
      },
      {
        id: "u2",
        uri: "spotify:meta:37i9dQZF1DXcBWIGoYBM5M:1",
        title: "Track B",
        artist: "Artist C",
        album: "Night Drive",
        duration: 215,
        coverUrl: "https://i.scdn.co/image/t2",
      },
    ]);
  });

  it("parses legacy base64 initial-state embed script", () => {
    const albumHtml = makeInitialStateHtml({
      name: "My Album",
      images: [{ url: "https://i.scdn.co/image/album" }],
      trackList: [{ uri: "spotify:track:albTrack111", title: "Intro", subtitle: "Band", duration: 90000 }],
    });
    const parsed = parseSpotifyEmbedHtml(albumHtml, "album", "albumId12345");
    expect(parsed?.kind).toBe("album");
    expect(parsed?.tracks).toHaveLength(1);
    expect(parsed?.tracks[0]).toMatchObject({
      id: "albTrack111",
      title: "Intro",
      artist: "Band",
      duration: 90,
      coverUrl: "https://i.scdn.co/image/album",
    });
  });

  it("converts metadata to bridged Songs and identifies spotify: IDs", () => {
    const song = spotifyTrackToSong(
      {
        id: "abc",
        uri: "spotify:track:abc",
        title: "Song",
        artist: "Artist",
        album: "Album",
        duration: 180,
        coverUrl: "https://i.scdn.co/x",
      },
      "youtube",
    );
    expect(song.platform).toBe("youtube");
    expect(isSpotifyBridgedSongId(song.id)).toBe(true);
    expect(isSpotifyBridgedSongId("dQw4w9WgXcQ")).toBe(false);
  });
});

describe("SpotifyBridge networking, redirects, proxy compliance, and TTL caching", () => {
  it("routes embed requests through proxyClient.fetchWithProxy and caches results until TTL expiry", async () => {
    let clock = 1_000;
    const html = makeNextDataHtml({
      uri: "spotify:track:track1234567890",
      name: "Cached Song",
      artists: [{ name: "Artist" }],
      duration: 210000,
    });
    const fetchWithProxy = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      async () => new Response(html, { status: 200 }),
    );
    const bridge = new SpotifyBridge(
      { fetchWithProxy, isEnabled: () => true },
      { metadataTtlMs: 5_000, now: () => clock },
    );

    const ref = { kind: "track" as const, id: "track1234567890", url: "https://open.spotify.com/track/track1234567890" };
    const first = await bridge.resolve(ref);
    const second = await bridge.resolve(ref);
    expect(first.name).toBe("Cached Song");
    expect(second).toEqual(first);
    expect(fetchWithProxy).toHaveBeenCalledTimes(1);
    expect(fetchWithProxy.mock.calls[0][0]).toBe("https://open.spotify.com/embed/track/track1234567890");

    // Advance past TTL -> refetches
    clock += 5_001;
    await bridge.resolve(ref);
    expect(fetchWithProxy).toHaveBeenCalledTimes(2);
  });

  it("falls back to /oembed for single tracks when embed HTML is unparseable or 5xx, but NOT on 404/429/proxy_error", async () => {
    const fetchWithProxy = vi.fn();
    const bridge = new SpotifyBridge({ fetchWithProxy, isEnabled: () => false });
    const trackRef = { kind: "track" as const, id: "trk000111222", url: "https://open.spotify.com/track/trk000111222" };

    // 1) Embed 200 with unrecognized HTML -> falls back to oEmbed
    fetchWithProxy
      .mockResolvedValueOnce(new Response("<html>no script</html>", { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            title: "Starboy - song and lyrics by The Weeknd",
            thumbnail_url: "https://i.scdn.co/starboy.jpg",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    const resolved = await bridge.resolve(trackRef);
    expect(fetchWithProxy).toHaveBeenCalledTimes(2);
    expect(fetchWithProxy.mock.calls[1][0]).toContain("https://open.spotify.com/oembed?url=");
    expect(resolved.tracks[0]).toMatchObject({
      title: "Starboy",
      artist: "The Weeknd",
      coverUrl: "https://i.scdn.co/starboy.jpg",
      duration: 0,
    });

    // 2) 404 on playlist -> throws not_found without oEmbed fallback and does NOT cache errors
    const plRef = { kind: "playlist" as const, id: "privPlaylist123", url: "https://open.spotify.com/playlist/privPlaylist123" };
    fetchWithProxy.mockClear();
    fetchWithProxy.mockResolvedValueOnce(new Response("Not Found", { status: 404 }));
    await expect(bridge.resolve(plRef)).rejects.toMatchObject({
      name: "SongUrlUnavailable",
      failure: { code: "not_found", message: expect.stringMatching(/private, unavailable, or not found/i) },
    });
    expect(fetchWithProxy).toHaveBeenCalledTimes(1);

    // 3) 429 rate limit -> throws clear English message without caching
    fetchWithProxy.mockClear();
    fetchWithProxy.mockResolvedValueOnce(new Response("Too Many Requests", { status: 429 }));
    await expect(bridge.resolve(plRef)).rejects.toMatchObject({
      name: "SongUrlUnavailable",
      failure: { code: "network_blocked", message: expect.stringContaining("429") },
    });
    expect(fetchWithProxy).toHaveBeenCalledTimes(1);

    // 4) ProxyConnectionError -> throws proxy_error without oEmbed fallback
    const freshTrackRef = { kind: "track" as const, id: "trk999888777", url: "https://open.spotify.com/track/trk999888777" };
    fetchWithProxy.mockClear();
    fetchWithProxy.mockRejectedValueOnce(
      new ProxyConnectionError({ protocol: "socks5", host: "127.0.0.1", port: 1080 }),
    );
    await expect(bridge.resolve(freshTrackRef)).rejects.toMatchObject({
      name: "SongUrlUnavailable",
      failure: { code: "proxy_error" },
    });
    expect(fetchWithProxy).toHaveBeenCalledTimes(1);
  });

  it("expands spotify.link redirects safely via proxy, supports HTML fallback, and rejects untrusted hosts", async () => {
    const fetchWithProxy = vi.fn();
    const bridge = new SpotifyBridge({ fetchWithProxy, isEnabled: () => true });

    // 302 redirect to localized open.spotify.com URL
    fetchWithProxy.mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: "https://open.spotify.com/intl-en/track/0VjIjW4GlUZAMYd2vXMi3b?si=xyz" },
      }),
    );
    const expanded = await bridge.expandShortUrl("https://spotify.link/abcDEF123");
    expect(expanded).toMatchObject({ kind: "track", id: "0VjIjW4GlUZAMYd2vXMi3b" });

    // Untrusted external redirect host rejected immediately
    fetchWithProxy.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: "https://evil.example.com/track/123" } }),
    );
    await expect(bridge.expandShortUrl("https://spotify.link/evilHost")).rejects.toMatchObject({
      name: "SongUrlUnavailable",
      failure: { code: "unsupported_url", message: expect.stringContaining("unsupported host") },
    });

    // HTML meta refresh fallback when 200 OK instead of 3xx
    fetchWithProxy.mockResolvedValueOnce(
      new Response(
        `<html><head><meta http-equiv="refresh" content="0;url=https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M" /></head></html>`,
        { status: 200, headers: { "Content-Type": "text/html" } },
      ),
    );
    const fromHtml = await bridge.expandShortUrl("https://spotify.link/htmlFallback");
    expect(fromHtml).toMatchObject({ kind: "playlist", id: "37i9dQZF1DXcBWIGoYBM5M" });
  });
});
