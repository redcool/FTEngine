// FtConfigRegistry.js — FTEngine 全 JSON 数据驱动配置中枢（L0 foundation/config-system · <=360L）。
// 零 Three.js / 零 DOM 依赖、浏览器与 Node 双端直读 FTEngine/foundation/config-system/defaults/*.json 唯一真源：
//   - 完整支持「项目独立整套小 JSON + 引擎新增字段缺省兜底 + 越界数值/非法类型自动钳回并告警日志 + 跨多域原子预设补丁 applyPresetPatch」；
//   - 原生面向 FTEditor 可视化调参：getSchemaEntries() 自动产出滑块/下拉框/中文提示元数据，setParam()/resetDomain()/applyPresetPatch() 热修改立即生效！

import qualityDefaults from './defaults/quality.json' with { type: 'json' };
import virtualMeshDefaults from './defaults/virtual-mesh.json' with { type: 'json' };
import lightingGiDefaults from './defaults/lighting-gi.json' with { type: 'json' };
import atmospherePostDefaults from './defaults/atmosphere-post.json' with { type: 'json' };
import reflectionsDefaults from './defaults/reflections.json' with { type: 'json' };
import decalsDefaults from './defaults/decals.json' with { type: 'json' };
import { FT_LOOKDEV_PRESET_SCHEMA, executePresetPatchTransaction } from './FtConfigPresetPatcher.js';

export { FT_LOOKDEV_PRESET_SCHEMA };

/** 引擎配置前后端统一默认相对路径（同时对齐 loadProjectConfigsFromHttp 与 FtConfigEditorPanel.saveBasePath）。 */
export const DEFAULT_ENGINE_CONFIG_BASE_PATH = 'content/data/worlds/engine-config';
export const MAX_CONFIG_AUDIT_LOGS = 500;

export const ENGINE_CONFIG_DOMAINS = Object.freeze([
  'quality',
  'virtual-mesh',
  'lighting-gi',
  'atmosphere-post',
  'reflections',
  'decals',
]);

export const ENGINE_DEFAULT_CONFIG_SCHEMAS = Object.freeze({
  quality: qualityDefaults,
  'virtual-mesh': virtualMeshDefaults,
  'lighting-gi': lightingGiDefaults,
  'atmosphere-post': atmospherePostDefaults,
  reflections: reflectionsDefaults,
  decals: decalsDefaults,
});

const META_KEYS = new Set(['$schemaVersion', 'domain', 'desc']);
const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

/** 判断节点是否为自描述参数叶子（含 value 与 type 字段）。 */
export function isParamDescriptor(node) {
  return Boolean(node && typeof node === 'object' && !Array.isArray(node) && 'value' in node && 'type' in node);
}

function deepFreeze(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  Object.freeze(obj);
  for (const v of Object.values(obj)) deepFreeze(v);
  return obj;
}

function unwrapProjectValue(projNode) {
  if (projNode && typeof projNode === 'object' && !Array.isArray(projNode) && 'value' in projNode) {
    return projNode.value;
  }
  return projNode;
}

/** 校验并钳制单个叶子参数；发生超标钳回或非法类型回退（含 null/''/boolean 误判 0）时返回结构化告警。 */
export function clampAndValidateParam(domain, dotPath, descriptor, rawInput) {
  const defVal = descriptor.value;
  const fullKey = `${domain}.${dotPath}`;
  if (rawInput === undefined) {
    return {
      value: defVal,
      changed: false,
      backfilled: true,
      log: { level: 'info', key: fullKey, message: `[FTConfig INFO] ${fullKey} 缺失（引擎新增字段），已自动使用引擎默认值 ${JSON.stringify(defVal)} 补齐` },
    };
  }

  if (descriptor.type === 'number') {
    const isInvalidType = rawInput === null
      || typeof rawInput === 'boolean'
      || (typeof rawInput === 'string' && rawInput.trim() === '');
    const n = isInvalidType ? Number.NaN : Number(rawInput);
    if (!Number.isFinite(n)) {
      return {
        value: defVal,
        changed: true,
        log: { level: 'warn', key: fullKey, raw: rawInput, clamped: defVal, message: `[FTConfig WARN] ${fullKey}=${JSON.stringify(rawInput)} 非有效数字，已回退安全默认值 ${defVal}` },
      };
    }
    const lo = Number.isFinite(descriptor.min) ? descriptor.min : -Infinity;
    const hi = Number.isFinite(descriptor.max) ? descriptor.max : Infinity;
    if (n < lo || n > hi) {
      const clamped = n < lo ? lo : hi;
      return {
        value: clamped,
        changed: true,
        log: { level: 'warn', key: fullKey, raw: n, clamped, range: [lo, hi], message: `[FTConfig WARN] ${fullKey}=${n} 超出安全范围 [${lo}, ${hi}]，已自动钳回 ${clamped}` },
      };
    }
    return { value: n, changed: false, log: null };
  }

  if (descriptor.type === 'boolean') {
    if (typeof rawInput !== 'boolean') {
      return {
        value: Boolean(defVal),
        changed: true,
        log: { level: 'warn', key: fullKey, raw: rawInput, clamped: Boolean(defVal), message: `[FTConfig WARN] ${fullKey}=${JSON.stringify(rawInput)} 非布尔值，已回退默认值 ${Boolean(defVal)}` },
      };
    }
    return { value: rawInput, changed: false, log: null };
  }

  if (descriptor.type === 'enum' && Array.isArray(descriptor.options)) {
    if (!descriptor.options.includes(rawInput)) {
      return {
        value: defVal,
        changed: true,
        log: { level: 'warn', key: fullKey, raw: rawInput, clamped: defVal, options: descriptor.options, message: `[FTConfig WARN] ${fullKey}=${JSON.stringify(rawInput)} 不在允许选项 [${descriptor.options.join(', ')}] 内，已回退默认值 ${JSON.stringify(defVal)}` },
      };
    }
    return { value: rawInput, changed: false, log: null };
  }

  return { value: rawInput, changed: false, log: null };
}

function resolveSchemaTree(domain, schemaNode, projectNode, prefix, hasProjectDoc, logsOut, entriesOut) {
  const out = {};
  for (const [k, child] of Object.entries(schemaNode)) {
    if (META_KEYS.has(k) || FORBIDDEN_PATH_SEGMENTS.has(k)) continue;
    const dotPath = prefix ? `${prefix}.${k}` : k;
    const pChild = (projectNode && typeof projectNode === 'object' && Object.prototype.hasOwnProperty.call(projectNode, k))
      ? projectNode[k] : undefined;
    if (isParamDescriptor(child)) {
      const rawVal = hasProjectDoc ? unwrapProjectValue(pChild) : child.value;
      const res = hasProjectDoc
        ? clampAndValidateParam(domain, dotPath, child, rawVal)
        : { value: child.value, changed: false, log: null };
      if (res.log) logsOut.push(res.log);
      out[k] = res.value;
      entriesOut.push({
        domain,
        path: dotPath,
        value: res.value,
        defaultValue: child.value,
        type: child.type,
        min: child.min,
        max: child.max,
        step: child.step,
        options: child.options ? [...child.options] : undefined,
        desc: child.desc || '',
      });
    } else if (child && typeof child === 'object' && !Array.isArray(child)) {
      out[k] = resolveSchemaTree(domain, child, pChild, dotPath, hasProjectDoc, logsOut, entriesOut);
    }
  }
  return out;
}

function serializeWithValues(schemaNode, valuesNode) {
  const out = {};
  for (const [k, child] of Object.entries(schemaNode)) {
    if (META_KEYS.has(k)) { out[k] = child; continue; }
    if (isParamDescriptor(child)) {
      out[k] = { ...child, value: valuesNode?.[k] !== undefined ? valuesNode[k] : child.value };
    } else if (child && typeof child === 'object' && !Array.isArray(child)) {
      out[k] = serializeWithValues(child, valuesNode?.[k]);
    }
  }
  return out;
}

function findDescriptorAndTarget(schemaRoot, valuesRoot, dotPath) {
  const segs = String(dotPath || '').split('.').filter(Boolean);
  if (segs.length === 0) return null;
  for (const seg of segs) {
    if (FORBIDDEN_PATH_SEGMENTS.has(seg)) return null;
  }
  let sCur = schemaRoot;
  let vCur = valuesRoot;
  for (let i = 0; i < segs.length - 1; i += 1) {
    const seg = segs[i];
    if (!sCur || !vCur || !Object.prototype.hasOwnProperty.call(sCur, seg) || !Object.prototype.hasOwnProperty.call(vCur, seg)) {
      return null;
    }
    sCur = sCur[seg];
    vCur = vCur[seg];
  }
  const leafKey = segs[segs.length - 1];
  if (!sCur || !vCur || !Object.prototype.hasOwnProperty.call(sCur, leafKey)) return null;
  const desc = sCur[leafKey];
  if (!isParamDescriptor(desc)) return null;
  return { desc, parentValues: vCur, leafKey };
}

/** 创建全引擎 JSON 数据驱动配置注册表（支持项目整套覆盖、越界钳回告警、防原型污染与 FTEditor 实时编辑保存）。 */
export function createFtConfigRegistry({
  schemas = ENGINE_DEFAULT_CONFIG_SCHEMAS,
  projectConfigs = null,
  logger = null,
} = {}) {
  const domainNames = Object.keys(schemas);
  const mutableValues = {};
  const frozenValues = {};
  const schemaEntries = {};
  const auditLogs = [];
  const listeners = new Set();

  function emitLog(entry) {
    auditLogs.push(entry);
    if (auditLogs.length > MAX_CONFIG_AUDIT_LOGS) {
      auditLogs.splice(0, auditLogs.length - MAX_CONFIG_AUDIT_LOGS);
    }
    if (logger) {
      if (entry.level === 'warn') logger.warn?.(entry.message, entry);
      else logger.info?.(entry.message, entry);
    } else if (entry.level === 'warn' && typeof console !== 'undefined') {
      console.warn(entry.message);
    }
  }

  function rebuildDomain(domain, projectDoc = null) {
    const schema = schemas[domain];
    if (!schema) throw new Error(`FtConfigRegistry: unknown config domain "${domain}"`);
    const logs = [];
    const entries = [];
    const resolved = resolveSchemaTree(domain, schema, projectDoc, '', Boolean(projectDoc), logs, entries);
    for (const l of logs) emitLog(l);
    mutableValues[domain] = resolved;
    frozenValues[domain] = deepFreeze(structuredClone(resolved));
    schemaEntries[domain] = Object.freeze(entries.map((e) => Object.freeze(e)));
    return frozenValues[domain];
  }

  for (const d of domainNames) {
    rebuildDomain(d, projectConfigs?.[d] || null);
  }

  function notify(domain, changedPath, extra = null) {
    const snap = domain === '*' ? { ...frozenValues } : frozenValues[domain];
    const payload = extra ? { domain, values: snap, changedPath, ...extra } : { domain, values: snap, changedPath };
    for (const fn of listeners) fn(payload);
  }

  /** 原子批量校验并应用跨多域 Preset 补丁（防原型污染/防半写回滚），仅合并触发 1 次 onChange 通知。 */
  function applyPresetPatch(presetSchema, { strict = true } = {}) {
    return executePresetPatchTransaction(presetSchema, {
      schemas, mutableValues, frozenValues, schemaEntries,
      findDescriptorAndTarget, clampAndValidateParam, deepFreeze, emitLog, notify, strict,
    });
  }

  /** 应用整套项目 JSON 配置（覆盖对应域，缺省新键自动回落引擎默认并日志提示，越界值自动钳回告警）。 */
  function applyProjectConfigs(projectMap = {}) {
    const addedLogs = [];
    const beforeLen = auditLogs.length;
    for (const d of domainNames) {
      if (projectMap && Object.prototype.hasOwnProperty.call(projectMap, d) && projectMap[d]) {
        rebuildDomain(d, projectMap[d]);
        notify(d, '*');
      }
    }
    for (let i = Math.min(beforeLen, auditLogs.length); i < auditLogs.length; i += 1) addedLogs.push(auditLogs[i]);
    return addedLogs;
  }

  /** 原子重置指定配置域至引擎出厂默认（仅执行 1 次克隆、冻结与 onChange 广播，消除逐键重置风暴）。 */
  function resetDomain(domain) {
    const snap = rebuildDomain(domain, null);
    notify(domain, '*');
    return snap;
  }

  /** 运行期/FTEditor 热修改单条配置（立即防原型污染与钳制验证 + 冻结快照 + 广播 onChange 实时生效！）。 */
  function setParam(domain, dotPath, newValue) {
    const schema = schemas[domain];
    const target = findDescriptorAndTarget(schema, mutableValues[domain], dotPath);
    if (!target) throw new Error(`FtConfigRegistry.setParam: unknown or forbidden key "${domain}.${dotPath}"`);
    const res = clampAndValidateParam(domain, dotPath, target.desc, newValue);
    if (res.log) emitLog(res.log);
    target.parentValues[target.leafKey] = res.value;
    frozenValues[domain] = deepFreeze(structuredClone(mutableValues[domain]));
    const updated = schemaEntries[domain].map((e) => (e.path === dotPath ? Object.freeze({ ...e, value: res.value }) : e));
    schemaEntries[domain] = Object.freeze(updated);
    notify(domain, dotPath);
    return { value: res.value, clamped: res.changed, log: res.log };
  }

  function getParam(domain, dotPath) {
    const segs = String(dotPath || '').split('.').filter(Boolean);
    for (const seg of segs) { if (FORBIDDEN_PATH_SEGMENTS.has(seg)) return undefined; }
    let cur = frozenValues[domain];
    for (const s of segs) {
      if (!cur || !Object.prototype.hasOwnProperty.call(cur, s)) return undefined;
      cur = cur[s];
    }
    return cur;
  }

  function exportDomainObject(domain) {
    const schema = schemas[domain];
    if (!schema) throw new Error(`FtConfigRegistry: unknown domain "${domain}"`);
    return serializeWithValues(schema, mutableValues[domain]);
  }

  function exportDomainJson(domain, indent = 2) {
    return `${JSON.stringify(exportDomainObject(domain), null, indent)}\n`;
  }

  function exportAllDomainsJson(indent = 2) {
    const out = {};
    for (const d of domainNames) out[d] = exportDomainJson(d, indent);
    return out;
  }

  /** 浏览器端从项目 HTTP 目录异步拉取全套小 JSON 并应用（默认路径严格对齐 FtConfigEditorPanel.saveBasePath）。 */
  async function loadProjectConfigsFromHttp(baseUrl = DEFAULT_ENGINE_CONFIG_BASE_PATH, { fetchImpl = globalThis.fetch } = {}) {
    if (typeof fetchImpl !== 'function') return [];
    const cleanBase = String(baseUrl || DEFAULT_ENGINE_CONFIG_BASE_PATH).trim().replace(/\/+$/, '');
    const loaded = {};
    await Promise.all(domainNames.map(async (d) => {
      try {
        const resp = await fetchImpl(`${cleanBase}/${d}.json`);
        if (resp?.ok) loaded[d] = await resp.json();
      } catch (err) {
        emitLog({ level: 'info', key: d, message: `[FTConfig INFO] 未拉取到项目配置 ${cleanBase}/${d}.json（${err?.message || 'offline'}），使用引擎默认配置` });
      }
    }));
    return applyProjectConfigs(loaded);
  }

  return {
    domains: Object.freeze([...domainNames]),
    getDomain: (domain) => frozenValues[domain],
    getAllValues: () => ({ ...frozenValues }),
    getParam, setParam, resetDomain, applyPresetPatch,
    getSchemaEntries: (domain) => (domain ? (schemaEntries[domain] || []) : domainNames.flatMap((d) => schemaEntries[d])),
    applyProjectConfigs, loadProjectConfigsFromHttp, exportDomainObject, exportDomainJson, exportAllDomainsJson,
    getAuditLogs: () => [...auditLogs], clearAuditLogs: () => { auditLogs.length = 0; },
    get listenerCount() { return listeners.size; },
    onChange(cb) { if (typeof cb === 'function') listeners.add(cb); return () => listeners.delete(cb); },
  };
}

let defaultSingleton = null;

/** 获取引擎全局默认配置注册表单例（所有 L0 模块默认参数直连 FTEngine/foundation/config-system/defaults/*.json）。 */
export function getDefaultFtConfigRegistry() {
  if (!defaultSingleton) defaultSingleton = createFtConfigRegistry();
  return defaultSingleton;
}
