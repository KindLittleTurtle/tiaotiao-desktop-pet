const { contextBridge, ipcRenderer } = require('electron');

const windowLabel = process.argv.find((argument) => argument.startsWith('--tiaotiao-window='))
  ?.slice('--tiaotiao-window='.length) || 'pet';

window.addEventListener('DOMContentLoaded', () => {
  const style = document.createElement('style');
  style.textContent = `
    [data-window-drag] { -webkit-app-region: drag; }
    [data-window-drag] button, [data-window-drag] input,
    [data-window-drag] select, [data-window-drag] a { -webkit-app-region: no-drag; }
  `;
  document.head.appendChild(style);
});

function windowAction(action, value) {
  return ipcRenderer.invoke('tauri:window-action', { label: windowLabel, action, value });
}

function cleanIpcMessage(error) {
  const raw = String(error?.message || error || '未知错误');
  return raw
    .replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/i, '')
    .replace(/^Error:\s*/, '')
    .trim() || '未知错误';
}

contextBridge.exposeInMainWorld('__TAURI__', {
  core: {
    invoke: async (command, args = {}) => {
      try {
        return await ipcRenderer.invoke('tauri:invoke', { command, args });
      } catch (error) {
        throw new Error(cleanIpcMessage(error));
      }
    },
  },
  event: {
    listen: async (name, callback) => {
      const channel = `tauri:event:${name}`;
      const listener = (_event, payload) => callback({ event: name, payload });
      ipcRenderer.on(channel, listener);
      return () => ipcRenderer.removeListener(channel, listener);
    },
  },
  window: {
    getCurrentWindow: () => ({
      hide: () => windowAction('hide'),
      show: () => windowAction('show'),
      close: () => windowAction('close'),
      startDragging: () => windowAction('startDragging'),
      innerSize: () => windowAction('innerSize'),
      outerPosition: () => windowAction('outerPosition'),
      setPosition: (x, y) => windowAction('setPosition', { x, y }),
      setSize: (width, height) => windowAction('setSize', { width, height }),
      scaleFactor: () => windowAction('scaleFactor'),
      isVisible: () => windowAction('isVisible'),
    }),
  },
});
