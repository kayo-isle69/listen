import { assertSafeExternalUrl, safeFetchExternal } from "../net-safety";
import type { AudioProvider, AudioQuality } from "../types";

export interface ResolvedAudioStream {
  url: string;
  provider: AudioProvider;
  format: "mp3" | "m4a" | "webm";
  mimeType: string;
  sizeBytes?: number;
  headers?: Record<string, string>;
}

const PROVIDER_TIMEOUT_MS = 8_000;

const DEFAULT_PIPED_INSTANCES = [
  "https://api.piped.private.coffee",
  "https://pipedapi.kavin.rocks",
];

const DEFAULT_INVIDIOUS_INSTANCES = [
  "https://inv.nadeko.net",
  "https://yewtu.be",
];

export function parseInstanceList(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter((s) => {
      try {
        assertSafeExternalUrl(s);
        return true;
      } catch {
        return false;
      }
    });
}

function qualityTargetBps(quality: AudioQuality): number {
  if (quality === "128") return 128_000;
  if (quality === "256") return 256_000;
  return 320_000;
}

function formatFromMime(mime?: string): {
  format: "mp3" | "m4a" | "webm";
  mimeType: string;
} {
  const m = (mime || "").toLowerCase();
  if (m.includes("mpeg") || m.includes("mp3")) {
    return { format: "mp3", mimeType: "audio/mpeg" };
  }
  if (m.includes("mp4") || m.includes("m4a") || m.includes("aac")) {
    return { format: "m4a", mimeType: "audio/mp4" };
  }
  return { format: "webm", mimeType: "audio/webm" };
}

function rankAudioCandidates<
  T extends { url?: string; mimeType?: string; bitrate?: number }
>(candidates: T[], quality: AudioQuality): T[] {
  const seen = new Set<string>();
  const valid = candidates.filter((c) => {
    if (!c.url || seen.has(c.url)) return false;
    try {
      assertSafeExternalUrl(c.url);
      seen.add(c.url);
      return true;
    } catch {
      return false;
    }
  });

  const target = qualityTargetBps(quality);
  const rank = (c: T) => {
    const isMp4 = (c.mimeType || "").toLowerCase().includes("mp4");
    const br = c.bitrate ?? 0;
    const mp4Bonus = isMp4 && br >= 90_000 ? 1_000_000 : isMp4 ? 200_000 : 0;
    const bitrateScore = br <= target ? br : target - (br - target) * 0.25;
    return mp4Bonus + bitrateScore;
  };

  return valid.sort((a, b) => rank(b) - rank(a));
}

async function* yieldCobalt(
  videoId: string,
  quality: AudioQuality,
  errors: string[]
): AsyncGenerator<ResolvedAudioStream> {
  const instances = parseInstanceList(process.env.COBALT_INSTANCES);
  if (instances.length === 0) return;

  const apiKey = process.env.COBALT_API_KEY?.trim();
  const ytUrl = `https://www.youtube.com/watch?v=${videoId}`;

  for (const instance of instances) {
    try {
      const headers: Record<string, string> = {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": "listen-app/1.0",
      };
      if (apiKey) headers.Authorization = `Api-Key ${apiKey}`;

      // Disallow redirects on Cobalt API calls so Authorization headers never leak cross-origin.
      const res = await safeFetchExternal(`${instance}/`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          url: ytUrl,
          downloadMode: "audio",
          audioFormat: "mp3",
          audioBitrate: quality,
        }),
        maxRedirects: 0,
        connectTimeoutMs: PROVIDER_TIMEOUT_MS,
      });

      if (!res.ok) {
        errors.push(`cobalt(${instance}): HTTP ${res.status}`);
        continue;
      }

      const data = (await res.json()) as {
        status?: string;
        url?: string;
        error?: { code?: string };
      };

      if (
        (data.status === "tunnel" || data.status === "redirect") &&
        data.url
      ) {
        assertSafeExternalUrl(data.url);
        yield {
          url: data.url,
          provider: "cobalt",
          format: "mp3",
          mimeType: "audio/mpeg",
        };
      } else {
        errors.push(
          `cobalt(${instance}): ${data.error?.code || data.status || "unexpected"}`
        );
      }
    } catch (err) {
      errors.push(
        `cobalt(${instance}): ${err instanceof Error ? err.message : "failed"}`
      );
    }
  }
}

const INNERTUBE_CLIENTS = [
  {
    name: "ANDROID_VR",
    version: "1.60.19",
    ua: "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
    extra: { androidSdkVersion: 32, osName: "Android", osVersion: "12" },
  },
  {
    name: "IOS",
    version: "20.10.4",
    ua: "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
    extra: {
      deviceMake: "Apple",
      deviceModel: "iPhone16,2",
      osName: "iPhone",
      osVersion: "18.3.2.22D82",
    },
  },
] as const;

async function* yieldInnerTube(
  videoId: string,
  quality: AudioQuality,
  errors: string[]
): AsyncGenerator<ResolvedAudioStream> {
  for (const client of INNERTUBE_CLIENTS) {
    try {
      const res = await fetch(
        "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": client.ua,
          },
          body: JSON.stringify({
            context: {
              client: {
                clientName: client.name,
                clientVersion: client.version,
                hl: "en",
                gl: "US",
                ...client.extra,
              },
            },
            videoId,
            contentCheckOk: true,
            racyCheckOk: true,
          }),
          signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
        }
      );

      if (!res.ok) {
        errors.push(`innertube(${client.name}): HTTP ${res.status}`);
        continue;
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const data = (await res.json()) as any;
      if (data?.playabilityStatus?.status !== "OK") {
        errors.push(
          `innertube(${client.name}): ${data?.playabilityStatus?.status || "unplayable"}`
        );
        continue;
      }

      const formats: Array<{
        url?: string;
        mimeType?: string;
        bitrate?: number;
        contentLength?: string;
      }> = (data?.streamingData?.adaptiveFormats ?? []).filter(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (f: any) => typeof f?.mimeType === "string" && f.mimeType.startsWith("audio/") && f.url
      );

      const ranked = rankAudioCandidates(formats, quality);
      if (ranked.length === 0) {
        errors.push(`innertube(${client.name}): no direct audio streams`);
        continue;
      }

      for (const cand of ranked) {
        if (!cand.url) continue;
        const { format, mimeType } = formatFromMime(cand.mimeType);
        const parsedLen = cand.contentLength
          ? Number.parseInt(cand.contentLength, 10)
          : undefined;
        yield {
          url: cand.url,
          provider: "innertube",
          format,
          mimeType,
          sizeBytes:
            Number.isFinite(parsedLen) && parsedLen! > 0
              ? parsedLen
              : undefined,
          headers: { "User-Agent": client.ua },
        };
      }
    } catch (err) {
      errors.push(
        `innertube(${client.name}): ${err instanceof Error ? err.message : "failed"}`
      );
    }
  }
}

async function* yieldPiped(
  videoId: string,
  quality: AudioQuality,
  errors: string[]
): AsyncGenerator<ResolvedAudioStream> {
  const configured = parseInstanceList(process.env.PIPED_INSTANCES);
  const instances = configured.length > 0 ? configured : DEFAULT_PIPED_INSTANCES;

  for (const instance of instances) {
    try {
      const res = await safeFetchExternal(`${instance}/streams/${videoId}`, {
        maxRedirects: 2,
        connectTimeoutMs: PROVIDER_TIMEOUT_MS,
      });
      if (!res.ok) {
        errors.push(`piped(${instance}): HTTP ${res.status}`);
        continue;
      }
      const data = (await res.json()) as {
        audioStreams?: Array<{ url?: string; mimeType?: string; bitrate?: number }>;
      };
      const ranked = rankAudioCandidates(data.audioStreams ?? [], quality);
      if (ranked.length === 0) {
        errors.push(`piped(${instance}): empty audioStreams`);
        continue;
      }
      for (const c of ranked) {
        if (!c.url) continue;
        const { format, mimeType } = formatFromMime(c.mimeType);
        yield { url: c.url, provider: "piped", format, mimeType };
      }
    } catch (err) {
      errors.push(
        `piped(${instance}): ${err instanceof Error ? err.message : "failed"}`
      );
    }
  }
}

async function* yieldInvidious(
  videoId: string,
  quality: AudioQuality,
  errors: string[]
): AsyncGenerator<ResolvedAudioStream> {
  const configured = parseInstanceList(process.env.INVIDIOUS_INSTANCES);
  const instances =
    configured.length > 0 ? configured : DEFAULT_INVIDIOUS_INSTANCES;

  for (const instance of instances) {
    try {
      const res = await safeFetchExternal(
        `${instance}/api/v1/videos/${videoId}?fields=adaptiveFormats`,
        { maxRedirects: 2, connectTimeoutMs: PROVIDER_TIMEOUT_MS }
      );
      if (!res.ok) {
        errors.push(`invidious(${instance}): HTTP ${res.status}`);
        continue;
      }
      const data = (await res.json()) as {
        adaptiveFormats?: Array<{
          url?: string;
          type?: string;
          bitrate?: string | number;
        }>;
      };
      const audios = (data.adaptiveFormats ?? [])
        .filter((f) => f.type?.startsWith("audio/") && f.url)
        .map((f) => ({
          url: f.url,
          mimeType: f.type,
          bitrate:
            typeof f.bitrate === "string"
              ? Number.parseInt(f.bitrate, 10)
              : f.bitrate,
        }));
      const ranked = rankAudioCandidates(audios, quality);
      if (ranked.length === 0) {
        errors.push(`invidious(${instance}): no audio formats`);
        continue;
      }
      for (const c of ranked) {
        if (!c.url) continue;
        const { format, mimeType } = formatFromMime(c.mimeType);
        yield { url: c.url, provider: "invidious", format, mimeType };
      }
    } catch (err) {
      errors.push(
        `invidious(${instance}): ${err instanceof Error ? err.message : "failed"}`
      );
    }
  }
}

/**
 * Lazily yield audio stream candidates across all providers in priority order.
 * Callers stop iterating as soon as an upstream stream opens cleanly (HTTP 200),
 * while 403/5xx stream failures seamlessly fall through to later clients and providers.
 */
export async function* yieldAudioCandidates(
  videoId: string,
  quality: AudioQuality,
  errors: string[] = []
): AsyncGenerator<ResolvedAudioStream> {
  yield* yieldCobalt(videoId, quality, errors);
  yield* yieldInnerTube(videoId, quality, errors);
  yield* yieldPiped(videoId, quality, errors);
  yield* yieldInvidious(videoId, quality, errors);
}
