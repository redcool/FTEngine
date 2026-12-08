// HumanoidAnimationClipPlayer.js — 真实骨骼 AnimationClip 播放器（Three.js AnimationMixer 融合 + 无商业资产程序化回退）。
// 职责：
//   1. 原生对接 AssetDev 提取的 SharedAssets/animations/synty-locomotion/（idle / villagerIdle / walk / run / sprint / combatIdle 等）。
//   2. 自动做骨名规范化重映射（剥离 mixamorig:/Armature| 前缀、兼容 Blender .001 / _1 别名），并强制剥离 Root/Hips 水平 X/Z 根位移（保留自然 Y 颠簸）防止原地动画漂移。
//   3. 通过 THREE.AnimationMixer 实现 0.18~0.25s 丝滑 crossFadeTo 与按实际移动速度自适应 timeScale。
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
  TURN_LEFT: 'turnLeft',
  TURN_RIGHT: 'turnRight',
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
 * 克隆并清洗单条 AnimationClip：
 *   1. 将轨道骨名规范化对齐到目标骨架；
 *   2. 自动剥离 Root / Hips 的水平 X/Z 位移（锁定到第 0 帧值、保留 Y 轴自然起伏），杜绝原地循环动画漂移出碰撞体。
 */
export function sanitizeAnimationClipForSkeleton(clip, rootObject, options = {}) {
  if (!clip || !Array.isArray(clip.tracks)) {
    return {
      clip: null,
      matchedTrackCount: 0,
      totalTrackCount: 0,
      strippedRootMotionTracks: 0,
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

  return {
    clip: clonedClip,
    matchedTrackCount,
    totalTrackCount,
    strippedRootMotionTracks,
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

  const threeNamespace = options.threeNamespace || null;
  const manifest = options.manifest || null;
  const crossFadeSeconds = clampScalar(sanitizeFinite(options.crossFadeSeconds, 0.2), 0.05, 0.6);
  const walkSpeedThreshold = Math.max(0.05, sanitizeFinite(options.walkSpeedThreshold, 0.15));
  const runSpeedThreshold = Math.max(walkSpeedThreshold + 0.5, sanitizeFinite(options.runSpeedThreshold, 3.2));
  const sprintSpeedThreshold = Math.max(runSpeedThreshold + 0.5, sanitizeFinite(options.sprintSpeedThreshold, 5.4));
  const baseWalkSpeed = Math.max(0.5, sanitizeFinite(options.baseWalkSpeed, 2.2));
  const baseRunSpeed = Math.max(1.0, sanitizeFinite(options.baseRunSpeed, 4.6));
  const defaultIdleState = String(options.defaultIdleState || LOCOMOTION_STATES.IDLE);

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
    const sanitized = sanitizeAnimationClipForSkeleton(rawClip, rootObject, {
      boneAliases: manifest?.fallbackBoneAliases || options.boneAliases,
      stripHorizontalRootMotion: options.stripHorizontalRootMotion,
    });
    if (sanitized.clip) {
      sanitizedClipsByState.set(stateKey, sanitized.clip);
      totalMatchedTracks += sanitized.matchedTrackCount;
      totalStrippedRootTracks += sanitized.strippedRootMotionTracks;
    }
  }

  const canUseClipMixer =
    sanitizedClipsByState.size > 0 &&
    threeNamespace &&
    typeof threeNamespace.AnimationMixer === 'function';

  let mixer = null;
  const actionsByState = new Map();
  let fallbackAnimator = null;
  let currentState = null;
  let activeAction = null;
  let currentTimeScale = 1.0;
  let crossFadeCount = 0;
  let disposed = false;

  if (canUseClipMixer) {
    mixer = new threeNamespace.AnimationMixer(rootObject);
    for (const [stateKey, clip] of sanitizedClipsByState.entries()) {
      const action = mixer.clipAction(clip);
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
      return defaultIdleState;
    }
    if (speed >= sprintSpeedThreshold) return LOCOMOTION_STATES.SPRINT;
    if (speed >= runSpeedThreshold) return LOCOMOTION_STATES.RUN;
    return LOCOMOTION_STATES.WALK;
  }

  function switchClipState(nextState, fadeSeconds = crossFadeSeconds) {
    if (!canUseClipMixer || !actionsByState.has(nextState)) return false;
    const nextAction = actionsByState.get(nextState);
    if (activeAction === nextAction && currentState === nextState) return false;

    if (typeof nextAction.reset === 'function') nextAction.reset();
    if (typeof nextAction.setEffectiveWeight === 'function') nextAction.setEffectiveWeight(1);
    if (typeof nextAction.play === 'function') nextAction.play();

    if (activeAction && activeAction !== nextAction) {
      if (typeof activeAction.crossFadeTo === 'function') {
        activeAction.crossFadeTo(nextAction, fadeSeconds, true);
      } else if (typeof activeAction.stop === 'function') {
        activeAction.stop();
      }
      crossFadeCount += 1;
    }

    activeAction = nextAction;
    currentState = nextState;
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
      availableStates: Array.from(sanitizedClipsByState.keys()),
      activeClipName:
        canUseClipMixer && currentState ? sanitizedClipsByState.get(currentState)?.name || null : null,
      timeScale: Number(currentTimeScale.toFixed(3)),
      matchedTrackCount: totalMatchedTracks,
      strippedRootMotionTracks: totalStrippedRootTracks,
      crossFadeCount,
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
    playState: (stateKey, fadeSeconds) => switchClipState(resolveAvailableState(stateKey), fadeSeconds),
    update,
    getSnapshot,
    dispose,
  };
}
