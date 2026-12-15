import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    ok: true,
    service: "listen",
    config: {
      customCobaltInstances: Boolean(process.env.COBALT_INSTANCES?.trim()),
      cobaltApiKey: Boolean(process.env.COBALT_API_KEY?.trim()),
      rapidApiKey: Boolean(process.env.RAPIDAPI_KEY?.trim()),
      youtubeCookies: Boolean(process.env.YOUTUBE_COOKIES?.trim()),
      youtubeApiKey: Boolean(process.env.YOUTUBE_API_KEY?.trim()),
      spotifyApiCredentials: Boolean(
        process.env.SPOTIFY_CLIENT_ID?.trim() &&
          process.env.SPOTIFY_CLIENT_SECRET?.trim()
      ),
    },
  });
}
