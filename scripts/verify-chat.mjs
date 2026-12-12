import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import electron from 'electron';

const root = fileURLToPath(new URL('../', import.meta.url));
const testDir = join(root, 'dist-electron');
await mkdir(testDir, { recursive: true });
const profile = await mkdtemp(join(testDir, 'chat-test-'));
const requests = [];
const replies = ['**接住挥手**\n[action:wave]', '我来欢呼。\n【欢呼】', '普通文字。\n[action:unknown]'];
const server = createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  requests.push({ url: request.url, body: JSON.parse(body) });
  const text = replies.shift() || '多余请求';
  const payload = request.url.endsWith('/chat/completions')
    ? { choices: [{ message: { content: text } }] }
    : { output_text: text };
  response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload));
});

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function waitFor(check, label) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(80);
  }
  throw new Error(`等待超时：${label}`);
}

const sockets = [];
let child;
let startupOutput = '';
try {
  const apiPort = await listen(server);
  const reserved = createTcpServer();
  const debugPort = await listen(reserved);
  await new Promise((resolve, reject) => reserved.close(error => error ? reject(error) : resolve()));
  await writeFile(join(profile, 'settings.json'), JSON.stringify({
    ai_base_url: `http://127.0.0.1:${apiPort}`,
    ai_model: 'local-chat-fixture',
    auto_interact: false,
    ai_roam: false,
  }));
  const packagedExe = process.env.TIAOTIAO_TEST_EXE;
  const appArgs = packagedExe ? [] : ['.'];
  child = spawn(packagedExe || electron, [...appArgs, '--no-sandbox', `--remote-debugging-port=${debugPort}`, '--utility=panel'], {
    cwd: root,
    env: { ...process.env, TIAOTIAO_USER_DATA: profile, APPDATA: profile, TEMP: profile },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', chunk => { startupOutput = (startupOutput + chunk).slice(-3000); });
  }

  async function renderer(page) {
    const target = await waitFor(async () => {
      if (child.exitCode !== null) throw new Error(`Electron 退出码 ${child.exitCode}\n${startupOutput}`);
      try {
        const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
        return (await response.json()).find(({ url }) => new URL(url).pathname.endsWith(`/${page}.html`));
      } catch { return null; }
    }, page);
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    sockets.push(socket);
    await once(socket, 'open');
    let nextId = 0;
    const pending = new Map();
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      const command = pending.get(message.id);
      if (!command) return;
      pending.delete(message.id);
      if (message.error) command.reject(new Error(message.error.message));
      else command.resolve(message.result);
    });
    socket.addEventListener('close', () => {
      for (const command of pending.values()) command.reject(new Error(`${page} 已关闭`));
      pending.clear();
    });
    return async expression => {
      const id = ++nextId;
      const result = await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
      });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    };
  }

  const panel = await renderer('panel');
  const pet = await renderer('index');
  await waitFor(() => panel("document.querySelectorAll('.act').length === 24"), '控制台载入');
  await waitFor(() => pet("Boolean(window.__pet)"), '桌宠播放器载入');
  await pet(`(() => {
    const context = document.getElementById('stage').getContext('2d');
    const drawImage = context.drawImage;
    window.__drawnActions = new Set();
    context.drawImage = function (image, ...args) {
      const result = drawImage.call(this, image, ...args);
      window.__drawnActions.add(image.src.split('/').pop());
      return result;
    };
  })()`);
  await panel(`document.querySelector('[data-tab="settings"]').click()`);
  await waitFor(() => panel("document.getElementById('setModel').value === 'local-chat-fixture'"), '加载模型设置');
  await panel(`document.getElementById('setContextTokens').value='1M';
    document.getElementById('setMaxOutputTokens').value='384k';
    document.getElementById('btnSaveAll').click()`);
  await waitFor(() => panel("document.getElementById('saveTip').textContent.includes('已保存')"), '大上下文设置保存');
  const saved = await panel("window.tiaotiao.invoke('get_settings')");
  assert.equal(saved.ai_context_tokens, 1048576);
  assert.equal(saved.ai_max_output_tokens, 393216);
  await panel("window.tiaotiao.invoke('save_api_key', { key: 'local-test-key' })");
  const initialGeneration = await pet("window.tiaotiao.invoke('auto_generation')");
  assert.notEqual(initialGeneration, null);
  await pet("window.tiaotiao.invoke('save_settings',{settings:{ai_roam:true}})");
  await waitFor(() => pet("settings.ai_roam === true"), '开启漫游');
  replies.unshift('{"move":"left","distance":90,"action":"tiptoe","say":"快看我的小碎步！"}');
  assert.equal(await pet("window.__pet.roamOnce()"), true);
  const walkSpeech = await renderer('speech');
  await waitFor(() => walkSpeech("document.getElementById('text')?.textContent === '快看我的小碎步！'"), '漫游模型气泡');
  replies.unshift('{"move":"right","distance":90,"action":"tiptoe","say":""}');
  assert.equal(await pet("window.__pet.roamOnce()"), true);
  await waitFor(() => walkSpeech("document.getElementById('text')?.textContent.includes('小碎步，路过') || document.getElementById('text')?.textContent.includes('脚尖轻轻')"), '漫游本地气泡');
  assert.equal(requests.length, 2);
  requests.length = 0;
  await panel(`(async () => {
    document.querySelector('[data-tab="ai"]').click();
    const input = document.querySelector('#pane-ai textarea');
    input.value = '直拍拍糊了，请挥手';
    document.getElementById('send').click();
  })()`);
  await waitFor(() => panel("document.querySelector('#pane-ai').textContent.includes('接住挥手')"), '控制台收到回复');
  await waitFor(() => pet("window.__drawnActions.has('wave.webp')"), '桌宠画布实际绘出挥手');
  assert.equal(await pet("window.tiaotiao.invoke('auto_generation')"), null);
  assert.equal(await pet("window.__pet.roamOnce()"), false);
  const firstSpeech = await renderer('speech');
  await waitFor(() => firstSpeech("document.getElementById('text')?.textContent === '接住挥手'"), '跳跳单聊气泡去除 Markdown');
  await panel("document.getElementById('aiOpenWindow').click()");
  const chat = await renderer('chat');
  await waitFor(() => chat("document.querySelector('.message-list strong')?.textContent === '接住挥手'"), '独立窗口继承控制台的回复与 Markdown');
  assert.equal(await panel("document.querySelector('#pane-ai .message-list strong')?.textContent"), '接住挥手');
  assert.equal(await panel("Boolean(document.querySelector('#pane-ai #pickImage') && document.querySelector('#pane-ai #togglePath'))"), true);

  await waitFor(() => pet("window.__pet.state().name === 'idle'"), '挥手后恢复待机');
  await chat(`(async () => {
    await window.tiaotiao.invoke('save_settings', { settings: { ai_api_style: 'chat' } });
    document.getElementById('input').value = '和四眼跳双鸡舞，请欢呼';
    document.getElementById('send').click();
  })()`);
  await waitFor(() => panel("document.querySelector('#pane-ai .message-list').textContent.includes('我来欢呼')"), '独立窗口回复同步回控制台');
  await waitFor(() => pet("window.__drawnActions.has('cheer.webp')"), '桌宠画布实际绘出欢呼');
  assert.match(requests[0].body.instructions, /收住的时候我多停一拍/);
  assert.equal(requests[0].body.max_output_tokens, 393216);
  assert.equal(requests[1].body.max_tokens, 393216);
  assert.match(requests[1].body.messages[0].content, /星际鸡的四眼/);
  for (const instructions of [requests[0].body.instructions, requests[1].body.messages[0].content]) {
    assert.match(instructions, /公主架子，通常只能端住一拍/);
    assert.doesNotMatch(instructions, /审核稿|待确认的公开信息|资料来源|白纱裙/);
  }
  assert.deepEqual(requests.map(({ url }) => url), ['/responses', '/chat/completions']);
  assert.deepEqual(requests[1].body.messages.slice(1).map(({ content }) => content), ['直拍拍糊了，请挥手', '**接住挥手**', '和四眼跳双鸡舞，请欢呼']);

  await waitFor(() => pet("window.__pet.state().name === 'idle'"), '欢呼后恢复待机');
  await chat("document.getElementById('input').value = '继续聊天'; document.getElementById('send').click()");
  await waitFor(() => chat("document.querySelector('.message-list').textContent.includes('普通文字')"), '未知动作的正常回复');
  assert.equal(await pet("window.__pet.state().name"), 'idle');
  assert.equal(await chat("document.querySelector('.message-list').textContent.includes('[action:')"), false);
  const plain = await renderer('speech');
  await waitFor(() => plain("document.getElementById('text')?.textContent === '普通文字。'"), '无动作回复也要弹气泡');
  await pet(`window.tiaotiao.invoke('show_speech', {text:'过期主动搭话', proactive:true, generation:${initialGeneration}})`);
  assert.equal(await pet("window.tiaotiao.invoke('get_current_speech').then(v=>v.text)"), '普通文字。');
  await plain("setTimeout(()=>document.getElementById('bubble').click(), 20); true");
  await waitFor(() => pet("window.tiaotiao.invoke('get_current_speech').then(v=>!v)"), '点击单聊气泡续聊');
  assert.equal(await pet("window.tiaotiao.invoke('get_chat').then(v=>v.messages.length)"), 6);
  replies.push('{"text":"这是气泡话题","action":"');
  const line = await pet("window.__pet.generateProactiveLine('tiptoe')");
  assert.equal(line, '这是气泡话题');
  assert.equal(requests.at(-1).body.max_tokens, 512);
  await pet(`window.tiaotiao.invoke('show_speech', { text: ${JSON.stringify(line)}, durationMs: 5000 })`);
  const speech = await renderer('speech');
  await waitFor(() => speech("document.getElementById('text')?.textContent === '这是气泡话题'"), '气泡加载');
  await speech("document.getElementById('bubble').click()").catch(error => {
    if (!error.message.includes('已关闭')) throw error;
  });
  for (const view of [panel, chat]) {
    await waitFor(() => view("document.querySelector('.message-list').textContent.includes('这是气泡话题')"), '气泡话题同步');
    assert.equal(await view("[...document.querySelectorAll('.message-list .msg.assistant')].filter(row => row.textContent.includes('这是气泡话题')).length"), 1);
  }
  await chat("document.getElementById('clear').click()");
  await waitFor(() => panel("!document.querySelector('#pane-ai .message-list').textContent.includes('接住挥手')"), '跨窗口清空');
  await chat(`(async () => {
    await window.tiaotiao.invoke('save_settings', { settings: { ai_enabled: false } });
    document.getElementById('input').value = '关闭 AI 后这条消息不应发送';
    document.getElementById('send').click();
  })()`);
  await waitFor(() => chat("document.getElementById('attachmentStatus').textContent.includes('启用对话')"), '关闭 AI 时两处共用的聊天入口禁用发送');
  assert.equal(requests.length, 4);
  await panel("window.tiaotiao.invoke('quit_app')").catch(() => {});
  console.log('OK: roam, chat bubbles with and without actions, quiet during chat, no duplicate history, both protocols');
} finally {
  for (const socket of sockets) socket.close();
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    await Promise.race([exited, delay(500)]);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await exited;
    }
  }
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
}
