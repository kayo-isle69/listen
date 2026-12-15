/// <reference lib="webworker" />

import {
  clearActiveJob,
  clearStoredTracks,
  getAllStoredTracks,
  putStoredTrack,
  saveActiveJob,
  savePendingZip,
  type StoredBatchJob,
} from "./bg-db";
import {
  downloadTrackFile,
  MAX_ZIP_BYTES,
  packFilesToZip,
  type TrackProgressState,
} from "./downloader";
import {
  MAX_CONCURRENT_DOWNLOADS,
  type AudioQuality,
  type TrackItem,
} from "../types";
import { sanitizeFilename } from "../url-parser";

export type WorkerInboundMessage =
  | {
      type: "start";
      tracks: TrackItem[];
      quality: AudioQuality;
      collectionTitle: string;
      resume?: boolean;
    }
  | { type: "cancel" };

export type WorkerOutboundMessage =
  | { type: "track-progress"; trackId: string; state: TrackProgressState }
  | { type: "packing"; count: number }
  | {
      type: "complete";
      filename: string;
      count: number;
      failedCount: number;
      nativeFallbackUsed: boolean;
      budgetReached: boolean;
    }
  | { type: "cancelled" }
  | { type: "error"; message: string };

let activeController: AbortController | null = null;

function post(msg: WorkerOutboundMessage) {
  self.postMessage(msg);
}

async function runWorkerBatch(
  tracks: TrackItem[],
  quality: AudioQuality,
  collectionTitle: string,
  resume: boolean
) {
  activeController?.abort();
  const ac = new AbortController();
  activeController = ac;

  try {
    const existingTracks = resume ? await getAllStoredTracks() : [];
    if (!resume) {
      await clearStoredTracks();
    }

    const existingById = new Map(existingTracks.map((t) => [t.trackId, t]));
    const completedIds = new Set<string>();
    const failedMap: Record<string, string> = {};
    let retainedBytes = 0;
    let budgetReached = false;

    const pendingIndices: number[] = [];
    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      const cached = existingById.get(t.id);
      if (cached) {
        completedIds.add(t.id);
        retainedBytes += cached.bytes.byteLength;
        post({
          type: "track-progress",
          trackId: t.id,
          state: {
            phase: "done",
            percent: 100,
            format: cached.format,
            provider: cached.provider,
          },
        });
      } else {
        pendingIndices.push(i);
      }
    }

    const persistJob = async () => {
      const job: StoredBatchJob = {
        id: "active-job",
        collectionTitle,
        quality,
        tracks,
        completedIds: [...completedIds],
        failedMap: { ...failedMap },
        updatedAt: Date.now(),
      };
      await saveActiveJob(job).catch(() => {});
    };

    await persistJob();

    let cursor = 0;
    const workerCount = Math.min(
      MAX_CONCURRENT_DOWNLOADS,
      Math.max(1, pendingIndices.length)
    );

    const runSlot = async () => {
      while (cursor < pendingIndices.length) {
        if (ac.signal.aborted || budgetReached) return;
        const myIndex = pendingIndices[cursor++];
        const track = tracks[myIndex];

        let lastError = "Download failed.";
        let downloaded = null;

        for (let attempt = 0; attempt < 2; attempt++) {
          if (ac.signal.aborted || budgetReached) return;
          try {
            downloaded = await downloadTrackFile(track, quality, {
              index: myIndex,
              total: tracks.length,
              collectionTitle,
              signal: ac.signal,
              onProgress: (state) => {
                if (!ac.signal.aborted) {
                  post({ type: "track-progress", trackId: track.id, state });
                }
              },
            });
            break;
          } catch (err) {
            if (ac.signal.aborted) return;
            lastError = err instanceof Error ? err.message : "Download failed.";
            if (attempt === 0) {
              await new Promise((r) => setTimeout(r, 600));
            }
          }
        }

        if (ac.signal.aborted) return;

        if (downloaded) {
          if (
            completedIds.size > 0 &&
            retainedBytes + downloaded.bytes.byteLength > MAX_ZIP_BYTES
          ) {
            budgetReached = true;
            const msg =
              "ZIP memory limit (250 MB) reached — download remaining tracks in a second batch.";
            failedMap[track.id] = msg;
            post({
              type: "track-progress",
              trackId: track.id,
              state: { phase: "failed", percent: 0, error: msg },
            });
            await persistJob();
            return;
          }

          retainedBytes += downloaded.bytes.byteLength;
          completedIds.add(track.id);
          const buf = downloaded.bytes.buffer.slice(
            downloaded.bytes.byteOffset,
            downloaded.bytes.byteOffset + downloaded.bytes.byteLength
          ) as ArrayBuffer;

          await putStoredTrack({
            trackId: track.id,
            filename: downloaded.filename,
            bytes: buf,
            format: downloaded.format,
            provider: downloaded.provider,
            mimeType: downloaded.mimeType,
            id3Tagged: downloaded.id3Tagged,
          });
          await persistJob();
        } else {
          failedMap[track.id] = lastError;
          post({
            type: "track-progress",
            trackId: track.id,
            state: { phase: "failed", percent: 0, error: lastError },
          });
          await persistJob();
        }
      }
    };

    if (pendingIndices.length > 0) {
      await Promise.all(Array.from({ length: workerCount }, () => runSlot()));
    }

    if (ac.signal.aborted) {
      await clearActiveJob().catch(() => {});
      await clearStoredTracks().catch(() => {});
      post({ type: "cancelled" });
      return;
    }

    const stored = await getAllStoredTracks();
    // Preserve playlist ordering inside the ZIP.
    const orderMap = new Map(tracks.map((t, idx) => [t.id, idx]));
    const ordered = stored
      .filter((s) => orderMap.has(s.trackId))
      .sort(
        (a, b) => (orderMap.get(a.trackId) ?? 0) - (orderMap.get(b.trackId) ?? 0)
      );

    if (ordered.length === 0) {
      await clearActiveJob().catch(() => {});
      post({
        type: "error",
        message:
          "Every track in this batch failed. Try again or check your provider settings.",
      });
      return;
    }

    post({ type: "packing", count: ordered.length });
    const zipBytes = await packFilesToZip(
      ordered.map((f) => ({
        filename: f.filename,
        bytes: new Uint8Array(f.bytes),
      }))
    );

    if (ac.signal.aborted) {
      await clearActiveJob().catch(() => {});
      await clearStoredTracks().catch(() => {});
      post({ type: "cancelled" });
      return;
    }

    const zipBase = sanitizeFilename(collectionTitle || "listen-playlist", 80);
    const filename = `${zipBase}.zip`;
    const nativeFallbackUsed = ordered.some((f) => f.format !== "mp3");
    const failedCount = tracks.length - ordered.length;

    const zipBuf = zipBytes.buffer.slice(
      zipBytes.byteOffset,
      zipBytes.byteOffset + zipBytes.byteLength
    ) as ArrayBuffer;

    await savePendingZip({
      id: "pending-zip",
      filename,
      bytes: zipBuf,
      count: ordered.length,
      failedCount,
      nativeFallbackUsed,
      budgetReached,
      createdAt: Date.now(),
    });
    await clearActiveJob().catch(() => {});
    await clearStoredTracks().catch(() => {});

    post({
      type: "complete",
      filename,
      count: ordered.length,
      failedCount,
      nativeFallbackUsed,
      budgetReached,
    });
  } catch (err) {
    if (ac.signal.aborted) {
      post({ type: "cancelled" });
      return;
    }
    post({
      type: "error",
      message:
        err instanceof Error ? err.message : "Background download failed.",
    });
  } finally {
    if (activeController === ac) {
      activeController = null;
    }
  }
}

self.onmessage = (event: MessageEvent<WorkerInboundMessage>) => {
  const msg = event.data;
  if (msg.type === "cancel") {
    activeController?.abort();
    return;
  }
  if (msg.type === "start") {
    void runWorkerBatch(
      msg.tracks,
      msg.quality,
      msg.collectionTitle,
      Boolean(msg.resume)
    );
  }
};
