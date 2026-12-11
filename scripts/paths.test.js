const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { normalizeUserPath } = require('../runtime/electron/paths');

const isWin = process.platform === 'win32';
const winEnv = { USERPROFILE: 'C:\\Users\\abner', HOME: 'C:\\Users\\abner' };
const winHome = 'C:\\Users\\abner';
const posixEnv = { HOME: '/home/abner', USERPROFILE: '' };
const posixHome = '/home/abner';
const env = isWin ? winEnv : posixEnv;
const home = isWin ? winHome : posixHome;

test('explorer "copy as path" quotes are stripped', () => {
  // 用户报错的那种：整段带英文双引号，path.resolve 会把它当相对路径拼到安装目录下。
  const raw = isWin ? '"C:\\Users\\abner\\Downloads\\修复记录.txt"' : '"/home/abner/下载/记录.txt"';
  const expected = isWin ? 'C:\\Users\\abner\\Downloads\\修复记录.txt' : '/home/abner/下载/记录.txt';
  const result = normalizeUserPath(raw, { env, homeDir: home });
  assert.strictEqual(result, expected);
  assert.ok(path.isAbsolute(result));
});

test('chinese quotes and stray whitespace are removed', () => {
  const raw = isWin ? '  “C:\\资料\\今天的安排.md”  ' : '  “/home/abner/资料/今天的安排.md”  ';
  const expected = isWin ? 'C:\\资料\\今天的安排.md' : '/home/abner/资料/今天的安排.md';
  assert.strictEqual(normalizeUserPath(raw, { env, homeDir: home }), expected);
});

test('environment variables are expanded', { skip: !isWin }, () => {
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
  assert.strictEqual(
    normalizeUserPath('%NOPE%\\c.txt', { env, homeDir: home }),
    '%NOPE%\\c.txt',
  );
});

test('environment variables are expanded on posix', { skip: isWin }, () => {
  assert.strictEqual(
    normalizeUserPath('%HOME%/notes/a.md', { env, homeDir: home }),
    '/home/abner/notes/a.md',
  );
});

test('forward slashes and file URIs work', () => {
  if (isWin) {
    assert.strictEqual(normalizeUserPath('C:/a/b/c.txt', { env, homeDir: home }), 'C:\\a\\b\\c.txt');
    assert.strictEqual(normalizeUserPath('file:///C:/a/b.txt', { env, homeDir: home }), 'C:\\a\\b.txt');
  } else {
    assert.strictEqual(normalizeUserPath('/a/b/c.txt', { env, homeDir: home }), '/a/b/c.txt');
    assert.strictEqual(normalizeUserPath('file:///home/abner/b.txt', { env, homeDir: home }), '/home/abner/b.txt');
  }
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
