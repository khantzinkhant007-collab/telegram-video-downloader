import QRCode from "qrcode";
import { Api, Logger, TelegramClient, WebSocketTransport, errors } from "teleproto";
import { LogLevel } from "teleproto/extensions/Logger";
import { StringSession } from "teleproto/sessions";
import { buildVideoFilename, bytesToBase64Url, getExtension } from "./filenameUtils.js";

const STORAGE_KEY = "tg_vid_web_v1";
const VIDEO_EXTS = new Set([".mp4", ".mkv", ".webm", ".mov", ".avi", ".m4v", ".ts", ".flv", ".wmv"]);
const THUMB_CACHE_LIMIT = 200;

function toPlainId(val) {
  return val == null ? "" : val.toString();
}

function toPlainNumber(val) {
  if (typeof val === "number") return val;
  if (val == null) return 0;
  return Number(val.toString());
}

function formatCodeType(info) {
  const type = info?.type;
  switch (type) {
    case "app":
      return "Telegram app (check your other Telegram devices)";
    case "sms":
      return "SMS";
    case "call":
      return "Phone call";
    case "flashCall":
      return "Flash call";
    case "missedCall":
      return "Missed call";
    case "fragment":
      return "Fragment";
    default:
      return type || "Telegram";
  }
}

export function friendlyTelegramError(err) {
  if (!err) return "Unknown error";
  const code = err.errorMessage || "";
  if (err.message === "AUTH_USER_CANCEL" || err.name === "AbortError") {
    return "Authentication cancelled";
  }
  if (code === "PHONE_NUMBER_INVALID") {
    return "Invalid phone number. Use full international format like +15551234567.";
  }
  if (code === "PHONE_CODE_INVALID" || code === "PHONE_CODE_EMPTY") {
    return "The verification code is incorrect. Please check and try again.";
  }
  if (code === "PHONE_CODE_EXPIRED") {
    return "That verification code has expired. Please start login again.";
  }
  if (code === "PASSWORD_HASH_INVALID") {
    return "Incorrect 2FA password. Please try again.";
  }
  if (code === "API_ID_INVALID") {
    return "Invalid Telegram API ID or API Hash. Check your credentials at my.telegram.org.";
  }
  if (code === "PHONE_NUMBER_BANNED") {
    return "This phone number is banned on Telegram.";
  }
  if (code.startsWith("FLOOD_WAIT_") || err instanceof errors.FloodWaitError) {
    const secs = err.seconds || Number(code.replace("FLOOD_WAIT_", "")) || 60;
    return `Telegram rate limit reached. Please wait ${secs} seconds before trying again.`;
  }
  if (code === "SESSION_REVOKED" || code === "AUTH_KEY_UNREGISTERED") {
    return "Your Telegram session has expired or was revoked. Please sign in again.";
  }
  return err.message || code || "Telegram request failed";
}

function maskSecret(secret) {
  if (!secret || secret.length <= 6) return secret ? "******" : "";
  return `${secret.slice(0, 3)}${"*".repeat(Math.min(16, secret.length - 6))}${secret.slice(-3)}`;
}

function serializeUser(user) {
  if (!user) return null;
  return {
    id: toPlainId(user.id),
    firstName: user.firstName || "",
    lastName: user.lastName || "",
    username: user.username || "",
    phone: user.phone || "",
  };
}

function getEntityTitle(entity, fallback = "Chat") {
  if (!entity) return fallback;
  if (entity.title) return entity.title;
  const fullName = [entity.firstName, entity.lastName].filter(Boolean).join(" ").trim();
  if (fullName) return fullName;
  if (entity.username) return `@${entity.username}`;
  return fallback;
}

function pickBestImageThumb(thumbs) {
  if (!Array.isArray(thumbs) || thumbs.length === 0) return null;
  const photoSizes = thumbs.filter((t) => t instanceof Api.PhotoSize);
  if (photoSizes.length > 0) {
    const preferred = photoSizes.find((t) => t.type === "m") || photoSizes.find((t) => t.type === "s");
    if (preferred) return preferred;
    return photoSizes.sort((a, b) => (b.size || 0) - (a.size || 0))[0];
  }
  const cached = thumbs.find((t) => t instanceof Api.PhotoCachedSize);
  if (cached) return cached;
  const stripped = thumbs.find((t) => t instanceof Api.PhotoStrippedSize);
  if (stripped) return stripped;
  const progressive = thumbs.find((t) => t instanceof Api.PhotoSizeProgressive);
  if (progressive) return 0;
  return null;
}

function extractVideoDocument(media) {
  if (!media) return { doc: null, isWebPageMedia: false };
  if (media instanceof Api.MessageMediaDocument && media.document instanceof Api.Document) {
    return { doc: media.document, isWebPageMedia: false };
  }
  if (
    media instanceof Api.MessageMediaWebPage &&
    media.webpage instanceof Api.WebPage &&
    media.webpage.document instanceof Api.Document
  ) {
    return { doc: media.webpage.document, isWebPageMedia: true };
  }
  return { doc: null, isWebPageMedia: false };
}

function isVideoDocument(doc, filenameAttr) {
  if (!doc) return false;
  if (doc.attributes?.some((a) => a instanceof Api.DocumentAttributeVideo)) return true;
  if (doc.mimeType && doc.mimeType.toLowerCase().startsWith("video/")) return true;
  if (filenameAttr?.fileName) {
    const ext = getExtension(filenameAttr.fileName).toLowerCase();
    if (VIDEO_EXTS.has(ext)) return true;
  }
  return false;
}

function readStoredConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {
        apiId: null,
        apiHash: "",
        sessionString: "",
        organizeByChat: true,
        maxConcurrentDownloads: 2,
      };
    }
    const parsed = JSON.parse(raw);
    const maxConcurrent = Number(parsed?.maxConcurrentDownloads);
    return {
      apiId: parsed?.apiId ? Number(parsed.apiId) : null,
      apiHash: typeof parsed?.apiHash === "string" ? parsed.apiHash : "",
      sessionString: typeof parsed?.sessionString === "string" ? parsed.sessionString : "",
      organizeByChat: typeof parsed?.organizeByChat === "boolean" ? parsed.organizeByChat : true,
      maxConcurrentDownloads:
        Number.isInteger(maxConcurrent) && maxConcurrent >= 1 && maxConcurrent <= 4 ? maxConcurrent : 2,
    };
  } catch {
    return {
      apiId: null,
      apiHash: "",
      sessionString: "",
      organizeByChat: true,
      maxConcurrentDownloads: 2,
    };
  }
}

function writeStoredConfig(patch) {
  const next = { ...readStoredConfig(), ...patch };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  return next;
}

class TelegramBrowserClient {
  constructor() {
    this.client = null;
    this.currentUser = null;
    this.pendingAuthClient = null;
    this.pendingAuthAbort = null;
    this.pendingInput = null;
    this.transitionWaiter = null;
    this.lastAuthError = "";
    this.peerCache = new Map();
    this.chatMetaCache = new Map();
    this.thumbUrlCache = new Map();
    this.listeners = new Set();

    this.authState = {
      status: "unauthenticated",
      method: null,
      phoneNumber: "",
      codeType: "",
      hint: "",
      emailPattern: "",
      qrDataUrl: "",
      qrExpires: 0,
      user: null,
      error: "",
    };
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emitAuthState() {
    const snapshot = this.getAuthState();
    for (const fn of this.listeners) {
      fn(snapshot);
    }
  }

  setAuthState(patch) {
    this.authState = { ...this.authState, ...patch };
    this.emitAuthState();
  }

  getAuthState() {
    return { ...this.authState };
  }

  getPublicSettings() {
    const cfg = readStoredConfig();
    return {
      hasCredentials: Boolean(cfg.apiId && cfg.apiHash),
      apiId: cfg.apiId,
      maskedApiHash: maskSecret(cfg.apiHash),
      organizeByChat: cfg.organizeByChat,
      maxConcurrentDownloads: cfg.maxConcurrentDownloads,
    };
  }

  updatePreferences({ organizeByChat, maxConcurrentDownloads }) {
    const patch = {};
    if (organizeByChat !== undefined) {
      patch.organizeByChat = Boolean(organizeByChat);
    }
    if (maxConcurrentDownloads !== undefined) {
      const n = Number(maxConcurrentDownloads);
      if (!Number.isInteger(n) || n < 1 || n > 4) {
        throw new Error("Max simultaneous downloads must be an integer between 1 and 4.");
      }
      patch.maxConcurrentDownloads = n;
    }
    writeStoredConfig(patch);
    return this.getPublicSettings();
  }

  createLogger() {
    return new Logger(LogLevel.WARN);
  }

  createClient(sessionString, apiId, apiHash) {
    return new TelegramClient(new StringSession(sessionString), Number(apiId), apiHash, {
      transport: new WebSocketTransport(),
      connectionRetries: 5,
      baseLogger: this.createLogger(),
    });
  }

  requireClient() {
    if (!this.client || this.authState.status !== "authenticated") {
      throw new Error("Not authenticated with Telegram.");
    }
    return this.client;
  }

  resolveTransition() {
    if (this.transitionWaiter) {
      const { resolve, timer } = this.transitionWaiter;
      clearTimeout(timer);
      this.transitionWaiter = null;
      resolve(this.getAuthState());
    }
  }

  waitForTransition(timeoutMs = 45000) {
    this.resolveTransition();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.transitionWaiter) {
          this.transitionWaiter = null;
          reject(new Error("Timed out waiting for Telegram response. Check your network connection."));
        }
      }, timeoutMs);
      this.transitionWaiter = { resolve, timer };
    });
  }

  waitForInput(status, meta = {}) {
    const error = this.lastAuthError;
    this.lastAuthError = "";

    return new Promise((resolve, reject) => {
      this.pendingInput = { resolve, reject, step: status };
      this.setAuthState({ status, error, ...meta });
      this.resolveTransition();
    });
  }

  clearThumbCache() {
    for (const url of this.thumbUrlCache.values()) {
      URL.revokeObjectURL(url);
    }
    this.thumbUrlCache.clear();
  }

  async initFromStorage() {
    const cfg = readStoredConfig();
    if (!cfg.apiId || !cfg.apiHash || !cfg.sessionString) {
      this.setAuthState({ status: "unauthenticated", user: null, error: "" });
      return;
    }

    this.setAuthState({ status: "connecting", error: "" });
    const client = this.createClient(cfg.sessionString, cfg.apiId, cfg.apiHash);

    try {
      await client.connect();
      const authorized = await client.checkAuthorization();
      if (!authorized) {
        await client.disconnect().catch(() => {});
        writeStoredConfig({ sessionString: "" });
        this.setAuthState({ status: "unauthenticated", user: null, error: "" });
        return;
      }

      const me = await client.getMe();
      this.client = client;
      this.currentUser = serializeUser(me);
      this.setAuthState({
        status: "authenticated",
        method: null,
        user: this.currentUser,
        qrDataUrl: "",
        error: "",
      });
    } catch (err) {
      await client.disconnect().catch(() => {});
      if (
        err instanceof errors.SessionRevokedError ||
        err instanceof errors.AuthKeyUnregisteredError ||
        err.errorMessage === "SESSION_REVOKED" ||
        err.errorMessage === "AUTH_KEY_UNREGISTERED"
      ) {
        writeStoredConfig({ sessionString: "" });
      }
      this.setAuthState({
        status: "unauthenticated",
        user: null,
        error: friendlyTelegramError(err),
      });
    }
  }

  saveCredentials(apiId, apiHash) {
    const parsedId = Number(apiId);
    const trimmedHash = String(apiHash ?? "").trim();

    if (!Number.isInteger(parsedId) || parsedId <= 0) {
      throw new Error("API ID must be a positive integer from my.telegram.org.");
    }
    if (!trimmedHash || trimmedHash.length < 16) {
      throw new Error("API Hash appears invalid. Copy the 32-character api_hash from my.telegram.org.");
    }

    writeStoredConfig({ apiId: parsedId, apiHash: trimmedHash });
    return this.getPublicSettings();
  }

  ensureCredentials(maybeApiId, maybeApiHash) {
    if (
      maybeApiId !== undefined &&
      maybeApiHash !== undefined &&
      String(maybeApiId).trim() &&
      String(maybeApiHash).trim()
    ) {
      this.saveCredentials(maybeApiId, maybeApiHash);
    }
    const cfg = readStoredConfig();
    if (!cfg.apiId || !cfg.apiHash) {
      throw new Error("Please save your Telegram API ID and API Hash first.");
    }
    return { apiId: Number(cfg.apiId), apiHash: cfg.apiHash };
  }

  async cleanupPendingAuth() {
    if (this.pendingAuthAbort) {
      this.pendingAuthAbort.abort();
      this.pendingAuthAbort = null;
    }
    if (this.pendingInput) {
      const pending = this.pendingInput;
      this.pendingInput = null;
      pending.reject(new Error("AUTH_USER_CANCEL"));
    }
    if (this.pendingAuthClient) {
      const oldClient = this.pendingAuthClient;
      this.pendingAuthClient = null;
      await oldClient.disconnect().catch(() => {});
    }
    this.lastAuthError = "";
  }

  async finalizeAuthClient(client) {
    const sessionString = client.session.save() || "";
    const me = await client.getMe();
    const user = serializeUser(me);

    if (this.client && this.client !== client) {
      await this.client.disconnect().catch(() => {});
    }

    this.client = client;
    this.pendingAuthClient = null;
    this.pendingAuthAbort = null;
    this.pendingInput = null;
    this.lastAuthError = "";
    this.currentUser = user;
    this.peerCache.clear();
    this.chatMetaCache.clear();
    this.clearThumbCache();

    writeStoredConfig({ sessionString });

    this.setAuthState({
      status: "authenticated",
      user,
      qrDataUrl: "",
      qrExpires: 0,
      codeType: "",
      hint: "",
      emailPattern: "",
      error: "",
    });
    this.resolveTransition();
  }

  handleAuthOnError(err) {
    const code = err?.errorMessage || "";
    if (err?.message === "AUTH_USER_CANCEL" || err?.name === "AbortError") {
      return true;
    }
    const fatalCodes = new Set([
      "API_ID_INVALID",
      "API_ID_PUBLISHED_FLOOD",
      "PHONE_NUMBER_INVALID",
      "PHONE_NUMBER_BANNED",
      "AUTH_KEY_DUPLICATED",
    ]);
    this.lastAuthError = friendlyTelegramError(err);
    if (fatalCodes.has(code) || err instanceof errors.FloodWaitError) {
      return true;
    }
    return false;
  }

  async startPhoneLogin({ phoneNumber, apiId, apiHash }) {
    const cleanPhone = String(phoneNumber ?? "").trim();
    if (!cleanPhone || cleanPhone.length < 6) {
      throw new Error("Enter your phone number in international format, e.g. +15551234567.");
    }

    const creds = this.ensureCredentials(apiId, apiHash);
    await this.cleanupPendingAuth();

    const client = this.createClient("", creds.apiId, creds.apiHash);
    this.pendingAuthClient = client;
    this.setAuthState({
      status: "connecting",
      method: "phone",
      phoneNumber: cleanPhone,
      qrDataUrl: "",
      codeType: "",
      hint: "",
      emailPattern: "",
      error: "",
    });

    const transition = this.waitForTransition();

    client
      .start({
        phoneNumber: cleanPhone,
        phoneCode: (_, info) =>
          this.waitForInput("awaiting_code", {
            codeType: formatCodeType(info),
          }),
        password: (hint) =>
          this.waitForInput("awaiting_password", {
            hint: hint || "",
          }),
        emailAddress: () => this.waitForInput("awaiting_email", {}),
        emailVerification: (opts) =>
          this.waitForInput("awaiting_email_code", {
            emailPattern: opts?.emailPattern || "",
          }),
        onError: (err) => this.handleAuthOnError(err),
      })
      .then(async () => {
        if (this.pendingAuthClient === client) {
          await this.finalizeAuthClient(client);
        }
      })
      .catch(async (err) => {
        if (this.pendingAuthClient !== client) return;
        await client.disconnect().catch(() => {});
        this.pendingAuthClient = null;
        this.pendingInput = null;
        if (err?.message === "AUTH_USER_CANCEL") {
          this.setAuthState({ status: "unauthenticated", method: null, error: "" });
        } else {
          this.setAuthState({
            status: "error",
            error: this.lastAuthError || friendlyTelegramError(err),
          });
        }
        this.lastAuthError = "";
        this.resolveTransition();
      });

    return transition;
  }

  async startQrLogin({ apiId, apiHash } = {}) {
    const creds = this.ensureCredentials(apiId, apiHash);
    await this.cleanupPendingAuth();

    const abortController = new AbortController();
    const client = this.createClient("", creds.apiId, creds.apiHash);
    this.pendingAuthClient = client;
    this.pendingAuthAbort = abortController;

    this.setAuthState({
      status: "connecting",
      method: "qr",
      phoneNumber: "",
      qrDataUrl: "",
      qrExpires: 0,
      hint: "",
      error: "",
    });

    const transition = this.waitForTransition();

    (async () => {
      await client.connect();
      await client.signInUserWithQrCode(
        { apiId: creds.apiId, apiHash: creds.apiHash },
        {
          abortSignal: abortController.signal,
          qrCode: async (qr) => {
            if (this.pendingAuthClient !== client) return;
            const token = bytesToBase64Url(qr.token);
            const loginUrl = `tg://login?token=${token}`;
            const qrDataUrl = await QRCode.toDataURL(loginUrl, {
              width: 260,
              margin: 2,
              color: {
                dark: "#0f172a",
                light: "#ffffff",
              },
            });
            this.setAuthState({
              status: "awaiting_qr",
              qrDataUrl,
              qrExpires: Number(qr.expires || 0),
              error: "",
            });
            this.resolveTransition();
          },
          password: (hint) =>
            this.waitForInput("awaiting_password", {
              hint: hint || "",
            }),
          onError: (err) => this.handleAuthOnError(err),
        }
      );

      if (this.pendingAuthClient === client) {
        await this.finalizeAuthClient(client);
      }
    })().catch(async (err) => {
      if (this.pendingAuthClient !== client) return;
      await client.disconnect().catch(() => {});
      this.pendingAuthClient = null;
      this.pendingAuthAbort = null;
      this.pendingInput = null;
      if (err?.message === "AUTH_USER_CANCEL" || err?.name === "AbortError") {
        this.setAuthState({
          status: "unauthenticated",
          method: null,
          qrDataUrl: "",
          error: "",
        });
      } else {
        this.setAuthState({
          status: "error",
          qrDataUrl: "",
          error: this.lastAuthError || friendlyTelegramError(err),
        });
      }
      this.lastAuthError = "";
      this.resolveTransition();
    });

    return transition;
  }

  async submitAuthInput(value) {
    if (!this.pendingInput) {
      throw new Error("No verification step is currently waiting for input.");
    }
    const trimmed = String(value ?? "").trim();
    if (!trimmed) {
      throw new Error("Please enter a non-empty value.");
    }

    const pending = this.pendingInput;
    this.pendingInput = null;
    const transition = this.waitForTransition();
    pending.resolve(trimmed);
    return transition;
  }

  async cancelAuth() {
    await this.cleanupPendingAuth();
    this.setAuthState({
      status: "unauthenticated",
      method: null,
      phoneNumber: "",
      codeType: "",
      hint: "",
      emailPattern: "",
      qrDataUrl: "",
      qrExpires: 0,
      error: "",
    });
    this.resolveTransition();
    return this.getAuthState();
  }

  async logout() {
    await this.cleanupPendingAuth();
    if (this.client) {
      try {
        await this.client.invoke(new Api.auth.LogOut());
      } catch {
        // Ignore if session already expired
      }
      await this.client.disconnect().catch(() => {});
      this.client = null;
    }
    this.currentUser = null;
    this.peerCache.clear();
    this.chatMetaCache.clear();
    this.clearThumbCache();
    writeStoredConfig({ sessionString: "" });
    this.setAuthState({
      status: "unauthenticated",
      method: null,
      phoneNumber: "",
      codeType: "",
      hint: "",
      emailPattern: "",
      qrDataUrl: "",
      qrExpires: 0,
      user: null,
      error: "",
    });
    return this.getAuthState();
  }

  cacheDialogEntry(dialog) {
    const idStr = toPlainId(dialog.id);
    if (!idStr) return null;

    const entity = dialog.entity;
    const isSelf = Boolean(this.currentUser && idStr === this.currentUser.id);
    let type = "user";
    if (isSelf) type = "saved";
    else if (dialog.isChannel && entity?.megagroup) type = "group";
    else if (dialog.isChannel) type = "channel";
    else if (dialog.isGroup) type = "group";

    const title = isSelf ? "Saved Messages" : dialog.title || dialog.name || getEntityTitle(entity, idStr);
    const noforwards = Boolean(entity?.noforwards);
    const username = entity?.username || "";

    this.peerCache.set(idStr, dialog.inputEntity);
    this.chatMetaCache.set(idStr, { id: idStr, title, type, noforwards, username });

    return {
      id: idStr,
      title,
      type,
      username,
      noforwards,
      unreadCount: Number(dialog.unreadCount || 0),
      lastDate: Number(dialog.date || 0),
    };
  }

  async getDialogs(limit = 100) {
    const client = this.requireClient();
    const dialogs = await client.getDialogs({ limit: Math.min(200, Math.max(1, Number(limit) || 100)) });

    const items = [];
    const seen = new Set();

    const savedItem = {
      id: "me",
      title: "Saved Messages",
      type: "saved",
      username: this.currentUser?.username || "",
      noforwards: false,
      unreadCount: 0,
      lastDate: 0,
    };
    this.chatMetaCache.set("me", savedItem);
    items.push(savedItem);

    for (const dialog of dialogs) {
      const mapped = this.cacheDialogEntry(dialog);
      if (!mapped) continue;
      if (this.currentUser && mapped.id === this.currentUser.id) {
        savedItem.lastDate = mapped.lastDate;
        continue;
      }
      if (seen.has(mapped.id)) continue;
      seen.add(mapped.id);
      items.push(mapped);
    }

    return items;
  }

  normalizeTargetQuery(raw) {
    let q = String(raw ?? "").trim();
    const tmeMatch = /^https?:\/\/(?:t\.me|telegram\.me)\/([^/?#]+)/i.exec(q);
    if (tmeMatch) q = tmeMatch[1];
    return q;
  }

  async resolveChat(rawQuery) {
    const client = this.requireClient();
    const query = this.normalizeTargetQuery(rawQuery);
    if (!query) throw new Error("Enter a @username or t.me link.");

    if (query === "me") {
      return {
        id: "me",
        title: "Saved Messages",
        type: "saved",
        username: this.currentUser?.username || "",
        noforwards: false,
      };
    }

    const target = query.startsWith("@") || !/^-?\d+$/.test(query) ? query.replace(/^@/, "") : Number(query);
    const entity = await client.getEntity(target);
    const inputEntity = await client.getInputEntity(entity);
    const idStr = toPlainId(entity.id);
    const dialogStyleId =
      entity instanceof Api.Channel || entity instanceof Api.ChannelForbidden
        ? `-100${idStr}`
        : entity instanceof Api.Chat || entity instanceof Api.ChatForbidden
          ? `-${idStr}`
          : idStr;

    let type = "user";
    if (entity instanceof Api.Channel) type = entity.megagroup ? "group" : "channel";
    else if (entity instanceof Api.Chat) type = "group";

    const meta = {
      id: dialogStyleId,
      title: getEntityTitle(entity, query),
      type,
      username: entity.username || "",
      noforwards: Boolean(entity.noforwards),
    };
    this.peerCache.set(dialogStyleId, inputEntity);
    this.chatMetaCache.set(dialogStyleId, meta);
    return meta;
  }

  async resolvePeerAndMeta(chatId) {
    const client = this.requireClient();
    const key = String(chatId ?? "").trim();
    if (!key) throw new Error("Chat ID is required.");

    if (key === "me") {
      const meta = { id: "me", title: "Saved Messages", type: "saved", noforwards: false };
      this.chatMetaCache.set("me", meta);
      return { peer: "me", meta };
    }

    if (this.peerCache.has(key) && this.chatMetaCache.has(key)) {
      return { peer: this.peerCache.get(key), meta: this.chatMetaCache.get(key) };
    }

    if (/^-?\d+$/.test(key)) {
      await this.getDialogs(150);
      if (this.peerCache.has(key) && this.chatMetaCache.has(key)) {
        return { peer: this.peerCache.get(key), meta: this.chatMetaCache.get(key) };
      }
    }

    const entityArg = /^-?\d+$/.test(key) ? Number(key) : key;
    const entity = await client.getEntity(entityArg);
    const inputEntity = await client.getInputEntity(entity);
    let type = "user";
    if (entity instanceof Api.Channel) type = entity.megagroup ? "group" : "channel";
    else if (entity instanceof Api.Chat) type = "group";

    const meta = {
      id: key,
      title: getEntityTitle(entity, key),
      type,
      username: entity.username || "",
      noforwards: Boolean(entity.noforwards),
    };
    this.peerCache.set(key, inputEntity);
    this.chatMetaCache.set(key, meta);
    return { peer: inputEntity, meta };
  }

  serializeMessage(msg, chatMeta) {
    const { doc } = extractVideoDocument(msg.media);
    const filenameAttr = doc?.attributes?.find((a) => a instanceof Api.DocumentAttributeFilename);
    const videoAttr = doc?.attributes?.find((a) => a instanceof Api.DocumentAttributeVideo);
    const animatedAttr = doc?.attributes?.find((a) => a instanceof Api.DocumentAttributeAnimated);
    const isVideo = isVideoDocument(doc, filenameAttr);
    const noforwards = Boolean(chatMeta.noforwards || msg.noforwards);

    let video = null;
    if (doc && isVideo) {
      video = {
        fileName: buildVideoFilename({
          messageId: msg.id,
          dateUnix: msg.date,
          originalName: filenameAttr?.fileName,
          mimeType: doc.mimeType,
          chatTitle: chatMeta.title,
        }),
        mimeType: doc.mimeType || "video/mp4",
        sizeBytes: toPlainNumber(doc.size),
        duration: videoAttr ? Number(videoAttr.duration || 0) : 0,
        width: videoAttr ? Number(videoAttr.w || 0) : 0,
        height: videoAttr ? Number(videoAttr.h || 0) : 0,
        isRound: Boolean(videoAttr?.roundMessage),
        isAnimated: Boolean(animatedAttr),
        supportsStreaming: Boolean(videoAttr?.supportsStreaming),
        hasThumb: Boolean(pickBestImageThumb(doc.thumbs) !== null),
      };
    }

    return {
      id: Number(msg.id),
      chatId: chatMeta.id,
      date: Number(msg.date || 0),
      text: msg.message || "",
      noforwards,
      hasVideo: Boolean(video),
      video,
    };
  }

  async getChatMessages(chatId, { mode = "videos", limit = 30, offsetId = 0 } = {}) {
    const client = this.requireClient();
    const { peer, meta } = await this.resolvePeerAndMeta(chatId);
    const parsedLimit = Math.min(60, Math.max(1, Number(limit) || 30));
    const parsedOffset = Math.max(0, Number(offsetId) || 0);

    let filter;
    if (mode === "videos") filter = new Api.InputMessagesFilterVideo();
    else if (mode === "files") filter = new Api.InputMessagesFilterDocument();
    else if (mode === "round") filter = new Api.InputMessagesFilterRoundVideo();

    const rawMessages = await client.getMessages(peer, {
      limit: parsedLimit,
      offsetId: parsedOffset,
      ...(filter ? { filter } : {}),
    });

    const mapped = [];
    let minId = 0;

    for (const msg of rawMessages) {
      if (!(msg instanceof Api.Message)) continue;
      if (!minId || msg.id < minId) minId = msg.id;

      const serialized = this.serializeMessage(msg, meta);
      if ((mode === "files" || mode === "videos" || mode === "round") && !serialized.hasVideo) {
        continue;
      }
      mapped.push(serialized);
    }

    return {
      chat: meta,
      messages: mapped,
      nextOffsetId: rawMessages.length >= parsedLimit && minId > 0 ? minId : 0,
    };
  }

  async getFreshVideoMessage(chatId, messageId) {
    const client = this.requireClient();
    const { peer, meta } = await this.resolvePeerAndMeta(chatId);
    const idNum = Number(messageId);
    if (!Number.isInteger(idNum) || idNum <= 0) {
      throw new Error("Invalid message ID.");
    }

    const [msg] = await client.getMessages(peer, { ids: [idNum] });
    if (!msg || !(msg instanceof Api.Message)) {
      throw new Error("Message not found.");
    }

    const { doc, isWebPageMedia } = extractVideoDocument(msg.media);
    const filenameAttr = doc?.attributes?.find((a) => a instanceof Api.DocumentAttributeFilename);
    if (!doc || !isVideoDocument(doc, filenameAttr)) {
      throw new Error("This message does not contain a video.");
    }

    const noforwards = Boolean(meta.noforwards || msg.noforwards);
    const fileName = buildVideoFilename({
      messageId: msg.id,
      dateUnix: msg.date,
      originalName: filenameAttr?.fileName,
      mimeType: doc.mimeType,
      chatTitle: meta.title,
    });

    return {
      client,
      peer,
      chatMeta: meta,
      message: msg,
      media: isWebPageMedia ? new Api.MessageMediaDocument({ document: doc }) : msg.media,
      doc,
      totalSize: toPlainNumber(doc.size),
      mimeType: doc.mimeType || "video/mp4",
      fileName,
      noforwards,
    };
  }

  async getMessageThumbUrl(chatId, messageId) {
    const cacheKey = `${chatId}:${messageId}`;
    if (this.thumbUrlCache.has(cacheKey)) {
      return this.thumbUrlCache.get(cacheKey);
    }

    const { client, message, doc } = await this.getFreshVideoMessage(chatId, messageId);
    const chosenThumb = pickBestImageThumb(doc.thumbs);
    if (chosenThumb === null) return null;

    const result = await client.downloadMedia(message, { thumb: chosenThumb });
    if (!(result instanceof Uint8Array) || result.byteLength === 0) {
      return null;
    }

    const blobUrl = URL.createObjectURL(new Blob([result], { type: "image/jpeg" }));
    if (this.thumbUrlCache.size >= THUMB_CACHE_LIMIT) {
      const firstKey = this.thumbUrlCache.keys().next().value;
      if (firstKey !== undefined) {
        URL.revokeObjectURL(this.thumbUrlCache.get(firstKey));
        this.thumbUrlCache.delete(firstKey);
      }
    }
    this.thumbUrlCache.set(cacheKey, blobUrl);
    return blobUrl;
  }
}

export const tgBrowserClient = new TelegramBrowserClient();
