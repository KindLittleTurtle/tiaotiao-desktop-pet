(() => {
  const { getCurrentWindow } = window.__TAURI__.window;
  const win = getCurrentWindow();
  document.addEventListener('contextmenu', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('input, textarea, [contenteditable="true"]')) return;
    event.preventDefault();
  }, true);
  document.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const handle = event.target.closest?.('[data-window-drag]');
    if (!handle) return;
    if (event.target.closest?.('button, input, select, textarea, a, [contenteditable="true"]')) return;
    event.preventDefault();
    win.startDragging().catch(() => {});
  });
})();
