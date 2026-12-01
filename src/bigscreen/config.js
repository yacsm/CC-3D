// 大屏拼接墙配置：4 列 × 2 行，每块 1920×1236，总 7680×2472，第 8 块（右下）黑屏不用。
//
//   ┌──────┬──────┬──────┬──────┐
//   │  1   │  2   │  3   │  4   │
//   ├──────┼──────┼──────┼──────┤
//   │  5   │  6   │  7   │ 黑屏 │
//   └──────┴──────┴──────┴──────┘
//
// URL 参数可覆盖（部署调试用）：
//   ?cols=4&rows=2&tw=1920&th=1236   拼接规格
//   &bezelx=0&bezely=0               拼缝补偿（被边框遮住的像素数，3D 画面会"跳过"这些像素）
//   &fit=0                           关闭预览缩放（真正上墙时浏览器窗口应正好 7680×2472）
//   &pr=1                            渲染分辨率倍率（性能不足时可设 0.75）
//   &kiosk=0                         关闭空闲自动导览
//   &guides=1                        显示拼缝参考线

const q = new URLSearchParams(location.search);
const num = (k, d) => (q.has(k) && !Number.isNaN(+q.get(k)) ? +q.get(k) : d);

export const WALL = {
  cols: num('cols', 4),
  rows: num('rows', 2),
  w: num('tw', 1920),
  h: num('th', 1236),
  bx: num('bezelx', 0),
  by: num('bezely', 0),
};
WALL.W = WALL.cols * WALL.w;
WALL.H = WALL.rows * WALL.h;

export const OPTS = {
  fit: q.get('fit') !== '0',
  pr: q.has('pr') ? num('pr', 1) : null,
  kiosk: q.get('kiosk') !== '0',
  guides: q.get('guides') === '1',
  idleMs: num('idle', 90) * 1000,
  hudScale: num('hudscale', 2),
};

// 屏幕编号（行优先，从 1 开始）
export const TILE = { ui: 4, info: 7, empty: [8] };

// 总览模式：每个场景占一块屏
export const OVERVIEW = { armor: 1, scene: 2, brain: 3, trace: 5, fusion: 6 };

// 铺满模式：占用 1-2-3 / 5-6-7 这块 3×2 区域
export const FOCUS = { c0: 0, r0: 0, cols: 3, rows: 2 };

// 铺满时"多视图融合"里每个悬浮视图占哪块屏（中间下方 6 号屏留给三维现场）
export const FUSION_WALL_SLOTS = { cctv: 1, thermal: 2, map: 3, list: 5, scatter: 7 };

// 铺满时各场景的相机姿态（未列出的沿用场景默认）
export const WALL_POSES = {
  fusion: { pos: [0, 10, 25], target: [0, 5.6, 3.5], depth: 14 },
  scene: { pos: [0, 9, 21], target: [0, 2.5, 0] },
};

export const tileRC = (n) => ({ c: (n - 1) % WALL.cols, r: Math.floor((n - 1) / WALL.cols) });
export const tileNum = (c, r) => r * WALL.cols + c + 1;
export const singleRegion = (n) => { const { c, r } = tileRC(n); return { c0: c, r0: r, cols: 1, rows: 1 }; };

/** 区域的物理像素矩形 */
export const regionRect = (reg) => ({ x: reg.c0 * WALL.w, y: reg.r0 * WALL.h, w: reg.cols * WALL.w, h: reg.rows * WALL.h });

/** 区域的虚拟尺寸（含拼缝） */
export const regionVirtual = (reg) => ({
  VW: reg.cols * WALL.w + (reg.cols - 1) * WALL.bx,
  VH: reg.rows * WALL.h + (reg.rows - 1) * WALL.by,
});

/** 区域内每块屏：屏号、物理位置、在虚拟画面中的偏移 */
export function tilesOf(reg) {
  const out = [];
  for (let rr = 0; rr < reg.rows; rr++) {
    for (let cc = 0; cc < reg.cols; cc++) {
      const c = reg.c0 + cc, r = reg.r0 + rr;
      out.push({ n: tileNum(c, r), c, r, ox: cc * (WALL.w + WALL.bx), oy: rr * (WALL.h + WALL.by) });
    }
  }
  return out;
}

export const inRegion = (reg, c, r) => c >= reg.c0 && c < reg.c0 + reg.cols && r >= reg.r0 && r < reg.r0 + reg.rows;
