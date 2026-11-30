const state = {
  auth: { status: "unauthenticated" },
  settings: {
    hasCredentials: false,
    apiId: null,
    maskedApiHash: "",
    downloadDir: "",
    organizeByChat: true,
    maxConcurrentDownloads: 2,
  },
  dialogs: [],
  filteredDialogs: [],
  activeChatId: null,
  activeChatMeta: null,
  activeMode: "videos",
  messages: [],
  nextOffsetId: 0,
  selectedMessageIds: new Set(),
  downloads: [],
  activeLoginTab: "phone",
  playerItem: null,
};

const el = {
  toastContainer: document.getElementById("toast-container"),
  authView: document.getElementById("auth-view"),
  workspaceView: document.getElementById("workspace-view"),
  authConnectingBanner: document.getElementById("auth-connecting-banner"),
  authSettingsBtn: document.getElementById("auth-settings-btn"),
  credsStatusBadge: document.getElementById("creds-status-badge"),
  credentialsForm: document.getElementById("credentials-form"),
  apiIdInput: document.getElementById("api-id-input"),
  apiHashInput: document.getElementById("api-hash-input"),
  saveCredsBtn: document.getElementById("save-creds-btn"),
  tabPhone: document.getElementById("tab-phone"),
  tabQr: document.getElementById("tab-qr"),
  authErrorBox: document.getElementById("auth-error-box"),
  panelPhone: document.getElementById("panel-phone"),
  panelQr: document.getElementById("panel-qr"),
  phoneStartForm: document.getElementById("phone-start-form"),
  phoneInput: document.getElementById("phone-input"),
  sendCodeBtn: document.getElementById("send-code-btn"),
  authVerifyForm: document.getElementById("auth-verify-form"),
  verifyPromptInfo: document.getElementById("verify-prompt-info"),
  verifyInputLabel: document.getElementById("verify-input-label"),
  verifyInput: document.getElementById("verify-input"),
  verifyInputHint: document.getElementById("verify-input-hint"),
  verifySubmitBtn: document.getElementById("verify-submit-btn"),
  authResetBtn: document.getElementById("auth-reset-btn"),
  qrIdleState: document.getElementById("qr-idle-state"),
  qrActiveState: document.getElementById("qr-active-state"),
  generateQrBtn: document.getElementById("generate-qr-btn"),
  qrImage: document.getElementById("qr-image"),
  qrCancelBtn: document.getElementById("qr-cancel-btn"),
  userAvatar: document.getElementById("user-avatar"),
  userDisplayName: document.getElementById("user-display-name"),
  userUsername: document.getElementById("user-username"),
  openSettingsBtn: document.getElementById("open-settings-btn"),
  logoutBtn: document.getElementById("logout-btn"),
  chatSearchInput: document.getElementById("chat-search-input"),
  jumpChatForm: document.getElementById("jump-chat-form"),
  jumpChatInput: document.getElementById("jump-chat-input"),
  dialogsList: document.getElementById("dialogs-list"),
  activeChatTitle: document.getElementById("active-chat-title"),
  activeChatBadge: document.getElementById("active-chat-badge"),
  filterPills: Array.from(document.querySelectorAll(".filter-pill")),
  refreshMessagesBtn: document.getElementById("refresh-messages-btn"),
  toggleDownloadsBtn: document.getElementById("toggle-downloads-btn"),
  downloadsCountBadge: document.getElementById("downloads-count-badge"),
  batchBar: document.getElementById("batch-bar"),
  selectAllCheckbox: document.getElementById("select-all-checkbox"),
  selectedCountLabel: document.getElementById("selected-count-label"),
  batchDownloadBtn: document.getElementById("batch-download-btn"),
  messagesScroll: document.getElementById("messages-scroll"),
  messagesEmpty: document.getElementById("messages-empty"),
  videosGrid: document.getElementById("videos-grid"),
  loadMoreWrap: document.getElementById("load-more-wrap"),
  loadMoreBtn: document.getElementById("load-more-btn"),
  drawerSaveDir: document.getElementById("drawer-save-dir"),
  drawerChangeDirBtn: document.getElementById("drawer-change-dir-btn"),
  clearFinishedBtn: document.getElementById("clear-finished-btn"),
  downloadsList: document.getElementById("downloads-list"),
  playerModal: document.getElementById("player-modal"),
  playerTitle: document.getElementById("player-title"),
  playerSubtitle: document.getElementById("player-subtitle"),
  videoPlayer: document.getElementById("video-player"),
  playerCaption: document.getElementById("player-caption"),
  playerSaveDiskBtn: document.getElementById("player-save-disk-btn"),
  playerBrowserSaveLink: document.getElementById("player-browser-save-link"),
  settingsModal: document.getElementById("settings-modal"),
  settingsForm: document.getElementById("settings-form"),
  settingsDownloadDir: document.getElementById("settings-download-dir"),
  settingsOrganizeChat: document.getElementById("settings-organize-chat"),
  settingsConcurrency: document.getElementById("settings-concurrency"),
  settingsError: document.getElementById("settings-error"),
};

function showToast(message, type = "info") {
  const toast = document.createElement("div");
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  el.toastContainer.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 4200);
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    throw new Error(body?.error || `Request failed (${res.status})`);
  }
  return body;
}

function formatBytes(bytes) {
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

function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds || 0)));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(rem)}` : `${m}:${pad(rem)}`;
}

function formatTimestamp(unixSec) {
  if (!unixSec) return "";
  return new Date(unixSec * 1000).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getInitials(title) {
  const clean = String(title || "TG").trim();
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase() || "TG";
}

function avatarColor(id) {
  const palette = ["#2aabee", "#8b5cf6", "#ec4899", "#f59e0b", "#10b981", "#3b82f6", "#ef4444"];
  let hash = 0;
  const str = String(id || "");
  for (let i = 0; i < str.length; i += 1) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return palette[hash % palette.length];
}

function showAuthError(msg) {
  if (!msg) {
    el.authErrorBox.classList.add("hidden");
    el.authErrorBox.textContent = "";
    return;
  }
  el.authErrorBox.textContent = msg;
  el.authErrorBox.classList.remove("hidden");
}

function setLoginTab(tab) {
  state.activeLoginTab = tab;
  const isPhone = tab === "phone";
  el.tabPhone.classList.toggle("active", isPhone);
  el.tabPhone.setAttribute("aria-selected", String(isPhone));
  el.tabQr.classList.toggle("active", !isPhone);
  el.tabQr.setAttribute("aria-selected", String(!isPhone));
  el.panelPhone.classList.toggle("hidden", !isPhone);
  el.panelQr.classList.toggle("hidden", isPhone);
}

function renderSettings() {
  const s = state.settings;
  if (s.hasCredentials) {
    el.credsStatusBadge.textContent = `Configured (ID: ${s.apiId})`;
    el.credsStatusBadge.className = "pill pill-success";
    if (!el.apiIdInput.value) {
      el.apiIdInput.value = String(s.apiId || "");
    }
    el.apiHashInput.placeholder = s.maskedApiHash ? `${s.maskedApiHash} (saved)` : "Saved locally";
  } else {
    el.credsStatusBadge.textContent = "Not Configured";
    el.credsStatusBadge.className = "pill pill-neutral";
    el.apiHashInput.placeholder = "32-character api_hash";
  }

  el.drawerSaveDir.textContent = s.downloadDir || "";
  el.drawerSaveDir.title = s.downloadDir || "";
}

function renderAuth() {
  const auth = state.auth;
  const isAuthed = auth.status === "authenticated";
  el.authView.classList.toggle("hidden", isAuthed);
  el.workspaceView.classList.toggle("hidden", !isAuthed);

  if (isAuthed) {
    const user = auth.user || {};
    const fullName = [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || "Telegram User";
    el.userDisplayName.textContent = fullName;
    el.userUsername.textContent = user.username ? `@${user.username}` : user.phone ? `+${user.phone}` : "Connected";
    el.userAvatar.textContent = getInitials(fullName);

    if (state.dialogs.length === 0) {
      void loadDialogs(true);
    }
    return;
  }

  const connecting = auth.status === "connecting";
  el.authConnectingBanner.classList.toggle("hidden", !connecting);
  el.sendCodeBtn.disabled = connecting;
  el.generateQrBtn.disabled = connecting;
  el.verifySubmitBtn.disabled = connecting;

  showAuthError(auth.error || "");

  const isVerifyStep =
    auth.status === "awaiting_code" ||
    auth.status === "awaiting_password" ||
    auth.status === "awaiting_email" ||
    auth.status === "awaiting_email_code";

  if (auth.status === "awaiting_qr") {
    setLoginTab("qr");
    el.qrIdleState.classList.add("hidden");
    el.qrActiveState.classList.remove("hidden");
    if (auth.qrDataUrl) {
      el.qrImage.src = auth.qrDataUrl;
    }
  } else {
    el.qrIdleState.classList.remove("hidden");
    el.qrActiveState.classList.add("hidden");
  }

  if (isVerifyStep) {
    setLoginTab("phone");
    el.phoneStartForm.classList.add("hidden");
    el.authVerifyForm.classList.remove("hidden");

    if (auth.status === "awaiting_code") {
      el.verifyPromptInfo.textContent = `Login code sent to ${auth.phoneNumber || "your phone"} via ${auth.codeType || "Telegram"}.`;
      el.verifyInputLabel.textContent = "Verification Code";
      el.verifyInput.type = "text";
      el.verifyInput.placeholder = "Enter 5-digit code";
      el.verifyInput.autocomplete = "one-time-code";
      el.verifyInputHint.textContent = "Check your Telegram app or SMS messages.";
    } else if (auth.status === "awaiting_password") {
      el.verifyPromptInfo.textContent = "Two-Step Verification is enabled on this account.";
      el.verifyInputLabel.textContent = "2FA Cloud Password";
      el.verifyInput.type = "password";
      el.verifyInput.placeholder = "Enter your Telegram 2FA password";
      el.verifyInput.autocomplete = "current-password";
      el.verifyInputHint.textContent = auth.hint ? `Password hint: ${auth.hint}` : "";
    } else if (auth.status === "awaiting_email") {
      el.verifyPromptInfo.textContent = "Telegram requires configuring a login email address.";
      el.verifyInputLabel.textContent = "Email Address";
      el.verifyInput.type = "text";
      el.verifyInput.placeholder = "you@example.com";
      el.verifyInput.autocomplete = "email";
      el.verifyInputHint.textContent = "";
    } else if (auth.status === "awaiting_email_code") {
      el.verifyPromptInfo.textContent = `Enter the verification code sent to ${auth.emailPattern || "your email"}.`;
      el.verifyInputLabel.textContent = "Email Verification Code";
      el.verifyInput.type = "text";
      el.verifyInput.placeholder = "Enter code from email";
      el.verifyInput.autocomplete = "one-time-code";
      el.verifyInputHint.textContent = "";
    }

    el.verifyInput.value = "";
    el.verifyInput.focus();
  } else {
    el.phoneStartForm.classList.remove("hidden");
    el.authVerifyForm.classList.add("hidden");
  }
}

function getInlineCredsPayload() {
  const apiId = el.apiIdInput.value.trim();
  const apiHash = el.apiHashInput.value.trim();
  if (apiId && apiHash) {
    return { apiId, apiHash };
  }
  return {};
}

async function saveCredentials(event) {
  event.preventDefault();
  const apiId = el.apiIdInput.value.trim();
  const apiHash = el.apiHashInput.value.trim();
  if (!apiId || !apiHash) {
    showAuthError("Please enter both your Telegram API ID and API Hash.");
    return;
  }

  try {
    showAuthError("");
    el.saveCredsBtn.disabled = true;
    const res = await apiJson("/api/auth/credentials", {
      method: "POST",
      body: JSON.stringify({ apiId, apiHash }),
    });
    state.settings = res.settings;
    el.apiHashInput.value = "";
    renderSettings();
    showToast("API credentials saved locally.", "success");
  } catch (err) {
    showAuthError(err.message);
  } finally {
    el.saveCredsBtn.disabled = false;
  }
}

async function startPhoneLogin(event) {
  event.preventDefault();
  const phoneNumber = el.phoneInput.value.trim();
  const inlineCreds = getInlineCredsPayload();

  if (!state.settings.hasCredentials && (!inlineCreds.apiId || !inlineCreds.apiHash)) {
    showAuthError("Enter your API ID & API Hash above first (see the 30-second guide).");
    return;
  }
  if (!phoneNumber) {
    showAuthError("Enter your phone number in international format, e.g. +15551234567.");
    return;
  }

  try {
    showAuthError("");
    el.sendCodeBtn.disabled = true;
    const res = await apiJson("/api/auth/phone/start", {
      method: "POST",
      body: JSON.stringify({ phoneNumber, ...inlineCreds }),
    });
    if (res.settings) {
      state.settings = res.settings;
      if (inlineCreds.apiHash) el.apiHashInput.value = "";
      renderSettings();
    }
    state.auth = res.auth;
    renderAuth();
  } catch (err) {
    showAuthError(err.message);
  } finally {
    el.sendCodeBtn.disabled = false;
  }
}

async function submitVerifyStep(event) {
  event.preventDefault();
  const value = el.verifyInput.value.trim();
  if (!value) {
    showAuthError("Please enter the required verification value.");
    return;
  }

  try {
    showAuthError("");
    el.verifySubmitBtn.disabled = true;
    const res = await apiJson("/api/auth/submit", {
      method: "POST",
      body: JSON.stringify({ value }),
    });
    state.auth = res.auth;
    renderAuth();
  } catch (err) {
    showAuthError(err.message);
  } finally {
    el.verifySubmitBtn.disabled = false;
  }
}

async function startQrLogin() {
  const inlineCreds = getInlineCredsPayload();
  if (!state.settings.hasCredentials && (!inlineCreds.apiId || !inlineCreds.apiHash)) {
    showAuthError("Enter your API ID & API Hash above first (see the 30-second guide).");
    return;
  }

  try {
    showAuthError("");
    el.generateQrBtn.disabled = true;
    const res = await apiJson("/api/auth/qr/start", {
      method: "POST",
      body: JSON.stringify(inlineCreds),
    });
    if (res.settings) {
      state.settings = res.settings;
      if (inlineCreds.apiHash) el.apiHashInput.value = "";
      renderSettings();
    }
    state.auth = res.auth;
    renderAuth();
  } catch (err) {
    showAuthError(err.message);
  } finally {
    el.generateQrBtn.disabled = false;
  }
}

async function cancelAuth() {
  try {
    const res = await apiJson("/api/auth/cancel", { method: "POST" });
    state.auth = res.auth;
    renderAuth();
  } catch (err) {
    showAuthError(err.message);
  }
}

async function logout() {
  try {
    const res = await apiJson("/api/auth/logout", { method: "POST" });
    state.dialogs = [];
    state.filteredDialogs = [];
    state.messages = [];
    state.activeChatId = null;
    state.activeChatMeta = null;
    state.selectedMessageIds.clear();
    state.auth = res.auth;
    renderDialogs();
    renderMessages();
    renderAuth();
    showToast("Logged out of Telegram.", "info");
  } catch (err) {
    showToast(err.message, "error");
  }
}

async function loadDialogs(autoSelectSaved = false) {
  try {
    const res = await apiJson("/api/dialogs?limit=100");
    state.dialogs = res.dialogs || [];
    filterDialogs();

    if (autoSelectSaved && !state.activeChatId && state.dialogs.length > 0) {
      await selectChat(state.dialogs[0].id);
    }
  } catch (err) {
    showToast(err.message, "error");
  }
}

function filterDialogs() {
  const query = el.chatSearchInput.value.trim().toLowerCase();
  if (!query) {
    state.filteredDialogs = state.dialogs;
  } else {
    state.filteredDialogs = state.dialogs.filter(
      (d) =>
        d.title.toLowerCase().includes(query) ||
        (d.username && d.username.toLowerCase().includes(query))
    );
  }
  renderDialogs();
}

function renderDialogs() {
  el.dialogsList.textContent = "";
  if (state.filteredDialogs.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted small";
    empty.style.padding = "16px";
    empty.textContent = state.dialogs.length ? "No chats match your filter." : "No chats loaded yet.";
    el.dialogsList.appendChild(empty);
    return;
  }

  const typeLabelMap = {
    saved: "Saved",
    channel: "Channel",
    group: "Group",
    user: "Chat",
  };

  for (const dialog of state.filteredDialogs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `dialog-item${dialog.id === state.activeChatId ? " active" : ""}`;
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", String(dialog.id === state.activeChatId));
    btn.addEventListener("click", () => void selectChat(dialog.id));

    const avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.style.background = dialog.type === "saved" ? "linear-gradient(135deg, #2aabee, #1d7db8)" : avatarColor(dialog.id);
    avatar.textContent = dialog.type === "saved" ? "★" : getInitials(dialog.title);

    const body = document.createElement("div");
    body.className = "dialog-body";

    const topRow = document.createElement("div");
    topRow.className = "dialog-top-row";

    const title = document.createElement("span");
    title.className = "dialog-title";
    title.textContent = dialog.title;
    topRow.appendChild(title);

    if (dialog.noforwards) {
      const lock = document.createElement("span");
      lock.title = "Saving content restricted by admin";
      lock.textContent = "🔒";
      topRow.appendChild(lock);
    }

    const subRow = document.createElement("div");
    subRow.className = "dialog-sub-row";

    const typeSpan = document.createElement("span");
    typeSpan.className = "dialog-type";
    typeSpan.textContent = typeLabelMap[dialog.type] || "Chat";
    subRow.appendChild(typeSpan);

    if (dialog.username) {
      const handle = document.createElement("span");
      handle.className = "dialog-type";
      handle.textContent = `@${dialog.username}`;
      subRow.appendChild(handle);
    }

    body.append(topRow, subRow);
    btn.append(avatar, body);
    el.dialogsList.appendChild(btn);
  }
}

async function openTargetChat(event) {
  event.preventDefault();
  const q = el.jumpChatInput.value.trim();
  if (!q) return;

  try {
    const res = await apiJson(`/api/chats/resolve?q=${encodeURIComponent(q)}`);
    const chat = res.chat;
    if (!state.dialogs.some((d) => d.id === chat.id)) {
      state.dialogs.splice(1, 0, chat);
      filterDialogs();
    }
    el.jumpChatInput.value = "";
    await selectChat(chat.id);
  } catch (err) {
    showToast(err.message, "error");
  }
}

async function selectChat(chatId) {
  state.activeChatId = chatId;
  state.messages = [];
  state.nextOffsetId = 0;
  state.selectedMessageIds.clear();
  renderDialogs();
  await loadChatMessages({ append: false });
}

async function loadChatMessages({ append = false } = {}) {
  if (!state.activeChatId) return;

  const offsetId = append ? state.nextOffsetId : 0;
  const url = `/api/chats/${encodeURIComponent(state.activeChatId)}/messages?mode=${encodeURIComponent(state.activeMode)}&limit=30&offsetId=${offsetId}`;

  try {
    el.refreshMessagesBtn.disabled = true;
    el.loadMoreBtn.disabled = true;
    const res = await apiJson(url);
    state.activeChatMeta = res.chat;
    state.nextOffsetId = res.nextOffsetId || 0;
    if (append) {
      const existingIds = new Set(state.messages.map((m) => m.id));
      for (const msg of res.messages || []) {
        if (!existingIds.has(msg.id)) {
          state.messages.push(msg);
        }
      }
    } else {
      state.messages = res.messages || [];
      state.selectedMessageIds.clear();
    }
    renderMessages();
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    el.refreshMessagesBtn.disabled = false;
    el.loadMoreBtn.disabled = false;
  }
}

function getLatestJobForMessage(chatId, messageId) {
  return state.downloads.find((j) => j.chatId === String(chatId) && j.messageId === Number(messageId)) || null;
}

function updateBatchBar() {
  const downloadable = state.messages.filter((m) => m.hasVideo && !m.noforwards);
  if (!state.activeChatId || downloadable.length === 0) {
    el.batchBar.classList.add("hidden");
    return;
  }

  el.batchBar.classList.remove("hidden");
  const selectedCount = downloadable.filter((m) => state.selectedMessageIds.has(m.id)).length;
  el.selectedCountLabel.textContent = `${selectedCount} selected`;
  el.selectAllCheckbox.checked = selectedCount > 0 && selectedCount === downloadable.length;
  el.selectAllCheckbox.indeterminate = selectedCount > 0 && selectedCount < downloadable.length;
  el.batchDownloadBtn.disabled = selectedCount === 0;
  el.batchDownloadBtn.textContent = `💾 Save Selected to Disk (${selectedCount})`;
}

function renderMessages() {
  const meta = state.activeChatMeta;
  el.activeChatTitle.textContent = meta ? meta.title : "Select a chat";
  if (meta?.noforwards) {
    el.activeChatBadge.textContent = "🔒 Restricted Chat";
    el.activeChatBadge.className = "pill pill-warning";
    el.activeChatBadge.classList.remove("hidden");
  } else if (meta) {
    el.activeChatBadge.textContent = `${state.messages.length} loaded`;
    el.activeChatBadge.className = "pill pill-neutral";
    el.activeChatBadge.classList.remove("hidden");
  } else {
    el.activeChatBadge.classList.add("hidden");
  }

  el.videosGrid.textContent = "";

  if (!state.activeChatId) {
    el.messagesEmpty.classList.remove("hidden");
    el.videosGrid.classList.add("hidden");
    el.loadMoreWrap.classList.add("hidden");
    updateBatchBar();
    return;
  }

  if (state.messages.length === 0) {
    el.messagesEmpty.classList.remove("hidden");
    el.messagesEmpty.querySelector("h3").textContent = "No matching items in this chat";
    el.messagesEmpty.querySelector("p").textContent =
      "Try switching the filter tabs above (Videos, Video Files, Round Videos, or All Messages).";
    el.videosGrid.classList.add("hidden");
    el.loadMoreWrap.classList.add("hidden");
    updateBatchBar();
    return;
  }

  el.messagesEmpty.classList.add("hidden");
  el.videosGrid.classList.remove("hidden");

  for (const msg of state.messages) {
    if (!msg.hasVideo) {
      const card = document.createElement("article");
      card.className = "video-card text-card";
      const metaRow = document.createElement("div");
      metaRow.className = "card-meta";
      metaRow.textContent = `Message #${msg.id} · ${formatTimestamp(msg.date)}`;
      const body = document.createElement("div");
      body.className = "card-caption";
      body.style.webkitLineClamp = "5";
      body.textContent = msg.text || "(Non-video message)";
      card.append(metaRow, body);
      el.videosGrid.appendChild(card);
      continue;
    }

    const v = msg.video;
    const restricted = Boolean(msg.noforwards);
    const job = getLatestJobForMessage(msg.chatId, msg.id);

    const card = document.createElement("article");
    card.className = "video-card";

    // Thumbnail area
    const thumbWrap = document.createElement("div");
    thumbWrap.className = "thumb-wrap";

    if (!restricted) {
      const checkWrap = document.createElement("label");
      checkWrap.className = "card-check";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = state.selectedMessageIds.has(msg.id);
      checkbox.setAttribute("aria-label", `Select ${v.fileName}`);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) state.selectedMessageIds.add(msg.id);
        else state.selectedMessageIds.delete(msg.id);
        updateBatchBar();
      });
      checkWrap.appendChild(checkbox);
      thumbWrap.appendChild(checkWrap);
    }

    const placeholder = document.createElement("div");
    placeholder.className = "thumb-placeholder";
    placeholder.textContent = v.isRound ? "⭕" : "🎬";
    thumbWrap.appendChild(placeholder);

    if (v.hasThumb) {
      const img = document.createElement("img");
      img.loading = "lazy";
      img.alt = v.fileName;
      img.src = `/api/chats/${encodeURIComponent(msg.chatId)}/messages/${msg.id}/thumb`;
      img.addEventListener("load", () => {
        placeholder.classList.add("hidden");
      });
      img.addEventListener("error", () => {
        img.remove();
      });
      thumbWrap.appendChild(img);
    }

    const overlay = document.createElement("div");
    overlay.className = "overlay-pills";

    const leftPill = document.createElement("span");
    leftPill.className = "video-badge";
    const parts = [];
    if (v.duration > 0) parts.push(formatDuration(v.duration));
    if (v.height > 0) parts.push(`${v.height}p`);
    leftPill.textContent = parts.join(" · ") || (v.isAnimated ? "GIF" : "Video");

    const rightPill = document.createElement("span");
    rightPill.className = "video-badge";
    rightPill.textContent = formatBytes(v.sizeBytes);

    overlay.append(leftPill, rightPill);
    thumbWrap.appendChild(overlay);

    // Body area
    const body = document.createElement("div");
    body.className = "card-body";

    const nameEl = document.createElement("div");
    nameEl.className = "card-filename";
    nameEl.textContent = v.fileName;
    nameEl.title = v.fileName;
    body.appendChild(nameEl);

    if (msg.text) {
      const captionEl = document.createElement("div");
      captionEl.className = "card-caption";
      captionEl.textContent = msg.text;
      body.appendChild(captionEl);
    }

    const metaRow = document.createElement("div");
    metaRow.className = "card-meta";
    metaRow.innerHTML = "";
    const dateSpan = document.createElement("span");
    dateSpan.textContent = formatTimestamp(msg.date);
    const idSpan = document.createElement("span");
    idSpan.textContent = `#${msg.id}`;
    metaRow.append(dateSpan, idSpan);
    body.appendChild(metaRow);

    if (restricted) {
      const lockBadge = document.createElement("div");
      lockBadge.className = "pill pill-warning";
      lockBadge.textContent = "🔒 Saving restricted by chat admin";
      body.appendChild(lockBadge);
    }

    if (job) {
      const progWrap = document.createElement("div");
      progWrap.className = "card-progress";
      const label = document.createElement("div");
      label.className = "download-stats";
      if (job.status === "completed") {
        label.innerHTML = "";
        label.textContent = "✓ Saved to folder";
        label.style.color = "var(--success)";
      } else if (job.status === "error") {
        label.textContent = `✕ ${job.error || "Failed"}`;
        label.style.color = "var(--danger)";
      } else if (job.status === "cancelled") {
        label.textContent = "Cancelled";
      } else {
        label.textContent = `${job.status === "queued" ? "Queued" : `${job.percent}%`} · ${formatBytes(job.downloadedBytes)}`;
      }
      const track = document.createElement("div");
      track.className = "progress-track";
      const fill = document.createElement("div");
      fill.className = `progress-fill${job.status === "completed" ? " done" : job.status === "error" ? " error" : ""}`;
      fill.style.width = `${job.status === "completed" ? 100 : job.percent || 0}%`;
      track.appendChild(fill);
      progWrap.append(label, track);
      body.appendChild(progWrap);
    }

    const actions = document.createElement("div");
    actions.className = "card-actions";

    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "btn btn-secondary btn-sm";
    playBtn.textContent = "▶ Play";
    playBtn.disabled = restricted;
    playBtn.addEventListener("click", () => openPlayer(msg));

    const saveDiskBtn = document.createElement("button");
    saveDiskBtn.type = "button";
    saveDiskBtn.className = "btn btn-primary btn-sm";
    const isBusy = job && (job.status === "queued" || job.status === "downloading");
    saveDiskBtn.textContent = isBusy ? "Saving..." : "💾 Save to Folder";
    saveDiskBtn.disabled = restricted || isBusy;
    saveDiskBtn.addEventListener("click", () => void queueDiskDownloads([msg]));

    const browserLink = document.createElement("a");
    browserLink.className = `btn btn-secondary btn-sm${restricted ? " disabled" : ""}`;
    browserLink.textContent = "⬇";
    browserLink.title = "Download via browser";
    if (!restricted) {
      browserLink.href = `/api/chats/${encodeURIComponent(msg.chatId)}/messages/${msg.id}/download`;
      browserLink.setAttribute("download", v.fileName);
    } else {
      browserLink.setAttribute("aria-disabled", "true");
      browserLink.style.pointerEvents = "none";
      browserLink.style.opacity = "0.45";
    }

    actions.append(playBtn, saveDiskBtn, browserLink);
    body.appendChild(actions);

    card.append(thumbWrap, body);
    el.videosGrid.appendChild(card);
  }

  el.loadMoreWrap.classList.toggle("hidden", !state.nextOffsetId);
  updateBatchBar();
}

async function queueDiskDownloads(messages) {
  const items = messages
    .filter((m) => m.hasVideo && !m.noforwards)
    .map((m) => ({
      chatId: m.chatId,
      chatTitle: state.activeChatMeta?.title || "Chat",
      messageId: m.id,
      fileName: m.video.fileName,
      sizeBytes: m.video.sizeBytes,
    }));

  if (items.length === 0) return;

  try {
    const res = await apiJson("/api/downloads", {
      method: "POST",
      body: JSON.stringify({ items }),
    });
    state.downloads = res.downloads || state.downloads;
    renderDownloads();
    renderMessages();
    showToast(
      items.length === 1 ? `Queued "${items[0].fileName}"` : `Queued ${items.length} videos to save`,
      "success"
    );
  } catch (err) {
    showToast(err.message, "error");
  }
}

function renderDownloads() {
  const activeCount = state.downloads.filter(
    (j) => j.status === "queued" || j.status === "downloading"
  ).length;
  el.downloadsCountBadge.textContent = String(activeCount || state.downloads.length);

  el.downloadsList.textContent = "";
  if (state.downloads.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-downloads muted";
    empty.innerHTML = 'No downloads yet. Click <strong>Save to Folder</strong> on any video.';
    el.downloadsList.appendChild(empty);
    return;
  }

  const statusPillClass = {
    queued: "pill-neutral",
    downloading: "pill-neutral",
    completed: "pill-success",
    cancelled: "pill-warning",
    error: "pill-danger",
  };

  for (const job of state.downloads) {
    const item = document.createElement("div");
    item.className = "download-item";

    const titleRow = document.createElement("div");
    titleRow.className = "download-title-row";

    const nameEl = document.createElement("div");
    nameEl.className = "download-name";
    nameEl.textContent = job.fileName;
    nameEl.title = job.savePath || job.fileName;

    const pill = document.createElement("span");
    pill.className = `pill ${statusPillClass[job.status] || "pill-neutral"}`;
    pill.textContent = job.status === "downloading" ? `${job.percent}%` : job.status;

    titleRow.append(nameEl, pill);

    const track = document.createElement("div");
    track.className = "progress-track";
    const fill = document.createElement("div");
    fill.className = `progress-fill${job.status === "completed" ? " done" : job.status === "error" ? " error" : ""}`;
    fill.style.width = `${job.status === "completed" ? 100 : job.percent || 0}%`;
    track.appendChild(fill);

    const stats = document.createElement("div");
    stats.className = "download-stats";

    const sizeText = document.createElement("span");
    if (job.status === "completed") {
      sizeText.textContent = `${formatBytes(job.totalBytes || job.downloadedBytes)} · ${job.chatTitle}`;
    } else if (job.status === "error") {
      sizeText.textContent = job.error || "Download failed";
      sizeText.style.color = "var(--danger)";
    } else {
      sizeText.textContent = `${formatBytes(job.downloadedBytes)} / ${formatBytes(job.totalBytes)}`;
    }

    const speedText = document.createElement("span");
    if (job.status === "downloading" && job.speedBps > 0) {
      const etaPart = job.etaSeconds ? ` · ${formatDuration(job.etaSeconds)}` : "";
      speedText.textContent = `${formatBytes(job.speedBps)}/s${etaPart}`;
    }

    stats.append(sizeText, speedText);

    const actions = document.createElement("div");
    actions.className = "download-actions";

    if (job.status === "queued" || job.status === "downloading") {
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn btn-danger-ghost btn-sm";
      cancelBtn.textContent = "Cancel";
      cancelBtn.addEventListener("click", () => void cancelDownload(job.id));
      actions.appendChild(cancelBtn);
    } else if (job.status === "error" || job.status === "cancelled") {
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "btn btn-secondary btn-sm";
      retryBtn.textContent = "↻ Retry";
      retryBtn.addEventListener("click", () => void retryDownload(job.id));
      actions.appendChild(retryBtn);
    } else if (job.status === "completed") {
      const revealBtn = document.createElement("button");
      revealBtn.type = "button";
      revealBtn.className = "btn btn-secondary btn-sm";
      revealBtn.textContent = "📂 Show in Folder";
      revealBtn.addEventListener("click", () => void revealDownload(job.id));
      actions.appendChild(revealBtn);
    }

    item.append(titleRow, track, stats);
    if (actions.childElementCount > 0) {
      item.appendChild(actions);
    }
    el.downloadsList.appendChild(item);
  }
}

async function cancelDownload(jobId) {
  try {
    await apiJson(`/api/downloads/${encodeURIComponent(jobId)}`, { method: "DELETE" });
  } catch (err) {
    showToast(err.message, "error");
  }
}

async function retryDownload(jobId) {
  try {
    await apiJson(`/api/downloads/${encodeURIComponent(jobId)}/retry`, { method: "POST" });
  } catch (err) {
    showToast(err.message, "error");
  }
}

async function clearFinishedDownloads() {
  try {
    const res = await apiJson("/api/downloads/clear", { method: "POST" });
    state.downloads = res.downloads || [];
    renderDownloads();
    renderMessages();
  } catch (err) {
    showToast(err.message, "error");
  }
}

async function revealDownload(jobId) {
  try {
    await apiJson(`/api/downloads/${encodeURIComponent(jobId)}/reveal`, { method: "POST" });
  } catch (err) {
    showToast(err.message, "error");
  }
}

function openPlayer(msg) {
  if (!msg?.hasVideo || msg.noforwards) return;
  state.playerItem = msg;
  const v = msg.video;

  el.playerTitle.textContent = v.fileName;
  el.playerSubtitle.textContent = `${state.activeChatMeta?.title || "Chat"} · ${formatBytes(v.sizeBytes)}`;
  if (msg.text) {
    el.playerCaption.textContent = msg.text;
    el.playerCaption.classList.remove("hidden");
  } else {
    el.playerCaption.textContent = "";
    el.playerCaption.classList.add("hidden");
  }

  const streamUrl = `/api/chats/${encodeURIComponent(msg.chatId)}/messages/${msg.id}/stream`;
  const downloadUrl = `/api/chats/${encodeURIComponent(msg.chatId)}/messages/${msg.id}/download`;

  el.playerBrowserSaveLink.href = downloadUrl;
  el.playerBrowserSaveLink.setAttribute("download", v.fileName);
  el.videoPlayer.src = streamUrl;
  el.playerModal.classList.remove("hidden");
  void el.videoPlayer.play().catch(() => {});
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (!modal) return;
  modal.classList.add("hidden");
  if (modalId === "player-modal") {
    el.videoPlayer.pause();
    el.videoPlayer.removeAttribute("src");
    el.videoPlayer.load();
    state.playerItem = null;
  }
}

function openSettingsModal() {
  el.settingsDownloadDir.value = state.settings.downloadDir || "";
  el.settingsOrganizeChat.checked = Boolean(state.settings.organizeByChat);
  el.settingsConcurrency.value = String(state.settings.maxConcurrentDownloads || 2);
  el.settingsError.classList.add("hidden");
  el.settingsError.textContent = "";
  el.settingsModal.classList.remove("hidden");
}

async function saveSettings(event) {
  event.preventDefault();
  el.settingsError.classList.add("hidden");

  try {
    const updated = await apiJson("/api/settings", {
      method: "PUT",
      body: JSON.stringify({
        downloadDir: el.settingsDownloadDir.value.trim(),
        organizeByChat: el.settingsOrganizeChat.checked,
        maxConcurrentDownloads: Number(el.settingsConcurrency.value),
      }),
    });
    state.settings = updated;
    renderSettings();
    closeModal("settings-modal");
    showToast("Download settings saved.", "success");
  } catch (err) {
    el.settingsError.textContent = err.message;
    el.settingsError.classList.remove("hidden");
  }
}

function connectEvents() {
  const source = new EventSource("/api/events");

  source.addEventListener("init", (event) => {
    const data = JSON.parse(event.data);
    state.auth = data.auth;
    state.settings = data.settings;
    state.downloads = data.downloads || [];
    renderSettings();
    renderAuth();
    renderDownloads();
  });

  source.addEventListener("auth_state", (event) => {
    state.auth = JSON.parse(event.data);
    renderAuth();
  });

  source.addEventListener("downloads_update", (event) => {
    state.downloads = JSON.parse(event.data);
    renderDownloads();
    if (state.activeChatId) {
      renderMessages();
    }
  });
}

function bindEvents() {
  el.credentialsForm.addEventListener("submit", saveCredentials);
  el.tabPhone.addEventListener("click", () => {
    showAuthError("");
    setLoginTab("phone");
  });
  el.tabQr.addEventListener("click", () => {
    showAuthError("");
    setLoginTab("qr");
  });
  el.phoneStartForm.addEventListener("submit", startPhoneLogin);
  el.authVerifyForm.addEventListener("submit", submitVerifyStep);
  el.authResetBtn.addEventListener("click", () => void cancelAuth());
  el.generateQrBtn.addEventListener("click", () => void startQrLogin());
  el.qrCancelBtn.addEventListener("click", () => void cancelAuth());
  el.logoutBtn.addEventListener("click", () => void logout());

  el.authSettingsBtn.addEventListener("click", openSettingsModal);
  el.openSettingsBtn.addEventListener("click", openSettingsModal);
  el.drawerChangeDirBtn.addEventListener("click", openSettingsModal);
  el.settingsForm.addEventListener("submit", saveSettings);

  el.chatSearchInput.addEventListener("input", filterDialogs);
  el.jumpChatForm.addEventListener("submit", openTargetChat);
  el.refreshMessagesBtn.addEventListener("click", () => void loadChatMessages({ append: false }));
  el.loadMoreBtn.addEventListener("click", () => void loadChatMessages({ append: true }));

  for (const pill of el.filterPills) {
    pill.addEventListener("click", () => {
      for (const p of el.filterPills) p.classList.remove("active");
      pill.classList.add("active");
      state.activeMode = pill.dataset.mode || "videos";
      if (state.activeChatId) {
        void loadChatMessages({ append: false });
      }
    });
  }

  el.selectAllCheckbox.addEventListener("change", () => {
    const downloadable = state.messages.filter((m) => m.hasVideo && !m.noforwards);
    if (el.selectAllCheckbox.checked) {
      for (const m of downloadable) state.selectedMessageIds.add(m.id);
    } else {
      state.selectedMessageIds.clear();
    }
    renderMessages();
  });

  el.batchDownloadBtn.addEventListener("click", () => {
    const selected = state.messages.filter(
      (m) => m.hasVideo && !m.noforwards && state.selectedMessageIds.has(m.id)
    );
    void queueDiskDownloads(selected);
  });

  el.toggleDownloadsBtn.addEventListener("click", () => {
    el.workspaceView.classList.toggle("drawer-collapsed");
  });
  el.clearFinishedBtn.addEventListener("click", () => void clearFinishedDownloads());

  el.playerSaveDiskBtn.addEventListener("click", () => {
    if (state.playerItem) {
      void queueDiskDownloads([state.playerItem]);
    }
  });

  document.addEventListener("click", (event) => {
    const target = event.target.closest("[data-close-modal]");
    if (target) {
      closeModal(target.dataset.closeModal);
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (!el.playerModal.classList.contains("hidden")) closeModal("player-modal");
      if (!el.settingsModal.classList.contains("hidden")) closeModal("settings-modal");
    }
  });
}

async function init() {
  bindEvents();
  connectEvents();
  try {
    const status = await apiJson("/api/auth/status");
    state.settings = status.settings;
    state.auth = status;
    renderSettings();
    renderAuth();
  } catch {
    // SSE init will populate state
  }
}

void init();
