import type { InputMode, ParsedUrl } from "./types";

const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YT_LIST_RE = /^[A-Za-z0-9_-]{10,64}$/;
const SPOTIFY_ID_RE = /^[A-Za-z0-9]{22}$/;

const YT_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtu.be",
]);

const SPOTIFY_HOSTS = new Set(["open.spotify.com", "play.spotify.com"]);

/**
 * Parse and validate a YouTube / YouTube Music / Spotify link.
 * When `preferredMode` is provided and a YouTube URL contains both `v=` and `list=`,
 * the user's explicit Single vs Playlist choice breaks the tie.
 */
export function parseMusicUrl(
  rawInput: string,
  preferredMode?: InputMode
): ParsedUrl {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: "Paste a YouTube or Spotify link to get started." };
  }

  let url: URL;
  try {
    const withProtocol = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;
    url = new URL(withProtocol);
  } catch {
    return { ok: false, error: "That doesn't look like a valid URL." };
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false, error: "Only HTTP(S) links are supported." };
  }

  const host = url.hostname.toLowerCase();

  if (YT_HOSTS.has(host)) {
    return parseYouTubeUrl(url, host, preferredMode);
  }

  if (SPOTIFY_HOSTS.has(host)) {
    return parseSpotifyUrl(url);
  }

  return {
    ok: false,
    error: "Unsupported host. Paste a YouTube, YouTube Music, or Spotify link.",
  };
}

function parseYouTubeUrl(
  url: URL,
  host: string,
  preferredMode?: InputMode
): ParsedUrl {
  const segments = url.pathname.split("/").filter(Boolean);
  const rawList = url.searchParams.get("list")?.trim() || undefined;
  const playlistId = rawList && YT_LIST_RE.test(rawList) ? rawList : undefined;

  let videoId: string | undefined;

  if (host === "youtu.be" || host === "www.youtu.be") {
    const candidate = segments[0];
    if (candidate && YT_ID_RE.test(candidate)) videoId = candidate;
  } else if (segments[0] === "watch") {
    const v = url.searchParams.get("v")?.trim();
    if (v && YT_ID_RE.test(v)) videoId = v;
  } else if (
    (segments[0] === "shorts" || segments[0] === "embed" || segments[0] === "live") &&
    segments[1] &&
    YT_ID_RE.test(segments[1])
  ) {
    videoId = segments[1];
  } else if (segments[0] === "playlist" && playlistId) {
    return {
      ok: true,
      platform: "youtube",
      kind: "playlist",
      id: playlistId,
      playlistId,
      canonicalUrl: `https://www.youtube.com/playlist?list=${playlistId}`,
    };
  }

  if (videoId && playlistId) {
    // Respect explicit mode when a watch URL includes a playlist query param.
    const wantPlaylist = preferredMode === "playlist";
    if (wantPlaylist) {
      return {
        ok: true,
        platform: "youtube",
        kind: "playlist",
        id: playlistId,
        videoId,
        playlistId,
        canonicalUrl: `https://www.youtube.com/playlist?list=${playlistId}`,
      };
    }
    return {
      ok: true,
      platform: "youtube",
      kind: "video",
      id: videoId,
      videoId,
      playlistId,
      canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
    };
  }

  if (videoId) {
    return {
      ok: true,
      platform: "youtube",
      kind: "video",
      id: videoId,
      videoId,
      canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
    };
  }

  if (playlistId) {
    return {
      ok: true,
      platform: "youtube",
      kind: "playlist",
      id: playlistId,
      playlistId,
      canonicalUrl: `https://www.youtube.com/playlist?list=${playlistId}`,
    };
  }

  return {
    ok: false,
    error: "Couldn't find a YouTube video or playlist ID in that link.",
  };
}

function parseSpotifyUrl(url: URL): ParsedUrl {
  let segments = url.pathname.split("/").filter(Boolean);
  // Strip locale prefix like /intl-fr/track/... or /embed/track/...
  if (segments[0]?.startsWith("intl-") || segments[0] === "embed") {
    segments = segments.slice(1);
  }

  const [kind, id] = segments;
  if (
    (kind === "track" || kind === "album" || kind === "playlist") &&
    id &&
    SPOTIFY_ID_RE.test(id)
  ) {
    return {
      ok: true,
      platform: "spotify",
      kind,
      id,
      canonicalUrl: `https://open.spotify.com/${kind}/${id}`,
    };
  }

  return {
    ok: false,
    error: "Paste a Spotify track, album, or playlist link.",
  };
}

export function inferModeFromParsed(parsed: ParsedUrl): InputMode | null {
  if (!parsed.ok) return null;
  if (parsed.platform === "youtube") {
    return parsed.kind === "playlist" ? "playlist" : "single";
  }
  return parsed.kind === "track" ? "single" : "playlist";
}

export function sanitizeFilename(name: string, maxLength = 120): string {
  const cleaned = name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "");
  return (cleaned || "track").slice(0, maxLength).trim();
}
