// JointConstraints.js — 基础关节约束套件（Phase H3 · FTEngine v0.0.1.31，零 DOM、零 Three.js）。
// 完整支持 4 类标准关节：
//   1. FixedJoint（刚性焊接，支持 breakForce 断裂力阈值与断键回调）；
//   2. HingeJoint（单轴铰链，支持 minAngleRad/maxAngleRad 限位与角速度马达，用于废土铁门/车轮）；
//   3. SpringJoint（阻尼弹簧，用于车辆悬架/机械弹簧臂）；
//   4. ConeTwistJoint（锥形球窝限位，用于角色/布娃娃肩髋脖颈防反折）。

export const JOINT_TYPES = Object.freeze({
  FIXED: 'fixed',
  HINGE: 'hinge',
  SPRING: 'spring',
  CONE_TWIST: 'cone_twist',
});

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function normalize3(v, fallback = [0, 1, 0]) {
  const x = sanitizeFinite(v?.[0], fallback[0]);
  const y = sanitizeFinite(v?.[1], fallback[1]);
  const z = sanitizeFinite(v?.[2], fallback[2]);
  const l = Math.hypot(x, y, z);
  return l > 1e-8 ? [x / l, y / l, z / l] : [...fallback];
}

/**
 * 创建基础关节约束管理器（统一管理体位/速度/断键事件与 ±100m 原点漂移）。
 */
export function createJointConstraintSystem() {
  const bodies = new Map(); // id -> { id, position:[x,y,z], velocity:[x,y,z], invMass, angle, angularVelocity }
  const joints = new Map();
  let brokenJointCount = 0;

  function registerBody({
    id,
    position = [0, 0, 0],
    velocity = [0, 0, 0],
    mass = 1.0,
    isStatic = false,
    angle = 0,
    angularVelocity = 0,
  } = {}) {
    const key = String(id);
    const invMass = isStatic || mass <= 0 ? 0 : 1 / mass;
    const rec = {
      id: key,
      position: [sanitizeFinite(position[0], 0), sanitizeFinite(position[1], 0), sanitizeFinite(position[2], 0)],
      velocity: [sanitizeFinite(velocity[0], 0), sanitizeFinite(velocity[1], 0), sanitizeFinite(velocity[2], 0)],
      invMass,
      angle: sanitizeFinite(angle, 0),
      angularVelocity: sanitizeFinite(angularVelocity, 0),
    };
    bodies.set(key, rec);
    return rec;
  }

  function getBody(id) {
    return bodies.get(String(id)) || null;
  }

  function addFixedJoint({
    id = `fixed_${joints.size}`,
    bodyA,
    bodyB,
    restOffset = null,
    breakForce = Infinity,
    compliance = 0.0,
    onBreak = null,
  } = {}) {
    const a = getBody(bodyA);
    const b = getBody(bodyB);
    if (!a || !b) throw new Error(`addFixedJoint 缺少刚体: ${bodyA}, ${bodyB}`);
    const offset = restOffset
      ? [sanitizeFinite(restOffset[0], 0), sanitizeFinite(restOffset[1], 0), sanitizeFinite(restOffset[2], 0)]
      : [b.position[0] - a.position[0], b.position[1] - a.position[1], b.position[2] - a.position[2]];
    const j = {
      id: String(id),
      type: JOINT_TYPES.FIXED,
      bodyA: a.id,
      bodyB: b.id,
      restOffset: offset,
      breakForce: Number.isFinite(Number(breakForce)) ? Math.max(0.01, Number(breakForce)) : Infinity,
      compliance: Math.max(0, sanitizeFinite(compliance, 0)),
      onBreak,
      broken: false,
      lastReactionForce: 0,
    };
    joints.set(j.id, j);
    return j;
  }

  function addHingeJoint({
    id = `hinge_${joints.size}`,
    bodyA,
    bodyB,
    anchor = [0, 1, 0],
    axis = [0, 1, 0],
    armLength = 1.0,
    minAngleRad = -Math.PI * 0.5,
    maxAngleRad = Math.PI * 0.5,
    motorTargetVelocity = 0,
    motorStrength = 0,
    damping = 0.8,
  } = {}) {
    const a = getBody(bodyA);
    const b = getBody(bodyB);
    if (!a || !b) throw new Error(`addHingeJoint 缺少刚体: ${bodyA}, ${bodyB}`);
    const j = {
      id: String(id),
      type: JOINT_TYPES.HINGE,
      bodyA: a.id,
      bodyB: b.id,
      anchor: [sanitizeFinite(anchor[0], 0), sanitizeFinite(anchor[1], 0), sanitizeFinite(anchor[2], 0)],
      axis: normalize3(axis, [0, 1, 0]),
      armLength: Math.max(0.05, sanitizeFinite(armLength, 1.0)),
      minAngleRad: sanitizeFinite(minAngleRad, -Math.PI * 0.5),
      maxAngleRad: sanitizeFinite(maxAngleRad, Math.PI * 0.5),
      motorTargetVelocity: sanitizeFinite(motorTargetVelocity, 0),
      motorStrength: Math.max(0, sanitizeFinite(motorStrength, 0)),
      damping: Math.max(0, sanitizeFinite(damping, 0.8)),
      broken: false,
    };
    joints.set(j.id, j);
    return j;
  }

  function addSpringJoint({
    id = `spring_${joints.size}`,
    bodyA,
    bodyB,
    restLength = 1.0,
    stiffness = 60.0,
    damping = 6.0,
  } = {}) {
    const a = getBody(bodyA);
    const b = getBody(bodyB);
    if (!a || !b) throw new Error(`addSpringJoint 缺少刚体: ${bodyA}, ${bodyB}`);
    const j = {
      id: String(id),
      type: JOINT_TYPES.SPRING,
      bodyA: a.id,
      bodyB: b.id,
      restLength: Math.max(0.01, sanitizeFinite(restLength, 1.0)),
      stiffness: Math.max(0.1, sanitizeFinite(stiffness, 60.0)),
      damping: Math.max(0, sanitizeFinite(damping, 6.0)),
      broken: false,
    };
    joints.set(j.id, j);
    return j;
  }

  function addConeTwistJoint({
    id = `cone_${joints.size}`,
    bodyA,
    bodyB,
    restLength = 0.4,
    coneAxis = [0, -1, 0],
    maxConeAngleRad = Math.PI * 0.25,
  } = {}) {
    const a = getBody(bodyA);
    const b = getBody(bodyB);
    if (!a || !b) throw new Error(`addConeTwistJoint 缺少刚体: ${bodyA}, ${bodyB}`);
    const j = {
      id: String(id),
      type: JOINT_TYPES.CONE_TWIST,
      bodyA: a.id,
      bodyB: b.id,
      restLength: Math.max(0.05, sanitizeFinite(restLength, 0.4)),
      coneAxis: normalize3(coneAxis, [0, -1, 0]),
      maxConeAngleRad: clamp(sanitizeFinite(maxConeAngleRad, Math.PI * 0.25), 0.05, Math.PI * 0.95),
      broken: false,
      lastClampedAngleRad: 0,
    };
    joints.set(j.id, j);
    return j;
  }

  function getJoint(id) {
    return joints.get(String(id)) || null;
  }

  function listJoints() {
    return Array.from(joints.values());
  }

  function step(deltaSeconds = 1 / 60, { gravity = [0, -9.81, 0] } = {}) {
    const dt = clamp(sanitizeFinite(deltaSeconds, 1 / 60), 1 / 240, 0.05);
    const gx = sanitizeFinite(gravity[0], 0);
    const gy = sanitizeFinite(gravity[1], -9.81);
    const gz = sanitizeFinite(gravity[2], 0);

    // 1. 自由刚体半隐式积分
    for (const b of bodies.values()) {
      if (b.invMass <= 0) continue;
      b.velocity[0] += gx * dt;
      b.velocity[1] += gy * dt;
      b.velocity[2] += gz * dt;
      b.position[0] += b.velocity[0] * dt;
      b.position[1] += b.velocity[1] * dt;
      b.position[2] += b.velocity[2] * dt;
    }

    const newlyBroken = [];

    // 2. 逐关节求解
    for (const j of joints.values()) {
      if (j.broken) continue;
      const a = bodies.get(j.bodyA);
      const b = bodies.get(j.bodyB);
      if (!a || !b) continue;

      if (j.type === JOINT_TYPES.FIXED) {
        const errX = (b.position[0] - a.position[0]) - j.restOffset[0];
        const errY = (b.position[1] - a.position[1]) - j.restOffset[1];
        const errZ = (b.position[2] - a.position[2]) - j.restOffset[2];
        const errLen = Math.hypot(errX, errY, errZ);
        const wSum = a.invMass + b.invMass;
        if (wSum > 0) {
          const effMass = 1 / wSum;
          const reactionForce = (errLen * effMass) / (dt * dt);
          j.lastReactionForce = reactionForce;
          if (reactionForce > j.breakForce) {
            j.broken = true;
            brokenJointCount += 1;
            newlyBroken.push(j.id);
            if (typeof j.onBreak === 'function') j.onBreak({ jointId: j.id, reactionForce, breakForce: j.breakForce });
            continue;
          }
          const alpha = j.compliance / (dt * dt);
          const corr = 1 / (wSum + alpha);
          if (a.invMass > 0) {
            a.position[0] += errX * a.invMass * corr;
            a.position[1] += errY * a.invMass * corr;
            a.position[2] += errZ * a.invMass * corr;
            a.velocity[0] += (errX * a.invMass * corr) / dt;
            a.velocity[1] += (errY * a.invMass * corr) / dt;
            a.velocity[2] += (errZ * a.invMass * corr) / dt;
          }
          if (b.invMass > 0) {
            b.position[0] -= errX * b.invMass * corr;
            b.position[1] -= errY * b.invMass * corr;
            b.position[2] -= errZ * b.invMass * corr;
            b.velocity[0] -= (errX * b.invMass * corr) / dt;
            b.velocity[1] -= (errY * b.invMass * corr) / dt;
            b.velocity[2] -= (errZ * b.invMass * corr) / dt;
          }
        }
      } else if (j.type === JOINT_TYPES.HINGE) {
        if (j.motorStrength > 0) {
          b.angularVelocity += (j.motorTargetVelocity - b.angularVelocity) * clamp(j.motorStrength * dt, 0, 1);
        }
        b.angularVelocity *= Math.exp(-j.damping * dt);
        b.angle += b.angularVelocity * dt;
        if (b.angle < j.minAngleRad) {
          b.angle = j.minAngleRad;
          if (b.angularVelocity < 0) b.angularVelocity = 0;
        } else if (b.angle > j.maxAngleRad) {
          b.angle = j.maxAngleRad;
          if (b.angularVelocity > 0) b.angularVelocity = 0;
        }
        // 将刚体 B 锁定在绕铰链轴的圆弧臂端
        const ax = j.anchor[0], ay = j.anchor[1], az = j.anchor[2];
        b.position[0] = ax + Math.cos(b.angle) * j.armLength;
        b.position[1] = ay;
        b.position[2] = az + Math.sin(b.angle) * j.armLength;
        b.velocity[0] = -Math.sin(b.angle) * b.angularVelocity * j.armLength;
        b.velocity[1] = 0;
        b.velocity[2] = Math.cos(b.angle) * b.angularVelocity * j.armLength;
      } else if (j.type === JOINT_TYPES.SPRING) {
        const dx = b.position[0] - a.position[0];
        const dy = b.position[1] - a.position[1];
        const dz = b.position[2] - a.position[2];
        const dist = Math.hypot(dx, dy, dz) || 1e-6;
        const nx = dx / dist, ny = dy / dist, nz = dz / dist;
        const stretch = dist - j.restLength;
        const relVel =
          (b.velocity[0] - a.velocity[0]) * nx +
          (b.velocity[1] - a.velocity[1]) * ny +
          (b.velocity[2] - a.velocity[2]) * nz;
        const fMag = -j.stiffness * stretch - j.damping * relVel;
        if (a.invMass > 0) {
          a.velocity[0] -= nx * fMag * a.invMass * dt;
          a.velocity[1] -= ny * fMag * a.invMass * dt;
          a.velocity[2] -= nz * fMag * a.invMass * dt;
        }
        if (b.invMass > 0) {
          b.velocity[0] += nx * fMag * b.invMass * dt;
          b.velocity[1] += ny * fMag * b.invMass * dt;
          b.velocity[2] += nz * fMag * b.invMass * dt;
        }
      } else if (j.type === JOINT_TYPES.CONE_TWIST) {
        let dx = b.position[0] - a.position[0];
        let dy = b.position[1] - a.position[1];
        let dz = b.position[2] - a.position[2];
        const dist = Math.hypot(dx, dy, dz) || 1e-6;
        let nx = dx / dist, ny = dy / dist, nz = dz / dist;
        const ax = j.coneAxis[0], ay = j.coneAxis[1], az = j.coneAxis[2];
        const cosAngle = clamp(nx * ax + ny * ay + nz * az, -1, 1);
        const angle = Math.acos(cosAngle);
        if (angle > j.maxConeAngleRad) {
          // 投影回锥面边界
          const px = nx - ax * cosAngle;
          const py = ny - ay * cosAngle;
          const pz = nz - az * cosAngle;
          const pLen = Math.hypot(px, py, pz) || 1e-6;
          const cosM = Math.cos(j.maxConeAngleRad);
          const sinM = Math.sin(j.maxConeAngleRad);
          nx = ax * cosM + (px / pLen) * sinM;
          ny = ay * cosM + (py / pLen) * sinM;
          nz = az * cosM + (pz / pLen) * sinM;
          j.lastClampedAngleRad = j.maxConeAngleRad;
        } else {
          j.lastClampedAngleRad = angle;
        }
        b.position[0] = a.position[0] + nx * j.restLength;
        b.position[1] = a.position[1] + ny * j.restLength;
        b.position[2] = a.position[2] + nz * j.restLength;
      }
    }

    return {
      jointCount: joints.size,
      brokenJointCount,
      newlyBroken,
    };
  }

  function applyOriginShift(dx, dy, dz) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    for (const b of bodies.values()) {
      b.position[0] += sx; b.position[1] += sy; b.position[2] += sz;
    }
    for (const j of joints.values()) {
      if (j.anchor) {
        j.anchor[0] += sx; j.anchor[1] += sy; j.anchor[2] += sz;
      }
    }
  }

  function getDiagnostics() {
    return {
      bodyCount: bodies.size,
      jointCount: joints.size,
      brokenJointCount,
    };
  }

  function dispose() {
    bodies.clear();
    joints.clear();
    brokenJointCount = 0;
  }

  return {
    registerBody,
    getBody,
    addFixedJoint,
    addHingeJoint,
    addSpringJoint,
    addConeTwistJoint,
    getJoint,
    listJoints,
    step,
    applyOriginShift,
    getDiagnostics,
    dispose,
  };
}
