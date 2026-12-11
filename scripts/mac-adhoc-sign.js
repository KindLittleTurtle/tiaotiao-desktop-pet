// macOS 上没有开发者证书时，electron-builder 会整段跳过签名（日志：
// "skipped macOS application code signing"）。未签名的 arm64 应用在
// Apple Silicon 上会被系统直接判为「已损坏，无法打开」，连右键打开都不给。
// 这里在打包完成后补一次 ad-hoc 签名：没有证书，但签名结构合法，
// 用户清掉隔离属性（或右键打开）后就能运行。
const { execFileSync } = require('node:child_process');
const path = require('node:path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;

  const appName = `${context.packager.appInfo.productFilename}.app`;
  const appPath = path.join(context.appOutDir, appName);
  const sign = (args) => execFileSync('codesign', args, { stdio: 'inherit' });

  // --deep 会连 Helper、Framework、插件一起签；先签外层会因内层未签名而失败，
  // 所以交给 codesign 自己按嵌套顺序处理。
  sign(['--force', '--deep', '--sign', '-', appPath]);
  sign(['--verify', '--deep', '--strict', appPath]);
  console.log(`ad-hoc signed: ${appPath}`);
};
