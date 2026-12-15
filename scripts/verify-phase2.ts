import assert from "node:assert/strict";
import {
  cleanArtistName,
  hasIdentityEvidence,
  parseDurationText,
  scoreYouTubeCandidate,
} from "../src/lib/resolvers/youtube";

// 1. Unit checks for helpers & YouTube match scorer
assert.equal(cleanArtistName("Daft Punk - Topic"), "Daft Punk");
assert.equal(cleanArtistName("RickAstleyVEVO"), "RickAstleyVEVO");
assert.equal(cleanArtistName("Rick Astley VEVO"), "Rick Astley");
assert.equal(cleanArtistName("Don Toliver,\u00a0Tame Impala"), "Don Toliver, Tame Impala");

assert.equal(parseDurationText("3:34"), 214);
assert.equal(parseDurationText("1:02:05"), 3725);
assert.equal(parseDurationText("LIVE"), undefined);

const official = scoreYouTubeCandidate(
  {
    youtubeId: "abc12345678",
    title: "Rick Astley - Never Gonna Give You Up (Official Audio)",
    channel: "Rick Astley - Topic",
    durationSec: 213,
  },
  "Never Gonna Give You Up",
  "Rick Astley",
  214
);
const slowed = scoreYouTubeCandidate(
  {
    youtubeId: "xyz12345678",
    title: "Rick Astley - Never Gonna Give You Up (Slowed + Reverb)",
    channel: "Random Edits",
    durationSec: 260,
  },
  "Never Gonna Give You Up",
  "Rick Astley",
  214
);
assert.ok(official > slowed + 50, `Expected official (${official}) >> slowed (${slowed})`);

// Reject completely unrelated results even if they have Official Audio / Topic signals
assert.equal(
  hasIdentityEvidence(
    {
      youtubeId: "unrel123456",
      title: "Summer Road (Official Audio)",
      channel: "Other Band - Topic",
      durationSec: 210,
    },
    "Northern Lights",
    "Example Artist"
  ),
  false
);
assert.equal(
  hasIdentityEvidence(
    {
      youtubeId: "match123456",
      title: "Northern Lights (Official Audio)",
      channel: "Example Artist - Topic",
      durationSec: 210,
    },
    "Northern Lights",
    "Example Artist"
  ),
  true
);

console.log("Phase 2 unit assertions OK.");
