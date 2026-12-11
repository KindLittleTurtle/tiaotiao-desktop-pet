const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const messagesEl = document.getElementById('messages');
const inputEl = document.getElementById('input');
const sendBtn = document.getElementById('send');
const clearBtn = document.getElementById('clear');
const closeBtn = document.getElementById('close');
const attachmentsEl = document.getElementById('attachments');
const pickImageBtn = document.getElementById('pickImage');
const imageInput = document.getElementById('imageInput');
const pathToggle = document.getElementById('togglePath');
const pathPanel = document.getElementById('pathPanel');
const pathInput = document.getElementById('pathInput');
const readPathBtn = document.getElementById('readPath');
const capabilityHint = document.getElementById('capabilityHint');
const attachmentStatus = document.getElementById('attachmentStatus');
let settings = null;
let history = [];
let pendingAttachments = [];

window.paintTiaotiaoAvatar(document.getElementById('chatAvatar'), { action: 'princess_pose' });

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function attachmentCard(attachment) {
  const card = document.createElement('div');
  card.className = `attachment-card ${attachment.kind}`;
  if (attachment.kind === 'image' && attachment.data_url) {
    const image = document.createElement('img');
    image.src = attachment.data_url;
    image.alt = attachment.name || '上传图片';
    card.appendChild(image);
  } else {
    const icon = document.createElement('div');
    icon.className = 'file-symbol';
    icon.textContent = '文';
    card.appendChild(icon);
  }
  const copy = document.createElement('div');
  copy.className = 'attachment-copy';
  const name = document.createElement('b');
  name.textContent = attachment.name || '本地文件';
  const meta = document.createElement('span');
  const path = attachment.path ? attachment.path : attachment.mime || '附件';
  meta.textContent = `${path}${attachment.size ? ` · ${formatBytes(attachment.size)}` : ''}${attachment.truncated ? ' · 已截断' : ''}`;
  meta.title = path;
  copy.append(name, meta);
  card.appendChild(copy);
  return card;
}

function addMessage(role, text, attachments = []) {
  const row = document.createElement('div');
  row.className = `msg ${role}`;
  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  if (text) {
    const copy = document.createElement('div');
    copy.className = 'message-text';
    if (role === 'user') copy.textContent = text;
    else window.renderTiaotiaoMarkdown(copy, text);
    bubble.appendChild(copy);
  }
  if (attachments.length) {
    const list = document.createElement('div');
    list.className = 'message-attachments';
    for (const attachment of attachments) list.appendChild(attachmentCard(attachment));
    bubble.appendChild(list);
  }
  row.appendChild(bubble);
  messagesEl.appendChild(row);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function paint() {
  messagesEl.innerHTML = '';
  if (!history.length) {
    addMessage('assistant', '我是跳跳。想随便聊聊、整理一下想法，或者让我陪你安排今天，都可以。');
    return;
  }
  for (const item of history) {
    addMessage(item.role === 'user' ? 'user' : 'assistant', item.content, item.attachments || []);
  }
}

function renderPending() {
  attachmentsEl.innerHTML = '';
  attachmentsEl.hidden = pendingAttachments.length === 0;
  pendingAttachments.forEach((attachment, index) => {
    const chip = document.createElement('div');
    chip.className = 'attachment-chip';
    if (attachment.kind === 'image' && attachment.data_url) {
      const image = document.createElement('img');
      image.src = attachment.data_url;
      image.alt = attachment.name;
      chip.appendChild(image);
    } else {
      const icon = document.createElement('span');
      icon.className = 'file-symbol';
      icon.textContent = '文';
      chip.appendChild(icon);
    }
    const label = document.createElement('span');
    label.textContent = attachment.name || '附件';
    chip.appendChild(label);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.title = '移除附件';
    remove.addEventListener('click', () => {
      pendingAttachments.splice(index, 1);
      renderPending();
    });
    chip.appendChild(remove);
    attachmentsEl.appendChild(chip);
  });
}

function updateCapabilities() {
  const supportsImages = settings?.ai_supports_images === true;
  pickImageBtn.disabled = !supportsImages;
  pickImageBtn.title = supportsImages ? '上传图片' : '当前模型未启用图像输入';
  const context = Number(settings?.ai_context_tokens || 32768).toLocaleString();
  const output = Number(settings?.ai_max_output_tokens || 512).toLocaleString();
  const reasoning = settings?.ai_supports_reasoning === true
    ? `推理 ${({ none: '关', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高' })[settings?.ai_reasoning_effort] || '高'}`
    : '无推理';
  capabilityHint.textContent = `上下文 ${context} · 输出 ${output} · ${reasoning} · ${supportsImages ? '可读图' : '纯文本模型'}`;
}

async function loadSettings() {
  try {
    settings = await invoke('get_settings');
  } catch (_) {}
  updateCapabilities();
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error('图片格式无法解析'));
      image.onload = () => {
        const maxSide = 1536;
        const ratio = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
        const context = canvas.getContext('2d');
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.86));
      };
      image.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

async function addImages(files) {
  if (settings?.ai_supports_images !== true) {
    attachmentStatus.textContent = '当前模型未启用图像输入，请先到 AI 设置开启。';
    return;
  }
  const room = Math.max(0, 3 - pendingAttachments.filter((item) => item.kind === 'image').length);
  if (room === 0) {
    attachmentStatus.textContent = '每轮最多上传 3 张图片。';
    return;
  }
  for (const file of Array.from(files).slice(0, room)) {
    try {
      const dataUrl = await loadImage(file);
      pendingAttachments.push({
        kind: 'image',
        name: file.name,
        mime: 'image/jpeg',
        path: null,
        size: file.size,
        truncated: false,
        text: null,
        data_url: dataUrl,
      });
    } catch (error) {
      attachmentStatus.textContent = (error?.message || error);
    }
  }
  imageInput.value = '';
  renderPending();
}

async function readPath() {
  const path = pathInput.value.trim();
  if (!path) {
    attachmentStatus.textContent = '请先填写文件路径。';
    pathInput.focus();
    return;
  }
  readPathBtn.disabled = true;
  attachmentStatus.textContent = '正在读取…';
  try {
    const attachment = await invoke('read_local_file', { path });
    pendingAttachments.push(attachment);
    pathInput.value = '';
    pathPanel.hidden = true;
    attachmentStatus.textContent = `已读取：${attachment.name}`;
    renderPending();
  } catch (error) {
    attachmentStatus.textContent = (error?.message || error);
  } finally {
    readPathBtn.disabled = false;
  }
}

async function sendMessage() {
  const text = inputEl.value.trim();
  if (!text && !pendingAttachments.length) return;
  const attachments = pendingAttachments.slice();
  const content = text || '请查看我提供的附件。';
  pendingAttachments = [];
  renderPending();
  inputEl.value = '';
  attachmentStatus.textContent = '';
  history.push({ role: 'user', content, attachments });
  if (history.length > 16) history = history.slice(-16);
  addMessage('user', content, attachments);
  const typing = document.createElement('div');
  typing.className = 'typing';
  typing.textContent = '跳跳正在看…';
  messagesEl.appendChild(typing);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  sendBtn.disabled = true;
  try {
    const reply = await invoke('ai_chat', { messages: history, purpose: 'chat' });
    typing.remove();
    const answer = reply.text || '（没说话）';
    history.push({ role: 'assistant', content: answer, attachments: [] });
    if (history.length > 16) history = history.slice(-16);
    addMessage('assistant', answer);
    if (reply.remembered?.length) {
      const note = document.createElement('div');
      note.className = 'typing memory-note';
      note.textContent = `已记住你的偏好：${reply.remembered.join('；')}`;
      messagesEl.appendChild(note);
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }
  } catch (error) {
    typing.remove();
    addMessage('assistant', `这次没有接上：${(error?.message || error)}`);
  } finally {
    sendBtn.disabled = false;
    inputEl.focus();
  }
}

function appendTopic(rawTopic) {
  const topic = String(rawTopic || '').trim();
  if (topic) {
    const last = history[history.length - 1];
    if (!(last?.role === 'assistant' && last.content === topic)) {
      history.push({ role: 'assistant', content: topic, attachments: [] });
      if (history.length > 16) history = history.slice(-16);
      addMessage('assistant', topic);
    }
  }
  inputEl.value = '';
  inputEl.focus();
}
listen('chat-topic', (event) => appendTopic(event.payload));
invoke('take_chat_topic')
  .then((topic) => { if (topic) appendTopic(topic); })
  .catch(() => {});
listen('settings-changed', (event) => {
  settings = event.payload || settings;
  updateCapabilities();
});
sendBtn.addEventListener('click', sendMessage);
inputEl.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    sendMessage();
  }
});
clearBtn.addEventListener('click', () => {
  history = [];
  pendingAttachments = [];
  renderPending();
  paint();
});
closeBtn.addEventListener('click', () => window.__TAURI__.window.getCurrentWindow().hide());
pickImageBtn.addEventListener('click', () => imageInput.click());
imageInput.addEventListener('change', () => addImages(imageInput.files));
pathToggle.addEventListener('click', () => {
  pathPanel.hidden = !pathPanel.hidden;
  if (!pathPanel.hidden) pathInput.focus();
});
readPathBtn.addEventListener('click', readPath);
pathInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    readPath();
  }
});
document.querySelectorAll('[data-prompt]').forEach((button) => {
  button.addEventListener('click', () => {
    inputEl.value = button.dataset.prompt;
    inputEl.focus();
  });
});
loadSettings();
paint();
