const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const { getCurrentWindow } = window.__TAURI__.window;
const win = getCurrentWindow();
document.addEventListener('contextmenu', (event) => {
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('input, textarea, [contenteditable="true"]')) return;
  event.preventDefault();
}, true);
const bubble = document.getElementById('bubble');
const textEl = document.getElementById('text');
let currentTopic = '';
let hideTimer = null;

function hideNow() {
  invoke('clear_current_speech').catch(() => {});
  win.close().catch(() => {});
}

function scheduleHide(duration) {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(hideNow, duration);
}

function paint(payload = {}) {
  const text = String(payload.text || '跳跳在这里呀。').slice(0, 180);
  currentTopic = String(payload.topic || text);
  textEl.textContent = text;
  bubble.classList.remove('show');
  requestAnimationFrame(() => requestAnimationFrame(() => bubble.classList.add('show')));
  scheduleHide(Math.max(1200, Math.min(30000, Number(payload.duration_ms) || 9000)));
}

async function continueTopic() {
  const topic = currentTopic;
  clearTimeout(hideTimer);
  try {
    // Opening the chat and closing this bubble must happen in the main process:
    // closing the window first would destroy this renderer before it can ask.
    await invoke('open_chat_from_speech', { topic });
  } catch (_) {
    invoke('clear_current_speech').catch(() => {});
    win.close().catch(() => {});
  }
}

listen('speech-text', (event) => paint(event.payload || {}));
invoke('get_current_speech').then((payload) => { if (payload) paint(payload); }).catch(() => {});
bubble.addEventListener('click', continueTopic);
bubble.addEventListener('mouseenter', () => clearTimeout(hideTimer));
bubble.addEventListener('mouseleave', () => scheduleHide(2600));
bubble.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    continueTopic();
  }
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    invoke('clear_current_speech').catch(() => {});
    win.close().catch(() => {});
  }
});
