// ImpulseDecayMath.js — L3 相机域纯无耦合阻尼数学子单元：二阶弹簧屏震积分、距离衰减与顿帧预设常量（FTEngine v0.3.0.0 · 决策 #63 Phase L3A）。
// 严守 SPEC-ENG-KISS-001：
//   1. 100% 零 DOM、零 Three.js 依赖、零反向导入父模块；
//   2. 全部步进输出写入预分配 out 槽位，稳态 1,000 帧严格 0 堆对象分配；
//   3. 距离衰减仅依赖 (source - listener) 相对位移，天然满足 ±100m 原点漂移 0 误差不变性。

import { clampScalar, sanitizeFinite } from '../../core/NumericGuards.js';

export const HITSTOP_PRESETS_MS = Object.freeze({
  ZERO_DAMAGE_DEFLECT: 0,
  LIGHT_HIT: 32,
  HEAVY_HIT: 52,
  PART_BREAK: 65,
  BOSS_FINISHER: 90,
});

export const REDUCED_MOTION_IMPULSE_SCALE = 0.3;
export const REDUCED_MOTION_HITSTOP_SCALE = 0.5;
export const REDUCED_MOTION_HITSTOP_MAX_MS = 35;

/**
 * 计算震源与监听点之间的平滑平方距离衰减（[0..1]，天然对 ±100m 原点漂移完全不变）。
 */
export function computeImpulseDistanceAttenuation(
  sourcePos,
  listenerPos,
  innerRadius = 2.0,
  maxRadius = 24.0
) {
  if (!sourcePos || !listenerPos) return 1.0;
  const dx = sanitizeFinite(sourcePos.x, 0) - sanitizeFinite(listenerPos.x, 0);
  const dy = sanitizeFinite(sourcePos.y, 0) - sanitizeFinite(listenerPos.y, 0);
  const dz = sanitizeFinite(sourcePos.z, 0) - sanitizeFinite(listenerPos.z, 0);
  const dist = Math.hypot(dx, dy, dz);
  const safeInner = Math.max(0, sanitizeFinite(innerRadius, 2.0));
  const safeMax = Math.max(safeInner + 0.001, sanitizeFinite(maxRadius, 24.0));
  if (dist <= safeInner) return 1.0;
  if (dist >= safeMax) return 0.0;
  const t = (dist - safeInner) / (safeMax - safeInner);
  const inv = 1.0 - t;
  return inv * inv;
}

/**
 * 预分配 6-DOF 二阶阻尼弹簧内部状态（位置三轴 + 旋转三轴，全标量零嵌套分配）。
 */
export function createSecondOrderSpringState() {
  return {
    px: 0,
    py: 0,
    pz: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    pitch: 0,
    yaw: 0,
    roll: 0,
    vPitch: 0,
    vYaw: 0,
    vRoll: 0,
  };
}

/**
 * 预分配屏震输出槽位（供 CameraImpulseRig.update 原地覆写，稳态零 GC）。
 */
export function createCameraImpulseOutSlot() {
  return {
    offsetX: 0,
    offsetY: 0,
    offsetZ: 0,
    pitchRad: 0,
    yawRad: 0,
    rollRad: 0,
    magnitude: 0,
    isSettled: true,
    reducedMotionApplied: false,
  };
}

/**
 * 原地清零弹簧状态。
 */
export function resetSecondOrderSpringState(state) {
  state.px = 0;
  state.py = 0;
  state.pz = 0;
  state.vx = 0;
  state.vy = 0;
  state.vz = 0;
  state.pitch = 0;
  state.yaw = 0;
  state.roll = 0;
  state.vPitch = 0;
  state.vYaw = 0;
  state.vRoll = 0;
  return state;
}

/**
 * 向二阶阻尼弹簧叠加一次 6-DOF 冲击速度（支持多震源线性叠加，零分配）。
 */
export function addSpringImpulse(
  state,
  posX,
  posY,
  posZ,
  pitchRad,
  yawRad,
  rollRad,
  scale = 1.0
) {
  const s = Math.max(0, sanitizeFinite(scale, 1.0));
  if (s <= 0) return state;
  state.vx += sanitizeFinite(posX, 0) * s;
  state.vy += sanitizeFinite(posY, 0) * s;
  state.vz += sanitizeFinite(posZ, 0) * s;
  state.vPitch += sanitizeFinite(pitchRad, 0) * s;
  state.vYaw += sanitizeFinite(yawRad, 0) * s;
  state.vRoll += sanitizeFinite(rollRad, 0) * s;
  return state;
}

/**
 * 以子步半隐式欧拉法推进 6-DOF 二阶阻尼弹簧并原地写入 outOffset（稳态 0 堆对象分配）。
 */
export function stepSecondOrderSpringInto(state, dtSeconds, config, outOffset) {
  const rawDt = clampScalar(sanitizeFinite(dtSeconds, 0), 0, 0.05);
  const stiffness = clampScalar(sanitizeFinite(config?.stiffness, 260), 10, 2000);
  const damping = clampScalar(sanitizeFinite(config?.damping, 22), 1, 200);
  const maxPosOffset = Math.max(0.001, sanitizeFinite(config?.maxPosOffset, 0.35));
  const maxRotOffset = Math.max(0.001, sanitizeFinite(config?.maxRotOffset, 0.085));
  const amplitudeScale = clampScalar(sanitizeFinite(config?.amplitudeScale, 1.0), 0, 1.0);
  const settleEpsilon = Math.max(1e-6, sanitizeFinite(config?.settleEpsilon, 1e-4));

  if (rawDt > 0) {
    const subSteps = rawDt > 0.01 ? Math.min(8, Math.ceil(rawDt / 0.008)) : 1;
    const subDt = rawDt / subSteps;

    for (let i = 0; i < subSteps; i += 1) {
      const ax = -stiffness * state.px - damping * state.vx;
      const ay = -stiffness * state.py - damping * state.vy;
      const az = -stiffness * state.pz - damping * state.vz;
      state.vx += ax * subDt;
      state.vy += ay * subDt;
      state.vz += az * subDt;
      state.px += state.vx * subDt;
      state.py += state.vy * subDt;
      state.pz += state.vz * subDt;

      const aPitch = -stiffness * state.pitch - damping * state.vPitch;
      const aYaw = -stiffness * state.yaw - damping * state.vYaw;
      const aRoll = -stiffness * state.roll - damping * state.vRoll;
      state.vPitch += aPitch * subDt;
      state.vYaw += aYaw * subDt;
      state.vRoll += aRoll * subDt;
      state.pitch += state.vPitch * subDt;
      state.yaw += state.vYaw * subDt;
      state.roll += state.vRoll * subDt;
    }
  }

  const posLimit = maxPosOffset * amplitudeScale;
  const rotLimit = maxRotOffset * amplitudeScale;

  const ox = clampScalar(state.px, -posLimit, posLimit);
  const oy = clampScalar(state.py, -posLimit, posLimit);
  const oz = clampScalar(state.pz, -posLimit, posLimit);
  const op = clampScalar(state.pitch, -rotLimit, rotLimit);
  const oyaw = clampScalar(state.yaw, -rotLimit, rotLimit);
  const oroll = clampScalar(state.roll, -rotLimit, rotLimit);

  const posMag = Math.hypot(ox, oy, oz);
  const rotMag = Math.hypot(op, oyaw, oroll);
  const velMag =
    Math.hypot(state.vx, state.vy, state.vz) + Math.hypot(state.vPitch, state.vYaw, state.vRoll);
  const totalMag = posMag + rotMag;
  const isSettled = totalMag < settleEpsilon && velMag < settleEpsilon * 4;

  if (isSettled) {
    resetSecondOrderSpringState(state);
    outOffset.offsetX = 0;
    outOffset.offsetY = 0;
    outOffset.offsetZ = 0;
    outOffset.pitchRad = 0;
    outOffset.yawRad = 0;
    outOffset.rollRad = 0;
    outOffset.magnitude = 0;
    outOffset.isSettled = true;
  } else {
    outOffset.offsetX = ox;
    outOffset.offsetY = oy;
    outOffset.offsetZ = oz;
    outOffset.pitchRad = op;
    outOffset.yawRad = oyaw;
    outOffset.rollRad = oroll;
    outOffset.magnitude = totalMag;
    outOffset.isSettled = false;
  }
  outOffset.reducedMotionApplied = amplitudeScale < 0.999;
  return outOffset;
}

/**
 * 将屏震 6-DOF 偏移量原地叠加至基准相机位置/注视点与上向量（支持 rollRad -> outUp，零分配，直连 SoulsCameraRig / ThirdPersonFollowCamera）。
 */
export function applyCameraImpulseToPoseInto(
  basePos,
  baseTarget,
  impulseOut,
  outPos,
  outTarget = null,
  outUp = null
) {
  const ox = sanitizeFinite(impulseOut?.offsetX, 0);
  const oy = sanitizeFinite(impulseOut?.offsetY, 0);
  const oz = sanitizeFinite(impulseOut?.offsetZ, 0);
  outPos.x = sanitizeFinite(basePos?.x, 0) + ox;
  outPos.y = sanitizeFinite(basePos?.y, 0) + oy;
  outPos.z = sanitizeFinite(basePos?.z, 0) + oz;

  if (outTarget && baseTarget) {
    const yaw = sanitizeFinite(impulseOut?.yawRad, 0);
    const pitch = sanitizeFinite(impulseOut?.pitchRad, 0);
    outTarget.x = sanitizeFinite(baseTarget.x, 0) + ox * 0.5 + yaw * 1.25;
    outTarget.y = sanitizeFinite(baseTarget.y, 0) + oy * 0.5 + pitch * 1.25;
    outTarget.z = sanitizeFinite(baseTarget.z, 0) + oz * 0.5;
  }

  if (outUp) {
    const roll = sanitizeFinite(impulseOut?.rollRad, 0);
    if (Math.abs(roll) < 1e-6) {
      outUp.x = 0;
      outUp.y = 1;
      outUp.z = 0;
    } else {
      // 计算水平右向量，沿视线轴施加 rollRad 侧倾
      const fx = (outTarget ? outTarget.x : sanitizeFinite(baseTarget?.x, 0)) - outPos.x;
      const fz = (outTarget ? outTarget.z : sanitizeFinite(baseTarget?.z, -1)) - outPos.z;
      const fLen = Math.hypot(fx, fz);
      const rx = fLen > 1e-5 ? -fz / fLen : 1;
      const rz = fLen > 1e-5 ? fx / fLen : 0;
      const sinR = Math.sin(roll);
      const cosR = Math.cos(roll);
      outUp.x = rx * sinR;
      outUp.y = cosR;
      outUp.z = rz * sinR;
    }
  }
  return outPos;
}
