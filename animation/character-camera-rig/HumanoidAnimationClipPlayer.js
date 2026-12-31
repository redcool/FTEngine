// HumanoidAnimationClipPlayer.js — 真实骨骼 AnimationClip 播放器（Three.js AnimationMixer 融合 + 无商业资产程序化回退）。
// 职责：
//   1. 原生对接 AssetDev 提取的 SharedAssets/animations/synty-locomotion/（idle / villagerIdle / walk / run / sprint / combatIdle 等）。
//   2. 自动做骨名规范化重映射（剥离 mixamorig:/Armature| 前缀、兼容 Blender .001 / _1 别名），并强制剥离 Root/Hips 水平 X/Z 根位移（保留自然 Y 颠簸）防止原地动画漂移。
//   3. 通过跨框架 AnimationMixer 适配接口实现 0.18~0.25s 丝滑 crossFadeTo 与按实际移动速度自适应 timeScale。

import { resolveSystemsBackendAdapter } from '../../core/FtBackendAdapterBridge.js';
//   4. 在 --no-commercial 或离线无动画包时无缝降级至 BipedalMechAnimator（v0.0.1.5 非 A 姿势自然摆臂），对外暴露完全一致的 update / dispose 契约。

import { createBipedalMechAnimator } from './BipedalMechAnimator.js';

export const LOCOMOTION_STATES = Object.freeze({
  IDLE: 'idle',
  VILLAGER_IDLE: 'villagerIdle',
  WALK: 'walk',
  WALK_FEMALE: 'walkFemale',
  RUN: 'run',
  SPRINT: 'sprint',
  COMBAT_IDLE: 'combatIdle',
  COMBAT_IDLE_STRESSED: 'combat_idle_stressed',
  TURN_LEFT: 'turnLeft',
  TURN_RIGHT: 'turnRight',
});

export const COMBAT_ACTION_STATES = Object.freeze({
  ATTACK_LEFT_1: 'attack_left_1',
  ATTACK_LEFT_2: 'attack_left_2',
  ATTACK_LEFT_3: 'attack_left_3',
  ATTACK_RIGHT_1: 'attack_right_1',
  ATTACK_RIGHT_2: 'attack_right_2',
  ATTACK_RIGHT_3: 'attack_right_3',
  ATTACK_SHOULDER_CANNON: 'attack_shoulder_cannon',
  HIT_LIGHT: 'hit_light',
  HIT_HEAVY: 'hit_heavy',
  KNOCKDOWN_DEATH: 'knockdown_death',
  REVIVE_STANDUP: 'revive_standup',
  COMBAT_IDLE_STRESSED: 'combat_idle_stressed',
  USE_ITEM: 'use_item',
  GUARD_BRACE: 'guard_brace',
  EVADE_STEP: 'evade_step',
  VICTORY_POSE: 'victory_pose',
});

const DEFAULT_COMBAT_ACTION_DURATIONS = Object.freeze({
  attack_left_1: 0.58,
  attack_left_2: 0.68,
  attack_left_3: 0.86,
  attack_right_1: 0.58,
  attack_right_2: 0.72,
  attack_right_3: 0.92,
  attack_shoulder_cannon: 1.05,
  hit_light: 0.36,
  hit_heavy: 0.66,
  knockdown_death: 0.95,
  revive_standup: 0.95,
  use_item: 0.85,
  guard_brace: 0.65,
  evade_step: 0.48,
  victory_pose: 1.25,
});

export const DEFAULT_LOCOMOTION_BONE_ALIASES = Object.freeze({
  Thumb_01_1: 'Thumb_01.001',
  Thumb_02_1: 'Thumb_02.001',
  Thumb_03_1: 'Thumb_03.001',
  IndexFinger_01_1: 'IndexFinger_01.001',
  IndexFinger_02_1: 'IndexFinger_02.001',
  IndexFinger_03_1: 'IndexFinger_03.001',
  IndexFinger_04_1: 'IndexFinger_04.001',
  Finger_01_1: 'Finger_01.001',
  Finger_02_1: 'Finger_02.001',
  Finger_03_1: 'Finger_03.001',
  Finger_04_1: 'Finger_04.001',
});

const STATE_CLIP_NAME_PATTERNS = Object.freeze({
  [LOCOMOTION_STATES.IDLE]: [/idle_standing/i, /^idle$/i, /standing_idle/i, /idle_masc/i],
  [LOCOMOTION_STATES.VILLAGER_IDLE]: [/idle_relaxed/i, /villager/i, /idle_femn/i],
  [LOCOMOTION_STATES.WALK]: [/walk_forward/i, /^walk$/i, /walk_f_masc/i],
  [LOCOMOTION_STATES.WALK_FEMALE]: [/walk_female/i, /walk_f_femn/i],
  [LOCOMOTION_STATES.RUN]: [/run_forward/i, /^run$/i, /run_f_masc/i],
  [LOCOMOTION_STATES.SPRINT]: [/sprint/i],
  [LOCOMOTION_STATES.COMBAT_IDLE]: [/crouch/i, /combat_idle/i],
  [LOCOMOTION_STATES.TURN_LEFT]: [/turn_left/i],
  [LOCOMOTION_STATES.TURN_RIGHT]: [/turn_right/i],
});

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clampScalar(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

function collectSkeletonBoneLookup(rootObject) {
  const exactSet = new Set();
  const lowerToExact = new Map();
  if (!rootObject || typeof rootObject !== 'object') {
    return { exactSet, lowerToExact };
  }
  const stack = [rootObject];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) continue;
    const name = String(cur.name || '');
    if (name) {
      exactSet.add(name);
      const lower = name.toLowerCase();
      if (!lowerToExact.has(lower)) {
        lowerToExact.set(lower, name);
      }
    }
    const children = Array.isArray(cur.children) ? cur.children : [];
    for (let i = children.length - 1; i >= 0; i -= 1) {
      stack.push(children[i]);
    }
  }
  return { exactSet, lowerToExact };
}

/**
 * 拆分 Three.js KeyframeTrack 名称为 { boneName, property }，兼容骨名本身含小数点（如 Finger_01.001.quaternion）。
 */
export function splitTrackName(trackName) {
  const raw = String(trackName || '');
  const lastDot = raw.lastIndexOf('.');
  if (lastDot <= 0 || lastDot >= raw.length - 1) {
    return { boneName: raw, property: '' };
  }
  return {
    boneName: raw.slice(0, lastDot),
    property: raw.slice(lastDot + 1),
  };
}

/**
 * 规范化动画轨道对应的骨骼名（去前缀 + 别名映射 + 目标骨架匹配）。
 */
export function normalizeBoneTrackName(trackName, boneLookup, aliases = DEFAULT_LOCOMOTION_BONE_ALIASES) {
  const { boneName, property } = splitTrackName(trackName);
  if (!property) {
    return { normalizedTrackName: trackName, resolvedBoneName: boneName, property: '', matched: false };
  }

  // 剥离路径前缀与常见 Mixamo / Armature 命名空间前缀
  let cleanName = boneName;
  const slashIdx = Math.max(cleanName.lastIndexOf('/'), cleanName.lastIndexOf('|'));
  if (slashIdx >= 0) {
    cleanName = cleanName.slice(slashIdx + 1);
  }
  cleanName = cleanName.replace(/^(mixamorig\d?:|Character\d?_|Bip01\s+)/i, '');

  const candidates = [cleanName];
  if (aliases && aliases[cleanName]) {
    candidates.push(aliases[cleanName]);
  }
  // 反向支持 .001 -> _1 或 _1 -> .001 互转
  if (cleanName.endsWith('.001')) {
    candidates.push(`${cleanName.slice(0, -4)}_1`);
  } else if (/_1$/.test(cleanName)) {
    candidates.push(`${cleanName.slice(0, -2)}.001`);
  }

  let resolvedBoneName = cleanName;
  let matched = false;

  if (boneLookup && boneLookup.exactSet.size > 0) {
    for (const candidate of candidates) {
      if (boneLookup.exactSet.has(candidate)) {
        resolvedBoneName = candidate;
        matched = true;
        break;
      }
      const lowerHit = boneLookup.lowerToExact.get(candidate.toLowerCase());
      if (lowerHit) {
        resolvedBoneName = lowerHit;
        matched = true;
        break;
      }
    }
  } else {
    resolvedBoneName = candidates[candidates.length > 1 ? 1 : 0] || cleanName;
    matched = true;
  }

  return {
    normalizedTrackName: `${resolvedBoneName}.${property}`,
    resolvedBoneName,
    property,
    matched,
  };
}

/**
 * 按 trimStart / trimEnd（或 loopWindow）精确截断 AnimationClip 首尾死帧并归零时间轴，
 * 从根源杜绝跑步/行走循环末端的 0.5s 停顿顿挫。
 */
export function trimAnimationClipLoopWindow(clip, { trimStart = 0, trimEnd = null, loopWindow = null } = {}) {
  if (!clip || !Array.isArray(clip.tracks)) return { trimmed: false, duration: clip?.duration || 0 };
  const origDuration = Math.max(0.01, sanitizeFinite(clip.duration, 1));
  const rawStart = Array.isArray(loopWindow) ? sanitizeFinite(loopWindow[0], 0) : sanitizeFinite(trimStart, 0);
  const rawEnd = Array.isArray(loopWindow)
    ? sanitizeFinite(loopWindow[1], origDuration)
    : trimEnd !== null && trimEnd !== undefined
      ? sanitizeFinite(trimEnd, origDuration)
      : origDuration;

  const startTime = clampScalar(rawStart, 0, Math.max(0, origDuration - 0.02));
  const endTime = clampScalar(rawEnd, startTime + 0.02, origDuration);
  if (startTime <= 1e-5 && endTime >= origDuration - 1e-5) {
    return { trimmed: false, duration: origDuration };
  }

  for (const track of clip.tracks) {
    const times = track.times;
    const values = track.values;
    if (!times || !values || times.length === 0) continue;
    const valueSize = Math.max(1, Math.round(values.length / times.length));
    const sampleAt = (t) => {
      const out = new Array(valueSize);
      if (t <= times[0]) {
        for (let k = 0; k < valueSize; k += 1) out[k] = values[k];
        return out;
      }
      const last = times.length - 1;
      if (t >= times[last]) {
        for (let k = 0; k < valueSize; k += 1) out[k] = values[last * valueSize + k];
        return out;
      }
      let idx = 0;
      while (idx < last - 1 && times[idx + 1] < t) idx += 1;
      const t0 = times[idx];
      const t1 = times[idx + 1];
      const alpha = t1 > t0 + 1e-6 ? (t - t0) / (t1 - t0) : 0;
      for (let k = 0; k < valueSize; k += 1) {
        const v0 = values[idx * valueSize + k];
        const v1 = values[(idx + 1) * valueSize + k];
        out[k] = v0 + (v1 - v0) * alpha;
      }
      return out;
    };

    const nextTimes = [0];
    const nextValues = [...sampleAt(startTime)];
    for (let i = 0; i < times.length; i += 1) {
      if (times[i] > startTime + 1e-5 && times[i] < endTime - 1e-5) {
        nextTimes.push(times[i] - startTime);
        for (let k = 0; k < valueSize; k += 1) {
          nextValues.push(values[i * valueSize + k]);
        }
      }
    }
    nextTimes.push(endTime - startTime);
    nextValues.push(...sampleAt(endTime));

    track.times = new Float32Array(nextTimes);
    track.values = new Float32Array(nextValues);
  }

  clip.duration = Number((endTime - startTime).toFixed(6));
  return { trimmed: true, duration: clip.duration, startTime, endTime };
}

/**
 * 克隆并清洗单条 AnimationClip：
 *   1. 将轨道骨名规范化对齐到目标骨架；
 *   2. 自动剥离 Root / Hips 的水平 X/Z 位移（锁定到第 0 帧值、保留 Y 轴自然起伏），杜绝原地循环动画漂移出碰撞体；
 *   3. 若提供 trimStart / trimEnd / loopWindow 元数据，自动截断首尾死帧保证无缝循环。
 */
export function sanitizeAnimationClipForSkeleton(clip, rootObject, options = {}) {
  if (!clip || !Array.isArray(clip.tracks)) {
    return {
      clip: null,
      matchedTrackCount: 0,
      totalTrackCount: 0,
      strippedRootMotionTracks: 0,
      trimmedLoopWindow: false,
    };
  }

  const boneLookup = collectSkeletonBoneLookup(rootObject);
  const aliases = { ...DEFAULT_LOCOMOTION_BONE_ALIASES, ...(options.boneAliases || {}) };
  const stripHorizontalRootMotion = options.stripHorizontalRootMotion !== false;
  const rootMotionBonePattern = options.rootMotionBonePattern || /^(Root|Hips|Pelvis)$/i;

  const clonedClip = typeof clip.clone === 'function' ? clip.clone() : {
    name: clip.name || 'unnamed_clip',
    duration: sanitizeFinite(clip.duration, 1),
    tracks: clip.tracks.map((track) => ({
      ...track,
      times: track.times ? new Float32Array(track.times) : new Float32Array(0),
      values: track.values ? new Float32Array(track.values) : new Float32Array(0),
    })),
  };

  let matchedTrackCount = 0;
  let strippedRootMotionTracks = 0;
  const totalTrackCount = clonedClip.tracks.length;

  for (const track of clonedClip.tracks) {
    const info = normalizeBoneTrackName(track.name, boneLookup, aliases);
    track.name = info.normalizedTrackName;
    if (info.matched) {
      matchedTrackCount += 1;
    }

    if (
      stripHorizontalRootMotion &&
      info.property === 'position' &&
      rootMotionBonePattern.test(info.resolvedBoneName) &&
      track.values &&
      track.values.length >= 3
    ) {
      const baseX = track.values[0];
      const baseZ = track.values[2];
      let hadHorizontalDrift = false;
      for (let i = 0; i + 2 < track.values.length; i += 3) {
        if (
          Math.abs(track.values[i] - baseX) > 1e-5 ||
          Math.abs(track.values[i + 2] - baseZ) > 1e-5
        ) {
          hadHorizontalDrift = true;
        }
        track.values[i] = baseX;
        track.values[i + 2] = baseZ;
      }
      if (hadHorizontalDrift) {
        strippedRootMotionTracks += 1;
      }
    }
  }

  const trimSpec = {
    trimStart: options.trimStart ?? clip.trimStart ?? clip.userData?.trimStart ?? 0,
    trimEnd: options.trimEnd ?? clip.trimEnd ?? clip.userData?.trimEnd ?? null,
    loopWindow: options.loopWindow ?? clip.loopWindow ?? clip.userData?.loopWindow ?? null,
  };
  const trimRes = trimAnimationClipLoopWindow(clonedClip, trimSpec);

  return {
    clip: clonedClip,
    matchedTrackCount,
    totalTrackCount,
    strippedRootMotionTracks,
    trimmedLoopWindow: trimRes.trimmed,
  };
}

function resolveStateKeyForClip(clipName, explicitKey, manifest) {
  if (explicitKey && Object.values(LOCOMOTION_STATES).includes(explicitKey)) {
    return explicitKey;
  }
  const rawName = String(clipName || explicitKey || '').trim();
  if (manifest?.stateToClipId) {
    for (const [stateKey, clipId] of Object.entries(manifest.stateToClipId)) {
      if (rawName === clipId || rawName === clipId.replace(/^anim_/i, '')) {
        return stateKey;
      }
    }
  }
  if (Array.isArray(manifest?.clips)) {
    const hit = manifest.clips.find(
      (entry) => entry.id === rawName || entry.clipName === rawName || entry.state === rawName
    );
    if (hit?.state) return hit.state;
  }
  for (const [stateKey, patterns] of Object.entries(STATE_CLIP_NAME_PATTERNS)) {
    if (patterns.some((regex) => regex.test(rawName))) {
      return stateKey;
    }
  }
  return explicitKey || rawName || LOCOMOTION_STATES.IDLE;
}

/**
 * 创建真实骨骼 AnimationClip 播放器（内置 Three.js AnimationMixer 丝滑融合 + 无商业资产优雅降级）。
 * @param {object} rootObject - 角色根节点（须经 cloneSkinnedHierarchy 完成骨架独立绑定）。
 * @param {object} [options] - 动画包、manifest、threeNamespace 与过渡参数。
 */
export function createHumanoidAnimationClipPlayer(rootObject, options = {}) {
  if (!rootObject || typeof rootObject !== 'object') {
    throw new Error('createHumanoidAnimationClipPlayer 需要传入有效的角色根节点');
  }

  const backendAdapter = resolveSystemsBackendAdapter(options.backendAdapter || options.threeNamespace);
  const manifest = options.manifest || null;
  const crossFadeSeconds = clampScalar(sanitizeFinite(options.crossFadeSeconds, 0.2), 0.05, 0.6);
  const walkSpeedThreshold = Math.max(0.05, sanitizeFinite(options.walkSpeedThreshold, 0.15));
  const runSpeedThreshold = Math.max(walkSpeedThreshold + 0.5, sanitizeFinite(options.runSpeedThreshold, 3.2));
  const sprintSpeedThreshold = Math.max(runSpeedThreshold + 0.5, sanitizeFinite(options.sprintSpeedThreshold, 5.4));
  const baseWalkSpeed = Math.max(0.5, sanitizeFinite(options.baseWalkSpeed, 2.2));
  const baseRunSpeed = Math.max(1.0, sanitizeFinite(options.baseRunSpeed, 4.6));
  const defaultIdleState = String(options.defaultIdleState || LOCOMOTION_STATES.IDLE);
  let activeIdleState = defaultIdleState;

  const sanitizedClipsByState = new Map();
  let totalMatchedTracks = 0;
  let totalStrippedRootTracks = 0;

  const rawClips = options.clips;
  const clipEntries = Array.isArray(rawClips)
    ? rawClips.map((clip) => [null, clip])
    : rawClips && typeof rawClips === 'object'
    ? Object.entries(rawClips)
    : [];

  for (const [explicitKey, rawClip] of clipEntries) {
    if (!rawClip) continue;
    const stateKey = resolveStateKeyForClip(rawClip.name, explicitKey, manifest);
    const manifestClipEntry = Array.isArray(manifest?.clips)
      ? manifest.clips.find(
          (e) => e.state === stateKey || e.id === rawClip.name || e.clipName === rawClip.name
        )
      : null;
    const sanitized = sanitizeAnimationClipForSkeleton(rawClip, rootObject, {
      boneAliases: manifest?.fallbackBoneAliases || options.boneAliases,
      stripHorizontalRootMotion: options.stripHorizontalRootMotion,
      trimStart: manifestClipEntry?.trimStart ?? options.trimByState?.[stateKey]?.trimStart,
      trimEnd: manifestClipEntry?.trimEnd ?? options.trimByState?.[stateKey]?.trimEnd,
      loopWindow: manifestClipEntry?.loopWindow ?? options.trimByState?.[stateKey]?.loopWindow,
    });
    if (sanitized.clip) {
      sanitizedClipsByState.set(stateKey, sanitized.clip);
      totalMatchedTracks += sanitized.matchedTrackCount;
      totalStrippedRootTracks += sanitized.strippedRootMotionTracks;
    }
  }

  const canUseClipMixer =
    sanitizedClipsByState.size > 0 &&
    Boolean(backendAdapter && backendAdapter.capabilities?.().hasAnimationMixer);

  let mixer = null;
  const actionsByState = new Map();
  let fallbackAnimator = null;
  let currentState = null;
  let activeAction = null;
  let currentTimeScale = 1.0;
  let crossFadeCount = 0;
  let loopResetCount = 0;
  let oneShotRuntime = null;
  let combatStance = { stressed: false, guarding: false, downed: false };
  let disposed = false;

  const LOOP_REPEAT_MODE = backendAdapter?.constants?.LoopRepeat ?? 2201;
  const LOOP_ONCE_MODE = backendAdapter?.constants?.LoopOnce ?? 2200;

  if (canUseClipMixer) {
    mixer = backendAdapter.createAnimationMixer(rootObject);
    for (const [stateKey, clip] of sanitizedClipsByState.entries()) {
      const action = mixer.clipAction(clip);
      if (typeof action.setLoop === 'function') {
        action.setLoop(LOOP_REPEAT_MODE, Infinity);
      }
      if ('clampWhenFinished' in action) {
        action.clampWhenFinished = false;
      }
      actionsByState.set(stateKey, action);
    }
  } else {
    // 无商业动画包或 --no-commercial 模式：无缝降级至优化后的非 A 姿势自然程序化骨骼驱动
    fallbackAnimator =
      options.fallbackAnimator ||
      createBipedalMechAnimator(rootObject, {
        archetype: 'humanoid',
        rigPreset: options.fallbackRigPreset || 'auto',
      });
  }

  function resolveAvailableState(desiredState) {
    if (!canUseClipMixer) return desiredState;
    if (actionsByState.has(desiredState)) return desiredState;
    if (desiredState === LOCOMOTION_STATES.SPRINT && actionsByState.has(LOCOMOTION_STATES.RUN)) {
      return LOCOMOTION_STATES.RUN;
    }
    if (desiredState === LOCOMOTION_STATES.RUN && actionsByState.has(LOCOMOTION_STATES.WALK)) {
      return LOCOMOTION_STATES.WALK;
    }
    if (desiredState === LOCOMOTION_STATES.VILLAGER_IDLE && actionsByState.has(LOCOMOTION_STATES.IDLE)) {
      return LOCOMOTION_STATES.IDLE;
    }
    if (actionsByState.has(defaultIdleState)) return defaultIdleState;
    return actionsByState.keys().next().value || defaultIdleState;
  }

  function selectDesiredState({ moveSpeed = 0, isMoving, stateOverride = null }) {
    if (stateOverride) return String(stateOverride);
    const speed = Math.max(0, sanitizeFinite(moveSpeed, 0));
    if (isMoving === false || speed < walkSpeedThreshold) {
      if (combatStance.stressed && actionsByState.has(COMBAT_ACTION_STATES.COMBAT_IDLE_STRESSED)) {
        return COMBAT_ACTION_STATES.COMBAT_IDLE_STRESSED;
      }
      return activeIdleState;
    }
    if (speed >= sprintSpeedThreshold) return LOCOMOTION_STATES.SPRINT;
    if (speed >= runSpeedThreshold) return LOCOMOTION_STATES.RUN;
    return LOCOMOTION_STATES.WALK;
  }

  function switchClipState(nextState, fadeSeconds = crossFadeSeconds, { isOneShot = false, clampWhenFinished = false } = {}) {
    if (!canUseClipMixer || !actionsByState.has(nextState)) return false;
    const nextAction = actionsByState.get(nextState);
    // 根治循环卡顿铁律：同名循环动作持续激活时严禁重复 reset()/fadeIn()，保持原生 LoopRepeat 零顿挫连续播放！
    if (!isOneShot && activeAction === nextAction && currentState === nextState) {
      return false;
    }

    if (typeof nextAction.setLoop === 'function') {
      nextAction.setLoop(isOneShot ? LOOP_ONCE_MODE : LOOP_REPEAT_MODE, isOneShot ? 1 : Infinity);
    }
    if ('clampWhenFinished' in nextAction) {
      nextAction.clampWhenFinished = Boolean(isOneShot && clampWhenFinished);
    }

    if (typeof nextAction.reset === 'function') nextAction.reset();
    if (!isOneShot) loopResetCount += 1;
    if (typeof nextAction.setEffectiveWeight === 'function') nextAction.setEffectiveWeight(1);
    if (typeof nextAction.play === 'function') nextAction.play();

    if (activeAction && activeAction !== nextAction) {
      if (typeof activeAction.crossFadeTo === 'function') {
        activeAction.crossFadeTo(nextAction, fadeSeconds, !isOneShot);
      } else if (typeof activeAction.stop === 'function') {
        activeAction.stop();
      }
      crossFadeCount += 1;
    }

    activeAction = nextAction;
    currentState = nextState;
    return true;
  }

  function setCombatStance(patch = {}) {
    if (patch.stressed !== undefined) combatStance.stressed = Boolean(patch.stressed);
    if (patch.guarding !== undefined) combatStance.guarding = Boolean(patch.guarding);
    if (patch.downed !== undefined) combatStance.downed = Boolean(patch.downed);
    fallbackAnimator?.setCombatStance?.(combatStance);
    return { ...combatStance };
  }

  /**
   * 播放一次性/定格战斗演出动作（attack_left_1..3 / attack_right_1..3 / attack_shoulder_cannon /
   * hit_light / hit_heavy / knockdown_death / revive_standup / use_item / guard_brace / evade_step / victory_pose）。
   */
  const NON_COMBAT_LOCOMOTION_ONE_SHOTS = new Set(['land', 'jump', 'roll', 'evade_step']);

  function playOneShotAction(actionName, opts = {}) {
    if (disposed || !actionName) return false;
    const name = String(actionName);
    const isKnockdown = name === COMBAT_ACTION_STATES.KNOCKDOWN_DEATH;
    const isRevive = name === COMBAT_ACTION_STATES.REVIVE_STANDUP;
    const clampWhenFinished = opts.clampWhenFinished !== undefined ? Boolean(opts.clampWhenFinished) : isKnockdown;
    const isNonCombatTransition = NON_COMBAT_LOCOMOTION_ONE_SHOTS.has(name) && !combatStance.stressed;
    const defaultReturn = isNonCombatTransition
      ? (activeIdleState || defaultIdleState)
      : (combatStance.stressed ? COMBAT_ACTION_STATES.COMBAT_IDLE_STRESSED : (actionsByState.has(LOCOMOTION_STATES.COMBAT_IDLE) ? LOCOMOTION_STATES.COMBAT_IDLE : defaultIdleState));
    const hasExplicitReturnTo = Boolean(opts.returnTo);
    const returnTo = String(opts.returnTo || defaultReturn);
    const persistIdleState = opts.persistIdleState !== undefined ? Boolean(opts.persistIdleState) : hasExplicitReturnTo;
    const fadeInSec = clampScalar(sanitizeFinite(opts.fadeInSec, 0.08), 0.02, 0.4);
    const fadeOutSec = clampScalar(sanitizeFinite(opts.fadeOutSec, 0.16), 0.04, 0.5);
    const clipDuration = sanitizedClipsByState.get(name)?.duration;
    const durationSec = Math.max(0.08, sanitizeFinite(opts.durationSec, clipDuration ?? DEFAULT_COMBAT_ACTION_DURATIONS[name] ?? 0.65));

    if (isKnockdown) combatStance.downed = true;
    if (isRevive) combatStance.downed = false;

    oneShotRuntime = {
      name, clampWhenFinished, clampedFinished: false, returnTo, persistIdleState, fadeOutSec, elapsed: 0, durationSec,
      onComplete: typeof opts.onComplete === 'function' ? opts.onComplete : null,
    };

    if (canUseClipMixer && actionsByState.has(name)) {
      switchClipState(name, fadeInSec, { isOneShot: true, clampWhenFinished });
    } else {
      currentState = name;
      fallbackAnimator?.triggerCombatAction?.(name, {
        durationSec,
        clampWhenFinished,
      });
    }
    return true;
  }

  /**
   * 每帧驱动动画混合器（或无商业动画时的自然程序化回退驱动）。
   */
  function update(deltaSeconds, input = {}) {
    if (disposed) {
      return getSnapshot();
    }
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, 0.05);

    // 优先推进活跃的一次性/定格战斗演出态
    if (oneShotRuntime) {
      oneShotRuntime.elapsed += dt;
      if (canUseClipMixer && mixer) {
        currentTimeScale = 1.0;
        if (activeAction && typeof activeAction.setEffectiveTimeScale === 'function') {
          activeAction.setEffectiveTimeScale(1.0);
        }
        mixer.update(dt);
      } else if (fallbackAnimator) {
        fallbackAnimator.update(dt, { moveSpeed: 0, isMoving: false });
      }

      if (oneShotRuntime.elapsed >= oneShotRuntime.durationSec) {
        if (oneShotRuntime.clampWhenFinished) {
          if (!oneShotRuntime.clampedFinished) {
            oneShotRuntime.clampedFinished = true;
            oneShotRuntime.onComplete?.({ action: oneShotRuntime.name, clamped: true });
          }
          return getSnapshot();
        }
        const finished = oneShotRuntime;
        oneShotRuntime = null;
        const targetBack = resolveAvailableState(finished.returnTo);
        if (finished.persistIdleState) activeIdleState = targetBack;
        if (canUseClipMixer) {
          switchClipState(targetBack, finished.fadeOutSec, { isOneShot: false, clampWhenFinished: false });
        } else {
          currentState = targetBack;
        }
        finished.onComplete?.({ action: finished.name, clamped: false, returnedTo: targetBack });
      }
      return getSnapshot();
    }

    const intent = input.animationIntent && typeof input.animationIntent === 'object'
      ? input.animationIntent
      : null;
    const moveSpeed = Math.max(
      0,
      sanitizeFinite(input.moveSpeed, intent ? intent.moveSpeed : 0)
    );
    const effectiveStateOverride =
      input.stateOverride ||
      (intent ? (actionsByState.has(intent.state) ? intent.state : intent.locomotionState) : null);
    const desiredState = selectDesiredState({
      moveSpeed,
      isMoving: input.isMoving,
      stateOverride: effectiveStateOverride,
    });
    const resolvedState = resolveAvailableState(desiredState);
    const effectiveFade = intent && Number.isFinite(intent.blendSeconds)
      ? clampScalar(intent.blendSeconds, 0.04, 0.6)
      : crossFadeSeconds;

    if (canUseClipMixer && mixer) {
      switchClipState(resolvedState, effectiveFade);

      if (intent && Number.isFinite(intent.playbackRate)) {
        // 支持魂系控制器标准化速率直驱（如梯子向上 +1 / 向下 -1 倒播 / 停梯 0 冻结在当前帧）
        currentTimeScale = clampScalar(intent.playbackRate, -2.5, 2.5);
      } else if (resolvedState === LOCOMOTION_STATES.WALK || resolvedState === LOCOMOTION_STATES.WALK_FEMALE) {
        currentTimeScale = clampScalar(moveSpeed / baseWalkSpeed, 0.65, 1.55);
      } else if (resolvedState === LOCOMOTION_STATES.RUN || resolvedState === LOCOMOTION_STATES.SPRINT) {
        currentTimeScale = clampScalar(moveSpeed / baseRunSpeed, 0.75, 1.65);
      } else {
        currentTimeScale = 1.0;
      }

      if (activeAction && typeof activeAction.setEffectiveTimeScale === 'function') {
        activeAction.setEffectiveTimeScale(currentTimeScale);
      } else if (activeAction && 'timeScale' in activeAction) {
        activeAction.timeScale = currentTimeScale;
      }

      mixer.update(dt);
    } else if (fallbackAnimator) {
      currentState = resolvedState;
      currentTimeScale = intent && Number.isFinite(intent.playbackRate) ? intent.playbackRate : 1.0;
      fallbackAnimator.update(dt, {
        moveSpeed,
        isMoving: input.isMoving ?? moveSpeed >= walkSpeedThreshold,
        torsoAimYawRadians: input.torsoAimYawRadians,
        torsoAimPitchRadians: input.torsoAimPitchRadians,
      });
    }

    return getSnapshot();
  }

  function getSnapshot() {
    return {
      mode: canUseClipMixer ? 'clip' : 'procedural_fallback',
      currentState: currentState || defaultIdleState,
      activeIdleState: activeIdleState || defaultIdleState,
      availableStates: Array.from(sanitizedClipsByState.keys()),
      activeClipName:
        canUseClipMixer && currentState ? sanitizedClipsByState.get(currentState)?.name || null : null,
      timeScale: Number(currentTimeScale.toFixed(3)),
      matchedTrackCount: totalMatchedTracks,
      strippedRootMotionTracks: totalStrippedRootTracks,
      crossFadeCount,
      loopResetCount,
      oneShotAction: oneShotRuntime ? oneShotRuntime.name : null,
      isClampedDowned: Boolean(oneShotRuntime?.clampedFinished && oneShotRuntime?.clampWhenFinished),
      combatStance: { ...combatStance },
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (mixer) {
      if (typeof mixer.stopAllAction === 'function') mixer.stopAllAction();
      if (typeof mixer.uncacheRoot === 'function') mixer.uncacheRoot(rootObject);
    }
    actionsByState.clear();
    sanitizedClipsByState.clear();
    activeAction = null;
    if (fallbackAnimator && typeof fallbackAnimator.resetToRestPose === 'function') {
      fallbackAnimator.resetToRestPose();
    }
  }

  return {
    getMode: () => (canUseClipMixer ? 'clip' : 'procedural_fallback'),
    getAvailableStates: () => Array.from(sanitizedClipsByState.keys()),
    playState: (stateKey, fadeSeconds) => {
      oneShotRuntime = null;
      return switchClipState(resolveAvailableState(stateKey), fadeSeconds);
    },
    playOneShotAction,
    setCombatStance,
    update,
    getSnapshot,
    dispose,
  };
}
