// StoryStageState.js — FTEditor 第 4 标签页 Story 轻量剧情编辑器纯逻辑状态内核（100% Node 可单测）。
// 职责：
//   1. 管理多份 .story.json 剧本、当前选中指令索引与子轨索引，提供竖向卡片流增/删/移/复/改并全量接入 EditorCommandStack（Undo/Redo）。
//   2. 实时对接 StorySchemaValidator 输出校验结果，支持「📍场景拾点」将 3D 地面坐标 [x, y, z] 直接写入 actor_move 并入撤销栈。
//   3. 内置钢骨村东村口「张远 3 人抵达 + 陈姐从 B04 绕墙跑来接应带回诊所」标准演示剧本与带障碍墙导航网格，开箱即试演。

import { NAV_CELL_BLOCKED, createNavigationGrid } from '../ai/GridAStarAndFlowField.js';
import {
  DIALOGUE_MODES,
  STORY_SCHEMA_VERSION,
  STORY_STEP_TYPES,
  STORY_TRIGGER_TYPES,
  validateStoryScript,
} from '../world/story-runtime/StorySchemaValidator.js';
import { createEditorCommandStack } from './EditorCommandStack.js';

/**
 * 构造钢骨村东村口正典演示剧本：张远 3 人抵达 + 陈姐从 B04 诊所绕墙赶来接娃带回诊所。
 */
export function createDefaultZhangYuanArrivalStory() {
  return {
    schemaVersion: STORY_SCHEMA_VERSION,
    id: 'ch0_zhangyuan_arrival',
    title: '东村口：张远三人抵达与陈姐接应',
    trigger: {
      type: STORY_TRIGGER_TYPES.AFTER_DIALOGUE,
      npcId: 'npc_zhangyuan',
      once: true,
      requireFlags: [],
      forbidFlags: ['zhangyuan_in_clinic'],
    },
    actors: ['npc_chenjie', 'npc_zhangyuan', 'npc_thin_man', 'npc_woman_baby'],
    steps: [
      {
        id: 'step_chenjie_arrive',
        type: STORY_STEP_TYPES.PARALLEL,
        waitMode: 'all',
        tracks: [
          {
            type: STORY_STEP_TYPES.ACTOR_MOVE,
            actor: 'npc_chenjie',
            from: 'B04_door',
            to: [5.2, 0, -0.8],
            speed: 'jog',
            faceTarget: 'npc_woman_baby',
          },
          {
            type: STORY_STEP_TYPES.DIALOGUE,
            mode: DIALOGUE_MODES.BARK,
            speaker: '陈姐',
            actor: 'npc_chenjie',
            text: '快把娃给我！林川，帮着挡一下风！',
            durationSec: 2.6,
          },
        ],
      },
      {
        id: 'step_handover_cue',
        type: STORY_STEP_TYPES.CUE,
        actor: 'npc_chenjie',
        anim: 'interact_receive',
        lookAt: 'npc_woman_baby',
        durationSec: 1.0,
      },
      {
        id: 'step_zhangyuan_thanks',
        type: STORY_STEP_TYPES.DIALOGUE,
        mode: DIALOGUE_MODES.BARK,
        speaker: '张远',
        actor: 'npc_zhangyuan',
        text: '多谢……娃烧了一路，拜托大姐了。',
        durationSec: 2.2,
      },
      {
        id: 'step_escort_to_clinic',
        type: STORY_STEP_TYPES.PARALLEL,
        waitMode: 'all',
        tracks: [
          {
            type: STORY_STEP_TYPES.ACTOR_MOVE,
            actor: 'npc_chenjie',
            to: 'B04_clinic_inside',
            speed: 'walk',
          },
          {
            type: STORY_STEP_TYPES.ACTOR_MOVE,
            actor: 'npc_zhangyuan',
            follow: 'npc_chenjie',
            offset: [-1.1, 0, -1.2],
            speed: 'walk',
            stopDistance: 1.5,
          },
          {
            type: STORY_STEP_TYPES.ACTOR_MOVE,
            actor: 'npc_thin_man',
            follow: 'npc_chenjie',
            offset: [1.0, 0, -1.7],
            speed: 'walk',
            stopDistance: 1.7,
          },
          {
            type: STORY_STEP_TYPES.ACTOR_MOVE,
            actor: 'npc_woman_baby',
            follow: 'npc_chenjie',
            offset: [0.0, 0, -0.9],
            speed: 'walk',
            stopDistance: 1.3,
          },
        ],
      },
      {
        id: 'step_commit_state',
        type: STORY_STEP_TYPES.STATE,
        setFlags: { zhangyuan_in_clinic: true },
        questAdvance: 'go_see_chief_zhou',
      },
    ],
  };
}

/**
 * 创建带东村口障碍掩体墙的真实 A* 寻路试演舞台数据（验证剧情角色绕墙不穿墙）。
 */
export function createDefaultStoryDemoStage() {
  const navGrid = createNavigationGrid({
    width: 28,
    height: 20,
    cellSizeMeters: 1.0,
    originX: -14,
    originZ: -10,
  });
  // 在 B04 诊所(-7, 0) 与 东村口(+6, 0) 之间立起一道 6m 宽残墙掩体（x in [-1, 1], z in [-3, 3]），迫使 A* 从北侧或南侧真实绕行
  navGrid.setRectCostWorld(-1.0, 0.9, -3.0, 2.9, NAV_CELL_BLOCKED);

  const anchors = {
    B04_door: [-6.5, 0, -0.5],
    B04_clinic_inside: [-9.2, 0, -0.5],
    east_gate: [7.5, 0, -0.5],
  };

  const initialActors = {
    npc_chenjie: {
      id: 'npc_chenjie',
      name: '陈姐',
      colorHex: '#34d399',
      position: { x: -6.5, y: 0, z: -0.5 },
      yawRadians: Math.PI * 0.5,
    },
    npc_zhangyuan: {
      id: 'npc_zhangyuan',
      name: '张远',
      colorHex: '#facc15',
      position: { x: 6.4, y: 0, z: -0.2 },
      yawRadians: -Math.PI * 0.5,
    },
    npc_thin_man: {
      id: 'npc_thin_man',
      name: '精瘦男子',
      colorHex: '#60a5fa',
      position: { x: 7.4, y: 0, z: -1.4 },
      yawRadians: -Math.PI * 0.5,
    },
    npc_woman_baby: {
      id: 'npc_woman_baby',
      name: '抱娃妇女',
      colorHex: '#fb923c',
      position: { x: 6.9, y: 0, z: 0.9 },
      yawRadians: -Math.PI * 0.5,
    },
  };

  const obstacles = [
    { id: 'wall_east_gate_barricade', label: '东村口残墙掩体 (A* 绕障区)', center: [0, 1.1, 0], size: [2.0, 2.2, 6.0], colorHex: '#4b5563' },
    { id: 'bldg_b04_clinic', label: 'B04 诊所', center: [-9.8, 1.3, -0.5], size: [4.2, 2.6, 5.2], colorHex: '#3b4b5e' },
  ];

  return { navGrid, anchors, initialActors, obstacles };
}

/**
 * 构造各类原子指令与并行块的默认模板。
 */
export function createDefaultStepTemplate(stepType = STORY_STEP_TYPES.DIALOGUE, seq = 1) {
  const suffix = String(seq);
  if (stepType === STORY_STEP_TYPES.ACTOR_MOVE) {
    return {
      id: `step_move_${suffix}`,
      type: STORY_STEP_TYPES.ACTOR_MOVE,
      actor: 'npc_chenjie',
      to: [2.0, 0, 4.0],
      speed: 'walk',
    };
  }
  if (stepType === STORY_STEP_TYPES.CHOICE) {
    return {
      id: `step_choice_${suffix}`,
      type: STORY_STEP_TYPES.CHOICE,
      prompt: '选择下一步行动',
      options: [
        { id: 'opt_help', label: '立刻协助护送', setFlags: { helped_escort: true } },
        { id: 'opt_watch', label: '留守东村口警戒', setFlags: { guarded_gate: true } },
      ],
    };
  }
  if (stepType === STORY_STEP_TYPES.CUE) {
    return {
      id: `step_cue_${suffix}`,
      type: STORY_STEP_TYPES.CUE,
      actor: 'npc_chenjie',
      anim: 'wave',
      durationSec: 1.0,
    };
  }
  if (stepType === STORY_STEP_TYPES.STATE) {
    return {
      id: `step_state_${suffix}`,
      type: STORY_STEP_TYPES.STATE,
      setFlags: { custom_flag: true },
      questAdvance: '',
    };
  }
  if (stepType === STORY_STEP_TYPES.WAIT) {
    return {
      id: `step_wait_${suffix}`,
      type: STORY_STEP_TYPES.WAIT,
      durationSec: 1.0,
    };
  }
  if (stepType === STORY_STEP_TYPES.PARALLEL) {
    return {
      id: `step_parallel_${suffix}`,
      type: STORY_STEP_TYPES.PARALLEL,
      waitMode: 'all',
      tracks: [
        { type: STORY_STEP_TYPES.ACTOR_MOVE, actor: 'npc_chenjie', to: [3.5, 0, -4.0], speed: 'jog' },
        { type: STORY_STEP_TYPES.DIALOGUE, mode: DIALOGUE_MODES.BARK, speaker: '陈姐', actor: 'npc_chenjie', text: '这边走！', durationSec: 2.0 },
      ],
    };
  }
  return {
    id: `step_dialogue_${suffix}`,
    type: STORY_STEP_TYPES.DIALOGUE,
    mode: DIALOGUE_MODES.BARK,
    speaker: '张远',
    actor: 'npc_zhangyuan',
    text: '前面就是钢骨村东口了。',
    durationSec: 2.2,
  };
}

/**
 * 创建 Story 编辑器纯逻辑状态管理器（全量操作接入 EditorCommandStack 支持 Ctrl+Z / Ctrl+Y）。
 */
export function createStoryStageState({
  stories = [createDefaultZhangYuanArrivalStory()],
  commandStack = createEditorCommandStack(),
} = {}) {
  const storyList = Array.isArray(stories) && stories.length > 0
    ? structuredClone(stories)
    : [createDefaultZhangYuanArrivalStory()];

  let activeStoryId = storyList[0].id;
  let selectedStepIndex = 0;
  let selectedSubTrackIndex = 0;
  let idSeed = 100;

  function getActiveStoryRef() {
    return storyList.find((s) => s.id === activeStoryId) || storyList[0] || null;
  }

  function clampSelection() {
    const story = getActiveStoryRef();
    if (!story || !story.steps.length) {
      selectedStepIndex = -1;
      selectedSubTrackIndex = 0;
      return;
    }
    selectedStepIndex = Math.max(0, Math.min(story.steps.length - 1, selectedStepIndex));
    const st = story.steps[selectedStepIndex];
    if (st?.type === STORY_STEP_TYPES.PARALLEL && Array.isArray(st.tracks) && st.tracks.length > 0) {
      selectedSubTrackIndex = Math.max(0, Math.min(st.tracks.length - 1, selectedSubTrackIndex));
    } else {
      selectedSubTrackIndex = 0;
    }
  }

  function mutateActiveStoryWithUndo(label, mutatorFn) {
    const story = getActiveStoryRef();
    if (!story) return false;
    const before = structuredClone(story);
    const beforeSel = { step: selectedStepIndex, sub: selectedSubTrackIndex };
    const working = structuredClone(story);
    mutatorFn(working);
    const after = working;
    const afterSel = { step: selectedStepIndex, sub: selectedSubTrackIndex };

    commandStack.execute({
      label,
      do() {
        const idx = storyList.findIndex((s) => s.id === before.id || s.id === after.id);
        if (idx !== -1) storyList[idx] = structuredClone(after);
        activeStoryId = after.id;
        selectedStepIndex = afterSel.step;
        selectedSubTrackIndex = afterSel.sub;
        clampSelection();
      },
      undo() {
        const idx = storyList.findIndex((s) => s.id === after.id || s.id === before.id);
        if (idx !== -1) storyList[idx] = structuredClone(before);
        activeStoryId = before.id;
        selectedStepIndex = beforeSel.step;
        selectedSubTrackIndex = beforeSel.sub;
        clampSelection();
      },
    });
    return true;
  }

  function selectStory(storyId) {
    const found = storyList.find((s) => s.id === storyId);
    if (!found) return false;
    activeStoryId = found.id;
    selectedStepIndex = 0;
    selectedSubTrackIndex = 0;
    clampSelection();
    return true;
  }

  function createStory(title = '新建剧情剧本') {
    const newId = `story_custom_${++idSeed}`;
    const nextStory = {
      schemaVersion: STORY_SCHEMA_VERSION,
      id: newId,
      title,
      trigger: { type: STORY_TRIGGER_TYPES.MANUAL, once: true, requireFlags: [], forbidFlags: [] },
      actors: ['npc_chenjie', 'npc_zhangyuan'],
      steps: [createDefaultStepTemplate(STORY_STEP_TYPES.DIALOGUE, idSeed)],
    };
    storyList.push(nextStory);
    activeStoryId = newId;
    selectedStepIndex = 0;
    selectedSubTrackIndex = 0;
    return structuredClone(nextStory);
  }

  function duplicateActiveStory() {
    const cur = getActiveStoryRef();
    if (!cur) return null;
    const copy = structuredClone(cur);
    copy.id = `${cur.id}_copy_${++idSeed}`;
    copy.title = `${cur.title} (副本)`;
    storyList.push(copy);
    activeStoryId = copy.id;
    selectedStepIndex = 0;
    selectedSubTrackIndex = 0;
    return structuredClone(copy);
  }

  function selectStep(stepIndex, subTrackIndex = 0) {
    selectedStepIndex = Math.floor(Number(stepIndex) || 0);
    selectedSubTrackIndex = Math.floor(Number(subTrackIndex) || 0);
    clampSelection();
    return { selectedStepIndex, selectedSubTrackIndex };
  }

  function insertStep(stepTypeOrObj, insertAtIndex = null) {
    const stepObj =
      typeof stepTypeOrObj === 'string'
        ? createDefaultStepTemplate(stepTypeOrObj, ++idSeed)
        : structuredClone(stepTypeOrObj);
    const story = getActiveStoryRef();
    const targetIdx =
      insertAtIndex === null || insertAtIndex === undefined
        ? Math.min(story.steps.length, Math.max(0, selectedStepIndex + 1))
        : Math.max(0, Math.min(story.steps.length, Math.floor(insertAtIndex)));

    mutateActiveStoryWithUndo(`Insert ${stepObj.type}`, (draft) => {
      draft.steps.splice(targetIdx, 0, stepObj);
      selectedStepIndex = targetIdx;
      selectedSubTrackIndex = 0;
    });
    return selectedStepIndex;
  }

  function moveStep(fromIndex, toIndex) {
    const story = getActiveStoryRef();
    if (!story) return false;
    if (fromIndex < 0 || fromIndex >= story.steps.length || toIndex < 0 || toIndex >= story.steps.length || fromIndex === toIndex) {
      return false;
    }
    return mutateActiveStoryWithUndo(`Reorder Step ${fromIndex}→${toIndex}`, (draft) => {
      const [item] = draft.steps.splice(fromIndex, 1);
      draft.steps.splice(toIndex, 0, item);
      selectedStepIndex = toIndex;
      selectedSubTrackIndex = 0;
    });
  }

  function duplicateStep(index) {
    const story = getActiveStoryRef();
    if (!story || index < 0 || index >= story.steps.length) return false;
    return mutateActiveStoryWithUndo(`Duplicate Step #${index}`, (draft) => {
      const copy = structuredClone(draft.steps[index]);
      if (copy.id) copy.id = `${copy.id}_${++idSeed}`;
      draft.steps.splice(index + 1, 0, copy);
      selectedStepIndex = index + 1;
      selectedSubTrackIndex = 0;
    });
  }

  function deleteStep(index) {
    const story = getActiveStoryRef();
    if (!story || index < 0 || index >= story.steps.length || story.steps.length <= 1) return false;
    return mutateActiveStoryWithUndo(`Delete Step #${index}`, (draft) => {
      draft.steps.splice(index, 1);
      selectedStepIndex = Math.max(0, Math.min(draft.steps.length - 1, index));
      selectedSubTrackIndex = 0;
    });
  }

  function updateStep(index, patch, subTrackIndex = null) {
    const story = getActiveStoryRef();
    if (!story || index < 0 || index >= story.steps.length) return false;
    return mutateActiveStoryWithUndo(`Edit Step #${index}`, (draft) => {
      const target = draft.steps[index];
      if (
        subTrackIndex !== null &&
        target.type === STORY_STEP_TYPES.PARALLEL &&
        Array.isArray(target.tracks) &&
        target.tracks[subTrackIndex]
      ) {
        target.tracks[subTrackIndex] = { ...target.tracks[subTrackIndex], ...structuredClone(patch) };
      } else {
        draft.steps[index] = { ...target, ...structuredClone(patch) };
      }
    });
  }

  /**
   * 专供「📍 场景拾点」调用：将 3D 视口地面射线命中坐标 [x, y, z] 填入指定 actor_move（自动入 Undo/Redo 栈）。
   */
  function setActorMoveTargetPoint(stepIndex, xyz, subTrackIndex = null) {
    if (!Array.isArray(xyz) || xyz.length < 3) return false;
    const rounded = [
      Number(Number(xyz[0]).toFixed(2)),
      Number(Number(xyz[1]).toFixed(2)),
      Number(Number(xyz[2]).toFixed(2)),
    ];
    const story = getActiveStoryRef();
    if (!story || stepIndex < 0 || stepIndex >= story.steps.length) return false;

    const step = story.steps[stepIndex];
    if (step.type === STORY_STEP_TYPES.ACTOR_MOVE) {
      return mutateActiveStoryWithUndo(`Pick Point [${rounded.join(', ')}]`, (draft) => {
        draft.steps[stepIndex].to = rounded;
      });
    }
    if (step.type === STORY_STEP_TYPES.PARALLEL && Array.isArray(step.tracks)) {
      const trackIdx =
        subTrackIndex !== null && step.tracks[subTrackIndex]?.type === STORY_STEP_TYPES.ACTOR_MOVE
          ? subTrackIndex
          : step.tracks.findIndex((t) => t.type === STORY_STEP_TYPES.ACTOR_MOVE);
      if (trackIdx === -1) return false;
      return mutateActiveStoryWithUndo(`Pick Point [${rounded.join(', ')}]`, (draft) => {
        draft.steps[stepIndex].tracks[trackIdx].to = rounded;
        selectedSubTrackIndex = trackIdx;
      });
    }
    return false;
  }

  function validateActiveStory() {
    const story = getActiveStoryRef();
    return validateStoryScript(story);
  }

  function serializeActiveStoryJson(pretty = true) {
    const story = getActiveStoryRef();
    return JSON.stringify(story, null, pretty ? 2 : 0);
  }

  return {
    commandStack,
    getStories: () => storyList.map((s) => structuredClone(s)),
    getActiveStory: () => structuredClone(getActiveStoryRef()),
    getSelection: () => ({ activeStoryId, selectedStepIndex, selectedSubTrackIndex }),
    selectStory,
    createStory,
    duplicateActiveStory,
    selectStep,
    insertStep,
    moveStep,
    duplicateStep,
    deleteStep,
    updateStep,
    setActorMoveTargetPoint,
    validateActiveStory,
    serializeActiveStoryJson,
  };
}
