// WorldOverheadAnchorProjector.js — 通用世界空间头顶标牌 3D→2D 投影数学引擎（零 DOM、零外网依赖、100% Node 可单测）。
// 职责：
//   1. 将角色 3D 世界坐标 + headHeightMeters 精确投影至 2D 屏幕像素坐标（列主序 viewProjMatrix）。
//   2. 内置相机背面剔除、边缘近距夹持、距离平滑淡隐（fadeStart / fadeEnd）与防重叠垂直微偏移。
//   3. 标准化 NPC 任务图标映射（available→? / turnin→!）与战斗迷你 HP/EN/HT 三槽条比例与 HT>=80% 过热判定。

export const QUEST_MARKER_STATES = Object.freeze({
  NONE: 'none',
  AVAILABLE: 'available',
  TURNIN: 'turnin',
});

export const OVERHEAD_MODES = Object.freeze({
  NPC: 'npc',
  COMBAT: 'combat',
  NPC_QUEST: 'npc_quest',
  COMBAT_UNIT: 'combat_unit',
});

// 明文锁定：头顶标牌覆层固定位于 RenderPass #10 后处理之后，且永远绑定 CSS 逻辑视口宽高（严禁读取 DRS 缩小 RT 尺寸）。
export const OVERHEAD_RENDER_PASS_ORDER = 'POST_RENDER_PASS_10';
export const OVERHEAD_VIEWPORT_SPACE = 'css_logical';
export const DEFAULT_MAX_NEAR_PROJECTION_SCALE = 1.15;

export function isNpcOverheadMode(mode) {
  return mode === OVERHEAD_MODES.NPC || mode === OVERHEAD_MODES.NPC_QUEST;
}

export function isCombatOverheadMode(mode) {
  return mode === OVERHEAD_MODES.COMBAT || mode === OVERHEAD_MODES.COMBAT_UNIT;
}

export const OVERHEAT_THRESHOLD_RATIO = 0.8;

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clamp(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

/**
 * 映射 NPC 任务状态到头顶醒目标识（available → 黄色 '?'，turnin → 绿色/琥珀 '!'，none → null）。
 */
export function resolveQuestMarkerMeta(questState = QUEST_MARKER_STATES.NONE) {
  if (questState === QUEST_MARKER_STATES.AVAILABLE) {
    return { state: QUEST_MARKER_STATES.AVAILABLE, symbol: '?', colorHex: '#facc15' };
  }
  if (questState === QUEST_MARKER_STATES.TURNIN) {
    return { state: QUEST_MARKER_STATES.TURNIN, symbol: '!', colorHex: '#34d399' };
  }
  return null;
}

/**
 * 计算战斗单位迷你三槽条（HP / EN / HT）百分比与过热状态（HT >= 80% 触发过热脉动闪烁）。
 */
export function computeMiniStatusBars({
  hpRatio = 1,
  enRatio = 1,
  htRatio = 0,
  isEnemy = false,
  overheatThreshold = OVERHEAT_THRESHOLD_RATIO,
} = {}) {
  const hp = clamp(sanitizeFinite(hpRatio, 1), 0, 1);
  const en = clamp(sanitizeFinite(enRatio, 1), 0, 1);
  const ht = clamp(sanitizeFinite(htRatio, 0), 0, 1);
  const threshold = clamp(sanitizeFinite(overheatThreshold, OVERHEAT_THRESHOLD_RATIO), 0.1, 1.0);
  const isOverheated = ht >= threshold;
  const isCriticalHp = hp <= 0.25;

  return {
    hpRatio: Number(hp.toFixed(4)),
    enRatio: Number(en.toFixed(4)),
    htRatio: Number(ht.toFixed(4)),
    hpPercent: Number((hp * 100).toFixed(1)),
    enPercent: Number((en * 100).toFixed(1)),
    htPercent: Number((ht * 100).toFixed(1)),
    isOverheated,
    isCriticalHp,
    hpColorHex: isEnemy ? '#f87171' : isCriticalHp ? '#f87171' : hp <= 0.55 ? '#facc15' : '#34d399',
    enColorHex: '#38bdf8',
    htColorHex: isOverheated ? '#ef4444' : '#fb923c',
  };
}

/**
 * 将单个 3D 世界坐标 + 头顶高度投影至 2D 屏幕坐标，执行背面剔除、边缘夹持与距离淡隐。
 */
export function projectWorldAnchorToScreen({
  worldPos = { x: 0, y: 0, z: 0 },
  headHeightMeters = 1.9,
  viewProjMatrix,
  cameraPos = null,
  cameraForward = null,
  viewportWidth = 1280,
  viewportHeight = 800,
  cssViewportWidth = null,
  cssViewportHeight = null,
  fadeStartMeters = 24,
  fadeEndMeters = 42,
  nearClampMarginPx = 28,
  maxNearScale = DEFAULT_MAX_NEAR_PROJECTION_SCALE,
  minFarScale = 0.72,
  referenceScaleDistanceMeters = 10,
} = {}) {
  const wx = sanitizeFinite(worldPos?.x ?? worldPos?.[0], 0);
  const wy = sanitizeFinite(worldPos?.y ?? worldPos?.[1], 0) + sanitizeFinite(headHeightMeters, 1.9);
  const wz = sanitizeFinite(worldPos?.z ?? worldPos?.[2], 0);

  if (!viewProjMatrix || viewProjMatrix.length < 16) {
    return {
      visible: false,
      behindCamera: true,
      screenX: 0,
      screenY: 0,
      ndcZ: 1,
      distanceMeters: Infinity,
      opacity: 0,
    };
  }

  // 可选显式相机前向点积背面剔除（双保险防极端 FOV 数值翻转）
  let distanceMeters = 0;
  if (cameraPos) {
    const cx = sanitizeFinite(cameraPos.x ?? cameraPos[0], 0);
    const cy = sanitizeFinite(cameraPos.y ?? cameraPos[1], 0);
    const cz = sanitizeFinite(cameraPos.z ?? cameraPos[2], 0);
    const dx = wx - cx;
    const dy = wy - cy;
    const dz = wz - cz;
    distanceMeters = Math.hypot(dx, dy, dz);
    if (cameraForward) {
      const fx = sanitizeFinite(cameraForward.x ?? cameraForward[0], 0);
      const fy = sanitizeFinite(cameraForward.y ?? cameraForward[1], 0);
      const fz = sanitizeFinite(cameraForward.z ?? cameraForward[2], -1);
      if (dx * fx + dy * fy + dz * fz <= 0.05) {
        return {
          visible: false,
          behindCamera: true,
          screenX: 0,
          screenY: 0,
          ndcZ: 1,
          distanceMeters: Number(distanceMeters.toFixed(3)),
          opacity: 0,
        };
      }
    }
  }

  // 列主序 4x4 矩阵乘法：clip = M * [wx, wy, wz, 1]
  const m = viewProjMatrix;
  const clipX = m[0] * wx + m[4] * wy + m[8] * wz + m[12];
  const clipY = m[1] * wx + m[5] * wy + m[9] * wz + m[13];
  const clipZ = m[2] * wx + m[6] * wy + m[10] * wz + m[14];
  const clipW = m[3] * wx + m[7] * wy + m[11] * wz + m[15];

  if (clipW <= 1e-4) {
    return {
      visible: false,
      behindCamera: true,
      screenX: 0,
      screenY: 0,
      ndcZ: 1,
      distanceMeters: Number(distanceMeters.toFixed(3)),
      opacity: 0,
    };
  }

  const invW = 1 / clipW;
  const ndcX = clipX * invW;
  const ndcY = clipY * invW;
  const ndcZ = clipZ * invW;

  if (ndcZ < -1.05 || ndcZ > 1.05) {
    return {
      visible: false,
      behindCamera: ndcZ > 1.05,
      screenX: 0,
      screenY: 0,
      ndcZ: Number(ndcZ.toFixed(4)),
      distanceMeters: Number(distanceMeters.toFixed(3)),
      opacity: 0,
    };
  }

  // 距离平滑淡隐
  const fadeStart = Math.max(0.5, sanitizeFinite(fadeStartMeters, 24));
  const fadeEnd = Math.max(fadeStart + 0.5, sanitizeFinite(fadeEndMeters, 42));
  let opacity = 1.0;
  if (distanceMeters >= fadeEnd) {
    return {
      visible: false,
      behindCamera: false,
      screenX: 0,
      screenY: 0,
      ndcZ: Number(ndcZ.toFixed(4)),
      distanceMeters: Number(distanceMeters.toFixed(3)),
      opacity: 0,
    };
  }
  if (distanceMeters > fadeStart) {
    opacity = clamp(1 - (distanceMeters - fadeStart) / (fadeEnd - fadeStart), 0, 1);
  }

  // 永远优先绑定 CSS 逻辑视口宽高（严禁受 DRS 内部渲染目标缩放影响）
  const vw = Math.max(1, sanitizeFinite(cssViewportWidth ?? viewportWidth, 1280));
  const vh = Math.max(1, sanitizeFinite(cssViewportHeight ?? viewportHeight, 800));
  const rawX = (ndcX * 0.5 + 0.5) * vw;
  const rawY = (1 - (ndcY * 0.5 + 0.5)) * vh;

  // 近距最大投影尺寸钳制（防止贴脸时头顶血条无限放大遮挡画面）
  const refDist = Math.max(1, sanitizeFinite(referenceScaleDistanceMeters, 10));
  const hiScale = clamp(sanitizeFinite(maxNearScale, DEFAULT_MAX_NEAR_PROJECTION_SCALE), 0.8, 1.5);
  const loScale = clamp(sanitizeFinite(minFarScale, 0.72), 0.4, hiScale);
  const projectedScale =
    distanceMeters > 0.01
      ? Number(clamp(refDist / Math.max(0.5, distanceMeters), loScale, hiScale).toFixed(4))
      : 1.0;

  // 离屏过远则隐藏，屏幕边缘附近执行轻量近距夹持防标牌截断
  if (rawX < -80 || rawX > vw + 80 || rawY < -80 || rawY > vh + 80) {
    return {
      visible: false,
      behindCamera: false,
      screenX: Number(rawX.toFixed(2)),
      screenY: Number(rawY.toFixed(2)),
      ndcZ: Number(ndcZ.toFixed(4)),
      distanceMeters: Number(distanceMeters.toFixed(3)),
      opacity: 0,
    };
  }

  const margin = clamp(sanitizeFinite(nearClampMarginPx, 28), 0, Math.min(vw, vh) * 0.2);
  const clampedX = clamp(rawX, margin, vw - margin);
  const clampedY = clamp(rawY, margin, vh - margin);

  return {
    visible: opacity > 0.01,
    behindCamera: false,
    screenX: Number(clampedX.toFixed(2)),
    screenY: Number(clampedY.toFixed(2)),
    ndcZ: Number(ndcZ.toFixed(4)),
    distanceMeters: Number(distanceMeters.toFixed(3)),
    opacity: Number(opacity.toFixed(4)),
    projectedScale,
    viewportSpace: OVERHEAD_VIEWPORT_SPACE,
    renderPassOrder: OVERHEAD_RENDER_PASS_ORDER,
  };
}

let lastSuppressedOverheadInFogCount = 0;

/**
 * 获取最近一次 resolveOverheadLayouts 因处于高密浓雾/未驱散战雾被自动抑制隐藏的头顶标牌数量。
 */
export function getLastSuppressedOverheadInFogCount() {
  return lastSuppressedOverheadInFogCount;
}

/**
 * 批量投影全部头顶标牌并执行由近及远防重叠垂直轻偏移，返回稳定有序的渲染布局列表。
 * Phase F3 零破坏扩展：支持传入 projectionOptions.fogVisibilityResolver((worldPos, anchor) => boolean | { hidden, fogDensity })，
 * 自动隐藏处于高密浓雾/未驱散 WarFog 中的敌怪/地标名牌与血条（杜绝血条漂在雾面穿帮）。
 */
export function resolveOverheadLayouts(anchors = [], projectionOptions = {}) {
  const minSepX = Math.max(24, sanitizeFinite(projectionOptions.overlapThresholdXPx, 76));
  const minSepY = Math.max(16, sanitizeFinite(projectionOptions.overlapThresholdYPx, 34));
  const fogResolver =
    typeof projectionOptions.fogVisibilityResolver === 'function'
      ? projectionOptions.fogVisibilityResolver
      : null;
  const items = [];
  let suppressedInFog = 0;

  for (let i = 0; i < anchors.length; i += 1) {
    const anchor = anchors[i];
    if (!anchor || anchor.enabled === false) continue;

    // 雾内遮蔽防穿帮检查（支持玩家自身/友方显式配置 ignoreFogSuppression: true 保留名牌）
    if (fogResolver && !anchor.ignoreFogSuppression) {
      const fogCheck = fogResolver(anchor.worldPos, anchor);
      const isHidden = typeof fogCheck === 'boolean' ? fogCheck : Boolean(fogCheck?.hidden);
      if (isHidden) {
        suppressedInFog += 1;
        continue;
      }
    }

    const proj = projectWorldAnchorToScreen({
      ...projectionOptions,
      worldPos: anchor.worldPos,
      headHeightMeters: anchor.headHeightMeters ?? 1.9,
      fadeStartMeters: anchor.fadeStartMeters ?? projectionOptions.fadeStartMeters,
      fadeEndMeters: anchor.fadeEndMeters ?? projectionOptions.fadeEndMeters,
    });
    if (!proj.visible) continue;

    const isCombat = isCombatOverheadMode(anchor.mode);
    const mode = isCombat
      ? (anchor.mode === OVERHEAD_MODES.COMBAT_UNIT ? OVERHEAD_MODES.COMBAT_UNIT : OVERHEAD_MODES.COMBAT)
      : (anchor.mode === OVERHEAD_MODES.NPC_QUEST ? OVERHEAD_MODES.NPC_QUEST : OVERHEAD_MODES.NPC);
    const canonicalMode = isCombat ? OVERHEAD_MODES.COMBAT_UNIT : OVERHEAD_MODES.NPC_QUEST;
    items.push({
      id: String(anchor.id || `anchor_${i}`),
      mode,
      canonicalMode,
      name: String(anchor.name || ''),
      screenX: proj.screenX,
      screenY: proj.screenY,
      ndcZ: proj.ndcZ,
      distanceMeters: proj.distanceMeters,
      opacity: proj.opacity,
      projectedScale: proj.projectedScale,
      viewportSpace: proj.viewportSpace,
      renderPassOrder: proj.renderPassOrder,
      // 两类模式严格互斥：npc_quest 仅输出任务 ?/!，严禁附带血条与行动箭头；combat_unit 仅输出 ▼ 与无数字 HP/EN/HT 三槽条，严禁附带 ?/!
      questMarker: !isCombat ? resolveQuestMarkerMeta(anchor.questState) : null,
      isActiveTurn: isCombat ? Boolean(anchor.isActiveTurn) : false,
      bars: isCombat
        ? computeMiniStatusBars({
            hpRatio: anchor.hpRatio,
            enRatio: anchor.enRatio,
            htRatio: anchor.htRatio,
            isEnemy: Boolean(anchor.isEnemy),
          })
        : null,
    });
  }

  lastSuppressedOverheadInFogCount = suppressedInFog;
  if (typeof projectionOptions.onSuppressedInFogCount === 'function') {
    projectionOptions.onSuppressedInFogCount(suppressedInFog);
  }

  // 由近及远排序，前排单位优先级更高，后排若重叠则向屏幕上方轻轻避让
  items.sort((a, b) => a.distanceMeters - b.distanceMeters);

  for (let i = 0; i < items.length; i += 1) {
    const cur = items[i];
    for (let j = 0; j < i; j += 1) {
      const prev = items[j];
      if (Math.abs(cur.screenX - prev.screenX) < minSepX && Math.abs(cur.screenY - prev.screenY) < minSepY) {
        cur.screenY = Math.max(18, prev.screenY - minSepY);
      }
    }
  }

  return items;
}
