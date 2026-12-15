import assert from "node:assert/strict";
import { unzipSync } from "fflate";
import {
  applyId3TagsToMp3,
  deduplicateFilename,
  formatDuration,
  formatTrackFilename,
  packFilesToZip,
} from "../src/lib/client/downloader";

async function main() {
  // 1. Track filename formatting & deduplication
  assert.equal(
    formatTrackFilename({ title: "Song A", artist: "Artist X" }, "mp3"),
    "Artist X - Song A.mp3"
  );
  assert.equal(
    formatTrackFilename({ title: "Song A", artist: "Artist X" }, "m4a", 0, 12),
    "01 - Artist X - Song A.m4a"
  );
  assert.equal(
    formatTrackFilename({ title: "Song A", artist: "Unknown Artist" }, "mp3", 9, 100),
    "010 - Song A.mp3"
  );

  const used = new Set<string>();
  assert.equal(deduplicateFilename("Track.mp3", used), "Track.mp3");
  assert.equal(deduplicateFilename("Track.mp3", used), "Track (2).mp3");
  assert.equal(deduplicateFilename("track.mp3", used), "track (3).mp3");

  assert.equal(formatDuration(214), "3:34");
  assert.equal(formatDuration(undefined), "--:--");

  // 2. Client-side ID3v2 tagging on MP3 bytes
  const fakeMp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00, 0x00, 0x00]);
  const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).buffer;
  const tagged = applyId3TagsToMp3(
    fakeMp3,
    { title: "Hello World", artist: "Test Band", album: "Test Album" },
    fakeJpeg,
    1
  );
  assert.equal(Buffer.from(tagged.subarray(0, 3)).toString("ascii"), "ID3");
  assert.ok(tagged.byteLength > fakeMp3.byteLength + 30);

  // 3. Client-side ZIP assembly & unzip integrity check
  const zipBytes = await packFilesToZip([
    { filename: "01 - Track.mp3", bytes: tagged },
    { filename: "01 - Track.mp3", bytes: new Uint8Array([1, 2, 3, 4]) },
  ]);
  // Valid ZIP local file header magic: PK\x03\x04
  assert.equal(zipBytes[0], 0x50);
  assert.equal(zipBytes[1], 0x4b);
  assert.equal(zipBytes[2], 0x03);
  assert.equal(zipBytes[3], 0x04);

  const extracted = unzipSync(zipBytes);
  assert.deepEqual(Object.keys(extracted).sort(), [
    "01 - Track (2).mp3",
    "01 - Track.mp3",
  ]);
  assert.deepEqual(Array.from(extracted["01 - Track (2).mp3"]), [1, 2, 3, 4]);
  assert.equal(extracted["01 - Track.mp3"].byteLength, tagged.byteLength);

  console.log("Phase 4 verification passed: filenames, ID3 tagging, and ZIP round-trip OK.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
