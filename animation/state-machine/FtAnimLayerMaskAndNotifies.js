// FtAnimLayerMaskAndNotifies.js — 商业级骨骼分层蒙版（Override/Additive）、零漏发循环动画事件轨与 RootMotion 增量提取（零 DOM/Three · 0 GC · <=280L · 决策 #172）。

import { clampScalar, sanitizeFinite } from '../../core/NumericGuards.js';

const TWO_PI = Math.PI * 2;

export const FT_LAYER_BLEND_MODES = Object.freeze({ OVERRIDE: 'override', ADDITIVE: 'additive' });

function wrapAngleRad(angleRad) {
  let wrapped = (angleRad + Math.PI) % TWO_PI;
  if (wrapped <= 0) wrapped += TWO_PI;
  return wrapped - Math.PI;
}

function matchesBonePattern(boneName, pattern) {
  if (!boneName || pattern == null) return false;
  if (pattern instanceof RegExp) return pattern.test(boneName);
  const text = String(pattern).trim();
  return Boolean(text) && (boneName === text || boneName.startsWith(text) || boneName.toLowerCase().includes(text.toLowerCase()));
}

function isBoneDescendantOf(boneIndex, ancestorIndex, parentIndices) {
  if (boneIndex === ancestorIndex) return true;
  if (!parentIndices || ancestorIndex < 0) return false;
  let cursor = boneIndex;
  for (let steps = 0; cursor >= 0 && steps < 256; steps += 1) {
    if (cursor === ancestorIndex) return true;
    const parent = parentIndices[cursor];
    if (parent == null || parent < 0 || parent === cursor) break;
    cursor = parent;
  }
  return false;
}

/**
 * 创建骨骼分层蒙版（支持骨骼名/前缀树自动传播权重与 Override/Additive 零 GC 姿态混合）。
 */
export function createFtAnimLayerMask({
  boneNames = [],
  parentIndices = null,
  includePatterns = [],
  excludePatterns = [],
  defaultWeight = 0,
  branchWeights = null,
} = {}) {
  const names = Array.isArray(boneNames) ? boneNames.map((entry) => String(entry || '')) : [];
  const boneCount = names.length;
  const boneIndexByName = new Map();
  for (let index = 0; index < boneCount; index += 1) boneIndexByName.set(names[index], index);

  const weights = new Float32Array(boneCount);
  weights.fill(clampScalar(sanitizeFinite(defaultWeight, 0), 0, 1));

  function setBranchWeight(rootBoneOrPattern, weightValue) {
    const safeWeight = clampScalar(sanitizeFinite(weightValue, 1), 0, 1);
    const directIndex = typeof rootBoneOrPattern === 'string' && boneIndexByName.has(rootBoneOrPattern)
      ? boneIndexByName.get(rootBoneOrPattern)
      : -1;
    let affected = 0;
    for (let index = 0; index < boneCount; index += 1) {
      const matched = directIndex >= 0
        ? isBoneDescendantOf(index, directIndex, parentIndices)
        : matchesBonePattern(names[index], rootBoneOrPattern);
      if (matched) {
        weights[index] = safeWeight;
        affected += 1;
      }
    }
    return affected;
  }

  for (const pattern of (Array.isArray(includePatterns) ? includePatterns : [])) setBranchWeight(pattern, 1);
  if (branchWeights && typeof branchWeights === 'object') {
    for (const [rootKey, weightVal] of Object.entries(branchWeights)) setBranchWeight(rootKey, weightVal);
  }
  for (const pattern of (Array.isArray(excludePatterns) ? excludePatterns : [])) setBranchWeight(pattern, 0);

  /** 将上层姿态按蒙版权重融合至基础姿态（支持 Override 覆盖混合与 Additive 叠加混合，写入 outPose 零 GC）。 */
  function blendPoseArrays(basePose, layerPose, { layerWeight = 1.0, mode = FT_LAYER_BLEND_MODES.OVERRIDE, stride = 1, outPose = null } = {}) {
    const safeStride = Math.max(1, Math.trunc(Number(stride) || 1));
    const totalValues = Math.min(basePose?.length || 0, layerPose?.length || 0, boneCount * safeStride);
    const target = outPose || new Float32Array(totalValues);
    const safeLayerWeight = clampScalar(sanitizeFinite(layerWeight, 1), 0, 1);
    const isAdditive = mode === FT_LAYER_BLEND_MODES.ADDITIVE;
    const activeBones = Math.floor(totalValues / safeStride);
    for (let boneIndex = 0; boneIndex < activeBones; boneIndex += 1) {
      const alpha = clampScalar(weights[boneIndex] * safeLayerWeight, 0, 1);
      const offset = boneIndex * safeStride;
      if (isAdditive) {
        for (let ch = 0; ch < safeStride; ch += 1) target[offset + ch] = basePose[offset + ch] + layerPose[offset + ch] * alpha;
      } else {
        const invAlpha = 1 - alpha;
        for (let ch = 0; ch < safeStride; ch += 1) target[offset + ch] = basePose[offset + ch] * invAlpha + layerPose[offset + ch] * alpha;
      }
    }
    return target;
  }

  return {
    boneCount, boneNames: names, weights,
    getBoneIndex: (name) => (boneIndexByName.has(name) ? boneIndexByName.get(name) : -1),
    getBoneWeight: (index) => (index >= 0 && index < boneCount ? weights[index] : 0),
    setBoneWeight(index, weightValue) { if (index >= 0 && index < boneCount) weights[index] = clampScalar(sanitizeFinite(weightValue, 0), 0, 1); },
    setBranchWeight, blendPoseArrays,
  };
}

function isTimeInsideWindow(timeValue, startTime, endTime) {
  if (startTime <= endTime) return timeValue >= startTime && timeValue <= endTime;
  return timeValue >= startTime || timeValue <= endTime;
}

function doesSegmentOverlapWindow(segStart, segEnd, winStart, winEnd) {
  if (winStart <= winEnd) return segStart <= winEnd && segEnd >= winStart;
  return (segStart <= 1.0 && segEnd >= winStart) || (segStart <= winEnd && segEnd >= 0.0);
}

/**
 * 创建精准动画事件轨（瞬时 AnimNotify + 区间 AnimNotifyState，严格保障循环回绕跨越 1→0 零漏发、零复发）。
 */
export function createFtAnimNotifyTrack({ notifies = [], notifyStates = [] } = {}) {
  const sortedNotifies = (Array.isArray(notifies) ? notifies : [])
    .filter((entry) => entry && entry.name)
    .map((entry, idx) => ({
      id: String(entry.id || `notify_${idx}`),
      name: String(entry.name),
      time: clampScalar(sanitizeFinite(entry.time, 0), 0, 1),
      payload: entry.payload ?? null,
    }))
    .sort((left, right) => left.time - right.time);

  const normalizedStates = (Array.isArray(notifyStates) ? notifyStates : [])
    .filter((entry) => entry && entry.name)
    .map((entry, idx) => ({
      id: String(entry.id || `notify_state_${idx}`),
      name: String(entry.name),
      startTime: clampScalar(sanitizeFinite(entry.startTime, 0), 0, 1),
      endTime: clampScalar(sanitizeFinite(entry.endTime, 1), 0, 1),
      payload: entry.payload ?? null,
    }));

  const activeStateIds = new Set();
  const triggeredNames = [];
  let hasEvaluated = false;

  function fireNotifiesOnSegment(segStart, segEnd, includeStart, onNotify) {
    for (let index = 0; index < sortedNotifies.length; index += 1) {
      const notify = sortedNotifies[index];
      const hitStart = includeStart ? notify.time >= segStart : notify.time > segStart;
      if (hitStart && notify.time <= segEnd) {
        triggeredNames.push(notify.name);
        onNotify?.(notify);
      }
    }
  }

  function evaluate(previousNormalizedTime, currentNormalizedTime, {
    looping = true,
    wrapped = null,
    dt = 0,
    onNotify = null,
    onStateBegin = null,
    onStateTick = null,
    onStateEnd = null,
  } = {}) {
    const prevTime = clampScalar(sanitizeFinite(previousNormalizedTime, 0), 0, 1);
    const currTime = clampScalar(sanitizeFinite(currentNormalizedTime, 0), 0, 1);
    const didWrap = wrapped !== null ? Boolean(wrapped) : (Boolean(looping) && currTime < prevTime);
    const firstTick = !hasEvaluated;
    hasEvaluated = true;
    triggeredNames.length = 0;

    if (didWrap) {
      // 循环回绕拆分为两段：(prevTime, 1.0] 与 [0.0, currTime]，杜绝边界事件漏发
      fireNotifiesOnSegment(prevTime, 1.0, false, onNotify);
      fireNotifiesOnSegment(0.0, currTime, true, onNotify);
    } else if (currTime >= prevTime) {
      fireNotifiesOnSegment(prevTime, currTime, firstTick, onNotify);
    }

    for (let index = 0; index < normalizedStates.length; index += 1) {
      const stateDef = normalizedStates[index];
      const wasActive = activeStateIds.has(stateDef.id);
      const isNowInside = isTimeInsideWindow(currTime, stateDef.startTime, stateDef.endTime);
      const sweptThrough = !wasActive && !isNowInside && (
        didWrap
          ? (doesSegmentOverlapWindow(prevTime, 1.0, stateDef.startTime, stateDef.endTime)
            || doesSegmentOverlapWindow(0.0, currTime, stateDef.startTime, stateDef.endTime))
          : doesSegmentOverlapWindow(prevTime, currTime, stateDef.startTime, stateDef.endTime)
      );

      if (sweptThrough) {
        onStateBegin?.(stateDef, currTime);
        onStateTick?.(stateDef, currTime, dt);
        onStateEnd?.(stateDef, currTime);
      } else if (!wasActive && isNowInside) {
        activeStateIds.add(stateDef.id);
        onStateBegin?.(stateDef, currTime);
        onStateTick?.(stateDef, currTime, dt);
      } else if (wasActive && isNowInside) {
        onStateTick?.(stateDef, currTime, dt);
      } else if (wasActive && !isNowInside) {
        activeStateIds.delete(stateDef.id);
        onStateEnd?.(stateDef, currTime);
      }
    }

    return { wrapped: didWrap, triggeredCount: triggeredNames.length, triggeredNames: triggeredNames.slice(), activeStateCount: activeStateIds.size };
  }

  function reset(onStateEnd = null) {
    if (typeof onStateEnd === 'function' && activeStateIds.size > 0) {
      for (const stateDef of normalizedStates) if (activeStateIds.has(stateDef.id)) onStateEnd(stateDef, 0);
    }
    activeStateIds.clear(); triggeredNames.length = 0; hasEvaluated = false;
  }

  return { evaluate, reset, isStateActive: (id) => activeStateIds.has(String(id)), getActiveStateIds: () => Array.from(activeStateIds) };
}

/**
 * 从连续根骨骼采样中精确提取帧间位移 (dx, dy, dz) 与偏航角增量 dYaw（处理循环首尾回绕零跳变，可直接喂给 FtKinematicCharacterController）。
 */
export function extractRootMotionDelta(previousSample, currentSample, {
  loopStartSample = null,
  loopEndSample = null,
  wrapped = false,
  outDelta = null,
} = {}) {
  const target = outDelta || { dx: 0, dy: 0, dz: 0, dYaw: 0, wrapped: false };
  const readPos = (sample) => {
    if (!sample) return [0, 0, 0];
    if (Array.isArray(sample.position)) return sample.position;
    return [sample.x ?? 0, sample.y ?? 0, sample.z ?? 0];
  };
  const readYaw = (sample) => sanitizeFinite(sample?.yaw ?? sample?.yawRad ?? 0, 0);

  const prevPos = readPos(previousSample);
  const currPos = readPos(currentSample);
  const prevYaw = readYaw(previousSample);
  const currYaw = readYaw(currentSample);

  if (wrapped && loopStartSample && loopEndSample) {
    const startPos = readPos(loopStartSample);
    const endPos = readPos(loopEndSample);
    const startYaw = readYaw(loopStartSample);
    const endYaw = readYaw(loopEndSample);
    target.dx = (sanitizeFinite(endPos[0], 0) - sanitizeFinite(prevPos[0], 0)) + (sanitizeFinite(currPos[0], 0) - sanitizeFinite(startPos[0], 0));
    target.dy = (sanitizeFinite(endPos[1], 0) - sanitizeFinite(prevPos[1], 0)) + (sanitizeFinite(currPos[1], 0) - sanitizeFinite(startPos[1], 0));
    target.dz = (sanitizeFinite(endPos[2], 0) - sanitizeFinite(prevPos[2], 0)) + (sanitizeFinite(currPos[2], 0) - sanitizeFinite(startPos[2], 0));
    target.dYaw = wrapAngleRad(wrapAngleRad(endYaw - prevYaw) + wrapAngleRad(currYaw - startYaw));
    target.wrapped = true;
    return target;
  }

  target.dx = sanitizeFinite(currPos[0], 0) - sanitizeFinite(prevPos[0], 0);
  target.dy = sanitizeFinite(currPos[1], 0) - sanitizeFinite(prevPos[1], 0);
  target.dz = sanitizeFinite(currPos[2], 0) - sanitizeFinite(prevPos[2], 0);
  target.dYaw = wrapAngleRad(currYaw - prevYaw);
  target.wrapped = Boolean(wrapped);
  return target;
}

export const FtAnimLayerMask = createFtAnimLayerMask;
export const FtAnimNotifyTrack = createFtAnimNotifyTrack;
