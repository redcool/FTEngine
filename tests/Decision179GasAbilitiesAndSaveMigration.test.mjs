// Decision179GasAbilitiesAndSaveMigration.test.mjs — 决策 #179 Wave 1B GAS 技能标签与商业多槽存档迁移专项单测（<= 240L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_GAS_SNAPSHOT_SCHEMA,
  FT_EFFECT_STACK_POLICIES,
  createFtGameplayTagContainer,
  createFtGameplayAbilityAndTagSystem,
} from '../gameplay/index.js';
import {
  FT_SAVE_SLOTS_SNAPSHOT_SCHEMA,
  computeCrc32Checksum,
  createIndexedDbSaveAdapter,
  createFtSaveGameSlotManager,
} from '../world/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('D179-1: GAS 层级标签引用计数、属性基值/加成/乘区重算与眩晕阻断/打断/冷却闭环', () => {
  const tagBox = createFtGameplayTagContainer();
  tagBox.addTag('State.Debuff.Stunned');
  tagBox.addTag('State.Debuff.Burning');
  assert.equal(tagBox.hasTag('State.Debuff'), true);
  assert.equal(tagBox.getTagCount('State.Debuff'), 2);
  tagBox.removeTag('State.Debuff.Stunned');
  assert.equal(tagBox.hasExactTag('State.Debuff.Stunned'), false);
  assert.equal(tagBox.hasTag('State.Debuff'), true, '剩余 Burning 须维持父标签 State.Debuff 不被过早清零');
  tagBox.removeTag('State.Debuff.Burning');
  assert.equal(tagBox.hasTag('State.Debuff'), false);

  const gas = createFtGameplayAbilityAndTagSystem({ ownerId: 'hero_gas' });
  let canceledChanneled = false;
  gas.registerAbility({
    id: 'channel_beam', name: '激光蓄力', abilityTags: ['Ability.Channel.Beam'],
    cost: { MP: 10 }, cooldownSec: 1.0, durationSec: 2.0, grantedActiveTags: ['State.Action.Channeling'],
    onCancel() { canceledChanneled = true; },
  });
  gas.registerAbility({
    id: 'dash_slash', name: '突进斩击', abilityTags: ['Ability.Combat.Slash'],
    blockedByTags: ['State.Debuff'], cancelAbilitiesWithTags: ['Ability.Channel'],
    cost: { MP: 20, Stamina: 25 }, cooldownSec: 1.5,
  });

  // 先开启蓄力技能，再放突进斩击 -> 自动打断蓄力并扣 MP/Stamina、进冷却
  assert.equal(gas.tryActivateAbility('channel_beam').activated, true);
  assert.equal(gas.tags.hasTag('State.Action.Channeling'), true);
  const slashRes = gas.tryActivateAbility('dash_slash');
  assert.equal(slashRes.activated, true);
  assert.equal(canceledChanneled, true, 'cancelAbilitiesWithTags 必须打断进行中的蓄力技能');
  assert.equal(gas.tags.hasTag('State.Action.Channeling'), false);
  assert.equal(gas.getAttributeValue('MP'), 50);
  assert.equal(gas.getAttributeValue('Stamina'), 75);

  // 冷却中不可再释放；等冷却结束但被眩晕（子标签）命中父标签 State.Debuff 阻断
  assert.equal(gas.tryActivateAbility('dash_slash').reason, 'on_cooldown');
  gas.step(1.0); gas.step(0.6);
  gas.applyEffect({ id: 'eff_stun', durationSec: 0.8, grantedTags: ['State.Debuff.Stunned'] });
  const blocked = gas.tryActivateAbility('dash_slash');
  assert.equal(blocked.activated, false);
  assert.equal(blocked.reason, 'blocked_by_tag');
  assert.deepEqual(blocked.blockingTags, ['State.Debuff']);
  gas.step(0.9);
  assert.equal(gas.tryActivateAbility('dash_slash').activated, true, '眩晕过期后技能自动恢复可释放');
  gas.dispose();
});

test('D179-2: GAS 叠层 Buff（加区+乘区钳位）、周期性 DoT/HoT 与 ft.gameplay.gas-snapshot/v1', () => {
  const gas = createFtGameplayAbilityAndTagSystem({ ownerId: 'warrior' });
  // 叠 3 层狂暴（每层 +10 Attack 加值、+0.1 乘区），上限 3 层且刷新持续时间
  const furySpec = {
    id: 'buff_fury', name: '狂暴', durationSec: 2.0, maxStacks: 3, stackPolicy: FT_EFFECT_STACK_POLICIES.REFRESH_DURATION,
    grantedTags: ['State.Buff.Fury'],
    attributeModifiers: [{ attribute: 'Attack', op: 'add', value: 10 }, { attribute: 'Attack', op: 'mul', value: 0.1 }],
  };
  gas.applyEffect(furySpec);
  gas.applyEffect(furySpec);
  gas.applyEffect(furySpec);
  gas.applyEffect(furySpec); // 超过 maxStacks=3 应钳在 3 层
  // Attack: (24 + 30) * (1 + 0.3) = 70.2
  assert.ok(Math.abs(gas.getAttributeValue('Attack') - 70.2) < 1e-4);

  // 叠 2 层灼烧 DoT（每 0.5s 扣 5 * 2 = 10 HP），步进 1.05s -> 触发 2 次扣 20 HP
  const burnSpec = {
    id: 'dot_burn', name: '灼烧', durationSec: 1.5, periodSec: 0.5, maxStacks: 3,
    grantedTags: ['State.Debuff.Burning'], periodicDeltas: [{ attribute: 'HP', value: -5 }],
  };
  gas.applyEffect(burnSpec);
  gas.applyEffect(burnSpec);
  gas.step(0.55);
  gas.step(0.55);
  assert.equal(gas.getAttributeValue('HP'), 80);

  // HoT 回血严格钳位在 max=100
  gas.applyEffect({ id: 'hot_regen', durationSec: 1.2, periodSec: 0.5, periodicDeltas: [{ attribute: 'HP', value: 30 }] });
  gas.step(0.6);
  gas.step(0.6);
  assert.equal(gas.getAttributeValue('HP'), 100);

  const snap = gas.getGasDebugSnapshot();
  assert.equal(snap.schemaVersion, FT_GAS_SNAPSHOT_SCHEMA);
  assert.ok(snap.attributes.HP.current === 100 && snap.stats.totalPeriodicTicks >= 4);
  gas.step(1.0); // 过期清空所有 Buff 后 Attack 还原基值 24
  assert.equal(gas.getAttributeValue('Attack'), 24);
  gas.dispose();
});

test('D179-3: FtSaveGameSlotManager 多槽秒读、CRC32/FNV-1a 双校验、坏档自动 .bak 影子回滚与 v1->v2->v3 迁移链', async () => {
  assert.equal(computeCrc32Checksum('ft-engine'), computeCrc32Checksum('ft-engine'));
  assert.notEqual(computeCrc32Checksum('ft-engine'), computeCrc32Checksum('ft-engind'));

  let fakeClock = 1700000000000;
  const saveMgr = createFtSaveGameSlotManager({
    namespace: 'v179_test', manualSlotCount: 8, includeAutoSlot: true, latestSchemaVersion: 3,
    storageMode: 'memory', nowMs: () => (fakeClock += 1000),
  });
  saveMgr
    .registerMigration(1, 2, (data) => ({ ...data, gold: (data.coins || 0) * 2, schemaVersion: 2 }))
    .registerMigration(2, 3, (data) => ({ ...data, difficulty: data.difficulty || 'veteran', migratedAtV3: true, schemaVersion: 3 }));

  // 1) 写 v1 旧格式存档至 slot_1（第 1 次写建立主槽，第 2 次写自动把第 1 次健康档转存为 .bak 影子槽！）
  const w1 = await saveMgr.saveSlot('slot_1', { heroName: '阿青', coins: 50 }, { chapter: '第一章 · 峡谷', playTimeSec: 120, schemaVersion: 1 });
  assert.equal(w1.ok, true);
  const w2 = await saveMgr.saveSlot('slot_1', { heroName: '阿青', coins: 90 }, { chapter: '第二章 · 断桥', playTimeSec: 360, schemaVersion: 1 });
  assert.equal(w2.hasBackup, true, '二次写入必须先将原健康档转存 .bak 影子槽');

  // 2) 模拟断电截断坏档 -> loadSlot 自动检测损坏并回滚至健康 .bak，且顺序执行 v1->v2->v3 迁移链！
  await saveMgr.corruptSlotForDrill('slot_1', 'truncate');
  const recovered = await saveMgr.loadSlot('slot_1');
  assert.equal(recovered.ok, true);
  assert.equal(recovered.recoveredFromBackup, true, '主槽截断损坏时须自动回退至 .bak 影子槽');
  assert.equal(recovered.migrated, true);
  assert.equal(recovered.originalVersion, 1);
  assert.equal(recovered.schemaVersion, 3);
  assert.equal(recovered.stepsApplied, 2);
  assert.equal(recovered.data.gold, 100, '影子槽 coins=50 经 v1->v2 迁移应变为 gold=100');
  assert.equal(recovered.data.difficulty, 'veteran');
  assert.equal(recovered.data.migratedAtV3, true);

  // 3) 恶意篡改载荷导致 CRC32/FNV-1a 校验不通过同样自动回滚并自愈
  await saveMgr.saveSlot('autosave', { heroName: '阿青', gold: 500, difficulty: 'hard' }, { chapter: '自动槽', playTimeSec: 400, schemaVersion: 3 });
  await saveMgr.saveSlot('autosave', { heroName: '阿青', gold: 650, difficulty: 'hard' }, { chapter: '自动槽2', playTimeSec: 420, schemaVersion: 3 });
  await saveMgr.corruptSlotForDrill('autosave', 'tamper');
  const autoLoaded = await saveMgr.loadSlot('autosave');
  assert.equal(autoLoaded.ok, true);
  assert.equal(autoLoaded.recoveredFromBackup, true);
  assert.equal(autoLoaded.data.gold, 500);

  // 4) 摘要头秒读 + ft.world.save-slots-snapshot/v1 + IndexedDB 无头降级验证
  const headers = await saveMgr.listSlotHeaders();
  assert.equal(headers.length, 9, '自动槽 + 8 手动槽应共 9 槽');
  const snap = await saveMgr.getSaveSlotsDebugSnapshot();
  assert.equal(snap.schemaVersion, FT_SAVE_SLOTS_SNAPSHOT_SCHEMA);
  assert.equal(snap.occupiedCount, 2);
  assert.equal(snap.shadowRollbacksCount, 2);
  assert.equal(snap.migrationsAppliedCount, 1);

  const idbFallback = createIndexedDbSaveAdapter();
  assert.equal(idbFallback.name, 'memory', 'Node 无头环境 IndexedDB 适配器必须优雅降级为内存存储');
  saveMgr.dispose();
});

test('D179-4: 4 轮创建/运行/销毁 +0/+0 与代码卫生/行数上限守门', async () => {
  for (let r = 0; r < 4; r += 1) {
    const gas = createFtGameplayAbilityAndTagSystem();
    gas.applyEffect({ id: 'b', durationSec: 1, grantedTags: ['State.Buff.Speed'] });
    gas.step(0.2);
    gas.dispose();
    assert.equal(gas.getGasDebugSnapshot().stats.disposed, true);

    const sm = createFtSaveGameSlotManager();
    await sm.saveSlot('slot_1', { round: r });
    await sm.loadSlot('slot_1');
    sm.dispose();
    assert.equal((await sm.getSaveSlotsDebugSnapshot()).disposed, true);
  }

  const caps = [
    ['gameplay/FtGameplayAbilityAndTagSystem.js', 320],
    ['world/FtSaveGameSlotManager.js', 320],
    ['tests/Decision179GasAbilitiesAndSaveMigration.test.mjs', 240],
  ];
  for (const [rel, maxLines] of caps) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${rel} 行数 ${lines} 超出上限 ${maxLines}`);
    assert.equal(/\.innerHTML\s*=/.test(src), false);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false);
    assert.equal(/[A-Za-z]:\\/.test(src), false);
    assert.equal(/\b(document|window)\./.test(src), false);
    assert.equal(/from\s+['"]three['"]/.test(src), false);
  }
});
