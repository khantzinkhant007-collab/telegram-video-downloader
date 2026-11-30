import test from "node:test";
import assert from "node:assert/strict";
import {
  buildVideoFilename,
  bytesToBase64Url,
  extensionFromMime,
  getExtension,
  sanitizeSegment,
} from "../web/filenameUtils.js";

test("bytesToBase64Url encodes Uint8Array identically to Node base64url", () => {
  const sample = Uint8Array.from([0, 255, 254, 62, 63, 128, 1, 2, 3, 200]);
  assert.equal(bytesToBase64Url(sample), Buffer.from(sample).toString("base64url"));
  assert.equal(bytesToBase64Url(new Uint8Array(0)), "");
});

test("getExtension extracts file extensions without node:path", () => {
  assert.equal(getExtension("video.mp4"), ".mp4");
  assert.equal(getExtension("archive.tar.mkv"), ".mkv");
  assert.equal(getExtension("noext"), "");
  assert.equal(getExtension(".dotfile"), "");
});

test("sanitizeSegment guards Windows reserved names and strips bad chars", () => {
  assert.equal(sanitizeSegment("CON.mp4"), "_CON.mp4");
  assert.equal(sanitizeSegment("aux"), "_aux");
  assert.equal(sanitizeSegment("  my<video>:file?.mp4... "), "my_video__file_.mp4");
  assert.equal(sanitizeSegment(`${"x".repeat(150)}.webm`).length, 125);
});

test("buildVideoFilename preserves original name or creates timestamped fallback", () => {
  assert.equal(
    buildVideoFilename({ messageId: 12, originalName: "clip_final", mimeType: "video/webm" }),
    "clip_final.webm"
  );
  assert.equal(extensionFromMime("video/MP2T"), ".ts");
  const fallback = buildVideoFilename({
    messageId: 99,
    dateUnix: 1700000000,
    mimeType: "video/mp4",
    chatTitle: "Saved / Clips",
  });
  assert.match(fallback, /^Saved _ Clips_msg99_\d{8}_\d{6}\.mp4$/);
});
