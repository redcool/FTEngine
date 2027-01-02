// Decision192UndoTransactionSystem.test.mjs — 决策 #192 Wave 1B 统一事务与 Undo/Redo 系统全覆盖单测（<=260L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_TRANSACTION_SERVICE_SCHEMA,
  FT_SCENE_MUTATION_GATEWAY_SCHEMA,
  FT_SCENE_ENTITY_KINDS,
  createFtTransactionService,
  createFtSceneMutationGateway,
  assertGatewayCoversAllEntityKinds,
  createGuardedMutationHandlers,
  auditSourceForUntrackedDeletes,
} from '../world/transaction/index.js';
import { createEditorCommandStack } from '../editor/EditorCommandStack.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('D192-01: All 7 scene entity kinds create -> update -> delete -> undo restore verbatim -> redo delete', () => {
  const tx = createFtTransactionService();
  const gateway = createFtSceneMutationGateway({ transactionService: tx });
  assert.equal(gateway.schema, FT_SCENE_MUTATION_GATEWAY_SCHEMA);
  assert.equal(assertGatewayCoversAllEntityKinds(gateway).ok, true);

  const specs = {
    mesh: { id: 'cube_01', label: 'Cube_01', position: [3, 1.5, -6], rotationDeg: [0, 45, 0], scale: [2, 2, 2], isStatic: false },
    empty: { id: 'empty_01', label: 'Empty_01', position: [1, 2, 3], rotationDeg: [10, 20, 30], scale: [1, 1, 1] },
    directional_light: { id: 'dir_sun_01', label: 'MainSun', intensity: 3.6, shadowColor: [0.12, 0.16, 0.25], isPrimarySun: true },
    point_light: { id: 'pt_01', label: 'Torch_01', position: [5, 3, -2], intensity: 12, shadowColor: [0.2, 0.05, 0.05] },
    spot_light: { id: 'sp_01', label: 'Spot_01', position: [-4, 6, 1], outerAngleDeg: 55, shadowColor: [0.08, 0.08, 0.12] },
    audio: { id: 'aud_01', label: 'CanyonWind', position: [0, 4, -10], volume: 0.75, clipName: 'wind.ftaud' },
    gi_volume: { id: 'gi_01', label: 'CaveGI', position: [8, 2, -12], priority: 15, skyVisibility: 0.18 },
  };

  for (const kind of FT_SCENE_ENTITY_KINDS) {
    const created = gateway.createEntity(kind, specs[kind]);
    assert.equal(created.id, specs[kind].id);
    const updated = gateway.updateEntity({ kind, id: created.id }, { label: `${created.label}_Edited`, position: [9, 8, 7] });
    assert.equal(updated.label, `${created.label}_Edited`);
    const snapshotBeforeDelete = gateway.store.getEntity(kind, created.id);

    const delRes = gateway.deleteEntity({ kind, id: created.id });
    assert.equal(delRes.deleted, true);
    assert.equal(gateway.store.getEntity(kind, created.id), null);

    // Undo 删除 -> 逐字段完全复活
    assert.ok(tx.undo());
    const revived = gateway.store.getEntity(kind, created.id);
    assert.deepEqual(revived, snapshotBeforeDelete, `${kind} must restore verbatim on undo`);

    // Redo 重删 -> 再次彻底移除
    assert.ok(tx.redo());
    assert.equal(gateway.store.getEntity(kind, created.id), null);

    // 再 Undo 恢复保留，便于校验总历史
    assert.ok(tx.undo());
    assert.deepEqual(gateway.store.getEntity(kind, created.id), snapshotBeforeDelete);
  }
  assert.equal(gateway.store.countAll(), 7);
  tx.dispose();
  gateway.dispose();
});

test('D192-02: Nested compound transaction (delete parent + 3 children + switch primary sun) folds into 1 atomic record', () => {
  const tx = createFtTransactionService();
  const gateway = createFtSceneMutationGateway({ transactionService: tx });

  const sunA = gateway.createEntity('directional_light', { id: 'sun_a', label: 'Sun_A', isPrimarySun: true, shadowColor: [0, 0, 0] });
  const sunB = gateway.createEntity('directional_light', { id: 'sun_b', label: 'Sun_B', isPrimarySun: false, shadowColor: [0.1, 0.1, 0.2] });
  const parent = gateway.createEntity('empty', { id: 'grp_tower', label: 'TowerGroup', position: [0, 0, 0] });
  gateway.createEntity('mesh', { id: 'c1', label: 'Pillar_1', parentId: parent.id, position: [1, 0, 0] });
  gateway.createEntity('mesh', { id: 'c2', label: 'Pillar_2', parentId: parent.id, position: [-1, 0, 0] });
  gateway.createEntity('point_light', { id: 'c3', label: 'Lantern', parentId: parent.id, position: [0, 3, 0], shadowColor: [0.15, 0.05, 0] });

  const undoBeforeCompound = tx.getHistory().undoCount;
  // 嵌套事务：删父节点（带 3 子节点） + 删除主太阳并顺延 sun_b 为主太阳 => 严格折叠为 1 条记录！
  tx.runTransaction('删除塔楼并切换主太阳', () => {
    const delTree = gateway.deleteEntity({ kind: 'empty', id: parent.id });
    assert.equal(delTree.count, 4);
    gateway.deleteEntity({ kind: 'directional_light', id: sunA.id });
    gateway.updateEntity({ kind: 'directional_light', id: sunB.id }, { isPrimarySun: true });
  });

  assert.equal(tx.getHistory().undoCount, undoBeforeCompound + 1);
  assert.equal(gateway.store.getEntity('empty', parent.id), null);
  assert.equal(gateway.store.getEntity('mesh', 'c1'), null);
  assert.equal(gateway.store.getEntity('mesh', 'c2'), null);
  assert.equal(gateway.store.getEntity('point_light', 'c3'), null);
  assert.equal(gateway.store.getEntity('directional_light', sunA.id), null);
  assert.equal(gateway.store.getEntity('directional_light', sunB.id).isPrimarySun, true);

  // 1 次 Undo：整棵 4 节点子树 + Sun_A + Sun_B 主太阳标志全数原位复原！
  assert.equal(tx.undo(), '删除塔楼并切换主太阳');
  assert.ok(gateway.store.getEntity('empty', parent.id));
  assert.equal(gateway.store.getEntity('mesh', 'c1').parentId, parent.id);
  assert.equal(gateway.store.getEntity('mesh', 'c2').parentId, parent.id);
  assert.equal(gateway.store.getEntity('point_light', 'c3').parentId, parent.id);
  assert.equal(gateway.store.getEntity('directional_light', sunA.id).isPrimarySun, true);
  assert.equal(gateway.store.getEntity('directional_light', sunB.id).isPrimarySun, false);

  // Reparent 与撤销闭环
  assert.equal(gateway.reparentEntity({ kind: 'mesh', id: 'c2' }, 'c1'), true);
  assert.equal(gateway.store.getEntity('mesh', 'c2').parentId, 'c1');
  assert.ok(tx.undo());
  assert.equal(gateway.store.getEntity('mesh', 'c2').parentId, parent.id);
  tx.dispose();
  gateway.dispose();
});

test('D192-03: Runtime bypass 10,000 updates < 5ms (0 history), EditorCommandStack bridge, PIE lock, abort rollback & audit guard', () => {
  const tx = createFtTransactionService();
  const cmdStack = createEditorCommandStack({ maxHistory: 100 });
  const detachBridge = tx.attachToCommandStack(cmdStack);
  const gateway = createFtSceneMutationGateway({ transactionService: tx });

  // 1) EditorCommandStack 双向桥接同步
  gateway.createEntity('mesh', { id: 'hero_cube', label: 'HeroCube', position: [0, 0, 0] });
  assert.equal(tx.getHistory().undoCount, 1);
  assert.equal(cmdStack.getHistorySummary().undoCount, 1);
  assert.ok(cmdStack.undo()); // 从 EditorCommandStack 发起 Undo
  assert.equal(gateway.store.getEntity('mesh', 'hero_cube'), null);
  assert.equal(tx.getHistory().undoCount, 0);
  assert.equal(tx.getHistory().redoCount, 1);
  assert.ok(tx.redo()); // 从 FtTransactionService 发起 Redo
  assert.ok(gateway.store.getEntity('mesh', 'hero_cube'));
  assert.equal(cmdStack.getHistorySummary().undoCount, 1);

  // 2) 高帧低热运行态短路压测：10,000 次 updateEntity 耗时 < 5ms 且历史栈增量为 0
  const historyCountBeforeBypass = tx.getHistory().undoCount;
  tx.setRuntimeBypass(true);
  const patch = { position: [1, 2, 3] };
  const t0 = performance.now();
  for (let i = 0; i < 10000; i += 1) {
    patch.position[0] = i * 0.01;
    gateway.updateEntity({ kind: 'mesh', id: 'hero_cube' }, patch);
  }
  const elapsedMs = performance.now() - t0;
  tx.setRuntimeBypass(false);
  assert.ok(elapsedMs < 5.0, `10,000 runtime-bypassed updates took ${elapsedMs.toFixed(2)}ms (must be < 5ms)`);
  assert.equal(tx.getHistory().undoCount, historyCountBeforeBypass);

  // 3) PIE 写锁定保护 + abortTransaction 异常自动回滚
  tx.setLocked(true, 'PIE Play Mode');
  assert.equal(tx.canUndo, false);
  assert.equal(tx.undo(), null);
  assert.throws(() => gateway.deleteEntity({ kind: 'mesh', id: 'hero_cube' }), /locked/i);
  tx.setLocked(false);

  assert.throws(() => {
    tx.runTransaction('异常事务测试', () => {
      gateway.updateEntity({ kind: 'mesh', id: 'hero_cube' }, { label: 'CorruptedLabel' });
      throw new Error('simulated crash');
    });
  }, /simulated crash/);
  assert.equal(gateway.store.getEntity('mesh', 'hero_cube').label, 'HeroCube');

  // 4) 防遗忘守卫：拦截裸删，放行经网关删除
  const guarded = createGuardedMutationHandlers(gateway, {
    goodDelete: (ref) => gateway.deleteEntity(ref),
    badBypassDelete: () => true,
  }, { strict: true });
  assert.throws(() => guarded.handlers.badBypassDelete(), /UNTRACKED|without recording/i);
  assert.equal(guarded.getViolations().length, 1);
  assert.equal(guarded.handlers.goodDelete({ kind: 'mesh', id: 'hero_cube' }).deleted, true);

  const staticAudit = auditSourceForUntrackedDeletes('lightStore.removeLight(id);\nsceneAudioSources.splice(0, 1);', 'mock.js');
  assert.equal(staticAudit.passed, false);
  assert.equal(staticAudit.findings.length, 2);
  assert.equal(tx.getHistory().schema, FT_TRANSACTION_SERVICE_SCHEMA);

  detachBridge();
  tx.dispose();
  gateway.dispose();

  // 5) 4 轮创建/销毁 +0/+0 与行数/双零卫生守门
  for (let r = 0; r < 4; r += 1) {
    const s = createFtTransactionService();
    const g = createFtSceneMutationGateway({ transactionService: s });
    g.createEntity('empty', { id: `e_${r}` });
    g.dispose();
    s.dispose();
    assert.equal(s.getHistory().disposed, true);
  }
  const budgets = [
    ['world/transaction/FtTransactionService.js', 320],
    ['world/transaction/FtSceneMutationGateway.js', 320],
    ['world/transaction/FtInMemorySceneStore.js', 160],
    ['world/transaction/FtTransactionAuditGuard.js', 240],
    ['world/transaction/index.js', 20],
    ['docs/plan/AUDIT_2027_UNDO_REDO_SYSTEM.md', 180],
  ];
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  for (const [rel, maxLines] of budgets) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${rel} is ${lines}L, exceeds <= ${maxLines}L`);
    assert.ok(!/[A-Z]:\\/.test(src), `${rel} must not contain Windows drive letter`);
    if (rel.endsWith('.js')) {
      assert.ok(!emptyCatchRe.test(src), `${rel} must contain 0 empty catch`);
      assert.ok(!/\b(window|document|THREE)\b/.test(src), `${rel} must remain zero DOM/Three`);
      assert.ok(!/from\s+['"][^'"]*editor\//.test(src), `${rel} must not import editor/`);
    }
  }
});
