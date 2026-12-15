import { NextResponse } from "next/server";
import { yieldAudioCandidates } from "@/lib/audio/providers";
import { buildContentDisposition, safeFetchExternal } from "@/lib/net-safety";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import type { AudioQuality } from "@/lib/types";
import { sanitizeFilename } from "@/lib/url-parser";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const STREAM_CONNECT_TIMEOUT_MS = 15_000;

export async function GET(request: Request) {
  const ip = getClientIp(request.headers);
  const rl = checkRateLimit(`audio:${ip}`, 90, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: `Rate limit reached. Retry in ${rl.retryAfterSec}s.` },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
    );
  }

  const { searchParams } = new URL(request.url);
  const videoId = searchParams.get("videoId")?.trim() || "";
  if (!VIDEO_ID_RE.test(videoId)) {
    return NextResponse.json(
      { error: "Invalid or missing YouTube videoId." },
      { status: 400 }
    );
  }

  const rawQuality = searchParams.get("quality");
  const quality: AudioQuality =
    rawQuality === "128" || rawQuality === "256" || rawQuality === "320"
      ? rawQuality
      : "320";

  const requestedBase = sanitizeFilename(
    searchParams.get("filename") || videoId
  );

  const errors: string[] = [];
  let lastStatus = 502;
  let lastProvider = "providers";

  try {
    for await (const candidate of yieldAudioCandidates(
      videoId,
      quality,
      errors
    )) {
      lastProvider = candidate.provider;
      let upstream: Response;
      try {
        upstream = await safeFetchExternal(candidate.url, {
          headers: {
            ...(candidate.headers ?? {}),
            Accept: "*/*",
          },
          connectTimeoutMs: STREAM_CONNECT_TIMEOUT_MS,
          signal: request.signal,
        });
      } catch (err) {
        if (request.signal.aborted) {
          return new Response(null, { status: 499 });
        }
        errors.push(
          `${candidate.provider}: ${err instanceof Error ? err.message : "stream failed"}`
        );
        continue;
      }

      if (!upstream.ok || !upstream.body) {
        lastStatus = upstream.status;
        errors.push(`${candidate.provider}: HTTP ${upstream.status}`);
        await upstream.body?.cancel().catch(() => {});
        continue;
      }

      const finalFilename = `${requestedBase}.${candidate.format}`;
      const headers = new Headers({
        "Content-Type":
          upstream.headers.get("content-type") || candidate.mimeType,
        "Content-Disposition": buildContentDisposition(finalFilename),
        "X-Audio-Provider": candidate.provider,
        "X-Audio-Format": candidate.format,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      });

      const contentLength = upstream.headers.get("content-length");
      if (contentLength && /^\d+$/.test(contentLength)) {
        headers.set("Content-Length", contentLength);
        headers.set("X-Audio-Size", contentLength);
      } else if (candidate.sizeBytes) {
        headers.set("X-Audio-Size", String(candidate.sizeBytes));
      }

      return new Response(upstream.body, { status: 200, headers });
    }

    const detail = errors.slice(0, 4).join("; ");
    return NextResponse.json(
      {
        error: detail
          ? `All audio providers failed (${detail}). Set RAPIDAPI_KEY, YOUTUBE_COOKIES, or COBALT_INSTANCES in Vercel Environment Variables.`
          : `Upstream audio fetch failed (HTTP ${lastStatus}) via ${lastProvider}.`,
      },
      { status: 502 }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Audio extraction failed.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
