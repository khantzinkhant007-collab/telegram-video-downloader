import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { downloadManager } from "./downloadManager.js";
import { getPublicSettings, updateState } from "./store.js";
import { friendlyTelegramError, telegramService } from "./telegramService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, "..", "public");

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(PUBLIC_DIR));

const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

// SSE event stream
const sseClients = new Set();

function broadcastSse(eventName, payload) {
  const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    if (!res.writableEnded && !res.destroyed) {
      res.write(data);
    }
  }
}

telegramService.on("auth_state", (state) => {
  broadcastSse("auth_state", state);
});

downloadManager.on("downloads_update", (jobs) => {
  broadcastSse("downloads_update", jobs);
});

app.get(
  "/api/events",
  asyncHandler(async (req, res) => {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    const settings = await getPublicSettings();
    const initPayload = {
      type: "init",
      auth: telegramService.getAuthState(),
      settings,
      downloads: downloadManager.getJobs(),
    };
    res.write(`event: init\ndata: ${JSON.stringify(initPayload)}\n\n`);

    sseClients.add(res);
    const heartbeat = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(": ping\n\n");
      }
    }, 20000);

    req.on("close", () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
  })
);

// Auth endpoints
app.get(
  "/api/auth/status",
  asyncHandler(async (_req, res) => {
    const settings = await getPublicSettings();
    res.json({
      ...telegramService.getAuthState(),
      settings,
    });
  })
);

app.post(
  "/api/auth/credentials",
  asyncHandler(async (req, res) => {
    const { apiId, apiHash } = req.body || {};
    await telegramService.setCredentials(apiId, apiHash);
    const settings = await getPublicSettings();
    res.json({ ok: true, settings });
  })
);

app.post(
  "/api/auth/phone/start",
  asyncHandler(async (req, res) => {
    const { phoneNumber, apiId, apiHash } = req.body || {};
    const auth = await telegramService.startPhoneLogin({ phoneNumber, apiId, apiHash });
    const settings = await getPublicSettings();
    res.json({ auth, settings });
  })
);

app.post(
  "/api/auth/qr/start",
  asyncHandler(async (req, res) => {
    const { apiId, apiHash } = req.body || {};
    const auth = await telegramService.startQrLogin({ apiId, apiHash });
    const settings = await getPublicSettings();
    res.json({ auth, settings });
  })
);

app.post(
  "/api/auth/submit",
  asyncHandler(async (req, res) => {
    const { value } = req.body || {};
    const auth = await telegramService.submitAuthInput(value);
    res.json({ auth });
  })
);

app.post(
  "/api/auth/cancel",
  asyncHandler(async (_req, res) => {
    const auth = await telegramService.cancelAuth();
    res.json({ auth });
  })
);

app.post(
  "/api/auth/logout",
  asyncHandler(async (_req, res) => {
    const auth = await telegramService.logout();
    res.json({ auth });
  })
);

// Settings endpoints
app.get(
  "/api/settings",
  asyncHandler(async (_req, res) => {
    const settings = await getPublicSettings();
    res.json(settings);
  })
);

app.put(
  "/api/settings",
  asyncHandler(async (req, res) => {
    const { downloadDir, organizeByChat, maxConcurrentDownloads } = req.body || {};
    const patch = {};

    if (downloadDir !== undefined) {
      const trimmedDir = String(downloadDir ?? "").trim();
      if (!trimmedDir) {
        const err = new Error("Download folder path cannot be empty");
        err.statusCode = 400;
        throw err;
      }
      const resolvedDir = path.resolve(trimmedDir);
      await fsp.mkdir(resolvedDir, { recursive: true });
      const testFile = path.join(resolvedDir, `.tg_write_test_${Date.now()}`);
      await fsp.writeFile(testFile, "");
      await fsp.unlink(testFile);
      patch.downloadDir = resolvedDir;
    }

    if (organizeByChat !== undefined) {
      patch.organizeByChat = Boolean(organizeByChat);
    }

    if (maxConcurrentDownloads !== undefined) {
      const num = Number(maxConcurrentDownloads);
      if (!Number.isInteger(num) || num < 1 || num > 4) {
        const err = new Error("Max simultaneous downloads must be an integer between 1 and 4");
        err.statusCode = 400;
        throw err;
      }
      patch.maxConcurrentDownloads = num;
    }

    await updateState(patch);
    const settings = await getPublicSettings();
    void downloadManager.pumpQueue();
    res.json(settings);
  })
);

// Telegram chat & video endpoints
app.get(
  "/api/dialogs",
  asyncHandler(async (req, res) => {
    const dialogs = await telegramService.getDialogs(req.query.limit);
    res.json({ dialogs });
  })
);

app.get(
  "/api/chats/resolve",
  asyncHandler(async (req, res) => {
    const chat = await telegramService.resolveChat(req.query.q);
    res.json({ chat });
  })
);

app.get(
  "/api/chats/:chatId/messages",
  asyncHandler(async (req, res) => {
    const result = await telegramService.getChatMessages(req.params.chatId, {
      mode: req.query.mode || "videos",
      limit: req.query.limit || 30,
      offsetId: req.query.offsetId || 0,
    });
    res.json(result);
  })
);

app.get(
  "/api/chats/:chatId/messages/:messageId/thumb",
  asyncHandler(async (req, res) => {
    const buf = await telegramService.getMessageThumb(req.params.chatId, req.params.messageId);
    if (!buf) {
      res.status(204).end();
      return;
    }
    res.set({
      "Content-Type": "image/jpeg",
      "Cache-Control": "private, max-age=3600",
      "Content-Length": String(buf.length),
    });
    res.send(buf);
  })
);

app.get(
  "/api/chats/:chatId/messages/:messageId/stream",
  asyncHandler(async (req, res) => {
    await telegramService.streamMessageVideo(req.params.chatId, req.params.messageId, req, res, {
      asAttachment: false,
    });
  })
);

app.get(
  "/api/chats/:chatId/messages/:messageId/download",
  asyncHandler(async (req, res) => {
    await telegramService.streamMessageVideo(req.params.chatId, req.params.messageId, req, res, {
      asAttachment: true,
    });
  })
);

// Download manager endpoints
app.get(
  "/api/downloads",
  asyncHandler(async (_req, res) => {
    res.json({ downloads: downloadManager.getJobs() });
  })
);

app.post(
  "/api/downloads",
  asyncHandler(async (req, res) => {
    const { items } = req.body || {};
    const jobs = await downloadManager.enqueueDownloads(items);
    res.status(202).json({ jobs, downloads: downloadManager.getJobs() });
  })
);

app.delete(
  "/api/downloads/:jobId",
  asyncHandler(async (req, res) => {
    const job = downloadManager.cancelJob(req.params.jobId);
    res.json({ job });
  })
);

app.post(
  "/api/downloads/:jobId/retry",
  asyncHandler(async (req, res) => {
    const job = downloadManager.retryJob(req.params.jobId);
    res.json({ job });
  })
);

app.post(
  "/api/downloads/clear",
  asyncHandler(async (_req, res) => {
    const downloads = downloadManager.clearFinishedJobs();
    res.json({ downloads });
  })
);

app.post(
  "/api/downloads/:jobId/reveal",
  asyncHandler(async (req, res) => {
    const job = downloadManager.getJob(req.params.jobId);
    if (!job) {
      const err = new Error("Download job not found");
      err.statusCode = 404;
      throw err;
    }
    if (job.status !== "completed" || !job.savePath || !fs.existsSync(job.savePath)) {
      const err = new Error("File is not available on disk");
      err.statusCode = 400;
      throw err;
    }
    if (process.platform !== "win32") {
      res.json({ ok: true, path: job.savePath });
      return;
    }

    await new Promise((resolve, reject) => {
      execFile("explorer.exe", [`/select,${job.savePath}`], (err) => {
        // Windows Explorer routinely exits with code 1 on /select even when successful
        if (err && err.code !== 1) {
          reject(err);
          return;
        }
        resolve();
      });
    });
    res.json({ ok: true, path: job.savePath });
  })
);

// Global error handler
app.use((err, _req, res, _next) => {
  const status = err?.statusCode || 500;
  const message = friendlyTelegramError(err);
  if (status >= 500) {
    console.error("Server error:", err);
  }
  if (!res.headersSent) {
    res.status(status).json({ error: message });
  }
});

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled rejection:", reason);
});

process.on("uncaughtException", (err) => {
  console.error("Uncaught exception:", err);
});

function listenOnAvailablePort(startPort, maxPort) {
  return new Promise((resolve, reject) => {
    const tryPort = (port) => {
      const server = app.listen(port, "127.0.0.1", () => {
        resolve({ server, port });
      });
      server.on("error", (err) => {
        if (err.code === "EADDRINUSE" && port < maxPort) {
          tryPort(port + 1);
          return;
        }
        reject(err);
      });
    };
    tryPort(startPort);
  });
}

const basePort = Number(process.env.PORT) || 3000;
listenOnAvailablePort(basePort, basePort + 10)
  .then(({ port }) => {
    console.log(`Server listening at http://localhost:${port}`);
    void telegramService.initFromStore().catch((err) => {
      console.error("Initial session restore failed:", err);
    });
  })
  .catch((err) => {
    console.error("Failed to start server:", err);
    process.exit(1);
  });
