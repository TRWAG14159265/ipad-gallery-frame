/**
 * Gallery Frame — Main Application Controller
 * Offline PWA digital photo frame tailored for iPad Air 3.
 */

import {
  openDB,
  requestPersistentStorage,
  getStorageStatus,
  getAllMeta,
  getPhotoBlob,
  getThumbBlob,
  updatePhotoMeta,
  deletePhoto,
  clearAllPhotos,
  clearDemoPhotos
} from './db.js';

import {
  formatDateLabel,
  importImageFiles,
  importZipPack,
  loadDemoGallery
} from './importer.js';

import { analyzeOverlayContrast, getFixedOverlayStyle } from './contrast.js';

const APP_VERSION = 'v1.6.0';
const SETTINGS_KEY = 'galleryFrame.settings.v1';

const DEFAULT_SETTINGS = {
  theme: 'dark',           // 'dark' | 'light' | 'auto'
  layout: 'matte',         // 'matte' | 'blur' | 'cover'
  plaquePosition: 'below', // 'below' | 'overlay-br' | 'overlay-tr'
  textStyle: 'outline',    // 'outline' | 'glass' | 'none'
  overlayColorMode: 'auto',// 'auto' | 'white' | 'black'
  datePrecision: 'ym',     // 'ym' | 'ymd'
  showClock: true,
  clockSize: 34,           // 18 - 160 px
  clockWeight: 400,        // 300 | 400 | 600
  metaSize: 16,            // 12 - 64 px
  intervalMin: 5,          // default 5 minutes (slow museum pace)
  order: 'shuffle',        // 'shuffle' | 'newest' | 'oldest'
  sleepEnabled: true,
  sleepStart: '23:00',
  sleepEnd: '08:00',
  tempWakeMin: 5,
  autoGeocodeOnImport: true
};

const WEEKDAYS_ZH = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];

const state = {
  settings: loadSettings(),
  photos: [],              // array of metadata objects
  queue: [],               // ordered photo IDs
  queueIndex: -1,
  history: [],             // visited photo IDs for clean Previous navigation
  historyPos: -1,
  currentPhotoId: null,
  activeLayer: 'a',        // alternates 'a' and 'b' for crossfade
  layerUrls: { a: null, b: null },
  isPaused: false,
  isSleeping: false,
  manualSleep: false,
  tempWakeUntil: 0,
  slideTimer: null,
  hudTimer: null,
  toastTimer: null,
  wakeLock: null,
  thumbUrls: [],
  editingPhotoId: null,
  editPreviewUrl: null
};

// DOM references
const dom = {
  html: document.documentElement,
  metaThemeColor: document.getElementById('meta-theme-color'),
  viewport: document.getElementById('artwork-viewport'),
  layerA: document.getElementById('layer-a'),
  layerB: document.getElementById('layer-b'),
  imgA: document.getElementById('img-a'),
  imgB: document.getElementById('img-b'),
  blurA: document.getElementById('blur-a'),
  blurB: document.getElementById('blur-b'),
  emptyState: document.getElementById('empty-state'),
  plaqueMeta: document.getElementById('plaque-meta'),
  plaqueDate: document.getElementById('plaque-photo-date'),
  plaqueSep: document.getElementById('plaque-photo-sep'),
  plaqueLocation: document.getElementById('plaque-photo-location'),
  plaqueClock: document.querySelector('.plaque-clock'),
  clockTime: document.getElementById('clock-time'),
  clockDate: document.getElementById('clock-date'),
  hudBar: document.getElementById('hud-bar'),
  hudPrev: document.getElementById('hud-prev'),
  hudPause: document.getElementById('hud-pause'),
  hudNext: document.getElementById('hud-next'),
  hudFullscreen: document.getElementById('hud-fullscreen'),
  hudSleep: document.getElementById('hud-sleep'),
  hudSettings: document.getElementById('hud-settings'),
  toast: document.getElementById('toast'),
  sleepCurtain: document.getElementById('sleep-curtain'),
  inputPhotos: document.getElementById('input-photos'),
  inputZip: document.getElementById('input-zip'),

  // Welcome buttons
  welcomeImportPhotos: document.getElementById('welcome-import-photos'),
  welcomeImportZip: document.getElementById('welcome-import-zip'),
  welcomeDemo: document.getElementById('welcome-demo'),
  welcomeVersionLabel: document.getElementById('welcome-version-label'),
  welcomeUpdateBtn: document.getElementById('welcome-update-btn'),

  // Settings modal
  settingsModal: document.getElementById('settings-modal'),
  closeSettings: document.getElementById('close-settings'),
  headerVersionPill: document.getElementById('header-version-pill'),
  settingsVersionLabel: document.getElementById('settings-version-label'),
  updateStatusText: document.getElementById('update-status-text'),
  btnCheckUpdate: document.getElementById('btn-check-update'),
  tabButtons: Array.from(document.querySelectorAll('.tab-btn')),
  tabAppearance: document.getElementById('tab-appearance'),
  tabLibrary: document.getElementById('tab-library'),
  segTheme: document.getElementById('seg-theme'),
  segLayout: document.getElementById('seg-layout'),
  segPlaquePosition: document.getElementById('seg-plaque-position'),
  segTextStyle: document.getElementById('seg-text-style'),
  segOverlayColor: document.getElementById('seg-overlay-color'),
  segDatePrecision: document.getElementById('seg-date-precision'),
  toggleClock: document.getElementById('toggle-clock'),
  plaquePreviewClock: document.getElementById('plaque-preview-clock'),
  previewClockTime: document.getElementById('preview-clock-time'),
  previewClockDate: document.getElementById('preview-clock-date'),
  sliderClockSize: document.getElementById('slider-clock-size'),
  readoutClockSize: document.getElementById('readout-clock-size'),
  presetsClockSize: document.getElementById('presets-clock-size'),
  segClockWeight: document.getElementById('seg-clock-weight'),
  sliderMetaSize: document.getElementById('slider-meta-size'),
  readoutMetaSize: document.getElementById('readout-meta-size'),
  presetsMetaSize: document.getElementById('presets-meta-size'),
  selectInterval: document.getElementById('select-interval'),
  selectOrder: document.getElementById('select-order'),
  toggleSleep: document.getElementById('toggle-sleep'),
  inputSleepStart: document.getElementById('input-sleep-start'),
  inputSleepEnd: document.getElementById('input-sleep-end'),
  toggleGeocode: document.getElementById('toggle-geocode'),
  storageSummary: document.getElementById('storage-summary'),
  storagePersist: document.getElementById('storage-persist'),
  btnImportPhotos: document.getElementById('btn-import-photos'),
  btnImportZip: document.getElementById('btn-import-zip'),
  btnLoadDemo: document.getElementById('btn-load-demo'),
  btnClearDemo: document.getElementById('btn-clear-demo'),
  btnClearAll: document.getElementById('btn-clear-all'),
  importProgress: document.getElementById('import-progress'),
  progressText: document.getElementById('progress-text'),
  progressFill: document.getElementById('progress-fill'),
  photoGrid: document.getElementById('photo-grid'),

  // Edit single photo modal
  editModal: document.getElementById('edit-modal'),
  closeEdit: document.getElementById('close-edit'),
  editPreview: document.getElementById('edit-preview'),
  editDate: document.getElementById('edit-date'),
  editLocation: document.getElementById('edit-location'),
  editDelete: document.getElementById('edit-delete'),
  editShowNow: document.getElementById('edit-show-now'),
  editSave: document.getElementById('edit-save')
};

/* ---------- Settings Persistence ---------- */

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
  } catch {
    // Ignore storage errors
  }
}

/* ---------- Theme, Layout & Clock ---------- */

function resolveEffectiveTheme(now = new Date()) {
  if (state.settings.theme === 'dark' || state.settings.theme === 'light') {
    return state.settings.theme;
  }
  // Auto Day/Night: 07:00 - 18:30 Warm Ivory, Evening Deep Charcoal
  const mins = now.getHours() * 60 + now.getMinutes();
  return mins >= 7 * 60 && mins < 18 * 60 + 30 ? 'light' : 'dark';
}

function applyAppearance() {
  const effectiveTheme = resolveEffectiveTheme();
  dom.html.dataset.theme = effectiveTheme;
  dom.html.dataset.layout = state.settings.layout;
  const pos = ['below', 'overlay-br', 'overlay-tr'].includes(state.settings.plaquePosition)
    ? state.settings.plaquePosition
    : 'below';
  dom.html.dataset.plaquePosition = pos;
  const textStyle = ['outline', 'glass', 'none'].includes(state.settings.textStyle)
    ? state.settings.textStyle
    : 'outline';
  dom.html.dataset.textStyle = textStyle;

  // Apply custom clock & plaque typography sizes (supports giant clocks up to 160px)
  const clockPx = Math.max(18, Math.min(160, Number(state.settings.clockSize) || 34));
  const clockDatePx = Math.max(12, Math.min(34, Math.round(clockPx * 0.34)));
  const clockWeight = [300, 400, 600].includes(Number(state.settings.clockWeight))
    ? Number(state.settings.clockWeight)
    : 400;
  const metaPx = Math.max(12, Math.min(64, Number(state.settings.metaSize) || 16));

  dom.html.style.setProperty('--clock-size', `${clockPx}px`);
  dom.html.style.setProperty('--clock-date-size', `${clockDatePx}px`);
  dom.html.style.setProperty('--clock-weight', String(clockWeight));
  dom.html.style.setProperty('--meta-size', `${metaPx}px`);

  // Smart two-row stacked layout when clock exceeds 38px or in overlay mode
  dom.html.dataset.clockLayout = clockPx > 38 || pos !== 'below' ? 'stacked' : 'inline';
  dom.html.dataset.metaLayout = metaPx > 26 ? 'stacked' : 'inline';

  const hideClock = state.settings.showClock === false;
  if (dom.plaqueClock) dom.plaqueClock.hidden = hideClock;
  if (dom.plaquePreviewClock) dom.plaquePreviewClock.hidden = hideClock;

  if (dom.metaThemeColor) {
    dom.metaThemeColor.content = effectiveTheme === 'light' ? '#f3efe6' : '#0c0c0e';
  }

  refreshOverlayContrastForActiveImage();
}

function applyOverlayCornerVars(prefix, style) {
  dom.html.style.setProperty(`--ov-${prefix}-primary`, style.primary);
  dom.html.style.setProperty(`--ov-${prefix}-secondary`, style.secondary);
  dom.html.style.setProperty(`--ov-${prefix}-stroke`, style.stroke);
  dom.html.style.setProperty(`--ov-${prefix}-shadow`, style.shadow);
  dom.html.style.setProperty(`--ov-${prefix}-scrim`, style.scrim);
  dom.html.style.setProperty(`--ov-${prefix}-glass-bg`, style.glassBg);
  dom.html.style.setProperty(`--ov-${prefix}-glass-border`, style.glassBorder);
}

function applyFixedOverlayContrast(tone = 'white') {
  const style = getFixedOverlayStyle(tone);
  applyOverlayCornerVars('clock', style);
  applyOverlayCornerVars('meta', style);
}

function updateOverlayContrastFromImg(imgEl) {
  const pos = state.settings.plaquePosition || 'below';
  if (pos === 'below') return;

  const colorMode = ['auto', 'white', 'black'].includes(state.settings.overlayColorMode)
    ? state.settings.overlayColorMode
    : 'auto';

  if (colorMode === 'white' || colorMode === 'black') {
    applyFixedOverlayContrast(colorMode);
    return;
  }

  if (!imgEl || !imgEl.naturalWidth) {
    applyFixedOverlayContrast('white');
    return;
  }

  try {
    const effectiveTheme = resolveEffectiveTheme();
    const matteColor = effectiveTheme === 'light' ? '#f3efe6' : '#0c0c0e';
    const rect = dom.viewport.getBoundingClientRect();
    const res = analyzeOverlayContrast(imgEl, {
      plaquePosition: pos,
      layout: state.settings.layout,
      colorMode,
      matteColor,
      viewportW: rect.width || window.innerWidth,
      viewportH: rect.height || window.innerHeight
    });
    applyOverlayCornerVars('clock', res.clock);
    applyOverlayCornerVars('meta', res.meta);
  } catch {
    applyFixedOverlayContrast('white');
  }
}

function refreshOverlayContrastForActiveImage() {
  const activeImg = state.activeLayer === 'a' ? dom.imgA : dom.imgB;
  updateOverlayContrastFromImg(activeImg);
}

function isFullscreenActive() {
  return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
}

function updateFullscreenButton() {
  if (!dom.hudFullscreen) return;
  const active = isFullscreenActive();
  dom.hudFullscreen.textContent = active ? '退出全螢幕' : '全螢幕';
  dom.hudFullscreen.classList.toggle('is-active', active);
}

async function toggleFullscreen() {
  try {
    if (isFullscreenActive()) {
      if (document.exitFullscreen) await document.exitFullscreen();
      else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
    } else {
      const el = document.documentElement;
      if (el.requestFullscreen) {
        await el.requestFullscreen();
      } else if (el.webkitRequestFullscreen) {
        el.webkitRequestFullscreen();
      } else {
        showToast('此 iPadOS 模式不支援網頁全螢幕，系統狀態列為蘋果限制', 3600);
        return;
      }
    }
    hideHud();
  } catch {
    showToast('iPadOS 主畫面網頁模式限制無法隱藏系統狀態列', 3600);
  }
}

function updateClockAndSchedule() {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const timeStr = `${hh}:${mm}`;
  const dateStr = `${now.getMonth() + 1}月${now.getDate()}日 ${WEEKDAYS_ZH[now.getDay()]}`;

  if (dom.clockTime.textContent !== timeStr) {
    dom.clockTime.textContent = timeStr;
  }
  if (dom.clockDate.textContent !== dateStr) {
    dom.clockDate.textContent = dateStr;
  }
  if (dom.previewClockTime && dom.previewClockTime.textContent !== timeStr) {
    dom.previewClockTime.textContent = timeStr;
  }
  if (dom.previewClockDate && dom.previewClockDate.textContent !== dateStr) {
    dom.previewClockDate.textContent = dateStr;
  }

  if (state.settings.theme === 'auto') {
    applyAppearance();
  }

  evaluateSleepState(now);
}

/* ---------- Night Sleep Schedule ---------- */

function parseHHMM(str) {
  if (!str || !str.includes(':')) return 0;
  const [h, m] = str.split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

function isWithinSleepWindow(now = new Date()) {
  if (!state.settings.sleepEnabled) return false;
  const cur = now.getHours() * 60 + now.getMinutes();
  const start = parseHHMM(state.settings.sleepStart);
  const end = parseHHMM(state.settings.sleepEnd);
  if (start === end) return false;
  if (start < end) {
    return cur >= start && cur < end;
  }
  // Overnight window (e.g. 23:00 -> 08:00)
  return cur >= start || cur < end;
}

function setSleeping(shouldSleep) {
  if (state.isSleeping === shouldSleep) return;
  state.isSleeping = shouldSleep;
  dom.sleepCurtain.classList.toggle('is-sleeping', shouldSleep);

  if (shouldSleep) {
    hideHud();
    stopSlideshowTimer();
  } else {
    restartSlideshowTimer();
  }
}

function evaluateSleepState(now = new Date()) {
  if (state.manualSleep) {
    setSleeping(true);
    return;
  }

  const inSchedule = isWithinSleepWindow(now);
  if (!inSchedule) {
    state.tempWakeUntil = 0;
    setSleeping(false);
    return;
  }

  // Inside scheduled sleep window
  if (Date.now() < state.tempWakeUntil) {
    setSleeping(false);
  } else {
    setSleeping(true);
  }
}

function enterManualSleep() {
  state.manualSleep = true;
  state.tempWakeUntil = 0;
  closeSettingsModal();
  setSleeping(true);
}

function handleWakeFromSleepCurtain() {
  if (!state.isSleeping) return;

  if (state.manualSleep) {
    state.manualSleep = false;
    setSleeping(false);
    showToast('已喚醒相框');
    return;
  }

  // Scheduled night wake: temporarily wake for configured minutes
  const mins = state.settings.tempWakeMin || 5;
  state.tempWakeUntil = Date.now() + mins * 60 * 1000;
  setSleeping(false);
  showToast(`夜間暫時喚醒 · ${mins} 分鐘後自動回黑`, 3200);
}

/* ---------- Screen Wake Lock ---------- */

async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible') {
      state.wakeLock = await navigator.wakeLock.request('screen');
      state.wakeLock.addEventListener('release', () => {
        state.wakeLock = null;
      });
    }
  } catch {
    // Gracefully ignore when unsupported or battery saver blocks it
  }
}

/* ---------- Toast & HUD ---------- */

function showToast(message, durationMs = 2400) {
  dom.toast.textContent = message;
  dom.toast.classList.add('is-visible');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    dom.toast.classList.remove('is-visible');
  }, durationMs);
}

function showHud() {
  if (state.isSleeping || !dom.settingsModal.hidden || !dom.editModal.hidden) return;
  dom.hudBar.classList.add('is-visible');
  clearTimeout(state.hudTimer);
  state.hudTimer = setTimeout(hideHud, 5000);
}

function hideHud() {
  dom.hudBar.classList.remove('is-visible');
  clearTimeout(state.hudTimer);
}

function toggleHud() {
  if (dom.hudBar.classList.contains('is-visible')) {
    hideHud();
  } else {
    showHud();
  }
}

/* ---------- Slideshow Queue & Playback ---------- */

function fisherYatesShuffle(arr) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function buildQueue(avoidFirstId = null) {
  const ids = state.photos.map((p) => p.id);
  if (ids.length === 0) {
    state.queue = [];
    state.queueIndex = -1;
    return;
  }

  if (state.settings.order === 'newest') {
    state.queue = state.photos
      .slice()
      .sort((a, b) => (b.takenAt || '').localeCompare(a.takenAt || '') || b.addedAt - a.addedAt)
      .map((p) => p.id);
  } else if (state.settings.order === 'oldest') {
    state.queue = state.photos
      .slice()
      .sort((a, b) => (a.takenAt || '9999').localeCompare(b.takenAt || '9999') || a.addedAt - b.addedAt)
      .map((p) => p.id);
  } else {
    const shuffled = fisherYatesShuffle(ids);
    if (avoidFirstId && shuffled.length > 1 && shuffled[0] === avoidFirstId) {
      [shuffled[0], shuffled[shuffled.length - 1]] = [shuffled[shuffled.length - 1], shuffled[0]];
    }
    state.queue = shuffled;
  }

  state.queueIndex = -1;
}

function updatePlaqueForMeta(meta) {
  if (!meta) {
    dom.plaqueDate.textContent = '';
    dom.plaqueLocation.textContent = '';
    dom.plaqueSep.hidden = true;
    dom.plaqueMeta.classList.add('is-empty');
    return;
  }

  const dateText = formatDateLabel(meta.takenAt, state.settings.datePrecision);
  const locText = (meta.location || '').trim();
  const isEmpty = !dateText && !locText;

  dom.plaqueMeta.classList.add('is-fading');
  setTimeout(() => {
    dom.plaqueDate.textContent = dateText;
    dom.plaqueLocation.textContent = locText;
    dom.plaqueSep.hidden = !(dateText && locText);
    dom.plaqueMeta.classList.toggle('is-empty', isEmpty);
    dom.plaqueMeta.classList.remove('is-fading');
  }, 240);
}

async function displayPhotoById(id, recordHistory = true) {
  const meta = state.photos.find((p) => p.id === id);
  if (!meta) return;

  const blob = await getPhotoBlob(id);
  if (!blob) return;

  const objectUrl = URL.createObjectURL(blob);
  const nextKey = state.activeLayer === 'a' ? 'b' : 'a';
  const prevKey = state.activeLayer;

  const nextLayer = nextKey === 'a' ? dom.layerA : dom.layerB;
  const prevLayer = prevKey === 'a' ? dom.layerA : dom.layerB;
  const nextImg = nextKey === 'a' ? dom.imgA : dom.imgB;
  const nextBlur = nextKey === 'a' ? dom.blurA : dom.blurB;

  // Preload & decode image before fading in so transition is tear-free
  await new Promise((resolve) => {
    nextImg.onload = () => resolve();
    nextImg.onerror = () => resolve();
    nextImg.src = objectUrl;
  });

  nextBlur.style.backgroundImage = `url("${objectUrl}")`;

  // Analyze corner luminance & contrast of the incoming photo right before fading in
  updateOverlayContrastFromImg(nextImg);

  // Swap visible layer
  nextLayer.classList.add('is-visible');
  prevLayer.classList.remove('is-visible');

  // Revoke previous layer URL cleanly after crossfade finishes
  const oldUrl = state.layerUrls[nextKey];
  if (oldUrl) URL.revokeObjectURL(oldUrl);
  state.layerUrls[nextKey] = objectUrl;

  const prevUrlToKeep = state.layerUrls[prevKey];
  state.activeLayer = nextKey;
  state.currentPhotoId = id;

  if (prevUrlToKeep) {
    setTimeout(() => {
      if (state.layerUrls[prevKey] === prevUrlToKeep && state.activeLayer !== prevKey) {
        URL.revokeObjectURL(prevUrlToKeep);
        state.layerUrls[prevKey] = null;
      }
    }, 1800);
  }

  updatePlaqueForMeta(meta);

  if (recordHistory) {
    // Truncate forward history if user navigated back then moved forward
    if (state.historyPos < state.history.length - 1) {
      state.history = state.history.slice(0, state.historyPos + 1);
    }
    if (state.history[state.history.length - 1] !== id) {
      state.history.push(id);
      if (state.history.length > 100) state.history.shift();
      state.historyPos = state.history.length - 1;
    }
  }
}

async function showNextPhoto() {
  if (state.photos.length === 0) return;

  // If user stepped backward in history, step forward first
  if (state.historyPos >= 0 && state.historyPos < state.history.length - 1) {
    state.historyPos++;
    await displayPhotoById(state.history[state.historyPos], false);
    restartSlideshowTimer();
    return;
  }

  state.queueIndex++;
  if (state.queueIndex >= state.queue.length) {
    buildQueue(state.currentPhotoId);
    state.queueIndex = 0;
  }

  const nextId = state.queue[state.queueIndex];
  if (nextId) {
    await displayPhotoById(nextId, true);
  }
  restartSlideshowTimer();
}

async function showPrevPhoto() {
  if (state.photos.length === 0) return;

  if (state.historyPos > 0) {
    state.historyPos--;
    await displayPhotoById(state.history[state.historyPos], false);
    restartSlideshowTimer();
    return;
  }

  // Wrap to end of queue if no history yet
  if (state.queue.length > 1) {
    state.queueIndex = (state.queueIndex - 1 + state.queue.length) % state.queue.length;
    await displayPhotoById(state.queue[state.queueIndex], false);
    restartSlideshowTimer();
  }
}

function stopSlideshowTimer() {
  clearTimeout(state.slideTimer);
  state.slideTimer = null;
}

function restartSlideshowTimer() {
  stopSlideshowTimer();
  if (state.isPaused || state.isSleeping || state.photos.length <= 1) return;
  const ms = Math.max(10000, Math.round((state.settings.intervalMin || 5) * 60 * 1000));
  state.slideTimer = setTimeout(() => {
    showNextPhoto();
  }, ms);
}

function togglePause() {
  state.isPaused = !state.isPaused;
  dom.hudPause.textContent = state.isPaused ? '繼續播放' : '暫停';
  dom.hudPause.classList.toggle('is-active', state.isPaused);
  if (state.isPaused) {
    stopSlideshowTimer();
    showToast('已暫停輪播');
  } else {
    restartSlideshowTimer();
    showToast('已繼續輪播');
  }
}

/* ---------- Library Loading & Sync ---------- */

async function reloadLibrary(preferShowId = null) {
  state.photos = await getAllMeta();

  if (state.photos.length === 0) {
    stopSlideshowTimer();
    dom.emptyState.hidden = false;
    dom.layerA.classList.remove('is-visible');
    dom.layerB.classList.remove('is-visible');
    state.currentPhotoId = null;
    state.history = [];
    state.historyPos = -1;
    updatePlaqueForMeta(null);
  } else {
    dom.emptyState.hidden = true;
    buildQueue(state.currentPhotoId);

    const targetExists =
      preferShowId && state.photos.some((p) => p.id === preferShowId);
    const currentExists =
      state.currentPhotoId && state.photos.some((p) => p.id === state.currentPhotoId);

    if (targetExists) {
      await displayPhotoById(preferShowId, true);
    } else if (currentExists) {
      const currentMeta = state.photos.find((p) => p.id === state.currentPhotoId);
      updatePlaqueForMeta(currentMeta);
    } else {
      await showNextPhoto();
    }
    restartSlideshowTimer();
  }

  await refreshStorageInfo();
  if (!dom.settingsModal.hidden && !dom.tabLibrary.hidden) {
    await renderPhotoGrid();
  }
}

async function refreshStorageInfo() {
  const count = state.photos.length;
  const totalBytes = state.photos.reduce((acc, p) => acc + (p.sizeBytes || 0), 0);
  const mb = (totalBytes / (1024 * 1024)).toFixed(1);
  dom.storageSummary.textContent =
    count === 0 ? '目前尚無照片' : `共 ${count} 張照片 · 約 ${mb} MB`;

  const hasDemo = state.photos.some((p) => p.isDemo);
  dom.btnClearDemo.hidden = !hasDemo;

  const status = await getStorageStatus();
  dom.storagePersist.textContent = status.persisted
    ? '本機永久儲存：已啟用'
    : '本機儲存：標準模式（建議加入主畫面）';
}

function revokeThumbUrls() {
  for (const url of state.thumbUrls) {
    URL.revokeObjectURL(url);
  }
  state.thumbUrls = [];
}

async function renderPhotoGrid() {
  revokeThumbUrls();
  dom.photoGrid.innerHTML = '';

  if (state.photos.length === 0) {
    const empty = document.createElement('p');
    empty.style.cssText = 'grid-column:1/-1; color:var(--ink-muted); font-size:13px; text-align:center; padding:24px 0;';
    empty.textContent = '尚未匯入照片。點選上方按鈕匯入 iPad 照片或 .zip 相片包。';
    dom.photoGrid.appendChild(empty);
    return;
  }

  const sorted = state.photos
    .slice()
    .sort((a, b) => b.addedAt - a.addedAt);

  for (const meta of sorted) {
    const tile = document.createElement('div');
    tile.className = 'photo-tile';
    tile.addEventListener('click', () => openEditModal(meta.id));

    const img = document.createElement('img');
    img.loading = 'lazy';
    img.alt = meta.location || meta.filename || '';
    tile.appendChild(img);

    if (meta.isDemo) {
      const badge = document.createElement('span');
      badge.className = 'photo-tile-badge';
      badge.textContent = '示範';
      tile.appendChild(badge);
    }

    const dateText = formatDateLabel(meta.takenAt, state.settings.datePrecision);
    const labelText = [dateText, meta.location].filter(Boolean).join(' · ');
    if (labelText) {
      const cap = document.createElement('div');
      cap.className = 'photo-tile-caption';
      cap.textContent = labelText;
      tile.appendChild(cap);
    }

    dom.photoGrid.appendChild(tile);

    // Load thumbnail asynchronously
    getThumbBlob(meta.id).then((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      state.thumbUrls.push(url);
      img.src = url;
    });
  }
}

/* ---------- Settings & Edit Modals ---------- */

function syncSettingsUi() {
  const markSegmented = (container, value) => {
    container.querySelectorAll('button').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.value === String(value));
    });
  };

  markSegmented(dom.segTheme, state.settings.theme);
  markSegmented(dom.segLayout, state.settings.layout);
  markSegmented(dom.segPlaquePosition, state.settings.plaquePosition || 'below');
  markSegmented(dom.segTextStyle, state.settings.textStyle || 'outline');
  markSegmented(dom.segOverlayColor, state.settings.overlayColorMode || 'auto');
  markSegmented(dom.segDatePrecision, state.settings.datePrecision);
  markSegmented(dom.segClockWeight, state.settings.clockWeight);

  const clockPx = Math.max(18, Math.min(160, Number(state.settings.clockSize) || 34));
  const metaPx = Math.max(12, Math.min(64, Number(state.settings.metaSize) || 16));
  dom.sliderClockSize.value = String(clockPx);
  dom.readoutClockSize.textContent = `${clockPx}px`;
  dom.sliderMetaSize.value = String(metaPx);
  dom.readoutMetaSize.textContent = `${metaPx}px`;

  dom.presetsClockSize.querySelectorAll('button').forEach((btn) => {
    btn.classList.toggle('is-active', Number(btn.dataset.size) === clockPx);
  });
  dom.presetsMetaSize.querySelectorAll('button').forEach((btn) => {
    btn.classList.toggle('is-active', Number(btn.dataset.size) === metaPx);
  });

  dom.toggleClock.checked = state.settings.showClock !== false;
  dom.selectInterval.value = String(state.settings.intervalMin);
  dom.selectOrder.value = state.settings.order;
  dom.toggleSleep.checked = Boolean(state.settings.sleepEnabled);
  dom.inputSleepStart.value = state.settings.sleepStart || '23:00';
  dom.inputSleepEnd.value = state.settings.sleepEnd || '08:00';
  dom.toggleGeocode.checked = state.settings.autoGeocodeOnImport !== false;
}

async function openSettingsModal(initialTab = 'appearance') {
  hideHud();
  syncSettingsUi();
  switchSettingsTab(initialTab);
  dom.settingsModal.hidden = false;
  await refreshStorageInfo();
  if (initialTab === 'library') {
    await renderPhotoGrid();
  }
}

function closeSettingsModal() {
  dom.settingsModal.hidden = true;
  revokeThumbUrls();
}

async function switchSettingsTab(tabName) {
  dom.tabButtons.forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.tab === tabName);
  });
  dom.tabAppearance.hidden = tabName !== 'appearance';
  dom.tabLibrary.hidden = tabName !== 'library';
  if (tabName === 'library') {
    await renderPhotoGrid();
  }
}

async function openEditModal(photoId) {
  const meta = state.photos.find((p) => p.id === photoId);
  if (!meta) return;

  state.editingPhotoId = photoId;
  dom.editDate.value = meta.takenAt ? meta.takenAt.slice(0, 10) : '';
  dom.editLocation.value = meta.location || '';

  if (state.editPreviewUrl) {
    URL.revokeObjectURL(state.editPreviewUrl);
    state.editPreviewUrl = null;
  }
  const blob = await getThumbBlob(photoId);
  if (blob) {
    state.editPreviewUrl = URL.createObjectURL(blob);
    dom.editPreview.src = state.editPreviewUrl;
  }

  dom.editModal.hidden = false;
}

function closeEditModal() {
  dom.editModal.hidden = true;
  state.editingPhotoId = null;
  if (state.editPreviewUrl) {
    URL.revokeObjectURL(state.editPreviewUrl);
    state.editPreviewUrl = null;
    dom.editPreview.removeAttribute('src');
  }
}

/* ---------- Import Runners ---------- */

function setImportBusy(busy, label = '', pct = 0) {
  dom.importProgress.hidden = !busy;
  dom.progressText.textContent = label;
  dom.progressFill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  dom.btnImportPhotos.disabled = busy;
  dom.btnImportZip.disabled = busy;
  dom.btnLoadDemo.disabled = busy;
  dom.welcomeImportPhotos.disabled = busy;
  dom.welcomeImportZip.disabled = busy;
  dom.welcomeDemo.disabled = busy;
}

async function handlePhotoFilesSelected(fileList) {
  if (!fileList || fileList.length === 0) return;
  await openSettingsModal('library');

  setImportBusy(true, '準備匯入照片...', 2);
  try {
    const res = await importImageFiles(
      fileList,
      { autoGeocode: state.settings.autoGeocodeOnImport },
      ({ current, total, label }) => {
        setImportBusy(true, label, (current / Math.max(1, total)) * 100);
      }
    );
    await reloadLibrary();
    showToast(
      res.failed > 0
        ? `已匯入 ${res.imported} 張照片（略過 ${res.failed} 張）`
        : `已成功匯入 ${res.imported} 張照片`
    );
  } catch (err) {
    showToast(`匯入失敗：${err.message || '未知錯誤'}`, 4000);
  } finally {
    setImportBusy(false);
    dom.inputPhotos.value = '';
  }
}

async function handleZipSelected(fileList) {
  const file = fileList && fileList[0];
  if (!file) return;
  await openSettingsModal('library');

  setImportBusy(true, `正在讀取 ${file.name}...`, 4);
  try {
    const res = await importZipPack(
      file,
      { autoGeocode: state.settings.autoGeocodeOnImport },
      ({ current, total, label }) => {
        setImportBusy(true, label, (current / Math.max(1, total)) * 100);
      }
    );
    await reloadLibrary();
    showToast(
      res.failed > 0
        ? `相片包匯入 ${res.imported} 張（略過 ${res.failed} 張）`
        : `已從相片包匯入 ${res.imported} 張照片`
    );
  } catch (err) {
    showToast(`ZIP 匯入失敗：${err.message || '檔案格式錯誤'}`, 4500);
  } finally {
    setImportBusy(false);
    dom.inputZip.value = '';
  }
}

async function handleLoadDemo() {
  setImportBusy(true, '正在產生示範畫作...', 15);
  try {
    const count = await loadDemoGallery(({ current, total, label }) => {
      setImportBusy(true, label, (current / total) * 100);
    });
    await reloadLibrary();
    closeSettingsModal();
    showToast(`已載入 ${count} 幅示範畫作`);
  } finally {
    setImportBusy(false);
  }
}

/* ---------- Touch Swipe & Keyboard Interactions ---------- */

function bindGestures() {
  let startX = 0;
  let startY = 0;
  let tracking = false;

  dom.viewport.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1 || !dom.emptyState.hidden) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      tracking = true;
    },
    { passive: true }
  );

  dom.viewport.addEventListener(
    'touchend',
    (e) => {
      if (!tracking) return;
      tracking = false;
      const touch = e.changedTouches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.3) {
        if (dx < 0) showNextPhoto();
        else showPrevPhoto();
      } else if (Math.abs(dx) < 12 && Math.abs(dy) < 12) {
        toggleHud();
      }
    },
    { passive: true }
  );

  // Desktop mouse click support (for previewing on Windows PC)
  dom.viewport.addEventListener('click', (e) => {
    if (!dom.emptyState.hidden) return;
    if (e.pointerType === 'touch') return; // handled by touchend
    toggleHud();
  });

  // Keyboard shortcuts for quick desktop preview
  window.addEventListener('keydown', (e) => {
    if (!dom.settingsModal.hidden || !dom.editModal.hidden) {
      if (e.key === 'Escape') {
        if (!dom.editModal.hidden) closeEditModal();
        else closeSettingsModal();
      }
      return;
    }
    if (state.isSleeping) {
      handleWakeFromSleepCurtain();
      return;
    }
    if (e.key === 'ArrowRight') showNextPhoto();
    else if (e.key === 'ArrowLeft') showPrevPhoto();
    else if (e.key === ' ') {
      e.preventDefault();
      togglePause();
    }
  });
}

/* ---------- Bind UI Events ---------- */

function bindEvents() {
  // HUD
  dom.hudPrev.addEventListener('click', () => {
    showPrevPhoto();
    showHud();
  });
  dom.hudNext.addEventListener('click', () => {
    showNextPhoto();
    showHud();
  });
  dom.hudPause.addEventListener('click', () => {
    togglePause();
    showHud();
  });
  dom.hudFullscreen.addEventListener('click', toggleFullscreen);
  dom.hudSleep.addEventListener('click', enterManualSleep);
  dom.hudSettings.addEventListener('click', () => openSettingsModal('appearance'));

  document.addEventListener('fullscreenchange', updateFullscreenButton);
  document.addEventListener('webkitfullscreenchange', updateFullscreenButton);

  // Sleep curtain wake
  dom.sleepCurtain.addEventListener('click', handleWakeFromSleepCurtain);

  // Welcome buttons
  dom.welcomeImportPhotos.addEventListener('click', () => dom.inputPhotos.click());
  dom.welcomeImportZip.addEventListener('click', () => dom.inputZip.click());
  dom.welcomeDemo.addEventListener('click', handleLoadDemo);
  dom.welcomeUpdateBtn.addEventListener('click', handleCheckAndForceUpdate);
  dom.btnCheckUpdate.addEventListener('click', handleCheckAndForceUpdate);

  // File inputs
  dom.inputPhotos.addEventListener('change', (e) => handlePhotoFilesSelected(e.target.files));
  dom.inputZip.addEventListener('change', (e) => handleZipSelected(e.target.files));

  // Settings modal controls
  dom.closeSettings.addEventListener('click', closeSettingsModal);
  dom.settingsModal.addEventListener('click', (e) => {
    if (e.target === dom.settingsModal) closeSettingsModal();
  });
  dom.tabButtons.forEach((btn) => {
    btn.addEventListener('click', () => switchSettingsTab(btn.dataset.tab));
  });

  // Segmented controls
  dom.segTheme.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-value]');
    if (!btn) return;
    state.settings.theme = btn.dataset.value;
    saveSettings();
    syncSettingsUi();
    applyAppearance();
  });

  dom.segLayout.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-value]');
    if (!btn) return;
    state.settings.layout = btn.dataset.value;
    saveSettings();
    syncSettingsUi();
    applyAppearance();
  });

  dom.segPlaquePosition.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-value]');
    if (!btn) return;
    state.settings.plaquePosition = btn.dataset.value;
    saveSettings();
    syncSettingsUi();
    applyAppearance();
  });

  dom.segTextStyle.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-value]');
    if (!btn) return;
    state.settings.textStyle = btn.dataset.value;
    saveSettings();
    syncSettingsUi();
    applyAppearance();
  });

  dom.segOverlayColor.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-value]');
    if (!btn) return;
    state.settings.overlayColorMode = btn.dataset.value;
    saveSettings();
    syncSettingsUi();
    applyAppearance();
  });

  dom.segDatePrecision.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-value]');
    if (!btn) return;
    state.settings.datePrecision = btn.dataset.value;
    saveSettings();
    syncSettingsUi();
    const cur = state.photos.find((p) => p.id === state.currentPhotoId);
    updatePlaqueForMeta(cur);
  });

  // Selects & Toggles
  dom.toggleClock.addEventListener('change', () => {
    state.settings.showClock = dom.toggleClock.checked;
    saveSettings();
    applyAppearance();
  });

  // Clock & Plaque Typography Sliders & Presets
  const setClockSize = (val) => {
    state.settings.clockSize = Math.max(18, Math.min(160, Number(val) || 34));
    saveSettings();
    syncSettingsUi();
    applyAppearance();
  };

  dom.sliderClockSize.addEventListener('input', () => setClockSize(dom.sliderClockSize.value));
  dom.presetsClockSize.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-size]');
    if (btn) setClockSize(btn.dataset.size);
  });

  dom.segClockWeight.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-value]');
    if (!btn) return;
    state.settings.clockWeight = Number(btn.dataset.value);
    saveSettings();
    syncSettingsUi();
    applyAppearance();
  });

  const setMetaSize = (val) => {
    state.settings.metaSize = Math.max(12, Math.min(64, Number(val) || 16));
    saveSettings();
    syncSettingsUi();
    applyAppearance();
  };

  dom.sliderMetaSize.addEventListener('input', () => setMetaSize(dom.sliderMetaSize.value));
  dom.presetsMetaSize.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-size]');
    if (btn) setMetaSize(btn.dataset.size);
  });

  dom.selectInterval.addEventListener('change', () => {
    state.settings.intervalMin = Number(dom.selectInterval.value) || 5;
    saveSettings();
    restartSlideshowTimer();
  });

  dom.selectOrder.addEventListener('change', () => {
    state.settings.order = dom.selectOrder.value;
    saveSettings();
    buildQueue(state.currentPhotoId);
    showToast('已更新播放順序');
  });

  dom.toggleSleep.addEventListener('change', () => {
    state.settings.sleepEnabled = dom.toggleSleep.checked;
    saveSettings();
    evaluateSleepState();
  });

  dom.inputSleepStart.addEventListener('change', () => {
    state.settings.sleepStart = dom.inputSleepStart.value || '23:00';
    saveSettings();
    evaluateSleepState();
  });

  dom.inputSleepEnd.addEventListener('change', () => {
    state.settings.sleepEnd = dom.inputSleepEnd.value || '08:00';
    saveSettings();
    evaluateSleepState();
  });

  dom.toggleGeocode.addEventListener('change', () => {
    state.settings.autoGeocodeOnImport = dom.toggleGeocode.checked;
    saveSettings();
  });

  // Library actions
  dom.btnImportPhotos.addEventListener('click', () => dom.inputPhotos.click());
  dom.btnImportZip.addEventListener('click', () => dom.inputZip.click());
  dom.btnLoadDemo.addEventListener('click', handleLoadDemo);

  dom.btnClearDemo.addEventListener('click', async () => {
    const removed = await clearDemoPhotos();
    await reloadLibrary();
    showToast(`已移除 ${removed} 幅示範畫作`);
  });

  dom.btnClearAll.addEventListener('click', async () => {
    if (state.photos.length === 0) return;
    if (!window.confirm(`確定要清空這台 iPad 相框內的全部 ${state.photos.length} 張照片嗎？（不會影響原圖）`)) {
      return;
    }
    await clearAllPhotos();
    await reloadLibrary();
    showToast('已清空所有照片');
  });

  // Edit single photo modal
  dom.closeEdit.addEventListener('click', closeEditModal);
  dom.editModal.addEventListener('click', (e) => {
    if (e.target === dom.editModal) closeEditModal();
  });

  dom.editSave.addEventListener('click', async () => {
    if (!state.editingPhotoId) return;
    const rawDate = dom.editDate.value.trim();
    const location = dom.editLocation.value.trim();
    const takenAt = rawDate
      ? rawDate.length === 10
        ? `${rawDate}T12:00:00`
        : rawDate
      : '';

    await updatePhotoMeta(state.editingPhotoId, { takenAt, location });
    const editedId = state.editingPhotoId;
    closeEditModal();
    await reloadLibrary(state.currentPhotoId === editedId ? editedId : null);
    showToast('已儲存銘牌資訊');
  });

  dom.editShowNow.addEventListener('click', async () => {
    const id = state.editingPhotoId;
    closeEditModal();
    closeSettingsModal();
    if (id) {
      await displayPhotoById(id, true);
      restartSlideshowTimer();
    }
  });

  dom.editDelete.addEventListener('click', async () => {
    if (!state.editingPhotoId) return;
    if (!window.confirm('確定要從相框中移除這張照片嗎？')) return;
    const id = state.editingPhotoId;
    closeEditModal();
    await deletePhoto(id);
    await reloadLibrary();
    showToast('已移除照片');
  });

  // Visibility wake lock re-acquisition & resize contrast refresh
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      requestWakeLock();
      updateClockAndSchedule();
    }
  });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(refreshOverlayContrastForActiveImage, 220);
  });
}

/* ---------- In-App Version Check & Force Update (Preserves IndexedDB Photos) ---------- */

function renderVersionLabels() {
  if (dom.welcomeVersionLabel) dom.welcomeVersionLabel.textContent = `版本 ${APP_VERSION}`;
  if (dom.headerVersionPill) dom.headerVersionPill.textContent = APP_VERSION;
  if (dom.settingsVersionLabel) dom.settingsVersionLabel.textContent = APP_VERSION;
}

async function handleCheckAndForceUpdate() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    showToast('目前處於離線狀態，請先連接 Wi-Fi 再檢查更新', 3200);
    if (dom.updateStatusText) {
      dom.updateStatusText.textContent = '目前離線中，請連接 Wi-Fi 後再試';
    }
    return;
  }

  const origLabel = dom.btnCheckUpdate ? dom.btnCheckUpdate.textContent : '';
  if (dom.btnCheckUpdate) {
    dom.btnCheckUpdate.disabled = true;
    dom.btnCheckUpdate.textContent = '更新中...';
  }
  if (dom.updateStatusText) {
    dom.updateStatusText.textContent = '正在連線檢查最新版本...';
  }

  try {
    let remoteVersion = null;
    try {
      const res = await fetch(`./version.json?t=${Date.now()}`, { cache: 'no-store' });
      if (res.ok) {
        const info = await res.json();
        remoteVersion = info.version || null;
      }
    } catch {
      // Proceed to clear cache & reload anyway
    }

    // Clear ONLY App Shell caches (IndexedDB photos & localStorage settings stay 100% untouched!)
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }

    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }

    const msg =
      remoteVersion && remoteVersion !== APP_VERSION
        ? `發現新版 ${remoteVersion}，正在重新載入...`
        : `已清除舊介面快取（最新 ${remoteVersion || APP_VERSION}），正在重新載入...`;
    showToast(msg, 2200);
    if (dom.updateStatusText) dom.updateStatusText.textContent = msg;

    setTimeout(() => {
      const cleanUrl = `${window.location.origin}${window.location.pathname}?updated=${Date.now()}`;
      window.location.replace(cleanUrl);
    }, 650);
  } catch (err) {
    showToast(`更新失敗：${err.message || '請稍後再試'}`, 3500);
    if (dom.btnCheckUpdate) {
      dom.btnCheckUpdate.disabled = false;
      dom.btnCheckUpdate.textContent = origLabel || '檢查並更新程式';
    }
  }
}

/* ---------- Service Worker Registration ---------- */

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('./sw.js', { updateViaCache: 'none' })
        .then((reg) => reg.update().catch(() => {}))
        .catch((err) => {
          console.warn('Service Worker registration skipped:', err);
        });
    });
  }
}

/* ---------- Bootstrap ---------- */

async function init() {
  renderVersionLabels();
  applyAppearance();
  syncSettingsUi();
  bindGestures();
  bindEvents();
  registerServiceWorker();

  updateClockAndSchedule();
  setInterval(updateClockAndSchedule, 1000);

  await openDB();
  await requestPersistentStorage();
  await reloadLibrary();
  await requestWakeLock();
}

init();
