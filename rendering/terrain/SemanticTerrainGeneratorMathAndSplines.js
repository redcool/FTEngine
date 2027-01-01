// SemanticTerrainGeneratorMathAndSplines.js — 语义地形纯数学工具、Catmull-Rom 样条采样、配方校验与 Layer 0/1 基础起伏/印章合成（L2 · <=270L）。
// 单一职责：提供确定性 FBM 噪声、零分配 2D 线段距离查询、4 通道 Splat 归一化以及宏观地貌与印章叠加逻辑。

export const TERRAIN_SURFACE_TYPES = Object.freeze({
  GRASS: 0,
  SCORCHED: 1,
  ROCK: 2,
  ROAD_SAND: 3,
  WET_BANK: 4,
  RIVERBED: 5,
});

export const DRY_WATER_SENTINEL = -1e5;

export function clampTerrainScalar(value, minValue, maxValue) {
  return value < minValue ? minValue : value > maxValue ? maxValue : value;
}

export function smoothstepTerrain(edge0, edge1, value) {
  const ratio = clampTerrainScalar((value - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return ratio * ratio * (3 - 2 * ratio);
}

function hash2D(ix, iz, seed) {
  let h = (ix * 374761393 + iz * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function valueNoise2D(x, z, seed) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const n00 = hash2D(ix, iz, seed), n10 = hash2D(ix + 1, iz, seed);
  const n01 = hash2D(ix, iz + 1, seed), n11 = hash2D(ix + 1, iz + 1, seed);
  return (n00 + (n10 - n00) * u) + ((n01 + (n11 - n01) * u) - (n00 + (n10 - n00) * u)) * v;
}

export function fbm2D(x, z, seed, octaves = 4) {
  let sum = 0, amp = 0.5, freq = 1, norm = 0;
  for (let i = 0; i < octaves; i += 1) {
    sum += (valueNoise2D(x * freq, z * freq, seed + i * 97) * 2 - 1) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.02;
  }
  return norm > 0 ? sum / norm : 0;
}

/**
 * 零分配计算点到 2D 线段的最近距离与归一化参数 t，写入调用方复用的 out 对象。
 */
export function distToSegment2DInto(px, pz, ax, az, bx, bz, out) {
  const abx = bx - ax, abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  const t = lenSq > 1e-8 ? clampTerrainScalar(((px - ax) * abx + (pz - az) * abz) / lenSq, 0, 1) : 0;
  const cx = ax + abx * t;
  const cz = az + abz * t;
  out.dist = Math.hypot(px - cx, pz - cz);
  out.t = t;
  return out;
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
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    const steps = i === pts.length - 2 ? sub : sub - 1;
    for (let k = 0; k <= steps; k += 1) {
      const t = k / sub, t2 = t * t, t3 = t2 * t;
      const x = 0.5 * (2 * p1.x + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
      const z = 0.5 * (2 * p1.z + (-p0.z + p2.z) * t + (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * t2 + (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * t3);
      const y = p1.y !== null && p2.y !== null ? p1.y + (p2.y - p1.y) * t : null;
      if (out.length > 0) accumS += Math.hypot(x - out[out.length - 1].x, z - out[out.length - 1].z);
      out.push({ x, z, y, s: accumS, tx: 0, tz: 1 });
    }
  }

  for (let i = 0; i < out.length; i += 1) {
    const prev = out[Math.max(0, i - 1)], next = out[Math.min(out.length - 1, i + 1)];
    const dx = next.x - prev.x, dz = next.z - prev.z;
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
  if (!recipe || typeof recipe !== 'object') return { valid: false, errors: ['recipe 必须为对象'] };
  const gridWidth = Number(recipe.gridWidth ?? 65);
  const gridHeight = Number(recipe.gridHeight ?? 65);
  const cellSizeMeters = Number(recipe.cellSizeMeters ?? 2.0);
  if (!Number.isFinite(gridWidth) || gridWidth < 5 || gridWidth > 1025) errors.push(`gridWidth=${gridWidth} 超出合法区间 [5, 1025]`);
  if (!Number.isFinite(gridHeight) || gridHeight < 5 || gridHeight > 1025) errors.push(`gridHeight=${gridHeight} 超出合法区间 [5, 1025]`);
  if (!Number.isFinite(cellSizeMeters) || cellSizeMeters <= 0) errors.push(`cellSizeMeters=${cellSizeMeters} 必须 > 0`);
  if (Array.isArray(recipe.roadSplines)) {
    for (let i = 0; i < recipe.roadSplines.length; i += 1) {
      if (!Array.isArray(recipe.roadSplines[i]?.points) || recipe.roadSplines[i].points.length < 2) errors.push(`roadSplines[${i}] 至少需要 2 个控制点`);
    }
  }
  if (Array.isArray(recipe.riverSplines)) {
    for (let i = 0; i < recipe.riverSplines.length; i += 1) {
      if (!Array.isArray(recipe.riverSplines[i]?.points) || recipe.riverSplines[i].points.length < 2) errors.push(`riverSplines[${i}] 至少需要 2 个控制点`);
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

  const s0 = (rr / sum) * 255, s1 = (gg / sum) * 255, s2 = (bb / sum) * 255, s3 = (aa / sum) * 255;
  const ints = [Math.floor(s0), Math.floor(s1), Math.floor(s2), Math.floor(s3)];
  let rem = 255 - (ints[0] + ints[1] + ints[2] + ints[3]);
  const fracs = [
    { idx: 0, f: s0 - ints[0] }, { idx: 1, f: s1 - ints[1] },
    { idx: 2, f: s2 - ints[2] }, { idx: 3, f: s3 - ints[3] },
  ].sort((x, y) => y.f - x.f);
  for (let i = 0; i < rem; i += 1) ints[fracs[i % 4].idx] += 1;
  return ints;
}

/**
 * 合成 Layer 0（宏观基础起伏 + FBM 噪声）、Layer 1（Stamp 印章层）与坡度海拔驱动的默认 4 通道权重。
 */
export function applyBaseTerrainPrimitivesAndStamps(recipe, ctx) {
  const { gridWidth, gridHeight, cellSizeMeters, seed, origin, floatHeights, weightFloat, surfaceTypeMask } = ctx;
  const baseNoiseAmp = Number(recipe.baseNoiseAmplitude ?? 3.0);
  const baseNoiseFreq = Number(recipe.baseNoiseFrequency ?? 0.018);
  const baseElevation = Number(recipe.baseElevation ?? 0.0);
  const primitives = Array.isArray(recipe.basePrimitives) ? recipe.basePrimitives : [];
  const segScratch = { dist: 0, t: 0 };

  for (let gz = 0; gz < gridHeight; gz += 1) {
    const wz = origin.z + gz * cellSizeMeters;
    for (let gx = 0; gx < gridWidth; gx += 1) {
      const wx = origin.x + gx * cellSizeMeters;
      let h = baseElevation + fbm2D(wx * baseNoiseFreq, wz * baseNoiseFreq, seed, 4) * baseNoiseAmp;
      for (let i = 0; i < primitives.length; i += 1) {
        const p = primitives[i];
        if (!p) continue;
        if (p.type === 'ridge') {
          const ax = Number(p.ax ?? p.x ?? 0), az = Number(p.az ?? p.z ?? 0);
          const bx = Number(p.bx ?? ax + 20), bz = Number(p.bz ?? az);
          const width = Math.max(1, Number(p.width ?? 16)), height = Number(p.height ?? 14);
          const w = 1 - smoothstepTerrain(0, width, distToSegment2DInto(wx, wz, ax, az, bx, bz, segScratch).dist);
          h += height * w * w;
        } else if (p.type === 'basin') {
          const w = 1 - smoothstepTerrain(0, Math.max(1, Number(p.radius ?? 20)), Math.hypot(wx - Number(p.x ?? 0), wz - Number(p.z ?? 0)));
          h -= Math.abs(Number(p.depth ?? 4)) * w;
        } else if (p.type === 'plateau') {
          const r = Math.max(1, Number(p.radius ?? 14)), falloff = Math.max(1, Number(p.falloff ?? 8));
          const w = 1 - smoothstepTerrain(r, r + falloff, Math.hypot(wx - Number(p.x ?? 0), wz - Number(p.z ?? 0)));
          h += (Number(p.height ?? 6) - h) * w;
        } else if (p.type === 'slope') {
          h += ((wx - origin.x) * Number(p.dirX ?? 1) + (wz - origin.z) * Number(p.dirZ ?? 0)) * Number(p.grade ?? 0.05);
        }
      }
      floatHeights[gz * gridWidth + gx] = h;
    }
  }

  const stamps = Array.isArray(recipe.stamps) ? recipe.stamps : [];
  for (let s = 0; s < stamps.length; s += 1) {
    const st = stamps[s];
    if (!st) continue;
    const cx = Number(st.x ?? 0), cz = Number(st.z ?? 0);
    const radius = Math.max(0.5, Number(st.radius ?? 8)), height = Number(st.height ?? 3);
    const mode = st.mode || 'add', power = Math.max(0.5, Number(st.falloffPower ?? 1.5));
    const minGx = Math.max(0, Math.floor((cx - radius - origin.x) / cellSizeMeters));
    const maxGx = Math.min(gridWidth - 1, Math.ceil((cx + radius - origin.x) / cellSizeMeters));
    const minGz = Math.max(0, Math.floor((cz - radius - origin.z) / cellSizeMeters));
    const maxGz = Math.min(gridHeight - 1, Math.ceil((cz + radius - origin.z) / cellSizeMeters));
    for (let gz = minGz; gz <= maxGz; gz += 1) {
      const wz = origin.z + gz * cellSizeMeters;
      for (let gx = minGx; gx <= maxGx; gx += 1) {
        const d = Math.hypot(origin.x + gx * cellSizeMeters - cx, wz - cz);
        if (d > radius) continue;
        const w = Math.pow(1 - smoothstepTerrain(0, radius, d), power);
        const idx = gz * gridWidth + gx, cur = floatHeights[idx];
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

      const rockW = smoothstepTerrain(0.32, 0.72, slope) + smoothstepTerrain(8.0, 15.0, h) * 0.6;
      const grassW = (1 - smoothstepTerrain(0.28, 0.65, slope)) * (1 - smoothstepTerrain(6.0, 12.0, h)) * 0.85;
      const scorchW = 0.25 + (1 - grassW) * 0.25;
      const wOff = idx * 4;
      weightFloat[wOff + 0] = Math.max(0, grassW);
      weightFloat[wOff + 1] = Math.max(0, scorchW);
      weightFloat[wOff + 2] = Math.max(0, rockW);
      weightFloat[wOff + 3] = 0.15;
      surfaceTypeMask[idx] = rockW >= grassW && rockW >= scorchW
        ? TERRAIN_SURFACE_TYPES.ROCK
        : (grassW >= scorchW ? TERRAIN_SURFACE_TYPES.GRASS : TERRAIN_SURFACE_TYPES.SCORCHED);
    }
  }
}
