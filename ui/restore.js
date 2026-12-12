const { invoke, hideWindow } = window.tiaotiao;

document.getElementById('restore').addEventListener('click', () => {
  invoke('restore_pet').catch(() => {}).finally(() => {
    hideWindow().catch(() => {});
  });
});
