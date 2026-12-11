const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const { getCurrentWindow } = window.__TAURI__.window;
const slider = document.getElementById('slider');
const valueEl = document.getElementById('value');
const closeBtn = document.getElementById('close');

function paint(pct) {
  pct = Math.max(75, Math.min(200, Math.round(Number(pct) / 5) * 5));
  valueEl.textContent = `${pct}%`;
  slider.value = String(pct);
  const ratio = (pct - 75) / (200 - 75) * 100;
  slider.style.setProperty('--pct', `${ratio}%`);
}

slider.addEventListener('input', async () => {
  paint(slider.value);
  await invoke('set_scale', { scale: Number(slider.value) / 100 }).catch(() => {});
});
closeBtn.addEventListener('click', () => getCurrentWindow().hide());
document.querySelectorAll('[data-scale]').forEach((button) => {
  button.addEventListener('click', async () => {
    const pct = Number(button.dataset.scale);
    paint(pct);
    await invoke('set_scale', { scale: pct / 100 }).catch(() => {});
  });
});
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeBtn.click(); });
listen('scale-changed', (event) => paint(Number(event.payload) * 100));
invoke('get_settings').then((settings) => paint((settings.scale || 1) * 100)).catch(() => paint(100));
