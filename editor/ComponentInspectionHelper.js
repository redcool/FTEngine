// ComponentInspectionHelper.js — GameObject.components 纯数据遍历提取与实时写回子单元（FTEngine v0.6.2.0 · 决策 #86 Wave 1A · <= 165L）。
// 严格零 DOM，位于 FTEngine/editor/ 内，正式发包 0 B 物理剥离；
// 自动遍历 obj.userData.gameObject?.components（及直接传入的 GameObject），以统一结构供 Inspector 渲染 Unity 风格折叠卡并实时双向编辑。

const SKIP_KEYS = new Set([
  'gameObject', 'transform', 'world', 'scene', 'physicsWorld', 'renderer',
  'material', 'geometry', 'skeleton', 'children', 'parent', 'owner',
]);

function resolveComponentArray(obj) {
  if (!obj || typeof obj !== 'object') return [];
  const go = obj.userData?.gameObject || (Array.isArray(obj.components) || obj.components instanceof Map ? obj : null);
  const raw = go?.components;
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter((c) => c && typeof c === 'object');
  if (raw instanceof Map || raw instanceof Set) return Array.from(raw.values()).filter((c) => c && typeof c === 'object');
  if (typeof raw === 'object') return Object.values(raw).filter((c) => c && typeof c === 'object');
  return [];
}

function isVec3Like(v) {
  if (!v || typeof v !== 'object') return false;
  if (Array.isArray(v) || ArrayBuffer.isView(v)) {
    return v.length === 3 && Number.isFinite(Number(v[0])) && Number.isFinite(Number(v[1])) && Number.isFinite(Number(v[2]));
  }
  return (
    'x' in v && 'y' in v && 'z' in v &&
    Number.isFinite(Number(v.x)) && Number.isFinite(Number(v.y)) && Number.isFinite(Number(v.z)) &&
    !('isObject3D' in v) && !('isMesh' in v)
  );
}

function extractComponentFields(comp) {
  const fields = [];
  const keys = Object.keys(comp);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (!key || key.startsWith('_') || key === 'enabled' || key === 'componentType' || key === 'id' || SKIP_KEYS.has(key)) continue;
    const val = comp[key];
    if (val === null || val === undefined || typeof val === 'function') continue;

    if (typeof val === 'boolean') {
      fields.push({ key, label: key, kind: 'boolean', value: val, editable: true });
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      fields.push({ key, label: key, kind: 'number', value: val, editable: true });
    } else if (typeof val === 'string' && val.length <= 120) {
      const isHex = /^#[0-9a-fA-F]{6}$/.test(val);
      fields.push({ key, label: key, kind: isHex ? 'color' : 'string', value: val, editable: true });
    } else if (isVec3Like(val)) {
      const arr = Array.isArray(val) || ArrayBuffer.isView(val)
        ? [Number(val[0]), Number(val[1]), Number(val[2])]
        : [Number(val.x), Number(val.y), Number(val.z)];
      fields.push({ key, label: key, kind: 'vec3', value: arr, editable: true });
    }
    if (fields.length >= 20) break;
  }
  return fields;
}

/**
 * 提取 3D 对象挂载的全部 GameObject.components 检视快照。
 */
export function extractGameObjectComponents(obj) {
  const list = resolveComponentArray(obj);
  const result = [];
  for (let i = 0; i < list.length; i += 1) {
    const comp = list[i];
    const typeName = String(comp.componentType || comp.constructor?.name || `Component_${i}`);
    result.push({
      index: i,
      name: String(comp.name || typeName),
      componentType: typeName,
      enabled: comp.enabled !== false,
      fields: extractComponentFields(comp),
    });
  }
  return result;
}

/**
 * 实时写回单个 GameObject 组件属性（支持 enabled / number / boolean / string / color / vec3.x|y|z）。
 */
export function applyGameObjectComponentEdit(obj, compIndex, fieldPath, value) {
  const list = resolveComponentArray(obj);
  const idx = Math.trunc(Number(compIndex));
  if (!Number.isFinite(idx) || idx < 0 || idx >= list.length) return false;
  const comp = list[idx];
  const key = String(fieldPath || '');
  if (!key) return false;

  if (key === 'enabled') {
    const next = Boolean(value);
    if (typeof comp.setEnabled === 'function') comp.setEnabled(next);
    else comp.enabled = next;
    return true;
  }

  const dotPos = key.indexOf('.');
  if (dotPos > 0) {
    const baseKey = key.slice(0, dotPos);
    const axis = key.slice(dotPos + 1);
    const target = comp[baseKey];
    const num = Number(value);
    if (!target || !Number.isFinite(num)) return false;
    if (Array.isArray(target) || ArrayBuffer.isView(target)) {
      const aIdx = axis === 'x' ? 0 : axis === 'y' ? 1 : axis === 'z' ? 2 : -1;
      if (aIdx < 0 || aIdx >= target.length) return false;
      target[aIdx] = num;
      return true;
    }
    if (axis === 'x' || axis === 'y' || axis === 'z') {
      target[axis] = num;
      return true;
    }
    return false;
  }

  if (!(key in comp)) return false;
  const cur = comp[key];
  if (typeof cur === 'boolean') {
    comp[key] = Boolean(value);
    return true;
  }
  if (typeof cur === 'number') {
    const num = Number(value);
    if (!Number.isFinite(num)) return false;
    comp[key] = num;
    return true;
  }
  if (typeof cur === 'string') {
    comp[key] = String(value ?? '');
    return true;
  }
  return false;
}
