// Long-term preferences the pet is allowed to remember between chats.
// Only explicit, durable statements survive; secrets and paths are rejected.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_ITEMS = 12;
const MAX_PROMPT_ITEMS = 8;
const RETENTION_DAYS = 90;
const MAX_UPDATES = 3;

function emptyStore() {
  return { items: [] };
}

function filePath(dir) {
  return path.join(dir, 'preferences.json');
}

function load(dir) {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath(dir), 'utf8'));
    return { items: Array.isArray(raw.items) ? raw.items : [] };
  } catch (_) {
    return emptyStore();
  }
}

function save(dir, store) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(filePath(dir), JSON.stringify(store, null, 2), 'utf8');
    return true;
  } catch (_) {
    return false;
  }
}

function normalize(raw) {
  let text = String(raw || '').replace(/\s+/g, ' ').trim();
  text = text.replace(/^[“”"'‘’\s]+|[“”"'‘’\s]+$/g, '');
  text = text.replace(/[，。；;]+$/g, '').trim();
  if (text.length < 4 || text.length > 120) return null;
  const lower = text.toLowerCase();
  const banned = ['sk-', 'bearer ', 'api key', 'password', '密码是', '银行卡', '身份证', ':\\', '/users/', '/home/'];
  if (banned.some((word) => lower.includes(word))) return null;
  if (!keyOf(text)) return null;
  return text;
}

function keyOf(text) {
  return String(text || '').toLowerCase().replace(/[\s，。！？、,.!?;；:：]/g, '');
}

function maintain(store, now = Date.now()) {
  const cutoff = now - RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const items = (Array.isArray(store.items) ? store.items : [])
    .filter((item) => {
      const stamp = Date.parse(item.updated_at || item.created_at || '');
      return Number.isFinite(stamp) && stamp >= cutoff;
    })
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  const seen = new Set();
  const unique = [];
  for (const item of items) {
    const key = keyOf(item.text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  store.items = unique.slice(0, MAX_ITEMS);
  return store;
}

function merge(store, updates, now = new Date()) {
  const stamp = now.toISOString();
  const remembered = [];
  for (const raw of (Array.isArray(updates) ? updates : []).slice(0, MAX_UPDATES)) {
    const text = normalize(raw);
    if (!text) continue;
    const key = keyOf(text);
    const existing = store.items.find((item) => keyOf(item.text) === key);
    if (existing) {
      existing.text = text;
      existing.updated_at = stamp;
    } else {
      const digest = crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
      store.items.push({ id: `p${digest}`, text, created_at: stamp, updated_at: stamp });
    }
    if (!remembered.includes(text)) remembered.push(text);
  }
  maintain(store, now.getTime());
  return remembered;
}

function promptItems(store) {
  return maintain(store).items.slice(0, MAX_PROMPT_ITEMS).map((item) => item.text);
}

function parseMemoryTags(text) {
  const updates = [];
  const cleaned = String(text || '').replace(/[\[【]memory[:：]\s*([^\]】\n]{4,120})[\]】]/gi, (_match, value) => {
    const normalized = normalize(value);
    if (normalized && !updates.includes(normalized) && updates.length < MAX_UPDATES) {
      updates.push(normalized);
    }
    return '';
  }).replace(/\n{3,}/g, '\n\n').trim();
  return { text: cleaned, updates };
}

module.exports = {
  MAX_ITEMS, MAX_PROMPT_ITEMS, RETENTION_DAYS, emptyStore,
  load, save, normalize, keyOf, maintain, merge, promptItems, parseMemoryTags,
};
