const assert = require('node:assert/strict');
const test = require('node:test');
const { outputTextFromResponse, parseActionTag, parseModelReply } = require('../runtime/electron/ai-response');

test('structured dialogue, cut-off tags and roaming plans stay separate', () => {
  const allowed = new Set(['wave']);
  const read = (raw, purpose = 'proactive') => parseModelReply(raw, allowed, purpose);
  assert.deepEqual(read('{"text":"你好","action":"wave"}'), { text: '你好', action: 'wave' });
  assert.deepEqual(read('{"text":"晚安","action":"'), { text: '晚安', action: null });
  assert.equal(read('晚安[action:wa').text, '晚安');
  assert.throws(() => read('{"text":"半截'), /不完整/);
  assert.equal(read('{"text":"你好","action":"unlisted"}', 'chat').action, null);
  assert.equal(read('{"move":"left","say":"走啦"}', 'roam').text, '{"move":"left","say":"走啦"}');
  assert.equal(read('```json\n{"sample":1}\n```', 'chat').text, '```json\n{"sample":1}\n```');
});

test('reads Responses API output_text and skips reasoning items', () => {
  assert.equal(outputTextFromResponse({
    output: [
      { type: 'reasoning', summary: [{ text: 'private reasoning' }] },
      { type: 'message', content: [{ type: 'output_text', text: ' 你好 ' }] },
    ],
  }), '你好');
});

test('reads top-level output_text and Chat Completions text segments', () => {
  assert.equal(outputTextFromResponse({ output_text: '完成' }), '完成');
  assert.equal(outputTextFromResponse({
    choices: [{ message: { content: [{ type: 'text', text: '分段' }, { text: '回复' }] } }],
  }), '分段回复');
});

test('returns empty text when a response has no displayable content', () => {
  assert.equal(outputTextFromResponse({
    output: [{ type: 'reasoning', content: [{ type: 'reasoning_text', text: 'hidden' }] }],
  }), '');
});

test('extracts a whitelisted action tag and strips it from the text', () => {
  const allowed = new Set(['cheer', 'wave']);
  assert.deepEqual(parseActionTag('完成啦，给你一个赞！[action:cheer]', allowed), {
    text: '完成啦，给你一个赞！', action: 'cheer',
  });
  assert.deepEqual(parseActionTag('看这边 [action:unknown]', allowed), {
    text: '看这边', action: null,
  });
  assert.deepEqual(parseActionTag('没有动作的回复', allowed), {
    text: '没有动作的回复', action: null,
  });
});

test('accepts Chinese action markers such as 【半转身】', () => {
  const allowed = new Set(['spin', 'tiptoe', 'cheer']);
  assert.deepEqual(parseActionTag('【半转身】好看吗？', allowed), {
    text: '好看吗？', action: 'spin',
  });
  assert.deepEqual(parseActionTag('我转个圈（半转身）', allowed), {
    text: '我转个圈', action: 'spin',
  });
  assert.deepEqual(parseActionTag('[action:小碎步] 走啦', allowed), {
    text: '走啦', action: 'tiptoe',
  });
  assert.deepEqual(parseActionTag('[cheer] 真棒', allowed), {
    text: '真棒', action: 'cheer',
  });
  assert.deepEqual(parseActionTag('【不是动作】保留', allowed), {
    text: '【不是动作】保留', action: null,
  });
});
