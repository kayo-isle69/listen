"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  AlertCircle,
  Archive,
  Check,
  CheckCircle2,
  Disc3,
  Download,
  ListMusic,
  Loader2,
  Music2,
  Play,
  RotateCcw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import {
  clearActiveJob,
  clearPendingZip,
  clearStoredTracks,
  getActiveJob,
  getPendingZip,
  type StoredBatchJob,
  type StoredPendingZip,
} from "@/lib/client/bg-db";
import {
  BackgroundKeepAlive,
  isRunningInAndroidApp,
  notifyWithSound,
  saveBytesSmart,
} from "@/lib/client/bg-keepalive";
import Link from "next/link";
import type {
  WorkerInboundMessage,
  WorkerOutboundMessage,
} from "@/lib/client/batch-worker";
import {
  downloadTrackFile,
  formatDuration,
  type TrackProgressState,
} from "@/lib/client/downloader";
import {
  MAX_ZIP_BATCH,
  type AudioQuality,
  type InputMode,
  type ResolveResponse,
  type TrackItem,
} from "@/lib/types";
import { inferModeFromParsed, parseMusicUrl } from "@/lib/url-parser";

const QUALITIES: AudioQuality[] = ["128", "256", "320"];

export function ListenStudio() {
  const [mode, setMode] = useState<InputMode>("single");
  const [urlInput, setUrlInput] = useState("");
  const [quality, setQuality] = useState<AudioQuality>("320");

  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [result, setResult] = useState<ResolveResponse | null>(null);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [filterQuery, setFilterQuery] = useState("");
  const [trackStates, setTrackStates] = useState<
    Record<string, TrackProgressState>
  >({});

  const [batchRunning, setBatchRunning] = useState(false);
  const [packingZip, setPackingZip] = useState(false);
  const [overallPct, setOverallPct] = useState(0);
  const inAndroidApp = useSyncExternalStore(
    () => () => {},
    () => isRunningInAndroidApp(),
    () => false
  );
  const [batchNotice, setBatchNotice] = useState<string | null>(null);
  const [pendingZip, setPendingZip] = useState<StoredPendingZip | null>(null);
  const [resumableJob, setResumableJob] = useState<StoredBatchJob | null>(null);

  const workerRef = useRef<Worker | null>(null);
  const resolveAbortRef = useRef<AbortController | null>(null);
  const keepAliveRef = useRef<BackgroundKeepAlive | null>(null);
  const pendingAutoSaveRef = useRef<StoredPendingZip | null>(null);
  const activeRunIdRef = useRef(0);
  const batchMetaRef = useRef<{ total: number; done: number; title: string }>({
    total: 0,
    done: 0,
    title: "Listen",
  });

  // Register PWA service worker + restore any pending background ZIP or interrupted batch from IndexedDB.
  useEffect(() => {
    const keepAlive = new BackgroundKeepAlive();
    keepAliveRef.current = keepAlive;

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }

    let mounted = true;
    void (async () => {
      try {
        const [savedZip, savedJob] = await Promise.all([
          getPendingZip(),
          getActiveJob(),
        ]);
        if (!mounted) return;
        if (savedZip) setPendingZip(savedZip);
        if (savedJob && savedJob.tracks.length > 0) {
          setResumableJob(savedJob);
        }
      } catch {
        // IndexedDB unavailable in strict private mode; degrade cleanly.
      }
    })();

    const onVisChange = () => {
      const hidden = document.visibilityState === "hidden";
      if (workerRef.current) {
        const visMsg: WorkerInboundMessage = { type: "visibility", hidden };
        workerRef.current.postMessage(visMsg);
      }
      if (!hidden && pendingAutoSaveRef.current) {
        const ready = pendingAutoSaveRef.current;
        pendingAutoSaveRef.current = null;
        saveBytesSmart(
          new Uint8Array(ready.bytes),
          ready.filename,
          "application/zip"
        );
      }
    };
    const onOnline = () => {
      if (workerRef.current) {
        const msg: WorkerInboundMessage = { type: "online" };
        workerRef.current.postMessage(msg);
      }
    };
    document.addEventListener("visibilitychange", onVisChange);
    window.addEventListener("online", onOnline);

    return () => {
      mounted = false;
      document.removeEventListener("visibilitychange", onVisChange);
      window.removeEventListener("online", onOnline);
      workerRef.current?.terminate();
      workerRef.current = null;
      keepAlive.dispose();
    };
  }, []);

  const parsed = useMemo(
    () => (urlInput.trim() ? parseMusicUrl(urlInput, mode) : null),
    [urlInput, mode]
  );

  const filteredTracks = useMemo(() => {
    if (!result) return [];
    const q = filterQuery.trim().toLowerCase();
    if (!q) return result.tracks;
    return result.tracks.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q)
    );
  }, [result, filterQuery]);

  const selectedTracks = useMemo(() => {
    if (!result) return [];
    return result.tracks.filter((t) => selectedIds.has(t.id));
  }, [result, selectedIds]);

  const failedTracks = useMemo(() => {
    if (!result) return [];
    return result.tracks.filter((t) => trackStates[t.id]?.phase === "failed");
  }, [result, trackStates]);

  function stopActiveWorker() {
    activeRunIdRef.current++;
    if (workerRef.current) {
      const cancelMsg: WorkerInboundMessage = { type: "cancel" };
      workerRef.current.postMessage(cancelMsg);
      workerRef.current.terminate();
      workerRef.current = null;
    }
    keepAliveRef.current?.stop();
    pendingAutoSaveRef.current = null;
    setBatchRunning(false);
    setPackingZip(false);
  }

  function handleUrlChange(next: string) {
    if (resolveAbortRef.current) {
      resolveAbortRef.current.abort();
      resolveAbortRef.current = null;
      setResolving(false);
    }
    setUrlInput(next);
    setResolveError(null);
    const detected = parseMusicUrl(next);
    const inferred = inferModeFromParsed(detected);
    if (inferred) setMode(inferred);
  }

  function clearInput() {
    resolveAbortRef.current?.abort();
    resolveAbortRef.current = null;
    setResolving(false);
    stopActiveWorker();
    setUrlInput("");
    setResolveError(null);
    setResult(null);
    setSelectedIds(new Set());
    setTrackStates({});
    setFilterQuery("");
    setBatchNotice(null);
  }

  async function handleResolve(e?: React.FormEvent) {
    e?.preventDefault();
    if (!parsed?.ok) {
      setResolveError(
        parsed?.error || "Paste a valid YouTube or Spotify link."
      );
      return;
    }

    resolveAbortRef.current?.abort();
    const resolveAc = new AbortController();
    resolveAbortRef.current = resolveAc;

    stopActiveWorker();
    setResolving(true);
    setResolveError(null);
    setBatchNotice(null);
    setTrackStates({});
    setFilterQuery("");

    try {
      const res = await fetch("/api/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: urlInput.trim(), mode }),
        signal: resolveAc.signal,
      });
      const data = (await res.json()) as ResolveResponse & { error?: string };
      if (resolveAc.signal.aborted || resolveAbortRef.current !== resolveAc) {
        return;
      }
      if (!res.ok) {
        throw new Error(data.error || `Failed to load link (HTTP ${res.status})`);
      }

      setResult(data);
      setMode(data.mode);
      const initialSelected = new Set(
        data.tracks.slice(0, MAX_ZIP_BATCH).map((t) => t.id)
      );
      setSelectedIds(initialSelected);
    } catch (err) {
      if (resolveAc.signal.aborted || resolveAbortRef.current !== resolveAc) {
        return;
      }
      setResult(null);
      setResolveError(
        err instanceof Error ? err.message : "Could not load link."
      );
    } finally {
      if (resolveAbortRef.current === resolveAc) {
        resolveAbortRef.current = null;
        setResolving(false);
      }
    }
  }

  function toggleTrack(id: string) {
    if (batchRunning) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else if (next.size < MAX_ZIP_BATCH) {
        next.add(id);
      }
      return next;
    });
  }

  function selectFirstBatch() {
    if (!result || batchRunning) return;
    setSelectedIds(
      new Set(result.tracks.slice(0, MAX_ZIP_BATCH).map((t) => t.id))
    );
  }

  function clearSelection() {
    if (batchRunning) return;
    setSelectedIds(new Set());
  }

  async function handleSingleDownload(track: TrackItem) {
    const current = trackStates[track.id];
    if (
      current?.phase === "matching" ||
      current?.phase === "downloading" ||
      current?.phase === "tagging"
    ) {
      return;
    }

    setBatchNotice(null);
    void keepAliveRef.current?.start(
      `Downloading · 0%`,
      track.title || "Listen",
      0
    );
    try {
      const file = await downloadTrackFile(track, quality, {
        collectionTitle: result?.collectionTitle,
        onProgress: (state) => {
          setTrackStates((prev) => ({ ...prev, [track.id]: state }));
          keepAliveRef.current?.updateProgress(
            state.percent,
            `Downloading · ${state.percent}%`,
            track.title || "Listen"
          );
        },
      });
      saveBytesSmart(file.bytes, file.filename, file.mimeType);
      notifyWithSound("Song Saved", file.filename, false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Download failed.";
      setTrackStates((prev) => ({
        ...prev,
        [track.id]: {
          phase: "failed",
          percent: 0,
          error: msg,
        },
      }));
      notifyWithSound(`Song failed: ${track.title}`, msg, true);
    } finally {
      if (!batchRunning) {
        keepAliveRef.current?.stop();
      }
    }
  }

  async function startWorkerZipBatch(
    tracksToFetch: TrackItem[],
    collectionTitle: string,
    batchQuality: AudioQuality,
    resume = false
  ) {
    if (tracksToFetch.length === 0 || batchRunning) return;

    const batch = tracksToFetch.slice(0, MAX_ZIP_BATCH);
    const overflowCount = tracksToFetch.length - batch.length;

    const runId = ++activeRunIdRef.current;
    setBatchRunning(true);
    setPackingZip(false);
    setOverallPct(0);
    setBatchNotice(null);
    setResumableJob(null);
    pendingAutoSaveRef.current = null;

    if (!resume) {
      setTrackStates((prev) => {
        const next = { ...prev };
        for (const t of batch) {
          next[t.id] = { phase: "idle", percent: 0 };
        }
        return next;
      });
    }

    batchMetaRef.current = {
      total: batch.length,
      done: 0,
      title: collectionTitle || "Listen Playlist",
    };

    // Request notification permission softly on first batch click (non-blocking).
    if (
      typeof window !== "undefined" &&
      "Notification" in window &&
      Notification.permission === "default"
    ) {
      void Notification.requestPermission().catch(() => {});
    }

    await keepAliveRef.current?.start(
      "Downloading · 0%",
      collectionTitle || "Listen",
      0
    );

    const worker = new Worker(
      new URL("@/lib/client/batch-worker.ts", import.meta.url),
      { type: "module" }
    );
    workerRef.current = worker;

    // Sync initial visibility state with worker.
    worker.postMessage({
      type: "visibility",
      hidden: document.visibilityState === "hidden",
    } satisfies WorkerInboundMessage);

    worker.onmessage = async (event: MessageEvent<WorkerOutboundMessage>) => {
      if (activeRunIdRef.current !== runId) return;
      const msg = event.data;

      if (msg.type === "overall-progress") {
        // Update native Android notification / MediaSession immediately without waiting on React.
        keepAliveRef.current?.updateProgress(
          msg.percent,
          msg.title,
          msg.subtitle
        );
        setOverallPct(msg.percent);
        return;
      }

      if (msg.type === "track-progress") {
        setTrackStates((prev) => ({ ...prev, [msg.trackId]: msg.state }));
        return;
      }

      if (msg.type === "track-failed") {
        notifyWithSound(
          `Song failed: ${msg.title}`,
          msg.error || "Could not download this song.",
          true
        );
        return;
      }

      if (msg.type === "packing") {
        setPackingZip(true);
        setOverallPct(99);
        keepAliveRef.current?.updateProgress(
          99,
          "Packing ZIP · 99%",
          batchMetaRef.current.title
        );
        return;
      }

      if (msg.type === "complete") {
        worker.terminate();
        if (workerRef.current === worker) workerRef.current = null;
        setPackingZip(false);
        setBatchRunning(false);
        setOverallPct(100);
        keepAliveRef.current?.stop();

        const storedZip = await getPendingZip().catch(() => null);
        if (activeRunIdRef.current !== runId) return;

        if (storedZip) {
          setPendingZip(storedZip);
          if (
            document.visibilityState === "visible" ||
            isRunningInAndroidApp()
          ) {
            saveBytesSmart(
              new Uint8Array(storedZip.bytes),
              storedZip.filename,
              "application/zip"
            );
          } else {
            pendingAutoSaveRef.current = storedZip;
          }
        }

        const totalFailed = msg.failedCount + overflowCount;
        notifyWithSound(
          totalFailed > 0
            ? `Playlist Finished (${msg.count} saved, ${totalFailed} failed)`
            : `Playlist Complete · ${msg.count} song${msg.count === 1 ? "" : "s"}`,
          isRunningInAndroidApp()
            ? `Saved ${msg.filename} to Downloads/Listen`
            : `${msg.filename} is ready to save.`,
          false
        );

        if (msg.budgetReached) {
          setBatchNotice(
            `Browser 250 MB ZIP cap reached: packed ${msg.count} songs into ${msg.filename}. Click Retry Failed for the rest.`
          );
        } else if (totalFailed > 0) {
          setBatchNotice(
            `Ready: ${msg.count} of ${batch.length} songs in ${msg.filename}. ${totalFailed} track(s) remaining — click Retry Failed.`
          );
        } else {
          setBatchNotice(
            `Ready: ${msg.count} song${msg.count === 1 ? "" : "s"} in ${msg.filename}.`
          );
        }
        return;
      }

      if (msg.type === "cancelled") {
        worker.terminate();
        if (workerRef.current === worker) workerRef.current = null;
        setPackingZip(false);
        setBatchRunning(false);
        setOverallPct(0);
        keepAliveRef.current?.stop();
        setBatchNotice("Batch download cancelled.");
        return;
      }

      if (msg.type === "error") {
        worker.terminate();
        if (workerRef.current === worker) workerRef.current = null;
        setPackingZip(false);
        setBatchRunning(false);
        setOverallPct(0);
        keepAliveRef.current?.stop();
        setBatchNotice(msg.message);
        notifyWithSound("Playlist Download Failed", msg.message, true);
      }
    };

    worker.onerror = () => {
      if (activeRunIdRef.current !== runId) return;
      worker.terminate();
      if (workerRef.current === worker) workerRef.current = null;
      setPackingZip(false);
      setBatchRunning(false);
      keepAliveRef.current?.stop();
      setBatchNotice("Background worker hit an unexpected error. Try again.");
    };

    const startMsg: WorkerInboundMessage = {
      type: "start",
      tracks: batch,
      quality: batchQuality,
      collectionTitle,
      resume,
    };
    worker.postMessage(startMsg);
  }

  function runZipDownload(tracksToFetch: TrackItem[]) {
    if (!result) return;
    void startWorkerZipBatch(
      tracksToFetch,
      result.collectionTitle || "listen-playlist",
      quality,
      false
    );
  }

  function handleResumeInterruptedJob() {
    if (!resumableJob || batchRunning) return;
    const job = resumableJob;
    setResult({
      mode: "playlist",
      platform: job.tracks[0]?.sourcePlatform ?? "youtube",
      collectionTitle: job.collectionTitle,
      collectionCoverUrl: job.tracks[0]?.thumbnailUrl,
      totalTracks: job.tracks.length,
      tracks: job.tracks,
    });
    setMode("playlist");
    setQuality(job.quality);
    setSelectedIds(new Set(job.tracks.map((t) => t.id)));

    const restoredStates: Record<string, TrackProgressState> = {};
    for (const id of job.completedIds) {
      restoredStates[id] = { phase: "done", percent: 100 };
    }
    setTrackStates(restoredStates);

    void startWorkerZipBatch(job.tracks, job.collectionTitle, job.quality, true);
  }

  async function dismissResumableJob() {
    setResumableJob(null);
    await Promise.all([
      clearActiveJob().catch(() => {}),
      clearStoredTracks().catch(() => {}),
    ]);
  }

  async function dismissPendingZip() {
    setPendingZip(null);
    pendingAutoSaveRef.current = null;
    await clearPendingZip().catch(() => {});
  }

  function cancelBatch() {
    stopActiveWorker();
    void clearActiveJob().catch(() => {});
    void clearStoredTracks().catch(() => {});
    setBatchNotice("Batch download cancelled.");
  }

  const batchProgress = useMemo(() => {
    if (!result || selectedTracks.length === 0) return { done: 0, pct: 0 };
    let totalPct = 0;
    let done = 0;
    for (const t of selectedTracks) {
      const s = trackStates[t.id];
      if (!s) continue;
      if (s.phase === "done" || s.phase === "failed") {
        done++;
        totalPct += 100;
      } else {
        totalPct += s.percent;
      }
    }
    return {
      done,
      pct: Math.round(totalPct / selectedTracks.length),
    };
  }, [result, selectedTracks, trackStates]);

  return (
    <div className="flex flex-1 flex-col items-center px-4 pt-8 pb-28 sm:px-6 sm:pt-12">
      <div className="w-full max-w-3xl space-y-6">
        {/* Top studio bar */}
        <header className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-accent text-black shadow-[0_0_28px_rgba(30,215,96,0.32)]">
              <Disc3 className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-ink">
                Listen
              </h1>
              <p className="text-xs text-ink-muted">
                YouTube &amp; Spotify &rarr; Tagged Audio &amp; ZIP
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 text-[11px] font-mono text-ink-secondary">
            {!inAndroidApp && (
              <Link
                href="/"
                className="rounded-full border border-hairline bg-surface-1 px-3 py-1 hover:border-hairline-strong hover:text-ink transition-colors"
              >
                Home / APK
              </Link>
            )}
            <span className="hidden sm:inline-flex rounded-full border border-hairline bg-surface-1 px-2.5 py-1 text-accent">
              Browser ZIP
            </span>
          </div>
        </header>

        {/* Background-completed ZIP recovery banner */}
        {pendingZip && !batchRunning && (
          <div className="rounded-2xl border border-accent/40 bg-accent/10 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <CheckCircle2 className="h-5 w-5 text-accent shrink-0" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-ink truncate">
                  ZIP Ready: {pendingZip.filename}
                </p>
                <p className="text-xs text-ink-secondary">
                  {pendingZip.count} song{pendingZip.count === 1 ? "" : "s"}{" "}
                  stored locally &middot;{" "}
                  {(pendingZip.bytes.byteLength / (1024 * 1024)).toFixed(1)} MB
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() =>
                  saveBytesSmart(
                    new Uint8Array(pendingZip.bytes),
                    pendingZip.filename,
                    "application/zip"
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-1.5 text-xs font-semibold text-black hover:bg-accent-hover"
              >
                <Download className="h-3.5 w-3.5" />
                Save ZIP
              </button>
              <button
                type="button"
                onClick={() => void dismissPendingZip()}
                aria-label="Dismiss saved ZIP"
                className="rounded-full p-1.5 text-ink-secondary hover:bg-surface-2 hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* Interrupted background batch resume banner */}
        {resumableJob && !batchRunning && (
          <div className="rounded-2xl border border-info/40 bg-info/10 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-ink truncate">
                Unfinished batch: {resumableJob.collectionTitle}
              </p>
              <p className="text-xs text-ink-secondary">
                {resumableJob.completedIds.length} of{" "}
                {resumableJob.tracks.length} songs already saved — resume
                without re-downloading.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleResumeInterruptedJob}
                className="inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-1.5 text-xs font-semibold text-black hover:bg-accent-hover"
              >
                <Play className="h-3.5 w-3.5" />
                Resume Batch
              </button>
              <button
                type="button"
                onClick={() => void dismissResumableJob()}
                className="rounded-full border border-hairline bg-surface-1 px-3 py-1.5 text-xs text-ink-secondary hover:text-ink"
              >
                Discard
              </button>
            </div>
          </div>
        )}

        {/* Link command panel */}
        <form
          onSubmit={handleResolve}
          className="rounded-2xl border border-hairline bg-surface-1 p-5 sm:p-6 shadow-[0_12px_32px_rgba(0,0,0,0.45)] space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              role="tablist"
              aria-label="Download mode"
              className="inline-flex rounded-full border border-hairline bg-surface-2 p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === "single"}
                onClick={() => setMode("single")}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors ${
                  mode === "single"
                    ? "bg-accent text-black font-semibold"
                    : "text-ink-secondary hover:text-ink"
                }`}
              >
                <Music2 className="h-3.5 w-3.5" />
                Single Song
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "playlist"}
                onClick={() => setMode("playlist")}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors ${
                  mode === "playlist"
                    ? "bg-accent text-black font-semibold"
                    : "text-ink-secondary hover:text-ink"
                }`}
              >
                <ListMusic className="h-3.5 w-3.5" />
                Playlist &rarr; ZIP
              </button>
            </div>

            <div className="flex items-center gap-1.5" aria-label="Audio quality">
              <span className="text-[11px] font-mono text-ink-muted mr-1">
                QUALITY
              </span>
              {QUALITIES.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => setQuality(q)}
                  disabled={batchRunning}
                  className={`rounded-full border px-2.5 py-1 font-mono text-[11px] transition-colors ${
                    quality === q
                      ? "border-accent/60 bg-accent/15 text-accent"
                      : "border-hairline bg-surface-2 text-ink-secondary hover:border-hairline-strong"
                  }`}
                >
                  {q}k
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <input
                id="music-url"
                type="text"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                value={urlInput}
                onChange={(e) => handleUrlChange(e.target.value)}
                placeholder={
                  mode === "single"
                    ? "Paste a YouTube, YouTube Music, or Spotify track link..."
                    : "Paste a YouTube or Spotify playlist / album link..."
                }
                className="w-full rounded-xl border border-hairline bg-canvas pl-4 pr-9 py-3 text-sm text-ink placeholder:text-ink-muted outline-none transition-colors focus:border-accent/70"
              />
              {urlInput && (
                <button
                  type="button"
                  onClick={clearInput}
                  aria-label="Clear link"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1 text-ink-muted hover:bg-surface-2 hover:text-ink"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            <button
              type="submit"
              disabled={resolving || !parsed?.ok || batchRunning}
              className="inline-flex items-center justify-center gap-2 rounded-full bg-accent px-6 py-3 text-sm font-semibold text-black transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-40 shrink-0"
            >
              {resolving ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Loading...
                </>
              ) : mode === "single" ? (
                "Fetch Song"
              ) : (
                "Load Playlist"
              )}
            </button>
          </div>

          {/* Live URL status / error */}
          <div className="min-h-5 flex flex-wrap items-center gap-2 text-xs">
            {resolveError ? (
              <span className="inline-flex items-center gap-1.5 text-error">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                {resolveError}
              </span>
            ) : parsed?.ok ? (
              <>
                <span className="rounded-full bg-accent/15 px-2.5 py-0.5 font-mono text-[11px] text-accent uppercase">
                  {parsed.platform} &middot; {parsed.kind}
                </span>
                <span className="truncate font-mono text-ink-muted max-w-md">
                  {parsed.canonicalUrl}
                </span>
              </>
            ) : parsed && !parsed.ok ? (
              <span className="text-error">{parsed.error}</span>
            ) : (
              <span className="text-ink-muted">
                Keep the browser open in the background — downloads run in a
                worker and auto-save when you return.
              </span>
            )}
          </div>
        </form>

        {/* Single Track Card */}
        {result && result.mode === "single" && result.tracks[0] && (
          <SingleTrackCard
            track={result.tracks[0]}
            quality={quality}
            state={trackStates[result.tracks[0].id]}
            onDownload={() => handleSingleDownload(result.tracks[0])}
          />
        )}

        {/* Playlist Preview & Tracklist */}
        {result && result.mode === "playlist" && (
          <section className="rounded-2xl border border-hairline bg-surface-1 overflow-hidden shadow-[0_12px_32px_rgba(0,0,0,0.45)]">
            {/* Playlist header */}
            <div className="p-5 sm:p-6 border-b border-hairline flex flex-col sm:flex-row gap-4 sm:items-center justify-between">
              <div className="flex items-center gap-4 min-w-0">
                <CoverThumb
                  src={result.collectionCoverUrl}
                  alt={result.collectionTitle || "Playlist cover"}
                  size="lg"
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="rounded-full bg-surface-2 border border-hairline px-2 py-0.5 font-mono text-[10px] uppercase text-ink-secondary">
                      {result.platform}
                    </span>
                    <span className="font-mono text-xs text-ink-muted tabular-nums">
                      {result.totalTracks} track
                      {result.totalTracks === 1 ? "" : "s"}
                    </span>
                  </div>
                  <h2 className="text-lg font-semibold tracking-tight text-ink truncate">
                    {result.collectionTitle || "Playlist"}
                  </h2>
                  {result.collectionAuthor && (
                    <p className="text-xs text-ink-secondary truncate">
                      {result.collectionAuthor}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={selectFirstBatch}
                  disabled={batchRunning}
                  className="rounded-full border border-hairline bg-surface-2 px-3 py-1.5 text-xs text-ink-secondary hover:border-hairline-strong hover:text-ink disabled:opacity-40"
                >
                  {result.totalTracks > MAX_ZIP_BATCH
                    ? `Select First ${MAX_ZIP_BATCH}`
                    : "Select All"}
                </button>
                <button
                  type="button"
                  onClick={clearSelection}
                  disabled={batchRunning || selectedIds.size === 0}
                  className="rounded-full border border-hairline bg-surface-2 px-3 py-1.5 text-xs text-ink-secondary hover:border-hairline-strong hover:text-ink disabled:opacity-40"
                >
                  Clear
                </button>
              </div>
            </div>

            {/* Warnings & Filter bar */}
            <div className="px-5 py-3 border-b border-hairline bg-surface-2/40 flex flex-wrap items-center justify-between gap-3">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="h-3.5 w-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={filterQuery}
                  onChange={(e) => setFilterQuery(e.target.value)}
                  placeholder="Filter songs or artists..."
                  className="w-full rounded-lg border border-hairline bg-canvas pl-8 pr-3 py-1.5 text-xs text-ink placeholder:text-ink-muted outline-none focus:border-hairline-strong"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-mono tabular-nums text-ink-secondary">
                  <strong className="text-ink">{selectedIds.size}</strong> /{" "}
                  {Math.min(result.totalTracks, MAX_ZIP_BATCH)} selected
                </span>
                {(result.totalTracks > MAX_ZIP_BATCH || result.truncated) && (
                  <span className="rounded-full bg-warn/15 px-2.5 py-0.5 text-[11px] text-warn">
                    {result.truncated
                      ? "Showing first tracks (source limit) · 50 max per ZIP"
                      : `Max ${MAX_ZIP_BATCH} per ZIP batch`}
                  </span>
                )}
              </div>
            </div>

            {/* Batch status notice */}
            {batchNotice && (
              <div className="px-5 py-3 border-b border-hairline bg-surface-2/70 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-ink-secondary">{batchNotice}</span>
                <div className="flex items-center gap-2">
                  {pendingZip && (
                    <button
                      type="button"
                      onClick={() =>
                        saveBytesSmart(
                          new Uint8Array(pendingZip.bytes),
                          pendingZip.filename,
                          "application/zip"
                        )
                      }
                      className="rounded-full border border-hairline bg-surface-1 px-3 py-1 font-medium text-ink hover:border-hairline-strong"
                    >
                      Save ZIP Again
                    </button>
                  )}
                  {failedTracks.length > 0 && !batchRunning && (
                    <button
                      type="button"
                      onClick={() => runZipDownload(failedTracks)}
                      className="inline-flex items-center gap-1 rounded-full bg-error/15 border border-error/40 px-3 py-1 font-medium text-error hover:bg-error/25"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Retry Failed ({failedTracks.length})
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Track list rows */}
            <ul className="divide-y divide-hairline/70 max-h-[540px] overflow-y-auto">
              {filteredTracks.map((track, visibleIdx) => {
                const originalIdx = result.tracks.indexOf(track);
                const checked = selectedIds.has(track.id);
                const limitReached =
                  !checked && selectedIds.size >= MAX_ZIP_BATCH;
                const state = trackStates[track.id];

                return (
                  <li
                    key={track.id}
                    className={`group flex items-center gap-3 px-4 sm:px-5 py-3 transition-colors ${
                      checked ? "bg-surface-1" : "bg-canvas/40 opacity-75"
                    } hover:bg-surface-2/70`}
                  >
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={checked}
                      aria-label={`Select ${track.title}`}
                      disabled={batchRunning || limitReached}
                      onClick={() => toggleTrack(track.id)}
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition-colors ${
                        checked
                          ? "border-accent bg-accent text-black"
                          : "border-hairline-strong bg-canvas hover:border-ink-secondary"
                      } disabled:opacity-35 disabled:cursor-not-allowed`}
                    >
                      {checked && <Check className="h-3.5 w-3.5 stroke-[3]" />}
                    </button>

                    <span className="w-6 shrink-0 text-right font-mono text-[11px] text-ink-muted tabular-nums">
                      {String(
                        (originalIdx >= 0 ? originalIdx : visibleIdx) + 1
                      ).padStart(2, "0")}
                    </span>

                    <CoverThumb
                      src={track.thumbnailUrl}
                      alt={track.title}
                      size="sm"
                    />

                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-ink">
                        {track.title}
                      </p>
                      <div className="flex items-center gap-2 text-xs text-ink-secondary">
                        <span className="truncate">{track.artist}</span>
                        {state?.format && state.phase === "done" && (
                          <span className="shrink-0 rounded bg-accent/15 px-1.5 py-0.2 font-mono text-[10px] uppercase text-accent">
                            {state.format}
                          </span>
                        )}
                      </div>

                      {state && state.phase !== "idle" && (
                        <TrackStatusLine state={state} />
                      )}
                    </div>

                    <span className="hidden sm:block shrink-0 font-mono text-xs text-ink-muted tabular-nums">
                      {formatDuration(track.durationSec)}
                    </span>

                    <button
                      type="button"
                      onClick={() => handleSingleDownload(track)}
                      disabled={
                        batchRunning ||
                        state?.phase === "matching" ||
                        state?.phase === "downloading" ||
                        state?.phase === "tagging"
                      }
                      title="Download this song"
                      aria-label={`Download ${track.title}`}
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-hairline bg-surface-2 text-ink-secondary transition-colors hover:border-accent/60 hover:text-accent disabled:opacity-35"
                    >
                      {state?.phase === "downloading" ||
                      state?.phase === "matching" ||
                      state?.phase === "tagging" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                      ) : state?.phase === "done" ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-accent" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </li>
                );
              })}

              {filteredTracks.length === 0 && (
                <li className="px-6 py-10 text-center text-xs text-ink-muted">
                  No tracks match &ldquo;{filterQuery}&rdquo;.
                </li>
              )}
            </ul>
          </section>
        )}

        {/* Empty-state helper cards */}
        {!result && !resolving && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="rounded-xl border border-hairline bg-surface-1/70 p-4 space-y-1.5">
              <div className="flex items-center gap-2 text-ink font-medium">
                <Sparkles className="h-3.5 w-3.5 text-accent" />
                YouTube &amp; Spotify
              </div>
              <p className="text-ink-muted leading-relaxed">
                Paste any YouTube video, playlist, or Spotify song/album/playlist
                — Spotify tracks auto-match to YouTube audio.
              </p>
            </div>
            <div className="rounded-xl border border-hairline bg-surface-1/70 p-4 space-y-1.5">
              <div className="flex items-center gap-2 text-ink font-medium">
                <Archive className="h-3.5 w-3.5 text-accent" />
                Background Worker ZIP
              </div>
              <p className="text-ink-muted leading-relaxed">
                Keeps downloading in a Web Worker &amp; saves progress to
                IndexedDB while you switch tabs or apps.
              </p>
            </div>
            <div className="rounded-xl border border-hairline bg-surface-1/70 p-4 space-y-1.5">
              <div className="flex items-center gap-2 text-ink font-medium">
                <Music2 className="h-3.5 w-3.5 text-accent" />
                Tagged &amp; Resilient
              </div>
              <p className="text-ink-muted leading-relaxed">
                Embeds ID3 tags &amp; cover art on MP3s, and falls back smoothly
                to universal M4A/WebM when needed.
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Sticky Bottom Action Dock for Playlists */}
      {result && result.mode === "playlist" && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-hairline bg-surface-1/95 backdrop-blur-md">
          <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="truncate font-medium text-ink">
                  {packingZip
                    ? "Packing ZIP archive..."
                    : batchRunning
                      ? `Downloading · ${Math.max(overallPct, batchProgress.pct)}%`
                      : `${selectedTracks.length} song${selectedTracks.length === 1 ? "" : "s"} selected`}
                </span>
                {batchRunning && (
                  <span className="font-mono text-accent tabular-nums">
                    {Math.max(overallPct, batchProgress.pct)}%
                  </span>
                )}
              </div>

              {batchRunning ? (
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
                  <div
                    className="h-full rounded-full bg-accent transition-all duration-200"
                    style={{
                      width: `${Math.max(4, Math.max(overallPct, batchProgress.pct))}%`,
                    }}
                  />
                </div>
              ) : (
                <p className="truncate text-[11px] text-ink-muted">
                  {pendingZip?.nativeFallbackUsed
                    ? "Saved using native M4A/WebM fallback · safe to switch apps while downloading"
                    : `MP3 ${quality}kbps target · background worker + IndexedDB resume`}
                </p>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {batchRunning ? (
                <button
                  type="button"
                  onClick={cancelBatch}
                  className="rounded-full border border-hairline-strong bg-surface-2 px-4 py-2 text-xs font-medium text-ink hover:border-error/60 hover:text-error"
                >
                  Cancel
                </button>
              ) : (
                <button
                  type="button"
                  disabled={selectedTracks.length === 0}
                  onClick={() => runZipDownload(selectedTracks)}
                  className="inline-flex items-center gap-2 rounded-full bg-accent px-5 py-2.5 text-xs sm:text-sm font-semibold text-black shadow-[0_0_24px_rgba(30,215,96,0.28)] transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Archive className="h-4 w-4" />
                  Download ZIP ({selectedTracks.length})
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function SingleTrackCard({
  track,
  quality,
  state,
  onDownload,
}: {
  track: TrackItem;
  quality: AudioQuality;
  state?: TrackProgressState;
  onDownload: () => void;
}) {
  const busy =
    state?.phase === "matching" ||
    state?.phase === "downloading" ||
    state?.phase === "tagging";

  return (
    <section className="rounded-2xl border border-hairline bg-surface-1 p-5 sm:p-6 shadow-[0_12px_32px_rgba(0,0,0,0.45)] space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center gap-4 justify-between">
        <div className="flex items-center gap-4 min-w-0">
          <CoverThumb src={track.thumbnailUrl} alt={track.title} size="lg" />
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-surface-2 border border-hairline px-2 py-0.5 font-mono text-[10px] uppercase text-ink-secondary">
                {track.sourcePlatform}
              </span>
              {track.durationSec && (
                <span className="font-mono text-xs text-ink-muted tabular-nums">
                  {formatDuration(track.durationSec)}
                </span>
              )}
              {state?.format && state.phase === "done" && (
                <span className="rounded-full bg-accent/15 px-2 py-0.5 font-mono text-[10px] uppercase text-accent">
                  {state.format} &middot; {state.provider}
                </span>
              )}
            </div>
            <h2 className="text-lg font-semibold tracking-tight text-ink truncate">
              {track.title}
            </h2>
            <p className="text-sm text-ink-secondary truncate">{track.artist}</p>
          </div>
        </div>

        <button
          type="button"
          onClick={onDownload}
          disabled={busy}
          className="inline-flex items-center justify-center gap-2 rounded-full bg-accent px-6 py-3 text-sm font-semibold text-black shadow-[0_0_24px_rgba(30,215,96,0.28)] transition-colors hover:bg-accent-hover disabled:opacity-50 shrink-0"
        >
          {busy ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              {state?.phase === "matching"
                ? "Matching..."
                : state?.phase === "tagging"
                  ? "Tagging..."
                  : `${state?.percent ?? 0}%`}
            </>
          ) : state?.phase === "done" ? (
            <>
              <CheckCircle2 className="h-4 w-4" />
              Download Again
            </>
          ) : (
            <>
              <Download className="h-4 w-4" />
              Download ({quality}k)
            </>
          )}
        </button>
      </div>

      {state && state.phase !== "idle" && <TrackStatusLine state={state} />}
    </section>
  );
}

function TrackStatusLine({ state }: { state: TrackProgressState }) {
  if (state.phase === "failed") {
    return (
      <p className="mt-1 flex items-center gap-1.5 text-[11px] text-error">
        <AlertCircle className="h-3 w-3 shrink-0" />
        <span className="truncate">{state.error || "Failed to download"}</span>
      </p>
    );
  }

  if (state.phase === "done") {
    return (
      <p className="mt-1 text-[11px] text-accent">
        Ready &middot;{" "}
        {state.format === "mp3"
          ? "MP3 with ID3 tags"
          : `${(state.format || "audio").toUpperCase()} native stream`}
      </p>
    );
  }

  return (
    <div className="mt-1.5 flex items-center gap-2">
      <div className="h-1 flex-1 overflow-hidden rounded-full bg-surface-3">
        <div
          className="h-full rounded-full bg-accent transition-all duration-150"
          style={{ width: `${Math.max(8, state.percent)}%` }}
        />
      </div>
      <span className="font-mono text-[10px] text-ink-muted tabular-nums shrink-0">
        {state.phase === "matching"
          ? "Matching YT..."
          : state.phase === "tagging"
            ? "Tagging ID3..."
            : `${state.percent}%`}
      </span>
    </div>
  );
}

function CoverThumb({
  src,
  alt,
  size,
}: {
  src?: string;
  alt: string;
  size: "sm" | "lg";
}) {
  const dims = size === "lg" ? "h-18 w-18 rounded-xl" : "h-11 w-11 rounded-lg";
  if (!src) {
    return (
      <div
        className={`${dims} shrink-0 flex items-center justify-center bg-surface-2 border border-hairline text-ink-muted`}
      >
        <Music2 className={size === "lg" ? "h-7 w-7" : "h-4 w-4"} />
      </div>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      className={`${dims} shrink-0 object-cover bg-surface-2 border border-hairline/60`}
    />
  );
}
