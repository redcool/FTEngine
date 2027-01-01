// FtRigidEdgeSatHelper.js — OBB 9 轴边-边叉积 SAT 分离轴判定、退化防抖与双线段最近点接触生成（<=165L，零 DOM/Three）。

const PARALLEL_CROSS_EPS_SQ = 1e-6;
// Dirk Gregorius 面优先滞回因子：平贴堆叠严格优先面接触，45° 棱角碰撞精确切入边-边接触
const EDGE_PREFERENCE_SCALE = 0.95;
const EDGE_PREFERENCE_MARGIN = 1e-4;

export function getBoxAxis(R, k) { return [R[k], R[3 + k], R[6 + k]]; }

export function projectBoxRadius(R, h, ax, ay, az) {
  return (
    Math.abs(R[0] * ax + R[3] * ay + R[6] * az) * h[0] +
    Math.abs(R[1] * ax + R[4] * ay + R[7] * az) * h[1] +
    Math.abs(R[2] * ax + R[5] * ay + R[8] * az) * h[2]
  );
}

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

function worldToLocal(pos, R, wx, wy, wz) {
  const dx = wx - pos[0], dy = wy - pos[1], dz = wz - pos[2];
  return [
    R[0] * dx + R[3] * dy + R[6] * dz,
    R[1] * dx + R[4] * dy + R[7] * dz,
    R[2] * dx + R[5] * dy + R[8] * dz,
  ];
}

/** 求解两条 3D 有限线段 P1(s)=pA+s*dA (|s|<=hA) 与 P2(t)=pB+t*dB (|t|<=hB) 的最近点对（Ericson §5.1.9）。 */
export function closestPointsOnTwoSegments(pA, dA, hA, pB, dB, hB) {
  const rx = pA[0] - pB[0], ry = pA[1] - pB[1], rz = pA[2] - pB[2];
  const b = dA[0] * dB[0] + dA[1] * dB[1] + dA[2] * dB[2];
  const c = dA[0] * rx + dA[1] * ry + dA[2] * rz;
  const f = dB[0] * rx + dB[1] * ry + dB[2] * rz;
  const denom = 1 - b * b;

  let s = denom > 1e-9 ? clamp((b * f - c) / denom, -hA, hA) : 0;
  let t = b * s + f;
  if (t < -hB) {
    t = -hB;
    s = clamp(b * t - c, -hA, hA);
  } else if (t > hB) {
    t = hB;
    s = clamp(b * t - c, -hA, hA);
  }

  return {
    pointA: [pA[0] + dA[0] * s, pA[1] + dA[1] * s, pA[2] + dA[2] * s],
    pointB: [pB[0] + dB[0] * t, pB[1] + dB[1] * t, pB[2] + dB[2] * t],
  };
}

function findSupportEdgeCenter(body, edgeAxisIdx, dirSign, n) {
  const p = [body.pos[0], body.pos[1], body.pos[2]];
  for (let k = 0; k < 3; k += 1) {
    if (k === edgeAxisIdx) continue;
    const ax = getBoxAxis(body.R, k);
    const dot = ax[0] * n[0] + ax[1] * n[1] + ax[2] * n[2];
    const s = (dot * dirSign >= 0 ? 1 : -1) * body.halfExtents[k];
    p[0] += ax[0] * s; p[1] += ax[1] * s; p[2] += ax[2] * s;
  }
  return p;
}

/**
 * 执行完整 9 轴边-边叉积 SAT 检测（Ai × Bj），返回：
 * - `{ separated: true }`：发现严格边-边分离轴；
 * - `{ separated: false, useEdgeContact: true, manifold }`：边-边轴严格优于 6 面轴时输出精确单点棱接触流形；
 * - `{ separated: false, useEdgeContact: false }`：维持 6 面-面 4 点裁剪流形。
 */
export function evaluateObbEdgeEdgeSat(bodyA, bodyB, dx, dy, dz, minFaceOverlap, margin = 0.002) {
  let bestEdgeOverlap = Infinity;
  let bestAxis = null;
  let bestEdgeA = -1;
  let bestEdgeB = -1;

  for (let i = 0; i < 3; i += 1) {
    const a = getBoxAxis(bodyA.R, i);
    for (let j = 0; j < 3; j += 1) {
      const b = getBoxAxis(bodyB.R, j);
      const cx = a[1] * b[2] - a[2] * b[1];
      const cy = a[2] * b[0] - a[0] * b[2];
      const cz = a[0] * b[1] - a[1] * b[0];
      const lenSq = cx * cx + cy * cy + cz * cz;
      // 跳过近平行退化叉积轴（< 0.06° 夹角），由 6 面轴覆盖防数值抖动
      if (lenSq < PARALLEL_CROSS_EPS_SQ) continue;

      const invLen = 1 / Math.sqrt(lenSq);
      const ux = cx * invLen, uy = cy * invLen, uz = cz * invLen;
      const dist = Math.abs(dx * ux + dy * uy + dz * uz);
      const rA = projectBoxRadius(bodyA.R, bodyA.halfExtents, ux, uy, uz);
      const rB = projectBoxRadius(bodyB.R, bodyB.halfExtents, ux, uy, uz);
      const overlap = rA + rB - dist;

      if (overlap < -margin) {
        return { separated: true, useEdgeContact: false, satAxisIndex: 6 + i * 3 + j };
      }
      if (overlap < bestEdgeOverlap) {
        bestEdgeOverlap = overlap;
        bestAxis = [ux, uy, uz];
        bestEdgeA = i;
        bestEdgeB = j;
      }
    }
  }

  // 面优先滞回判定：仅当边-边穿透严格显著小于 6 面轴穿透时采用边-边接触（保护平面堆叠 4 点稳定支撑）
  if (bestAxis === null || bestEdgeOverlap >= minFaceOverlap * EDGE_PREFERENCE_SCALE - EDGE_PREFERENCE_MARGIN) {
    return { separated: false, useEdgeContact: false };
  }

  let nx = bestAxis[0], ny = bestAxis[1], nz = bestAxis[2];
  if (dx * nx + dy * ny + dz * nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
  const normal = [nx, ny, nz];

  const dirA = getBoxAxis(bodyA.R, bestEdgeA);
  const dirB = getBoxAxis(bodyB.R, bestEdgeB);
  const edgeCenterA = findSupportEdgeCenter(bodyA, bestEdgeA, 1, normal);
  const edgeCenterB = findSupportEdgeCenter(bodyB, bestEdgeB, -1, normal);
  const { pointA, pointB } = closestPointsOnTwoSegments(
    edgeCenterA, dirA, bodyA.halfExtents[bestEdgeA],
    edgeCenterB, dirB, bodyB.halfExtents[bestEdgeB]
  );

  const depth = Math.max(0, bestEdgeOverlap);
  const mid = [(pointA[0] + pointB[0]) * 0.5, (pointA[1] + pointB[1]) * 0.5, (pointA[2] + pointB[2]) * 0.5];
  return {
    separated: false,
    useEdgeContact: true,
    manifold: {
      normal,
      contactType: 'edge_edge',
      satAxisIndex: 6 + bestEdgeA * 3 + bestEdgeB,
      contacts: [{
        slot: `ee:${bestEdgeA}:${bestEdgeB}`,
        point: mid,
        localA: worldToLocal(bodyA.pos, bodyA.R, pointA[0], pointA[1], pointA[2]),
        localB: worldToLocal(bodyB.pos, bodyB.R, pointB[0], pointB[1], pointB[2]),
        depth,
      }],
    },
  };
}
