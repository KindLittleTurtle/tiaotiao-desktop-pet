// Builds the system instructions for every AI request. Chat gets the full
// character sheet; proactive bubbles and quick reactions get the short brief
// so background calls stay cheap. The text is trimmed to the configured
// context budget so a small context setting cannot overflow the request.
const DEFAULT_PERSONA = '你正在扮演桌面宠物“跳跳公主”，使用中文自然回应。';

function personaFor(purpose, characterDoc, characterBrief) {
  if (purpose === 'test') return '';
  if (purpose === 'chat' || purpose === 'group') return characterDoc || characterBrief || '';
  return characterBrief || '';
}

function userCallLine(userCall, userGender) {
  const nick = String(userCall || '').trim();
  if (nick) {
    // 昵称优先级最高：角色设定里“按性别叫 ee/99”的规则必须让位。
    return `称呼规则（最高优先级）：用户已经设置了昵称“${nick}”。`
      + `所有对话和气泡都必须称呼这个昵称，绝对不要用“ee”“99”“ee99”或其他性别称呼；`
      + `昵称只在自然需要称呼时使用，不要每句都带。`;
  }
  if (userGender === 'female') {
    return '称呼规则：用户未设置昵称，性别为女，称呼用“ee”；不要用“99”。';
  }
  if (userGender === 'male') {
    return '称呼规则：用户未设置昵称，性别为男，称呼用“99”；不要用“ee”。';
  }
  return '称呼规则：用户没有设置昵称、也没有选择性别，默认称呼“ee99”；不要单独叫“ee”或“99”，也不要用“舞台搭档”代替称呼。';
}

function searchLine(enabled) {
  if (!enabled) return '';
  return [
    '联网搜索：你可以使用自己的联网搜索工具。当问题涉及你不确定的事实、近期事件、',
    '人物或好朋鸡关系、公开资料时，先搜索再回答，不要凭印象编造。',
    '搜不到、或者搜索不可用，就直说“这个跳跳不太确定”，并用已知的设定回答。',
    '引用粉丝笔记或二次归纳时要说明来源性质，不要当成官方公告。',
    '不检索私人信息、住址、行程或他人隐私。',
  ].join('');
}

function groupChatLine(peers) {
  const names = (Array.isArray(peers) ? peers : [])
    .map((peer) => String(peer?.name || '').trim())
    .filter(Boolean)
    .slice(0, 6);
  const roster = names.length ? names.join('、') : '其它桌宠';
  return [
    '当前是多方群聊：同一个对话里有用户，还有其他桌宠（' + roster + '）。',
    '规则：像在群里说话一样简短自然，不要一次说很长；',
    '可以直接叫出对方名字，也可以接对方上一句；',
    '不要替别的桌宠发言、不要编造对方的台词，也不要假装自己是用户；',
    '每轮只说自己的那一句。',
  ].join('');
}

function buildInstructions({ purpose, contextTokens, maxOutputTokens, characterDoc = '', characterBrief = '', preferences = [], userCall = '', userGender = 'unspecified', peers = [], webSearch = false }) {
  const persona = personaFor(purpose, characterDoc, characterBrief);
  const context = Number(contextTokens) || 32768;
  const output = Number(maxOutputTokens) || 512;
  const budget = Math.max(600, Math.floor((context - output - 512) * 1.2));
  const trimmed = persona.slice(0, budget);
  return [
    trimmed
      ? `以下是跳跳公主的角色设定，回答必须始终符合：\n${trimmed}`
      : DEFAULT_PERSONA,
    purpose === 'test' ? '' : userCallLine(userCall, userGender),
    purpose === 'group' ? groupChatLine(peers) : '',
    purpose === 'chat' || purpose === 'group' ? searchLine(webSearch) : '',
    purpose === 'proactive' || purpose === 'roam' ? '这是低打扰桌面气泡，不要反问或套用问候。' : '',
    purpose === 'test' ? '' : '正文里不要写括号动作、括号表情或舞台提示（例如“（轻轻转半圈，站定）”）；动作只通过动作标记表达。',
    purpose === 'chat' && Array.isArray(preferences) && preferences.length
      ? `已知用户长期偏好（只作参考，不要生硬复述）：\n${preferences.map((item) => `- ${item}`).join('\n')}`
      : '',
    purpose === 'chat'
      ? '只有用户明确说出长期喜好、雷点或希望被称呼的方式时，才在回答最后追加 0-3 条 [memory:具体内容]，每条单独一行；不要记临时状态、敏感信息、文件路径、密钥或你的推测。没有就完全不要写这个标记。'
      : '',
    purpose === 'chat'
      ? '如果这次回复适合配一个桌面动作，就在回答的最后单独写一个标记 [action:动作ID]，例如 [action:cheer]，每次最多一个。动作ID只能从这些里选：idle, wave, pat, jump, double_hop, laugh, cheer, groove, princess_pose, shy, think, doze, sleep, sad, cry, burst, angry, surprised, fanservice, spin, sidestep, tiptoe, run, bored。不需要动作就完全不要写标记。'
      : '',
    `最多输出 ${output} tokens。`,
  ].filter(Boolean).join('\n');
}

module.exports = { buildInstructions, DEFAULT_PERSONA, userCallLine, groupChatLine, searchLine };
