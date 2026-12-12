const { invoke, listen } = window.tiaotiao;
// 跳跳公主 · 桌宠主窗口（Canvas 逐帧播放 + 交互 + AI 气泡）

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
let animationRequest = 0;
let lastTick = null;
let painted = null;

const LOOPS = new Set(['idle', 'run', 'spin', 'groove', 'sleep', 'doze', 'drag', 'tiptoe', 'sidestep']);
const LOOP_HOLD = { run: 4200, spin: 3000, groove: 5200, sleep: 12000, doze: 9000, drag: 4000, tiptoe: 5000, sidestep: 2600 };
// 无人打扰时的自发动作：大部分是轻动作（抬手、发呆、摸头），偶尔来一个高能动作。
// 高能动作只占少数，保证"有动有静"，但不再只剩五个动作循环。
const AUTO_QUIET_POOL = ['think', 'pat', 'wave', 'bored', 'doze', 'shy', 'princess_pose', 'sidestep', 'tiptoe'];
const AUTO_LIVELY_POOL = ['laugh', 'cheer', 'groove', 'spin', 'fanservice', 'surprised', 'jump'];
const LIVELY_CHANCE = 0.25;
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
  painted = null;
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
  updateAnimationVisibility();
  document.addEventListener('visibilitychange', updateAnimationVisibility);
  window.addEventListener('resize', fitCanvas);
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
  const cached = actionImages.get(name);
  if (cached) {
    actionImages.delete(name);
    actionImages.set(name, cached);
    return Promise.resolve(cached);
  }
  if (actionLoading.has(name)) return actionLoading.get(name);
  const pending = loadImage(`assets/sprites/${name}.webp`).then((image) => {
    actionImages.set(name, image);
    actionLoading.delete(name);
    // A decoded strip spans about 15 MB. Keep idle, the current action and one recent strip.
    while (actionImages.size > 3) {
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

function updateAnimationVisibility() {
  if (settings?.hidden || document.hidden) {
    if (animationRequest) cancelAnimationFrame(animationRequest);
    animationRequest = 0;
    lastTick = null;
  } else if (!animationRequest) {
    animationRequest = requestAnimationFrame(tick);
  }
}

function tick(ts) {
  const dt = lastTick === null ? 0 : Math.min(80, ts - lastTick);
  lastTick = ts;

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
  const image = actionImages.get(state.name);
  if (image && (painted?.image !== image || painted.frame !== state.frame || painted.flipX !== flipX)) {
    draw(image);
    painted = { image, frame: state.frame, flipX };
  }
  animationRequest = requestAnimationFrame(tick);
}

function draw(image) {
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
let dragSafetyTimer = null;

function bindPointer() {
  let down = null;

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button === 2) return;
    clearTimeout(autoTimer);
    pointer = {
      x: e.screenX,
      y: e.screenY,
    };
    down = Date.now();
    dragging = false;
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!pointer || !down) return;
    const total = Math.abs(e.screenX - pointer.x) + Math.abs(e.screenY - pointer.y);
    if (!dragging && total > 4) {
      dragging = true;
      setState('drag');
      // 拖拽循环跑在主进程：它直接读鼠标位置，不再为每一次 pointermove 排队等 IPC。
      invoke('drag_begin').catch(() => {});
      dragSafetyTimer = setTimeout(() => {
        if (dragging) finishDrag();
      }, 30000);
    }
  });

  const finishPointer = () => {
    if (!pointer || !down) return;
    const quick = Date.now() - down < 260;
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
    if (dragging) return;
    pointer = null;
    down = null;
    dragging = false;
    scheduleAuto();
  });
}

function finishDrag() {
  clearTimeout(dragSafetyTimer);
  dragSafetyTimer = null;
  dragging = false;
  pointer = null;
  invoke('drag_end').catch(() => {});
  setState('idle');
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
  listen('settings-changed', (e) => {
    settings = e.payload || settings;
    updateAnimationVisibility();
    scheduleAuto();
    scheduleRoam();
  });
  listen('api-key-changed', (e) => {
    aiKeyConfigured = e.payload === true;
    scheduleRoam();
  });
}

function openPanel(kind) {
  invoke('open_panel', { kind })
    .catch((error) => console.error('动作面板打开失败', error));
}

// All speech is rendered in the dedicated, taskbar-free speech window.
function bubbleText(text, ms, proactive = false, generation) {
  if (!text) return '';
  invoke('show_speech', {
    text,
    topic: String(text),
    durationMs: ms || 3000,
    proactive, generation,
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
async function characterLine(action) {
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
  Promise.race([characterLine(action), slow])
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
  autoTimer = setTimeout(async () => {
    const generation = await invoke('auto_generation').catch(() => null);
    if (generation === null) { scheduleAuto(); return; }
    if (!isInteracting() && !proactiveBusy) {
      const lively = Math.random() < LIVELY_CHANCE;
      const pool = (lively ? AUTO_LIVELY_POOL : AUTO_QUIET_POOL).filter((item) => manifest.actions[item]);
      const name = pick(pool.length ? pool : AUTO_QUIET_POOL);
      setState(name);
      proactiveBusy = true;
      const done = () => {
        proactiveBusy = false;
        // 动作本身已占掉一两秒，再歇满一轮间隔，别刚停就安排下一次
        scheduleAuto();
      };
      // 说话按"主动互动间隔"单独限流：动作可以勤一点，气泡不要跟着变密。
      if (!proactiveDue()) { done(); return; }
      lastProactiveAt = Date.now();
      generateProactiveLine(name)
        .then((text) => bubbleText(text, 6500, true, generation))
        .finally(done);
      return;
    }
    scheduleAuto();
  }, wait);
}

let lastProactiveAt = 0;

function proactiveDue() {
  const minutes = Math.max(2, Math.min(30, Number(settings?.proactive_minutes) || 3));
  return Date.now() - lastProactiveAt >= minutes * 60_000;
}

function getAutoDelayMs() {
  // 自发动作 50–120 秒一次：比"五分钟才动一下"有生气，也不至于一直闹。
  // 主动说话的节奏由 proactive_minutes 控制，两者解耦。
  return 50_000 + Math.random() * 70_000;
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

let roamHistory = [];

function spaceAround(bounds) {
  if (!bounds || !bounds.work) return null;
  const work = bounds.work;
  return {
    left: Math.max(0, Math.round(bounds.x - work.x)),
    right: Math.max(0, Math.round(work.x + work.width - (bounds.x + bounds.width))),
    up: Math.max(0, Math.round(bounds.y - work.y)),
    down: Math.max(0, Math.round(work.y + work.height - (bounds.y + bounds.height))),
  };
}

function freerDirection(current, space) {
  const opposite = { left: 'right', right: 'left', up: 'down', down: 'up' }[current];
  if (opposite && space[opposite] > space[current]) return opposite;
  return ['left', 'right', 'up', 'down'].reduce((best, key) => (space[key] > space[best] ? key : best), 'left');
}

// 之前这里只把「方向」当字符串用：模型不知道角色在哪、两边还剩多少空间，
// 于是它经常返回 right，角色贴着右边越走越像"只会往右跑"。
// 现在把屏幕余量喂给模型，再在本地按可用空间把方向与距离校一遍。
function constrainPlan(parsed, space) {
  if (!space) return parsed;
  const dirs = ['left', 'right', 'up', 'down'];
  if (parsed.move !== 'none') {
    if (!dirs.includes(parsed.move) || space[parsed.move] < 48) {
      parsed.move = freerDirection(dirs.includes(parsed.move) ? parsed.move : 'left', space);
    }
    // 连续两次同向就换到另一侧有空间的方向，避免"一直往右贴边"。
    const recent = roamHistory.slice(-2);
    if (recent.length === 2 && recent.every((item) => item === parsed.move)) {
      const alt = dirs.filter((dir) => dir !== parsed.move && space[dir] >= 60);
      if (alt.length) parsed.move = pick(alt);
    }
    parsed.distance = Math.min(parsed.distance, Math.max(40, space[parsed.move] - 6));
  }
  roamHistory.push(parsed.move);
  if (roamHistory.length > 4) roamHistory = roamHistory.slice(-4);
  return parsed;
}

function parseRoamPlan(text, space = null) {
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
      say: typeof plan.say === 'string' && !/[{}`]|\[action:/i.test(plan.say) ? cleanLine(plan.say).slice(0, 24) : '',
    };
    rlog(`roam plan: move=${parsed.move} action=${parsed.action} distance=${parsed.distance}`);
    return constrainPlan(parsed, space);
  } catch (error) {
    rlog(`roam parse: JSON 失败 -> ${String(error).slice(0, 80)} | ${raw.slice(0, 120)}`);
    return null;
  }
}

async function requestRoamPlan() {
  const bounds = await invoke('get_pet_bounds').catch(() => null);
  const space = spaceAround(bounds);
  const lines = [
    '桌面宠物自主漫游决策，不是用户发起的聊天。',
    '跳跳是活泼的跳跳公主，此刻可以决定是否在屏幕里挪一小段位置。',
  ];
  if (space) {
    lines.push(
      `屏幕可用区域：横向 ${bounds.work.x}–${bounds.work.x + bounds.work.width}，纵向 ${bounds.work.y}–${bounds.work.y + bounds.work.height}。`,
      `跳跳当前位置 x=${Math.round(bounds.x)}, y=${Math.round(bounds.y)}，窗口 ${bounds.width}×${bounds.height}。`,
      `四边剩余空间：左 ${space.left}px、右 ${space.right}px、上 ${space.up}px、下 ${space.down}px。`,
      '只能朝空间足够的方向走，distance 不得超过该方向的剩余空间；左右两侧要轮换，不要一直往同一侧贴边。',
    );
  }
  const last = roamHistory[roamHistory.length - 1];
  if (last) lines.push(`上一次移动方向是 ${last}，这次换一个方向。`);
  lines.push(
    '只输出一个 JSON 对象，不要 Markdown、不要解释：',
    '{"move":"left|right|up|down|none","distance":40到200的整数,"action":"run|tiptoe|sidestep","say":"走完后说的一句俏皮短话，18字内，不提方向或坐标"}',
    '如果这会儿不适合移动，就返回 {"move":"none"}。',
  );
  const reply = await invoke('ai_chat', {
    messages: [{ role: 'user', content: lines.join('\n') }],
    attachments: [],
    purpose: 'roam',
  });
  return parseRoamPlan(reply?.text, space);
}

async function performRoam(plan, generation) {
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
  // 走慢一点：16 步 × 55ms ≈ 0.9 秒走完全程，小跑不再像被弹出去。
  const steps = 16;
  let completed = false;
  for (let step = 0; step < steps; step++) {
    if (dragging || settings.hidden || settings.ai_roam === false || settings.ai_enabled === false) break;
    try {
      const position = await invoke('window_move', {
        generation,
        dx: direction[0] * plan.distance / steps,
        dy: direction[1] * plan.distance / steps,
      });
      if (position === false) break;
    } catch (error) {
      rlog(`window_move 失败: ${String(error?.message || error).slice(0, 80)}`);
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 55));
    completed = step === steps - 1;
  }
  invoke('save_position').catch(() => {});
  if (completed && !dragging && !settings.hidden && settings.ai_roam !== false && settings.ai_enabled !== false) {
    lastProactiveAt = Date.now();
    bubbleText(plan.say || autoLine(plan.action), 4200, true, generation);
  }
  rlog('done');
  setTimeout(() => {
    flipX = false;
    if (state.name === plan.action) setState('idle');
  }, 600);
  return completed;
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
    const generation = await invoke('auto_generation');
    if (generation === null) return false;
    const plan = await requestRoamPlan();
    if (await invoke('auto_generation') !== generation) return false;
    return await performRoam(plan, generation);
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
  spaceAround,
};

boot().catch((e) => {
  console.error('跳跳桌宠启动失败', e);
});
