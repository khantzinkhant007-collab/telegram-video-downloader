import { browserDownloader } from "./browserDownloader.js";
import { formatBytes, formatDuration, formatTimestamp } from "./filenameUtils.js";
import { friendlyTelegramError, tgBrowserClient } from "./tgBrowserClient.js";

const AUTO_PREVIEW_MAX_BYTES = 300 * 1024 * 1024;

const state = {
  auth: tgBrowserClient.getAuthState(),
  settings: tgBrowserClient.getPublicSettings(),
  folderStatus: browserDownloader.getFolderStatus(),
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
  mobileTab: "chats",
  playerItem: null,
  playerAbort: null,
  playerBlobUrl: "",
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
  mobileBackChatsBtn: document.getElementById("mobile-back-chats-btn"),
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
  messagesEmpty: document.getElementById("messages-empty"),
  videosGrid: document.getElementById("videos-grid"),
  loadMoreWrap: document.getElementById("load-more-wrap"),
  loadMoreBtn: document.getElementById("load-more-btn"),
  drawerSaveDir: document.getElementById("drawer-save-dir"),
  drawerChangeDirBtn: document.getElementById("drawer-change-dir-btn"),
  clearFinishedBtn: document.getElementById("clear-finished-btn"),
  closeDrawerBtn: document.getElementById("close-drawer-btn"),
  downloadsList: document.getElementById("downloads-list"),
  mobileDownloadsBadge: document.getElementById("mobile-downloads-badge"),
  mobileNavButtons: Array.from(document.querySelectorAll("[data-mobile-nav]")),
  playerModal: document.getElementById("player-modal"),
  playerTitle: document.getElementById("player-title"),
  playerSubtitle: document.getElementById("player-subtitle"),
  playerLoading: document.getElementById("player-loading"),
  playerLoadingText: document.getElementById("player-loading-text"),
  playerLoadingFill: document.getElementById("player-loading-fill"),
  playerLargeNotice: document.getElementById("player-large-notice"),
  playerLargeText: document.getElementById("player-large-text"),
  playerForceLoadBtn: document.getElementById("player-force-load-btn"),
  playerDirectSaveBtn: document.getElementById("player-direct-save-btn"),
  videoPlayer: document.getElementById("video-player"),
  playerCaption: document.getElementById("player-caption"),
  playerSaveDiskBtn: document.getElementById("player-save-disk-btn"),
  settingsModal: document.getElementById("settings-modal"),
  settingsForm: document.getElementById("settings-form"),
  settingsFolderLabel: document.getElementById("settings-folder-label"),
  settingsPickFolderBtn: document.getElementById("settings-pick-folder-btn"),
  settingsClearFolderBtn: document.getElementById("settings-clear-folder-btn"),
  settingsFolderHint: document.getElementById("settings-folder-hint"),
  settingsOrganizeChat: document.getElementById("settings-organize-chat"),
  settingsConcurrency: document.getElementById("settings-concurrency"),
  settingsError: document.getElementById("settings-error"),
};

function showToast(message, type = "info") {
  const toast = document.createElement("div");
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  el.toastContainer.appendChild(toast);
  setTimeout(() => toast.remove(), 4200);
}

function getInitials(title) {
  const clean = String(title || "TG").trim();
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length >= 2) return `${words[0][0]}${words[1][0]}`.toUpperCase();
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

function renderFolderUI() {
  const folder = state.folderStatus;
  if (folder.hasHandle) {
    el.drawerSaveDir.textContent = `Folder: ${folder.folderName}`;
    el.drawerSaveDir.title = `Saving directly to folder: ${folder.folderName}`;
    el.settingsFolderLabel.textContent = `Selected Folder: ${folder.folderName}`;
    el.settingsClearFolderBtn.classList.remove("hidden");
  } else {
    el.drawerSaveDir.textContent = "Browser Downloads";
    el.drawerSaveDir.title = "Saving via browser default Downloads";
    el.settingsFolderLabel.textContent = "Browser Downloads (default)";
    el.settingsClearFolderBtn.classList.add("hidden");
  }

  if (!folder.supported) {
    el.settingsPickFolderBtn.disabled = true;
    el.settingsFolderHint.textContent =
      "Your current browser does not support File System Access folder selection; videos save through Browser Downloads or iPhone Share Sheet (Save to Files / Photos).";
  } else {
    el.settingsPickFolderBtn.disabled = false;
    el.settingsFolderHint.textContent =
      "Select a local folder in Chrome/Edge to stream large videos directly to disk without buffering in memory, or use standard Browser Downloads.";
  }
}

function renderSettings() {
  const s = state.settings;
  if (s.hasCredentials) {
    el.credsStatusBadge.textContent = `Configured (ID: ${s.apiId})`;
    el.credsStatusBadge.className = "pill pill-success";
    if (!el.apiIdInput.value) el.apiIdInput.value = String(s.apiId || "");
    el.apiHashInput.placeholder = s.maskedApiHash ? `${s.maskedApiHash} (saved)` : "Saved locally";
  } else {
    el.credsStatusBadge.textContent = "Not Configured";
    el.credsStatusBadge.className = "pill pill-neutral";
    el.apiHashInput.placeholder = "32-character api_hash";
  }
  renderFolderUI();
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
    if (auth.qrDataUrl) el.qrImage.src = auth.qrDataUrl;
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
  if (apiId && apiHash) return { apiId, apiHash };
  return {};
}

function saveCredentials(event) {
  event.preventDefault();
  const apiId = el.apiIdInput.value.trim();
  const apiHash = el.apiHashInput.value.trim();
  if (!apiId || !apiHash) {
    showAuthError("Please enter both your Telegram API ID and API Hash.");
    return;
  }

  try {
    showAuthError("");
    state.settings = tgBrowserClient.saveCredentials(apiId, apiHash);
    el.apiHashInput.value = "";
    renderSettings();
    showToast("API credentials saved to your browser.", "success");
  } catch (err) {
    showAuthError(err.message);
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
    await tgBrowserClient.startPhoneLogin({ phoneNumber, ...inlineCreds });
    state.settings = tgBrowserClient.getPublicSettings();
    if (inlineCreds.apiHash) el.apiHashInput.value = "";
    renderSettings();
  } catch (err) {
    showAuthError(friendlyTelegramError(err));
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
    await tgBrowserClient.submitAuthInput(value);
  } catch (err) {
    showAuthError(friendlyTelegramError(err));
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
    await tgBrowserClient.startQrLogin(inlineCreds);
    state.settings = tgBrowserClient.getPublicSettings();
    if (inlineCreds.apiHash) el.apiHashInput.value = "";
    renderSettings();
  } catch (err) {
    showAuthError(friendlyTelegramError(err));
  } finally {
    el.generateQrBtn.disabled = false;
  }
}

async function cancelAuth() {
  try {
    await tgBrowserClient.cancelAuth();
  } catch (err) {
    showAuthError(friendlyTelegramError(err));
  }
}

async function logout() {
  try {
    await tgBrowserClient.logout();
    state.dialogs = [];
    state.filteredDialogs = [];
    state.messages = [];
    state.activeChatId = null;
    state.activeChatMeta = null;
    state.selectedMessageIds.clear();
    renderDialogs();
    renderMessages();
    showToast("Logged out of Telegram.", "info");
  } catch (err) {
    showToast(friendlyTelegramError(err), "error");
  }
}

function isMobileViewport() {
  return window.innerWidth <= 900;
}

function setMobileTab(tab) {
  const normalized = tab === "videos" || tab === "downloads" ? tab : "chats";
  state.mobileTab = normalized;
  el.workspaceView.dataset.mobileTab = normalized;
  for (const btn of el.mobileNavButtons) {
    const isActive = (btn.dataset.mobileNav || "chats") === normalized;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-current", isActive ? "page" : "false");
  }
}

function appendCompletedSaveControls(container, job) {
  if (!job || job.status !== "completed" || !job.hasBlob || !job.blobUrl) return;
  if (job.canShare) {
    const shareBtn = document.createElement("button");
    shareBtn.type = "button";
    shareBtn.className = "btn btn-secondary btn-sm";
    shareBtn.textContent = "📤 Save to Files / Photos";
    shareBtn.addEventListener("click", () => {
      void browserDownloader.shareJobFile(job.id).catch((err) => {
        if (err?.name !== "AbortError") {
          showToast(err?.message || "Could not open Share Sheet.", "error");
        }
      });
    });
    container.appendChild(shareBtn);
  }

  const downloadLink = document.createElement("a");
  downloadLink.className = "btn btn-secondary btn-sm";
  downloadLink.href = job.blobUrl;
  downloadLink.download = job.fileName || "video.mp4";
  downloadLink.textContent = "⬇ Save File";
  container.appendChild(downloadLink);
}

async function loadDialogs(autoSelectSaved = false) {
  try {
    state.dialogs = await tgBrowserClient.getDialogs(100);
    filterDialogs();
    if (autoSelectSaved && !state.activeChatId && state.dialogs.length > 0) {
      await selectChat(state.dialogs[0].id, { switchMobileTab: false });
    }
  } catch (err) {
    showToast(friendlyTelegramError(err), "error");
  }
}

function filterDialogs() {
  const query = el.chatSearchInput.value.trim().toLowerCase();
  state.filteredDialogs = !query
    ? state.dialogs
    : state.dialogs.filter(
        (d) =>
          d.title.toLowerCase().includes(query) ||
          (d.username && d.username.toLowerCase().includes(query))
      );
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

  const typeLabelMap = { saved: "Saved", channel: "Channel", group: "Group", user: "Chat" };

  for (const dialog of state.filteredDialogs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `dialog-item${dialog.id === state.activeChatId ? " active" : ""}`;
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", String(dialog.id === state.activeChatId));
    btn.addEventListener("click", () => void selectChat(dialog.id));

    const avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.style.background =
      dialog.type === "saved" ? "linear-gradient(135deg, #2aabee, #1d7db8)" : avatarColor(dialog.id);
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
    const chat = await tgBrowserClient.resolveChat(q);
    if (!state.dialogs.some((d) => d.id === chat.id)) {
      state.dialogs.splice(1, 0, chat);
      filterDialogs();
    }
    el.jumpChatInput.value = "";
    await selectChat(chat.id);
  } catch (err) {
    showToast(friendlyTelegramError(err), "error");
  }
}

async function selectChat(chatId, { switchMobileTab = true } = {}) {
  state.activeChatId = chatId;
  state.messages = [];
  state.nextOffsetId = 0;
  state.selectedMessageIds.clear();
  renderDialogs();
  if (switchMobileTab && isMobileViewport()) {
    setMobileTab("videos");
  }
  await loadChatMessages({ append: false });
}

async function loadChatMessages({ append = false } = {}) {
  if (!state.activeChatId) return;
  const offsetId = append ? state.nextOffsetId : 0;

  try {
    el.refreshMessagesBtn.disabled = true;
    el.loadMoreBtn.disabled = true;
    const res = await tgBrowserClient.getChatMessages(state.activeChatId, {
      mode: state.activeMode,
      limit: 30,
      offsetId,
    });
    state.activeChatMeta = res.chat;
    state.nextOffsetId = res.nextOffsetId || 0;
    if (append) {
      const existingIds = new Set(state.messages.map((m) => m.id));
      for (const msg of res.messages || []) {
        if (!existingIds.has(msg.id)) state.messages.push(msg);
      }
    } else {
      state.messages = res.messages || [];
      state.selectedMessageIds.clear();
    }
    renderMessages();
  } catch (err) {
    showToast(friendlyTelegramError(err), "error");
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
  el.batchDownloadBtn.textContent = `💾 Save Selected (${selectedCount})`;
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
      img.alt = v.fileName;
      thumbWrap.appendChild(img);
      void tgBrowserClient
        .getMessageThumbUrl(msg.chatId, msg.id)
        .then((url) => {
          if (url && img.isConnected) {
            img.src = url;
            placeholder.classList.add("hidden");
          }
        })
        .catch(() => {});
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
        label.textContent = `✓ Saved (${job.saveLocation})`;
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
      if (job.status === "completed" && job.hasBlob && job.blobUrl) {
        const saveActions = document.createElement("div");
        saveActions.className = "card-save-actions";
        appendCompletedSaveControls(saveActions, job);
        progWrap.appendChild(saveActions);
      }
      body.appendChild(progWrap);
    }

    const actions = document.createElement("div");
    actions.className = "card-actions";

    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "btn btn-secondary btn-sm";
    playBtn.textContent = "▶ Play";
    playBtn.disabled = restricted;
    playBtn.addEventListener("click", () => void openPlayer(msg));

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "btn btn-primary btn-sm";
    const isBusy = job && (job.status === "queued" || job.status === "downloading");
    saveBtn.textContent = isBusy ? "Saving..." : "💾 Save Video";
    saveBtn.disabled = restricted || isBusy;
    saveBtn.addEventListener("click", () => void queueDiskDownloads([msg]));

    actions.append(playBtn, saveBtn);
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
    await browserDownloader.enqueueDownloads(items);
    showToast(
      items.length === 1 ? `Queued "${items[0].fileName}"` : `Queued ${items.length} videos`,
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
  const shareableCount = state.downloads.filter(
    (j) => j.status === "completed" && j.hasBlob
  ).length;
  el.downloadsCountBadge.textContent = String(activeCount || state.downloads.length);
  el.mobileDownloadsBadge.textContent = String(activeCount || shareableCount);

  el.downloadsList.textContent = "";
  if (state.downloads.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-downloads muted";
    empty.innerHTML = 'No downloads yet. Click <strong>Save Video</strong> on any video.';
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
    nameEl.title = job.saveLocation || job.fileName;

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
      sizeText.textContent = `${formatBytes(job.totalBytes || job.downloadedBytes)} · ${job.saveLocation}`;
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
      cancelBtn.addEventListener("click", () => browserDownloader.cancelJob(job.id));
      actions.appendChild(cancelBtn);
    } else if (job.status === "error" || job.status === "cancelled") {
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "btn btn-secondary btn-sm";
      retryBtn.textContent = "↻ Retry";
      retryBtn.addEventListener("click", () => browserDownloader.retryJob(job.id));
      actions.appendChild(retryBtn);
    } else if (job.status === "completed") {
      appendCompletedSaveControls(actions, job);
    }

    item.append(titleRow, track, stats);
    if (actions.childElementCount > 0) item.appendChild(actions);
    el.downloadsList.appendChild(item);
  }
}

function resetPlayerStage() {
  if (state.playerAbort) {
    state.playerAbort.abort();
    state.playerAbort = null;
  }
  if (state.playerBlobUrl) {
    URL.revokeObjectURL(state.playerBlobUrl);
    state.playerBlobUrl = "";
  }
  el.videoPlayer.pause();
  el.videoPlayer.removeAttribute("src");
  el.videoPlayer.load();
  el.videoPlayer.classList.add("hidden");
  el.playerLoading.classList.add("hidden");
  el.playerLargeNotice.classList.add("hidden");
  el.playerLoadingFill.style.width = "0%";
}

async function startPlayerBuffer(msg) {
  resetPlayerStage();
  const controller = new AbortController();
  state.playerAbort = controller;
  el.playerLoading.classList.remove("hidden");
  el.playerLoadingText.textContent = "Buffering video preview from Telegram...";

  try {
    const blob = await browserDownloader.loadPreviewBlob(msg.chatId, msg.id, {
      signal: controller.signal,
      onProgress: (loaded, total) => {
        const pct = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
        el.playerLoadingFill.style.width = `${pct}%`;
        el.playerLoadingText.textContent = `Buffering preview: ${formatBytes(loaded)} / ${formatBytes(total)} (${pct}%)`;
      },
    });
    if (controller.signal.aborted) return;
    state.playerBlobUrl = URL.createObjectURL(blob);
    el.playerLoading.classList.add("hidden");
    el.videoPlayer.classList.remove("hidden");
    el.videoPlayer.src = state.playerBlobUrl;
    void el.videoPlayer.play().catch(() => {});
  } catch (err) {
    if (controller.signal.aborted || err?.message === "ABORTED") return;
    el.playerLoading.classList.add("hidden");
    showToast(friendlyTelegramError(err), "error");
  }
}

async function openPlayer(msg) {
  if (!msg?.hasVideo || msg.noforwards) return;
  resetPlayerStage();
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

  el.playerModal.classList.remove("hidden");

  if (v.sizeBytes > AUTO_PREVIEW_MAX_BYTES) {
    el.playerLargeNotice.classList.remove("hidden");
    el.playerLargeText.textContent = `This video is ${formatBytes(v.sizeBytes)}. Browser previews buffer in memory — save directly to file instead, or buffer preview anyway.`;
    return;
  }

  await startPlayerBuffer(msg);
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (!modal) return;
  modal.classList.add("hidden");
  if (modalId === "player-modal") {
    resetPlayerStage();
    state.playerItem = null;
  }
}

function openSettingsModal() {
  state.folderStatus = browserDownloader.getFolderStatus();
  renderFolderUI();
  el.settingsOrganizeChat.checked = Boolean(state.settings.organizeByChat);
  el.settingsConcurrency.value = String(state.settings.maxConcurrentDownloads || 2);
  el.settingsError.classList.add("hidden");
  el.settingsError.textContent = "";
  el.settingsModal.classList.remove("hidden");
}

async function pickFolder() {
  try {
    state.folderStatus = await browserDownloader.pickSaveFolder();
    renderFolderUI();
    showToast(`Saving future videos to folder "${state.folderStatus.folderName}".`, "success");
  } catch (err) {
    if (err?.name !== "AbortError") {
      el.settingsError.textContent = err.message;
      el.settingsError.classList.remove("hidden");
    }
  }
}

async function clearFolder() {
  state.folderStatus = await browserDownloader.clearSaveFolder();
  renderFolderUI();
  showToast("Switched back to standard Browser Downloads.", "info");
}

function saveSettings(event) {
  event.preventDefault();
  el.settingsError.classList.add("hidden");

  try {
    state.settings = tgBrowserClient.updatePreferences({
      organizeByChat: el.settingsOrganizeChat.checked,
      maxConcurrentDownloads: Number(el.settingsConcurrency.value),
    });
    renderSettings();
    closeModal("settings-modal");
    void browserDownloader.pumpQueue();
    showToast("Download settings saved.", "success");
  } catch (err) {
    el.settingsError.textContent = err.message;
    el.settingsError.classList.remove("hidden");
  }
}

function bindEvents() {
  const knownCompletedIds = new Set();

  tgBrowserClient.subscribe((auth) => {
    state.auth = auth;
    renderAuth();
  });

  browserDownloader.subscribe((jobs) => {
    for (const job of jobs) {
      if (job.status === "completed") {
        if (!knownCompletedIds.has(job.id)) {
          knownCompletedIds.add(job.id);
          if (job.canShare && (navigator.maxTouchPoints > 1 || isMobileViewport())) {
            showToast("Ready! Tap 'Save to Files / Photos' to save to your iPhone.", "success");
          }
        }
      } else {
        knownCompletedIds.delete(job.id);
      }
    }
    state.downloads = jobs;
    renderDownloads();
    if (state.activeChatId) renderMessages();
  });

  el.credentialsForm.addEventListener("submit", saveCredentials);
  el.tabPhone.addEventListener("click", () => {
    showAuthError("");
    setLoginTab("phone");
  });
  el.tabQr.addEventListener("click", () => {
    showAuthError("");
    setLoginTab("qr");
  });
  el.phoneStartForm.addEventListener("submit", (e) => void startPhoneLogin(e));
  el.authVerifyForm.addEventListener("submit", (e) => void submitVerifyStep(e));
  el.authResetBtn.addEventListener("click", () => void cancelAuth());
  el.generateQrBtn.addEventListener("click", () => void startQrLogin());
  el.qrCancelBtn.addEventListener("click", () => void cancelAuth());
  el.logoutBtn.addEventListener("click", () => void logout());

  el.authSettingsBtn.addEventListener("click", openSettingsModal);
  el.openSettingsBtn.addEventListener("click", openSettingsModal);
  el.drawerChangeDirBtn.addEventListener("click", openSettingsModal);
  el.settingsPickFolderBtn.addEventListener("click", () => void pickFolder());
  el.settingsClearFolderBtn.addEventListener("click", () => void clearFolder());
  el.settingsForm.addEventListener("submit", saveSettings);

  el.chatSearchInput.addEventListener("input", filterDialogs);
  el.jumpChatForm.addEventListener("submit", (e) => void openTargetChat(e));
  el.refreshMessagesBtn.addEventListener("click", () => void loadChatMessages({ append: false }));
  el.loadMoreBtn.addEventListener("click", () => void loadChatMessages({ append: true }));

  for (const pill of el.filterPills) {
    pill.addEventListener("click", () => {
      for (const p of el.filterPills) p.classList.remove("active");
      pill.classList.add("active");
      state.activeMode = pill.dataset.mode || "videos";
      if (state.activeChatId) void loadChatMessages({ append: false });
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
    if (isMobileViewport()) {
      setMobileTab(state.mobileTab === "downloads" ? "videos" : "downloads");
    } else {
      el.workspaceView.classList.toggle("drawer-collapsed");
    }
  });
  el.closeDrawerBtn.addEventListener("click", () => {
    if (isMobileViewport()) {
      setMobileTab("videos");
    } else {
      el.workspaceView.classList.add("drawer-collapsed");
    }
  });
  el.mobileBackChatsBtn.addEventListener("click", () => setMobileTab("chats"));
  for (const btn of el.mobileNavButtons) {
    btn.addEventListener("click", () => {
      const targetTab = btn.dataset.mobileNav || "chats";
      if (targetTab === "videos" && !state.activeChatId && state.dialogs.length > 0) {
        void selectChat(state.dialogs[0].id);
        return;
      }
      setMobileTab(targetTab);
    });
  }
  el.clearFinishedBtn.addEventListener("click", () => browserDownloader.clearFinishedJobs());

  el.playerSaveDiskBtn.addEventListener("click", () => {
    if (state.playerItem) void queueDiskDownloads([state.playerItem]);
  });
  el.playerDirectSaveBtn.addEventListener("click", () => {
    if (state.playerItem) void queueDiskDownloads([state.playerItem]);
  });
  el.playerForceLoadBtn.addEventListener("click", () => {
    if (state.playerItem) void startPlayerBuffer(state.playerItem);
  });

  document.addEventListener("click", (event) => {
    const target = event.target.closest("[data-close-modal]");
    if (target) closeModal(target.dataset.closeModal);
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
  setMobileTab(state.mobileTab);
  if (window.innerWidth <= 1180) {
    el.workspaceView.classList.add("drawer-collapsed");
  }
  state.folderStatus = await browserDownloader.initFolderHandle();
  renderSettings();
  renderAuth();
  renderDownloads();
  await tgBrowserClient.initFromStorage();
}

void init();
