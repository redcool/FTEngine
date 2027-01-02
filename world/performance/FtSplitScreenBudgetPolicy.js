// FtSplitScreenBudgetPolicy.js — 1P/2P/3P/4P 本地分屏共享单 CSM 与 120–240Hz 低热预算策略（<=180L，零 DOM/Three/空 catch）。
// 强制所有分屏共享单份主太阳 CSM（4P 省 3 次完整阴影渲染），自动降阶次级后效与像素负载，死保分屏 120–240 FPS + 低中发热。

import { sanitizeFinite, clampScalar } from '../../core/NumericGuards.js';

export const FT_SPLIT_SCREEN_POLICY_SCHEMA = 'ft.perf.split-screen-budget-policy/v1';

export const FT_SPLIT_SCREEN_LAYOUTS = Object.freeze({
  1: Object.freeze({ id: 'single_1p', cols: 1, rows: 1, localShadowSlices: 8, shadowAtlasSize: 4096, secondaryPostScale: 1.0, scale120: 1.0, scale240: 1.0 }),
  2: Object.freeze({ id: 'split_2p_horizontal', cols: 2, rows: 1, localShadowSlices: 4, shadowAtlasSize: 2048, secondaryPostScale: 0.5, scale120: 0.95, scale240: 0.85 }),
  3: Object.freeze({ id: 'split_3p_grid', cols: 2, rows: 2, localShadowSlices: 3, shadowAtlasSize: 2048, secondaryPostScale: 0.5, scale120: 0.85, scale240: 0.78 }),
  4: Object.freeze({ id: 'split_4p_quad', cols: 2, rows: 2, localShadowSlices: 2, shadowAtlasSize: 2048, secondaryPostScale: 0.5, scale120: 0.8, scale240: 0.75 }),
});

function normalizePlayerCount(count) {
  return clampScalar(Math.trunc(sanitizeFinite(count, 1)), 1, 4);
}

function normalizeTargetHz(hz) {
  const value = sanitizeFinite(hz, 120);
  if (value >= 200) return 240;
  if (value >= 90) return 120;
  return 60;
}

/** 计算 1P/2P/3P/4P 分屏共享单 CSM 与每视口帧预算/分辨率/后效降阶策略。 */
export function computeSplitScreenBudgetPolicy({
  playerCount = 1,
  targetHz = 120,
  surfaceWidth = 1920,
  surfaceHeight = 1080,
  thermalRenderScale = 1.0,
  thermalShadowAtlasSize = 4096,
} = {}) {
  const players = normalizePlayerCount(playerCount);
  const hz = normalizeTargetHz(targetHz);
  const spec = FT_SPLIT_SCREEN_LAYOUTS[players];
  const width = clampScalar(Math.trunc(sanitizeFinite(surfaceWidth, 1920)), 320, 7680);
  const height = clampScalar(Math.trunc(sanitizeFinite(surfaceHeight, 1080)), 240, 4320);

  const totalFrameBudgetMs = 1000 / hz;
  const thermalHeadroomTargetPct = hz >= 240 ? 30 : 28;
  const sharedPassOverheadMs = totalFrameBudgetMs * (players > 1 ? 0.16 : 0.1);
  const usableBudgetMs = Math.max(0.5, totalFrameBudgetMs * (1 - thermalHeadroomTargetPct / 100) - sharedPassOverheadMs);
  const perViewportFrameBudgetMs = usableBudgetMs / players;

  const baseScale = hz >= 240 ? spec.scale240 : spec.scale120;
  const effectiveRenderScale = Number(Math.min(baseScale, clampScalar(sanitizeFinite(thermalRenderScale, 1.0), 0.65, 1.0)).toFixed(3));
  const viewportWidthPx = Math.max(160, Math.floor(width / spec.cols));
  const viewportHeightPx = Math.max(120, Math.floor(height / spec.rows));
  const scaledViewportWidthPx = Math.max(128, Math.round(viewportWidthPx * effectiveRenderScale));
  const scaledViewportHeightPx = Math.max(96, Math.round(viewportHeightPx * effectiveRenderScale));
  const totalShadedPixelsRatio = Number(((players * scaledViewportWidthPx * scaledViewportHeightPx) / Math.max(1, width * height)).toFixed(3));

  return Object.freeze({
    schema: FT_SPLIT_SCREEN_POLICY_SCHEMA,
    playerCount: players,
    targetHz: hz,
    layoutId: spec.id,
    gridCols: spec.cols,
    gridRows: spec.rows,
    sharedPrimaryCsm: true,
    csmPassesPerFrame: 1,
    savedCsmPasses: players - 1,
    localShadowSliceQuota: spec.localShadowSlices,
    shadowAtlasSize: Math.min(spec.shadowAtlasSize, clampScalar(Math.trunc(sanitizeFinite(thermalShadowAtlasSize, 4096)), 1024, 4096)),
    secondaryPostScale: spec.secondaryPostScale,
    recommendedRenderScale: baseScale,
    effectiveRenderScale,
    totalFrameBudgetMs: Number(totalFrameBudgetMs.toFixed(3)),
    perViewportFrameBudgetMs: Number(perViewportFrameBudgetMs.toFixed(3)),
    thermalHeadroomTargetPct,
    viewportWidthPx,
    viewportHeightPx,
    scaledViewportWidthPx,
    scaledViewportHeightPx,
    totalShadedPixelsRatio,
    features: Object.freeze({
      corePbr: true,
      staticDynamicShadowSplit: true,
      sphereFog: true,
      froxel3d: false,
      ssr: false,
      skyLut: false,
      heavyBokeh: false,
      vsm16k: false,
    }),
  });
}

/** 创建分屏低热护航协调器（可直连 FtHighFpsThermalBudgetGovernor 协同输出护航报告）。 */
export function createFtSplitScreenBudgetPolicy({
  playerCount = 1,
  targetHz = 120,
  surfaceWidth = 1920,
  surfaceHeight = 1080,
  governor = null,
} = {}) {
  let players = normalizePlayerCount(playerCount);
  let hz = normalizeTargetHz(targetHz);
  let width = clampScalar(Math.trunc(sanitizeFinite(surfaceWidth, 1920)), 320, 7680);
  let height = clampScalar(Math.trunc(sanitizeFinite(surfaceHeight, 1080)), 240, 4320);
  let boundGovernor = governor || null;
  let disposed = false;

  function getPolicySnapshot() {
    const govSnap = boundGovernor && typeof boundGovernor.getSnapshot === 'function' ? boundGovernor.getSnapshot() : null;
    return computeSplitScreenBudgetPolicy({
      playerCount: players,
      targetHz: hz,
      surfaceWidth: width,
      surfaceHeight: height,
      thermalRenderScale: govSnap ? govSnap.renderScale : 1.0,
      thermalShadowAtlasSize: govSnap ? govSnap.shadowAtlasSize : 4096,
    });
  }

  function evaluateEscortReport(frameMetrics = null) {
    if (disposed) return Object.freeze({ schema: FT_SPLIT_SCREEN_POLICY_SCHEMA, disposed: true, policy: getPolicySnapshot(), thermal: null });
    let thermalSnap = null;
    if (boundGovernor && typeof boundGovernor.step === 'function' && frameMetrics) {
      thermalSnap = boundGovernor.step({ ...frameMetrics, activeViewports: players, targetHz: hz });
    } else if (boundGovernor && typeof boundGovernor.getSnapshot === 'function') {
      thermalSnap = boundGovernor.getSnapshot();
    }
    const policy = computeSplitScreenBudgetPolicy({
      playerCount: players,
      targetHz: hz,
      surfaceWidth: width,
      surfaceHeight: height,
      thermalRenderScale: thermalSnap ? thermalSnap.renderScale : 1.0,
      thermalShadowAtlasSize: thermalSnap ? thermalSnap.shadowAtlasSize : 4096,
    });
    const withinBudget = thermalSnap ? thermalSnap.p95FrameMs <= policy.totalFrameBudgetMs + 0.05 : true;
    return Object.freeze({
      schema: FT_SPLIT_SCREEN_POLICY_SCHEMA,
      disposed: false,
      withinBudget,
      csmDrawSavingsSummary: `shared_1_csm_saved_${policy.savedCsmPasses}_passes`,
      policy,
      thermal: thermalSnap,
    });
  }

  return {
    setPlayerCount: (nextCount) => { players = normalizePlayerCount(nextCount); return getPolicySnapshot(); },
    setTargetHz: (nextHz) => { hz = normalizeTargetHz(nextHz); boundGovernor?.setTargetHz?.(hz); return getPolicySnapshot(); },
    setSurfaceSize: (w, h) => {
      width = clampScalar(Math.trunc(sanitizeFinite(w, width)), 320, 7680);
      height = clampScalar(Math.trunc(sanitizeFinite(h, height)), 240, 4320);
      return getPolicySnapshot();
    },
    bindGovernor: (gov) => { boundGovernor = gov || null; return boundGovernor; },
    getPolicySnapshot,
    evaluateEscortReport,
    dispose: () => { boundGovernor = null; disposed = true; },
  };
}
