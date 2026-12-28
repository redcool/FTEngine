// Decision130EcsSoaBackingAndAuditFixes.test.mjs — 决策 #130 Wave 1 (T-20261228-005) 底层类 ECS 扁平 SoA 贯通 + 10,000 实体线性压测 + 审核 5 项 P1 根治回归门禁。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import {
  FT_FIELD_TYPES,
  FT_TRANSACTION_OPS,
  FtGameObject,
  FtScriptBehavior,
  FtEcsComponentPool,
  FtEcsStorage,
  createFtSceneGraphWorld,
  defineComponentSchema,
  createFtComponentRegistry,
  createFtPrefabLibrary,
  createFtSceneTransactionBus,
  parseColorToRgb01,
  rgb01ToHex,
} from '../foundation/scene-graph/index.js';
import { createFtSceneAgentToolExecutor, FT_GOM_MCP_TOOL_NAMES } from '../mcp/FtSceneAgentTools.js';
import { createFtEngineMcpHandlers } from '../editor/FtEngineMcpHandlers.js';
import { createFtEngineMcpBridge } from '../editor/FtEngineMcpBridge.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');

test('D130-01: 统一 entityId + 5 大内置组件默认 SoA 入池 + 16B 对齐缓冲 + 双向同步 + 4 轮 +0/+0', () => {
  const registry = createFtComponentRegistry();
  const builtins = ['FtMeshRenderer', 'FtRenderTrackBridgeComponent', 'FtLightComponent', 'FtCameraComponent', 'FtAudioSource'];
  for (const type of builtins) {
    assert.equal(registry.getSchema(type).storage, 'soa', `${type} 必须默认启用 storage: 'soa'`);
  }

  // 色彩编解码全 24-bit 无损校验
  const rgb = parseColorToRgb01('#38bdf8');
  assert.equal(rgb01ToHex(rgb[0], rgb[1], rgb[2]), '#38bdf8');

  const world = createFtSceneGraphWorld({ worldName: 'EcsBackingWorld' });
  assert.ok(world.ecs instanceof FtEcsStorage);

  // 独立构造的 GameObject 挂载后迁移至 world：entityId 与 transform.soaEntityId 统一且自动入池
  const standalone = new FtGameObject({ name: 'StandaloneCrate' });
  standalone.addComponent(registry.instantiate('FtMeshRenderer', { color: '#38bdf8', roughness: 0.35, assetUrl: 'crate.ftvm' }).component);
  world.addGameObject(standalone);
  assert.equal(standalone.entityId, standalone.transform.soaEntityId);
  assert.equal(world.findByEntityId(standalone.entityId), standalone);

  const meshPool = world.ecs.getPool('FtMeshRenderer');
  assert.ok(meshPool instanceof FtEcsComponentPool);
  assert.equal(meshPool.count, 1);
  assert.equal(world.ecs.hasBit(standalone.entityId, 'Transform'), true);
  assert.equal(world.ecs.hasBit(standalone.entityId, 'FtMeshRenderer'), true);

  // 16B 对齐底层 ArrayBuffer 校验
  for (const field of ['roughness', 'metallic', 'color', 'materialId', 'castShadow']) {
    const buf = world.ecs.getBackingBuffer('FtMeshRenderer', field);
    assert.equal(buf.byteLength % 16, 0, `FtMeshRenderer.${field} 必须 16B 对齐`);
  }

  // GO -> SoA 同步（setProp & props 赋值 & 事务总线）
  const meshComp = standalone.getComponent('FtMeshRenderer');
  const bus = createFtSceneTransactionBus({ world, registry });
  assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.SET_PROPERTY, id: standalone.id, componentType: 'FtMeshRenderer', field: 'roughness', value: 0.25 }).ok, true);
  const d0 = meshPool.getDenseIndex(standalone.entityId);
  const roughArr = world.ecs.getFieldArray('FtMeshRenderer', 'roughness');
  assert.ok(Math.abs(roughArr[d0] - 0.25) < 1e-6);
  assert.equal(meshComp.props.roughness, 0.25);

  // SoA -> GO 同步（直接改底层 Float32Array，上层 comp.props 立即读取最新值）
  roughArr[d0] = 0.75;
  assert.equal(meshComp.props.roughness, 0.75);
  assert.equal(meshComp.getProp('roughness'), 0.75);

  // 验证 enum / boolean / u32 cullingMask / ref 数组 swap-remove 同步紧凑
  const b1 = world.createGameObject({ name: 'Bridge1' });
  const b2 = world.createGameObject({ name: 'Bridge2' });
  b1.addComponent(registry.instantiate('FtRenderTrackBridgeComponent', { track: 'ft_vm', assetRef: 'rock_a.ftvm', cullingMask: 4294967295 }).component);
  b2.addComponent(registry.instantiate('FtRenderTrackBridgeComponent', { track: 'ft_instance', assetRef: 'tree_b.ftvm', cullingMask: 15 }).component);
  const bridgePool = world.ecs.getPool('FtRenderTrackBridgeComponent');
  assert.equal(bridgePool.count, 2);
  assert.equal(b1.getComponent('FtRenderTrackBridgeComponent').props.cullingMask, 4294967295);
  b1.destroy(); // 触发中间槽位 swap-remove：b2 搬迁至 denseIndex 0，refArray 与 numericArray 同步对齐
  assert.equal(bridgePool.count, 1);
  assert.equal(bridgePool.getDenseIndex(b2.entityId), 0);
  assert.equal(bridgePool.getField(b2.entityId, 'assetRef'), 'tree_b.ftvm');
  assert.equal(bridgePool.getField(b2.entityId, 'track'), 'ft_instance');
  assert.equal(b2.getComponent('FtRenderTrackBridgeComponent').props.assetRef, 'tree_b.ftvm');

  // 其余内置组件入池 + 4 轮创建/销毁严格 +0/+0
  standalone.destroy();
  b2.destroy();
  assert.equal(meshPool.count, 0);
  assert.equal(bridgePool.count, 0);

  for (let round = 0; round < 4; round += 1) {
    const objs = [];
    for (let i = 0; i < 12; i += 1) {
      const go = world.createGameObject({ name: `R${round}_${i}` });
      go.addComponent(registry.instantiate('FtMeshRenderer', { color: '#ff8833' }).component);
      go.addComponent(registry.instantiate('FtLightComponent', { lightType: 'spot', intensity: 14 }).component);
      go.addComponent(registry.instantiate('FtCameraComponent', { projection: 'orthographic' }).component);
      go.addComponent(registry.instantiate('FtAudioSource', { clipRef: `sfx_${i}.ftaud`, loop: true }).component);
      objs.push(go);
    }
    assert.equal(world.ecs.getPool('FtMeshRenderer').count, 12);
    assert.equal(world.ecs.getPool('FtLightComponent').count, 12);
    assert.equal(world.ecs.getPool('FtCameraComponent').count, 12);
    assert.equal(world.ecs.getPool('FtAudioSource').count, 12);
    for (const go of objs) go.destroy();
    for (const type of ['FtMeshRenderer', 'FtLightComponent', 'FtCameraComponent', 'FtAudioSource']) {
      assert.equal(world.ecs.getPool(type).count, 0, `第 ${round + 1} 轮销毁后 ${type} 必须严格归零`);
    }
    assert.equal(world.transformStore.count, 0);
  }
  world.dispose();
});

test('D130-02: 10,000 实体扁平 SoA 线性压测（world.ecs.query 全命中 + 零 GC 复用缓冲 + 1,000 帧稳态）', () => {
  const registry = createFtComponentRegistry();
  const world = createFtSceneGraphWorld({ initialTransformCapacity: 1024 });
  const meshSchema = registry.getSchema('FtMeshRenderer');
  const meshPool = world.ecs.getOrCreatePool(meshSchema, { initialCapacity: 1024 });

  const N = 10000;
  const eids = new Uint32Array(N);
  for (let i = 0; i < N; i += 1) {
    const eid = world.transformStore.allocateEntity();
    world.transformStore.setLocalPosition(eid, i * 0.5, 0, (i % 100) * 1.2);
    world.ecs.markTransform(eid, true);
    world.ecs.allocate('FtMeshRenderer', eid, null, meshSchema);
    const d = meshPool.getDenseIndex(eid);
    meshPool.getFieldArray('roughness')[d] = (i % 100) / 100;
    eids[i] = eid;
  }
  world.flushTransforms();

  const worldPosArr = world.transformStore.getFieldArray('worldPosition');
  const roughArr = meshPool.getFieldArray('roughness');
  let firstDenseRef = null;
  let firstPoolsRef = null;
  let sumX = 0;
  let sumRough = 0;

  const t0 = performance.now();
  const hitCount = world.ecs.query(['Transform', 'FtMeshRenderer'], (_eid, denseIndices, pools) => {
    if (firstDenseRef === null) { firstDenseRef = denseIndices; firstPoolsRef = pools; }
    else { assert.equal(denseIndices, firstDenseRef); assert.equal(pools, firstPoolsRef); }
    const td = denseIndices[0];
    const md = denseIndices[1];
    sumX += worldPosArr[td * 3];
    sumRough += roughArr[md];
  });
  const elapsedMs = performance.now() - t0;

  assert.equal(hitCount, N, '10,000 实体联合查询必须 100% 命中');
  assert.ok(sumX > 0 && sumRough > 0);
  assert.ok(elapsedMs < 250, `10,000 实体扁平数组线性扫描耗时异常偏高：${elapsedMs.toFixed(2)}ms`);

  // 1,000 帧稳态步进零泄漏
  for (let f = 0; f < 1000; f += 1) world.stepUpdate(1 / 60);

  // 全部释放并验证归零
  for (let i = 0; i < N; i += 1) {
    world.ecs.freeEntity(eids[i]);
    world.transformStore.free(eids[i]);
  }
  assert.equal(meshPool.count, 0);
  assert.equal(world.transformStore.count, 0);
  world.dispose();
});

test('D130-03 [P1-1]: Component.setEnabled(false -> true) 必须标脏 world 缓存，确保初始禁用或复启组件正常执行 start/update', () => {
  const world = createFtSceneGraphWorld();
  const go = world.createGameObject({ name: 'ToggleActor' });
  let startCount = 0;
  let updateCount = 0;

  class LazyScript extends FtScriptBehavior {
    static componentType = 'LazyScript';
    start() { startCount += 1; }
    update() { updateCount += 1; }
  }

  // 1) 初始 enabled: false
  const comp = go.addComponent(LazyScript, { enabled: false });
  world.stepUpdate(0.016);
  assert.equal(startCount, 0);
  assert.equal(updateCount, 0);

  // 2) 运行期 setEnabled(true) 必须立即进入活跃缓冲并执行 start + update
  comp.setEnabled(true);
  world.stepUpdate(0.016);
  assert.equal(startCount, 1, 'setEnabled(true) 后必须触发 start()');
  assert.equal(updateCount, 1, 'setEnabled(true) 后必须触发 update()');

  // 3) 停用再复启同样必须生效
  comp.setEnabled(false);
  world.stepUpdate(0.016);
  assert.equal(updateCount, 1);
  comp.setEnabled(true);
  world.stepUpdate(0.016);
  assert.equal(updateCount, 2, '停用后再启用必须恢复 update()');
  world.dispose();
});

test('D130-04 [P1-2]: 嵌套子 Prefab 必须使用独立局部 idMap，绝不覆盖外层同名的 "root" 键', () => {
  const registry = createFtComponentRegistry();
  registry.register(defineComponentSchema({
    type: 'LinkRefComp',
    fields: { ownerRef: { type: FT_FIELD_TYPES.OBJECT_REF, default: null }, slotRef: { type: FT_FIELD_TYPES.OBJECT_REF, default: null } },
  }));
  const prefabLib = createFtPrefabLibrary({ registry });
  const world = createFtSceneGraphWorld();

  // 内层子 Prefab：localId 同样叫 "root"，子物体 emitter 的 ownerRef 指向内层 "root"
  prefabLib.registerPrefab({
    prefabId: 'inner_emitter_pf',
    root: {
      localId: 'root',
      name: 'InnerRoot',
      children: [{
        localId: 'emitter',
        name: 'InnerEmitter',
        components: [{ type: 'LinkRefComp', props: { ownerRef: 'root' } }],
      }],
    },
  });

  // 外层 Prefab：localId 也叫 "root"，包含一个嵌套子 Prefab 槽位，以及一个外层子物体 sensor 指向外层 "root" 和槽位 "sub_slot"
  prefabLib.registerPrefab({
    prefabId: 'outer_turret_pf',
    root: {
      localId: 'root',
      name: 'OuterRoot',
      children: [
        { localId: 'sub_slot', name: 'MountedInner', nestedPrefabId: 'inner_emitter_pf' },
        { localId: 'sensor', name: 'OuterSensor', components: [{ type: 'LinkRefComp', props: { ownerRef: 'root', slotRef: 'sub_slot' } }] },
      ],
    },
  });

  const res = prefabLib.instantiatePrefab(world, 'outer_turret_pf');
  assert.equal(res.ok, true);
  const outerRoot = res.root;
  const mountedInner = world.findById(res.idMap.sub_slot);
  const outerSensor = world.findById(res.idMap.sensor);
  const innerEmitter = mountedInner.transform.children[0].gameObject;

  assert.equal(res.idMap.root, outerRoot.id, '外层 idMap["root"] 绝不可被内层嵌套 Prefab 覆盖');
  assert.equal(outerSensor.getComponent('LinkRefComp').props.ownerRef, outerRoot.id, '外层 sensor.ownerRef 必须指向外层 OuterRoot');
  assert.equal(outerSensor.getComponent('LinkRefComp').props.slotRef, mountedInner.id, '外层 sensor.slotRef 必须指向内层根 MountedInner');
  assert.equal(innerEmitter.getComponent('LinkRefComp').props.ownerRef, mountedInner.id, '内层 emitter.ownerRef 必须指向内层根 MountedInner');
  assert.equal(mountedInner.prefabLink.localNodeId, 'root', '嵌套子 Prefab 根须保留自身 localNodeId 以便后续 Revert/Apply');
  world.dispose();
});

test('D130-05 [P1-3]: APPLY_OVERRIDE 对继承 Schema 默认值的字段执行 undo() 不撞 undefined 校验并无损还原全场', () => {
  const registry = createFtComponentRegistry();
  const prefabLib = createFtPrefabLibrary({ registry });
  // 注意：CDO 的 FtMeshRenderer.props 故意不显式写 roughness（继承 Schema 默认值 0.65）
  prefabLib.registerPrefab({
    prefabId: 'barrel_pf',
    root: { localId: 'root', name: 'Barrel', components: [{ type: 'FtMeshRenderer', props: { color: '#aa6633' } }] },
  });
  const world = createFtSceneGraphWorld();
  const bus = createFtSceneTransactionBus({ world, registry, prefabLibrary: prefabLib });

  const b1 = bus.execute({ op: FT_TRANSACTION_OPS.INSTANTIATE_PREFAB, prefabId: 'barrel_pf', name: 'Barrel_1' }).result.rootId;
  const b2 = bus.execute({ op: FT_TRANSACTION_OPS.INSTANTIATE_PREFAB, prefabId: 'barrel_pf', name: 'Barrel_2' }).result.rootId;
  assert.equal(world.findById(b1).getComponent('FtMeshRenderer').props.roughness, 0.65);
  assert.equal(world.findById(b2).getComponent('FtMeshRenderer').props.roughness, 0.65);

  // b1 覆写 roughness=0.2 并 Apply 回 Prefab，全场 b2 同步变成 0.2
  assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.SET_PROPERTY, id: b1, componentType: 'FtMeshRenderer', field: 'roughness', value: 0.2 }).ok, true);
  assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.APPLY_OVERRIDE, id: b1, componentType: 'FtMeshRenderer', field: 'roughness' }).ok, true);
  assert.equal(world.findById(b2).getComponent('FtMeshRenderer').props.roughness, 0.2);

  // 撤销 APPLY_OVERRIDE：必须无损还原 CDO 继承态与 b2=0.65，同时保留 b1 的覆写 0.2！
  assert.equal(bus.undo().ok, true);
  assert.equal(world.findById(b2).getComponent('FtMeshRenderer').props.roughness, 0.65, 'undo 后未覆写实例必须回到 Schema 默认值 0.65');
  assert.equal(world.findById(b1).getComponent('FtMeshRenderer').props.roughness, 0.2, 'undo 后原实例覆写值应保留');
  assert.equal(Object.prototype.hasOwnProperty.call(prefabLib.getPrefab('barrel_pf').root.components[0].props, 'roughness'), false, 'CDO 应恢复为未显式写入的继承默认态');
  world.dispose();
});

test('D130-06 [P1-4]: SPAWN 无 registry 诚实报错 + ADD_COMPONENT 撤销精确删除新增实例 + REMOVE_COMPONENT 无 registry 兜底恢复', () => {
  const worldNoReg = createFtSceneGraphWorld();
  const busNoReg = createFtSceneTransactionBus({ world: worldNoReg });

  // 1) SPAWN 带非空 components 但未绑定 registry：必须返回 NO_REGISTRY 且不留幽灵实体
  const badSpawn = busNoReg.execute({ op: FT_TRANSACTION_OPS.SPAWN, name: 'Ghost', components: [{ type: 'FtMeshRenderer' }] });
  assert.equal(badSpawn.ok, false);
  assert.equal(badSpawn.code, 'NO_REGISTRY');
  assert.equal(worldNoReg.objectCount, 0);

  // 2) REMOVE_COMPONENT 在无 registry 下的 undo() 兜底经 FtDataComponent 恢复
  const plainGo = worldNoReg.createGameObject({ id: 'go_plain', name: 'Plain' });
  plainGo.addComponent(new FtScriptBehavior({ componentType: 'LegacyTag', props: { power: 77 } }));
  assert.equal(busNoReg.execute({ op: FT_TRANSACTION_OPS.REMOVE_COMPONENT, id: 'go_plain', type: 'LegacyTag' }).ok, true);
  assert.equal(plainGo.getComponent('LegacyTag'), null);
  assert.equal(busNoReg.undo().ok, true);
  assert.equal(plainGo.getComponent('LegacyTag')?.props?.power, 77);
  worldNoReg.dispose();

  // 3) ADD_COMPONENT 同类型重复挂载时，undo() 仅删除本次新增实例，绝不误删旧实例
  const registry = createFtComponentRegistry();
  registry.register(defineComponentSchema({ type: 'BuffTag', fields: { label: { type: FT_FIELD_TYPES.STRING, default: 'base' } } }));
  const world = createFtSceneGraphWorld();
  const bus = createFtSceneTransactionBus({ world, registry });
  const hero = world.createGameObject({ id: 'go_hero', name: 'Hero' });
  const firstBuff = registry.instantiate('BuffTag', { label: 'KEEP_ME' }).component;
  hero.addComponent(firstBuff);

  assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.ADD_COMPONENT, id: 'go_hero', type: 'BuffTag', props: { label: 'NEW_TEMP' } }).ok, true);
  assert.equal(hero.getComponents('BuffTag').length, 2);
  assert.equal(bus.undo().ok, true);
  const remain = hero.getComponents('BuffTag');
  assert.equal(remain.length, 1);
  assert.equal(remain[0], firstBuff, 'ADD_COMPONENT undo 绝不可误删同名旧组件实例');
  assert.equal(remain[0].props.label, 'KEEP_ME');
  assert.equal(bus.redo().ok, true);
  assert.equal(hero.getComponents('BuffTag').length, 2);
  assert.equal(bus.undo().ok, true);
  assert.equal(hero.getComponents('BuffTag')[0], firstBuff);
  world.dispose();
});

test('D130-07 [P1-5]: FtEngineMcpServer 清零死代码 + 浏览器端 FtEngineMcpHandlers 真实路由全部 5 项 ftengine.gom.* 工具', () => {
  // 静态核查 FtEngineMcpServer.js 中 FT_GOM_MCP_TOOL_NAME_SET.has 仅在非 HEALTH 主路由出现 1 次
  const srvSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'mcp', 'FtEngineMcpServer.js'), 'utf8');
  const gomMatches = srvSrc.match(/FT_GOM_MCP_TOOL_NAME_SET\.has/g) || [];
  assert.equal(gomMatches.length, 1, 'FtEngineMcpServer.js 不得残留 HEALTH 分支内的不可达死代码');

  const registry = createFtComponentRegistry();
  class PatrolV1 extends FtScriptBehavior { static componentType = 'PatrolScript'; static schema = defineComponentSchema({ type: 'PatrolScript', fields: { speed: { type: FT_FIELD_TYPES.NUMBER, default: 2 } } }); }
  class PatrolV2 extends FtScriptBehavior { static componentType = 'PatrolScript'; static schema = PatrolV1.schema; }
  registry.register(PatrolV1);

  const prefabLibrary = createFtPrefabLibrary({ registry });
  prefabLibrary.registerPrefab({ prefabId: 'sentry_pf', root: { localId: 'root', name: 'Sentry', components: [{ type: 'PatrolScript', props: { speed: 5 } }] } });
  const world = createFtSceneGraphWorld({ worldName: 'BrowserMcpWorld' });
  const bus = createFtSceneTransactionBus({ world, registry, prefabLibrary });
  const gomExecutor = createFtSceneAgentToolExecutor({ world, registry, prefabLibrary, bus, scriptVariants: { PatrolV2 } });

  let renders = 0;
  const handlers = createFtEngineMcpHandlers({ gomExecutor, renderOnce: () => { renders += 1; } });

  // 逐一验证 5 项 GOM 工具在浏览器端真实路由通过
  const sList = handlers.execute(FT_GOM_MCP_TOOL_NAMES.GOM_SCHEMA_LIST, {});
  assert.equal(sList.ok, true);
  assert.ok(sList.schemas.some((s) => s.type === 'FtMeshRenderer'));

  const pfRes = handlers.execute(FT_GOM_MCP_TOOL_NAMES.GOM_PREFAB_INSTANTIATE, { prefabId: 'sentry_pf', name: 'Sentry_01' });
  assert.equal(pfRes.ok, true);

  const txRes = handlers.execute(FT_GOM_MCP_TOOL_NAMES.GOM_TRANSACT, {
    command: { op: FT_TRANSACTION_OPS.SET_PROPERTY, id: pfRes.result.rootId, componentType: 'PatrolScript', field: 'speed', value: 11 },
  });
  assert.equal(txRes.ok, true);

  const swapRes = handlers.execute(FT_GOM_MCP_TOOL_NAMES.GOM_SCRIPT_HOTSWAP, { componentType: 'PatrolScript', variantId: 'PatrolV2' });
  assert.equal(swapRes.ok, true);
  assert.equal(swapRes.swappedCount, 1);

  const snap = handlers.execute(FT_GOM_MCP_TOOL_NAMES.GOM_SNAPSHOT, {});
  assert.equal(snap.ok, true);
  assert.equal(snap.snapshot.objectCount, 1);
  assert.ok(renders >= 3, '变更类 GOM 工具必须触发 renderOnce 刷新视口');

  // 通过 FtEngineMcpBridge.executeLocal 透传验证
  const bridge = createFtEngineMcpBridge({ gomExecutor, autoConnect: false });
  assert.equal(bridge.executeLocal(FT_GOM_MCP_TOOL_NAMES.GOM_SNAPSHOT, {}).snapshot.objectCount, 1);
  bridge.dispose();

  // 未传 gomExecutor 时显式抛出清晰错误
  const bareHandlers = createFtEngineMcpHandlers({});
  assert.throws(() => bareHandlers.execute(FT_GOM_MCP_TOOL_NAMES.GOM_SNAPSHOT, {}), /NO_GOM_EXECUTOR/);
  world.dispose();
});

test('D130-08: 决策 #130 Wave 1 静态卫生门禁（<=420L / 0 空 catch / 0 盘符 / L0 零 DOM&Three / DESIGN v1.1）', () => {
  const caps = [
    ['foundation/scene-graph/FtEcsComponentPool.js', 380],
    ['foundation/scene-graph/Component.js', 130],
    ['foundation/scene-graph/GameObject.js', 270],
    ['foundation/scene-graph/SceneGraphWorld.js', 420],
    ['foundation/scene-graph/FtComponentSchema.js', 310],
    ['foundation/scene-graph/FtComponentRegistry.js', 250],
    ['foundation/scene-graph/FtScriptBehavior.js', 350],
    ['foundation/scene-graph/FtPrefabAsset.js', 400],
    ['foundation/scene-graph/FtSceneTransactionOps.js', 350],
    ['mcp/FtEngineMcpServer.js', 260],
    ['editor/FtEngineMcpHandlers.js', 250],
  ];
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/g;
  const driveRe = /(?:^|[\s"'`(,=])[A-Za-z]:[/\\]/;

  for (const [rel, cap] of caps) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines}L 超出上限 ${cap}L`);
    assert.equal((src.match(emptyCatchRe) || []).length, 0, `${rel} 存在空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 存在 Windows 盘符`);
    if (rel.startsWith('foundation/')) {
      assert.doesNotMatch(src, /\bdocument\.|\bwindow\.|from\s+['"]three['"]/, `${rel} 违背 L0 零 DOM/Three 铁律`);
    }
  }

  const docSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'docs', 'architecture', 'FtGameObject_Component_ScriptBehavior_数据驱动与Agent可控架构设计案.md'), 'utf8');
  assert.match(docSrc, /DESIGN-ENG-GOM-001 v1\.1/);
  assert.match(docSrc, /FtEcsComponentPool/);
  assert.equal(driveRe.test(docSrc), false, 'DESIGN-ENG-GOM-001 v1.1 不得包含 Windows 盘符');
});
