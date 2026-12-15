/**
 * Keeps browser tabs & mobile WebViews alive during background playlist downloads using:
 * 1. Screen Wake Lock API (when supported & visible)
 * 2. Silent looping WAV <audio> + MediaSession metadata (prevents mobile Chrome from freezing background workers)
 * 3. Native AndroidListen bridge (when running inside the Listen Android APK)
 */

interface AndroidListenBridge {
  setDownloading?: (
    active: boolean,
    percent: number,
    title: string,
    subtitle: string
  ) => void;
  updateProgress?: (percent: number, title: string, subtitle: string) => void;
  notifyAlert?: (title: string, body: string, isError: boolean) => void;
  beginFileSave?: (id: string, filename: string, mimeType: string) => boolean;
  appendFileChunk?: (id: string, base64Chunk: string) => boolean;
  finishFileSave?: (id: string) => boolean;
}

declare global {
  interface Window {
    AndroidListen?: AndroidListenBridge;
  }
}

export function getAndroidBridge(): AndroidListenBridge | null {
  if (typeof window === "undefined") return null;
  return window.AndroidListen ?? null;
}

export function isRunningInAndroidApp(): boolean {
  return getAndroidBridge() !== null;
}

/** Generate a tiny 1-second silent 8kHz mono PCM WAV Blob URL (zero network requests). */
function createSilentWavUrl(): string {
  const sampleRate = 8000;
  const numSamples = sampleRate;
  const dataSize = numSamples * 2;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);
  return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
}

function playBrowserChime(isError: boolean): void {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(isError ? 330 : 660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(
      isError ? 220 : 880,
      ctx.currentTime + 0.16
    );
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.26);
    setTimeout(() => void ctx.close().catch(() => {}), 400);
  } catch {
    // AudioContext may be blocked if tab is backgrounded; ignore cleanly.
  }
}

export class BackgroundKeepAlive {
  private audioEl: HTMLAudioElement | null = null;
  private audioUrl: string | null = null;
  private wakeLock: WakeLockSentinel | null = null;
  private active = false;
  private onVisChange: (() => void) | null = null;

  async start(title: string, subtitle: string, percent = 0): Promise<void> {
    this.active = true;

    // 1. Native Android APK foreground service (if inside the Android app)
    getAndroidBridge()?.setDownloading?.(true, percent, title, subtitle);

    // 2. Silent looping audio + MediaSession so mobile browsers keep the tab & worker alive
    if (typeof document !== "undefined") {
      try {
        if (!this.audioUrl) this.audioUrl = createSilentWavUrl();
        if (!this.audioEl) {
          const el = new Audio(this.audioUrl);
          el.loop = true;
          el.volume = 0.001;
          el.setAttribute("playsinline", "true");
          this.audioEl = el;
        }
        await this.audioEl.play();
      } catch {
        // Autoplay may be blocked if not triggered by user gesture; non-fatal.
      }
      this.updateMediaSession(title, subtitle);
    }

    // 3. Screen Wake Lock (re-acquired whenever tab becomes visible again)
    await this.requestWakeLock();
    if (!this.onVisChange && typeof document !== "undefined") {
      this.onVisChange = () => {
        if (this.active && document.visibilityState === "visible") {
          void this.requestWakeLock();
        }
      };
      document.addEventListener("visibilitychange", this.onVisChange);
    }
  }

  updateProgress(percent: number, title: string, subtitle: string): void {
    if (!this.active) return;
    const bridge = getAndroidBridge();
    if (bridge?.updateProgress) {
      bridge.updateProgress(percent, title, subtitle);
    } else {
      bridge?.setDownloading?.(true, percent, title, subtitle);
    }
    this.updateMediaSession(title, subtitle);
  }

  stop(): void {
    this.active = false;
    getAndroidBridge()?.setDownloading?.(false, 0, "", "");

    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.currentTime = 0;
    }
    if (this.wakeLock) {
      void this.wakeLock.release().catch(() => {});
      this.wakeLock = null;
    }
    if (this.onVisChange && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisChange);
      this.onVisChange = null;
    }
    if (typeof navigator !== "undefined" && "mediaSession" in navigator) {
      try {
        navigator.mediaSession.playbackState = "none";
      } catch {
        // Ignore unsupported browsers.
      }
    }
  }

  dispose(): void {
    this.stop();
    if (this.audioUrl) {
      URL.revokeObjectURL(this.audioUrl);
      this.audioUrl = null;
    }
    this.audioEl = null;
  }

  private updateMediaSession(title: string, subtitle: string): void {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
      return;
    }
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title,
        artist: subtitle || "Listen",
        album: "Background Download",
      });
      navigator.mediaSession.playbackState = "playing";
    } catch {
      // Ignore MediaMetadata errors on older browsers.
    }
  }

  private async requestWakeLock(): Promise<void> {
    if (
      typeof navigator === "undefined" ||
      !("wakeLock" in navigator) ||
      document.visibilityState !== "visible"
    ) {
      return;
    }
    try {
      this.wakeLock = await navigator.wakeLock.request("screen");
    } catch {
      // Non-fatal if OS/battery saver denies wake lock.
    }
  }
}

/**
 * Send a sound notification (native Android high-importance sound notification inside APK,
 * or Web Notification + chime in regular browsers).
 */
export function notifyWithSound(
  title: string,
  body: string,
  isError = false
): void {
  const bridge = getAndroidBridge();
  if (bridge?.notifyAlert) {
    bridge.notifyAlert(title, body, isError);
    return;
  }

  playBrowserChime(isError);

  if (
    typeof window !== "undefined" &&
    "Notification" in window &&
    Notification.permission === "granted"
  ) {
    try {
      new Notification(title, {
        body,
        icon: "/icon.svg",
        silent: false,
      });
    } catch {
      // Some mobile browsers restrict direct Notification constructor; ignore.
    }
  }
}

/**
 * Save bytes natively inside the Android APK (chunked over JS bridge to avoid Binder 1 MB cap)
 * or fall back to standard browser <a download>.
 */
export function saveBytesSmart(
  bytes: Uint8Array,
  filename: string,
  mimeType: string
): boolean {
  const bridge = getAndroidBridge();
  if (
    bridge?.beginFileSave &&
    bridge.appendFileChunk &&
    bridge.finishFileSave
  ) {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      if (bridge.beginFileSave(id, filename, mimeType)) {
        const CHUNK = 384 * 1024;
        for (let offset = 0; offset < bytes.byteLength; offset += CHUNK) {
          const slice = bytes.subarray(
            offset,
            Math.min(offset + CHUNK, bytes.byteLength)
          );
          let binary = "";
          const step = 0x8000;
          for (let i = 0; i < slice.length; i += step) {
            binary += String.fromCharCode(
              ...slice.subarray(i, Math.min(i + step, slice.length))
            );
          }
          if (!bridge.appendFileChunk(id, btoa(binary))) {
            throw new Error("Android chunk write failed");
          }
        }
        if (bridge.finishFileSave(id)) return true;
      }
    } catch {
      // Fall through to browser download if bridge errors.
    }
  }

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
  return true;
}
