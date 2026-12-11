// 跳跳公主 · 面板窗口逻辑（动作库 / 日程 / AI 对话 / 设置 / 更新）
const { invoke } = window.__TAURI__.core;
const { getCurrentWindow } = window.__TAURI__.window;
const { listen } = window.__TAURI__.event;

const $ = (id) => document.getElementById(id);
const win = getCurrentWindow();

const ZH = {
  idle: '待机', wave: '挥手', pat: '摸头', jump: '跳跃', laugh: '笑', cheer: '欢呼',
  groove: '节拍舞', princess_pose: '公主亮相', shy: '害羞', think: '思考', doze: '打盹',
  sleep: '睡觉', sad: '难过', cry: '哭', burst: '泪崩', angry: '生气',
  surprised: '惊讶', fanservice: '饭撒', spin: '半转身', sidestep: '闪身步',
  tiptoe: '小碎步', run: '小跑', drag: '被拎起', bored: '发呆',
};
const ACTION_GROUPS = {
  stage: ['princess_pose', 'fanservice', 'groove', 'spin', 'cheer'],
  dance: ['tiptoe', 'sidestep', 'run', 'jump'],
  emotion: ['laugh', 'shy', 'surprised', 'angry', 'sad', 'cry', 'burst', 'bored', 'doze'],
  daily: ['idle', 'wave', 'pat', 'sleep', 'think', 'drag'],
};
const GROUP_OF = Object.fromEntries(
  Object.entries(ACTION_GROUPS).flatMap(([group, actions]) => actions.map((id) => [id, group]))
);

let manifest = null;
let thumbnailSheet = null;
let settings = null;
let updateMirrors = [];
let updateSha = '';
let chatHistory = [];
let activeFilter = 'all';

function parseTokenCount(value, fallback = 0) {
  const text = String(value ?? '').trim().replace(/[,_\s]/g, '');
  const match = text.match(/^(\d+(?:\.\d+)?)([kKmM])?$/);
  if (!match) return fallback;
  const unit = match[2]?.toUpperCase();
  const multiplier = unit === 'M' ? 1024 * 1024 : unit === 'K' ? 1024 : 1;
  return Math.max(0, Math.round(Number(match[1]) * multiplier));
}

function formatTokenCount(value) {
  const count = Number(value) || 0;
  if (count >= 1024 * 1024 && count % (1024 * 1024) === 0) return `${count / (1024 * 1024)}M`;
  if (count >= 1024 && count % 1024 === 0) return `${count / 1024}K`;
  return String(count);
}

// ── 标签切换 ──
function setTab(name) {
  document.querySelectorAll('.tab').forEach(t => {
    const on = t.dataset.tab === name;
    t.classList.toggle('on', on);
    t.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('.pane').forEach(p => p.classList.toggle('on', p.id === 'pane-' + name));
  if (name === 'schedule') loadReminders();
  if (name === 'ai') refreshAiHint();
  if (name === 'settings') fillSettings();
}
window.__setKind = (kind) => setTab(kind || 'action');

document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => setTab(t.dataset.tab)));
$('close').addEventListener('click', () => win.hide());
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') win.hide(); });
document.querySelectorAll('[data-prompt]').forEach(button => {
  button.addEventListener('click', () => {
    $('aiInput').value = button.dataset.prompt || '';
    $('aiInput').focus();
  });
});
document.querySelectorAll('.filter').forEach(button => {
  button.addEventListener('click', () => {
    activeFilter = button.dataset.filter || 'all';
    document.querySelectorAll('.filter').forEach(item => item.classList.toggle('on', item === button));
    document.querySelectorAll('.act').forEach(card => {
      card.hidden = activeFilter !== 'all' && card.dataset.category !== activeFilter;
    });
  });
});

// ── 初始化 ──
async function boot() {
  const qs = new URLSearchParams(location.search);
  manifest = await fetch('assets/pet.json').then(r => r.json());
  thumbnailSheet = await loadImage('assets/thumbnails.webp').catch(() => null);
  renderActions();
  renderCharacterArt();
  try { settings = await invoke('get_settings'); } catch (_) {}
  $('ver').textContent = 'v' + await invoke('app_version');
  $('aboutVer').textContent = await invoke('app_version');
  fillSettings();
  refreshKeyTip();
  refreshAiHint();
  loadReminders();
  await listen('panel-tab', (event) => setTab(String(event.payload || 'action')));
  let initialTab = qs.get('kind') || 'action';
  try {
    const pendingTab = await invoke('take_panel_tab');
    if (pendingTab) initialTab = String(pendingTab);
  } catch (_) {}
  setTab(initialTab);
  await listen('chat-topic', (event) => {
    setTab('ai');
    const topic = String(event.payload || '').trim().slice(0, 2000);
    if (topic) {
      const last = chatHistory[chatHistory.length - 1];
      if (!(last?.role === 'assistant' && last.content === topic)) {
        chatHistory.push({ role: 'assistant', content: topic });
        if (chatHistory.length > 16) chatHistory = chatHistory.slice(-16);
        addMsg('assistant', topic);
      }
    }
    $('aiInput').value = '';
    $('aiInput').focus();
  });
  await listen('preferences-changed', loadPreferences);
  await loadPreferences();
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = src;
  });
}

// ── 动作库 ──
function renderActions() {
  const grid = $('actionGrid');
  grid.innerHTML = '';
  const cellW = Number(manifest.cell.w) || 192;
  const cellH = Number(manifest.cell.h) || 208;
  for (const [index, id] of manifest.order.entries()) {
    const m = manifest.actions[id];
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'act';
    el.dataset.action = id;
    el.dataset.category = GROUP_OF[id] || 'daily';
    el.title = `${id}（${m.frames} 帧 / ${(m.durationMs / 1000).toFixed(1)}s）`;
    const thumb = document.createElement('canvas');
    thumb.className = 'act-visual';
    thumb.width = 192;
    thumb.height = 208;
    if (thumbnailSheet) {
      thumb.getContext('2d').drawImage(
        thumbnailSheet, index * cellW, 0, cellW, cellH, 0, 0, 192, 208
      );
    }
    const category = document.createElement('span');
    category.className = 'category';
    const zh = document.createElement('span'); zh.className = 'label'; zh.textContent = ZH[id] || id;
    const en = document.createElement('div'); en.className = 'en'; en.textContent = id;
    el.append(thumb, category, zh, en);
    el.addEventListener('click', async () => {
      document.querySelectorAll('.act').forEach(card => card.classList.toggle('active', card === el));
      $('currentAction').textContent = `当前：${ZH[id] || id}`;
      await invoke('play_action', { action: id }).catch(() => {});
    });
    grid.appendChild(el);
  }
  $('actionCount').textContent = `${manifest.order.length} ACTIONS`;
}

function renderCharacterArt() {
  for (const id of ['heroAvatar', 'aboutAvatar']) {
    const el = $(id);
    if (!el) continue;
    el.style.backgroundImage = 'url("assets/avatar.webp")';
    el.style.backgroundSize = 'contain';
    el.style.backgroundPosition = 'center';
    el.style.backgroundRepeat = 'no-repeat';
  }
}

$('scaleRange').addEventListener('input', async (e) => {
  const v = Number(e.target.value);
  $('scaleVal').textContent = v + '%';
  await invoke('set_scale', { scale: v / 100 }).catch(() => {});
});

$('btnHide').addEventListener('click', async () => {
  try {
    await invoke('hide_pet');
    await win.hide();
  } catch (error) {
    $('status').textContent = `收起失败：${error}`;
  }
});
$('btnQuit').addEventListener('click', () => invoke('quit_app').catch(() => {}));
$('btnRandom').addEventListener('click', () => {
  const pool = ['princess_pose', 'fanservice', 'tiptoe', 'sidestep', 'groove', 'spin', 'cheer', 'wave'];
  const id = pool[Math.floor(Math.random() * pool.length)];
  invoke('play_action', { action: id }).catch(() => {});
  $('currentAction').textContent = `当前：${ZH[id] || id}`;
  document.querySelectorAll('.act').forEach(card => card.classList.toggle('active', card.dataset.action === id));
});
$('btnChat').addEventListener('click', () => {
  invoke('open_utility', { kind: 'chat', topic: null }).catch(() => setTab('ai'));
});
$('aiOpenWindow').addEventListener('click', () => {
  invoke('open_utility', { kind: 'chat', topic: null }).catch(() => {});
});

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
    const repeat = ({ none: '不重复', daily: '每天', weekdays: '工作日', weekly: '每周' })[r.repeat] || (r.daily ? '每天' : '不重复');
    el.innerHTML = `<div class="grow"><div>${esc(r.text)}</div><div class="t">${txt} · ${repeat}</div></div>`;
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
    await invoke('add_schedule', {
      title: text,
      at: iso,
      repeat: $('rmRepeat').value,
      leadMinutes: Number($('rmLead').value) || 0,
      action: $('rmAction').value,
    });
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
    ? '回复由 AI 生成，可能不准确；对话会发到你配置的接口，且只在本次运行内保留。'
    : '回复由 AI 生成；当前未启用。到「设置」里打开开关并填写 API Key。';
}

function refreshBudgetHint() {
  const context = parseTokenCount($('setContextTokens').value, 0);
  const output = parseTokenCount($('setMaxOutputTokens').value, 0);
  const input = Math.max(0, context - output - 1024);
  $('setBudgetHint').textContent = context <= output + 1024
    ? '上下文预算过低：至少需要比输出上限多 1024 tokens。'
    : `历史、文件与图片可用预算约 ${input.toLocaleString()} tokens。`;
  $('setBudgetHint').classList.toggle('empty', context <= output + 1024);
}

function refreshReasoningControls() {
  const supported = $('setSupportsReasoning').checked;
  $('setReasoningEffort').disabled = !supported;
  $('setReasoningHint').textContent = supported
    ? '对话按所选档位推理；DeepSeek 会把 minimal 映射为 low、medium/xhigh 映射为 high。主动回应和连接测试固定关闭推理。'
    : '当前按不支持推理处理，请求不携带 reasoning 字段。';
  $('setReasoningHint').classList.toggle('empty', !supported);
}

function renderPreferences(store) {
  const list = $('preferenceList');
  const items = Array.isArray(store?.items) ? store.items : [];
  list.innerHTML = '';
  if (!items.length) {
    list.innerHTML = '<div class="empty">还没有记录偏好。</div>';
    return;
  }
  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'item';
    const copy = document.createElement('div');
    copy.className = 'grow';
    const text = document.createElement('div');
    text.textContent = item.text;
    const time = document.createElement('div');
    time.className = 't';
    time.textContent = item.updated_at ? new Date(item.updated_at).toLocaleDateString('zh-CN') : '';
    copy.append(text, time);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '删除';
    remove.addEventListener('click', async () => {
      try { renderPreferences(await invoke('delete_preference', { id: item.id })); }
      catch (error) { $('preferenceStatus').textContent = String(error); }
    });
    row.append(copy, remove);
    list.appendChild(row);
  }
}

async function loadPreferences() {
  try { renderPreferences(await invoke('get_preferences')); }
  catch (error) { $('preferenceStatus').textContent = String(error); }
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
  if (role === 'user') el.textContent = text;
  else window.renderTiaotiaoMarkdown(el, text);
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
  if (chatHistory.length > 16) chatHistory = chatHistory.slice(-16);
  const wait = addMsg('assistant', '…');
  $('aiSend').disabled = true;
  try {
    const reply = await invoke('ai_chat', { messages: chatHistory, purpose: 'chat' });
    wait.textContent = reply.text || '（没说话）';
    chatHistory.push({ role: 'assistant', content: reply.text || '' });
    if (chatHistory.length > 16) chatHistory = chatHistory.slice(-16);
    if (reply.action) {
      const m = manifest.actions[reply.action] ? (ZH[reply.action] || reply.action) : '';
      if (m) { const tip = document.createElement('div'); tip.className = 'hint'; tip.textContent = `（跳跳做了一次「${m}」）`; $('msgs').appendChild(tip); }
    }
    if (reply.remembered?.length) {
      const tip = document.createElement('div');
      tip.className = 'hint';
      tip.textContent = `已记住：${reply.remembered.join('；')}`;
      $('msgs').appendChild(tip);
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
  $('setWebSearch').checked = settings.web_search_enabled === true;
  $('setBaseUrl').value = settings.ai_base_url || '';
  $('setModel').value = settings.ai_model || '';
  $('setContextTokens').value = formatTokenCount(settings.ai_context_tokens || 32768);
  $('setMaxOutputTokens').value = formatTokenCount(settings.ai_max_output_tokens || 512);
  $('setSupportsImages').checked = settings.ai_supports_images === true;
  $('setSupportsReasoning').checked = settings.ai_supports_reasoning !== false;
  $('setReasoningEffort').value = settings.ai_reasoning_effort || 'high';
  refreshBudgetHint();
  refreshReasoningControls();
  const emptyModel = !String(settings.ai_model || '').trim();
  $('modelHint').textContent = emptyModel
    ? '当前模型为空；灰色示例不会作为实际值，必须填写后才能测试或启用。'
    : '当前模型会按此字段正式提交。';
  $('modelHint').classList.toggle('empty', emptyModel);
  $('setNick').value = settings.nick || '';
  $('setCall').value = settings.user_call || '';
  $('setGender').value = settings.user_gender || 'unspecified';
  $('setAuto').checked = settings.auto_interact !== false;
  $('setProactive').value = String(settings.proactive_minutes || 8);
  $('setShareContext').checked = settings.share_context === true;
  $('setTop').checked = settings.always_on_top !== false;
  $('setRepo').value = settings.update_repo || '';
  $('setMirror').value = settings.download_mirror || 'auto';
  $('aboutRepo').textContent = settings.update_repo || '（未设置）';
  const sc = settings.scale || 1;
  const pct = Math.round(sc * 100 / 5) * 5;
  $('scaleRange').value = pct;
  $('scaleVal').textContent = pct + '%';
}

async function saveSettings(patch) {
  settings = Object.assign({}, settings || {}, patch);
  await invoke('save_settings', { settings });
  return settings;
}

$('setContextTokens').addEventListener('input', refreshBudgetHint);
$('setMaxOutputTokens').addEventListener('input', refreshBudgetHint);
$('setSupportsReasoning').addEventListener('change', refreshReasoningControls);
$('organizePreferences').addEventListener('click', async () => {
  try {
    renderPreferences(await invoke('organize_preferences'));
    $('preferenceStatus').textContent = '已整理';
  } catch (error) { $('preferenceStatus').textContent = String(error); }
});
$('clearPreferences').addEventListener('click', async () => {
  if (!confirm('确定清空全部本地用户偏好吗？')) return;
  try {
    renderPreferences(await invoke('clear_preferences'));
    $('preferenceStatus').textContent = '已清空';
  } catch (error) { $('preferenceStatus').textContent = String(error); }
});

$('btnSaveAll').addEventListener('click', async () => {
  try {
    await saveSettings({
      ai_enabled: $('setAiEnabled').checked,
      web_search_enabled: $('setWebSearch').checked,
      ai_base_url: $('setBaseUrl').value.trim(),
      ai_model: $('setModel').value.trim(),
      ai_context_tokens: parseTokenCount($('setContextTokens').value, 32768),
      ai_max_output_tokens: parseTokenCount($('setMaxOutputTokens').value, 512),
      ai_supports_images: $('setSupportsImages').checked,
      ai_supports_reasoning: $('setSupportsReasoning').checked,
      ai_reasoning_effort: $('setReasoningEffort').value,
      nick: $('setNick').value.trim(),
      user_call: $('setCall').value.trim(),
      user_gender: $('setGender').value,
      auto_interact: $('setAuto').checked,
      proactive_minutes: Number($('setProactive').value) || 8,
      share_context: $('setShareContext').checked,
      always_on_top: $('setTop').checked,
      download_mirror: $('setMirror').value,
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

$('btnTestAi').addEventListener('click', async () => {
  const button = $('btnTestAi');
  button.disabled = true;
  $('keyTip').textContent = '正在连接…';
  try {
    const text = await invoke('test_ai_connection', {
      base: $('setBaseUrl').value.trim(),
      model: $('setModel').value.trim(),
      key: $('setKey').value.trim(),
      contextTokens: parseTokenCount($('setContextTokens').value, 32768),
      maxOutputTokens: parseTokenCount($('setMaxOutputTokens').value, 512),
      supportsImages: $('setSupportsImages').checked,
      supportsReasoning: $('setSupportsReasoning').checked,
    });
    $('keyTip').textContent = `连接成功：${String(text).slice(0, 80)}`;
  } catch (e) {
    $('keyTip').textContent = String(e);
  } finally {
    button.disabled = false;
  }
});

async function refreshKeyTip() {
  try {
    const has = await invoke('has_api_key');
    $('keyTip').textContent = has ? '已保存 API Key' : '还没有保存 Key';
  } catch (_) {}
}

// ── 更新 ──
$('btnSaveRepo').addEventListener('click', async () => {
  await saveSettings({
    update_repo: $('setRepo').value.trim(),
    download_mirror: $('setMirror').value,
  });
  $('aboutRepo').textContent = $('setRepo').value.trim() || '（未设置）';
  $('updTip').textContent = '更新仓库和下载线路已保存';
});

$('btnCheck').addEventListener('click', async () => {
  $('updTip').textContent = '检查中…';
  try {
    const r = await invoke('check_update');
    if (r.has_update) {
      $('updTip').textContent = `发现新版本 ${r.latest}（当前 ${r.current}）`;
      updateMirrors = Array.isArray(r.mirror_urls) ? r.mirror_urls : [];
      updateSha = r.sha256 || '';
      $('updNotes').textContent = r.notes ? r.notes.slice(0, 500) : '';
      $('btnDownload').disabled = !updateMirrors.length || !updateSha;
    } else {
      $('updTip').textContent = `已是最新版本（${r.current}）`;
      $('updNotes').textContent = '';
      $('btnDownload').disabled = true;
    }
  } catch (e) { $('updTip').textContent = String(e); }
});

$('btnDownload').addEventListener('click', async () => {
  $('updTip').textContent = '下载中…';
  $('btnDownload').disabled = true;
  try {
    const info = await invoke('download_update', { mirrorUrls: updateMirrors, expectedSha256: updateSha });
    $('updTip').textContent = `已通过 SHA256 校验：${info.sha256}`;
    $('updNotes').textContent = info.path;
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
