import type { AudioProvider, AudioQuality, TrackItem } from "../types";

const DB_NAME = "listen-bg-store";
const DB_VERSION = 1;
const STORE_TRACKS = "tracks";
const STORE_META = "meta";

export interface StoredTrackEntry {
  trackId: string;
  filename: string;
  bytes: ArrayBuffer;
  format: "mp3" | "m4a" | "webm";
  provider: AudioProvider;
  mimeType: string;
  id3Tagged: boolean;
}

export interface StoredBatchJob {
  id: "active-job";
  collectionTitle: string;
  quality: AudioQuality;
  tracks: TrackItem[];
  completedIds: string[];
  failedMap: Record<string, string>;
  updatedAt: number;
}

export interface StoredPendingZip {
  id: "pending-zip";
  filename: string;
  bytes: ArrayBuffer;
  count: number;
  failedCount: number;
  nativeFallbackUsed: boolean;
  budgetReached: boolean;
  createdAt: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_TRACKS)) {
        db.createObjectStore(STORE_TRACKS, { keyPath: "trackId" });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
  });
}

function txPromise<T>(
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const req = fn(tx.objectStore(storeName));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error("IndexedDB error"));
        tx.oncomplete = () => db.close();
        tx.onerror = () => db.close();
        tx.onabort = () => db.close();
      })
  );
}

export async function putStoredTrack(entry: StoredTrackEntry): Promise<void> {
  await txPromise(STORE_TRACKS, "readwrite", (s) => s.put(entry));
}

export async function getAllStoredTracks(): Promise<StoredTrackEntry[]> {
  return txPromise<StoredTrackEntry[]>(STORE_TRACKS, "readonly", (s) =>
    s.getAll()
  );
}

export async function clearStoredTracks(): Promise<void> {
  await txPromise(STORE_TRACKS, "readwrite", (s) => s.clear());
}

export async function saveActiveJob(job: StoredBatchJob): Promise<void> {
  await txPromise(STORE_META, "readwrite", (s) => s.put(job));
}

export async function getActiveJob(): Promise<StoredBatchJob | null> {
  const res = await txPromise<StoredBatchJob | undefined>(
    STORE_META,
    "readonly",
    (s) => s.get("active-job")
  );
  return res ?? null;
}

export async function clearActiveJob(): Promise<void> {
  await txPromise(STORE_META, "readwrite", (s) => s.delete("active-job"));
}

export async function savePendingZip(zip: StoredPendingZip): Promise<void> {
  await txPromise(STORE_META, "readwrite", (s) => s.put(zip));
}

export async function getPendingZip(): Promise<StoredPendingZip | null> {
  const res = await txPromise<StoredPendingZip | undefined>(
    STORE_META,
    "readonly",
    (s) => s.get("pending-zip")
  );
  return res ?? null;
}

export async function clearPendingZip(): Promise<void> {
  await txPromise(STORE_META, "readwrite", (s) => s.delete("pending-zip"));
}
