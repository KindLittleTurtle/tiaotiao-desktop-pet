const BASE_WIDTH = 192;
const BASE_HEIGHT = 208;

function expectedPetSize(scale) {
  const value = Number.isFinite(Number(scale)) && Number(scale) > 0 ? Number(scale) : 1;
  return { width: Math.round(BASE_WIDTH * value), height: Math.round(BASE_HEIGHT * value) };
}

// 原生拖动/DPI 切换偶尔会把无边框窗口撑大，窗口一变大画布会跟着放大，
// 看起来就是「拖一下就变大」。这里允许 2px 的取整误差，超出就拉回。
function needsSizeReset(bounds, scale, tolerance = 2) {
  if (!bounds) return false;
  const expected = expectedPetSize(scale);
  return Math.abs(bounds.width - expected.width) > tolerance
    || Math.abs(bounds.height - expected.height) > tolerance;
}

module.exports = { expectedPetSize, needsSizeReset, BASE_WIDTH, BASE_HEIGHT };
