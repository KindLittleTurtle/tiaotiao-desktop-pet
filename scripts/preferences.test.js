const test = require('node:test');
const assert = require('node:assert/strict');
const prefs = require('../runtime/electron/preferences');
const { buildInstructions } = require('../runtime/electron/persona');

test('normalize accepts durable preferences and strips noise', () => {
  assert.equal(prefs.normalize('  “我喜欢喝热可可。”  '), '我喜欢喝热可可');
  assert.equal(prefs.normalize('别在早上叫我起床，我会生气'), '别在早上叫我起床，我会生气');
  assert.equal(prefs.normalize('好'), null);
  assert.equal(prefs.normalize('a'.repeat(121)), null);
});

test('normalize rejects secrets and paths', () => {
  for (const text of ['我的密码是 abc12345', 'api key 是 sk-test', '文件在 C:\\Users\\me', 'bearer token']) {
    assert.equal(prefs.normalize(text), null, text);
  }
});

test('merge dedupes normalized text and caps the store', () => {
  const store = prefs.emptyStore();
  const first = prefs.merge(store, ['我喜欢热可可']);
  assert.deepEqual(first, ['我喜欢热可可']);
  const second = prefs.merge(store, ['我喜欢热可可。']);
  assert.deepEqual(second, ['我喜欢热可可']);
  assert.equal(store.items.length, 1);
  for (let i = 0; i < 20; i += 1) prefs.merge(store, [`偏好内容第${i}条`]);
  assert.ok(store.items.length <= prefs.MAX_ITEMS);
});

test('maintain drops stale items and keeps newest first', () => {
  const store = {
    items: [
      { id: 'a', text: '很旧的偏好', created_at: '2025-01-01T00:00:00.000Z', updated_at: '2025-01-01T00:00:00.000Z' },
      { id: 'b', text: '新的偏好', created_at: '2026-05-01T00:00:00.000Z', updated_at: '2026-05-01T00:00:00.000Z' },
    ],
  };
  prefs.maintain(store, Date.parse('2026-06-01T00:00:00.000Z'));
  assert.deepEqual(store.items.map((item) => item.id), ['b']);
});

test('parseMemoryTags strips tags and rejects sensitive content', () => {
  const input = '好呀，我记住啦。\n[memory:用户喜欢热可可]\n[memory:密码是 123456]\n[memory:用户怕冷]';
  const parsed = prefs.parseMemoryTags(input);
  assert.equal(parsed.text, '好呀，我记住啦。');
  assert.deepEqual(parsed.updates, ['用户喜欢热可可', '用户怕冷']);
});

test('chat instructions include preferences and the memory rule', () => {
  const text = buildInstructions({ purpose: 'chat', contextTokens: 32768, maxOutputTokens: 512, preferences: ['用户喜欢热可可'] });
  assert.match(text, /用户喜欢热可可/);
  assert.match(text, /\[memory:/);
  const proactive = buildInstructions({ purpose: 'proactive', contextTokens: 32768, maxOutputTokens: 256, preferences: ['用户喜欢热可可'] });
  assert.doesNotMatch(proactive, /用户喜欢热可可/);
});
