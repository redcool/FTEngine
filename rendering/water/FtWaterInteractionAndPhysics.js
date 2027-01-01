// FtWaterInteractionAndPhysics.js — FTWater 2.2 统一水面交互（涟漪/尾迹/飞溅/湿润）与多浮筒解析流体力学（浮力/阻力/水流推力）双开关协调器（0 DOM/Three · <=310L）。
import { clampScalar, sanitizeFinite } from '../../core/NumericGuards.js';
import { createLocalInteractiveField2D, INTERACTIVE_FIELD_KERNELS } from '../interactive-field/LocalInteractiveField2D.js';
import { evaluateFlowFieldAtWorld, FT_WATER_FLOW_DEFAULTS, FT_WATER_FLOW_PRESETS } from './FtWaterFlowMap.js';
import { evaluateWetnessPbrOverride, resolveWetDryDurationSec, WATER_SPLASH_THRESHOLDS } from '../terrain/WaterSplashSystem.js';

export { evaluateWetnessPbrOverride };
export const FT_WATER_BODY_PRESETS = Object.freeze({ BUOY: 'buoy', CRATE: 'crate', BOAT: 'boat', ACTOR: 'actor' });

const PRESETS = Object.freeze({
  buoy: { mass: 48, buoyancyFactor: 2.05, pontoonRadius: 0.48, linearDrag: 1.9, quadraticDrag: 0.75, angularDrag: 4.2, currentPushFactor: 1.35, waveSlopeThrustFactor: 1.15, uprightStiffness: 6.5, wetDryDurationSec: 9, pontoons: [[0, -0.22, 0], [0.46, -0.1, 0], [-0.23, -0.1, 0.4], [-0.23, -0.1, -0.4]] },
  crate: { mass: 65, buoyancyFactor: 1.9, pontoonRadius: 0.45, linearDrag: 1.75, quadraticDrag: 0.7, angularDrag: 3.4, currentPushFactor: 1.55, waveSlopeThrustFactor: 1.25, uprightStiffness: 3.6, wetDryDurationSec: 8, pontoons: [[-0.45, -0.22, -0.45], [0.45, -0.22, -0.45], [-0.45, -0.22, 0.45], [0.45, -0.22, 0.45]] },
  boat: { mass: 210, buoyancyFactor: 2.0, pontoonRadius: 0.52, linearDrag: 1.35, quadraticDrag: 0.55, angularDrag: 3.8, currentPushFactor: 1.65, waveSlopeThrustFactor: 1.3, uprightStiffness: 5.2, wetDryDurationSec: 9, pontoons: [[0, -0.2, 1.35], [0, -0.2, -1.35], [-0.62, -0.22, 0.65], [0.62, -0.22, 0.65], [-0.62, -0.22, -0.65], [0.62, -0.22, -0.65]] },
  actor: { mass: 75, buoyancyFactor: 1.5, pontoonRadius: 0.5, linearDrag: 2.2, quadraticDrag: 0.85, angularDrag: 4.5, currentPushFactor: 1.1, waveSlopeThrustFactor: 0.8, uprightStiffness: 8.0, wetDryDurationSec: 6, pontoons: [[0, -0.35, 0]] },
});

const ZERO_WAVE = Object.freeze({ height: 0, gradX: 0, gradZ: 0, foamMask: 0, normalX: 0, normalY: 1, normalZ: 0 });
const MAX_RINGS = 24;
const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const normPontoons = (raw, fb) => (Array.isArray(raw) && raw.length ? raw.slice(0, 8) : fb).map((p) => [sanitizeFinite(p?.[0], 0), sanitizeFinite(p?.[1], 0), sanitizeFinite(p?.[2], 0)]);

/** 创建 FTWater 2.2 水面交互（涟漪/尾迹/飞溅/湿润）与简单有效水面物理（多浮筒浮力/阻力/水流推力）统一模块。 */
export function createFtWaterInteractionAndPhysics({
  enableInteraction = true, enableWaterPhysics = true,
  flowPreset = FT_WATER_FLOW_PRESETS.STILL_OCEAN, flowStrength = FT_WATER_FLOW_DEFAULTS.flowStrength,
  flowSpeedMps = 3.2, flowBounds = FT_WATER_FLOW_DEFAULTS.bounds,
  fieldResolution = 128, fieldWorldSize = 48, waveDamping = 0.962, sharedVfxPool = null,
} = {}) {
  let interactionOn = Boolean(enableInteraction), physicsOn = Boolean(enableWaterPhysics), disposed = false;
  let curFlowPreset = Object.values(FT_WATER_FLOW_PRESETS).includes(flowPreset) ? flowPreset : FT_WATER_FLOW_PRESETS.STILL_OCEAN;
  let curFlowStrength = clampScalar(sanitizeFinite(flowStrength, 0.45), 0, 2.5);
  let curFlowSpeedMps = clampScalar(sanitizeFinite(flowSpeedMps, 3.2), 0, 15);
  let curFlowBounds = Array.isArray(flowBounds) && flowBounds.length >= 4 ? flowBounds.slice(0, 4) : [...FT_WATER_FLOW_DEFAULTS.bounds];

  let waveField = interactionOn ? createLocalInteractiveField2D({ kernel: INTERACTIVE_FIELD_KERNELS.WAVE, resolution: fieldResolution, worldSizeMeters: fieldWorldSize, waveDamping }) : null;
  const bodies = new Map(), bodyResults = new Map(), wadingActors = new Map(), pendingSplashes = [];
  const rings = Array.from({ length: MAX_RINGS }, (_, slot) => ({ slot, active: false, x: 0, y: 0, z: 0, radius: 0.3, maxRadius: 4, ageSec: 0, durationSec: 1.6, strength: 0, alpha: 0 }));
  let ringCursor = 0, totalWaveSteps = 0, totalPhysicsSteps = 0, totalImpulses = 0, totalSplashes = 0;
  let lastInteractionStepMs = 0, lastPhysicsStepMs = 0, lastSurfaceSamples = 0;
  let buoyancyScaleMul = 1, linearDragMul = 1, angularDragMul = 1, flowThrustMul = 1;

  function ensureWaveField() { if (!waveField && !disposed) waveField = createLocalInteractiveField2D({ kernel: INTERACTIVE_FIELD_KERNELS.WAVE, resolution: fieldResolution, worldSizeMeters: fieldWorldSize, waveDamping }); return waveField; }

  function spawnRing(x, y, z, strength, radius) {
    const r = rings[ringCursor]; ringCursor = (ringCursor + 1) % MAX_RINGS;
    r.active = true; r.x = x; r.y = y; r.z = z; r.ageSec = 0;
    r.radius = Math.max(0.25, radius * 0.45); r.maxRadius = Math.max(2.2, radius * 3.4);
    r.durationSec = clampScalar(1.1 + Math.abs(strength) * 0.9, 0.85, 2.4);
    r.strength = clampScalar(Math.abs(strength), 0.15, 2); r.alpha = clampScalar(r.strength * 0.85, 0.2, 0.95);
  }
  function emitSplash(x, y, z, speedMps, strength, vx = 0, vz = 0) {
    const dropletCount = clampScalar(Math.round(4 + speedMps * 1.4 + Math.abs(strength) * 3.5), WATER_SPLASH_THRESHOLDS.minSplashDroplets, WATER_SPLASH_THRESHOLDS.maxSplashDroplets);
    const intensity = clampScalar(0.65 + speedMps * 0.18 + Math.abs(strength) * 0.45, 0.65, 2.2);
    const ev = { x, y, z, vx, vz, speedMps: Number(speedMps.toFixed(3)), dropletCount, intensity: Number(intensity.toFixed(3)) };
    if (pendingSplashes.length < 32) pendingSplashes.push(ev);
    totalSplashes += 1;
    sharedVfxPool?.emitWaterSplash?.({ position: { x, y: y + 0.05, z }, velocity: { x: vx, y: 0, z: vz }, dropletCount, intensity, includeMist: dropletCount >= 8, anchorKey: 'ftwater22_splash' });
    return ev;
  }

  /** 向动态交互水面注入涟漪/V 字尾迹与可选飞溅事件（关闭态严格 0 开销返回）。 */
  function injectWaterImpulse(x, z, strength = 0.85, radius = 1.4, { vx = 0, vz = 0, waterY = 0, emitSplash: wantSplash = false, impactSpeed = 0 } = {}) {
    if (disposed || !interactionOn) return { injected: false, touchedTexels: 0, splash: null };
    const wf = ensureWaveField();
    const wx = sanitizeFinite(x, 0), wz = sanitizeFinite(z, 0), wy = sanitizeFinite(waterY, 0);
    const str = clampScalar(sanitizeFinite(strength, 0.85), -2, 2), rad = clampScalar(sanitizeFinite(radius, 1.4), 0.25, 8);
    const svx = sanitizeFinite(vx, 0), svz = sanitizeFinite(vz, 0);
    const touchedTexels = wf ? wf.injectImpulse({ worldX: wx, worldZ: wz, vx: svx, vz: svz, radiusMeters: rad, strength: str }) : 0;
    spawnRing(wx, wy, wz, str, rad);
    totalImpulses += 1;
    const speed = Math.max(sanitizeFinite(impactSpeed, 0), Math.hypot(svx, svz));
    const splash = wantSplash || speed >= WATER_SPLASH_THRESHOLDS.sprintSpeedMps ? emitSplash(wx, wy, wz, speed, str, svx, svz) : null;
    return { injected: true, touchedTexels, splash };
  }

  /** 注册漂浮体（支持 buoy / crate / boat / actor 预设或自定义 1~8 浮筒点）。 */
  function registerFloatingBody(spec = {}) {
    if (disposed) return null;
    const id = String(spec.id || `float_body_${bodies.size + 1}`).trim();
    const kind = PRESETS[spec.kind] ? spec.kind : FT_WATER_BODY_PRESETS.CRATE, p = PRESETS[kind];
    const body = {
      id, kind,
      position: [sanitizeFinite(spec.position?.[0], 0), sanitizeFinite(spec.position?.[1], 0.1), sanitizeFinite(spec.position?.[2], 0)],
      velocity: [sanitizeFinite(spec.velocity?.[0], 0), sanitizeFinite(spec.velocity?.[1], 0), sanitizeFinite(spec.velocity?.[2], 0)],
      rotation: [sanitizeFinite(spec.rotation?.[0], 0), sanitizeFinite(spec.rotation?.[1], 0), sanitizeFinite(spec.rotation?.[2], 0)],
      angularVelocity: [sanitizeFinite(spec.angularVelocity?.[0], 0), sanitizeFinite(spec.angularVelocity?.[1], 0), sanitizeFinite(spec.angularVelocity?.[2], 0)],
      mass: Math.max(1, sanitizeFinite(spec.mass, p.mass)), gravity: Math.max(0.1, sanitizeFinite(spec.gravity, 9.81)),
      buoyancyFactor: Math.max(0.2, sanitizeFinite(spec.buoyancyFactor, p.buoyancyFactor)), pontoonRadius: Math.max(0.1, sanitizeFinite(spec.pontoonRadius, p.pontoonRadius)),
      linearDrag: Math.max(0, sanitizeFinite(spec.linearDrag, p.linearDrag)), quadraticDrag: Math.max(0, sanitizeFinite(spec.quadraticDrag, p.quadraticDrag)),
      angularDrag: Math.max(0, sanitizeFinite(spec.angularDrag, p.angularDrag)), currentPushFactor: Math.max(0, sanitizeFinite(spec.currentPushFactor, p.currentPushFactor)),
      waveSlopeThrustFactor: Math.max(0, sanitizeFinite(spec.waveSlopeThrustFactor, p.waveSlopeThrustFactor)), uprightStiffness: Math.max(0, sanitizeFinite(spec.uprightStiffness, p.uprightStiffness)),
      pontoons: normPontoons(spec.pontoons, p.pontoons), autoIntegrate: spec.autoIntegrate !== false,
      bounds: Array.isArray(spec.bounds) && spec.bounds.length >= 4 ? spec.bounds.slice(0, 4) : null,
      wetDryDurationSec: resolveWetDryDurationSec({ wetDryDurationSec: spec.wetDryDurationSec ?? p.wetDryDurationSec }),
      wetHeight: 0, wasInWater: false, wakeCd: 0,
    };
    bodies.set(id, body);
    bodyResults.set(id, { id, force: [0, 0, 0], torque: [0, 0, 0], submersionRatio: 0, isInWater: false, flowVelocity: [0, 0], wetHeight: 0, waterY: 0 });
    return body;
  }

  function sampleFlowAtWorld(x, z) {
    const f = evaluateFlowFieldAtWorld(curFlowPreset, x, z, curFlowBounds);
    const s = curFlowSpeedMps * Math.max(0.15, curFlowStrength);
    return { vx: f.u * s, vz: f.v * s, speedMask: f.speedMask };
  }

  function stepSingleBody(b, dt, sampleSurfaceFn, sampleFlowFn) {
    const res = bodyResults.get(b.id);
    const [x, y, z] = b.position, [vx, vy, vz] = b.velocity, [pitch, yaw, roll] = b.rotation, [wx, wy, wz] = b.angularVelocity;
    const cp = Math.cos(pitch), sp = Math.sin(pitch), cy = Math.cos(yaw), sy = Math.sin(yaw), cr = Math.cos(roll), sr = Math.sin(roll);
    const m00 = cy * cr + sy * sp * sr, m01 = -cy * sr + sy * sp * cr, m02 = sy * cp;
    const m10 = cp * sr, m11 = cp * cr, m12 = -sp;
    const m20 = -sy * cr + cy * sp * sr, m21 = sy * sr + cy * sp * cr, m22 = cy * cp;

    const pCount = b.pontoons.length, rad = b.pontoonRadius;
    let fx = 0, fy = -b.mass * b.gravity, fz = 0, tx = 0, ty = 0, tz = 0;
    let subSum = 0, avgNx = 0, avgNy = 0, avgNz = 0, avgWaterY = 0;
    for (let i = 0; i < pCount; i += 1) {
      const [lx, ly, lz] = b.pontoons[i];
      const rx = m00 * lx + m01 * ly + m02 * lz, ry = m10 * lx + m11 * ly + m12 * lz, rz = m20 * lx + m21 * ly + m22 * lz;
      const surf = sampleSurfaceFn ? sampleSurfaceFn(x + rx, z + rz) : null;
      lastSurfaceSamples += 1;
      const waterY = sanitizeFinite(surf?.height, 0);
      const snx = sanitizeFinite(surf?.normal?.x, 0), sny = Math.max(0.2, sanitizeFinite(surf?.normal?.y, 1)), snz = sanitizeFinite(surf?.normal?.z, 0);
      avgWaterY += waterY; avgNx += snx; avgNy += sny; avgNz += snz;
      const sub = clampScalar((waterY - (y + ry - rad)) / (2 * rad), 0, 1);
      if (sub <= 0) continue;
      subSum += sub;
      const fBuoy = (b.mass * b.gravity * b.buoyancyFactor * buoyancyScaleMul * sub) / pCount;
      const vpy = vy - wx * rz + wz * rx;
      const fVertDamp = -vpy * b.linearDrag * linearDragMul * 1.15 * (b.mass / pCount) * sub;
      const fTotalY = fBuoy + fVertDamp;
      fy += fTotalY;
      fx += snx * fBuoy * 0.24 * b.waveSlopeThrustFactor * flowThrustMul;
      fz += snz * fBuoy * 0.24 * b.waveSlopeThrustFactor * flowThrustMul;
      // 右手定则 r × (0, Fy, 0) = (-rz * Fy, 0, +rx * Fy)，保证低洼端浮力自动产生扶正力矩
      tx -= rz * fTotalY * 0.45;
      tz += rx * fTotalY * 0.45;
    }

    const subRatio = subSum / pCount, isInWater = subRatio > 0.01;
    avgWaterY /= pCount;
    const invN = 1 / Math.hypot(avgNx, avgNy, avgNz);
    const targetPitch = clampScalar(Math.asin(clampScalar(avgNz * invN, -0.5, 0.5)) * 0.85, -0.45, 0.45);
    const targetRoll = clampScalar(-Math.asin(clampScalar(avgNx * invN, -0.5, 0.5)) * 0.85, -0.45, 0.45);
    let flowVx = 0, flowVz = 0;

    if (isInWater) {
      const flow = sampleFlowFn ? sampleFlowFn(x, z) : sampleFlowAtWorld(x, z);
      flowVx = sanitizeFinite(flow?.vx ?? flow?.u, 0); flowVz = sanitizeFinite(flow?.vz ?? flow?.v, 0);
      const relVx = vx - flowVx, relVy = vy, relVz = vz - flowVz, relSpd = Math.hypot(relVx, relVy, relVz);
      const drag = (b.linearDrag * linearDragMul + b.quadraticDrag * relSpd) * subRatio * b.mass;
      fx += -relVx * drag + flowVx * b.currentPushFactor * flowThrustMul * subRatio * b.mass;
      fy += -relVy * (b.linearDrag * linearDragMul * 1.35 + b.quadraticDrag * Math.abs(relVy)) * subRatio * b.mass;
      fz += -relVz * drag + flowVz * b.currentPushFactor * flowThrustMul * subRatio * b.mass;
      const inertia = Math.max(8, b.mass * 0.85), angD = b.angularDrag * angularDragMul;
      tx += ((targetPitch - pitch) * b.uprightStiffness - wx * angD) * subRatio * inertia;
      tz += ((targetRoll - roll) * b.uprightStiffness - wz * angD) * subRatio * inertia;
      if (b.kind === FT_WATER_BODY_PRESETS.BOAT && Math.hypot(flowVx, flowVz) > 0.35) {
        let dYaw = Math.atan2(flowVx, flowVz) - yaw;
        while (dYaw > Math.PI) dYaw -= Math.PI * 2;
        while (dYaw < -Math.PI) dYaw += Math.PI * 2;
        ty += (dYaw * 1.2 - wy * angD) * subRatio * inertia;
      } else ty += -wy * angD * subRatio * inertia;
    }

    if (b.autoIntegrate) {
      const invM = 1 / b.mass, invI = 1 / Math.max(8, b.mass * 0.85);
      b.velocity[0] = clampScalar(vx + fx * invM * dt, -22, 22); b.velocity[1] = clampScalar(vy + fy * invM * dt, -22, 22); b.velocity[2] = clampScalar(vz + fz * invM * dt, -22, 22);
      b.position[0] = sanitizeFinite(x + b.velocity[0] * dt, x); b.position[1] = sanitizeFinite(y + b.velocity[1] * dt, y); b.position[2] = sanitizeFinite(z + b.velocity[2] * dt, z);
      b.angularVelocity[0] = clampScalar(wx + tx * invI * dt, -6, 6); b.angularVelocity[1] = clampScalar(wy + ty * invI * dt, -6, 6); b.angularVelocity[2] = clampScalar(wz + tz * invI * dt, -6, 6);
      b.rotation[0] = clampScalar(pitch + b.angularVelocity[0] * dt, -0.58, 0.58); b.rotation[1] = sanitizeFinite(yaw + b.angularVelocity[1] * dt, yaw); b.rotation[2] = clampScalar(roll + b.angularVelocity[2] * dt, -0.58, 0.58);
      if (b.bounds) {
        const [minX, minZ, maxX, maxZ] = b.bounds;
        if (b.position[0] < minX || b.position[0] > maxX) { b.position[0] = clampScalar(b.position[0], minX, maxX); b.velocity[0] *= -0.4; }
        if (b.position[2] < minZ || b.position[2] > maxZ) { b.position[2] = clampScalar(b.position[2], minZ, maxZ); b.velocity[2] *= -0.4; }
      }
    }

    if (interactionOn) {
      b.wakeCd = Math.max(0, b.wakeCd - dt);
      const hSpd = Math.hypot(b.velocity[0], b.velocity[2]);
      if (isInWater && !b.wasInWater && -vy > 0.9) {
        injectWaterImpulse(b.position[0], b.position[2], clampScalar(-vy * 0.28, 0.55, 1.65), rad * 2.4, { vx: b.velocity[0], vz: b.velocity[2], waterY: avgWaterY, emitSplash: true, impactSpeed: -vy });
      } else if (isInWater && b.wakeCd <= 0 && hSpd > 0.42) {
        injectWaterImpulse(b.position[0], b.position[2], clampScalar(0.28 + hSpd * 0.14, 0.28, 1.15), rad * 1.6, { vx: b.velocity[0], vz: b.velocity[2], waterY: avgWaterY, emitSplash: hSpd >= 2.2, impactSpeed: hSpd });
        b.wakeCd = 0.16;
      }
      b.wetHeight = isInWater ? Math.max(b.wetHeight, clampScalar(subRatio * 1.18, 0.12, 1)) : Math.max(0, b.wetHeight - dt / Math.max(0.5, b.wetDryDurationSec));
    }
    b.wasInWater = isInWater;
    res.force[0] = fx; res.force[1] = fy; res.force[2] = fz; res.torque[0] = tx; res.torque[1] = ty; res.torque[2] = tz;
    res.submersionRatio = Number(subRatio.toFixed(4)); res.isInWater = isInWater;
    res.flowVelocity[0] = flowVx; res.flowVelocity[1] = flowVz;
    res.wetHeight = Number(b.wetHeight.toFixed(4)); res.waterY = Number(avgWaterY.toFixed(4));
    return res;
  }

  /** 推进一帧水面物理与水面交互（任一开关关闭时严格 0 开销跳过对应管线）。 */
  function step(dtSec = 1 / 60, sampleSurfaceFn = null, sampleFlowFn = null, { focusX = null, focusZ = null } = {}) {
    lastInteractionStepMs = 0; lastPhysicsStepMs = 0; lastSurfaceSamples = 0;
    const dt = clampScalar(sanitizeFinite(dtSec, 1 / 60), 0, 0.05);
    if (disposed || dt <= 0) return { interactionStepMs: 0, physicsStepMs: 0, bodyResults: [] };
    const outBodies = [];
    if (physicsOn && bodies.size > 0) {
      const tP0 = nowMs();
      for (const b of bodies.values()) outBodies.push(stepSingleBody(b, dt, sampleSurfaceFn, sampleFlowFn));
      totalPhysicsSteps += 1; lastPhysicsStepMs = nowMs() - tP0;
    }
    if (interactionOn) {
      const tI0 = nowMs(), wf = ensureWaveField();
      if (wf) { if (Number.isFinite(focusX) && Number.isFinite(focusZ)) wf.recenter(focusX, focusZ); wf.step(dt); }
      for (let i = 0; i < MAX_RINGS; i += 1) {
        const r = rings[i]; if (!r.active) continue;
        r.ageSec += dt; const p = r.ageSec / r.durationSec;
        if (p >= 1) { r.active = false; r.alpha = 0; }
        else { r.radius += (r.maxRadius - r.radius) * Math.min(1, dt * 2.2); r.alpha = (1 - p) * (1 - p) * Math.min(1, r.strength); }
      }
      totalWaveSteps += 1; lastInteractionStepMs = nowMs() - tI0;
    } else {
      for (let i = 0; i < MAX_RINGS; i += 1) {
        const r = rings[i]; if (!r.active) continue;
        r.alpha = Math.max(0, r.alpha - dt * 3.5);
        if (r.alpha <= 0.001) { r.active = false; r.alpha = 0; }
      }
    }
    return { interactionStepMs: lastInteractionStepMs, physicsStepMs: lastPhysicsStepMs, bodyResults: outBodies };
  }

  function updateWadingActor(actorSpec = {}, dtSec = 1 / 60, sampleSurfaceFn = null) {
    if (disposed || !actorSpec.id) return null;
    const id = String(actorSpec.id), dt = clampScalar(sanitizeFinite(dtSec, 1 / 60), 0, 0.05);
    let st = wadingActors.get(id);
    if (!st) { st = { id, wetHeight: 0, wetDryDurationSec: resolveWetDryDurationSec(actorSpec), wakeCd: 0 }; wadingActors.set(id, st); }
    const wx = sanitizeFinite(actorSpec.x, 0), wz = sanitizeFinite(actorSpec.z, 0), footY = sanitizeFinite(actorSpec.y, 0);
    const surfY = sampleSurfaceFn ? sanitizeFinite(sampleSurfaceFn(wx, wz)?.height, 0) : sanitizeFinite(actorSpec.waterY, 0);
    const depth = Math.max(0, surfY - footY), unitH = Math.max(0.5, sanitizeFinite(actorSpec.unitHeight, 1.75));
    const subRatio = clampScalar(depth / unitH, 0, 1), wading = depth >= WATER_SPLASH_THRESHOLDS.minWadingDepthMeters;
    const speed = Math.hypot(sanitizeFinite(actorSpec.vx, 0), sanitizeFinite(actorSpec.vz, 0));
    if (interactionOn) {
      st.wakeCd = Math.max(0, st.wakeCd - dt);
      if (wading && speed > 0.25 && st.wakeCd <= 0) {
        injectWaterImpulse(wx, wz, clampScalar(0.25 + speed * 0.14, 0.25, 1.25), clampScalar(unitH * 0.4, 0.5, 1.4), { vx: actorSpec.vx || 0, vz: actorSpec.vz || 0, waterY: surfY, emitSplash: speed >= WATER_SPLASH_THRESHOLDS.sprintSpeedMps, impactSpeed: speed });
        st.wakeCd = 0.18;
      }
      st.wetHeight = wading ? Math.max(st.wetHeight, clampScalar(subRatio * 1.2, 0.1, 1)) : Math.max(0, st.wetHeight - dt / Math.max(0.5, st.wetDryDurationSec));
    }
    return { id, wading, waterDepth: Number(depth.toFixed(4)), submersionRatio: Number(subRatio.toFixed(4)), wetHeight: Number(st.wetHeight.toFixed(4)) };
  }

  return {
    setInteractionEnabled(flag) {
      if (disposed) return false;
      const next = Boolean(flag);
      if (next === interactionOn) return interactionOn;
      interactionOn = next;
      if (!interactionOn) { waveField?.clear?.(); pendingSplashes.length = 0; lastInteractionStepMs = 0; }
      else ensureWaveField();
      return interactionOn;
    },
    isInteractionEnabled: () => interactionOn && !disposed,
    setWaterPhysicsEnabled(flag) { if (disposed) return false; physicsOn = Boolean(flag); if (!physicsOn) { lastPhysicsStepMs = 0; lastSurfaceSamples = 0; } return physicsOn; },
    isWaterPhysicsEnabled: () => physicsOn && !disposed,
    setWaterPhysicsParams(p = {}) {
      if (Number.isFinite(Number(p.buoyancyScale))) buoyancyScaleMul = Math.max(0, Number(p.buoyancyScale));
      if (Number.isFinite(Number(p.linearDrag))) linearDragMul = Math.max(0, Number(p.linearDrag) / 1.2);
      if (Number.isFinite(Number(p.angularDrag))) angularDragMul = Math.max(0, Number(p.angularDrag) / 0.85);
      if (Number.isFinite(Number(p.flowThrustScale))) flowThrustMul = Math.max(0, Number(p.flowThrustScale));
      return { buoyancyScale: buoyancyScaleMul, linearDragMul, angularDragMul, flowThrustScale: flowThrustMul };
    },
    setFlowParams({ preset, strength, speedMps, bounds } = {}) {
      if (preset && Object.values(FT_WATER_FLOW_PRESETS).includes(preset)) curFlowPreset = preset;
      if (Number.isFinite(Number(strength))) curFlowStrength = clampScalar(Number(strength), 0, 2.5);
      if (Number.isFinite(Number(speedMps))) curFlowSpeedMps = clampScalar(Number(speedMps), 0, 15);
      if (Array.isArray(bounds) && bounds.length >= 4) curFlowBounds = bounds.slice(0, 4);
      return { preset: curFlowPreset, strength: curFlowStrength, speedMps: curFlowSpeedMps };
    },
    sampleFlowAtWorld, registerFloatingBody, injectWaterImpulse, updateWadingActor, step,
    unregisterFloatingBody: (id) => { const k = String(id || ''); bodyResults.delete(k); return bodies.delete(k); },
    getFloatingBody: (id) => bodies.get(String(id)) || null, getBodyResult: (id) => bodyResults.get(String(id)) || null,
    listFloatingBodies: () => Array.from(bodies.values()), consumeSplashEvents: () => pendingSplashes.splice(0, pendingSplashes.length),
    getActiveRippleRings: () => rings.filter((r) => r.active),
    sampleRippleAt: (x, z) => (interactionOn && waveField && !disposed ? waveField.sampleWave(x, z) : ZERO_WAVE),
    applyOriginShift(dx = 0, dy = 0, dz = 0) {
      const sdx = sanitizeFinite(dx, 0), sdy = sanitizeFinite(dy, 0), sdz = sanitizeFinite(dz, 0);
      waveField?.applyOriginShift?.(sdx, sdy, sdz);
      for (const b of bodies.values()) { b.position[0] += sdx; b.position[1] += sdy; b.position[2] += sdz; }
      for (let i = 0; i < MAX_RINGS; i += 1) if (rings[i].active) { rings[i].x += sdx; rings[i].y += sdy; rings[i].z += sdz; }
    },
    getStats: () => ({
      interactionEnabled: interactionOn && !disposed, waterPhysicsEnabled: physicsOn && !disposed,
      flowPreset: curFlowPreset, flowStrength: curFlowStrength, flowSpeedMps: curFlowSpeedMps,
      floatingBodyCount: bodies.size, activeRippleCount: rings.reduce((c, r) => c + (r.active ? 1 : 0), 0),
      pendingSplashCount: pendingSplashes.length, splashCount: totalSplashes, totalWaveSteps, totalPhysicsSteps, totalImpulses, totalSplashes,
      lastInteractionStepMs: Number(lastInteractionStepMs.toFixed(4)), lastPhysicsStepMs: Number(lastPhysicsStepMs.toFixed(4)), physicsStepMs: Number(lastPhysicsStepMs.toFixed(4)),
      lastSurfaceSamples, waveFieldDiagnostics: waveField ? waveField.getDiagnostics() : null, disposed,
    }),
    dispose() { if (disposed) return; disposed = true; interactionOn = false; physicsOn = false; bodies.clear(); bodyResults.clear(); wadingActors.clear(); pendingSplashes.length = 0; for (let i = 0; i < MAX_RINGS; i += 1) { rings[i].active = false; rings[i].alpha = 0; } waveField?.dispose?.(); waveField = null; },
  };
}
