// TrailRibbonGeometry.js — L2 渲染域纯无耦合子单元：刀光/弹道丝带环形缓冲与零 GC 网格顶点生成（FTEngine v0.3.0.0 · 决策 #63 Phase L3A）。
// 严守 SPEC-ENG-KISS-001：
//   1. 100% 零 DOM、零 Three.js 依赖、零反向导入父模块；
//   2. 构造期一次性预分配全部 Float32Array / Uint16Array 缓冲，稳态写入与顶点重建严格 0 堆分配；
//   3. 原生支持 blade（双锚点挥砍弧面）与 projectile（朝相机 Billboard 弹道）双模式，以及 ±100m 原点漂移无缝平移。

import { clampScalar, sanitizeFinite } from '../../core/NumericGuards.js';

export const TRAIL_MODES = Object.freeze({
  BLADE: 'blade',
  PROJECTILE: 'projectile',
});

/**
 * 预分配丝带采样环形缓冲（SoA 布局，避免对象数组 GC）。
 * @param {number} [maxSamples=32]
 */
export function createTrailRibbonRingBuffer(maxSamples = 32) {
  const cap = Math.max(4, Math.min(256, Math.trunc(sanitizeFinite(maxSamples, 32))));
  return {
    maxSamples: cap,
    head: 0, // 最新采样写入槽位索引（count > 0 时有效，最旧为 (head - count + 1 + cap) % cap）
    count: 0,
    rootX: new Float32Array(cap),
    rootY: new Float32Array(cap),
    rootZ: new Float32Array(cap),
    tipX: new Float32Array(cap),
    tipY: new Float32Array(cap),
    tipZ: new Float32Array(cap),
    age: new Float32Array(cap),
    lifetime: new Float32Array(cap),
    width: new Float32Array(cap),
    breaks: new Uint8Array(cap), // 1 表示该采样点前有 breakStrip() 断带标记，防连斩产生鬼丝
    pendingBreak: false,
  };
}

/**
 * 预分配丝带网格顶点缓冲（供纯计算与 Three.js BufferAttribute 零拷贝共享）。
 * @param {number} [maxSamples=32]
 */
export function createTrailMeshBuffers(maxSamples = 32) {
  const cap = Math.max(4, Math.min(256, Math.trunc(sanitizeFinite(maxSamples, 32))));
  const maxVertices = cap * 2;
  const maxIndices = (cap - 1) * 6;
  const indices = new Uint16Array(maxIndices);
  for (let i = 0; i < cap - 1; i += 1) {
    const v0 = i * 2;
    const v1 = v0 + 1;
    const v2 = v0 + 2;
    const v3 = v0 + 3;
    const idx = i * 6;
    indices[idx] = v0;
    indices[idx + 1] = v1;
    indices[idx + 2] = v2;
    indices[idx + 3] = v2;
    indices[idx + 4] = v1;
    indices[idx + 5] = v3;
  }
  return {
    maxSamples: cap,
    maxVertices,
    maxIndices,
    positions: new Float32Array(maxVertices * 3),
    uvs: new Float32Array(maxVertices * 2),
    alphas: new Float32Array(maxVertices),
    indices,
    activeSampleCount: 0,
    vertexCount: 0,
    indexCount: 0,
  };
}

/**
 * 清空环形缓冲采样计数（零分配）。
 */
export function clearTrailRibbonRingBuffer(ring) {
  ring.head = 0;
  ring.count = 0;
  ring.pendingBreak = false;
  if (ring.breaks) ring.breaks.fill(0);
}

/**
 * 标记丝带断带（下一次写入新采样点时不与上一段相连，彻底消除连斩/瞬移鬼丝）。
 */
export function markTrailRibbonBreak(ring) {
  if (ring && ring.count > 0) {
    ring.pendingBreak = true;
  }
}

/**
 * 向环形缓冲写入一条双锚点刀光采样（blade 模式）或单点弹道采样（projectile 模式），零分配。
 * @returns {boolean} 是否写入或刷新成功
 */
export function pushTrailSample(
  ring,
  rootX,
  rootY,
  rootZ,
  tipX,
  tipY,
  tipZ,
  lifetimeSeconds,
  widthMeters,
  minDistanceMeters = 0.005
) {
  const rx = sanitizeFinite(rootX, 0);
  const ry = sanitizeFinite(rootY, 0);
  const rz = sanitizeFinite(rootZ, 0);
  const tx = sanitizeFinite(tipX, rx);
  const ty = sanitizeFinite(tipY, ry);
  const tz = sanitizeFinite(tipZ, rz);
  const life = Math.max(0.016, sanitizeFinite(lifetimeSeconds, 0.25));
  const width = Math.max(0.005, sanitizeFinite(widthMeters, 0.25));
  const minDistSq = Math.max(0, sanitizeFinite(minDistanceMeters, 0.005)) ** 2;

  if (ring.count > 0 && minDistSq > 0 && !ring.pendingBreak) {
    const h = ring.head;
    const drx = rx - ring.rootX[h];
    const dry = ry - ring.rootY[h];
    const drz = rz - ring.rootZ[h];
    const dtx = tx - ring.tipX[h];
    const dty = ty - ring.tipY[h];
    const dtz = tz - ring.tipZ[h];
    const moveSq = Math.max(drx * drx + dry * dry + drz * drz, dtx * dtx + dty * dty + dtz * dtz);
    if (moveSq < minDistSq) {
      // 极小位移时原地刷新最新点寿命，避免退化零长度切线
      ring.rootX[h] = rx;
      ring.rootY[h] = ry;
      ring.rootZ[h] = rz;
      ring.tipX[h] = tx;
      ring.tipY[h] = ty;
      ring.tipZ[h] = tz;
      ring.age[h] = 0;
      ring.lifetime[h] = life;
      ring.width[h] = width;
      return false;
    }
  }

  const nextHead = ring.count === 0 ? 0 : (ring.head + 1) % ring.maxSamples;
  ring.head = nextHead;
  if (ring.count < ring.maxSamples) {
    ring.count += 1;
  }
  ring.rootX[nextHead] = rx;
  ring.rootY[nextHead] = ry;
  ring.rootZ[nextHead] = rz;
  ring.tipX[nextHead] = tx;
  ring.tipY[nextHead] = ty;
  ring.tipZ[nextHead] = tz;
  ring.age[nextHead] = 0;
  ring.lifetime[nextHead] = life;
  ring.width[nextHead] = width;
  if (ring.breaks) {
    ring.breaks[nextHead] = ring.pendingBreak ? 1 : 0;
  }
  ring.pendingBreak = false;
  return true;
}

/**
 * 推进环形缓冲采样年龄并从尾部淘汰过期点（严格零分配）。
 */
export function stepTrailRibbonAges(ring, dtSeconds) {
  const dt = Math.max(0, sanitizeFinite(dtSeconds, 0));
  if (ring.count <= 0 || dt <= 0) return ring.count;

  const cap = ring.maxSamples;
  for (let i = 0; i < ring.count; i += 1) {
    const slot = (ring.head - i + cap) % cap;
    ring.age[slot] += dt;
  }

  // 从最旧端（尾部）连续淘汰已超过 lifetime 的采样
  while (ring.count > 0) {
    const oldestSlot = (ring.head - (ring.count - 1) + cap) % cap;
    if (ring.age[oldestSlot] >= ring.lifetime[oldestSlot]) {
      ring.count -= 1;
    } else {
      break;
    }
  }
  return ring.count;
}

/**
 * 大世界 ±100m 原点漂移原地平移全部活跃采样（严格零撕裂、零分配）。
 */
export function shiftTrailRibbonOrigin(ring, dx, dy, dz) {
  const sx = sanitizeFinite(dx, 0);
  const sy = sanitizeFinite(dy, 0);
  const sz = sanitizeFinite(dz, 0);
  if (ring.count <= 0 || (sx === 0 && sy === 0 && sz === 0)) return 0;

  const cap = ring.maxSamples;
  for (let i = 0; i < ring.count; i += 1) {
    const slot = (ring.head - i + cap) % cap;
    ring.rootX[slot] += sx;
    ring.rootY[slot] += sy;
    ring.rootZ[slot] += sz;
    ring.tipX[slot] += sx;
    ring.tipY[slot] += sy;
    ring.tipZ[slot] += sz;
  }
  return ring.count;
}

/**
 * 将当前环形缓冲原地重建至预分配 outBuffers（支持 blade 与 projectile 双模式，稳态 0 分配）。
 */
export function buildTrailRibbonVerticesInto(ring, cameraPos, options, outBuffers) {
  const count = Math.min(ring.count, outBuffers.maxSamples);
  if (count < 2) {
    outBuffers.activeSampleCount = count;
    outBuffers.vertexCount = 0;
    outBuffers.indexCount = 0;
    return outBuffers;
  }

  const cap = ring.maxSamples;
  const isProjectile = options?.mode === TRAIL_MODES.PROJECTILE;
  const widthScale = clampScalar(sanitizeFinite(options?.widthScale, 1.0), 0.1, 4.0);
  const alphaScale = clampScalar(sanitizeFinite(options?.alphaScale, 1.0), 0.0, 1.0);
  const tailTaper = clampScalar(sanitizeFinite(options?.tailTaper, 0.78), 0.0, 0.98);
  const camX = sanitizeFinite(cameraPos?.x, 0);
  const camY = sanitizeFinite(cameraPos?.y, 2);
  const camZ = sanitizeFinite(cameraPos?.z, 5);

  const pos = outBuffers.positions;
  const uvs = outBuffers.uvs;
  const alphas = outBuffers.alphas;
  const invSpan = 1 / (count - 1);

  for (let i = 0; i < count; i += 1) {
    const slot = (ring.head - i + cap) % cap;
    const u = i * invSpan; // 0 = 头部最新点，1 = 尾部最旧点
    const lifeRatio = clampScalar(1 - ring.age[slot] / Math.max(0.016, ring.lifetime[slot]), 0, 1);
    const alpha = lifeRatio * (1 - u * 0.85) * alphaScale;

    let ax;
    let ay;
    let az;
    let bx;
    let by;
    let bz;

    if (!isProjectile) {
      // Blade 双锚点挥砍弧面：支持减动效宽度缩放（沿 root→tip 缩放）
      const rx = ring.rootX[slot];
      const ry = ring.rootY[slot];
      const rz = ring.rootZ[slot];
      const tx = ring.tipX[slot];
      const ty = ring.tipY[slot];
      const tz = ring.tipZ[slot];
      ax = rx;
      ay = ry;
      az = rz;
      bx = rx + (tx - rx) * widthScale;
      by = ry + (ty - ry) * widthScale;
      bz = rz + (tz - rz) * widthScale;
    } else {
      // Projectile 单点朝相机 Billboard 丝带
      const cx = ring.rootX[slot];
      const cy = ring.rootY[slot];
      const cz = ring.rootZ[slot];

      const prevIdx = i > 0 ? i - 1 : i;
      const nextIdx = i < count - 1 ? i + 1 : i;
      const prevSlot = (ring.head - prevIdx + cap) % cap;
      const nextSlot = (ring.head - nextIdx + cap) % cap;
      let tanX = ring.rootX[prevSlot] - ring.rootX[nextSlot];
      let tanY = ring.rootY[prevSlot] - ring.rootY[nextSlot];
      let tanZ = ring.rootZ[prevSlot] - ring.rootZ[nextSlot];
      const tanLen = Math.hypot(tanX, tanY, tanZ);
      if (tanLen > 1e-5) {
        const invTan = 1 / tanLen;
        tanX *= invTan;
        tanY *= invTan;
        tanZ *= invTan;
      } else {
        tanX = 0;
        tanY = 0;
        tanZ = -1;
      }

      const toCamX = camX - cx;
      const toCamY = camY - cy;
      const toCamZ = camZ - cz;

      let sideX = tanY * toCamZ - tanZ * toCamY;
      let sideY = tanZ * toCamX - tanX * toCamZ;
      let sideZ = tanX * toCamY - tanY * toCamX;
      let sideLen = Math.hypot(sideX, sideY, sideZ);
      if (sideLen < 1e-5) {
        // 相机与弹道完全共线时退回世界 Y 叉乘防退化
        sideX = tanY * 0 - tanZ * 1;
        sideY = tanZ * 0 - tanX * 0;
        sideZ = tanX * 1 - tanY * 0;
        sideLen = Math.hypot(sideX, sideY, sideZ);
        if (sideLen < 1e-5) {
          sideX = 1;
          sideY = 0;
          sideZ = 0;
          sideLen = 1;
        }
      }
      const halfWidth = 0.5 * ring.width[slot] * widthScale * (1 - u * tailTaper);
      const scale = halfWidth / sideLen;
      sideX *= scale;
      sideY *= scale;
      sideZ *= scale;

      ax = cx - sideX;
      ay = cy - sideY;
      az = cz - sideZ;
      bx = cx + sideX;
      by = cy + sideY;
      bz = cz + sideZ;
    }

    const vBase = i * 2;
    const pBase = vBase * 3;
    pos[pBase] = ax;
    pos[pBase + 1] = ay;
    pos[pBase + 2] = az;
    pos[pBase + 3] = bx;
    pos[pBase + 4] = by;
    pos[pBase + 5] = bz;

    const uvBase = vBase * 2;
    uvs[uvBase] = u;
    uvs[uvBase + 1] = 0;
    uvs[uvBase + 2] = u;
    uvs[uvBase + 3] = 1;

    alphas[vBase] = alpha;
    alphas[vBase + 1] = alpha;
  }

  // 仅对未断带（breaks === 0）的相邻采样写入三角形索引，彻底消除 breakStrip() 后的连斩鬼丝
  const indices = outBuffers.indices;
  let indexCursor = 0;
  for (let i = 0; i < count - 1; i += 1) {
    const newerSlot = (ring.head - i + cap) % cap;
    if (ring.breaks && ring.breaks[newerSlot] === 1) continue;
    const v0 = i * 2;
    const v1 = v0 + 1;
    const v2 = v0 + 2;
    const v3 = v0 + 3;
    indices[indexCursor] = v0;
    indices[indexCursor + 1] = v1;
    indices[indexCursor + 2] = v2;
    indices[indexCursor + 3] = v2;
    indices[indexCursor + 4] = v1;
    indices[indexCursor + 5] = v3;
    indexCursor += 6;
  }

  outBuffers.activeSampleCount = count;
  outBuffers.vertexCount = count * 2;
  outBuffers.indexCount = indexCursor;
  return outBuffers;
}
