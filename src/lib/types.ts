export type InputMode = "single" | "playlist";

export type SourcePlatform = "youtube" | "spotify";

export type AudioQuality = "128" | "256" | "320";

export type AudioProvider =
  | "cobalt"
  | "rapidapi"
  | "piped"
  | "invidious"
  | "innertube";

export type ParsedUrl =
  | {
      ok: true;
      platform: "youtube";
      kind: "video" | "playlist";
      id: string;
      videoId?: string;
      playlistId?: string;
      canonicalUrl: string;
    }
  | {
      ok: true;
      platform: "spotify";
      kind: "track" | "album" | "playlist";
      id: string;
      canonicalUrl: string;
    }
  | {
      ok: false;
      error: string;
    };

export interface TrackItem {
  id: string;
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
  thumbnailUrl?: string;
  sourcePlatform: SourcePlatform;
  /** Resolved YouTube video ID ready for audio download (always present for YouTube tracks; resolved on demand or upfront for Spotify). */
  youtubeId?: string;
  sourceUrl: string;
}

export interface ResolveResponse {
  mode: InputMode;
  platform: SourcePlatform;
  collectionTitle?: string;
  collectionAuthor?: string;
  collectionCoverUrl?: string;
  totalTracks: number;
  truncated?: boolean;
  tracks: TrackItem[];
}

export const MAX_ZIP_BATCH = 50;
export const MAX_CONCURRENT_DOWNLOADS = 2;
