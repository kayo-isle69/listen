import type { ResolveResponse, TrackItem } from "../types";

const INNERTUBE_CLIENT = {
  clientName: "WEB",
  clientVersion: "2.20250101.00.00",
  hl: "en",
  gl: "US",
};

const FETCH_TIMEOUT_MS = 10_000;
const MAX_PLAYLIST_ITEMS = 200;

export function cleanArtistName(raw?: string): string {
  if (!raw) return "Unknown Artist";
  return raw
    .replace(/\u00a0/g, " ")
    .replace(/\s*-\s*Topic$/i, "")
    .replace(/\s+VEVO$/i, "")
    .trim() || "Unknown Artist";
}

export function parseDurationText(text?: string): number | undefined {
  if (!text) return undefined;
  const parts = text.trim().split(":").map((n) => Number.parseInt(n, 10));
  if (parts.some((n) => Number.isNaN(n) || n < 0)) return undefined;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return undefined;
}

export function ytThumbnail(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

async function innertubePost<T>(
  endpoint: "browse" | "search" | "next",
  payload: Record<string, unknown>
): Promise<T> {
  const res = await fetch(
    `https://www.youtube.com/youtubei/v1/${endpoint}?prettyPrint=false`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept-Language": "en-US,en;q=0.9",
      },
      body: JSON.stringify({
        context: { client: INNERTUBE_CLIENT },
        ...payload,
      }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    }
  );
  if (!res.ok) {
    throw new Error(`YouTube ${endpoint} returned HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export async function resolveYouTubeVideo(
  videoId: string
): Promise<ResolveResponse> {
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;

  const [oembedRes, nextRes] = await Promise.allSettled([
    fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`,
      { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }
    ).then(async (r) => {
      if (!r.ok) throw new Error(`oEmbed HTTP ${r.status}`);
      return (await r.json()) as {
        title?: string;
        author_name?: string;
        thumbnail_url?: string;
      };
    }),
    innertubePost<Record<string, unknown>>("next", { videoId }),
  ]);

  let title = "";
  let artist = "Unknown Artist";
  let thumbnailUrl = ytThumbnail(videoId);
  let durationSec: number | undefined;

  if (oembedRes.status === "fulfilled") {
    title = oembedRes.value.title?.trim() || "";
    artist = cleanArtistName(oembedRes.value.author_name);
    if (oembedRes.value.thumbnail_url) {
      thumbnailUrl = oembedRes.value.thumbnail_url;
    }
  }

  if (nextRes.status === "fulfilled") {
    const extracted = extractVideoFromNext(nextRes.value);
    if (!title && extracted.title) title = extracted.title;
    if (artist === "Unknown Artist" && extracted.artist) {
      artist = cleanArtistName(extracted.artist);
    }
    if (extracted.durationSec) durationSec = extracted.durationSec;
  }

  if (!title) {
    throw new Error("Video not found or unavailable (private/deleted).");
  }

  const track: TrackItem = {
    id: `yt:${videoId}`,
    title,
    artist,
    durationSec,
    thumbnailUrl,
    sourcePlatform: "youtube",
    youtubeId: videoId,
    sourceUrl: watchUrl,
  };

  return {
    mode: "single",
    platform: "youtube",
    totalTracks: 1,
    tracks: [track],
  };
}

function extractVideoFromNext(data: Record<string, unknown>): {
  title?: string;
  artist?: string;
  durationSec?: number;
} {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const d = data as any;
    const results: unknown[] =
      d?.contents?.twoColumnWatchNextResults?.results?.results?.contents ?? [];
    let title: string | undefined;
    let artist: string | undefined;

    for (const item of results) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const obj = item as any;
      if (obj?.videoPrimaryInfoRenderer?.title?.runs) {
        title = obj.videoPrimaryInfoRenderer.title.runs
          .map((r: { text?: string }) => r.text ?? "")
          .join("")
          .trim();
      }
      if (obj?.videoSecondaryInfoRenderer?.owner?.videoOwnerRenderer?.title?.runs?.[0]?.text) {
        artist =
          obj.videoSecondaryInfoRenderer.owner.videoOwnerRenderer.title.runs[0].text;
      }
    }
    return { title, artist };
  } catch {
    return {};
  }
}

export async function resolveYouTubePlaylist(
  playlistId: string
): Promise<ResolveResponse> {
  const apiKey = process.env.YOUTUBE_API_KEY?.trim();
  if (apiKey) {
    try {
      return await resolveYouTubePlaylistWithApi(playlistId, apiKey);
    } catch {
      // Fall through to keyless InnerTube browse if quota is exceeded or key is invalid.
    }
  }
  return resolveYouTubePlaylistWithInnerTube(playlistId);
}

async function resolveYouTubePlaylistWithApi(
  playlistId: string,
  apiKey: string
): Promise<ResolveResponse> {
  const metaRes = await fetch(
    `https://www.googleapis.com/youtube/v3/playlists?part=snippet&id=${encodeURIComponent(playlistId)}&key=${encodeURIComponent(apiKey)}`,
    { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }
  );
  if (!metaRes.ok) throw new Error(`YouTube API HTTP ${metaRes.status}`);
  const metaJson = (await metaRes.json()) as {
    items?: Array<{
      snippet?: {
        title?: string;
        channelTitle?: string;
        thumbnails?: { high?: { url?: string }; medium?: { url?: string } };
      };
    }>;
  };
  const snippet = metaJson.items?.[0]?.snippet;

  const tracks: TrackItem[] = [];
  let pageToken = "";
  let truncated = false;

  while (tracks.length < MAX_PLAYLIST_ITEMS) {
    const url = new URL("https://www.googleapis.com/youtube/v3/playlistItems");
    url.searchParams.set("part", "snippet,contentDetails");
    url.searchParams.set("playlistId", playlistId);
    url.searchParams.set("maxResults", "50");
    url.searchParams.set("key", apiKey);
    if (pageToken) url.searchParams.set("pageToken", pageToken);

    const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`YouTube playlistItems HTTP ${res.status}`);
    const data = (await res.json()) as {
      nextPageToken?: string;
      items?: Array<{
        snippet?: {
          title?: string;
          videoOwnerChannelTitle?: string;
          channelTitle?: string;
          thumbnails?: { high?: { url?: string }; medium?: { url?: string } };
        };
        contentDetails?: { videoId?: string };
      }>;
    };

    for (const item of data.items ?? []) {
      const videoId = item.contentDetails?.videoId;
      const title = item.snippet?.title?.trim();
      if (!videoId || !title || title === "Private video" || title === "Deleted video") {
        continue;
      }
      tracks.push({
        id: `yt:${videoId}#${tracks.length}`,
        title,
        artist: cleanArtistName(
          item.snippet?.videoOwnerChannelTitle || item.snippet?.channelTitle
        ),
        thumbnailUrl:
          item.snippet?.thumbnails?.high?.url ||
          item.snippet?.thumbnails?.medium?.url ||
          ytThumbnail(videoId),
        sourcePlatform: "youtube",
        youtubeId: videoId,
        sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
      });
      if (tracks.length >= MAX_PLAYLIST_ITEMS) break;
    }

    if (!data.nextPageToken) break;
    if (tracks.length >= MAX_PLAYLIST_ITEMS) {
      truncated = true;
      break;
    }
    pageToken = data.nextPageToken;
  }

  if (tracks.length === 0) {
    throw new Error("Playlist is empty, private, or could not be found.");
  }

  return {
    mode: "playlist",
    platform: "youtube",
    collectionTitle: snippet?.title || "YouTube Playlist",
    collectionAuthor: snippet?.channelTitle
      ? cleanArtistName(snippet.channelTitle)
      : undefined,
    collectionCoverUrl:
      snippet?.thumbnails?.high?.url ||
      snippet?.thumbnails?.medium?.url ||
      tracks[0]?.thumbnailUrl,
    totalTracks: tracks.length,
    truncated,
    tracks,
  };
}

async function resolveYouTubePlaylistWithInnerTube(
  playlistId: string
): Promise<ResolveResponse> {
  const browseId = playlistId.startsWith("VL") ? playlistId : `VL${playlistId}`;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data = await innertubePost<any>("browse", { browseId });

  const collectionTitle: string =
    data?.metadata?.playlistMetadataRenderer?.title ||
    data?.header?.pageHeaderRenderer?.pageTitle ||
    data?.header?.playlistHeaderRenderer?.title?.simpleText ||
    "YouTube Playlist";

  const collectionAuthorRaw: string | undefined =
    data?.header?.pageHeaderRenderer?.content?.pageHeaderViewModel?.metadata
      ?.contentMetadataViewModel?.metadataRows?.[0]?.metadataParts?.[0]
      ?.avatarStack?.avatarStackViewModel?.text?.content ||
    data?.header?.playlistHeaderRenderer?.ownerText?.runs?.[0]?.text;

  const collectionAuthor = collectionAuthorRaw
    ? cleanArtistName(collectionAuthorRaw.replace(/^by\s+/i, ""))
    : undefined;

  const tracks: TrackItem[] = [];
  let continuation: string | undefined;
  let truncated = false;

  const firstItems = extractPlaylistItemsFromBrowse(data);
  for (const item of firstItems.items) {
    if (tracks.length < MAX_PLAYLIST_ITEMS) {
      tracks.push({ ...item, id: `yt:${item.youtubeId}#${tracks.length}` });
    }
  }
  continuation = firstItems.continuation;

  // Follow at most 2 continuation pages to stay fast under Vercel timeouts.
  let pages = 0;
  while (continuation && tracks.length < MAX_PLAYLIST_ITEMS && pages < 2) {
    pages++;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const nextData = await innertubePost<any>("browse", { continuation });
    const nextBatch = extractPlaylistItemsFromContinuation(nextData);
    for (const item of nextBatch.items) {
      if (tracks.length < MAX_PLAYLIST_ITEMS) {
        tracks.push({ ...item, id: `yt:${item.youtubeId}#${tracks.length}` });
      }
    }
    continuation = nextBatch.continuation;
  }

  if (continuation || tracks.length >= MAX_PLAYLIST_ITEMS) {
    truncated = true;
  }

  if (tracks.length === 0) {
    throw new Error("Playlist is empty, private, or could not be loaded.");
  }

  return {
    mode: "playlist",
    platform: "youtube",
    collectionTitle,
    collectionAuthor,
    collectionCoverUrl: tracks[0]?.thumbnailUrl,
    totalTracks: tracks.length,
    truncated,
    tracks,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function extractPlaylistItemsFromBrowse(data: any): {
  items: TrackItem[];
  continuation?: string;
} {
  const sectionContents: unknown[] =
    data?.contents?.twoColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer
      ?.content?.sectionListRenderer?.contents ?? [];

  const rawItems: unknown[] = [];
  for (const section of sectionContents) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const contents = (section as any)?.itemSectionRenderer?.contents ?? [];
    for (const entry of contents) {
      // Legacy playlistVideoListRenderer wrapper
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const pvl = (entry as any)?.playlistVideoListRenderer?.contents;
      if (Array.isArray(pvl)) {
        rawItems.push(...pvl);
      } else {
        rawItems.push(entry);
      }
    }
  }
  return parseRawPlaylistEntries(rawItems);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function extractPlaylistItemsFromContinuation(data: any): {
  items: TrackItem[];
  continuation?: string;
} {
  const actions: unknown[] = data?.onResponseReceivedActions ?? [];
  const rawItems: unknown[] = [];
  for (const action of actions) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const appended = (action as any)?.appendContinuationItemsAction?.continuationItems;
    if (Array.isArray(appended)) rawItems.push(...appended);
  }
  return parseRawPlaylistEntries(rawItems);
}

function parseRawPlaylistEntries(entries: unknown[]): {
  items: TrackItem[];
  continuation?: string;
} {
  const items: TrackItem[] = [];
  let continuation: string | undefined;

  for (const entry of entries) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const obj = entry as any;

    if (obj?.continuationItemRenderer) {
      const token =
        obj.continuationItemRenderer?.continuationEndpoint?.continuationCommand
          ?.token;
      if (typeof token === "string" && token) continuation = token;
      continue;
    }

    // 2026+ YouTube InnerTube playlist format (lockupViewModel)
    if (obj?.lockupViewModel) {
      const parsed = parseLockupItem(obj.lockupViewModel);
      if (parsed) items.push(parsed);
      continue;
    }

    // Legacy playlistVideoRenderer format
    if (obj?.playlistVideoRenderer) {
      const parsed = parseLegacyPlaylistItem(obj.playlistVideoRenderer);
      if (parsed) items.push(parsed);
    }
  }

  return { items, continuation };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseLockupItem(vm: any): TrackItem | null {
  const videoId: string | undefined = vm?.contentId;
  const title: string | undefined =
    vm?.metadata?.lockupMetadataViewModel?.title?.content?.trim();

  if (!videoId || !title) return null;

  const artistRaw: string | undefined =
    vm?.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel
      ?.metadataRows?.[0]?.metadataParts?.[0]?.text?.content;

  const thumbSources: Array<{ url?: string }> =
    vm?.contentImage?.thumbnailViewModel?.image?.sources ?? [];
  const thumbnailUrl =
    thumbSources[thumbSources.length - 1]?.url || ytThumbnail(videoId);

  let durationSec: number | undefined;
  const overlays: unknown[] = vm?.contentImage?.thumbnailViewModel?.overlays ?? [];
  for (const ov of overlays) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const badges = (ov as any)?.thumbnailBottomOverlayViewModel?.badges ?? [];
    for (const badge of badges) {
      const text = badge?.thumbnailBadgeViewModel?.text;
      const secs = parseDurationText(text);
      if (secs !== undefined) {
        durationSec = secs;
        break;
      }
    }
    if (durationSec !== undefined) break;
  }

  return {
    id: `yt:${videoId}`,
    title,
    artist: cleanArtistName(artistRaw),
    durationSec,
    thumbnailUrl,
    sourcePlatform: "youtube",
    youtubeId: videoId,
    sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseLegacyPlaylistItem(vr: any): TrackItem | null {
  const videoId: string | undefined = vr?.videoId;
  const title: string | undefined =
    vr?.title?.runs?.map((r: { text?: string }) => r.text ?? "").join("").trim() ||
    vr?.title?.simpleText?.trim();

  if (!videoId || !title || title === "[Private video]" || title === "[Deleted video]") {
    return null;
  }

  const artistRaw: string | undefined =
    vr?.shortBylineText?.runs?.[0]?.text || vr?.ownerText?.runs?.[0]?.text;
  const lengthSec = vr?.lengthSeconds ? Number.parseInt(vr.lengthSeconds, 10) : undefined;
  const thumbs: Array<{ url?: string }> = vr?.thumbnail?.thumbnails ?? [];

  return {
    id: `yt:${videoId}`,
    title,
    artist: cleanArtistName(artistRaw),
    durationSec:
      Number.isFinite(lengthSec)
        ? lengthSec
        : parseDurationText(vr?.lengthText?.simpleText),
    thumbnailUrl: thumbs[thumbs.length - 1]?.url || ytThumbnail(videoId),
    sourcePlatform: "youtube",
    youtubeId: videoId,
    sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
  };
}

export interface YouTubeMatchCandidate {
  youtubeId: string;
  title: string;
  channel: string;
  durationSec?: number;
}

const PENALTY_TERMS = [
  "karaoke",
  "instrumental",
  "cover",
  "reaction",
  "slowed",
  "sped up",
  "nightcore",
  "1 hour",
  "10 hours",
  "8d audio",
  "live",
  "remix",
];

export function scoreYouTubeCandidate(
  candidate: YouTubeMatchCandidate,
  targetTitle: string,
  targetArtist: string,
  targetDurationSec?: number
): number {
  let score = 0;
  const normTargetTitle = targetTitle.toLowerCase();
  const normTargetArtist = targetArtist.toLowerCase();
  const normTitle = candidate.title.toLowerCase();
  const normChannel = candidate.channel.toLowerCase();

  if (normTitle.includes(normTargetTitle)) score += 40;
  const firstArtist = normTargetArtist.split(/[,&]/)[0]?.trim();
  if (firstArtist && (normTitle.includes(firstArtist) || normChannel.includes(firstArtist))) {
    score += 25;
  }

  if (normChannel.endsWith("- topic")) score += 30;
  if (normChannel.includes("vevo")) score += 15;
  if (normTitle.includes("official audio")) score += 20;
  else if (normTitle.includes("official music video") || normTitle.includes("official video")) {
    score += 10;
  }

  for (const term of PENALTY_TERMS) {
    if (normTitle.includes(term) && !normTargetTitle.includes(term)) {
      score -= 30;
    }
  }

  if (targetDurationSec && candidate.durationSec) {
    const diff = Math.abs(candidate.durationSec - targetDurationSec);
    if (diff <= 5) score += 25;
    else if (diff <= 15) score += 15;
    else if (diff <= 30) score += 5;
    else if (diff > 60) score -= 35;
  }

  return score;
}

function extractIdentityTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter((w) => w.length >= 2);
}

/**
 * Require genuine title or artist token overlap so official-audio / Topic bonuses
 * can never promote an unrelated song when YouTube returns poor search results.
 */
export function hasIdentityEvidence(
  candidate: YouTubeMatchCandidate,
  targetTitle: string,
  targetArtist: string
): boolean {
  const haystack = `${candidate.title} ${candidate.channel}`.toLowerCase();
  const titleTokens = extractIdentityTokens(targetTitle);
  const artistTokens = extractIdentityTokens(targetArtist);

  const titleMatches = titleTokens.filter((t) => haystack.includes(t)).length;
  const artistMatches = artistTokens.filter((t) => haystack.includes(t)).length;

  const hasTitle =
    titleTokens.length === 0 ||
    titleMatches >= Math.max(1, Math.ceil(titleTokens.length * 0.5));
  const hasArtist = artistTokens.length === 0 || artistMatches >= 1;

  // Accept if both title and artist show evidence, or strong title match (>=2 tokens or full substring).
  if (hasTitle && hasArtist) return true;
  if (
    titleTokens.length >= 2 &&
    haystack.includes(titleTokens.join(" "))
  ) {
    return true;
  }
  return false;
}

export async function searchYouTubeTrack(
  title: string,
  artist: string,
  durationSec?: number
): Promise<YouTubeMatchCandidate | null> {
  const query = `${artist} - ${title} official audio`.trim();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data = await innertubePost<any>("search", { query });

  const sections: unknown[] =
    data?.contents?.twoColumnSearchResultsRenderer?.primaryContents
      ?.sectionListRenderer?.contents ?? [];

  const candidates: YouTubeMatchCandidate[] = [];
  for (const section of sections) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const contents: unknown[] = (section as any)?.itemSectionRenderer?.contents ?? [];
    for (const item of contents) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const vr = (item as any)?.videoRenderer;
      if (!vr?.videoId) continue;
      const candTitle: string =
        vr.title?.runs?.map((r: { text?: string }) => r.text ?? "").join("").trim() ||
        "";
      const channel: string = vr.ownerText?.runs?.[0]?.text || "";
      const dur = parseDurationText(vr.lengthText?.simpleText);
      if (!candTitle) continue;
      candidates.push({
        youtubeId: vr.videoId,
        title: candTitle,
        channel,
        durationSec: dur,
      });
      if (candidates.length >= 8) break;
    }
    if (candidates.length >= 8) break;
  }

  const eligible = candidates.filter((c) =>
    hasIdentityEvidence(c, title, artist)
  );
  if (eligible.length === 0) return null;

  eligible.sort(
    (a, b) =>
      scoreYouTubeCandidate(b, title, artist, durationSec) -
      scoreYouTubeCandidate(a, title, artist, durationSec)
  );
  return eligible[0];
}
