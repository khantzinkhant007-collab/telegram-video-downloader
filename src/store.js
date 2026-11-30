import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_DOWNLOAD_DIR } from "./utils/paths.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, "..", "data");
const STATE_FILE = path.join(DATA_DIR, "state.json");

const DEFAULT_STATE = {
  apiId: null,
  apiHash: "",
  sessionString: "",
  downloadDir: DEFAULT_DOWNLOAD_DIR,
  organizeByChat: true,
  maxConcurrentDownloads: 2,
};

let cachedState = null;
let writeChain = Promise.resolve();

function normalizeState(raw) {
  const maxConcurrent = Number(raw?.maxConcurrentDownloads);
  return {
    apiId: raw?.apiId ? Number(raw.apiId) : null,
    apiHash: typeof raw?.apiHash === "string" ? raw.apiHash : "",
    sessionString: typeof raw?.sessionString === "string" ? raw.sessionString : "",
    downloadDir:
      typeof raw?.downloadDir === "string" && raw.downloadDir.trim()
        ? path.resolve(raw.downloadDir)
        : DEFAULT_DOWNLOAD_DIR,
    organizeByChat: typeof raw?.organizeByChat === "boolean" ? raw.organizeByChat : true,
    maxConcurrentDownloads:
      Number.isInteger(maxConcurrent) && maxConcurrent >= 1 && maxConcurrent <= 4
        ? maxConcurrent
        : 2,
  };
}

function maskSecret(secret) {
  if (!secret || secret.length <= 6) {
    return secret ? "******" : "";
  }
  return `${secret.slice(0, 3)}${"*".repeat(Math.min(16, secret.length - 6))}${secret.slice(-3)}`;
}

/**
 * Loads persisted state from disk (creating defaults if missing).
 * @returns {Promise<typeof DEFAULT_STATE>}
 */
export async function loadState() {
  if (cachedState) {
    return { ...cachedState };
  }

  try {
    const raw = await fs.readFile(STATE_FILE, "utf8");
    cachedState = normalizeState(JSON.parse(raw));
  } catch (err) {
    if (err.code !== "ENOENT") {
      console.error("Failed to read state.json, using defaults:", err.message);
    }
    cachedState = { ...DEFAULT_STATE };
  }
  return { ...cachedState };
}

/**
 * Atomically merges and persists updates to state.json.
 * @param {Partial<typeof DEFAULT_STATE>} patch
 * @returns {Promise<typeof DEFAULT_STATE>}
 */
export async function updateState(patch) {
  const run = async () => {
    const current = await loadState();
    const next = normalizeState({ ...current, ...patch });
    await fs.mkdir(DATA_DIR, { recursive: true });
    const tmpFile = `${STATE_FILE}.tmp`;
    await fs.writeFile(tmpFile, JSON.stringify(next, null, 2), "utf8");
    await fs.rename(tmpFile, STATE_FILE);
    cachedState = next;
    return { ...next };
  };

  writeChain = writeChain.then(run, run);
  return writeChain;
}

/**
 * Returns non-secret settings safe to send to the browser UI.
 * @returns {Promise<{ hasCredentials: boolean, apiId: number | null, maskedApiHash: string, downloadDir: string, organizeByChat: boolean, maxConcurrentDownloads: number }>}
 */
export async function getPublicSettings() {
  const state = await loadState();
  return {
    hasCredentials: Boolean(state.apiId && state.apiHash),
    apiId: state.apiId,
    maskedApiHash: maskSecret(state.apiHash),
    downloadDir: state.downloadDir,
    organizeByChat: state.organizeByChat,
    maxConcurrentDownloads: state.maxConcurrentDownloads,
  };
}
