const { invoke } = window.__TAURI__.core;
const { getCurrentWindow } = window.__TAURI__.window;
const { listen } = window.__TAURI__.event;
const win = getCurrentWindow();

document.addEventListener('contextmenu', (event) => {
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('input, textarea, [contenteditable="true"]')) return;
  event.preventDefault();
}, true);

const FEATURED = ['princess_pose', 'fanservice', 'tiptoe', 'sidestep', 'groove', 'spin', 'cheer', 'wave'];
const ZH = {
  princess_pose: '公主亮相', fanservice: '饭撒', tiptoe: '小碎步', sidestep: '闪身步',
  groove: '节拍舞', spin: '半转身', cheer: '超大的赞', wave: '挥手',
};
let manifest = null;
let thumbnailSheet = null;

function closeMenu() {
  win.close().catch(() => {});
}

function renderActions() {
  const box = document.getElementById('featuredActions');
  box.innerHTML = '';
  const cellW = Number(manifest.cell.w) || 192;
  const cellH = Number(manifest.cell.h) || 208;
  for (const id of FEATURED) {
    const meta = manifest.actions[id];
    if (!meta) continue;
    const thumbIndex = manifest.order.indexOf(id);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'action-card';
    button.dataset.action = id;
    button.title = ZH[id] || id;
    const thumb = document.createElement('canvas');
    thumb.className = 'action-thumb';
    thumb.width = 192;
    thumb.height = 208;
    thumb.style.width = `${(55 * cellW / cellH).toFixed(1)}px`;
    if (thumbnailSheet) {
      thumb.getContext('2d').drawImage(
        thumbnailSheet, thumbIndex * cellW, 0, cellW, cellH, 0, 0, 192, 208
      );
    }
    const label = document.createElement('span');
    label.textContent = ZH[id] || id;
    button.append(thumb, label);
    box.appendChild(button);
  }
}

function setAvatar() {
  const avatar = document.getElementById('avatar');
  avatar.querySelector('.avatar-image').src = 'assets/avatar.webp';
}

async function refreshState() {
  try {
    const settings = await invoke('get_settings');
    const pct = Math.round(Number(settings.scale || 1) * 100);
    document.getElementById('scaleLabel').textContent = `${pct}%`;
  } catch (_) {}
  try {
    document.getElementById('menuVersion').textContent = 'v' + await invoke('app_version');
  } catch (_) {}
}

async function runCommand(command) {
  try {
    if (command === 'chat') await invoke('open_utility', { kind: 'chat', topic: null });
    if (command === 'schedule') await invoke('open_utility', { kind: 'schedule', topic: null });
    if (command === 'settings') await invoke('open_utility', { kind: 'ai-settings', topic: null });
    if (command === 'scale') await invoke('open_utility', { kind: 'scale', topic: null });
    if (command === 'toggle') await invoke('toggle_pet_visibility');
    if (command === 'quit') await invoke('quit_app');
  } finally {
    if (command !== 'quit') closeMenu();
  }
}

document.addEventListener('pointerdown', (event) => {
  const target = event.target.closest('[data-action],[data-command]');
  if (!target) return;
  event.preventDefault();
  event.stopPropagation();
  if (target.dataset.action) {
    invoke('play_action', { action: target.dataset.action }).catch(() => {});
    closeMenu();
    return;
  }
  runCommand(target.dataset.command);
});

document.getElementById('allActions').addEventListener('click', async () => {
  try { await invoke('open_panel', { kind: 'action', topic: null }); } finally { closeMenu(); }
});
document.getElementById('close').addEventListener('click', closeMenu);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeMenu();
});
window.addEventListener('blur', () => setTimeout(closeMenu, 120));

async function boot() {
  manifest = await fetch('assets/pet.json').then((response) => response.json());
  thumbnailSheet = await new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = 'assets/thumbnails.webp';
  });
  renderActions();
  setAvatar();
  await refreshState();
  await listen('menu-refresh', refreshState);
}

boot().catch((error) => {
  document.querySelector('.menu-shell').textContent = `菜单加载失败：${error}`;
});
