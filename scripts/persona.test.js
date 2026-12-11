const test = require('node:test');
const assert = require('node:assert');
const { buildInstructions, DEFAULT_PERSONA } = require('../runtime/electron/persona');

test('chat carries the full character sheet', () => {
  const doc = '# 角色\n- 六分俏皮元气\n- 口头禅：哦买噶使';
  const text = buildInstructions({
    purpose: 'chat', contextTokens: 32768, maxOutputTokens: 512,
    characterDoc: doc, characterBrief: '精简版',
  });
  assert.match(text, /六分俏皮元气/);
  assert.match(text, /哦买噶使/);
  assert.match(text, /\[action:动作ID\]/);
  assert.match(text, /最多输出 512 tokens/);
});

test('proactive bubbles use the brief instead of the full sheet', () => {
  const text = buildInstructions({
    purpose: 'proactive', contextTokens: 32768, maxOutputTokens: 512,
    characterDoc: 'FULL_SHEET', characterBrief: 'BRIEF_ONLY',
  });
  assert.match(text, /BRIEF_ONLY/);
  assert.doesNotMatch(text, /FULL_SHEET/);
  assert.match(text, /低打扰/);
  assert.match(text, /不要写括号动作/);
  assert.doesNotMatch(text, /\[action:/);
});

test('connection test does not carry the persona', () => {
  const text = buildInstructions({
    purpose: 'test', contextTokens: 32768, maxOutputTokens: 512,
    characterDoc: 'FULL_SHEET', characterBrief: 'BRIEF_ONLY',
  });
  assert.strictEqual(text, `${DEFAULT_PERSONA}\n最多输出 512 tokens。`);
});

test('character sheet is trimmed to the context budget', () => {
  const text = buildInstructions({
    purpose: 'chat', contextTokens: 2048, maxOutputTokens: 512,
    characterDoc: 'x'.repeat(5000),
  });
  assert.ok(text.length < 5000);
  assert.match(text, /^以下是跳跳公主的角色设定/);
});

test('custom nickname overrides the gender based ee/99 rule', () => {
  const text = buildInstructions({
    purpose: 'chat', contextTokens: 32768, maxOutputTokens: 512,
    characterDoc: '角色设定', userCall: '小鱼', userGender: 'female',
  });
  assert.match(text, /称呼规则（最高优先级）：用户已经设置了昵称“小鱼”/);
  assert.match(text, /绝对不要用“ee”“99”/);
  assert.doesNotMatch(text, /称呼用“ee”/);
});

test('gender picks ee or 99 only when no nickname is set', () => {
  const female = buildInstructions({
    purpose: 'chat', contextTokens: 32768, maxOutputTokens: 512,
    characterDoc: '角色设定', userGender: 'female',
  });
  assert.match(female, /称呼用“ee”/);
  const male = buildInstructions({
    purpose: 'chat', contextTokens: 32768, maxOutputTokens: 512,
    characterDoc: '角色设定', userGender: 'male',
  });
  assert.match(male, /称呼用“99”/);
  const none = buildInstructions({
    purpose: 'chat', contextTokens: 32768, maxOutputTokens: 512,
    characterDoc: '角色设定',
  });
  assert.match(none, /默认称呼“ee99”/);
});

test('proactive bubbles still honour the nickname', () => {
  const text = buildInstructions({
    purpose: 'proactive', contextTokens: 32768, maxOutputTokens: 512,
    characterBrief: '精简', userCall: '小鱼',
  });
  assert.match(text, /小鱼/);
});

test('group chat carries the roster and forbids speaking for others', () => {
  const text = buildInstructions({
    purpose: 'group', contextTokens: 32768, maxOutputTokens: 512,
    characterDoc: '角色设定',
    peers: [{ name: '云朵' }, { name: '大盘' }],
  });
  assert.match(text, /多方群聊/);
  assert.match(text, /云朵、大盘/);
  assert.match(text, /不要替别的桌宠发言/);
  // 群聊也要带完整角色设定，不能退化成精简版
  assert.match(text, /角色设定/);
});

test('group chat works without peers listed', () => {
  const text = buildInstructions({
    purpose: 'group', contextTokens: 32768, maxOutputTokens: 512,
    characterBrief: '精简',
  });
  assert.match(text, /多方群聊/);
  assert.match(text, /其它桌宠/);
});

test('single chat does not get group instructions', () => {
  const text = buildInstructions({
    purpose: 'chat', contextTokens: 32768, maxOutputTokens: 512,
    characterDoc: '角色设定', peers: [{ name: '云朵' }],
  });
  assert.doesNotMatch(text, /多方群聊/);
});

test('search rule only appears when web search is on', () => {
  const off = buildInstructions({
    purpose: 'chat', contextTokens: 32768, maxOutputTokens: 512, characterDoc: '角色设定',
  });
  assert.doesNotMatch(off, /联网搜索/);
  const on = buildInstructions({
    purpose: 'chat', contextTokens: 32768, maxOutputTokens: 512, characterDoc: '角色设定', webSearch: true,
  });
  assert.match(on, /你可以使用自己的联网搜索工具/);
  assert.match(on, /这个跳跳不太确定/);
  // 不再让模型输出 [search:] 标记，搜索由模型自己完成
  assert.doesNotMatch(on, /\[search:/);
});

test('proactive bubbles never get search instructions', () => {
  const text = buildInstructions({
    purpose: 'proactive', contextTokens: 32768, maxOutputTokens: 512,
    characterBrief: '精简', webSearch: true,
  });
  assert.doesNotMatch(text, /联网搜索/);
});
