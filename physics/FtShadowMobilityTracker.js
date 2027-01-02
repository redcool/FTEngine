// FtShadowMobilityTracker.js — 场景物体 Static/Dynamic 阴影动静归属与休眠协调器（<=240L，零 DOM/Three/空 catch）。
// 统一追踪投射阴影实体的动静分类、Transform 变化与休眠自动零开销跳过，支持大世界 ±100m 原点漂移 0 误触发。

import { sanitizeFinite } from '../core/NumericGuards.js';

export const FT_SHADOW_MOBILITY_SCHEMA = 'ft.physics.shadow-mobility/v1';

export const FT_SHADOW_MOBILITY = Object.freeze({
  STATIC: 'static',
  DYNAMIC: 'dynamic',
});

function normalizeMobility(mobility, isStatic) {
  if (mobility === FT_SHADOW_MOBILITY.STATIC || mobility === FT_SHADOW_MOBILITY.DYNAMIC) return mobility;
  if (typeof isStatic === 'boolean') return isStatic ? FT_SHADOW_MOBILITY.STATIC : FT_SHADOW_MOBILITY.DYNAMIC;
  return FT_SHADOW_MOBILITY.STATIC;
}

function readVector3(input, out, fallback0, fallback1, fallback2) {
  if (typeof input === 'number' && Number.isFinite(input)) { out[0] = input; out[1] = input; out[2] = input; return true; }
  if (Array.isArray(input) && input.length >= 3) {
    out[0] = sanitizeFinite(input[0], fallback0); out[1] = sanitizeFinite(input[1], fallback1); out[2] = sanitizeFinite(input[2], fallback2);
    return true;
  }
  if (input && typeof input === 'object') {
    out[0] = sanitizeFinite(input.x, fallback0); out[1] = sanitizeFinite(input.y, fallback1); out[2] = sanitizeFinite(input.z, fallback2);
    return true;
  }
  return false;
}

function applyDeltaVec3(input, target, scratch, epsilon) {
  if (input === undefined || !readVector3(input, scratch, target[0], target[1], target[2])) return false;
  const moved = Math.hypot(scratch[0] - target[0], scratch[1] - target[1], scratch[2] - target[2]) > epsilon;
  target[0] = scratch[0]; target[1] = scratch[1]; target[2] = scratch[2];
  return moved;
}

/** 场景阴影动静归属与休眠协调器（零 GC 帧计划输出，严格区分静态层重绘与动态层刷新）。 */
export class FtShadowMobilityTracker {
  constructor({ positionEpsilon = 1e-4, rotationEpsilonDeg = 1e-3, scaleEpsilon = 1e-4, sleepFramesThreshold = 8 } = {}) {
    this._positionEpsilon = Math.max(1e-7, sanitizeFinite(positionEpsilon, 1e-4));
    this._rotationEpsilonDeg = Math.max(1e-6, sanitizeFinite(rotationEpsilonDeg, 1e-3));
    this._scaleEpsilon = Math.max(1e-7, sanitizeFinite(scaleEpsilon, 1e-4));
    this._sleepFramesThreshold = Math.max(1, Math.trunc(sanitizeFinite(sleepFramesThreshold, 8)));

    this._entities = new Map();
    this._staticDirty = false;
    this._dynamicDirty = false;
    this._frameCount = 0;
    this._staticDirtyFrames = 0;
    this._dynamicDirtyFrames = 0;
    this._skippedShadowFrames = 0;
    this._originShiftCount = 0;
    this._mobilityToggleCount = 0;
    this._originShift = new Float64Array(3);
    this._scratchVec = new Float64Array(3);
    this._disposed = false;

    const planState = {
      staticDirty: false, dynamicDirty: false, shouldSkipAllShadowPasses: true,
      staticCount: 0, awakeDynamicCount: 0, sleepingDynamicCount: 0, totalShadowCasters: 0,
    };
    this._planState = planState;
    this._readonlyPlan = Object.freeze({
      get staticDirty() { return planState.staticDirty; },
      get dynamicDirty() { return planState.dynamicDirty; },
      get shouldSkipAllShadowPasses() { return planState.shouldSkipAllShadowPasses; },
      get staticCount() { return planState.staticCount; },
      get awakeDynamicCount() { return planState.awakeDynamicCount; },
      get sleepingDynamicCount() { return planState.sleepingDynamicCount; },
      get totalShadowCasters() { return planState.totalShadowCasters; },
    });
  }

  registerEntity(id, {
    mobility, isStatic, position = [0, 0, 0], rotationDeg = [0, 0, 0], scale = [1, 1, 1],
    isSleeping = false, hasSkinnedAnim = false, castShadow = true,
  } = {}) {
    if (this._disposed) return null;
    const key = String(id);
    const resolvedMobility = normalizeMobility(mobility, isStatic);
    const existing = this._entities.get(key);
    const pos = existing ? existing.position : new Float64Array(3);
    const rot = existing ? existing.rotationDeg : new Float64Array(3);
    const scl = existing ? existing.scale : new Float64Array([1, 1, 1]);
    readVector3(position, pos, 0, 0, 0);
    readVector3(rotationDeg, rot, 0, 0, 0);
    readVector3(scale, scl, 1, 1, 1);

    const skinned = Boolean(hasSkinnedAnim);
    const sleeping = resolvedMobility === FT_SHADOW_MOBILITY.STATIC ? true : (Boolean(isSleeping) && !skinned);
    const record = {
      id: key, mobility: resolvedMobility, position: pos, rotationDeg: rot, scale: scl,
      hasSkinnedAnim: skinned, isSleeping: sleeping, stillFrames: sleeping ? this._sleepFramesThreshold : 0,
      movedThisFrame: resolvedMobility === FT_SHADOW_MOBILITY.DYNAMIC && !sleeping, castShadow: castShadow !== false,
    };
    if (existing && existing.mobility !== resolvedMobility) {
      this._staticDirty = true; this._dynamicDirty = true;
    } else if (record.castShadow) {
      if (resolvedMobility === FT_SHADOW_MOBILITY.STATIC) this._staticDirty = true;
      else this._dynamicDirty = true;
    }
    this._entities.set(key, record);
    return record;
  }

  unregisterEntity(id) {
    const existing = this._entities.get(String(id));
    if (!existing) return false;
    this._entities.delete(existing.id);
    if (existing.castShadow) {
      if (existing.mobility === FT_SHADOW_MOBILITY.STATIC) this._staticDirty = true;
      else this._dynamicDirty = true;
    }
    return true;
  }

  setMobility(id, nextMobility) {
    const record = this._entities.get(String(id));
    if (!record || this._disposed) return false;
    const resolved = normalizeMobility(nextMobility, typeof nextMobility === 'boolean' ? nextMobility : undefined);
    if (record.mobility === resolved) return true;
    record.mobility = resolved;
    this._mobilityToggleCount += 1;
    const toStatic = resolved === FT_SHADOW_MOBILITY.STATIC;
    record.isSleeping = toStatic;
    record.stillFrames = toStatic ? this._sleepFramesThreshold : 0;
    record.movedThisFrame = !toStatic;
    if (record.castShadow) { this._staticDirty = true; this._dynamicDirty = true; }
    return true;
  }

  updateEntityTransform(id, patch = {}, options = {}) {
    const record = this._entities.get(String(id));
    if (!record || this._disposed) return false;
    const rotInput = patch ? (patch.rotationDeg !== undefined ? patch.rotationDeg : patch.rotation) : undefined;
    const posMoved = applyDeltaVec3(patch?.position, record.position, this._scratchVec, this._positionEpsilon);
    const rotMoved = applyDeltaVec3(rotInput, record.rotationDeg, this._scratchVec, this._rotationEpsilonDeg);
    const sclMoved = applyDeltaVec3(patch?.scale, record.scale, this._scratchVec, this._scaleEpsilon);
    const moved = posMoved || rotMoved || sclMoved;

    const skinnedOpt = options.hasSkinnedAnim !== undefined ? options.hasSkinnedAnim : patch?.hasSkinnedAnim;
    if (typeof skinnedOpt === 'boolean') record.hasSkinnedAnim = skinnedOpt;
    const sleepOpt = options.isSleeping !== undefined ? options.isSleeping : patch?.isSleeping;

    if (record.mobility === FT_SHADOW_MOBILITY.STATIC) {
      if (moved && record.castShadow) { record.movedThisFrame = true; this._staticDirty = true; }
      return moved;
    }
    if (moved || record.hasSkinnedAnim) {
      record.isSleeping = false; record.stillFrames = 0; record.movedThisFrame = true;
      if (record.castShadow) this._dynamicDirty = true;
    } else if (sleepOpt === true) {
      record.isSleeping = true; record.stillFrames = this._sleepFramesThreshold; record.movedThisFrame = false;
    } else if (sleepOpt === false && record.isSleeping) {
      record.isSleeping = false; record.stillFrames = 0;
      if (record.castShadow) this._dynamicDirty = true;
    }
    return moved;
  }

  /** 大世界浮点原点漂移：同步平移内部基准坐标，严禁误触发阴影脏标或唤醒休眠体。 */
  applyOriginShift(dx = 0, dy = 0, dz = 0) {
    if (this._disposed) return;
    const sx = sanitizeFinite(dx, 0), sy = sanitizeFinite(dy, 0), sz = sanitizeFinite(dz, 0);
    this._originShift[0] += sx; this._originShift[1] += sy; this._originShift[2] += sz;
    this._originShiftCount += 1;
    for (const record of this._entities.values()) {
      record.position[0] += sx; record.position[1] += sy; record.position[2] += sz;
    }
  }

  markStaticDirty() { if (!this._disposed) this._staticDirty = true; }
  markDynamicDirty() { if (!this._disposed) this._dynamicDirty = true; }
  getEntity(id) { return this._entities.get(String(id)) || null; }

  /** 0-GC 消费并清空本帧阴影脏标，输出只读帧计划（可选写入调用方 outPlan）。 */
  consumeFrameShadowPlan(outPlan = null) {
    let staticCount = 0, awakeDynamicCount = 0, sleepingDynamicCount = 0;
    let frameStaticDirty = this._staticDirty, frameDynamicDirty = this._dynamicDirty;

    for (const record of this._entities.values()) {
      if (!record.castShadow) continue;
      if (record.mobility === FT_SHADOW_MOBILITY.STATIC) { staticCount += 1; record.movedThisFrame = false; continue; }
      if (record.hasSkinnedAnim || record.movedThisFrame) {
        record.isSleeping = false; record.stillFrames = 0; record.movedThisFrame = false;
        frameDynamicDirty = true; awakeDynamicCount += 1;
      } else if (!record.isSleeping) {
        record.stillFrames += 1;
        if (record.stillFrames >= this._sleepFramesThreshold) { record.isSleeping = true; sleepingDynamicCount += 1; }
        else awakeDynamicCount += 1;
      } else {
        sleepingDynamicCount += 1;
      }
    }

    const totalShadowCasters = staticCount + awakeDynamicCount + sleepingDynamicCount;
    const shouldSkipAllShadowPasses = !frameStaticDirty && !frameDynamicDirty && awakeDynamicCount === 0;
    this._staticDirty = false; this._dynamicDirty = false; this._frameCount += 1;
    if (frameStaticDirty) this._staticDirtyFrames += 1;
    if (frameDynamicDirty) this._dynamicDirtyFrames += 1;
    if (shouldSkipAllShadowPasses) this._skippedShadowFrames += 1;

    const target = outPlan || this._planState;
    target.staticDirty = frameStaticDirty; target.dynamicDirty = frameDynamicDirty;
    target.shouldSkipAllShadowPasses = shouldSkipAllShadowPasses;
    target.staticCount = staticCount; target.awakeDynamicCount = awakeDynamicCount;
    target.sleepingDynamicCount = sleepingDynamicCount; target.totalShadowCasters = totalShadowCasters;
    return outPlan ? target : this._readonlyPlan;
  }

  getDiagnostics() {
    return Object.freeze({
      schema: FT_SHADOW_MOBILITY_SCHEMA, frameCount: this._frameCount,
      staticDirtyFrames: this._staticDirtyFrames, dynamicDirtyFrames: this._dynamicDirtyFrames,
      skippedShadowFrames: this._skippedShadowFrames, originShiftCount: this._originShiftCount,
      mobilityToggleCount: this._mobilityToggleCount, sleepFramesThreshold: this._sleepFramesThreshold,
      lastPlan: Object.freeze({ ...this._planState }),
      originShift: [this._originShift[0], this._originShift[1], this._originShift[2]],
      disposed: this._disposed,
    });
  }

  dispose() {
    this._entities.clear();
    this._staticDirty = false; this._dynamicDirty = false;
    Object.assign(this._planState, {
      staticDirty: false, dynamicDirty: false, shouldSkipAllShadowPasses: true,
      staticCount: 0, awakeDynamicCount: 0, sleepingDynamicCount: 0, totalShadowCasters: 0,
    });
    this._disposed = true;
  }
}

export function createFtShadowMobilityTracker(options = {}) {
  return new FtShadowMobilityTracker(options);
}
