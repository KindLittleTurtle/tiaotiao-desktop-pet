// 跳跳公主 · 桌宠主窗口（Canvas 逐帧播放 + 交互 + AI 气泡）
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const { getCurrentWindow } = window.__TAURI__.window;

const canvas = document.getElementById('stage');
const ctx = canvas.getContext('2d', { alpha: true });
const bubble = document.getElementById('bubble');

const CELL_W = 192, CELL_H = 208;
let manifest = null;
let sheet = null;
let state = { name: 'idle', frame: 0, elapsed: 0, oneshot: false };
let settings = null;
let autoTimer = null;
let chatBusy = false;

const LOOPS = new Set(['idle', 'run', 'spin', 'groove', 'sleep', 'doze', 'drag', 'tiptoe', 'sidestep']);
const AUTO_POOL = ['wave', 'pat', 'laugh', 'cheer', 'think', 'princess_pose', 'fanservice', 'tiptoe', 'sidestep', 'spin', 'surprised'];
const ZH = {
  idle: '待机', wave: '挥手', pat: '摸头', jump: '跳跃', laugh: '笑', cheer: '欢呼',
  groove: '摇摆', princess_pose: '公主礼', shy: '害羞', think: '思考', doze: '打盹',
  sleep: '睡觉', sad: '难过', cry: '哭', burst: '泪崩', angry: '生气',
  surprised: '惊讶', fanservice: '献礼', spin: '半转身', sidestep: '侧步',
  tiptoe: '踮脚', run: '小跑', drag: '被拎起', bored: '发呆',
};

function dpr() { return Math.max(1, Math.min(3, window.devicePixelRatio || 1)); }

function fitCanvas() {
  const r = dpr();
  canvas.width = Math.round(CELL_W * r);
  canvas.height = Math.round(CELL_H * r);
  ctx.setTransform(r, 0, 0, r, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
}

async function boot() {
  fitCanvas();
  manifest = await fetch('assets/pet.json').then(r => r.json());
  sheet = await loadImage('assets/spritesheet.webp');
  try { settings = await invoke('get_settings'); } catch (_) { settings = null; }
  setState('idle');
  scheduleAuto();
  requestAnimationFrame(tick);
  bindPointer();
  bindEvents();
}

function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = src;
  });
}

function meta(name) {
  return (manifest && manifest.actions && manifest.actions[name]) || manifest.actions.idle;
}

function setState(name) {
  const m = manifest.actions[name] ? name : 'idle';
  state = { name: m, frame: 0, elapsed: 0, oneshot: !LOOPS.has(m) };
}

function tick(ts) {
  if (!sheet) return;
  if (!tick.last) tick.last = ts;
  const dt = Math.min(80, ts - tick.last);
  tick.last = ts;

  const m = meta(state.name);
  const per = Math.max(20, m.durationMs / m.frames);
  state.elapsed += dt;
  while (state.elapsed >= per) {
    state.elapsed -= per;
    state.frame += 1;
    if (state.frame >= m.frames) {
      if (state.oneshot) { setState('idle'); break; }
      state.frame = 0;
    }
  }
  draw(m);
  requestAnimationFrame(tick);
}

function draw(m) {
  const sx = state.frame * CELL_W;
  const sy = m.row * CELL_H;
  ctx.clearRect(0, 0, CELL_W, CELL_H);
  ctx.drawImage(sheet, sx, sy, CELL_W, CELL_H, 0, 0, CELL_W, CELL_H);
}

// ── 指针交互：拖拽 / 单击摸头 / 双击跳跃 / 右键面板 ──
function bindPointer() {
  const win = getCurrentWindow();
  let down = null;

  canvas.addEventListener('pointerdown', async (e) => {
    if (e.button === 2) return;
    down = { x: e.clientX, y: e.clientY, t: Date.now(), moved: false };
    try { await win.startDragging(); } catch (err) { /* 某些平台不支持，忽略 */ }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!down) return;
    if (Math.abs(e.clientX - down.x) + Math.abs(e.clientY - down.y) > 6) down.moved = true;
  });

  canvas.addEventListener('pointerup', (e) => {
    if (!down) return;
    const quick = Date.now() - down.t < 260;
    const still = !down.moved;
    down = null;
    if (quick && still) pat();
  });

  canvas.addEventListener('dblclick', () => jump());

  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openPanel('action');
  });

  window.addEventListener('blur', () => { down = null; });
}

function pat() {
  setState('pat');
  bubbleText(pick(['嘿嘿…', '再摸一下下', '舒服~', '（蹭蹭）']), 1400);
  scheduleAuto();
}

function jump() {
  setState('jump');
  bubbleText(pick(['跳！', '我在呢', '嗯哼~']), 1200);
  scheduleAuto();
}

function bindEvents() {
  listen('do-action', (e) => {
    const name = e.payload && e.payload.action;
    if (name && manifest.actions[name]) {
      setState(name);
      if (e.payload.text) bubbleText(e.payload.text, 5000);
      scheduleAuto();
    }
  });
  listen('reminder-due', (e) => {
    const r = e.payload || {};
    setState('surprised');
    bubbleText(`提醒：${r.text || ''}`, 8000);
    scheduleAuto();
  });
  listen('scale-changed', () => { fitCanvas(); });
  listen('open-panel', (e) => openPanel(e.payload || 'action'));
  listen('ai-reply', (e) => { /* 面板窗口自行监听，桌宠窗口只做动作 */ });
}

function openPanel(kind) {
  invoke('open_panel', { kind: kind || 'action' }).catch(() => {
    try {
      const { WebviewWindow } = window.__TAURI__.webviewWindow;
      new WebviewWindow('panel', {
        url: `panel.html?kind=${kind || 'action'}`,
        width: 392, height: 580, transparent: true, decorations: false,
        resizable: false, alwaysOnTop: true, skipTaskbar: true, title: '跳跳公主',
      });
    } catch (_) {}
  });
}

// ── 气泡 ──
let bubbleTimer = null;
function bubbleText(text, ms) {
  if (!text) return;
  bubble.textContent = text;
  bubble.classList.remove('hidden');
  clearTimeout(bubbleTimer);
  bubbleTimer = setTimeout(() => bubble.classList.add('hidden'), ms || 3000);
}

function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

// ── 自动互动 ──
function scheduleAuto() {
  clearTimeout(autoTimer);
  const on = !settings || settings.auto_interact !== false;
  if (!on) return;
  const wait = 22000 + Math.random() * 26000;
  autoTimer = setTimeout(() => {
    if (!down()) setState(pick(AUTO_POOL));
    scheduleAuto();
  }, wait);
}
function down() { return document.hidden; }

// ── 供面板调用的最小接口 ──
window.__pet = {
  play(name, text) {
    if (manifest.actions[name]) { setState(name); if (text) bubbleText(text, 6000); scheduleAuto(); }
  },
  list() { return manifest ? manifest.order.map(id => ({ id, zh: ZH[id] || id })) : []; },
  refreshSettings() { invoke('get_settings').then(s => { settings = s; scheduleAuto(); }); },
};

boot().catch((e) => {
  bubbleText('启动失败：' + e, 999999);
  bubble.classList.remove('hidden');
});
