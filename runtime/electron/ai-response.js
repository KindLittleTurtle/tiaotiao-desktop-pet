const { decodeReply } = require('./reply');

function outputTextFromResponse(payload) {
  if (typeof payload?.output_text === 'string' && payload.output_text.trim()) {
    return payload.output_text.trim();
  }

  const responseParts = [];
  for (const item of Array.isArray(payload?.output) ? payload.output : []) {
    if (item?.type && item.type !== 'message') continue;
    for (const part of Array.isArray(item?.content) ? item.content : []) {
      if ((part?.type === 'output_text' || part?.type === 'text') && typeof part.text === 'string') {
        responseParts.push(part.text);
      }
    }
  }
  if (responseParts.join('').trim()) return responseParts.join('').trim();

  const choice = payload?.choices?.[0]?.message?.content;
  if (typeof choice === 'string' && choice.trim()) return choice.trim();
  if (Array.isArray(choice)) {
    const text = choice.map((part) => typeof part?.text === 'string' ? part.text : '').join('').trim();
    if (text) return text;
  }
  return '';
}

const ACTION_NAMES = {
  idle: '待机', wave: '挥手', pat: '摸头', jump: '跳跃', double_hop: '连续跳跃',
  laugh: '笑', cheer: '欢呼', groove: '节拍舞', princess_pose: '公主亮相',
  shy: '害羞', think: '思考', doze: '打盹', sleep: '睡觉', sad: '难过',
  cry: '哭', burst: '泪崩', angry: '生气', surprised: '惊讶',
  fanservice: '饭撒', spin: '半转身', sidestep: '闪身步', tiptoe: '小碎步',
  run: '小跑', bored: '发呆', drag: '被拎起',
};
const ZH_ACTIONS = Object.fromEntries(Object.entries(ACTION_NAMES).map(([id, zh]) => [zh, id]));

function normalizeActionName(value) {
  const raw = String(value || '').trim()
    .replace(/^动作\s*[:：]\s*/, '')
    .replace(/[。.!！?？\s]+$/g, '')
    .trim();
  return ZH_ACTIONS[raw] || raw.toLowerCase();
}

// Accepts [action:spin], [action:半转身], 【半转身】, [spin] and similar
// stage-direction markers, and removes them from the visible text.
function parseActionTag(text, allowedActions) {
  const isAllowed = (action) => allowedActions instanceof Set
    ? allowedActions.has(action)
    : Array.isArray(allowedActions) && allowedActions.includes(action);
  let source = String(text || '');
  let action = null;

  const explicit = /\[\s*action\s*[:：]\s*([^\]\n]{1,24})\s*\]/gi;
  source = source.replace(explicit, (whole, value) => {
    const id = normalizeActionName(value);
    if (!action && isAllowed(id)) action = id;
    return '';
  });

  const bracket = /[【\[（(]\s*(?:动作\s*[:：]\s*)?([^】\]）)\n]{1,16})\s*[】\]）)]/g;
  source = source.replace(bracket, (whole, value) => {
    const id = normalizeActionName(value);
    if (!isAllowed(id)) return whole;
    if (!action) action = id;
    return '';
  });

  return { text: source.replace(/[ \t]{2,}/g, ' ').trim(), action };
}

function parseModelReply(raw, allowedActions, purpose) {
  // Roaming has its own JSON schema, parsed by parseRoamPlan in the renderer.
  if (purpose === 'roam') return { text: raw, action: null };
  const structured = purpose === 'proactive' || /^(?:```(?:json)?\s*)?\{\s*"(?:text|action|tool|memory)"/i.test(raw.trim());
  const reply = structured ? decodeReply(raw) : { text: raw };
  const parsed = parseActionTag(reply.text.replace(/\[\s*action\s*[:：][^\]\n]*$/i, ''), allowedActions);
  if (!parsed.text) throw new Error('模型回复不完整，请重试或调高最大输出。');
  if (!parsed.action && allowedActions.has(reply.action)) parsed.action = reply.action;
  return parsed;
}

module.exports = { outputTextFromResponse, parseActionTag, parseModelReply, ACTION_NAMES };
