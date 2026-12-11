const INSTALLER_EXT = { win32: '.exe', darwin: '.dmg', linux: '.AppImage' };
const OS_NAME = { win32: 'win', darwin: 'mac', linux: 'linux' };
// electron-builder 的 ${arch} 在 Linux 上会展开成 x86_64 / amd64，Windows 和 macOS 是 x64。
const ARCH_TOKENS = { x64: ['x64', 'x86_64', 'amd64'], arm64: ['arm64', 'aarch64'] };
const MIRROR_PREFIX = {
  ghfast: 'https://ghfast.top/',
  'gh-proxy': 'https://gh-proxy.org/',
  ghproxy: 'https://ghproxy.net/',
};

function normalizeArch(arch) {
  const value = String(arch || '').toLowerCase();
  if (value === 'arm64' || value === 'aarch64') return 'arm64';
  if (value === 'x64' || value === 'amd64' || value === 'x86_64') return 'x64';
  return null;
}

function expectedInstallerName(platform, arch, version) {
  const os = OS_NAME[platform];
  const ext = INSTALLER_EXT[platform];
  const normalizedArch = normalizeArch(arch);
  if (!os || !ext || !normalizedArch) return null;
  return `TiaoTiaoPet-${version}-${os}-${normalizedArch}${ext}`;
}

function pickInstaller(assets, { platform = process.platform, arch = process.arch, version } = {}) {
  if (!Array.isArray(assets)) return null;
  const os = OS_NAME[platform];
  const ext = INSTALLER_EXT[platform];
  const normalizedArch = normalizeArch(arch);
  if (!os || !ext || !normalizedArch) return null;
  const exact = expectedInstallerName(platform, arch, version);
  const usable = assets.filter((asset) => asset && asset.name && asset.name.endsWith(ext));
  const tokens = ARCH_TOKENS[normalizedArch];
  const matchesArch = (name) => tokens.some((token) => name.includes(`-${token}${ext}`));
  const asset = usable.find((item) => item.name === exact)
    || usable.find((item) => item.name.includes(`-${os}-`) && matchesArch(item.name) && item.name.includes(`-${version}-`))
    || usable.find((item) => item.name.includes(`-${os}-`) && matchesArch(item.name));
  if (!asset) return null;
  return { name: asset.name, url: asset.browser_download_url, size: asset.size };
}

function parseChecksums(text) {
  const map = new Map();
  String(text || '').split(/\r?\n/).forEach((line) => {
    const match = line.trim().match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (match) map.set(match[2].trim(), match[1].toLowerCase());
  });
  return map;
}

function compareVersions(left, right) {
  const parse = (value) => String(value || '').replace(/^v/i, '').split(/[.+-]/).map((part) => Number.parseInt(part, 10) || 0);
  const a = parse(left);
  const b = parse(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (a[index] || 0) - (b[index] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function isNewerVersion(candidate, current) {
  return compareVersions(candidate, current) > 0;
}

function mirrorUrlsFor(url, mode = 'auto') {
  const clean = String(url || '');
  if (!clean) return [];
  if (mode === 'direct') return [clean];
  if (mode === 'auto') return [...Object.values(MIRROR_PREFIX).map((prefix) => prefix + clean), clean];
  const prefix = MIRROR_PREFIX[mode];
  return prefix ? [prefix + clean, clean] : [clean];
}

module.exports = {
  expectedInstallerName, pickInstaller, parseChecksums, compareVersions, isNewerVersion, mirrorUrlsFor,
};
