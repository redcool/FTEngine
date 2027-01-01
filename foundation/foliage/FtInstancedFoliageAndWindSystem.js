// FtInstancedFoliageAndWindSystem.js — L0 100K+ 株 GPU 实例化植被分块、阵风波阵面与 8 角色拨草回弹系统（零 DOM/零 Three · <=320L）。
// 职责：扁平 SoA 实例缓冲与 32m AABB 分块、视锥+距离平滑密度渐变剔除（防 pop-in）、阵风波阵面与 8 交互球回弹、WGSL/GLSL 同源 CPU 求值与稳态 0-BindGroup。

import {
  FT_FOLIAGE_SCHEMA, FT_FOLIAGE_MAX_INTERACTORS, FT_FOLIAGE_INSTANCE_STRIDE_FLOATS, FT_FOLIAGE_UNIFORM_FLOATS,
  FT_FOLIAGE_SPECIES, WGSL_FT_FOLIAGE_WIND_VERTEX, GLSL300_FT_FOLIAGE_WIND_VERTEX,
} from './FtFoliageWindShaders.js';

export {
  FT_FOLIAGE_SCHEMA, FT_FOLIAGE_MAX_INTERACTORS, FT_FOLIAGE_INSTANCE_STRIDE_FLOATS, FT_FOLIAGE_UNIFORM_FLOATS,
  FT_FOLIAGE_SPECIES, WGSL_FT_FOLIAGE_WIND_VERTEX, GLSL300_FT_FOLIAGE_WIND_VERTEX,
};

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const safeNum = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };

function createMulberry32(seed) {
  let s = (Math.trunc(safeNum(seed, 18001)) >>> 0) || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 计算距离平滑密度保留率（fadeStart 内为 1.0，fadeEnd 外为 0.0，中间平滑 Hermite 过渡消除远景 pop-in）。 */
export function computeSmoothDensityKeepRatio(distance, fadeStartDist = 45, fadeEndDist = 120) {
  const start = Math.max(0, safeNum(fadeStartDist, 45));
  const end = Math.max(start + 0.5, safeNum(fadeEndDist, 120));
  const d = Math.max(0, safeNum(distance, 0));
  if (d <= start) return 1.0;
  if (d >= end) return 0.0;
  const t = (d - start) / (end - start);
  return 1.0 - (t * t * (3.0 - 2.0 * t));
}

function evalSphereBendCpu(rx, ry, rz, sphere, windDirX, windDirZ, outBend) {
  if (sphere.strength <= 1e-4 || sphere.radius <= 1e-3) return;
  const dx = rx - sphere.x, dy = ry - sphere.y, dz = rz - sphere.z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist >= sphere.radius) return;
  const falloff = 1.0 - dist / sphere.radius;
  const pushMag = falloff * falloff * sphere.strength;
  const horizLen = Math.hypot(dx, dz);
  const pdx = horizLen > 1e-4 ? dx / horizLen : windDirX;
  const pdz = horizLen > 1e-4 ? dz / horizLen : windDirZ;
  outBend[0] += pdx * pushMag * sphere.radius * 0.45;
  outBend[1] -= pushMag * 0.35;
  outBend[2] += pdz * pushMag * sphere.radius * 0.45;
}

const SCRATCH_EVAL_BEND = new Float32Array(3);

/** 与 WGSL / GLSL 300 es 1:1 精确同源的 CPU 顶点风吹 + 阵风波阵面 + 8 交互球回弹位移求值（误差 < 1e-6，热路径零数组分配）。 */
export function evaluateFoliageVertexDisplacement(bladeSpec, state, out = null) {
  const dst = out || [0, 0, 0];
  const rx = safeNum(bladeSpec.x, 0), ry = safeNum(bladeSpec.y, 0), rz = safeNum(bladeSpec.z, 0);
  const h = clamp(safeNum(bladeSpec.heightT, 1.0), 0, 1);
  const bendWeight = (h * h) / Math.max(safeNum(bladeSpec.bendDamping, 1.0), 0.2);
  const wx = state.windDirX, wz = state.windDirZ, spd = state.windSpeed, tSec = state.timeSec;

  const gustPhase = (rx * wx + rz * wz) * state.gustWaveFreq - tSec * state.gustWaveSpeed;
  const gustWave = 0.5 + 0.5 * Math.sin(gustPhase);
  const primarySway = spd * 0.08 + state.gustStrength * gustWave * 0.28;
  const flutterAmp = 0.04 * Math.min(spd + state.gustStrength, 1.0) * (0.3 + spd * 0.15);
  const flutter = Math.sin(tSec * state.flutterFreq + rx * 1.37 + rz * 1.91) * flutterAmp;
  SCRATCH_EVAL_BEND[0] = 0; SCRATCH_EVAL_BEND[1] = 0; SCRATCH_EVAL_BEND[2] = 0;
  for (let i = 0; i < FT_FOLIAGE_MAX_INTERACTORS; i += 1) {
    evalSphereBendCpu(rx, ry, rz, state.interactors[i], wx, wz, SCRATCH_EVAL_BEND);
    evalSphereBendCpu(rx, ry, rz, state.wakeSpheres[i], wx, wz, SCRATCH_EVAL_BEND);
  }
  const totalX = (wx * primarySway - wz * flutter + SCRATCH_EVAL_BEND[0]) * bendWeight;
  const totalZ = (wz * primarySway + wx * flutter + SCRATCH_EVAL_BEND[2]) * bendWeight;
  dst[0] = totalX;
  dst[1] = (SCRATCH_EVAL_BEND[1] * bendWeight) - Math.min((totalX * totalX + totalZ * totalZ) * 0.25, 0.45 * h);
  dst[2] = totalZ;
  return dst;
}

/** 创建 L0 100K+ 株 GPU 实例化植被分块、风场阵风波阵面与 8 角色拨草弹性回弹系统。 */
export function createFtInstancedFoliageAndWindSystem(options = {}) {
  const maxCapacity = Math.max(256, Math.trunc(safeNum(options.maxInstances, 131072)));
  const chunkSize = Math.max(4, safeNum(options.chunkSizeMeters, 32));
  const fadeStartDist = Math.max(2, safeNum(options.fadeStartDist, 45));
  const fadeEndDist = Math.max(fadeStartDist + 4, safeNum(options.fadeEndDist, 120));
  const bendRecoveryRate = clamp(safeNum(options.bendRecoveryRate, 2.4), 0.2, 20.0);

  let posX = new Float32Array(maxCapacity), posY = new Float32Array(maxCapacity), posZ = new Float32Array(maxCapacity);
  let scaleArr = new Float32Array(maxCapacity), yawArr = new Float32Array(maxCapacity);
  let speciesArr = new Uint8Array(maxCapacity), bendDampArr = new Float32Array(maxCapacity), densitySeedArr = new Float32Array(maxCapacity);
  const packedCap = Math.min(maxCapacity, Math.trunc(safeNum(options.maxPackedInstances, 65536)));
  let packedGpuScratch = new Float32Array(packedCap * FT_FOLIAGE_INSTANCE_STRIDE_FLOATS);
  let uniformScratch = new Float32Array(FT_FOLIAGE_UNIFORM_FLOATS);
  let instanceCount = 0, chunks = [], chunkSortedIds = new Uint32Array(0);

  const windState = {
    windDirX: 0.8, windDirZ: 0.6, windSpeed: 4.5, timeSec: 0,
    gustStrength: 1.0, gustWaveFreq: 0.14, gustWaveSpeed: 2.2, flutterFreq: 5.5,
    fadeStartDist, fadeEndDist, bendRecoveryRate,
    interactors: Array.from({ length: FT_FOLIAGE_MAX_INTERACTORS }, () => ({ active: false, x: 0, y: 0, z: 0, radius: 0, strength: 0, velX: 0, velZ: 0 })),
    wakeSpheres: Array.from({ length: FT_FOLIAGE_MAX_INTERACTORS }, () => ({ x: 0, y: 0, z: 0, radius: 0, strength: 0 })),
  };
  let gpuUniformBuffer = null, gpuInstanceBuffer = null, gpuBindGroup = null, bindGroupCreates = 0;
  let lastVisibleInstances = 0, lastVisibleChunks = 0, disposed = false;

  function setWind({ dirX, dirZ, speed, gustStrength, gustWaveFreq, gustWaveSpeed, flutterFreq } = {}) {
    if (dirX !== undefined || dirZ !== undefined) {
      const dx = safeNum(dirX, windState.windDirX), dz = safeNum(dirZ, windState.windDirZ);
      const len = Math.hypot(dx, dz) || 1;
      windState.windDirX = dx / len; windState.windDirZ = dz / len;
    }
    if (speed !== undefined) windState.windSpeed = Math.max(0, safeNum(speed, windState.windSpeed));
    if (gustStrength !== undefined) windState.gustStrength = Math.max(0, safeNum(gustStrength, windState.gustStrength));
    if (gustWaveFreq !== undefined) windState.gustWaveFreq = Math.max(0.005, safeNum(gustWaveFreq, windState.gustWaveFreq));
    if (gustWaveSpeed !== undefined) windState.gustWaveSpeed = Math.max(0, safeNum(gustWaveSpeed, windState.gustWaveSpeed));
    if (flutterFreq !== undefined) windState.flutterFreq = Math.max(0, safeNum(flutterFreq, windState.flutterFreq));
  }

  function rebuildSpatialChunks() {
    const bucketMap = new Map();
    for (let i = 0; i < instanceCount; i += 1) {
      const cx = Math.floor(posX[i] / chunkSize), cz = Math.floor(posZ[i] / chunkSize), key = `${cx},${cz}`;
      let rec = bucketMap.get(key);
      if (!rec) { rec = { cx, cz, minX: posX[i], maxX: posX[i], minY: posY[i], maxY: posY[i], minZ: posZ[i], maxZ: posZ[i], indices: [] }; bucketMap.set(key, rec); }
      else {
        if (posX[i] < rec.minX) rec.minX = posX[i]; if (posX[i] > rec.maxX) rec.maxX = posX[i];
        if (posY[i] < rec.minY) rec.minY = posY[i]; if (posY[i] > rec.maxY) rec.maxY = posY[i];
        if (posZ[i] < rec.minZ) rec.minZ = posZ[i]; if (posZ[i] > rec.maxZ) rec.maxZ = posZ[i];
      }
      rec.indices.push(i);
    }
    chunkSortedIds = new Uint32Array(instanceCount);
    chunks = [];
    let cursor = 0;
    for (const rec of bucketMap.values()) {
      const start = cursor, count = rec.indices.length;
      for (let k = 0; k < count; k += 1) chunkSortedIds[cursor++] = rec.indices[k];
      chunks.push({
        cx: rec.cx, cz: rec.cz, start, count,
        minX: rec.minX, maxX: rec.maxX, minY: rec.minY, maxY: rec.maxY + 2.0, minZ: rec.minZ, maxZ: rec.maxZ,
        centerX: (rec.minX + rec.maxX) * 0.5, centerY: (rec.minY + rec.maxY) * 0.5, centerZ: (rec.minZ + rec.maxZ) * 0.5,
      });
    }
    return chunks.length;
  }

  /** 确定性批量散布 100K+ 株草/灌木至扁平 SoA 与 32m AABB 空间分块（零对象数组 GC）。 */
  function scatterProceduralFoliage({ count = 100000, worldSize = 256, originX = -128, originZ = -128, seed = 18001, sampleHeightFn = null } = {}) {
    if (disposed) return 0;
    const n = clamp(Math.trunc(safeNum(count, 100000)), 0, maxCapacity);
    const rng = createMulberry32(seed);
    for (let i = 0; i < n; i += 1) {
      const x = originX + rng() * worldSize, z = originZ + rng() * worldSize;
      const y = typeof sampleHeightFn === 'function' ? safeNum(sampleHeightFn(x, z), 0) : 0;
      const r = rng();
      const sp = r < 0.72 ? FT_FOLIAGE_SPECIES.GRASS : r < 0.86 ? FT_FOLIAGE_SPECIES.TALL_REED : r < 0.96 ? FT_FOLIAGE_SPECIES.SHRUB : FT_FOLIAGE_SPECIES.FLOWER;
      posX[i] = x; posY[i] = y; posZ[i] = z;
      scaleArr[i] = sp === FT_FOLIAGE_SPECIES.SHRUB ? (0.9 + rng() * 0.6) : (0.65 + rng() * 0.7);
      yawArr[i] = rng() * Math.PI * 2; speciesArr[i] = sp;
      bendDampArr[i] = sp === FT_FOLIAGE_SPECIES.SHRUB ? 1.85 : sp === FT_FOLIAGE_SPECIES.TALL_REED ? 0.75 : 1.0;
      densitySeedArr[i] = rng();
    }
    instanceCount = n;
    rebuildSpatialChunks();
    return instanceCount;
  }

  /** 注册或更新 8 个动态角色/载具交互压弯球；角色离去时自动留存平滑弹性回弹尾迹球。 */
  function upsertInteractor(slotIndex, { x, y = 0, z, position = null, radius = 1.6, strength = 1.0, active = true } = {}) {
    const idx = Math.trunc(safeNum(slotIndex, -1));
    if (disposed || idx < 0 || idx >= FT_FOLIAGE_MAX_INTERACTORS) return false;
    const slot = windState.interactors[idx], wake = windState.wakeSpheres[idx];
    const nx = safeNum(position ? (Array.isArray(position) ? position[0] : position.x) : x, slot.x);
    const ny = safeNum(position ? (Array.isArray(position) ? position[1] : position.y) : y, slot.y);
    const nz = safeNum(position ? (Array.isArray(position) ? position[2] : position.z) : z, slot.z);
    const nRad = Math.max(0.05, safeNum(radius, slot.radius || 1.6)), nStr = clamp(safeNum(strength, 1.0), 0, 2.5);
    if (slot.active && slot.strength > 0.05 && (!active || Math.hypot(nx - slot.x, ny - slot.y, nz - slot.z) > slot.radius * 0.25)) {
      wake.x = slot.x; wake.y = slot.y; wake.z = slot.z; wake.radius = slot.radius; wake.strength = Math.max(wake.strength, slot.strength);
    }
    slot.velX = nx - slot.x; slot.velZ = nz - slot.z;
    slot.active = Boolean(active); slot.x = nx; slot.y = ny; slot.z = nz;
    slot.radius = nRad; slot.strength = slot.active ? nStr : 0;
    return true;
  }

  function step(dtSec = 1 / 60) {
    if (disposed) return windState.timeSec;
    const dt = clamp(safeNum(dtSec, 0), 0, 0.25);
    windState.timeSec += dt;
    const decay = Math.exp(-windState.bendRecoveryRate * dt);
    for (let i = 0; i < FT_FOLIAGE_MAX_INTERACTORS; i += 1) {
      const w = windState.wakeSpheres[i];
      if (w.strength > 1e-4) { w.strength *= decay; if (w.strength <= 1e-3) w.strength = 0; }
    }
    return windState.timeSec;
  }

  function packWindUniforms(outF32 = uniformScratch) {
    const u = outF32;
    let activeCount = 0;
    for (let i = 0; i < FT_FOLIAGE_MAX_INTERACTORS; i += 1) if (windState.interactors[i].active) activeCount += 1;
    u[0] = windState.windDirX; u[1] = windState.windDirZ; u[2] = windState.windSpeed; u[3] = windState.timeSec;
    u[4] = windState.gustStrength; u[5] = windState.gustWaveFreq; u[6] = windState.gustWaveSpeed; u[7] = windState.flutterFreq;
    u[8] = windState.fadeStartDist; u[9] = windState.fadeEndDist; u[10] = windState.bendRecoveryRate; u[11] = activeCount;
    for (let i = 0; i < FT_FOLIAGE_MAX_INTERACTORS; i += 1) {
      const it = windState.interactors[i], wk = windState.wakeSpheres[i];
      const oI = 12 + i * 4, oIP = 44 + i * 4, oW = 76 + i * 4, oWP = 108 + i * 4;
      u[oI] = it.x; u[oI + 1] = it.y; u[oI + 2] = it.z; u[oI + 3] = it.radius;
      u[oIP] = it.strength; u[oIP + 1] = 0.35; u[oIP + 2] = it.velX; u[oIP + 3] = it.velZ;
      u[oW] = wk.x; u[oW + 1] = wk.y; u[oW + 2] = wk.z; u[oW + 3] = wk.radius;
      u[oWP] = wk.strength; u[oWP + 1] = 0.35; u[oWP + 2] = 0; u[oWP + 3] = 0;
    }
    return u;
  }

  /** 分块精确 AABB 视锥 + 距离平滑密度渐变剔除并零 GC 打包可见 GPU 实例缓冲（32B/株）。 */
  function cullAndPackVisibleInstances(cameraPos = { x: 0, y: 2, z: 0 }, { frustumPlanes = null, maxInstances = null, outPacked = null } = {}) {
    if (disposed || instanceCount === 0) return { visibleCount: 0, visibleChunks: 0, packedFloat32: packedGpuScratch };
    const camX = safeNum(Array.isArray(cameraPos) ? cameraPos[0] : cameraPos?.x, 0);
    const camY = safeNum(Array.isArray(cameraPos) ? cameraPos[1] : cameraPos?.y, 0);
    const camZ = safeNum(Array.isArray(cameraPos) ? cameraPos[2] : cameraPos?.z, 0);
    const dst = outPacked || packedGpuScratch;
    const hardCap = Math.min(Math.floor(dst.length / FT_FOLIAGE_INSTANCE_STRIDE_FLOATS), maxInstances ? Math.trunc(maxInstances) : dst.length);
    const maxDistSq = fadeEndDist * fadeEndDist;
    let visChunks = 0, outCount = 0;

    for (let c = 0; c < chunks.length && outCount < hardCap; c += 1) {
      const ch = chunks[c];
      const nearX = clamp(camX, ch.minX, ch.maxX) - camX, nearY = clamp(camY, ch.minY, ch.maxY) - camY, nearZ = clamp(camZ, ch.minZ, ch.maxZ) - camZ;
      if (nearX * nearX + nearY * nearY + nearZ * nearZ > maxDistSq) continue;
      if (frustumPlanes && frustumPlanes.length >= 24) {
        let outside = false;
        for (let p = 0; p < 6; p += 1) {
          const po = p * 4, nx = frustumPlanes[po], ny = frustumPlanes[po + 1], nz = frustumPlanes[po + 2];
          const px = nx >= 0 ? ch.maxX : ch.minX, py = ny >= 0 ? ch.maxY : ch.minY, pz = nz >= 0 ? ch.maxZ : ch.minZ;
          if (nx * px + ny * py + nz * pz + frustumPlanes[po + 3] < 0) { outside = true; break; }
        }
        if (outside) continue;
      }
      visChunks += 1;
      for (let k = ch.start, end = ch.start + ch.count; k < end && outCount < hardCap; k += 1) {
        const id = chunkSortedIds[k];
        const dist = Math.hypot(posX[id] - camX, posY[id] - camY, posZ[id] - camZ);
        const keepRatio = computeSmoothDensityKeepRatio(dist, fadeStartDist, fadeEndDist);
        const seed = densitySeedArr[id];
        if (seed >= keepRatio) continue;
        const off = outCount * FT_FOLIAGE_INSTANCE_STRIDE_FLOATS;
        dst[off] = posX[id]; dst[off + 1] = posY[id]; dst[off + 2] = posZ[id]; dst[off + 3] = scaleArr[id] * clamp((keepRatio - seed) / 0.12, 0.15, 1.0);
        dst[off + 4] = yawArr[id]; dst[off + 5] = speciesArr[id]; dst[off + 6] = bendDampArr[id]; dst[off + 7] = seed;
        outCount += 1;
      }
    }
    lastVisibleInstances = outCount; lastVisibleChunks = visChunks;
    return { visibleCount: outCount, visibleChunks: visChunks, totalChunks: chunks.length, packedFloat32: dst };
  }

  /** WebGPU 持久缓冲同步（仅首次创建 BindGroup，稳态每帧严格 0 createBindGroup）。 */
  function syncWebGpuBuffers(device, bindGroupLayout, visibleCount = lastVisibleInstances) {
    if (disposed || !device) return null;
    if (!gpuUniformBuffer) {
      gpuUniformBuffer = device.createBuffer({ label: 'ft_foliage_wind_uniform', size: FT_FOLIAGE_UNIFORM_FLOATS * 4, usage: 0x48 });
      gpuInstanceBuffer = device.createBuffer({ label: 'ft_foliage_instances_storage', size: packedGpuScratch.byteLength, usage: 0x88 });
      if (bindGroupLayout && typeof device.createBindGroup === 'function') {
        gpuBindGroup = device.createBindGroup({
          label: 'ft_foliage_wind_bg', layout: bindGroupLayout,
          entries: [{ binding: 0, resource: { buffer: gpuUniformBuffer } }, { binding: 1, resource: { buffer: gpuInstanceBuffer } }],
        });
        bindGroupCreates += 1;
      }
    }
    packWindUniforms(uniformScratch);
    device.queue?.writeBuffer?.(gpuUniformBuffer, 0, uniformScratch);
    if (visibleCount > 0) device.queue?.writeBuffer?.(gpuInstanceBuffer, 0, packedGpuScratch, 0, visibleCount * FT_FOLIAGE_INSTANCE_STRIDE_FLOATS);
    return { bindGroup: gpuBindGroup, bindGroupCreates, storageBufferCount: 1 };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    if (disposed) return;
    const sx = safeNum(dx, 0), sy = safeNum(dy, 0), sz = safeNum(dz, 0);
    for (let i = 0; i < instanceCount; i += 1) { posX[i] += sx; posY[i] += sy; posZ[i] += sz; }
    for (let i = 0; i < chunks.length; i += 1) {
      chunks[i].minX += sx; chunks[i].maxX += sx; chunks[i].minY += sy; chunks[i].maxY += sy;
      chunks[i].minZ += sz; chunks[i].maxZ += sz; chunks[i].centerX += sx; chunks[i].centerY += sy; chunks[i].centerZ += sz;
    }
    for (let i = 0; i < FT_FOLIAGE_MAX_INTERACTORS; i += 1) {
      windState.interactors[i].x += sx; windState.interactors[i].y += sy; windState.interactors[i].z += sz;
      windState.wakeSpheres[i].x += sx; windState.wakeSpheres[i].y += sy; windState.wakeSpheres[i].z += sz;
    }
  }

  function getDiagnostics() {
    const cpuBytes = disposed ? 0 : (posX.byteLength * 6 + speciesArr.byteLength + packedGpuScratch.byteLength + uniformScratch.byteLength + chunkSortedIds.byteLength);
    return {
      schema: FT_FOLIAGE_SCHEMA, instanceCount, maxCapacity, chunkCount: chunks.length,
      lastVisibleInstances, lastVisibleChunks, storageBufferCount: 1, bindGroupCreates,
      timeSec: Number(windState.timeSec.toFixed(4)), cpuBytes, disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    gpuUniformBuffer?.destroy?.(); gpuInstanceBuffer?.destroy?.();
    gpuUniformBuffer = null; gpuInstanceBuffer = null; gpuBindGroup = null;
    posX = null; posY = null; posZ = null; scaleArr = null; yawArr = null;
    speciesArr = null; bendDampArr = null; densitySeedArr = null;
    packedGpuScratch = null; uniformScratch = null; chunkSortedIds = null;
    chunks = []; instanceCount = 0; lastVisibleInstances = 0; lastVisibleChunks = 0;
  }

  return {
    scatterProceduralFoliage, setWind, upsertInteractor, removeInteractor: (slot) => upsertInteractor(slot, { active: false, strength: 0 }),
    step, packWindUniforms, cullAndPackVisibleInstances, syncWebGpuBuffers,
    evaluateAt: (bladeSpec, out = null) => evaluateFoliageVertexDisplacement(bladeSpec, windState, out),
    applyOriginShift, getWindState: () => windState, getDiagnostics, dispose,
    shaders: { wgsl: WGSL_FT_FOLIAGE_WIND_VERTEX, glsl300: GLSL300_FT_FOLIAGE_WIND_VERTEX },
  };
}
