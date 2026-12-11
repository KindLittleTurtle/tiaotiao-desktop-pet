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
