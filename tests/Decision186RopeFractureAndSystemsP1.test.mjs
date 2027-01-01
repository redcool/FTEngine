// Decision186RopeFractureAndSystemsP1.test.mjs — 决策 #186 Wave 1B 空 catch 清零 + 胖文件瘦身回归 + XPBD 绳索与结构破碎专项单测（<=240L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createPhysicsWorld, createForceFieldSystem,
  FT_ROPE_STATS_SCHEMA, createFtRopeAndCableSystem,
  FT_FRACTURE_STATES, FT_FRACTURE_STATS_SCHEMA, createFtDestructibleFractureSystem,
} from '../physics/index.js';
import { createFtParticlePhysicsStepper } from '../foundation/physics-core/FtParticlePhysicsStepper.js';
import { createLocalStorageAdapter, createSaveSystem } from '../world/index.js';
import { createManualInputSource, createEntityControlRouter, packInputCommandToBytes, unpackInputCommandFromBytes } from '../input/InputSourceAdapter.js';
import { createSpatialAudioEngine, computeDistanceAttenuation } from '../audio/SpatialAudioEngine.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('D186-01: XPBD 1D 绳索系统（双端动态锚定、绞盘收放、风场重力、超张力拉断分离、粒子步进器桥与 ±100m 漂移）', () => {
  const brokenEvents = [];
  const ropes = createFtRopeAndCableSystem({
    gravity: [0, -9.81, 0], wind: [0, 0, 8], groundY: 0, substeps: 6,
    onBreak: (ev) => brokenEvents.push(ev),
  });

  // 1. 双端锚定拖车索 + 重力自然下垂 + 风场侧偏 + 绞盘收短拉紧
  let truckPos = [6, 3, 0];
  const towId = ropes.createRope({
    id: 'tow_cable', start: [0, 3, 0], end: truckPos, nodeCount: 10, length: 7.5,
    minLength: 2.0, maxLength: 14.0, breakTension: 2500, anchorStart: true, anchorEnd: () => truckPos,
  });
  for (let i = 0; i < 40; i += 1) ropes.step(1 / 60);
  const sagged = ropes.getRopeState(towId);
  assert.ok(sagged.nodes[5][1] < 2.8, '中间节点应在重力作用下自然下垂');
  assert.ok(sagged.nodes[5][2] > 0.02, '侧风应使中间节点沿 +Z 偏移');

  // 绞盘收绳至 6.0m：中间节点抬升且末端出现真实拉力反馈
  ropes.setWinchLength(towId, 6.0, { immediate: true });
  for (let i = 0; i < 20; i += 1) ropes.step(1 / 60);
  const tightened = ropes.getRopeState(towId);
  assert.equal(tightened.currentLength, 6.0);
  assert.ok(tightened.nodes[5][1] > sagged.nodes[5][1], '绞盘收短后绳索中段应明显拉紧抬升');
  const forces = ropes.getEndReactionForces(towId);
  assert.ok(Math.hypot(...forces.startForce) > 0 && Math.hypot(...forces.endForce) > 0, '绷紧拖车索应产生非零双端反作用拉力');

  // 2. 强行拉超 breakTension -> 精确拉断分离且无 NaN
  truckPos = [12, 3, 0];
  for (let i = 0; i < 10; i += 1) ropes.step(1 / 60);
  const snapped = ropes.getRopeState(towId);
  assert.equal(snapped.broken, true, '超过 breakTension 必须触发拉断分离');
  assert.equal(brokenEvents.length, 1);
  assert.ok(snapped.nodes.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2])));

  // 3. 可选挂载至 FtParticlePhysicsStepper + ±100m 原点漂移
  const stepper = createFtParticlePhysicsStepper({ capacity: 32, gravity: [0, 0, 0] });
  const pIndices = [];
  for (let i = 0; i < 4; i += 1) pIndices.push(stepper.addParticle({ x: i, y: 2, z: 0 }));
  const syncRope = ropes.createRope({ start: [0, 2, 0], end: [3, 2, 0], nodeCount: 4, anchorStart: true, anchorEnd: false });
  assert.equal(ropes.bindParticleStepper(syncRope, stepper, pIndices), true);
  ropes.step(1 / 60);
  assert.ok(Math.abs(stepper.getSoaBuffers().posInvMass[pIndices[3] * 4 + 1] - ropes.getRopeState(syncRope).nodes[3][1]) < 1e-4);

  const beforeShift = ropes.getRopeState(syncRope).nodes[0][0];
  ropes.applyOriginShift(100, 0, -100);
  assert.ok(Math.abs(ropes.getRopeState(syncRope).nodes[0][0] - (beforeShift + 100)) < 1e-4);
  assert.equal(ropes.getStatsSnapshot().schema, FT_ROPE_STATS_SCHEMA);
  assert.equal(ropes.getStatsSnapshot().totalBreaks, 1);
  ropes.dispose(); stepper.dispose();
});

test('D186-02: 预断裂结构破碎物理（阈值破碎 -> 碎片飞散 + 粒子刚体簇 + 声学回调 -> 自动 SLEEPING_BAKED 休眠回收与 ±100m 漂移）', () => {
  const world = createPhysicsWorld();
  const forceFields = createForceFieldSystem();
  const stepper = createFtParticlePhysicsStepper({ capacity: 64, gravity: [0, -9.81, 0], groundY: 0 });
  const fractureEvents = [], bakedEvents = [];

  const fractureSys = createFtDestructibleFractureSystem({
    maxFragments: 64, gravity: [0, -9.81, 0], groundY: 0, sleepSpeedThreshold: 0.2, sleepDelaySeconds: 0.2,
    physicsWorld: world, forceFieldSystem: forceFields, particleStepper: stepper,
    onFracture: (ev) => fractureEvents.push(ev),
    onSleepBaked: (ev) => bakedEvents.push(ev),
  });

  fractureSys.registerDestructible({
    id: 'concrete_pillar', position: [0, 1.2, 0], halfExtents: [0.8, 1.2, 0.8],
    materialId: 'concrete', fractureImpulseThreshold: 35, fragmentCount: 10, shardSpreadSpeed: 4.5,
  });
  assert.equal(world.listStaticColliders().length, 1, '完整态应注册静态代理碰撞体');
  assert.equal(fractureSys.getStructureState('concrete_pillar').state, FT_FRACTURE_STATES.INTACT);

  // 1. 低于阈值的轻微碰撞不破碎，超过阈值的爆炸立即触发破碎并移除静态代理 + 注入粒子刚体簇
  const lightHit = fractureSys.applyImpact({ structureId: 'concrete_pillar', impulse: 12 });
  assert.equal(lightHit.fractured, false);
  const exploded = fractureSys.applyExplosion({ position: [0, 1, 1], radius: 8, strength: 70 });
  assert.equal(exploded.length, 1);
  assert.equal(fractureEvents.length, 1);
  assert.equal(fractureEvents[0].fragmentCount, 10);
  assert.equal(world.listStaticColliders().length, 0, '破碎后完整态静态代理碰撞体必须移除');
  assert.ok(fractureSys.getStructureState('concrete_pillar').particleBodyIds.length >= 1, '应向粒子步进器注入 Shape-Matching 刚体簇');
  assert.equal(fractureSys.getStatsSnapshot().activeFragmentCount, 10);

  // 2. 步进至全部碎片落地静止 -> 自动转入 SLEEPING_BAKED 休眠烘焙回收活跃预算（step=0 开销）
  for (let i = 0; i < 240 && bakedEvents.length === 0; i += 1) fractureSys.step(1 / 60);
  assert.equal(bakedEvents.length, 1, '碎片静止后应自动进入 SLEEPING_BAKED');
  assert.equal(fractureSys.getStructureState('concrete_pillar').state, FT_FRACTURE_STATES.SLEEPING_BAKED);
  assert.equal(fractureSys.getStatsSnapshot().activeFragmentCount, 0);
  assert.equal(fractureSys.getStatsSnapshot().sleepingBakedFragmentCount, 10);
  assert.equal(fractureSys.step(1 / 60).steppedShards, 0, '休眠烘焙态步进应 0 活跃开销跳过');

  // 3. ±100m 原点漂移精确同步 + 统计契约校验
  const slot0Before = fractureSys.getFragmentPose(fractureEvents[0].fragmentSlots[0]).position[0];
  fractureSys.applyOriginShift(100, 0, -100);
  const slot0After = fractureSys.getFragmentPose(fractureEvents[0].fragmentSlots[0]).position[0];
  assert.ok(Math.abs(slot0After - (slot0Before + 100)) < 1e-4);
  assert.equal(fractureSys.getStatsSnapshot().schema, FT_FRACTURE_STATS_SCHEMA);

  fractureSys.dispose(); stepper.dispose(); forceFields.dispose(); world.dispose();
});

test('D186-03: 7 大非图形域 EMPTY_CATCH===0（显式降级观测）+ 胖文件瘦身 <=340L 零回归 + 4 轮 +0/+0 门禁', async () => {
  // 1. 存档存储降级与隔离写失败显式可观测（R8 零吞错）
  const brokenStorage = {
    get length() { throw new Error('storage_locked'); },
    getItem() { throw new Error('read_denied'); },
    setItem() { throw new Error('quota_full'); },
    removeItem() { throw new Error('remove_denied'); },
    key() { throw new Error('key_denied'); },
  };
  const lsAdapter = createLocalStorageAdapter({ storageObj: brokenStorage });
  await lsAdapter.removeItem('k1');
  await lsAdapter.listKeys('ft_');
  assert.ok(lsAdapter.getDiagnostics().fallbackCount >= 2 && lsAdapter.getDiagnostics().lastFallbackReason.includes('storage_locked'));

  const saveSys = createSaveSystem({
    namespace: 'r8_test',
    storageAdapter: {
      name: 'failing',
      async getItem() { return '{corrupted'; },
      async setItem() { throw new Error('disk_readonly'); },
      async removeItem() { return true; },
      async listKeys() { return []; },
    },
  });
  await saveSys.loadSlot('slot_0');
  assert.equal(saveSys.getDiagnostics().quarantineWriteFailureCount, 1);
  assert.equal(saveSys.getDiagnostics().lastQuarantineWriteError, 'disk_readonly');
  saveSys.dispose();

  // 2. 4 轮创建/销毁 +0/+0 验证（瘦身后 InputSourceAdapter + SpatialAudioEngine + Rope + Fracture）
  for (let round = 0; round < 4; round += 1) {
    const src = createManualInputSource({ slotId: 'p0' });
    src.setMoveAxis(0.5, 0.5);
    const bytes = packInputCommandToBytes(src.sample({ tick: 1 }));
    assert.equal(unpackInputCommandFromBytes(bytes).tick, 1);
    const router = createEntityControlRouter();
    router.registerEntity('hero'); router.bindSlotToSource('p0', src);
    assert.equal(router.assignSlotToEntity('p0', 'hero', { nowSeconds: 1 }).ok, true);

    assert.ok(computeDistanceAttenuation(5) > 0 && computeDistanceAttenuation(100) === 0);
    const audio = createSpatialAudioEngine({ maxActiveVoices: 8 });
    audio.playSpatialVoice({ id: 'v1', x: 3, y: 0, z: 0 });
    assert.equal(audio.update(1 / 60).activeVoices.length, 1);
    audio.dispose();

    const ropeSys = createFtRopeAndCableSystem();
    ropeSys.createRope({ start: [0, 2, 0], end: [2, 2, 0] });
    ropeSys.step(1 / 60); ropeSys.dispose();
    const fracSys = createFtDestructibleFractureSystem({ maxFragments: 32 });
    fracSys.registerDestructible({ id: 'box', fragmentCount: 4 });
    fracSys.applyImpact({ structureId: 'box', impulse: 80 });
    fracSys.step(1 / 60); fracSys.dispose();
    assert.equal(ropeSys.getStatsSnapshot().disposed, true);
    assert.equal(fracSys.getStatsSnapshot().disposed, true);
  }

  // 3. 全非图形 7 域 0 空 catch + 瘦身与新增文件行预算/零 DOM/Three/0 盘符/0 外部商标词守门
  const nonGraphics7 = ['physics', 'input', 'ai', 'audio', 'network', 'world', 'gameplay'];
  const emptyCatchHits = [];
  for (const dom of nonGraphics7) {
    const walk = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(full);
        else if (ent.name.endsWith('.js')) {
          const src = fs.readFileSync(full, 'utf8');
          if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src)) emptyCatchHits.push(path.relative(ENGINE_ROOT, full));
        }
      }
    };
    walk(path.join(ENGINE_ROOT, dom));
  }
  assert.deepEqual(emptyCatchHits, [], `非图形 7 域不得存在任何空 catch: ${emptyCatchHits.join(', ')}`);

  const budgets = [
    ['input/InputSourceAdapter.js', 340], ['input/InputCommandCodecAndSources.js', 320],
    ['audio/SpatialAudioEngine.js', 340], ['audio/SpatialAudioMixerBridge.js', 320],
    ['physics/FtRopeAndCableSystem.js', 300], ['physics/FtDestructibleFracturePhysics.js', 300],
    ['world/save-system/SaveSystem.js', 450], ['tests/Decision186RopeFractureAndSystemsP1.test.mjs', 240],
  ];
  const forbiddenBrand = new RegExp(['Nia', 'gara'].join(''), 'i');
  for (const [rel, maxLines] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${rel} 行数超标: ${lines} > ${maxLines}`);
    if (rel.startsWith('physics/')) assert.equal(/\b(?:document|window|THREE)\b/.test(src), false, `${rel} 严禁引用 DOM/Three`);
    assert.equal(/(?:^|[^\w-])(?:[A-Za-z]:\\|file:\/\/\/[A-Za-z]:)/i.test(src), false, `${rel} 存在硬编码盘符`);
    assert.equal(forbiddenBrand.test(src), false, `${rel} 含禁用外部商标词`);
  }
});
