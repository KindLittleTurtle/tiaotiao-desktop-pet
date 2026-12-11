// 用 headless Edge 验证 Tauri 前端的动作播放、拖拽和双击回退。
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(decodeURIComponent(new URL("..", import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, "$1"));
const ui = join(root, "ui");
const petManifest = JSON.parse(readFileSync(join(ui, "assets", "pet.json"), "utf8"));
const harness = join(ui, "_verify.html");
const panelHarness = join(ui, "_verify-panel.html");
const menuHarness = join(ui, "_verify-menu.html");
const chatHarness = join(ui, "_verify-chat.html");
const settingsHarness = join(ui, "_verify-settings.html");
const scheduleHarness = join(ui, "_verify-schedule.html");
const scaleHarness = join(ui, "_verify-scale.html");
const speechHarness = join(ui, "_verify-speech.html");
const profile = mkdtempSync(join(tmpdir(), "tiaotiao-ui-"));
const edge = process.env.EDGE_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const port = 9800 + Math.floor(Math.random() * 150);
const screenshotDir = process.env.UI_SCREENSHOT_DIR || "";
if (screenshotDir) mkdirSync(screenshotDir, { recursive: true });
const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const mockScript = `
window.__calls = [];
window.__nativeCalls = { startDragging: 0, hide: 0, close: 0 };
window.__errors = [];
window.__eventHandlers = {};
window.addEventListener('error', (event) => window.__errors.push(String(event.message)));
window.__TAURI__ = {
  core: { invoke: async (command, args) => {
    window.__calls.push({ command, args });
    if (command === 'get_settings') return {
      nick: '跳跳公主', user_call: '', user_gender: 'female', scale: 1,
      always_on_top: true, auto_interact: false, proactive_minutes: 5, ai_enabled: false,
      web_search_enabled: true,
      ai_base_url: 'https://api.deepseek.com', ai_model: 'deepseek-flash',
      ai_api_style: 'auto',
      ai_roam: true,
      ai_context_tokens: 32768, ai_max_output_tokens: 512, ai_supports_images: true,
      ai_supports_reasoning: true, ai_reasoning_effort: 'high',
      update_repo: 'KindLittleTurtle/tiaotiao-desktop-pet', download_mirror: 'auto'
    };
    if (command === 'app_version') return '1.0.0';
    if (command === 'has_api_key') return window.__apiKeySaved === true;
    if (command === 'save_api_key') { window.__apiKeySaved = true; return true; }
    if (command === 'get_current_speech') return { text: '点我继续聊', topic: '点我继续聊', duration_ms: 9000 };
    if (command === 'open_chat_from_speech') return true;
    if (command === 'test_ai_connection') return { text: '连接成功', style: args.style === 'responses' ? 'responses' : 'chat' };
    if (command === 'get_desktop_context') return {
      activity: '你刚回到电脑前，之前离开了约 8 分钟', category: '沟通软件'
    };
    if (command === 'list_reminders') return [];
    if (command === 'get_pet_bounds') return {
      x: 800, y: 600, width: 192, height: 208,
      work: { x: 0, y: 0, width: 1920, height: 1040 }
    };
    if (command === 'show_speech') return true;
    if (command === 'get_preferences') return {
      items: [{ id: 'p1', text: '喜欢简短清晰的舞台提醒', created_at: '2026-12-09T10:00:00+08:00', updated_at: '2026-12-09T10:00:00+08:00' }]
    };
    if (command === 'read_local_file') return {
      kind: 'text', name: '演出安排.md', mime: 'text/plain',
      path: args.path, size: 128, truncated: false,
      text: '19:30 舞台集合。', data_url: null
    };
    if (command === 'ai_chat') {
      const roamPrompt = String(args?.messages?.[0]?.content || '').includes('自主漫游决策');
      if (roamPrompt) return {
        text: '{"move":"right","distance":120,"action":"run","say":"去那边看看"}',
        action: null, elapsed_ms: 10, remembered: []
      };
      return {
        text: args.purpose === 'proactive' ? '刚从聊天里回来呀，先缓口气，我给你揉揉肩。' : '收到，跳跳已经看完。',
        action: 'cheer', elapsed_ms: 20,
        remembered: ['喜欢简短清晰的舞台提醒']
      };
    }
    if (command === 'check_update') return {
      has_update: true, current: '1.0.0', latest: '1.1.0', notes: '测试更新',
      url: 'https://github.com/a/b/releases/download/v1.1.0/app.exe',
      mirror_urls: ['https://ghfast.top/https://github.com/a/b/app.exe'],
      sha256: '${"a".repeat(64)}'
    };
    if (command === 'download_update') return {
      path: 'C:/temp/app.exe', sha256: '${"a".repeat(64)}',
      used_url: args.mirrorUrls[0]
    };
    return null;
  }},
  event: { listen: async (name, callback) => {
    window.__eventHandlers[name] = callback;
    return () => {};
  } },
  window: { getCurrentWindow: () => ({
    close: async () => { window.__nativeCalls.close += 1; },
    hide: async () => { window.__nativeCalls.hide += 1; },
    startDragging: async () => { window.__nativeCalls.startDragging += 1; }
  }) }
};
`;

writeFileSync(
  harness,
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="style.css"><link rel="stylesheet" href="cloud-ui.css"></head><body class="pet-body">
<canvas id="stage" width="192" height="208"></canvas>
<script>${mockScript}</script><script src="app.js"></script></body></html>`
);
const panelSource = readFileSync(join(ui, "panel.html"), "utf8");
writeFileSync(
  panelHarness,
  panelSource.replace(
    '<script src="window-drag.js"></script>',
    `<script>${mockScript}</script><script src="window-drag.js"></script>`
  )
);
const menuSource = readFileSync(join(ui, "menu.html"), "utf8");
writeFileSync(
  menuHarness,
  menuSource.replace(
    '<script src="menu.js"></script>',
    `<script>${mockScript}</script><script src="menu.js"></script>`
  )
);
writeFileSync(
  chatHarness,
  readFileSync(join(ui, "chat.html"), "utf8").replace(
    '<script src="character-art.js"></script>',
    `<script>${mockScript}</script><script src="character-art.js"></script>`
  )
);
writeFileSync(
  settingsHarness,
  readFileSync(join(ui, "ai-settings.html"), "utf8").replace(
    '<script src="character-art.js"></script>',
    `<script>${mockScript}</script><script src="character-art.js"></script>`
  )
);
writeFileSync(
  scheduleHarness,
  readFileSync(join(ui, "schedule.html"), "utf8").replace(
    '<script src="character-art.js"></script>',
    `<script>${mockScript}</script><script src="character-art.js"></script>`
  )
);
writeFileSync(
  scaleHarness,
  readFileSync(join(ui, "scale.html"), "utf8").replace(
    '<script src="window-drag.js"></script>',
    `<script>${mockScript}</script><script src="window-drag.js"></script>`
  )
);
writeFileSync(
  speechHarness,
  readFileSync(join(ui, "speech.html"), "utf8").replace(
    '<script src="speech.js"></script>',
    `<script>${mockScript}</script><script src="speech.js"></script>`
  )
);
const browser = spawn(edge, [
  "--headless=new",
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${profile}`,
  "--allow-file-access-from-files",
  "--disable-web-security",
  "--hide-scrollbars",
  "--disable-gpu",
  pathToFileURL(harness).href,
], { stdio: "ignore" });

let socket;
let messageId = 0;
const pending = new Map();

async function connect() {
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await response.json();
      const target = targets.find((item) => item.type === "page");
      if (target) {
        socket = new WebSocket(target.webSocketDebuggerUrl);
        await new Promise((resolvePromise, reject) => {
          socket.onopen = resolvePromise;
          socket.onerror = reject;
        });
        socket.onmessage = (event) => {
          const message = JSON.parse(event.data);
          if (message.id && pending.has(message.id)) {
            pending.get(message.id)(message);
            pending.delete(message.id);
          }
        };
        return;
      }
    } catch {}
    await sleep(200);
  }
  throw new Error("Edge DevTools 连接失败");
}

function send(method, params = {}) {
  return new Promise((resolvePromise) => {
    const id = ++messageId;
    pending.set(id, resolvePromise);
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const response = await send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (response.result?.exceptionDetails) {
    throw new Error(JSON.stringify(response.result.exceptionDetails));
  }
  return response.result?.result?.value;
}

async function screenshot(name) {
  if (!screenshotDir) return;
  const response = await send("Page.captureScreenshot", { format: "png", fromSurface: true });
  if (response.result?.data) {
    writeFileSync(join(screenshotDir, `${name}.png`), Buffer.from(response.result.data, "base64"));
  }
}

const problems = [];
try {
  await connect();
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 192, height: 208, deviceScaleFactor: 1, mobile: false,
  });
  await send("Page.navigate", { url: pathToFileURL(harness).href });

  for (let attempt = 0; attempt < 60; attempt++) {
    await sleep(200);
    if (await evaluate("!!(window.__pet && window.__pet.state().name === 'princess_pose')")) {
      break;
    }
  }

  const actions = await evaluate("window.__pet ? window.__pet.list().length : 0");
  if (actions !== 24) problems.push(`动作数量为 ${actions}，期望 24`);
  const idleTail = await evaluate(`(() => {
    let frame = 21, returning = false;
    const result = [];
    for (let i = 0; i < 6; i++) {
      ({ frame, returning } = window.__pet.nextIdleFrame(frame, returning, 24));
      result.push(frame);
    }
    return result;
  })()`);
  // 待机改成整段顺序循环（结尾两帧是自然眨眼），不再回退播放
  if (JSON.stringify(idleTail) !== JSON.stringify([22, 23, 0, 1, 2, 3])) {
    problems.push(`待机循环不连续: ${JSON.stringify(idleTail)}`);
  }
  const proactiveDelay = await evaluate("getAutoDelayMs()");
  // 自发动作 50–120 秒一次；主动说话另由 proactive_minutes（默认 3 分钟）限流
  if (proactiveDelay < 50000 || proactiveDelay > 120000) {
    problems.push(`自发动作间隔不在合理范围: ${proactiveDelay}ms`);
  }
  const proactiveView = await evaluate(`(async () => {
    settings = { ...settings, ai_enabled: true, share_context: true };
    aiKeyConfigured = false;
    window.__eventHandlers['api-key-changed']?.({ payload: true });
    const text = await window.__pet.generateProactiveLine('pat');
    const calls = window.__calls.filter((call) => call.command === 'ai_chat');
    return { text, call: calls.at(-1), keyConfigured: aiKeyConfigured };
  })()`);
  if (!proactiveView.keyConfigured) problems.push('保存 API Key 后桌宠没有收到运行时状态更新');
  if (!proactiveView.call || proactiveView.call.args?.purpose !== 'proactive') {
    problems.push('已配置 AI 时，桌面主动气泡没有发起 proactive 请求');
  } else if (!proactiveView.call.args?.messages?.[0]?.content?.includes('沟通软件')) {
    problems.push('桌面主动回应没有携带已允许的软件类别上下文');
  }
  if (!proactiveView.text.includes('刚从聊天里回来')) {
    problems.push(`桌面主动回应没有使用 AI 个性化结果: ${proactiveView.text}`);
  }
  if (await evaluate("window.__errors.length")) {
    problems.push(`页面错误: ${await evaluate("JSON.stringify(window.__errors)")}`);
  }
  const stageRatio = await evaluate(`(() => {
    const rect = document.getElementById('stage').getBoundingClientRect();
    return rect.width / rect.height;
  })()`);
  if (Math.abs(stageRatio - 192 / 208) > 0.005) {
    problems.push(`桌宠画布比例错误 ${stageRatio.toFixed(4)}，期望 ${(192 / 208).toFixed(4)}`);
  }

  await evaluate("window.__pet.play('run')");
  await sleep(500);
  const runHeld = await evaluate("window.__pet.state().name");
  await sleep(4200);
  const runAfter = await evaluate("window.__pet.state().name");
  if (runHeld !== "run") problems.push(`手动奔跑未起播，实际 ${runHeld}`);
  if (runAfter !== "idle") problems.push(`手动奔跑未自动回待机，实际 ${runAfter}`);

  await evaluate("window.__calls.length = 0; window.__pet.play('pat', '仅一个聊天气泡')");
  await sleep(300);
  const patHeld = await evaluate("window.__pet.state().name");
  const patBubble = await evaluate(`({
    embeddedBubble: Boolean(document.getElementById('bubble')),
    speechCalls: window.__calls.filter((call) => call.command === 'show_speech').length
  })`);
  if (patBubble.embeddedBubble || patBubble.speechCalls !== 1) {
    problems.push(`主宠窗口必须只请求独立气泡且不能渲染副本: ${JSON.stringify(patBubble)}`);
  }
  await sleep(3000);
  const patAfter = await evaluate("window.__pet.state().name");
  if (patHeld !== "pat") problems.push(`摸头未起播，实际 ${patHeld}`);
  if (patAfter !== "idle") problems.push(`摸头未自动回待机，实际 ${patAfter}`);

  await evaluate("window.__pet.play('shy')");
  await sleep(3000);
  const shyHeld = await evaluate("window.__pet.state().name");
  await sleep(1700);
  const shyAfter = await evaluate("window.__pet.state().name");
  if (shyHeld !== "shy") problems.push(`害羞动作过早结束，3 秒时实际 ${shyHeld}`);
  if (shyAfter !== "idle") problems.push(`害羞动作未自动回待机，实际 ${shyAfter}`);

  await evaluate(`(() => {
    const canvas = document.getElementById('stage');
    const fire = (type, x, y) => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, pointerId: 1, pointerType: 'mouse', button: 0,
      clientX: x, clientY: y, screenX: x, screenY: y
    }));
    fire('pointerdown', 40, 40); fire('pointermove', 70, 55); fire('pointerup', 70, 55);
  })()`);
  await sleep(300);
  const calls = await evaluate("window.__calls");
  const nativeCalls = await evaluate("window.__nativeCalls");
  if (!calls.some((call) => call.command === "show_speech" && call.args?.topic)) {
    problems.push("桌宠消息未交给独立泡泡窗口");
  }
  if (!calls.some((call) => call.command === "drag_begin")) problems.push("拖拽未通知主进程进入拖拽态");
  if (!calls.some((call) => call.command === "drag_end")) problems.push("拖拽未通知主进程收尾");
  if (!calls.some((call) => call.command === "save_position")) problems.push("拖拽结束未保存位置");
  const dragAfter = await evaluate("window.__pet.state().name");
  if (dragAfter !== "idle") problems.push(`拖拽结束后仍在 ${dragAfter}`);
  const stageContextMenuPrevented = await evaluate(`(() => {
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    document.getElementById('stage').dispatchEvent(event);
    return event.defaultPrevented;
  })()`);
  if (!stageContextMenuPrevented) problems.push("桌宠右键未阻止浏览器默认菜单");
  await sleep(100);
  const menuCalls = await evaluate("window.__calls");
  if (!menuCalls.some((call) => call.command === "show_pet_menu")) problems.push("右键未调用原生菜单");

  await send("Emulation.setDeviceMetricsOverride", {
    width: 440, height: 720, deviceScaleFactor: 1, mobile: false,
  });
  await send("Page.navigate", { url: pathToFileURL(panelHarness).href });
  for (let attempt = 0; attempt < 60; attempt++) {
    await sleep(200);
    if (await evaluate("document.getElementById('ver')?.textContent === 'v1.0.0'")) break;
  }
  const settingsView = await evaluate(`({
    gender: document.getElementById('setGender')?.value,
    webSearch: document.getElementById('setWebSearch')?.checked,
    mirror: document.getElementById('setMirror')?.value,
    aiHint: document.getElementById('aiHint')?.textContent,
    contextTokens: document.getElementById('setContextTokens')?.value,
    supportsImages: document.getElementById('setSupportsImages')?.checked,
    supportsReasoning: document.getElementById('setSupportsReasoning')?.checked,
    reasoningEffort: document.getElementById('setReasoningEffort')?.value,
    reasoningOptions: [...document.querySelectorAll('#setReasoningEffort option')].map((option) => option.value),
    preferenceItems: document.querySelectorAll('#preferenceList .item').length,
    actionCards: document.querySelectorAll('#actionGrid .act').length,
    filters: document.querySelectorAll('#actionFilters .filter').length,
    rootBorder: getComputedStyle(document.querySelector('.card')).borderTopWidth,
    themeAccent: getComputedStyle(document.documentElement).getPropertyValue('--blue').trim(),
    actionPaneControls: document.querySelectorAll('#pane-action #scaleRange, #pane-action #btnQuit').length,
    settingsPaneControls: document.querySelectorAll('#pane-settings #scaleRange, #pane-settings #btnQuit').length,
    initialTab: document.getElementById('pane-action')?.classList.contains('on'),
    actionContextMenuPrevented: (() => {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
      document.querySelector('#actionGrid .act')?.dispatchEvent(event);
      return event.defaultPrevented;
    })()
  })`);
  if (settingsView.gender !== "female") problems.push(`用户性别设置未回填: ${settingsView.gender}`);
  if (settingsView.webSearch !== true) problems.push("设置页未回填联网搜索开关");
  if (settingsView.mirror !== "auto") problems.push(`下载镜像设置未回填: ${settingsView.mirror}`);
  if (!settingsView.aiHint?.includes("AI 生成")) problems.push("聊天页缺少 AI 生成说明");
  if (settingsView.contextTokens !== "32K") problems.push("AI 上下文长度未按 K 单位回填");
  if (!settingsView.supportsImages) problems.push("模型图像输入能力未回填");
  if (!settingsView.supportsReasoning || settingsView.reasoningEffort !== "high") problems.push("模型推理能力或档位未回填");
  if (!["minimal", "xhigh"].every((value) => settingsView.reasoningOptions.includes(value))) {
    problems.push("推理档位未覆盖 minimal / xhigh");
  }
  if (settingsView.preferenceItems !== 1) problems.push("设置页未回填本地用户偏好");
  if (settingsView.rootBorder !== "0px") problems.push("动作控制台外框仍可见");
  if (settingsView.themeAccent !== "#6caeff") problems.push(`跳跳主题色不是蓝色: ${settingsView.themeAccent}`);
  if (settingsView.actionPaneControls !== 0) problems.push("动作画廊里仍混有设置项");
  if (settingsView.settingsPaneControls !== 2) problems.push(`设置页缺少窗口设置项: ${settingsView.settingsPaneControls}`);
  if (!settingsView.actionContextMenuPrevented) problems.push("动作控制台仍显示浏览器默认右键菜单");
  if (settingsView.initialTab !== true) problems.push("面板默认未停在动作页");
  await evaluate("window.__eventHandlers['panel-tab']?.({ event: 'panel-tab', payload: 'settings' })");
  await sleep(150);
  const tabState = await evaluate(`({
    settingsOn: document.getElementById('pane-settings')?.classList.contains('on'),
    actionOn: document.getElementById('pane-action')?.classList.contains('on')
  })`);
  if (!tabState.settingsOn || tabState.actionOn) problems.push(`panel-tab 事件未切换面板标签: ${JSON.stringify(tabState)}`);
  await evaluate("window.__eventHandlers['panel-tab']?.({ event: 'panel-tab', payload: 'action' })");
  await sleep(100);
  const tokenUnits = await evaluate(`({
    oneM: parseTokenCount('1M'),
    mib: parseTokenCount('1.5m'),
    kib: parseTokenCount('32k'),
    formatted: formatTokenCount(32768)
  })`);
  if (tokenUnits.oneM !== 1048576 || tokenUnits.mib !== 1572864 || tokenUnits.kib !== 32768 || tokenUnits.formatted !== "32K") {
    problems.push(`Token 的 K/M 单位解析不正确: ${JSON.stringify(tokenUnits)}`);
  }
  if (settingsView.actionCards !== 24) problems.push(`动作画廊数量为 ${settingsView.actionCards}，期望 24`);
  if (settingsView.filters !== 5) problems.push(`动作筛选数量为 ${settingsView.filters}，期望 5`);
  await evaluate(`(() => {
    document.getElementById('setWebSearch').checked = false;
    document.getElementById('btnSaveAll').click();
  })()`);
  await sleep(200);
  const savedSettings = await evaluate(
    "window.__calls.filter((call) => call.command === 'save_settings').at(-1)?.args?.settings || null"
  );
  if (!savedSettings || !("web_search_enabled" in savedSettings) || savedSettings.web_search_enabled !== false) {
    problems.push(`设置页保存时未带上联网搜索开关: ${JSON.stringify(savedSettings?.web_search_enabled)}`);
  }
  await evaluate("window.__calls.length = 0");
  const clickedActions = await evaluate(`(() => {
    const buttons = [...document.querySelectorAll('#actionGrid .act')];
    buttons.forEach((button) => button.click());
    return buttons.map((button) => button.dataset.action);
  })()`);
  if (clickedActions.length !== 24) {
    problems.push(`动作画廊可点击数量为 ${clickedActions.length}，期望 24`);
  }
  await sleep(150);
  const panelCalls = await evaluate("window.__calls");
  const playedActions = new Set(
    panelCalls
      .filter((call) => call.command === "play_action")
      .map((call) => call.args?.action)
  );
  if (clickedActions.some((action) => !playedActions.has(action))) {
    problems.push("动作画廊未为每个动作调用 play_action");
  }
  await evaluate("window.__calls.length = 0; window.__nativeCalls.hide = 0");
  await evaluate("document.getElementById('btnHide').click()");
  await sleep(100);
  const hideCalls = await evaluate("window.__calls");
  if (!hideCalls.some((call) => call.command === "hide_pet")) problems.push("面板收起按钮未隐藏桌宠");
  if (!(await evaluate("window.__nativeCalls.hide"))) problems.push("收起桌宠后动作面板仍未隐藏");
  await evaluate("window.__nativeCalls.hide = 0");
  await evaluate("document.getElementById('close').click()");
  if (!(await evaluate("window.__nativeCalls.hide")) || await evaluate("window.__nativeCalls.close")) {
    problems.push("动作面板关闭后应隐藏并保留 WebView，而不是销毁窗口");
  }
  await screenshot("panel-actions");

  await evaluate(`(() => {
    document.querySelector('[data-tab="about"]').click();
    document.getElementById('btnCheck').click();
  })()`);
  await sleep(350);
  const updateView = await evaluate(`({
    tip: document.getElementById('updTip')?.textContent,
    notes: document.getElementById('updNotes')?.textContent,
    downloadDisabled: document.getElementById('btnDownload')?.disabled
  })`);
  if (!updateView.tip?.includes("1.1.0")) problems.push("更新检查结果未显示最新版本");
  if (updateView.downloadDisabled) problems.push("发现更新后下载按钮仍禁用");
  await evaluate("document.getElementById('btnDownload').click()");
  await sleep(250);
  const downloadView = await evaluate(`({
    tip: document.getElementById('updTip')?.textContent,
    installDisabled: document.getElementById('btnInstall')?.disabled,
    installPath: document.getElementById('btnInstall')?.dataset.path
  })`);
  if (downloadView.installDisabled || !downloadView.installPath) {
    problems.push("下载完成后安装按钮未启用");
  }
  await screenshot("panel-about");

  await send("Emulation.setDeviceMetricsOverride", {
    width: 356, height: 552, deviceScaleFactor: 1, mobile: false,
  });
  await send("Page.navigate", { url: pathToFileURL(menuHarness).href });
  for (let attempt = 0; attempt < 60; attempt++) {
    await sleep(200);
    if (await evaluate("document.querySelectorAll('#featuredActions .action-card').length === 8")) break;
  }
  const menuView = await evaluate(`({
    featured: document.querySelectorAll('#featuredActions .action-card').length,
    commands: document.querySelectorAll('[data-command]').length,
    scale: document.getElementById('scaleLabel')?.textContent,
    rootBorder: getComputedStyle(document.querySelector('.menu-shell')).borderTopWidth,
    avatar: (() => {
      const head = document.querySelector('.menu-head');
      const box = document.getElementById('avatar');
      const image = box.querySelector('.avatar-image');
      const rect = box.getBoundingClientRect();
      const imageRect = image.getBoundingClientRect();
      const headRect = head.getBoundingClientRect();
      return {
        loaded: image.complete && image.naturalWidth === 128 && image.naturalHeight === 128,
        objectFit: getComputedStyle(image).objectFit,
        centerOffsetX: Math.abs((rect.left + rect.right) / 2 - (imageRect.left + imageRect.right) / 2),
        centerOffsetY: Math.abs((rect.top + rect.bottom) / 2 - (headRect.top + headRect.bottom) / 2),
        headHeight: headRect.height,
        minHeight: getComputedStyle(head).minHeight,
        paddingTop: getComputedStyle(head).paddingTop,
        paddingBottom: getComputedStyle(head).paddingBottom,
      };
    })(),
    contextMenuPrevented: (() => {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
      document.querySelector('#featuredActions .action-card')?.dispatchEvent(event);
      return event.defaultPrevented;
    })(),
    overflow: document.documentElement.scrollHeight <= window.innerHeight + 2
  })`);
  if (menuView.featured !== 8) problems.push(`右键菜单精选动作为 ${menuView.featured}，期望 8`);
  if (menuView.commands < 6) problems.push(`右键菜单命令数量不足: ${menuView.commands}`);
  if (menuView.rootBorder !== "0px") problems.push("舞台菜单外框仍可见");
  if (!menuView.avatar.loaded || menuView.avatar.objectFit !== "contain") {
    problems.push(`舞台菜单头像资源未完整载入: ${JSON.stringify(menuView.avatar)}`);
  }
  if (menuView.avatar.centerOffsetX > 1 || menuView.avatar.centerOffsetY > 1 || menuView.avatar.headHeight < 70) {
    problems.push(`舞台标题栏头像未垂直居中: ${JSON.stringify(menuView.avatar)}`);
  }
  if (!menuView.contextMenuPrevented) problems.push("舞台菜单仍显示浏览器默认右键菜单");
  if (!menuView.overflow) problems.push("右键菜单发生纵向溢出");
  await evaluate(`(() => {
    const button = document.querySelector('#featuredActions .action-card');
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, pointerType: 'mouse' }));
  })()`);
  await sleep(150);
  const featuredCalls = await evaluate("window.__calls");
  if (!featuredCalls.some((call) => call.command === "play_action" && call.args?.action)) {
    problems.push("舞台菜单动作按钮未调用 play_action");
  }
  await screenshot("context-menu");
  await evaluate("window.__calls.length = 0");
  await evaluate(`(() => {
    const button = document.querySelector('[data-command="toggle"]');
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, pointerType: 'mouse' }));
  })()`);
  await sleep(150);
  const visibilityCalls = await evaluate("window.__calls");
  if (!visibilityCalls.some((call) => call.command === "toggle_pet_visibility")) {
    problems.push("托盘菜单的显示/隐藏命令未切换桌宠可见性");
  }
  await evaluate("window.__calls.length = 0");
  await evaluate(`(() => {
    const button = document.querySelector('[data-command="chat"]');
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, pointerType: 'mouse' }));
  })()`);
  await sleep(250);
  const customMenuCalls = await evaluate("window.__calls");
  const menuNative = await evaluate("window.__nativeCalls");
  if (!customMenuCalls.some((call) => call.command === "open_utility" && call.args?.kind === "chat")) {
    problems.push("右键菜单未打开聊天窗口");
  }
  if (!menuNative.close) problems.push("右键菜单执行命令后未销毁窗口");

  await send("Emulation.setDeviceMetricsOverride", {
    width: 460, height: 680, deviceScaleFactor: 1, mobile: false,
  });
  await send("Page.navigate", { url: pathToFileURL(chatHarness).href });
  for (let attempt = 0; attempt < 60; attempt++) {
    await sleep(150);
    if (await evaluate("Boolean(document.querySelector('.message-list .bubble'))")) break;
  }
  for (let attempt = 0; attempt < 30; attempt++) {
    await sleep(50);
    if (await evaluate("Boolean(document.getElementById('chatAvatar')?.style.backgroundImage)")) break;
  }
  const chatView = await evaluate(`({
    hasComposer: Boolean(document.getElementById('input') && document.getElementById('send')),
    hasAiNotice: document.querySelector('.notice')?.textContent.includes('AI 生成说明'),
    hasPrivacyNotice: document.querySelector('.notice')?.textContent.includes('隐私说明'),
    supportsImages: !document.getElementById('pickImage')?.disabled,
    capability: document.getElementById('capabilityHint')?.textContent,
    backdrop: getComputedStyle(document.body).backgroundColor,
    frameBackground: getComputedStyle(document.querySelector('.window-frame')).backgroundImage,
    frameRadius: getComputedStyle(document.querySelector('.window-frame')).borderRadius,
    frameBorder: getComputedStyle(document.querySelector('.window-frame')).borderTopWidth,
    avatar: (() => {
      const element = document.getElementById('chatAvatar');
      const style = getComputedStyle(element);
      return {
        image: style.backgroundImage,
        size: style.backgroundSize,
        position: style.backgroundPosition.split(/\\s+/).map(parseFloat),
        width: element.clientWidth,
        height: element.clientHeight
      };
    })(),
    overflow: document.documentElement.scrollHeight <= window.innerHeight + 2
  })`);
  if (!chatView.hasComposer) problems.push("聊天窗口缺少输入区");
  if (!chatView.hasAiNotice || !chatView.hasPrivacyNotice) problems.push("聊天窗口说明不完整");
  if (!chatView.supportsImages) problems.push("聊天页图片上传入口未启用");
  if (!chatView.capability?.includes("上下文")) problems.push("聊天页未显示模型容量");
  if (!chatView.capability?.includes("推理 高")) problems.push("聊天页未显示当前推理档位");
  if (chatView.backdrop !== "rgba(0, 0, 0, 0)" && chatView.backdrop !== "transparent") {
    problems.push("聊天窗口外围未透明，会出现矩形底色");
  }
  if (!chatView.frameBackground || chatView.frameBackground === "none") {
    problems.push("聊天窗口圆角面板没有实色内容背景");
  }
  if (chatView.frameBorder !== "0px") problems.push("工具窗口外框仍可见");
  if (
    !chatView.avatar.image.includes("avatar.webp") ||
    chatView.avatar.size !== "contain" ||
    chatView.avatar.position.join(" ") !== "50 50"
  ) {
    problems.push(`聊天头像完整适配错误: ${JSON.stringify(chatView.avatar)}`);
  }
  if (chatView.frameRadius !== "24px") problems.push("聊天窗口圆角面板半径不是 24px");
  if (!chatView.overflow) problems.push("聊天窗口发生纵向溢出");
  const markdownView = await evaluate(`(() => {
    const tick = String.fromCharCode(96);
    const sample = '**重点** 和 ' + tick + '代码' + tick + '\\n- 第一项\\n- 第二项\\n[链接](https://example.com)\\n<script>alert(1)</script>';
    const host = document.createElement('div');
    window.renderTiaotiaoMarkdown(host, sample);
    return {
      strong: host.querySelectorAll('strong').length,
      code: host.querySelectorAll('code').length,
      items: host.querySelectorAll('li').length,
      links: host.querySelectorAll('a').length,
      scripts: host.querySelectorAll('script').length,
      text: host.textContent
    };
  })()`);
  if (markdownView.strong !== 1 || markdownView.code !== 1 || markdownView.items !== 2 || markdownView.links !== 1) {
    problems.push(`Markdown 渲染不完整: ${JSON.stringify(markdownView)}`);
  }
  if (markdownView.scripts !== 0 || !markdownView.text.includes("<script>alert(1)</script>")) {
    problems.push("Markdown 渲染没有转义模型输出里的 HTML");
  }
  await evaluate("addMessage('assistant', '**重点** 回复')");
  const renderedReply = await evaluate("Boolean(document.querySelector('#messages .message-text strong'))");
  if (!renderedReply) problems.push("聊天回复没有按 Markdown 渲染");
  const headerDragBefore = await evaluate("window.__nativeCalls.startDragging");
  await evaluate(`document.querySelector('.head-copy').dispatchEvent(
    new PointerEvent('pointerdown', { bubbles: true, button: 0 })
  )`);
  const headerDragAfter = await evaluate("window.__nativeCalls.startDragging");
  if (headerDragAfter <= headerDragBefore) problems.push("聊天窗口标题文字区域无法触发拖动");
  await evaluate(`(async () => {
    const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z8pQAAAAASUVORK5CYII=';
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const file = new File([bytes], 'tiny.png', { type: 'image/png' });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const imageInput = document.getElementById('imageInput');
    Object.defineProperty(imageInput, 'files', { value: transfer.files, configurable: true });
    imageInput.dispatchEvent(new Event('change'));
    document.getElementById('pathInput').value = 'D:\\\\资料\\\\演出安排.md';
    document.getElementById('readPath').click();
    await new Promise((resolve) => setTimeout(resolve, 700));
  })()`);
  const attachmentCount = await evaluate("document.querySelectorAll('#attachments .attachment-chip').length");
  if (attachmentCount < 2) problems.push(`聊天附件未生成，实际 ${attachmentCount}`);
  await evaluate(`(() => {
    document.getElementById('input').value = '看看这些附件';
    document.getElementById('send').click();
  })()`);
  await sleep(300);
  const chatCalls = await evaluate("window.__calls");
  const chatErrors = await evaluate("window.__errors");
  if (chatErrors.length) problems.push(`聊天页运行错误: ${JSON.stringify(chatErrors)}`);
  const readCall = chatCalls.find((call) => call.command === "read_local_file");
  if (!readCall?.args?.path?.includes("演出安排.md")) problems.push("聊天页未调用路径读文件");
  const aiCall = chatCalls.find((call) => call.command === "ai_chat");
  if (aiCall?.args?.purpose !== "chat") problems.push("对话请求未显式标记为 chat 用途");
  const sentAttachments = aiCall?.args?.messages
    ?.find((message) => message.role === "user" && (message.attachments?.length || 0) > 0)
    ?.attachments || [];
  const chatDebug = {
    commands: chatCalls.map((call) => call.command),
    attachmentKinds: sentAttachments.map((item) => item.kind),
    messages: aiCall?.args?.messages?.map((message) => ({
      role: message.role,
      keys: Object.keys(message),
      attachmentCount: message.attachments?.length || 0,
    })) || [],
  };
  if (!sentAttachments.some((item) => item.kind === "image")) problems.push("聊天图片未进入 AI 请求");
  if (!sentAttachments.some((item) => item.kind === "text")) problems.push("路径文件未进入 AI 请求");
  await evaluate(`window.__eventHandlers['chat-topic']({
    payload: '刚才那句主动回应应该出现在聊天气泡里'
  })`);
  await sleep(100);
  const inheritedTopic = await evaluate(`(() => {
    const bubbles = [...document.querySelectorAll('.message-list .msg.assistant .bubble')];
    return {
      last: bubbles.at(-1)?.textContent || '',
      input: document.getElementById('input').value
    };
  })()`);
  if (!inheritedTopic.last.includes("刚才那句主动回应")) problems.push("继承话题未作为 assistant 消息进入聊天");
  if (inheritedTopic.input) problems.push("继承话题仍被写入输入框");
  const memoryNote = await evaluate("document.querySelector('.memory-note')?.textContent || ''");
  if (!memoryNote.includes("喜欢简短清晰的舞台提醒")) problems.push("聊天页未提示已记录偏好");
  await evaluate("document.getElementById('close').click()");
  await sleep(100);
  if (!(await evaluate("window.__nativeCalls.hide"))) {
    problems.push("聊天窗口关闭按钮未改为隐藏而是销毁窗口");
  }
  await screenshot("chat");

  await send("Emulation.setDeviceMetricsOverride", {
    width: 460, height: 900, deviceScaleFactor: 1, mobile: false,
  });
  await send("Page.navigate", { url: pathToFileURL(settingsHarness).href });
  for (let attempt = 0; attempt < 60; attempt++) {
    await sleep(150);
    if (await evaluate("Boolean(document.getElementById('modelHint')?.textContent)")) break;
  }
  const settingsWindow = await evaluate(`({
    base: document.getElementById('baseUrl')?.value,
    apiStyle: document.getElementById('apiStyle')?.value,
    apiStyleOptions: [...document.querySelectorAll('#apiStyle option')].map((option) => option.value),
    modelHint: document.getElementById('modelHint')?.textContent,
    save: Boolean(document.getElementById('save')),
    context: document.getElementById('contextTokens')?.value,
    output: document.getElementById('maxOutputTokens')?.value,
    supportsImages: document.getElementById('supportsImages')?.checked,
    supportsReasoning: document.getElementById('supportsReasoning')?.checked,
    reasoningEffort: document.getElementById('reasoningEffort')?.value,
    reasoningOptions: [...document.querySelectorAll('#reasoningEffort option')].map((option) => option.value),
    roam: document.getElementById('roam')?.checked,
    preferenceItems: document.querySelectorAll('#preferenceList .item').length,
    overflow: document.documentElement.scrollHeight <= window.innerHeight + 2
  })`);
  if (settingsWindow.base !== "https://api.deepseek.com") problems.push("独立设置窗接口地址未回填");
  if (settingsWindow.apiStyle !== "auto" || !["auto", "responses", "chat"].every((value) => settingsWindow.apiStyleOptions.includes(value))) {
    problems.push(`独立设置窗接口类型回填不正确: ${settingsWindow.apiStyle} / ${settingsWindow.apiStyleOptions}`);
  }
  if (!settingsWindow.save) problems.push("独立设置窗缺少保存按钮");
  if (settingsWindow.context !== "32K" || settingsWindow.output !== "512") {
    problems.push("独立设置窗模型容量未回填");
  }
  if (!settingsWindow.supportsImages) problems.push("独立设置窗图像能力未回填");
  if (!settingsWindow.supportsReasoning || settingsWindow.reasoningEffort !== "high") problems.push("独立设置窗推理能力或档位未回填");
  if (!["minimal", "xhigh"].every((value) => settingsWindow.reasoningOptions.includes(value))) {
    problems.push("独立设置窗缺少 minimal / xhigh 推理档位");
  }
  if (settingsWindow.preferenceItems !== 1) problems.push("独立设置窗未回填本地用户偏好");
  if (settingsWindow.roam !== true) problems.push("独立设置窗未回填 AI 漫游开关");
  const keyHintBefore = await evaluate("document.getElementById('apiKeyHint')?.textContent || ''");
  if (!keyHintBefore.includes('尚未保存')) problems.push(`未配置 Key 时状态提示不正确: ${keyHintBefore}`);
  await evaluate(`(() => {
    document.getElementById('apiKey').value = 'sk-verify-ui-123456';
    document.getElementById('apiStyle').value = 'chat';
    document.getElementById('save').click();
  })()`);
  for (let attempt = 0; attempt < 40; attempt++) {
    await sleep(100);
    if ((await evaluate("document.getElementById('status')?.textContent || ''")).includes('已保存')) break;
  }
  const keySave = await evaluate(`({
    calls: window.__calls.filter((call) => call.command === 'save_api_key'),
    status: document.getElementById('status')?.textContent || '',
    hint: document.getElementById('apiKeyHint')?.textContent || '',
    cleared: document.getElementById('apiKey').value === ''
  })`);
  if (!keySave.calls.length || keySave.calls.at(-1).args?.key !== 'sk-verify-ui-123456') {
    problems.push('AI 设置保存时没有调用 save_api_key');
  }
  if (!keySave.hint.includes('已保存 API Key')) problems.push(`保存后密钥状态未更新: ${keySave.hint}`);
  if (!keySave.cleared) problems.push('保存后密钥输入框未清空');
  const savedStyle = await evaluate("window.__calls.filter((call) => call.command === 'save_settings').at(-1)?.args?.settings?.ai_api_style");
  if (savedStyle !== 'chat') problems.push(`接口类型没有随设置一起保存: ${savedStyle}`);
  const savedRoam = await evaluate("window.__calls.filter((call) => call.command === 'save_settings').at(-1)?.args?.settings?.ai_roam");
  if (savedRoam !== true) problems.push(`AI 漫游开关没有随设置一起保存: ${savedRoam}`);
  await evaluate("document.getElementById('test').click()");
  for (let attempt = 0; attempt < 40; attempt++) {
    await sleep(100);
    if ((await evaluate("document.getElementById('status')?.textContent || ''")).includes('连接成功')) break;
  }
  const testStatus = await evaluate("document.getElementById('status')?.textContent || ''");
  if (!testStatus.includes('Chat Completions')) problems.push(`连接测试没有显示实际协议: ${testStatus}`);
  await screenshot("settings");

  await send("Emulation.setDeviceMetricsOverride", {
    width: 480, height: 620, deviceScaleFactor: 1, mobile: false,
  });
  await send("Page.navigate", { url: pathToFileURL(scheduleHarness).href });
  for (let attempt = 0; attempt < 60; attempt++) {
    await sleep(150);
    if (await evaluate("Boolean(document.getElementById('scheduledAt')?.value)")) break;
  }
  const scheduleView = await evaluate(`({
    hasAdd: Boolean(document.getElementById('add')),
    hasTime: Boolean(document.getElementById('scheduledAt')?.value),
    empty: document.getElementById('list')?.textContent
  })`);
  if (!scheduleView.hasAdd || !scheduleView.hasTime) problems.push("日程窗口表单未初始化");
  await screenshot("schedule");

  await send("Emulation.setDeviceMetricsOverride", {
    width: 330, height: 190, deviceScaleFactor: 1, mobile: false,
  });
  await send("Page.navigate", { url: pathToFileURL(scaleHarness).href });
  for (let attempt = 0; attempt < 60; attempt++) {
    await sleep(150);
    if (await evaluate("document.getElementById('value')?.textContent === '100%'")) break;
  }
  const scaleView = await evaluate(`({
    min: document.getElementById('slider')?.min,
    max: document.getElementById('slider')?.max,
    step: document.getElementById('slider')?.step,
    presets: document.querySelectorAll('[data-scale]').length,
    preset125: (() => {
      document.querySelector('[data-scale="125"]')?.click();
      return document.getElementById('value')?.textContent;
    })(),
    overflow: document.documentElement.scrollHeight <= window.innerHeight + 2
  })`);
  if (scaleView.min !== "75" || scaleView.max !== "200" || scaleView.step !== "5") {
    problems.push(`缩放步进错误: ${JSON.stringify(scaleView)}`);
  }
  if (scaleView.presets !== 5) problems.push(`缩放预设数量为 ${scaleView.presets}`);
  if (scaleView.preset125 !== "125%") problems.push(`125% 预设被错误取整为 ${scaleView.preset125}`);
  if (!scaleView.overflow) problems.push("缩放窗口发生纵向溢出");
  await screenshot("scale");

  await send("Emulation.setDeviceMetricsOverride", {
    width: 192, height: 208, deviceScaleFactor: 1, mobile: false,
  });
  await send("Page.navigate", { url: pathToFileURL(harness).href });
  for (let attempt = 0; attempt < 60; attempt++) {
    await sleep(200);
    if (await evaluate("!!(window.__pet && window.__pet.state().name === 'princess_pose')")) break;
  }
  const speechView = await evaluate(`({
    embeddedBubble: Boolean(document.getElementById('bubble')),
    speechRequests: window.__calls.filter((call) => call.command === 'show_speech').length,
    viewportHeight: window.innerHeight,
    canvasHeight: document.getElementById('stage').getBoundingClientRect().height
  })`);
  if (speechView.embeddedBubble) problems.push("主宠窗口保留了会产生重复气泡的旧元素");
  if (speechView.canvasHeight > speechView.viewportHeight + 1) problems.push("桌宠画布超出主窗口高度");
  await screenshot("pet-without-duplicate-bubble");
  const speechNative = await evaluate("window.__nativeCalls");
  if (speechNative.close) problems.push("显示独立气泡不应关闭桌宠窗口");
  const quickReaction = await evaluate(`(async () => {
    settings = { ...settings, ai_enabled: true };
    aiKeyConfigured = true;
    window.__calls.length = 0;
    pat();
    await new Promise((resolve) => setTimeout(resolve, 500));
    return window.__calls.filter((call) => call.command === 'show_speech').map((call) => call.args.text);
  })()`);
  if (!quickReaction.some((text) => String(text).includes('刚从聊天里回来'))) {
    problems.push(`接入 AI 后摸头气泡没有换成角色化台词: ${JSON.stringify(quickReaction)}`);
  }
  const roamView = await evaluate(`(async () => {
    settings = { ...settings, ai_enabled: true, ai_roam: true };
    aiKeyConfigured = true;
    window.__calls.length = 0;
    const moved = await window.__pet.roamOnce();
    const moves = window.__calls.filter((call) => call.command === 'window_move');
    return {
      moved,
      moves: moves.length,
      dx: Math.round(moves.reduce((sum, call) => sum + Number(call.args?.dx || 0), 0)),
      saved: window.__calls.some((call) => call.command === 'save_position'),
      plan: window.__pet.parseRoamPlan('{"move":"left","distance":9999,"action":"tiptoe","say":"走啦"}')
    };
  })()`);
  if (!roamView.moved || roamView.moves < 5 || roamView.dx !== 120) {
    problems.push(`AI 漫游没有按计划移动: ${JSON.stringify(roamView)}`);
  }
  if (!roamView.saved) problems.push("漫游后没有保存新位置");
  if (roamView.plan?.distance !== 240 || roamView.plan?.action !== 'tiptoe') {
    problems.push(`漫游计划没有做边界校验: ${JSON.stringify(roamView.plan)}`);
  }
  const edgePlan = await evaluate(`(() => {
    const bounds = { x: 1700, y: 600, width: 192, height: 208, work: { x: 0, y: 0, width: 1920, height: 1040 } };
    const space = window.__pet.spaceAround(bounds);
    const planned = window.__pet.parseRoamPlan('{"move":"right","distance":120,"action":"run","say":""}', space);
    return { space, planned };
  })()`);
  if (edgePlan.planned?.move !== 'left') {
    problems.push(`贴右边时没有改成往左走: ${JSON.stringify(edgePlan)}`);
  }
  if (!(edgePlan.planned?.distance <= 120)) {
    problems.push(`贴边距离没有收缩: ${JSON.stringify(edgePlan)}`);
  }
  const roamOff = await evaluate(`(async () => {
    settings = { ...settings, ai_roam: false };
    window.__calls.length = 0;
    const moved = await window.__pet.roamOnce();
    return { moved, moves: window.__calls.filter((call) => call.command === 'window_move').length };
  })()`);
  if (roamOff.moved || roamOff.moves) problems.push("关闭漫游设置后桌宠仍在移动");
  const actionLoop = await evaluate(`(async () => {
    window.__calls.length = 0;
    window.__eventHandlers['do-action']?.({ payload: { action: 'cheer' } });
    await new Promise((resolve) => setTimeout(resolve, 300));
    return window.__calls.filter((call) => call.command === 'ai_chat').length;
  })()`);
  if (actionLoop) problems.push("动作事件触发了 AI 请求，存在动作↔AI 回环");

  await send("Page.navigate", { url: pathToFileURL(speechHarness).href });
  for (let attempt = 0; attempt < 60; attempt++) {
    await sleep(100);
    if (await evaluate("document.getElementById('text')?.textContent === '点我继续聊'")) break;
  }
  await evaluate("document.getElementById('bubble').click()");
  await sleep(200);
  const continueCall = await evaluate("window.__calls.filter((call) => call.command === 'open_chat_from_speech').at(-1)");
  if (!continueCall) problems.push("点击气泡没有触发继续聊天");
  else if (continueCall.args?.topic !== '点我继续聊') {
    problems.push(`继续聊天没有携带气泡内容: ${JSON.stringify(continueCall.args)}`);
  }

  const report = {
    panel: { settingsView, updateView, downloadView },
    actions,
    proactiveView,
    runHeld,
    runAfter,
    patHeld,
    patAfter,
    shyHeld,
    shyAfter,
    dragAfter,
    nativeCalls,
    stageRatio,
    menuView,
    menuNative,
    chatView,
    chatDebug,
    settingsWindow,
    scheduleView,
    scaleView,
    speechView,
    speechNative,
    calls,
    problems,
  };
  console.log(JSON.stringify(report, null, 2));
  if (problems.length) process.exitCode = 1;
} finally {
  socket?.close();
  browser.kill();
  await sleep(250);
  try { rmSync(harness, { force: true }); } catch {}
  try { rmSync(panelHarness, { force: true }); } catch {}
  try { rmSync(menuHarness, { force: true }); } catch {}
  try { rmSync(chatHarness, { force: true }); } catch {}
  try { rmSync(settingsHarness, { force: true }); } catch {}
  try { rmSync(scheduleHarness, { force: true }); } catch {}
  try { rmSync(scaleHarness, { force: true }); } catch {}
  try { rmSync(speechHarness, { force: true }); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}


