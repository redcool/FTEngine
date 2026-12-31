// Decision180QuestDialogueAndLocalization.test.mjs — 决策 #180 Wave 1B 单测：DAG 任务流 + 分支对话 + 存档往返 + 三语本地化热切 + 4 轮 +0/+0（<= 235L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createFtLocalizationTable, interpolateLocalizedTemplate, FT_LOCALIZATION_SNAPSHOT_SCHEMA } from '../core/FtLocalizationTable.js';
import { createFtQuestAndDialogueGraph, FT_QUEST_DIALOGUE_SNAPSHOT_SCHEMA, FT_QUEST_STATES } from '../gameplay/FtQuestAndDialogueGraph.js';
import { createFtGameplayAbilityAndTagSystem } from '../gameplay/FtGameplayAbilityAndTagSystem.js';
import { createFtSaveGameSlotManager } from '../world/FtSaveGameSlotManager.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createDemoLocalization() {
  return createFtLocalizationTable({
    defaultLocale: 'zh-CN',
    fallbackChain: ['en-US', 'zh-CN'],
    initialLocales: {
      'zh-CN': {
        'quest.intro.title': '初入河西走廊', 'quest.intro.obj': '与守窟长老交谈',
        'quest.relic.title': '寻回飞天残卷', 'quest.relic.obj': '收集石窟拓片',
        'dlg.elder.name': '守窟长老', 'dlg.elder.greet': '欢迎，{hero}，已收集 {count} 卷残页。',
        'dlg.choice.accept': '接受寻卷委托', 'dlg.choice.secret': '展示敦煌密印', 'ui.only_zh': '仅中文词条',
      },
      'en-US': {
        'quest.intro.title': 'Enter Hexi Corridor', 'quest.intro.obj': 'Speak with Cave Elder',
        'quest.relic.title': 'Recover Apsaras Scroll', 'quest.relic.obj': 'Collect Rubbings',
        'dlg.elder.name': 'Cave Elder', 'dlg.elder.greet': 'Welcome, {hero}, {count} scrolls recovered.',
        'dlg.choice.accept': 'Accept Relic Quest', 'dlg.choice.secret': 'Show Secret Seal',
      },
      'ja-JP': { 'quest.intro.title': '河西回廊へ', 'dlg.elder.name': '窟守の長老' },
    },
  });
}

test('D180-1: FtQuestAndDialogueGraph DAG 任务链解锁、环检测、多目标推进与 QuestTracker 直连', () => {
  const l10n = createDemoLocalization();
  const gas = createFtGameplayAbilityAndTagSystem({ initialAttributes: { reputation: { base: 10, min: 0, max: 100 } } });
  const rewards = [], transitions = [];
  const graph = createFtQuestAndDialogueGraph({
    gasSystem: gas, localization: l10n,
    onReward: (ev) => rewards.push(ev),
    onQuestStateChange: (ev) => transitions.push(ev),
  });

  graph.registerQuest({
    id: 'q_intro', titleKey: 'quest.intro.title', distanceMeters: 45,
    rewards: { gold: 120, grantTags: ['Quest.Intro.Done'] },
    objectives: [{ id: 'talk', labelKey: 'quest.intro.obj', target: 1 }],
  });
  graph.registerQuest({
    id: 'q_relic', titleKey: 'quest.relic.title', distanceMeters: 180,
    prerequisites: ['q_intro'], conditions: { requiredTags: ['Quest.Intro.Done'], minAttributes: { reputation: 10 } },
    objectives: [{ id: 'rubbing', labelKey: 'quest.relic.obj', target: 3 }],
  });
  graph.registerQuest({ id: 'q_fail_demo', title: '限时巡逻', objectives: [{ id: 'patrol', label: '巡逻东侧栈道', target: 2 }] });

  assert.equal(graph.getQuestState('q_intro'), FT_QUEST_STATES.AVAILABLE);
  assert.equal(graph.getQuestState('q_relic'), FT_QUEST_STATES.LOCKED);
  assert.equal(graph.startQuest('q_relic'), false, '前置未完成禁止开启');
  assert.equal(graph.startQuest('q_intro'), true);

  const trackerBefore = graph.toQuestTrackerItems();
  assert.equal(trackerBefore.length, 1);
  assert.equal(trackerBefore[0].title, '初入河西走廊');
  assert.equal(trackerBefore[0].objectives[0].completed, false);

  // 推进目标自动完成并解锁下游 DAG 任务与 GAS 奖励标签
  const step = graph.advanceObjective('q_intro', 'talk', 1);
  assert.equal(step.questState, FT_QUEST_STATES.COMPLETED);
  assert.equal(gas.tags.hasTag('Quest.Intro.Done'), true);
  assert.equal(rewards.length, 1);
  assert.equal(rewards[0].rewards.gold, 120);
  assert.equal(graph.getQuestState('q_relic'), FT_QUEST_STATES.AVAILABLE);

  // 切语种后 QuestTracker 与快照同步英文译文
  assert.equal(graph.startQuest('q_relic'), true);
  l10n.setLocale('en-US');
  assert.equal(graph.toQuestTrackerItems()[0].title, 'Recover Apsaras Scroll');

  // 失败状态与环形依赖 DAG 拦截
  assert.equal(graph.startQuest('q_fail_demo'), true);
  assert.equal(graph.failQuest('q_fail_demo'), true);
  assert.equal(graph.getQuestState('q_fail_demo'), FT_QUEST_STATES.FAILED);

  graph.registerQuest({ id: 'q_cycle_a', title: 'A', prerequisites: ['q_cycle_b'], objectives: [{ id: 'o', target: 1 }] });
  assert.throws(
    () => graph.registerQuest({ id: 'q_cycle_b', title: 'B', prerequisites: ['q_cycle_a'], objectives: [{ id: 'o', target: 1 }] }),
    /环形依赖/, 'DAG 环依赖必须立即拒绝并回滚',
  );
  assert.equal(graph.validateQuestDag().valid, true);
  assert.ok(transitions.length >= 4);
  graph.dispose(); gas.dispose(); l10n.dispose();
});

test('D180-2: 分支对话条件显隐、防死循环护栏与 FtSaveGameSlotManager 存档往返', async () => {
  const l10n = createDemoLocalization();
  const gas = createFtGameplayAbilityAndTagSystem();
  const graph = createFtQuestAndDialogueGraph({ gasSystem: gas, localization: l10n });
  graph.registerQuest({ id: 'q_relic', titleKey: 'quest.relic.title', objectives: [{ id: 'rubbing', labelKey: 'quest.relic.obj', target: 3 }] });
  graph.registerDialogueGraph({
    id: 'dlg_elder', entryNodeId: 'n_greet', maxStepsPerSession: 6,
    nodes: [
      {
        id: 'n_greet', speakerKey: 'dlg.elder.name', textKey: 'dlg.elder.greet', textParams: { hero: '林风', count: 2 },
        choices: [
          { id: 'c_accept', labelKey: 'dlg.choice.accept', nextNodeId: 'n_loop_a', actions: [{ type: 'start_quest', questId: 'q_relic' }, { type: 'grant_tag', tag: 'State.Seal.Owned' }] },
          { id: 'c_secret', labelKey: 'dlg.choice.secret', nextNodeId: 'n_end', conditions: { requiredTags: ['State.Seal.Owned'] }, actions: [{ type: 'advance_objective', questId: 'q_relic', objectiveId: 'rubbing', delta: 2 }] },
        ],
      },
      { id: 'n_loop_a', speakerKey: 'dlg.elder.name', text: '回到起始确认', choices: [{ id: 'c_back', label: '再次询问', nextNodeId: 'n_greet' }] },
      { id: 'n_end', speakerKey: 'dlg.elder.name', text: '密印已验明。', choices: [] },
    ],
  });

  const v1 = graph.startDialogue('dlg_elder');
  assert.equal(v1.speaker, '守窟长老');
  assert.equal(v1.text, '欢迎，林风，已收集 2 卷残页。');
  assert.deepEqual(v1.choices.map((c) => c.id), ['c_accept']);
  assert.deepEqual(v1.lockedChoices.map((c) => c.id), ['c_secret']);
  assert.equal(graph.selectDialogueChoice('c_secret'), null, '未满足条件选项禁止被强行触发');

  const v2 = graph.selectDialogueChoice('c_accept');
  assert.equal(v2.nodeId, 'n_loop_a');
  assert.equal(graph.getQuestState('q_relic'), FT_QUEST_STATES.ACTIVE);
  assert.equal(gas.tags.hasTag('State.Seal.Owned'), true);
  assert.deepEqual(graph.selectDialogueChoice('c_back').choices.map((c) => c.id), ['c_accept', 'c_secret']);

  // 串联 FtSaveGameSlotManager 执行多槽存档与无损恢复
  const saveMgr = createFtSaveGameSlotManager({ latestSchemaVersion: 1, storageMode: 'memory' });
  const saveRes = await saveMgr.saveSlot('slot_1', { questDialogue: graph.captureState(), gasTags: gas.tags.getActiveTags() });
  assert.equal(saveRes.ok, true);
  graph.selectDialogueChoice('c_secret');
  assert.equal(graph.toQuestTrackerItems()[0].objectives[0].current, 2);

  const loaded = await saveMgr.loadSlot('slot_1');
  assert.equal(loaded.ok, true);
  assert.equal(graph.restoreState(loaded.data.questDialogue), true);
  assert.equal(graph.toQuestTrackerItems()[0].objectives[0].current, 0, '读档必须完整还原任务进度与活跃对话节点');
  assert.equal(graph.getActiveDialogue().nodeId, 'n_greet');

  const snap = graph.getQuestDialogueDebugSnapshot();
  assert.equal(snap.schemaVersion, FT_QUEST_DIALOGUE_SNAPSHOT_SCHEMA);
  assert.equal(snap.dialogue.choices.length, 2);

  // 连续循环对话触发防死循环护栏
  let res = graph.selectDialogueChoice('c_accept'), guardHit = false;
  for (let i = 0; i < 10; i += 1) {
    res = graph.selectDialogueChoice(res?.nodeId === 'n_loop_a' ? 'c_back' : 'c_accept');
    if (res?.loopGuardTriggered) { guardHit = true; break; }
  }
  assert.equal(guardHit, true, '循环对话达到 maxStepsPerSession 必须触发防死循环退出');
  assert.equal(graph.getQuestDialogueDebugSnapshot().stats.loopGuardTrips, 1);
  saveMgr.dispose(); graph.dispose(); gas.dispose(); l10n.dispose();
});

test('D180-3: FtLocalizationTable 三语热切、多级回退链、防注入插值与缺失键审计', () => {
  const l10n = createDemoLocalization();
  const switchEvents = [];
  const unsub = l10n.subscribeLocaleChange((next, prev) => switchEvents.push(`${prev}->${next}`));

  assert.equal(interpolateLocalizedTemplate('Hi {name}!', { name: '$&<script>' }, { sanitizeHtml: true }), 'Hi $&amp;&lt;script&gt;!');
  assert.equal(interpolateLocalizedTemplate('Count={count}', { count: 42 }), 'Count=42');

  // ja-JP 缺失键逐级回退：ja-JP -> en-US -> zh-CN -> raw key
  l10n.setLocale('ja-JP');
  assert.deepEqual(switchEvents, ['zh-CN->ja-JP']);
  assert.equal(l10n.t('quest.intro.title'), '河西回廊へ');
  assert.equal(l10n.t('quest.relic.title'), 'Recover Apsaras Scroll');
  assert.equal(l10n.t('ui.only_zh'), '仅中文词条');
  assert.equal(l10n.t('ui.unknown.key'), 'ui.unknown.key');

  const audit = l10n.getMissingKeyAudit();
  assert.equal(audit.length, 3);
  assert.equal(audit.find((m) => m.key === 'quest.relic.title')?.fallbackLocale, 'en-US');
  assert.equal(audit.find((m) => m.key === 'ui.unknown.key')?.fallbackLocale, null);
  assert.equal(l10n.auditLocaleCoverage('ja-JP', 'zh-CN').translatedCount, 2);

  const snap = l10n.getLocalizationDebugSnapshot();
  assert.equal(snap.schemaVersion, FT_LOCALIZATION_SNAPSHOT_SCHEMA);
  assert.equal(snap.locale, 'ja-JP');
  assert.equal(snap.locales.length, 3);
  assert.equal(snap.tables['zh-CN']['ui.only_zh'], '仅中文词条');
  assert.equal(snap.subscriberCount, 1);
  unsub();
  assert.equal(l10n.getLocalizationDebugSnapshot().subscriberCount, 0);
  l10n.dispose();
});

test('D180-4: 4 轮生命周期 +0/+0 闭环、文件行数上限与卫生红线门禁', () => {
  for (let round = 0; round < 4; round += 1) {
    const l10n = createDemoLocalization();
    const unsubs = [l10n.subscribeLocaleChange(() => {}), l10n.subscribeLocaleChange(() => {})];
    assert.equal(l10n.getLocalizationDebugSnapshot().subscriberCount, 2);
    l10n.setLocale('en-US');
    for (const u of unsubs) u();
    assert.equal(l10n.getLocalizationDebugSnapshot().subscriberCount, 0);

    const g = createFtQuestAndDialogueGraph({ localization: l10n });
    g.registerQuest({ id: `q_${round}`, title: 'T', objectives: [{ id: 'o', target: 1 }] });
    g.startQuest(`q_${round}`);
    g.advanceObjective(`q_${round}`, 'o', 1);
    g.dispose(); l10n.dispose();
    assert.equal(g.getQuestDialogueDebugSnapshot().quests.length, 0);
    assert.equal(l10n.getLocalizationDebugSnapshot().locales.length, 0);
  }

  const targets = [
    { rel: 'core/FtLocalizationTable.js', maxLines: 320, isSource: true },
    { rel: 'gameplay/FtQuestAndDialogueGraph.js', maxLines: 320, isSource: true },
    { rel: 'tests/Decision180QuestDialogueAndLocalization.test.mjs', maxLines: 240, isSource: false },
  ];
  for (const t of targets) {
    const src = fs.readFileSync(path.join(ROOT_DIR, t.rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= t.maxLines, `${t.rel} 行数 ${lines} 超出上限 ${t.maxLines}`);
    if (t.isSource) {
      assert.equal(/\b(?:document|window)\./.test(src), false, `${t.rel} 禁止强耦合 DOM`);
      assert.equal(/\bTHREE\./.test(src), false, `${t.rel} 禁止裸 THREE 耦合`);
      assert.equal(/\.innerHTML\b/.test(src), false, `${t.rel} 禁止使用 .innerHTML`);
      assert.equal(/catch\s*\([^)]*\)\s*\{\s*\}/.test(src), false, `${t.rel} 禁止空 catch`);
      assert.equal(/[A-Za-z]:\\/.test(src), false, `${t.rel} 禁止硬编码盘符`);
    }
  }
});
