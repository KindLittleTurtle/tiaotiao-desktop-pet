// 跳跳公主 · 面板窗口逻辑（动作库 / 日程 / AI 对话 / 设置 / 更新）
const { invoke } = window.__TAURI__.core;
const { getCurrentWindow } = window.__TAURI__.window;

const $ = (id) => document.getElementById(id);
const win = getCurrentWindow();

const ZH = {
  idle: '待机', wave: '挥手', pat: '摸头', jump: '跳跃', laugh: '笑', cheer: '欢呼',
  groove: '摇摆', princess_pose: '公主礼', shy: '害羞', think: '思考', doze: '打盹',
  sleep: '睡觉', sad: '难过', cry: '哭', burst: '泪崩', angry: '生气',
  surprised: '惊讶', fanservice: '献礼', spin: '半转身', sidestep: '侧步',
  tiptoe: '踮脚', run: '小跑', drag: '被拎起', bored: '发呆',
};

let manifest = null;
let settings = null;
let updateUrl = '';
let updateSha = '';
let chatHistory = [];

// ── 标签切换 ──
function setTab(name) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('on', t.dataset.tab === name));
  document.querySelectorAll('.pane').forEach(p => p.classList.toggle('on', p.id === 'pane-' + name));
  if (name === 'schedule') loadReminders();
  if (name === 'ai') refreshAiHint();
  if (name === 'settings') fillSettings();
}
window.__setKind = (kind) => setTab(kind || 'action');

document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => setTab(t.dataset.tab)));
$('close').addEventListener('click', () => win.close());
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') win.close(); });

// ── 初始化 ──
async function boot() {
  const qs = new URLSearchParams(location.search);
  manifest = await fetch('assets/pet.json').then(r => r.json());
  renderActions();
  try { settings = await invoke('get_settings'); } catch (_) {}
  $('ver').textContent = 'v' + await invoke('app_version');
  $('aboutVer').textContent = await invoke('app_version');
  fillSettings();
  refreshKeyTip();
  refreshAiHint();
  loadReminders();
  setTab(qs.get('kind') || 'action');
}

// ── 动作库 ──
function renderActions() {
  const grid = $('actionGrid');
  const k = 0.25;                       // 缩略图：单格 48×52
  grid.innerHTML = '';
  for (const id of manifest.order) {
    const m = manifest.actions[id];
    const el = document.createElement('div');
    el.className = 'act';
    el.title = `${id}（${m.frames} 帧 / ${(m.durationMs / 1000).toFixed(1)}s）`;
    const thumb = document.createElement('div');
    thumb.style.cssText = [
      'height:52px',
      `background-image:url('assets/spritesheet.webp')`,
      `background-size:${(24 * 192 * k).toFixed(1)}px ${(24 * 208 * k).toFixed(1)}px`,
      `background-position:-${(0 * 192 * k).toFixed(1)}px -${(m.row * 208 * k).toFixed(1)}px`,
      'background-repeat:no-repeat',
    ].join(';');
    const zh = document.createElement('span'); zh.textContent = ZH[id] || id;
    const en = document.createElement('div'); en.className = 'en'; en.textContent = id;
    el.append(thumb, zh, en);
    el.addEventListener('click', async () => {
      await invoke('play_action', { action: id }).catch(() => {});
    });
    grid.appendChild(el);
  }
}

$('scaleRange').addEventListener('input', async (e) => {
  const v = Number(e.target.value);
  $('scaleVal').textContent = v.toFixed(2) + '×';
  await invoke('set_scale', { scale: v }).catch(() => {});
});

$('btnHide').addEventListener('click', () => invoke('hide_pet').catch(() => {}));
$('btnQuit').addEventListener('click', () => invoke('quit_app').catch(() => {}));

// ── 日程 ──
async function loadReminders() {
  let list = [];
  try { list = await invoke('list_reminders'); } catch (_) {}
  const box = $('rmList');
  box.innerHTML = '';
  if (!list.length) { box.innerHTML = '<div class="hint">还没有提醒。</div>'; return; }
  for (const r of list) {
    const el = document.createElement('div');
    el.className = 'item' + (r.enabled ? '' : ' off');
    const when = new Date(r.at);
    const txt = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}:${pad(when.getMinutes())}`;
    el.innerHTML = `<div class="grow"><div>${esc(r.text)}</div><div class="t">${txt}${r.daily ? ' · 每天' : ''}</div></div>`;
    const del = document.createElement('button');
    del.className = 'btn danger'; del.textContent = '删除';
    del.addEventListener('click', async () => { await invoke('remove_reminder', { id: r.id }).catch(() => {}); loadReminders(); });
    el.appendChild(del);
    box.appendChild(el);
  }
}
const pad = (n) => String(n).padStart(2, '0');
const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

$('rmAdd').addEventListener('click', async () => {
  const text = $('rmText').value.trim();
  const at = $('rmAt').value;
  if (!text) { $('rmTip').textContent = '写点什么吧'; return; }
  if (!at) { $('rmTip').textContent = '选个时间'; return; }
  const iso = new Date(at).toISOString();
  try {
    await invoke('add_reminder', { text, at: iso, daily: $('rmDaily').checked });
    $('rmTip').textContent = '已添加';
    $('rmText').value = '';
    loadReminders();
    setTimeout(() => { $('rmTip').textContent = ''; }, 1800);
  } catch (e) { $('rmTip').textContent = String(e); }
});

// ── AI 对话 ──
function refreshAiHint() {
  const enabled = settings ? settings.ai_enabled !== false : true;
  $('aiHint').textContent = enabled
    ? '对话会发到你在设置里填的接口；API Key 只保存在本机。'
    : 'AI 对话未启用：到「设置」里打开开关并填写 API Key。';
}

$('aiSend').addEventListener('click', sendChat);
$('aiInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); }
});
$('aiClear').addEventListener('click', () => {
  chatHistory = [];
  $('msgs').innerHTML = '<div class="msg bot">我是跳跳，今天想聊点什么呀？</div>';
});

function addMsg(role, text) {
  const el = document.createElement('div');
  el.className = 'msg ' + (role === 'user' ? 'me' : 'bot');
  el.textContent = text;
  $('msgs').appendChild(el);
  $('msgs').scrollTop = $('msgs').scrollHeight;
  return el;
}

async function sendChat() {
  const input = $('aiInput');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  addMsg('user', text);
  chatHistory.push({ role: 'user', content: text });
  const wait = addMsg('assistant', '…');
  $('aiSend').disabled = true;
  try {
    const reply = await invoke('ai_chat', { messages: chatHistory });
    wait.textContent = reply.text || '（没说话）';
    chatHistory.push({ role: 'assistant', content: reply.text || '' });
    if (reply.action) {
      const m = manifest.actions[reply.action] ? (ZH[reply.action] || reply.action) : '';
      if (m) { const tip = document.createElement('div'); tip.className = 'hint'; tip.textContent = `（跳跳做了一次「${m}」）`; $('msgs').appendChild(tip); }
    }
  } catch (e) {
    wait.textContent = '出错了：' + String(e);
    wait.classList.add('err');
  } finally {
    $('aiSend').disabled = false;
    $('msgs').scrollTop = $('msgs').scrollHeight;
  }
}

// ── 设置 ──
function fillSettings() {
  if (!settings) return;
  $('setAiEnabled').checked = settings.ai_enabled !== false;
  $('setBaseUrl').value = settings.ai_base_url || '';
  $('setModel').value = settings.ai_model || '';
  $('setNick').value = settings.nick || '';
  $('setCall').value = settings.user_call || '';
  $('setAuto').checked = settings.auto_interact !== false;
  $('setTop').checked = settings.always_on_top !== false;
  $('setRepo').value = settings.update_repo || '';
  $('aboutRepo').textContent = settings.update_repo || '（未设置）';
  const sc = settings.scale || 1;
  $('scaleRange').value = sc;
  $('scaleVal').textContent = Number(sc).toFixed(2) + '×';
}

async function saveSettings(patch) {
  settings = Object.assign({}, settings || {}, patch);
  await invoke('save_settings', { settings });
  return settings;
}

$('btnSaveAll').addEventListener('click', async () => {
  try {
    await saveSettings({
      ai_enabled: $('setAiEnabled').checked,
      ai_base_url: $('setBaseUrl').value.trim(),
      ai_model: $('setModel').value.trim(),
      nick: $('setNick').value.trim(),
      user_call: $('setCall').value.trim(),
      auto_interact: $('setAuto').checked,
      always_on_top: $('setTop').checked,
    });
    await invoke('set_always_on_top', { on: $('setTop').checked }).catch(() => {});
    $('saveTip').textContent = '已保存';
    refreshAiHint();
    setTimeout(() => { $('saveTip').textContent = ''; }, 1800);
  } catch (e) { $('saveTip').textContent = String(e); }
});

$('btnSaveKey').addEventListener('click', async () => {
  const key = $('setKey').value.trim();
  if (!key) { $('keyTip').textContent = '先填 Key'; return; }
  try {
    await invoke('save_api_key', { key });
    $('setKey').value = '';
    $('keyTip').textContent = '已保存（本机明文，仅当前用户可读）';
    refreshKeyTip();
  } catch (e) { $('keyTip').textContent = String(e); }
});

async function refreshKeyTip() {
  try {
    const has = await invoke('has_api_key');
    $('keyTip').textContent = has ? '已保存 API Key' : '还没有保存 Key';
  } catch (_) {}
}

// ── 更新 ──
$('btnSaveRepo').addEventListener('click', async () => {
  await saveSettings({ update_repo: $('setRepo').value.trim() });
  $('aboutRepo').textContent = $('setRepo').value.trim() || '（未设置）';
  $('updTip').textContent = '更新仓库已保存';
});

$('btnCheck').addEventListener('click', async () => {
  $('updTip').textContent = '检查中…';
  try {
    const r = await invoke('check_update');
    if (r.has_update) {
      $('updTip').textContent = `发现新版本 ${r.latest}（当前 ${r.current}）`;
      updateUrl = r.url || ''; updateSha = r.sha256 || '';
      $('btnDownload').disabled = !updateUrl;
    } else {
      $('updTip').textContent = `已是最新版本（${r.current}）`;
      $('btnDownload').disabled = true;
    }
  } catch (e) { $('updTip').textContent = String(e); }
});

$('btnDownload').addEventListener('click', async () => {
  $('updTip').textContent = '下载中…';
  $('btnDownload').disabled = true;
  try {
    const info = await invoke('download_update', { url: updateUrl, expectedSha256: updateSha });
    $('updTip').textContent = `已下载并通过校验：${info.path}`;
    $('btnInstall').disabled = !info.path;
    $('btnInstall').dataset.path = info.path;
  } catch (e) {
    $('updTip').textContent = String(e);
    $('btnDownload').disabled = false;
  }
});

$('btnInstall').addEventListener('click', async () => {
  const path = $('btnInstall').dataset.path;
  if (!path) return;
  try { await invoke('run_installer', { path }); $('updTip').textContent = '已启动安装包'; }
  catch (e) { $('updTip').textContent = String(e); }
});

boot().catch((e) => { document.body.innerHTML = `<div class="hint">面板加载失败：${e}</div>`; });
