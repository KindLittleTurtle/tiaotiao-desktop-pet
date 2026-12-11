const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);
let settings = null;

window.paintTiaotiaoAvatar(document.getElementById('settingsAvatar'), { action: 'princess_pose' });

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

function payload() {
  return {
    ai_enabled: $('enabled').checked,
    ai_base_url: $('baseUrl').value.trim(),
    ai_model: $('model').value.trim(),
    ai_api_style: $('apiStyle').value,
    ai_context_tokens: parseTokenCount($('contextTokens').value, 32768),
    ai_max_output_tokens: parseTokenCount($('maxOutputTokens').value, 512),
    ai_supports_images: $('supportsImages').checked,
    ai_supports_reasoning: $('supportsReasoning').checked,
    ai_reasoning_effort: $('reasoningEffort').value,
    nick: '跳跳公主',
    auto_interact: $('proactive').checked,
    proactive_minutes: Number($('proactiveMinutes').value) || 3,
    ai_roam: $('roam').checked,
    share_context: $('shareContext').checked,
    web_search_enabled: $('webSearch').checked,
  };
}

function showModelHint() {
  const empty = !$('model').value.trim();
  $('modelHint').textContent = empty
    ? '当前模型为空；灰色示例不会作为实际值，必须填写后才能测试或启用。'
    : '模型字段会按这里的内容提交。';
  $('modelHint').classList.toggle('empty', empty);
}

function showBudgetHint() {
  const context = parseTokenCount($('contextTokens').value, 0);
  const output = parseTokenCount($('maxOutputTokens').value, 0);
  const input = Math.max(0, context - output - 1024);
  $('budgetHint').textContent = context <= output + 1024
    ? '上下文预算过低：至少需要比输出上限多 1024 tokens，保存时会自动限制输出。'
    : `预计可用于历史消息、文件和图片的输入预算：约 ${input.toLocaleString()} tokens。`;
  $('budgetHint').classList.toggle('empty', context <= output + 1024);
}

function refreshReasoningControls() {
  const supported = $('supportsReasoning').checked;
  $('reasoningEffort').disabled = !supported;
  $('reasoningHint').textContent = supported
    ? '对话请求会携带 reasoning.effort；DeepSeek 会将 minimal 映射为 low、medium/xhigh 映射为 high。主动回应和连接测试固定不推理。'
    : '当前按不支持推理处理，请求不携带 reasoning 字段。';
  $('reasoningHint').classList.toggle('empty', !supported);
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
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = item.text;
    const meta = document.createElement('div');
    meta.className = 'meta';
    const updated = item.updated_at ? new Date(item.updated_at).toLocaleDateString('zh-CN') : '';
    meta.textContent = updated ? `更新于 ${updated}` : '本地偏好';
    copy.append(name, meta);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '删除';
    remove.addEventListener('click', async () => {
      try {
        renderPreferences(await invoke('delete_preference', { id: item.id }));
        $('preferenceStatus').textContent = '已删除';
      } catch (error) { $('preferenceStatus').textContent = String(error); }
    });
    row.append(copy, remove);
    list.appendChild(row);
  }
}

async function loadPreferences() {
  try {
    renderPreferences(await invoke('get_preferences'));
  } catch (error) {
    $('preferenceStatus').textContent = String(error);
  }
}

async function refreshKeyStatus() {
  let saved = false;
  try { saved = (await invoke('has_api_key')) === true; } catch { saved = false; }
  const hint = $('apiKeyHint');
  hint.textContent = saved
    ? '已保存 API Key（本机加密存储）；输入框留空表示继续使用它。'
    : '尚未保存 API Key：输入后点击“保存设置”即可加密存到本机。';
  hint.classList.toggle('empty', !saved);
  $('apiKey').placeholder = saved ? '已保存，留空则保留原密钥' : '粘贴 API Key（sk-…）';
  return saved;
}

async function load() {
  settings = await invoke('get_settings');
  $('baseUrl').value = settings.ai_base_url || 'https://api.deepseek.com';
  $('apiStyle').value = settings.ai_api_style || 'auto';
  $('model').value = settings.ai_model || '';
  $('contextTokens').value = formatTokenCount(settings.ai_context_tokens || 32768);
  $('maxOutputTokens').value = formatTokenCount(settings.ai_max_output_tokens || 512);
  $('supportsImages').checked = settings.ai_supports_images === true;
  $('supportsReasoning').checked = settings.ai_supports_reasoning !== false;
  $('reasoningEffort').value = settings.ai_reasoning_effort || 'high';
  $('userName').value = settings.user_call || '';
  $('userGender').value = settings.user_gender || 'unspecified';
  $('enabled').checked = settings.ai_enabled !== false;
  $('proactive').checked = settings.auto_interact !== false;
  $('proactiveMinutes').value = String(settings.proactive_minutes || 3);
  $('roam').checked = settings.ai_roam !== false;
  $('webSearch').checked = settings.web_search_enabled === true;
  $('shareContext').checked = settings.share_context === true;
  showModelHint();
  showBudgetHint();
  refreshReasoningControls();
  await refreshKeyStatus();
  await loadPreferences();
}

$('model').addEventListener('input', showModelHint);
$('contextTokens').addEventListener('input', showBudgetHint);
$('maxOutputTokens').addEventListener('input', showBudgetHint);
$('supportsReasoning').addEventListener('change', refreshReasoningControls);
$('organizePreferences').addEventListener('click', async () => {
  try {
    renderPreferences(await invoke('organize_preferences'));
    $('preferenceStatus').textContent = '已整理：去重、清理过期项并限制为 12 条';
  } catch (error) { $('preferenceStatus').textContent = String(error); }
});
$('clearPreferences').addEventListener('click', async () => {
  if (!confirm('确定清空全部本地用户偏好吗？')) return;
  try {
    renderPreferences(await invoke('clear_preferences'));
    $('preferenceStatus').textContent = '已清空';
  } catch (error) { $('preferenceStatus').textContent = String(error); }
});
listen('preferences-changed', loadPreferences);
$('testWebSearch').addEventListener('click', async () => {
  const status = $('webSearchStatus');
  status.textContent = '正在检测模型是否接受搜索工具…';
  try {
    const result = await invoke('test_web_search', {});
    status.textContent = result.supported
      ? `支持联网搜索（${result.style} 接口）`
      : '未能确认';
  } catch (error) {
    status.textContent = error?.message || String(error);
  }
});
$('close').addEventListener('click', () => window.__TAURI__.window.getCurrentWindow().hide());
$('save').addEventListener('click', async () => {
  const typedKey = $('apiKey').value.trim();
  $('status').textContent = '正在保存…';
  try {
    settings = Object.assign({}, settings || {}, payload(), {
      user_call: $('userName').value.trim(),
      user_gender: $('userGender').value,
    });
    await invoke('save_settings', { settings });
    if (typedKey) await invoke('save_api_key', { key: typedKey });
    const saved = await invoke('get_settings');
    settings = saved;
    $('contextTokens').value = formatTokenCount(saved.ai_context_tokens);
    $('maxOutputTokens').value = formatTokenCount(saved.ai_max_output_tokens);
    showBudgetHint();
    $('apiKey').value = '';
    const hasKey = await refreshKeyStatus();
    $('status').textContent = hasKey ? '已保存；API Key 已加密存放在本机。' : '设置已保存，但还没有 API Key，暂时不能调用 AI。';
  } catch (error) { $('status').textContent = String(error?.message || error); }
});
$('test').addEventListener('click', async () => {
  const typedKey = $('apiKey').value.trim();
  $('status').textContent = '正在连接…';
  try {
    if (!typedKey && !(await refreshKeyStatus())) {
      $('status').textContent = '还没有 API Key：请先输入并点击“保存设置”。';
      return;
    }
    const result = await invoke('test_ai_connection', {
      base: $('baseUrl').value.trim(),
      model: $('model').value.trim(),
      key: typedKey,
      style: $('apiStyle').value,
      contextTokens: parseTokenCount($('contextTokens').value, 32768),
      maxOutputTokens: parseTokenCount($('maxOutputTokens').value, 512),
      supportsImages: $('supportsImages').checked,
      supportsReasoning: $('supportsReasoning').checked,
    });
    const protocol = result?.style === 'chat' ? 'Chat Completions' : 'Responses';
    const text = typeof result === 'string' ? result : result?.text;
    $('status').textContent = `连接成功（${protocol}）：${String(text).slice(0, 80)}`;
  } catch (error) { $('status').textContent = String(error?.message || error); }
});
listen('api-key-changed', refreshKeyStatus);
load().catch((error) => { $('status').textContent = String(error?.message || error); });
