import EventEmitter, { once } from "node:events";
import path from "node:path";
import QRCode from "qrcode";
import { Api, Logger, TelegramClient, errors } from "teleproto";
import { LogLevel } from "teleproto/extensions/Logger";
import { StringSession } from "teleproto/sessions";
import { loadState, updateState } from "./store.js";
import { buildVideoFilename } from "./utils/paths.js";

const VIDEO_EXTS = new Set([".mp4", ".mkv", ".webm", ".mov", ".avi", ".m4v", ".ts", ".flv", ".wmv"]);
const STREAM_CHUNK_SIZE = 256 * 1024; // 256 KiB: divides 1 MiB evenly and is a multiple of 4096
const MAX_DEFAULT_RANGE_BYTES = 8 * 1024 * 1024;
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
  const hasVideoAttr = doc.attributes?.some((a) => a instanceof Api.DocumentAttributeVideo);
  if (hasVideoAttr) return true;
  if (doc.mimeType && doc.mimeType.toLowerCase().startsWith("video/")) return true;
  if (filenameAttr?.fileName) {
    const ext = path.extname(filenameAttr.fileName).toLowerCase();
    if (VIDEO_EXTS.has(ext)) return true;
  }
  return false;
}

function sanitizeHeaderFilename(name) {
  return String(name || "video.mp4").replace(/[\r\n"\\]/g, "_");
}

function parseRangeHeader(rangeHeader, totalSize) {
  if (!rangeHeader || !rangeHeader.startsWith("bytes=")) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match) return { invalid: true };

  const [, rawStart, rawEnd] = match;
  let start;
  let end;

  if (rawStart === "" && rawEnd === "") {
    return { invalid: true };
  }

  if (rawStart === "") {
    const suffixLen = Number(rawEnd);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return { invalid: true };
    start = Math.max(0, totalSize - suffixLen);
    end = totalSize - 1;
  } else {
    start = Number(rawStart);
    if (!Number.isFinite(start) || start < 0 || start >= totalSize) {
      return { invalid: true };
    }
    if (rawEnd === "") {
      end = Math.min(start + MAX_DEFAULT_RANGE_BYTES - 1, totalSize - 1);
    } else {
      end = Math.min(Number(rawEnd), totalSize - 1);
      if (!Number.isFinite(end) || end < start) return { invalid: true };
    }
  }

  return { start, end };
}

class TelegramService extends EventEmitter {
  constructor() {
    super();
    this.client = null;
    this.currentUser = null;
    this.pendingAuthClient = null;
    this.pendingAuthAbort = null;
    this.pendingInput = null;
    this.transitionWaiter = null;
    this.lastAuthError = "";
    this.peerCache = new Map();
    this.chatMetaCache = new Map();
    this.thumbCache = new Map();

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

  createLogger() {
    const logger = new Logger(LogLevel.WARN);
    return logger;
  }

  setAuthState(patch) {
    this.authState = {
      ...this.authState,
      ...patch,
    };
    this.emit("auth_state", this.getAuthState());
  }

  getAuthState() {
    return { ...this.authState };
  }

  isAuthenticated() {
    return Boolean(this.client && this.authState.status === "authenticated");
  }

  requireClient() {
    if (!this.client || this.authState.status !== "authenticated") {
      const err = new Error("Not authenticated with Telegram");
      err.statusCode = 401;
      throw err;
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
      this.setAuthState({
        status,
        error,
        ...meta,
      });
      this.resolveTransition();
    });
  }

  async initFromStore() {
    const state = await loadState();
    if (!state.apiId || !state.apiHash || !state.sessionString) {
      this.setAuthState({ status: "unauthenticated", user: null, error: "" });
      return;
    }

    this.setAuthState({ status: "connecting", error: "" });
    const client = new TelegramClient(
      new StringSession(state.sessionString),
      Number(state.apiId),
      state.apiHash,
      {
        connectionRetries: 5,
        baseLogger: this.createLogger(),
      }
    );

    try {
      await client.connect();
      const authorized = await client.checkAuthorization();
      if (!authorized) {
        await client.disconnect().catch(() => {});
        await updateState({ sessionString: "" });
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
        await updateState({ sessionString: "" });
      }
      this.setAuthState({
        status: "unauthenticated",
        user: null,
        error: friendlyTelegramError(err),
      });
    }
  }

  async setCredentials(apiId, apiHash) {
    const parsedId = Number(apiId);
    const trimmedHash = String(apiHash ?? "").trim();

    if (!Number.isInteger(parsedId) || parsedId <= 0) {
      const err = new Error("API ID must be a positive integer from my.telegram.org");
      err.statusCode = 400;
      throw err;
    }
    if (!trimmedHash || trimmedHash.length < 16) {
      const err = new Error("API Hash appears invalid. Copy the 32-character api_hash from my.telegram.org");
      err.statusCode = 400;
      throw err;
    }

    await updateState({ apiId: parsedId, apiHash: trimmedHash });
    return { apiId: parsedId, apiHash: trimmedHash };
  }

  async ensureCredentials(maybeApiId, maybeApiHash) {
    if (maybeApiId !== undefined && maybeApiHash !== undefined && String(maybeApiId).trim() && String(maybeApiHash).trim()) {
      return this.setCredentials(maybeApiId, maybeApiHash);
    }
    const state = await loadState();
    if (!state.apiId || !state.apiHash) {
      const err = new Error("Please save your Telegram API ID and API Hash first.");
      err.statusCode = 400;
      throw err;
    }
    return { apiId: Number(state.apiId), apiHash: state.apiHash };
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
    this.thumbCache.clear();

    await updateState({ sessionString });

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
    if (fatalCodes.has(code) || err instanceof errors.FloodWaitError) {
      this.lastAuthError = friendlyTelegramError(err);
      return true;
    }
    this.lastAuthError = friendlyTelegramError(err);
    return false;
  }

  async startPhoneLogin({ phoneNumber, apiId, apiHash }) {
    const cleanPhone = String(phoneNumber ?? "").trim();
    if (!cleanPhone || cleanPhone.length < 6) {
      const err = new Error("Enter your phone number in international format, e.g. +15551234567.");
      err.statusCode = 400;
      throw err;
    }

    const creds = await this.ensureCredentials(apiId, apiHash);
    await this.cleanupPendingAuth();

    const client = new TelegramClient(new StringSession(""), creds.apiId, creds.apiHash, {
      connectionRetries: 5,
      baseLogger: this.createLogger(),
    });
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
    const creds = await this.ensureCredentials(apiId, apiHash);
    await this.cleanupPendingAuth();

    const abortController = new AbortController();
    const client = new TelegramClient(new StringSession(""), creds.apiId, creds.apiHash, {
      connectionRetries: 5,
      baseLogger: this.createLogger(),
    });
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
            const token = Buffer.from(qr.token).toString("base64url");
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
      const err = new Error("No verification step is currently waiting for input.");
      err.statusCode = 400;
      throw err;
    }

    const trimmed = String(value ?? "").trim();
    if (!trimmed) {
      const err = new Error("Please enter a non-empty value.");
      err.statusCode = 400;
      throw err;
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
        // Ignore server logout errors if already invalidated
      }
      await this.client.disconnect().catch(() => {});
      this.client = null;
    }
    this.currentUser = null;
    this.peerCache.clear();
    this.chatMetaCache.clear();
    this.thumbCache.clear();
    await updateState({ sessionString: "" });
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
    this.chatMetaCache.set(idStr, {
      id: idStr,
      title,
      type,
      noforwards,
      username,
    });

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

    // Always put Saved Messages first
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
    if (tmeMatch) {
      q = tmeMatch[1];
    }
    return q;
  }

  async resolveChat(rawQuery) {
    const client = this.requireClient();
    const query = this.normalizeTargetQuery(rawQuery);
    if (!query) {
      const err = new Error("Enter a @username or t.me link.");
      err.statusCode = 400;
      throw err;
    }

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
    // Telegram channel/supergroup peer IDs in dialogs carry -100 prefix if Channel entity
    const dialogStyleId =
      entity instanceof Api.Channel || entity instanceof Api.ChannelForbidden
        ? `-100${idStr}`
        : entity instanceof Api.Chat || entity instanceof Api.ChatForbidden
          ? `-${idStr}`
          : idStr;

    let type = "user";
    if (entity instanceof Api.Channel) {
      type = entity.megagroup ? "group" : "channel";
    } else if (entity instanceof Api.Chat) {
      type = "group";
    }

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
    if (!key) {
      const err = new Error("Chat ID is required");
      err.statusCode = 400;
      throw err;
    }

    if (key === "me") {
      const meta = { id: "me", title: "Saved Messages", type: "saved", noforwards: false };
      this.chatMetaCache.set("me", meta);
      return { peer: "me", meta };
    }

    if (this.peerCache.has(key) && this.chatMetaCache.has(key)) {
      return { peer: this.peerCache.get(key), meta: this.chatMetaCache.get(key) };
    }

    // Populate caches from recent dialogs if numeric ID isn't cached yet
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
      if (mode === "files" && !serialized.hasVideo) {
        continue;
      }
      if ((mode === "videos" || mode === "round") && !serialized.hasVideo) {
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
      const err = new Error("Invalid message ID");
      err.statusCode = 400;
      throw err;
    }

    const [msg] = await client.getMessages(peer, { ids: [idNum] });
    if (!msg || !(msg instanceof Api.Message)) {
      const err = new Error("Message not found");
      err.statusCode = 404;
      throw err;
    }

    const { doc, isWebPageMedia } = extractVideoDocument(msg.media);
    const filenameAttr = doc?.attributes?.find((a) => a instanceof Api.DocumentAttributeFilename);
    if (!doc || !isVideoDocument(doc, filenameAttr)) {
      const err = new Error("This message does not contain a video");
      err.statusCode = 400;
      throw err;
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

  async getMessageThumb(chatId, messageId) {
    const cacheKey = `${chatId}:${messageId}`;
    if (this.thumbCache.has(cacheKey)) {
      return this.thumbCache.get(cacheKey);
    }

    const { client, message, doc } = await this.getFreshVideoMessage(chatId, messageId);
    const chosenThumb = pickBestImageThumb(doc.thumbs);
    if (chosenThumb === null) {
      return null;
    }

    const result = await client.downloadMedia(message, { thumb: chosenThumb });
    if (!Buffer.isBuffer(result) || result.length === 0) {
      return null;
    }

    if (this.thumbCache.size >= THUMB_CACHE_LIMIT) {
      const firstKey = this.thumbCache.keys().next().value;
      if (firstKey !== undefined) this.thumbCache.delete(firstKey);
    }
    this.thumbCache.set(cacheKey, result);
    return result;
  }

  async streamMessageVideo(chatId, messageId, req, res, { asAttachment = false } = {}) {
    const info = await this.getFreshVideoMessage(chatId, messageId);
    if (info.noforwards) {
      res.status(403).json({
        error: "Saving or streaming content is restricted in this chat by its administrators.",
      });
      return;
    }

    const { client, media, totalSize, mimeType, fileName } = info;
    if (!totalSize || totalSize <= 0) {
      res.status(404).json({ error: "Video has zero byte size." });
      return;
    }

    let start = 0;
    let end = totalSize - 1;
    let statusCode = 200;

    if (!asAttachment && req.headers.range) {
      const parsed = parseRangeHeader(req.headers.range, totalSize);
      if (parsed?.invalid) {
        res.status(416).set("Content-Range", `bytes */${totalSize}`).end();
        return;
      }
      if (parsed) {
        start = parsed.start;
        end = parsed.end;
        statusCode = 206;
      }
    }

    const contentLength = end - start + 1;
    const headers = {
      "Content-Type": mimeType,
      "Content-Length": String(contentLength),
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
    };

    if (statusCode === 206) {
      headers["Content-Range"] = `bytes ${start}-${end}/${totalSize}`;
    }

    if (asAttachment) {
      const asciiFallback = sanitizeHeaderFilename(fileName).replace(/[^\x20-\x7e]/g, "_");
      headers["Content-Disposition"] = `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
    }

    res.writeHead(statusCode, headers);

    const alignedOffset = Math.floor(start / STREAM_CHUNK_SIZE) * STREAM_CHUNK_SIZE;
    let skipBytes = start - alignedOffset;
    let remaining = contentLength;
    const abortController = new AbortController();

    const onClose = () => {
      abortController.abort();
    };
    req.on("close", onClose);
    res.on("close", onClose);

    try {
      for await (const chunk of client.iterDownload(media, {
        offset: alignedOffset,
        limit: remaining + skipBytes,
        requestSize: STREAM_CHUNK_SIZE,
        signal: abortController.signal,
      })) {
        if (abortController.signal.aborted || res.destroyed || remaining <= 0) {
          break;
        }

        let slice = skipBytes > 0 ? chunk.subarray(skipBytes) : chunk;
        skipBytes = 0;
        if (!slice.length) continue;

        if (slice.length > remaining) {
          slice = slice.subarray(0, remaining);
        }

        remaining -= slice.length;
        if (!res.write(slice)) {
          await once(res, "drain");
        }
        if (remaining <= 0) break;
      }
      if (!res.destroyed && !res.writableEnded) {
        res.end();
      }
    } catch (err) {
      if (err?.name !== "AbortError" && err?.errorMessage !== "MEDIA_ABORT") {
        console.error("Video stream error:", err.message || err);
      }
      if (!res.destroyed && !res.writableEnded) {
        res.end();
      }
    } finally {
      req.off("close", onClose);
      res.off("close", onClose);
    }
  }
}

export const telegramService = new TelegramService();
