import { createHash } from "node:crypto";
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
const DEFAULT_RAPIDAPI_HOST = "youtube-mp36.p.rapidapi.com";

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

/**
 * Accept either a raw browser `Cookie` header ("SAPISID=...; SID=...")
 * or a Netscape `cookies.txt` export (tab-separated lines).
 */
export function parseCookiesInput(raw?: string): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";

  // Detect Netscape cookies.txt format (lines with 7 tab-separated columns).
  if (trimmed.includes("\t")) {
    const pairs: string[] = [];
    for (const line of trimmed.split(/\r?\n/)) {
      const l = line.trim();
      if (!l || (l.startsWith("#") && !l.startsWith("#HttpOnly_"))) continue;
      const cleanLine = l.replace(/^#HttpOnly_/, "");
      const cols = cleanLine.split("\t");
      if (cols.length >= 7) {
        const domain = cols[0].toLowerCase();
        const name = cols[5].trim();
        const value = cols[6].trim();
        if (
          name &&
          value &&
          (domain.includes("youtube.com") || domain.includes("google.com"))
        ) {
          pairs.push(`${name}=${value}`);
        }
      }
    }
    if (pairs.length > 0) return pairs.join("; ");
  }

  return trimmed.replace(/[\r\n]+/g, "; ");
}

export function buildSapisidHash(
  cookieHeader: string,
  origin = "https://www.youtube.com",
  timestampSec = Math.floor(Date.now() / 1000)
): string | null {
  const match = cookieHeader.match(
    /(?:^|;\s*)(?:__Secure-3PAPISID|SAPISID|__Secure-1PAPISID)=([^;\s]+)/
  );
  if (!match?.[1]) return null;
  const sapisid = match[1];
  const digest = createHash("sha1")
    .update(`${timestampSec} ${sapisid} ${origin}`)
    .digest("hex");
  return `SAPISIDHASH ${timestampSec}_${digest}`;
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

async function* yieldRapidApi(
  videoId: string,
  errors: string[]
): AsyncGenerator<ResolvedAudioStream> {
  const apiKey = process.env.RAPIDAPI_KEY?.trim();
  if (!apiKey) return;

  const rawHost = (process.env.RAPIDAPI_HOST?.trim() || DEFAULT_RAPIDAPI_HOST)
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .toLowerCase();

  // Lock RapidAPI key transmission strictly to RapidAPI domains.
  if (!rawHost.endsWith(".rapidapi.com")) {
    errors.push("rapidapi: RAPIDAPI_HOST must end with .rapidapi.com");
    return;
  }

  const endpoint = `https://${rawHost}/dl?id=${encodeURIComponent(videoId)}`;

  // youtube-mp36 may return status "processing" briefly on first conversion; poll up to 3 times.
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await safeFetchExternal(endpoint, {
        headers: {
          "x-rapidapi-key": apiKey,
          "x-rapidapi-host": rawHost,
          Accept: "application/json",
        },
        maxRedirects: 0,
        connectTimeoutMs: PROVIDER_TIMEOUT_MS,
      });

      if (!res.ok) {
        errors.push(`rapidapi(${rawHost}): HTTP ${res.status}`);
        return;
      }

      const data = (await res.json()) as {
        status?: string;
        link?: string;
        filesize?: number;
        msg?: string;
      };

      if (data.status === "ok" && data.link) {
        assertSafeExternalUrl(data.link);
        yield {
          url: data.link,
          provider: "rapidapi",
          format: "mp3",
          mimeType: "audio/mpeg",
          sizeBytes:
            typeof data.filesize === "number" && data.filesize > 0
              ? data.filesize
              : undefined,
        };
        return;
      }

      if (data.status === "processing" && attempt < 3) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }

      errors.push(
        `rapidapi(${rawHost}): ${data.msg || data.status || "no download link"}`
      );
      return;
    } catch (err) {
      errors.push(
        `rapidapi(${rawHost}): ${err instanceof Error ? err.message : "failed"}`
      );
      return;
    }
  }
}

const INNERTUBE_CLIENTS = [
  {
    name: "ANDROID_VR",
    version: "1.60.19",
    ua: "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
    extra: { androidSdkVersion: 32, osName: "Android", osVersion: "12" },
    supportsCookies: false,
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
    supportsCookies: false,
  },
  {
    name: "TVHTML5",
    version: "7.20250101.19.00",
    ua: "Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version",
    extra: {},
    supportsCookies: true,
  },
  {
    name: "WEB_CREATOR",
    version: "1.20250101.00.00",
    ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    extra: {},
    supportsCookies: true,
  },
] as const;

async function* yieldInnerTube(
  videoId: string,
  quality: AudioQuality,
  errors: string[]
): AsyncGenerator<ResolvedAudioStream> {
  const cookieHeader = parseCookiesInput(process.env.YOUTUBE_COOKIES);
  const authHeader = cookieHeader ? buildSapisidHash(cookieHeader) : null;

  // When cookies are configured, try cookie-authenticated clients first so datacenter IPs pass bot checks.
  const orderedClients = cookieHeader
    ? [
        ...INNERTUBE_CLIENTS.filter((c) => c.supportsCookies),
        ...INNERTUBE_CLIENTS.filter((c) => !c.supportsCookies),
      ]
    : INNERTUBE_CLIENTS.filter((c) => !c.supportsCookies);

  for (const client of orderedClients) {
    try {
      const reqHeaders: Record<string, string> = {
        "Content-Type": "application/json",
        "User-Agent": client.ua,
      };
      if (cookieHeader && client.supportsCookies) {
        reqHeaders.Cookie = cookieHeader;
        reqHeaders.Origin = "https://www.youtube.com";
        reqHeaders["X-Origin"] = "https://www.youtube.com";
        if (authHeader) reqHeaders.Authorization = authHeader;
      }

      const res = await fetch(
        "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
        {
          method: "POST",
          headers: reqHeaders,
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
 * Lazily yield audio stream candidates across all providers in priority order:
 * 1. Env-configured Cobalt instances (transcoded MP3)
 * 2. RapidAPI YouTube-to-MP3 (when RAPIDAPI_KEY is configured — true MP3, bypasses AWS IP blocks)
 * 3. YouTube InnerTube (cookie-authenticated TVHTML5/WEB_CREATOR when YOUTUBE_COOKIES is set, else ANDROID_VR/IOS)
 * 4. Piped API fallback
 * 5. Invidious API fallback
 */
export async function* yieldAudioCandidates(
  videoId: string,
  quality: AudioQuality,
  errors: string[] = []
): AsyncGenerator<ResolvedAudioStream> {
  yield* yieldCobalt(videoId, quality, errors);
  yield* yieldRapidApi(videoId, errors);
  yield* yieldInnerTube(videoId, quality, errors);
  yield* yieldPiped(videoId, quality, errors);
  yield* yieldInvidious(videoId, quality, errors);
}
