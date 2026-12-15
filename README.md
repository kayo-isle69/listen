# Listen

Modern dark audio studio web app for downloading single songs or full playlists from **YouTube**, **YouTube Music**, and **Spotify** as tagged audio files or a ready-to-save **`.zip`** archive — built for **Vercel** with zero external servers required.

## Features

- **Single & Playlist Modes:** Auto-detects link type on paste (and respects explicit Single vs. Playlist selection on `watch?v=...&list=...` links).
- **YouTube + Spotify Support:** Resolves YouTube videos & playlists natively via InnerTube (or optional YouTube Data API v3), and resolves Spotify tracks, albums, and playlists (matching each track onto YouTube automatically).
- **Multi-Provider Audio Engine:**
  1. Env-configurable **Cobalt** instances (`COBALT_INSTANCES` + optional `COBALT_API_KEY`) for transcoded MP3 at `128` / `256` / `320` kbps.
  2. Automatic fallback to **YouTube InnerTube** (`ANDROID_VR` / `IOS`, walking ranked candidates to skip 403-gated itags), **Piped**, and **Invidious** via streaming Vercel Route Handlers.
- **Client-Side ID3 Tagging & ZIP Bundling:** Embeds ID3v2.3 tags + album cover art on MP3s directly in the browser (`browser-id3-writer`) and packs up to **50 tracks per ZIP** uncompressed (`fflate`, level `0`) with **2 concurrent downloads**, automatic retry once, and one-click retry for failed tracks.
- **Public & Protected:** Lightweight per-IP rate limiting + strict SSRF/host allowlist checks on `/api/audio` and `/api/cover`.

## Local Development

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

## Deploy to Vercel

1. Import this repository in the [Vercel Dashboard](https://vercel.com/new) (Next.js App Router is detected automatically).
2. *(Optional)* Add environment variables in **Project Settings → Environment Variables** (see [`.env.example`](.env.example)):

| Variable | Purpose |
|---|---|
| `RAPIDAPI_KEY` | **Recommended on Vercel:** Free-tier RapidAPI key for [`youtube-mp36`](https://rapidapi.com/ytjar/api/youtube-mp36) — delivers true MP3s with ID3 tags & bypasses AWS IP blocks |
| `RAPIDAPI_HOST` | Optional RapidAPI host override (defaults to `youtube-mp36.p.rapidapi.com`) |
| `YOUTUBE_COOKIES` | **100% free alternative on Vercel:** Raw `Cookie` header or Netscape `cookies.txt` from a throwaway YouTube account (authenticates InnerTube with `SAPISIDHASH`) |
| `COBALT_INSTANCES` | Comma-separated HTTPS Cobalt API URLs tried first for transcoded MP3s |
| `COBALT_API_KEY` | Optional `Api-Key` header if your Cobalt instance requires authentication |
| `PIPED_INSTANCES` | Optional comma-separated Piped API fallback URLs |
| `INVIDIOUS_INSTANCES` | Optional comma-separated Invidious API fallback URLs |
| `YOUTUBE_API_KEY` | Optional YouTube Data API v3 key for higher-reliability large playlist resolution |
| `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` | Optional Spotify API credentials (unlocks Spotify playlists > 100 tracks; public embed scraping works with zero keys) |

3. Deploy and verify `GET /api/health`.
