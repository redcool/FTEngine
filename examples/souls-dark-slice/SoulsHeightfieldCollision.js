// SoulsHeightfieldCollision.js — 决策 #132 Wave 2 宁姆格福 81×81 高度场双线性精确插值、悬崖阻挡与第三人称相机防穿地（<=320L）。
// 100% 零 DOM、零 Three.js 硬耦合，同时服务实机运行、--no-commercial 程序化地形生成与 Node 单测。

export const LIMGRAVE_SLICE_ANCHORS = Object.freeze({
  overlookSpawn: Object.freeze([0.0, 9.0, 50.0]),
  overlookSpawnForward: Object.freeze([0.0, 0.0, -1.0]),
  overlookArchPos: Object.freeze([0.0, 8.927, 40.5]),
  bonfirePos: Object.freeze([4.6, 5.977, 29.0]),
  bossArenaCenter: Object.freeze([0.0, 0.0, -6.0]),
  bossArenaRadius: 21.0,
  bossSpawnPos: Object.freeze([0.0, 0.0, -15.0]),
  citadelSpirePos: Object.freeze([0.0, 8.5, -68.0]),
});

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * 生成与 Houdini 22 真源锚点一致的 81×81 程序化宁姆格福高台高度场（供 --no-commercial 零 404 回退与无头单测）。
 */
export function createProceduralLimgraveHeightfieldData() {
  const gridSize = 81;
  const minX = -80;
  const maxX = 80;
  const minZ = -80;
  const maxZ = 80;
  const cellSizeMeters = 2.0;
  const heights = new Array(gridSize * gridSize);

  for (let iz = 0; iz < gridSize; iz += 1) {
    const z = minZ + iz * cellSizeMeters;
    for (let ix = 0; ix < gridSize; ix += 1) {
      const x = minX + ix * cellSizeMeters;
      // 南侧高台 (z >= 40 -> ~9.0m)，向北缓坡降至赐福 (z=29 -> ~5.98m) 再降至广场 (z=16 -> 0m)
      const hSouth = 9.0 * smoothstep(14.0, 39.5, z);
      // 北侧王城断崖基台 (z <= -36 抬升至 8.5m+)
      const hNorth = 8.5 * (1.0 - smoothstep(-56.0, -32.0, z));
      // 东西两侧峡谷侧崖，框住视线通廊
      const valleyHalfWidth = 25.0 + 6.0 * Math.cos(z * 0.04);
      const sideFactor = smoothstep(valleyHalfWidth, valleyHalfWidth + 24.0, Math.abs(x));
      const sideRidge = sideFactor * (13.5 + 3.0 * Math.sin(x * 0.09 + z * 0.07));
      const microUndulation = 0.22 * Math.sin(x * 0.14) * Math.cos(z * 0.12);

      let h = Math.max(hSouth, hNorth) + sideRidge + microUndulation;

      // Boss 遗迹广场 R=21m 全平 y=0（外圈 21..27m 平滑过渡）
      const dxA = x - LIMGRAVE_SLICE_ANCHORS.bossArenaCenter[0];
      const dzA = z - LIMGRAVE_SLICE_ANCHORS.bossArenaCenter[2];
      const distArena = Math.hypot(dxA, dzA);
      const arenaMask = smoothstep(21.0, 27.5, distArena);
      h *= arenaMask;

      // 精确对齐高台残拱与出生点平台
      const distOverlook = Math.hypot(x * 0.65, z - 45.5);
      if (distOverlook < 12.0) {
        const flatBlend = 1 - smoothstep(6.5, 12.0, distOverlook);
        h = h * (1 - flatBlend) + 9.0 * flatBlend;
      }

      // 北崖巨塔基座平整在 8.5m
      const distSpire = Math.hypot(x, z + 68.0);
      if (distSpire < 18.0) {
        const spireBlend = 1 - smoothstep(11.0, 18.0, distSpire);
        h = h * (1 - spireBlend) + 8.5 * spireBlend;
      }

      heights[iz * gridSize + ix] = Math.max(0, Number(h.toFixed(4)));
    }
  }

  return {
    schemaVersion: '1.0.0-procedural',
    gridSize,
    cellSizeMeters,
    minX,
    maxX,
    minZ,
    maxZ,
    anchors: LIMGRAVE_SLICE_ANCHORS,
    heights,
  };
}

/**
 * 创建 81×81 高度场采样与碰撞防穿地解算器。
 */
export function createSoulsHeightfieldSampler(rawData = null) {
  const src = (rawData && Array.isArray(rawData.heights) && rawData.heights.length >= 4)
    ? rawData
    : createProceduralLimgraveHeightfieldData();

  const gridSize = Math.max(2, Number(src.gridSize) || 81);
  const minX = Number.isFinite(Number(src.minX)) ? Number(src.minX) : -80;
  const maxX = Number.isFinite(Number(src.maxX)) ? Number(src.maxX) : 80;
  const minZ = Number.isFinite(Number(src.minZ)) ? Number(src.minZ) : -80;
  const maxZ = Number.isFinite(Number(src.maxZ)) ? Number(src.maxZ) : 80;
  const cellSize = Number(src.cellSizeMeters) || ((maxX - minX) / (gridSize - 1));
  const invCell = 1 / cellSize;
  const heights = Float32Array.from(src.heights);
  const anchors = {
    ...LIMGRAVE_SLICE_ANCHORS,
    ...(src.anchors || {}),
  };

  function readCell(ix, iz) {
    const cx = clamp(ix, 0, gridSize - 1);
    const cz = clamp(iz, 0, gridSize - 1);
    return heights[cz * gridSize + cx] || 0;
  }

  /** 双线性精确插值采样地形高度 y(x, z)。 */
  function sampleHeight(x, z) {
    const fx = clamp((Number(x) - minX) * invCell, 0, gridSize - 1);
    const fz = clamp((Number(z) - minZ) * invCell, 0, gridSize - 1);
    const x0 = Math.min(gridSize - 2, Math.floor(fx));
    const z0 = Math.min(gridSize - 2, Math.floor(fz));
    const tx = fx - x0;
    const tz = fz - z0;

    const h00 = readCell(x0, z0);
    const h10 = readCell(x0 + 1, z0);
    const h01 = readCell(x0, z0 + 1);
    const h11 = readCell(x0 + 1, z0 + 1);

    const hx0 = h00 + (h10 - h00) * tx;
    const hx1 = h01 + (h11 - h01) * tx;
    return hx0 + (hx1 - hx0) * tz;
  }

  /** 中心差分采样地形单位法线 [nx, ny, nz]。 */
  function sampleNormal(x, z, out = [0, 1, 0]) {
    const eps = 0.75;
    const hL = sampleHeight(x - eps, z);
    const hR = sampleHeight(x + eps, z);
    const hD = sampleHeight(x, z - eps);
    const hU = sampleHeight(x, z + eps);
    const nx = hL - hR;
    const ny = 2 * eps;
    const nz = hD - hU;
    const invLen = 1 / Math.max(1e-6, Math.hypot(nx, ny, nz));
    out[0] = nx * invLen;
    out[1] = ny * invLen;
    out[2] = nz * invLen;
    return out;
  }

  function sampleSlopeDeg(x, z) {
    const n = sampleNormal(x, z);
    return (Math.acos(clamp(n[1], -1, 1)) * 180) / Math.PI;
  }

  function pushOutOfObstacles(px, pz, radius, obstacles) {
    let rx = px;
    let rz = pz;
    let hit = false;
    if (!Array.isArray(obstacles)) return { x: rx, z: rz, hit };
    for (let i = 0; i < obstacles.length; i += 1) {
      const ob = obstacles[i];
      if (!ob) continue;
      const minDist = radius + (Number(ob.radius) || 0.5);
      const dx = rx - ob.x;
      const dz = rz - ob.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < minDist * minDist) {
        const d = Math.sqrt(Math.max(1e-8, dSq));
        const nx = d > 1e-4 ? dx / d : 0;
        const nz = d > 1e-4 ? dz / d : 1;
        rx = ob.x + nx * minDist;
        rz = ob.z + nz * minDist;
        hit = true;
      }
    }
    return { x: rx, z: rz, hit };
  }

  /**
   * 角色水平移动与陡崖/边界/柱体碰撞解算（支持沿悬崖壁切向滑移，防止卡死或翻越陡壁）。
   */
  function resolveCharacterMovement({
    x,
    z,
    nextX,
    nextZ,
    radius = 0.48,
    maxSlopeDeg = 49.0,
    worldMargin = 5.5,
    obstacles = null,
  }) {
    const loX = minX + worldMargin;
    const hiX = maxX - worldMargin;
    const loZ = minZ + worldMargin;
    const hiZ = maxZ - worldMargin;
    const curH = sampleHeight(x, z);

    let tx = clamp(nextX, loX, hiX);
    let tz = clamp(nextZ, loZ, hiZ);
    let blockedByCliff = false;

    const tryStep = (candX, candZ) => {
      const candH = sampleHeight(candX, candZ);
      const slope = sampleSlopeDeg(candX, candZ);
      const dist = Math.hypot(candX - x, candZ - z);
      const climbRatio = dist > 1e-4 ? (candH - curH) / dist : 0;
      // 仅阻挡向陡坡上爬或极端悬崖壁，允许顺缓坡自然下行
      if ((candH > curH + 0.08 && slope > maxSlopeDeg) || climbRatio > 1.25 || slope > 62.0) {
        return false;
      }
      return true;
    };

    if (!tryStep(tx, tz)) {
      blockedByCliff = true;
      if (tryStep(tx, z)) {
        tz = z;
      } else if (tryStep(x, tz)) {
        tx = x;
      } else {
        tx = x;
        tz = z;
      }
    }

    const pushed = pushOutOfObstacles(tx, tz, radius, obstacles);
    tx = clamp(pushed.x, loX, hiX);
    tz = clamp(pushed.z, loZ, hiZ);
    const ty = sampleHeight(tx, tz);

    return {
      x: tx,
      y: ty,
      z: tz,
      blockedByCliff,
      collidedObstacle: pushed.hit,
    };
  }

  /**
   * 第三人称防眩晕相机地形/掩体防穿透解算（0 自动旋转偏航漂移，严格保证 cameraY >= terrainY + minClearance）。
   */
  function resolveCameraPosition({
    focusX,
    focusY,
    focusZ,
    desiredX,
    desiredY,
    desiredZ,
    minClearance = 0.58,
    obstacles = null,
  }) {
    let cx = clamp(desiredX, minX + 2.0, maxX - 2.0);
    let cy = desiredY;
    let cz = clamp(desiredZ, minZ + 2.0, maxZ - 2.0);

    // 1. 沿视线臂 8 段采样抬升高度，防止中段斜坡鼓包遮挡角色
    const steps = 8;
    for (let s = 1; s <= steps; s += 1) {
      const t = s / steps;
      const sx = focusX + (cx - focusX) * t;
      const sz = focusZ + (cz - focusZ) * t;
      const sy = focusY + (cy - focusY) * t;
      const minAllowedY = sampleHeight(sx, sz) + minClearance * (0.55 + 0.45 * t);
      if (sy < minAllowedY) {
        cy += (minAllowedY - sy) / t;
      }
    }

    // 2. 推离粗柱体/拱门墩柱，避免相机钻进石柱内部
    if (Array.isArray(obstacles)) {
      const pushed = pushOutOfObstacles(cx, cz, 0.42, obstacles);
      cx = pushed.x;
      cz = pushed.z;
    }

    const groundAtCam = sampleHeight(cx, cz);
    const finalMinY = groundAtCam + minClearance;
    if (cy < finalMinY) cy = finalMinY;

    return {
      x: cx,
      y: cy,
      z: cz,
      groundHeight: groundAtCam,
      groundClearance: cy - groundAtCam,
    };
  }

  return {
    gridSize,
    cellSizeMeters: cellSize,
    minX,
    maxX,
    minZ,
    maxZ,
    anchors,
    heights,
    isProcedural: src.schemaVersion === '1.0.0-procedural',
    sampleHeight,
    sampleNormal,
    sampleSlopeDeg,
    resolveCharacterMovement,
    resolveCameraPosition,
  };
}
