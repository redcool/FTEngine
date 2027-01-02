// FtTransactionAuditGuard.js — Undo/Redo 架构级防遗忘守卫（<=160L，零 DOM/Three/editor 依赖/空 catch）。
// 在运行期拦截绕过 FtTransactionService 的裸删/裸建回调，并提供全 7 类实体适配器覆盖校验与源码静态裸删审计。

import { FT_SCENE_ENTITY_KINDS } from './FtSceneMutationGateway.js';

export const FT_TRANSACTION_AUDIT_SCHEMA = 'ft.world.transaction-audit-guard/v1';

const REQUIRED_ADAPTER_METHODS = Object.freeze(['create', 'read', 'update', 'remove', 'restore']);

const UNTRACKED_DELETE_PATTERNS = Object.freeze([
  Object.freeze({ id: 'raw_light_remove', regex: /\blightStore\.removeLight\s*\(/g, message: '绕过事务网关直接调用 lightStore.removeLight()' }),
  Object.freeze({ id: 'raw_audio_splice', regex: /\bsceneAudioSources\.splice\s*\(/g, message: '绕过事务网关直接操作 sceneAudioSources.splice()' }),
  Object.freeze({ id: 'raw_gi_splice', regex: /\bsceneGiVolumes\.splice\s*\(/g, message: '绕过事务网关直接操作 sceneGiVolumes.splice()' }),
  Object.freeze({ id: 'raw_clear_dynamic', regex: /\bclearDynamicInstances\s*\(/g, message: '绕过事务网关直接调用 clearDynamicInstances()' }),
]);

/** 校验场景写入口网关是否已完整注册全 7 类实体的 CRUD 与恢复适配器。 */
export function assertGatewayCoversAllEntityKinds(gateway) {
  if (!gateway || typeof gateway.hasKindAdapter !== 'function') {
    throw new TypeError('assertGatewayCoversAllEntityKinds requires a valid FtSceneMutationGateway');
  }
  const missingKinds = [];
  for (const kind of FT_SCENE_ENTITY_KINDS) {
    if (!gateway.hasKindAdapter(kind)) missingKinds.push(kind);
  }
  if (missingKinds.length > 0) {
    throw new Error(`[FtTransactionAuditGuard] Gateway missing entity adapters: ${missingKinds.join(', ')}`);
  }
  return { ok: true, coveredKinds: [...FT_SCENE_ENTITY_KINDS], requiredMethods: [...REQUIRED_ADAPTER_METHODS] };
}

/** 包装一组 UI/控制器变更回调，确保所有编辑期新建/删除/修改处理器均真实经过 FtTransactionService 留痕。 */
export function createGuardedMutationHandlers(gateway, handlers = {}, {
  strict = true,
  onViolation = null,
  nowProvider = () => Date.now(),
} = {}) {
  if (!gateway || !gateway.transactionService) {
    throw new TypeError('createGuardedMutationHandlers requires gateway with transactionService');
  }
  const tx = gateway.transactionService;
  const violations = [];
  const wrapped = {};

  for (const [name, fn] of Object.entries(handlers)) {
    if (typeof fn !== 'function') continue;
    wrapped[name] = function guardedMutationHandler(...args) {
      if (tx.isRuntimeBypass || tx.isLocked || tx.inTransaction) {
        return fn.apply(this, args);
      }
      const beforeCommitted = tx.getHistory().totalCommittedCount;
      const result = fn.apply(this, args);
      const afterCommitted = tx.getHistory().totalCommittedCount;
      const didMutate = result !== false && result !== null && result !== undefined && !(typeof result === 'object' && result.deleted === false);
      if (didMutate && afterCommitted === beforeCommitted) {
        const violation = Object.freeze({
          schema: FT_TRANSACTION_AUDIT_SCHEMA,
          handlerName: name,
          reason: 'UNTRACKED_MUTATION_BYPASS',
          timestampMs: nowProvider(),
        });
        violations.push(violation);
        if (typeof onViolation === 'function') onViolation(violation);
        if (strict) {
          throw new Error(`[FtTransactionAuditGuard] Handler "${name}" mutated scene without recording a transaction`);
        }
      }
      return result;
    };
  }

  return Object.freeze({
    schema: FT_TRANSACTION_AUDIT_SCHEMA,
    handlers: wrapped,
    getViolations: () => violations.slice(),
    clearViolations: () => { violations.length = 0; },
  });
}

/** 静态扫描源码中的裸删回归模式（供单测与 CI 防腐门禁调用）。 */
export function auditSourceForUntrackedDeletes(sourceText, filePath = '<memory>') {
  const text = String(sourceText || '');
  const lines = text.split(/\r?\n/);
  const findings = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const rule of UNTRACKED_DELETE_PATTERNS) {
      rule.regex.lastIndex = 0;
      if (rule.regex.test(line)) {
        findings.push({ filePath, line: i + 1, ruleId: rule.id, message: rule.message, snippet: line.trim() });
      }
    }
  }
  return Object.freeze({
    schema: FT_TRANSACTION_AUDIT_SCHEMA,
    filePath,
    passed: findings.length === 0,
    findings,
  });
}
