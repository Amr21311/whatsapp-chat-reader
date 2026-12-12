/*************************************************************************
 * WhatsApp Chat Reader — app logic
 * - Local-only: files are parsed in the browser, never uploaded.
 * - TXT / ZIP (with media) / DOCX / PDF, paste, demo chats.
 * - WhatsApp-style rendering: date pills, group sender names, media,
 *   emoji-only enlargement, search highlighting, sticky date.
 * - Auto-scroll: smooth + message-by-message, wake-lock, clean mode.
 * - Last chat + settings persist on-device (IndexedDB/localStorage).
 *************************************************************************/
'use strict';

/* ================= State ================= */
const state = {
  messages: [],
  senders: [],
  senderCounts: new Map(),
  meSender: '',
  otherSender: '',
  customDisplayName: '',
  statusText: 'متصل الآن',
  avatarDataUrl: '',
  fileName: '',
  isGroup: false,
  mediaMap: new Map(), // fileName -> Blob | null (null = lazy: ZIP entry or saved store)
  mediaUrlCache: new Map(),
  mediaZip: new Map(), // fileName -> { zip, entry }
  mediaLazy: new Map(), // fileName -> chatId (saved media store)
  mediaObjectUrls: [],

  emojiMode: 'native',
  theme: 'theme-wa-dark',
  flipSides: false,
  showNamesMode: 'auto', // auto | on | off
  autoResumeOnTouch: true,

  // auto-scroll
  isPlaying: false,
  scrollMode: 'smooth', // smooth | step
  speedPxPerSec: 60,
  stepDelayMs: 1800,
  stepTimer: null,
  isUserTouching: false,
  scrollAccumulator: 0,
  lastFrameTime: 0,
  rafId: null,
  touchResumeTimer: null,
  wakeLock: null,
  lastTapTime: 0,

  // control dock size (landscape width / portrait max-height), user-resizable
  dockW: 252,
  dockH: null,
  dockCollapsed: false,
  approxMediaCount: 0,
  insertTimedMedia: true,
  mediaMeta: new Map(),
  baseMessages: [],
  timedMediaCount: 0,

  // search
  searchMatches: [],
  currentMatchIdx: -1,
  searchDebounce: null,

  renderToken: 0,
  rowOffsets: [],
  items: [],
  heights: [],
  prefix: new Float64Array(1),
  itemIndexByMsg: [],
  searchText: [],
  emojiItems: [],
  hitSet: new Set(),
  queryLower: '',
  pool: new Map(),
  lastContainerWidth: 0,
  stickyFadeTimer: null,
  deferredInstallPrompt: null
};

const SENDER_COLORS = ['#06cf9c', '#53bdeb', '#f9a8d4', '#fbbf24', '#a78bfa', '#fb7185', '#34d399', '#facc15', '#60a5fa', '#f472b6'];
const AVATAR_COLORS = ['#00a884', '#7c3aed', '#2563eb', '#db2777', '#d97706', '#059669', '#dc2626', '#0891b2'];

/* ================= DOM ================= */
const $ = (id) => document.getElementById(id);
const el = {
  chatContainer: $('chatContainer'), messagesList: $('messagesList'),
  stickyDate: $('stickyDate'), stickyDateText: $('stickyDateText'),
  headerName: $('headerName'), headerStatus: $('headerStatus'),
  headerAvatar: $('headerAvatar'), headerAvatarText: $('headerAvatarText'), headerAvatarImg: $('headerAvatarImg'),
  importModal: $('importModal'), btnCloseImport: $('btnCloseImport'),
  dropZone: $('dropZone'), fileInput: $('fileInput'), multiInput: $('multiInput'), folderInput: $('folderInput'),
  fileProgressWrap: $('fileProgressWrap'), fileProgressLabel: $('fileProgressLabel'),
  fileProgressPct: $('fileProgressPct'), fileProgressBar: $('fileProgressBar'),
  pasteInput: $('pasteInput'), btnParsePasted: $('btnParsePasted'),
  btnLoadDemo: $('btnLoadDemo'), btnLoadDemoGroup: $('btnLoadDemoGroup'),
  btnOpenImport: $('btnOpenImport'), btnInstall: $('btnInstall'),
  settingsModal: $('settingsModal'), btnOpenSettings: $('btnOpenSettings'), btnCloseSettings: $('btnCloseSettings'),
  selectMe: $('selectMe'), selectOther: $('selectOther'), btnSwapSenders: $('btnSwapSenders'),
  toggleFlipSides: $('toggleFlipSides'), selectShowNames: $('selectShowNames'),
  inputDisplayName: $('inputDisplayName'), inputStatusText: $('inputStatusText'),
  avatarFileInput: $('avatarFileInput'), btnClearAvatar: $('btnClearAvatar'),
  statsBox: $('statsBox'),
  toggleAutoResume: $('toggleAutoResume'), fontSizeSlider: $('fontSizeSlider'), fontSizeLabel: $('fontSizeLabel'),
  btnImportNewFromSettings: $('btnImportNewFromSettings'), btnClearSaved: $('btnClearSaved'),
  savedSection: $('savedSection'), savedList: $('savedList'), toggleAutoOpen: $('toggleAutoOpen'), toggleTimedMedia: $('toggleTimedMedia'),
  btnInstallSettings: $('btnInstallSettings'),
  btnPlayPause: $('btnPlayPause'), playIcon: $('playIcon'), playLabel: $('playLabel'),
  controlDock: $('controlDock'), dockHandle: $('dockHandle'), btnDockToggle: $('btnDockToggle'), btnPlayPauseMini: $('btnPlayPauseMini'),
  speedSlider: $('speedSlider'), speedValueLabel: $('speedValueLabel'),
  progressSlider: $('progressSlider'), progressText: $('progressText'),
  btnJumpTop: $('btnJumpTop'), btnJumpBottom: $('btnJumpBottom'),
  btnCleanMode: $('btnCleanMode'), btnExitCleanPill: $('btnExitCleanPill'),
  btnStepMode: $('btnStepMode'), stepDelayRow: $('stepDelayRow'),
  stepDelaySlider: $('stepDelaySlider'), stepDelayLabel: $('stepDelayLabel'),
  searchBar: $('searchBar'), btnToggleSearch: $('btnToggleSearch'), btnCloseSearch: $('btnCloseSearch'),
  searchInput: $('searchInput'), searchCount: $('searchCount'),
  btnSearchPrev: $('btnSearchPrev'), btnSearchNext: $('btnSearchNext'),
  toast: $('toast')
};

/* ================= Utilities ================= */
function showToast(msg, duration = 2400) {
  el.toast.textContent = msg;
  el.toast.classList.add('visible');
  clearTimeout(el.toast._timer);
  el.toast._timer = setTimeout(() => el.toast.classList.remove('visible'), duration);
}
function escapeHtml(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function hashCode(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
  return Math.abs(h);
}
function senderColor(name) { return SENDER_COLORS[hashCode(name) % SENDER_COLORS.length]; }
function setFileProgress(visible, label = '', pct = 0) {
  el.fileProgressWrap.classList.toggle('open', visible);
  if (!visible) return;
  el.fileProgressLabel.textContent = label;
  const clamped = Math.min(100, Math.max(0, Math.round(pct)));
  el.fileProgressPct.textContent = clamped + '%';
  el.fileProgressBar.style.width = clamped + '%';
}
function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-src="' + src + '"]');
    if (existing) {
      if (existing.dataset.loaded) return resolve();
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', () => reject(new Error('load failed')));
      return;
    }
    const s = document.createElement('script');
    s.src = src; s.dataset.src = src; s.crossOrigin = 'anonymous';
    s.onload = () => { s.dataset.loaded = '1'; resolve(); };
    s.onerror = () => reject(new Error('تعذّر تحميل مكتبة القراءة — تأكد من الاتصال بالإنترنت وحاول تاني'));
    document.head.appendChild(s);
  });
}

/* ================= Settings persistence ================= */
const SETTINGS_KEY = 'wa-reader-settings-v1';
function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({
      theme: state.theme, emojiMode: state.emojiMode, flipSides: state.flipSides,
      showNamesMode: state.showNamesMode, autoResumeOnTouch: state.autoResumeOnTouch, autoOpenLast: state.autoOpenLast,
      speedPxPerSec: state.speedPxPerSec, scrollMode: state.scrollMode,
      stepDelayMs: state.stepDelayMs, fontPx: Number(el.fontSizeSlider.value),
      dockW: state.dockW, dockH: state.dockH, dockCollapsed: state.dockCollapsed, insertTimedMedia: state.insertTimedMedia
    }));
  } catch (e) { /* private mode */ }
}
function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return;
    const s = JSON.parse(raw);
    if (s.theme) applyTheme(s.theme);
    if (s.emojiMode) state.emojiMode = s.emojiMode;
    if (typeof s.flipSides === 'boolean') { state.flipSides = s.flipSides; el.toggleFlipSides.checked = s.flipSides; document.body.classList.toggle('flip-sides', s.flipSides); }
    if (s.showNamesMode) { state.showNamesMode = s.showNamesMode; el.selectShowNames.value = s.showNamesMode; }
    if (typeof s.autoResumeOnTouch === 'boolean') { state.autoResumeOnTouch = s.autoResumeOnTouch; el.toggleAutoResume.checked = s.autoResumeOnTouch; }
    if (typeof s.autoOpenLast === 'boolean') { state.autoOpenLast = s.autoOpenLast; el.toggleAutoOpen.checked = s.autoOpenLast; }
    if (typeof s.insertTimedMedia === 'boolean') { state.insertTimedMedia = s.insertTimedMedia; el.toggleTimedMedia.checked = s.insertTimedMedia; }
    if (s.speedPxPerSec) { state.speedPxPerSec = s.speedPxPerSec; el.speedSlider.value = s.speedPxPerSec; el.speedValueLabel.textContent = s.speedPxPerSec + ' px/s'; }
    if (s.stepDelayMs) { state.stepDelayMs = s.stepDelayMs; el.stepDelaySlider.value = s.stepDelayMs; el.stepDelayLabel.textContent = (s.stepDelayMs / 1000).toFixed(1).replace(/\.0$/, '') + ' ث'; }
    if (s.scrollMode) setScrollMode(s.scrollMode, false);
    if (s.fontPx) { el.fontSizeSlider.value = s.fontPx; document.documentElement.style.setProperty('--msg-font-size', s.fontPx + 'px'); el.fontSizeLabel.textContent = s.fontPx + 'px'; }
    document.querySelectorAll('.emoji-mode-btn').forEach(b => b.classList.toggle('active', b.dataset.emojiMode === state.emojiMode));
    if (typeof s.dockW === 'number') state.dockW = s.dockW;
    if (typeof s.dockH === 'number') state.dockH = s.dockH; else if (typeof s.dockMaxH === 'number') state.dockH = s.dockMaxH;
    if (typeof s.dockCollapsed === 'boolean') state.dockCollapsed = s.dockCollapsed;
  } catch (e) { /* ignore */ }
}

/* ================= IndexedDB: saved chats on-device =================
   Chats are stored as extracted text (+ media blobs for ZIP imports) so
   reopening one is instant: no re-extraction, no auto-load on boot. */
const IDB_NAME = 'wa-reader-db', IDB_STORE = 'kv', IDB_KEY = 'lastChat', CHATS_STORE = 'chats', MEDIA_STORE = 'media';
function idbOpen() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('no idb'));
    const req = indexedDB.open(IDB_NAME, 3);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      if (!db.objectStoreNames.contains(CHATS_STORE)) db.createObjectStore(CHATS_STORE, { keyPath: 'id', autoIncrement: true });
      if (!db.objectStoreNames.contains(MEDIA_STORE)) {
        const ms = db.createObjectStore(MEDIA_STORE, { keyPath: ['chatId', 'name'] });
        ms.createIndex('chatId', 'chatId');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function idbTx(store, mode, fn) {
  return idbOpen().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => { db.close(); resolve(req && req.result); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  }));
}
async function chatsAll() {
  try {
    const rows = await idbTx(CHATS_STORE, 'readonly', s => s.getAll());
    return (rows || []).sort((a, b) => (b.lastOpenedAt || b.savedAt || 0) - (a.lastOpenedAt || a.savedAt || 0));
  } catch (e) { return []; }
}
async function chatPut(entry) {
  try { return await idbTx(CHATS_STORE, 'readwrite', s => s.put(entry)); } catch (e) { return null; }
}
async function mediaDeleteForChat(chatId) {
  try {
    const db = await idbOpen();
    await new Promise((resolve) => {
      const tx = db.transaction(MEDIA_STORE, 'readwrite');
      const idx = tx.objectStore(MEDIA_STORE).index('chatId');
      const req = idx.openKeyCursor(IDBKeyRange.only(chatId));
      req.onsuccess = () => {
        const cur = req.result;
        if (cur) { tx.objectStore(MEDIA_STORE).delete(cur.primaryKey); cur.continue(); }
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); resolve(); };
    });
  } catch (e) { /* ignore */ }
}
async function mediaGet(chatId, name) {
  try { return (await idbTx(MEDIA_STORE, 'readonly', s => s.get([chatId, name]))) || null; }
  catch (e) { return null; }
}
async function chatDelete(id) {
  try { await idbTx(CHATS_STORE, 'readwrite', s => s.delete(id)); } catch (e) { /* ignore */ }
  await mediaDeleteForChat(id);
}
async function chatsClear() {
  try {
    await idbTx(CHATS_STORE, 'readwrite', s => s.clear());
    try { await idbTx(MEDIA_STORE, 'readwrite', s => s.clear()); } catch (e) {}
    await idbTx(IDB_STORE, 'readwrite', s => s.delete(IDB_KEY));
  } catch (e) { /* ignore */ }
}
async function legacyGet() {
  try { return (await idbTx(IDB_STORE, 'readonly', s => s.get(IDB_KEY))) || null; } catch (e) { return null; }
}

const MEDIA_STORE_CAP = 100 * 1024 * 1024; // legacy migration only
async function mediaStoreCap() {
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      if (est && est.quota) return Math.min(2 * 1024 * 1024 * 1024, Math.floor(est.quota * 0.75));
    }
  } catch (e) { /* fall through */ }
  return 500 * 1024 * 1024;
}
async function saveChatEntry({ text, media, fileName }) {
  const msgCount = (state.baseMessages.length ? state.baseMessages : state.messages).filter(m => m.type === 'msg').length;
  const allMedia = media || [];
  const priority = new Set();
  for (const m of state.messages) {
    if (m.type !== 'msg') continue;
    const ph = WAParser.detectMediaPlaceholder(m.text);
    if (ph && ph.fileName) priority.add(ph.fileName);
    if (m.approxMediaName) priority.add(m.approxMediaName);
  }
  const ordered = allMedia.slice().sort((a, b) =>
    (priority.has(b.name) ? 1 : 0) - (priority.has(a.name) ? 1 : 0));
  const cap = await mediaStoreCap();
  const toStore = [];
  let bytes = 0;
  for (const m of ordered) {
    const size = m.size != null ? m.size : (m.blob ? m.blob.size : 0);
    if (bytes + size > cap && toStore.length) continue;
    toStore.push(m); bytes += size;
  }
  const entry = {
    name: state.customDisplayName || fileName || 'محادثة واتساب',
    fileName: fileName || '',
    text,
    mediaMeta: toStore.map(m => ({ name: m.name, lastModified: m.lastModified || null, path: m.path || m.name,
      size: m.size != null ? m.size : (m.blob ? m.blob.size : 0) })),
    mediaCount: allMedia.length,
    mediaStoredCount: toStore.length,
    mediaBytes: bytes,
    mediaDropped: toStore.length < allMedia.length,
    msgCount,
    isGroup: state.isGroup,
    meSender: state.meSender, otherSender: state.otherSender,
    displayName: state.customDisplayName, statusText: state.statusText,
    savedAt: Date.now(), lastOpenedAt: Date.now()
  };
  const dupe = state.savedChats.find(c => c.fileName === entry.fileName && c.text === text);
  if (dupe) { entry.id = dupe.id; entry.savedAt = dupe.savedAt; }
  const id = await chatPut(entry);
  if (id != null) entry.id = id;
  state.currentChatId = entry.id != null ? entry.id : null;
  if (entry.id != null && toStore.length) {
    const saveToastAt = Date.now() + 5400; // let the match-report toast be read first
    const saveToast = (msg, ms) => {
      const wait = Math.max(0, saveToastAt - Date.now());
      if (wait) setTimeout(() => showToast(msg, ms), wait); else showToast(msg, ms);
    };
    (async () => {
      await mediaDeleteForChat(entry.id);
      let done = 0, failed = false;
      for (let i = 0; i < toStore.length && !failed; i += 50) {
        const batch = toStore.slice(i, i + 50);
        const rows = [];
        for (const m of batch) {
          let blob = m.blob || null;
          if (!blob && m.zipEntry) {
            try { blob = await m.zipEntry.zip.files[m.zipEntry.entry].async('blob'); } catch (e) { blob = null; }
          }
          if (blob) rows.push({ chatId: entry.id, name: m.name, blob,
            lastModified: m.lastModified || null, path: m.path || m.name });
        }
        try {
          const db = await idbOpen();
          await new Promise((resolve, reject) => {
            const tx = db.transaction(MEDIA_STORE, 'readwrite');
            const store = tx.objectStore(MEDIA_STORE);
            rows.forEach(r => store.put(r));
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onerror = () => { db.close(); reject(tx.error); };
          });
        } catch (e) { failed = true; }
        done += batch.length;
        if (toStore.length > 200 && (done % 500 < 50 || done === toStore.length)) {
          saveToast('جاري حفظ الوسائط على الجهاز (' + done.toLocaleString('ar-EG') + '/' +
            toStore.length.toLocaleString('ar-EG') + ')...', 2600);
        }
      }
      if (failed) saveToast('مساحة الجهاز مكفّتش لحفظ كل الوسائط — المحادثة محفوظة والوسائط جزئيًا ⚠️', 4600);
      else if (entry.mediaDropped) saveToast('اتحفظت ' + toStore.length.toLocaleString('ar-EG') + ' من ' +
        allMedia.length.toLocaleString('ar-EG') + ' وسائط (حد مساحة الجهاز) ⚠️', 4600);
      else if (toStore.length > 200) saveToast('اتحفظت كل الوسائط على الجهاز ✅', 3000);
    })();
  }
  state.savedChats = await chatsAll();
  while (state.savedChats.length > 30) {
    const oldest = state.savedChats[state.savedChats.length - 1];
    await chatDelete(oldest.id);
    state.savedChats = await chatsAll();
  }
  renderSavedList();
  return entry;
}

async function openSavedChat(entry) {
  clearMediaMap();
  (entry.media || []).forEach(m => {
    if (!m.blob) return;
    registerMedia(m.name, { blob: m.blob, lastModified: m.lastModified, path: m.path });
  });
  (entry.mediaMeta || []).forEach(m => {
    registerMedia(m.name, { lazyChatId: entry.id, lastModified: m.lastModified, path: m.path });
  });
  const ok = loadChatData(entry.text, { fileName: entry.fileName || '', restored: true, chatId: entry.id });
  if (!ok) return;
  applySavedChoices(entry);
  entry.lastOpenedAt = Date.now();
  await chatPut(entry);
  state.savedChats = await chatsAll();
  renderSavedList();
}

function savedDateLabel(ts) {
  try {
    return new Date(ts).toLocaleDateString('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' });
  } catch (e) { return ''; }
}

function renderSavedList() {
  if (!el.savedSection || !el.savedList) return;
  const chats = state.savedChats || [];
  el.savedSection.classList.toggle('hidden', chats.length === 0);
  el.savedList.innerHTML = '';
  chats.forEach(entry => {
    const item = document.createElement('div');
    item.className = 'saved-item';
    const initial = entry.isGroup ? '👥' : ((entry.name || 'م').replace(/^~\s*/, '').charAt(0) || 'م');
    const mediaNote = (entry.media && entry.media.length) || (entry.mediaMeta && entry.mediaMeta.length) ? ' • 📎 وسائط' : (entry.mediaDropped ? ' • بدون وسائط محفوظة' : '');
    item.innerHTML =
      '<div class="saved-avatar" style="background:' + AVATAR_COLORS[hashCode(entry.name || '') % AVATAR_COLORS.length] + '">' + escapeHtml(initial) + '</div>' +
      '<div class="saved-texts"><p class="saved-name">' + escapeHtml(entry.name || 'محادثة واتساب') + '</p>' +
      '<p class="saved-sub">' + (entry.msgCount || 0).toLocaleString('ar-EG') + ' رسالة • ' + escapeHtml(savedDateLabel(entry.savedAt)) + mediaNote + '</p></div>' +
      '<button class="saved-delete" title="حذف المحادثة المحفوظة" aria-label="حذف المحادثة المحفوظة">🗑️</button>';
    item.addEventListener('click', () => openSavedChat(entry));
    const delBtn = item.querySelector('.saved-delete');
    delBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!delBtn.classList.contains('confirm')) {
        delBtn.classList.add('confirm');
        delBtn.textContent = 'متأكد؟';
        setTimeout(() => { delBtn.classList.remove('confirm'); delBtn.textContent = '🗑️'; }, 4500);
        return;
      }
      const wasOpen = state.currentChatId === entry.id;
      await chatDelete(entry.id);
      if (wasOpen) state.currentChatId = null;
      state.savedChats = await chatsAll();
      renderSavedList();
      showToast(wasOpen ? 'تم حذف النسخة المحفوظة — المحادثة المفتوحة هتفضل معروضة لحد ما تقفلها 🗑️' : 'تم حذف المحادثة المحفوظة 🗑️', 3200);
    });
    el.savedList.appendChild(item);
  });
}

async function migrateLegacyChat() {
  const legacy = await legacyGet();
  if (!legacy) return;
  try {
    if (legacy.kind === 'text' && legacy.text) {
      const parsed = WAParser.parseWhatsAppText(legacy.text);
      const msgCount = parsed.messages.filter(m => m.type === 'msg').length;
      if (msgCount > 0) {
        await chatPut({
          name: legacy.displayName || legacy.fileName || 'محادثة واتساب',
          fileName: legacy.fileName || '', text: legacy.text, media: [], mediaDropped: false,
          msgCount, isGroup: parsed.senders.length > 2,
          meSender: legacy.meSender || '', otherSender: legacy.otherSender || '',
          displayName: legacy.displayName || '', statusText: legacy.statusText || '',
          savedAt: legacy.savedAt || Date.now(), lastOpenedAt: legacy.savedAt || Date.now()
        });
      }
    } else if (legacy.kind === 'file' && legacy.fileBlob) {
      const file = legacy.fileBlob instanceof File ? legacy.fileBlob
        : new File([legacy.fileBlob], legacy.fileName || 'chat.txt', { type: legacy.fileBlob.type || '' });
      setFileProgress(true, 'بنجهز محادثتك المحفوظة...', 20);
      const { text, media } = await extractFileContent(file);
      setFileProgress(false);
      const parsed = WAParser.parseWhatsAppText(text);
      const msgCount = parsed.messages.filter(m => m.type === 'msg').length;
      if (msgCount > 0) {
        const mediaToStore = media || [];
        const legacyEntryId = await chatPut({
          name: legacy.displayName || legacy.fileName || 'محادثة واتساب',
          fileName: legacy.fileName || '', text,
          mediaMeta: mediaToStore.map(m => ({ name: m.name, lastModified: m.lastModified || null, path: m.path || m.name, size: m.size || 0 })),
          mediaCount: mediaToStore.length, mediaStoredCount: mediaToStore.length,
          mediaDropped: false,
          msgCount, isGroup: parsed.senders.length > 2,
          meSender: legacy.meSender || '', otherSender: legacy.otherSender || '',
          displayName: legacy.displayName || '', statusText: legacy.statusText || '',
          savedAt: legacy.savedAt || Date.now(), lastOpenedAt: legacy.savedAt || Date.now()
        });
        if (legacyEntryId != null) {
          for (const m of mediaToStore) {
            let blob = m.blob || null;
            if (!blob && m.zipEntry) { try { blob = await m.zipEntry.zip.files[m.zipEntry.entry].async('blob'); } catch (e) {} }
            if (blob) await idbTx(MEDIA_STORE, 'readwrite', s => s.put({ chatId: legacyEntryId, name: m.name, blob, lastModified: m.lastModified || null, path: m.path || m.name }));
          }
        }
      }
    }
    await idbTx(IDB_STORE, 'readwrite', s => s.delete(IDB_KEY));
  } catch (e) {
    setFileProgress(false);
    console.warn('Legacy chat migration failed:', e);
  }
}

/* ================= File extraction ================= */
async function extractTextFromDocx(file) {
  await loadScriptOnce('https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js');
  if (typeof window.mammoth === 'undefined') throw new Error('مكتبة قراءة ملفات Word لم يتم تحميلها — تأكد من الإنترنت وحاول تاني');
  setFileProgress(true, 'جاري قراءة ملف Word...', 30);
  const arrayBuffer = await file.arrayBuffer();
  setFileProgress(true, 'جاري استخراج النص...', 70);
  const result = await window.mammoth.extractRawText({ arrayBuffer });
  setFileProgress(true, 'اكتمل استخراج النص ✅', 100);
  return result.value || '';
}

async function extractTextFromPdf(file) {
  await loadScriptOnce('https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js');
  if (typeof window.pdfjsLib === 'undefined') throw new Error('مكتبة قراءة ملفات PDF لم يتم تحميلها — تأكد من الإنترنت وحاول تاني');
  window.pdfjsLib.GlobalWorkerOptions.workerSrc =
    'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
  setFileProgress(true, 'جاري فتح ملف PDF...', 5);
  const arrayBuffer = await file.arrayBuffer();
  const pdf = await window.pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const allLines = [];
  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
    setFileProgress(true, 'جاري قراءة صفحة ' + pageNum + ' من ' + pdf.numPages + '...', (pageNum / pdf.numPages) * 100);
    const page = await pdf.getPage(pageNum);
    const textContent = await page.getTextContent();
    const buckets = [];
    const yTolerance = 3.5;
    for (const item of textContent.items) {
      if (!item.str) continue;
      const y = item.transform ? item.transform[5] : 0;
      const x = item.transform ? item.transform[4] : 0;
      let bucket = buckets.find(b => Math.abs(b.y - y) <= yTolerance);
      if (!bucket) { bucket = { y, items: [] }; buckets.push(bucket); }
      bucket.items.push({ x, str: item.str });
    }
    buckets.sort((a, b) => b.y - a.y); // top to bottom
    for (const bucket of buckets) {
      const joined = bucket.items.map(it => it.str).join(' ');
      // Arabic lines: fragments are stored right-to-left; reverse item order
      const isArabic = /[\u0600-\u06FF]/.test(joined);
      const ordered = isArabic ? bucket.items.slice().sort((a, b) => b.x - a.x) : bucket.items.slice().sort((a, b) => a.x - b.x);
      const lineText = ordered.map(it => it.str).join(' ').replace(/\s{2,}/g, ' ').trim();
      if (lineText) allLines.push(lineText);
    }
  }
  return allLines.join('\n');
}

async function extractFromZip(file) {
  await loadScriptOnce('https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js');
  if (typeof window.JSZip === 'undefined') throw new Error('مكتبة قراءة ملفات ZIP لم يتم تحميلها — تأكد من الإنترنت وحاول تاني');
  setFileProgress(true, 'جاري فتح ملف ZIP...', 15);
  const zip = await window.JSZip.loadAsync(file);
  const names = Object.keys(zip.files).filter(n => !zip.files[n].dir);
  const txtNames = names.filter(n => /\.txt$/i.test(n));
  if (txtNames.length === 0) throw new Error('ملف الـ ZIP مش لاقيين فيه ملف محادثة TXT — اتأكد إنه تصدير واتساب');
  // Prefer _chat.txt, else the largest txt
  let chatName = txtNames.find(n => /(^|\/)_chat\.txt$/i.test(n)) || txtNames[0];
  if (txtNames.length > 1 && !/_chat\.txt$/i.test(chatName)) {
    let best = chatName, bestSize = -1;
    for (const n of txtNames) {
      const size = (zip.files[n]._data && zip.files[n]._data.uncompressedSize) || 0;
      if (size > bestSize) { bestSize = size; best = n; }
    }
    chatName = best;
  }
  setFileProgress(true, 'جاري استخراج المحادثة والوسائط...', 45);
  const text = await zip.files[chatName].async('string');

  // Register media lazily: decompress each file only when it is shown
  clearMediaMap();
  const mediaNames = names.filter(n => /\.(jpe?g|png|gif|webp|mp4|mov|3gp|opus|ogg|mp3|m4a|aac)$/i.test(n));
  const media = [];
  for (const n of mediaNames) {
    const base = n.split('/').pop();
    const zd = zip.files[n].date;
    const zipDate = zd ? new Date(zd.getUTCFullYear(), zd.getUTCMonth(), zd.getUTCDate(),
      zd.getUTCHours(), zd.getUTCMinutes(), zd.getUTCSeconds()).getTime() : null;
    const size = (zip.files[n]._data && zip.files[n]._data.uncompressedSize) || 0;
    registerMedia(base, { zipEntry: { zip, entry: n }, lastModified: zipDate, path: n });
    media.push({ name: base, zipEntry: { zip, entry: n }, size, lastModified: zipDate, path: n });
  }
  setFileProgress(true, 'اكتمل الاستخراج ✅', 100);
  return { text, media };
}

async function extractFileContent(file) {
  const nameLower = (file.name || '').toLowerCase();
  if (nameLower.endsWith('.docx')) return { text: await extractTextFromDocx(file), media: [] };
  if (nameLower.endsWith('.pdf')) return { text: await extractTextFromPdf(file), media: [] };
  if (nameLower.endsWith('.zip')) return extractFromZip(file);
  clearMediaMap();
  setFileProgress(true, 'جاري قراءة الملف النصي...', 50);
  const text = await file.text();
  setFileProgress(true, 'اكتمل التحميل ✅', 100);
  return { text, media: [] };
}

function clearMediaMap() {
  state.mediaObjectUrls.forEach(u => { try { URL.revokeObjectURL(u); } catch (e) {} });
  state.mediaObjectUrls = [];
  state.mediaMap = new Map();
  state.mediaUrlCache = new Map();
  state.mediaZip = new Map();
  state.mediaLazy = new Map();
  state.mediaMeta = new Map();
}
function registerMedia(name, info) {
  if (!name) return;
  state.mediaMap.set(name, info.blob || null);
  if (info.zipEntry) state.mediaZip.set(name, info.zipEntry);
  if (info.lazyChatId != null) state.mediaLazy.set(name, info.lazyChatId);
  if (info.lastModified || info.path) {
    state.mediaMeta.set(name, { lastModified: info.lastModified || null, path: info.path || name });
  }
}
function getMediaUrl(name) {
  if (!name) return null;
  if (state.mediaUrlCache.has(name)) return state.mediaUrlCache.get(name);
  const blob = state.mediaMap.get(name);
  if (blob) {
    const url = URL.createObjectURL(blob);
    state.mediaUrlCache.set(name, url);
    state.mediaObjectUrls.push(url);
    return url;
  }
  if (state.mediaZip.has(name) || state.mediaLazy.has(name)) loadMediaBlob(name);
  return null;
}
const mediaLoading = new Set();
async function loadMediaBlob(name) {
  if (mediaLoading.has(name) || state.mediaMap.get(name)) return;
  mediaLoading.add(name);
  try {
    let blob = null;
    const ze = state.mediaZip.get(name);
    if (ze) blob = await ze.zip.files[ze.entry].async('blob');
    else if (state.mediaLazy.has(name)) {
      const row = await mediaGet(state.mediaLazy.get(name), name);
      blob = row && row.blob;
    }
    if (!blob) return;
    state.mediaMap.set(name, blob);
    const url = getMediaUrl(name);
    document.querySelectorAll('[data-media-name]').forEach(node => {
      if (node.getAttribute('data-media-name') === name && !node.getAttribute('src')) {
        node.setAttribute('src', url);
      }
    });
    scheduleMediaRelayout();
  } catch (e) { /* keep placeholder */ }
  finally { mediaLoading.delete(name); }
}

const MEDIA_EXT_RE = /\.(jpe?g|png|gif|webp|mp4|mov|3gp|opus|ogg|mp3|m4a|aac)$/i;

/* Folder / multi-file import: chat TXT + loose media files (images, GIFs,
   videos, voice notes). Media is matched to its place in the chat by file
   name; «media omitted» placeholders get an approximate date match. */
async function handleSelectedFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  if (files.length === 1) return handleSelectedFile(files[0]);
  try {
    const txts = files.filter(f => /\.txt$/i.test(f.name));
    const zips = files.filter(f => /\.zip$/i.test(f.name));
    const mediaFiles = files.filter(f => MEDIA_EXT_RE.test(f.name));
    if (!txts.length && zips.length === 1 && !mediaFiles.length) return handleSelectedFile(zips[0]);
    if (!txts.length && !zips.length) {
      showToast('مش لاقيين ملف تكست المحادثة — اختار ملف الـ TXT مع الصور والوسائط ⚠️', 4200);
      return;
    }
    setFileProgress(true, 'جاري تجهيز المحادثة والوسائط...', 15);
    let text = '', chatFileName = '';
    const mediaByName = new Map();
    if (zips.length && !txts.length) {
      const fromZip = await extractFromZip(zips[0]);
      text = fromZip.text; chatFileName = zips[0].name;
      fromZip.media.forEach(m => mediaByName.set(m.name, { blob: m.blob || null, zipEntry: m.zipEntry,
        size: m.size || 0, lastModified: m.lastModified || null, path: m.path || m.name }));
    } else {
      const chatFile = txts.find(f => /^_chat\.txt$/i.test(f.name))
        || txts.filter(f => /chat|محادثة/i.test(f.name)).sort((a, b) => b.size - a.size)[0]
        || txts.slice().sort((a, b) => b.size - a.size)[0];
      text = await chatFile.text();
      chatFileName = chatFile.name;
      const rel = chatFile.webkitRelativePath || '';
      const folderName = rel.includes('/') ? rel.split('/')[0] : '';
      if (folderName && /chat with|محادثة مع/i.test(folderName)) chatFileName = folderName + '.txt';
      clearMediaMap();
    }
    // Loose media files (dedupe by basename, keep the largest copy)
    let done = 0;
    for (const f of mediaFiles) {
      const base = f.name.split('/').pop();
      const prev = mediaByName.get(base);
      if (!prev || f.size > (prev.size || 0)) {
        mediaByName.set(base, { blob: f, size: f.size, lastModified: f.lastModified || null, path: f.webkitRelativePath || f.name });
      }
      done++;
      if (done % 40 === 0) {
        setFileProgress(true, 'جاري تجهيز الوسائط (' + done + '/' + mediaFiles.length + ')...', 20 + (done / mediaFiles.length) * 65);
        await new Promise(r => setTimeout(r, 0));
      }
    }
    const media = [];
    for (const [name, info] of mediaByName) {
      registerMedia(name, { blob: info.blob, zipEntry: info.zipEntry,
        lastModified: info.lastModified, path: info.path });
      media.push({ name, blob: info.blob, zipEntry: info.zipEntry,
        size: info.size, lastModified: info.lastModified, path: info.path });
    }
    setFileProgress(true, 'اكتمل التجهيز ✅', 100);
    setTimeout(() => setFileProgress(false), 350);
    const ok = loadChatData(text, { fileName: chatFileName });
    if (!ok) return;
    await saveChatEntry({ text, media, fileName: chatFileName });
    reportMediaMatch(media.length);
  } catch (err) {
    console.error('Multi-file import error:', err);
    setFileProgress(false);
    showToast(err.message || 'حدث خطأ أثناء قراءة الملفات ❌', 3800);
  }
}

function reportMediaMatch(providedCount) {
  let referenced = 0, matched = 0;
  for (const m of (state.baseMessages.length ? state.baseMessages : state.messages)) {
    if (m.type !== 'msg') continue;
    const media = WAParser.detectMediaPlaceholder(m.text);
    if (media && media.fileName) {
      referenced++;
      if (state.mediaMap.has(media.fileName)) matched++;
    }
  }
  const approx = state.approxMediaCount || 0;
  const parts = [];
  if (matched) parts.push('اتربطت ' + matched.toLocaleString('ar-EG') + ' وسائط في أماكنها');
  if (approx) parts.push(approx.toLocaleString('ar-EG') + ' بمطابقة تقريبية بالتاريخ');
  if (state.timedMediaCount) parts.push(state.timedMediaCount.toLocaleString('ar-EG') + ' اتحطت في توقيتها');
  if (referenced > matched) parts.push('ناقص ' + (referenced - matched).toLocaleString('ar-EG') + ' ملف وسائط مش موجود في الاختيار');
  if (!parts.length && providedCount) parts.push('الوسائط المختارة مش مذكورة في نص المحادثة');
  if (parts.length) setTimeout(() => showToast('📎 ' + parts.join(' • '), 4600), 600);
}

/* «Media omitted» placeholders carry no file name. When loose media files
   are present, match them approximately: same calendar day (from the
   IMG-YYYYMMDD-WA#### name), same kind, in sequence order. Deterministic,
   so reopening a saved chat reproduces the same assignment. */
function matchOmittedMedia(messages) {
  state.approxMediaCount = 0;
  if (!state.mediaMap.size) return;
  const referenced = new Set();
  const placeholders = [];
  let sawDMY = false, sawMDY = false;
  for (const m of messages) {
    if (m.type !== 'msg') continue;
    const parts = String(m.date || '').match(/(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/);
    if (parts) {
      if (Number(parts[1]) > 12) sawDMY = true;
      if (Number(parts[2]) > 12) sawMDY = true;
    }
    const media = WAParser.detectMediaPlaceholder(m.text);
    if (!media) continue;
    if (media.fileName) referenced.add(media.fileName);
    else if (['media', 'image', 'video', 'audio', 'sticker'].includes(media.kind)) {
      placeholders.push({ msg: m, kind: media.kind });
    }
  }
  if (!placeholders.length) return;
  const kindOfPrefix = { IMG: 'image', VID: 'video', PTT: 'audio', AUD: 'audio', STK: 'sticker' };
  const candidates = [];
  for (const name of state.mediaMap.keys()) {
    if (referenced.has(name)) continue;
    const mm = name.match(/^(IMG|VID|PTT|AUD|STK)-(\d{4})(\d{2})(\d{2})-WA(\d+)\./i);
    if (!mm) continue;
    candidates.push({
      name, kind: kindOfPrefix[mm[1].toUpperCase()],
      dateKey: mm[2] + mm[3] + mm[4], seq: Number(mm[5]), used: false
    });
  }
  if (!candidates.length) return;
  candidates.sort((a, b) => a.dateKey.localeCompare(b.dateKey) || a.seq - b.seq);
  const dateKeysFor = (dateStr) => {
    const p = String(dateStr || '').match(/(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/);
    if (!p) return [];
    let y = p[3]; if (y.length === 2) y = '20' + y;
    const dmy = y + p[2].padStart(2, '0') + p[1].padStart(2, '0');
    const mdy = y + p[1].padStart(2, '0') + p[2].padStart(2, '0');
    if (sawMDY && !sawDMY) return [mdy, dmy];
    return [dmy, mdy];
  };
  for (const ph of placeholders) {
    const keys = dateKeysFor(ph.msg.date);
    let pick = null;
    for (const key of keys) {
      pick = candidates.find(c => !c.used && c.dateKey === key && (ph.kind === 'media' || c.kind === ph.kind));
      if (pick) break;
    }
    if (pick) {
      pick.used = true;
      ph.msg.approxMediaName = pick.name;
      ph.msg.approxMediaKind = pick.kind;
      state.approxMediaCount++;
    }
  }
}

/* Insert unreferenced media at its own timestamp. The file name only
   carries a date; the precise time comes from the file's lastModified
   (original send/receive time when copied untouched). If that looks
   unreliable vs the name date, fall back to end of the name day. */
function parseMsgEpoch(m, mdy) {
  const d = String(m.date || '').match(/(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/);
  const t = String(m.time || '').match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(ص|م|AM|PM)?/i);
  if (!d || !t) return null;
  let y = Number(d[3]); if (y < 100) y += 2000;
  const day = mdy ? Number(d[2]) : Number(d[1]);
  const mon = mdy ? Number(d[1]) : Number(d[2]);
  let h = Number(t[1]);
  const mer = (t[4] || '').toUpperCase();
  if ((mer === 'م' || mer === 'PM') && h < 12) h += 12;
  if ((mer === 'ص' || mer === 'AM') && h === 12) h = 0;
  return new Date(y, mon - 1, day, h, Number(t[2]), Number(t[3] || 0)).getTime();
}
function fmtChatDateTime(ts) {
  const dt = new Date(ts);
  const pad = n => String(n).padStart(2, '0');
  let h = dt.getHours();
  const mer = h >= 12 ? 'م' : 'ص';
  h = h % 12; if (h === 0) h = 12;
  return {
    date: pad(dt.getDate()) + '/' + pad(dt.getMonth() + 1) + '/' + dt.getFullYear(),
    time: h + ':' + pad(dt.getMinutes()) + ' ' + mer
  };
}
function insertTimedMedia(baseMessages) {
  state.timedMediaCount = 0;
  if (!state.insertTimedMedia || !state.mediaMap.size) return baseMessages.slice();
  const used = new Set();
  let sawDMY = false, sawMDY = false;
  for (const m of baseMessages) {
    if (m.type !== 'msg') continue;
    const p = String(m.date || '').match(/(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/);
    if (p) { if (Number(p[1]) > 12) sawDMY = true; if (Number(p[2]) > 12) sawMDY = true; }
    const media = WAParser.detectMediaPlaceholder(m.text);
    if (media && media.fileName) used.add(media.fileName);
    if (m.approxMediaName) used.add(m.approxMediaName);
  }
  const mdy = sawMDY && !sawDMY;
  const now = Date.now();
  const synthetic = [];
  for (const name of state.mediaMap.keys()) {
    if (used.has(name) || !MEDIA_EXT_RE.test(name)) continue;
    const meta = state.mediaMeta.get(name);
    if (!meta || (!meta.lastModified && !meta.path)) continue;
    const nm = name.match(/^(?:IMG|VID|PTT|AUD|STK)-(\d{4})(\d{2})(\d{2})-WA(\d+)\./i);
    const nameDay = nm ? new Date(Number(nm[1]), Number(nm[2]) - 1, Number(nm[3]), 12).getTime() : null;
    const mtime = meta.lastModified || null;
    const plausible = mtime && mtime > 1230768000000 && mtime < now + 86400000;
    const closeToName = !nameDay || Math.abs(mtime - nameDay) <= 2.5 * 86400000;
    let ts = null, source = null;
    if (plausible && closeToName) { ts = mtime; source = 'file'; }
    else if (nameDay) { ts = nameDay + 11.9833 * 3600000 + (Number(nm[4]) % 50) * 1000; source = 'date'; }
    else if (plausible) { ts = mtime; source = 'file'; }
    if (!ts) continue;
    const isSent = /(^|\/)Sent(\/|$)/i.test(meta.path || '');
    const sender = isSent ? state.meSender
      : (!state.isGroup && state.otherSender !== state.meSender ? state.otherSender : 'وسائط');
    const fmt = fmtChatDateTime(ts);
    synthetic.push({
      type: 'msg', date: fmt.date, time: fmt.time, sender,
      text: name + ' (file attached)',
      syntheticMedia: true, syntheticSource: source, epoch: ts
    });
  }
  if (!synthetic.length) return baseMessages.slice();
  synthetic.sort((a, b) => a.epoch - b.epoch);
  state.timedMediaCount = synthetic.length;
  const merged = [];
  let si = 0, lastEpoch = -Infinity;
  for (const m of baseMessages) {
    const ep = m.type === 'msg' ? parseMsgEpoch(m, mdy) : null;
    if (ep != null) lastEpoch = ep;
    while (si < synthetic.length && synthetic[si].epoch < (ep != null ? ep : lastEpoch)) {
      merged.push(synthetic[si++]);
    }
    merged.push(m);
  }
  while (si < synthetic.length) merged.push(synthetic[si++]);
  return merged;
}

async function handleSelectedFile(file, opts = {}) {
  if (!file) return;
  const nameLower = (file.name || '').toLowerCase();
  try {
    if (nameLower.endsWith('.doc')) {
      showToast('ملفات Word القديمة (.doc) مش مدعومة — افتح الملف واحفظه بصيغة .docx وبعدين ارفعه ⚠️', 4200);
      return;
    }
    const supported = nameLower.endsWith('.docx') || nameLower.endsWith('.pdf') || nameLower.endsWith('.zip') ||
      nameLower.endsWith('.txt') || file.type === 'text/plain';
    if (!supported) {
      showToast('صيغة الملف غير مدعومة. اختر TXT أو ZIP أو Word (.docx) أو PDF ⚠️', 3400);
      return;
    }
    const { text: extractedText, media } = await extractFileContent(file);
    setTimeout(() => setFileProgress(false), 350);
    const ok = loadChatData(extractedText, { fileName: file.name, restored: opts.restored });
    if (ok && media && media.length) reportMediaMatch(media.length);
    if (ok && !opts.restored) await saveChatEntry({ text: extractedText, media, fileName: file.name });
    if (ok && opts.savedChoices) applySavedChoices(opts.savedChoices);
  } catch (err) {
    console.error('File extraction error:', err);
    setFileProgress(false);
    showToast(err.message || 'حدث خطأ أثناء قراءة الملف ❌', 3800);
  }
}

/* ================= Chat loading ================= */
function loadChatData(rawText, opts = {}) {
  const parsed = WAParser.parseWhatsAppText(rawText);
  const realMsgs = parsed.messages.filter(m => m.type === 'msg');
  if (parsed.messages.length === 0 || realMsgs.length === 0) {
    showToast('مش لاقيين رسائل في الملف ده — اتأكد إنه ملف تصدير محادثة واتساب (أو حوار بصيغة «الاسم: الرسالة») ⚠️', 4600);
    return false;
  }

  stopAutoScroll();
  matchOmittedMedia(parsed.messages);
  state.currentChatId = opts.chatId != null ? opts.chatId : null;
  state.baseMessages = parsed.messages;
  state.messages = parsed.messages;
  state.senders = parsed.senders;
  state.senderCounts = parsed.senderCounts;
  state.fileName = opts.fileName || '';
  state.isGroup = parsed.senders.length > 2;

  // Decide "me" vs "other": filename hint first ("WhatsApp Chat with X")
  const hintedOther = WAParser.guessOtherFromFileName(state.fileName);
  if (hintedOther && parsed.senders.includes(hintedOther)) {
    state.otherSender = hintedOther;
    state.meSender = parsed.senders.find(s => s !== hintedOther) || '';
  } else if (parsed.senders.length === 2) {
    state.otherSender = parsed.senders[0];
    state.meSender = parsed.senders[1];
  } else {
    state.meSender = parsed.senders[0] || '';
    state.otherSender = parsed.senders[1] || parsed.senders[0] || '';
  }

  if (state.isGroup) {
    state.customDisplayName = cleanGroupName(state.fileName) || 'مجموعة واتساب';
    state.statusText = parsed.senders.join('، ');
  } else {
    state.customDisplayName = state.otherSender || 'محادثة واتساب';
    state.statusText = 'متصل الآن';
  }
  el.inputDisplayName.value = state.customDisplayName;
  el.inputStatusText.value = state.statusText;

  state.messages = insertTimedMedia(state.baseMessages);
  populateSenderSelects();
  updateHeaderUI();
  updateStatsUI();
  el.btnCloseImport.classList.add('visible');
  el.importModal.classList.remove('open');
  el.searchInput.value = '';
  el.searchCount.textContent = '0/0';

  renderMessages('');
  el.chatContainer.scrollTop = 0;
  renderWindow();
  updateProgressUI();
  if (opts.restored) showToast('استعدنا آخر محادثة كنت بتقراها 📖');
  else showToast('تم تحميل ' + realMsgs.length.toLocaleString('ar-EG') + ' رسالة ✅' + (state.isGroup ? ' — دي محادثة مجموعة 👥' : ''));
  if (!hintedOther && parsed.senders.length === 2 && !opts.restored) {
    setTimeout(() => showToast('لو اتجاه الرسائل معكوس، بدّل الطرفين من الإعدادات ⇄', 3600), 2600);
  }
  return true;
}

function cleanGroupName(fileName) {
  if (!fileName) return '';
  let n = fileName.replace(/\.(txt|zip|docx|pdf)$/i, '')
    .replace(/^WhatsApp Chat with /i, '').replace(/^محادثة واتساب مع /, '')
    .replace(/^_chat$/i, '').trim();
  return n === '_chat' ? '' : n;
}

function applySavedChoices(saved) {
  if (!saved) return;
  if (saved.meSender && state.senders.includes(saved.meSender)) state.meSender = saved.meSender;
  if (saved.otherSender && state.senders.includes(saved.otherSender)) state.otherSender = saved.otherSender;
  if (saved.displayName) { state.customDisplayName = saved.displayName; el.inputDisplayName.value = saved.displayName; }
  if (saved.statusText) { state.statusText = saved.statusText; el.inputStatusText.value = saved.statusText; }
  populateSenderSelects();
  updateHeaderUI();
  renderMessages(el.searchInput.value || '');
}

function populateSenderSelects() {
  const build = (select, selected) => {
    select.innerHTML = '';
    state.senders.forEach(s => {
      const opt = document.createElement('option');
      opt.value = s;
      opt.textContent = s + ' (' + (state.senderCounts.get(s) || 0) + ')';
      if (s === selected) opt.selected = true;
      select.appendChild(opt);
    });
  };
  build(el.selectMe, state.meSender);
  build(el.selectOther, state.otherSender);
}

function updateHeaderUI() {
  const name = state.customDisplayName || state.otherSender || 'محادثة واتساب';
  el.headerName.textContent = name;
  el.headerStatus.textContent = state.statusText || 'متصل الآن';
  if (state.avatarDataUrl) {
    el.headerAvatarImg.src = state.avatarDataUrl;
    el.headerAvatarImg.classList.remove('hidden');
    el.headerAvatarText.classList.add('hidden');
  } else {
    el.headerAvatarImg.classList.add('hidden');
    el.headerAvatarText.classList.remove('hidden');
    const clean = name.replace(/^~\s*/, '');
    el.headerAvatarText.textContent = state.isGroup ? '👥' : (clean.charAt(0) || 'م');
    el.headerAvatar.style.backgroundColor = AVATAR_COLORS[hashCode(name) % AVATAR_COLORS.length];
  }
}

function updateStatsUI() {
  if (state.messages.length === 0) {
    el.statsBox.innerHTML = '<span class="stats-empty">استورد محادثة الأول عشان تظهر الإحصائيات.</span>';
    return;
  }
  const msgs = state.messages.filter(m => m.type === 'msg');
  let mediaCount = 0, deletedCount = 0;
  msgs.forEach(m => {
    const media = WAParser.detectMediaPlaceholder(m.text);
    if (media) { if (media.kind === 'deleted') deletedCount++; else mediaCount++; }
  });
  const dates = msgs.map(m => m.date).filter(Boolean);
  const perSender = state.senders.map(s =>
    escapeHtml(s) + ': <b>' + (state.senderCounts.get(s) || 0).toLocaleString('ar-EG') + '</b>').join('<br />');
  el.statsBox.innerHTML =
    'إجمالي الرسائل: <b>' + msgs.length.toLocaleString('ar-EG') + '</b>' +
    (mediaCount ? ' — وسائط: <b>' + mediaCount.toLocaleString('ar-EG') + '</b>' : '') +
    (deletedCount ? ' — محذوفة: <b>' + deletedCount.toLocaleString('ar-EG') + '</b>' : '') + '<br />' +
    (dates.length ? 'من <b>' + escapeHtml(dates[0]) + '</b> إلى <b>' + escapeHtml(dates[dates.length - 1]) + '</b><br />' : '') +
    perSender;
}

/* ================= Rendering ================= */
const URL_RE = /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+)/g;

function buildBodyHtml(text, queryLower, activeHit) {
  // Segment-based: escape each segment, wrap URLs, wrap search hits.
  const segments = String(text).split(URL_RE);
  let html = '';
  let hit = false;
  segments.forEach(seg => {
    if (!seg) return;
    const isUrl = /^(https?:\/\/|www\.)/.test(seg);
    if (isUrl) {
      const href = seg.startsWith('www.') ? 'https://' + seg : seg;
      html += '<a href="' + escapeHtml(href) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(seg) + '</a>';
      return;
    }
    let safe = escapeHtml(seg);
    if (queryLower) {
      const idx = seg.toLowerCase().indexOf(queryLower);
      if (idx >= 0) {
        hit = true;
        // Highlight on the raw segment, escaping each piece separately
        let out = '', pos = 0;
        const lower = seg.toLowerCase();
        while (true) {
          const i = lower.indexOf(queryLower, pos);
          if (i < 0) { out += escapeHtml(seg.slice(pos)); break; }
          out += escapeHtml(seg.slice(pos, i)) + '<mark class="search-hit' + (activeHit ? ' active-hit' : '') + '">' + escapeHtml(seg.slice(i, i + queryLower.length)) + '</mark>';
          pos = i + queryLower.length;
        }
        safe = out;
      }
    }
    html += safe;
  });
  return { html, hit };
}

function shouldShowNames() {
  if (state.showNamesMode === 'on') return true;
  if (state.showNamesMode === 'off') return false;
  return state.senders.length > 2;
}

/* Media (images/video) decode after their row was measured; without a
   relayout the grown bubble overlaps the rows below it. Debounced
   re-measure anchored at the first visible item. */
let mediaRelayoutTimer = null;
function scheduleMediaRelayout() {
  clearTimeout(mediaRelayoutTimer);
  mediaRelayoutTimer = setTimeout(() => {
    if (!state.items || !state.items.length) return;
    const anchor = firstVisibleItemIndex();
    resetHeights();
    el.chatContainer.scrollTop = listTop() + state.prefix[Math.min(anchor, state.items.length - 1)];
    renderWindow();
  }, 120);
}

function buildMsgBody(m, highlight) {
  // highlight: null | { queryLower, active }
  const bodyDiv = document.createElement('div');
  bodyDiv.className = 'msg-body';
  const media = WAParser.detectMediaPlaceholder(m.text);
  const q = highlight ? highlight.queryLower : '';
  const active = !!(highlight && highlight.active);

  if (media && media.kind === 'deleted') {
    bodyDiv.innerHTML = '<span class="deleted-text">🚫 تم حذف هذه الرسالة</span>';
  } else if (media) {
    const approxName = !media.fileName && m.approxMediaName ? m.approxMediaName : null;
    const effKind = approxName ? m.approxMediaKind : media.kind;
    const effName = media.fileName || approxName;
    const hasMedia = !!(effName && state.mediaMap.has(effName));
    const url = hasMedia ? getMediaUrl(effName) : null;
    const srcAttr = url ? ' src="' + url + '"' : ' data-media-name="' + escapeHtml(effName || '') + '"';
    if (hasMedia && effKind === 'image') {
      bodyDiv.innerHTML = '<img class="media-img"' + srcAttr + ' alt="' + escapeHtml(effName) + '" loading="lazy" />';
    } else if (hasMedia && effKind === 'sticker') {
      bodyDiv.innerHTML = '<img class="media-img"' + srcAttr + ' alt="ملصق" loading="lazy" style="max-width:160px" />';
    } else if (hasMedia && effKind === 'video') {
      bodyDiv.innerHTML = '<video class="media-video"' + srcAttr + ' controls preload="metadata"></video>';
    } else if (hasMedia && effKind === 'audio') {
      bodyDiv.innerHTML = '<audio class="media-audio"' + srcAttr + ' controls preload="metadata"></audio>';
    } else {
      bodyDiv.innerHTML = '<span class="media-chip"><span>' + media.icon + '</span><span>' + escapeHtml(media.label) + '</span></span>';
    }
    if (hasMedia && approxName) {
      const note = document.createElement('div');
      note.className = 'approx-media-note';
      note.textContent = '📎 مطابقة تقريبية بالتاريخ: ' + approxName;
      bodyDiv.appendChild(note);
    }
    if (m.syntheticMedia) {
      const note = document.createElement('div');
      note.className = 'approx-media-note';
      note.textContent = m.syntheticSource === 'file' ? '🕐 أُضيفت بتوقيت الملف' : '🕐 أُضيفت بتاريخ اسم الملف';
      bodyDiv.appendChild(note);
    }
    if (hasMedia) {
      bodyDiv.querySelectorAll('img, video').forEach(node => {
        if (node.tagName === 'IMG' && node.complete && node.naturalHeight) return;
        node.addEventListener('load', scheduleMediaRelayout, { once: true });
        node.addEventListener('loadedmetadata', scheduleMediaRelayout, { once: true });
      });
    }
    if (media.caption) {
      const cap = document.createElement('div');
      cap.className = 'media-caption';
      cap.innerHTML = buildBodyHtml(media.caption, q, active).html;
      bodyDiv.appendChild(cap);
    }
  } else {
    const emojiCount = WAParser.getEmojiOnlyCount(m.text);
    if (emojiCount > 0 && !q) {
      bodyDiv.classList.add('emoji-only-' + emojiCount);
      bodyDiv.textContent = m.text.trim();
    } else {
      bodyDiv.innerHTML = buildBodyHtml(m.text.trim(), q, active).html;
    }
  }
  return bodyDiv;
}

function searchableText(m) {
  const media = WAParser.detectMediaPlaceholder(m.text);
  if (!media) return m.text.toLowerCase();
  if (media.kind === 'deleted') return '';
  return (media.caption || '').toLowerCase();
}

function buildMessageRow(item) {
  const m = item.msg;
  const isMe = m.sender === state.meSender && state.meSender !== '';
  const row = document.createElement('div');
  row.className = 'msg-row ' + (isMe ? 'me' : 'other') + (item.first ? ' first' : '');
  row.dataset.date = m.date || '';
  row.dataset.sender = m.sender;

  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble ' + (isMe ? 'msg-out' : 'msg-in') + (item.first ? ' has-tail' : '');

  if (!isMe && item.first && shouldShowNames() && m.sender) {
    const nameDiv = document.createElement('div');
    nameDiv.className = 'sender-name';
    nameDiv.style.color = senderColor(m.sender);
    nameDiv.textContent = m.sender;
    bubble.appendChild(nameDiv);
  }
  bubble.appendChild(buildMsgBody(m, highlightFor(item)));

  const metaDiv = document.createElement('div');
  metaDiv.className = 'msg-meta';
  metaDiv.innerHTML = '<span class="msg-time">' + escapeHtml(m.time) + '</span>' +
    (isMe ? '<svg class="msg-ticks" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6L7 17l-5-5"/><path d="M22 10l-7.5 7.5L13 16"/></svg>' : '');
  bubble.appendChild(metaDiv);
  row.appendChild(bubble);
  return row;
}

/* ================= Virtual list =================
   Only the visible window of rows exists in the DOM, so chats with tens of
   thousands of messages open instantly and search never re-renders the chat. */
const V_OVERSCAN = 700;

function buildItems() {
  state.items = [];
  state.itemIndexByMsg = new Array(state.messages.length).fill(-1);
  state.searchText = new Array(state.messages.length).fill('');
  state.emojiItems = [];
  let lastDate = null, lastSender = '';
  state.messages.forEach((m, mi) => {
    if (m.date && m.date !== lastDate) {
      lastDate = m.date; lastSender = '';
      state.items.push({ kind: 'date', date: m.date });
    }
    if (m.type === 'system') {
      lastSender = '';
      state.items.push({ kind: 'system', msg: m, date: m.date || lastDate || '' });
      return;
    }
    const item = { kind: 'msg', msg: m, msgIndex: mi, first: m.sender !== lastSender, date: m.date || lastDate || '' };
    lastSender = m.sender;
    state.itemIndexByMsg[mi] = state.items.length;
    state.searchText[mi] = searchableText(m);
    if (!WAParser.detectMediaPlaceholder(m.text) && WAParser.getEmojiOnlyCount(m.text) > 0) state.emojiItems.push(state.items.length);
    state.items.push(item);
  });
}

function currentFontPx() {
  const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--msg-font-size'));
  return v > 0 ? v : 15;
}

function estimateHeight(item) {
  if (item.kind === 'date') return 40;
  const fontPx = currentFontPx();
  const lineH = fontPx * 1.55;
  const contW = el.chatContainer.clientWidth || 390;
  const bubbleW = Math.min(contW * 0.84, contW - 24) - 20;
  const cpl = Math.max(10, Math.floor(bubbleW / (fontPx * 0.5)));
  const textLines = (txt) => String(txt || '').split('\n').reduce((sum, seg) => sum + Math.max(1, Math.ceil(seg.length / cpl)), 0);
  if (item.kind === 'system') return 14 + textLines(item.msg.text) * (fontPx * 1.2);
  const m = item.msg;
  let h = 11 + 18 + 2; // bubble padding + meta + gap
  if (item.first) h += 8;
  if (m.sender !== state.meSender && item.first && shouldShowNames() && m.sender) h += 20;
  const media = WAParser.detectMediaPlaceholder(m.text);
  if (media) {
    if (media.kind === 'deleted') h += lineH;
    else if (media.kind === 'image') h += 230;
    else if (media.kind === 'sticker') h += 170;
    else if (media.kind === 'video') h += 210;
    else if (media.kind === 'audio') h += 56;
    else h += lineH + 4;
    if (media.caption) h += textLines(media.caption) * lineH;
    return h;
  }
  const emojiCount = WAParser.getEmojiOnlyCount(m.text);
  if (emojiCount > 0 && !state.queryLower) return h + [0, 58, 50, 44][emojiCount];
  return h + textLines(m.text.trim()) * lineH;
}

function resetHeights() {
  state.heights = state.items.map(estimateHeight);
  state.prefix = new Float64Array(state.items.length + 1);
  rebuildPrefix(0);
}
function rebuildPrefix(from) {
  const p = state.prefix;
  for (let i = Math.max(0, from); i < state.items.length; i++) p[i + 1] = p[i] + state.heights[i];
  el.messagesList.style.height = state.items.length ? (p[state.items.length] + 16) + 'px' : '';
}
function listTop() { return el.messagesList.offsetTop; }
function findItemAt(y) {
  // first item whose bottom edge is below y
  const p = state.prefix;
  let lo = 0, hi = state.items.length - 1, ans = state.items.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (p[mid + 1] > y) { ans = mid; hi = mid - 1; } else lo = mid + 1;
  }
  return Math.max(0, ans);
}

function highlightFor(item) {
  if (!state.queryLower || item.kind !== 'msg') return null;
  const isHit = state.hitSet && state.hitSet.has(item.msgIndex);
  if (!isHit) return null;
  const active = state.currentMatchIdx >= 0 && state.searchMatches[state.currentMatchIdx] &&
    state.searchMatches[state.currentMatchIdx].msgIndex === item.msgIndex;
  return { queryLower: state.queryLower, active };
}

function buildItemElement(item, idx) {
  const wrap = document.createElement('div');
  wrap.className = 'vrow';
  wrap.dataset.idx = idx;
  if (item.kind === 'date') {
    wrap.classList.add('vrow-date');
    wrap.innerHTML = '<div class="date-pill-wrap"><span class="date-pill">' + escapeHtml(item.date) + '</span></div>';
  } else if (item.kind === 'system') {
    wrap.classList.add('vrow-system');
    wrap.innerHTML = '<div class="system-wrap"><span class="system-pill">' + escapeHtml(item.msg.text) + '</span></div>';
  } else {
    if (item.first) wrap.classList.add('vrow-first');
    const row = buildMessageRow(item);
    wrap.appendChild(row);
    wrap.querySelectorAll('img,video').forEach(mediaEl => {
      mediaEl.addEventListener('load', scheduleMeasure, { once: true });
      mediaEl.addEventListener('loadedmetadata', scheduleMeasure, { once: true });
    });
  }
  if (state.emojiMode === 'twemoji' && window.twemoji) {
    try { window.twemoji.parse(wrap, { folder: 'svg', ext: '.svg' }); } catch (e) { /* native fallback */ }
  }
  return wrap;
}

function refreshRowBody(idx) {
  const wrap = state.pool.get(idx);
  if (!wrap) return;
  const item = state.items[idx];
  if (!item || item.kind !== 'msg') return;
  const bubble = wrap.querySelector('.msg-bubble');
  const oldBody = bubble && bubble.querySelector('.msg-body');
  if (!oldBody) return;
  const newBody = buildMsgBody(item.msg, highlightFor(item));
  bubble.replaceChild(newBody, oldBody);
  if (state.emojiMode === 'twemoji' && window.twemoji) {
    try { window.twemoji.parse(newBody, { folder: 'svg', ext: '.svg' }); } catch (e) { /* ignore */ }
  }
}

function renderWindow() {
  if (!state.items || state.items.length === 0) return;
  const lt = listTop();
  const y0 = el.chatContainer.scrollTop - lt - V_OVERSCAN;
  const y1 = el.chatContainer.scrollTop - lt + el.chatContainer.clientHeight + V_OVERSCAN;
  const start = findItemAt(y0);
  let end = start;
  while (end < state.items.length - 1 && state.prefix[end] < y1) end++;
  // remove out-of-window rows
  for (const [idx, node] of state.pool) {
    if (idx < start || idx > end) { node.remove(); state.pool.delete(idx); }
  }
  for (let i = start; i <= end; i++) {
    let node = state.pool.get(i);
    if (!node) {
      node = buildItemElement(state.items[i], i);
      state.pool.set(i, node);
      el.messagesList.appendChild(node);
    }
    node.style.transform = 'translateY(' + state.prefix[i] + 'px)';
  }
  scheduleMeasure();
}

let measureRaf = null;
function scheduleMeasure() {
  if (measureRaf) return;
  measureRaf = requestAnimationFrame(() => {
    measureRaf = null;
    measureVisible();
  });
}
function measureVisible() {
  if (!state.items || state.items.length === 0) return;
  const lt = listTop();
  const anchorIdx = findItemAt(el.chatContainer.scrollTop - lt + 4);
  const anchorOldTop = state.prefix[anchorIdx];
  let minChanged = -1;
  for (const [idx, node] of state.pool) {
    const h = node.offsetHeight;
    if (h > 0 && Math.abs(h - state.heights[idx]) > 0.5) {
      state.heights[idx] = h;
      if (minChanged < 0 || idx < minChanged) minChanged = idx;
    }
  }
  if (minChanged < 0) return;
  rebuildPrefix(minChanged);
  const delta = state.prefix[anchorIdx] - anchorOldTop;
  if (delta !== 0) el.chatContainer.scrollTop += delta;
  for (const [idx, node] of state.pool) node.style.transform = 'translateY(' + state.prefix[idx] + 'px)';
  renderWindow();
}

function firstVisibleItemIndex() {
  if (!state.items || state.items.length === 0) return 0;
  return findItemAt(el.chatContainer.scrollTop - listTop() + 4);
}

function renderMessages(query) {
  const anchorIdx = (state.items && state.items.length) ? firstVisibleItemIndex() : 0;
  const hadItems = !!(state.items && state.items.length);
  buildItems();
  state.pool.forEach(node => node.remove());
  state.pool.clear();
  el.messagesList.innerHTML = '';
  if (state.items.length === 0) {
    el.messagesList.style.height = '';
    el.messagesList.innerHTML = '<p class="empty-hint">لسه مفيش محادثة معروضة 💬</p>';
    state.searchMatches = []; state.hitSet = new Set(); state.currentMatchIdx = -1;
    return;
  }
  resetHeights();
  if (hadItems && anchorIdx > 0) {
    el.chatContainer.scrollTop = listTop() + state.prefix[Math.min(anchorIdx, state.items.length - 1)];
  }
  renderWindow();
  runSearch(query || '');
  updateStickyDate();
  if (state.emojiMode === 'twemoji' && !window.twemoji) {
    loadScriptOnce('https://cdn.jsdelivr.net/npm/twemoji@14.0.2/dist/twemoji.min.js')
      .then(() => { state.pool.forEach((node, idx) => { try { window.twemoji.parse(node, { folder: 'svg', ext: '.svg' }); } catch (e) {} }); scheduleMeasure(); })
      .catch(() => {});
  }
}

/* ================= Sticky date ================= */
function updateStickyDate() {
  if (!state.items || state.items.length === 0) { el.stickyDate.classList.remove('visible'); return; }
  const scrollY = el.chatContainer.scrollTop - listTop();
  const idx = findItemAt(scrollY + 60);
  const date = state.items[idx] && state.items[idx].date;
  // Hide the sticky pill while the in-flow date pill of the same date is on screen
  let dateIdx = idx;
  while (dateIdx > 0 && state.items[dateIdx].kind !== 'date') dateIdx--;
  if (state.items[dateIdx] && state.items[dateIdx].kind === 'date' &&
      state.prefix[dateIdx] >= scrollY - 6 && state.prefix[dateIdx] <= scrollY + 46) {
    el.stickyDate.classList.remove('visible');
    return;
  }
  if (date) {
    el.stickyDateText.textContent = date;
    el.stickyDate.classList.add('visible');
    clearTimeout(state.stickyFadeTimer);
    state.stickyFadeTimer = setTimeout(() => el.stickyDate.classList.remove('visible'), 1400);
  } else {
    el.stickyDate.classList.remove('visible');
  }
}

/* ================= Search (indexed, no re-render) ================= */
function runSearch(query) {
  const q = (query || '').trim().toLowerCase();
  const prevHadQuery = !!state.queryLower;
  state.queryLower = q;
  state.searchMatches = [];
  state.hitSet = new Set();
  state.currentMatchIdx = -1;
  if (q && state.items && state.items.length) {
    for (let mi = 0; mi < state.searchText.length; mi++) {
      const text = state.searchText[mi];
      if (text && text.includes(q)) {
        state.searchMatches.push({ msgIndex: mi, itemIndex: state.itemIndexByMsg[mi] });
        state.hitSet.add(mi);
      }
    }
  }
  // Emoji-only rows change height when a query appears/disappears
  if (prevHadQuery !== !!q && state.emojiItems && state.emojiItems.length) {
    let minChanged = -1;
    state.emojiItems.forEach(idx => {
      state.heights[idx] = estimateHeight(state.items[idx]);
      if (minChanged < 0 || idx < minChanged) minChanged = idx;
    });
    if (minChanged >= 0) { rebuildPrefix(minChanged); renderWindow(); }
  }
  // Refresh only the rows currently on screen
  state.pool.forEach((node, idx) => refreshRowBody(idx));
  if (q && state.searchMatches.length > 0) jumpToSearchMatch(0);
  else el.searchCount.textContent = '0/0';
}

function jumpToSearchMatch(idx) {
  if (state.searchMatches.length === 0) return;
  const prev = state.currentMatchIdx;
  state.currentMatchIdx = ((idx % state.searchMatches.length) + state.searchMatches.length) % state.searchMatches.length;
  const hit = state.searchMatches[state.currentMatchIdx];
  el.searchCount.textContent = (state.currentMatchIdx + 1) + '/' + state.searchMatches.length;
  const lt = listTop();
  const itemTop = lt + state.prefix[hit.itemIndex];
  const target = Math.max(0, itemTop - el.chatContainer.clientHeight / 2 + state.heights[hit.itemIndex] / 2);
  const far = Math.abs(el.chatContainer.scrollTop - target) > 3000;
  el.chatContainer.scrollTo({ top: target, behavior: far ? 'auto' : 'smooth' });
  renderWindow();
  if (prev >= 0 && state.searchMatches[prev]) refreshRowBody(state.searchMatches[prev].itemIndex);
  refreshRowBody(hit.itemIndex);
  // Re-center after real heights settle (estimates may shift the target slightly)
  setTimeout(() => {
    if (!state.searchMatches[state.currentMatchIdx]) return;
    const h2 = state.searchMatches[state.currentMatchIdx];
    const t2 = Math.max(0, listTop() + state.prefix[h2.itemIndex] - el.chatContainer.clientHeight / 2 + state.heights[h2.itemIndex] / 2);
    if (Math.abs(el.chatContainer.scrollTop - t2) > 40) el.chatContainer.scrollTo({ top: t2, behavior: 'auto' });
    renderWindow();
    refreshRowBody(h2.itemIndex);
  }, 120);
}

/* ================= Auto-scroll ================= */
async function acquireWakeLock() {
  try {
    if ('wakeLock' in navigator && !state.wakeLock) {
      state.wakeLock = await navigator.wakeLock.request('screen');
      state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
    }
  } catch (e) { /* unsupported / denied */ }
}
function releaseWakeLock() {
  if (state.wakeLock) { state.wakeLock.release().catch(() => {}); state.wakeLock = null; }
}

function startAutoScroll() {
  if (state.messages.length === 0) { showToast('استورد محادثة الأول 💬'); return; }
  const maxScroll = el.chatContainer.scrollHeight - el.chatContainer.clientHeight;
  if (maxScroll > 0 && el.chatContainer.scrollTop >= maxScroll - 2) {
    el.chatContainer.scrollTop = 0; // at the end: restart from the top
    showToast('بنبدأ من الأول 🔁');
  }
  state.isPlaying = true;
  updatePlayButtonUI();
  acquireWakeLock();
  if (state.scrollMode === 'step') {
    scheduleStep(300);
  } else {
    state.lastFrameTime = performance.now();
    state.scrollAccumulator = 0;
    if (!state.rafId) state.rafId = requestAnimationFrame(autoScrollStep);
  }
}
function stopAutoScroll() {
  state.isPlaying = false;
  if (state.rafId) { cancelAnimationFrame(state.rafId); state.rafId = null; }
  if (state.stepTimer) { clearTimeout(state.stepTimer); state.stepTimer = null; }
  releaseWakeLock();
  updatePlayButtonUI();
}
function autoScrollStep(now) {
  if (!state.isPlaying || state.scrollMode !== 'smooth') { state.rafId = null; return; }
  const dt = Math.min((now - state.lastFrameTime) / 1000, 0.1);
  state.lastFrameTime = now;
  if (!state.isUserTouching) {
    state.scrollAccumulator += state.speedPxPerSec * dt;
    const px = Math.floor(state.scrollAccumulator);
    if (px >= 1) {
      el.chatContainer.scrollTop += px;
      state.scrollAccumulator -= px;
    }
    const maxScroll = el.chatContainer.scrollHeight - el.chatContainer.clientHeight;
    if (maxScroll > 0 && el.chatContainer.scrollTop >= maxScroll - 1) {
      stopAutoScroll();
      showToast('وصلنا لنهاية المحادثة 🏁');
      return;
    }
  }
  state.rafId = requestAnimationFrame(autoScrollStep);
}
function scheduleStep(delay) {
  if (state.stepTimer) clearTimeout(state.stepTimer);
  state.stepTimer = setTimeout(stepToNextMessage, delay);
}
function stepToNextMessage() {
  if (!state.isPlaying || state.scrollMode !== 'step') return;
  if (state.isUserTouching) { scheduleStep(400); return; }
  const lt = listTop();
  const viewTop = el.chatContainer.scrollTop - lt + 70;
  let target = -1;
  for (let i = findItemAt(viewTop); i < state.items.length; i++) {
    if (state.items[i].kind === 'msg' && state.prefix[i] > viewTop + 4) { target = i; break; }
  }
  if (target < 0) {
    stopAutoScroll();
    showToast('وصلنا لنهاية المحادثة 🏁');
    return;
  }
  el.chatContainer.scrollTo({ top: Math.max(0, lt + state.prefix[target] - 64), behavior: 'smooth' });
  scheduleStep(state.stepDelayMs);
}
function setScrollMode(mode, announce = true) {
  const wasPlaying = state.isPlaying;
  if (wasPlaying) stopAutoScroll();
  state.scrollMode = mode;
  el.btnStepMode.classList.toggle('active', mode === 'step');
  el.stepDelayRow.classList.toggle('open', mode === 'step');
  if (announce) showToast(mode === 'step' ? 'وضع رسالة رسالة: هنقف عند كل رسالة ⏭️' : 'وضع السكرول الانسيابي 🌊');
  saveSettings();
  if (wasPlaying) startAutoScroll();
}
function updatePlayButtonUI() {
  el.playIcon.textContent = state.isPlaying ? '⏸' : '▶';
  el.playLabel.textContent = state.isPlaying ? 'إيقاف' : 'تشغيل';
  el.btnPlayPauseMini.textContent = state.isPlaying ? '⏸' : '▶';
}
function updateProgressUI() {
  const maxScroll = el.chatContainer.scrollHeight - el.chatContainer.clientHeight;
  if (maxScroll <= 0) { el.progressSlider.value = 0; el.progressText.textContent = '0%'; return; }
  const ratio = Math.min(1, Math.max(0, el.chatContainer.scrollTop / maxScroll));
  el.progressSlider.value = Math.round(ratio * 1000);
  el.progressText.textContent = Math.round(ratio * 100) + '%';
}

/* Touch / wheel interplay */
function handleUserTouchStart() {
  clearTimeout(state.touchResumeTimer);
  state.isUserTouching = true;
  if (state.isPlaying && !state.autoResumeOnTouch) stopAutoScroll();
}
function handleUserTouchEnd() {
  clearTimeout(state.touchResumeTimer);
  state.touchResumeTimer = setTimeout(() => {
    state.isUserTouching = false;
    state.lastFrameTime = performance.now();
    state.scrollAccumulator = 0;
  }, 400);
}
el.chatContainer.addEventListener('touchstart', handleUserTouchStart, { passive: true });
el.chatContainer.addEventListener('touchend', handleUserTouchEnd, { passive: true });
el.chatContainer.addEventListener('mousedown', handleUserTouchStart);
el.chatContainer.addEventListener('mouseup', handleUserTouchEnd);
el.chatContainer.addEventListener('wheel', () => { handleUserTouchStart(); handleUserTouchEnd(); }, { passive: true });
let scrollRaf = null;
el.chatContainer.addEventListener('scroll', () => {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => { scrollRaf = null; renderWindow(); updateProgressUI(); updateStickyDate(); });
}, { passive: true });
el.chatContainer.addEventListener('click', () => {
  if (!document.body.classList.contains('clean-mode')) return;
  const now = Date.now();
  if (now - state.lastTapTime < 320) {
    document.body.classList.remove('clean-mode');
    showToast('تم إظهار شريط التحكم');
  }
  state.lastTapTime = now;
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.isPlaying) acquireWakeLock();
});
let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    applyDock();
    if (!state.items || state.items.length === 0) return;
    const w = el.chatContainer.clientWidth;
    if (w !== state.lastContainerWidth) {
      state.lastContainerWidth = w;
      const anchor = firstVisibleItemIndex();
      resetHeights();
      el.chatContainer.scrollTop = listTop() + state.prefix[Math.min(anchor, state.items.length - 1)];
    }
    renderWindow();
  }, 120);
});

/* ================= Demo chats ================= */
const DEMO_CHAT_TXT = `12/05/2025, 9:15 م - الرسائل والمكالمات مشفرة تماماً بين الطرفين. لا يمكن لأي طرف ثالث قراءتها.
12/05/2025, 9:16 م - كريم: إيه الأخبار يا عمنا؟ واحشني جداً والله 😍🔥
12/05/2025, 9:17 م - عمر: حبيبي يا كيمو! ❤️‍🔥
12/05/2025, 9:17 م - عمر: والله الدنيا كانت زحمة شوية في الشغل الفترة اللي فاتت 🤦‍♂️
12/05/2025, 9:18 م - كريم: 😂😂
12/05/2025, 9:18 م - كريم: كلنا في الهوا سوا، بس قولي.. مش ناويين نتجمع الأسبوع ده؟ 🍕☕
12/05/2025, 9:19 م - عمر: أكيد طبعاً! يوم الخميس بالليل مناسب جداً بالنسبالي 🙌✨
12/05/2025, 9:20 م - عمر: هجيب معايا الأهل الأول نوصلهم عند البيت 👨‍👩‍👧 وبعدين أعدي عليك علطول 🚗💨
12/05/2025, 9:21 م - كريم: 🥹❤️
12/05/2025, 9:22 م - كريم: خلاص اتفقنا، هحجز الترابيزة في المكان الجديد اللي قولتلك عليه
والأكل هناك تحفة بجد 😋🍔
12/05/2025, 9:23 م - عمر: <الوسائط غير مدرجة>
12/05/2025, 9:23 م - عمر: شوفت الماتش إمبارح؟ ⚽🇪🇬
12/05/2025, 9:24 م - كريم: يا نهار أبيض على الجون الأخير! 🤯🔥
12/05/2025, 9:25 م - عمر: 🤣👏🎉
13/05/2025, 11:02 ص - كريم: صباح الفل ☀️☕ جاهز لخروجة الخميس؟
13/05/2025, 11:05 ص - عمر: صباح الجمال! جاهز ومستعد 100% 💪😎`;

const DEMO_GROUP_TXT = `14/05/2025, 8:00 م - الرسائل والمكالمات مشفرة تماماً بين الطرفين.
14/05/2025, 8:01 م - سارة: يا جماعة، مين جاي رحلة يوم الجمعة؟ 🏖️
14/05/2025, 8:02 م - أحمد: أنا جاي أكيد 🙋‍♂️
14/05/2025, 8:02 م - منى: وأنا كمان! هجيب الكاميرا 📸
14/05/2025, 8:03 م - عمر: تمام، هحجز العربية ونتقابل ٧ الصبح عند الكوبري 🚗
14/05/2025, 8:04 م - سارة: IMG-20250514-WA0007.jpg (file attached)
دي صورة المكان اللي هنروحه 😍
14/05/2025, 8:05 م - أحمد: تحفة! 🔥🔥
14/05/2025, 8:06 م - منى: PTT-20250514-WA0003.opus (file attached)
14/05/2025, 8:07 م - عمر: سمعتها، تمام كده 👍
14/05/2025, 8:08 م - سارة: حد يعرف الطقس هيبقى عامل إزاي؟
14/05/2025, 8:09 م - أحمد: مشمس طول اليوم ☀️😎
15/05/2025, 9:30 ص - منى: صباح الخير يا أحلى جروب ☕🌸
15/05/2025, 9:31 ص - عمر: صباح النور! جاهزين لبكرة؟ 💪
15/05/2025, 9:32 ص - سارة: جاهزين جداً 🎉🎉🎉`;

/* ================= Theme ================= */
function applyTheme(theme) {
  document.body.classList.remove('theme-wa-dark', 'theme-wa-light', 'theme-purple-dark');
  state.theme = theme;
  document.body.classList.add(theme);
  document.querySelectorAll('.theme-btn').forEach(b => b.classList.toggle('active', b.dataset.theme === theme));
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'theme-wa-light' ? '#008069' : theme === 'theme-purple-dark' ? '#171326' : '#0b141a');
}

/* ================= Events: import ================= */
el.fileInput.addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  handleSelectedFile(file);
  e.target.value = '';
});
el.multiInput.addEventListener('change', (e) => {
  if (e.target.files.length) handleSelectedFiles(e.target.files);
  e.target.value = '';
});
el.folderInput.addEventListener('change', (e) => {
  if (e.target.files.length) handleSelectedFiles(e.target.files);
  e.target.value = '';
});
['dragenter', 'dragover'].forEach(evt => el.dropZone.addEventListener(evt, (e) => {
  e.preventDefault(); e.stopPropagation(); el.dropZone.classList.add('dragging');
}));
['dragleave', 'drop'].forEach(evt => el.dropZone.addEventListener(evt, (e) => {
  e.preventDefault(); e.stopPropagation(); el.dropZone.classList.remove('dragging');
}));
el.dropZone.addEventListener('drop', (e) => {
  const files = e.dataTransfer && e.dataTransfer.files ? e.dataTransfer.files : null;
  if (files && files.length) handleSelectedFiles(files);
});
el.btnParsePasted.addEventListener('click', () => {
  const text = el.pasteInput.value.trim();
  if (!text) { showToast('من فضلك الصق نص المحادثة أولاً'); return; }
  clearMediaMap();
  if (loadChatData(text, { fileName: '' })) saveChatEntry({ text, media: [], fileName: '' });
});
el.btnLoadDemo.addEventListener('click', () => { clearMediaMap(); loadChatData(DEMO_CHAT_TXT, { fileName: 'WhatsApp Chat with كريم.txt' }); });
el.btnLoadDemoGroup.addEventListener('click', () => { clearMediaMap(); loadChatData(DEMO_GROUP_TXT, { fileName: 'رحلة الجمعة.txt' }); });
el.btnOpenImport.addEventListener('click', () => el.importModal.classList.add('open'));
el.btnCloseImport.addEventListener('click', () => el.importModal.classList.remove('open'));
el.importModal.addEventListener('click', (e) => {
  if (e.target === el.importModal && state.messages.length > 0) el.importModal.classList.remove('open');
});

/* ================= Events: dock ================= */
el.btnPlayPause.addEventListener('click', () => { state.isPlaying ? stopAutoScroll() : startAutoScroll(); });
el.btnPlayPauseMini.addEventListener('click', () => { state.isPlaying ? stopAutoScroll() : startAutoScroll(); });

/* ================= Resizable / collapsible control dock ================= */
const DOCK_COLLAPSED_W = 56, DOCK_MIN_W = 190;
function dockIsLandscape() { return window.matchMedia('(orientation: landscape) and (max-height: 620px)').matches; }
function dockMaxW() { return Math.min(440, Math.round(window.innerWidth * 0.62)); }
function clampDockW(w) { return Math.max(DOCK_MIN_W, Math.min(dockMaxW(), Math.round(w))); }
function applyDock() {
  state.dockW = clampDockW(state.dockW);
  document.documentElement.style.setProperty('--dock-w', (state.dockCollapsed ? DOCK_COLLAPSED_W : state.dockW) + 'px');
  document.documentElement.style.setProperty('--dock-h', state.dockH ? state.dockH + 'px' : 'auto');
  const landscape = dockIsLandscape();
  const dockNow = landscape ? (state.dockCollapsed ? DOCK_COLLAPSED_W : state.dockW) : (state.dockCollapsed ? 0 : (state.dockH || 0));
  el.dockHandle.setAttribute('aria-orientation', landscape ? 'vertical' : 'horizontal');
  el.dockHandle.setAttribute('aria-valuemin', landscape ? String(DOCK_COLLAPSED_W) : '0');
  el.dockHandle.setAttribute('aria-valuemax', String(landscape ? dockMaxW() : Math.round(window.innerHeight * 0.62)));
  el.dockHandle.setAttribute('aria-valuenow', String(dockNow));
  el.dockHandle.setAttribute('aria-valuetext', dockNow + 'px');
  document.body.classList.toggle('dock-collapsed', state.dockCollapsed);
  el.btnDockToggle.setAttribute('aria-label', state.dockCollapsed ? 'فتح القائمة' : 'طي القائمة');
  el.btnDockToggle.setAttribute('aria-expanded', String(!state.dockCollapsed));
}
function relayoutAfterDock() {
  setTimeout(() => window.dispatchEvent(new Event('resize')), 240);
}
function setDockCollapsed(collapsed) {
  state.dockCollapsed = collapsed;
  document.body.classList.add('dock-anim');
  applyDock();
  saveSettings();
  relayoutAfterDock();
  setTimeout(() => document.body.classList.remove('dock-anim'), 300);
}
el.btnDockToggle.addEventListener('click', () => setDockCollapsed(!state.dockCollapsed));
el.dockHandle.addEventListener('dblclick', (e) => { if (!e.target.closest('button')) setDockCollapsed(!state.dockCollapsed); });

let dockDrag = null;
el.dockHandle.addEventListener('pointerdown', (e) => {
  if (e.target.closest('button')) return;
  e.preventDefault();
  const landscape = dockIsLandscape();
  const body = el.controlDock.querySelector('.dock-body');
  dockDrag = {
    landscape,
    startX: e.clientX, startY: e.clientY,
    startW: state.dockCollapsed ? DOCK_COLLAPSED_W : state.dockW,
    startH: body ? body.getBoundingClientRect().height : 0,
    moved: false
  };
  el.dockHandle.setPointerCapture(e.pointerId);
  document.body.classList.add('dock-dragging');
});
el.dockHandle.addEventListener('pointermove', (e) => {
  if (!dockDrag) return;
  const dx = e.clientX - dockDrag.startX, dy = e.clientY - dockDrag.startY;
  if (Math.abs(dx) + Math.abs(dy) > 4) dockDrag.moved = true;
  if (dockDrag.landscape) {
    const w = Math.max(DOCK_COLLAPSED_W, Math.min(dockMaxW(), dockDrag.startW + dx));
    document.documentElement.style.setProperty('--dock-w', w + 'px');
    document.body.classList.toggle('dock-collapsed', w <= 110);
    dockDrag.liveW = w;
  } else {
    const h = Math.max(0, Math.min(Math.round(window.innerHeight * 0.62), dockDrag.startH - dy));
    document.documentElement.style.setProperty('--dock-h', h + 'px');
    document.body.classList.toggle('dock-collapsed', h < 70);
    dockDrag.liveH = h;
  }
  window.dispatchEvent(new Event('resize'));
});
function endDockDrag() {
  if (!dockDrag) return;
  document.body.classList.remove('dock-dragging');
  if (dockDrag.moved) {
    if (dockDrag.landscape) {
      if (dockDrag.liveW <= 110) state.dockCollapsed = true;
      else { state.dockW = clampDockW(dockDrag.liveW); state.dockCollapsed = false; }
    } else {
      if (dockDrag.liveH < 70) state.dockCollapsed = true;
      else { state.dockH = Math.round(dockDrag.liveH); state.dockCollapsed = false; }
    }
    applyDock();
    saveSettings();
    relayoutAfterDock();
  } else {
    applyDock();
  }
  dockDrag = null;
}
el.dockHandle.addEventListener('pointerup', endDockDrag);
el.dockHandle.addEventListener('pointercancel', endDockDrag);
el.dockHandle.addEventListener('keydown', (e) => {
  const landscape = dockIsLandscape();
  const body = el.controlDock.querySelector('.dock-body');
  const curH = state.dockH || (body ? Math.round(body.getBoundingClientRect().height) : 0);
  let handled = true;
  if (e.key === 'Enter' || e.key === ' ') setDockCollapsed(!state.dockCollapsed);
  else if (landscape && e.key === 'ArrowRight') { state.dockW = clampDockW(state.dockW + 12); state.dockCollapsed = false; }
  else if (landscape && e.key === 'ArrowLeft') { state.dockW = clampDockW(state.dockW - 12); state.dockCollapsed = false; }
  else if (landscape && e.key === 'Home') { state.dockW = DOCK_MIN_W; state.dockCollapsed = false; }
  else if (landscape && e.key === 'End') { state.dockW = dockMaxW(); state.dockCollapsed = false; }
  else if (!landscape && e.key === 'ArrowUp') { state.dockH = Math.min(Math.round(window.innerHeight * 0.62), curH + 16); state.dockCollapsed = false; }
  else if (!landscape && e.key === 'ArrowDown') { state.dockH = Math.max(80, curH - 16); state.dockCollapsed = false; }
  else if (!landscape && e.key === 'Home') { state.dockH = 80; state.dockCollapsed = false; }
  else if (!landscape && e.key === 'End') { state.dockH = Math.round(window.innerHeight * 0.62); state.dockCollapsed = false; }
  else handled = false;
  if (handled) {
    e.preventDefault();
    if (e.key !== 'Enter' && e.key !== ' ') { applyDock(); saveSettings(); relayoutAfterDock(); }
  }
});
el.speedSlider.addEventListener('input', (e) => {
  state.speedPxPerSec = Number(e.target.value);
  el.speedValueLabel.textContent = state.speedPxPerSec + ' px/s';
  saveSettings();
});
document.querySelectorAll('.preset-btn').forEach(btn => btn.addEventListener('click', () => {
  state.speedPxPerSec = Number(btn.dataset.speed);
  el.speedSlider.value = state.speedPxPerSec;
  el.speedValueLabel.textContent = state.speedPxPerSec + ' px/s';
  saveSettings();
}));
el.progressSlider.addEventListener('input', (e) => {
  const maxScroll = el.chatContainer.scrollHeight - el.chatContainer.clientHeight;
  if (maxScroll > 0) {
    el.chatContainer.scrollTop = (Number(e.target.value) / 1000) * maxScroll;
    state.scrollAccumulator = 0;
    state.lastFrameTime = performance.now();
  }
});
el.btnJumpTop.addEventListener('click', () => {
  const far = el.chatContainer.scrollTop > 4000;
  el.chatContainer.scrollTo({ top: 0, behavior: far ? 'auto' : 'smooth' });
});
el.btnJumpBottom.addEventListener('click', () => {
  const far = (el.chatContainer.scrollHeight - el.chatContainer.scrollTop) > 4000;
  el.chatContainer.scrollTo({ top: el.chatContainer.scrollHeight, behavior: far ? 'auto' : 'smooth' });
  setTimeout(() => { el.chatContainer.scrollTop = el.chatContainer.scrollHeight; renderWindow(); updateProgressUI(); }, far ? 60 : 420);
});
el.btnStepMode.addEventListener('click', () => setScrollMode(state.scrollMode === 'step' ? 'smooth' : 'step'));
el.stepDelaySlider.addEventListener('input', (e) => {
  state.stepDelayMs = Number(e.target.value);
  el.stepDelayLabel.textContent = (state.stepDelayMs / 1000).toFixed(1).replace(/\.0$/, '') + ' ث';
  saveSettings();
});
el.btnCleanMode.addEventListener('click', () => {
  document.body.classList.add('clean-mode');
  showToast('وضع التصوير النظيف: اضغط مرتين على الشاشة للعودة 🎥', 2800);
});
el.btnExitCleanPill.addEventListener('click', () => document.body.classList.remove('clean-mode'));

/* ================= Events: settings ================= */
function openSettings() { el.settingsModal.classList.add('open'); }
function closeSettings() { el.settingsModal.classList.remove('open'); }
el.btnOpenSettings.addEventListener('click', openSettings);
el.btnCloseSettings.addEventListener('click', closeSettings);
el.settingsModal.addEventListener('click', (e) => { if (e.target === el.settingsModal) closeSettings(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeSettings();
    if (state.messages.length > 0) el.importModal.classList.remove('open');
    document.body.classList.remove('clean-mode');
  }
  if (e.key === ' ' && state.messages.length > 0 && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) {
    e.preventDefault();
    state.isPlaying ? stopAutoScroll() : startAutoScroll();
  }
});

el.selectMe.addEventListener('change', (e) => { state.meSender = e.target.value; renderMessages(el.searchInput.value); persistChoices(); });
el.selectOther.addEventListener('change', (e) => {
  state.otherSender = e.target.value;
  if (!state.isGroup) {
    state.customDisplayName = state.otherSender;
    el.inputDisplayName.value = state.customDisplayName;
  }
  updateHeaderUI();
  renderMessages(el.searchInput.value);
  persistChoices();
});
el.btnSwapSenders.addEventListener('click', () => {
  const t = state.meSender; state.meSender = state.otherSender; state.otherSender = t;
  if (!state.isGroup) { state.customDisplayName = state.otherSender; el.inputDisplayName.value = state.customDisplayName; }
  populateSenderSelects(); updateHeaderUI(); renderMessages(el.searchInput.value);
  persistChoices();
  showToast('تم تبديل الطرفين ⇄');
});
async function persistChoices() {
  if (state.currentChatId == null) return;
  const entry = state.savedChats.find(c => c.id === state.currentChatId);
  if (!entry) return;
  entry.meSender = state.meSender; entry.otherSender = state.otherSender;
  entry.displayName = state.customDisplayName; entry.statusText = state.statusText;
  entry.name = state.customDisplayName || entry.name;
  await chatPut(entry);
  renderSavedList();
}
el.toggleFlipSides.addEventListener('change', (e) => {
  state.flipSides = e.target.checked;
  document.body.classList.toggle('flip-sides', state.flipSides);
  saveSettings();
});
el.selectShowNames.addEventListener('change', (e) => {
  state.showNamesMode = e.target.value;
  saveSettings();
  renderMessages(el.searchInput.value);
});
el.inputDisplayName.addEventListener('input', (e) => { state.customDisplayName = e.target.value; updateHeaderUI(); });
el.inputStatusText.addEventListener('input', (e) => { state.statusText = e.target.value; updateHeaderUI(); });
el.avatarFileInput.addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => { state.avatarDataUrl = ev.target.result; updateHeaderUI(); showToast('تم تحديث صورة البروفايل 🖼️'); };
  reader.readAsDataURL(file);
  e.target.value = '';
});
el.btnClearAvatar.addEventListener('click', () => { state.avatarDataUrl = ''; updateHeaderUI(); });
document.querySelectorAll('.emoji-mode-btn').forEach(btn => btn.addEventListener('click', () => {
  state.emojiMode = btn.dataset.emojiMode;
  document.querySelectorAll('.emoji-mode-btn').forEach(b => b.classList.toggle('active', b === btn));
  saveSettings();
  renderMessages(el.searchInput.value);
  showToast(state.emojiMode === 'twemoji' ? 'تم تفعيل إيموجي Twemoji SVG' : 'تم تفعيل إيموجي الجهاز');
}));
el.toggleAutoResume.addEventListener('change', (e) => { state.autoResumeOnTouch = e.target.checked; saveSettings(); });
el.fontSizeSlider.addEventListener('input', (e) => {
  const px = Number(e.target.value);
  document.documentElement.style.setProperty('--msg-font-size', px + 'px');
  el.fontSizeLabel.textContent = px + 'px';
  saveSettings();
  clearTimeout(state.fontResizeTimer);
  state.fontResizeTimer = setTimeout(() => {
    if (!state.items || state.items.length === 0) return;
    const anchor = firstVisibleItemIndex();
    resetHeights();
    el.chatContainer.scrollTop = listTop() + state.prefix[Math.min(anchor, state.items.length - 1)];
    renderWindow();
  }, 80);
});
document.querySelectorAll('.theme-btn').forEach(btn => btn.addEventListener('click', () => {
  applyTheme(btn.dataset.theme);
  saveSettings();
}));
el.btnImportNewFromSettings.addEventListener('click', () => { closeSettings(); el.importModal.classList.add('open'); });
el.btnClearSaved.addEventListener('click', async () => {
  await chatsClear();
  state.savedChats = [];
  state.currentChatId = null;
  renderSavedList();
  showToast('تم مسح كل المحادثات المحفوظة من الجهاز 🗑️');
});
el.toggleAutoOpen.addEventListener('change', (e) => { state.autoOpenLast = e.target.checked; saveSettings(); });
el.toggleTimedMedia.addEventListener('change', (e) => {
  state.insertTimedMedia = e.target.checked;
  saveSettings();
  if (state.baseMessages.length) {
    const maxScroll = el.chatContainer.scrollHeight - el.chatContainer.clientHeight;
    const ratio = maxScroll > 0 ? el.chatContainer.scrollTop / maxScroll : 0;
    state.messages = insertTimedMedia(state.baseMessages);
    renderMessages(el.searchInput.value || '');
    const newMax = el.chatContainer.scrollHeight - el.chatContainer.clientHeight;
    el.chatContainer.scrollTop = Math.max(0, ratio * newMax);
    renderWindow();
  }
  showToast(state.insertTimedMedia ? 'الوسائط غير المرتبطة هتتحط في توقيتها 🕐' : 'إدخال الوسائط بالتوقيت اتقفل');
});

/* ================= Events: search ================= */
el.btnToggleSearch.addEventListener('click', () => {
  el.searchBar.classList.toggle('open');
  if (el.searchBar.classList.contains('open')) el.searchInput.focus();
});
el.btnCloseSearch.addEventListener('click', () => {
  el.searchBar.classList.remove('open');
  el.searchInput.value = '';
  runSearch('');
});
el.searchInput.addEventListener('input', (e) => {
  clearTimeout(state.searchDebounce);
  state.searchDebounce = setTimeout(() => runSearch(e.target.value), 120);
});
el.searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') jumpToSearchMatch(state.currentMatchIdx + (e.shiftKey ? -1 : 1));
});
el.btnSearchNext.addEventListener('click', () => jumpToSearchMatch(state.currentMatchIdx + 1));
el.btnSearchPrev.addEventListener('click', () => jumpToSearchMatch(state.currentMatchIdx - 1));

/* ================= PWA ================= */
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  state.deferredInstallPrompt = e;
  el.btnInstall.classList.add('visible');
  el.btnInstallSettings.classList.add('visible');
});
async function promptInstall() {
  if (!state.deferredInstallPrompt) {
    showToast('من قائمة المتصفح اختر «إضافة إلى الشاشة الرئيسية» 📲', 3600);
    return;
  }
  state.deferredInstallPrompt.prompt();
  await state.deferredInstallPrompt.userChoice;
  state.deferredInstallPrompt = null;
  el.btnInstall.classList.remove('visible');
  el.btnInstallSettings.classList.remove('visible');
}
el.btnInstall.addEventListener('click', promptInstall);
el.btnInstallSettings.addEventListener('click', promptInstall);
if ('serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    try {
      const hadController = !!navigator.serviceWorker.controller;
      const reg = await navigator.serviceWorker.register('sw.js');
      reg.update();
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        // A newer app version took over: reload once so fresh CSS/JS apply immediately
        if (hadController && !sessionStorage.getItem('wa-sw-reloaded')) {
          sessionStorage.setItem('wa-sw-reloaded', '1');
          location.reload();
        }
      });
    } catch (err) { console.warn('SW registration failed:', err); }
  });
}

/* ================= Boot ================= */
loadSettings();
try {
  const savedDock = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
  if (!savedDock.dockW) state.dockW = clampDockW(Math.round(window.innerWidth * 0.36));
} catch (e) { state.dockW = clampDockW(Math.round(window.innerWidth * 0.36)); }
applyDock();
updatePlayButtonUI();
(async function bootSavedChats() {
  await migrateLegacyChat();
  state.savedChats = await chatsAll();
  renderSavedList();
  if (state.autoOpenLast && state.savedChats.length > 0) {
    openSavedChat(state.savedChats[0]);
  }
})();
