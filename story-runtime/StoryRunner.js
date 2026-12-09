// StoryRunner.js — 零 DOM、确定性配置化剧情状态机解释器（FTEngine/story-runtime）。
// 特性：
//   1. 支持 trigger 自动匹配（after_dialogue / enter_zone / binoculars_spot / flag_changed / manual + once/requireFlags/forbidFlags）。
//   2. 支持 6 类原子指令（dialogue bark/modal、actor_move、choice、cue、state、wait）与 parallel 并行轨（all / lead）。
//   3. 支持 playFromStep(stepIndex) 编辑器任意节点即时试演、skip() 跳过演出但保底按序提交全部剩余 state 防任务卡死、serializeState/restoreState 持久化。

import {
  DIALOGUE_MODES,
  STORY_STEP_TYPES,
  STORY_TRIGGER_TYPES,
  validateStoryScript,
} from './StorySchemaValidator.js';

export const STORY_RUNNER_STATES = Object.freeze({
  IDLE: 'idle',
  RUNNING: 'running',
  WAITING_CHOICE: 'waiting_choice',
  COMPLETED: 'completed',
});

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

/**
 * 创建纯 JS 确定性剧情状态机解释器。
 */
export function createStoryRunner({
  worldAdapter = null,
  initialFlags = {},
  completedStories = [],
  validateOnRegister = true,
  onStoryStart = null,
  onStoryComplete = null,
  onStepChange = null,
} = {}) {
  const storiesById = new Map();
  const storyFlags = { ...(initialFlags || {}) };
  const completedStorySet = new Set(Array.isArray(completedStories) ? completedStories : []);

  let runnerState = STORY_RUNNER_STATES.IDLE;
  let activeStory = null;
  let stepIndexById = new Map();
  let currentStepIndex = -1;
  let activeTrackRuntimes = [];
  let activeWaitMode = 'all';
  let pendingChoice = null;
  let activeDialogues = [];
  let nextTrackId = 1;

  function registerStory(story) {
    if (validateOnRegister) {
      const report = validateStoryScript(story);
      if (!report.valid) {
        throw new Error(`注册剧情 "${String(story?.id)}" 失败：${report.errors.join('；')}`);
      }
    }
    storiesById.set(story.id, structuredClone(story));
    return story.id;
  }

  function registerStories(storyList = []) {
    return storyList.map((s) => registerStory(s));
  }

  function setFlag(flagName, value) {
    storyFlags[String(flagName)] = value;
  }

  function getFlag(flagName) {
    return storyFlags[String(flagName)];
  }

  function matchesTrigger(story, event = {}) {
    const tr = story?.trigger;
    if (!tr) return false;
    if (tr.once !== false && completedStorySet.has(story.id)) return false;

    if (Array.isArray(tr.requireFlags)) {
      for (let i = 0; i < tr.requireFlags.length; i += 1) {
        if (!storyFlags[tr.requireFlags[i]]) return false;
      }
    }
    if (Array.isArray(tr.forbidFlags)) {
      for (let i = 0; i < tr.forbidFlags.length; i += 1) {
        if (storyFlags[tr.forbidFlags[i]]) return false;
      }
    }

    if (tr.type !== event.type) return false;
    if (tr.type === STORY_TRIGGER_TYPES.AFTER_DIALOGUE) {
      return !tr.npcId || tr.npcId === event.npcId;
    }
    if (tr.type === STORY_TRIGGER_TYPES.ENTER_ZONE) {
      return !tr.zoneId || tr.zoneId === event.zoneId;
    }
    if (tr.type === STORY_TRIGGER_TYPES.BINOCULARS_SPOT) {
      return !tr.targetId || tr.targetId === event.targetId;
    }
    if (tr.type === STORY_TRIGGER_TYPES.FLAG_CHANGED) {
      return !tr.flag || tr.flag === event.flag;
    }
    return true;
  }

  function commitStateInstruction(step) {
    if (step.setFlags && typeof step.setFlags === 'object') {
      for (const [k, v] of Object.entries(step.setFlags)) {
        storyFlags[k] = v;
      }
    }
    worldAdapter?.onStateChange?.({
      storyId: activeStory?.id || null,
      stepId: step.id || null,
      setFlags: step.setFlags ? { ...step.setFlags } : {},
      questAdvance: step.questAdvance || null,
      unlockDoor: step.unlockDoor || null,
      grantItems: Array.isArray(step.grantItems) ? [...step.grantItems] : [],
      storyFlags: { ...storyFlags },
    });
  }

  function startTrackRuntime(trackSpec) {
    const trackId = `trk_${nextTrackId++}`;
    const type = trackSpec.type;

    if (type === STORY_STEP_TYPES.STATE) {
      commitStateInstruction(trackSpec);
      return { trackId, spec: trackSpec, done: true, isFollowMove: false };
    }

    if (type === STORY_STEP_TYPES.DIALOGUE) {
      const mode = trackSpec.mode || DIALOGUE_MODES.BARK;
      const defaultDur = mode === DIALOGUE_MODES.BARK ? 2.5 : 0;
      const durationSec = trackSpec.durationSec !== undefined ? Math.max(0.05, sanitizeFinite(trackSpec.durationSec, defaultDur)) : defaultDur;
      const dialogueEvt = {
        trackId,
        storyId: activeStory?.id || null,
        mode,
        speaker: trackSpec.speaker || '',
        actor: trackSpec.actor || null,
        portrait: trackSpec.portrait || null,
        text: trackSpec.text || '',
        durationSec,
      };
      activeDialogues.push(dialogueEvt);
      worldAdapter?.onDialogue?.(dialogueEvt);
      return {
        trackId,
        spec: trackSpec,
        done: false,
        elapsed: 0,
        durationSec,
        awaitingManualAdvance: mode === DIALOGUE_MODES.MODAL && durationSec <= 0,
        isFollowMove: false,
      };
    }

    if (type === STORY_STEP_TYPES.ACTOR_MOVE) {
      const isFollowMove = typeof trackSpec.follow === 'string' && trackSpec.follow.trim().length > 0;
      const handle = worldAdapter?.startActorMove?.(trackSpec, { trackId, storyId: activeStory?.id }) || null;
      return {
        trackId,
        spec: trackSpec,
        done: handle ? Boolean(handle.done) : true,
        moveHandle: handle,
        isFollowMove,
      };
    }

    if (type === STORY_STEP_TYPES.CUE) {
      const durationSec = Math.max(0, sanitizeFinite(trackSpec.durationSec, 0));
      worldAdapter?.onCue?.({
        trackId,
        storyId: activeStory?.id || null,
        actor: trackSpec.actor || null,
        anim: trackSpec.anim || null,
        lookAt: trackSpec.lookAt || null,
        cameraFocus: trackSpec.cameraFocus || null,
        sfx: trackSpec.sfx || null,
        durationSec,
      });
      return {
        trackId,
        spec: trackSpec,
        done: durationSec <= 0,
        elapsed: 0,
        durationSec,
        isFollowMove: false,
      };
    }

    if (type === STORY_STEP_TYPES.WAIT) {
      const durationSec = trackSpec.durationSec !== undefined ? Math.max(0, sanitizeFinite(trackSpec.durationSec, 0)) : 0;
      const untilFlag = trackSpec.untilFlag || null;
      const alreadyMet = untilFlag ? Boolean(storyFlags[untilFlag]) : durationSec <= 0;
      return {
        trackId,
        spec: trackSpec,
        done: alreadyMet,
        elapsed: 0,
        durationSec,
        untilFlag,
        isFollowMove: false,
      };
    }

    return { trackId, spec: trackSpec, done: true, isFollowMove: false };
  }

  function finishStory(skipped = false) {
    const finishedId = activeStory?.id || null;
    if (finishedId) {
      completedStorySet.add(finishedId);
    }
    activeTrackRuntimes = [];
    activeDialogues = [];
    pendingChoice = null;
    runnerState = STORY_RUNNER_STATES.COMPLETED;
    onStoryComplete?.({ storyId: finishedId, skipped, storyFlags: { ...storyFlags } });
  }

  function enterStep(index) {
    activeTrackRuntimes = [];
    activeDialogues = [];
    pendingChoice = null;

    if (!activeStory || index < 0 || index >= activeStory.steps.length) {
      finishStory(false);
      return;
    }

    // 连续消耗 0 耗时的 state 等瞬时步骤，直到遇到耗时/阻塞步骤或剧本完结
    let idx = index;
    let safetySteps = 0;
    while (idx < activeStory.steps.length && safetySteps < 256) {
      safetySteps += 1;
      currentStepIndex = idx;
      const step = activeStory.steps[idx];
      onStepChange?.({
        storyId: activeStory.id,
        stepIndex: idx,
        stepId: step.id || null,
        stepType: step.type,
      });

      if (step.type === STORY_STEP_TYPES.CHOICE) {
        const availableOptions = (step.options || []).filter((opt) => {
          if (!Array.isArray(opt.requireFlags)) return true;
          return opt.requireFlags.every((f) => Boolean(storyFlags[f]));
        });
        pendingChoice = {
          storyId: activeStory.id,
          stepIndex: idx,
          stepId: step.id || null,
          prompt: step.prompt || '',
          options: availableOptions.map((o) => ({ ...o })),
        };
        runnerState = STORY_RUNNER_STATES.WAITING_CHOICE;
        worldAdapter?.onChoicePrompt?.(pendingChoice);
        return;
      }

      if (step.type === STORY_STEP_TYPES.PARALLEL) {
        activeWaitMode = step.waitMode === 'lead' ? 'lead' : 'all';
        activeTrackRuntimes = (step.tracks || []).map((t) => startTrackRuntime(t));
      } else {
        activeWaitMode = 'all';
        activeTrackRuntimes = [startTrackRuntime(step)];
      }

      if (isCurrentStepComplete()) {
        idx += 1;
        continue;
      }
      runnerState = STORY_RUNNER_STATES.RUNNING;
      return;
    }

    finishStory(false);
  }

  function isCurrentStepComplete() {
    if (activeTrackRuntimes.length === 0) return true;
    if (activeWaitMode === 'lead') {
      return Boolean(activeTrackRuntimes[0]?.done);
    }
    return activeTrackRuntimes.every((rt) => rt.done);
  }

  function startStory(storyOrId, { startStepIndex = 0 } = {}) {
    const story =
      typeof storyOrId === 'string'
        ? storiesById.get(storyOrId)
        : storyOrId && typeof storyOrId === 'object'
          ? structuredClone(storyOrId)
          : null;
    if (!story) {
      throw new Error(`无法启动未知剧情: ${String(storyOrId)}`);
    }

    activeStory = story;
    stepIndexById = new Map();
    for (let i = 0; i < story.steps.length; i += 1) {
      if (story.steps[i]?.id) {
        stepIndexById.set(story.steps[i].id, i);
      }
    }

    const clampedStart = Math.max(0, Math.min(story.steps.length - 1, Math.floor(sanitizeFinite(startStepIndex, 0))));
    runnerState = STORY_RUNNER_STATES.RUNNING;
    onStoryStart?.({ storyId: story.id, startStepIndex: clampedStart });
    enterStep(clampedStart);
    return getSnapshot();
  }

  /**
   * 供编辑器「▶ 从当前节点试演」一键从任意步骤起演。
   */
  function playFromStep(storyOrId, stepIndex = 0) {
    return startStory(storyOrId, { startStepIndex: stepIndex });
  }

  function dispatchTrigger(event) {
    if (runnerState === STORY_RUNNER_STATES.RUNNING || runnerState === STORY_RUNNER_STATES.WAITING_CHOICE) {
      return { triggered: false, reason: 'story_already_running' };
    }
    for (const story of storiesById.values()) {
      if (matchesTrigger(story, event)) {
        const snap = startStory(story, { startStepIndex: 0 });
        return { triggered: true, storyId: story.id, snapshot: snap };
      }
    }
    return { triggered: false, reason: 'no_matching_story' };
  }

  function step(deltaSeconds = 1 / 60) {
    const dt = Math.max(0, sanitizeFinite(deltaSeconds, 0));
    if (runnerState !== STORY_RUNNER_STATES.RUNNING || !activeStory) {
      return getSnapshot();
    }

    // 检查当前并行块中所有非跟随移动轨是否已全部抵达，若已抵达则通知所有 follow 轨收敛防卡死
    const nonFollowMoves = activeTrackRuntimes.filter(
      (rt) => rt.spec.type === STORY_STEP_TYPES.ACTOR_MOVE && !rt.isFollowMove
    );
    const allLeadMovesDone = nonFollowMoves.length > 0 && nonFollowMoves.every((rt) => rt.done);

    for (let i = 0; i < activeTrackRuntimes.length; i += 1) {
      const rt = activeTrackRuntimes[i];
      if (rt.done) continue;

      if (rt.spec.type === STORY_STEP_TYPES.DIALOGUE) {
        if (!rt.awaitingManualAdvance) {
          rt.elapsed += dt;
          if (rt.elapsed >= rt.durationSec) {
            rt.done = true;
            activeDialogues = activeDialogues.filter((d) => d.trackId !== rt.trackId);
          }
        }
      } else if (rt.spec.type === STORY_STEP_TYPES.CUE) {
        rt.elapsed += dt;
        if (rt.elapsed >= rt.durationSec) {
          rt.done = true;
        }
      } else if (rt.spec.type === STORY_STEP_TYPES.WAIT) {
        if (rt.untilFlag) {
          if (storyFlags[rt.untilFlag]) rt.done = true;
        } else {
          rt.elapsed += dt;
          if (rt.elapsed >= rt.durationSec) rt.done = true;
        }
      } else if (rt.spec.type === STORY_STEP_TYPES.ACTOR_MOVE) {
        if (rt.moveHandle && worldAdapter?.updateActorMove) {
          const moveState = worldAdapter.updateActorMove(rt.moveHandle, dt, {
            leadFinished: rt.isFollowMove ? allLeadMovesDone : false,
          });
          if (moveState?.done) rt.done = true;
        } else {
          rt.done = true;
        }
      }
    }

    if (isCurrentStepComplete()) {
      // 若为 lead 模式结束，清理仍未播完的子轨句柄与字幕
      if (activeWaitMode === 'lead') {
        activeDialogues = [];
        for (let i = 0; i < activeTrackRuntimes.length; i += 1) {
          const rt = activeTrackRuntimes[i];
          if (!rt.done && rt.moveHandle) {
            worldAdapter?.cancelActorMove?.(rt.moveHandle);
          }
        }
      }
      enterStep(currentStepIndex + 1);
    }

    return getSnapshot();
  }

  /**
   * 推进正在等待点击确认的 modal 对话（或提前结束当前对话气泡）。
   */
  function advanceDialogue() {
    if (runnerState !== STORY_RUNNER_STATES.RUNNING) return false;
    let advanced = false;
    for (let i = 0; i < activeTrackRuntimes.length; i += 1) {
      const rt = activeTrackRuntimes[i];
      if (!rt.done && rt.spec.type === STORY_STEP_TYPES.DIALOGUE) {
        rt.done = true;
        activeDialogues = activeDialogues.filter((d) => d.trackId !== rt.trackId);
        advanced = true;
      }
    }
    if (advanced && isCurrentStepComplete()) {
      enterStep(currentStepIndex + 1);
    }
    return advanced;
  }

  /**
   * 玩家在 choice 节点提交选项，写入选项 setFlags 并按 goto 跳转或顺延下一步。
   */
  function selectChoice(optionId) {
    if (runnerState !== STORY_RUNNER_STATES.WAITING_CHOICE || !pendingChoice) {
      return { accepted: false, reason: 'not_waiting_choice' };
    }
    const chosen = pendingChoice.options.find((o) => o.id === optionId);
    if (!chosen) {
      return { accepted: false, reason: 'invalid_option' };
    }
    if (chosen.setFlags && typeof chosen.setFlags === 'object') {
      commitStateInstruction({ id: `${pendingChoice.stepId || 'choice'}:${chosen.id}`, setFlags: chosen.setFlags });
    }
    let nextIdx = currentStepIndex + 1;
    if (chosen.goto && stepIndexById.has(chosen.goto)) {
      nextIdx = stepIndexById.get(chosen.goto);
    }
    pendingChoice = null;
    runnerState = STORY_RUNNER_STATES.RUNNING;
    enterStep(nextIdx);
    return { accepted: true, chosenId: chosen.id, snapshot: getSnapshot() };
  }

  /**
   * 跳过当前演出但严格按顺序提交全部剩余 state 指令（含 parallel 内 state），杜绝任务卡死！
   */
  function skip() {
    if (!activeStory || (runnerState !== STORY_RUNNER_STATES.RUNNING && runnerState !== STORY_RUNNER_STATES.WAITING_CHOICE)) {
      return { skipped: false, committedStates: 0 };
    }

    for (let i = 0; i < activeTrackRuntimes.length; i += 1) {
      if (activeTrackRuntimes[i].moveHandle) {
        worldAdapter?.cancelActorMove?.(activeTrackRuntimes[i].moveHandle);
      }
    }

    let committedStates = 0;
    // 当前步若是尚未执行的 parallel 内 state 已在 enterStep 提交，故从下一步开始补提交剩余全部 state
    for (let i = Math.max(0, currentStepIndex + 1); i < activeStory.steps.length; i += 1) {
      const st = activeStory.steps[i];
      if (st.type === STORY_STEP_TYPES.STATE) {
        commitStateInstruction(st);
        committedStates += 1;
      } else if (st.type === STORY_STEP_TYPES.PARALLEL && Array.isArray(st.tracks)) {
        for (let t = 0; t < st.tracks.length; t += 1) {
          if (st.tracks[t]?.type === STORY_STEP_TYPES.STATE) {
            commitStateInstruction(st.tracks[t]);
            committedStates += 1;
          }
        }
      }
    }

    finishStory(true);
    return { skipped: true, committedStates, snapshot: getSnapshot() };
  }

  function stop() {
    for (let i = 0; i < activeTrackRuntimes.length; i += 1) {
      if (activeTrackRuntimes[i].moveHandle) {
        worldAdapter?.cancelActorMove?.(activeTrackRuntimes[i].moveHandle);
      }
    }
    activeStory = null;
    currentStepIndex = -1;
    activeTrackRuntimes = [];
    activeDialogues = [];
    pendingChoice = null;
    runnerState = STORY_RUNNER_STATES.IDLE;
  }

  function serializeState() {
    return {
      storyFlags: { ...storyFlags },
      completedStories: [...completedStorySet],
    };
  }

  function restoreState(saved = {}) {
    for (const k of Object.keys(storyFlags)) delete storyFlags[k];
    if (saved.storyFlags && typeof saved.storyFlags === 'object') {
      Object.assign(storyFlags, saved.storyFlags);
    }
    completedStorySet.clear();
    if (Array.isArray(saved.completedStories)) {
      saved.completedStories.forEach((id) => completedStorySet.add(String(id)));
    }
  }

  function getSnapshot() {
    return {
      state: runnerState,
      activeStoryId: activeStory?.id || null,
      currentStepIndex,
      currentStepId: activeStory?.steps?.[currentStepIndex]?.id || null,
      activeDialogues: activeDialogues.map((d) => ({ ...d })),
      pendingChoice: pendingChoice ? structuredClone(pendingChoice) : null,
      storyFlags: { ...storyFlags },
      completedStories: [...completedStorySet],
    };
  }

  return {
    registerStory,
    registerStories,
    dispatchTrigger,
    startStory,
    playFromStep,
    step,
    advanceDialogue,
    selectChoice,
    skip,
    stop,
    setFlag,
    getFlag,
    serializeState,
    restoreState,
    getSnapshot,
  };
}
