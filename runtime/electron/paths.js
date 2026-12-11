// 用户从各种地方粘贴过来的路径需要先洗一遍：资源管理器「复制文件地址」
// 会带一对双引号，浏览器和聊天软件常常带中文引号，PowerShell 喜欢用
// %USERPROFILE% 这种变量，也有人会打 ~ 或 file://。这里统一成可直接 stat 的路径。
const path = require('node:path');

const QUOTES = /^["'“”‘’\s]+|["'“”‘’\s]+$/g;

function expandVariables(value, env) {
  return value.replace(/%([^%}{\s]+)%/g, (match, name) => {
    const direct = env[name];
    if (direct) return direct;
    const upper = env[String(name).toUpperCase()];
    if (upper) return upper;
    const lower = env[String(name).toLowerCase()];
    return lower || match;
  });
}

function normalizeUserPath(raw, options = {}) {
  const env = options.env || process.env;
  const homeDir = options.homeDir || '';
  let value = String(raw === undefined || raw === null ? '' : raw).trim();
  value = value.replace(QUOTES, '');
  if (!value) return '';
  value = expandVariables(value, env);
  if (/^file:\/\//i.test(value)) {
    // file:///home/a -> /home/a；file:///C:/a -> C:/a
    value = decodeURIComponent(value.replace(/^file:\/\//i, ''));
    value = value.replace(/^\/([A-Za-z]:)/, '$1');
  }
  value = value.replace(/\//g, path.sep);
  if (homeDir && (value === '~' || value.startsWith('~' + path.sep))) {
    const rest = value.slice(1).replace(/^[\\/]+/, '');
    value = rest ? path.join(homeDir, rest) : homeDir;
  }
  return value;
}

module.exports = { normalizeUserPath };
