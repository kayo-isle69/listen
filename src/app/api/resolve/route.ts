import { NextResponse } from "next/server";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { resolveSpotify } from "@/lib/resolvers/spotify";
import {
  resolveYouTubePlaylist,
  resolveYouTubeVideo,
  searchYouTubeTrack,
} from "@/lib/resolvers/youtube";
import type { InputMode } from "@/lib/types";
import { parseMusicUrl } from "@/lib/url-parser";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(request: Request) {
  const ip = getClientIp(request.headers);
  const rl = checkRateLimit(`resolve:${ip}`, 30, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: `Too many requests. Try again in ${rl.retryAfterSec}s.` },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
    );
  }

  let body: { url?: unknown; mode?: unknown };
  try {
    body = (await request.json()) as { url?: unknown; mode?: unknown };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const rawUrl = typeof body.url === "string" ? body.url : "";
  const mode: InputMode | undefined =
    body.mode === "single" || body.mode === "playlist" ? body.mode : undefined;

  const parsed = parseMusicUrl(rawUrl, mode);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  try {
    if (parsed.platform === "youtube") {
      const result =
        parsed.kind === "playlist"
          ? await resolveYouTubePlaylist(parsed.id)
          : await resolveYouTubeVideo(parsed.id);
      return NextResponse.json(result);
    }

    const result = await resolveSpotify(parsed.kind, parsed.id);

    // Eagerly match single Spotify tracks so the download button is immediately ready.
    // Playlists match per-track on demand to avoid hitting Vercel timeouts on big lists.
    if (result.mode === "single" && result.tracks[0]) {
      const t = result.tracks[0];
      const matched = await searchYouTubeTrack(t.title, t.artist, t.durationSec);
      if (matched) {
        t.youtubeId = matched.youtubeId;
      }
    }

    return NextResponse.json(result);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to resolve link.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
