// FtSplitScreenLayout.js — 1P~4P 标准本地分屏归一化视口与比例自适应 FOV 补偿布局器（L2 零 DOM / 零 Three，<=180L）。
// 支持 1P、2P(左右/上下)、3P(顶宽1大2小 / 左宽1大2小 / 3格+战况) 与 4P(2×2)，WebGL 左下角原点归一化输出。

export const FT_SPLIT_PRESETS = Object.freeze({
  P1: '1p',
  P2_HORIZONTAL: '2p_horizontal', // 左右双屏
  P2_VERTICAL: '2p_vertical',     // 上下双屏
  P3_TOP_WIDE: '3p_top_wide',     // 上 1 大 + 下 2 小
  P3_LEFT_WIDE: '3p_left_wide',   // 左 1 大 + 右 2 小
  P3_QUAD_STATUS: '3p_quad_status', // 3 玩家格 + 右下战况面板槽
  P4_GRID: '4p_grid',             // 2×2 四分屏
});

const clamp = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));

/** 根据子视口宽高比与基准 16:9 的差异执行平滑 Hor+/Vert- 垂直 FOV 补偿，防分屏过窄眩晕或超宽鱼眼。 */
export function computeCompensatedVerticalFov(
  baseVerticalFovDeg = 58,
  subAspect = 16 / 9,
  referenceAspect = 16 / 9,
  { minFov = 42, maxFov = 90, strength = 0.55 } = {},
) {
  const base = clamp(Number(baseVerticalFovDeg) || 58, 25, 110);
  const sub = Math.max(0.25, Number(subAspect) || referenceAspect);
  const ref = Math.max(0.25, Number(referenceAspect) || (16 / 9));
  const s = clamp(Number(strength), 0, 1);
  if (Math.abs(sub - ref) < 1e-3 || s <= 0) return Number(base.toFixed(2));
  const halfRad = (base * 0.5) * (Math.PI / 180);
  const ratio = Math.pow(ref / sub, s);
  const compDeg = 2 * Math.atan(Math.tan(halfRad) * ratio) * (180 / Math.PI);
  return Number(clamp(compDeg, minFov, maxFov).toFixed(2));
}

function buildPresetRects(preset, gx, gy) {
  const hw = Math.max(0.05, (1 - gx) * 0.5);
  const hh = Math.max(0.05, (1 - gy) * 0.5);
  const rx = hw + gx;
  const ty = hh + gy;

  if (preset === FT_SPLIT_PRESETS.P2_HORIZONTAL) {
    return [
      { id: 'p1', label: 'P1 左视口', isStatusSlot: false, viewport: { x: 0, y: 0, w: hw, h: 1 } },
      { id: 'p2', label: 'P2 右视口', isStatusSlot: false, viewport: { x: rx, y: 0, w: 1 - rx, h: 1 } },
    ];
  }
  if (preset === FT_SPLIT_PRESETS.P2_VERTICAL) {
    return [
      { id: 'p1', label: 'P1 上视口', isStatusSlot: false, viewport: { x: 0, y: ty, w: 1, h: 1 - ty } },
      { id: 'p2', label: 'P2 下视口', isStatusSlot: false, viewport: { x: 0, y: 0, w: 1, h: hh } },
    ];
  }
  if (preset === FT_SPLIT_PRESETS.P3_TOP_WIDE) {
    return [
      { id: 'p1', label: 'P1 上宽视口', isStatusSlot: false, viewport: { x: 0, y: ty, w: 1, h: 1 - ty } },
      { id: 'p2', label: 'P2 左下视口', isStatusSlot: false, viewport: { x: 0, y: 0, w: hw, h: hh } },
      { id: 'p3', label: 'P3 右下视口', isStatusSlot: false, viewport: { x: rx, y: 0, w: 1 - rx, h: hh } },
    ];
  }
  if (preset === FT_SPLIT_PRESETS.P3_LEFT_WIDE) {
    return [
      { id: 'p1', label: 'P1 左主视口', isStatusSlot: false, viewport: { x: 0, y: 0, w: hw, h: 1 } },
      { id: 'p2', label: 'P2 右上视口', isStatusSlot: false, viewport: { x: rx, y: ty, w: 1 - rx, h: 1 - ty } },
      { id: 'p3', label: 'P3 右下视口', isStatusSlot: false, viewport: { x: rx, y: 0, w: 1 - rx, h: hh } },
    ];
  }
  if (preset === FT_SPLIT_PRESETS.P3_QUAD_STATUS) {
    return [
      { id: 'p1', label: 'P1 左上视口', isStatusSlot: false, viewport: { x: 0, y: ty, w: hw, h: 1 - ty } },
      { id: 'p2', label: 'P2 右上视口', isStatusSlot: false, viewport: { x: rx, y: ty, w: 1 - rx, h: 1 - ty } },
      { id: 'p3', label: 'P3 左下视口', isStatusSlot: false, viewport: { x: 0, y: 0, w: hw, h: hh } },
      { id: 'status', label: '战况/战术总览槽', isStatusSlot: true, viewport: { x: rx, y: 0, w: 1 - rx, h: hh } },
    ];
  }
  if (preset === FT_SPLIT_PRESETS.P4_GRID) {
    return [
      { id: 'p1', label: 'P1 左上', isStatusSlot: false, viewport: { x: 0, y: ty, w: hw, h: 1 - ty } },
      { id: 'p2', label: 'P2 右上', isStatusSlot: false, viewport: { x: rx, y: ty, w: 1 - rx, h: 1 - ty } },
      { id: 'p3', label: 'P3 左下', isStatusSlot: false, viewport: { x: 0, y: 0, w: hw, h: hh } },
      { id: 'p4', label: 'P4 右下', isStatusSlot: false, viewport: { x: rx, y: 0, w: 1 - rx, h: hh } },
    ];
  }
  return [{ id: 'p1', label: 'P1 全屏', isStatusSlot: false, viewport: { x: 0, y: 0, w: 1, h: 1 } }];
}

function resolvePreset(preset, playerCount) {
  if (preset && Object.values(FT_SPLIT_PRESETS).includes(preset)) return preset;
  const n = clamp(Math.trunc(Number(playerCount) || 1), 1, 4);
  if (n === 2) return FT_SPLIT_PRESETS.P2_HORIZONTAL;
  if (n === 3) return FT_SPLIT_PRESETS.P3_TOP_WIDE;
  if (n === 4) return FT_SPLIT_PRESETS.P4_GRID;
  return FT_SPLIT_PRESETS.P1;
}

/** 计算标准化 1P~4P 分屏归一化视口、像素矩形与比例自适应 FOV。 */
export function computeSplitScreenLayout({
  preset = null,
  playerCount = null,
  canvasWidth = 1280,
  canvasHeight = 720,
  baseFovDeg = 58,
  referenceAspect = 16 / 9,
  gapPx = 2,
  fovStrength = 0.55,
} = {}) {
  const cw = Math.max(2, Math.floor(Number(canvasWidth) || 1280));
  const ch = Math.max(2, Math.floor(Number(canvasHeight) || 720));
  const gap = clamp(Math.round(Number(gapPx) || 0), 0, 24);
  const resolved = resolvePreset(preset, playerCount);
  const gx = resolved === FT_SPLIT_PRESETS.P1 ? 0 : gap / cw;
  const gy = resolved === FT_SPLIT_PRESETS.P1 ? 0 : gap / ch;
  const rawSlots = buildPresetRects(resolved, gx, gy);

  const slots = rawSlots.map((item, idx) => {
    const vp = item.viewport;
    const px = Math.round(vp.x * cw), py = Math.round(vp.y * ch);
    const pw = Math.max(1, Math.round(vp.w * cw)), ph = Math.max(1, Math.round(vp.h * ch));
    const aspect = pw / ph;
    return {
      id: item.id, slotIndex: idx, label: item.label, isStatusSlot: item.isStatusSlot,
      viewport: { x: Number(vp.x.toFixed(6)), y: Number(vp.y.toFixed(6)), w: Number(vp.w.toFixed(6)), h: Number(vp.h.toFixed(6)) },
      pixels: { px, py, pw, ph },
      aspect: Number(aspect.toFixed(4)),
      compensatedFovDeg: computeCompensatedVerticalFov(baseFovDeg, aspect, referenceAspect, { strength: fovStrength }),
    };
  });

  const activePlayers = slots.filter((s) => !s.isStatusSlot).length;
  return { preset: resolved, playerCount: activePlayers, canvasWidth: cw, canvasHeight: ch, gapPx: gap, slots };
}
