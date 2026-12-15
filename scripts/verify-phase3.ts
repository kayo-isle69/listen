import assert from "node:assert/strict";
import {
  assertSafeExternalUrl,
  buildContentDisposition,
  isAllowedCoverUrl,
  isBlockedIpAddress,
} from "../src/lib/net-safety";
import {
  buildSapisidHash,
  parseCookiesInput,
  parseInstanceList,
} from "../src/lib/audio/providers";

// 1. SSRF / private host rejections
for (const bad of [
  "http://example.com/a.mp3",
  "https://127.0.0.1/secret",
  "https://localhost/secret",
  "https://169.254.169.254/latest/meta-data/",
  "https://10.0.0.1/internal",
  "https://192.168.1.5/admin",
  "https://172.16.0.1/admin",
  "https://[::1]/admin",
  "https://2130706433/admin",
  "https://0x7f000001/admin",
  "https://user:pass@example.com/a.mp3",
  "https://service.internal/x",
]) {
  assert.throws(() => assertSafeExternalUrl(bad), `Should block: ${bad}`);
}

assert.equal(
  assertSafeExternalUrl("https://rr1---sn-example.googlevideo.com/videoplayback").hostname,
  "rr1---sn-example.googlevideo.com"
);

// 2. Cover host allowlist
assert.ok(isAllowedCoverUrl("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"));
assert.ok(
  isAllowedCoverUrl(
    "https://image-cdn-ak.spotifycdn.com/image/ab67616d00001e02baf89eb11ec7c657805d2da0"
  )
);
assert.equal(isAllowedCoverUrl("https://evil.example.com/img.jpg"), null);
assert.equal(isAllowedCoverUrl("http://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"), null);

// 3. Instance list env parser ignores bad/http/private entries
assert.deepEqual(
  parseInstanceList("https://cobalt.example.com/, http://insecure.local, https://127.0.0.1, https://c2.example.org"),
  ["https://cobalt.example.com", "https://c2.example.org"]
);

// 4. Content-Disposition UTF-8 + ASCII fallback
const cd = buildContentDisposition("01 - Café & Song.mp3");
assert.ok(cd.includes('filename="01 - Caf_ & Song.mp3"'));
assert.ok(cd.includes("filename*=UTF-8''01%20-%20Caf%C3%A9%20%26%20Song.mp3"));

// 5. Full IPv4 & IPv6 CIDR range enforcement
for (const ip of [
  "127.0.0.1",
  "10.255.0.1",
  "172.16.0.1",
  "172.31.255.254",
  "192.168.0.1",
  "169.254.169.254",
  "100.64.0.1",
  "::1",
  "::",
  "fc00::1",
  "fd12:3456::1",
  "fe80::1",
  "febf::1",
  "::ffff:127.0.0.1",
  "::ffff:169.254.169.254",
  "::ffff:10.0.0.5",
]) {
  assert.equal(isBlockedIpAddress(ip), true, `Should block IP: ${ip}`);
}
for (const pub of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) {
  assert.equal(isBlockedIpAddress(pub), false, `Should allow public IP: ${pub}`);
}

// 6. YouTube cookies parser (raw header & Netscape cookies.txt) + SAPISIDHASH
assert.equal(
  parseCookiesInput("SID=abc; SAPISID=xyz123"),
  "SID=abc; SAPISID=xyz123"
);
const netscape = [
  "# Netscape HTTP Cookie File",
  ".youtube.com\tTRUE\t/\tTRUE\t0\tSAPISID\txyz123",
  ".example.com\tTRUE\t/\tTRUE\t0\tOTHER\tignored",
  "#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tabc",
].join("\n");
assert.equal(parseCookiesInput(netscape), "SAPISID=xyz123; SID=abc");
const hash = buildSapisidHash("SID=abc; SAPISID=xyz123", "https://www.youtube.com", 1700000000);
assert.ok(hash && /^SAPISIDHASH 1700000000_[0-9a-f]{40}$/.test(hash));

console.log("Phase 3 unit assertions OK.");
