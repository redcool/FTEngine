// SaveChecksumAndStorage.js — L3 世界域纯无耦合子单元：确定性 FNV-1a 校验和、存档信封校验与可插拔异步存储适配器（FTEngine v0.3.1.0 · 决策 #63 Phase L3B）。
// 严守 SPEC-ENG-KISS-001：
//   1. 100% 零 DOM 硬依赖、零反向导入父模块；
//   2. 对任何 JSON 对象进行键名确定性排序后计算 FNV-1a 32-bit 校验和，确保跨引擎/跨端一致；
//   3. 内置零 DOM MemoryStorageAdapter 与带配额保护的 LocalStorageAdapter，预留 Steam Cloud / IndexedDB / Tauri FS 异步适配契约。

export const SAVE_ENVELOPE_MAGIC = 'FT_SAVE_V1';

/**
 * 确定性规范化 JSON 序列化（递归按字典序排列对象键名，避免键序差异导致校验和抖动）。
 * @param {any} value
 * @returns {string}
 */
export function canonicalizeJson(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  if (typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    const items = new Array(value.length);
    for (let i = 0; i < value.length; i += 1) {
      items[i] = canonicalizeJson(value[i]);
    }
    return `[${items.join(',')}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    const parts = [];
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (value[k] === undefined) continue;
      parts.push(`${JSON.stringify(k)}:${canonicalizeJson(value[k])}`);
    }
    return `{${parts.join(',')}}`;
  }
  return 'null';
}

/**
 * 确定性 32-bit FNV-1a 校验和（返回 8 位小写十六进制字符串，UTF-16 逐码元混合，零外部依赖）。
 * @param {string} text
 * @returns {string}
 */
export function computeFnv1aChecksum(text) {
  const str = String(text ?? '');
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    hash ^= code & 0xff;
    hash = Math.imul(hash, 0x01000193);
    if (code > 0xff) {
      hash ^= (code >>> 8) & 0xff;
      hash = Math.imul(hash, 0x01000193);
    }
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * 计算任意存档载荷对象的确定性 FNV-1a 校验和。
 */
export function computePayloadChecksum(payload) {
  return computeFnv1aChecksum(canonicalizeJson(payload));
}

/**
 * 归一化旧存档版本号（支持 0、整数或版本字符串如 '0.2.1.0' -> 1，以及自定义钩子）。
 */
export function normalizeSaveSchemaVersion(rawVersion, { minStartVersion = 0, versionNormalizer = null } = {}) {
  const floor = Math.max(0, Math.trunc(Number(minStartVersion) || 0));
  if (typeof versionNormalizer === 'function') {
    const mapped = Number(versionNormalizer(rawVersion));
    if (Number.isFinite(mapped)) return Math.max(floor, Math.trunc(mapped));
  }
  if (typeof rawVersion === 'number' && Number.isFinite(rawVersion)) {
    return Math.max(floor, Math.trunc(rawVersion));
  }
  if (typeof rawVersion === 'string') {
    const trimmed = rawVersion.trim();
    if (/^\d+$/.test(trimmed)) return Math.max(floor, Number(trimmed));
    // 如 '0.2.1.0' 或 'v0.2.6.0' -> 提取主/次版本号归约至 >= 1
    if (/^v?\d+\.\d+/i.test(trimmed)) {
      const m = trimmed.match(/^v?(\d+)\.(\d+)/i);
      const major = Number(m[1]) || 0;
      const minor = Number(m[2]) || 0;
      return Math.max(floor, major > 0 ? major : minor > 0 ? 1 : floor);
    }
  }
  return floor;
}

/**
 * 封装带元数据与校验和的存档信封（支持 minStartVersion=0 兼容旧档）。
 */
export function buildSaveEnvelope({
  slotId,
  schemaVersion = 1,
  rawSchemaVersion = null,
  payload = {},
  summary = null,
  playTimeSeconds = 0,
  label = '',
  savedAtMs = Date.now(),
  minStartVersion = 0,
}) {
  const safeVersion = normalizeSaveSchemaVersion(schemaVersion, { minStartVersion });
  const preservedRawVer =
    typeof rawSchemaVersion === 'string' && rawSchemaVersion.trim().length > 0
      ? rawSchemaVersion.trim()
      : typeof schemaVersion === 'string' && schemaVersion.trim().length > 0
        ? schemaVersion.trim()
        : null;
  const safePlayTime = Math.max(0, Number(playTimeSeconds) || 0);
  const safeSavedAt = Number.isFinite(Number(savedAtMs)) ? Math.trunc(Number(savedAtMs)) : Date.now();
  const safePayload = payload && typeof payload === 'object' ? payload : {};
  const checksum = computePayloadChecksum(safePayload);

  return {
    magic: SAVE_ENVELOPE_MAGIC,
    slotId: String(slotId || 'slot_0'),
    schemaVersion: safeVersion,
    ...(preservedRawVer ? { rawSchemaVersion: preservedRawVer } : {}),
    savedAtMs: safeSavedAt,
    playTimeSeconds: Number(safePlayTime.toFixed(2)),
    label: String(label || ''),
    summary: summary && typeof summary === 'object' ? { ...summary } : null,
    checksum,
    payload: safePayload,
  };
}

/**
 * 安全解析并校验存档信封文本（绝不抛未捕获异常；精确区分截断 JSON、魔数错误、载荷缺失与校验和篡改）。
 */
export function verifySaveEnvelope(rawText) {
  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    return { ok: false, corrupted: true, reason: 'empty_or_non_string', envelope: null };
  }

  let parsed = null;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, corrupted: true, reason: 'json_parse_error', envelope: null };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, corrupted: true, reason: 'envelope_not_object', envelope: null };
  }
  if (parsed.magic !== SAVE_ENVELOPE_MAGIC) {
    return { ok: false, corrupted: true, reason: 'invalid_magic', envelope: null };
  }
  if (!parsed.payload || typeof parsed.payload !== 'object' || Array.isArray(parsed.payload)) {
    return { ok: false, corrupted: true, reason: 'missing_payload', envelope: null };
  }
  if (typeof parsed.checksum !== 'string' || parsed.checksum.length !== 8) {
    return { ok: false, corrupted: true, reason: 'missing_checksum', envelope: null };
  }

  const expected = computePayloadChecksum(parsed.payload);
  if (expected !== parsed.checksum) {
    return {
      ok: false,
      corrupted: true,
      reason: 'checksum_mismatch',
      expectedChecksum: expected,
      actualChecksum: parsed.checksum,
      envelope: null,
    };
  }

  return { ok: true, corrupted: false, reason: null, envelope: parsed };
}

/**
 * 提取轻量槽位元数据视图（用于存档列表 UI 展示，不含庞大 payload 本体）。
 */
export function extractSlotMetadata(envelope) {
  if (!envelope || typeof envelope !== 'object') return null;
  return {
    slotId: String(envelope.slotId || ''),
    schemaVersion: Math.max(0, Math.trunc(Number(envelope.schemaVersion) || 0)),
    rawSchemaVersion: typeof envelope.rawSchemaVersion === 'string' ? envelope.rawSchemaVersion : null,
    savedAtMs: Number(envelope.savedAtMs) || 0,
    playTimeSeconds: Number(envelope.playTimeSeconds) || 0,
    label: String(envelope.label || ''),
    summary: envelope.summary ? { ...envelope.summary } : null,
    checksum: String(envelope.checksum || ''),
  };
}

/**
 * 零 DOM 内存异步存储适配器（供 Node 单元测试、无头压测与离线沙盒使用）。
 * @param {Record<string, string>} [initialEntries]
 */
export function createMemoryStorageAdapter(initialEntries = {}) {
  const store = new Map(Object.entries(initialEntries || {}));
  return {
    name: 'memory',
    async getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async setItem(key, value) {
      store.set(String(key), String(value));
      return { ok: true, quotaExceeded: false };
    },
    async removeItem(key) {
      store.delete(String(key));
      return true;
    },
    async listKeys(prefix = '') {
      const p = String(prefix || '');
      const keys = [];
      for (const k of store.keys()) {
        if (!p || k.startsWith(p)) keys.push(k);
      }
      return keys.sort();
    },
    getRawMap: () => store,
  };
}

/**
 * 浏览器 localStorage 异步存储适配器（带配额溢出安全兜底与无头回退内存缓存）。
 */
export function createLocalStorageAdapter({ storageObj = null } = {}) {
  const target =
    storageObj ||
    (typeof globalThis !== 'undefined' && globalThis.localStorage ? globalThis.localStorage : null);
  const memoryFallback = createMemoryStorageAdapter();

  if (!target) {
    return memoryFallback;
  }

  let fallbackCount = 0;
  let lastFallbackOp = null;
  let lastFallbackReason = null;

  function recordStorageFallback(opName, err) {
    fallbackCount += 1;
    lastFallbackOp = opName;
    lastFallbackReason = String(err?.message || err || 'storage_access_error');
  }

  return {
    name: 'localStorage',
    async getItem(key) {
      try {
        const val = target.getItem(String(key));
        return val !== null && val !== undefined ? val : await memoryFallback.getItem(key);
      } catch (err) {
        recordStorageFallback('getItem', err);
        return memoryFallback.getItem(key);
      }
    },
    async setItem(key, value) {
      try {
        target.setItem(String(key), String(value));
        return { ok: true, quotaExceeded: false };
      } catch (err) {
        recordStorageFallback('setItem', err);
        const isQuota =
          err?.name === 'QuotaExceededError' ||
          err?.code === 22 ||
          /quota/i.test(String(err?.message || ''));
        await memoryFallback.setItem(key, value);
        return { ok: false, quotaExceeded: isQuota, fallbackStoredInMemory: true, error: String(err?.message || err) };
      }
    },
    async removeItem(key) {
      try {
        target.removeItem(String(key));
      } catch (err) {
        recordStorageFallback('removeItem', err);
      }
      await memoryFallback.removeItem(key);
      return true;
    },
    async listKeys(prefix = '') {
      const p = String(prefix || '');
      const set = new Set();
      try {
        const len = Number(target.length) || 0;
        for (let i = 0; i < len; i += 1) {
          const k = target.key(i);
          if (k && (!p || k.startsWith(p))) set.add(k);
        }
      } catch (err) {
        recordStorageFallback('listKeys', err);
      }
      const memKeys = await memoryFallback.listKeys(p);
      for (let i = 0; i < memKeys.length; i += 1) set.add(memKeys[i]);
      return Array.from(set).sort();
    },
    getDiagnostics: () => ({
      name: 'localStorage',
      fallbackCount,
      lastFallbackOp,
      lastFallbackReason,
    }),
  };
}

/**
 * 按运行环境自动选择存储适配器：'auto' 优先浏览器 localStorage，Node/无头自动回退 MemoryStorageAdapter。
 */
export function createAutoStorageAdapter({ storageMode = 'auto', storageObj = null } = {}) {
  const mode = String(storageMode || 'auto').toLowerCase();
  if (mode === 'memory') return createMemoryStorageAdapter();
  if (mode === 'localstorage' || mode === 'local_storage') return createLocalStorageAdapter({ storageObj });
  if (storageObj || (typeof globalThis !== 'undefined' && globalThis.localStorage)) {
    return createLocalStorageAdapter({ storageObj });
  }
  return createMemoryStorageAdapter();
}
