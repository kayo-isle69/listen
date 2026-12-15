"use client";

import Link from "next/link";
import {
  Archive,
  ArrowRight,
  BellRing,
  Disc3,
  Download,
  Globe,
  ListMusic,
  Music2,
  Smartphone,
  Sparkles,
} from "lucide-react";

const EQ_BARS = [
  { delay: "0ms", duration: "1.1s", height: "h-7" },
  { delay: "160ms", duration: "0.95s", height: "h-10" },
  { delay: "320ms", duration: "1.25s", height: "h-6" },
  { delay: "80ms", duration: "1.05s", height: "h-9" },
  { delay: "240ms", duration: "1.15s", height: "h-8" },
  { delay: "400ms", duration: "0.9s", height: "h-11" },
  { delay: "120ms", duration: "1.2s", height: "h-6" },
];

const PREVIEW_TRACKS = [
  { num: "01", title: "Midnight Echoes", artist: "Nova & The Waves", status: "100%", done: true },
  { num: "02", title: "Neon Skyline (Audio)", artist: "Kairo", status: "100%", done: true },
  { num: "03", title: "After Hours Drive", artist: "Velvet Pulse", status: "74%", done: false },
];

export function LandingPage() {
  return (
    <div className="relative flex flex-1 flex-col overflow-hidden">
      {/* Ambient animated radial glow & concentric soundwaves */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 -top-24 flex justify-center overflow-hidden"
      >
        <div className="relative h-[460px] w-[460px] sm:h-[620px] sm:w-[620px]">
          <div className="absolute inset-0 rounded-full bg-accent/10 blur-[110px]" />
          <div className="absolute inset-16 rounded-full border border-accent/20 animate-pulse-ring" />
          <div
            className="absolute inset-28 rounded-full border border-accent/15 animate-pulse-ring"
            style={{ animationDelay: "1.4s" }}
          />
        </div>
      </div>

      {/* Top Navigation */}
      <header className="relative z-10 mx-auto flex w-full max-w-5xl items-center justify-between px-5 py-6 sm:px-8">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-accent text-black shadow-[0_0_28px_rgba(30,215,96,0.4)]">
            <Disc3 className="h-5 w-5 animate-spin-slow" />
          </div>
          <span className="text-lg font-semibold tracking-tight text-ink">
            Listen
          </span>
        </div>

        <div className="flex items-center gap-2.5">
          <Link
            href="/app"
            className="rounded-full border border-hairline bg-surface-1/80 px-4 py-1.5 text-xs font-medium text-ink-secondary backdrop-blur transition-colors hover:border-hairline-strong hover:text-ink"
          >
            Open Web App
          </Link>
          <a
            href="/listen.apk"
            download="Listen.apk"
            className="hidden sm:inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-1.5 text-xs font-semibold text-black transition-colors hover:bg-accent-hover"
          >
            <Download className="h-3.5 w-3.5" />
            Get APK
          </a>
        </div>
      </header>

      {/* Hero Section */}
      <main className="relative z-10 mx-auto flex w-full max-w-5xl flex-1 flex-col items-center px-5 pt-8 pb-20 sm:px-8 sm:pt-14">
        <div className="flex max-w-2xl flex-col items-center text-center space-y-6">
          <div
            className="animate-fade-up inline-flex items-center gap-2 rounded-full border border-accent/30 bg-accent/10 px-3.5 py-1 text-xs font-medium text-accent"
            style={{ animationDelay: "40ms" }}
          >
            <Sparkles className="h-3.5 w-3.5" />
            YouTube &amp; Spotify &rarr; Single Songs or Full ZIPs
          </div>

          <h1
            className="animate-fade-up text-4xl font-semibold tracking-tight text-ink sm:text-6xl leading-[1.06]"
            style={{ animationDelay: "110ms" }}
          >
            Paste any link.
            <span className="block text-accent">Keep the music offline.</span>
          </h1>

          <p
            className="animate-fade-up max-w-xl text-sm sm:text-base text-ink-secondary leading-relaxed"
            style={{ animationDelay: "180ms" }}
          >
            Grab individual tracks or bundle entire YouTube and Spotify
            playlists into a clean ZIP archive — built to keep running in the
            background with native Android alerts.
          </p>

          {/* Primary 2 CTA Buttons */}
          <div
            className="animate-fade-up flex w-full flex-col sm:flex-row items-center justify-center gap-3.5 pt-2"
            style={{ animationDelay: "250ms" }}
          >
            <a
              href="/listen.apk"
              download="Listen.apk"
              className="group inline-flex w-full sm:w-auto items-center justify-center gap-2.5 rounded-full bg-accent px-7 py-3.5 text-sm font-semibold text-black shadow-[0_0_36px_rgba(30,215,96,0.35)] transition-all hover:scale-[1.02] hover:bg-accent-hover active:scale-[0.99]"
            >
              <Smartphone className="h-4 w-4" />
              Download the App
              <span className="rounded-full bg-black/15 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider">
                APK
              </span>
            </a>

            <Link
              href="/app"
              className="group inline-flex w-full sm:w-auto items-center justify-center gap-2 rounded-full border border-hairline-strong bg-surface-1/90 px-7 py-3.5 text-sm font-semibold text-ink backdrop-blur transition-all hover:scale-[1.02] hover:border-accent/60 hover:bg-surface-2 active:scale-[0.99]"
            >
              <Globe className="h-4 w-4 text-accent" />
              Try Listen
              <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
            </Link>
          </div>

          <p
            className="animate-fade-up text-[11px] font-mono text-ink-muted"
            style={{ animationDelay: "310ms" }}
          >
            Android 8+ APK (~3.4 MB) &middot; True background foreground service
            &middot; No account needed
          </p>
        </div>

        {/* Floating Animated Studio Preview Card */}
        <div
          className="animate-fade-up mt-14 w-full max-w-2xl"
          style={{ animationDelay: "360ms" }}
        >
          <div className="animate-float-slow rounded-2xl border border-hairline bg-surface-1/90 p-5 sm:p-6 shadow-[0_24px_64px_rgba(0,0,0,0.65)] backdrop-blur-md">
            <div className="flex items-center justify-between gap-4 border-b border-hairline pb-4">
              <div className="flex items-center gap-3 min-w-0">
                <div className="relative flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-accent/30 via-surface-2 to-surface-3 border border-accent/30">
                  <Disc3 className="h-6 w-6 text-accent animate-spin-slow" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="rounded-full bg-accent/15 px-2 py-0.5 font-mono text-[10px] uppercase text-accent">
                      Spotify &rarr; ZIP
                    </span>
                    <span className="font-mono text-[11px] text-ink-muted">
                      Background Active
                    </span>
                  </div>
                  <p className="truncate text-sm font-semibold text-ink mt-0.5">
                    Late Night Synthwave Mix
                  </p>
                </div>
              </div>

              {/* Animated Equalizer Bars */}
              <div
                aria-hidden="true"
                className="flex h-11 items-end gap-1 shrink-0"
              >
                {EQ_BARS.map((bar, i) => (
                  <span
                    key={i}
                    className={`w-1 rounded-full bg-accent/85 animate-eq-bar ${bar.height}`}
                    style={{
                      animationDelay: bar.delay,
                      animationDuration: bar.duration,
                    }}
                  />
                ))}
              </div>
            </div>

            <ul className="divide-y divide-hairline/60 py-2">
              {PREVIEW_TRACKS.map((t) => (
                <li
                  key={t.num}
                  className="flex items-center justify-between gap-3 py-2.5 text-xs"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-mono text-[11px] text-ink-muted">
                      {t.num}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate font-medium text-ink">{t.title}</p>
                      <p className="truncate text-[11px] text-ink-muted">
                        {t.artist}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 font-mono text-[10px] ${
                      t.done
                        ? "bg-accent/15 text-accent"
                        : "bg-surface-2 text-ink-secondary"
                    }`}
                  >
                    {t.status}
                  </span>
                </li>
              ))}
            </ul>

            <div className="pt-3 space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-ink-secondary">
                  Packing playlist archive...
                </span>
                <span className="font-mono text-accent">Live % Progress</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
                <div className="h-full rounded-full bg-accent animate-progress-sweep" />
              </div>
            </div>
          </div>
        </div>

        {/* Feature Cards */}
        <section className="mt-14 grid w-full max-w-4xl grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="rounded-2xl border border-hairline bg-surface-1/75 p-5 space-y-2 transition-colors hover:border-hairline-strong">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/12 text-accent">
              <ListMusic className="h-4 w-4" />
            </div>
            <h2 className="text-sm font-semibold text-ink">
              Single or Full Playlist
            </h2>
            <p className="text-xs text-ink-muted leading-relaxed">
              Paste YouTube videos, YouTube playlists, or Spotify tracks, albums
              and playlists. Pick individual songs or download up to 50 as one
              ZIP.
            </p>
          </div>

          <div className="rounded-2xl border border-hairline bg-surface-1/75 p-5 space-y-2 transition-colors hover:border-hairline-strong">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/12 text-accent">
              <BellRing className="h-4 w-4" />
            </div>
            <h2 className="text-sm font-semibold text-ink">
              Background &amp; Sound Alerts
            </h2>
            <p className="text-xs text-ink-muted leading-relaxed">
              Live percentage progress bar stays running while you use other
              apps, and chimes with a notification when your ZIP finishes or if
              any track fails.
            </p>
          </div>

          <div className="rounded-2xl border border-hairline bg-surface-1/75 p-5 space-y-2 transition-colors hover:border-hairline-strong">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/12 text-accent">
              <Archive className="h-4 w-4" />
            </div>
            <h2 className="text-sm font-semibold text-ink">
              Direct Downloads/Listen
            </h2>
            <p className="text-xs text-ink-muted leading-relaxed">
              The Android app saves tracks and ZIP archives straight to{" "}
              <span className="font-mono text-ink-secondary">
                Downloads/Listen
              </span>{" "}
              with fullscreen edge-to-edge controls.
            </p>
          </div>
        </section>
      </main>

      <footer className="relative z-10 mx-auto flex w-full max-w-5xl items-center justify-between border-t border-hairline/60 px-5 py-6 text-xs text-ink-muted sm:px-8">
        <span className="inline-flex items-center gap-1.5">
          <Music2 className="h-3.5 w-3.5 text-accent" />
          Listen Audio Studio
        </span>
        <Link href="/app" className="hover:text-ink transition-colors">
          Launch Web App &rarr;
        </Link>
      </footer>
    </div>
  );
}
