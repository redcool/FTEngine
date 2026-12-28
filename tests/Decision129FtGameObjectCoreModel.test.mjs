// Decision129FtGameObjectCoreModel.test.mjs — 决策 #129 Wave 2 (T-20261228-003) L0 核心对象模型全链路回归门禁测试。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FtGameObject,
  FtScriptBehavior,
  FT_FIELD_TYPES,
  FT_TRANSACTION_OPS,
  FT_SCENE_DOCUMENT_VERSION,
  createFtSceneGraphWorld,
  defineComponentSchema,
  validateFieldValue,
  validateComponentProps,
  createFtComponentRegistry,
  createFtPrefabLibrary,
  createFtSceneMigrationRegistry,
  serializeWorld,
  deserializeWorld,
  createFtSceneTransactionBus,
  hotSwapScriptClass,
} from '../foundation/scene-graph/index.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');

test('D129-01: FtComponentSchema 10 类字段校验/钳制、拒绝 null/空串/bool 误判数字与原型污染 + requireComponents 自动补挂', () => {
  const schema = defineComponentSchema({
    type: 'TurretScript',
    category: 'Combat',
    requireComponents: ['FtAudioSource'],
    fields: {
      fireRate: { type: FT_FIELD_TYPES.NUMBER, default: 2.0, min: 0.1, max: 20 },
      autoAim: { type: FT_FIELD_TYPES.BOOLEAN, default: true },
      callsign: { type: FT_FIELD_TYPES.STRING, default: 'Alpha' },
      mode: { type: FT_FIELD_TYPES.ENUM, options: ['idle', 'sentry', 'burst'], default: 'sentry' },
      spread: { type: FT_FIELD_TYPES.VEC2, default: [0.1, 0.2], min: 0, max: 5 },
      aimOffset: { type: FT_FIELD_TYPES.VEC3, default: [0, 1.5, 0] },
      muzzleColor: { type: FT_FIELD_TYPES.COLOR, default: '#ffaa33' },
      meshAsset: { type: FT_FIELD_TYPES.ASSET_REF, default: 'assets/turret.ftvm' },
      targetId: { type: FT_FIELD_TYPES.OBJECT_REF, default: null },
      filterTags: { type: FT_FIELD_TYPES.TAGS, default: ['Unit.Enemy'] },
      serialId: { type: FT_FIELD_TYPES.STRING, default: 'SN-001', readonly: true },
    },
  });

  // 严格拒绝 null / '' / '   ' / boolean 误判为数字
  for (const bad of [null, undefined, '', '   ', true, false, Number.NaN, Infinity]) {
    const r = validateFieldValue(schema.fields.fireRate, bad);
    assert.equal(r.ok, false, `非法数值 ${String(bad)} 必须被拒绝`);
  }
  // 越界自动钳制
  const clamped = validateFieldValue(schema.fields.fireRate, 999);
  assert.equal(clamped.ok, true);
  assert.equal(clamped.value, 20);
  assert.equal(clamped.clamped, true);

  // 枚举拦截并附 allowedValues
  const badEnum = validateFieldValue(schema.fields.mode, 'nuke');
  assert.equal(badEnum.ok, false);
  assert.deepEqual(badEnum.allowedValues, ['idle', 'sentry', 'burst']);

  // 防原型污染与只读保护
  const polluted = JSON.parse('{"__proto__":{"polluted":1},"fireRate":5}');
  const checkPollute = validateComponentProps(schema, polluted, { partial: true });
  assert.equal(checkPollute.ok, false);
  assert.equal(({}).polluted, undefined);
  assert.equal(validateComponentProps(schema, { serialId: 'HACK' }, { partial: true }).ok, false);

  // FtComponentRegistry + requireComponents 自动补挂
  const registry = createFtComponentRegistry();
  registry.register(schema);
  assert.ok(registry.listSchemas().length >= 6);
  const world = createFtSceneGraphWorld();
  const go = world.createGameObject({ name: 'GuardTurret' });
  const autoAdded = registry.ensureRequiredComponents(go, 'TurretScript');
  assert.equal(autoAdded.length, 1);
  assert.ok(go.getComponent('FtAudioSource'), '应自动补挂前置依赖 FtAudioSource');
  world.dispose();
});

test('D129-02: FtScriptBehavior 生命周期/executionOrder/runInEditMode/托管定时器防泄漏/异常隔离熔断/热替换保态', () => {
  const trace = [];
  class EarlyScript extends FtScriptBehavior {
    static componentType = 'EarlyScript';
    static executionOrder = -10;
    static runInEditMode = true;
    awake() { trace.push('early:awake'); }
    onEnable() { trace.push('early:enable'); }
    start() { trace.push('early:start'); }
    fixedUpdate() { trace.push('early:fixed'); }
    update() { trace.push('early:update'); }
    lateUpdate() { trace.push('early:late'); }
    onDisable() { trace.push('early:disable'); }
    onDestroy() { trace.push('early:destroy'); }
  }
  class LateScript extends FtScriptBehavior {
    static componentType = 'LateScript';
    static executionOrder = 25;
    static runInEditMode = false;
    update() { trace.push('late:update'); }
  }
  class FaultyScript extends FtScriptBehavior {
    static componentType = 'FaultyScript';
    static executionOrder = 0;
    update() { throw new Error('boom_in_script'); }
  }

  const world = createFtSceneGraphWorld({ isEditMode: true, maxErrorsBeforeDisable: 2 });
  const go = world.createGameObject({ name: 'Actor' });
  // 故意先挂 Late 再挂 Early，验证 executionOrder 确定性排序
  const late = go.addComponent(LateScript);
  const early = go.addComponent(EarlyScript);
  go.addComponent(FaultyScript);

  // Edit 模式下仅 runInEditMode=true 的 EarlyScript 执行
  world.stepUpdate(0.016);
  assert.equal(trace.includes('early:update'), true);
  assert.equal(trace.includes('late:update'), false, 'Edit 模式下 runInEditMode=false 不应执行');

  // 切到 Play 模式：验证 executionOrder + FaultyScript 异常隔离不炸整帧 + 2 次后熔断
  trace.length = 0;
  world.setEditMode(false);
  let timerFires = 0;
  early.scheduleTimer(0.05, () => { timerFires += 1; }, { repeat: true });
  assert.equal(early.activeTimerCount, 1);

  world.stepFixed(0.016);
  world.stepUpdate(0.06); // 触发第 1 次定时器 + FaultyScript 第 1 次错误
  world.stepLateUpdate(0.016);
  assert.equal(timerFires, 1);
  assert.equal(trace.indexOf('early:update') < trace.indexOf('late:update'), true, 'executionOrder -10 必须先于 25');
  assert.equal(world.getScriptErrors().length, 1);
  assert.equal(world.getScriptErrors()[0].scriptId, 'FaultyScript');

  world.stepUpdate(0.06); // FaultyScript 第 2 次错误 → 自动熔断禁用
  assert.equal(go.getComponent('FaultyScript').enabled, false, '连续达到错误上限应自动熔断禁用');
  assert.equal(timerFires, 2);

  // onDisable 自动清理所有托管定时器（0 幽灵回调）
  early.setEnabled(false);
  assert.equal(early.activeTimerCount, 0);
  world.stepUpdate(0.1);
  assert.equal(timerFires, 2, '禁用后托管定时器必须 0 回调');
  assert.equal(late.enabled, true);

  // 热替换脚本逻辑同时 100% 保留序列化字段状态
  const registry = createFtComponentRegistry();
  class SpinV1 extends FtScriptBehavior {
    static componentType = 'SpinScript';
    static schema = defineComponentSchema({
      type: 'SpinScript',
      fields: { speed: { type: FT_FIELD_TYPES.NUMBER, default: 1.0 }, angle: { type: FT_FIELD_TYPES.NUMBER, default: 0 } },
    });
    update(dt) { this.props.angle += this.props.speed * dt; }
  }
  class SpinV2 extends FtScriptBehavior {
    static componentType = 'SpinScript';
    static schema = SpinV1.schema;
    update(dt) { this.props.angle += this.props.speed * dt * 10; } // V2 逻辑 10 倍速
  }
  registry.register(SpinV1);
  const spinner = registry.instantiate('SpinScript', { speed: 3, angle: 0 }).component;
  go.addComponent(spinner);
  world.stepUpdate(1.0);
  assert.equal(go.getComponent('SpinScript').props.angle, 3);

  const swapRes = hotSwapScriptClass(world, 'SpinScript', SpinV2, { registry });
  assert.equal(swapRes.swappedCount, 1);
  assert.equal(go.getComponent('SpinScript').props.angle, 3, '热替换后必须 100% 保留原序列化状态');
  assert.equal(go.getComponent('SpinScript').props.speed, 3);
  world.stepUpdate(1.0);
  assert.equal(go.getComponent('SpinScript').props.angle, 33, '热替换后必须立即执行 V2 新逻辑');

  world.dispose();
});

test('D129-03: 分层 GameplayTags 前缀匹配与 WorldSubsystem 逆序释放', () => {
  const world = createFtSceneGraphWorld();
  const boss = world.createGameObject({ name: 'Warlord', tags: ['Unit.Enemy.Boss', 'Interactable.Loot'] });
  const grunt = world.createGameObject({ name: 'Raider', tags: ['Unit.Enemy.Grunt'] });
  const dec = world.createGameObject({ name: 'Decoy', tags: ['Unit.EnemySpitter'] });

  assert.equal(boss instanceof FtGameObject, true);
  assert.equal(boss.hasTag('Unit'), true);
  assert.equal(boss.hasTag('Unit.Enemy'), true);
  assert.equal(boss.hasTag('Unit.Enemy.Boss'), true);
  assert.equal(dec.hasTag('Unit.Enemy'), false, '前缀匹配绝不可误中 Unit.EnemySpitter');

  const enemies = world.findGameObjectsByTag('Unit.Enemy');
  assert.equal(enemies.length, 2);
  assert.ok(enemies.includes(boss) && enemies.includes(grunt));

  const disposeOrder = [];
  world.registerSubsystem('audio', { id: 'audio', dispose: () => disposeOrder.push('audio') });
  world.registerSubsystem('nav', { id: 'nav', dispose: () => disposeOrder.push('nav') });
  assert.equal(world.getSubsystem('nav').id, 'nav');
  world.dispose();
  assert.deepEqual(disposeOrder, ['nav', 'audio'], 'WorldSubsystem 必须按注册逆序自动 dispose');
});

test('D129-04: FtPrefabAsset CDO 嵌套实例化、子树内部 objectRef UUID 重映射、覆写继承传播与 Revert/Apply', () => {
  const registry = createFtComponentRegistry();
  registry.register(defineComponentSchema({
    type: 'TurretController',
    fields: {
      fireRate: { type: FT_FIELD_TYPES.NUMBER, default: 2.0, min: 0.1, max: 30 },
      barrelRef: { type: FT_FIELD_TYPES.OBJECT_REF, default: null },
      externalTarget: { type: FT_FIELD_TYPES.OBJECT_REF, default: null },
    },
  }));
  const prefabLib = createFtPrefabLibrary({ registry });
  const world = createFtSceneGraphWorld();
  const externalHero = world.createGameObject({ id: 'go_hero_ext', name: 'Hero' });

  prefabLib.registerPrefab({
    prefabId: 'prefab_turret',
    label: 'Wasteland Turret',
    root: {
      localId: 'base',
      name: 'TurretBase',
      tags: ['Unit.Defense.Turret'],
      components: [{
        type: 'TurretController',
        props: { fireRate: 3.0, barrelRef: 'barrel_node', externalTarget: externalHero.id },
      }],
      children: [{
        localId: 'barrel_node',
        name: 'TurretBarrel',
        transform: { position: [0, 1.8, 0.5] },
        components: [{ type: 'FtMeshRenderer', props: { roughness: 0.4 } }],
      }],
    },
  });

  // 实例化两座炮塔：A 保持默认，B 覆写 fireRate=9.5
  const instA = prefabLib.instantiatePrefab(world, 'prefab_turret', { name: 'Turret_A', transform: { position: [10, 0, 0] } });
  const instB = prefabLib.instantiatePrefab(world, 'prefab_turret', { name: 'Turret_B', transform: { position: [-10, 0, 0] }, overrides: { 'TurretController.fireRate': 9.5 } });
  assert.equal(instA.ok, true);
  assert.equal(instB.ok, true);

  // 内部 barrelRef 自动重映射为各自新子物体 UUID，外部 Hero 引用保持原样！
  const ctrlA = instA.root.getComponent('TurretController');
  const ctrlB = instB.root.getComponent('TurretController');
  assert.equal(ctrlA.props.barrelRef, instA.idMap.barrel_node);
  assert.equal(ctrlB.props.barrelRef, instB.idMap.barrel_node);
  assert.notEqual(ctrlA.props.barrelRef, ctrlB.props.barrelRef);
  assert.equal(ctrlA.props.externalTarget, externalHero.id);

  // 修改 Prefab CDO：未覆写的 A 自动继承 5.0，已覆写的 B 保持 9.5
  const propRes = prefabLib.updatePrefabCdoProperty(world, 'prefab_turret', 'base', 'TurretController', 'fireRate', 5.0);
  assert.equal(propRes.ok, true);
  assert.equal(ctrlA.props.fireRate, 5.0);
  assert.equal(ctrlB.props.fireRate, 9.5);

  // Apply B 的覆写回 Prefab：A 自动同步为 9.5，B 清除覆写标记
  const applyRes = prefabLib.applyOverrideToPrefab(world, instB.root, 'TurretController', 'fireRate');
  assert.equal(applyRes.ok, true);
  assert.equal(ctrlA.props.fireRate, 9.5);
  assert.equal(Object.keys(instB.root.prefabLink.overrides).length, 0);

  // 再次修改 B 后 Revert 回 CDO 9.5
  ctrlB.setProp('fireRate', 14.0);
  prefabLib.recordPropertyOverride(instB.root, 'TurretController', 'fireRate', 14.0);
  const revRes = prefabLib.revertOverride(instB.root, 'TurretController', 'fireRate');
  assert.equal(revRes.ok, true);
  assert.equal(ctrlB.props.fireRate, 9.5);
  world.dispose();
});

test('D129-05: FtSceneSerializer 100% 双向无损 JSON 往返 + 乱序跨对象 objectRef + SchemaMigration', () => {
  const registry = createFtComponentRegistry();
  registry.register(defineComponentSchema({
    type: 'DoorLink',
    fields: { switchRef: { type: FT_FIELD_TYPES.OBJECT_REF, default: null }, speed: { type: FT_FIELD_TYPES.NUMBER, default: 1.5 } },
  }));
  const prefabLib = createFtPrefabLibrary({ registry });
  const worldA = createFtSceneGraphWorld({ worldName: 'OutpostAlpha' });
  const door = worldA.createGameObject({ id: 'go_door_1', name: 'VaultDoor', editorFolderPath: 'Doors', tags: ['Interactable.Door'], position: [3, 0, -5] });
  const sw = worldA.createGameObject({ id: 'go_switch_1', name: 'WallSwitch', parent: door, position: [1, 1.2, 0] });
  door.addComponent(registry.instantiate('DoorLink', { switchRef: sw.id, speed: 4.25 }).component);

  const docJson = JSON.stringify(serializeWorld(worldA, { registry, prefabLibrary: prefabLib }));
  const parsed = JSON.parse(docJson);
  assert.equal(parsed.schemaVersion, FT_SCENE_DOCUMENT_VERSION);

  const migrations = createFtSceneMigrationRegistry();
  migrations.registerMigration(0, (oldDoc) => ({ ...oldDoc, schemaVersion: 1, worldName: `${oldDoc.worldName}_migrated` }));

  const worldB = deserializeWorld({ ...parsed, schemaVersion: 0 }, { registry, prefabLibrary: prefabLib, migrations });
  assert.equal(worldB.worldName, 'OutpostAlpha_migrated');
  const doorB = worldB.findById('go_door_1');
  const swB = worldB.findById('go_switch_1');
  assert.ok(doorB && swB);
  assert.equal(doorB.editorFolderPath, 'Doors');
  assert.equal(doorB.hasTag('Interactable.Door'), true);
  assert.equal(doorB.getComponent('DoorLink').props.switchRef, 'go_switch_1');
  assert.equal(doorB.getComponent('DoorLink').props.speed, 4.25);
  assert.equal(swB.transform.parent.gameObject.id, 'go_door_1');

  worldA.dispose();
  worldB.dispose();
});

test('D129-06: FtSceneTransactionBus 全 12 指令 + batch 原子回滚 + Undo/Redo 精确还原 + Token 紧凑 Agent 快照', () => {
  const registry = createFtComponentRegistry();
  const prefabLib = createFtPrefabLibrary({ registry });
  prefabLib.registerPrefab({
    prefabId: 'crate_pf',
    root: { localId: 'r', name: 'SupplyCrate', components: [{ type: 'FtMeshRenderer', props: { roughness: 0.7 } }] },
  });
  const world = createFtSceneGraphWorld({ worldName: 'TxTestWorld' });
  const bus = createFtSceneTransactionBus({ world, registry, prefabLibrary: prefabLib });
  const events = [];
  const unsub = bus.onTransaction((e) => events.push(e.kind));

  // spawn + addComponent + setProperty + setTags + setActive + reparent
  const r1 = bus.execute({ op: FT_TRANSACTION_OPS.SPAWN, id: 'go_parent', name: 'Parent', transform: { position: [1, 2, 3] } }, { source: 'agent' });
  assert.equal(r1.ok, true);
  assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.SPAWN, id: 'go_child', name: 'Child' }).ok, true);
  assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.REPARENT, id: 'go_child', newParentId: 'go_parent' }).ok, true);
  assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.SET_TAGS, id: 'go_child', tags: ['Unit.NPC.Medic'] }).ok, true);
  assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.ADD_COMPONENT, id: 'go_child', type: 'FtLightComponent', props: { intensity: 12 } }).ok, true);
  assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.SET_PROPERTY, id: 'go_child', componentType: 'FtLightComponent', field: 'intensity', value: 25 }).ok, true);
  assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.SET_ACTIVE, id: 'go_child', activeSelf: false }).ok, true);

  // 防幻觉校验
  const badField = bus.execute({ op: FT_TRANSACTION_OPS.SET_PROPERTY, id: 'go_child', componentType: 'FtLightComponent', field: 'nonExistent', value: 1 });
  assert.equal(badField.ok, false);
  assert.equal(badField.code, 'UNKNOWN_FIELD');

  // batch 原子回滚：第 2 步失败时第 1 步生成的对象必须彻底撤回
  const badBatch = bus.execute({
    op: FT_TRANSACTION_OPS.BATCH,
    commands: [
      { op: FT_TRANSACTION_OPS.SPAWN, id: 'go_temp_rollback', name: 'Temp' },
      { op: FT_TRANSACTION_OPS.SET_PROPERTY, id: 'go_missing', componentType: 'FtLightComponent', field: 'intensity', value: 5 },
    ],
  });
  assert.equal(badBatch.ok, false);
  assert.equal(world.findById('go_temp_rollback'), null, 'batch 失败必须原子回滚已执行的子步骤');

  // Prefab instantiate + setProperty + applyOverride + undo + revertOverride + removeComponent + destroy
  const pfInst = bus.execute({ op: FT_TRANSACTION_OPS.INSTANTIATE_PREFAB, prefabId: 'crate_pf', name: 'Crate_1' });
  const pfInst2 = bus.execute({ op: FT_TRANSACTION_OPS.INSTANTIATE_PREFAB, prefabId: 'crate_pf', name: 'Crate_2' });
  assert.equal(pfInst.ok && pfInst2.ok, true);
  const c1Id = pfInst.result.rootId;
  const c2Id = pfInst2.result.rootId;
  assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.SET_PROPERTY, id: c1Id, componentType: 'FtMeshRenderer', field: 'roughness', value: 0.15 }).ok, true);
  assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.APPLY_OVERRIDE, id: c1Id, componentType: 'FtMeshRenderer', field: 'roughness' }).ok, true);
  assert.equal(world.findById(c2Id).getComponent('FtMeshRenderer').props.roughness, 0.15);
  assert.equal(bus.undo().ok, true);
  assert.equal(world.findById(c2Id).getComponent('FtMeshRenderer').props.roughness, 0.7, '撤销 applyOverride 应还原其他实例');
  assert.equal(world.findById(c1Id).getComponent('FtMeshRenderer').props.roughness, 0.15, '撤销 applyOverride 应保留原实例覆写');
  assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.REVERT_OVERRIDE, id: c1Id, componentType: 'FtMeshRenderer', field: 'roughness' }).ok, true);
  assert.equal(world.findById(c1Id).getComponent('FtMeshRenderer').props.roughness, 0.7);
  assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.REMOVE_COMPONENT, id: 'go_child', type: 'FtLightComponent' }).ok, true);
  assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.DESTROY, id: 'go_parent' }).ok, true);
  assert.equal(world.findById('go_parent'), null);
  assert.equal(bus.undo().ok, true); // 恢复被销毁整棵子树
  assert.ok(world.findById('go_parent') && world.findById('go_child'));
  assert.equal(bus.redo().ok, true);
  assert.equal(world.findById('go_parent'), null);

  // Token 紧凑 Agent 快照
  const snap = bus.getAgentWorldSnapshot({ maxObjects: 1 });
  assert.equal(snap.truncated, true);
  assert.equal(snap.objects.length, 1);
  unsub();
  assert.ok(events.length > 0);
  world.dispose();
});

test('D129-07: 1,000 帧稳态步进、4 轮世界重建/销毁归零 + R1~R8 静态卫生（<=420L / 0 空 catch / 0 盘符 / 零 DOM&Three）', () => {
  for (let round = 0; round < 4; round += 1) {
    const world = createFtSceneGraphWorld();
    const go = world.createGameObject({ name: `Runner_${round}`, position: [round, 0, 0] });
    let ticks = 0;
    go.addComponent(class Counter extends FtScriptBehavior {
      static componentType = 'Counter';
      update() { ticks += 1; }
    });
    for (let f = 0; f < 1000; f += 1) {
      world.stepFixed(1 / 60);
      world.stepUpdate(1 / 60);
      world.stepLateUpdate(1 / 60);
    }
    assert.equal(ticks, 1000);
    world.dispose();
    assert.equal(world.objectCount, 0);
    assert.equal(world.transformStore.count, 0);
  }

  const sgFiles = [
    'foundation/scene-graph/FtComponentSchema.js',
    'foundation/scene-graph/FtComponentRegistry.js',
    'foundation/scene-graph/FtScriptBehavior.js',
    'foundation/scene-graph/FtPrefabAsset.js',
    'foundation/scene-graph/FtSceneSerializer.js',
    'foundation/scene-graph/FtSceneTransactionBus.js',
    'foundation/scene-graph/FtSceneTransactionOps.js',
    'foundation/scene-graph/GameObject.js',
    'foundation/scene-graph/SceneGraphWorld.js',
    'foundation/scene-graph/index.js',
  ];
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/g;
  const driveRe = /(?:^|[\s"'`(,=])[A-Za-z]:[/\\]/;
  for (const rel of sgFiles) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= 420, `${rel} 行数 ${lines}L 超出 <=420L 上限`);
    assert.equal((src.match(emptyCatchRe) || []).length, 0, `${rel} 存在空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 存在硬编码盘符`);
    assert.doesNotMatch(src, /from\s+['"]three['"]|document\.createElement|window\./, `${rel} L0 严禁依赖 Three.js 或 DOM`);
  }
});
