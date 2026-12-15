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
  | { type: "visibility"; hidden: boolean }
  | { type: "online" }
  | { type: "cancel" };

export type WorkerOutboundMessage =
  | { type: "track-progress"; trackId: string; state: TrackProgressState }
  | {
      type: "overall-progress";
      percent: number;
      title: string;
      subtitle: string;
    }
  | {
      type: "track-failed";
      trackId: string;
      title: string;
      artist: string;
      error: string;
    }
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
let pageHidden = false;
const resumeWaiters = new Set<() => void>();

function post(msg: WorkerOutboundMessage) {
  self.postMessage(msg);
}

function wakeResumeWaiters() {
  for (const resolve of resumeWaiters) {
    resolve();
  }
  resumeWaiters.clear();
}

function isNetworkSuspendError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    err.name === "TypeError" ||
    msg.includes("failed to fetch") ||
    msg.includes("networkerror") ||
    msg.includes("network request failed") ||
    msg.includes("load failed") ||
    msg.includes("internet disconnected")
  );
}

/**
 * Wait until either the tab becomes visible/online again OR `maxWaitMs` elapses,
 * so mobile browsers that suspend sockets in the background don't burn track retries.
 */
function waitForResumeOrTimeout(
  maxWaitMs: number,
  signal: AbortSignal
): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      resumeWaiters.delete(done);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, maxWaitMs);
    resumeWaiters.add(done);
    signal.addEventListener("abort", done, { once: true });
  });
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
    const trackPercents = new Map<string, number>();
    let retainedBytes = 0;
    let budgetReached = false;
    let lastReportedPct = -1;
    let lastReportTime = 0;

    const emitOverallProgress = (force = false) => {
      if (ac.signal.aborted || tracks.length === 0) return;
      let sum = 0;
      for (const t of tracks) {
        sum += trackPercents.get(t.id) ?? 0;
      }
      const pct = Math.min(99, Math.max(0, Math.round(sum / tracks.length)));
      const now = Date.now();
      if (
        force ||
        (pct !== lastReportedPct &&
          (Math.abs(pct - lastReportedPct) >= 2 || now - lastReportTime >= 500))
      ) {
        lastReportedPct = pct;
        lastReportTime = now;
        post({
          type: "overall-progress",
          percent: pct,
          title: `Downloading · ${pct}%`,
          subtitle: collectionTitle || "Listen",
        });
      }
    };

    const pendingIndices: number[] = [];
    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      const cached = existingById.get(t.id);
      if (cached) {
        completedIds.add(t.id);
        trackPercents.set(t.id, 100);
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
        trackPercents.set(t.id, 0);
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
    emitOverallProgress(true);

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
        let serverFailures = 0;
        let bgSuspendRetries = 0;

        while (!ac.signal.aborted && !budgetReached) {
          try {
            downloaded = await downloadTrackFile(track, quality, {
              index: myIndex,
              total: tracks.length,
              collectionTitle,
              signal: ac.signal,
              onProgress: (state) => {
                if (ac.signal.aborted) return;
                trackPercents.set(track.id, state.percent);
                post({ type: "track-progress", trackId: track.id, state });
                emitOverallProgress(state.phase === "done");
              },
            });
            break;
          } catch (err) {
            if (ac.signal.aborted) return;
            lastError = err instanceof Error ? err.message : "Download failed.";

            // Mobile browsers suspend active sockets when switching apps ("Failed to fetch").
            // Wait for the tab/network to resume instead of immediately marking the song failed.
            if (isNetworkSuspendError(err)) {
              if (pageHidden && bgSuspendRetries < 60) {
                bgSuspendRetries++;
                post({
                  type: "track-progress",
                  trackId: track.id,
                  state: {
                    phase: "downloading",
                    percent: Math.max(5, trackPercents.get(track.id) ?? 5),
                  },
                });
                await waitForResumeOrTimeout(5_000, ac.signal);
                continue;
              }
              if (serverFailures < 3) {
                serverFailures++;
                await waitForResumeOrTimeout(1_200 * serverFailures, ac.signal);
                continue;
              }
              break;
            }

            // Server/provider errors: retry up to 2 times with short backoff.
            if (serverFailures < 2) {
              serverFailures++;
              await waitForResumeOrTimeout(800 * serverFailures, ac.signal);
              continue;
            }
            break;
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
            trackPercents.set(track.id, 100);
            post({
              type: "track-progress",
              trackId: track.id,
              state: { phase: "failed", percent: 0, error: msg },
            });
            post({
              type: "track-failed",
              trackId: track.id,
              title: track.title,
              artist: track.artist,
              error: msg,
            });
            emitOverallProgress(true);
            await persistJob();
            return;
          }

          retainedBytes += downloaded.bytes.byteLength;
          completedIds.add(track.id);
          trackPercents.set(track.id, 100);
          emitOverallProgress(true);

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
          trackPercents.set(track.id, 100);
          post({
            type: "track-progress",
            trackId: track.id,
            state: { phase: "failed", percent: 0, error: lastError },
          });
          post({
            type: "track-failed",
            trackId: track.id,
            title: track.title,
            artist: track.artist,
            error: lastError,
          });
          emitOverallProgress(true);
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
    post({
      type: "overall-progress",
      percent: 99,
      title: "Packing ZIP · 99%",
      subtitle: collectionTitle || "Listen",
    });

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
    wakeResumeWaiters();
    return;
  }
  if (msg.type === "visibility") {
    pageHidden = msg.hidden;
    if (!msg.hidden) wakeResumeWaiters();
    return;
  }
  if (msg.type === "online") {
    wakeResumeWaiters();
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
