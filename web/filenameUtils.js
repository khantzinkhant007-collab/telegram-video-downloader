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
 * Converts bytes (Uint8Array / Buffer / ArrayBuffer) to base64url string without Node Buffer.toString("base64url").
 * @param {Uint8Array | ArrayBuffer | Array<number>} input
 * @returns {string}
 */
export function bytesToBase64Url(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input || 0);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/**
 * Extracts a file extension (including leading dot) without node:path.
 * @param {string | undefined | null} name
 * @returns {string}
 */
export function getExtension(name) {
  const str = String(name ?? "");
  const dotIdx = str.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === str.length - 1) return "";
  const ext = str.slice(dotIdx);
  if (/[\\/]/.test(ext)) return "";
  return ext;
}

/**
 * Maps a video MIME type to a file extension.
 * @param {string | undefined | null} mimeType
 * @returns {string}
 */
export function extensionFromMime(mimeType) {
  if (!mimeType || typeof mimeType !== "string") return ".mp4";
  const normalized = mimeType.split(";")[0].trim().toLowerCase();
  return MIME_EXTENSIONS[normalized] || ".mp4";
}

/**
 * Sanitizes a single folder or file name segment so it is safe on Windows, macOS, and Linux.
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

  const ext = getExtension(clean);
  const baseName = ext ? clean.slice(0, clean.length - ext.length) : clean;
  const hasReasonableExt = Boolean(ext && ext.length <= 16 && baseName.length > 0);
  const maxBaseLength = 120;

  if (hasReasonableExt) {
    let base = baseName.slice(0, maxBaseLength).replace(/[. ]+$/g, "");
    if (!base) base = fallback;
    clean = `${base}${ext}`;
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

function formatCompactDate(dateUnix) {
  const date =
    typeof dateUnix === "number" && Number.isFinite(dateUnix) && dateUnix > 0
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
    if (!getExtension(sanitized)) {
      return sanitizeSegment(`${sanitized}${ext}`, `video_${messageId}${ext}`);
    }
    return sanitized;
  }

  const safeChat = sanitizeSegment(chatTitle, "Chat");
  const stamp = formatCompactDate(dateUnix);
  return sanitizeSegment(`${safeChat}_msg${messageId}_${stamp}${ext}`, `msg${messageId}${ext}`);
}

export function formatBytes(bytes) {
  const num = Number(bytes || 0);
  if (!Number.isFinite(num) || num <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let val = num;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds || 0)));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(rem)}` : `${m}:${pad(rem)}`;
}

export function formatTimestamp(unixSec) {
  if (!unixSec) return "";
  return new Date(unixSec * 1000).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
