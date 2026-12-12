(() => {
  const { invoke, listen, hideWindow } = window.tiaotiao;
  const root = document.querySelector('[data-chat-view]');
  const avatar = document.getElementById('chatAvatar');
  if (avatar) window.paintTiaotiaoAvatar(avatar, { action: 'princess_pose' });
  document.querySelector('.window-frame #close')?.addEventListener('click', hideWindow);

  function mount() {
    root.innerHTML = `
      <div class="notice">
        <div><strong>AI 生成说明：</strong>聊天和整理内容由模型生成，可能存在错误或遗漏。</div>
        <div><strong>隐私说明：</strong>对话只在本次运行内保留。消息和你主动添加的附件会发送到所配置的 AI 服务。</div>
      </div>
      <div id="messages" class="message-list" role="log" aria-label="对话记录"></div>
      <div id="attachments" class="attachment-tray" hidden></div>
      <div class="chat-toolbar">
        <button id="pickImage" type="button" title="上传图片">＋ 图片</button>
        <input id="imageInput" type="file" accept="image/*" multiple hidden>
        <button id="togglePath" type="button" title="读取本机文本、代码或图片">读取文件路径</button>
        <span id="capabilityHint" class="capability-hint">模型能力读取中…</span>
      </div>
      <div id="pathPanel" class="path-panel" hidden>
        <input id="pathInput" type="text" spellcheck="false" placeholder="例如 D:/资料/今天的安排.md">
        <button id="readPath" type="button">读取</button>
      </div>
      <div class="attachment-status" id="attachmentStatus"></div>
      <div class="quick">
        <button data-prompt="帮我整理今天的待办事项，直接用聊天回复。">今日待办</button>
        <button data-prompt="帮我想一句今天适合写下来的鼓励话。">给我打气</button>
      </div>
      <div class="composer-card">
        <textarea id="input" maxlength="2000" placeholder="和跳跳说点什么…"></textarea>
        <button class="send" id="send" type="button">发送</button>
      </div>
      <button class="chat-clear" id="clear" type="button">清空对话</button>
    `;
    const messagesEl = document.getElementById('messages');
    const inputEl = document.getElementById('input');
    const sendBtn = document.getElementById('send');
    const clearBtn = document.getElementById('clear');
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
    let currentRevision = -1;
    let busy = false;
    let sending = false;
    const rendered = new Map();
    let pendingAttachments = [];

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

    function messageRow({ role, content: text, attachments = [], actionLabel, remembered }) {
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
      for (const note of [actionLabel && `跳跳做了「${actionLabel}」`, remembered?.length && `已记住你的偏好：${remembered.join('；')}`]) {
        if (!note) continue;
        const line = document.createElement('div');
        line.className = 'chat-note';
        line.textContent = note;
        bubble.appendChild(line);
      }
      row.appendChild(bubble);
      return row;
    }

    function updateButtons() {
      sendBtn.disabled = busy || sending;
      clearBtn.disabled = busy || sending;
    }

    function paint(state) {
      if (!state || state.revision <= currentRevision) return;
      currentRevision = state.revision;
      busy = state.pending;
      updateButtons();
      const items = state.messages.length ? state.messages : [
        { id: 0, role: 'assistant', content: '我是跳跳。想聊点什么？' },
      ];
      const visible = new Set(items.map(item => item.id));
      for (const [id, row] of rendered) {
        if (visible.has(id)) continue;
        row.remove();
        rendered.delete(id);
      }
      messagesEl.querySelector('.typing')?.remove();
      for (const item of items) {
        if (rendered.has(item.id)) continue;
        const row = messageRow(item);
        messagesEl.appendChild(row);
        rendered.set(item.id, row);
      }
      if (state.pending || state.error) {
        const status = document.createElement('div');
        status.className = 'typing';
        status.textContent = state.pending ? '跳跳正在看…' : `这次没有接上：${state.error}`;
        messagesEl.appendChild(status);
      }
      messagesEl.scrollTop = messagesEl.scrollHeight;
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
      const room = Math.max(0, 3 - pendingAttachments.length);
      if (room === 0) {
        attachmentStatus.textContent = '每条消息最多 3 个附件。';
        return;
      }
      for (const file of Array.from(files).slice(0, room)) {
        try {
          if (file.size > 8 * 1024 * 1024) throw new Error('图片超过 8 MB，请先压缩后再上传');
          const dataUrl = await loadImage(file);
          if (pendingAttachments.length >= 3) break;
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
      if (readPathBtn.disabled) return;
      if (pendingAttachments.length >= 3) {
        attachmentStatus.textContent = '每条消息最多 3 个附件。';
        return;
      }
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
        if (pendingAttachments.length >= 3) throw new Error('每条消息最多 3 个附件。');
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
      if (busy || sending) return;
      const text = inputEl.value.trim();
      if (!text && !pendingAttachments.length) return;
      const attachments = pendingAttachments;
      pendingAttachments = [];
      renderPending();
      inputEl.value = '';
      attachmentStatus.textContent = '';
      sending = true;
      updateButtons();
      try {
        paint(await invoke('send_chat', { content: text, attachments }));
      } catch (error) {
        if (!inputEl.value) inputEl.value = text;
        pendingAttachments = [...attachments, ...pendingAttachments].slice(0, 3);
        renderPending();
        attachmentStatus.textContent = error.message;
      } finally {
        sending = false;
        updateButtons();
        if (document.hasFocus()) inputEl.focus();
      }
    }

    listen('chat-changed', ({ payload }) => paint(payload));
    invoke('get_chat').then(paint).catch(error => { attachmentStatus.textContent = error.message; });
    listen('settings-changed', (event) => {
      settings = event.payload || settings;
      updateCapabilities();
    });
    sendBtn.addEventListener('click', sendMessage);
    inputEl.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendMessage();
      }
    });
    clearBtn.addEventListener('click', async () => {
      try {
        paint(await invoke('clear_chat'));
        pendingAttachments = [];
        renderPending();
      } catch (error) { attachmentStatus.textContent = error.message; }
    });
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
    root.querySelectorAll('[data-prompt]').forEach((button) => {
      button.addEventListener('click', () => {
        inputEl.value = button.dataset.prompt;
        inputEl.focus();
      });
    });
    loadSettings();
  }

  if (root.closest('#pane-ai')) document.addEventListener('tiaotiao:chat-tab', mount, { once: true });
  else mount();
})();
