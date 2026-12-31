// FtRenderStageAndQueue.js — SFC 14 标准渲染阶段锚点 + 数值型 RenderQueue (1000~5000) + 默认 WBOIT 无排序透明纯核（L0 <=220L）。
// 零 DOM / 零 Three.js 依赖：兼容 Unity URP 渲染阶段注入、SRP Batcher 实体分桶排序与默认 WBOIT（保留 sorted_alpha 兼容水面/玻璃）。

export const FT_RENDER_STAGES = Object.freeze({
  PREPARE: 100, SHADOWS: 200,
  BEFORE_OPAQUES: 300, OPAQUES: 400, ALPHA_TEST: 450, AFTER_OPAQUES: 500,
  SKYBOX: 600,
  BEFORE_TRANSPARENTS: 700, TRANSPARENTS: 800, AFTER_TRANSPARENTS: 900,
  BEFORE_POST: 1000, POST: 1100, AFTER_POST: 1200,
  FINAL_PRESENT: 1300,
});

export const FT_RENDER_STAGE_NAMES = Object.freeze({
  100: 'Prepare', 200: 'Shadows', 300: 'BeforeOpaques', 400: 'Opaques', 450: 'AlphaTest',
  500: 'AfterOpaques', 600: 'Skybox', 700: 'BeforeTransparents', 800: 'Transparents',
  900: 'AfterTransparents', 1000: 'BeforePost', 1100: 'Post', 1200: 'AfterPost', 1300: 'FinalPresent',
});

export const FT_RENDER_STAGE_ORDER = Object.freeze(Object.values(FT_RENDER_STAGES).sort((a, b) => a - b));

export const FT_RENDER_QUEUE = Object.freeze({
  BACKGROUND: 1000, OPAQUE: 2000, ALPHA_TEST: 2450, SKYBOX: 2500,
  TRANSPARENT: 3000, BOX_RENDER: 4000, OVERLAY_MAX: 5000,
});

export const FT_RENDER_QUEUE_RANGES = Object.freeze({
  BACKGROUND: Object.freeze([1000, 1999]),
  OPAQUE: Object.freeze([2000, 2449]),
  ALPHA_TEST: Object.freeze([2450, 2499]),
  SKYBOX: Object.freeze([2500, 2500]),
  TRANSPARENT: Object.freeze([3000, 3999]),
  BOX_RENDER: Object.freeze([4000, 5000]),
  ALL: Object.freeze([1000, 5000]),
});

export const FT_TRANSPARENT_MODES = Object.freeze({ WBOIT: 'wboit', SORTED_ALPHA: 'sorted_alpha' });

const STAGE_ALIAS_MAP = new Map();
for (const [key, val] of Object.entries(FT_RENDER_STAGES)) {
  STAGE_ALIAS_MAP.set(key.toLowerCase(), val);
  STAGE_ALIAS_MAP.set(key.replace(/_/g, '').toLowerCase(), val);
}
for (const [val, name] of Object.entries(FT_RENDER_STAGE_NAMES)) STAGE_ALIAS_MAP.set(name.toLowerCase(), Number(val));

const QUEUE_ALIAS_MAP = Object.freeze({
  background: FT_RENDER_QUEUE_RANGES.BACKGROUND,
  opaque: FT_RENDER_QUEUE_RANGES.OPAQUE, geometry: FT_RENDER_QUEUE_RANGES.OPAQUE,
  alpha_test: FT_RENDER_QUEUE_RANGES.ALPHA_TEST, alphatest: FT_RENDER_QUEUE_RANGES.ALPHA_TEST, cutout: FT_RENDER_QUEUE_RANGES.ALPHA_TEST,
  skybox: FT_RENDER_QUEUE_RANGES.SKYBOX, sky: FT_RENDER_QUEUE_RANGES.SKYBOX,
  transparent: FT_RENDER_QUEUE_RANGES.TRANSPARENT, wboit: FT_RENDER_QUEUE_RANGES.TRANSPARENT,
  box: FT_RENDER_QUEUE_RANGES.BOX_RENDER, box_render: FT_RENDER_QUEUE_RANGES.BOX_RENDER,
  boxrender: FT_RENDER_QUEUE_RANGES.BOX_RENDER, overlay: FT_RENDER_QUEUE_RANGES.BOX_RENDER,
  all: FT_RENDER_QUEUE_RANGES.ALL,
});

function clampQueue(v, fb = FT_RENDER_QUEUE.OPAQUE) {
  if (typeof v === 'string') {
    const preset = QUEUE_ALIAS_MAP[v.trim().toLowerCase()];
    if (preset) return preset[0];
  }
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? Math.max(1000, Math.min(5000, n)) : fb;
}

/** 归一化渲染阶段为标准数值（支持枚举值、UPPER_SNAKE 与 PascalCase 名称）。 */
export function normalizeRenderStage(stage, fallback = FT_RENDER_STAGES.OPAQUES) {
  if (typeof stage === 'number' && Number.isFinite(stage)) return Math.max(0, Math.min(9999, Math.trunc(stage)));
  if (typeof stage === 'string') {
    const trimmed = stage.trim();
    if (!trimmed) return fallback;
    const asNum = Number(trimmed);
    if (Number.isFinite(asNum)) return Math.max(0, Math.min(9999, Math.trunc(asNum)));
    const found = STAGE_ALIAS_MAP.get(trimmed.toLowerCase()) ?? STAGE_ALIAS_MAP.get(trimmed.replace(/[\s_-]+/g, '').toLowerCase());
    if (found !== undefined) return found;
  }
  return fallback;
}

/** 根据渲染阶段数值获取标准可读阶段名称。 */
export function getRenderStageName(stage) {
  const val = normalizeRenderStage(stage);
  return FT_RENDER_STAGE_NAMES[val] || `Stage_${val}`;
}

/** 归一化 RenderQueue 区间为 [min, max]（钳制在 [1000, 5000]）。 */
export function normalizeQueueRange(queueOrRange) {
  if (Array.isArray(queueOrRange) && queueOrRange.length >= 2) {
    const a = clampQueue(queueOrRange[0], FT_RENDER_QUEUE.OPAQUE);
    const b = clampQueue(queueOrRange[1], a);
    return a <= b ? [a, b] : [b, a];
  }
  if (queueOrRange && typeof queueOrRange === 'object' && ('min' in queueOrRange || 'max' in queueOrRange)) {
    const a = clampQueue(queueOrRange.min, FT_RENDER_QUEUE.OPAQUE);
    const b = clampQueue(queueOrRange.max, a);
    return a <= b ? [a, b] : [b, a];
  }
  if (typeof queueOrRange === 'number' && Number.isFinite(queueOrRange)) { const q = clampQueue(queueOrRange); return [q, q]; }
  if (typeof queueOrRange === 'string') {
    const preset = QUEUE_ALIAS_MAP[queueOrRange.trim().toLowerCase()];
    if (preset) return [preset[0], preset[1]];
  }
  return [FT_RENDER_QUEUE_RANGES.OPAQUE[0], FT_RENDER_QUEUE_RANGES.OPAQUE[1]];
}

/** 判断物体/材质数值 RenderQueue 是否落入指定区间。 */
export function matchesRenderQueue(itemQueue, queueRange) {
  const q = clampQueue(itemQueue, FT_RENDER_QUEUE.OPAQUE);
  const [minQ, maxQ] = normalizeQueueRange(queueRange);
  return q >= minQ && q <= maxQ;
}

/** 判断队列区间是否命中透明区间 [3000, 3999]。 */
export function isTransparentQueueRange(queueRange) {
  const [minQ, maxQ] = normalizeQueueRange(queueRange);
  return maxQ >= FT_RENDER_QUEUE_RANGES.TRANSPARENT[0] && minQ <= FT_RENDER_QUEUE_RANGES.TRANSPARENT[1];
}

/** 解析透明通道模式：透明区间默认 'wboit' 无排序透明，显式传入 'sorted_alpha' 时保留深度排序兼容水面/玻璃。 */
export function resolveTransparentMode(explicitMode, queueRange) {
  const raw = String(explicitMode || '').trim().toLowerCase();
  if (raw === FT_TRANSPARENT_MODES.SORTED_ALPHA) return FT_TRANSPARENT_MODES.SORTED_ALPHA;
  if (raw === FT_TRANSPARENT_MODES.WBOIT) return FT_TRANSPARENT_MODES.WBOIT;
  return isTransparentQueueRange(queueRange) ? FT_TRANSPARENT_MODES.WBOIT : null;
}

/** 按旧 JSON 配方特征智能推断默认渲染阶段（保障 100% 向后兼容）。 */
export function inferFeatureRenderStage(raw = {}) {
  if (raw.stage !== undefined && raw.stage !== null && raw.stage !== '') return normalizeRenderStage(raw.stage);
  const id = String(raw.id || '').toLowerCase();
  const type = String(raw.type || '').toLowerCase();
  const p = raw.params || {};
  if (type === 'create_render_target') return FT_RENDER_STAGES.PREPARE;
  if (/shadow|csm/.test(id)) return FT_RENDER_STAGES.SHADOWS;
  if (/final|gamma|present/.test(id)) return FT_RENDER_STAGES.FINAL_PRESENT;
  if (/bloom|dof|tonemap|fxaa|tsr|post/.test(id)) return FT_RENDER_STAGES.POST;
  if (/dynamic_gi|ssr|gtao|ssao/.test(id)) return FT_RENDER_STAGES.BEFORE_POST;
  if (/sky|atmo/.test(id)) return FT_RENDER_STAGES.SKYBOX;
  if (/box_decal|box_render|box_fog/.test(id)) return FT_RENDER_STAGES.AFTER_TRANSPARENTS;
  if (/wboit|transparent|soft_particle|particle/.test(id)) return FT_RENDER_STAGES.TRANSPARENTS;
  if (/copy_.*transparent|before_transparent/.test(id)) return FT_RENDER_STAGES.BEFORE_TRANSPARENTS;
  if (p.queueRange !== undefined || p.queue !== undefined) {
    const [minQ] = normalizeQueueRange(p.queueRange ?? p.queue);
    if (minQ >= 4000) return FT_RENDER_STAGES.AFTER_TRANSPARENTS;
    if (minQ >= 3000) return FT_RENDER_STAGES.TRANSPARENTS;
    if (minQ === 2500) return FT_RENDER_STAGES.SKYBOX;
    if (minQ >= 2450) return FT_RENDER_STAGES.ALPHA_TEST;
  }
  return FT_RENDER_STAGES.OPAQUES;
}

function computeDistSq(item, eye) {
  if (Number.isFinite(Number(item?.cameraDistSq))) return Number(item.cameraDistSq);
  if (Number.isFinite(Number(item?.cameraDist))) { const d = Number(item.cameraDist); return d * d; }
  const pos = item?.position || item?.boundsCenter;
  if (!pos || !eye) return 0;
  const dx = (Number(pos[0] ?? pos.x) || 0) - (Number(eye[0] ?? eye.x) || 0);
  const dy = (Number(pos[1] ?? pos.y) || 0) - (Number(eye[1] ?? eye.y) || 0);
  const dz = (Number(pos[2] ?? pos.z) || 0) - (Number(eye[2] ?? eye.z) || 0);
  return dx * dx + dy * dy + dz * dz;
}

/**
 * 按 RenderQueue 过滤并排序绘制项：
 * - 实体/AlphaTest/Box 区间按 (queue 桶 → shaderVariant/psoKey → materialId) 兼容 SRP Batcher；
 * - 透明区间 [3000,3999] 默认 'wboit' 跳过 O(N log N) 相机距离排序；显式 'sorted_alpha' 才按 (renderQueue 升序 → 距离由远到近) 排序。
 */
export function sortDrawItemsForQueue(items = [], {
  queueRange = null, transparentMode = null, sortMode = null, cameraEye = null,
} = {}) {
  const list = Array.isArray(items) ? items : [];
  const normRange = queueRange !== null && queueRange !== undefined ? normalizeQueueRange(queueRange) : null;
  const filtered = normRange
    ? list.filter((it) => it && matchesRenderQueue(it.renderQueue ?? it.queue ?? FT_RENDER_QUEUE.OPAQUE, normRange))
    : list.filter(Boolean);
  const effMode = resolveTransparentMode(transparentMode, normRange || FT_RENDER_QUEUE_RANGES.OPAQUE);
  const isTransparent = effMode !== null || (normRange !== null && isTransparentQueueRange(normRange));
  let sortedByDistance = false;

  if (isTransparent) {
    if (effMode === FT_TRANSPARENT_MODES.SORTED_ALPHA) {
      sortedByDistance = true;
      filtered.sort((a, b) => {
        const qa = clampQueue(a.renderQueue ?? a.queue ?? FT_RENDER_QUEUE.TRANSPARENT);
        const qb = clampQueue(b.renderQueue ?? b.queue ?? FT_RENDER_QUEUE.TRANSPARENT);
        return qa !== qb ? qa - qb : (computeDistSq(b, cameraEye) - computeDistSq(a, cameraEye));
      });
    }
  } else if (sortMode !== 'none') {
    filtered.sort((a, b) => {
      const qa = clampQueue(a.renderQueue ?? a.queue ?? FT_RENDER_QUEUE.OPAQUE);
      const qb = clampQueue(b.renderQueue ?? b.queue ?? FT_RENDER_QUEUE.OPAQUE);
      if (qa !== qb) return qa - qb;
      const va = String(a.shaderVariant ?? a.psoKey ?? '');
      const vb = String(b.shaderVariant ?? b.psoKey ?? '');
      if (va !== vb) return va < vb ? -1 : 1;
      const ma = String(a.materialId ?? '');
      const mb = String(b.materialId ?? '');
      if (ma !== mb) return ma < mb ? -1 : 1;
      return (sortMode === 'front_to_back' && cameraEye) ? (computeDistSq(a, cameraEye) - computeDistSq(b, cameraEye)) : 0;
    });
  }

  Object.defineProperty(filtered, 'sortMeta', {
    value: Object.freeze({ queueRange: normRange, transparentMode: effMode, sortedByDistance, filteredCount: filtered.length }),
    enumerable: false,
  });
  return filtered;
}
