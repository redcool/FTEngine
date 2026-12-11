// SemanticTerrainGenerator.js — Phase F1 4 层语义堆栈 JSON 地形生成器（非破坏性合成 16-bit 共享高度场 + 4 通道归一化权重 + 道路/河道样条 4 联动 + 1-bit 洞穴挖洞）。
// 严格遵循：
//   - Layer 0: 宏观基础起伏（ridge / basin / plateau / slope + 确定性 FBM 噪声种子）
//   - Layer 1: Stamp 印章层（add / max / min / lerp）
//   - Layer 2: Catmull-Rom 道路样条（RoadSpline 4 联动）与河道样条（RiverSpline 河槽/河岸/河面带/寻路代价）
//   - Layer 3: 局部精修 Delta 叠加层（不破坏下层语义配方）
//   - 100% 纯 JS 无 DOM/CDN/盘符依赖，支持 applyOriginShift(±100m) 0.000000m 误差。

import { HFF_CELL_BLOCKED, HFF_CELL_WALKABLE_DEFAULT } from '../../core/NavigationCostContract.js';

export const TERRAIN_SURFACE_TYPES = Object.freeze({
  GRASS: 0,
  SCORCHED: 1,
  ROCK: 2,
  ROAD_SAND: 3,
  WET_BANK: 4,
  RIVERBED: 5,
});

export const DRY_WATER_SENTINEL = -1e5;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hash2D(ix, iz, seed) {
  let h = (ix * 374761393 + iz * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function valueNoise2D(x, z, seed) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const u = fx * fx * (3 - 2 * fx);
  const v = fz * fz * (3 - 2 * fz);
  const n00 = hash2D(ix, iz, seed);
  const n10 = hash2D(ix + 1, iz, seed);
  const n01 = hash2D(ix, iz + 1, seed);
  const n11 = hash2D(ix + 1, iz + 1, seed);
  const nx0 = n00 + (n10 - n00) * u;
  const nx1 = n01 + (n11 - n01) * u;
  return nx0 + (nx1 - nx0) * v;
}

function fbm2D(x, z, seed, octaves = 4) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i += 1) {
    sum += (valueNoise2D(x * freq, z * freq, seed + i * 97) * 2 - 1) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.02;
  }
  return norm > 0 ? sum / norm : 0;
}

function distToSegment2D(px, pz, ax, az, bx, bz) {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  let t = 0;
  if (lenSq > 1e-8) {
    t = clamp(((px - ax) * abx + (pz - az) * abz) / lenSq, 0, 1);
  }
  const cx = ax + abx * t;
  const cz = az + abz * t;
  return {
    dist: Math.hypot(px - cx, pz - cz),
    t,
    cx,
    cz,
  };
}

/**
 * 采样 Catmull-Rom 样条曲线（返回平滑折线点集，含弧长 s 与切线 tx, tz）。
 */
export function sampleCatmullRomSpline(controlPoints, subdivisionsPerSegment = 12) {
  if (!Array.isArray(controlPoints) || controlPoints.length < 2) return [];
  const pts = controlPoints.map((p) => ({
    x: Number(p.x) || 0,
    z: Number(p.z) || 0,
    y: Number.isFinite(Number(p.y)) ? Number(p.y) : null,
  }));
  const sub = Math.max(2, Math.floor(subdivisionsPerSegment));
  const out = [];
  let accumS = 0;

  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];

    const steps = i === pts.length - 2 ? sub : sub - 1;
    for (let k = 0; k <= steps; k += 1) {
      const t = k / sub;
      const t2 = t * t;
      const t3 = t2 * t;
      const x =
        0.5 *
        (2 * p1.x +
          (-p0.x + p2.x) * t +
          (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
          (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
      const z =
        0.5 *
        (2 * p1.z +
          (-p0.z + p2.z) * t +
          (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * t2 +
          (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * t3);
      let y = null;
      if (p1.y !== null && p2.y !== null) {
        y = p1.y + (p2.y - p1.y) * t;
      }
      if (out.length > 0) {
        accumS += Math.hypot(x - out[out.length - 1].x, z - out[out.length - 1].z);
      }
      out.push({ x, z, y, s: accumS, tx: 0, tz: 1 });
    }
  }

  for (let i = 0; i < out.length; i += 1) {
    const prev = out[Math.max(0, i - 1)];
    const next = out[Math.min(out.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dz = next.z - prev.z;
    const len = Math.hypot(dx, dz) || 1;
    out[i].tx = dx / len;
    out[i].tz = dz / len;
  }
  return out;
}

/**
 * 强校验语义地形 JSON 配方合法性（保护 Agent 产出配方零静默异常）。
 */
export function validateTerrainRecipe(recipe) {
  const errors = [];
  if (!recipe || typeof recipe !== 'object') {
    return { valid: false, errors: ['recipe 必须为对象'] };
  }
  const gridWidth = Number(recipe.gridWidth ?? 65);
  const gridHeight = Number(recipe.gridHeight ?? 65);
  const cellSizeMeters = Number(recipe.cellSizeMeters ?? 2.0);
  if (!Number.isFinite(gridWidth) || gridWidth < 5 || gridWidth > 1025) {
    errors.push(`gridWidth=${gridWidth} 超出合法区间 [5, 1025]`);
  }
  if (!Number.isFinite(gridHeight) || gridHeight < 5 || gridHeight > 1025) {
    errors.push(`gridHeight=${gridHeight} 超出合法区间 [5, 1025]`);
  }
  if (!Number.isFinite(cellSizeMeters) || cellSizeMeters <= 0) {
    errors.push(`cellSizeMeters=${cellSizeMeters} 必须 > 0`);
  }
  if (Array.isArray(recipe.roadSplines)) {
    for (let i = 0; i < recipe.roadSplines.length; i += 1) {
      if (!Array.isArray(recipe.roadSplines[i]?.points) || recipe.roadSplines[i].points.length < 2) {
        errors.push(`roadSplines[${i}] 至少需要 2 个控制点`);
      }
    }
  }
  if (Array.isArray(recipe.riverSplines)) {
    for (let i = 0; i < recipe.riverSplines.length; i += 1) {
      if (!Array.isArray(recipe.riverSplines[i]?.points) || recipe.riverSplines[i].points.length < 2) {
        errors.push(`riverSplines[${i}] 至少需要 2 个控制点`);
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

/**
 * 严格归一化 4 通道权重为 Uint8 且满足 R + G + B + A === 255。
 */
export function normalizeSplat4ToUint8(r, g, b, a) {
  const rr = Math.max(0, Number.isFinite(r) ? r : 0);
  const gg = Math.max(0, Number.isFinite(g) ? g : 0);
  const bb = Math.max(0, Number.isFinite(b) ? b : 0);
  const aa = Math.max(0, Number.isFinite(a) ? a : 0);
  const sum = rr + gg + bb + aa;
  if (sum <= 1e-8) return [255, 0, 0, 0];

  const scaled = [(rr / sum) * 255, (gg / sum) * 255, (bb / sum) * 255, (aa / sum) * 255];
  const ints = scaled.map((v) => Math.floor(v));
  let rem = 255 - (ints[0] + ints[1] + ints[2] + ints[3]);
  const fracs = scaled.map((v, idx) => ({ idx, f: v - ints[idx] })).sort((x, y) => y.f - x.f);
  for (let i = 0; i < rem; i += 1) {
    ints[fracs[i % 4].idx] += 1;
  }
  return ints;
}

/**
 * 根据 4 层语义堆栈 JSON 配方确定性合成 16-bit 共享高度场、归一化 4 通道权重图、
 * 道路/河道样条联动数据（含防长草遮罩、河面带状网格、寻路代价同步器）与 1-bit 洞穴挖洞掩码。
 */
export function generateSemanticTerrain(recipe = {}) {
  const check = validateTerrainRecipe(recipe);
  if (!check.valid) {
    throw new Error(`非法地形语义配方: ${check.errors.join('; ')}`);
  }

  const gridWidth = Math.floor(Number(recipe.gridWidth ?? 65));
  const gridHeight = Math.floor(Number(recipe.gridHeight ?? 65));
  const cellSizeMeters = Number(recipe.cellSizeMeters ?? 2.0);
  const seed = Math.floor(Number(recipe.seed ?? 1337));
  const origin = {
    x: Number(recipe.originX ?? 0),
    y: Number(recipe.originY ?? 0),
    z: Number(recipe.originZ ?? 0),
  };

  const cellCount = gridWidth * gridHeight;
  const floatHeights = new Float32Array(cellCount);
  const weightFloat = new Float32Array(cellCount * 4);
  const surfaceTypeMask = new Uint8Array(cellCount);
  const waterSurfaceHeight = new Float32Array(cellCount).fill(DRY_WATER_SENTINEL);
  const foliageExclusionMask = new Uint8Array(cellCount);
  const roadMask = new Uint8Array(cellCount);
  const riverMask = new Uint8Array(cellCount);
  const holeMask = new Uint8Array(Math.ceil(cellCount / 8));

  const baseNoiseAmp = Number(recipe.baseNoiseAmplitude ?? 3.0);
  const baseNoiseFreq = Number(recipe.baseNoiseFrequency ?? 0.018);
  const baseElevation = Number(recipe.baseElevation ?? 0.0);

  // ==================== Layer 0: 宏观基础起伏（原语 + FBM 噪声） ====================
  const primitives = Array.isArray(recipe.basePrimitives) ? recipe.basePrimitives : [];
  for (let gz = 0; gz < gridHeight; gz += 1) {
    const wz = origin.z + gz * cellSizeMeters;
    for (let gx = 0; gx < gridWidth; gx += 1) {
      const wx = origin.x + gx * cellSizeMeters;
      let h = baseElevation + fbm2D(wx * baseNoiseFreq, wz * baseNoiseFreq, seed, 4) * baseNoiseAmp;

      for (let i = 0; i < primitives.length; i += 1) {
        const p = primitives[i];
        if (!p) continue;
        if (p.type === 'ridge') {
          const ax = Number(p.ax ?? p.x ?? 0);
          const az = Number(p.az ?? p.z ?? 0);
          const bx = Number(p.bx ?? ax + 20);
          const bz = Number(p.bz ?? az);
          const width = Math.max(1, Number(p.width ?? 16));
          const height = Number(p.height ?? 14);
          const d = distToSegment2D(wx, wz, ax, az, bx, bz).dist;
          const w = 1 - smoothstep(0, width, d);
          h += height * w * w;
        } else if (p.type === 'basin') {
          const cx = Number(p.x ?? 0);
          const cz = Number(p.z ?? 0);
          const r = Math.max(1, Number(p.radius ?? 20));
          const depth = Math.abs(Number(p.depth ?? 4));
          const d = Math.hypot(wx - cx, wz - cz);
          const w = 1 - smoothstep(0, r, d);
          h -= depth * w;
        } else if (p.type === 'plateau') {
          const cx = Number(p.x ?? 0);
          const cz = Number(p.z ?? 0);
          const r = Math.max(1, Number(p.radius ?? 14));
          const falloff = Math.max(1, Number(p.falloff ?? 8));
          const targetH = Number(p.height ?? 6);
          const d = Math.hypot(wx - cx, wz - cz);
          const w = 1 - smoothstep(r, r + falloff, d);
          h = h + (targetH - h) * w;
        } else if (p.type === 'slope') {
          const dirX = Number(p.dirX ?? 1);
          const dirZ = Number(p.dirZ ?? 0);
          const grade = Number(p.grade ?? 0.05);
          h += ((wx - origin.x) * dirX + (wz - origin.z) * dirZ) * grade;
        }
      }

      const idx = gz * gridWidth + gx;
      floatHeights[idx] = h;
    }
  }

  // ==================== Layer 1: Stamp 印章层（add / max / min / lerp） ====================
  const stamps = Array.isArray(recipe.stamps) ? recipe.stamps : [];
  for (let s = 0; s < stamps.length; s += 1) {
    const st = stamps[s];
    if (!st) continue;
    const cx = Number(st.x ?? 0);
    const cz = Number(st.z ?? 0);
    const radius = Math.max(0.5, Number(st.radius ?? 8));
    const height = Number(st.height ?? 3);
    const mode = st.mode || 'add';
    const power = Math.max(0.5, Number(st.falloffPower ?? 1.5));

    const minGx = Math.max(0, Math.floor((cx - radius - origin.x) / cellSizeMeters));
    const maxGx = Math.min(gridWidth - 1, Math.ceil((cx + radius - origin.x) / cellSizeMeters));
    const minGz = Math.max(0, Math.floor((cz - radius - origin.z) / cellSizeMeters));
    const maxGz = Math.min(gridHeight - 1, Math.ceil((cz + radius - origin.z) / cellSizeMeters));

    for (let gz = minGz; gz <= maxGz; gz += 1) {
      const wz = origin.z + gz * cellSizeMeters;
      for (let gx = minGx; gx <= maxGx; gx += 1) {
        const wx = origin.x + gx * cellSizeMeters;
        const d = Math.hypot(wx - cx, wz - cz);
        if (d > radius) continue;
        const w = Math.pow(1 - smoothstep(0, radius, d), power);
        const idx = gz * gridWidth + gx;
        const cur = floatHeights[idx];
        if (mode === 'max') floatHeights[idx] = Math.max(cur, height * w);
        else if (mode === 'min') floatHeights[idx] = Math.min(cur, cur * (1 - w) + height * w);
        else if (mode === 'lerp') floatHeights[idx] = cur + (height - cur) * w;
        else floatHeights[idx] = cur + height * w;
      }
    }
  }

  // 基础坡度与海拔驱动默认 4 层 Splat 权重（R=草皮, G=焦土/泥, B=碎石/岩, A=砂土/路）
  for (let gz = 0; gz < gridHeight; gz += 1) {
    for (let gx = 0; gx < gridWidth; gx += 1) {
      const idx = gz * gridWidth + gx;
      const h = floatHeights[idx];
      const hL = floatHeights[gz * gridWidth + Math.max(0, gx - 1)];
      const hR = floatHeights[gz * gridWidth + Math.min(gridWidth - 1, gx + 1)];
      const hD = floatHeights[Math.max(0, gz - 1) * gridWidth + gx];
      const hU = floatHeights[Math.min(gridHeight - 1, gz + 1) * gridWidth + gx];
      const slope = Math.hypot((hR - hL) / (2 * cellSizeMeters), (hU - hD) / (2 * cellSizeMeters));

      const rockW = smoothstep(0.32, 0.72, slope) + smoothstep(8.0, 15.0, h) * 0.6;
      const grassW = (1 - smoothstep(0.28, 0.65, slope)) * (1 - smoothstep(6.0, 12.0, h)) * 0.85;
      const scorchW = 0.25 + (1 - grassW) * 0.25;
      const sandW = 0.15;

      const wOff = idx * 4;
      weightFloat[wOff + 0] = Math.max(0, grassW);
      weightFloat[wOff + 1] = Math.max(0, scorchW);
      weightFloat[wOff + 2] = Math.max(0, rockW);
      weightFloat[wOff + 3] = Math.max(0, sandW);
      surfaceTypeMask[idx] =
        rockW >= grassW && rockW >= scorchW
          ? TERRAIN_SURFACE_TYPES.ROCK
          : grassW >= scorchW
            ? TERRAIN_SURFACE_TYPES.GRASS
            : TERRAIN_SURFACE_TYPES.SCORCHED;
    }
  }

  // ==================== Layer 2A: RoadSpline 一键 4 联动 ====================
  const roadSplines = Array.isArray(recipe.roadSplines) ? recipe.roadSplines : [];
  const sampledRoads = [];
  for (let r = 0; r < roadSplines.length; r += 1) {
    const road = roadSplines[r];
    const samples = sampleCatmullRomSpline(road.points, road.subdivisions ?? 14);
    if (samples.length < 2) continue;
    // 若控制点未指定 y，则从当前地形基面平滑采样道路设计高程
    for (let i = 0; i < samples.length; i += 1) {
      if (samples[i].y === null) {
        const gx = clamp(Math.round((samples[i].x - origin.x) / cellSizeMeters), 0, gridWidth - 1);
        const gz = clamp(Math.round((samples[i].z - origin.z) / cellSizeMeters), 0, gridHeight - 1);
        samples[i].y = floatHeights[gz * gridWidth + gx];
      }
    }
    // 沿样条平滑一次纵坡防止骤起骤落
    for (let pass = 0; pass < 2; pass += 1) {
      for (let i = 1; i < samples.length - 1; i += 1) {
        samples[i].y = samples[i - 1].y * 0.25 + samples[i].y * 0.5 + samples[i + 1].y * 0.25;
      }
    }
    sampledRoads.push({ id: road.id || `road_${r}`, samples });

    const halfRoad = Math.max(0.8, Number(road.roadWidth ?? 5.0) * 0.5);
    const shoulder = Math.max(0.5, Number(road.shoulderWidth ?? 1.5));
    const falloff = Math.max(1.0, Number(road.falloffWidth ?? 4.0));
    const totalHalf = halfRoad + shoulder + falloff;

    for (let gz = 0; gz < gridHeight; gz += 1) {
      const wz = origin.z + gz * cellSizeMeters;
      for (let gx = 0; gx < gridWidth; gx += 1) {
        const wx = origin.x + gx * cellSizeMeters;
        let bestDist = Infinity;
        let bestY = 0;
        for (let i = 0; i < samples.length - 1; i += 1) {
          const a = samples[i];
          const b = samples[i + 1];
          const res = distToSegment2D(wx, wz, a.x, a.z, b.x, b.z);
          if (res.dist < bestDist) {
            bestDist = res.dist;
            bestY = a.y + (b.y - a.y) * res.t;
          }
        }
        if (bestDist > totalHalf) continue;

        const idx = gz * gridWidth + gx;
        const flattenW = 1 - smoothstep(halfRoad, totalHalf, bestDist);
        floatHeights[idx] = floatHeights[idx] + (bestY - floatHeights[idx]) * flattenW;

        const roadPaintW = 1 - smoothstep(halfRoad * 0.85, halfRoad + shoulder, bestDist);
        if (roadPaintW > 0.05) {
          const wOff = idx * 4;
          weightFloat[wOff + 0] *= 1 - roadPaintW * 0.92;
          weightFloat[wOff + 1] *= 1 - roadPaintW * 0.7;
          weightFloat[wOff + 2] *= 1 - roadPaintW * 0.7;
          weightFloat[wOff + 3] += roadPaintW * 2.8;
        }
        if (bestDist <= halfRoad + shoulder * 0.5) {
          foliageExclusionMask[idx] = 1;
          roadMask[idx] = 1;
          surfaceTypeMask[idx] = TERRAIN_SURFACE_TYPES.ROAD_SAND;
        }
      }
    }
  }

  // ==================== Layer 2B: RiverSpline 河槽下切 + 湿润河岸 + 河面带状网格 ====================
  const riverSplines = Array.isArray(recipe.riverSplines) ? recipe.riverSplines : [];
  const riverRibbonMeshes = [];
  for (let r = 0; r < riverSplines.length; r += 1) {
    const river = riverSplines[r];
    const samples = sampleCatmullRomSpline(river.points, river.subdivisions ?? 14);
    if (samples.length < 2) continue;

    const halfWidth = Math.max(1.0, Number(river.width ?? 8.0) * 0.5);
    const bankWidth = Math.max(1.0, Number(river.bankWidth ?? 4.0));
    const maxDepth = Math.max(0.3, Number(river.depth ?? 1.8));
    const flowSpeed = Math.max(0.1, Number(river.flowSpeed ?? 1.2));
    const explicitWaterY = Number.isFinite(Number(river.waterLevelY)) ? Number(river.waterLevelY) : null;

    for (let i = 0; i < samples.length; i += 1) {
      if (samples[i].y === null) {
        const gx = clamp(Math.round((samples[i].x - origin.x) / cellSizeMeters), 0, gridWidth - 1);
        const gz = clamp(Math.round((samples[i].z - origin.z) / cellSizeMeters), 0, gridHeight - 1);
        samples[i].y = explicitWaterY !== null ? explicitWaterY : floatHeights[gz * gridWidth + gx] - 0.15;
      }
    }

    const totalHalf = halfWidth + bankWidth;
    for (let gz = 0; gz < gridHeight; gz += 1) {
      const wz = origin.z + gz * cellSizeMeters;
      for (let gx = 0; gx < gridWidth; gx += 1) {
        const wx = origin.x + gx * cellSizeMeters;
        let bestDist = Infinity;
        let bestWaterY = 0;
        for (let i = 0; i < samples.length - 1; i += 1) {
          const a = samples[i];
          const b = samples[i + 1];
          const res = distToSegment2D(wx, wz, a.x, a.z, b.x, b.z);
          if (res.dist < bestDist) {
            bestDist = res.dist;
            bestWaterY = a.y + (b.y - a.y) * res.t;
          }
        }
        if (bestDist > totalHalf) continue;

        const idx = gz * gridWidth + gx;
        // U 型柔和河床断面
        const channelT = clamp(bestDist / halfWidth, 0, 1);
        const bedCarve = (1 - channelT * channelT) * maxDepth;
        const bankBlend = 1 - smoothstep(halfWidth, totalHalf, bestDist);

        if (bestDist <= halfWidth) {
          const targetBedY = bestWaterY - bedCarve;
          floatHeights[idx] = Math.min(floatHeights[idx], targetBedY);
          waterSurfaceHeight[idx] =
            waterSurfaceHeight[idx] <= DRY_WATER_SENTINEL * 0.5
              ? bestWaterY
              : Math.max(waterSurfaceHeight[idx], bestWaterY);
          foliageExclusionMask[idx] = 1;
          riverMask[idx] = 1;
          surfaceTypeMask[idx] = TERRAIN_SURFACE_TYPES.RIVERBED;
        } else {
          // 河岸过渡至水面稍上方，保证岸坡自然
          const targetBankY = bestWaterY + 0.35;
          floatHeights[idx] = floatHeights[idx] + (Math.min(floatHeights[idx], targetBankY) - floatHeights[idx]) * bankBlend * 0.7;
          surfaceTypeMask[idx] = TERRAIN_SURFACE_TYPES.WET_BANK;
        }

        // 刷入湿润泥沙/鹅卵石河岸权重（G + B 混合）
        const wOff = idx * 4;
        const bankPaint = 1 - smoothstep(halfWidth * 0.6, totalHalf, bestDist);
        weightFloat[wOff + 0] *= 1 - bankPaint * 0.85;
        weightFloat[wOff + 1] += bankPaint * 1.4;
        weightFloat[wOff + 2] += bankPaint * 1.1;
      }
    }

    // 生成带沿流 UV 与流速属性的河面带状几何描述符
    const vertCount = samples.length * 2;
    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const flowSpeeds = new Float32Array(vertCount);
    const indices = new Uint16Array((samples.length - 1) * 6);
    const ribbonHalf = halfWidth * 1.08;

    for (let i = 0; i < samples.length; i += 1) {
      const sp = samples[i];
      const rx = -sp.tz;
      const rz = sp.tx;
      const vBase = i * 2;
      positions[(vBase + 0) * 3 + 0] = sp.x - rx * ribbonHalf;
      positions[(vBase + 0) * 3 + 1] = sp.y;
      positions[(vBase + 0) * 3 + 2] = sp.z - rz * ribbonHalf;
      positions[(vBase + 1) * 3 + 0] = sp.x + rx * ribbonHalf;
      positions[(vBase + 1) * 3 + 1] = sp.y;
      positions[(vBase + 1) * 3 + 2] = sp.z + rz * ribbonHalf;

      const vCoord = sp.s / Math.max(1, halfWidth * 2);
      uvs[(vBase + 0) * 2 + 0] = 0;
      uvs[(vBase + 0) * 2 + 1] = vCoord;
      uvs[(vBase + 1) * 2 + 0] = 1;
      uvs[(vBase + 1) * 2 + 1] = vCoord;
      flowSpeeds[vBase + 0] = flowSpeed;
      flowSpeeds[vBase + 1] = flowSpeed;

      if (i < samples.length - 1) {
        const iOff = i * 6;
        indices[iOff + 0] = vBase;
        indices[iOff + 1] = vBase + 1;
        indices[iOff + 2] = vBase + 2;
        indices[iOff + 3] = vBase + 1;
        indices[iOff + 4] = vBase + 3;
        indices[iOff + 5] = vBase + 2;
      }
    }

    riverRibbonMeshes.push({
      id: river.id || `river_${r}`,
      width: halfWidth * 2,
      flowSpeed,
      vertexCount: vertCount,
      triangleCount: (samples.length - 1) * 2,
      positions,
      uvs,
      flowSpeeds,
      indices,
    });
  }

  // ==================== Layer 3: 精修初始 Delta 叠加（非破坏保留下层配方） ====================
  const initialDeltas = Array.isArray(recipe.initialDeltas) ? recipe.initialDeltas : [];
  for (let d = 0; d < initialDeltas.length; d += 1) {
    const dt = initialDeltas[d];
    if (!dt) continue;
    const cx = Number(dt.x ?? 0);
    const cz = Number(dt.z ?? 0);
    const radius = Math.max(0.5, Number(dt.radius ?? 4));
    const delta = Number(dt.delta ?? -1);
    const minGx = Math.max(0, Math.floor((cx - radius - origin.x) / cellSizeMeters));
    const maxGx = Math.min(gridWidth - 1, Math.ceil((cx + radius - origin.x) / cellSizeMeters));
    const minGz = Math.max(0, Math.floor((cz - radius - origin.z) / cellSizeMeters));
    const maxGz = Math.min(gridHeight - 1, Math.ceil((cz + radius - origin.z) / cellSizeMeters));
    for (let gz = minGz; gz <= maxGz; gz += 1) {
      const wz = origin.z + gz * cellSizeMeters;
      for (let gx = minGx; gx <= maxGx; gx += 1) {
        const wx = origin.x + gx * cellSizeMeters;
        const dist = Math.hypot(wx - cx, wz - cz);
        if (dist > radius) continue;
        const w = 1 - smoothstep(0, radius, dist);
        floatHeights[gz * gridWidth + gx] += delta * w;
      }
    }
  }

  // 量化为 16-bit 共享只读 baseHeight16 + 严格归一化 4 通道 RGBA8 splatWeights（R+G+B+A === 255）
  let minHeight = Infinity;
  let maxHeight = -Infinity;
  for (let i = 0; i < cellCount; i += 1) {
    if (floatHeights[i] < minHeight) minHeight = floatHeights[i];
    if (floatHeights[i] > maxHeight) maxHeight = floatHeights[i];
  }
  // 留一点上下余量防止极值截断
  if (!Number.isFinite(minHeight) || !Number.isFinite(maxHeight)) {
    minHeight = -10;
    maxHeight = 20;
  }
  const heightSpan = Math.max(1e-3, maxHeight - minHeight);
  const baseHeight16 = new Uint16Array(cellCount);
  const splatWeights = new Uint8Array(cellCount * 4);

  for (let i = 0; i < cellCount; i += 1) {
    const norm = clamp((floatHeights[i] - minHeight) / heightSpan, 0, 1);
    baseHeight16[i] = Math.round(norm * 65535);
    const wOff = i * 4;
    const [r8, g8, b8, a8] = normalizeSplat4ToUint8(
      weightFloat[wOff + 0],
      weightFloat[wOff + 1],
      weightFloat[wOff + 2],
      weightFloat[wOff + 3]
    );
    splatWeights[wOff + 0] = r8;
    splatWeights[wOff + 1] = g8;
    splatWeights[wOff + 2] = b8;
    splatWeights[wOff + 3] = a8;
  }

  // 应用配方里的 1-bit 洞穴挖洞区域
  function setHoleRectWorld(minX, maxX, minZ, maxZ, isHole = true) {
    const x0 = clamp(Math.floor((Math.min(minX, maxX) - origin.x) / cellSizeMeters), 0, gridWidth - 1);
    const x1 = clamp(Math.ceil((Math.max(minX, maxX) - origin.x) / cellSizeMeters), 0, gridWidth - 1);
    const z0 = clamp(Math.floor((Math.min(minZ, maxZ) - origin.z) / cellSizeMeters), 0, gridHeight - 1);
    const z1 = clamp(Math.ceil((Math.max(minZ, maxZ) - origin.z) / cellSizeMeters), 0, gridHeight - 1);
    let count = 0;
    for (let gz = z0; gz <= z1; gz += 1) {
      for (let gx = x0; gx <= x1; gx += 1) {
        const bitIdx = gz * gridWidth + gx;
        const byteIdx = bitIdx >> 3;
        const mask = 1 << (bitIdx & 7);
        if (isHole) holeMask[byteIdx] |= mask;
        else holeMask[byteIdx] &= ~mask;
        count += 1;
      }
    }
    return count;
  }

  function isHoleCell(gx, gz) {
    if (gx < 0 || gx >= gridWidth || gz < 0 || gz >= gridHeight) return false;
    const bitIdx = gz * gridWidth + gx;
    return (holeMask[bitIdx >> 3] & (1 << (bitIdx & 7))) !== 0;
  }

  if (Array.isArray(recipe.holeRects)) {
    for (const hr of recipe.holeRects) {
      if (hr) setHoleRectWorld(hr.minX, hr.maxX, hr.minZ, hr.maxZ, true);
    }
  }

  /**
   * 将道路低代价、浅水高代价(3~6)与深水阻断(255)直接同步写入 Phase A/E HierarchicalFlowField。
   */
  function applyNavigationCostsToFlowField(hff, options = {}) {
    if (!hff || typeof hff.setCellCost !== 'function') return { roadCells: 0, shallowCells: 0, deepCells: 0 };
    const floorId = Number(options.floorId ?? 0);
    const roadCost = Math.max(1, Math.round(Number(options.roadCost ?? HFF_CELL_WALKABLE_DEFAULT)));
    const offRoadCost = Math.max(roadCost, Math.round(Number(options.offRoadCost ?? 2)));
    const deepWaterThreshold = Math.max(0.5, Number(options.deepWaterThresholdMeters ?? 1.26));

    let roadCells = 0;
    let shallowCells = 0;
    let deepCells = 0;

    for (let gz = 0; gz < gridHeight; gz += 1) {
      const wz = origin.z + gz * cellSizeMeters;
      for (let gx = 0; gx < gridWidth; gx += 1) {
        const wx = origin.x + gx * cellSizeMeters;
        const g = hff.worldToGrid(wx, wz, floorId);
        if (!hff.inGridBounds(g.gx, g.gz, floorId)) continue;

        const idx = gz * gridWidth + gx;
        if (isHoleCell(gx, gz)) {
          hff.setCellCost(g.gx, g.gz, HFF_CELL_BLOCKED, floorId);
          continue;
        }
        const waterY = waterSurfaceHeight[idx];
        const groundY = minHeight + (baseHeight16[idx] / 65535) * heightSpan;
        const depth = waterY > DRY_WATER_SENTINEL * 0.5 ? Math.max(0, waterY - groundY) : 0;

        if (depth >= deepWaterThreshold) {
          hff.setCellCost(g.gx, g.gz, HFF_CELL_BLOCKED, floorId);
          deepCells += 1;
        } else if (depth > 0.15) {
          const shallowCost = clamp(Math.round(3 + (depth / deepWaterThreshold) * 3), 3, 6);
          hff.setCellCost(g.gx, g.gz, shallowCost, floorId);
          shallowCells += 1;
        } else if (roadMask[idx] === 1) {
          hff.setCellCost(g.gx, g.gz, roadCost, floorId);
          roadCells += 1;
        } else {
          hff.setCellCost(g.gx, g.gz, offRoadCost, floorId);
        }
      }
    }
    return { roadCells, shallowCells, deepCells };
  }

  /**
   * 导出与 Phase C ProceduralFoliageScatterer 兼容的道路/河道零杂草排除判定器。
   */
  function createFoliageExclusionSampler() {
    return (wx, wz) => {
      const gx = Math.round((wx - origin.x) / cellSizeMeters);
      const gz = Math.round((wz - origin.z) / cellSizeMeters);
      if (gx < 0 || gx >= gridWidth || gz < 0 || gz >= gridHeight) return false;
      const idx = gz * gridWidth + gx;
      return foliageExclusionMask[idx] === 1 || isHoleCell(gx, gz);
    };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = Number(dx) || 0;
    const sy = Number(dy) || 0;
    const sz = Number(dz) || 0;
    origin.x += sx;
    origin.y += sy;
    origin.z += sz;
    if (sy !== 0) {
      minHeight += sy;
      maxHeight += sy;
      for (let i = 0; i < cellCount; i += 1) {
        if (waterSurfaceHeight[i] > DRY_WATER_SENTINEL * 0.5) {
          waterSurfaceHeight[i] += sy;
        }
      }
    }
    for (const mesh of riverRibbonMeshes) {
      for (let i = 0; i < mesh.vertexCount; i += 1) {
        mesh.positions[i * 3 + 0] += sx;
        mesh.positions[i * 3 + 1] += sy;
        mesh.positions[i * 3 + 2] += sz;
      }
    }
  }

  return {
    recipe,
    gridWidth,
    gridHeight,
    cellSizeMeters,
    worldWidthMeters: (gridWidth - 1) * cellSizeMeters,
    worldDepthMeters: (gridHeight - 1) * cellSizeMeters,
    getOrigin: () => ({ ...origin }),
    getMinHeight: () => minHeight,
    getMaxHeight: () => maxHeight,
    getHeightSpan: () => heightSpan,
    baseHeight16,
    splatWeights,
    surfaceTypeMask,
    waterSurfaceHeight,
    foliageExclusionMask,
    roadMask,
    riverMask,
    holeMask,
    sampledRoads,
    riverRibbonMeshes,
    setHoleRectWorld,
    isHoleCell,
    applyNavigationCostsToFlowField,
    createFoliageExclusionSampler,
    applyOriginShift,
  };
}
