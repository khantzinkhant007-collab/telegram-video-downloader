import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const DEFAULT_DOWNLOAD_DIR = path.join(os.homedir(), "Downloads", "TelegramVideos");

const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

const MIME_EXTENSIONS = {
  "video/mp4": ".mp4",
  "video/x-matroska": ".mkv",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
  "video/x-msvideo": ".avi",
  "video/mp2t": ".ts",
};

/**
 * Maps a video MIME type to a file extension.
 * @param {string | undefined | null} mimeType
 * @returns {string}
 */
export function extensionFromMime(mimeType) {
  if (!mimeType || typeof mimeType !== "string") {
    return ".mp4";
  }
  const normalized = mimeType.split(";")[0].trim().toLowerCase();
  return MIME_EXTENSIONS[normalized] || ".mp4";
}

/**
 * Sanitizes a single path segment (folder name or file name) to be safe on Windows.
 * @param {string | undefined | null} input
 * @param {string} [fallback="untitled"]
 * @returns {string}
 */
export function sanitizeSegment(input, fallback = "untitled") {
  let clean = String(input ?? "")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/[<>:"/\\|?*]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "");

  if (!clean || /^\.+$/.test(clean)) {
    clean = fallback;
  }

  if (WINDOWS_RESERVED_RE.test(clean)) {
    clean = `_${clean}`;
  }

  const parsed = path.parse(clean);
  const hasReasonableExt = parsed.ext && parsed.ext.length <= 16 && parsed.name.length > 0;
  const maxBaseLength = 120;

  if (hasReasonableExt) {
    let base = parsed.name.slice(0, maxBaseLength).replace(/[. ]+$/g, "");
    if (!base) base = fallback;
    clean = `${base}${parsed.ext}`;
  } else {
    clean = clean.slice(0, maxBaseLength).replace(/[. ]+$/g, "");
    if (!clean || /^\.+$/.test(clean)) {
      clean = fallback;
    }
  }

  if (WINDOWS_RESERVED_RE.test(clean)) {
    clean = `_${clean}`;
  }

  return clean;
}

/**
 * Formats a Unix timestamp (seconds) as YYYYMMDD_HHmmss.
 * @param {number | undefined | null} dateUnix
 * @returns {string}
 */
function formatCompactDate(dateUnix) {
  const date = typeof dateUnix === "number" && Number.isFinite(dateUnix) && dateUnix > 0
    ? new Date(dateUnix * 1000)
    : new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/**
 * Builds a safe video filename from Telegram message metadata.
 * @param {{ messageId: number | string, dateUnix?: number, originalName?: string, mimeType?: string, chatTitle?: string }} params
 * @returns {string}
 */
export function buildVideoFilename({ messageId, dateUnix, originalName, mimeType, chatTitle }) {
  const ext = extensionFromMime(mimeType);
  if (originalName && String(originalName).trim()) {
    const sanitized = sanitizeSegment(originalName, `video_${messageId}${ext}`);
    const parsed = path.parse(sanitized);
    if (!parsed.ext) {
      return sanitizeSegment(`${sanitized}${ext}`, `video_${messageId}${ext}`);
    }
    return sanitized;
  }

  const safeChat = sanitizeSegment(chatTitle, "Chat");
  const stamp = formatCompactDate(dateUnix);
  return sanitizeSegment(`${safeChat}_msg${messageId}_${stamp}${ext}`, `msg${messageId}${ext}`);
}

async function pathExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Asserts that targetPath is strictly inside baseDir and returns it.
 * @param {string} baseDir
 * @param {string} targetPath
 * @returns {string}
 */
export function assertInsideBaseDir(baseDir, targetPath) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Resolved path escapes download directory: ${resolvedTarget}`);
  }
  return resolvedTarget;
}

/**
 * Resolves a unique, non-colliding save path inside downloadDir, creating directories if needed.
 * @param {{ downloadDir: string, chatTitle?: string, organizeByChat?: boolean, fileName: string }} params
 * @returns {Promise<string>}
 */
export async function resolveUniqueSavePath({ downloadDir, chatTitle = "Chat", organizeByChat = true, fileName }) {
  if (!downloadDir || typeof downloadDir !== "string" || !downloadDir.trim()) {
    throw new Error("Download directory is required");
  }

  const baseDir = path.resolve(downloadDir);
  const subDir = organizeByChat ? sanitizeSegment(chatTitle, "Chat") : "";
  const targetDir = subDir ? path.join(baseDir, subDir) : baseDir;
  const safeFileName = sanitizeSegment(fileName, "video.mp4");

  assertInsideBaseDir(baseDir, path.join(targetDir, safeFileName));
  await fs.mkdir(targetDir, { recursive: true });

  const parsed = path.parse(safeFileName);
  let counter = 0;
  while (true) {
    const candidateName = counter === 0
      ? safeFileName
      : `${parsed.name} (${counter})${parsed.ext}`;
    const candidatePath = assertInsideBaseDir(baseDir, path.join(targetDir, candidateName));
    const taken = (await pathExists(candidatePath)) || (await pathExists(`${candidatePath}.part`));
    if (!taken) {
      return candidatePath;
    }
    counter += 1;
  }
}
