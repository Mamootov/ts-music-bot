import { describe, it, expect } from "vitest";
import {
  parseSongRef,
  parseSelectionIndex,
  parsePlaylistRef,
  parseSpotifyRef,
  isSpotifyCollectionRef,
  stripUrlBBCode,
} from "./song-ref.js";

describe("stripUrlBBCode", () => {
  it("strips TeamSpeak [URL]...[/URL] and [URL=...]...[/URL] tags", () => {
    expect(stripUrlBBCode("[URL]https://youtu.be/dQw4w9WgXcQ[/URL]").trim()).toBe("https://youtu.be/dQw4w9WgXcQ");
    expect(stripUrlBBCode("[url=https://youtu.be/dQw4w9WgXcQ]link[/url]").trim()).toBe("link");
  });
});

describe("parseSongRef", () => {
  it("parses YouTube watch, short, music, shorts, and embed URLs including TeamSpeak [URL] BBCode", () => {
    expect(parseSongRef("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toEqual({
      id: "dQw4w9WgXcQ",
      platform: "youtube",
    });
    expect(parseSongRef("[URL]https://youtu.be/dQw4w9WgXcQ?si=abc[/URL]")).toEqual({
      id: "dQw4w9WgXcQ",
      platform: "youtube",
    });
    expect(parseSongRef("https://music.youtube.com/watch?v=abc_DEF-123&list=RD123")).toEqual({
      id: "abc_DEF-123",
      platform: "youtube",
    });
    expect(parseSongRef("https://www.youtube.com/shorts/shortVid123")).toEqual({
      id: "shortVid123",
      platform: "youtube",
    });
    expect(parseSongRef("https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=42")).toEqual({
      id: "dQw4w9WgXcQ",
      platform: "youtube",
    });
  });

  it("parses explicit id:<id> and id <id> tokens with null platform", () => {
    expect(parseSongRef("id:dQw4w9WgXcQ")).toEqual({ id: "dQw4w9WgXcQ", platform: null });
    expect(parseSongRef("id dQw4w9WgXcQ")).toEqual({ id: "dQw4w9WgXcQ", platform: null });
    expect(parseSongRef("ID: 12345.")).toEqual({ id: "12345", platform: null });
    expect(parseSongRef("id 987654321")).toEqual({ id: "987654321", platform: null });
  });

  it("parses SoundCloud track URLs including mobile and short on.soundcloud.com links (T054)", () => {
    expect(parseSongRef("https://soundcloud.com/artist-name/track-title")).toEqual({
      id: "https://soundcloud.com/artist-name/track-title",
      platform: "soundcloud",
    });
    expect(parseSongRef("[URL]https://m.soundcloud.com/artist-name/track-title?si=abc[/URL]")).toEqual({
      id: "https://m.soundcloud.com/artist-name/track-title?si=abc",
      platform: "soundcloud",
    });
    expect(parseSongRef("https://on.soundcloud.com/xyz123")).toEqual({
      id: "https://on.soundcloud.com/xyz123",
      platform: "soundcloud",
    });
  });

  it("routes general http(s):// stream/radio/generic site URLs to platform stream and ignores non-HTTP schemes (T054)", () => {
    expect(parseSongRef("https://ice1.somafm.com/groovesalad-128-mp3")).toEqual({
      id: "https://ice1.somafm.com/groovesalad-128-mp3",
      platform: "stream",
    });
    expect(parseSongRef("[URL]https://artist.bandcamp.com/track/demo[/URL]")).toEqual({
      id: "https://artist.bandcamp.com/track/demo",
      platform: "stream",
    });
    expect(parseSongRef("http://cdn.example.com/stream.m3u8")).toEqual({
      id: "http://cdn.example.com/stream.m3u8",
      platform: "stream",
    });
    expect(parseSongRef("file:///etc/passwd")).toBeNull();
    expect(parseSongRef("ftp://files.example.com/song.mp3")).toBeNull();
    expect(parseSongRef("javascript:alert(1)")).toBeNull();
  });

  it("does not misclassify plain song titles or bare removed IDs", () => {
    expect(parseSongRef("ID Bruno")).toBeNull();
    expect(parseSongRef("Pink Floyd Time")).toBeNull();
    expect(parseSongRef("همایون شجریان")).toBeNull();
    expect(parseSongRef("BV1xx411c7mD")).toBeNull();
    // Removed China platform URLs never map to removed platform names
    expect(parseSongRef("https://music.163.com/#/song?id=186016")?.platform).toBe("stream");
    expect(parseSongRef("https://y.qq.com/n/ryqq/songDetail/001abc")?.platform).toBe("stream");
    expect(parseSongRef("https://www.bilibili.com/video/BV1xx411c7mD")?.platform).toBe("stream");
  });
});

describe("parseSelectionIndex", () => {
  it("parses positive #N selection tokens and rejects invalid ones", () => {
    expect(parseSelectionIndex("#1")).toBe(1);
    expect(parseSelectionIndex("# 3")).toBe(3);
    expect(parseSelectionIndex("#0")).toBeNull();
    expect(parseSelectionIndex("#-1")).toBeNull();
    expect(parseSelectionIndex("1")).toBeNull();
    expect(parseSelectionIndex("#abc")).toBeNull();
  });
});

describe("parsePlaylistRef", () => {
  it("parses YouTube and SoundCloud set playlist URLs (with or without [URL] BBCode)", () => {
    expect(parsePlaylistRef("https://www.youtube.com/playlist?list=PL12345_abc")).toEqual({
      id: "PL12345_abc",
      platform: "youtube",
    });
    expect(parsePlaylistRef("[URL]https://music.youtube.com/playlist?list=OLAK5uy_xyz[/URL]")).toEqual({
      id: "OLAK5uy_xyz",
      platform: "youtube",
    });
    expect(parsePlaylistRef("https://youtu.be/dQw4w9WgXcQ?list=PL999")).toEqual({
      id: "PL999",
      platform: "youtube",
    });
    expect(parsePlaylistRef("https://soundcloud.com/dj/sets/chill-mix")).toEqual({
      id: "https://soundcloud.com/dj/sets/chill-mix",
      platform: "soundcloud",
    });
    expect(parsePlaylistRef("[URL]https://m.soundcloud.com/dj/sets/night-drive[/URL]")).toEqual({
      id: "https://m.soundcloud.com/dj/sets/night-drive",
      platform: "soundcloud",
    });
  });

  it("does not match removed NetEase or QQ playlist URLs or plain text", () => {
    expect(parsePlaylistRef("https://music.163.com/playlist?id=2829883282")).toBeNull();
    expect(parsePlaylistRef("https://y.qq.com/n/ryqq/playlist/8052190267")).toBeNull();
    expect(parsePlaylistRef("chill mix")).toBeNull();
  });
});

describe("parseSpotifyRef & Spotify routing guard", () => {
  it("parses track, playlist, album, localized /intl-*/, embed, legacy /user/.../playlist, short spotify.link, and BBCode URLs", () => {
    expect(parseSpotifyRef("https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b")).toMatchObject({
      kind: "track",
      id: "0VjIjW4GlUZAMYd2vXMi3b",
    });
    expect(parseSpotifyRef("[URL]https://open.spotify.com/intl-en/track/0VjIjW4GlUZAMYd2vXMi3b?si=abc[/URL]")).toMatchObject({
      kind: "track",
      id: "0VjIjW4GlUZAMYd2vXMi3b",
    });
    expect(parseSpotifyRef("https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M")).toMatchObject({
      kind: "playlist",
      id: "37i9dQZF1DXcBWIGoYBM5M",
    });
    expect(parseSpotifyRef("https://open.spotify.com/intl-fa/playlist/37i9dQZF1DXcBWIGoYBM5M")).toMatchObject({
      kind: "playlist",
      id: "37i9dQZF1DXcBWIGoYBM5M",
    });
    expect(parseSpotifyRef("https://open.spotify.com/user/spotify/playlist/37i9dQZF1DXcBWIGoYBM5M")).toMatchObject({
      kind: "playlist",
      id: "37i9dQZF1DXcBWIGoYBM5M",
    });
    expect(parseSpotifyRef("https://open.spotify.com/embed/album/4yP0hdKOZPNshxUOjY0cZj")).toMatchObject({
      kind: "album",
      id: "4yP0hdKOZPNshxUOjY0cZj",
    });
    expect(parseSpotifyRef("https://play.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b")).toMatchObject({
      kind: "track",
      id: "0VjIjW4GlUZAMYd2vXMi3b",
    });
    expect(parseSpotifyRef("[URL]https://spotify.link/abcDEF123[/URL]")).toMatchObject({
      kind: "short",
      id: "https://spotify.link/abcDEF123",
      url: "https://spotify.link/abcDEF123",
    });

    expect(isSpotifyCollectionRef(parseSpotifyRef("https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M"))).toBe(true);
    expect(isSpotifyCollectionRef(parseSpotifyRef("https://open.spotify.com/album/4yP0hdKOZPNshxUOjY0cZj"))).toBe(true);
    expect(isSpotifyCollectionRef(parseSpotifyRef("https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b"))).toBe(false);
    expect(isSpotifyCollectionRef(parseSpotifyRef("https://spotify.link/abcDEF123"))).toBe(false);
  });

  it("prevents Spotify URLs from falling through to StreamProvider in parseSongRef", () => {
    expect(parseSongRef("https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b")).toBeNull();
    expect(parseSongRef("https://open.spotify.com/intl-en/playlist/37i9dQZF1DXcBWIGoYBM5M")).toBeNull();
    expect(parseSongRef("https://open.spotify.com/album/4yP0hdKOZPNshxUOjY0cZj")).toBeNull();
    expect(parseSongRef("[URL]https://spotify.link/abcDEF123[/URL]")).toBeNull();
  });
});
