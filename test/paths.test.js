import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  assertInsideBaseDir,
  buildVideoFilename,
  extensionFromMime,
  resolveUniqueSavePath,
  sanitizeSegment,
} from "../src/utils/paths.js";

test("sanitizeSegment guards Windows reserved names", () => {
  assert.equal(sanitizeSegment("CON.mp4"), "_CON.mp4");
  assert.equal(sanitizeSegment("nul"), "_nul");
  assert.equal(sanitizeSegment("LPT1.mkv"), "_LPT1.mkv");
  assert.equal(sanitizeSegment("com9.txt"), "_com9.txt");
});

test("sanitizeSegment strips forbidden chars, trailing dots/spaces, and control chars", () => {
  assert.equal(sanitizeSegment("  my<video>:file?.mp4... "), "my_video__file_.mp4");
  assert.equal(sanitizeSegment("hello\u0000world\u001f.mp4.."), "helloworld.mp4");
  assert.equal(sanitizeSegment("...   ", "fallback"), "fallback");
});

test("sanitizeSegment truncates long base names while preserving extension", () => {
  const longName = `${"a".repeat(150)}.mp4`;
  const result = sanitizeSegment(longName);
  assert.equal(result.endsWith(".mp4"), true);
  assert.equal(result.length, 124);
});

test("sanitizeSegment neutralizes path traversal characters", () => {
  const sanitized = sanitizeSegment("../../evil.mp4");
  assert.equal(sanitized.includes("/"), false);
  assert.equal(sanitized.includes("\\"), false);
  assert.equal(sanitized, ".._.._evil.mp4");
});

test("assertInsideBaseDir rejects traversal attempts", () => {
  const base = path.resolve("C:\\Downloads\\TelegramVideos");
  assert.throws(() => assertInsideBaseDir(base, path.join(base, "..", "evil.mp4")));
  assert.throws(() => assertInsideBaseDir(base, base));
  assert.doesNotThrow(() => assertInsideBaseDir(base, path.join(base, "Chat", "video.mp4")));
});

test("extensionFromMime maps video MIME types cleanly", () => {
  assert.equal(extensionFromMime("video/mp4"), ".mp4");
  assert.equal(extensionFromMime("video/x-matroska"), ".mkv");
  assert.equal(extensionFromMime("video/webm"), ".webm");
  assert.equal(extensionFromMime("video/quicktime"), ".mov");
  assert.equal(extensionFromMime("video/x-msvideo"), ".avi");
  assert.equal(extensionFromMime("video/MP2T"), ".ts");
  assert.equal(extensionFromMime("application/octet-stream"), ".mp4");
});

test("buildVideoFilename preserves original name or formats fallback", () => {
  assert.equal(
    buildVideoFilename({
      messageId: 42,
      originalName: "clip_final",
      mimeType: "video/webm",
    }),
    "clip_final.webm"
  );

  const generated = buildVideoFilename({
    messageId: 77,
    dateUnix: 1700000000,
    mimeType: "video/mp4",
    chatTitle: "日本語 チャット / News",
  });
  assert.match(generated, /^日本語 チャット _ News_msg77_\d{8}_\d{6}\.mp4$/);
});

test("resolveUniqueSavePath creates unicode subfolders and numbers collisions", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "tg-vid-paths-"));
  try {
    const first = await resolveUniqueSavePath({
      downloadDir: tmpRoot,
      chatTitle: "Movies & Clips 🎬",
      organizeByChat: true,
      fileName: "episode.mp4",
    });
    assert.equal(first, path.join(tmpRoot, "Movies & Clips 🎬", "episode.mp4"));

    await fs.writeFile(first, "existing");
    const second = await resolveUniqueSavePath({
      downloadDir: tmpRoot,
      chatTitle: "Movies & Clips 🎬",
      organizeByChat: true,
      fileName: "episode.mp4",
    });
    assert.equal(second, path.join(tmpRoot, "Movies & Clips 🎬", "episode (1).mp4"));

    await fs.writeFile(`${second}.part`, "partial");
    const third = await resolveUniqueSavePath({
      downloadDir: tmpRoot,
      chatTitle: "Movies & Clips 🎬",
      organizeByChat: true,
      fileName: "episode.mp4",
    });
    assert.equal(third, path.join(tmpRoot, "Movies & Clips 🎬", "episode (2).mp4"));
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
