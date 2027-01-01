// StoryTrackRuntimeHelper.js — 剧情触发匹配、原子指令轨初始化与帧推进辅助（<=185L，零 DOM/Three）。

import {
  DIALOGUE_MODES,
  STORY_STEP_TYPES,
  STORY_TRIGGER_TYPES,
} from './StorySchemaValidator.js';

export function sanitizeStoryFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

/** 校验剧情 trigger 条件（once、requireFlags、forbidFlags 与 4 类事件精确匹配）。 */
export function matchesStoryTrigger(story, event = {}, storyFlags = {}, completedStorySet = null) {
  const tr = story?.trigger;
  if (!tr) return false;
  if (tr.once !== false && completedStorySet?.has(story.id)) return false;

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
  if (tr.type === STORY_TRIGGER_TYPES.AFTER_DIALOGUE) return !tr.npcId || tr.npcId === event.npcId;
  if (tr.type === STORY_TRIGGER_TYPES.ENTER_ZONE) return !tr.zoneId || tr.zoneId === event.zoneId;
  if (tr.type === STORY_TRIGGER_TYPES.BINOCULARS_SPOT) return !tr.targetId || tr.targetId === event.targetId;
  if (tr.type === STORY_TRIGGER_TYPES.FLAG_CHANGED) return !tr.flag || tr.flag === event.flag;
  return true;
}

/** 启动单条剧情原子轨运行实例（state / dialogue / actor_move / cue / wait）。 */
export function createStoryTrackRuntime(trackSpec, {
  trackId, activeStoryId, storyFlags, activeDialogues, worldAdapter, commitStateInstruction,
}) {
  const type = trackSpec.type;

  if (type === STORY_STEP_TYPES.STATE) {
    commitStateInstruction(trackSpec);
    return { trackId, spec: trackSpec, done: true, isFollowMove: false };
  }

  if (type === STORY_STEP_TYPES.DIALOGUE) {
    const mode = trackSpec.mode || DIALOGUE_MODES.BARK;
    const defaultDur = mode === DIALOGUE_MODES.BARK ? 2.5 : 0;
    const durationSec = trackSpec.durationSec !== undefined
      ? Math.max(0.05, sanitizeStoryFinite(trackSpec.durationSec, defaultDur))
      : defaultDur;
    const dialogueEvt = {
      trackId, storyId: activeStoryId, mode,
      speaker: trackSpec.speaker || '', actor: trackSpec.actor || null,
      portrait: trackSpec.portrait || null, text: trackSpec.text || '', durationSec,
    };
    activeDialogues.push(dialogueEvt);
    worldAdapter?.onDialogue?.(dialogueEvt);
    return {
      trackId, spec: trackSpec, done: false, elapsed: 0, durationSec,
      awaitingManualAdvance: mode === DIALOGUE_MODES.MODAL && durationSec <= 0,
      isFollowMove: false,
    };
  }

  if (type === STORY_STEP_TYPES.ACTOR_MOVE) {
    const isFollowMove = typeof trackSpec.follow === 'string' && trackSpec.follow.trim().length > 0;
    const handle = worldAdapter?.startActorMove?.(trackSpec, { trackId, storyId: activeStoryId }) || null;
    return { trackId, spec: trackSpec, done: handle ? Boolean(handle.done) : true, moveHandle: handle, isFollowMove };
  }

  if (type === STORY_STEP_TYPES.CUE) {
    const durationSec = Math.max(0, sanitizeStoryFinite(trackSpec.durationSec, 0));
    worldAdapter?.onCue?.({
      trackId, storyId: activeStoryId, actor: trackSpec.actor || null,
      anim: trackSpec.anim || null, lookAt: trackSpec.lookAt || null,
      cameraFocus: trackSpec.cameraFocus || null, sfx: trackSpec.sfx || null, durationSec,
    });
    return { trackId, spec: trackSpec, done: durationSec <= 0, elapsed: 0, durationSec, isFollowMove: false };
  }

  if (type === STORY_STEP_TYPES.WAIT) {
    const durationSec = trackSpec.durationSec !== undefined ? Math.max(0, sanitizeStoryFinite(trackSpec.durationSec, 0)) : 0;
    const untilFlag = trackSpec.untilFlag || null;
    return {
      trackId, spec: trackSpec, done: untilFlag ? Boolean(storyFlags[untilFlag]) : durationSec <= 0,
      elapsed: 0, durationSec, untilFlag, isFollowMove: false,
    };
  }

  return { trackId, spec: trackSpec, done: true, isFollowMove: false };
}

/** 逐帧推进当前步骤的全部活跃子轨（含 follow 跟随轨防卡死收敛通知），返回更新后的活跃字幕表。 */
export function stepStoryTrackRuntimes(activeTrackRuntimes, activeDialogues, dt, { storyFlags, worldAdapter }) {
  const nonFollowMoves = activeTrackRuntimes.filter(
    (rt) => rt.spec.type === STORY_STEP_TYPES.ACTOR_MOVE && !rt.isFollowMove
  );
  const allLeadMovesDone = nonFollowMoves.length > 0 && nonFollowMoves.every((rt) => rt.done);
  let nextDialogues = activeDialogues;

  for (let i = 0; i < activeTrackRuntimes.length; i += 1) {
    const rt = activeTrackRuntimes[i];
    if (rt.done) continue;
    if (rt.spec.type === STORY_STEP_TYPES.DIALOGUE) {
      if (!rt.awaitingManualAdvance) {
        rt.elapsed += dt;
        if (rt.elapsed >= rt.durationSec) {
          rt.done = true;
          nextDialogues = nextDialogues.filter((d) => d.trackId !== rt.trackId);
        }
      }
    } else if (rt.spec.type === STORY_STEP_TYPES.CUE) {
      rt.elapsed += dt;
      if (rt.elapsed >= rt.durationSec) rt.done = true;
    } else if (rt.spec.type === STORY_STEP_TYPES.WAIT) {
      if (rt.untilFlag) { if (storyFlags[rt.untilFlag]) rt.done = true; }
      else { rt.elapsed += dt; if (rt.elapsed >= rt.durationSec) rt.done = true; }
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
  return nextDialogues;
}

export function cancelActiveMoveTracks(activeTrackRuntimes, worldAdapter, onlyIncomplete = false) {
  for (let i = 0; i < activeTrackRuntimes.length; i += 1) {
    const rt = activeTrackRuntimes[i];
    if (rt.moveHandle && (!onlyIncomplete || !rt.done)) {
      worldAdapter?.cancelActorMove?.(rt.moveHandle);
    }
  }
}
