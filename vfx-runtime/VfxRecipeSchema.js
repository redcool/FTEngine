// VfxRecipeSchema.js — FTEngine 独立运行期 5 段式声明式 GPU VFX 配方契约与内置废土样例（零 DOM、严格与开发期编辑器物理隔离）。
// 核心设计：拒绝臃肿的节点连线图（Node Graph），锁死 5 个确定性固定阶段堆栈：
//   1. spawn        (rate / bursts / shape: point|sphere|cone|box / loop)
//   2. init         (lifetimeRange / speedRange / sizeRange / colorStart / spinRange)
//   3. forces       (gravity / drag / curlStrength / useGlobalWind / useInteractiveField)
//   4. overLifetime (sizeCurve / colorGradient / alphaCurve)
//   5. render       (mode: billboard|stretched|mesh / blend: additive|alpha / softDepth)

export const VFX_RECIPE_SCHEMA_VERSION = '1.0.0';
export const VFX_STAGE_NAMES = Object.freeze(['spawn', 'init', 'forces', 'overLifetime', 'render']);
export const VFX_SPAWN_SHAPES = Object.freeze(['point', 'sphere', 'cone', 'box']);
export const VFX_RENDER_MODES = Object.freeze(['billboard', 'stretched', 'mesh']);
export const VFX_BLEND_MODES = Object.freeze(['additive', 'alpha']);

function sanitizeNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(v, lo, hi) {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

function sanitizeRange(raw, fallbackMin, fallbackMax, minClamp = -Infinity, maxClamp = Infinity) {
  const a = Array.isArray(raw) ? sanitizeNumber(raw[0], fallbackMin) : fallbackMin;
  const b = Array.isArray(raw) ? sanitizeNumber(raw[1], fallbackMax) : fallbackMax;
  const lo = clamp(Math.min(a, b), minClamp, maxClamp);
  const hi = clamp(Math.max(a, b), minClamp, maxClamp);
  return [lo, hi];
}

function sanitizeVec3(raw, fallback = [0, 0, 0]) {
  if (Array.isArray(raw) && raw.length >= 3) {
    return [
      sanitizeNumber(raw[0], fallback[0]),
      sanitizeNumber(raw[1], fallback[1]),
      sanitizeNumber(raw[2], fallback[2]),
    ];
  }
  if (raw && typeof raw === 'object') {
    return [
      sanitizeNumber(raw.x, fallback[0]),
      sanitizeNumber(raw.y, fallback[1]),
      sanitizeNumber(raw.z, fallback[2]),
    ];
  }
  return [...fallback];
}

function sanitizeHexColor(raw, fallback = '#ffaa33') {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return `#${(Math.trunc(raw) & 0xffffff).toString(16).padStart(6, '0')}`;
  }
  if (typeof raw === 'string' && /^#?[0-9a-fA-F]{6}$/.test(raw.trim())) {
    const clean = raw.trim().replace(/^#/, '').toLowerCase();
    return `#${clean}`;
  }
  return fallback;
}

export function hexColorToInt(hex) {
  const clean = sanitizeHexColor(hex, '#ffffff').slice(1);
  return parseInt(clean, 16) >>> 0;
}

export function hexColorToRgb01(hex) {
  const n = hexColorToInt(hex);
  return [((n >>> 16) & 255) / 255, ((n >>> 8) & 255) / 255, (n & 255) / 255];
}

function sanitizeCurveKeys(rawKeys, fallback) {
  const src = Array.isArray(rawKeys) && rawKeys.length > 0 ? rawKeys : fallback;
  const out = [];
  for (let i = 0; i < src.length; i += 1) {
    const k = src[i];
    if (!k || typeof k !== 'object') continue;
    out.push({
      t: clamp(sanitizeNumber(k.t, i / Math.max(1, src.length - 1)), 0, 1),
      v: sanitizeNumber(k.v, 1),
    });
  }
  if (out.length === 0) return fallback.map((k) => ({ ...k }));
  out.sort((a, b) => a.t - b.t);
  return out;
}

function sanitizeColorGradient(rawStops, fallback) {
  const src = Array.isArray(rawStops) && rawStops.length > 0 ? rawStops : fallback;
  const out = [];
  for (let i = 0; i < src.length; i += 1) {
    const s = src[i];
    if (!s || typeof s !== 'object') continue;
    out.push({
      t: clamp(sanitizeNumber(s.t, i / Math.max(1, src.length - 1)), 0, 1),
      color: sanitizeHexColor(s.color, '#ffffff'),
    });
  }
  if (out.length === 0) return fallback.map((s) => ({ ...s }));
  out.sort((a, b) => a.t - b.t);
  return out;
}

/**
 * 校验并归一化 5 段式 *.vfx.json 声明式特效配方（纯数据、无节点图）。
 */
export function validateVfxRecipe(rawRecipe) {
  const errors = [];
  if (!rawRecipe || typeof rawRecipe !== 'object') {
    return { valid: false, errors: ['VFX 配方必须为非空对象'], recipe: null };
  }
  if (Array.isArray(rawRecipe.nodes) || Array.isArray(rawRecipe.edges)) {
    errors.push('禁止节点图结构（nodes/edges），仅允许 5 段固定声明式配方');
  }

  const recipeId = typeof rawRecipe.recipeId === 'string' && rawRecipe.recipeId.trim()
    ? rawRecipe.recipeId.trim()
    : 'vfx_unnamed';
  const name = typeof rawRecipe.name === 'string' && rawRecipe.name.trim()
    ? rawRecipe.name.trim()
    : recipeId;

  const rawSpawn = rawRecipe.spawn || {};
  const shape = VFX_SPAWN_SHAPES.includes(rawSpawn.shape) ? rawSpawn.shape : 'cone';
  if (rawSpawn.shape && !VFX_SPAWN_SHAPES.includes(rawSpawn.shape)) {
    errors.push(`非法 spawn.shape: ${String(rawSpawn.shape)}`);
  }

  const rawBursts = Array.isArray(rawSpawn.bursts) ? rawSpawn.bursts : [];
  const bursts = rawBursts.map((b) => ({
    timeSec: Math.max(0, sanitizeNumber(b?.timeSec, 0)),
    count: clamp(Math.round(sanitizeNumber(b?.count, 16)), 1, 256),
  })).sort((a, b) => a.timeSec - b.timeSec);

  const rawInit = rawRecipe.init || {};
  const rawForces = rawRecipe.forces || {};
  const rawOver = rawRecipe.overLifetime || {};
  const rawRender = rawRecipe.render || {};

  const renderMode = VFX_RENDER_MODES.includes(rawRender.mode) ? rawRender.mode : 'billboard';
  if (rawRender.mode && !VFX_RENDER_MODES.includes(rawRender.mode)) {
    errors.push(`非法 render.mode: ${String(rawRender.mode)}`);
  }
  const blendMode = VFX_BLEND_MODES.includes(rawRender.blend) ? rawRender.blend : 'additive';
  if (rawRender.blend && !VFX_BLEND_MODES.includes(rawRender.blend)) {
    errors.push(`非法 render.blend: ${String(rawRender.blend)}`);
  }

  const normalized = {
    schemaVersion: VFX_RECIPE_SCHEMA_VERSION,
    recipeId,
    name,
    category: String(rawRecipe.category || 'combat'),
    maxParticles: clamp(Math.round(sanitizeNumber(rawRecipe.maxParticles, 128)), 8, 512),
    durationSec: clamp(sanitizeNumber(rawRecipe.durationSec, 1.5), 0.1, 30),
    spawn: {
      rate: clamp(sanitizeNumber(rawSpawn.rate, 0), 0, 240),
      bursts,
      shape,
      shapeRadius: clamp(sanitizeNumber(rawSpawn.shapeRadius, 0.25), 0, 25),
      coneAngleDeg: clamp(sanitizeNumber(rawSpawn.coneAngleDeg, 28), 1, 180),
      boxExtents: sanitizeVec3(rawSpawn.boxExtents, [0.4, 0.2, 0.4]),
      loop: Boolean(rawSpawn.loop),
    },
    init: {
      lifetimeRange: sanitizeRange(rawInit.lifetimeRange, 0.25, 0.65, 0.05, 15),
      speedRange: sanitizeRange(rawInit.speedRange, 3.0, 9.0, 0, 120),
      sizeRange: sanitizeRange(rawInit.sizeRange, 0.08, 0.22, 0.01, 12),
      colorStart: sanitizeHexColor(rawInit.colorStart, '#ffb84d'),
      spinRange: sanitizeRange(rawInit.spinRange, -3.0, 3.0, -30, 30),
    },
    forces: {
      gravity: sanitizeVec3(rawForces.gravity, [0, -9.8, 0]),
      drag: clamp(sanitizeNumber(rawForces.drag, 0.94), 0.1, 1.0),
      curlStrength: clamp(sanitizeNumber(rawForces.curlStrength, 0.8), 0, 25),
      useGlobalWind: rawForces.useGlobalWind !== false,
      windFactor: clamp(sanitizeNumber(rawForces.windFactor, 0.65), 0, 5),
      useInteractiveField: Boolean(rawForces.useInteractiveField),
      interactiveFieldFactor: clamp(sanitizeNumber(rawForces.interactiveFieldFactor, 1.0), 0, 5),
    },
    overLifetime: {
      sizeCurve: sanitizeCurveKeys(rawOver.sizeCurve, [
        { t: 0, v: 1.0 },
        { t: 0.6, v: 0.85 },
        { t: 1, v: 0.05 },
      ]),
      colorGradient: sanitizeColorGradient(rawOver.colorGradient, [
        { t: 0, color: sanitizeHexColor(rawInit.colorStart, '#ffb84d') },
        { t: 0.55, color: '#ff6a1a' },
        { t: 1, color: '#3b1c0e' },
      ]),
      alphaCurve: sanitizeCurveKeys(rawOver.alphaCurve, [
        { t: 0, v: 1.0 },
        { t: 0.75, v: 0.7 },
        { t: 1, v: 0.0 },
      ]),
    },
    render: {
      mode: renderMode,
      blend: blendMode,
      softDepth: rawRender.softDepth !== false,
      stretchScale: clamp(sanitizeNumber(rawRender.stretchScale, 1.8), 0.2, 12),
    },
  };

  return {
    valid: errors.length === 0,
    errors,
    recipe: normalized,
  };
}

/**
 * 废土标准配方 1：机甲炮口高速火花（圆锥爆发 + stretched additive + 全局风响应）。
 */
export const VFX_RECIPE_MECH_MUZZLE_SPARKS = Object.freeze({
  schemaVersion: VFX_RECIPE_SCHEMA_VERSION,
  recipeId: 'vfx_mech_muzzle_sparks',
  name: '机甲炮口火星爆发',
  category: 'weapon',
  maxParticles: 128,
  durationSec: 1.0,
  spawn: {
    rate: 12,
    bursts: [{ timeSec: 0, count: 28 }],
    shape: 'cone',
    shapeRadius: 0.14,
    coneAngleDeg: 24,
    boxExtents: [0.2, 0.2, 0.2],
    loop: true,
  },
  init: {
    lifetimeRange: [0.22, 0.55],
    speedRange: [6.5, 14.5],
    sizeRange: [0.09, 0.22],
    colorStart: '#ffe082',
    spinRange: [-2.5, 2.5],
  },
  forces: {
    gravity: [0, -11.5, 0],
    drag: 0.93,
    curlStrength: 1.1,
    useGlobalWind: true,
    windFactor: 0.75,
    useInteractiveField: true,
    interactiveFieldFactor: 0.9,
  },
  overLifetime: {
    sizeCurve: [
      { t: 0.0, v: 1.2 },
      { t: 0.45, v: 0.85 },
      { t: 1.0, v: 0.05 },
    ],
    colorGradient: [
      { t: 0.0, color: '#fff3b0' },
      { t: 0.45, color: '#ff8a1f' },
      { t: 1.0, color: '#8a2b0a' },
    ],
    alphaCurve: [
      { t: 0.0, v: 1.0 },
      { t: 0.7, v: 0.78 },
      { t: 1.0, v: 0.0 },
    ],
  },
  render: {
    mode: 'stretched',
    blend: 'additive',
    softDepth: true,
    stretchScale: 2.4,
  },
});

/**
 * 废土标准配方 2：穿甲弹命中铁屑碎块（球形爆发 + mesh alpha + 重力下坠）。
 */
export const VFX_RECIPE_AP_IMPACT_DEBRIS = Object.freeze({
  schemaVersion: VFX_RECIPE_SCHEMA_VERSION,
  recipeId: 'vfx_ap_impact_debris',
  name: '穿甲命中冷铁碎屑',
  category: 'impact',
  maxParticles: 96,
  durationSec: 1.2,
  spawn: {
    rate: 0,
    bursts: [
      { timeSec: 0, count: 22 },
      { timeSec: 0.08, count: 10 },
    ],
    shape: 'sphere',
    shapeRadius: 0.2,
    coneAngleDeg: 60,
    boxExtents: [0.3, 0.3, 0.3],
    loop: false,
  },
  init: {
    lifetimeRange: [0.35, 0.85],
    speedRange: [4.0, 10.5],
    sizeRange: [0.1, 0.24],
    colorStart: '#9fb4c8',
    spinRange: [-8.0, 8.0],
  },
  forces: {
    gravity: [0, -16.5, 0],
    drag: 0.96,
    curlStrength: 0.35,
    useGlobalWind: true,
    windFactor: 0.35,
    useInteractiveField: false,
    interactiveFieldFactor: 0.4,
  },
  overLifetime: {
    sizeCurve: [
      { t: 0.0, v: 1.0 },
      { t: 0.75, v: 0.9 },
      { t: 1.0, v: 0.2 },
    ],
    colorGradient: [
      { t: 0.0, color: '#d7e6f5' },
      { t: 0.4, color: '#7890a8' },
      { t: 1.0, color: '#3b4652' },
    ],
    alphaCurve: [
      { t: 0.0, v: 1.0 },
      { t: 0.8, v: 0.85 },
      { t: 1.0, v: 0.0 },
    ],
  },
  render: {
    mode: 'mesh',
    blend: 'alpha',
    softDepth: false,
    stretchScale: 1.0,
  },
});

/**
 * 废土标准配方 3：强酸蒸汽排放口（盒形持续排放 + billboard alpha + 强风与滚动场扰动）。
 */
export const VFX_RECIPE_ACID_STEAM_VENT = Object.freeze({
  schemaVersion: VFX_RECIPE_SCHEMA_VERSION,
  recipeId: 'vfx_acid_steam_vent',
  name: '废土酸雾蒸汽喷口',
  category: 'environment',
  maxParticles: 96,
  durationSec: 2.0,
  spawn: {
    rate: 24,
    bursts: [{ timeSec: 0, count: 12 }],
    shape: 'box',
    shapeRadius: 0.35,
    coneAngleDeg: 35,
    boxExtents: [0.65, 0.12, 0.65],
    loop: true,
  },
  init: {
    lifetimeRange: [0.9, 1.8],
    speedRange: [1.1, 2.6],
    sizeRange: [0.28, 0.62],
    colorStart: '#92e685',
    spinRange: [-1.4, 1.4],
  },
  forces: {
    gravity: [0, 1.45, 0],
    drag: 0.95,
    curlStrength: 1.8,
    useGlobalWind: true,
    windFactor: 1.35,
    useInteractiveField: true,
    interactiveFieldFactor: 1.4,
  },
  overLifetime: {
    sizeCurve: [
      { t: 0.0, v: 0.55 },
      { t: 0.5, v: 1.25 },
      { t: 1.0, v: 1.85 },
    ],
    colorGradient: [
      { t: 0.0, color: '#b7f5a3' },
      { t: 0.55, color: '#67b870' },
      { t: 1.0, color: '#395443' },
    ],
    alphaCurve: [
      { t: 0.0, v: 0.0 },
      { t: 0.18, v: 0.72 },
      { t: 0.8, v: 0.45 },
      { t: 1.0, v: 0.0 },
    ],
  },
  render: {
    mode: 'billboard',
    blend: 'alpha',
    softDepth: true,
    stretchScale: 1.0,
  },
});

export const BUILTIN_WASTELAND_VFX_RECIPES = Object.freeze({
  vfx_mech_muzzle_sparks: VFX_RECIPE_MECH_MUZZLE_SPARKS,
  vfx_ap_impact_debris: VFX_RECIPE_AP_IMPACT_DEBRIS,
  vfx_acid_steam_vent: VFX_RECIPE_ACID_STEAM_VENT,
});
