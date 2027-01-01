// SaveSystem.js — L3 世界域多槽安全存档系统（FTEngine v0.3.5.0 · 决策 #64 R3-DEF-01 归位子目录 · SPEC-ENG-KISS-001 <= 450L）。
// 核心能力：
//   1. 支持 slot_0..N + autosave 多槽异步读写、列表摘要、删除与 JSON 导出/导入；
//   2. 复用 L1 core/SchemaMigration.js 实现旧版存档确定性链式迁移；
//   3. 遇截断 JSON / FNV-1a 校验和不匹配 / 畸变载荷时自动隔离损坏槽（quarantine backup）并安全回退最近可用快照或默认档，绝不抛未捕获异常阻塞进游戏；
//   4. 严守 L3 → L1 单向 DAG 0 违规与 SPEC-ENG-KISS-001 <= 450L。

import { createSchemaMigrator } from '../../core/SchemaMigration.js';
import {
  buildSaveEnvelope,
  createAutoStorageAdapter,
  extractSlotMetadata,
  normalizeSaveSchemaVersion,
  verifySaveEnvelope,
} from './SaveChecksumAndStorage.js';

export const DEFAULT_AUTOSAVE_SLOT = 'autosave';

function normalizeSlotId(slotId) {
  const raw = String(slotId ?? '').trim();
  if (!raw) throw new Error('SaveSystem 需要非空 slotId');
  if (!/^[a-zA-Z0-9_-]{1,48}$/.test(raw)) {
    throw new Error(`非法存档槽位名: ${raw}`);
  }
  return raw;
}

/**
 * 创建 FTEngine L3 多槽安全存档管理器。
 * @param {object} [options]
 */
export function createSaveSystem(options = {}) {
  const namespace = String(options.namespace || 'ft_game').trim() || 'ft_game';
  const maxManualSlots = Math.max(1, Math.trunc(Number(options.maxManualSlots) || 4));
  const minStartVersion = Math.max(0, Math.trunc(Number(options.minStartVersion ?? 0) || 0));
  const versionNormalizer = typeof options.versionNormalizer === 'function' ? options.versionNormalizer : null;
  const enableBackupSnapshot = options.enableBackupSnapshot !== false;
  const maxQuarantineEntries = Math.max(0, Math.trunc(Number(options.maxQuarantineEntries ?? 2) || 0));
  const versionField = String(options.versionField || 'schemaVersion');
  const migrator =
    options.migrator ||
    createSchemaMigrator({
      schemaId: `${namespace}_save`,
      latestVersion: Math.max(1, Math.trunc(Number(options.latestVersion) || 1)),
      versionField,
    });
  if (!options.migrator && options.migrations) {
    const migList = Array.isArray(options.migrations)
      ? options.migrations
      : Object.entries(options.migrations).map(([v, migrate]) => ({ fromVersion: Number(v), toVersion: Number(v) + 1, migrate }));
    for (const m of migList) if (m && typeof m.migrate === 'function') migrator.registerStep(m.fromVersion, m.toVersion ?? m.fromVersion + 1, m.migrate);
  }
  const latestVersion = Math.max(1, Math.trunc(Number(options.latestVersion ?? migrator.latestVersion) || 1));
  const storageAdapter =
    options.storageAdapter ||
    options.storage ||
    createAutoStorageAdapter({ storageMode: options.storageMode || 'auto', storageObj: options.storageObj || null });
  const defaultPayloadFactory =
    typeof options.defaultPayloadFactory === 'function'
      ? options.defaultPayloadFactory
      : () => ({ [versionField]: latestVersion });
  const eventBus = options.eventBus || null;
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now();

  let saveCount = 0;
  let loadCount = 0;
  let quarantineCount = 0;
  let quarantineWriteFailureCount = 0;
  let lastQuarantineWriteError = null;
  let migrationCount = 0;
  let backupRecoveryCount = 0;
  let disposed = false;

  const slotPrefix = `${namespace}:slot:`;
  const backupPrefix = `${namespace}:last_good:`;
  const quarantinePrefix = `${namespace}:corrupt_backup:`;

  const makeSlotKey = (slotId) => `${slotPrefix}${slotId}`;
  const makeBackupKey = (slotId) => `${backupPrefix}${slotId}`;
  const makeQuarantineKey = (slotId, ts) => `${quarantinePrefix}${slotId}:${ts}`;

  function buildDefaultPayload() {
    const fb = defaultPayloadFactory();
    if (fb && typeof fb === 'object' && fb[versionField] === undefined) {
      fb[versionField] = latestVersion;
    }
    return fb;
  }

  function validateManualSlotRange(slotId) {
    const id = normalizeSlotId(slotId);
    const m = id.match(/^slot_(\d+)$/);
    if (m) {
      const idx = Number(m[1]);
      if (idx >= maxManualSlots) {
        throw new Error(`存档槽位越界: ${id} 超出 maxManualSlots=${maxManualSlots}`);
      }
    }
    return id;
  }

  async function pruneQuarantineKeys(keepCount = maxQuarantineEntries) {
    const qKeys = await storageAdapter.listKeys(quarantinePrefix);
    if (qKeys.length <= keepCount) return 0;
    const removeCount = qKeys.length - keepCount;
    for (let i = 0; i < removeCount; i += 1) {
      await storageAdapter.removeItem(qKeys[i]);
    }
    return removeCount;
  }

  function applySchemaMigration(envelope) {
    const payload = { ...envelope.payload };
    const startVer = normalizeSaveSchemaVersion(payload[versionField] ?? envelope.schemaVersion ?? minStartVersion, {
      minStartVersion,
      versionNormalizer,
    });
    payload[versionField] = startVer;

    if (startVer === latestVersion) {
      return { ok: true, migrated: false, fromVersion: startVer, toVersion: latestVersion, data: payload };
    }
    const res = migrator.migrate(payload, latestVersion);
    if (res.ok && res.data) {
      if (res.migrated) migrationCount += 1;
      return {
        ok: true,
        migrated: Boolean(res.migrated),
        fromVersion: res.fromVersion,
        toVersion: res.toVersion,
        data: res.data,
      };
    }
    return {
      ok: false,
      migrated: false,
      fromVersion: startVer,
      toVersion: latestVersion,
      error: res.error || 'migration_failed',
      data: null,
    };
  }

  async function quarantineRawSlot(slotId, rawText, reason) {
    const ts = Math.trunc(nowFn()), qKey = makeQuarantineKey(slotId, ts);
    quarantineCount += 1;
    let quarantineWriteError = null;
    try {
      await storageAdapter.setItem(qKey, JSON.stringify({ slotId, quarantinedAtMs: ts, reason, raw: String(rawText ?? '') }));
      await pruneQuarantineKeys(maxQuarantineEntries);
    } catch (err) {
      quarantineWriteFailureCount += 1;
      quarantineWriteError = String(err?.message || err || 'quarantine_write_failed');
      lastQuarantineWriteError = quarantineWriteError;
    }
    eventBus?.emit?.('save:slot_quarantined', { slotId, quarantineKey: qKey, reason, quarantineWriteError });
    return qKey;
  }

  /**
   * 写入指定存档槽（校验 maxManualSlots；支持 enableBackupSnapshot 与 QuotaExceededError 自动清理隔离备份重试）。
   */
  async function saveSlot(slotId, payload, meta = {}) {
    if (disposed) throw new Error('SaveSystem 已销毁');
    const id = validateManualSlotRange(slotId);
    const key = makeSlotKey(id);

    // R2-DEF-07：写入前轮转语义——将覆盖前的上一份完好存档转存至 last_good 备援槽（首次写入前无旧档，第 2 次起建立 last_good_backup）
    if (enableBackupSnapshot) {
      const prevRaw = await storageAdapter.getItem(key);
      if (typeof prevRaw === 'string' && prevRaw.length > 0) {
        const prevCheck = verifySaveEnvelope(prevRaw);
        if (prevCheck.ok) {
          await storageAdapter.setItem(makeBackupKey(id), prevRaw);
        }
      }
    }

    const safePayload = payload && typeof payload === 'object' ? { ...payload } : {};
    if (safePayload[versionField] === undefined) {
      safePayload[versionField] = latestVersion;
    }
    const rawVerTag =
      typeof meta.rawSchemaVersion === 'string' && meta.rawSchemaVersion.trim().length > 0
        ? meta.rawSchemaVersion.trim()
        : typeof safePayload[versionField] === 'string'
          ? safePayload[versionField].trim()
          : null;

    const envelope = buildSaveEnvelope({
      slotId: id,
      schemaVersion: normalizeSaveSchemaVersion(safePayload[versionField], { minStartVersion, versionNormalizer }),
      rawSchemaVersion: rawVerTag,
      payload: safePayload,
      summary: meta.summary ?? null,
      playTimeSeconds: meta.playTimeSeconds ?? 0,
      label: meta.label ?? (id === DEFAULT_AUTOSAVE_SLOT ? 'Autosave' : id),
      savedAtMs: meta.savedAtMs ?? nowFn(),
      minStartVersion,
    });
    const serialized = JSON.stringify(envelope);
    let writeRes;
    try {
      writeRes = await storageAdapter.setItem(key, serialized);
    } catch (err) {
      if (err?.name === 'QuotaExceededError' || err?.code === 22) {
        writeRes = { ok: false, quotaExceeded: true };
      } else {
        throw err;
      }
    }
    let quotaPrunedCount = 0;
    if (writeRes?.quotaExceeded) {
      quotaPrunedCount = await pruneQuarantineKeys(0);
      writeRes = await storageAdapter.setItem(key, serialized);
    }
    saveCount += 1;

    if (eventBus && typeof eventBus.emit === 'function') {
      eventBus.emit('save:slot_saved', {
        slotId: id,
        checksum: envelope.checksum,
        savedAtMs: envelope.savedAtMs,
        bytes: serialized.length,
      });
    }

    return {
      ok: writeRes?.ok !== false,
      quotaExceeded: Boolean(writeRes?.quotaExceeded),
      quotaPrunedCount,
      slotId: id,
      checksum: envelope.checksum,
      savedAtMs: envelope.savedAtMs,
      bytes: serialized.length,
      meta: extractSlotMetadata(envelope),
    };
  }

  /**
   * 安全读取指定存档槽：
   *   - 完好档：自动按 SchemaMigration 升级至 latestVersion；
   *   - 损坏/截断/校验和不匹配：自动隔离至 corrupt_backup + 优先恢复 last_good 备援档 + 兜底默认新档，0 未捕获异常。
   */
  async function loadSlot(slotId, { allowBackupRecovery = true } = {}) {
    if (disposed) throw new Error('SaveSystem 已销毁');
    const id = normalizeSlotId(slotId);
    loadCount += 1;

    const raw = await storageAdapter.getItem(makeSlotKey(id));
    if (raw === null || raw === undefined || raw === '') {
      return {
        ok: true,
        found: false,
        recovered: false,
        corrupted: false,
        migrated: false,
        recoverySource: null,
        quarantineKey: null,
        meta: null,
        data: buildDefaultPayload(),
      };
    }

    const check = verifySaveEnvelope(raw);
    if (check.ok && check.envelope) {
      const mig = applySchemaMigration(check.envelope);
      if (mig.ok) {
        return {
          ok: true,
          found: true,
          recovered: false,
          corrupted: false,
          migrated: mig.migrated,
          fromVersion: mig.fromVersion,
          toVersion: mig.toVersion,
          recoverySource: null,
          quarantineKey: null,
          meta: extractSlotMetadata(check.envelope),
          data: mig.data,
        };
      }
      const qKey = await quarantineRawSlot(id, raw, mig.error);
      return {
        ok: true,
        found: false,
        recovered: true,
        corrupted: true,
        migrated: false,
        reason: mig.error,
        recoverySource: 'default_fallback',
        quarantineKey: qKey,
        meta: null,
        data: buildDefaultPayload(),
      };
    }

    // 主槽损坏：自动隔离并尝试从 last_good 备援槽无损自愈
    const qKey = await quarantineRawSlot(id, raw, check.reason);
    if (allowBackupRecovery) {
      const backupRaw = await storageAdapter.getItem(makeBackupKey(id));
      if (typeof backupRaw === 'string' && backupRaw.length > 0) {
        const backupCheck = verifySaveEnvelope(backupRaw);
        if (backupCheck.ok && backupCheck.envelope) {
          const mig = applySchemaMigration(backupCheck.envelope);
          if (mig.ok) {
            backupRecoveryCount += 1;
            return {
              ok: true,
              found: true,
              recovered: true,
              corrupted: true,
              migrated: mig.migrated,
              reason: check.reason,
              recoverySource: 'last_good_backup',
              quarantineKey: qKey,
              meta: extractSlotMetadata(backupCheck.envelope),
              data: mig.data,
            };
          }
        }
      }
    }

    return {
      ok: true,
      found: false,
      recovered: true,
      corrupted: true,
      migrated: false,
      reason: check.reason,
      recoverySource: 'default_fallback',
      quarantineKey: qKey,
      meta: null,
      data: buildDefaultPayload(),
    };
  }

  async function deleteSlot(slotId) {
    const id = normalizeSlotId(slotId);
    await storageAdapter.removeItem(makeSlotKey(id));
    await storageAdapter.removeItem(makeBackupKey(id));
    return true;
  }

  async function listSlots() {
    const keys = await storageAdapter.listKeys(slotPrefix);
    const out = [];
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      const slotId = key.slice(slotPrefix.length);
      const raw = await storageAdapter.getItem(key);
      const check = verifySaveEnvelope(raw);
      if (check.ok && check.envelope) {
        out.push({ ...extractSlotMetadata(check.envelope), corrupted: false });
      } else {
        out.push({
          slotId,
          schemaVersion: 0,
          savedAtMs: 0,
          playTimeSeconds: 0,
          label: slotId,
          summary: null,
          checksum: '',
          corrupted: true,
          reason: check.reason,
        });
      }
    }
    return out;
  }

  async function exportJson(slotId) {
    const id = normalizeSlotId(slotId);
    const raw = await storageAdapter.getItem(makeSlotKey(id));
    if (!raw) return { ok: false, reason: 'slot_not_found', json: null };
    const check = verifySaveEnvelope(raw);
    if (!check.ok) return { ok: false, reason: check.reason, json: null };
    return { ok: true, slotId: id, checksum: check.envelope.checksum, json: raw };
  }

  async function importJson(slotId, jsonText) {
    const id = normalizeSlotId(slotId);
    const check = verifySaveEnvelope(jsonText);
    if (!check.ok || !check.envelope) {
      return { ok: false, imported: false, reason: check.reason || 'invalid_import_json' };
    }
    const mig = applySchemaMigration(check.envelope);
    if (!mig.ok) {
      return { ok: false, imported: false, reason: mig.error };
    }
    const saved = await saveSlot(id, mig.data, {
      label: check.envelope.label,
      summary: check.envelope.summary,
      playTimeSeconds: check.envelope.playTimeSeconds,
      savedAtMs: check.envelope.savedAtMs,
    });
    return { ok: saved.ok, imported: true, migrated: mig.migrated, slotId: id, checksum: saved.checksum };
  }

  /**
   * 无损导入线上旧版裸 JSON 存档（如 RPG ft_rpg_save_v1，自动归一化版本字符串并通过 SchemaMigration 升级入槽）。
   */
  async function importLegacyRawPayload(slotId, rawJsonOrObj, meta = {}) {
    const id = validateManualSlotRange(slotId);
    let parsedObj = null;
    if (typeof rawJsonOrObj === 'string') {
      try { parsedObj = JSON.parse(rawJsonOrObj); } catch { return { ok: false, imported: false, reason: 'legacy_json_parse_error' }; }
    } else if (rawJsonOrObj && typeof rawJsonOrObj === 'object' && !Array.isArray(rawJsonOrObj)) {
      parsedObj = { ...rawJsonOrObj };
    }
    if (!parsedObj || typeof parsedObj !== 'object' || Array.isArray(parsedObj)) {
      return { ok: false, imported: false, reason: 'legacy_payload_not_object' };
    }
    const rawVer = parsedObj[versionField] ?? parsedObj.version ?? parsedObj.saveVersion ?? minStartVersion;
    const rawSchemaVersion = typeof rawVer === 'string' && rawVer.trim().length > 0 ? rawVer.trim() : null;
    const normVer = normalizeSaveSchemaVersion(rawVer, { minStartVersion, versionNormalizer });
    const mig = applySchemaMigration({ schemaVersion: normVer, payload: { ...parsedObj, [versionField]: normVer } });
    if (!mig.ok) return { ok: false, imported: false, reason: mig.error };
    const saved = await saveSlot(id, mig.data, {
      label: meta.label ?? 'Legacy Imported', summary: meta.summary ?? null,
      playTimeSeconds: meta.playTimeSeconds ?? Number(parsedObj.playTimeSeconds || 0),
      rawSchemaVersion,
    });
    return {
      ok: saved.ok, imported: true, migrated: mig.migrated, fromVersion: mig.fromVersion,
      toVersion: mig.toVersion, rawSchemaVersion, slotId: id, checksum: saved.checksum, data: mig.data,
    };
  }

  function getDiagnostics() {
    return {
      namespace, maxManualSlots, latestVersion, storageName: storageAdapter.name || 'custom',
      saveCount, loadCount, quarantineCount, quarantineWriteFailureCount, lastQuarantineWriteError,
      migrationCount, backupRecoveryCount, disposed,
    };
  }

  return {
    saveSlot, saveAutosave: (payload, meta = {}) => saveSlot(DEFAULT_AUTOSAVE_SLOT, payload, meta),
    loadSlot, loadAutosave: (opts = {}) => loadSlot(DEFAULT_AUTOSAVE_SLOT, opts),
    deleteSlot, listSlots, exportJson, importJson, importLegacyRawPayload,
    getStorageAdapter: () => storageAdapter, getDiagnostics, dispose: () => { disposed = true; },
  };
}
