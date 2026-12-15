import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const ALLOWED_COVER_HOSTS = new Set([
  "i.ytimg.com",
  "i1.ytimg.com",
  "i2.ytimg.com",
  "i3.ytimg.com",
  "i4.ytimg.com",
  "img.youtube.com",
  "lh3.googleusercontent.com",
  "yt3.ggpht.com",
  "i.scdn.co",
  "mosaic.scdn.co",
  "image-cdn-ak.spotifycdn.com",
  "image-cdn-fa.spotifycdn.com",
]);

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT RFC6598
  if (a === 192 && b === 0) return true; // IETF protocol / TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function expandIpv6(ip: string): number[] | null {
  const withoutZone = ip.split("%")[0].toLowerCase();
  // Handle IPv4-mapped IPv6 like ::ffff:127.0.0.1
  const mappedMatch = withoutZone.match(/^(.*):(\d+\.\d+\.\d+\.\d+)$/);
  let normalized = withoutZone;
  if (mappedMatch) {
    const v4 = mappedMatch[2].split(".").map((n) => Number.parseInt(n, 10));
    if (v4.length !== 4 || v4.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return null;
    }
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    normalized = `${mappedMatch[1]}:${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;

  const full = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (full.length !== 8) return null;

  const groups = full.map((g) => Number.parseInt(g, 16));
  if (groups.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff)) return null;
  return groups;
}

export function isBlockedIpAddress(rawIp: string): boolean {
  const ip = rawIp.replace(/^\[|\]$/g, "");
  const version = isIP(ip);
  if (version === 4) return isBlockedIpv4(ip);
  if (version === 6) {
    const g = expandIpv6(ip);
    if (!g) return true;
    const isAllZero = g.every((x) => x === 0);
    const isLoopback = g.slice(0, 7).every((x) => x === 0) && g[7] === 1;
    if (isAllZero || isLoopback) return true;

    // ::ffff:0:0/96 (IPv4-mapped) -> check embedded IPv4
    if (
      g[0] === 0 &&
      g[1] === 0 &&
      g[2] === 0 &&
      g[3] === 0 &&
      g[4] === 0 &&
      g[5] === 0xffff
    ) {
      const v4 = `${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`;
      return isBlockedIpv4(v4);
    }

    // fc00::/7 (Unique local), fe80::/10 (Link-local), ff00::/8 (Multicast)
    if ((g[0] & 0xfe00) === 0xfc00) return true;
    if ((g[0] & 0xffc0) === 0xfe80) return true;
    if ((g[0] & 0xff00) === 0xff00) return true;
    // 2001:db8::/32 (Documentation)
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true;
    return false;
  }
  return true;
}

function isPrivateOrLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !h ||
    h === "localhost" ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h.endsWith(".localhost")
  ) {
    return true;
  }
  if (/^(0x[0-9a-f]+|\d+)$/i.test(h)) return true;
  if (isIP(h) !== 0) return isBlockedIpAddress(h);
  return false;
}

export function assertSafeExternalUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Invalid upstream URL.");
  }

  if (url.protocol !== "https:") {
    throw new Error("Upstream URL must use HTTPS.");
  }
  if (url.username || url.password) {
    throw new Error("Upstream URL must not contain credentials.");
  }
  if (isPrivateOrLocalHost(url.hostname)) {
    throw new Error("Upstream host is not allowed.");
  }
  return url;
}

export function isAllowedCoverUrl(raw: string): URL | null {
  try {
    const url = assertSafeExternalUrl(raw);
    if (!ALLOWED_COVER_HOSTS.has(url.hostname.toLowerCase())) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

async function assertResolvedHostSafe(hostname: string): Promise<void> {
  const clean = hostname.replace(/^\[|\]$/g, "");
  if (isIP(clean) !== 0) {
    if (isBlockedIpAddress(clean)) {
      throw new Error("Upstream IP address is not allowed.");
    }
    return;
  }
  // shortcut: validates DNS resolution immediately prior to fetch; full socket-level pinning requires a custom undici Dispatcher
  const records = await lookup(clean, { all: true });
  if (records.length === 0) {
    throw new Error("Upstream host did not resolve.");
  }
  for (const rec of records) {
    if (isBlockedIpAddress(rec.address)) {
      throw new Error("Upstream host resolved to a disallowed IP address.");
    }
  }
}

export interface SafeFetchOptions extends RequestInit {
  maxRedirects?: number;
  /** Connection/header timeout only — cleared once headers arrive so active streams are never cut short. */
  connectTimeoutMs?: number;
}

/**
 * Fetch an external HTTPS URL while validating hostname & DNS resolution on every redirect hop.
 */
export async function safeFetchExternal(
  rawUrl: string,
  options: SafeFetchOptions = {}
): Promise<Response> {
  const {
    maxRedirects = 3,
    connectTimeoutMs,
    signal: callerSignal,
    ...fetchInit
  } = options;

  let currentUrl = assertSafeExternalUrl(rawUrl);

  for (let hop = 0; hop <= maxRedirects; hop++) {
    await assertResolvedHostSafe(currentUrl.hostname);

    let ac: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onCallerAbort = () => ac?.abort(callerSignal?.reason);

    if (connectTimeoutMs) {
      ac = new AbortController();
      if (callerSignal?.aborted) {
        ac.abort(callerSignal.reason);
      } else {
        callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
      }
      timer = setTimeout(
        () => ac?.abort(new Error("Upstream connection timed out.")),
        connectTimeoutMs
      );
    }

    let res: Response;
    try {
      res = await fetch(currentUrl.toString(), {
        ...fetchInit,
        redirect: "manual",
        signal: ac ? ac.signal : callerSignal,
      });
    } finally {
      if (timer) clearTimeout(timer);
      if (ac && callerSignal) {
        callerSignal.removeEventListener("abort", onCallerAbort);
      }
    }

    if (res.status >= 300 && res.status < 400) {
      if (hop === maxRedirects) {
        await res.body?.cancel().catch(() => {});
        throw new Error("Too many upstream redirects.");
      }
      const location = res.headers.get("location");
      if (!location) return res;
      await res.body?.cancel().catch(() => {});
      currentUrl = assertSafeExternalUrl(
        new URL(location, currentUrl).toString()
      );
      continue;
    }

    return res;
  }

  throw new Error("Too many upstream redirects.");
}

export function buildContentDisposition(filename: string): string {
  const asciiFallback =
    filename
      .replace(/[^\x20-\x7e]/g, "_")
      .replace(/["\\]/g, "_")
      .trim() || "download";
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}
