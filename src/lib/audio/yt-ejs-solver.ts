import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

interface SolverRequest {
  type: "sig" | "n";
  challenges: string[];
}

interface SolverResponseItem {
  type: "result" | "error";
  data?: Record<string, string>;
  error?: string;
}

interface SolverOutput {
  type: "result" | "error";
  preprocessed_player?: string;
  responses?: SolverResponseItem[];
  error?: string;
}

type JscFn = (input: Record<string, unknown>) => SolverOutput;

interface CachedPlayer {
  jsPath: string;
  sts: number;
  preprocessedPlayer: string;
  cachedAt: number;
}

const PLAYER_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const FETCH_TIMEOUT_MS = 10_000;
const TV_UA = "Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version";
const WEB_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

let solverFn: JscFn | null = null;
let cachedPlayer: CachedPlayer | null = null;

function getSolver(): JscFn {
  if (solverFn) return solverFn;

  const ejsDir = path.join(process.cwd(), "src", "lib", "audio", "ejs");
  const libJs = readFileSync(path.join(ejsDir, "yt.solver.lib.min.js"), "utf8");
  const coreJs = readFileSync(
    path.join(ejsDir, "yt.solver.core.min.js"),
    "utf8"
  );

  // Isolated VM context with only the standard Web/JS globals needed by meriyah/astring/ejs.
  const ctx = vm.createContext({
    console,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    atob,
    btoa,
    structuredClone,
  });

  vm.runInContext(libJs, ctx);
  const mods = (ctx as { lib?: { lib?: Record<string, unknown> } }).lib?.lib;
  (ctx as Record<string, unknown>).require = (name: string) => {
    if (mods && name in mods) return mods[name];
    throw new Error(`Unsupported solver module: ${name}`);
  };
  vm.runInContext(coreJs, ctx);

  const exported = (ctx as { jsc?: JscFn | { default?: JscFn } }).jsc;
  const fn = typeof exported === "function" ? exported : exported?.default;
  if (typeof fn !== "function") {
    throw new Error("Failed to initialize yt-dlp/ejs solver.");
  }

  solverFn = fn;
  return fn;
}

export function buildAllSapisidAuthHeaders(
  cookieHeader: string,
  origin = "https://www.youtube.com",
  timestampSec = Math.floor(Date.now() / 1000)
): string | null {
  const getVal = (name: string) => {
    const m = cookieHeader.match(new RegExp(`(?:^|;\\s*)${name}=([^;\\s]+)`));
    return m?.[1] || null;
  };
  const sha1 = (val: string) =>
    createHash("sha1")
      .update(`${timestampSec} ${val} ${origin}`)
      .digest("hex");

  const parts: string[] = [];
  const sapisid = getVal("SAPISID");
  const p1 = getVal("__Secure-1PAPISID");
  const p3 = getVal("__Secure-3PAPISID");

  if (sapisid) parts.push(`SAPISIDHASH ${timestampSec}_${sha1(sapisid)}`);
  if (p1) parts.push(`SAPISID1PHASH ${timestampSec}_${sha1(p1)}`);
  if (p3) parts.push(`SAPISID3PHASH ${timestampSec}_${sha1(p3)}`);

  return parts.length > 0 ? parts.join(" ") : null;
}

async function fetchPlayerConfig(
  videoId: string,
  cookieHeader: string
): Promise<{ sts: number; jsPath: string; playerJs: string }> {
  const watchRes = await fetch(
    `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=en`,
    {
      headers: {
        "User-Agent": WEB_UA,
        "Accept-Language": "en-US,en;q=0.9",
        Cookie: cookieHeader,
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    }
  );
  if (!watchRes.ok) {
    throw new Error(`Watch page HTTP ${watchRes.status}`);
  }
  const html = await watchRes.text();
  const stsRaw = html.match(/"STS":(\d+)/)?.[1];
  const jsPath = html.match(/"jsUrl":"([^"]+)"/)?.[1];
  if (!stsRaw || !jsPath || !jsPath.startsWith("/s/player/")) {
    throw new Error("Could not extract YouTube player STS/jsUrl.");
  }

  const jsRes = await fetch(`https://www.youtube.com${jsPath}`, {
    headers: { "User-Agent": WEB_UA },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!jsRes.ok) {
    throw new Error(`Player JS HTTP ${jsRes.status}`);
  }
  const playerJs = await jsRes.text();
  return { sts: Number(stsRaw), jsPath, playerJs };
}

export interface SolvedAudioFormat {
  url: string;
  mimeType: string;
  bitrate?: number;
  sizeBytes?: number;
  userAgent: string;
}

/**
 * Fetch audio streams via YouTube's `tv_downgraded` client (`TVHTML5` `5.20260707`)
 * using `YOUTUBE_COOKIES` and decipher `sig` + `n` in-process with `yt-dlp/ejs`.
 * Preprocessed player code is cached across requests so subsequent playlist tracks solve in <10ms.
 */
export async function fetchAuthenticatedTvAudioFormats(
  videoId: string,
  cookieHeader: string
): Promise<SolvedAudioFormat[]> {
  const auth = buildAllSapisidAuthHeaders(cookieHeader);
  const now = Date.now();
  const haveWarmCache =
    cachedPlayer !== null && now - cachedPlayer.cachedAt < PLAYER_TTL_MS;

  let sts: number;
  let playerJs: string | null = null;
  let jsPath = cachedPlayer?.jsPath ?? "";

  if (haveWarmCache && cachedPlayer) {
    sts = cachedPlayer.sts;
  } else {
    const cfg = await fetchPlayerConfig(videoId, cookieHeader);
    sts = cfg.sts;
    jsPath = cfg.jsPath;
    playerJs = cfg.playerJs;
  }

  const callTvPlayer = async (sigTimestamp: number) => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": TV_UA,
      Cookie: cookieHeader,
      Origin: "https://www.youtube.com",
      "X-Origin": "https://www.youtube.com",
      "X-Goog-AuthUser": "0",
      "X-Youtube-Client-Name": "7",
      "X-Youtube-Client-Version": "5.20260707",
    };
    if (auth) headers.Authorization = auth;

    const res = await fetch(
      "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          context: {
            client: {
              clientName: "TVHTML5",
              clientVersion: "5.20260707",
              userAgent: TV_UA,
              hl: "en",
              gl: "US",
            },
          },
          videoId,
          playbackContext: {
            contentPlaybackContext: { signatureTimestamp: sigTimestamp },
          },
          contentCheckOk: true,
          racyCheckOk: true,
        }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      }
    );
    if (!res.ok) throw new Error(`TV player HTTP ${res.status}`);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (await res.json()) as any;
  };

  let data = await callTvPlayer(sts);

  // If cached STS went stale after a YouTube player rollout, refresh once.
  if (data?.playabilityStatus?.status !== "OK" && haveWarmCache) {
    cachedPlayer = null;
    const cfg = await fetchPlayerConfig(videoId, cookieHeader);
    sts = cfg.sts;
    jsPath = cfg.jsPath;
    playerJs = cfg.playerJs;
    data = await callTvPlayer(sts);
  }

  if (data?.playabilityStatus?.status !== "OK") {
    throw new Error(
      `tv_downgraded: ${data?.playabilityStatus?.status || "unplayable"}`
    );
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rawAudios: any[] = (data?.streamingData?.adaptiveFormats ?? []).filter(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (f: any) =>
      typeof f?.mimeType === "string" &&
      f.mimeType.startsWith("audio/") &&
      (f.url || f.signatureCipher || f.cipher)
  );

  if (rawAudios.length === 0) {
    throw new Error("tv_downgraded: no audio formats returned");
  }

  const sigChallenges = new Set<string>();
  const nChallenges = new Set<string>();
  const parsed = rawAudios
    .map((f) => {
      const cipherStr: string | undefined = f.signatureCipher || f.cipher;
      const sp = cipherStr ? new URLSearchParams(cipherStr) : null;
      const rawUrl: string | null = f.url || sp?.get("url") || null;
      if (!rawUrl) return null;
      const s = sp?.get("s") || null;
      const sigParam = sp?.get("sp") || "signature";
      let n: string | null = null;
      try {
        n = new URL(rawUrl).searchParams.get("n");
      } catch {
        return null;
      }
      if (s) sigChallenges.add(s);
      if (n) nChallenges.add(n);
      return {
        rawUrl,
        s,
        sigParam,
        n,
        mimeType: f.mimeType as string,
        bitrate: typeof f.bitrate === "number" ? f.bitrate : undefined,
        sizeBytes: f.contentLength
          ? Number.parseInt(String(f.contentLength), 10)
          : undefined,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const requests: SolverRequest[] = [];
  if (sigChallenges.size > 0) {
    requests.push({ type: "sig", challenges: [...sigChallenges] });
  }
  if (nChallenges.size > 0) {
    requests.push({ type: "n", challenges: [...nChallenges] });
  }

  const sigMap: Record<string, string> = {};
  const nMap: Record<string, string> = {};

  if (requests.length > 0) {
    const solve = getSolver();
    let solved: SolverOutput;

    if (cachedPlayer && !playerJs) {
      solved = solve({
        type: "preprocessed",
        preprocessed_player: cachedPlayer.preprocessedPlayer,
        requests,
      });
    } else {
      if (!playerJs) {
        const cfg = await fetchPlayerConfig(videoId, cookieHeader);
        sts = cfg.sts;
        jsPath = cfg.jsPath;
        playerJs = cfg.playerJs;
      }
      solved = solve({
        type: "player",
        player: playerJs,
        output_preprocessed: true,
        requests,
      });
      if (solved.type === "result" && solved.preprocessed_player) {
        cachedPlayer = {
          jsPath,
          sts,
          preprocessedPlayer: solved.preprocessed_player,
          cachedAt: Date.now(),
        };
      }
    }

    if (solved.type !== "result" || !solved.responses) {
      throw new Error(`EJS solver error: ${solved.error || "unknown"}`);
    }

    let rIdx = 0;
    if (sigChallenges.size > 0) {
      Object.assign(sigMap, solved.responses[rIdx++]?.data ?? {});
    }
    if (nChallenges.size > 0) {
      Object.assign(nMap, solved.responses[rIdx++]?.data ?? {});
    }
  }

  const out: SolvedAudioFormat[] = [];
  for (const item of parsed) {
    const u = new URL(item.rawUrl);
    if (item.s) {
      const solvedSig = sigMap[item.s];
      if (!solvedSig) continue;
      u.searchParams.set(item.sigParam, solvedSig);
    }
    if (item.n && nMap[item.n]) {
      u.searchParams.set("n", nMap[item.n]);
    }
    out.push({
      url: u.toString(),
      mimeType: item.mimeType,
      bitrate: item.bitrate,
      sizeBytes:
        item.sizeBytes && Number.isFinite(item.sizeBytes) && item.sizeBytes > 0
          ? item.sizeBytes
          : undefined,
      userAgent: TV_UA,
    });
  }

  return out;
}
