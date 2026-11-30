import { getExtension, sanitizeSegment } from "./filenameUtils.js";
import { friendlyTelegramError, tgBrowserClient } from "./tgBrowserClient.js";

const IDB_NAME = "tg_vid_handles";
const IDB_STORE = "handles";
const IDB_KEY = "downloadDir";
const DOWNLOAD_CHUNK_SIZE = 512 * 1024;
const PROGRESS_THROTTLE_MS = 200;

function openHandleDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGetHandle() {
  const db = await openHandleDb().catch(() => null);
  if (!db) return null;
  return new Promise((resolve) => {
    const tx = db.transaction(IDB_STORE, "readonly");
    const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => resolve(null);
  });
}

async function idbSetHandle(handle) {
  const db = await openHandleDb().catch(() => null);
  if (!db) return;
  await new Promise((resolve) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    const store = tx.objectStore(IDB_STORE);
    if (handle) store.put(handle, IDB_KEY);
    else store.delete(IDB_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

async function findUniqueFileHandle(targetDir, desiredName) {
  const safeName = sanitizeSegment(desiredName, "video.mp4");
  const ext = getExtension(safeName);
  const base = ext ? safeName.slice(0, safeName.length - ext.length) : safeName;

  let counter = 0;
  while (counter < 1000) {
    const candidate = counter === 0 ? safeName : `${base} (${counter})${ext}`;
    try {
      await targetDir.getFileHandle(candidate, { create: false });
      counter += 1;
    } catch (err) {
      if (err?.name === "NotFoundError") {
        const handle = await targetDir.getFileHandle(candidate, { create: true });
        return { handle, fileName: candidate };
      }
      throw err;
    }
  }
  const fallbackName = `${base}_${Date.now()}${ext}`;
  const handle = await targetDir.getFileHandle(fallbackName, { create: true });
  return { handle, fileName: fallbackName };
}

const MAX_CACHED_BLOBS = 5;

function isIosDevice() {
  if (typeof navigator === "undefined") return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent || "") ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

function canWebShareFiles(file) {
  if (typeof navigator === "undefined" || typeof navigator.share !== "function") return false;
  if (typeof navigator.canShare !== "function") return false;
  try {
    return navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

function triggerBrowserSave(url, fileName) {
  const a = document.createElement("a");
  a.href = url;
  a.download = sanitizeSegment(fileName, "video.mp4");
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

class BrowserDownloadManager {
  constructor() {
    this.jobs = [];
    this.activeWorkers = 0;
    this.activeControllers = new Map();
    this.completedBlobs = new Map();
    this.dirHandle = null;
    this.listeners = new Set();
    this.lastEmitAt = 0;
    this.pendingTimer = null;
  }

  supportsDirectoryPicker() {
    return typeof window !== "undefined" && typeof window.showDirectoryPicker === "function";
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  getJobs() {
    return this.jobs.map((j) => ({ ...j }));
  }

  emitUpdate(immediate = false) {
    const now = Date.now();
    if (immediate || now - this.lastEmitAt >= PROGRESS_THROTTLE_MS) {
      if (this.pendingTimer) {
        clearTimeout(this.pendingTimer);
        this.pendingTimer = null;
      }
      this.lastEmitAt = now;
      const snapshot = this.getJobs();
      for (const fn of this.listeners) fn(snapshot);
      return;
    }

    if (!this.pendingTimer) {
      this.pendingTimer = setTimeout(() => {
        this.pendingTimer = null;
        this.lastEmitAt = Date.now();
        const snapshot = this.getJobs();
        for (const fn of this.listeners) fn(snapshot);
      }, PROGRESS_THROTTLE_MS);
    }
  }

  async initFolderHandle() {
    if (!this.supportsDirectoryPicker()) return this.getFolderStatus();
    this.dirHandle = await idbGetHandle();
    return this.getFolderStatus();
  }

  getFolderStatus() {
    return {
      supported: this.supportsDirectoryPicker(),
      hasHandle: Boolean(this.dirHandle),
      folderName: this.dirHandle?.name || "",
    };
  }

  async pickSaveFolder() {
    if (!this.supportsDirectoryPicker()) {
      throw new Error("Direct folder selection requires a Chromium browser (Chrome or Edge).");
    }
    const handle = await window.showDirectoryPicker({ mode: "readwrite" });
    this.dirHandle = handle;
    await idbSetHandle(handle);
    return this.getFolderStatus();
  }

  async clearSaveFolder() {
    this.dirHandle = null;
    await idbSetHandle(null);
    return this.getFolderStatus();
  }

  async ensureFolderPermission() {
    if (!this.dirHandle) return false;
    const current = await this.dirHandle.queryPermission({ mode: "readwrite" });
    if (current === "granted") return true;
    const requested = await this.dirHandle.requestPermission({ mode: "readwrite" });
    return requested === "granted";
  }

  async enqueueDownloads(items) {
    tgBrowserClient.requireClient();
    if (!Array.isArray(items) || items.length === 0) {
      throw new Error("At least one video item is required.");
    }

    if (this.dirHandle) {
      const granted = await this.ensureFolderPermission();
      if (!granted) {
        throw new Error(
          `Write permission for folder "${this.dirHandle.name}" was denied. Re-select it in Settings or switch to Browser Downloads.`
        );
      }
    }

    const created = [];
    for (const rawItem of items) {
      const chatId = String(rawItem?.chatId ?? "").trim();
      const messageId = Number(rawItem?.messageId);
      if (!chatId || !Number.isInteger(messageId) || messageId <= 0) continue;

      const duplicate = this.jobs.find(
        (j) =>
          j.chatId === chatId &&
          j.messageId === messageId &&
          (j.status === "queued" || j.status === "downloading")
      );
      if (duplicate) {
        created.push({ ...duplicate });
        continue;
      }

      const job = {
        id: crypto.randomUUID(),
        chatId,
        chatTitle: String(rawItem?.chatTitle || "Chat"),
        messageId,
        fileName: String(rawItem?.fileName || `video_${messageId}.mp4`),
        saveLocation: this.dirHandle ? `Folder: ${this.dirHandle.name}` : "Browser Downloads",
        status: "queued",
        totalBytes: Number(rawItem?.sizeBytes || 0),
        downloadedBytes: 0,
        percent: 0,
        speedBps: 0,
        etaSeconds: null,
        error: "",
        cancelRequested: false,
        hasBlob: false,
        blobUrl: "",
        canShare: false,
        createdAt: Date.now(),
        completedAt: null,
      };
      this.jobs.unshift(job);
      created.push({ ...job });
    }

    if (created.length === 0) {
      throw new Error("No valid video items provided.");
    }

    this.emitUpdate(true);
    void this.pumpQueue();
    return created;
  }

  async pumpQueue() {
    const settings = tgBrowserClient.getPublicSettings();
    const concurrency = settings.maxConcurrentDownloads || 2;

    while (this.activeWorkers < concurrency) {
      const nextJob = [...this.jobs].reverse().find((j) => j.status === "queued" && !j.cancelRequested);
      if (!nextJob) break;

      this.activeWorkers += 1;
      void this.runJob(nextJob).finally(() => {
        this.activeWorkers = Math.max(0, this.activeWorkers - 1);
        void this.pumpQueue();
      });
    }
  }

  async runJob(job) {
    const abortController = new AbortController();
    this.activeControllers.set(job.id, abortController);
    let writable = null;
    let targetDir = null;
    let createdFileName = "";

    try {
      job.status = "downloading";
      job.error = "";
      job.downloadedBytes = 0;
      job.percent = 0;
      job.speedBps = 0;
      job.etaSeconds = null;
      this.emitUpdate(true);

      if (job.cancelRequested) throw new Error("CANCELLED");

      const info = await tgBrowserClient.getFreshVideoMessage(job.chatId, job.messageId);
      if (info.noforwards) {
        throw new Error("Saving content is restricted in this chat by its administrators.");
      }

      job.chatTitle = info.chatMeta.title || job.chatTitle;
      job.fileName = info.fileName;
      job.totalBytes = info.totalSize || job.totalBytes;

      const settings = tgBrowserClient.getPublicSettings();
      const useFolder = Boolean(this.dirHandle);
      let chunks = null;

      if (useFolder) {
        targetDir = settings.organizeByChat
          ? await this.dirHandle.getDirectoryHandle(sanitizeSegment(job.chatTitle, "Chat"), { create: true })
          : this.dirHandle;
        const resolved = await findUniqueFileHandle(targetDir, job.fileName);
        createdFileName = resolved.fileName;
        job.fileName = createdFileName;
        job.saveLocation = settings.organizeByChat
          ? `${this.dirHandle.name}/${sanitizeSegment(job.chatTitle, "Chat")}/${createdFileName}`
          : `${this.dirHandle.name}/${createdFileName}`;
        writable = await resolved.handle.createWritable();
      } else {
        chunks = [];
        job.saveLocation = "Browser Downloads";
      }

      this.emitUpdate(true);

      let lastSampleAt = Date.now();
      let bytesSinceSample = 0;
      let emaSpeed = 0;

      for await (const chunk of info.client.iterDownload(info.media, {
        requestSize: DOWNLOAD_CHUNK_SIZE,
        signal: abortController.signal,
      })) {
        if (job.cancelRequested || abortController.signal.aborted) {
          throw new Error("CANCELLED");
        }

        if (writable) {
          await writable.write(chunk);
        } else {
          chunks.push(chunk);
        }

        job.downloadedBytes += chunk.length;
        bytesSinceSample += chunk.length;

        const now = Date.now();
        const elapsedMs = now - lastSampleAt;
        if (elapsedMs >= 400) {
          const instantSpeed = (bytesSinceSample * 1000) / elapsedMs;
          emaSpeed = emaSpeed === 0 ? instantSpeed : emaSpeed * 0.6 + instantSpeed * 0.4;
          job.speedBps = Math.round(emaSpeed);
          lastSampleAt = now;
          bytesSinceSample = 0;

          if (job.totalBytes > 0 && job.speedBps > 0) {
            const remainingBytes = Math.max(0, job.totalBytes - job.downloadedBytes);
            job.etaSeconds = Math.ceil(remainingBytes / job.speedBps);
          }
        }

        if (job.totalBytes > 0) {
          job.percent = Math.min(99.9, Number(((job.downloadedBytes / job.totalBytes) * 100).toFixed(1)));
        }

        this.emitUpdate(false);
      }

      if (job.cancelRequested) throw new Error("CANCELLED");

      if (writable) {
        await writable.close();
        writable = null;
      } else if (chunks) {
        const mimeType = info.mimeType || "video/mp4";
        const blob = new Blob(chunks, { type: mimeType });
        chunks = null;
        const entry = this.storeCompletedBlob(job, blob, mimeType);
        const fastCompletion = Date.now() - job.createdAt < 3500;
        if (!isIosDevice() || fastCompletion) {
          triggerBrowserSave(entry.url, job.fileName);
        }
      }

      job.status = "completed";
      job.percent = 100;
      job.speedBps = 0;
      job.etaSeconds = 0;
      job.completedAt = Date.now();
      this.emitUpdate(true);
    } catch (err) {
      if (writable) {
        await writable.abort().catch(() => {});
        writable = null;
        if (targetDir && createdFileName) {
          await targetDir.removeEntry(createdFileName).catch(() => {});
        }
      }

      if (job.cancelRequested || err?.message === "CANCELLED" || err?.name === "AbortError") {
        job.status = "cancelled";
        job.speedBps = 0;
        job.etaSeconds = null;
        job.error = "";
      } else {
        job.status = "error";
        job.speedBps = 0;
        job.etaSeconds = null;
        job.error = friendlyTelegramError(err);
      }
      this.emitUpdate(true);
    } finally {
      this.activeControllers.delete(job.id);
    }
  }

  cancelJob(jobId) {
    const job = this.jobs.find((j) => j.id === jobId);
    if (!job) return;
    if (job.status === "completed" || job.status === "cancelled" || job.status === "error") return;

    job.cancelRequested = true;
    const controller = this.activeControllers.get(job.id);
    if (controller) {
      controller.abort();
    } else if (job.status === "queued") {
      job.status = "cancelled";
      job.speedBps = 0;
      job.etaSeconds = null;
    }
    this.emitUpdate(true);
  }

  storeCompletedBlob(job, blob, mimeType) {
    this.releaseCompletedBlob(job.id);
    const url = URL.createObjectURL(blob);
    const safeName = sanitizeSegment(job.fileName, "video.mp4");
    const type = mimeType || "video/mp4";
    let canShare = false;
    try {
      const file = new File([blob], safeName, { type });
      canShare = canWebShareFiles(file);
    } catch {
      canShare = false;
    }

    const entry = { blob, url, fileName: safeName, mimeType: type };
    this.completedBlobs.set(job.id, entry);

    while (this.completedBlobs.size > MAX_CACHED_BLOBS) {
      const oldestId = this.completedBlobs.keys().next().value;
      if (!oldestId) break;
      this.releaseCompletedBlob(oldestId);
      const oldestJob = this.jobs.find((j) => j.id === oldestId);
      if (oldestJob) {
        oldestJob.hasBlob = false;
        oldestJob.blobUrl = "";
        oldestJob.canShare = false;
      }
    }

    job.hasBlob = true;
    job.blobUrl = url;
    job.canShare = canShare;
    return entry;
  }

  releaseCompletedBlob(jobId) {
    const existing = this.completedBlobs.get(jobId);
    if (!existing) return;
    URL.revokeObjectURL(existing.url);
    this.completedBlobs.delete(jobId);
  }

  async shareJobFile(jobId) {
    const entry = this.completedBlobs.get(jobId);
    if (!entry) {
      throw new Error("Video data is no longer in memory. Tap Save Video to download again.");
    }
    const file = new File([entry.blob], entry.fileName, { type: entry.mimeType || "video/mp4" });
    if (!canWebShareFiles(file)) {
      throw new Error("Share Sheet is not available for files here. Tap Save File instead.");
    }
    await navigator.share({
      files: [file],
      title: entry.fileName,
    });
  }

  retryJob(jobId) {
    const job = this.jobs.find((j) => j.id === jobId);
    if (!job || (job.status !== "error" && job.status !== "cancelled")) return;

    this.releaseCompletedBlob(job.id);
    job.status = "queued";
    job.cancelRequested = false;
    job.downloadedBytes = 0;
    job.percent = 0;
    job.speedBps = 0;
    job.etaSeconds = null;
    job.error = "";
    job.hasBlob = false;
    job.blobUrl = "";
    job.canShare = false;
    job.completedAt = null;

    this.emitUpdate(true);
    void this.pumpQueue();
  }

  clearFinishedJobs() {
    for (const job of this.jobs) {
      if (job.status !== "queued" && job.status !== "downloading") {
        this.releaseCompletedBlob(job.id);
      }
    }
    this.jobs = this.jobs.filter((j) => j.status === "queued" || j.status === "downloading");
    this.emitUpdate(true);
  }

  async loadPreviewBlob(chatId, messageId, { onProgress, signal } = {}) {
    const info = await tgBrowserClient.getFreshVideoMessage(chatId, messageId);
    if (info.noforwards) {
      throw new Error("Saving or streaming content is restricted in this chat by its administrators.");
    }

    const chunks = [];
    let loaded = 0;
    for await (const chunk of info.client.iterDownload(info.media, {
      requestSize: DOWNLOAD_CHUNK_SIZE,
      signal,
    })) {
      if (signal?.aborted) throw new Error("ABORTED");
      chunks.push(chunk);
      loaded += chunk.length;
      if (onProgress) onProgress(loaded, info.totalSize);
    }

    return new Blob(chunks, { type: info.mimeType || "video/mp4" });
  }
}

export const browserDownloader = new BrowserDownloadManager();
