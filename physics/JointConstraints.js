// JointConstraints.js — 基础关节约束套件 + 可选 FtParticlePhysicsStepper 双向耦合桥（Phase H3 / 决策 #185 · 零 DOM/Three · <=345L）。
// 支持 4 类标准关节：FixedJoint（断裂阈值）、HingeJoint（限位与马达）、SpringJoint（阻尼弹簧）、ConeTwistJoint（锥形球窝限位）。

export const JOINT_TYPES = Object.freeze({
  FIXED: 'fixed',
  HINGE: 'hinge',
  SPRING: 'spring',
  CONE_TWIST: 'cone_twist',
});

const sanitizeFinite = (v, fallback = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fallback; };
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function normalize3(v, fallback = [0, 1, 0]) {
  const x = sanitizeFinite(v?.[0], fallback[0]), y = sanitizeFinite(v?.[1], fallback[1]), z = sanitizeFinite(v?.[2], fallback[2]);
  const l = Math.hypot(x, y, z);
  return l > 1e-8 ? [x / l, y / l, z / l] : [...fallback];
}

/** 创建基础关节约束管理器（统一管理刚体位姿、断键事件、±100m 原点漂移与可选粒子步进器双向桥）。 */
export function createJointConstraintSystem() {
  const bodies = new Map();
  const joints = new Map();
  let brokenJointCount = 0;
  let boundStepper = null;
  let bodyParticleMap = new Map();

  function registerBody({ id, position = [0, 0, 0], velocity = [0, 0, 0], mass = 1.0, isStatic = false, angle = 0, angularVelocity = 0 } = {}) {
    const key = String(id);
    const invMass = isStatic || mass <= 0 ? 0 : 1 / mass;
    const rec = {
      id: key,
      position: [sanitizeFinite(position[0], 0), sanitizeFinite(position[1], 0), sanitizeFinite(position[2], 0)],
      velocity: [sanitizeFinite(velocity[0], 0), sanitizeFinite(velocity[1], 0), sanitizeFinite(velocity[2], 0)],
      invMass, angle: sanitizeFinite(angle, 0), angularVelocity: sanitizeFinite(angularVelocity, 0),
    };
    bodies.set(key, rec);
    return rec;
  }

  const getBody = (id) => bodies.get(String(id)) || null;

  /** 绑定 FtParticlePhysicsStepper，实现 FixedJoint/SpringJoint 与统一粒子 SoA 缓冲的双向同步。 */
  function bindParticleStepper(stepper, bodyToParticleIndexMap = {}) {
    if (!stepper || typeof stepper.getSoaBuffers !== 'function') {
      throw new Error('bindParticleStepper 需要具备 getSoaBuffers() 的粒子步进器');
    }
    boundStepper = stepper;
    bodyParticleMap = new Map();
    const entries = bodyToParticleIndexMap instanceof Map
      ? Array.from(bodyToParticleIndexMap.entries())
      : Object.entries(bodyToParticleIndexMap || {});
    for (const [bodyId, particleIndex] of entries) {
      const idx = Math.trunc(sanitizeFinite(particleIndex, -1));
      if (idx >= 0) bodyParticleMap.set(String(bodyId), idx);
    }
    return { bound: true, boundCount: bodyParticleMap.size };
  }

  function unbindParticleStepper() {
    boundStepper = null;
    bodyParticleMap.clear();
  }

  function syncFromParticleStepper() {
    if (!boundStepper || bodyParticleMap.size === 0) return;
    const soa = boundStepper.getSoaBuffers();
    const posBuf = soa?.posInvMass, velBuf = soa?.velDamping, count = Number(soa?.particleCount || 0);
    if (!posBuf || !velBuf) return;
    for (const [bodyId, pIdx] of bodyParticleMap.entries()) {
      if (pIdx < 0 || pIdx >= count) continue;
      const body = bodies.get(bodyId);
      if (!body) continue;
      const o = pIdx * 4;
      body.position[0] = posBuf[o]; body.position[1] = posBuf[o + 1]; body.position[2] = posBuf[o + 2];
      body.velocity[0] = velBuf[o]; body.velocity[1] = velBuf[o + 1]; body.velocity[2] = velBuf[o + 2];
    }
  }

  function syncToParticleStepper() {
    if (!boundStepper || bodyParticleMap.size === 0) return;
    const soa = boundStepper.getSoaBuffers();
    const posBuf = soa?.posInvMass, velBuf = soa?.velDamping, count = Number(soa?.particleCount || 0);
    if (!posBuf || !velBuf) return;
    for (const [bodyId, pIdx] of bodyParticleMap.entries()) {
      if (pIdx < 0 || pIdx >= count) continue;
      const body = bodies.get(bodyId);
      if (!body) continue;
      const o = pIdx * 4;
      posBuf[o] = body.position[0]; posBuf[o + 1] = body.position[1]; posBuf[o + 2] = body.position[2];
      velBuf[o] = body.velocity[0]; velBuf[o + 1] = body.velocity[1]; velBuf[o + 2] = body.velocity[2];
    }
  }

  function addFixedJoint({ id = `fixed_${joints.size}`, bodyA, bodyB, restOffset = null, breakForce = Infinity, compliance = 0.0, onBreak = null } = {}) {
    const a = getBody(bodyA), b = getBody(bodyB);
    if (!a || !b) throw new Error(`addFixedJoint 缺少刚体: ${bodyA}, ${bodyB}`);
    const offset = restOffset
      ? [sanitizeFinite(restOffset[0], 0), sanitizeFinite(restOffset[1], 0), sanitizeFinite(restOffset[2], 0)]
      : [b.position[0] - a.position[0], b.position[1] - a.position[1], b.position[2] - a.position[2]];
    const j = {
      id: String(id), type: JOINT_TYPES.FIXED, bodyA: a.id, bodyB: b.id, restOffset: offset,
      breakForce: Number.isFinite(Number(breakForce)) ? Math.max(0.01, Number(breakForce)) : Infinity,
      compliance: Math.max(0, sanitizeFinite(compliance, 0)), onBreak, broken: false, lastReactionForce: 0,
    };
    joints.set(j.id, j);
    return j;
  }

  function addHingeJoint({ id = `hinge_${joints.size}`, bodyA, bodyB, anchor = [0, 1, 0], axis = [0, 1, 0], armLength = 1.0, minAngleRad = -Math.PI * 0.5, maxAngleRad = Math.PI * 0.5, motorTargetVelocity = 0, motorStrength = 0, damping = 0.8 } = {}) {
    const a = getBody(bodyA), b = getBody(bodyB);
    if (!a || !b) throw new Error(`addHingeJoint 缺少刚体: ${bodyA}, ${bodyB}`);
    const j = {
      id: String(id), type: JOINT_TYPES.HINGE, bodyA: a.id, bodyB: b.id,
      anchor: [sanitizeFinite(anchor[0], 0), sanitizeFinite(anchor[1], 0), sanitizeFinite(anchor[2], 0)],
      axis: normalize3(axis, [0, 1, 0]), armLength: Math.max(0.05, sanitizeFinite(armLength, 1.0)),
      minAngleRad: sanitizeFinite(minAngleRad, -Math.PI * 0.5), maxAngleRad: sanitizeFinite(maxAngleRad, Math.PI * 0.5),
      motorTargetVelocity: sanitizeFinite(motorTargetVelocity, 0), motorStrength: Math.max(0, sanitizeFinite(motorStrength, 0)),
      damping: Math.max(0, sanitizeFinite(damping, 0.8)), broken: false,
    };
    joints.set(j.id, j);
    return j;
  }

  function addSpringJoint({ id = `spring_${joints.size}`, bodyA, bodyB, restLength = 1.0, stiffness = 60.0, damping = 6.0 } = {}) {
    const a = getBody(bodyA), b = getBody(bodyB);
    if (!a || !b) throw new Error(`addSpringJoint 缺少刚体: ${bodyA}, ${bodyB}`);
    const j = {
      id: String(id), type: JOINT_TYPES.SPRING, bodyA: a.id, bodyB: b.id,
      restLength: Math.max(0.01, sanitizeFinite(restLength, 1.0)),
      stiffness: Math.max(0.1, sanitizeFinite(stiffness, 60.0)), damping: Math.max(0, sanitizeFinite(damping, 6.0)), broken: false,
    };
    joints.set(j.id, j);
    return j;
  }

  function addConeTwistJoint({ id = `cone_${joints.size}`, bodyA, bodyB, restLength = 0.4, coneAxis = [0, -1, 0], maxConeAngleRad = Math.PI * 0.25 } = {}) {
    const a = getBody(bodyA), b = getBody(bodyB);
    if (!a || !b) throw new Error(`addConeTwistJoint 缺少刚体: ${bodyA}, ${bodyB}`);
    const j = {
      id: String(id), type: JOINT_TYPES.CONE_TWIST, bodyA: a.id, bodyB: b.id,
      restLength: Math.max(0.05, sanitizeFinite(restLength, 0.4)), coneAxis: normalize3(coneAxis, [0, -1, 0]),
      maxConeAngleRad: clamp(sanitizeFinite(maxConeAngleRad, Math.PI * 0.25), 0.05, Math.PI * 0.95), broken: false, lastClampedAngleRad: 0,
    };
    joints.set(j.id, j);
    return j;
  }

  function step(deltaSeconds = 1 / 60, { gravity = [0, -9.81, 0], integrateParticles = false } = {}) {
    const dt = clamp(sanitizeFinite(deltaSeconds, 1 / 60), 1 / 240, 0.05);
    const gx = sanitizeFinite(gravity[0], 0), gy = sanitizeFinite(gravity[1], -9.81), gz = sanitizeFinite(gravity[2], 0);

    // 0. 若绑定粒子步进器，求解前从 SoA 拉取最新粒子位姿与速度
    syncFromParticleStepper();

    // 1. 自由刚体半隐式积分（已绑定粒子默认由步进器积分，除非显式 integrateParticles=true）
    for (const b of bodies.values()) {
      if (b.invMass <= 0) continue;
      if (boundStepper && bodyParticleMap.has(b.id) && !integrateParticles) continue;
      b.velocity[0] += gx * dt; b.velocity[1] += gy * dt; b.velocity[2] += gz * dt;
      b.position[0] += b.velocity[0] * dt; b.position[1] += b.velocity[1] * dt; b.position[2] += b.velocity[2] * dt;
    }

    const newlyBroken = [];
    // 2. 逐关节求解
    for (const j of joints.values()) {
      if (j.broken) continue;
      const a = bodies.get(j.bodyA), b = bodies.get(j.bodyB);
      if (!a || !b) continue;

      if (j.type === JOINT_TYPES.FIXED) {
        const errX = (b.position[0] - a.position[0]) - j.restOffset[0];
        const errY = (b.position[1] - a.position[1]) - j.restOffset[1];
        const errZ = (b.position[2] - a.position[2]) - j.restOffset[2];
        const wSum = a.invMass + b.invMass;
        if (wSum > 0) {
          const reactionForce = (Math.hypot(errX, errY, errZ) / wSum) / (dt * dt);
          j.lastReactionForce = reactionForce;
          if (reactionForce > j.breakForce) {
            j.broken = true; brokenJointCount += 1; newlyBroken.push(j.id);
            j.onBreak?.({ jointId: j.id, reactionForce, breakForce: j.breakForce });
            continue;
          }
          const corr = 1 / (wSum + j.compliance / (dt * dt));
          if (a.invMass > 0) {
            const ka = a.invMass * corr;
            a.position[0] += errX * ka; a.position[1] += errY * ka; a.position[2] += errZ * ka;
            a.velocity[0] += (errX * ka) / dt; a.velocity[1] += (errY * ka) / dt; a.velocity[2] += (errZ * ka) / dt;
          }
          if (b.invMass > 0) {
            const kb = b.invMass * corr;
            b.position[0] -= errX * kb; b.position[1] -= errY * kb; b.position[2] -= errZ * kb;
            b.velocity[0] -= (errX * kb) / dt; b.velocity[1] -= (errY * kb) / dt; b.velocity[2] -= (errZ * kb) / dt;
          }
        }
      } else if (j.type === JOINT_TYPES.HINGE) {
        if (j.motorStrength > 0) b.angularVelocity += (j.motorTargetVelocity - b.angularVelocity) * clamp(j.motorStrength * dt, 0, 1);
        b.angularVelocity *= Math.exp(-j.damping * dt);
        b.angle += b.angularVelocity * dt;
        if (b.angle < j.minAngleRad) { b.angle = j.minAngleRad; if (b.angularVelocity < 0) b.angularVelocity = 0; }
        else if (b.angle > j.maxAngleRad) { b.angle = j.maxAngleRad; if (b.angularVelocity > 0) b.angularVelocity = 0; }
        b.position[0] = j.anchor[0] + Math.cos(b.angle) * j.armLength;
        b.position[1] = j.anchor[1];
        b.position[2] = j.anchor[2] + Math.sin(b.angle) * j.armLength;
        b.velocity[0] = -Math.sin(b.angle) * b.angularVelocity * j.armLength;
        b.velocity[1] = 0;
        b.velocity[2] = Math.cos(b.angle) * b.angularVelocity * j.armLength;
      } else if (j.type === JOINT_TYPES.SPRING) {
        const dx = b.position[0] - a.position[0], dy = b.position[1] - a.position[1], dz = b.position[2] - a.position[2];
        const dist = Math.hypot(dx, dy, dz) || 1e-6;
        const nx = dx / dist, ny = dy / dist, nz = dz / dist;
        const relVel = (b.velocity[0] - a.velocity[0]) * nx + (b.velocity[1] - a.velocity[1]) * ny + (b.velocity[2] - a.velocity[2]) * nz;
        const fMag = -j.stiffness * (dist - j.restLength) - j.damping * relVel;
        if (a.invMass > 0) {
          const ka = fMag * a.invMass * dt;
          a.velocity[0] -= nx * ka; a.velocity[1] -= ny * ka; a.velocity[2] -= nz * ka;
        }
        if (b.invMass > 0) {
          const kb = fMag * b.invMass * dt;
          b.velocity[0] += nx * kb; b.velocity[1] += ny * kb; b.velocity[2] += nz * kb;
        }
      } else if (j.type === JOINT_TYPES.CONE_TWIST) {
        const dx = b.position[0] - a.position[0], dy = b.position[1] - a.position[1], dz = b.position[2] - a.position[2];
        const dist = Math.hypot(dx, dy, dz) || 1e-6;
        let nx = dx / dist, ny = dy / dist, nz = dz / dist;
        const ax = j.coneAxis[0], ay = j.coneAxis[1], az = j.coneAxis[2];
        const cosAngle = clamp(nx * ax + ny * ay + nz * az, -1, 1);
        const angle = Math.acos(cosAngle);
        if (angle > j.maxConeAngleRad) {
          const px = nx - ax * cosAngle, py = ny - ay * cosAngle, pz = nz - az * cosAngle;
          const pLen = Math.hypot(px, py, pz) || 1e-6;
          const cosM = Math.cos(j.maxConeAngleRad), sinM = Math.sin(j.maxConeAngleRad);
          nx = ax * cosM + (px / pLen) * sinM; ny = ay * cosM + (py / pLen) * sinM; nz = az * cosM + (pz / pLen) * sinM;
          j.lastClampedAngleRad = j.maxConeAngleRad;
        } else {
          j.lastClampedAngleRad = angle;
        }
        b.position[0] = a.position[0] + nx * j.restLength;
        b.position[1] = a.position[1] + ny * j.restLength;
        b.position[2] = a.position[2] + nz * j.restLength;
      }
    }

    // 3. 将关节纠偏后的位姿与速度写回粒子步进器 SoA 缓冲
    syncToParticleStepper();
    return { jointCount: joints.size, brokenJointCount, newlyBroken, syncedParticleCount: bodyParticleMap.size };
  }

  function applyOriginShift(dx, dy, dz) {
    const sx = sanitizeFinite(dx, 0), sy = sanitizeFinite(dy, 0), sz = sanitizeFinite(dz, 0);
    for (const b of bodies.values()) { b.position[0] += sx; b.position[1] += sy; b.position[2] += sz; }
    for (const j of joints.values()) { if (j.anchor) { j.anchor[0] += sx; j.anchor[1] += sy; j.anchor[2] += sz; } }
  }

  function dispose() {
    bodies.clear(); joints.clear(); brokenJointCount = 0; unbindParticleStepper();
  }

  return {
    registerBody, getBody, bindParticleStepper, unbindParticleStepper,
    addFixedJoint, addHingeJoint, addSpringJoint, addConeTwistJoint,
    getJoint: (id) => joints.get(String(id)) || null,
    listJoints: () => Array.from(joints.values()),
    step, applyOriginShift,
    getDiagnostics: () => ({ bodyCount: bodies.size, jointCount: joints.size, brokenJointCount, boundParticleCount: bodyParticleMap.size }),
    dispose,
  };
}
