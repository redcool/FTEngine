// FtAnimationClip.js — 独立运行期通用属性时间轴数据模型、校验与归一化（零 DOM、零编辑器开发态依赖）。
// 支持 *.anim.json 声明式轨道：number / vec3 / color / bool，插值：step / linear / cubicBezier / hermite，以及事件轨道 events[]。

export const FT_ANIMATION_SCHEMA_VERSION = 1;

export const FT_ANIMATION_LOOP_MODES = Object.freeze({
  ONCE: 'once',
  LOOP: 'loop',
  PINGPONG: 'pingpong',
});

export const FT_ANIMATION_VALUE_TYPES = Object.freeze({
  NUMBER: 'number',
  VEC3: 'vec3',
  COLOR: 'color',
  BOOL: 'bool',
});

export const FT_ANIMATION_INTERPOLATIONS = Object.freeze({
  STEP: 'step',
  LINEAR: 'linear',
  CUBIC_BEZIER: 'cubicBezier',
  HERMITE: 'hermite',
});

function sanitizeFinite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 将颜色值（#rrggbb 字符串、0xrrggbb 整数或 [r,g,b] 数组）归一化为 [r,g,b] (0..1)。
 */
export function normalizeColorValue(raw) {
  if (Array.isArray(raw) && raw.length >= 3) {
    return [
      sanitizeFinite(raw[0], 1),
      sanitizeFinite(raw[1], 1),
      sanitizeFinite(raw[2], 1),
    ];
  }
  if (raw && typeof raw === 'object' && ('r' in raw || 'x' in raw)) {
    return [
      sanitizeFinite(raw.r ?? raw.x, 1),
      sanitizeFinite(raw.g ?? raw.y, 1),
      sanitizeFinite(raw.b ?? raw.z, 1),
    ];
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const hex = Math.max(0, Math.floor(raw)) & 0xffffff;
    return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
  }
  if (typeof raw === 'string') {
    const s = raw.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(s)) {
      const hex = parseInt(s, 16);
      return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
    }
  }
  return [1, 1, 1];
}

export function normalizeVec3Value(raw) {
  if (Array.isArray(raw) && raw.length >= 3) {
    return [sanitizeFinite(raw[0], 0), sanitizeFinite(raw[1], 0), sanitizeFinite(raw[2], 0)];
  }
  if (raw && typeof raw === 'object') {
    return [sanitizeFinite(raw.x, 0), sanitizeFinite(raw.y, 0), sanitizeFinite(raw.z, 0)];
  }
  const s = sanitizeFinite(raw, 0);
  return [s, s, s];
}

function normalizeTangent(raw, valueType) {
  if (valueType === FT_ANIMATION_VALUE_TYPES.VEC3 || valueType === FT_ANIMATION_VALUE_TYPES.COLOR) {
    if (Array.isArray(raw) && raw.length >= 3) {
      return [sanitizeFinite(raw[0], 0), sanitizeFinite(raw[1], 0), sanitizeFinite(raw[2], 0)];
    }
    const s = sanitizeFinite(raw, 0);
    return [s, s, s];
  }
  return sanitizeFinite(raw, 0);
}

function normalizeBezier(raw) {
  if (Array.isArray(raw) && raw.length >= 4) {
    return [
      Math.max(0, Math.min(1, sanitizeFinite(raw[0], 0.25))),
      sanitizeFinite(raw[1], 0.1),
      Math.max(0, Math.min(1, sanitizeFinite(raw[2], 0.75))),
      sanitizeFinite(raw[3], 0.9),
    ];
  }
  return [0.42, 0, 0.58, 1];
}

/**
 * 静态校验 *.anim.json 数据结构。
 */
export function validateAnimationClip(rawClip) {
  const errors = [];
  if (!rawClip || typeof rawClip !== 'object') {
    return { valid: false, errors: ['clip 必须为对象'] };
  }
  const duration = Number(rawClip.duration ?? rawClip.durationSec);
  if (!Number.isFinite(duration) || duration <= 0) {
    errors.push('duration 必须为大于 0 的有限数值');
  }
  if (rawClip.loopMode !== undefined && !Object.values(FT_ANIMATION_LOOP_MODES).includes(rawClip.loopMode)) {
    errors.push(`非法 loopMode: ${String(rawClip.loopMode)}`);
  }
  if (!Array.isArray(rawClip.tracks)) {
    errors.push('tracks 必须为数组');
  } else {
    for (let i = 0; i < rawClip.tracks.length; i += 1) {
      const tr = rawClip.tracks[i];
      if (!tr || typeof tr.targetPath !== 'string' || !tr.targetPath.trim()) {
        errors.push(`tracks[${i}] 缺少有效的 targetPath`);
        continue;
      }
      if (tr.valueType !== undefined && !Object.values(FT_ANIMATION_VALUE_TYPES).includes(tr.valueType)) {
        errors.push(`tracks[${i}] 非法 valueType: ${String(tr.valueType)}`);
      }
      if (tr.interpolation !== undefined && !Object.values(FT_ANIMATION_INTERPOLATIONS).includes(tr.interpolation)) {
        errors.push(`tracks[${i}] 非法 interpolation: ${String(tr.interpolation)}`);
      }
      const kfs = tr.keyframes ?? tr.keys;
      if (!Array.isArray(kfs) || kfs.length === 0) {
        errors.push(`tracks[${i}] 必须至少包含 1 个 keyframe`);
      } else {
        for (let k = 0; k < kfs.length; k += 1) {
          const t = Number(kfs[k]?.time ?? kfs[k]?.t);
          if (!Number.isFinite(t) || t < 0) {
            errors.push(`tracks[${i}].keyframes[${k}] 时间必须为 >= 0 的有限数`);
          }
        }
      }
    }
  }
  if (rawClip.events !== undefined && !Array.isArray(rawClip.events)) {
    errors.push('events 必须为数组');
  }
  return { valid: errors.length === 0, errors };
}

/**
 * 归一化 *.anim.json 并预构建紧密连续定型数组，确保播放期 0 GC 确定性采样。
 */
export function normalizeAnimationClip(rawClip) {
  const check = validateAnimationClip(rawClip);
  if (!check.valid) {
    throw new Error(`FTAnimationClip 校验失败: ${check.errors.join('; ')}`);
  }
  const duration = Math.max(1e-4, sanitizeFinite(rawClip.duration ?? rawClip.durationSec, 1));
  const loopMode = Object.values(FT_ANIMATION_LOOP_MODES).includes(rawClip.loopMode)
    ? rawClip.loopMode
    : FT_ANIMATION_LOOP_MODES.LOOP;

  const tracks = rawClip.tracks.map((tr, idx) => {
    const valueType = Object.values(FT_ANIMATION_VALUE_TYPES).includes(tr.valueType)
      ? tr.valueType
      : FT_ANIMATION_VALUE_TYPES.NUMBER;
    const interpolation = Object.values(FT_ANIMATION_INTERPOLATIONS).includes(tr.interpolation)
      ? tr.interpolation
      : valueType === FT_ANIMATION_VALUE_TYPES.BOOL
        ? FT_ANIMATION_INTERPOLATIONS.STEP
        : FT_ANIMATION_INTERPOLATIONS.LINEAR;

    const rawKeys = (tr.keyframes ?? tr.keys ?? []).map((kf) => {
      const time = Math.max(0, sanitizeFinite(kf.time ?? kf.t, 0));
      let value;
      const rawVal = kf.value !== undefined ? kf.value : kf.v;
      if (valueType === FT_ANIMATION_VALUE_TYPES.VEC3) {
        value = normalizeVec3Value(rawVal);
      } else if (valueType === FT_ANIMATION_VALUE_TYPES.COLOR) {
        value = normalizeColorValue(rawVal);
      } else if (valueType === FT_ANIMATION_VALUE_TYPES.BOOL) {
        value = Boolean(rawVal);
      } else {
        value = sanitizeFinite(rawVal, 0);
      }
      return {
        time,
        value,
        inTangent: normalizeTangent(kf.inTangent ?? kf.inTan ?? 0, valueType),
        outTangent: normalizeTangent(kf.outTangent ?? kf.outTan ?? 0, valueType),
        bezier: normalizeBezier(kf.bezier),
      };
    });

    rawKeys.sort((a, b) => a.time - b.time);

    const keyCount = rawKeys.length;
    const isVec = valueType === FT_ANIMATION_VALUE_TYPES.VEC3 || valueType === FT_ANIMATION_VALUE_TYPES.COLOR;
    const stride = isVec ? 3 : 1;
    const times = new Float64Array(keyCount);
    const values = new Float64Array(keyCount * stride);
    const inTangents = new Float64Array(keyCount * stride);
    const outTangents = new Float64Array(keyCount * stride);
    const beziers = new Float64Array(keyCount * 4);

    for (let k = 0; k < keyCount; k += 1) {
      const kf = rawKeys[k];
      times[k] = kf.time;
      if (isVec) {
        values[k * 3 + 0] = kf.value[0];
        values[k * 3 + 1] = kf.value[1];
        values[k * 3 + 2] = kf.value[2];
        inTangents[k * 3 + 0] = kf.inTangent[0];
        inTangents[k * 3 + 1] = kf.inTangent[1];
        inTangents[k * 3 + 2] = kf.inTangent[2];
        outTangents[k * 3 + 0] = kf.outTangent[0];
        outTangents[k * 3 + 1] = kf.outTangent[1];
        outTangents[k * 3 + 2] = kf.outTangent[2];
      } else {
        values[k] = valueType === FT_ANIMATION_VALUE_TYPES.BOOL ? (kf.value ? 1 : 0) : kf.value;
        inTangents[k] = kf.inTangent;
        outTangents[k] = kf.outTangent;
      }
      beziers[k * 4 + 0] = kf.bezier[0];
      beziers[k * 4 + 1] = kf.bezier[1];
      beziers[k * 4 + 2] = kf.bezier[2];
      beziers[k * 4 + 3] = kf.bezier[3];
    }

    return {
      id: String(tr.id || `track_${idx}`),
      targetPath: tr.targetPath.trim(),
      valueType,
      interpolation,
      stride,
      keyCount,
      keyframes: rawKeys,
      times,
      values,
      inTangents,
      outTangents,
      beziers,
    };
  });

  const events = (Array.isArray(rawClip.events) ? rawClip.events : [])
    .map((ev, idx) => ({
      id: String(ev?.id || `ev_${idx}`),
      time: Math.max(0, Math.min(duration, sanitizeFinite(ev?.time ?? ev?.t, 0))),
      name: String(ev?.name || 'event'),
      payload: ev?.payload ?? null,
    }))
    .sort((a, b) => a.time - b.time);

  return {
    version: Math.max(1, Math.floor(sanitizeFinite(rawClip.version, FT_ANIMATION_SCHEMA_VERSION))),
    animId: String(rawClip.animId || rawClip.id || 'clip_unnamed'),
    name: String(rawClip.name || rawClip.animId || 'Untitled Animation'),
    duration,
    loopMode,
    tracks,
    events,
  };
}

/**
 * 序列化为干净可读的 *.anim.json 文本。
 */
export function serializeAnimationClip(clip) {
  const norm = normalizeAnimationClip(clip);
  const plain = {
    version: norm.version,
    animId: norm.animId,
    name: norm.name,
    duration: norm.duration,
    loopMode: norm.loopMode,
    tracks: norm.tracks.map((tr) => ({
      id: tr.id,
      targetPath: tr.targetPath,
      valueType: tr.valueType,
      interpolation: tr.interpolation,
      keyframes: tr.keyframes.map((kf) => ({
        time: kf.time,
        value: kf.value,
        ...(tr.interpolation === FT_ANIMATION_INTERPOLATIONS.HERMITE
          ? { inTangent: kf.inTangent, outTangent: kf.outTangent }
          : {}),
        ...(tr.interpolation === FT_ANIMATION_INTERPOLATIONS.CUBIC_BEZIER ? { bezier: kf.bezier } : {}),
      })),
    })),
    events: norm.events.map((ev) => ({
      time: ev.time,
      name: ev.name,
      ...(ev.payload !== null ? { payload: ev.payload } : {}),
    })),
  };
  return JSON.stringify(plain, null, 2);
}
