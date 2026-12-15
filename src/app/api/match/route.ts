import { NextResponse } from "next/server";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { searchYouTubeTrack } from "@/lib/resolvers/youtube";

export const dynamic = "force-dynamic";
export const maxDuration = 20;

export async function POST(request: Request) {
  const ip = getClientIp(request.headers);
  const rl = checkRateLimit(`match:${ip}`, 60, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: `Too many match requests. Try again in ${rl.retryAfterSec}s.` },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
    );
  }

  let body: { title?: unknown; artist?: unknown; durationSec?: unknown };
  try {
    body = (await request.json()) as {
      title?: unknown;
      artist?: unknown;
      durationSec?: unknown;
    };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const title = typeof body.title === "string" ? body.title.trim() : "";
  const artist = typeof body.artist === "string" ? body.artist.trim() : "";
  const durationSec =
    typeof body.durationSec === "number" && Number.isFinite(body.durationSec)
      ? body.durationSec
      : undefined;

  if (!title || title.length > 200 || artist.length > 200) {
    return NextResponse.json(
      { error: "Provide a valid track title (max 200 chars)." },
      { status: 400 }
    );
  }

  try {
    const match = await searchYouTubeTrack(title, artist, durationSec);
    if (!match) {
      return NextResponse.json(
        { error: "No matching YouTube track found." },
        { status: 404 }
      );
    }
    return NextResponse.json(match);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to search YouTube.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
