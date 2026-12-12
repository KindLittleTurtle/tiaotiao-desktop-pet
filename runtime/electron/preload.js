const { contextBridge, ipcRenderer } = require('electron');

window.addEventListener('DOMContentLoaded', () => {
  const style = document.createElement('style');
  style.textContent = `
    [data-window-drag] { -webkit-app-region: drag; }
    [data-window-drag] button, [data-window-drag] input,
    [data-window-drag] select, [data-window-drag] a { -webkit-app-region: no-drag; }
  `;
  document.head.appendChild(style);
});

function cleanIpcMessage(error) {
  const raw = String(error?.message || error || '未知错误');
  return raw
    .replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/i, '')
    .replace(/^Error:\s*/, '')
    .trim() || '未知错误';
}

contextBridge.exposeInMainWorld('tiaotiao', {
  invoke: async (command, args = {}) => {
    try {
      return await ipcRenderer.invoke('tiaotiao:invoke', { command, args });
    } catch (error) {
      throw new Error(cleanIpcMessage(error));
    }
  },
  listen: (name, callback) => {
    const channel = `tiaotiao:event:${name}`;
    const listener = (_event, payload) => callback({ payload });
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  hideWindow: () => ipcRenderer.invoke('tiaotiao:hide-window'),
});
