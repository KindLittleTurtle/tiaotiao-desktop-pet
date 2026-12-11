// Minimal, safe Markdown renderer for AI replies. Everything is built with
// DOM text nodes so model output can never inject HTML into the window.
(function () {
  const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(\[[^\]\n]+\]\([^)\s]+\))/g;
  const SAFE_URL = /^https?:\/\//i;

  function appendInline(parent, text) {
    const pattern = new RegExp(INLINE.source, 'g');
    let last = 0;
    let match;
    while ((match = pattern.exec(text))) {
      if (match.index > last) parent.appendChild(document.createTextNode(text.slice(last, match.index)));
      const token = match[0];
      if (match[1]) {
        const code = document.createElement('code');
        code.textContent = token.slice(1, -1);
        parent.appendChild(code);
      } else if (match[2]) {
        const strong = document.createElement('strong');
        appendInline(strong, token.slice(2, -2));
        parent.appendChild(strong);
      } else if (match[3]) {
        const em = document.createElement('em');
        appendInline(em, token.slice(1, -1));
        parent.appendChild(em);
      } else {
        const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
        if (link && SAFE_URL.test(link[2])) {
          const anchor = document.createElement('a');
          anchor.textContent = link[1];
          anchor.href = link[2];
          anchor.target = '_blank';
          anchor.rel = 'noreferrer noopener';
          parent.appendChild(anchor);
        } else {
          parent.appendChild(document.createTextNode(token));
        }
      }
      last = pattern.lastIndex;
    }
    if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
  }

  function render(element, source) {
    element.textContent = '';
    const lines = String(source || '').replace(/\r\n?/g, '\n').split('\n');
    let list = null;
    let fence = null;
    const closeFence = () => {
      if (fence) {
        element.appendChild(fence.pre);
        fence = null;
      }
    };
    for (const line of lines) {
      const marks = /^\s*```([\w#+.-]*)\s*$/.exec(line);
      if (fence) {
        if (marks) closeFence();
        else fence.code.textContent += `${line}\n`;
        continue;
      }
      if (marks) {
        list = null;
        const pre = document.createElement('pre');
        const code = document.createElement('code');
        if (marks[1]) code.dataset.lang = marks[1];
        pre.appendChild(code);
        fence = { pre, code };
        continue;
      }
      if (!line.trim()) {
        list = null;
        continue;
      }
      const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
      const ordered = /^\s*\d+[.)、]\s*(.*)$/.exec(line);
      if (bullet || ordered) {
        const tag = ordered ? 'OL' : 'UL';
        if (!list || list.tagName !== tag) {
          list = document.createElement(tag);
          element.appendChild(list);
        }
        const item = document.createElement('li');
        appendInline(item, (bullet || ordered)[1]);
        list.appendChild(item);
        continue;
      }
      list = null;
      const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
      if (heading) {
        const title = document.createElement('div');
        title.className = 'md-heading';
        appendInline(title, heading[1]);
        element.appendChild(title);
        continue;
      }
      const paragraph = document.createElement('p');
      appendInline(paragraph, line);
      element.appendChild(paragraph);
    }
    closeFence();
  }

  window.renderTiaotiaoMarkdown = render;
})();
