const { invoke } = window.__TAURI__.core;
const { getCurrentWindow } = window.__TAURI__.window;

document.getElementById('restore').addEventListener('click', () => {
  invoke('restore_pet').catch(() => {}).finally(() => {
    getCurrentWindow().hide().catch(() => {});
  });
});
