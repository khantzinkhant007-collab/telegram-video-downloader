import crypto from "node:crypto";
import EventEmitter, { once } from "node:events";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { finished } from "node:stream/promises";
import { loadState } from "./store.js";
import { friendlyTelegramError, telegramService } from "./telegramService.js";
import { resolveUniqueSavePath } from "./utils/paths.js";

const DOWNLOAD_CHUNK_SIZE = 512 * 1024;
const PROGRESS_BROADCAST_MS = 250;

class DownloadManager extends EventEmitter {
  constructor() {
    super();
    this.jobs = [];
    this.activeWorkers = 0;
    this.activeControllers = new Map();
    this.lastEmitAt = 0;
    this.pendingTimer = null;
  }

  serializeJob(job) {
    return {
      id: job.id,
      chatId: job.chatId,
      chatTitle: job.chatTitle,
      messageId: job.messageId,
      fileName: job.fileName,
      savePath: job.savePath,
      status: job.status,
      totalBytes: job.totalBytes,
      downloadedBytes: job.downloadedBytes,
      percent: job.percent,
      speedBps: job.speedBps,
      etaSeconds: job.etaSeconds,
      error: job.error,
      createdAt: job.createdAt,
      completedAt: job.completedAt,
    };
  }

  getJobs() {
    return this.jobs.map((job) => this.serializeJob(job));
  }

  getJob(jobId) {
    return this.jobs.find((job) => job.id === jobId) || null;
  }

  emitUpdate(immediate = false) {
    const now = Date.now();
    if (immediate || now - this.lastEmitAt >= PROGRESS_BROADCAST_MS) {
      if (this.pendingTimer) {
        clearTimeout(this.pendingTimer);
        this.pendingTimer = null;
      }
      this.lastEmitAt = now;
      this.emit("downloads_update", this.getJobs());
      return;
    }

    if (!this.pendingTimer) {
      this.pendingTimer = setTimeout(() => {
        this.pendingTimer = null;
        this.lastEmitAt = Date.now();
        this.emit("downloads_update", this.getJobs());
      }, PROGRESS_BROADCAST_MS);
    }
  }

  async enqueueDownloads(items) {
    telegramService.requireClient();
    if (!Array.isArray(items) || items.length === 0) {
      const err = new Error("At least one video item is required");
      err.statusCode = 400;
      throw err;
    }

    const created = [];
    for (const rawItem of items) {
      const chatId = String(rawItem?.chatId ?? "").trim();
      const messageId = Number(rawItem?.messageId);
      if (!chatId || !Number.isInteger(messageId) || messageId <= 0) {
        continue;
      }

      const duplicate = this.jobs.find(
        (j) =>
          j.chatId === chatId &&
          j.messageId === messageId &&
          (j.status === "queued" || j.status === "downloading")
      );
      if (duplicate) {
        created.push(this.serializeJob(duplicate));
        continue;
      }

      const job = {
        id: crypto.randomUUID(),
        chatId,
        chatTitle: String(rawItem?.chatTitle || "Chat"),
        messageId,
        fileName: String(rawItem?.fileName || `video_${messageId}.mp4`),
        savePath: "",
        status: "queued",
        totalBytes: Number(rawItem?.sizeBytes || 0),
        downloadedBytes: 0,
        percent: 0,
        speedBps: 0,
        etaSeconds: null,
        error: "",
        cancelRequested: false,
        createdAt: Date.now(),
        completedAt: null,
      };
      this.jobs.unshift(job);
      created.push(this.serializeJob(job));
    }

    if (created.length === 0) {
      const err = new Error("No valid video items provided");
      err.statusCode = 400;
      throw err;
    }

    this.emitUpdate(true);
    void this.pumpQueue();
    return created;
  }

  async pumpQueue() {
    const state = await loadState();
    const concurrency = state.maxConcurrentDownloads || 2;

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
    let partPath = "";
    let writeStream = null;

    try {
      job.status = "downloading";
      job.error = "";
      job.downloadedBytes = 0;
      job.percent = 0;
      job.speedBps = 0;
      job.etaSeconds = null;
      this.emitUpdate(true);

      if (job.cancelRequested) {
        throw new Error("CANCELLED");
      }

      const info = await telegramService.getFreshVideoMessage(job.chatId, job.messageId);
      if (info.noforwards) {
        throw new Error("Saving content is restricted in this chat by its administrators.");
      }

      job.chatTitle = info.chatMeta.title || job.chatTitle;
      job.fileName = info.fileName;
      job.totalBytes = info.totalSize || job.totalBytes;

      const settings = await loadState();
      const savePath = await resolveUniqueSavePath({
        downloadDir: settings.downloadDir,
        chatTitle: job.chatTitle,
        organizeByChat: settings.organizeByChat,
        fileName: job.fileName,
      });

      job.savePath = savePath;
      partPath = `${savePath}.part`;
      this.emitUpdate(true);

      writeStream = fs.createWriteStream(partPath);
      const streamErrorPromise = new Promise((_, reject) => {
        writeStream.once("error", reject);
      });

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

        if (!writeStream.write(chunk)) {
          await Promise.race([once(writeStream, "drain"), streamErrorPromise]);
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

      if (job.cancelRequested) {
        throw new Error("CANCELLED");
      }

      writeStream.end();
      await finished(writeStream);
      writeStream = null;

      await fsp.rename(partPath, savePath);
      partPath = "";

      job.status = "completed";
      job.percent = 100;
      job.speedBps = 0;
      job.etaSeconds = 0;
      job.completedAt = Date.now();
      this.emitUpdate(true);
    } catch (err) {
      if (writeStream) {
        writeStream.destroy();
        writeStream = null;
      }
      if (partPath) {
        await fsp.unlink(partPath).catch(() => {});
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
    const job = this.getJob(jobId);
    if (!job) {
      const err = new Error("Download job not found");
      err.statusCode = 404;
      throw err;
    }

    if (job.status === "completed" || job.status === "cancelled" || job.status === "error") {
      return this.serializeJob(job);
    }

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
    return this.serializeJob(job);
  }

  retryJob(jobId) {
    const job = this.getJob(jobId);
    if (!job) {
      const err = new Error("Download job not found");
      err.statusCode = 404;
      throw err;
    }

    if (job.status !== "error" && job.status !== "cancelled") {
      const err = new Error("Only failed or cancelled downloads can be retried");
      err.statusCode = 400;
      throw err;
    }

    job.status = "queued";
    job.cancelRequested = false;
    job.downloadedBytes = 0;
    job.percent = 0;
    job.speedBps = 0;
    job.etaSeconds = null;
    job.error = "";
    job.completedAt = null;

    this.emitUpdate(true);
    void this.pumpQueue();
    return this.serializeJob(job);
  }

  clearFinishedJobs() {
    this.jobs = this.jobs.filter((job) => job.status === "queued" || job.status === "downloading");
    this.emitUpdate(true);
    return this.getJobs();
  }
}

export const downloadManager = new DownloadManager();
