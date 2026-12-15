import { zip } from "fflate";
import { ID3Writer } from "browser-id3-writer";
import {
  MAX_CONCURRENT_DOWNLOADS,
  type AudioProvider,
  type AudioQuality,
  type TrackItem,
} from "../types";
import { sanitizeFilename } from "../url-parser";

export type TrackDownloadPhase =
  | "idle"
  | "matching"
  | "downloading"
  | "tagging"
  | "done"
  | "failed";

export const MAX_ZIP_BYTES = 250 * 1024 * 1024; // 250 MB browser RAM safety budget

export interface TrackProgressState {
  phase: TrackDownloadPhase;
  percent: number;
  format?: "mp3" | "m4a" | "webm";
  provider?: AudioProvider;
  error?: string;
}

export interface DownloadedTrackFile {
  track: TrackItem;
  filename: string;
  bytes: Uint8Array;
  format: "mp3" | "m4a" | "webm";
  provider: AudioProvider;
  mimeType: string;
  id3Tagged: boolean;
}

export function formatTrackFilename(
  track: Pick<TrackItem, "title" | "artist">,
  ext: string,
  index?: number,
  total?: number
): string {
  const base =
    track.artist && track.artist !== "Unknown Artist"
      ? `${track.artist} - ${track.title}`
      : track.title;
  const clean = sanitizeFilename(base, 110);
  if (index !== undefined && total && total > 1) {
    const pad = String(index + 1).padStart(total >= 100 ? 3 : 2, "0");
    return `${pad} - ${clean}.${ext}`;
  }
  return `${clean}.${ext}`;
}

export function deduplicateFilename(name: string, used: Set<string>): string {
  const lower = name.toLowerCase();
  if (!used.has(lower)) {
    used.add(lower);
    return name;
  }
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  let n = 2;
  while (used.has(`${stem} (${n})${ext}`.toLowerCase())) {
    n++;
  }
  const unique = `${stem} (${n})${ext}`;
  used.add(unique.toLowerCase());
  return unique;
}

export function formatDuration(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return "--:--";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

async function fetchCoverBytes(
  thumbnailUrl?: string,
  signal?: AbortSignal
): Promise<ArrayBuffer | null> {
  if (!thumbnailUrl) return null;
  try {
    const res = await fetch(`/api/cover?url=${encodeURIComponent(thumbnailUrl)}`, {
      signal,
    });
    if (!res.ok) return null;
    return await res.arrayBuffer();
  } catch {
    return null;
  }
}

export function applyId3TagsToMp3(
  mp3Bytes: Uint8Array,
  track: Pick<TrackItem, "title" | "artist" | "album">,
  coverBytes: ArrayBuffer | null,
  trackNumber?: number
): Uint8Array {
  const exactBuf = mp3Bytes.buffer.slice(
    mp3Bytes.byteOffset,
    mp3Bytes.byteOffset + mp3Bytes.byteLength
  );
  const writer = new ID3Writer(exactBuf);
  writer.setFrame("TIT2", track.title);
  if (track.artist) {
    writer.setFrame("TPE1", [track.artist]);
  }
  if (track.album) {
    writer.setFrame("TALB", track.album);
  }
  if (trackNumber !== undefined) {
    writer.setFrame("TRCK", String(trackNumber));
  }
  if (coverBytes && coverBytes.byteLength > 0) {
    writer.setFrame("APIC", {
      type: 3,
      data: coverBytes,
      description: "Cover",
    });
  }
  const tagged = writer.addTag();
  return new Uint8Array(tagged);
}

async function ensureYouTubeId(
  track: TrackItem,
  signal?: AbortSignal
): Promise<string> {
  if (track.youtubeId) return track.youtubeId;
  const res = await fetch("/api/match", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: track.title,
      artist: track.artist,
      durationSec: track.durationSec,
    }),
    signal,
  });
  const data = (await res.json()) as { youtubeId?: string; error?: string };
  if (!res.ok || !data.youtubeId) {
    throw new Error(data.error || "Could not match track on YouTube.");
  }
  return data.youtubeId;
}

export async function downloadTrackFile(
  track: TrackItem,
  quality: AudioQuality,
  options: {
    index?: number;
    total?: number;
    collectionTitle?: string;
    signal?: AbortSignal;
    onProgress?: (state: TrackProgressState) => void;
  } = {}
): Promise<DownloadedTrackFile> {
  const { index, total, collectionTitle, signal, onProgress } = options;

  let videoId = track.youtubeId;
  if (!videoId) {
    onProgress?.({ phase: "matching", percent: 5 });
    videoId = await ensureYouTubeId(track, signal);
    track.youtubeId = videoId;
  }

  onProgress?.({ phase: "downloading", percent: 10 });

  const baseName = sanitizeFilename(
    track.artist && track.artist !== "Unknown Artist"
      ? `${track.artist} - ${track.title}`
      : track.title
  );

  const audioUrl = `/api/audio?videoId=${encodeURIComponent(videoId)}&quality=${quality}&filename=${encodeURIComponent(baseName)}`;
  const res = await fetch(audioUrl, { signal });

  if (!res.ok) {
    let errMsg = `Download failed (HTTP ${res.status})`;
    try {
      const errJson = (await res.json()) as { error?: string };
      if (errJson.error) errMsg = errJson.error;
    } catch {
      // Ignore non-JSON error bodies.
    }
    throw new Error(errMsg);
  }

  const formatHeader = res.headers.get("x-audio-format");
  const format: "mp3" | "m4a" | "webm" =
    formatHeader === "mp3" || formatHeader === "m4a" || formatHeader === "webm"
      ? formatHeader
      : "m4a";
  const provider =
    (res.headers.get("x-audio-provider") as AudioProvider) || "innertube";
  const mimeType =
    res.headers.get("content-type") ||
    (format === "mp3"
      ? "audio/mpeg"
      : format === "m4a"
        ? "audio/mp4"
        : "audio/webm");

  const expectedSize = Number(
    res.headers.get("content-length") || res.headers.get("x-audio-size") || "0"
  );

  let rawBytes: Uint8Array;
  if (res.body) {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        const pct =
          expectedSize > 0
            ? Math.min(92, Math.round(10 + (received / expectedSize) * 82))
            : Math.min(88, Math.round(15 + Math.log10(received / 1024 + 1) * 20));
        onProgress?.({
          phase: "downloading",
          percent: pct,
          format,
          provider,
        });
      }
    }

    rawBytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      rawBytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } else {
    rawBytes = new Uint8Array(await res.arrayBuffer());
  }

  if (rawBytes.byteLength === 0) {
    throw new Error("Received empty audio stream.");
  }

  let finalBytes = rawBytes;
  let id3Tagged = false;

  if (format === "mp3") {
    onProgress?.({ phase: "tagging", percent: 95, format, provider });
    const coverBytes = await fetchCoverBytes(track.thumbnailUrl, signal);
    try {
      finalBytes = applyId3TagsToMp3(
        rawBytes,
        {
          title: track.title,
          artist: track.artist,
          album: track.album || collectionTitle,
        },
        coverBytes,
        index !== undefined ? index + 1 : undefined
      );
      id3Tagged = true;
    } catch {
      // If ID3 framing fails for an unusual MP3 stream, keep raw playable bytes.
      finalBytes = rawBytes;
    }
  }

  const filename = formatTrackFilename(track, format, index, total);
  onProgress?.({ phase: "done", percent: 100, format, provider });

  return {
    track,
    filename,
    bytes: finalBytes,
    format,
    provider,
    mimeType,
    id3Tagged,
  };
}

export async function packFilesToZip(
  files: Array<{ filename: string; bytes: Uint8Array }>
): Promise<Uint8Array> {
  const used = new Set<string>();
  const archive: Record<string, Uint8Array> = {};
  for (const file of files) {
    const uniqueName = deduplicateFilename(file.filename, used);
    archive[uniqueName] = file.bytes;
  }

  return new Promise<Uint8Array>((resolve, reject) => {
    // Store uncompressed (level: 0) — audio streams are already compressed, so packing is instant.
    zip(archive, { level: 0 }, (err, data) => {
      if (err) reject(err);
      else resolve(data);
    });
  });
}

export function saveBytesToDisk(
  bytes: Uint8Array,
  filename: string,
  mimeType: string
): void {
  const part: BlobPart =
    bytes.buffer instanceof ArrayBuffer
      ? (bytes as Uint8Array<ArrayBuffer>)
      : new Uint8Array(bytes);
  const blob = new Blob([part], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function runConcurrentBatch(
  tracks: TrackItem[],
  quality: AudioQuality,
  options: {
    collectionTitle?: string;
    signal?: AbortSignal;
    concurrency?: number;
    maxTotalBytes?: number;
    onTrackProgress: (trackId: string, state: TrackProgressState) => void;
  }
): Promise<{
  succeeded: DownloadedTrackFile[];
  failed: Array<{ track: TrackItem; error: string }>;
  budgetReached: boolean;
}> {
  const concurrency = Math.max(
    1,
    options.concurrency ?? MAX_CONCURRENT_DOWNLOADS
  );
  const maxBytes = options.maxTotalBytes ?? MAX_ZIP_BYTES;
  const succeeded: DownloadedTrackFile[] = [];
  const failed: Array<{ track: TrackItem; error: string }> = [];
  let retainedBytes = 0;
  let budgetReached = false;
  let cursor = 0;

  async function worker() {
    while (cursor < tracks.length) {
      if (options.signal?.aborted || budgetReached) return;
      const myIndex = cursor++;
      const track = tracks[myIndex];

      let lastError = "Download failed.";
      let downloaded: DownloadedTrackFile | null = null;

      // Auto-retry once on transient errors (unless user aborted).
      for (let attempt = 0; attempt < 2; attempt++) {
        if (options.signal?.aborted || budgetReached) return;
        try {
          downloaded = await downloadTrackFile(track, quality, {
            index: myIndex,
            total: tracks.length,
            collectionTitle: options.collectionTitle,
            signal: options.signal,
            onProgress: (state) => options.onTrackProgress(track.id, state),
          });
          break;
        } catch (err) {
          if (options.signal?.aborted) return;
          lastError =
            err instanceof Error ? err.message : "Download failed.";
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 600));
          }
        }
      }

      if (downloaded) {
        if (
          succeeded.length > 0 &&
          retainedBytes + downloaded.bytes.byteLength > maxBytes
        ) {
          budgetReached = true;
          const msg = "ZIP memory limit (250 MB) reached — download remaining tracks in a second batch.";
          options.onTrackProgress(track.id, {
            phase: "failed",
            percent: 0,
            error: msg,
          });
          failed.push({ track, error: msg });
          return;
        }
        retainedBytes += downloaded.bytes.byteLength;
        succeeded.push(downloaded);
      } else if (!options.signal?.aborted) {
        options.onTrackProgress(track.id, {
          phase: "failed",
          percent: 0,
          error: lastError,
        });
        failed.push({ track, error: lastError });
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, tracks.length) }, () => worker())
  );

  return { succeeded, failed, budgetReached };
}
