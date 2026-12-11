// ToneMapping.js — L2 渲染域三档电影级色调映射与平滑预设过渡（FTEngine v0.1.2.0 Stage R3A）。
// 核心能力：
//   1. 支持 ACESFilm / GTTone（Uchimura 2017 废土暖色调默认推荐，高亮不偏黄发灰）/ Lottes（AMD）三档算子；
//   2. 支持运行期平滑预设过渡（如钢骨村清晨探索 exposure=1.06 <-> 3D 回合锈红黄昏战斗 exposure=1.10）；
//   3. 显式尊重 EnvironmentProbeVolume 的 interiorMinAmbientFloor 室内可读底光护航，严禁把暗部压成死黑。

export const TONE_MAP_OPERATORS = Object.freeze({
  GT_TONE: 'gt_tone',
  ACES_FILM: 'aces_film',
  LOTTES: 'lottes',
});

export const TONE_MAP_PRESETS = Object.freeze({
  STEEL_VILLAGE_DAWN: Object.freeze({
    id: 'steel_village_dawn',
    operator: TONE_MAP_OPERATORS.GT_TONE,
    exposure: 1.06,
    contrast: 1.02,
    warmthTint: [1.03, 1.00, 0.96],
    saturation: 1.04,
    interiorMinAmbientFloor: 0.14,
  }),
  DUSK_COMBAT_RUST: Object.freeze({
    id: 'dusk_combat_rust',
    operator: TONE_MAP_OPERATORS.GT_TONE,
    exposure: 1.10,
    contrast: 1.08,
    warmthTint: [1.09, 0.96, 0.88],
    saturation: 1.08,
    interiorMinAmbientFloor: 0.15,
  }),
  INTERIOR_RUIN_EXPLORE: Object.freeze({
    id: 'interior_ruin_explore',
    operator: TONE_MAP_OPERATORS.GT_TONE,
    exposure: 1.08,
    contrast: 1.00,
    warmthTint: [1.02, 1.00, 0.98],
    saturation: 0.98,
    interiorMinAmbientFloor: 0.16,
  }),
});

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function step(edge, x) {
  return x < edge ? 0.0 : 1.0;
}

/**
 * Uchimura 2017 GTTone（单通道，废土暖色高光平滑滚降不偏灰）。
 */
export function evaluateGtToneChannel(x) {
  const P = 1.0;   // max display brightness
  const a = 1.0;   // contrast
  const m = 0.22;  // linear section start
  const l = 0.4;   // linear section length
  const c = 1.33;  // black tightness
  const b = 0.0;   // pedestal

  const v = Math.max(0, Number(x) || 0);
  const l0 = ((P - m) * l) / a;
  const S0 = m + l0;
  const S1 = m + a * l0;
  const C2 = (a * P) / Math.max(1e-5, P - S1);
  const CP = -C2 / P;

  const w0 = 1.0 - smoothstep(0.0, m, v);
  const w2 = step(m + l0, v);
  const w1 = 1.0 - w0 - w2;

  const T = m * Math.pow(v / m, c) + b;
  const L = m + a * (v - m);
  const S = P - (P - S1) * Math.exp(CP * (v - S0));
  return clamp01(T * w0 + L * w1 + S * w2);
}

/**
 * ACES Filmic（Narkowicz 近似）。
 */
export function evaluateAcesFilmChannel(x) {
  const v = Math.max(0, Number(x) || 0);
  return clamp01((v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14));
}

/**
 * Lottes / AMD Tonemapper（保护高光色度并保留中间调对比）。
 */
export function evaluateLottesChannel(x) {
  const v = Math.max(0, Number(x) || 0);
  const a = 1.6;
  const d = 0.977;
  const hdrMax = 8.0;
  const midIn = 0.18;
  const midOut = 0.267;
  const b = (-Math.pow(midIn, a) + Math.pow(hdrMax, a) * midOut) / ((Math.pow(hdrMax, a * d) - Math.pow(midIn, a * d)) * midOut);
  const c = (Math.pow(hdrMax, a * d) * Math.pow(midIn, a) - Math.pow(hdrMax, a) * Math.pow(midIn, a * d) * midOut) / ((Math.pow(hdrMax, a * d) - Math.pow(midIn, a * d)) * midOut);
  const pa = Math.pow(v, a);
  return clamp01(pa / (Math.pow(v, a * d) * b + c));
}

/**
 * CPU 同源 RGB 色调映射（显式护航 interiorMinAmbientFloor 室内保底可读亮度）。
 */
export function evaluateToneMapRgb(
  rgb,
  {
    operator = TONE_MAP_OPERATORS.GT_TONE,
    exposure = 1.06,
    warmthTint = [1, 1, 1],
    interiorMinAmbientFloor = 0.0,
    isInterior = false,
  } = {}
) {
  const fn =
    operator === TONE_MAP_OPERATORS.ACES_FILM
      ? evaluateAcesFilmChannel
      : operator === TONE_MAP_OPERATORS.LOTTES
        ? evaluateLottesChannel
        : evaluateGtToneChannel;

  const exp = Math.max(0.1, Number(exposure) || 1.0);
  const floorVal = isInterior ? Math.max(0, Number(interiorMinAmbientFloor) || 0) * 0.5 : 0;

  const out = [0, 0, 0];
  for (let i = 0; i < 3; i += 1) {
    const tint = Number.isFinite(Number(warmthTint?.[i])) ? Number(warmthTint[i]) : 1.0;
    const linear = Math.max(floorVal, Math.max(0, Number(rgb[i]) || 0) * exp * tint);
    out[i] = Number(fn(linear).toFixed(5));
  }
  return out;
}

export const GLSL300_TONEMAPPING_SNIPPET = /* glsl */ `
// FTEngine Stage R3A: GTTone (Uchimura) / ACESFilm / Lottes + Interior Ambient Floor Guard
vec3 ftToneAcesFilm(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

float ftToneGtChannel(float x) {
  const float P = 1.0;
  const float a = 1.0;
  const float m = 0.22;
  const float l = 0.4;
  const float c = 1.33;
  float l0 = ((P - m) * l) / a;
  float S0 = m + l0;
  float S1 = m + a * l0;
  float C2 = (a * P) / (P - S1);
  float CP = -C2 / P;
  float w0 = 1.0 - smoothstep(0.0, m, x);
  float w2 = step(m + l0, x);
  float w1 = 1.0 - w0 - w2;
  float T = m * pow(max(x, 0.0) / m, c);
  float L = m + a * (x - m);
  float S = P - (P - S1) * exp(CP * (x - S0));
  return clamp(T * w0 + L * w1 + S * w2, 0.0, 1.0);
}

vec3 ftToneGt(vec3 col) {
  return vec3(ftToneGtChannel(col.r), ftToneGtChannel(col.g), ftToneGtChannel(col.b));
}

vec3 ftToneLottes(vec3 x) {
  vec3 v = max(x, vec3(0.0));
  vec3 a = vec3(1.6);
  vec3 d = vec3(0.977);
  vec3 pa = pow(v, a);
  return clamp(pa / (pow(v, a * d) * 1.155 + 0.184), 0.0, 1.0);
}

vec3 ftApplyToneMapping(vec3 hdr, int opMode, float exposure, vec3 warmthTint, float interiorFloor) {
  vec3 linear = max(vec3(interiorFloor * 0.5), max(hdr, vec3(0.0)) * exposure * warmthTint);
  if (opMode == 1) return ftToneAcesFilm(linear);
  if (opMode == 2) return ftToneLottes(linear);
  return ftToneGt(linear);
}
`;

export const WGSL_TONEMAPPING_SNIPPET = /* wgsl */ `
fn ftToneAcesFilm(x: vec3<f32>) -> vec3<f32> {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
}
`;

/**
 * 创建运行期色调映射与预设平滑过渡控制器。
 */
export function createToneMappingController({ initialPreset = TONE_MAP_PRESETS.STEEL_VILLAGE_DAWN } = {}) {
  const clone = (p) => ({
    id: String(p?.id || 'custom'),
    operator: Object.values(TONE_MAP_OPERATORS).includes(p?.operator) ? p.operator : TONE_MAP_OPERATORS.GT_TONE,
    exposure: Number.isFinite(Number(p?.exposure)) ? Number(p.exposure) : 1.06,
    contrast: Number.isFinite(Number(p?.contrast)) ? Number(p.contrast) : 1.02,
    warmthTint: Array.isArray(p?.warmthTint) ? [...p.warmthTint] : [1, 1, 1],
    saturation: Number.isFinite(Number(p?.saturation)) ? Number(p.saturation) : 1.0,
    interiorMinAmbientFloor: Math.max(0.1, Number(p?.interiorMinAmbientFloor) || 0.14),
  });

  let current = clone(initialPreset);
  let startState = clone(current);
  let targetState = clone(current);
  let transitionDuration = 0;
  let transitionElapsed = 0;
  let transitioning = false;

  function resolvePreset(presetOrId) {
    if (typeof presetOrId === 'string') {
      const found = Object.values(TONE_MAP_PRESETS).find((p) => p.id === presetOrId);
      if (found) return clone(found);
    }
    return clone(presetOrId || current);
  }

  function transitionToPreset(presetOrId, durationSeconds = 0.6) {
    const next = resolvePreset(presetOrId);
    const dur = Math.max(0, Number(durationSeconds) || 0);
    if (dur <= 1e-4) {
      current = next;
      startState = clone(next);
      targetState = clone(next);
      transitioning = false;
      transitionDuration = 0;
      transitionElapsed = 0;
      return getState();
    }
    startState = clone(current);
    targetState = next;
    transitionDuration = dur;
    transitionElapsed = 0;
    transitioning = true;
    return getState();
  }

  function setOperator(op) {
    if (Object.values(TONE_MAP_OPERATORS).includes(op)) {
      current.operator = op;
      targetState.operator = op;
    }
    return current.operator;
  }

  function setInteriorMinAmbientFloor(floorVal) {
    const clamped = Math.max(0.1, Number(floorVal) || 0.14);
    current.interiorMinAmbientFloor = clamped;
    targetState.interiorMinAmbientFloor = clamped;
    return clamped;
  }

  function update(deltaSeconds = 1 / 60) {
    if (!transitioning) return getState();
    const dt = Math.max(0, Number(deltaSeconds) || 0);
    transitionElapsed = Math.min(transitionDuration, transitionElapsed + dt);
    const rawT = transitionDuration > 0 ? transitionElapsed / transitionDuration : 1;
    const t = rawT * rawT * (3 - 2 * rawT);

    current.exposure = Number((startState.exposure + (targetState.exposure - startState.exposure) * t).toFixed(5));
    current.contrast = Number((startState.contrast + (targetState.contrast - startState.contrast) * t).toFixed(5));
    current.saturation = Number((startState.saturation + (targetState.saturation - startState.saturation) * t).toFixed(5));
    current.interiorMinAmbientFloor = Number(
      (startState.interiorMinAmbientFloor + (targetState.interiorMinAmbientFloor - startState.interiorMinAmbientFloor) * t).toFixed(5)
    );
    for (let i = 0; i < 3; i += 1) {
      current.warmthTint[i] = Number(
        (startState.warmthTint[i] + (targetState.warmthTint[i] - startState.warmthTint[i]) * t).toFixed(5)
      );
    }

    if (transitionElapsed >= transitionDuration) {
      current.id = targetState.id;
      current.operator = targetState.operator;
      transitioning = false;
    }
    return getState();
  }

  function getState() {
    return {
      ...current,
      warmthTint: [...current.warmthTint],
      transitioning,
      transitionProgress: transitionDuration > 0 ? Number((transitionElapsed / transitionDuration).toFixed(4)) : 1,
    };
  }

  return {
    transitionToPreset,
    setOperator,
    setInteriorMinAmbientFloor,
    update,
    evaluateRgb: (rgb, extra = {}) =>
      evaluateToneMapRgb(rgb, {
        operator: current.operator,
        exposure: current.exposure,
        warmthTint: current.warmthTint,
        interiorMinAmbientFloor: current.interiorMinAmbientFloor,
        ...extra,
      }),
    getState,
    shaders: {
      glsl300: GLSL300_TONEMAPPING_SNIPPET,
      wgsl: WGSL_TONEMAPPING_SNIPPET,
    },
  };
}
