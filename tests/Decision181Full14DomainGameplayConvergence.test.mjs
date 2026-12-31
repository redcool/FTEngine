// Decision181Full14DomainGameplayConvergence.test.mjs — 决策 #181 Wave 1B（v0.30.0.0 全 14 域玩法大合流：GAS + 多槽容灾存档 + 分支对话任务 DAG + 三语热切 + PIE 原子回滚 · <= 235L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  V1170_STATE_SCHEMA,
  createV1170FullEngineGameplayKernel,
} from '../examples/v1170-full-engine-showcase/V1170FullEngineGameplayKernel.js';
import { FT_QUEST_STATES } from '../gameplay/FtQuestAndDialogueGraph.js';
import { createFtPlayInEditorSandbox, FT_PIE_MODES } from '../editor/FtPlayInEditorSandbox.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('D181-SYS-1: 全 14 域单关实战闭环（分支对话领任务 -> GAS 眩晕阻断/冲刺冷却/烈焰灼烧 -> 穿墙声学警戒 -> DAG 解锁下游任务）', async () => {
  const kernel = createV1170FullEngineGameplayKernel({ autoPlayIntro: false, cellSizeM: 16 });
  const qGraph = kernel.getQuestDialogueGraph();

  // 1) 开场 NPC 分支对话：未领任务前密印选项被锁，接受委托后自动完成 q_briefing 并开启 q_canyon_patrol
  const dlg1 = kernel.startDialogue('dlg_outpost_elder');
  assert.equal(dlg1.speaker, '守窟长老');
  assert.deepEqual(dlg1.choices.map((c) => c.id), ['c_accept_mission']);
  assert.deepEqual(dlg1.lockedChoices.map((c) => c.id), ['c_secret_seal']);

  const dlg2 = kernel.selectDialogueChoice('c_accept_mission');
  assert.equal(dlg2.nodeId, 'n_accepted');
  assert.equal(qGraph.getQuestState('q_briefing'), FT_QUEST_STATES.COMPLETED);
  assert.equal(qGraph.getQuestState('q_canyon_patrol'), FT_QUEST_STATES.ACTIVE);
  assert.equal(qGraph.getQuestState('q_relic_seal'), FT_QUEST_STATES.LOCKED);
  assert.equal(kernel.getGasSystem().tags.hasTag('Quest.Briefing.Accepted'), true);
  assert.equal(kernel.getSnapshot().quests.length, 1);

  // 2) GAS 眩晕标签阻断技能 -> 眩晕结束后施放疾风冲刺（加速 + 冷却拦截 + 任务子目标推进）
  kernel.applyStun(0.5);
  const blocked = kernel.activateAbility('dash_surge');
  assert.equal(blocked.activated, false);
  assert.equal(blocked.reason, 'blocked_by_tag');
  for (let i = 0; i < 36; i += 1) kernel.step(1 / 60, {});

  const dashOk = kernel.activateAbility('dash_surge');
  assert.equal(dashOk.activated, true);
  assert.equal(kernel.getGasSystem().getAttributeValue('MoveSpeed'), 10.0, '疾风冲刺激活后 MoveSpeed 应提升至 10.0');
  assert.equal(kernel.activateAbility('dash_surge').reason, 'on_cooldown', '冷却中重复施放必须被拦截');

  // 3) 施放烈焰灼烧（DoT + 飘字）+ 穿墙声学警戒验证（无遮挡前哨 > 混凝土墙后守卫）-> 自动完成 q_canyon_patrol 并解锁 q_relic_seal
  const scorchOk = kernel.activateAbility('scorch_burst');
  assert.equal(scorchOk.activated, true);
  assert.equal(kernel.getGasSystem().tags.hasTag('State.Debuff.Burning'), true);

  kernel.step(1 / 60, { attack: true, moveZ: -1, sprint: true });
  for (let f = 0; f < 45; f += 1) {
    kernel.step(1 / 60, { moveZ: -1, sprint: true, fireProjectile: f % 15 === 0 });
    if (f % 5 === 0) await Promise.resolve();
  }
  const snap = kernel.getSnapshot();
  assert.equal(snap.schemaVersion, V1170_STATE_SCHEMA);
  const openGuard = snap.ai.guards.find((g) => g.id === 'guard_open');
  const walledGuard = snap.ai.guards.find((g) => g.id === 'guard_walled');
  assert.ok(openGuard.awareness > walledGuard.awareness, '无遮挡守卫警戒增量必须严格高于混凝土墙后守卫');
  assert.equal(qGraph.getQuestState('q_canyon_patrol'), FT_QUEST_STATES.COMPLETED, '3 项子目标完成后应自动完结主线巡逻任务');
  assert.equal(qGraph.getQuestState('q_relic_seal'), FT_QUEST_STATES.AVAILABLE, '下游 DAG 任务 q_relic_seal 必须自动解锁');
  assert.ok(snap.worldPartition.activeCount >= 4 && snap.audio.impactsPlayed >= 1);
  kernel.dispose();
});

test('D181-SYS-2: 多槽容灾存档（主槽截断损坏 -> .bak 影子槽自动恢复）+ v1->v2->v3 跨版本迁移链', async () => {
  const kernel = createV1170FullEngineGameplayKernel({ autoPlayIntro: false });
  kernel.startDialogue('dlg_outpost_elder');
  kernel.selectDialogueChoice('c_accept_mission');
  for (let i = 0; i < 20; i += 1) kernel.step(1 / 60, { moveZ: -1, sprint: true });

  // 存档点 A：写入 slot_1，随后推进并二次覆盖生成健康 .bak 影子槽（保存点 A）
  const checkpointAY = kernel.getSnapshot().hero.position[1];
  const checkpointAZ = kernel.getSnapshot().hero.position[2];
  const saveA = await kernel.saveGameSlot('slot_1', { label: '哨站存档 A' });
  assert.equal(saveA.ok, true);

  kernel.activateAbility('dash_surge');
  for (let i = 0; i < 25; i += 1) kernel.step(1 / 60, { moveZ: -1, sprint: true });
  const saveB = await kernel.saveGameSlot('slot_1', { label: '哨站存档 B' });
  assert.equal(saveB.ok, true);
  assert.equal(saveB.hasBackup, true, '二次保存必须自动落盘 .bak 影子备份');

  // 人为截断破坏 slot_1 主槽 -> 读档必须触发 .bak 影子自动恢复回滚至存档点 A 且磁盘槽位不丢失
  assert.equal(await kernel.corruptGameSlotForTest('slot_1', 'truncate'), true);
  for (let i = 0; i < 15; i += 1) kernel.step(1 / 60, { moveX: 1, moveZ: -1 });
  const loaded = await kernel.loadGameSlot('slot_1');
  assert.equal(loaded.ok, true);
  assert.equal(loaded.recoveredFromBackup, true, '主槽截断损坏必须自动从 .bak 影子槽修复恢复');
  assert.ok(Math.abs(kernel.getSnapshot().hero.position[2] - checkpointAZ) < 1e-3);
  assert.ok(Math.abs(kernel.getSnapshot().hero.position[1] - checkpointAY) < 1e-3);
  assert.equal(kernel.getSnapshot().saveSlots.lastLoadResult.recoveredFromBackup, true);

  // 注入签名 v1 旧版存档至 slot_2 -> 读档必须贯通 v1->v2->v3 迁移链并切换语种
  await kernel.injectLegacyV1Save('slot_2', { legacyTag: '2026_alpha', locale: 'en-US' });
  const migrated = await kernel.loadGameSlot('slot_2');
  assert.equal(migrated.ok, true);
  assert.equal(migrated.migrated, true);
  assert.equal(migrated.originalVersion, 1);
  assert.equal(migrated.header.migratedFrom, 1);
  assert.equal(migrated.schemaVersion, 3);
  assert.equal(migrated.data.gasMigrated, true);
  assert.equal(migrated.data.convergenceVersion, '0.30.0.0');
  assert.equal(kernel.getLocale(), 'en-US');
  const headers = await kernel.listSaveSlots();
  assert.ok(headers.some((h) => h.slotId === 'slot_1' && h.occupied));
  kernel.dispose();
});

test('D181-SYS-3: 三语热切校验 + PIE Play->全14域破坏->Stop 4 轮 100% 原子无损回滚 + 4 轮 +0/+0', async () => {
  const kernel = createV1170FullEngineGameplayKernel({ autoPlayIntro: false });
  kernel.startDialogue('dlg_outpost_elder');
  kernel.selectDialogueChoice('c_accept_mission');

  // 三语实时热切校验（zh-CN -> en-US -> ja-JP 含缺失键回退审计）
  assert.equal(kernel.getSnapshot().quests[0].title, '峡谷哨站清剿与声学潜行');
  kernel.setLocale('en-US');
  assert.equal(kernel.getSnapshot().quests[0].title, 'Canyon Patrol & Acoustic Stealth');
  assert.equal(kernel.getSnapshot().gas.localizedAbilityNames.dash_surge, 'Dash Surge');
  kernel.setLocale('ja-JP');
  assert.equal(kernel.getSnapshot().quests[0].title, '渓谷前哨の掃討と音響潜行');
  assert.equal(kernel.translate('hud.hint.cover_wall'), 'Concrete cover walls strongly attenuate acoustic propagation');
  assert.ok(kernel.getSnapshot().localization.missingKeys.some((m) => m.key === 'hud.hint.cover_wall'));
  kernel.setLocale('zh-CN');

  // 建立含 GAS 冷却、活跃任务、已有存档的富基线状态，验证 4 轮 PIE Play -> 全域破坏 -> Stop 100% 逐字段无损回滚
  kernel.activateAbility('dash_surge');
  kernel.step(1 / 60, { moveZ: -1 });
  await kernel.saveGameSlot('autosave', { label: 'PIE 基线自动档' });
  const baseline = kernel.captureStateSnapshot();

  const pie = createFtPlayInEditorSandbox({
    captureExtraState: () => kernel.captureStateSnapshot(),
    restoreExtraState: (saved) => kernel.restoreStateSnapshot(saved),
  });

  for (let round = 0; round < 4; round += 1) {
    pie.play();
    assert.equal(pie.getMode(), FT_PIE_MODES.PLAYING);
    kernel.setLocale('ja-JP');
    kernel.activateAbility('scorch_burst');
    kernel.applyStun(1.2);
    for (let f = 0; f < 25; f += 1) kernel.step(1 / 60, { moveX: 0.5, moveZ: -1, sprint: true, fireProjectile: f % 8 === 0 });
    await kernel.saveGameSlot('slot_1', { label: `PIE 脏存档_${round}` });
    await kernel.corruptGameSlotForTest('autosave', 'tamper');

    pie.stop();
    assert.equal(pie.getMode(), FT_PIE_MODES.EDITING);
    const restored = kernel.captureStateSnapshot();
    assert.deepEqual(restored, baseline, `第 ${round + 1} 轮 PIE Stop 必须 100% 原子无损回滚含 GAS/任务/存档/三语全部状态`);
    assert.equal(kernel.getLocale(), 'zh-CN');
  }

  pie.dispose();
  kernel.dispose();

  for (let r = 0; r < 4; r += 1) {
    const k = createV1170FullEngineGameplayKernel({ autoPlayIntro: true });
    k.startDialogue('dlg_outpost_elder');
    k.selectDialogueChoice('c_accept_mission');
    k.activateAbility('dash_surge');
    for (let f = 0; f < 10; f += 1) k.step(1 / 60, { moveZ: -1, sprint: true });
    k.dispose();
    assert.equal(k.isDisposed(), true);
  }
});

test('D181-SYS-4: 决策 #181 文件行数上限、零 DOM / 零 Three / 零空 catch / 零盘符卫生红线门禁', () => {
  const caps = [
    ['examples/v1170-full-engine-showcase/V1170CapstoneLevelData.js', 200, true],
    ['examples/v1170-full-engine-showcase/V1170SnapshotAndPieSerializer.js', 160, true],
    ['examples/v1170-full-engine-showcase/V1170FullEngineGameplayKernel.js', 300, true],
    ['examples/v1170-full-engine-showcase/V1170GameplaySystemsConvergence.js', 300, true],
    ['tests/Decision181Full14DomainGameplayConvergence.test.mjs', 240, false],
  ];
  for (const [rel, cap, isSource] of caps) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}`);
    if (isSource) {
      assert.equal(/\.innerHTML\s*=/.test(src), false, `${rel} 禁止动态 innerHTML`);
      assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 禁止空 catch`);
      assert.equal(/[A-Za-z]:\\/.test(src), false, `${rel} 禁止硬编码盘符`);
      assert.equal(/\b(document|window)\./.test(src), false, `${rel} 禁止 DOM 强依赖`);
      assert.equal(/from\s+['"]three['"]/.test(src), false, `${rel} 禁止 Three 静态依赖`);
    }
  }
});
