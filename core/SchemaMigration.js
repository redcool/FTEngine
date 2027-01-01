// SchemaMigration.js — L1 核心层声明式版本链迁移器与 localStorage 脏档安全恢复契约（FTEngine v0.1.1.0 Stage R2）。
// 职责：
//   1. 支持注册 vN -> v(N+1) 链式纯函数迁移步骤，确定性升级历史存档或数据配置；
//   2. 针对 localStorage 截断 JSON / 损坏字符 / 类型畸变 / 缺失必需字段提供 0 未捕获异常的安全降级恢复，
//      同时保留受损原文备份键（`*.corrupt_backup`）便于排查，直接护航 RPG `ft_rpg_save_v1` 等持久化存档。

let structuredCloneFallbackCount = 0;

function deepCloneSafe(value) {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch (err) {
      structuredCloneFallbackCount += 1;
      void err;
    }
  }
  return JSON.parse(JSON.stringify(value));
}

export function getSchemaMigrationCloneFallbacks() {
  return structuredCloneFallbackCount;
}

/**
 * 创建声明式版本链迁移器。
 */
export function createSchemaMigrator({
  schemaId = 'ft_schema',
  latestVersion = 1,
  versionField = 'schemaVersion',
} = {}) {
  const targetVer = Math.max(1, Math.trunc(Number(latestVersion) || 1));
  /** @type {Map<number, { toVersion: number, migrateFn: Function }>} */
  const steps = new Map();

  function registerStep(fromVersion, toVersion, migrateFn) {
    const from = Math.max(0, Math.trunc(Number(fromVersion)));
    const to = Math.trunc(Number(toVersion));
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
      throw new Error(`非法版本迁移步: ${fromVersion} -> ${toVersion}`);
    }
    if (typeof migrateFn !== 'function') {
      throw new Error('registerStep 需要提供迁移函数');
    }
    steps.set(from, { toVersion: to, migrateFn });
    return api;
  }

  function migrate(rawPayload, desiredVersion = targetVer) {
    const goal = Math.max(1, Math.trunc(Number(desiredVersion) || targetVer));
    if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
      return {
        ok: false,
        migrated: false,
        fromVersion: 0,
        toVersion: goal,
        stepsApplied: 0,
        error: 'invalid_object_payload',
        data: null,
      };
    }

    let current = deepCloneSafe(rawPayload);
    const startVersion = Math.max(0, Math.trunc(Number(current[versionField] ?? 0)));
    let curVersion = startVersion;
    let stepsApplied = 0;

    if (curVersion > goal) {
      return {
        ok: false,
        migrated: false,
        fromVersion: startVersion,
        toVersion: curVersion,
        stepsApplied: 0,
        error: `future_schema_version_${curVersion}_gt_${goal}`,
        data: current,
      };
    }

    const maxHops = 64;
    while (curVersion < goal && stepsApplied < maxHops) {
      const step = steps.get(curVersion);
      if (!step) {
        return {
          ok: false,
          migrated: stepsApplied > 0,
          fromVersion: startVersion,
          toVersion: curVersion,
          stepsApplied,
          error: `missing_migration_step_from_v${curVersion}`,
          data: current,
        };
      }
      try {
        const next = step.migrateFn(current);
        if (!next || typeof next !== 'object' || Array.isArray(next)) {
          throw new Error(`migration step v${curVersion}->v${step.toVersion} returned non-object`);
        }
        current = next;
        curVersion = step.toVersion;
        current[versionField] = curVersion;
        stepsApplied += 1;
      } catch (err) {
        return {
          ok: false,
          migrated: stepsApplied > 0,
          fromVersion: startVersion,
          toVersion: curVersion,
          stepsApplied,
          error: String(err?.message || err),
          data: null,
        };
      }
    }

    current[versionField] = curVersion;
    return {
      ok: curVersion === goal,
      migrated: stepsApplied > 0,
      fromVersion: startVersion,
      toVersion: curVersion,
      stepsApplied,
      error: curVersion === goal ? null : 'migration_hop_limit_exceeded',
      data: current,
    };
  }

  const api = {
    schemaId,
    latestVersion: targetVer,
    versionField,
    registerStep,
    migrate,
  };
  return api;
}

/**
 * 解析并安全恢复 localStorage / 磁盘 JSON 存档（对截断、乱码、类型畸变、缺字段永不抛未捕获异常）。
 */
export function parseAndRecoverStoragePayload(
  rawText,
  {
    fallbackFactory = () => ({ schemaVersion: 1 }),
    migrator = null,
    latestVersion = migrator?.latestVersion || 1,
    versionField = migrator?.versionField || 'schemaVersion',
    requiredFields = [],
    fieldSanitizer = null,
  } = {}
) {
  const issues = [];
  const makeFallback = () => {
    const fb = typeof fallbackFactory === 'function' ? fallbackFactory() : { [versionField]: latestVersion };
    if (fb && typeof fb === 'object' && fb[versionField] === undefined) {
      fb[versionField] = latestVersion;
    }
    return fb;
  };

  if (rawText === null || rawText === undefined || rawText === '') {
    return {
      ok: true,
      recovered: true,
      corrupted: false,
      migrated: false,
      fromVersion: 0,
      toVersion: latestVersion,
      issues: ['empty_payload_initialized_default'],
      data: makeFallback(),
    };
  }

  let parsed = null;
  if (typeof rawText === 'string') {
    try {
      parsed = JSON.parse(rawText);
    } catch (err) {
      issues.push(`json_parse_failed:${err?.message || 'truncated_or_malformed'}`);
      return {
        ok: true,
        recovered: true,
        corrupted: true,
        migrated: false,
        fromVersion: 0,
        toVersion: latestVersion,
        issues,
        data: makeFallback(),
      };
    }
  } else if (typeof rawText === 'object' && !Array.isArray(rawText)) {
    parsed = deepCloneSafe(rawText);
  } else {
    issues.push('root_payload_not_object');
    return {
      ok: true,
      recovered: true,
      corrupted: true,
      migrated: false,
      fromVersion: 0,
      toVersion: latestVersion,
      issues,
      data: makeFallback(),
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    issues.push('parsed_root_not_object');
    return {
      ok: true,
      recovered: true,
      corrupted: true,
      migrated: false,
      fromVersion: 0,
      toVersion: latestVersion,
      issues,
      data: makeFallback(),
    };
  }

  let working = parsed;
  let migrated = false;
  let fromVersion = Math.max(0, Math.trunc(Number(working[versionField] ?? 0)));
  let toVersion = fromVersion;

  if (migrator && typeof migrator.migrate === 'function') {
    const res = migrator.migrate(working, latestVersion);
    if (res.ok && res.data) {
      working = res.data;
      migrated = res.migrated;
      fromVersion = res.fromVersion;
      toVersion = res.toVersion;
    } else {
      issues.push(`migration_failed:${res.error || 'unknown'}`);
      return {
        ok: true,
        recovered: true,
        corrupted: true,
        migrated: false,
        fromVersion,
        toVersion: latestVersion,
        issues,
        data: makeFallback(),
      };
    }
  }

  // 缺失必需字段自动按 fallback 补全，不崩溃丢全档
  let patchedMissing = false;
  const defaults = makeFallback();
  if (Array.isArray(requiredFields)) {
    for (let i = 0; i < requiredFields.length; i += 1) {
      const key = requiredFields[i];
      if (working[key] === undefined || working[key] === null) {
        if (defaults && defaults[key] !== undefined) {
          working[key] = deepCloneSafe(defaults[key]);
        }
        issues.push(`missing_required_field_repaired:${key}`);
        patchedMissing = true;
      }
    }
  }

  if (typeof fieldSanitizer === 'function') {
    try {
      const sanitized = fieldSanitizer(working, defaults, issues);
      if (sanitized && typeof sanitized === 'object') working = sanitized;
    } catch (err) {
      issues.push(`sanitizer_error:${err?.message || err}`);
      return {
        ok: true,
        recovered: true,
        corrupted: true,
        migrated: false,
        fromVersion,
        toVersion: latestVersion,
        issues,
        data: defaults,
      };
    }
  }

  return {
    ok: true,
    recovered: patchedMissing,
    corrupted: false,
    migrated,
    fromVersion,
    toVersion: Number(working[versionField] ?? latestVersion),
    issues,
    data: working,
  };
}

/**
 * 带自动备份损坏原文的 localStorage 安全读取封装。
 */
export function loadAndRecoverFromStorage(storage, storageKey, options = {}) {
  let rawText = null;
  if (storage && typeof storage.getItem === 'function') {
    try {
      rawText = storage.getItem(storageKey);
    } catch {
      rawText = null;
    }
  }
  const result = parseAndRecoverStoragePayload(rawText, options);
  if (result.corrupted && rawText && storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(`${storageKey}.corrupt_backup`, String(rawText).slice(0, 65536));
    } catch (err) {
      result.issues.push(`corrupt_backup_write_failed:${String(err?.message || err)}`);
    }
  }
  return result;
}
