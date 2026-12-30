// FtConfigPresetPatcher.js — FtConfigRegistry 跨多域原子预设补丁预检、回滚与单次合并提交内核（L0 零 DOM / 零 Three / Import Pure，<=180L）。
// 严格对齐 DESIGN-TA-FTEDITOR-UX-001 §5.4 `ft.lookdev.preset/v1` (`configPatches`)：
//   - 阶段 1 纯预校验：过滤并拦截 __proto__/constructor/prototype 原型污染键、未知域或未知路径，不产生任何半写副作用；
//   - 阶段 2 交由 FtConfigRegistry 原子提交并合并触发单次 onChange 广播，支撑 LookDev / 主题零闪烁一键热切。

export const FT_LOOKDEV_PRESET_SCHEMA = 'ft.lookdev.preset/v1';
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function hasForbiddenKeyDeep(obj, seen = new Set()) {
  if (!obj || typeof obj !== 'object') return false;
  if (seen.has(obj)) return false;
  seen.add(obj);
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i += 1) if (hasForbiddenKeyDeep(obj[i], seen)) return true;
    return false;
  }
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (FORBIDDEN_KEYS.has(k)) return true;
    if (hasForbiddenKeyDeep(obj[k], seen)) return true;
  }
  return false;
}

function collectLeafPatches(domainPatch, prefix, out, errors, domain) {
  if (!domainPatch || typeof domainPatch !== 'object' || Array.isArray(domainPatch)) {
    errors.push({ domain, path: prefix || '*', code: 'INVALID_DOMAIN_PATCH', message: `配置域 "${domain}" 补丁必须为对象` });
    return;
  }
  for (const k of Object.keys(domainPatch)) {
    if (FORBIDDEN_KEYS.has(k)) {
      errors.push({ domain, path: prefix ? `${prefix}.${k}` : k, code: 'FORBIDDEN_KEY', message: `禁止原型污染键 "${k}"` });
      continue;
    }
    const dotPath = prefix ? `${prefix}.${k}` : k;
    const segs = dotPath.split('.').filter(Boolean);
    if (segs.some((s) => FORBIDDEN_KEYS.has(s))) {
      errors.push({ domain, path: dotPath, code: 'FORBIDDEN_KEY', message: `路径 "${dotPath}" 含原型污染键` });
      continue;
    }
    const val = domainPatch[k];
    if (val && typeof val === 'object' && !Array.isArray(val) && !('value' in val && Object.keys(val).length === 1)) {
      collectLeafPatches(val, dotPath, out, errors, domain);
    } else {
      const leafVal = (val && typeof val === 'object' && !Array.isArray(val) && 'value' in val) ? val.value : val;
      if (hasForbiddenKeyDeep(leafVal)) {
        errors.push({ domain, path: dotPath, code: 'FORBIDDEN_KEY', message: `参数 "${domain}.${dotPath}" 值内含原型污染键` });
      } else {
        out.push({ domain, dotPath, rawValue: leafVal });
      }
    }
  }
}

/**
 * 阶段 1 纯预检：校验并展开跨多域 `configPatches`（零副作用；任一污染键或非法路径按 strict 拦截）。
 */
export function planPresetPatchOperations(presetSchema, {
  schemas,
  mutableValues,
  findDescriptorAndTarget,
  clampAndValidateParam,
  strict = true,
} = {}) {
  const errors = [];
  if (!presetSchema || typeof presetSchema !== 'object' || Array.isArray(presetSchema)) {
    return { ok: false, presetId: '', ops: [], errors: [{ domain: '*', path: '*', code: 'INVALID_PRESET', message: 'presetSchema 必须为纯对象' }] };
  }
  const presetId = String(presetSchema.presetId || presetSchema.id || 'preset_patch');
  for (const topKey of Object.keys(presetSchema)) {
    if (FORBIDDEN_KEYS.has(topKey)) {
      errors.push({ domain: '*', path: topKey, code: 'FORBIDDEN_KEY', message: `presetSchema 顶层禁止原型污染键 "${topKey}"` });
    }
  }
  const patchMap = Object.prototype.hasOwnProperty.call(presetSchema, 'configPatches')
    ? presetSchema.configPatches
    : (!Object.prototype.hasOwnProperty.call(presetSchema, '$schema') && !Object.prototype.hasOwnProperty.call(presetSchema, 'presetId') ? presetSchema : null);

  if (!patchMap || typeof patchMap !== 'object' || Array.isArray(patchMap)) {
    errors.push({ domain: '*', path: 'configPatches', code: 'MISSING_CONFIG_PATCHES', message: 'presetSchema 缺少合法 configPatches 对象' });
    return { ok: false, presetId, ops: [], errors };
  }

  const rawEntries = [];
  for (const domain of Object.keys(patchMap)) {
    if (FORBIDDEN_KEYS.has(domain)) {
      errors.push({ domain, path: '*', code: 'FORBIDDEN_KEY', message: `禁止原型污染配置域 "${domain}"` });
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(schemas, domain)) {
      if (strict) errors.push({ domain, path: '*', code: 'UNKNOWN_DOMAIN', message: `未知配置域 "${domain}"` });
      continue;
    }
    collectLeafPatches(patchMap[domain], '', rawEntries, errors, domain);
  }

  const ops = [];
  for (let i = 0; i < rawEntries.length; i += 1) {
    const { domain, dotPath, rawValue } = rawEntries[i];
    const target = findDescriptorAndTarget(schemas[domain], mutableValues[domain], dotPath);
    if (!target) {
      if (strict) errors.push({ domain, path: dotPath, code: 'UNKNOWN_PARAM', message: `未知或非法配置键 "${domain}.${dotPath}"` });
      continue;
    }
    const res = clampAndValidateParam(domain, dotPath, target.desc, rawValue);
    ops.push({ domain, dotPath, target, res });
  }
  return { ok: errors.length === 0, presetId, ops, errors };
}

/**
 * 阶段 2 原子提交：支持全量回滚防半写损坏，重建受影响域冻结快照并合并触发单次 onChange 广播。
 */
export function executePresetPatchTransaction(presetSchema, {
  schemas,
  mutableValues,
  frozenValues,
  schemaEntries,
  findDescriptorAndTarget,
  clampAndValidateParam,
  deepFreeze,
  emitLog,
  notify,
  strict = true,
} = {}) {
  const plan = planPresetPatchOperations(presetSchema, {
    schemas, mutableValues, findDescriptorAndTarget, clampAndValidateParam, strict,
  });
  if (!plan.ok) {
    return { ok: false, presetId: plan.presetId, appliedCount: 0, clampedCount: 0, touchedDomains: [], errors: plan.errors, logs: [] };
  }
  if (plan.ops.length === 0) {
    return { ok: true, presetId: plan.presetId, appliedCount: 0, clampedCount: 0, touchedDomains: [], errors: [], logs: [] };
  }
  const touchedDomains = [...new Set(plan.ops.map((o) => o.domain))];
  const backups = new Map(touchedDomains.map((d) => [d, structuredClone(mutableValues[d])]));
  const changedPathsByDomain = {};
  const logs = [];
  let clampedCount = 0;
  try {
    for (let i = 0; i < plan.ops.length; i += 1) {
      const { domain, dotPath, target, res } = plan.ops[i];
      target.parentValues[target.leafKey] = res.value;
      if (res.changed) clampedCount += 1;
      if (res.log) { emitLog(res.log); logs.push(res.log); }
      if (!changedPathsByDomain[domain]) changedPathsByDomain[domain] = [];
      changedPathsByDomain[domain].push(dotPath);
    }
    for (let i = 0; i < touchedDomains.length; i += 1) {
      const d = touchedDomains[i];
      frozenValues[d] = deepFreeze(structuredClone(mutableValues[d]));
      const byPath = new Map(plan.ops.filter((o) => o.domain === d).map((o) => [o.dotPath, o.res.value]));
      schemaEntries[d] = Object.freeze(schemaEntries[d].map((e) => (byPath.has(e.path) ? Object.freeze({ ...e, value: byPath.get(e.path) }) : e)));
    }
  } catch (err) {
    for (const [d, prev] of backups.entries()) {
      mutableValues[d] = prev;
      frozenValues[d] = deepFreeze(structuredClone(prev));
    }
    return { ok: false, presetId: plan.presetId, appliedCount: 0, clampedCount: 0, touchedDomains: [], errors: [{ domain: '*', path: '*', code: 'COMMIT_ROLLBACK', message: String(err?.message || err) }], logs: [] };
  }
  const valuesByDomain = Object.freeze(Object.fromEntries(touchedDomains.map((d) => [d, frozenValues[d]])));
  const notifyDomain = touchedDomains.length === 1 ? touchedDomains[0] : '*';
  notify(notifyDomain, '*', {
    presetId: plan.presetId,
    isPresetBatch: true,
    touchedDomains: Object.freeze(touchedDomains),
    valuesByDomain,
    changedPathsByDomain: Object.freeze(changedPathsByDomain),
  });
  return { ok: true, presetId: plan.presetId, appliedCount: plan.ops.length, clampedCount, touchedDomains, errors: [], logs };
}
