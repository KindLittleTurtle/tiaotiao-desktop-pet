const fs = require('fs');
const path = require('path');
const bootstrapLogPath = path.join(process.env.TEMP || process.cwd(), 'tiaotiao-electron-startup.log');
let bootstrapProfileDir = null;

function logBootstrap(message, error) {
  const detail = error?.stack || error?.message || error || '';
  const line = `${new Date().toISOString()} ${message} ${detail}\n`;
  const targets = [bootstrapLogPath, bootstrapProfileDir && path.join(bootstrapProfileDir, 'bootstrap.log')].filter(Boolean);
  for (const target of targets) {
    try {
      fs.appendFileSync(target, line);
      return;
    } catch (_) {}
  }
  console.error('Unable to write Electron startup diagnostics', message, error);
}

logBootstrap('Electron main entry loaded');

const {
  app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, safeStorage,
  screen, powerMonitor, shell, dialog, globalShortcut
} = require('electron');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { ScheduleService } = require('./schedule-service');
const { outputTextFromResponse, parseActionTag } = require('./ai-response');
const { buildInstructions } = require('./persona');
const { normalizeUserPath } = require('./paths');
const { needsSizeReset, expectedPetSize } = require('./pet-size');
const {
  pickInstaller, parseChecksums, isNewerVersion, mirrorUrlsFor,
} = require('./update-assets');
const { PetLink } = require('./pet-link');
const {
  emptyStore: emptyPreferenceStore,
  load: loadPreferences,
  save: savePreferences,
  maintain: maintainPreferences,
  merge: mergePreferences,
  promptItems: preferencePromptItems,
  parseMemoryTags,
} = require('./preferences');
logBootstrap('Electron modules loaded');

const PROJECT_DIR = path.resolve(__dirname, '../..');
const UI_DIR = path.join(PROJECT_DIR, 'ui');
const ASSET_DIR = path.join(PROJECT_DIR, 'assets');
// Read through fs so the same code works from source and from app.asar.
const APP_ICON = (() => {
  try {
    const icon = nativeImage.createFromBuffer(fs.readFileSync(path.join(PROJECT_DIR, 'build', 'tray.png')));
    return icon.isEmpty() ? null : icon;
  } catch (_) {
    return null;
  }
})();
const APP_ID = 'com.guitong.tiaotiao.electron';
const VERSION = app.getVersion();
const USER_DATA_DIR = path.resolve(process.env.TIAOTIAO_USER_DATA || path.join(app.getPath('appData'), APP_ID));
logBootstrap(`Electron paths resolved version=${VERSION}`);
// Chromium throttles and skips painting for occluded/background windows, which
// leaves tool windows blank until they are clicked. Desktop pets must stay painted.
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const DEFAULT_SETTINGS = {
  nick: '跳跳公主', user_call: '', user_gender: 'unspecified', scale: 1,
  always_on_top: true, auto_interact: true, ai_enabled: true,
  ai_base_url: 'https://api.deepseek.com', ai_model: 'deepseek-flash',
  ai_api_style: 'auto',
  ai_roam: true,
  ai_context_tokens: 32768, ai_max_output_tokens: 512,
  ai_supports_images: true, ai_supports_reasoning: true, ai_reasoning_effort: 'high',
  update_repo: 'KindLittleTurtle/tiaotiao-desktop-pet', download_mirror: 'auto',
  proactive_minutes: 3, share_context: false, x: null, y: null,
  pet_link_enabled: false, pet_link_name: '',
  web_search_enabled: false,
};
const ALLOWED_ACTIONS = new Set([
  'idle', 'wave', 'pat', 'jump', 'double_hop', 'laugh', 'cheer', 'groove',
  'princess_pose', 'shy', 'think', 'doze', 'sleep', 'sad', 'cry', 'burst',
  'angry', 'surprised', 'fanservice', 'spin', 'sidestep', 'tiptoe', 'run',
  'drag', 'bored',
]);

let userDataDir;
let settings;
let manifest;
let tray;
let quitting = false;
let currentSpeech = null;
let speechTimer = null;
let reminderTimer = null;
let scheduleService;
let apiKey = '';
let preferenceStore = emptyPreferenceStore();
let lastAiActionAt = 0;
let characterDoc = '';
let characterBrief = '';
let pendingChatTopic = '';
let pendingPanelTab = '';
let singleInstanceBlocked = false;
const windows = new Map();

function resolveUserDataDir() {
  const candidates = [
    process.env.TIAOTIAO_USER_DATA,
    USER_DATA_DIR,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, APP_ID) : null,
    path.join(path.dirname(app.getPath('exe')), 'userdata'),
    path.join(process.env.TEMP || process.cwd(), 'tiaotiao-profile'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      fs.mkdirSync(candidate, { recursive: true });
      fs.accessSync(candidate, fs.constants.W_OK);
      return candidate;
    } catch (error) {
      logBootstrap(`Profile directory unavailable: ${candidate}`, error.message);
    }
  }
  return null;
}

try {
  logBootstrap('Electron bootstrap starting');
  userDataDir = resolveUserDataDir();
  if (!userDataDir) throw new Error('没有可写的用户数据目录');
  bootstrapProfileDir = userDataDir;
  logBootstrap(`Profile directory: ${userDataDir}`);
  app.setPath('userData', userDataDir);
  const hasLock = app.requestSingleInstanceLock();
  logBootstrap(`Single instance lock acquired=${hasLock}`);
  if (!hasLock) {
    singleInstanceBlocked = true;
    logBootstrap('Another instance is already running; exiting this one');
    app.quit();
  }
} catch (error) {
  logBootstrap('Electron bootstrap failed', error);
  app.exit(1);
}

process.on('uncaughtException', (error) => {
  logBootstrap('Electron uncaught exception', error);
  console.error('跳跳公主启动失败', error);
  app.exit(1);
});

function log(message, error) {
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    const detail = error?.stack || error?.message || error || '';
    fs.appendFileSync(path.join(userDataDir, 'startup.log'), `${new Date().toISOString()} ${message} ${detail}\n`);
  } catch {}
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(userDataDir, file), 'utf8')); }
  catch { return fallback; }
}

function writeJson(file, value) {
  fs.mkdirSync(userDataDir, { recursive: true });
  const target = path.join(userDataDir, file);
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(temporary, target);
}

function currentPet() { return windows.get('pet'); }
function sendEvent(name, payload, label) {
  const targets = label ? [windows.get(label)] : [...windows.values()];
  for (const win of targets) {
    if (win && !win.isDestroyed()) win.webContents.send(`tauri:event:${name}`, payload);
  }
}

function emitSettings() {
  sendEvent('settings-changed', { ...settings });
  sendEvent('menu-refresh', null);
}

function clampScale(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 1;
  return Math.max(0.75, Math.min(2, Math.round(number * 20) / 20));
}

function petBounds() {
  const win = currentPet();
  if (win && !win.isDestroyed()) return win.getBounds();
  return { x: Number(settings.x) || 0, y: Number(settings.y) || 0, width: 192, height: 208 };
}

function savePosition() {
  const win = currentPet();
  if (!win || win.isDestroyed()) return;
  const { x, y } = win.getBounds();
  settings.x = x;
  settings.y = y;
  persistSettings();
}

// ── 拖拽：在主进程里读鼠标位置，避免逐次 IPC 往返造成"跟不上手" ──
let dragLoop = null;

function stopPetDrag() {
  if (dragLoop) clearInterval(dragLoop);
  dragLoop = null;
}

function startPetDrag() {
  stopPetDrag();
  const win = ensurePetWindow();
  const cursor = screen.getCursorScreenPoint();
  const bounds = win.getBounds();
  const offset = { x: cursor.x - bounds.x, y: cursor.y - bounds.y };
  dragLoop = setInterval(() => {
    const pet = currentPet();
    if (!pet || pet.isDestroyed()) { stopPetDrag(); return; }
    const point = screen.getCursorScreenPoint();
    // 只用 setPosition：不碰尺寸，避免触发 resize 自愈逻辑。
    pet.setPosition(Math.round(point.x - offset.x), Math.round(point.y - offset.y));
    followSpeechSoon();
  }, 8);
}

function endPetDrag() {
  stopPetDrag();
  const pet = currentPet();
  if (!pet || pet.isDestroyed()) return;
  const bounds = pet.getBounds();
  const display = screen.getDisplayNearestPoint({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 });
  const work = display.workArea;
  const x = Math.max(work.x, Math.min(work.x + work.width - bounds.width, bounds.x));
  const y = Math.max(work.y, Math.min(work.y + work.height - bounds.height, bounds.y));
  if (x !== bounds.x || y !== bounds.y) pet.setPosition(x, y);
  savePosition();
}

function persistSettings() {
  writeJson('settings.json', settings);
  syncPetLink();
}

// ── 桌宠之间的本地链路（预留）──
let petLink = null;

function syncPetLink() {
  const enabled = settings.pet_link_enabled === true;
  if (!enabled) {
    if (petLink) { petLink.stop(); petLink = null; }
    return;
  }
  if (!petLink) {
    petLink = new PetLink({ name: settings.pet_link_name || settings.nick || 'TiaoTiaoPet' });
    petLink.on('message', (envelope) => {
      log(`petlink message from=${envelope.from.slice(0, 8)} kind=${envelope.kind} text=${String(envelope.text || '').slice(0, 60)}`);
      sendEvent('petlink-message', envelope);
    });
    petLink.on('peers', (peers) => sendEvent('petlink-peers', peers));
    petLink.on('error', (error) => log('petlink error', error));
    petLink.start();
    log(`petlink started role=${petLink.role} port=${petLink.port}`);
  } else if (settings.pet_link_name) {
    petLink.setName(settings.pet_link_name);
  }
}

function createWindow(label, file, options) {
  const { width, height, pet = false, skipTaskbar, alwaysOnTop, transparent } = options;
  const bounds = pet ? initialPetBounds(width, height) : null;
  const win = new BrowserWindow({
    width, height,
    ...(bounds || {}),
    ...(label === 'speech' && currentPet() ? { parent: currentPet() } : {}),
    show: false,
    frame: false,
    ...(APP_ICON ? { icon: APP_ICON } : {}),
    transparent: transparent ?? (pet || label === 'speech'),
    backgroundColor: pet || transparent || label === 'speech' ? '#00000000' : '#101827',
    resizable: false,
    maximizable: false,
    minimizable: false,
    alwaysOnTop: alwaysOnTop ?? (pet ? settings.always_on_top : label === 'speech'),
    skipTaskbar: skipTaskbar ?? (pet || label === 'speech'),
    focusable: label !== 'speech',
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      additionalArguments: [`--tiaotiao-window=${label}`],
    },
  });
  windows.set(label, win);
  win.setMenu(null);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.loadFile(path.join(UI_DIR, file));
  win.webContents.on('did-fail-load', (_event, code, description, url) => {
    log(`Window ${label} failed to load`, `${code} ${description} ${url}`);
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    log(`Window ${label} renderer gone`, JSON.stringify(details));
  });
  win.webContents.on('console-message', (_event, level, message) => {
    if (level >= 2) log(`Window ${label} console`, message);
  });
  win.once('ready-to-show', () => {
    if (pet && settings.hidden) return;
    pet ? win.showInactive() : win.show();
  });
  win.on('closed', () => {
    if (windows.get(label) === win) windows.delete(label);
    if (label === 'speech') currentSpeech = null;
  });
  if (label === 'pet') {
    win.on('close', (event) => {
      if (!quitting) {
        event.preventDefault();
        setPetVisibility(false);
      } else {
        savePosition();
      }
    });
    win.on('moved', () => {
      savePosition();
      // 气泡是独立窗口：角色动了，它要跟着走，否则会留在原地。
      positionSpeech();
    });
    win.on('move', () => {
      followSpeechSoon();
    });
    win.on('resize', () => {
      if (win.isDestroyed()) return;
      const bounds = win.getBounds();
      if (!needsSizeReset(bounds, settings.scale)) return;
      const size = expectedPetSize(settings.scale);
      log('Pet window size drift corrected', `${bounds.width}x${bounds.height} -> ${size.width}x${size.height}`);
      win.setBounds({ x: bounds.x, y: bounds.y, ...size });
    });
    win.on('restore', () => {
      if (!settings.hidden) return;
      settings.hidden = false;
      persistSettings();
      updateTray();
      emitSettings();
      updateRestoreChip();
      log('Pet restored from the taskbar; hidden flag cleared');
    });
  }
  return win;
}

function initialPetBounds(width, height) {
  const display = screen.getPrimaryDisplay();
  const area = display.workArea;
  const x = Number.isFinite(settings.x) ? settings.x : area.x + area.width - width - 80;
  const y = Number.isFinite(settings.y) ? settings.y : area.y + area.height - height - 80;
  return { x, y };
}

function ensurePetWindow() {
  const existing = currentPet();
  if (existing && !existing.isDestroyed()) return existing;
  const win = createWindow('pet', 'index.html', {
    pet: true,
    width: Math.round(192 * settings.scale),
    height: Math.round(208 * settings.scale),
  });
  return win;
}

function updateTray() {
  if (!tray || tray.isDestroyed()) return;
  const menu = Menu.buildFromTemplate([
    { label: settings.hidden ? '显示跳跳公主' : '隐藏跳跳公主', click: () => setPetVisibility(settings.hidden) },
    { label: '控制台', click: () => openPanel('action') },
    { label: '和跳跳聊天', click: () => openUtility('chat') },
    { label: 'AI 设置', click: () => openUtility('ai-settings') },
    { label: '日程', click: () => openUtility('schedule') },
    { label: '显示大小', click: () => openUtility('scale') },
    { type: 'separator' },
    { label: '退出', click: quitApp },
  ]);
  tray.setContextMenu(menu);
}

function loadTrayIcon() {
  try {
    // Native Windows loading from a real file is the most reliable path; the
    // asar copy is only unpacked as a fallback.
    const target = path.join(userDataDir, 'tray.png');
    fs.writeFileSync(target, fs.readFileSync(path.join(PROJECT_DIR, 'build', 'tray.png')));
    const icon = nativeImage.createFromPath(target);
    if (!icon.isEmpty()) return { icon, candidate: target, via: 'path' };
  } catch (error) {
    log('Tray icon path load failed', error);
  }
  const candidates = ['tray.png', 'icon.ico'].map((name) => path.join(PROJECT_DIR, 'build', name));
  for (const candidate of candidates) {
    try {
      // nativeImage.createFromPath cannot read inside app.asar, so read bytes first.
      const icon = nativeImage.createFromBuffer(fs.readFileSync(candidate));
      if (!icon.isEmpty()) return { icon, candidate, via: 'buffer' };
    } catch (error) {
      log(`Tray icon candidate failed: ${candidate}`, error);
    }
  }
  return { icon: nativeImage.createEmpty(), candidate: null, via: 'empty' };
}

let trayIcon = null;
let trayUsable = false;

function createTray() {
  const { icon, candidate, via } = loadTrayIcon();
  const scale = screen.getPrimaryDisplay().scaleFactor || 1;
  const size = Math.max(16, Math.round(16 * scale));
  trayIcon = icon.resize({ width: size, height: size });
  const usable = trayIcon.isEmpty() ? icon : trayIcon;
  log('Tray icon prepared', `source=${JSON.stringify(icon.getSize())} used=${JSON.stringify(usable.getSize())} empty=${usable.isEmpty()} scale=${scale} via=${via} path=${candidate}`);
  tray = new Tray(usable);
  tray.setToolTip('跳跳公主 · 单击显示');
  updateTray();
  tray.on('click', () => setPetVisibility(true));
  tray.on('double-click', () => setPetVisibility(true));
  log('Tray created', `iconEmpty=${icon.isEmpty()} path=${candidate}`);
  setTimeout(() => {
    try {
      if (!tray || tray.isDestroyed()) {
        log('Tray missing after startup');
        return;
      }
      const bounds = tray.getBounds();
      trayUsable = bounds.width > 0 && bounds.height > 0;
      log('Tray status', `${JSON.stringify(bounds)} usable=${trayUsable}`);
      if (!trayUsable) {
        // Windows 11 build 26300 cannot register Electron tray icons. Keep the
        // pet on the taskbar so hiding it never strands the user.
        const pet = currentPet();
        if (pet && !pet.isDestroyed()) pet.setSkipTaskbar(false);
        log('Tray unavailable; taskbar fallback enabled');
      }
      updateRestoreChip();
    } catch (error) {
      log('Tray status check failed', error);
    }
  }, 3000);
}

function showPetContextMenu() {
  const actionNames = {
    angry: '生气', bored: '发呆', burst: '泪崩', cheer: '欢呼',
    cry: '哭泣', doze: '打盹', fanservice: '饭撒', groove: '节拍舞',
    jump: '跳跃', laugh: '笑', idle: '待机', pat: '摸头',
    princess_pose: '公主亮相', run: '小跑', sad: '难过',
    shy: '害羞', sidestep: '闪身步', sleep: '睡觉',
    spin: '半转身', surprised: '惊讶', think: '思考',
    tiptoe: '小碎步', wave: '挥手', double_hop: '连续跳跃',
  };
  const actions = Object.keys(manifest.actions || {}).filter((action) => action !== 'drag');
  const menu = Menu.buildFromTemplate([
    { label: '跳跳公主', enabled: false },
    { type: 'separator' },
    {
      label: '动作',
      submenu: actions.map((action) => ({
        label: actionNames[action] || action,
        click: () => command('play_action', { action }),
      })),
    },
    { label: '控制台…', click: () => openPanel('action') },
    { type: 'separator' },
    { label: '和跳跳聊天…', click: () => openUtility('chat') },
    { label: '日程提醒…', click: () => openUtility('schedule') },
    { label: 'AI 与角色设置…', click: () => openUtility('ai-settings') },
    { label: '调整显示大小…', click: () => openUtility('scale') },
    {
      label: '始终置顶',
      type: 'checkbox',
      checked: settings.always_on_top,
      click: (item) => command('set_always_on_top', { on: item.checked }),
    },
    { type: 'separator' },
    {
      label: settings.hidden ? '显示跳跳公主' : '隐藏跳跳公主',
      click: () => setPetVisibility(settings.hidden),
    },
    { label: '退出桌宠', click: quitApp },
  ]);
  const pet = currentPet();
  if (!pet || pet.isDestroyed()) return;
  // Windows dismisses a popup owned by an unfocused window, so focus the pet
  // first; right-click should always show the menu, not just when it is active.
  if (!pet.isFocused()) pet.focus();
  menu.popup({ window: pet });
}

function ensureRestoreChip() {
  let win = windows.get('restore');
  if (win && !win.isDestroyed()) return win;
  win = createWindow('restore', 'restore.html', {
    width: 108, height: 48, skipTaskbar: true, alwaysOnTop: true, transparent: true,
  });
  return win;
}

// When a Windows build cannot register tray icons, a small desktop pill keeps a
// clickable way back after the pet is hidden.
function updateRestoreChip() {
  const win = windows.get('restore');
  if (!settings?.hidden || trayUsable) {
    if (win && !win.isDestroyed() && win.isVisible()) win.hide();
    return;
  }
  const chip = ensureRestoreChip();
  const display = screen.getPrimaryDisplay();
  const work = display.workArea;
  chip.setPosition(work.x + work.width - 120, work.y + 18);
  chip.showInactive();
  chip.moveTop();
  if (!chip.__shown) {
    chip.__shown = true;
    log('Restore chip shown');
  }
}

function setPetVisibility(visible) {
  if (!visible && (!tray || tray.isDestroyed())) {
    log('Refused to hide pet without a tray icon');
    return;
  }
  const win = ensurePetWindow();
  settings.hidden = !visible;
  if (visible) {
    if (win.isMinimized()) win.restore();
    win.showInactive();
    win.moveTop();
  } else if (trayUsable) {
    win.hide();
    hideSpeech();
  } else {
    // No usable tray on this Windows build: minimize instead of hiding so the
    // taskbar keeps a clickable entry. Restoring clears settings.hidden.
    win.setSkipTaskbar(false);
    win.minimize();
    hideSpeech();
    log('Pet minimized to taskbar because the tray icon is unavailable');
  }
  persistSettings();
  // Updating the tray menu from inside a menu click can make Windows drop the
  // icon, so let the native menu finish closing first.
  setTimeout(() => updateTray(), 300);
  emitSettings();
  updateRestoreChip();
}

function openPanel(tab = 'action') {
  let win = windows.get('panel');
  if (!win || win.isDestroyed()) {
    win = createWindow('panel', 'panel.html', { width: 470, height: 720 });
  }
  positionWindowNearCursor(win, 470, 720);
  win.show();
  win.focus();
  // A freshly created window has not registered its listeners yet, so the tab
  // waits in the main process and the renderer takes it on boot.
  if (win.webContents.isLoading()) pendingPanelTab = tab;
  else sendEvent('panel-tab', tab, 'panel');
  return win;
}

function positionWindowNearCursor(win, width, height) {
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const work = display.workArea;
  const boundedWidth = Math.min(width, work.width - 16);
  const boundedHeight = Math.min(height, work.height - 16);
  const x = Math.max(work.x + 8, Math.min(cursor.x - 14, work.x + work.width - boundedWidth - 8));
  const y = Math.max(work.y + 8, Math.min(cursor.y - 18, work.y + work.height - boundedHeight - 8));
  win.setBounds({ x, y, width: boundedWidth, height: boundedHeight });
}

function openUtility(kind, topic) {
  if (kind === 'panel' || kind === 'action') { openPanel('action'); return true; }
  const config = {
    chat: ['chat', 'chat.html', 560, 720],
    'ai-settings': ['ai-settings', 'ai-settings.html', 520, 760],
    schedule: ['schedule', 'schedule.html', 420, 620],
    scale: ['scale', 'scale.html', 360, 160],
  }[kind];
  if (!config) throw new Error(`未知窗口类型：${kind}`);
  const [label, file, width, height] = config;
  let win = windows.get(label);
  if (!win || win.isDestroyed()) win = createWindow(label, file, { width, height });
  win.center();
  win.show();
  win.focus();
  if (topic && kind === 'chat') {
    // A freshly created window has not registered its listeners yet, so the
    // topic waits in the main process and the renderer takes it on load.
    if (win.webContents.isLoading()) pendingChatTopic = topic;
    else sendEvent('chat-topic', topic, label);
  }
  return true;
}

function utilityFromArgv(argv) {
  const arg = (Array.isArray(argv) ? argv : []).find((value) => /^--utility=/i.test(String(value)));
  if (!arg) return null;
  const kind = String(arg).split('=')[1].toLowerCase();
  return ['panel', 'action', 'chat', 'ai-settings', 'schedule', 'scale'].includes(kind) ? kind : null;
}

function openRequestedUtility(kind) {
  if (!kind) return false;
  return openUtility(kind);
}

// 气泡窗口的尺寸与贴靠位置：尾巴尖要落在角色头顶附近，而不是浮在半空。
const SPEECH_W = 300;
const SPEECH_H = 166;

function speechPlacement(pet) {
  const display = screen.getDisplayNearestPoint({ x: pet.x + pet.width / 2, y: pet.y + pet.height / 2 });
  const work = display.workArea;
  const width = Math.min(SPEECH_W, work.width - 24);
  const height = SPEECH_H;
  const x = Math.max(work.x + 12, Math.min(pet.x + (pet.width - width) / 2, work.x + work.width - width - 12));
  // 精灵在格子里上方留了约 4% 的空白，缩放到当前显示尺寸后再贴上去。
  const headGap = Math.round(14 * (Number(settings?.scale) || 1));
  const above = pet.y + headGap - height;
  if (above >= work.y + 8) return { x: Math.round(x), y: Math.round(above), width, height };
  const below = pet.y + pet.height - headGap;
  return {
    x: Math.round(x),
    y: Math.round(Math.min(work.y + work.height - height - 8, Math.max(work.y + 8, below))),
    width,
    height,
  };
}

function positionSpeech() {
  const win = windows.get('speech');
  if (!win || win.isDestroyed()) return;
  const next = speechPlacement(petBounds());
  const now = win.getBounds();
  if (now.x === next.x && now.y === next.y && now.width === next.width && now.height === next.height) return;
  win.setBounds(next);
}

// 拖拽/漫游时窗口会连续移动：把气泡跟随节流到 ~30ms，避免每帧都重排窗口。
let speechFollowTimer = null;
function followSpeechSoon() {
  if (speechFollowTimer) return;
  speechFollowTimer = setTimeout(() => {
    speechFollowTimer = null;
    positionSpeech();
  }, 30);
}

function showSpeech(payload) {
  const text = String(payload?.text || '').trim().slice(0, 180);
  if (!text) return false;
  if (settings?.hidden) {
    log('Speech suppressed because the pet is hidden');
    return false;
  }
  currentSpeech = {
    text,
    topic: String(payload.topic || text),
    duration_ms: Math.max(1200, Math.min(30_000, Number(payload.durationMs ?? payload.duration_ms) || 9000)),
  };
  clearTimeout(speechTimer);
  let win = windows.get('speech');
  if (!win || win.isDestroyed()) win = createWindow('speech', 'speech.html', { width: SPEECH_W, height: SPEECH_H });
  win.setBounds(speechPlacement(petBounds()));
  win.showInactive();
  sendEvent('speech-text', currentSpeech, 'speech');
  speechTimer = setTimeout(() => {
    currentSpeech = null;
    if (!win.isDestroyed()) win.close();
  }, currentSpeech.duration_ms);
  return true;
}

function hideSpeech() {
  clearTimeout(speechTimer);
  speechTimer = null;
  currentSpeech = null;
  sendEvent('speech-clear', null, 'pet');
  const win = windows.get('speech');
  if (win && !win.isDestroyed()) win.close();
}

function quitApp() {
  quitting = true;
  try { petLink?.stop(); } catch (_) {}
  app.quit();
}

function loadApiKey() {
  try {
    const encrypted = fs.readFileSync(path.join(userDataDir, 'secret.bin'));
    if (safeStorage.isEncryptionAvailable()) apiKey = safeStorage.decryptString(encrypted);
  } catch { apiKey = ''; }
}

// 联网搜索只走模型自己带的搜索工具；本机不做代查，也不额外保存搜索服务商
// 的 Key。模型或网关不支持搜索时，这轮就按普通对话作答。
function webSearchEnabled(purpose) {
  return settings.web_search_enabled === true && (purpose === 'chat' || purpose === 'group');
}

// The previous Tauri build kept its key in plain text; adopt it once so an
// already configured user does not have to paste the key again.
function importLegacyApiKey() {
  if (apiKey) return false;
  try {
    const legacy = JSON.parse(fs.readFileSync(path.join(app.getPath('appData'), 'com.guitong.tiaotiao', 'secret.json'), 'utf8'));
    const key = String(legacy.api_key || '').trim();
    if (!key || !safeStorage.isEncryptionAvailable()) return false;
    apiKey = key;
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(path.join(userDataDir, 'secret.bin'), safeStorage.encryptString(key));
    log('Imported API key from the legacy Tauri profile');
    return true;
  } catch { return false; }
}

function settingsChanged() {
  emitSettings();
  const pet = currentPet();
  if (pet && !pet.isDestroyed()) pet.setAlwaysOnTop(settings.always_on_top, 'screen-saver');
  updateTray();
}

function cleanText(value) {
  return String(value || '').replace(/sk-[A-Za-z0-9_-]{12,}/g, 'sk-***')
    .replace(/Bearer\s+\S+/gi, 'Bearer ***').slice(0, 1200);
}

function responseEndpoint(baseUrl) {
  const base = String(baseUrl || DEFAULT_SETTINGS.ai_base_url).trim().replace(/\/+$/, '');
  return /\/responses$/i.test(base) ? base : `${base}/responses`;
}

function chatEndpoint(baseUrl) {
  const base = String(baseUrl || DEFAULT_SETTINGS.ai_base_url).trim().replace(/\/+$/, '');
  return /\/chat\/completions$/i.test(base) ? base : `${base}/chat/completions`;
}

function buildInput(messages) {
  return (Array.isArray(messages) ? messages : []).slice(-16).map((message) => {
    const content = [{ type: 'input_text', text: String(message.content || '').slice(0, 32_000) }];
    for (const attachment of (message.attachments || []).slice(0, 3)) {
      if (attachment.kind === 'image' && attachment.data_url && settings.ai_supports_images) {
        content.push({ type: 'input_image', image_url: attachment.data_url });
      } else if (attachment.text) {
        content.push({ type: 'input_text', text: `[附件 ${attachment.name}]\n${String(attachment.text).slice(0, 20_000)}` });
      }
    }
    return { role: message.role === 'assistant' ? 'assistant' : 'user', content };
  });
}

function buildChatMessages(messages, instructions) {
  const result = instructions ? [{ role: 'system', content: instructions }] : [];
  for (const message of (Array.isArray(messages) ? messages : []).slice(-16)) {
    const text = String(message.content || '').slice(0, 32_000);
    const parts = [];
    for (const attachment of (message.attachments || []).slice(0, 3)) {
      if (attachment.kind === 'image' && attachment.data_url && settings.ai_supports_images) {
        parts.push({ type: 'image_url', image_url: { url: attachment.data_url } });
      } else if (attachment.text) {
        parts.push({ type: 'text', text: `[附件 ${attachment.name}]\n${String(attachment.text).slice(0, 20_000)}` });
      }
    }
    const role = message.role === 'assistant' ? 'assistant' : 'user';
    result.push(parts.length ? { role, content: [{ type: 'text', text }, ...parts] } : { role, content: text });
  }
  return result;
}

async function requestAi(messages, purpose, overrides = {}) {
  const key = String(overrides.key || apiKey || '').trim();
  if (!key) throw new Error('请先在 AI 设置中保存 API Key');
  const model = String(overrides.model || settings.ai_model || '').trim();
  if (!model) throw new Error('请先设置模型名称');
  const base = String(overrides.base || settings.ai_base_url || DEFAULT_SETTINGS.ai_base_url).trim();
  const context = Math.max(1024, Math.min(2_000_000, Number(overrides.contextTokens || settings.ai_context_tokens) || 32768));
  const output = Math.max(64, Math.min(32768, Number(overrides.maxOutputTokens || settings.ai_max_output_tokens) || 512, context - 512));
  const instructions = buildInstructions({
    purpose, contextTokens: context, maxOutputTokens: output, characterDoc, characterBrief,
    preferences: purpose === 'chat' ? preferencePromptItems(preferenceStore) : [],
    userCall: settings.user_call || '',
    userGender: settings.user_gender || 'unspecified',
    peers: petLink ? petLink.status.peers : [],
    webSearch: settings.web_search_enabled === true,
  });
  const effort = purpose === 'chat' ? (settings.ai_reasoning_effort || 'high') : 'none';
  const useReasoning = settings.ai_supports_reasoning && effort !== 'none';
  const useSearchTool = webSearchEnabled(purpose);
  const call = async (style, withTools = useSearchTool) => {
    // OpenAI 系 Responses 用 web_search，部分兼容网关只认 web_search_preview。
    const tools = withTools && style === 'responses' ? [{ type: 'web_search' }] : undefined;
    const body = style === 'responses'
      ? {
        model, instructions, input: buildInput(messages), max_output_tokens: output,
        ...(useReasoning ? { reasoning: { effort } } : {}),
        ...(tools ? { tools, tool_choice: 'auto' } : {}),
      }
      : { model, messages: buildChatMessages(messages, instructions), max_tokens: output };
    const response = await fetch(style === 'responses' ? responseEndpoint(base) : chatEndpoint(base), {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const json = await response.json().catch(() => ({}));
    return { response, json, style };
  };
  const configuredStyle = String(overrides.style || settings.ai_api_style || 'auto').toLowerCase();
  const style = configuredStyle === 'chat' ? 'chat'
    : configuredStyle === 'responses' ? 'responses'
    : /\/chat\/completions$/i.test(base) ? 'chat'
    : 'responses';
  log(`AI request style=${style} purpose=${purpose} model=${model} persona=${instructions.length} search=${useSearchTool ? 'builtin' : 'off'}`);
  let result = await call(style);
  // 模型或网关不认识搜索工具时直接放弃联网，退回普通对话——本机不做代查。
  if (useSearchTool && (result.response.status === 400 || result.response.status === 422)) {
    const detail = cleanText(result.json.error?.message || '').slice(0, 80);
    log(`AI web search unsupported by model/gateway; continuing without it ${detail}`);
    result = await call(style, false);
  }
  // In auto mode, OpenAI-compatible gateways often only expose chat completions.
  if (style === 'responses' && configuredStyle === 'auto' && (result.response.status === 404 || result.response.status === 405)) {
    log('AI responses endpoint unavailable; falling back to chat completions');
    result = await call('chat');
  }
  if (!result.response.ok) throw new Error(cleanText(result.json.error?.message || `API 请求失败：HTTP ${result.response.status}`));
  const rawText = outputTextFromResponse(result.json);
  if (!rawText) throw new Error('AI 没有返回可显示的文字');

  const parsed = parseActionTag(rawText, ALLOWED_ACTIONS);
  let text = parsed.text;
  let remembered = [];
  if (purpose === 'chat') {
    const memory = parseMemoryTags(text);
    text = memory.text;
    if (memory.updates.length) {
      remembered = mergePreferences(preferenceStore, memory.updates);
      if (remembered.length) {
        savePreferences(userDataDir, preferenceStore);
        sendEvent('preferences-changed', { items: preferenceStore.items });
        log('AI preferences remembered', remembered.join(' | '));
      }
    }
  }
  return { text, action: parsed.action, remembered, style: result.style };
}

function readLocalFile(filePath) {
  const cleaned = normalizeUserPath(filePath, { homeDir: app.getPath('home') });
  if (!cleaned) throw new Error('请先填写文件路径');
  let target;
  try {
    target = path.resolve(cleaned);
  } catch (_) {
    throw new Error('路径格式不正确，请检查盘符或使用的字符');
  }
  let stat;
  try {
    stat = fs.statSync(target);
  } catch (error) {
    if (error && error.code === 'ENOENT') throw new Error(`找不到文件：${target}`);
    if (error && error.code === 'EACCES') throw new Error(`没有读取权限：${target}`);
    throw new Error(`无法访问该路径：${error?.message || error}`);
  }
  if (stat.isDirectory()) throw new Error('这是一个文件夹；请填写具体文件的路径');
  if (!stat.isFile()) throw new Error('该路径不是普通文件');
  const name = path.basename(target);
  const extension = path.extname(target).slice(1).toLowerCase();
  const imageMimes = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp' };
  if (imageMimes[extension]) {
    if (!settings.ai_supports_images) throw new Error('当前模型未启用图像输入；请先在 AI 设置中打开该能力');
    if (stat.size > 8 * 1024 * 1024) throw new Error('图片超过 8 MB，请先压缩后再读取');
    return { kind: 'image', name, mime: imageMimes[extension], path: target, size: stat.size, truncated: false, text: null, data_url: `data:${imageMimes[extension]};base64,${fs.readFileSync(target).toString('base64')}` };
  }
  const textExtensions = new Set(['txt','md','markdown','json','jsonl','csv','tsv','log','yaml','yml','toml','ini','conf','env','xml','html','htm','css','scss','less','js','mjs','cjs','ts','tsx','jsx','vue','rs','py','ipynb','ps1','bat','cmd','sh','c','h','cpp','hpp','cc','java','kt','go','rb','php','lua','sql','srt','vtt','gitignore']);
  if (!textExtensions.has(extension)) throw new Error(`暂不支持 .${extension || '未知'} 文件；当前支持常见文本、代码、表格文本和图片`);
  if (stat.size > 1024 * 1024) throw new Error('文本文件超过 1 MB，请先裁剪后再读取');
  let text = fs.readFileSync(target, 'utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (text.includes('\u0000')) throw new Error('这看起来是二进制文件，已停止读取');
  return { kind: 'text', name, mime: 'text/plain', path: target, size: stat.size, truncated: false, text, data_url: null };
}

function desktopContext() {
  const idle = settings.share_context ? Math.floor(powerMonitor.getSystemIdleTime() / 60) : 0;
  return {
    activity: idle >= 5 ? `你刚回到电脑前，之前离开了约 ${idle} 分钟` : idle > 0 ? '你在电脑前安静了一会儿' : '你正在使用电脑',
    category: null,
  };
}

function readPreferences() {
  const value = readJson('preferences.json', { items: [] });
  return { items: Array.isArray(value.items) ? value.items.slice(0, 12) : [] };
}

function setScale(value) {
  settings.scale = clampScale(value);
  const pet = ensurePetWindow();
  const bounds = pet.getBounds();
  pet.setBounds({ ...bounds, width: Math.round(192 * settings.scale), height: Math.round(208 * settings.scale) });
  persistSettings();
  positionSpeech();
  sendEvent('scale-changed', settings.scale);
  sendEvent('scale-changed', settings.scale, 'scale');
  emitSettings();
  return settings.scale;
}

async function command(command, args) {
  log('IPC', command);
  switch (command) {
    case 'pet_manifest': return manifest;
    case 'get_settings': return { ...settings };
    case 'save_settings':
      settings = { ...settings, ...(args.settings || {}) };
      settings.scale = clampScale(settings.scale);
      settings.proactive_minutes = Math.max(2, Math.min(30, Number(settings.proactive_minutes) || 3));
      persistSettings(); settingsChanged(); return { ...settings };
    case 'has_api_key': return Boolean(apiKey);
    case 'get_preferences':
    case 'list_preferences': return { items: maintainPreferences(preferenceStore).items };
    case 'organize_preferences':
      maintainPreferences(preferenceStore);
      savePreferences(userDataDir, preferenceStore);
      sendEvent('preferences-changed', { items: preferenceStore.items });
      return { items: preferenceStore.items };
    case 'delete_preference': {
      preferenceStore.items = preferenceStore.items.filter((item) => item.id !== args.id);
      savePreferences(userDataDir, preferenceStore);
      sendEvent('preferences-changed', { items: preferenceStore.items });
      return { items: preferenceStore.items };
    }
    case 'clear_preferences':
      preferenceStore = emptyPreferenceStore();
      savePreferences(userDataDir, preferenceStore);
      sendEvent('preferences-changed', { items: [] });
      log('AI preferences cleared');
      return { items: [] };
    case 'save_api_key': {
      const key = String(args.key || '').trim();
      if (!key) throw new Error('API Key 不能为空');
      if (!safeStorage.isEncryptionAvailable()) throw new Error('当前系统无法安全保存 API Key');
      apiKey = key;
      fs.writeFileSync(path.join(userDataDir, 'secret.bin'), safeStorage.encryptString(key));
      sendEvent('api-key-changed', true);
      return true;
    }
    case 'get_desktop_context': return desktopContext();
    case 'ai_chat': {
      const purpose = args.purpose || 'chat';
      return requestAi(args.messages, purpose).then((result) => {
        if (result.action && purpose === 'chat') {
          // Actions only ever flow AI reply -> pet animation. The do-action
          // handler never calls the model, and the cooldown stops two fast
          // replies from machine-gunning animations.
          const now = Date.now();
          if (now - lastAiActionAt >= 1500) {
            lastAiActionAt = now;
            log(`AI action triggered: ${result.action}`);
            sendEvent('do-action', { action: result.action }, 'pet');
          } else {
            log(`AI action skipped (cooldown): ${result.action}`);
          }
        }
        return result;
      });
    }
    case 'test_ai_connection': return requestAi([{ role: 'user', content: '请只回复：连接成功', attachments: [] }], 'test', {
      base: args.base, model: args.model, key: args.key, style: args.style,
      contextTokens: args.contextTokens, maxOutputTokens: args.maxOutputTokens,
    }).then((result) => ({ text: result.text, style: result.style }));
    case 'read_local_file': return readLocalFile(args.path);
    case 'log_client': log(`[renderer] ${String(args.message || '').slice(0, 300)}`); return true;
    case 'petlink_status': return { enabled: settings.pet_link_enabled === true, ...(petLink ? petLink.status : { running: false, peers: [] }) };
    case 'petlink_send': {
      if (!petLink) throw new Error('桌宠互聊未开启');
      return petLink.send({
        to: args.to || '*',
        kind: args.kind || 'say',
        text: args.text,
        action: args.action,
        replyTo: args.replyTo,
      });
    }
    case 'petlink_peers': return petLink ? petLink.status.peers : [];
    case 'test_web_search': {
      // 只探测「模型是否接受搜索工具」：带 tools 发一句最小请求，
      // 400/422 说明不支持，直接告诉用户，不做本地代查。
      if (!apiKey) throw new Error('请先在 AI 设置中保存 API Key');
      const probeBase = String(settings.ai_base_url || DEFAULT_SETTINGS.ai_base_url).replace(/\/+$/, '');
      const probeStyle = /\/chat\/completions$/i.test(probeBase) ? 'chat'
        : (settings.ai_api_style === 'chat' ? 'chat' : 'responses');
      if (probeStyle !== 'responses') {
        throw new Error('模型自带联网需要 Responses 接口；Chat Completions 请先在服务商侧开启联网');
      }
      const response = await fetch(responseEndpoint(probeBase), {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: settings.ai_model,
          instructions: '只回复：ok',
          input: [{ role: 'user', content: [{ type: 'input_text', text: 'ping' }] }],
          max_output_tokens: 16,
          tools: [{ type: 'web_search' }],
          tool_choice: 'auto',
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 400 || response.status === 422) {
        const detail = await response.text().catch(() => '');
        throw new Error(`当前模型/网关不支持联网搜索：${cleanText(detail).slice(0, 120)}`);
      }
      if (!response.ok) throw new Error(`接口返回 HTTP ${response.status}，无法确认搜索能力`);
      return { supported: true, style: probeStyle };
    }
    // 三方会话：用户 + N 只桌宠。把用户这句广播给所有桌宠，
    // 各桌宠用同一份群聊上下文回应，再把回应聚合回当前窗口。
    case 'petlink_group_say': {
      if (!petLink) throw new Error('桌宠互聊未开启');
      const envelope = petLink.send({ to: '*', kind: 'say', text: args.text });
      log(`petlink group say from user: ${String(args.text || '').slice(0, 60)}`);
      return envelope;
    }
    case 'get_preferences': return readPreferences();
    case 'organize_preferences': return readPreferences();
    case 'delete_preference': {
      const preferences = readPreferences();
      preferences.items = preferences.items.filter((item) => item.id !== args.id);
      writeJson('preferences.json', preferences); sendEvent('preferences-changed', preferences); return preferences;
    }
    case 'clear_preferences': {
      const preferences = { items: [] }; writeJson('preferences.json', preferences);
      sendEvent('preferences-changed', preferences); return preferences;
    }
    case 'list_reminders': return scheduleService.list();
    case 'add_schedule': {
      const reminder = scheduleService.create(args);
      return reminder;
    }
    case 'add_reminder': return scheduleService.create({ title: args.text, at: args.at, repeat: args.daily ? 'daily' : 'none', action: 'wave' });
    case 'remove_reminder': scheduleService.remove(args.id); return true;
    case 'set_scale': return setScale(args.scale);
    case 'set_always_on_top':
      settings.always_on_top = args.on === true;
      currentPet()?.setAlwaysOnTop(settings.always_on_top, 'screen-saver');
      persistSettings(); emitSettings(); return true;
    case 'save_position': savePosition(); return true;
    case 'window_move': {
      const pet = ensurePetWindow();
      const bounds = pet.getBounds();
      const display = screen.getDisplayNearestPoint({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 });
      const work = display.workArea;
      const x = Math.max(work.x, Math.min(work.x + work.width - bounds.width, Math.round(bounds.x + Number(args.dx || 0))));
      const y = Math.max(work.y, Math.min(work.y + work.height - bounds.height, Math.round(bounds.y + Number(args.dy || 0))));
      pet.setPosition(x, y);
      return { x, y };
    }
    case 'drag_begin': startPetDrag(); return true;
    case 'drag_end': endPetDrag(); return true;
    case 'get_pet_bounds': {
      const pet = petBounds();
      const display = screen.getDisplayNearestPoint({ x: pet.x + pet.width / 2, y: pet.y + pet.height / 2 });
      return { ...pet, work: display.workArea };
    }
    case 'window_clamp': return true;
    case 'hide_pet': setPetVisibility(false); return true;
    case 'restore_pet': setPetVisibility(true); return true;
    case 'toggle_pet_visibility': setPetVisibility(settings.hidden); return true;
    case 'quit_app': quitApp(); return true;
    case 'show_speech': showSpeech(args); return true;
    case 'get_current_speech': return currentSpeech;
    case 'clear_current_speech': hideSpeech(); return true;
    case 'show_pet_menu': showPetContextMenu(); return true;
    case 'app_version': return VERSION;
    case 'play_action': {
      const action = ALLOWED_ACTIONS.has(args.action) && manifest.actions[args.action] ? args.action : 'idle';
      sendEvent('do-action', { action }, 'pet');
      return action;
    }
    case 'open_panel': openPanel(args.kind || 'action'); return true;
    case 'open_chat_from_speech': {
      const topic = String(args.topic || currentSpeech?.topic || '').trim();
      openUtility('chat', topic || undefined);
      hideSpeech();
      return true;
    }
    case 'take_chat_topic': {
      const topic = pendingChatTopic;
      pendingChatTopic = '';
      return topic;
    }
    case 'take_panel_tab': {
      const tab = pendingPanelTab;
      pendingPanelTab = '';
      return tab;
    }
    case 'open_utility': return openUtility(args.kind, args.topic);
    case 'check_update': return checkUpdate();
    case 'download_update': return downloadUpdate(args);
    case 'run_installer': {
      const target = String(args.path || '');
      if (!fs.existsSync(target)) throw new Error('安装包不存在');
      if (process.platform === 'darwin') {
        await shell.openPath(target);
      } else {
        if (process.platform !== 'win32') fs.chmodSync(target, 0o755);
        const child = spawn(target, [], { detached: true, stdio: 'ignore' });
        child.unref();
      }
      quitApp(); return true;
    }
    default: throw new Error(`不支持的桌宠命令：${command}`);
  }
}

async function checkUpdate() {
  const repo = String(settings.update_repo || DEFAULT_SETTINGS.update_repo).trim();
  const response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: { 'User-Agent': 'tiaotiao-desktop-pet', Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`检查更新失败：HTTP ${response.status}`);
  const release = await response.json();
  const version = String(release.tag_name || '').replace(/^v/i, '');
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const installer = pickInstaller(assets, { platform: process.platform, arch: process.arch, version });
  let sha256 = null;
  if (installer && installer.url) {
    const sums = assets.find((asset) => asset && asset.name === 'SHA256SUMS.txt');
    if (sums?.browser_download_url) {
      try {
        const sumsResponse = await fetch(sums.browser_download_url, {
          headers: { 'User-Agent': 'tiaotiao-desktop-pet' },
          signal: AbortSignal.timeout(15_000),
        });
        if (sumsResponse.ok) sha256 = parseChecksums(await sumsResponse.text()).get(installer.name) || null;
      } catch (error) {
        log('Update checksums unavailable', error.message);
      }
    }
  }
  const mirrorUrls = installer?.url
    ? mirrorUrlsFor(installer.url, String(settings.download_mirror || 'auto'))
    : [];
  return {
    has_update: isNewerVersion(version, VERSION),
    current: VERSION,
    latest: version,
    version,
    notes: release.body || '',
    url: installer?.url || release.html_url || '',
    asset_name: installer?.name || '',
    sha256,
    mirror_urls: mirrorUrls,
  };
}

async function downloadUpdate(args) {
  const urls = (Array.isArray(args.mirrorUrls) ? args.mirrorUrls : [])
    .map((item) => String(item || ''))
    .filter(Boolean);
  if (!urls.length) throw new Error('没有可用的下载地址');
  const expected = String(args.expectedSha256 || '').toLowerCase();
  if (!expected) throw new Error('缺少 SHA256，拒绝下载未校验的安装包');
  let lastError = null;
  for (const url of urls) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      const hash = crypto.createHash('sha256').update(bytes).digest('hex');
      if (hash !== expected) throw new Error(`SHA256 校验失败（${hash.slice(0, 12)}…）`);
      const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
      const ext = path.extname(name) || '.bin';
      const target = path.join(app.getPath('temp'), `TiaoTiaoPet-${Date.now()}${ext}`);
      fs.writeFileSync(target, bytes);
      return { path: target, sha256: hash, size: bytes.length, name };
    } catch (error) {
      lastError = error;
      log('Update download failed', `${url} ${error.message}`);
    }
  }
  throw new Error(`下载失败：${lastError?.message || '未知错误'}`);
}

function windowAction({ label, action, value }) {
  const win = windows.get(label);
  if (!win || win.isDestroyed()) return null;
  switch (action) {
    case 'hide': win.hide(); return true;
    case 'show': win.show(); return true;
    case 'close':
      if (label === 'speech' || label === 'menu') win.close();
      else win.hide();
      return true;
    case 'startDragging':
      if (label === 'pet') throw new Error('使用桌宠指针事件移动窗口');
      return true;
    case 'innerSize': { const [width, height] = win.getSize(); return { width, height }; }
    case 'outerPosition': { const [x, y] = win.getPosition(); return { x, y }; }
    case 'setPosition': win.setPosition(Math.round(value.x), Math.round(value.y)); return true;
    case 'setSize': win.setSize(Math.round(value.width), Math.round(value.height)); return true;
    case 'scaleFactor': return win.webContents.getZoomFactor();
    case 'isVisible': return win.isVisible();
    default: throw new Error(`不支持的窗口操作：${action}`);
  }
}

ipcMain.handle('tauri:invoke', (_event, request) => command(request.command, request.args || {}));
ipcMain.handle('tauri:window-action', (_event, request) => windowAction(request));

function checkDueReminders() {
  for (const item of scheduleService.due()) {
    scheduleService.markTriggered(item);
    sendEvent('reminder-due', { text: item.text, action: item.action }, 'pet');
    showSpeech({ text: `提醒：${item.text}`, topic: item.text, duration_ms: 8000 });
  }
}

app.whenReady().then(() => {
  if (singleInstanceBlocked) return;
  app.setAppUserModelId(APP_ID);
  fs.mkdirSync(userDataDir, { recursive: true });
  log('Electron runtime starting', process.versions.electron);
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(ASSET_DIR, 'pet.json'), 'utf8'));
    settings = { ...DEFAULT_SETTINGS, ...readJson('settings.json', {}) };
    settings.scale = clampScale(settings.scale);
    try { characterDoc = fs.readFileSync(path.join(ASSET_DIR, 'character.md'), 'utf8'); } catch (_) {}
    try { characterBrief = fs.readFileSync(path.join(ASSET_DIR, 'character-brief.md'), 'utf8'); } catch (_) {}
    loadApiKey();
    importLegacyApiKey();
    preferenceStore = maintainPreferences(loadPreferences(userDataDir));
    scheduleService = new ScheduleService(path.join(userDataDir, 'reminders.json'));
    ensurePetWindow();
    createTray();
    syncPetLink();
    if (settings.hidden) {
      log('Starting hidden; pet is reachable from the tray');
    }
    reminderTimer = setInterval(checkDueReminders, 15_000);
    checkDueReminders();
    log('Electron runtime ready', `actions=${Object.keys(manifest.actions || {}).length}`);
    const startupUtility = utilityFromArgv(process.argv);
    if (startupUtility) openRequestedUtility(startupUtility);
    const shortcutReady = globalShortcut.register('CommandOrControl+Alt+J', () => {
      setPetVisibility(Boolean(settings.hidden));
    });
    log('Global shortcut Ctrl+Alt+J', shortcutReady ? 'registered' : 'failed');
  } catch (error) {
    log('Electron startup failed', error);
    dialog.showErrorBox('跳跳公主启动失败', error.message);
    app.quit();
  }
});

app.on('second-instance', (_event, argv) => {
  if (!openRequestedUtility(utilityFromArgv(argv))) setPetVisibility(true);
});
app.on('before-quit', () => {
  quitting = true;
  clearInterval(reminderTimer);
  savePosition();
});
app.on('will-quit', () => { globalShortcut.unregisterAll(); });
app.on('window-all-closed', () => {});
