// FtComponentSchema.js — UE UProperty 风格组件自描述反射 Schema 定义、严格类型校验与防原型污染内核（L0 零 DOM / 零 Three / Import Pure，<=300L）。

export const FT_FIELD_TYPES = Object.freeze({
  NUMBER: 'number',
  BOOLEAN: 'boolean',
  STRING: 'string',
  ENUM: 'enum',
  VEC2: 'vec2',
  VEC3: 'vec3',
  COLOR: 'color',
  ASSET_REF: 'assetRef',
  OBJECT_REF: 'objectRef',
  TAGS: 'tags',
});

const VALID_FIELD_TYPE_SET = new Set(Object.values(FT_FIELD_TYPES));
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** 判断键名是否属于原型污染高危键。 */
export function isForbiddenPropertyKey(key) {
  return typeof key !== 'string' || key.length === 0 || FORBIDDEN_KEYS.has(key);
}

/** 严格解析有限数值：拒绝 null / undefined / '' / 空白串 / boolean 经 Number() 误判为 0/1。 */
export function parseStrictFiniteNumber(raw) {
  if (raw === null || raw === undefined || typeof raw === 'boolean') return { ok: false, value: Number.NaN };
  if (typeof raw === 'string' && raw.trim() === '') return { ok: false, value: Number.NaN };
  const n = Number(raw);
  return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, value: Number.NaN };
}

/** 归一化分层 GameplayTags 数组（去重、去空、去首尾空白）。 */
export function normalizeGameplayTags(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    const s = typeof raw[i] === 'string' ? raw[i].trim() : '';
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

/** UE 分层 GameplayTag 前缀匹配：'Unit.Enemy' 命中 'Unit.Enemy' 与 'Unit.Enemy.Boss'，不误中 'Unit.EnemySpitter'。 */
export function matchGameplayTag(tagsIterable, queryTag) {
  const q = typeof queryTag === 'string' ? queryTag.trim() : '';
  if (!q || !tagsIterable) return false;
  const prefix = `${q}.`;
  for (const tag of tagsIterable) {
    if (tag === q || (typeof tag === 'string' && tag.startsWith(prefix))) return true;
  }
  return false;
}

/** 安全深拷贝纯 JSON 字段值，过滤原型污染键。 */
export function cloneFieldValue(value) {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => cloneFieldValue(v));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (!isForbiddenPropertyKey(k)) out[k] = cloneFieldValue(v);
  }
  return out;
}

/** 深比较两个纯 JSON 字段值是否等价。 */
export function areFieldValuesEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!areFieldValuesEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i += 1) {
    const k = ka[i];
    if (!Object.prototype.hasOwnProperty.call(b, k) || !areFieldValuesEqual(a[k], b[k])) return false;
  }
  return true;
}

function defaultForFieldType(type, options) {
  if (type === FT_FIELD_TYPES.NUMBER) return 0;
  if (type === FT_FIELD_TYPES.BOOLEAN) return false;
  if (type === FT_FIELD_TYPES.ENUM) return Array.isArray(options) && options.length > 0 ? String(options[0]) : '';
  if (type === FT_FIELD_TYPES.VEC2) return [0, 0];
  if (type === FT_FIELD_TYPES.VEC3) return [0, 0, 0];
  if (type === FT_FIELD_TYPES.COLOR) return '#ffffff';
  if (type === FT_FIELD_TYPES.TAGS) return [];
  if (type === FT_FIELD_TYPES.ASSET_REF || type === FT_FIELD_TYPES.OBJECT_REF) return null;
  return '';
}

function sanitizePureUiMeta(rawUi) {
  if (!rawUi || typeof rawUi !== 'object' || Array.isArray(rawUi)) return null;
  const clean = (val) => {
    if (val === null || typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return val;
    if (Array.isArray(val)) return Object.freeze(val.filter((v) => v !== undefined && typeof v !== 'function' && typeof v !== 'symbol').map(clean));
    if (typeof val === 'object') {
      const obj = {};
      for (const k of Object.keys(val)) {
        if (isForbiddenPropertyKey(k)) continue;
        const v = val[k];
        if (v !== undefined && typeof v !== 'function' && typeof v !== 'symbol') obj[k] = clean(v);
      }
      return Object.freeze(obj);
    }
    return undefined;
  };
  return clean(rawUi);
}

/** 归一化并冻结单个 UProperty 字段描述（无损透传可选纯数据 ui 呈现字典并剥离原型污染键）。 */
export function normalizeFieldSpec(fieldName, rawSpec = {}) {
  if (isForbiddenPropertyKey(fieldName)) throw new Error(`FtComponentSchema: 非法字段名 "${String(fieldName)}"`);
  const type = String(rawSpec?.type || FT_FIELD_TYPES.STRING);
  if (!VALID_FIELD_TYPE_SET.has(type)) throw new Error(`FtComponentSchema("${fieldName}"): 不支持的字段类型 "${type}"`);
  const options = type === FT_FIELD_TYPES.ENUM && Array.isArray(rawSpec.options) ? Object.freeze(rawSpec.options.map((v) => String(v))) : null;
  const minParsed = parseStrictFiniteNumber(rawSpec.min);
  const maxParsed = parseStrictFiniteNumber(rawSpec.max);
  const stepParsed = parseStrictFiniteNumber(rawSpec.step);
  const spec = {
    name: fieldName, type, label: String(rawSpec.label || fieldName), desc: String(rawSpec.desc || rawSpec.description || ''),
    category: String(rawSpec.category || 'General'), readonly: Boolean(rawSpec.readonly),
    nullable: rawSpec.nullable !== undefined ? Boolean(rawSpec.nullable) : (type === FT_FIELD_TYPES.ASSET_REF || type === FT_FIELD_TYPES.OBJECT_REF),
    min: minParsed.ok ? minParsed.value : null, max: maxParsed.ok ? maxParsed.value : null,
    step: stepParsed.ok && stepParsed.value > 0 ? stepParsed.value : null, options,
    default: rawSpec.default !== undefined ? cloneFieldValue(rawSpec.default) : defaultForFieldType(type, options),
    ui: sanitizePureUiMeta(rawSpec.ui),
  };
  return Object.freeze(spec);
}

/** 声明并冻结完整的组件/脚本 UProperty Schema。 */
export function defineComponentSchema(raw = {}) {
  const type = String(raw?.type || raw?.componentType || '').trim();
  if (!type || isForbiddenPropertyKey(type)) {
    throw new Error('defineComponentSchema: 必须提供合法非空 type');
  }
  const fieldsObj = {};
  const rawFields = raw.fields && typeof raw.fields === 'object' ? raw.fields : {};
  for (const [key, spec] of Object.entries(rawFields)) {
    if (isForbiddenPropertyKey(key)) throw new Error(`defineComponentSchema("${type}"): 禁止原型污染字段 "${key}"`);
    fieldsObj[key] = normalizeFieldSpec(key, spec);
  }
  const reqs = Array.isArray(raw.requireComponents)
    ? Object.freeze(raw.requireComponents.map((s) => String(s).trim()).filter(Boolean))
    : Object.freeze([]);
  const execOrder = parseStrictFiniteNumber(raw.executionOrder);
  const storage = raw.storage === 'soa' ? 'soa' : 'object';
  return Object.freeze({
    type,
    label: String(raw.label || type),
    category: String(raw.category || 'General'),
    description: String(raw.description || raw.desc || ''),
    storage,
    runInEditMode: Boolean(raw.runInEditMode),
    executionOrder: execOrder.ok ? execOrder.value : 0,
    requireComponents: reqs,
    fields: Object.freeze(fieldsObj),
  });
}

function validateVec(raw, dim, spec) {
  if (!Array.isArray(raw) || raw.length < dim) {
    return { ok: false, code: 'INVALID_VECTOR', message: `字段 "${spec.name}" 需要长度为 ${dim} 的有限数值数组` };
  }
  const out = new Array(dim);
  let clamped = false;
  for (let i = 0; i < dim; i += 1) {
    const p = parseStrictFiniteNumber(raw[i]);
    if (!p.ok) return { ok: false, code: 'INVALID_VECTOR_ELEMENT', message: `字段 "${spec.name}[${i}]" 必须为有限数值` };
    let v = p.value;
    if (spec.min !== null && v < spec.min) { v = spec.min; clamped = true; }
    if (spec.max !== null && v > spec.max) { v = spec.max; clamped = true; }
    out[i] = v;
  }
  return { ok: true, value: out, clamped };
}

function validateColor(raw, spec) {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return { ok: true, value: trimmed.toLowerCase(), clamped: false };
    return { ok: false, code: 'INVALID_COLOR', message: `字段 "${spec.name}" 须为 #rrggbb 或 [r,g,b] 颜色值` };
  }
  if (Array.isArray(raw) && raw.length >= 3) {
    const out = [0, 0, 0];
    let clamped = false;
    for (let i = 0; i < 3; i += 1) {
      const p = parseStrictFiniteNumber(raw[i]);
      if (!p.ok) return { ok: false, code: 'INVALID_COLOR', message: `字段 "${spec.name}" RGB 分量必须为有限数值` };
      const c = Math.max(0, Math.min(1, p.value));
      if (c !== p.value) clamped = true;
      out[i] = c;
    }
    return { ok: true, value: out, clamped };
  }
  return { ok: false, code: 'INVALID_COLOR', message: `字段 "${spec.name}" 颜色格式无效` };
}

/** 按单个 UProperty 字段规格校验并安全钳制输入值。 */
export function validateFieldValue(spec, rawValue) {
  if (!spec) return { ok: false, code: 'UNKNOWN_FIELD', message: '未知字段规格' };
  const t = spec.type;
  if (t === FT_FIELD_TYPES.NUMBER) {
    const p = parseStrictFiniteNumber(rawValue);
    if (!p.ok) return { ok: false, code: 'INVALID_NUMBER', message: `字段 "${spec.name}" 需要有效有限数字` };
    let v = p.value;
    let clamped = false;
    if (spec.min !== null && v < spec.min) { v = spec.min; clamped = true; }
    if (spec.max !== null && v > spec.max) { v = spec.max; clamped = true; }
    return { ok: true, value: v, clamped };
  }
  if (t === FT_FIELD_TYPES.BOOLEAN) {
    if (typeof rawValue !== 'boolean') return { ok: false, code: 'INVALID_BOOLEAN', message: `字段 "${spec.name}" 需要布尔值` };
    return { ok: true, value: rawValue, clamped: false };
  }
  if (t === FT_FIELD_TYPES.STRING) {
    if (typeof rawValue !== 'string') return { ok: false, code: 'INVALID_STRING', message: `字段 "${spec.name}" 需要字符串` };
    return { ok: true, value: rawValue, clamped: false };
  }
  if (t === FT_FIELD_TYPES.ENUM) {
    const s = typeof rawValue === 'string' ? rawValue : String(rawValue ?? '');
    if (spec.options && !spec.options.includes(s)) {
      return { ok: false, code: 'INVALID_ENUM', message: `字段 "${spec.name}" 不允许枚举值 "${s}"`, allowedValues: [...spec.options] };
    }
    return { ok: true, value: s, clamped: false };
  }
  if (t === FT_FIELD_TYPES.VEC2) return validateVec(rawValue, 2, spec);
  if (t === FT_FIELD_TYPES.VEC3) return validateVec(rawValue, 3, spec);
  if (t === FT_FIELD_TYPES.COLOR) return validateColor(rawValue, spec);
  if (t === FT_FIELD_TYPES.TAGS) {
    if (!Array.isArray(rawValue)) return { ok: false, code: 'INVALID_TAGS', message: `字段 "${spec.name}" 需要字符串标签数组` };
    return { ok: true, value: normalizeGameplayTags(rawValue), clamped: false };
  }
  if (t === FT_FIELD_TYPES.ASSET_REF || t === FT_FIELD_TYPES.OBJECT_REF) {
    if (rawValue === null || rawValue === undefined || rawValue === '') {
      if (spec.nullable) return { ok: true, value: null, clamped: false };
      return { ok: false, code: 'NULL_REF_NOT_ALLOWED', message: `字段 "${spec.name}" 不允许空引用` };
    }
    if (typeof rawValue !== 'string') return { ok: false, code: 'INVALID_REF', message: `字段 "${spec.name}" 引用必须为字符串 UUID/路径` };
    return { ok: true, value: rawValue.trim(), clamped: false };
  }
  return { ok: false, code: 'UNSUPPORTED_TYPE', message: `不支持的字段类型 "${t}"` };
}

/** 校验整组组件属性字典（支持全量构造校验或局部补丁校验，严格阻断原型污染键）。 */
export function validateComponentProps(schema, rawProps = {}, { partial = false, ignoreReadonly = false } = {}) {
  const errors = [];
  const clampedFields = [];
  const props = {};
  const input = rawProps && typeof rawProps === 'object' ? rawProps : {};

  for (const key of Object.keys(input)) {
    if (isForbiddenPropertyKey(key)) {
      errors.push({ field: key, code: 'FORBIDDEN_KEY', message: `禁止使用原型污染键 "${key}"` });
      continue;
    }
    const spec = schema.fields[key];
    if (!spec) {
      errors.push({ field: key, code: 'UNKNOWN_FIELD', message: `组件 "${schema.type}" 不存在字段 "${key}"`, allowedValues: Object.keys(schema.fields) });
      continue;
    }
    if (spec.readonly && !ignoreReadonly) {
      errors.push({ field: key, code: 'READONLY_FIELD', message: `字段 "${key}" 为只读属性` });
      continue;
    }
    const res = validateFieldValue(spec, input[key]);
    if (!res.ok) errors.push({ field: key, code: res.code, message: res.message, allowedValues: res.allowedValues });
    else {
      props[key] = res.value;
      if (res.clamped) clampedFields.push(key);
    }
  }

  if (!partial) {
    for (const [key, spec] of Object.entries(schema.fields)) {
      if (!Object.prototype.hasOwnProperty.call(props, key)) {
        props[key] = cloneFieldValue(spec.default);
      }
    }
  }
  return { ok: errors.length === 0, props, errors, clampedFields };
}
