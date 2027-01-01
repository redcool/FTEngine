// FtGpuVfxGraph.js — L0 FT-GPU-Particle (ft-gpu-particle) 模块化 GPU 粒子内核（16K 并发 SoA 环形池 + CPU/WGSL 1:1 同源步进 · 零 DOM/Three · <=300L）。

import {
  FT_VFX_STORAGE_BUFFER_COUNT,
  FT_VFX_UNIFORM_FLOATS,
  createWebGpuVfxDispatcher,
  packVfxSimUniformsToFloat32,
} from './FtGpuVfxWgsl.js';
import {
  FT_VFX_MODULE_TYPES,
  FT_VFX_PRESET_GRAPHS,
  compileVfxGraphSpec,
  resampleColorCurve8,
  resampleScalarCurve8,
} from './FtVfxGraphSchema.js';

export { FT_VFX_MODULE_TYPES, FT_VFX_PRESET_GRAPHS, compileVfxGraphSpec, resampleScalarCurve8, resampleColorCurve8 };
export const FT_GPU_PARTICLE_ENGINE_NAME = 'ft-gpu-particle';
export const FT_VFX_DEFAULT_CAPACITY = 16384;

function finite(value, fallback = 0) { const n = Number(value); return Number.isFinite(n) ? n : fallback; }
function clamp(value, lo, hi) { return value < lo ? lo : (value > hi ? hi : value); }

/** 与 WGSL ftSampleCurlNoise3D 1:1 数值同源的 CPU 3D 解析旋度噪声采样（零 GC 写入 outVec3）。 */
export function sampleCurlNoise3DCpu(x, y, z, frequency, time, outVec3) {
  const px = x * frequency + time * 0.73;
  const py = y * frequency + time * 0.41;
  const pz = z * frequency - time * 0.59;
  outVec3[0] = (Math.cos(py + Math.sin(pz * 1.13)) - Math.sin(pz - Math.cos(px * 0.91))) * 0.5;
  outVec3[1] = (Math.cos(pz + Math.sin(px * 1.07)) - Math.sin(px - Math.cos(py * 0.97))) * 0.5;
  outVec3[2] = (Math.cos(px + Math.sin(py * 1.19)) - Math.sin(py - Math.cos(pz * 0.89))) * 0.5;
  return outVec3;
}

/** 创建 16K 并发 SoA 零 GC FT-GPU-Particle 粒子图实例（原生 WebGPU Compute + 1:1 CPU 确定性回退）。 */
export function createFtGpuVfxGraph({
  capacity = FT_VFX_DEFAULT_CAPACITY,
  graphSpec = FT_VFX_PRESET_GRAPHS.fire,
  seed = 1337,
  gpuDevice = null,
} = {}) {
  const particleCapacity = Math.max(64, Math.min(262144, Math.trunc(finite(capacity, FT_VFX_DEFAULT_CAPACITY))));
  let compiled = compileVfxGraphSpec(graphSpec);
  const posSize = new Float32Array(particleCapacity * 4);
  const velScale = new Float32Array(particleCapacity * 4);
  const lifeState = new Float32Array(particleCapacity * 4);
  const colorRgba = new Float32Array(particleCapacity * 4);
  const uniformFloat32 = new Float32Array(FT_VFX_UNIFORM_FLOATS);
  const scratchCurl = new Float32Array(3);
  const scratchOrigin = [0, 0, 0];
  const gpuDispatcher = gpuDevice ? createWebGpuVfxDispatcher(gpuDevice, particleCapacity) : null;

  let prngState = (Math.trunc(finite(seed, 1337)) >>> 0) || 1;
  let writeCursor = 0, aliveCount = 0, totalSpawned = 0, totalExpired = 0;
  let elapsedTime = 0, spawnRemainder = 0, disposed = false;
  let burstTriggered = compiled.bursts.map(() => false);

  function nextRand01() {
    prngState ^= prngState << 13; prngState ^= prngState >>> 17; prngState ^= prngState << 5;
    return ((prngState >>> 0) % 1000003) / 1000003;
  }

  function spawnSingle(originX, originY, originZ) {
    const slot = writeCursor;
    writeCursor = (writeCursor + 1) % particleCapacity;
    const base = slot * 4;
    if (lifeState[base + 3] >= 0.5) aliveCount = Math.max(0, aliveCount - 1);

    const theta = nextRand01() * Math.PI * 2;
    const cosPhi = nextRand01() * 2 - 1;
    const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
    const rad = compiled.sphereRadius * Math.cbrt(nextRand01());
    posSize[base] = originX + rad * sinPhi * Math.cos(theta);
    posSize[base + 1] = originY + rad * cosPhi;
    posSize[base + 2] = originZ + rad * sinPhi * Math.sin(theta);

    const [dx, dy, dz] = compiled.coneDirection;
    const upX = Math.abs(dy) < 0.99 ? 0 : 1, upY = Math.abs(dy) < 0.99 ? 1 : 0, upZ = 0;
    let tx = dy * upZ - dz * upY, ty = dz * upX - dx * upZ, tz = dx * upY - dy * upX;
    const tLen = Math.hypot(tx, ty, tz) || 1; tx /= tLen; ty /= tLen; tz /= tLen;
    const bx = dy * tz - dz * ty, by = dz * tx - dx * tz, bz = dx * ty - dy * tx;
    const coneCos = Math.cos(compiled.coneHalfAngleRad);
    const zCone = coneCos + nextRand01() * (1 - coneCos);
    const rCone = Math.sqrt(Math.max(0, 1 - zCone * zCone));
    const az = nextRand01() * Math.PI * 2;
    const speed = compiled.speedMin + nextRand01() * (compiled.speedMax - compiled.speedMin);
    velScale[base] = (dx * zCone + (tx * Math.cos(az) + bx * Math.sin(az)) * rCone) * speed;
    velScale[base + 1] = (dy * zCone + (ty * Math.cos(az) + by * Math.sin(az)) * rCone) * speed;
    velScale[base + 2] = (dz * zCone + (tz * Math.cos(az) + bz * Math.sin(az)) * rCone) * speed;

    const baseSize = compiled.baseSizeMin + nextRand01() * (compiled.baseSizeMax - compiled.baseSizeMin);
    const maxLife = compiled.lifetimeMin + nextRand01() * (compiled.lifetimeMax - compiled.lifetimeMin);
    velScale[base + 3] = baseSize;
    posSize[base + 3] = baseSize * compiled.sizeCurve[0];
    lifeState[base] = 0; lifeState[base + 1] = maxLife; lifeState[base + 2] = nextRand01(); lifeState[base + 3] = 1;
    colorRgba[base] = compiled.colorCurve[0]; colorRgba[base + 1] = compiled.colorCurve[1];
    colorRgba[base + 2] = compiled.colorCurve[2]; colorRgba[base + 3] = compiled.colorCurve[3];
    aliveCount += 1; totalSpawned += 1;
  }

  function emitBurst(count, origin = [0, 0, 0]) {
    if (disposed) return 0;
    const clampedCount = Math.max(0, Math.min(particleCapacity, Math.trunc(finite(count, 0))));
    const ox = finite(origin[0], 0), oy = finite(origin[1], 0), oz = finite(origin[2], 0);
    for (let i = 0; i < clampedCount; i += 1) spawnSingle(ox, oy, oz);
    return clampedCount;
  }

  function step(deltaSeconds, { origin = [0, 0, 0], windOverride = null, commandEncoder = null } = {}) {
    if (disposed) return { aliveCount: 0, spawnedThisFrame: 0, expiredThisFrame: 0 };
    const dt = clamp(finite(deltaSeconds, 0), 0, 0.1);
    const prevTime = elapsedTime;
    elapsedTime += dt;
    let spawnedThisFrame = 0;
    const ox = finite(origin[0], 0), oy = finite(origin[1], 0), oz = finite(origin[2], 0);
    scratchOrigin[0] = ox; scratchOrigin[1] = oy; scratchOrigin[2] = oz;

    for (let b = 0; b < compiled.bursts.length; b += 1) {
      if (!burstTriggered[b] && elapsedTime >= compiled.bursts[b].time && prevTime <= compiled.bursts[b].time + dt) {
        burstTriggered[b] = true;
        spawnedThisFrame += emitBurst(compiled.bursts[b].count, scratchOrigin);
      }
    }
    if (compiled.spawnRate > 0 && dt > 0) {
      spawnRemainder += compiled.spawnRate * dt;
      const toSpawn = Math.min(particleCapacity, Math.floor(spawnRemainder));
      spawnRemainder -= toSpawn;
      for (let i = 0; i < toSpawn; i += 1) spawnSingle(ox, oy, oz);
      spawnedThisFrame += toSpawn;
    }

    const wx = windOverride ? finite(windOverride[0], compiled.wind[0]) : compiled.wind[0];
    const wy = windOverride ? finite(windOverride[1], compiled.wind[1]) : compiled.wind[1];
    const wz = windOverride ? finite(windOverride[2], compiled.wind[2]) : compiled.wind[2];
    const dragFactor = Math.max(0, 1 - compiled.drag * dt);
    const gx = compiled.gravity[0], gy = compiled.gravity[1], gz = compiled.gravity[2];
    const curlStr = compiled.curlStrength, curlFreq = compiled.curlFrequency, curlTime = elapsedTime * compiled.curlTimeScale;
    let nextAlive = 0, expiredThisFrame = 0;

    for (let idx = 0; idx < particleCapacity; idx += 1) {
      const base = idx * 4;
      if (lifeState[base + 3] < 0.5) continue;
      const maxLife = lifeState[base + 1];
      const nextAge = lifeState[base] + dt;
      if (nextAge >= maxLife || maxLife <= 0) {
        lifeState[base] = maxLife; lifeState[base + 3] = 0; posSize[base + 3] = 0; colorRgba[base + 3] = 0;
        expiredThisFrame += 1; totalExpired += 1;
        continue;
      }
      sampleCurlNoise3DCpu(posSize[base], posSize[base + 1], posSize[base + 2], curlFreq, curlTime + lifeState[base + 2] * 6.283185, scratchCurl);
      let vx = (velScale[base] + (gx + wx + scratchCurl[0] * curlStr) * dt) * dragFactor;
      let vy = (velScale[base + 1] + (gy + wy + scratchCurl[1] * curlStr) * dt) * dragFactor;
      let vz = (velScale[base + 2] + (gz + wz + scratchCurl[2] * curlStr) * dt) * dragFactor;
      let px = posSize[base] + vx * dt, py = posSize[base + 1] + vy * dt, pz = posSize[base + 2] + vz * dt;
      if (compiled.floorEnabled && py < compiled.floorY) { py = compiled.floorY; vy = Math.abs(vy) * compiled.bounceRestitution; }

      const lifeNorm = clamp(nextAge / Math.max(1e-4, maxLife), 0, 1);
      const scaled = lifeNorm * 7;
      const i0 = Math.floor(scaled), i1 = Math.min(7, i0 + 1), frac = scaled - i0;
      posSize[base] = px; posSize[base + 1] = py; posSize[base + 2] = pz;
      posSize[base + 3] = Math.max(0, velScale[base + 3] * (compiled.sizeCurve[i0] * (1 - frac) + compiled.sizeCurve[i1] * frac));
      velScale[base] = vx; velScale[base + 1] = vy; velScale[base + 2] = vz;
      lifeState[base] = nextAge;
      for (let ch = 0; ch < 4; ch += 1) {
        colorRgba[base + ch] = compiled.colorCurve[i0 * 4 + ch] * (1 - frac) + compiled.colorCurve[i1 * 4 + ch] * frac;
      }
      nextAlive += 1;
    }
    aliveCount = nextAlive;
    packVfxSimUniformsToFloat32(compiled, dt, elapsedTime, particleCapacity, uniformFloat32);
    if (gpuDispatcher && commandEncoder) gpuDispatcher.dispatchStep(commandEncoder, uniformFloat32, particleCapacity);
    return { aliveCount, spawnedThisFrame, expiredThisFrame };
  }

  function reset() {
    posSize.fill(0); velScale.fill(0); lifeState.fill(0); colorRgba.fill(0);
    writeCursor = 0; aliveCount = 0; elapsedTime = 0; spawnRemainder = 0;
    burstTriggered = compiled.bursts.map(() => false);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    reset();
    gpuDispatcher?.dispose();
  }

  return Object.freeze({
    emitBurst, step, reset, dispose,
    setGraphSpec(nextSpec) { compiled = compileVfxGraphSpec(nextSpec); burstTriggered = compiled.bursts.map(() => false); },
    getCompiledSpec: () => compiled,
    getSoaBuffers: () => ({ posSize, velScale, lifeState, colorRgba, uniformFloat32, capacity: particleCapacity }),
    getStats: () => ({
      engineName: FT_GPU_PARTICLE_ENGINE_NAME,
      capacity: particleCapacity, aliveCount, totalSpawned, totalExpired,
      elapsedTime: Number(elapsedTime.toFixed(4)),
      storageBufferCount: FT_VFX_STORAGE_BUFFER_COUNT,
      bindGroupCreatesThisFrame: gpuDispatcher ? gpuDispatcher.getStats().bindGroupCreatesThisFrame : 0,
      backendMode: gpuDispatcher ? 'webgpu_compute_with_cpu_mirror' : 'cpu_soa_fallback',
      disposed,
    }),
  });
}

/** 商标合规正名语义别名（与 createFtGpuVfxGraph 100% 同一函数引用，保持向后兼容）。 */
export const createFtGpuParticleGraph = createFtGpuVfxGraph;
