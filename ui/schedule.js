const { invoke } = window.__TAURI__.core;
const $ = (id) => document.getElementById(id);
const labels = { none: '不重复', daily: '每天', weekdays: '工作日', weekly: '每周' };
$('close').addEventListener('click', () => window.__TAURI__.window.getCurrentWindow().hide());
window.paintTiaotiaoAvatar(document.getElementById('scheduleAvatar'), { action: 'princess_pose' });

function localInput(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}`;
}
function render(items) {
  $('list').innerHTML = '';
  $('scheduleCount').textContent = items.length ? `${items.length} 条` : '';
  if (!items.length) { $('list').innerHTML = '<div class="empty">还没有日程。</div>'; return; }
  for (const item of items) {
    const row = document.createElement('div'); row.className = 'item';
    const body = document.createElement('div');
    const name = document.createElement('div'); name.className = 'name'; name.textContent = item.text;
    const when = new Date(item.at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
    const meta = document.createElement('div'); meta.className = 'meta';
    meta.textContent = `${when} · ${labels[item.repeat] || (item.daily ? '每天' : '不重复')}`;
    body.append(name, meta);
    const del = document.createElement('button'); del.textContent = '删除';
    del.addEventListener('click', async () => { await invoke('remove_reminder', { id: item.id }); refresh(); });
    row.append(body, del); $('list').appendChild(row);
  }
}
async function refresh() { render(await invoke('list_reminders')); }
$('add').addEventListener('click', async () => {
  $('add').disabled = true;
  try {
    await invoke('add_schedule', { title: $('title').value, at: new Date($('scheduledAt').value).toISOString(), repeat: $('repeat').value, leadMinutes: Number($('leadMinutes').value) || 0, action: $('action').value });
    $('title').value = '';
    await refresh();
  } catch (error) { alert(String(error)); }
  $('add').disabled = false;
});
const initial = new Date(Date.now() + 60 * 60 * 1000); initial.setMinutes(0, 0, 0); $('scheduledAt').value = localInput(initial);
refresh();
