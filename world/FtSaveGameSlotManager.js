// FtSaveGameSlotManager.js — 商业多槽存档、FNV-1a/CRC32 双校验、断电坏档 .bak 影子自动回滚与声明式跨版本迁移引擎（0 DOM/Three · <= 310L · 决策 #179）。
import {
  canonicalizeJson,
  computeFnv1aChecksum,
  createAutoStorageAdapter,
  createLocalStorageAdapter,
  createMemoryStorageAdapter,
} from './save-system/SaveChecksumAndStorage.js';
import { createSchemaMigrator } from '../core/SchemaMigration.js';

export const FT_SAVE_SLOT_ENVELOPE_MAGIC = 'FT_SAVE_SLOT_V2';
export const FT_SAVE_SLOTS_SNAPSHOT_SCHEMA = 'ft.world.save-slots-snapshot/v1';

// 预计算 IEEE 802.3 CRC32 查找表（单次初始化，零运行时 GC）
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let bit = 0; bit < 8; bit += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC32_TABLE[i] = c >>> 0;
}

/** 计算确定性 IEEE 802.3 CRC32 8 位十六进制校验码。 */
export function computeCrc32Checksum(text) {
  const str = String(text ?? '');
  let crc = 0xffffffff;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    crc = CRC32_TABLE[(crc ^ (code & 0xff)) & 0xff] ^ (crc >>> 8);
    if (code > 0xff) crc = CRC32_TABLE[(crc ^ ((code >>> 8) & 0xff)) & 0xff] ^ (crc >>> 8);
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

/** 可插拔 IndexedDB 存档存储适配器（Node 或无 indexedDB 环境优雅回退内存适配器）。 */
export function createIndexedDbSaveAdapter({ dbName = 'ft_engine_saves_v1', storeName = 'slots', indexedDBRef = null } = {}) {
  const idb = indexedDBRef || (typeof globalThis !== 'undefined' ? globalThis.indexedDB : null);
  if (!idb || typeof idb.open !== 'function') return createMemoryStorageAdapter();
  let dbPromise = null;
  const openDb = () => (dbPromise ||= new Promise((resolve, reject) => {
    const req = idb.open(dbName, 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(storeName)) req.result.createObjectStore(storeName); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  }));
  const runTx = (mode, op) => openDb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const req = op(tx.objectStore(storeName));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB transaction failed'));
  }));
  return {
    name: 'indexeddb',
    async getItem(key) { const v = await runTx('readonly', (s) => s.get(String(key))); return v === undefined ? null : String(v); },
    async setItem(key, value) { await runTx('readwrite', (s) => s.put(String(value), String(key))); return { ok: true, quotaExceeded: false }; },
    async removeItem(key) { await runTx('readwrite', (s) => s.delete(String(key))); return true; },
    async listKeys(prefix = '') {
      const all = await runTx('readonly', (s) => s.getAllKeys());
      return (Array.isArray(all) ? all.map(String) : []).filter((k) => !prefix || k.startsWith(prefix)).sort();
    },
  };
}

function buildVerifiedEnvelope({ slotId, schemaVersion, payload, header }) {
  const canonicalPayload = canonicalizeJson(payload);
  return {
    magic: FT_SAVE_SLOT_ENVELOPE_MAGIC,
    slotId: String(slotId),
    schemaVersion: Math.max(1, Math.trunc(Number(schemaVersion) || 1)),
    header: { ...header },
    checksumFnv1a: computeFnv1aChecksum(canonicalPayload),
    checksumCrc32: computeCrc32Checksum(canonicalPayload),
    payload,
  };
}

function verifySlotEnvelope(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) return { ok: false, corrupted: true, reason: 'empty', envelope: null };
  let parsed = null;
  try { parsed = JSON.parse(rawText); } catch (parseErr) { return { ok: false, corrupted: true, reason: 'json_parse_error', detail: String(parseErr?.message || ''), envelope: null }; }
  if (!parsed || typeof parsed !== 'object' || parsed.magic !== FT_SAVE_SLOT_ENVELOPE_MAGIC) {
    return { ok: false, corrupted: true, reason: 'invalid_magic', envelope: null };
  }
  if (!parsed.payload || typeof parsed.payload !== 'object' || Array.isArray(parsed.payload)) {
    return { ok: false, corrupted: true, reason: 'missing_payload', envelope: null };
  }
  const canonical = canonicalizeJson(parsed.payload);
  const expFnv = computeFnv1aChecksum(canonical);
  const expCrc = computeCrc32Checksum(canonical);
  if (parsed.checksumFnv1a !== expFnv || parsed.checksumCrc32 !== expCrc) {
    return { ok: false, corrupted: true, reason: 'checksum_mismatch', expectedCrc32: expCrc, actualCrc32: parsed.checksumCrc32, envelope: null };
  }
  return { ok: true, corrupted: false, reason: null, envelope: parsed };
}

/** 创建商业多槽存档与跨版本迁移管理器（自动槽 + 1..8 手动槽 + 摘要头秒读 + .bak 影子自动回滚）。 */
export function createFtSaveGameSlotManager({
  namespace = 'ft_game_save',
  manualSlotCount = 8,
  includeAutoSlot = true,
  latestSchemaVersion = 1,
  storageMode = 'memory',
  storageAdapter = null,
  nowMs = () => Date.now(),
} = {}) {
  const safeManualCount = Math.max(1, Math.min(16, Math.trunc(Number(manualSlotCount) || 8)));
  const latestVer = Math.max(1, Math.trunc(Number(latestSchemaVersion) || 1));
  const prefix = String(namespace || 'ft_game_save').trim();
  const storage = storageAdapter || (
    storageMode === 'indexeddb' ? createIndexedDbSaveAdapter({ dbName: `${prefix}_idb` })
      : storageMode === 'localstorage' ? createLocalStorageAdapter()
      : storageMode === 'auto' ? createAutoStorageAdapter({ storageMode: 'auto' })
      : createMemoryStorageAdapter()
  );

  const migrator = createSchemaMigrator({ schemaId: prefix, latestVersion: latestVer, versionField: 'schemaVersion' });
  const slotIds = [];
  if (includeAutoSlot) slotIds.push('autosave');
  for (let i = 1; i <= safeManualCount; i += 1) slotIds.push(`slot_${i}`);
  const allowedSlotSet = new Set(slotIds);

  const headerCache = new Map();
  let shadowRollbacksCount = 0, migrationsAppliedCount = 0, totalSaves = 0, totalLoads = 0, disposed = false;

  const primaryKey = (slotId) => `${prefix}:slot:${slotId}`;
  const backupKey = (slotId) => `${prefix}:slot:${slotId}.bak`;
  const headersIndexKey = `${prefix}:headers_index`;

  function assertValidSlot(slotId) {
    const id = String(slotId || '');
    if (!allowedSlotSet.has(id)) throw new RangeError(`未登记存档槽位: "${id}"（合法槽位: ${slotIds.join(', ')}）`);
    return id;
  }

  async function persistHeaderIndex() {
    const obj = {};
    for (const [k, v] of headerCache.entries()) obj[k] = v;
    await storage.setItem(headersIndexKey, JSON.stringify(obj));
  }

  async function hydrateHeaderIndex() {
    const raw = await storage.getItem(headersIndexKey);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        headerCache.clear();
        for (const [k, v] of Object.entries(parsed)) if (allowedSlotSet.has(k) && v) headerCache.set(k, v);
      }
    } catch (err) {
      // 摘要索引若损坏可按主槽按需重建，静默清空缓存避免阻塞读档
      headerCache.clear();
      void err;
    }
  }

  function registerMigration(fromVersion, toVersion, migrateFn) {
    migrator.registerStep(fromVersion, toVersion, migrateFn);
    return api;
  }

  /** 原子写盘：若主槽已有健康存档，先自动落盘至 .bak 影子槽再覆写主槽，杜绝断电坏档。 */
  async function saveSlot(slotId, payload, {
    chapter = 'Chapter 1', playTimeSec = 0, label = '', schemaVersion = latestVer, extraMeta = null,
  } = {}) {
    if (disposed) return { ok: false, reason: 'disposed' };
    const id = assertValidSlot(slotId);
    const existingRaw = await storage.getItem(primaryKey(id));
    let hasBackup = Boolean(await storage.getItem(backupKey(id)));
    if (existingRaw && verifySlotEnvelope(existingRaw).ok) {
      await storage.setItem(backupKey(id), existingRaw);
      hasBackup = true;
    }

    const ver = Math.max(1, Math.trunc(Number(schemaVersion) || latestVer));
    const savedAtMs = Math.trunc(Number(nowMs()) || Date.now());
    const header = {
      slotId: id, isAuto: id === 'autosave', occupied: true, healthy: true, hasBackup,
      schemaVersion: ver, chapter: String(chapter || ''), playTimeSec: Number(Math.max(0, Number(playTimeSec) || 0).toFixed(2)),
      savedAtMs, label: String(label || (id === 'autosave' ? '自动存档' : `手动存档 ${id}`)),
      ...(extraMeta && typeof extraMeta === 'object' ? { extraMeta: { ...extraMeta } } : {}),
    };
    const envelope = buildVerifiedEnvelope({ slotId: id, schemaVersion: ver, payload: { ...(payload || {}), schemaVersion: ver }, header });
    header.checksumCrc32 = envelope.checksumCrc32;
    header.checksumFnv1a = envelope.checksumFnv1a;

    await storage.setItem(primaryKey(id), JSON.stringify(envelope));
    headerCache.set(id, { ...header });
    await persistHeaderIndex();
    totalSaves += 1;
    return { ok: true, slotId: id, schemaVersion: ver, checksumCrc32: envelope.checksumCrc32, checksumFnv1a: envelope.checksumFnv1a, hasBackup };
  }

  /** 读取存档槽位：双校验主槽，若坏档自动切换至健康 .bak 影子槽修复，并顺序执行跨版本迁移链至 latestSchemaVersion。 */
  async function loadSlot(slotId) {
    if (disposed) return { ok: false, reason: 'disposed' };
    const id = assertValidSlot(slotId);
    totalLoads += 1;
    const rawPrimary = await storage.getItem(primaryKey(id));
    const rawBackup = await storage.getItem(backupKey(id));
    if (!rawPrimary && !rawBackup) return { ok: false, empty: true, corrupted: false, recoveredFromBackup: false, reason: 'slot_empty', data: null };

    let check = verifySlotEnvelope(rawPrimary);
    let recoveredFromBackup = false;
    if (!check.ok && rawBackup) {
      const bakCheck = verifySlotEnvelope(rawBackup);
      if (bakCheck.ok) {
        check = bakCheck;
        recoveredFromBackup = true;
        shadowRollbacksCount += 1;
        // 影子恢复成功后自动覆写修复受损主槽，防止二次坏档
        await storage.setItem(primaryKey(id), rawBackup);
      }
    }
    if (!check.ok) {
      const prev = headerCache.get(id);
      if (prev) { prev.healthy = false; await persistHeaderIndex(); }
      return { ok: false, empty: false, corrupted: true, recoveredFromBackup: false, reason: check.reason, data: null };
    }

    const env = check.envelope;
    const originalVersion = Math.max(1, Math.trunc(Number(env.schemaVersion) || 1));
    let finalData = { ...env.payload, schemaVersion: originalVersion };
    let migrated = false, stepsApplied = 0;

    if (originalVersion < latestVer) {
      const migRes = migrator.migrate(finalData, latestVer);
      if (!migRes.ok) {
        return { ok: false, corrupted: false, recoveredFromBackup, reason: migRes.error || 'migration_failed', originalVersion, data: null };
      }
      finalData = migRes.data;
      migrated = migRes.migrated;
      stepsApplied = migRes.stepsApplied;
      if (migrated) migrationsAppliedCount += 1;
    }

    headerCache.set(id, {
      ...env.header, slotId: id, occupied: true, healthy: true, hasBackup: Boolean(rawBackup),
      schemaVersion: finalData.schemaVersion ?? latestVer, checksumCrc32: env.checksumCrc32,
      migratedFrom: migrated ? originalVersion : (env.header?.migratedFrom || null),
      recoveredFromBackup: recoveredFromBackup || Boolean(env.header?.recoveredFromBackup),
    });
    await persistHeaderIndex();
    return {
      ok: true, slotId: id, corrupted: false, recoveredFromBackup, migrated, stepsApplied,
      originalVersion, schemaVersion: finalData.schemaVersion ?? latestVer,
      header: { ...headerCache.get(id) }, data: finalData,
    };
  }

  /** 快速秒读全部槽位摘要头（不解析大存档载荷体），供存档列表 UI 与调试面板即时展示。 */
  async function listSlotHeaders() {
    if (headerCache.size === 0) await hydrateHeaderIndex();
    return slotIds.map((id) => {
      const h = headerCache.get(id);
      if (h) return { ...h, status: h.healthy ? 'healthy' : 'corrupted', hasShadowBackup: Boolean(h.hasBackup) };
      return { slotId: id, isAuto: id === 'autosave', occupied: false, healthy: true, status: 'empty', hasBackup: false, hasShadowBackup: false, schemaVersion: 0, chapter: '', playTimeSec: 0, savedAtMs: 0, label: '', checksumCrc32: '' };
    });
  }

  /** 损坏演练工具（仅用于单测与编辑器调试面板验证 .bak 影子恢复链路）。 */
  async function corruptSlotForDrill(slotId, mode = 'truncate') {
    const id = assertValidSlot(slotId);
    const cur = await storage.getItem(primaryKey(id));
    if (!cur) return false;
    const corrupted = mode === 'tamper' ? cur.replace(/"payload":\{/, '"payload":{"__tampered":1,') : cur.slice(0, Math.max(8, Math.floor(cur.length * 0.45)));
    await storage.setItem(primaryKey(id), corrupted);
    const cached = headerCache.get(id);
    if (cached) { cached.healthy = false; await persistHeaderIndex(); }
    return true;
  }

  async function deleteSlot(slotId, { includeBackup = true } = {}) {
    const id = assertValidSlot(slotId);
    await storage.removeItem(primaryKey(id));
    if (includeBackup) await storage.removeItem(backupKey(id));
    headerCache.delete(id);
    await persistHeaderIndex();
    return true;
  }

  async function getSaveSlotsDebugSnapshot() {
    const slots = await listSlotHeaders();
    let occupiedCount = 0, healthyCount = 0, corruptedCount = 0;
    for (const s of slots) {
      if (!s.occupied) continue;
      occupiedCount += 1;
      if (s.healthy) healthyCount += 1;
      else corruptedCount += 1;
    }
    return {
      schemaVersion: FT_SAVE_SLOTS_SNAPSHOT_SCHEMA,
      namespace: prefix,
      storageBackend: storage.name || 'custom',
      latestSchemaVersion: latestVer,
      slotCount: slots.length,
      occupiedCount, healthyCount, corruptedCount,
      shadowRollbacksCount, migrationsAppliedCount, totalSaves, totalLoads,
      slots, disposed,
    };
  }

  const api = {
    slotIds: Object.freeze(slotIds.slice()),
    registerMigration, saveSlot, loadSlot, listSlotHeaders, deleteSlot, corruptSlotForDrill,
    getSaveSlotsDebugSnapshot,
    dispose() { disposed = true; headerCache.clear(); },
  };
  return api;
}
