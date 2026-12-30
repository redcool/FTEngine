// Decision153DataIntersectionContracts.test.mjs — 决策 #153 Wave 1 (T-20261230-015) FTEditor 3.0 底层数据交集 4 大纯引擎接口单测（<=240L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import * as foundation from '../foundation/index.js';
import {
  FT_LOADING_STATE_SCHEMA,
  FT_LOADING_STAGES,
  FT_LOADING_MODES,
  FT_LOADING_PRESENTATIONS,
  createFtLoadingFlowChannel,
} from '../foundation/loading/index.js';
import { createStartupPsoPrewarmQueue, PSO_KINDS } from '../foundation/pso-prewarm/index.js';
import {
  FT_FIELD_TYPES,
  FT_TRANSACTION_OPS,
  normalizeFieldSpec,
  defineComponentSchema,
  createFtSceneGraphWorld,
  createFtComponentRegistry,
  createFtSceneTransactionBus,
  serializeWorld,
  deserializeWorld,
} from '../foundation/scene-graph/index.js';
import { createFtConfigRegistry, FT_LOOKDEV_PRESET_SCHEMA } from '../foundation/config-system/index.js';

const ROOT = path.resolve(import.meta.dirname, '..');

test('TC-D153-01 [P0]: FtLoadingFlowChannel 严格对齐 ft.loading.state/v1 五阶段、PSO/流式进度钩子、错误恢复与 4 轮 +0/+0', async () => {
  assert.equal(typeof foundation.loading.createFtLoadingFlowChannel, 'function');
  for (let round = 0; round < 4; round += 1) {
    const events = [];
    const ch = createFtLoadingFlowChannel({ flowId: `boot_${round}`, mode: FT_LOADING_MODES.COLD_BOOT, initialMessage: '初始化骨架' });
    const unsub = ch.subscribe((s) => events.push(s), { emitCurrent: true });
    assert.equal(ch.listenerCount, 1);
    assert.equal(events[0].$schema, FT_LOADING_STATE_SCHEMA);
    assert.equal(events[0].stage, FT_LOADING_STAGES.SKELETON);
    assert.equal(events[0].presentation, FT_LOADING_PRESENTATIONS.FULLSCREEN);

    ch.setCapability({ backend: 'webgpu', degraded: false, reason: '' });
    assert.equal(ch.getSnapshot().stage, FT_LOADING_STAGES.CAPABILITY_PROBE);
    assert.equal(ch.getSnapshot().capability.backend, 'webgpu');

    // Stage 2: 直连 StartupPsoPrewarmQueue 输出真实 PSO 预热进度
    const psoQ = createStartupPsoPrewarmQueue({ loadingChannel: ch, maxConcurrency: 2 });
    psoQ.enqueue({ key: 'pbr_opaque', kind: PSO_KINDS.WEBGPU_RENDER, factory: async () => ({ ok: 1 }) });
    psoQ.enqueue({ key: 'vis_resolve', kind: PSO_KINDS.WEBGPU_COMPUTE, factory: async () => ({ ok: 2 }) });
    await psoQ.warmupAll();
    const s2 = ch.getSnapshot();
    assert.equal(s2.stage, FT_LOADING_STAGES.PSO_WARMUP);
    assert.equal(s2.subTasks[0].done, 2);
    assert.equal(s2.subTasks[0].total, 2);
    assert.equal(s2.subTasks[0].status, 'done');

    // Stage 3: 流式进度自动坍缩至 corner_pill，Stage 4 complete -> hidden
    const streamCb = ch.createStreamingProgressHandler();
    streamCb({ completed: 3, total: 6, assetId: 'canyon_p03' });
    assert.equal(ch.getSnapshot().stage, FT_LOADING_STAGES.STREAMING_VISIBLE);
    assert.equal(ch.getSnapshot().presentation, FT_LOADING_PRESENTATIONS.CORNER_PILL);
    ch.complete('就绪');
    assert.equal(ch.getSnapshot().stage, FT_LOADING_STAGES.READY);
    assert.equal(ch.getSnapshot().presentation, FT_LOADING_PRESENTATIONS.HIDDEN);
    assert.equal(ch.getSnapshot().progress, 1);

    // 错误恢复态 fail -> error_card & reset 恢复
    ch.fail({ code: 'HTTP_404', message: '资产缺失', target: '/assets/a.ftvm', fallbackReady: true, actions: ['retry', 'no-commercial'] });
    const errSnap = ch.getSnapshot();
    assert.equal(errSnap.presentation, FT_LOADING_PRESENTATIONS.ERROR_CARD);
    assert.equal(errSnap.error.code, 'HTTP_404');
    assert.equal(errSnap.error.fallbackReady, true);
    errSnap.subTasks.push({ id: 'mutated' });
    assert.equal(ch.getSnapshot().subTasks.length, 2, '快照修改不得污染内部状态');

    ch.reset({ mode: FT_LOADING_MODES.SCENE_SWITCH });
    assert.equal(ch.getSnapshot().stage, 0);
    assert.equal(ch.getSnapshot().error, null);
    unsub();
    assert.equal(ch.listenerCount, 0);
    ch.dispose();
    assert.equal(ch.isDisposed, true);
  }
});

test('TC-D153-02 [P0]: FtComponentSchema.normalizeFieldSpec 无损透传纯数据 ui 字典、防原型污染且向后兼容', () => {
  const plain = normalizeFieldSpec('speed', { type: FT_FIELD_TYPES.NUMBER, default: 5 });
  assert.equal(plain.ui, null, '未传 ui 时默认 null');

  const pollutedUi = JSON.parse('{"widget":"slider","group":"Light/Photometric","order":10,"unit":"lux","precision":2,"dragSpeed":0.1,"tooltip":"主光源照度","searchTags":["sun","亮度"],"modifiedDefault":1.0,"visibleWhen":{"field":"enabled","op":"eq","value":true,"__proto__":{"pwn":1}},"customHint":"keep_me","__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"bad":2}}');
  pollutedUi.ignoredFn = () => 'nope';

  const schema = defineComponentSchema({
    type: 'TestLookDevLight',
    fields: {
      intensity: { type: FT_FIELD_TYPES.NUMBER, default: 1.0, min: 0, max: 20, ui: pollutedUi },
      enabled: { type: FT_FIELD_TYPES.BOOLEAN, default: true },
    },
  });
  const ui = schema.fields.intensity.ui;
  assert.equal(ui.widget, 'slider');
  assert.equal(ui.group, 'Light/Photometric');
  assert.equal(ui.order, 10);
  assert.equal(ui.unit, 'lux');
  assert.equal(ui.precision, 2);
  assert.equal(ui.dragSpeed, 0.1);
  assert.deepEqual(ui.searchTags, ['sun', '亮度']);
  assert.equal(ui.modifiedDefault, 1.0);
  assert.deepEqual(ui.visibleWhen, { field: 'enabled', op: 'eq', value: true });
  assert.equal(ui.customHint, 'keep_me', '未知扩展键应前向保留');
  assert.equal(Object.prototype.hasOwnProperty.call(ui, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(ui, 'constructor'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(ui, 'prototype'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(ui.visibleWhen, '__proto__'), false);
  assert.equal('ignoredFn' in ui, false);
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.isFrozen(ui), true);
  assert.equal(schema.fields.enabled.ui, null);
});

test('TC-D153-03 [P0]: GameObject.editorLocked 默认 false、旧 JSON 兼容、无损序列化往返与事务防误删/误移保护', () => {
  const world = createFtSceneGraphWorld({ worldName: 'LockWorld' });
  const reg = createFtComponentRegistry();
  const bus = createFtSceneTransactionBus({ world, registry: reg });

  const unlocked = world.createGameObject({ id: 'go_free', name: 'FreeRock', position: [1, 2, 3] });
  const locked = world.createGameObject({ id: 'go_lock', name: 'MainSun', position: [0, 10, 0], editorLocked: true });
  assert.equal(unlocked.editorLocked, false);
  assert.equal(locked.editorLocked, true);

  // 序列化：未锁定不冗余输出 editorLocked，锁定物体无损输出并往返
  const doc = serializeWorld(world, { registry: reg });
  const freeRec = doc.objects.find((o) => o.id === 'go_free');
  const lockRec = doc.objects.find((o) => o.id === 'go_lock');
  assert.equal('editorLocked' in freeRec, false);
  assert.equal(lockRec.editorLocked, true);

  // 兼容旧 JSON（不含 editorLocked）+ 锁定物体往返
  const restored = deserializeWorld(doc, { registry: reg });
  assert.equal(restored.findById('go_free').editorLocked, false);
  assert.equal(restored.findById('go_lock').editorLocked, true);

  // 事务防误删、防误移、防误改父节点，以及 SET_EDITOR_LOCKED 可撤销解锁
  assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.DESTROY, id: 'go_lock' }).code, 'OBJECT_LOCKED');
  assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.SET_PROPERTY, id: 'go_lock', componentType: 'Transform', field: 'position', value: [9, 9, 9] }).code, 'OBJECT_LOCKED');
  assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.REPARENT, id: 'go_lock', newParentId: 'go_free' }).code, 'OBJECT_LOCKED');
  assert.equal(bus.getAgentWorldSnapshot().objects.find((o) => o.id === 'go_lock').locked, true);

  const unlockRes = bus.execute({ op: FT_TRANSACTION_OPS.SET_EDITOR_LOCKED, id: 'go_lock', editorLocked: false });
  assert.equal(unlockRes.ok, true);
  assert.equal(locked.editorLocked, false);
  assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.SET_PROPERTY, id: 'go_lock', componentType: 'Transform', field: 'position', value: [4, 5, 6] }).ok, true);
  bus.undo(); // 撤销位移
  bus.undo(); // 撤销解锁 -> 恢复锁定
  assert.equal(locked.editorLocked, true);
  assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.DESTROY, id: 'go_lock', force: true }).ok, true);
  world.dispose();
  restored.dispose();
});

test('TC-D153-04 [P0]: FtConfigRegistry.applyPresetPatch 跨多域原子批量写、合并单次 onChange、原型污染与错误零半写回滚', () => {
  const reg = createFtConfigRegistry({ logger: { info() {}, warn() {} } });
  const events = [];
  const unsub = reg.onChange((ev) => events.push(ev));

  const lookdevPreset = {
    $schema: FT_LOOKDEV_PRESET_SCHEMA,
    presetId: 'wasteland_golden_hour',
    configPatches: {
      'atmosphere-post': {
        'atmosphere.skyMode': 'sky1',
        'atmosphere.fogMode': 'sphere_fog',
        'sky1.atmosphereThickness': 1.25,
        'simpleBloom.enabled': true,
        'simpleBloom.intensity': 999, // 越界应安全钳回
      },
      'lighting-gi': {
        'colorMipmap.enabled': true,
        'colorMipmap.gain': 0.26,
      },
    },
  };
  const r1 = reg.applyPresetPatch(lookdevPreset);
  assert.equal(r1.ok, true);
  assert.equal(r1.appliedCount, 7);
  assert.equal(r1.clampedCount, 1);
  assert.deepEqual(r1.touchedDomains, ['atmosphere-post', 'lighting-gi']);
  assert.equal(events.length, 1, '跨 2 域 7 项补丁必须合并触发恰好 1 次 onChange');
  assert.equal(events[0].domain, '*');
  assert.equal(events[0].isPresetBatch, true);
  assert.equal(events[0].presetId, 'wasteland_golden_hour');
  assert.equal(reg.getParam('atmosphere-post', 'atmosphere.fogMode'), 'sphere_fog');
  assert.equal(reg.getParam('lighting-gi', 'colorMipmap.gain'), 0.26);

  // 原型污染 + 未知键原子拦截：0 写入、0 onChange、原值完好无损
  const badPreset = JSON.parse('{"presetId":"bad","configPatches":{"atmosphere-post":{"atmosphere.skyMode":"sky_lut","unknown.key":1},"__proto__":{"polluted":true}}}');
  const rBad = reg.applyPresetPatch(badPreset);
  assert.equal(rBad.ok, false);
  assert.equal(rBad.appliedCount, 0);
  assert.equal(events.length, 1, '失败补丁不得触发任何 onChange');
  assert.equal(reg.getParam('atmosphere-post', 'atmosphere.skyMode'), 'sky1', '失败补丁必须零半写回滚');
  assert.equal(({}).polluted, undefined);
  unsub();
  assert.equal(reg.listenerCount, 0);
});

test('TC-D153-05 [P0]: 决策 #153 全改动 L0 模块纯度（零 DOM/Three/editor）、行数红线与代码卫生审计', () => {
  const budgets = [
    ['foundation/loading/FtLoadingFlowChannel.js', 180],
    ['foundation/loading/index.js', 30],
    ['foundation/pso-prewarm/StartupPsoPrewarmQueue.js', 190],
    ['foundation/scene-graph/FtComponentSchema.js', 300],
    ['foundation/scene-graph/GameObject.js', 270],
    ['foundation/scene-graph/FtSceneSerializer.js', 230],
    ['foundation/scene-graph/FtSceneTransactionOps.js', 340],
    ['foundation/scene-graph/FtSceneTransactionBus.js', 160],
    ['foundation/config-system/FtConfigPresetPatcher.js', 180],
    ['foundation/config-system/FtConfigRegistry.js', 360],
    ['tests/Decision153DataIntersectionContracts.test.mjs', 240],
  ];
  for (const [rel, cap] of budgets) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel}: ${lines}L 超出 ${cap}L`);
    assert.equal(/\.innerHTML\s*[+]?=/.test(src), false, `${rel}: 禁止 .innerHTML`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel}: 禁止空 catch`);
    assert.equal(/(?<![a-zA-Z0-9_])[C-Zc-z]:[/\\]/.test(src), false, `${rel}: 禁止硬编码盘符`);
    if (rel.startsWith('foundation/')) {
      assert.doesNotMatch(src, /\bdocument\.|\bwindow\.|from\s+['"]three['"]|from\s+['"][^'"]*editor\//, `${rel}: L0 严禁依赖 DOM / Three.js / editor`);
    }
  }
});
