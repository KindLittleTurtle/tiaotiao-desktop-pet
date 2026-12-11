const test = require('node:test');
const assert = require('node:assert');
const {
  expectedInstallerName, pickInstaller, parseChecksums, compareVersions, isNewerVersion, mirrorUrlsFor,
} = require('../runtime/electron/update-assets');

test('installer names follow the electron-builder artifactName scheme', () => {
  assert.equal(expectedInstallerName('win32', 'x64', '1.0.1'), 'TiaoTiaoPet-1.0.1-win-x64.exe');
  assert.equal(expectedInstallerName('win32', 'arm64', '1.0.1'), 'TiaoTiaoPet-1.0.1-win-arm64.exe');
  assert.equal(expectedInstallerName('darwin', 'arm64', '1.0.1'), 'TiaoTiaoPet-1.0.1-mac-arm64.dmg');
  assert.equal(expectedInstallerName('darwin', 'x64', '1.0.1'), 'TiaoTiaoPet-1.0.1-mac-x64.dmg');
  assert.equal(expectedInstallerName('linux', 'x64', '1.0.1'), 'TiaoTiaoPet-1.0.1-linux-x64.AppImage');
  assert.equal(expectedInstallerName('linux', 'arm64', '1.0.1'), 'TiaoTiaoPet-1.0.1-linux-arm64.AppImage');
  assert.equal(expectedInstallerName('freebsd', 'x64', '1.0.1'), null);
  assert.equal(expectedInstallerName('win32', 'ia32', '1.0.1'), null);
});

test('pickInstaller selects the asset matching platform and cpu architecture', () => {
  const assets = [
    { name: 'TiaoTiaoPet-1.0.1-win-x64.exe', browser_download_url: 'https://example.test/x64.exe', size: 1 },
    { name: 'TiaoTiaoPet-1.0.1-win-arm64.exe', browser_download_url: 'https://example.test/arm64.exe', size: 2 },
    { name: 'TiaoTiaoPet-1.0.1-mac-arm64.dmg', browser_download_url: 'https://example.test/arm64.dmg', size: 3 },
    { name: 'SHA256SUMS.txt', browser_download_url: 'https://example.test/sums', size: 4 },
  ];
  assert.equal(pickInstaller(assets, { platform: 'win32', arch: 'arm64', version: '1.0.1' }).url, 'https://example.test/arm64.exe');
  assert.equal(pickInstaller(assets, { platform: 'win32', arch: 'x64', version: '1.0.1' }).url, 'https://example.test/x64.exe');
  assert.equal(pickInstaller(assets, { platform: 'darwin', arch: 'arm64', version: '1.0.1' }).url, 'https://example.test/arm64.dmg');
  assert.equal(pickInstaller(assets, { platform: 'darwin', arch: 'x64', version: '1.0.1' }), null);
  assert.equal(pickInstaller(null, { platform: 'win32', arch: 'x64', version: '1.0.1' }), null);
});

test('pickInstaller copes with electron-builder linux arch spellings', () => {
  const assets = [
    { name: 'SHA256SUMS.txt', browser_download_url: 'https://example.test/sums' },
    { name: 'TiaoTiaoPet-1.0.1-linux-amd64.deb', browser_download_url: 'https://example.test/x64.deb' },
    { name: 'TiaoTiaoPet-1.0.1-linux-arm64.deb', browser_download_url: 'https://example.test/arm64.deb' },
    { name: 'TiaoTiaoPet-1.0.1-linux-x86_64.AppImage', browser_download_url: 'https://example.test/x64.AppImage' },
    { name: 'TiaoTiaoPet-1.0.1-linux-arm64.AppImage', browser_download_url: 'https://example.test/arm64.AppImage' },
    { name: 'TiaoTiaoPet-1.0.1-mac-x64.dmg', browser_download_url: 'https://example.test/mac-x64.dmg' },
  ];
  assert.equal(pickInstaller(assets, { platform: 'linux', arch: 'x64', version: '1.0.1' }).name, 'TiaoTiaoPet-1.0.1-linux-x86_64.AppImage');
  assert.equal(pickInstaller(assets, { platform: 'linux', arch: 'arm64', version: '1.0.1' }).name, 'TiaoTiaoPet-1.0.1-linux-arm64.AppImage');
  assert.equal(pickInstaller(assets, { platform: 'linux', arch: 'ia32', version: '1.0.1' }), null);
  assert.equal(pickInstaller(assets, { platform: 'darwin', arch: 'x64', version: '1.0.1' }).url, 'https://example.test/mac-x64.dmg');
});

test('pickInstaller prefers the requested version when several releases are mixed in', () => {
  const assets = [
    { name: 'TiaoTiaoPet-1.0.0-win-x64.exe', browser_download_url: 'https://example.test/old.exe' },
    { name: 'TiaoTiaoPet-1.0.1-win-x64.exe', browser_download_url: 'https://example.test/new.exe' },
  ];
  assert.equal(pickInstaller(assets, { platform: 'win32', arch: 'x64', version: '1.0.1' }).url, 'https://example.test/new.exe');
});

test('parseChecksums reads sha256sum output with text or binary markers', () => {
  const text = [
    `${'a'.repeat(64)}  TiaoTiaoPet-1.0.1-win-x64.exe`,
    `${'B'.repeat(64)} *TiaoTiaoPet-1.0.1-mac-arm64.dmg`,
    'not a checksum line',
    '',
  ].join('\n');
  const map = parseChecksums(text);
  assert.equal(map.get('TiaoTiaoPet-1.0.1-win-x64.exe'), 'a'.repeat(64));
  assert.equal(map.get('TiaoTiaoPet-1.0.1-mac-arm64.dmg'), 'b'.repeat(64));
  assert.equal(map.size, 2);
});

test('version comparison only reports real upgrades', () => {
  assert.equal(compareVersions('1.0.1', '1.0.0'), 1);
  assert.equal(compareVersions('v1.0.1', '1.0.1'), 0);
  assert.equal(compareVersions('1.0.0', '1.0.1'), -1);
  assert.equal(isNewerVersion('1.0.1', '1.0.1'), false);
  assert.equal(isNewerVersion('1.0.0', '1.0.1'), false);
  assert.equal(isNewerVersion('1.1.0', '1.0.1'), true);
});

test('mirror urls keep the direct address as the last fallback', () => {
  const direct = 'https://github.com/a/b/releases/download/v1/x.exe';
  assert.deepEqual(mirrorUrlsFor(direct, 'direct'), [direct]);
  assert.deepEqual(mirrorUrlsFor(direct, 'ghfast'), [`https://ghfast.top/${direct}`, direct]);
  assert.equal(mirrorUrlsFor(direct, 'auto').at(-1), direct);
  assert.equal(mirrorUrlsFor(direct, 'auto').length, 4);
  assert.deepEqual(mirrorUrlsFor('', 'auto'), []);
});
