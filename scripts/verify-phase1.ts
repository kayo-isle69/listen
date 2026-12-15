import assert from "node:assert/strict";
import {
  inferModeFromParsed,
  parseMusicUrl,
  sanitizeFilename,
} from "../src/lib/url-parser";
import { checkRateLimit } from "../src/lib/rate-limit";

// 1. YouTube single formats
{
  const a = parseMusicUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(a.ok, true);
  if (a.ok) {
    assert.equal(a.platform, "youtube");
    assert.equal(a.kind, "video");
    assert.equal(a.id, "dQw4w9WgXcQ");
  }

  const b = parseMusicUrl("youtu.be/dQw4w9WgXcQ?si=abc");
  assert.equal(b.ok, true);
  if (b.ok) assert.equal(b.id, "dQw4w9WgXcQ");

  const c = parseMusicUrl("https://music.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(c.ok, true);
  if (c.ok) assert.equal(c.kind, "video");

  const d = parseMusicUrl("https://www.youtube.com/shorts/dQw4w9WgXcQ");
  assert.equal(d.ok, true);
  if (d.ok) assert.equal(d.kind, "video");
}

// 2. YouTube playlist + watch-with-list tie-breaking
{
  const p = parseMusicUrl(
    "https://www.youtube.com/playlist?list=PL4fGSI1pDJn6puJdseH2Rt9sMvt9E2M4i"
  );
  assert.equal(p.ok, true);
  if (p.ok) {
    assert.equal(p.kind, "playlist");
    assert.equal(inferModeFromParsed(p), "playlist");
  }

  const mixedSingle = parseMusicUrl(
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL4fGSI1pDJn6puJdseH2Rt9sMvt9E2M4i",
    "single"
  );
  assert.equal(mixedSingle.ok, true);
  if (mixedSingle.ok) assert.equal(mixedSingle.kind, "video");

  const mixedPlaylist = parseMusicUrl(
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL4fGSI1pDJn6puJdseH2Rt9sMvt9E2M4i",
    "playlist"
  );
  assert.equal(mixedPlaylist.ok, true);
  if (mixedPlaylist.ok) assert.equal(mixedPlaylist.kind, "playlist");
}

// 3. Spotify track / album / playlist + localized intl paths
{
  const s1 = parseMusicUrl(
    "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT?si=12345"
  );
  assert.equal(s1.ok, true);
  if (s1.ok) {
    assert.equal(s1.platform, "spotify");
    assert.equal(s1.kind, "track");
    assert.equal(inferModeFromParsed(s1), "single");
  }

  const s2 = parseMusicUrl(
    "https://open.spotify.com/intl-fr/playlist/37i9dQZF1DXcBWIGoYBM5M"
  );
  assert.equal(s2.ok, true);
  if (s2.ok) {
    assert.equal(s2.platform, "spotify");
    assert.equal(s2.kind, "playlist");
    assert.equal(inferModeFromParsed(s2), "playlist");
  }

  const s3 = parseMusicUrl(
    "https://open.spotify.com/album/4LH4d3cOWNNsVw41Gqt2kv"
  );
  assert.equal(s3.ok, true);
  if (s3.ok) assert.equal(inferModeFromParsed(s3), "playlist");
}

// 4. Reject invalid / SSRF-like hosts
{
  assert.equal(parseMusicUrl("http://127.0.0.1:8080/watch?v=dQw4w9WgXcQ").ok, false);
  assert.equal(parseMusicUrl("javascript:alert(1)").ok, false);
  assert.equal(parseMusicUrl("https://evil-youtube.com/watch?v=dQw4w9WgXcQ").ok, false);
  assert.equal(parseMusicUrl("").ok, false);
}

// 5. Filename sanitization
assert.equal(sanitizeFilename('Artist: "Song?" / <Live>'), "Artist Song Live");
assert.equal(sanitizeFilename("..."), "track");

// 6. Rate limiter window behavior
{
  const t0 = 1_000_000;
  assert.equal(checkRateLimit("ip-1", 2, 10_000, t0).allowed, true);
  assert.equal(checkRateLimit("ip-1", 2, 10_000, t0 + 100).allowed, true);
  const blocked = checkRateLimit("ip-1", 2, 10_000, t0 + 200);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSec, 10);
  assert.equal(checkRateLimit("ip-1", 2, 10_000, t0 + 10_001).allowed, true);
}

console.log("Phase 1 verification passed: all URL parser & rate-limit assertions OK.");
