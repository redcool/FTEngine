// FtKinematicCharacterController.js — 商业级运动学角色控制器 KCC（斜坡攀爬/超坡滑落/自动上台阶/贴地吸附/移动平台速度继承/迭代贴墙滑行 · 零 DOM/Three · <=320L · 决策 #171）。

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const fin = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };

function norm3(x, y, z, out) {
  const l = Math.hypot(x, y, z);
  if (l > 1e-8) { out[0] = x / l; out[1] = y / l; out[2] = z / l; return l; }
  out[0] = 0; out[1] = 1; out[2] = 0; return 0;
}

/** 轻量内置胶囊扫掠碰撞构造器（支持 AABB / 斜坡面 / 移动平台，兼容无外部 PhysicsWorld 场景与单测）。 */
export function createKccSweepFromColliders(colliders = []) {
  const hitOut = { hit: false, fraction: 1, normal: [0, 1, 0], point: [0, 0, 0], platformId: null, platformVelocity: [0, 0, 0], platformAngularVelY: 0, platformPivot: [0, 0, 0] };
  const nTmp = [0, 1, 0];
  return (origin, delta, radius, height, skinWidth = 0.02) => {
    const dx = delta[0], dy = delta[1], dz = delta[2];
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 1e-8) return null;
    let bestT = 2, bestCol = null, bnx = 0, bny = 1, bnz = 0;
    for (let i = 0; i < colliders.length; i += 1) {
      const c = colliders[i];
      if (!c || c.enabled === false) continue;
      if (c.kind === 'plane' || c.kind === 'slope') {
        norm3(c.normal?.[0] ?? 0, c.normal?.[1] ?? 1, c.normal?.[2] ?? 0, nTmp);
        const nx = nTmp[0], ny = nTmp[1], nz = nTmp[2];
        const px = c.point?.[0] ?? 0, py = c.point?.[1] ?? 0, pz = c.point?.[2] ?? 0;
        const d0 = (origin[0] - px) * nx + (origin[1] - py) * ny + (origin[2] - pz) * nz - skinWidth;
        const denom = dx * nx + dy * ny + dz * nz;
        if (denom >= -1e-7) continue;
        const t = d0 <= 0 ? 0 : -d0 / denom;
        if (t < 0 || t > 1 || t >= bestT) continue;
        const hx = origin[0] + dx * t, hy = origin[1] + dy * t, hz = origin[2] + dz * t;
        if (c.bounds) {
          const b = c.bounds;
          if (hx < b.minX - radius || hx > b.maxX + radius || hz < b.minZ - radius || hz > b.maxZ + radius) continue;
        }
        bestT = t; bestCol = c; bnx = nx; bny = ny; bnz = nz;
      } else if (c.kind === 'aabb' || c.kind === 'step' || c.kind === 'box') {
        const minX = c.min[0] - radius - skinWidth, maxX = c.max[0] + radius + skinWidth;
        const minY = c.min[1] - height - skinWidth, maxY = c.max[1] + skinWidth;
        const minZ = c.min[2] - radius - skinWidth, maxZ = c.max[2] + radius + skinWidth;
        // Slab ray-AABB intersection from capsule foot origin
        let tmin = 0, tmax = 1, hitAxis = -1, hitSign = 1;
        const axes = [[origin[0], dx, minX, maxX], [origin[1], dy, minY, maxY], [origin[2], dz, minZ, maxZ]];
        let missed = false;
        for (let a = 0; a < 3; a += 1) {
          const [o, d, lo, hi] = axes[a];
          if (Math.abs(d) < 1e-8) { if (o < lo || o > hi) { missed = true; break; } }
          else {
            let t1 = (lo - o) / d, t2 = (hi - o) / d, s = -1;
            if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; s = 1; }
            if (t1 > tmin) { tmin = t1; hitAxis = a; hitSign = s; }
            if (t2 < tmax) tmax = t2;
            if (tmin > tmax) { missed = true; break; }
          }
        }
        if (missed || tmin < 0 || tmin > 1 || tmin >= bestT) continue;
        if (hitAxis < 0) {
          // Already touching/overlapping top or side: pick minimum penetration axis
          const pen = [origin[0] - minX, maxX - origin[0], origin[1] - minY, maxY - origin[1], origin[2] - minZ, maxZ - origin[2]];
          let mi = 3; for (let k = 0; k < 6; k += 1) if (pen[k] < pen[mi]) mi = k;
          hitAxis = mi >> 1; hitSign = (mi & 1) ? 1 : -1; tmin = 0;
        }
        const nx = hitAxis === 0 ? hitSign : 0, ny = hitAxis === 1 ? hitSign : 0, nz = hitAxis === 2 ? hitSign : 0;
        if (dx * nx + dy * ny + dz * nz >= -1e-7) continue;
        bestT = tmin; bestCol = c; bnx = nx; bny = ny; bnz = nz;
      }
    }
    if (!bestCol || bestT > 1) return null;
    hitOut.hit = true; hitOut.fraction = clamp(bestT, 0, 1);
    hitOut.normal[0] = bnx; hitOut.normal[1] = bny; hitOut.normal[2] = bnz;
    hitOut.point[0] = origin[0] + dx * hitOut.fraction; hitOut.point[1] = origin[1] + dy * hitOut.fraction; hitOut.point[2] = origin[2] + dz * hitOut.fraction;
    hitOut.platformId = bestCol.platformId ?? null;
    const pv = bestCol.platformVelocity || bestCol.velocity;
    hitOut.platformVelocity[0] = pv?.[0] || 0; hitOut.platformVelocity[1] = pv?.[1] || 0; hitOut.platformVelocity[2] = pv?.[2] || 0;
    hitOut.platformAngularVelY = Number(bestCol.platformAngularVelY) || 0;
    const pp = bestCol.platformPivot || bestCol.pivot;
    hitOut.platformPivot[0] = pp?.[0] || 0; hitOut.platformPivot[1] = pp?.[1] || 0; hitOut.platformPivot[2] = pp?.[2] || 0;
    return hitOut;
  };
}

/** 创建商业级 KCC 运动学角色控制器（0 GC 热路径、斜坡、自动上台阶、贴地吸附、移动平台带转与迭代贴墙滑行）。 */
export function createFtKinematicCharacterController({
  radius = 0.35,
  height = 1.8,
  skinWidth = 0.02,
  maxSlopeDeg = 48,
  stepHeight = 0.42,
  stepCheckDistance = 0.14,
  groundSnapDist = 0.28,
  maxSlideIterations = 4,
  gravity = 24.0,
  position = [0, 0, 0],
  collideFn = null,
} = {}) {
  const cfg = {
    radius: Math.max(0.05, Number(radius) || 0.35),
    height: Math.max(0.4, Number(height) || 1.8),
    skinWidth: Math.max(0.002, Number(skinWidth) || 0.02),
    maxSlopeDeg: clamp(Number(maxSlopeDeg) || 48, 5, 85),
    stepHeight: Math.max(0, Number(stepHeight) || 0.42),
    stepCheckDistance: Math.max(0.04, Number(stepCheckDistance) || 0.14),
    groundSnapDist: Math.max(0, Number(groundSnapDist) || 0.28),
    maxSlideIterations: clamp(Math.trunc(Number(maxSlideIterations) || 4), 1, 8),
    gravity: Math.max(0, Number(gravity) || 24.0),
  };
  let minWalkableNy = Math.cos(cfg.maxSlopeDeg * DEG2RAD);
  let activeCollide = typeof collideFn === 'function' ? collideFn : null;

  // 零 GC 热路径常驻缓冲
  const pos = new Float64Array([fin(position?.[0]), fin(position?.[1]), fin(position?.[2])]);
  const vel = new Float64Array(3);
  const groundNormal = new Float64Array([0, 1, 0]);
  const platformVel = new Float64Array(3);
  const platformPivot = new Float64Array(3);
  const rem = new Float64Array(3);
  const probeOrigin = new Float64Array(3);
  const probeDelta = new Float64Array(3);
  const prevNormal = new Float64Array(3);
  const crease = new Float64Array(3);
  const groundStateOut = { isGrounded: false, groundNormal: [0, 1, 0], slopeDeg: 0, isStepping: false, platformId: null, platformVelocity: [0, 0, 0] };

  let isGrounded = false, slopeDeg = 0, isStepping = false, platformId = null, platformAngVelY = 0;

  function recordGroundHit(hit, ny) {
    isGrounded = true;
    groundNormal[0] = hit.normal[0]; groundNormal[1] = ny; groundNormal[2] = hit.normal[2];
    slopeDeg = Number((Math.acos(clamp(ny, -1, 1)) * RAD2DEG).toFixed(2));
    platformId = hit.platformId ?? null;
    platformVel[0] = hit.platformVelocity?.[0] || 0;
    platformVel[1] = hit.platformVelocity?.[1] || 0;
    platformVel[2] = hit.platformVelocity?.[2] || 0;
    platformAngVelY = Number(hit.platformAngularVelY) || 0;
    platformPivot[0] = hit.platformPivot?.[0] || 0;
    platformPivot[1] = hit.platformPivot?.[1] || 0;
    platformPivot[2] = hit.platformPivot?.[2] || 0;
  }

  function tryStepUp(fn, remX, remZ) {
    if (cfg.stepHeight <= 1e-4) return false;
    const hLen = Math.hypot(remX, remZ);
    if (hLen < 1e-5) return false;
    // 1. 头顶净空检测（抬升 stepHeight）
    probeOrigin[0] = pos[0]; probeOrigin[1] = pos[1]; probeOrigin[2] = pos[2];
    probeDelta[0] = 0; probeDelta[1] = cfg.stepHeight; probeDelta[2] = 0;
    const upHit = fn(probeOrigin, probeDelta, cfg.radius, cfg.height, cfg.skinWidth);
    const liftY = upHit && upHit.hit ? Math.max(0, upHit.fraction * cfg.stepHeight - cfg.skinWidth) : cfg.stepHeight;
    if (liftY < 0.04) return false;
    // 2. 抬升后水平试探前移
    const fwdDist = Math.max(hLen, cfg.stepCheckDistance);
    const fx = (remX / hLen) * fwdDist, fz = (remZ / hLen) * fwdDist;
    probeOrigin[0] = pos[0]; probeOrigin[1] = pos[1] + liftY; probeOrigin[2] = pos[2];
    probeDelta[0] = fx; probeDelta[1] = 0; probeDelta[2] = fz;
    const fwdHit = fn(probeOrigin, probeDelta, cfg.radius, cfg.height, cfg.skinWidth);
    const fwdFrac = fwdHit && fwdHit.hit ? Math.max(0, fwdHit.fraction - 0.01) : 1.0;
    if (fwdFrac < 0.15) return false;
    const nextX = pos[0] + fx * fwdFrac, nextZ = pos[2] + fz * fwdFrac;
    // 3. 落回台阶顶面并校验可站立斜率与台阶高度上限
    probeOrigin[0] = nextX; probeOrigin[1] = pos[1] + liftY; probeOrigin[2] = nextZ;
    probeDelta[0] = 0; probeDelta[1] = -(liftY + cfg.skinWidth); probeDelta[2] = 0;
    const downHit = fn(probeOrigin, probeDelta, cfg.radius, cfg.height, cfg.skinWidth);
    if (!downHit || !downHit.hit || downHit.normal[1] < minWalkableNy) return false;
    const landY = probeOrigin[1] + probeDelta[1] * downHit.fraction;
    const climb = landY - pos[1];
    if (climb < -0.02 || climb > cfg.stepHeight + 1e-3) return false;
    pos[0] = nextX; pos[1] = landY; pos[2] = nextZ;
    recordGroundHit(downHit, downHit.normal[1]);
    isStepping = true;
    return true;
  }

  /** 执行单步 KCC 移动（迭代贴墙滑行 + 斜坡攀爬/滑落 + 自动上台阶 + 贴地吸附 + 移动平台继承）。 */
  function moveAndSlide(velocity3, dt, customCollideFn = null) {
    const fn = typeof customCollideFn === 'function' ? customCollideFn : activeCollide;
    const safeDt = clamp(fin(dt, 0), 0, 0.1);
    if (safeDt <= 1e-7) return getGroundState();
    const wasGrounded = isGrounded;
    isStepping = false;

    // 1. 移动平台位移与绕 Y 角速度带转继承
    if (wasGrounded && platformId != null) {
      let pdx = platformVel[0] * safeDt, pdy = platformVel[1] * safeDt, pdz = platformVel[2] * safeDt;
      if (Math.abs(platformAngVelY) > 1e-6) {
        const ang = platformAngVelY * safeDt, ca = Math.cos(ang), sa = Math.sin(ang);
        const rx = pos[0] - platformPivot[0], rz = pos[2] - platformPivot[2];
        pdx += (rx * ca - rz * sa) - rx;
        pdz += (rx * sa + rz * ca) - rz;
      }
      pos[0] += pdx; pos[1] += pdy; pos[2] += pdz;
    }

    vel[0] = fin(velocity3?.[0]);
    vel[1] = fin(velocity3?.[1]);
    vel[2] = fin(velocity3?.[2]);
    rem[0] = vel[0] * safeDt; rem[1] = vel[1] * safeDt; rem[2] = vel[2] * safeDt;

    if (!fn) {
      pos[0] += rem[0]; pos[1] += rem[1]; pos[2] += rem[2];
      isGrounded = false; platformId = null;
      return getGroundState();
    }

    isGrounded = false;
    let hasPrevWall = false;
    for (let iter = 0; iter < cfg.maxSlideIterations; iter += 1) {
      if (Math.hypot(rem[0], rem[1], rem[2]) < 1e-6) break;
      const hit = fn(pos, rem, cfg.radius, cfg.height, cfg.skinWidth);
      if (!hit || !hit.hit) {
        pos[0] += rem[0]; pos[1] += rem[1]; pos[2] += rem[2];
        rem[0] = 0; rem[1] = 0; rem[2] = 0;
        break;
      }
      const f = clamp(hit.fraction, 0, 1);
      pos[0] += rem[0] * f; pos[1] += rem[1] * f; pos[2] += rem[2] * f;
      const leftFrac = Math.max(0, 1 - f);
      rem[0] *= leftFrac; rem[1] *= leftFrac; rem[2] *= leftFrac;

      const nx = hit.normal[0], ny = hit.normal[1], nz = hit.normal[2];
      if (ny >= minWalkableNy) {
        recordGroundHit(hit, ny);
        if (vel[1] <= 0.05) {
          // 可站立斜坡防下滑稳定：将水平移动意图沿坡面切向投影，重力不倒拽角色滑坡
          const hLen = Math.hypot(rem[0], rem[2]);
          if (hLen < 1e-6) {
            rem[0] = 0; rem[1] = 0; rem[2] = 0;
          } else {
            const slopeDy = -(nx * rem[0] + nz * rem[2]) / Math.max(0.1, ny);
            const sLen = Math.hypot(rem[0], slopeDy, rem[2]) || 1;
            const sc = hLen / sLen;
            rem[0] *= sc; rem[1] = slopeDy * sc; rem[2] *= sc;
          }
          vel[1] = 0;
        } else {
          const vn = rem[0] * nx + rem[1] * ny + rem[2] * nz;
          if (vn < 0) { rem[0] -= nx * vn; rem[1] -= ny * vn; rem[2] -= nz * vn; }
        }
        hasPrevWall = false;
      } else {
        // 垂直墙或陡坡：若贴地且撞到近垂直台阶，先尝试自动上台阶
        const isVerticalBarrier = ny < 0.25 && ny > -0.25;
        if ((wasGrounded || isGrounded) && isVerticalBarrier && tryStepUp(fn, rem[0], rem[2])) {
          rem[0] = 0; rem[1] = 0; rem[2] = 0;
          break;
        }
        // 陡坡（> maxSlopeDeg 且 < 88°）：阻止上坡并沿最速下降切向平滑滑落
        if (ny > 0.035 && ny < minWalkableNy) {
          slopeDeg = Number((Math.acos(clamp(ny, -1, 1)) * RAD2DEG).toFixed(2));
          groundNormal[0] = nx; groundNormal[1] = ny; groundNormal[2] = nz;
          const nh = Math.hypot(nx, nz) || 1;
          const upDot = rem[0] * nx + rem[2] * nz;
          if (upDot < 0) {
            const hNormSq = nh * nh;
            rem[0] -= nx * (upDot / hNormSq); rem[2] -= nz * (upDot / hNormSq);
          }
          const slideDist = cfg.gravity * nh * safeDt * safeDt * 1.35;
          rem[0] += (nx / nh) * ny * slideDist;
          rem[1] -= nh * slideDist;
          rem[2] += (nz / nh) * ny * slideDist;
        }
        const vn = rem[0] * nx + rem[1] * ny + rem[2] * nz;
        if (vn < 0) { rem[0] -= nx * vn; rem[1] -= ny * vn; rem[2] -= nz * vn; }
        if (hasPrevWall) {
          // 双面夹角防抖：沿两法线叉积交线滑动
          const cx = prevNormal[1] * nz - prevNormal[2] * ny;
          const cy = prevNormal[2] * nx - prevNormal[0] * nz;
          const cz = prevNormal[0] * ny - prevNormal[1] * nx;
          if (norm3(cx, cy, cz, crease) > 1e-4) {
            const proj = rem[0] * crease[0] + rem[1] * crease[1] + rem[2] * crease[2];
            rem[0] = crease[0] * proj; rem[1] = crease[1] * proj; rem[2] = crease[2] * proj;
          } else { rem[0] = 0; rem[1] = 0; rem[2] = 0; }
        }
        prevNormal[0] = nx; prevNormal[1] = ny; prevNormal[2] = nz;
        hasPrevWall = true;
      }
    }

    // 2. 贴地吸附（下坡或离台不悬空抖跳）
    if (!isGrounded && wasGrounded && vel[1] <= 0.05 && cfg.groundSnapDist > 0) {
      probeOrigin[0] = pos[0]; probeOrigin[1] = pos[1]; probeOrigin[2] = pos[2];
      probeDelta[0] = 0; probeDelta[1] = -cfg.groundSnapDist; probeDelta[2] = 0;
      const snapHit = fn(probeOrigin, probeDelta, cfg.radius, cfg.height, cfg.skinWidth);
      if (snapHit && snapHit.hit && snapHit.normal[1] >= minWalkableNy) {
        pos[1] += probeDelta[1] * snapHit.fraction;
        recordGroundHit(snapHit, snapHit.normal[1]);
      } else {
        platformId = null; platformVel[0] = 0; platformVel[1] = 0; platformVel[2] = 0; platformAngVelY = 0;
      }
    }
    return getGroundState();
  }

  function getGroundState() {
    groundStateOut.isGrounded = isGrounded;
    groundStateOut.groundNormal[0] = groundNormal[0]; groundStateOut.groundNormal[1] = groundNormal[1]; groundStateOut.groundNormal[2] = groundNormal[2];
    groundStateOut.slopeDeg = slopeDeg;
    groundStateOut.isStepping = isStepping;
    groundStateOut.platformId = platformId;
    groundStateOut.platformVelocity[0] = platformVel[0]; groundStateOut.platformVelocity[1] = platformVel[1]; groundStateOut.platformVelocity[2] = platformVel[2];
    return groundStateOut;
  }

  return {
    moveAndSlide, getGroundState,
    getPosition: () => [pos[0], pos[1], pos[2]],
    getPositionInto: (out3) => { out3[0] = pos[0]; out3[1] = pos[1]; out3[2] = pos[2]; return out3; },
    setPosition(p3) { pos[0] = Number(p3?.[0]) || 0; pos[1] = Number(p3?.[1]) || 0; pos[2] = Number(p3?.[2]) || 0; },
    applyOriginShift(dx, dy, dz) { pos[0] += Number(dx) || 0; pos[1] += Number(dy) || 0; pos[2] += Number(dz) || 0; platformPivot[0] += Number(dx) || 0; platformPivot[1] += Number(dy) || 0; platformPivot[2] += Number(dz) || 0; },
    getVelocity: () => [vel[0], vel[1], vel[2]],
    setCollideFn: (fn) => { activeCollide = typeof fn === 'function' ? fn : null; },
    setMaxSlopeDeg: (deg) => { cfg.maxSlopeDeg = clamp(Number(deg) || 48, 5, 85); minWalkableNy = Math.cos(cfg.maxSlopeDeg * DEG2RAD); },
    getConfig: () => ({ ...cfg }),
  };
}
