/** Music source platforms. Track and collection IDs are opaque strings. */
export type Platform =
  | "youtube"
  | "soundcloud"
  | "stream"
  | "local"
  | "jellyfin"
  | "subsonic";

export interface BinaryStatus {
  available: boolean;
  path?: string;
  version?: string;
  hint?: string;
}

export interface PlaybackHttpHeaders {
  userAgent: string;
  accept: string;
}

export interface Song {
  id: string;
  name: string;
  artist: string;
  album: string;
  duration: number; // seconds (0 for live streams / unknown)
  coverUrl: string;
  platform: Platform;
}

export interface SongWithUrl extends Song {
  url: string;
}

export interface SongUrlResult {
  url: string;
  httpHeaders?: PlaybackHttpHeaders;
  /** Quality used to build this URL, including the provider's resolved default. */
  quality?: string;
}

/** Why a track could not be turned into a playable URL. */
export type PlayFailureCode =
  | "ytdlp_missing"
  | "ffmpeg_missing"
  | "proxy_error"
  | "network_blocked"
  | "unsupported_url"
  | "drm_protected"
  | "source_disabled"
  | "not_found"
  | "unknown";

export interface PlayFailure {
  platform: string;
  songId: string;
  code: PlayFailureCode;
  /** One short English line safe to render directly to users. */
  message: string;
  /** Selected non-secret diagnostic fields for structured logs only. */
  upstream?: Record<string, unknown>;
}

/** Thrown when a provider knows why no playable URL could be resolved. */
export class SongUrlUnavailable extends Error {
  readonly failure: PlayFailure;
  constructor(failure: PlayFailure) {
    super(failure.message);
    this.name = "SongUrlUnavailable";
    this.failure = failure;
  }
}

export function toPlayFailure(platform: string, songId: string, error: unknown): PlayFailure {
  if (error instanceof SongUrlUnavailable) return error.failure;
  if (
    error instanceof Error &&
    (error as { code?: unknown }).code === "proxy_error"
  ) {
    return {
      platform,
      songId,
      code: "proxy_error",
      message: error.message,
    };
  }
  return {
    platform,
    songId,
    code: "unknown",
    message: "Failed to resolve playable audio URL.",
  };
}

export interface Playlist {
  id: string;
  name: string;
  coverUrl: string;
  songCount: number;
  platform: Platform;
}

export interface PlaylistDetail {
  id: string;
  name: string;
  description: string;
  coverUrl: string;
  songCount: number;
}

export interface Album {
  id: string;
  name: string;
  artist: string;
  coverUrl: string;
  songCount: number;
  platform: Platform;
}

/** An artist entity exposed by library sources with an artist catalog (e.g. Subsonic). */
export interface Artist {
  id: string;
  name: string;
  avatarUrl: string;
  platform: Platform;
  aliases?: string[];
  songCount?: number;
  albumCount?: number;
}

export interface ArtistDetail extends Artist {
  description?: string;
}

/** One page of an artist's full catalog. */
export interface ArtistSongPage {
  songs: Song[];
  total: number;
  hasMore: boolean;
}

export interface LyricLine {
  time: number; // seconds
  text: string;
  translation?: string;
  synced?: boolean;
}

export interface SearchResult {
  songs: Song[];
  playlists: Playlist[];
  albums: Album[];
  artists?: Artist[];
}

export interface SearchOptions {
  /** Distinguish an unavailable source from an empty result in aggregate search. */
  reportFailures?: boolean;
}

export interface QrCodeResult {
  qrUrl: string;
  qrImg?: string;
  key: string;
}

export interface AuthStatus {
  loggedIn: boolean;
  nickname?: string;
  avatarUrl?: string;
  statusMessage?: string;
}

export interface SongUrlRequestOptions {
  /** CDN hosts that already failed around this playback position (where supported). */
  avoidHosts?: ReadonlySet<string>;
  /** Resolve after an interruption without reusing a cached playback URL. */
  refresh?: boolean;
}

export interface RelatedSongsOptions {
  /** Maximum number of filtered related candidates to return. */
  limit?: number;
  /** Track IDs (raw or `<platform>:<id>`) to exclude from results. */
  excludeIds?: ReadonlySet<string>;
}

export interface MusicProvider {
  readonly platform: Platform;

  search(query: string, limit?: number, offset?: number, options?: SearchOptions): Promise<SearchResult>;
  getSongUrl(songId: string, quality?: string, options?: SongUrlRequestOptions): Promise<SongUrlResult | null>;
  setQuality(quality: string): void;
  getQuality(): string;
  getSongDetail(songId: string): Promise<Song | null>;
  getPlaylistSongs(playlistId: string): Promise<Song[]>;
  getRecommendPlaylists(): Promise<Playlist[]>;
  getAlbumSongs(albumId: string): Promise<Song[]>;
  getLyrics(songId: string): Promise<LyricLine[]>;
  getQrCode(): Promise<QrCodeResult>;
  checkQrCodeStatus(
    key: string
  ): Promise<"waiting" | "scanned" | "confirmed" | "expired">;
  setCookie(cookie: string): void;
  getCookie(): string;
  getAuthStatus(): Promise<AuthStatus>;
  getFallbackQualities?(): string[];
  getUserPlaylists?(): Promise<Playlist[]>;
  getPlaylistDetail?(playlistId: string): Promise<PlaylistDetail | null>;
  getArtistDetail?(artistId: string): Promise<ArtistDetail | null>;
  getArtistSongs?(artistId: string, limit?: number): Promise<Song[]>;
  getArtistAllSongs?(
    artistId: string,
    offset?: number,
    limit?: number
  ): Promise<ArtistSongPage>;
  getArtistAlbums?(artistId: string, limit?: number): Promise<Album[]>;
  getRelatedSongs?(seed: Song, options?: RelatedSongsOptions): Promise<Song[]>;
}
