# Listen — Phased Build Plan

> Resumable build tracker. If we disconnect, inspect this file, verify the current phase checkpoint, and continue from the next unchecked phase.

## Architecture Summary
- **Stack:** Next.js (App Router) + TypeScript + Tailwind CSS on **Pure Vercel**
- **Sources:** YouTube / YouTube Music + Spotify (single tracks, albums, playlists)
- **Extraction:** Multi-provider fallback — env-configurable Cobalt instances first, falling back to Piped / Invidious / InnerTube streaming proxies
- **Audio & Metadata:** MP3 default (`128` / `256` / `320` kbps) with in-browser ID3v2 tags + cover art; native `.m4a`/`.opus` on non-Cobalt fallback
- **Batching:** Preview tracklist with checkboxes, 50-track ZIP batch limit, 2 concurrent downloads, auto-retry once, partial ZIP + retry failed tracks
- **Access:** Public with lightweight per-IP rate limiting
- **Design:** Modern dark audio studio (Spotify + Linear blend — see `DESIGN.md`)

---

## Phases & Checkpoints

### [x] Phase 1: Scaffold, Design System & Core Foundation
- [x] Next.js + TypeScript + Tailwind CSS scaffold in `/root/listen`
- [x] `DESIGN.md` (Spotify + Linear dark audio studio tokens) + `globals.css` theme
- [x] Shared types (`src/lib/types.ts`), URL parser (`src/lib/url-parser.ts`), rate limiter (`src/lib/rate-limit.ts`)
- [x] `.env.example` + `/api/health` route + dark studio landing shell
- **Verify:** `npm run build`, URL parser & rate-limiter self-check test, `GET /api/health`

### [x] Phase 2: Link Resolver API (YouTube + Spotify)
- [x] YouTube single video & playlist resolver (InnerTube `lockupViewModel` + legacy `playlistVideoRenderer` + optional `YOUTUBE_API_KEY`)
- [x] Spotify track / album / playlist resolver (embed `__NEXT_DATA__` + optional `SPOTIFY_CLIENT_ID`/`SPOTIFY_CLIENT_SECRET`)
- [x] YouTube search matcher for Spotify tracks (`POST /api/resolve` + `POST /api/match`)
- **Verify:** Live curl tests against YouTube single, YouTube playlist, Spotify track, and Spotify playlist + `npm run build`

### [x] Phase 3: Multi-Provider Audio Extraction & Streaming Proxy
- [x] Env-configurable Cobalt client (`COBALT_INSTANCES`, `COBALT_API_KEY`)
- [x] InnerTube (`ANDROID_VR` / `IOS`), Piped & Invidious fallback chain
- [x] Streaming audio proxy (`GET /api/audio`) with SSRF protection & filename/format headers
- [x] Safe cover-art proxy (`GET /api/cover`) for CORS-free ID3 album art
- **Verify:** Live audio download test via `/api/audio` (non-empty valid bytes + headers) + SSRF rejection check + `npm run build`

### [x] Phase 4: Dark Audio Studio UI, ID3 Tagging & Client-Side ZIP Queue
- [x] Single / Playlist mode toggle with auto-detect paste bar & quality selector
- [x] Tracklist preview with cover art, checkboxes, 50-track batch selector, individual download buttons
- [x] In-browser ID3v2 tagger + cover-art embedder + `fflate` level-0 ZIP builder
- [x] 2-concurrent queue with auto-retry, live progress bars, partial ZIP download & retry-failed button
- **Verify:** `npm run build` + browser/end-to-end verification of single & playlist ZIP flows

### [x] Phase 5: CodeRabbit Review, Hardening & GitHub Push
- [x] Run `coderabbit-review` on `src/` (11 major + 4 unverified findings reviewed; all valid security, streaming, Spotify/YouTube & UI concurrency issues fixed)
- [x] Finalize `README.md` (Vercel deployment & env vars guide)
- [x] Initialize git, commit, and push to new GitHub repo `kayo-isle69/listen`
- **Verify:** Clean CodeRabbit fixes verified, `tsc`, `eslint`, Phase 1–4 suites, live smoke test, `npm run build`, repo pushed to GitHub
