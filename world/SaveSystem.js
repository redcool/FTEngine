// SaveSystem.js — L3 世界域多槽安全存档系统（FTEngine v0.3.1.0 · 决策 #63 Phase L3B）。
// 核心能力：
//   1. 支持 slot_0..N + autosave 多槽异步读写、列表摘要、删除与 JSON 导出/导入；
//   2. 复用 L1 core/SchemaMigration.js 实现旧版存档确定性链式迁移；
//   3. 遇截断 JSON / FNV-1a 校验和不匹配 / 畸变载荷时自动隔离损坏槽（quarantine backup）并安全回退最近可用快照或默认档，绝不抛未捕获异常阻塞进游戏；
//   4. 严守 L3 → L1 单向 DAG 0 违规与 SPEC-ENG-KISS-001 <= 450L。

import { createSchemaMigrator } from '../core/SchemaMigration.js';
import {
  buildSaveEnvelope,
  createMemoryStorageAdapter,
  extractSlotMetadata,
  verifySaveEnvelope,
} from './save-system/SaveChecksumAndStorage.js';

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
  const versionField = String(options.versionField || 'schemaVersion');
  const migrator =
    options.migrator ||
    createSchemaMigrator({
      schemaId: `${namespace}_save`,
      latestVersion: Math.max(1, Math.trunc(Number(options.latestVersion) || 1)),
      versionField,
    });
  const latestVersion = Math.max(1, Math.trunc(Number(options.latestVersion ?? migrator.latestVersion) || 1));
  const storageAdapter = options.storageAdapter || createMemoryStorageAdapter();
  const defaultPayloadFactory =
    typeof options.defaultPayloadFactory === 'function'
      ? options.defaultPayloadFactory
      : () => ({ [versionField]: latestVersion });
  const eventBus = options.eventBus || null;
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now();

  let saveCount = 0;
  let loadCount = 0;
  let quarantineCount = 0;
  let migrationCount = 0;
  let backupRecoveryCount = 0;
  let disposed = false;

  const slotPrefix = `${namespace}:slot:`;
  const backupPrefix = `${namespace}:last_good:`;
  const quarantinePrefix = `${namespace}:corrupt_backup:`;

  function makeSlotKey(slotId) {
    return `${slotPrefix}${slotId}`;
  }
  function makeBackupKey(slotId) {
    return `${backupPrefix}${slotId}`;
  }
  function makeQuarantineKey(slotId, ts) {
    return `${quarantinePrefix}${slotId}:${ts}`;
  }

  function buildDefaultPayload() {
    const fb = defaultPayloadFactory();
    if (fb && typeof fb === 'object' && fb[versionField] === undefined) {
      fb[versionField] = latestVersion;
    }
    return fb;
  }

  function applySchemaMigration(envelope) {
    const payload = { ...envelope.payload };
    const startVer = Math.max(
      1,
      Math.trunc(Number(payload[versionField] ?? envelope.schemaVersion ?? 1))
    );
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
    const ts = Math.trunc(nowFn());
    const qKey = makeQuarantineKey(slotId, ts);
    quarantineCount += 1;
    try {
      await storageAdapter.setItem(
        qKey,
        JSON.stringify({ slotId, quarantinedAtMs: ts, reason, raw: String(rawText ?? '') })
      );
    } catch {}
    if (eventBus && typeof eventBus.emit === 'function') {
      eventBus.emit('save:slot_quarantined', { slotId, quarantineKey: qKey, reason });
    }
    return qKey;
  }

  /**
   * 写入指定存档槽（写入前自动将旧版完好存档留存至 last_good 备援槽，确保写中断/篡改后可无损回滚）。
   */
  async function saveSlot(slotId, payload, meta = {}) {
    if (disposed) throw new Error('SaveSystem 已销毁');
    const id = normalizeSlotId(slotId);
    const key = makeSlotKey(id);

    // 若当前槽已有完整完好存档，先同步备份至 last_good 备援槽
    const prevRaw = await storageAdapter.getItem(key);
    if (typeof prevRaw === 'string' && prevRaw.length > 0) {
      const prevCheck = verifySaveEnvelope(prevRaw);
      if (prevCheck.ok) {
        await storageAdapter.setItem(makeBackupKey(id), prevRaw);
      }
    }

    const safePayload = payload && typeof payload === 'object' ? { ...payload } : {};
    if (safePayload[versionField] === undefined) {
      safePayload[versionField] = latestVersion;
    }

    const envelope = buildSaveEnvelope({
      slotId: id,
      schemaVersion: safePayload[versionField],
      payload: safePayload,
      summary: meta.summary ?? null,
      playTimeSeconds: meta.playTimeSeconds ?? 0,
      label: meta.label ?? (id === DEFAULT_AUTOSAVE_SLOT ? 'Autosave' : id),
      savedAtMs: meta.savedAtMs ?? nowFn(),
    });
    const serialized = JSON.stringify(envelope);
    const writeRes = await storageAdapter.setItem(key, serialized);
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

  function getDiagnostics() {
    return {
      namespace,
      maxManualSlots,
      latestVersion,
      storageName: storageAdapter.name || 'custom',
      saveCount,
      loadCount,
      quarantineCount,
      migrationCount,
      backupRecoveryCount,
      disposed,
    };
  }

  return {
    saveSlot,
    saveAutosave: (payload, meta = {}) => saveSlot(DEFAULT_AUTOSAVE_SLOT, payload, meta),
    loadSlot,
    loadAutosave: (opts = {}) => loadSlot(DEFAULT_AUTOSAVE_SLOT, opts),
    deleteSlot,
    listSlots,
    exportJson,
    importJson,
    getDiagnostics,
    dispose: () => {
      disposed = true;
    },
  };
}
