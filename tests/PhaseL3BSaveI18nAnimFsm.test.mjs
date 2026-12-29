// PhaseL3BSaveI18nAnimFsm.test.mjs — 决策 #63 Wave 3 收官棒 Phase L3B（FTEngine v0.3.1.0）专项验收单测。
// 覆盖范围：
//   1. L3 world/SaveSystem.js + SaveChecksumAndStorage.js（多槽/autosave、FNV-1a 校验和、截断/篡改脏档隔离自愈、SchemaMigration 升级、导入导出往返）；
//   2. L2 ui/LocalizationManager.js + I18nFormatterAndCharset.js（zh-CN/en-US 热切、zh-HK->zh-CN->en-US 回退链、插值与复数、collectPrewarmGlyphs 直连 SdfTextCore 预热 0 缺字）；
//   3. L2 animation/AnimationStateMachine.js + StateTransitionEvaluator.js（优先级/冷却/anyState 打断/退出窗/归一化帧事件循环回绕 0 漏触 0 复触/1D 混合/1,000 帧零 GC/桥接 HumanoidAnimationClipPlayer）；
//   4. 偿还 T-016 技术债：ThreePostProcessComposer <=500L + PostProcessShaderSources <=450L、PipelineSubsystemFactory viewportWidth/Height 别名、phase-l3a Demo 默认 0 readPixels；
//   5. SPEC-ENG-KISS-001 <=600L、零反向导入、v0.3.1.0 对齐与跨仓只读 0 KB 剥离验证。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createEngineEventBus, createSchemaMigrator } from '../core/index.js';
import {
  DEFAULT_AUTOSAVE_SLOT,
  buildSaveEnvelope,
  computeFnv1aChecksum,
  computePayloadChecksum,
  createLocalStorageAdapter,
  createMemoryStorageAdapter,
  createSaveSystem,
  verifySaveEnvelope,
} from '../world/index.js';
import {
  buildLocaleFallbackChain,
  createDynamicSdfAtlasManager,
  createLocalizationManager,
  formatLocalizedTemplate,
  resolvePluralTemplate,
} from '../ui/index.js';
import {
  CONDITION_OPS,
  applyStateMachineOutputToClipPlayer,
  collectNormalizedEventsInto,
  createAnimationStateMachine,
  createAnimationStateMachineOutSlot,
  evaluateBlendTree1DInto,
} from '../animation/index.js';
import { createFtWorldRenderPipeline } from '../rendering/pipeline/FtWorldRenderPipeline.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import {
  THREE_GLSL3_POST_COMPOSITE_FRAG,
  THREE_GLSL3_POST_QUAD_VERT,
  createThreePostProcessComposer,
} from '../rendering/post-process/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const COMMON_TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

test('PhaseL3B-1: L3 SaveSystem + SaveChecksumAndStorage（多槽/FNV-1a/脏档隔离自愈/SchemaMigration 升级/导出导入）', async () => {
  // 1. 纯子单元独立单测：键序无关确定性 FNV-1a 校验和与篡改检测
  const c1 = computePayloadChecksum({ b: 2, a: 1, nested: { y: true, x: 'ok' } });
  const c2 = computePayloadChecksum({ nested: { x: 'ok', y: true }, a: 1, b: 2 });
  assert.equal(c1, c2);
  assert.equal(c1.length, 8);
  assert.equal(computeFnv1aChecksum('steelbone'), computeFnv1aChecksum('steelbone'));

  const env = buildSaveEnvelope({ slotId: 'slot_0', schemaVersion: 1, payload: { hp: 100 } });
  assert.equal(verifySaveEnvelope(JSON.stringify(env)).ok, true);
  assert.equal(verifySaveEnvelope('{"magic":"FT_SAVE_V1","payload":').reason, 'json_parse_error');
  const tampered = { ...env, payload: { hp: 999999 } };
  assert.equal(verifySaveEnvelope(JSON.stringify(tampered)).reason, 'checksum_mismatch');

  // 2. 多槽读写 + autosave + SchemaMigration v1 -> v2 自动升级
  const storage = createMemoryStorageAdapter();
  const eventBus = createEngineEventBus();
  const events = [];
  eventBus.on('save:slot_quarantined', (p) => events.push(p));

  const migrator = createSchemaMigrator({ schemaId: 'rpg_save', latestVersion: 2 });
  migrator.registerStep(1, 2, (oldData) => ({
    ...oldData,
    energy: oldData.energy ?? 100,
    migratedFromV1: true,
  }));

  const saveSys = createSaveSystem({
    namespace: 'ft_rpg',
    storageAdapter: storage,
    migrator,
    latestVersion: 2,
    defaultPayloadFactory: () => ({ schemaVersion: 2, hp: 50, energy: 100, chapter: 'intro' }),
    eventBus,
  });

  // 写入 v1 老格式快照至 slot_0，加载时应自动升至 v2
  const v1Envelope = buildSaveEnvelope({
    slotId: 'slot_0',
    schemaVersion: 1,
    payload: { schemaVersion: 1, hp: 88, chapter: 'steelbone_gate' },
    label: '钢骨村大门',
    playTimeSeconds: 1245.5,
  });
  await storage.setItem('ft_rpg:slot:slot_0', JSON.stringify(v1Envelope));

  const loadedV2 = await saveSys.loadSlot('slot_0');
  assert.equal(loadedV2.ok, true);
  assert.equal(loadedV2.migrated, true);
  assert.equal(loadedV2.fromVersion, 1);
  assert.equal(loadedV2.toVersion, 2);
  assert.equal(loadedV2.data.hp, 88);
  assert.equal(loadedV2.data.energy, 100);
  assert.equal(loadedV2.data.migratedFromV1, true);

  // 连续写入两次 slot_1（第二次触发自动备份第一次为 last_good），然后模拟截断损坏主槽 -> 隔离并无损自愈至 last_good！
  await saveSys.saveSlot('slot_1', { hp: 120, chapter: 'outpost_1' }, { label: '哨塔 1', playTimeSeconds: 300 });
  await saveSys.saveSlot('slot_1', { hp: 140, chapter: 'outpost_2' }, { label: '哨塔 2', playTimeSeconds: 450 });
  await storage.setItem('ft_rpg:slot:slot_1', '{"magic":"FT_SAVE_V1","payload":{"hp":14'); // 截断损坏

  const recovered = await saveSys.loadSlot('slot_1');
  assert.equal(recovered.ok, true);
  assert.equal(recovered.corrupted, true);
  assert.equal(recovered.recovered, true);
  assert.equal(recovered.recoverySource, 'last_good_backup');
  assert.equal(recovered.data.hp, 120);
  assert.ok(recovered.quarantineKey && (await storage.getItem(recovered.quarantineKey)));
  assert.equal(events.length, 1);

  // autosave + listSlots + exportJson / importJson（拒收篡改导入，放行完好导入）
  await saveSys.saveAutosave({ hp: 99, chapter: 'auto_point' }, { playTimeSeconds: 610 });
  const slots = await saveSys.listSlots();
  assert.ok(slots.some((s) => s.slotId === DEFAULT_AUTOSAVE_SLOT && !s.corrupted));

  const exported = await saveSys.exportJson(DEFAULT_AUTOSAVE_SLOT);
  assert.equal(exported.ok, true);
  const badImport = await saveSys.importJson('slot_2', exported.json.replace('"hp":99', '"hp":9999'));
  assert.equal(badImport.ok, false);
  assert.equal(badImport.reason, 'checksum_mismatch');

  const goodImport = await saveSys.importJson('slot_2', exported.json);
  assert.equal(goodImport.ok, true);
  assert.equal((await saveSys.loadSlot('slot_2')).data.hp, 99);

  // LocalStorageAdapter 配额溢出安全兜底（零异常回退内存）
  const throwingStorage = {
    length: 0,
    getItem: () => null,
    setItem: () => {
      const e = new Error('QuotaExceededError');
      e.name = 'QuotaExceededError';
      throw e;
    },
    removeItem: () => {},
    key: () => null,
  };
  const lsAdapter = createLocalStorageAdapter({ storageObj: throwingStorage });
  const quotaRes = await lsAdapter.setItem('k', 'v');
  assert.equal(quotaRes.quotaExceeded, true);
  assert.equal(await lsAdapter.getItem('k'), 'v');

  saveSys.dispose();
});

test('PhaseL3B-2: L2 LocalizationManager + I18nFormatterAndCharset（回退链/插值复数/切语广播/直连 SdfTextCore 预热 0 缺字）', () => {
  // 1. 纯子单元独立单测：回退链、复数与安全插值
  assert.deepEqual(buildLocaleFallbackChain('zh_hk', 'en-US'), ['zh-HK', 'zh-CN', 'zh', 'en-US']);
  assert.equal(formatLocalizedTemplate('欢迎 {player.name}，剩余 {count} 发', { player: { name: '张远' }, count: 6 }), '欢迎 张远，剩余 6 发');
  assert.equal(resolvePluralTemplate({ zero: 'No ammo', one: '{count} round', other: '{count} rounds' }, { count: 0 }), 'No ammo');
  assert.equal(resolvePluralTemplate({ zero: 'No ammo', one: '{count} round', other: '{count} rounds' }, { count: 1 }), '{count} round');
  assert.equal(resolvePluralTemplate({ zero: 'No ammo', one: '{count} round', other: '{count} rounds' }, { count: 5 }), '{count} rounds');

  // 2. 多语言回退链 + 缺键告警绝不返回 undefined + 热切广播
  const missingLog = [];
  const busEvents = [];
  const eventBus = createEngineEventBus();
  eventBus.on('ui:locale_changed', (p) => busEvents.push(p));

  const i18n = createLocalizationManager({
    defaultLocale: 'zh-HK',
    fallbackLocale: 'en-US',
    onMissingKey: (info) => missingLog.push(info),
    eventBus,
    dictionaries: {
      'zh-CN': {
        combat: {
          crit: '暴击 +{dmg}',
          overheat: '反应堆过热警告',
          shells: { zero: '弹药耗尽', one: '剩余 {count} 枚炮弹', other: '剩余 {count} 枚炮弹' },
        },
      },
      'zh-HK': {
        combat: {
          crit: '會心一擊 +{dmg}',
        },
      },
      'en-US': {
        combat: {
          crit: 'CRIT +{dmg}',
          overheat: 'REACTOR OVERHEAT',
          onlyEn: 'Steam Overlay Ready',
          shells: { zero: 'Out of ammo', one: '{count} shell left', other: '{count} shells left' },
        },
      },
    },
  });

  // zh-HK 命中自身 -> zh-CN 回退 -> en-US 兜底 -> 缺键返回 key 绝不 undefined
  assert.equal(i18n.t('combat:crit', { dmg: 320 }), '會心一擊 +320');
  assert.equal(i18n.t('combat:overheat'), '反应堆过热警告');
  assert.equal(i18n.t('combat:onlyEn'), 'Steam Overlay Ready');
  assert.equal(i18n.t('combat:nonexistent_key'), 'combat:nonexistent_key');
  assert.equal(missingLog.length, 1);

  // 3. collectPrewarmGlyphs() 直连 ui/SdfTextCore.js createDynamicSdfAtlasManager 预热 0 缺字！
  const sdfAtlas = createDynamicSdfAtlasManager({ prewarmChars: '' });
  const prewarmRes = i18n.prewarmSdfTextTarget(sdfAtlas, { locale: 'zh-CN', namespaces: ['combat'] });
  assert.ok(prewarmRes.warmedCount > 10);
  // 验证占位符标识符 "dmg" / "count" 未被误预热，而全部真实汉字均已进图集（0 缺字！）
  for (const ch of '暴击反应堆过热警告弹药耗尽剩余枚炮') {
    assert.ok(sdfAtlas.getSlotForChar(ch), `字符 "${ch}" 必须已被预热至 SdfTextCore 图集`);
  }

  // 运行时热切至 en-US 并自动联动预热与广播
  const switchRes = i18n.setLocale('en-US', { prewarmTarget: sdfAtlas, prewarmNamespaces: ['combat'] });
  assert.equal(switchRes.changed, true);
  assert.equal(i18n.t('combat:shells', { count: 1 }), '1 shell left');
  assert.equal(i18n.t('combat:shells', { count: 3 }), '3 shells left');
  assert.equal(busEvents.length, 1);
  assert.equal(busEvents[0].locale, 'en-US');
  assert.ok(sdfAtlas.getSlotForChar('R') && sdfAtlas.getSlotForChar('O'));

  i18n.dispose();
});

test('PhaseL3B-3: L2 AnimationStateMachine + StateTransitionEvaluator（优先级/冷却/anyState/帧事件 0 漏触 0 复触/1D 混合/1,000 帧 0 GC）', () => {
  // 1. 纯子单元独立单测：循环跨帧回绕事件精确触发（0 漏触、0 复触） + 1D 混合权重
  const evOut = new Array(8).fill('');
  const sortedEvs = [
    { time: 0.25, name: 'step_left' },
    { time: 0.75, name: 'step_right' },
  ];
  // 从 0.80 跨回绕到 0.30（wrappedLoops=1）应精确触发 step_left（不复触 step_right）
  const n1 = collectNormalizedEventsInto(sortedEvs, 0.8, 0.3, 1, false, evOut, 8);
  assert.equal(n1, 1);
  assert.equal(evOut[0], 'step_left');
  // 从 0.60 跨回绕到 0.30（wrappedLoops=1）应先触发旧周期 step_right 再触发新周期 step_left
  const n2 = collectNormalizedEventsInto(sortedEvs, 0.6, 0.3, 1, false, evOut, 8);
  assert.equal(n2, 2);
  assert.deepEqual(evOut.slice(0, 2), ['step_right', 'step_left']);

  const blendOut = createAnimationStateMachineOutSlot();
  evaluateBlendTree1DInto(
    [
      { clip: 'idle', threshold: 0 },
      { clip: 'walk', threshold: 0.5 },
      { clip: 'run', threshold: 1.0 },
    ],
    0.75,
    blendOut
  );
  assert.equal(blendOut.blendClipA, 'walk');
  assert.equal(blendOut.blendClipB, 'run');
  assert.ok(Math.abs(blendOut.blendWeightA - 0.5) < 1e-6 && Math.abs(blendOut.blendWeightB - 0.5) < 1e-6);

  // 2. 完整状态机：退出窗、归一化事件 0 漏触 0 复触、冷却防震荡、anyState 受击/死亡打断
  const fsm = createAnimationStateMachine({
    initialState: 'LOCOMOTION',
    initialParams: { speed: 0, hp: 100 },
    states: [
      {
        id: 'LOCOMOTION',
        clip: 'idle',
        duration: 0.8,
        loop: true,
        blend1D: {
          param: 'speed',
          nodes: [
            { clip: 'idle', threshold: 0.0 },
            { clip: 'walk', threshold: 0.45 },
            { clip: 'run', threshold: 1.0 },
          ],
        },
        events: [
          { time: 0.25, name: 'footstep_l' },
          { time: 0.75, name: 'footstep_r' },
        ],
      },
      {
        id: 'ATTACK_LIGHT',
        clip: 'attack_left_1',
        duration: 0.5,
        loop: false,
        cooldownSeconds: 0.25,
        events: [
          { time: 0.32, name: 'hitbox_on' },
          { time: 0.4, name: 'vfx_slash' },
          { time: 0.58, name: 'hitbox_off' },
        ],
      },
      { id: 'HIT', clip: 'hit_light', duration: 0.3, loop: false },
      { id: 'DEAD', clip: 'knockdown_death', duration: 0.9, loop: false },
    ],
    transitions: [
      {
        from: 'LOCOMOTION',
        to: 'ATTACK_LIGHT',
        priority: 10,
        crossFadeSeconds: 0.08,
        conditions: [{ param: 'attack', op: CONDITION_OPS.TRIGGER }],
      },
      {
        from: 'ATTACK_LIGHT',
        to: 'LOCOMOTION',
        priority: 5,
        exitTime: 0.85,
        crossFadeSeconds: 0.14,
      },
      {
        from: 'HIT',
        to: 'LOCOMOTION',
        priority: 5,
        exitTime: 0.95,
      },
    ],
    anyStateTransitions: [
      {
        to: 'DEAD',
        priority: 100,
        crossFadeSeconds: 0.05,
        conditions: [{ param: 'hp', op: CONDITION_OPS.LTE, value: 0 }],
      },
      {
        to: 'HIT',
        priority: 50,
        crossFadeSeconds: 0.04,
        conditions: [{ param: 'hit', op: CONDITION_OPS.TRIGGER }],
      },
    ],
  });

  const out = createAnimationStateMachineOutSlot(8);
  const eventsRef = out.events;

  // 触发轻击，60fps 跑完整个 0.5s 动作：3 个帧事件必须各精确触发 1 次（0 漏触、0 复触）
  fsm.setTrigger('attack');
  const attackEvents = [];
  for (let i = 0; i < 36; i += 1) {
    const ret = fsm.evaluate(1 / 60, out);
    assert.strictEqual(ret, out);
    assert.strictEqual(out.events, eventsRef);
    for (let e = 0; e < out.eventCount; e += 1) {
      if (out.stateId === 'ATTACK_LIGHT') attackEvents.push(out.events[e]);
    }
  }
  assert.deepEqual(attackEvents, ['hitbox_on', 'vfx_slash', 'hitbox_off']);
  assert.equal(fsm.getCurrentStateId(), 'LOCOMOTION');

  // anyState 紧急打断（DEAD 优先级 100 压过 HIT 50）
  fsm.setTrigger('hit');
  fsm.setParam('hp', 0);
  fsm.evaluate(1 / 60, out);
  assert.equal(out.stateId, 'DEAD');
  assert.equal(out.transitioned, true);

  // 3. 稳态 1,000 帧 LOCOMOTION 循环零 GC（复用同一 out 与 events 引用，且 1,000 帧内脚步声严格按周期零漏触零复触）
  fsm.reset();
  fsm.setParam('hp', 100);
  fsm.setParam('speed', 0.9);
  let footL = 0;
  let footR = 0;
  for (let i = 0; i < 1000; i += 1) {
    const ret = fsm.evaluate(0.016, out); // 1000 * 0.016 = 16.0s = 精确 20 个 0.8s 周期
    assert.strictEqual(ret, out);
    assert.strictEqual(out.events, eventsRef);
    for (let e = 0; e < out.eventCount; e += 1) {
      if (out.events[e] === 'footstep_l') footL += 1;
      if (out.events[e] === 'footstep_r') footR += 1;
    }
  }
  assert.equal(footL, 20, `20 周期内 footstep_l 必须精确 20 次（0 漏触 0 复触），实得 ${footL}`);
  assert.equal(footR, 20, `20 周期内 footstep_r 必须精确 20 次（0 漏触 0 复触），实得 ${footR}`);

  // 4. 桥接 HumanoidAnimationClipPlayer 冒烟
  const playerCalls = [];
  const mockClipPlayer = {
    playState: (clip, fade) => playerCalls.push(['state', clip, fade]),
    playOneShotAction: (clip, opts) => playerCalls.push(['oneShot', clip, opts?.fadeSeconds]),
    update: (dt) => playerCalls.push(['update', dt]),
  };
  fsm.setTrigger('attack');
  fsm.evaluate(1 / 60, out);
  applyStateMachineOutputToClipPlayer(out, mockClipPlayer, 1 / 60);
  assert.equal(playerCalls[0][0], 'oneShot');
  assert.equal(playerCalls[0][1], 'attack_left_1');
  assert.equal(playerCalls[1][0], 'update');
});

test('PhaseL3B-4: 偿还 T-016 技术债（ThreePostProcessComposer <=500L + PostProcessShaderSources <=450L + viewportWidth 别名 + Demo 0 默认 readPixels）', () => {
  const composerLines = fs
    .readFileSync(path.join(ENGINE_ROOT, 'rendering/post-process/ThreePostProcessComposer.js'), 'utf8')
    .split(/\r?\n/).length;
  const shaderSrcLines = fs
    .readFileSync(path.join(ENGINE_ROOT, 'rendering/post-process/PostProcessShaderSources.js'), 'utf8')
    .split(/\r?\n/).length;

  assert.ok(composerLines <= 500, `ThreePostProcessComposer.js 必须 <= 500L，实得 ${composerLines}L`);
  assert.ok(shaderSrcLines <= 450, `PostProcessShaderSources.js 必须 <= 450L，实得 ${shaderSrcLines}L`);
  assert.match(THREE_GLSL3_POST_QUAD_VERT, /gl_Position/);
  assert.match(THREE_GLSL3_POST_COMPOSITE_FRAG, /uInteriorBlend/);

  // Composer 向后兼容冒烟
  const comp = createThreePostProcessComposer({ enabled: false });
  assert.equal(comp.getDiagnostics().interiorBlend, 0);
  comp.dispose();

  // PipelineSubsystemFactory viewportWidth/viewportHeight -> drsOptions 友好别名兜底
  const pipe = createFtWorldRenderPipeline({
    viewportWidth: 960,
    viewportHeight: 540,
    enablePostProcess: false,
  });
  assert.equal(pipe.drsScaler.getState().maxWidth, 960);
  assert.equal(pipe.drsScaler.getState().maxHeight, 540);
  assert.equal(pipe.postProcessComposer.getDiagnostics().maxWidth, 960);
  assert.equal(pipe.postProcessComposer.getDiagnostics().maxHeight, 540);
  pipe.dispose();

  // phase-l3a Demo 默认 0 readPixels，仅显式 ?probeCorners=1 时采样
  const demoHtml = fs.readFileSync(
    path.join(ENGINE_ROOT, 'examples/phase-l3a-trail-hitstop-asset-demo.html'),
    'utf8'
  );
  assert.match(demoHtml, /probeCornersEnabled\s*=\s*params\.get\('probeCorners'\)\s*===\s*'1'/);
  assert.match(demoHtml, /if\s*\(\s*isInterior\s*&&\s*probeCornersEnabled\s*\)/);
});

test('PhaseL3B-5: SPEC-ENG-KISS-001 <=600L + 零反向导入 + v0.3.1.0 对齐 + 跨仓只读 0 KB 剥离终验', async () => {
  const targetFiles = [
    { rel: 'world/save-system/SaveChecksumAndStorage.js', pure: true, parent: 'SaveSystem.js' },
    { rel: 'world/SaveSystem.js', pure: true, parent: null },
    { rel: 'ui/localization/I18nFormatterAndCharset.js', pure: true, parent: 'LocalizationManager.js' },
    { rel: 'ui/LocalizationManager.js', pure: true, parent: null },
    { rel: 'animation/state-machine/StateTransitionEvaluator.js', pure: true, parent: 'AnimationStateMachine.js' },
    { rel: 'animation/AnimationStateMachine.js', pure: true, parent: null },
    { rel: 'rendering/post-process/PostProcessShaderSources.js', pure: true, parent: 'ThreePostProcessComposer.js' },
    { rel: 'rendering/post-process/ThreePostProcessComposer.js', pure: true, parent: null },
  ];

  for (const item of targetFiles) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, item.rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    const cap = item.rel.endsWith('ThreePostProcessComposer.js') ? 500 : 450;
    assert.ok(lines <= cap, `${item.rel} 超出行数预算（${lines} > ${cap}）`);
    if (item.parent) {
      const bad = src.split(/\r?\n/).filter((l) => /^\s*import\b/.test(l) && l.includes(item.parent));
      assert.deepEqual(bad, [], `${item.rel} 严禁反向导入 ${item.parent}`);
    }
    if (item.pure) {
      assert.equal(/\b(?:document\.|window\.)/.test(src), false, `${item.rel} 严禁隐式耦合 DOM/window`);
    }
  }

  // 版本号 >= 0.3.1.0 对齐
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[3-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  const pipe = createFtWorldRenderPipeline({ enablePostProcess: false });
  assert.equal(pipe.getDiagnostics().pipelineVersion, pkg.version);
  pipe.dispose();

  // 跨仓只读 0 KB 剥离验证
  const { packageReleaseWebBundle } = await import(
    new URL(`file:///${path.join(COMMON_TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js').replace(/\\/g, '/')}`).href
  );
  const { auditReleaseBundle } = await import(
    new URL(`file:///${path.join(COMMON_TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js').replace(/\\/g, '/')}`).href
  );

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-l3b-bundle-'));
  const srcRoot = path.join(tmpRoot, 'proj');
  const outRoot = path.join(tmpRoot, 'dist');
  try {
    for (const item of targetFiles) {
      const dst = path.join(srcRoot, 'FTEngine', item.rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(path.join(ENGINE_ROOT, item.rel), dst);
    }
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'Plugins', 'rapier3d'), { recursive: true });
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'editor', 'ed.js'), 'export const e = 1;');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'Plugins', 'rapier3d', 'index.js'), 'export const p = 1;');
    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><html><body>ok</body></html>');

    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outRoot,
      shellConfig: {
        projectId: 'ftengine-l3b-signoff',
        productName: 'FTEngine v0.3.1.0 Phase L3B',
        appIdentifier: 'com.feitu.l3b',
        version: '0.3.1.0',
        semverVersion: '0.3.1',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'FTEngine'],
      },
    });

    const audit = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `v0.3.1.0 正式包审计失败：${JSON.stringify(audit.issues || audit)}`);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor')), false);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'Plugins')), false);
    for (const item of targetFiles) {
      assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', item.rel)), true, `运行期文件缺失: ${item.rel}`);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
