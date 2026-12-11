const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { normalizeUserPath } = require('../runtime/electron/paths');

const env = { USERPROFILE: 'C:\\Users\\abner', HOME: '/home/abner' };
const home = 'C:\\Users\\abner';

test('explorer "copy as path" quotes are stripped', () => {
  // 就是用户报错的那种：整段带英文双引号，path.resolve 会把它当相对路径拼到安装目录下。
  const raw = '"C:\\Users\\abner\\Downloads\\修复记录.txt"';
  assert.strictEqual(normalizeUserPath(raw, { env, homeDir: home }), 'C:\\Users\\abner\\Downloads\\修复记录.txt');
  assert.ok(path.isAbsolute(normalizeUserPath(raw, { env, homeDir: home })));
});

test('chinese quotes and stray whitespace are removed', () => {
  const raw = '  “C:\\资料\\今天的安排.md”  ';
  assert.strictEqual(normalizeUserPath(raw, { env, homeDir: home }), 'C:\\资料\\今天的安排.md');
});

test('environment variables are expanded', () => {
  assert.strictEqual(
    normalizeUserPath('%USERPROFILE%\\Downloads\\a.txt', { env, homeDir: home }),
    'C:\\Users\\abner\\Downloads\\a.txt',
  );
  // 变量大小写不敏感，Windows 上很常见
  assert.strictEqual(
    normalizeUserPath('%userprofile%\\b.txt', { env, homeDir: home }),
    'C:\\Users\\abner\\b.txt',
  );
  // 认不出来的变量保持原样，交给后面的 stat 报错
  assert.strictEqual(normalizeUserPath('%NOPE%\\c.txt', { env, homeDir: home }), '%NOPE%\\c.txt');
});

test('forward slashes and file URIs work', () => {
  assert.strictEqual(normalizeUserPath('C:/a/b/c.txt', { env, homeDir: home }), `C:\\a\\b\\c.txt`);
  assert.strictEqual(normalizeUserPath('file:///C:/a/b.txt', { env, homeDir: home }), 'C:\\a\\b.txt');
});

test('tilde expands to the home directory', () => {
  assert.strictEqual(normalizeUserPath('~/notes/a.md', { env, homeDir: home }), path.join(home, 'notes', 'a.md'));
  assert.strictEqual(normalizeUserPath('~', { env, homeDir: home }), home);
});

test('empty input stays empty so the caller can prompt', () => {
  assert.strictEqual(normalizeUserPath('', { env, homeDir: home }), '');
  assert.strictEqual(normalizeUserPath(null, { env, homeDir: home }), '');
  assert.strictEqual(normalizeUserPath('   ', { env, homeDir: home }), '');
});
