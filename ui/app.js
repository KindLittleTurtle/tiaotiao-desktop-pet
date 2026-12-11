// 跳跳公主 · 桌宠主窗口（Canvas 逐帧播放 + 交互 + AI 气泡）
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const { getCurrentWindow } = window.__TAURI__.window;

const canvas = document.getElementById('stage');
const ctx = canvas.getContext('2d', { alpha: true });

const VIEW_W = 192, VIEW_H = 208;
let CELL_W = VIEW_W, CELL_H = VIEW_H;
let manifest = null;
const actionImages = new Map();
const actionLoading = new Map();
let state = { name: 'idle', frame: 0, elapsed: 0, oneshot: false };
let flipX = false;   // 左移时镜像精灵，让动作朝向跟着方向走
let settings = null;
let aiKeyConfigured = false;
let autoTimer = null;
let returnTimer = null;
let proactiveBusy = false;
let chatBusy = false;

const LOOPS = new Set(['idle', 'run', 'spin', 'groove', 'sleep', 'doze', 'drag', 'tiptoe', 'sidestep']);
const LOOP_HOLD = { run: 4200, spin: 3000, groove: 5200, sleep: 12000, doze: 9000, drag: 4000, tiptoe: 5000, sidestep: 2600 };
const AUTO_POOL = ['wave', 'pat', 'laugh', 'cheer', 'think', 'princess_pose', 'fanservice', 'tiptoe', 'sidestep', 'spin', 'surprised'];
// 无人打扰时的自发动作只挑轻的：抬手、发呆、摸头这类，幅度小、不闪屏。
// 高能的舞步/饭撒/欢呼留给用户主动触发或 AI 动作标记，避免待机时一直闹。
const AUTO_QUIET_POOL = ['think', 'pat', 'wave', 'bored', 'doze'];
const ZH = {
  idle: '待机', wave: '挥手', pat: '摸头', jump: '跳跃', laugh: '笑', cheer: '欢呼',
  groove: '节拍舞', princess_pose: '公主亮相', shy: '害羞', think: '思考', doze: '打盹',
  sleep: '睡觉', sad: '难过', cry: '哭', burst: '泪崩', angry: '生气',
  surprised: '惊讶', fanservice: '饭撒', spin: '半转身', sidestep: '闪身步',
  tiptoe: '小碎步', run: '小跑', drag: '被拎起', bored: '发呆',
};

function dpr() { return Math.max(1, Math.min(3, window.devicePixelRatio || 1)); }

function fitCanvas() {
  const r = dpr();
  canvas.width = Math.round(VIEW_W * r);
  canvas.height = Math.round(VIEW_H * r);
  ctx.setTransform(r, 0, 0, r, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
}

async function boot() {
  manifest = await fetch('assets/pet.json').then(r => r.json());
  CELL_W = Number(manifest.cell?.w) || VIEW_W;
  CELL_H = Number(manifest.cell?.h) || VIEW_H;
  fitCanvas();
  await ensureActionImage('idle');
  try { settings = await invoke('get_settings'); } catch (_) { settings = null; }
  try { aiKeyConfigured = await invoke('has_api_key'); } catch (_) { aiKeyConfigured = false; }
  setState('princess_pose');
  bubbleText('到！跳跳公主来啦～', 2200);
  scheduleAuto();
  scheduleRoam();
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

function ensureActionImage(name) {
  if (!manifest?.actions?.[name]) return Promise.resolve(null);
  if (actionImages.has(name)) return Promise.resolve(actionImages.get(name));
  if (actionLoading.has(name)) return actionLoading.get(name);
  const pending = loadImage(`assets/sprites/${name}.webp`).then((image) => {
    actionImages.set(name, image);
    actionLoading.delete(name);
    // Keep memory bounded. A strip at 24 frames still occupies about 3.8MB
    // uncompressed, so only retain the current handful of visited actions.
    while (actionImages.size > 4) {
      const candidate = [...actionImages.keys()].find(
        (name) => name !== state.name && name !== 'idle'
      );
      if (!candidate) break;
      actionImages.delete(candidate);
    }
    return image;
  }).catch((error) => {
    actionLoading.delete(name);
    throw error;
  });
  actionLoading.set(name, pending);
  return pending;
}

function currentActionImage() {
  return actionImages.get(state.name) || actionImages.get('idle');
}

function meta(name) {
  return (manifest && manifest.actions && manifest.actions[name]) || manifest.actions.idle;
}

function nextIdleFrame(frame, returning, total = 24) {
  // 待机是慢呼吸：顺着播完再从头接。旧实现播到 20 帧再往回退、然后跳回 0，
  // 那个回退会在待机时看起来"顿一下"，所以这里只做顺序循环。
  const count = Math.max(1, Number(total) || 24);
  return { frame: (frame + 1) % count, returning: false };
}

function setState(name) {
  const m = manifest.actions[name] ? name : 'idle';
  if (m === 'idle') flipX = false;   // 回到待机时撤销镜像，避免残留
  clearTimeout(returnTimer);
  returnTimer = null;
  state = { name: m, frame: 0, elapsed: 0, oneshot: !LOOPS.has(m), idleReturning: false };
  ensureActionImage(m).catch(() => {});
  if (m !== 'idle' && LOOPS.has(m)) {
    const hold = LOOP_HOLD[m] || 4000;
    returnTimer = setTimeout(() => {
      if (state.name === m) {
        setState('idle');
        scheduleAuto();
      }
    }, hold);
  }
}

function tick(ts) {
  const image = currentActionImage();
  if (!image) return;
  if (!tick.last) tick.last = ts;
  const dt = Math.min(80, ts - tick.last);
  tick.last = ts;

  const m = meta(state.name);
  const per = Math.max(20, m.durationMs / m.frames);
  state.elapsed += dt;
  while (state.elapsed >= per) {
    state.elapsed -= per;
    if (state.name === 'idle') {
      const next = nextIdleFrame(state.frame, state.idleReturning);
      state.frame = next.frame;
      state.idleReturning = next.returning;
    } else {
      state.frame += 1;
      if (state.frame >= m.frames) {
        if (state.oneshot) { setState('idle'); break; }
        state.frame = 0;
      }
    }
  }
  draw(m, image);
  requestAnimationFrame(tick);
}

function draw(m, image) {
  const sx = state.frame * CELL_W;
  ctx.clearRect(0, 0, VIEW_W, VIEW_H);
  if (flipX) {
    // 素材是正面朝镜头拍的，左右挪动时按方向做水平镜像，
    // 让侧倾/抬脚朝向和移动方向一致。
    ctx.save();
    ctx.translate(VIEW_W, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(image, sx, 0, CELL_W, CELL_H, 0, 0, VIEW_W, VIEW_H);
    ctx.restore();
    return;
  }
  ctx.drawImage(image, sx, 0, CELL_W, CELL_H, 0, 0, VIEW_W, VIEW_H);
}

// ── 指针交互：拖拽 / 单击摸头 / 双击跳跃 / 右键面板 ──
let pointer = null;
let dragging = false;
let clickTimer = null;
let dragSaveTimer = null;
let dragSafetyTimer = null;

function bindPointer() {
  const win = getCurrentWindow();
  let down = null;

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button === 2) return;
    clearTimeout(autoTimer);
    pointer = {
      x: e.screenX,
      y: e.screenY,
      lastX: e.screenX,
      lastY: e.screenY,
      button: e.button,
      nativeRequested: false,
    };
    down = { x: e.clientX, y: e.clientY, t: Date.now(), moved: false };
    dragging = false;
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!pointer || !down) return;
    const total = Math.abs(e.screenX - pointer.x) + Math.abs(e.screenY - pointer.y);
    if (!dragging && total > 6) {
      dragging = true;
      down.moved = true;
      setState('drag');
      pointer.nativeRequested = true;
      dragSaveTimer = setInterval(() => {
        invoke('save_position').catch(() => {});
      }, 900);
      dragSafetyTimer = setTimeout(() => {
        if (dragging) finishDrag();
      }, 30000);
      win.startDragging().catch(() => {
        pointer.nativeRequested = false;
      });
    }
    if (!dragging) return;
    if (pointer.nativeRequested) return;
    const dx = Math.round(e.screenX - pointer.lastX);
    const dy = Math.round(e.screenY - pointer.lastY);
    if (dx || dy) {
      pointer.lastX = e.screenX;
      pointer.lastY = e.screenY;
      invoke('window_move', { dx, dy }).catch(() => {});
    }
  });

  const finishPointer = () => {
    if (!pointer || !down) return;
    const quick = Date.now() - down.t < 260;
    const wasDragging = dragging;
    pointer = null;
    down = null;
    if (wasDragging) {
      finishDrag();
      return;
    }
    if (!quick) return;
    if (clickTimer) {
      clearTimeout(clickTimer);
      clickTimer = null;
      jump();
      return;
    }
    clickTimer = setTimeout(() => {
      clickTimer = null;
      pat();
    }, 290);
  };

  canvas.addEventListener('pointerup', finishPointer);
  canvas.addEventListener('pointercancel', finishPointer);
  // 焦点丢失时 pointerup 可能永远收不到，留下 pointer 会永久阻止漫游。
  window.addEventListener('blur', () => {
    if (pointer && !dragging) { pointer = null; down = null; }
  });

  document.addEventListener('contextmenu', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest('input, textarea, [contenteditable="true"]')) return;
    e.preventDefault();
  }, true);
  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (dragging) return;
    invoke('show_pet_menu').catch(() => openPanel('action'));
  });

  window.addEventListener('blur', () => {
    if (dragging) {
      invoke('save_position').catch(() => {});
      return;
    }
    pointer = null;
    down = null;
    dragging = false;
    scheduleAuto();
  });
}

function finishDrag() {
  clearInterval(dragSaveTimer);
  clearTimeout(dragSafetyTimer);
  dragSaveTimer = null;
  dragSafetyTimer = null;
  dragging = false;
  pointer = null;
  setState('idle');
  invoke('save_position').catch(() => {});
  scheduleAuto();
}

function pat() {
  setState('pat');
  reactBubble('摸头', ['嘿嘿……再摸一下下', '收到摸摸头！', '舒服～', '（蹭蹭）'], 3800);
  scheduleAuto();
}

function jump() {
  setState(manifest.actions.double_hop ? 'double_hop' : 'jump');
  reactBubble('点了一下并跳起来', ['跳！', '我在呢', '嗯哼～', '小跳一下！'], 3200);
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
    setState(r.action || 'surprised');
    scheduleAuto();
  });
  listen('scale-changed', () => { fitCanvas(); });
  listen('open-panel', (e) => openPanel(e.payload || 'action'));
  listen('settings-changed', (e) => {
    settings = e.payload || settings;
    scheduleAuto();
    scheduleRoam();
  });
  listen('api-key-changed', (e) => {
    aiKeyConfigured = e.payload === true;
    scheduleRoam();
  });
}

function openPanel(kind, topic) {
  if (kind === 'ai') {
    invoke('open_utility', { kind: 'chat', topic: topic || null }).catch(() => {
      invoke('open_panel', { kind: 'ai', topic: topic || null }).catch(() => {});
    });
    return;
  }
  invoke('open_panel', { kind: kind || 'action', topic: topic || null })
    .catch((error) => console.error('动作面板打开失败', error));
}

// All speech is rendered in the dedicated, taskbar-free speech window.
function bubbleText(text, ms, proactive = false) {
  if (!text) return '';
  invoke('show_speech', {
    text,
    topic: String(text),
    durationMs: ms || 3000,
    proactive,
  }).catch((error) => console.error('独立气泡显示失败', error));
  return text;
}

function cleanLine(text) {
  return String(text || '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\r/g, '')
    .split('\n').map((line) => line.trim()).filter(Boolean)[0]?.replace(/^[「“"']|[」”"']$/g, '').trim().slice(0, 40) || '';
}

// With AI configured, quick reactions are written in character; without a key
// the fixed lines stay instant and always available.
async function characterLine(action, fallback) {
  if (settings?.ai_enabled === false || !aiKeyConfigured) return '';
  try {
    const message = `这是桌面宠物的即时互动，不是用户发起的聊天。跳跳刚被${action}，她平时活泼、爱撒娇，是跳跳公主。请以她的口吻写一条不超过 20 个字的中文气泡，只输出气泡文字，不要引号、不要解释、不要反问。`;
    const reply = await invoke('ai_chat', {
      messages: [{ role: 'user', content: message, attachments: [] }],
      purpose: 'proactive',
    });
    return cleanLine(reply?.text);
  } catch (_) { return ''; }
}

function reactBubble(action, lines, ms) {
  const fallback = pick(lines);
  if (settings?.ai_enabled === false || !aiKeyConfigured) {
    bubbleText(fallback, ms);
    return;
  }
  // Show exactly one bubble: the in-character line when it arrives quickly,
  // otherwise the fixed line. A late AI answer is dropped instead of popping a
  // second bubble after the first one is gone.
  const slow = new Promise((resolve) => setTimeout(() => resolve(''), 2500));
  Promise.race([characterLine(action, fallback), slow])
    .then((text) => bubbleText(String(text || '').trim() || fallback, ms))
    .catch(() => bubbleText(fallback, ms));
}

function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

// ── 自动互动 ──
function scheduleAuto() {
  clearTimeout(autoTimer);
  const on = !settings || settings.auto_interact !== false;
  if (!on || settings?.hidden) return;
  const wait = getAutoDelayMs();
  autoTimer = setTimeout(() => {
    if (!isInteracting() && !proactiveBusy) {
      const name = pick(AUTO_QUIET_POOL.filter((item) => manifest.actions[item]) || AUTO_POOL);
      setState(name);
      proactiveBusy = true;
      // 大部分时候只做个安静的小动作，不说话，减少打扰。
      const talkChance = 0.35;
      const done = () => {
        proactiveBusy = false;
        // 动作本身已占掉一两秒，再歇满一轮间隔，别刚停就安排下一次
        scheduleAuto();
      };
      if (Math.random() > talkChance) { done(); return; }
      generateProactiveLine(name)
        .then((text) => bubbleText(text, 6500, true))
        .finally(done);
      return;
    }
    scheduleAuto();
  }, wait);
}

function getAutoDelayMs() {
  // 待机时不要太闹：默认 8 分钟起步，最少 5 分钟；随用户持续不互动逐轮拉长。
  const minutes = Math.max(5, Math.min(30, Number(settings?.proactive_minutes) || 8));
  const base = minutes * 60_000;
  const jitter = Math.random() * Math.min(base * 0.5, 180_000);
  return base + jitter;
}
function isInteracting() { return dragging || pointer !== null || document.hidden; }

// ── AI 驱动漫游 ──
let roamBusy = false;
let roamTimer = null;

function rlog(message) {
  invoke('log_client', { message: `roam ${message}` }).catch(() => {});
}

function scheduleRoam() {
  clearTimeout(roamTimer);
  if (!settings || settings.hidden || settings.ai_roam === false || settings.ai_enabled === false || !aiKeyConfigured) {
    rlog(`skip schedule (hidden=${!!settings?.hidden} roam=${settings?.ai_roam} ai=${settings?.ai_enabled} key=${aiKeyConfigured}) 60s 后重试`);
    // 以前这里直接 return，条件一旦在启动时没满足就再也不会重排；
    // 改成每分钟复查一次，等 Key 导入 / 设置保存后能自己恢复。
    roamTimer = setTimeout(scheduleRoam, 60_000);
    return;
  }
  const wait = 4 * 60_000 + Math.random() * 5 * 60_000;
  rlog(`next in ${Math.round(wait / 1000)}s`);
  roamTimer = setTimeout(() => {
    roamOnce().finally(scheduleRoam);
  }, wait);
}

function parseRoamPlan(text) {
  const raw = String(text || '').replace(/```[a-z]*/gi, '').trim();
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) { rlog(`roam parse: 没有 JSON -> ${raw.slice(0, 120)}`); return null; }
  try {
    const plan = JSON.parse(match[0]);
    const moveAlias = { 左: 'left', 右: 'right', 上: 'up', 下: 'down', 不动: 'none' };
    const actionAlias = { 跑: 'run', 小跑: 'run', 碎步: 'tiptoe', 小碎步: 'tiptoe', 闪身: 'sidestep', 闪: 'sidestep' };
    const moveRaw = String(plan.move || 'none').trim().toLowerCase();
    const actionRaw = String(plan.action || 'run').trim().toLowerCase();
    const move = ['left', 'right', 'up', 'down', 'none'].includes(moveRaw)
      ? moveRaw
      : (moveAlias[moveRaw] || 'none');
    const action = ['run', 'tiptoe', 'sidestep'].includes(actionRaw)
      ? actionRaw
      : (actionAlias[actionRaw] || 'run');
    const parsed = {
      move,
      distance: Math.max(40, Math.min(240, Math.round(Number(plan.distance) || 120))),
      action,
      say: cleanLine(plan.say).slice(0, 24),
    };
    rlog(`roam plan: move=${parsed.move} action=${parsed.action} distance=${parsed.distance}`);
    return parsed;
  } catch (error) {
    rlog(`roam parse: JSON 失败 -> ${String(error).slice(0, 80)} | ${raw.slice(0, 120)}`);
    return null;
  }
}

async function requestRoamPlan() {
  const prompt = [
    '桌面宠物自主漫游决策，不是用户发起的聊天。',
    '跳跳是活泼的跳跳公主，此刻可以决定是否在屏幕里挪一小段位置。',
    '只输出一个 JSON 对象，不要 Markdown、不要解释：',
    '{"move":"left|right|up|down|none","distance":40到240的整数,"action":"run|tiptoe|sidestep","say":"不超过18个字的中文或空字符串"}',
    '如果这会儿不适合移动，就返回 {"move":"none"}。',
  ].join('\n');
  const reply = await invoke('ai_chat', {
    messages: [{ role: 'user', content: prompt, attachments: [] }],
    purpose: 'proactive',
  });
  return parseRoamPlan(reply?.text);
}

async function performRoam(plan) {
  if (!plan || plan.move === 'none' || !manifest.actions[plan.action]) {
    rlog(`skip perform (plan=${JSON.stringify(plan)} hasAction=${!!manifest.actions[plan?.action]})`);
    return false;
  }
  const direction = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[plan.move];
  if (!direction) return false;
  rlog(`start ${plan.move} ${plan.action} ${plan.distance}px`);
  // 素材正面朝镜头，往左走时水平镜像，抬脚/侧倾才和方向一致。
  flipX = direction[0] < 0;
  setState(plan.action);
  const steps = 10;
  for (let step = 0; step < steps; step++) {
    try {
      await invoke('window_move', {
        dx: direction[0] * plan.distance / steps,
        dy: direction[1] * plan.distance / steps,
      });
    } catch (error) {
      rlog(`window_move 失败: ${String(error?.message || error).slice(0, 80)}`);
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 45));
  }
  invoke('save_position').catch(() => {});
  if (plan.say) bubbleText(plan.say, 4200);
  rlog('done');
  setTimeout(() => {
    flipX = false;
    setState('idle');
  }, 600);
  return true;
}

async function roamOnce() {
  if (roamBusy) { rlog('skip busy'); return false; }
  if (dragging) { rlog('skip dragging'); return false; }
  if (pointer !== null) { rlog('skip pointer held'); return false; }
  if (!settings || settings.hidden || settings.ai_roam === false || settings.ai_enabled === false || !aiKeyConfigured) {
    rlog('skip gating');
    return false;
  }
  roamBusy = true;
  try {
    const plan = await requestRoamPlan();
    return await performRoam(plan);
  } catch (error) {
    rlog(`roamOnce 异常: ${String(error?.message || error).slice(0, 120)}`);
    return false;
  } finally {
    roamBusy = false;
  }
}

function autoLine(name) {
  const lines = {
    wave: ['路过一下，看看你在忙什么。', '嗨，ee99！'],
    pat: ['今天也辛苦啦。', '摸到自己也算摸头吗？'],
    laugh: ['刚刚想到一个好玩的节拍。', '嘿嘿～'],
    cheer: ['跳跳给你一个超大的赞！', '完成一点也很厉害。'],
    think: ['让我想想这个节奏……', '这个动作要卡准拍子。'],
    princess_pose: ['公主今天也认真营业。', '这个角度好看吗？'],
    fanservice: ['看到你啦！这是专门给你的饭撒。', '接住今天的爱心回应！'],
    tiptoe: ['小碎步，路过～', '脚尖轻轻点两下。'],
    sidestep: ['闪！哈哈，没抓到。', '换个位置陪你。'],
    spin: ['转一圈，心情也转晴。', '看我的公主转身。'],
    surprised: ['哦买噶使！', '突然想到一件事！'],
  };
  return pick(lines[name] || ['跳跳在这里陪你。']);
}

async function generateProactiveLine(action) {
  if (settings?.ai_enabled === false || !aiKeyConfigured) return autoLine(action);
  try {
    const context = await invoke('get_desktop_context');
    const category = context.category ? `前台软件类别：${context.category}。` : '';
    const actionName = ZH[action] || '陪伴动作';
    const message = `这是桌面主动陪伴，不是用户发起的聊天。当前电脑使用情境：${context.activity}。${category}跳跳此刻正在${actionName}。请只根据这些已知信息写一条个性化桌面气泡，不要声称看到屏幕内容、窗口标题、文件、输入或具体任务。内容自然、低打扰，最多两句，不反问，也不要套用固定问候。`;
    const reply = await invoke('ai_chat', {
      messages: [{ role: 'user', content: message, attachments: [] }],
      purpose: 'proactive',
    });
    return String(reply?.text || '').trim() || autoLine(action);
  } catch (_) {
    return autoLine(action);
  }
}

// ── 供面板调用的最小接口 ──
window.__pet = {
  play(name, text) {
    if (manifest.actions[name]) { setState(name); if (text) bubbleText(text, 6000); scheduleAuto(); }
  },
  list() { return manifest ? manifest.order.map(id => ({ id, zh: ZH[id] || id })) : []; },
  state() { return { ...state, dragging }; },
  nextIdleFrame,
  generateProactiveLine,
  roamOnce,
  parseRoamPlan,
  refreshSettings() { invoke('get_settings').then(s => { settings = s; scheduleAuto(); }); },
};

boot().catch((e) => {
  console.error('跳跳桌宠启动失败', e);
});
