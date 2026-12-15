import type { ResolveResponse, TrackItem } from "../types";

const FETCH_TIMEOUT_MS = 10_000;
const MAX_SPOTIFY_ITEMS = 200;
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

interface CachedToken {
  token: string;
  expiresAt: number;
}

let spotifyTokenCache: CachedToken | null = null;

function normalizeText(raw?: string): string {
  return (raw || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

export async function resolveSpotify(
  kind: "track" | "album" | "playlist",
  id: string
): Promise<ResolveResponse> {
  const clientId = process.env.SPOTIFY_CLIENT_ID?.trim();
  const clientSecret = process.env.SPOTIFY_CLIENT_SECRET?.trim();

  if (clientId && clientSecret) {
    try {
      return await resolveSpotifyWithApi(kind, id, clientId, clientSecret);
    } catch {
      // Fall back to public embed scraping if API credentials fail or hit quota.
    }
  }

  return resolveSpotifyFromEmbed(kind, id);
}

async function getSpotifyToken(
  clientId: string,
  clientSecret: string
): Promise<string> {
  if (spotifyTokenCache && Date.now() < spotifyTokenCache.expiresAt - 30_000) {
    return spotifyTokenCache.token;
  }

  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Spotify auth HTTP ${res.status}`);
  const data = (await res.json()) as { access_token: string; expires_in: number };
  spotifyTokenCache = {
    token: data.access_token,
    expiresAt: Date.now() + data.expires_in * 1000,
  };
  return data.access_token;
}

async function resolveSpotifyWithApi(
  kind: "track" | "album" | "playlist",
  id: string,
  clientId: string,
  clientSecret: string
): Promise<ResolveResponse> {
  const token = await getSpotifyToken(clientId, clientSecret);
  const headers = { Authorization: `Bearer ${token}` };

  if (kind === "track") {
    const res = await fetch(`https://api.spotify.com/v1/tracks/${id}`, {
      headers,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Spotify track API HTTP ${res.status}`);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const t = (await res.json()) as any;
    const track: TrackItem = {
      id: `sp:${t.id}`,
      title: normalizeText(t.name),
      artist:
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        t.artists?.map((a: any) => normalizeText(a.name)).join(", ") ||
        "Unknown Artist",
      album: normalizeText(t.album?.name) || undefined,
      durationSec: t.duration_ms ? Math.round(t.duration_ms / 1000) : undefined,
      thumbnailUrl: t.album?.images?.[0]?.url,
      sourcePlatform: "spotify",
      sourceUrl: `https://open.spotify.com/track/${t.id}`,
    };
    return {
      mode: "single",
      platform: "spotify",
      totalTracks: 1,
      tracks: [track],
    };
  }

  if (kind === "album") {
    const res = await fetch(`https://api.spotify.com/v1/albums/${id}`, {
      headers,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Spotify album API HTTP ${res.status}`);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const album = (await res.json()) as any;
    const cover: string | undefined = album.images?.[0]?.url;
    const albumName = normalizeText(album.name);
    const tracks: TrackItem[] = [];
    let pageFailed = false;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pushAlbumTracks = (items: any[]) => {
      for (const t of items) {
        if (!t?.id || !t?.name) continue;
        tracks.push({
          id: `sp:${t.id}#${tracks.length}`,
          title: normalizeText(t.name),
          artist:
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            t.artists?.map((a: any) => normalizeText(a.name)).join(", ") ||
            "Unknown Artist",
          album: albumName || undefined,
          durationSec: t.duration_ms ? Math.round(t.duration_ms / 1000) : undefined,
          thumbnailUrl: cover,
          sourcePlatform: "spotify",
          sourceUrl: `https://open.spotify.com/track/${t.id}`,
        });
        if (tracks.length >= MAX_SPOTIFY_ITEMS) break;
      }
    };

    pushAlbumTracks(album.tracks?.items ?? []);
    let nextUrl: string | null = album.tracks?.next ?? null;

    while (nextUrl && tracks.length < MAX_SPOTIFY_ITEMS) {
      const pageRes = await fetch(nextUrl, {
        headers,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!pageRes.ok) {
        pageFailed = true;
        break;
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const page = (await pageRes.json()) as any;
      pushAlbumTracks(page.items ?? []);
      nextUrl = page.next ?? null;
    }

    if (tracks.length === 0) {
      throw new Error("Spotify album API returned no tracks.");
    }

    return {
      mode: "playlist",
      platform: "spotify",
      collectionTitle: albumName || "Spotify Album",
      collectionAuthor:
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        album.artists?.map((a: any) => normalizeText(a.name)).join(", ") ||
        undefined,
      collectionCoverUrl: cover,
      totalTracks: tracks.length,
      truncated:
        pageFailed ||
        Boolean(nextUrl) ||
        (album.tracks?.total ?? tracks.length) > tracks.length,
      tracks,
    };
  }

  const res = await fetch(`https://api.spotify.com/v1/playlists/${id}`, {
    headers,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Spotify playlist API HTTP ${res.status}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pl = (await res.json()) as any;
  // Support both Spotify Feb 2026 (`items` / `entry.item`) and legacy (`tracks` / `entry.track`) shapes.
  const pageContainer = pl.items ?? pl.tracks;
  if (!pageContainer || !Array.isArray(pageContainer.items)) {
    throw new Error("Spotify playlist API omitted playlist items.");
  }

  const cover: string | undefined = pl.images?.[0]?.url;
  const tracks: TrackItem[] = [];
  let pageFailed = false;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pushItems = (items: any[]) => {
    for (const entry of items) {
      const t = entry?.item ?? entry?.track;
      if (!t?.id || !t?.name) continue;
      tracks.push({
        id: `sp:${t.id}#${tracks.length}`,
        title: normalizeText(t.name),
        artist:
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          t.artists?.map((a: any) => normalizeText(a.name)).join(", ") ||
          "Unknown Artist",
        album: normalizeText(t.album?.name) || undefined,
        durationSec: t.duration_ms ? Math.round(t.duration_ms / 1000) : undefined,
        thumbnailUrl: t.album?.images?.[0]?.url || cover,
        sourcePlatform: "spotify",
        sourceUrl: `https://open.spotify.com/track/${t.id}`,
      });
      if (tracks.length >= MAX_SPOTIFY_ITEMS) break;
    }
  };

  pushItems(pageContainer.items);
  let nextUrl: string | null = pageContainer.next ?? null;

  while (nextUrl && tracks.length < MAX_SPOTIFY_ITEMS) {
    const pageRes = await fetch(nextUrl, {
      headers,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!pageRes.ok) {
      pageFailed = true;
      break;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const page = (await pageRes.json()) as any;
    pushItems(page.items ?? []);
    nextUrl = page.next ?? null;
  }

  if (tracks.length === 0) {
    throw new Error("Spotify playlist API returned no playable tracks.");
  }

  return {
    mode: "playlist",
    platform: "spotify",
    collectionTitle: normalizeText(pl.name) || "Spotify Playlist",
    collectionAuthor: normalizeText(pl.owner?.display_name) || undefined,
    collectionCoverUrl: cover,
    totalTracks: tracks.length,
    truncated:
      pageFailed ||
      Boolean(nextUrl) ||
      (pageContainer.total ?? tracks.length) > tracks.length,
    tracks,
  };
}

async function resolveSpotifyFromEmbed(
  kind: "track" | "album" | "playlist",
  id: string
): Promise<ResolveResponse> {
  const res = await fetch(`https://open.spotify.com/embed/${kind}/${id}`, {
    headers: { "User-Agent": USER_AGENT, "Accept-Language": "en-US,en;q=0.9" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(
      res.status === 404
        ? "Spotify link not found (it may be private or deleted)."
        : `Spotify embed returned HTTP ${res.status}`
    );
  }

  const html = await res.text();
  const match = html.match(
    /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/
  );
  if (!match) {
    throw new Error("Could not parse Spotify metadata from page.");
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const nextData = JSON.parse(match[1]) as any;
  const entity = nextData?.props?.pageProps?.state?.data?.entity;
  if (!entity) {
    throw new Error("Spotify metadata was empty or private.");
  }

  const coverUrl: string | undefined =
    entity?.visualIdentity?.image?.[0]?.url ||
    entity?.coverArt?.sources?.[0]?.url;

  if (kind === "track") {
    const title = normalizeText(entity.name);
    const artist =
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      entity.artists?.map((a: any) => normalizeText(a.name)).filter(Boolean).join(", ") ||
      normalizeText(entity.subtitle) ||
      "Unknown Artist";

    if (!title) throw new Error("Spotify track title was empty.");

    const track: TrackItem = {
      id: `sp:${id}`,
      title,
      artist,
      durationSec: entity.duration ? Math.round(entity.duration / 1000) : undefined,
      thumbnailUrl: coverUrl,
      sourcePlatform: "spotify",
      sourceUrl: `https://open.spotify.com/track/${id}`,
    };

    return {
      mode: "single",
      platform: "spotify",
      totalTracks: 1,
      tracks: [track],
    };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rawList: any[] = Array.isArray(entity.trackList) ? entity.trackList : [];
  const collectionTitle = normalizeText(entity.name) || "Spotify Collection";
  const collectionAuthor = normalizeText(entity.subtitle) || undefined;

  const tracks: TrackItem[] = rawList
    .map((item, idx) => {
      const title = normalizeText(item.title);
      if (!title) return null;
      const trackId =
        typeof item.uri === "string" && item.uri.startsWith("spotify:track:")
          ? item.uri.slice("spotify:track:".length)
          : `${id}-${idx}`;
      return {
        id: `sp:${trackId}#${idx}`,
        title,
        artist: normalizeText(item.subtitle) || collectionAuthor || "Unknown Artist",
        album: kind === "album" ? collectionTitle : undefined,
        durationSec: item.duration ? Math.round(item.duration / 1000) : undefined,
        thumbnailUrl: coverUrl,
        sourcePlatform: "spotify" as const,
        sourceUrl: `https://open.spotify.com/track/${trackId}`,
      };
    })
    .filter((t): t is NonNullable<typeof t> => t !== null);

  if (tracks.length === 0) {
    throw new Error("No playable tracks found in this Spotify link.");
  }

  // Spotify's public embed returns up to 100 tracks without API credentials.
  const truncated = rawList.length >= 100;

  return {
    mode: "playlist",
    platform: "spotify",
    collectionTitle,
    collectionAuthor,
    collectionCoverUrl: coverUrl,
    totalTracks: tracks.length,
    truncated,
    tracks,
  };
}
