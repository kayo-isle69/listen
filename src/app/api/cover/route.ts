import { NextResponse } from "next/server";
import { isAllowedCoverUrl, safeFetchExternal } from "@/lib/net-safety";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const maxDuration = 15;

const MAX_COVER_BYTES = 2 * 1024 * 1024; // 2 MB cap

async function readBoundedBody(
  body: ReadableStream<Uint8Array>,
  maxBytes: number
): Promise<Uint8Array | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (total === 0) return null;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function GET(request: Request) {
  const ip = getClientIp(request.headers);
  const rl = checkRateLimit(`cover:${ip}`, 120, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many cover requests." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
    );
  }

  const rawUrl = new URL(request.url).searchParams.get("url") || "";
  const allowed = isAllowedCoverUrl(rawUrl);
  if (!allowed) {
    return NextResponse.json(
      { error: "Cover URL host is not allowed." },
      { status: 400 }
    );
  }

  try {
    const upstream = await safeFetchExternal(allowed.toString(), {
      connectTimeoutMs: 8_000,
    });
    if (!upstream.ok || !upstream.body) {
      await upstream.body?.cancel().catch(() => {});
      return NextResponse.json(
        { error: `Cover upstream HTTP ${upstream.status}` },
        { status: 502 }
      );
    }

    const contentType = upstream.headers.get("content-type") || "";
    if (!contentType.toLowerCase().startsWith("image/")) {
      await upstream.body.cancel().catch(() => {});
      return NextResponse.json(
        { error: "Upstream response is not an image." },
        { status: 415 }
      );
    }

    const declaredLen = Number(upstream.headers.get("content-length") || "0");
    if (declaredLen > MAX_COVER_BYTES) {
      await upstream.body.cancel().catch(() => {});
      return NextResponse.json(
        { error: "Cover image exceeds 2 MB limit." },
        { status: 413 }
      );
    }

    const bytes = await readBoundedBody(upstream.body, MAX_COVER_BYTES);
    if (!bytes) {
      return NextResponse.json(
        { error: "Cover image size out of bounds." },
        { status: 413 }
      );
    }

    return new Response(bytes as BodyInit, {
      status: 200,
      headers: {
        "Content-Type": contentType.split(";")[0].trim(),
        "Cache-Control": "public, max-age=86400, immutable",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json(
      { error: "Failed to fetch cover image." },
      { status: 502 }
    );
  }
}
