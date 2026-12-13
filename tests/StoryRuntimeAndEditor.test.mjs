import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DIALOGUE_MODES,
  STORY_RUNNER_STATES,
  STORY_STEP_TYPES,
  STORY_TRIGGER_TYPES,
  createStoryRunner,
  createStoryWorldAdapter,
  validateStoryScript,
} from '../world/story-runtime/index.js';
import {
  createDefaultStoryDemoStage,
  createDefaultZhangYuanArrivalStory,
  createStoryStageState,
  validateEditorSavePath,
} from '../editor/index.js';

test('StorySchemaValidator: 合法剧本 0 错，非法指令/缺失 goto/NaN 坐标拦截，环路与未声明角色告警', () => {
  const validStory = createDefaultZhangYuanArrivalStory();
  const okReport = validateStoryScript(validStory);
  assert.equal(okReport.valid, true);
  assert.equal(okReport.errors.length, 0);
  assert.equal(okReport.warnings.length, 0);

  // 非法指令、缺失 goto 目标、NaN 坐标、parallel 内嵌套 choice
  const badStory = {
    schemaVersion: 1,
    id: 'bad_story',
    title: '非法剧本测试',
    trigger: { type: 'manual' },
    actors: ['npc_chenjie'],
    steps: [
      { id: 's0', type: 'unknown_op' },
      { id: 's1', type: 'actor_move', actor: 'npc_ghost', to: [1, Number.NaN, 3], speed: -5 },
      {
        id: 's2',
        type: 'choice',
        options: [
          { id: 'a', label: '跳去不存在节点', goto: 'missing_step' },
          { id: 'b', label: '回跳环路', goto: 's1' },
        ],
      },
      {
        id: 's3',
        type: 'parallel',
        tracks: [{ type: 'choice', options: [{ id: 'x', label: '非法嵌套' }] }],
      },
    ],
  };
  const badReport = validateStoryScript(badStory);
  assert.equal(badReport.valid, false);
  assert.ok(badReport.errors.some((e) => e.includes('未知')));
  assert.ok(badReport.errors.some((e) => e.includes('3 维有限数值')));
  assert.ok(badReport.errors.some((e) => e.includes('速度非法')));
  assert.ok(badReport.errors.some((e) => e.includes('missing_step')));
  assert.ok(badReport.errors.some((e) => e.includes('嵌套 choice')));
  assert.ok(badReport.warnings.some((w) => w.includes('未在顶层 actors')));
  assert.ok(badReport.warnings.some((w) => w.includes('环路风险')));
});

test('StoryRunner: 6 类指令、parallel(lead/all)、choice 分支、skip() 保底提交 state 与 serialize/restore', () => {
  const logs = [];
  const adapter = {
    onDialogue: (e) => logs.push(`dlg:${e.mode}:${e.speaker}:${e.text}`),
    onCue: (e) => logs.push(`cue:${e.anim}`),
    onStateChange: (e) => logs.push(`state:${JSON.stringify(e.setFlags)}:${e.questAdvance || ''}`),
    onChoicePrompt: (e) => logs.push(`choice:${e.options.length}`),
    startActorMove: () => ({ done: true }),
    updateActorMove: () => ({ done: true }),
  };

  const branchingStory = {
    schemaVersion: 1,
    id: 'test_branching_story',
    title: '全指令分支与跳过保底测试',
    trigger: {
      type: STORY_TRIGGER_TYPES.ENTER_ZONE,
      zoneId: 'east_gate',
      once: true,
      requireFlags: ['prologue_started'],
      forbidFlags: ['branch_done'],
    },
    actors: ['npc_linchuan'],
    steps: [
      { id: 's_modal', type: STORY_STEP_TYPES.DIALOGUE, mode: DIALOGUE_MODES.MODAL, speaker: '林川', text: '前方有动静。' },
      { id: 's_wait_flag', type: STORY_STEP_TYPES.WAIT, untilFlag: 'door_opened' },
      {
        id: 's_choice',
        type: STORY_STEP_TYPES.CHOICE,
        prompt: '选择策略',
        options: [
          { id: 'opt_a', label: '走 A 线', goto: 's_branch_a', setFlags: { picked_a: true } },
          { id: 'opt_b', label: '走 B 线', goto: 's_final_state', setFlags: { picked_b: true } },
        ],
      },
      { id: 's_branch_a', type: STORY_STEP_TYPES.CUE, anim: 'salute', durationSec: 0.5 },
      {
        id: 's_par_lead',
        type: STORY_STEP_TYPES.PARALLEL,
        waitMode: 'lead',
        tracks: [
          { type: STORY_STEP_TYPES.WAIT, durationSec: 0.2 },
          { type: STORY_STEP_TYPES.WAIT, durationSec: 5.0 },
        ],
      },
      { id: 's_final_state', type: STORY_STEP_TYPES.STATE, setFlags: { branch_done: true }, questAdvance: 'q_next' },
    ],
  };

  const runner = createStoryRunner({ worldAdapter: adapter, initialFlags: { prologue_started: true } });
  runner.registerStory(branchingStory);

  // 触发器匹配启动 -> 停在无 durationSec 的 modal 对话等待点击推进
  const trig = runner.dispatchTrigger({ type: STORY_TRIGGER_TYPES.ENTER_ZONE, zoneId: 'east_gate' });
  assert.equal(trig.triggered, true);
  assert.equal(runner.getSnapshot().currentStepId, 's_modal');
  assert.equal(runner.advanceDialogue(), true);

  // 进入 wait(untilFlag='door_opened')，未置位前保持停留，置位后自动前进至 choice
  runner.step(1.0);
  assert.equal(runner.getSnapshot().currentStepId, 's_wait_flag');
  runner.setFlag('door_opened', true);
  runner.step(0.05);
  assert.equal(runner.getSnapshot().state, STORY_RUNNER_STATES.WAITING_CHOICE);

  // 选择 opt_a 跳转至 s_branch_a 并写入 picked_a
  const chRes = runner.selectChoice('opt_a');
  assert.equal(chRes.accepted, true);
  assert.equal(runner.getFlag('picked_a'), true);
  assert.equal(runner.getSnapshot().currentStepId, 's_branch_a');

  // 推进完成 cue(0.5s) 进入 parallel(waitMode='lead')，推进 0.25s 主轨完成即退出并行块并提交 s_final_state
  runner.step(0.55);
  assert.equal(runner.getSnapshot().currentStepId, 's_par_lead');
  runner.step(0.25);
  assert.equal(runner.getSnapshot().state, STORY_RUNNER_STATES.COMPLETED);
  assert.equal(runner.getFlag('branch_done'), true);

  // 校验 once=true 防重复触发 + serialize/restore 持久化
  const saved = runner.serializeState();
  const runner2 = createStoryRunner({ worldAdapter: adapter });
  runner2.registerStory(branchingStory);
  runner2.restoreState(saved);
  assert.equal(runner2.dispatchTrigger({ type: STORY_TRIGGER_TYPES.ENTER_ZONE, zoneId: 'east_gate' }).triggered, false);

  // 校验 skip() 保底提交：从第 0 步起演后立即 skip，剩余所有 state（含 s_final_state）必须按序落账
  const runnerSkip = createStoryRunner({ worldAdapter: adapter });
  runnerSkip.playFromStep(branchingStory, 0);
  const skipRes = runnerSkip.skip();
  assert.equal(skipRes.skipped, true);
  assert.equal(skipRes.committedStates, 1);
  assert.equal(runnerSkip.getFlag('branch_done'), true);
  assert.equal(runnerSkip.getSnapshot().state, STORY_RUNNER_STATES.COMPLETED);
});

test('StoryWorldAdapter × ai-kit A*: 张远 3 人与陈姐接应实演绕墙不穿墙，follow 跟随零卡死并提交任务状态', () => {
  const stage = createDefaultStoryDemoStage();
  const actors = structuredClone(stage.initialActors);
  const story = createDefaultZhangYuanArrivalStory();
  let questAdvancedTo = null;
  let steppedInsideWall = false;

  const adapter = createStoryWorldAdapter({
    navGrid: stage.navGrid,
    resolveAnchor: (name) => stage.anchors[name] || null,
    getActor: (id) => actors[id] || null,
    onActorMoved: ({ position }) => {
      const g = stage.navGrid.worldToGrid(position.x, position.z);
      if (!stage.navGrid.isWalkable(g.gx, g.gz)) {
        steppedInsideWall = true;
      }
    },
    onStateChange: (ev) => {
      if (ev.questAdvance) questAdvancedTo = ev.questAdvance;
    },
  });

  const runner = createStoryRunner({ worldAdapter: adapter });
  runner.registerStory(story);
  const trig = runner.dispatchTrigger({ type: STORY_TRIGGER_TYPES.AFTER_DIALOGUE, npcId: 'npc_zhangyuan' });
  assert.equal(trig.triggered, true);

  // 模拟最多 30 秒推进完整剧情（陈姐从 B04 绕墙跑向东村口 -> 接娃 -> 带张远 3 人绕墙返回 B04 诊所）
  for (let i = 0; i < 600; i += 1) {
    const snap = runner.step(0.05);
    if (snap.state === STORY_RUNNER_STATES.COMPLETED) break;
  }

  assert.equal(steppedInsideWall, false, 'A* 寻路移动全过程绝不能穿入东村口障碍实墙');
  assert.equal(runner.getSnapshot().state, STORY_RUNNER_STATES.COMPLETED, 'follow 跟随必须随领队抵达自动收敛，严禁卡死');
  assert.equal(runner.getFlag('zhangyuan_in_clinic'), true);
  assert.equal(questAdvancedTo, 'go_see_chief_zhou');

  // 确认陈姐已到达 B04_clinic_inside (-9.2, 0, -0.5)，且张远 3 人均已跟随回到诊所西侧 (x < -3)
  assert.ok(Math.hypot(actors.npc_chenjie.position.x - (-9.2), actors.npc_chenjie.position.z - (-0.5)) < 0.35);
  assert.ok(actors.npc_zhangyuan.position.x < -3.0, '张远应已跟随陈姐绕过掩体墙回到诊所区域');
  assert.ok(actors.npc_woman_baby.position.x < -3.0, '抱娃妇女应已跟随陈姐回到诊所区域');
});

test('StoryStageState & EditorSaveBridge: 卡片流增删改排、📍场景拾点 Undo/Redo 与 stories 保存白名单', () => {
  const stage = createStoryStageState();
  const initialCount = stage.getActiveStory().steps.length;

  // 插入一条 actor_move 指令
  const newIdx = stage.insertStep(STORY_STEP_TYPES.ACTOR_MOVE, 1);
  assert.equal(newIdx, 1);
  assert.equal(stage.getActiveStory().steps.length, initialCount + 1);

  // 模拟「📍 场景拾点」写入坐标 [4.25, 0, -3.75]
  assert.equal(stage.setActorMoveTargetPoint(newIdx, [4.253, 0, -3.749]), true);
  assert.deepEqual(stage.getActiveStory().steps[newIdx].to, [4.25, 0, -3.75]);

  // Undo 撤回拾点 -> 再 Undo 撤回插入 -> Redo 恢复插入
  stage.commandStack.undo();
  assert.deepEqual(stage.getActiveStory().steps[newIdx].to, [2, 0, 4]);
  stage.commandStack.undo();
  assert.equal(stage.getActiveStory().steps.length, initialCount);
  stage.commandStack.redo();
  assert.equal(stage.getActiveStory().steps.length, initialCount + 1);

  // 上移/下移与校验通过
  assert.equal(stage.moveStep(1, 2), true);
  assert.equal(stage.validateActiveStory().valid, true);

  // EditorSaveBridge stories 白名单校验
  assert.equal(validateEditorSavePath('content/data/stories/ch0_zhangyuan_arrival.story.json', 'story').valid, true);
  assert.equal(validateEditorSavePath('content/data/stories/../hack.story.json', 'story').valid, false);
  assert.equal(validateEditorSavePath('content/data/prefabs/ch0.story.json', 'story').valid, false);
});
