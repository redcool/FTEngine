// StoryRunner.js — 零 DOM、确定性配置化剧情状态机解释器（<=285L，FTEngine/world/story-runtime）。

import { STORY_STEP_TYPES, validateStoryScript } from './StorySchemaValidator.js';
import {
  sanitizeStoryFinite,
  matchesStoryTrigger,
  createStoryTrackRuntime,
  stepStoryTrackRuntimes,
  cancelActiveMoveTracks,
} from './StoryTrackRuntimeHelper.js';

export const STORY_RUNNER_STATES = Object.freeze({
  IDLE: 'idle',
  RUNNING: 'running',
  WAITING_CHOICE: 'waiting_choice',
  COMPLETED: 'completed',
});

/** 创建纯 JS 确定性剧情状态机解释器。 */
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
      if (!report.valid) throw new Error(`注册剧情 "${String(story?.id)}" 失败：${report.errors.join('；')}`);
    }
    storiesById.set(story.id, structuredClone(story));
    return story.id;
  }

  function commitStateInstruction(stepSpec) {
    if (stepSpec.setFlags && typeof stepSpec.setFlags === 'object') {
      for (const [k, v] of Object.entries(stepSpec.setFlags)) storyFlags[k] = v;
    }
    worldAdapter?.onStateChange?.({
      storyId: activeStory?.id || null,
      stepId: stepSpec.id || null,
      setFlags: stepSpec.setFlags ? { ...stepSpec.setFlags } : {},
      questAdvance: stepSpec.questAdvance || null,
      unlockDoor: stepSpec.unlockDoor || null,
      grantItems: Array.isArray(stepSpec.grantItems) ? [...stepSpec.grantItems] : [],
      storyFlags: { ...storyFlags },
    });
  }

  function startTrack(trackSpec) {
    return createStoryTrackRuntime(trackSpec, {
      trackId: `trk_${nextTrackId++}`,
      activeStoryId: activeStory?.id || null,
      storyFlags,
      activeDialogues,
      worldAdapter,
      commitStateInstruction,
    });
  }

  function isCurrentStepComplete() {
    if (activeTrackRuntimes.length === 0) return true;
    return activeWaitMode === 'lead'
      ? Boolean(activeTrackRuntimes[0]?.done)
      : activeTrackRuntimes.every((rt) => rt.done);
  }

  function finishStory(skipped = false) {
    const finishedId = activeStory?.id || null;
    if (finishedId) completedStorySet.add(finishedId);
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
    if (!activeStory || index < 0 || index >= activeStory.steps.length) { finishStory(false); return; }

    let idx = index, safetySteps = 0;
    while (idx < activeStory.steps.length && safetySteps < 256) {
      safetySteps += 1;
      currentStepIndex = idx;
      const stepSpec = activeStory.steps[idx];
      onStepChange?.({ storyId: activeStory.id, stepIndex: idx, stepId: stepSpec.id || null, stepType: stepSpec.type });

      if (stepSpec.type === STORY_STEP_TYPES.CHOICE) {
        const availableOptions = (stepSpec.options || []).filter(
          (opt) => !Array.isArray(opt.requireFlags) || opt.requireFlags.every((f) => Boolean(storyFlags[f]))
        );
        pendingChoice = {
          storyId: activeStory.id, stepIndex: idx, stepId: stepSpec.id || null,
          prompt: stepSpec.prompt || '', options: availableOptions.map((o) => ({ ...o })),
        };
        runnerState = STORY_RUNNER_STATES.WAITING_CHOICE;
        worldAdapter?.onChoicePrompt?.(pendingChoice);
        return;
      }

      if (stepSpec.type === STORY_STEP_TYPES.PARALLEL) {
        activeWaitMode = stepSpec.waitMode === 'lead' ? 'lead' : 'all';
        activeTrackRuntimes = (stepSpec.tracks || []).map((t) => startTrack(t));
      } else {
        activeWaitMode = 'all';
        activeTrackRuntimes = [startTrack(stepSpec)];
      }
      if (isCurrentStepComplete()) { idx += 1; continue; }
      runnerState = STORY_RUNNER_STATES.RUNNING;
      return;
    }
    finishStory(false);
  }

  function startStory(storyOrId, { startStepIndex = 0 } = {}) {
    const story = typeof storyOrId === 'string'
      ? storiesById.get(storyOrId)
      : storyOrId && typeof storyOrId === 'object' ? structuredClone(storyOrId) : null;
    if (!story) throw new Error(`无法启动未知剧情: ${String(storyOrId)}`);

    activeStory = story;
    stepIndexById = new Map();
    for (let i = 0; i < story.steps.length; i += 1) {
      if (story.steps[i]?.id) stepIndexById.set(story.steps[i].id, i);
    }
    const clampedStart = Math.max(0, Math.min(story.steps.length - 1, Math.floor(sanitizeStoryFinite(startStepIndex, 0))));
    runnerState = STORY_RUNNER_STATES.RUNNING;
    onStoryStart?.({ storyId: story.id, startStepIndex: clampedStart });
    enterStep(clampedStart);
    return getSnapshot();
  }

  function dispatchTrigger(event) {
    if (runnerState === STORY_RUNNER_STATES.RUNNING || runnerState === STORY_RUNNER_STATES.WAITING_CHOICE) {
      return { triggered: false, reason: 'story_already_running' };
    }
    for (const story of storiesById.values()) {
      if (matchesStoryTrigger(story, event, storyFlags, completedStorySet)) {
        return { triggered: true, storyId: story.id, snapshot: startStory(story, { startStepIndex: 0 }) };
      }
    }
    return { triggered: false, reason: 'no_matching_story' };
  }

  function step(deltaSeconds = 1 / 60) {
    const dt = Math.max(0, sanitizeStoryFinite(deltaSeconds, 0));
    if (runnerState !== STORY_RUNNER_STATES.RUNNING || !activeStory) return getSnapshot();
    activeDialogues = stepStoryTrackRuntimes(activeTrackRuntimes, activeDialogues, dt, { storyFlags, worldAdapter });
    if (isCurrentStepComplete()) {
      if (activeWaitMode === 'lead') {
        activeDialogues = [];
        cancelActiveMoveTracks(activeTrackRuntimes, worldAdapter, true);
      }
      enterStep(currentStepIndex + 1);
    }
    return getSnapshot();
  }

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
    if (advanced && isCurrentStepComplete()) enterStep(currentStepIndex + 1);
    return advanced;
  }

  function selectChoice(optionId) {
    if (runnerState !== STORY_RUNNER_STATES.WAITING_CHOICE || !pendingChoice) {
      return { accepted: false, reason: 'not_waiting_choice' };
    }
    const chosen = pendingChoice.options.find((o) => o.id === optionId);
    if (!chosen) return { accepted: false, reason: 'invalid_option' };
    if (chosen.setFlags && typeof chosen.setFlags === 'object') {
      commitStateInstruction({ id: `${pendingChoice.stepId || 'choice'}:${chosen.id}`, setFlags: chosen.setFlags });
    }
    const nextIdx = chosen.goto && stepIndexById.has(chosen.goto) ? stepIndexById.get(chosen.goto) : currentStepIndex + 1;
    pendingChoice = null;
    runnerState = STORY_RUNNER_STATES.RUNNING;
    enterStep(nextIdx);
    return { accepted: true, chosenId: chosen.id, snapshot: getSnapshot() };
  }

  function skip() {
    if (!activeStory || (runnerState !== STORY_RUNNER_STATES.RUNNING && runnerState !== STORY_RUNNER_STATES.WAITING_CHOICE)) {
      return { skipped: false, committedStates: 0 };
    }
    cancelActiveMoveTracks(activeTrackRuntimes, worldAdapter, false);
    let committedStates = 0;
    for (let i = Math.max(0, currentStepIndex + 1); i < activeStory.steps.length; i += 1) {
      const st = activeStory.steps[i];
      if (st.type === STORY_STEP_TYPES.STATE) {
        commitStateInstruction(st); committedStates += 1;
      } else if (st.type === STORY_STEP_TYPES.PARALLEL && Array.isArray(st.tracks)) {
        for (let t = 0; t < st.tracks.length; t += 1) {
          if (st.tracks[t]?.type === STORY_STEP_TYPES.STATE) { commitStateInstruction(st.tracks[t]); committedStates += 1; }
        }
      }
    }
    finishStory(true);
    return { skipped: true, committedStates, snapshot: getSnapshot() };
  }

  function stop() {
    cancelActiveMoveTracks(activeTrackRuntimes, worldAdapter, false);
    activeStory = null; currentStepIndex = -1;
    activeTrackRuntimes = []; activeDialogues = []; pendingChoice = null;
    runnerState = STORY_RUNNER_STATES.IDLE;
  }

  function getSnapshot() {
    return {
      state: runnerState, activeStoryId: activeStory?.id || null,
      currentStepIndex, currentStepId: activeStory?.steps?.[currentStepIndex]?.id || null,
      activeDialogues: activeDialogues.map((d) => ({ ...d })),
      pendingChoice: pendingChoice ? structuredClone(pendingChoice) : null,
      storyFlags: { ...storyFlags }, completedStories: [...completedStorySet],
    };
  }

  return {
    registerStory,
    registerStories: (storyList = []) => storyList.map((s) => registerStory(s)),
    dispatchTrigger, startStory,
    playFromStep: (storyOrId, stepIndex = 0) => startStory(storyOrId, { startStepIndex: stepIndex }),
    step, advanceDialogue, selectChoice, skip, stop,
    setFlag: (flagName, value) => { storyFlags[String(flagName)] = value; },
    getFlag: (flagName) => storyFlags[String(flagName)],
    serializeState: () => ({ storyFlags: { ...storyFlags }, completedStories: [...completedStorySet] }),
    restoreState: (saved = {}) => {
      for (const k of Object.keys(storyFlags)) delete storyFlags[k];
      if (saved.storyFlags && typeof saved.storyFlags === 'object') Object.assign(storyFlags, saved.storyFlags);
      completedStorySet.clear();
      if (Array.isArray(saved.completedStories)) saved.completedStories.forEach((id) => completedStorySet.add(String(id)));
    },
    getSnapshot,
  };
}
