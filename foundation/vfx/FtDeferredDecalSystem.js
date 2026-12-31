// FtDeferredDecalSystem.js — L0 256 枚 OBB 延迟贴花池（LRU 淡出淘汰 + 法线渐隐防拉丝 + WGSL/GLSL 1:1 同源 · <=260L）。

export const FT_DECAL_DEFAULT_CAPACITY = 256;
export const FT_DECAL_GPU_STRIDE_F32 = 24;   // 每枚贴花 6×vec4<f32> = 96 B，仅占 1 只读 StorageBuffer
export const FT_DECAL_STORAGE_BUFFER_COUNT = 1;

export const FT_DECAL_KINDS = Object.freeze({ BULLET_HOLE: 0, BLOOD: 1, SCORCH: 2, OIL_STAIN: 3, WATER_PUDDLE: 4 });

function finite(value, fallback = 0) { const n = Number(value); return Number.isFinite(n) ? n : fallback; }
function clamp(value, lo, hi) { return value < lo ? lo : (value > hi ? hi : value); }
function smoothstep(edge0, edge1, x) { const t = clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1); return t * t * (3 - 2 * t); }

/** 归一化四元数并计算 OBB 三个正交局部轴（right / up / forward），供任意朝向墙面/斜面/地面投影。 */
export function buildObbBasisFromQuaternion(quaternion) {
  const qx = finite(quaternion?.[0] ?? quaternion?.x, 0);
  const qy = finite(quaternion?.[1] ?? quaternion?.y, 0);
  const qz = finite(quaternion?.[2] ?? quaternion?.z, 0);
  const qw = finite(quaternion?.[3] ?? quaternion?.w, 1);
  const len = Math.hypot(qx, qy, qz, qw) || 1;
  const x = qx / len, y = qy / len, z = qz / len, w = qw / len;
  return {
    right: [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)],
    up: [2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)],
    forward: [2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)],
  };
}

/** 根据表面法线构造使局部 +Y 轴对齐表面法线的四元数（便于弹孔/焦痕一键贴附任意墙面或斜坡）。 */
export function buildQuaternionFromSurfaceNormal(normal) {
  const nx = finite(normal?.[0] ?? normal?.x, 0);
  const ny = finite(normal?.[1] ?? normal?.y, 1);
  const nz = finite(normal?.[2] ?? normal?.z, 0);
  const len = Math.hypot(nx, ny, nz) || 1;
  const ux = nx / len, uy = ny / len, uz = nz / len;
  if (uy > 0.9999) return [0, 0, 0, 1];
  if (uy < -0.9999) return [1, 0, 0, 0];
  // 从 (0, 1, 0) 旋转到 (ux, uy, uz)
  const cx = uz, cy = 0, cz = -ux;
  const s = Math.sqrt((1 + uy) * 2);
  return [cx / s, cy / s, cz / s, s * 0.5];
}

/** 将世界坐标反投影到任意朝向 OBB 局部 UV，结合法线夹角 normalFadeCos 彻底消除侧面拉丝。 */
export function computeObbDecalProjectionCpu(worldPos, surfaceNormal, decal) {
  const dx = finite(worldPos?.[0] ?? worldPos?.x, 0) - decal.posX;
  const dy = finite(worldPos?.[1] ?? worldPos?.y, 0) - decal.posY;
  const dz = finite(worldPos?.[2] ?? worldPos?.z, 0) - decal.posZ;
  const lx = (dx * decal.rightX + dy * decal.rightY + dz * decal.rightZ) / Math.max(0.02, decal.sizeX);
  const ly = (dx * decal.upX + dy * decal.upY + dz * decal.upZ) / Math.max(0.02, decal.sizeY);
  const lz = (dx * decal.fwdX + dy * decal.fwdY + dz * decal.fwdZ) / Math.max(0.02, decal.sizeZ);
  if (Math.abs(lx) > 0.5 || Math.abs(ly) > 0.5 || Math.abs(lz) > 0.5) {
    return { inside: false, u: 0, v: 0, normalDot: 0, normalFade: 0, depthFade: 0, lruFade: decal.lruFade, alpha: 0 };
  }

  let normalDot = 1.0;
  if (surfaceNormal) {
    const nx = finite(surfaceNormal[0] ?? surfaceNormal.x, 0);
    const ny = finite(surfaceNormal[1] ?? surfaceNormal.y, 1);
    const nz = finite(surfaceNormal[2] ?? surfaceNormal.z, 0);
    const nLen = Math.hypot(nx, ny, nz) || 1;
    normalDot = Math.abs((nx * decal.upX + ny * decal.upY + nz * decal.upZ) / nLen);
  }
  const fadeThr = clamp(finite(decal.normalFadeCos, 0.45), 0.0, 0.96);
  const normalFade = normalDot < fadeThr ? 0.0 : smoothstep(fadeThr, Math.min(1.0, fadeThr + 0.2), normalDot);
  const depthFade = 1.0 - smoothstep(0.32, 0.5, Math.abs(ly));
  const u = clamp(lx + 0.5, 0, 1);
  const v = clamp(lz + 0.5, 0, 1);
  const radialFade = clamp(1.0 - ((lx * 2) * (lx * 2) + (lz * 2) * (lz * 2)) * 0.85, 0, 1);
  const alpha = radialFade * depthFade * normalFade * decal.opacity * decal.lruFade;
  return {
    inside: true, u: Number(u.toFixed(4)), v: Number(v.toFixed(4)),
    normalDot: Number(normalDot.toFixed(4)), normalFade: Number(normalFade.toFixed(4)),
    depthFade: Number(depthFade.toFixed(4)), lruFade: Number(decal.lruFade.toFixed(4)),
    alpha: Number(clamp(alpha, 0, 1).toFixed(4)),
  };
}

/** WGSL 1:1 同源 OBB 延迟贴花反投影与法线防拉丝评估核（仅 1 只读 StorageBuffer，零破坏 Visibility Buffer）。 */
export const WGSL_FT_DEFERRED_DECAL_OBB_EVAL = /* wgsl */ `
struct FtDeferredDecalGpu {
  invRow0        : vec4<f32>, // xyz = right / sizeX, w = -dot(pos, right / sizeX)
  invRow1        : vec4<f32>, // xyz = up    / sizeY, w = -dot(pos, up    / sizeY)
  invRow2        : vec4<f32>, // xyz = fwd   / sizeZ, w = -dot(pos, fwd   / sizeZ)
  projNormalFade : vec4<f32>, // xyz = worldUpNormal, w = normalFadeCos
  atlasUvRect    : vec4<f32>, // xy = offset, zw = scale
  tintAlpha      : vec4<f32>, // rgb = tint, a = opacity * lruFade
};

struct FtDeferredDecalEvalResult {
  uv    : vec2<f32>,
  alpha : f32,
  valid : f32,
};

@group(0) @binding(0) var<storage, read> uDeferredDecals : array<FtDeferredDecalGpu>;

fn ftEvaluateDeferredDecalObb(worldPos : vec3<f32>, surfaceNormal : vec3<f32>, decalIdx : u32) -> FtDeferredDecalEvalResult {
  let d = uDeferredDecals[decalIdx];
  let wp = vec4<f32>(worldPos, 1.0);
  let lp = vec3<f32>(dot(d.invRow0, wp), dot(d.invRow1, wp), dot(d.invRow2, wp));
  let inside = abs(lp.x) <= 0.5 && abs(lp.y) <= 0.5 && abs(lp.z) <= 0.5;
  let nDot = abs(dot(normalize(surfaceNormal), normalize(d.projNormalFade.xyz)));
  let thr = clamp(d.projNormalFade.w, 0.0, 0.96);
  let normalFade = select(0.0, smoothstep(thr, min(1.0, thr + 0.2), nDot), nDot >= thr);
  let depthFade = 1.0 - smoothstep(0.32, 0.5, abs(lp.y));
  let radial = clamp(1.0 - (lp.x * lp.x * 4.0 + lp.z * lp.z * 4.0) * 0.85, 0.0, 1.0);
  let localUv = clamp(lp.xz + vec2<f32>(0.5, 0.5), vec2<f32>(0.0), vec2<f32>(1.0));
  let alpha = select(0.0, radial * depthFade * normalFade * d.tintAlpha.a, inside);
  return FtDeferredDecalEvalResult(d.atlasUvRect.xy + localUv * d.atlasUvRect.zw, alpha, select(0.0, 1.0, alpha > 0.001));
}
`;

/** GLSL 300 es 1:1 同源 OBB 延迟贴花片段评估函数（供 WebGL2 延迟/前向管线复用）。 */
export const GLSL_FT_DEFERRED_DECAL_OBB_EVAL = /* glsl */ `
vec4 ftEvaluateDeferredDecalObb(vec3 worldPos, vec3 surfaceNormal, vec4 invRow0, vec4 invRow1, vec4 invRow2, vec4 projNormalFade, vec4 atlasUvRect, float effectiveOpacity) {
  vec4 wp = vec4(worldPos, 1.0);
  vec3 lp = vec3(dot(invRow0, wp), dot(invRow1, wp), dot(invRow2, wp));
  if (abs(lp.x) > 0.5 || abs(lp.y) > 0.5 || abs(lp.z) > 0.5) return vec4(0.0);
  float nDot = abs(dot(normalize(surfaceNormal), normalize(projNormalFade.xyz)));
  float thr = clamp(projNormalFade.w, 0.0, 0.96);
  float normalFade = (nDot < thr) ? 0.0 : smoothstep(thr, min(1.0, thr + 0.2), nDot);
  float depthFade = 1.0 - smoothstep(0.32, 0.5, abs(lp.y));
  float radial = clamp(1.0 - (lp.x * lp.x * 4.0 + lp.z * lp.z * 4.0) * 0.85, 0.0, 1.0);
  vec2 localUv = clamp(lp.xz + vec2(0.5), vec2(0.0), vec2(1.0));
  return vec4(atlasUvRect.xy + localUv * atlasUvRect.zw, normalFade, radial * depthFade * normalFade * effectiveOpacity);
}
`;

/** 创建定长 OBB 延迟贴花实例池（默认 256 枚、超限自动 LRU 淘汰与平滑淡出、零 GC）。 */
export function createFtDeferredDecalSystem({ capacity = FT_DECAL_DEFAULT_CAPACITY, lruFadeDurationSec = 1.5, defaultNormalFadeCos = 0.45 } = {}) {
  const maxDecals = Math.max(8, Math.min(2048, Math.trunc(finite(capacity, FT_DECAL_DEFAULT_CAPACITY))));
  const fadeWindowSec = Math.max(0.05, finite(lruFadeDurationSec, 1.5));
  const gpuBufferF32 = new Float32Array(maxDecals * FT_DECAL_GPU_STRIDE_F32);
  const slots = new Array(maxDecals);
  for (let i = 0; i < maxDecals; i += 1) {
    slots[i] = {
      active: false, handleId: 0, touchedSeq: 0, kind: 0,
      posX: 0, posY: 0, posZ: 0, sizeX: 1, sizeY: 0.4, sizeZ: 1,
      rightX: 1, rightY: 0, rightZ: 0, upX: 0, upY: 1, upZ: 0, fwdX: 0, fwdY: 0, fwdZ: 1,
      normalFadeCos: defaultNormalFadeCos, opacity: 1, ageSec: 0, lifetimeSec: 20, lruFade: 1,
      uvX: 0, uvY: 0, uvW: 1, uvH: 1, tintR: 1, tintG: 1, tintB: 1,
    };
  }

  let nextHandleId = 1, touchClock = 1, activeCount = 0;
  let totalSpawned = 0, lruEvictedCount = 0, expiredCount = 0;

  function pickSlotIndex() {
    let oldestIdx = 0, oldestSeq = Infinity;
    for (let i = 0; i < maxDecals; i += 1) {
      if (!slots[i].active) return { idx: i, evicted: false };
      if (slots[i].touchedSeq < oldestSeq) { oldestSeq = slots[i].touchedSeq; oldestIdx = i; }
    }
    return { idx: oldestIdx, evicted: true };
  }

  function packActiveToGpu() {
    let packed = 0;
    for (let i = 0; i < maxDecals; i += 1) {
      const s = slots[i];
      if (!s.active) continue;
      const off = packed * FT_DECAL_GPU_STRIDE_F32;
      const invSx = 1 / Math.max(0.02, s.sizeX), invSy = 1 / Math.max(0.02, s.sizeY), invSz = 1 / Math.max(0.02, s.sizeZ);
      const rx = s.rightX * invSx, ry = s.rightY * invSx, rz = s.rightZ * invSx;
      const ux = s.upX * invSy, uy = s.upY * invSy, uz = s.upZ * invSy;
      const fx = s.fwdX * invSz, fy = s.fwdY * invSz, fz = s.fwdZ * invSz;
      gpuBufferF32[off] = rx; gpuBufferF32[off + 1] = ry; gpuBufferF32[off + 2] = rz; gpuBufferF32[off + 3] = -(s.posX * rx + s.posY * ry + s.posZ * rz);
      gpuBufferF32[off + 4] = ux; gpuBufferF32[off + 5] = uy; gpuBufferF32[off + 6] = uz; gpuBufferF32[off + 7] = -(s.posX * ux + s.posY * uy + s.posZ * uz);
      gpuBufferF32[off + 8] = fx; gpuBufferF32[off + 9] = fy; gpuBufferF32[off + 10] = fz; gpuBufferF32[off + 11] = -(s.posX * fx + s.posY * fy + s.posZ * fz);
      gpuBufferF32[off + 12] = s.upX; gpuBufferF32[off + 13] = s.upY; gpuBufferF32[off + 14] = s.upZ; gpuBufferF32[off + 15] = s.normalFadeCos;
      gpuBufferF32[off + 16] = s.uvX; gpuBufferF32[off + 17] = s.uvY; gpuBufferF32[off + 18] = s.uvW; gpuBufferF32[off + 19] = s.uvH;
      gpuBufferF32[off + 20] = s.tintR; gpuBufferF32[off + 21] = s.tintG; gpuBufferF32[off + 22] = s.tintB; gpuBufferF32[off + 23] = s.opacity * s.lruFade;
      packed += 1;
    }
    return packed;
  }

  function spawnDecal(options = {}) {
    const { idx, evicted } = pickSlotIndex();
    const s = slots[idx];
    if (evicted) lruEvictedCount += 1; else activeCount += 1;
    const quat = options.quaternion || (options.normal ? buildQuaternionFromSurfaceNormal(options.normal) : [0, 0, 0, 1]);
    const basis = buildObbBasisFromQuaternion(quat);
    const sz = options.size || (options.halfExtents ? [options.halfExtents[0] * 2, options.halfExtents[1] * 2, options.halfExtents[2] * 2] : [1, 0.4, 1]);
    s.active = true; s.handleId = nextHandleId++; s.touchedSeq = touchClock++; s.kind = Math.trunc(finite(options.kind, 0));
    s.posX = finite(options.position?.[0] ?? options.position?.x, 0);
    s.posY = finite(options.position?.[1] ?? options.position?.y, 0);
    s.posZ = finite(options.position?.[2] ?? options.position?.z, 0);
    s.sizeX = Math.max(0.05, finite(sz[0], 1)); s.sizeY = Math.max(0.05, finite(sz[1], 0.4)); s.sizeZ = Math.max(0.05, finite(sz[2], 1));
    s.rightX = basis.right[0]; s.rightY = basis.right[1]; s.rightZ = basis.right[2];
    s.upX = basis.up[0]; s.upY = basis.up[1]; s.upZ = basis.up[2];
    s.fwdX = basis.forward[0]; s.fwdY = basis.forward[1]; s.fwdZ = basis.forward[2];
    s.normalFadeCos = clamp(finite(options.normalFadeCos, defaultNormalFadeCos), 0, 0.96);
    s.opacity = clamp(finite(options.opacity, 1), 0, 1);
    s.ageSec = 0; s.lifetimeSec = Math.max(0.1, finite(options.lifetimeSec, 20)); s.lruFade = 1;
    const uv = options.uvRect || [0, 0, 1, 1];
    s.uvX = finite(uv[0], 0); s.uvY = finite(uv[1], 0); s.uvW = finite(uv[2], 1); s.uvH = finite(uv[3], 1);
    const tint = options.tint || [1, 1, 1];
    s.tintR = finite(tint[0], 1); s.tintG = finite(tint[1], 1); s.tintB = finite(tint[2], 1);
    totalSpawned += 1;
    packActiveToGpu();
    return s.handleId;
  }

  function touchDecal(handleId) {
    for (let i = 0; i < maxDecals; i += 1) {
      if (slots[i].active && slots[i].handleId === handleId) { slots[i].touchedSeq = touchClock++; return true; }
    }
    return false;
  }

  function update(deltaSeconds) {
    const dt = Math.max(0, finite(deltaSeconds, 0));
    let alive = 0;
    for (let i = 0; i < maxDecals; i += 1) {
      const s = slots[i];
      if (!s.active) continue;
      s.ageSec += dt;
      if (s.ageSec >= s.lifetimeSec) { s.active = false; s.lruFade = 0; expiredCount += 1; continue; }
      const remaining = s.lifetimeSec - s.ageSec;
      s.lruFade = remaining < fadeWindowSec ? clamp(remaining / fadeWindowSec, 0, 1) : 1;
      alive += 1;
    }
    activeCount = alive;
    packActiveToGpu();
    return { activeCount, lruEvictedCount, expiredCount };
  }

  function evaluateAtPoint(worldPos, surfaceNormal) {
    let bestAlpha = 0, bestHit = null;
    for (let i = 0; i < maxDecals; i += 1) {
      const s = slots[i];
      if (!s.active) continue;
      const res = computeObbDecalProjectionCpu(worldPos, surfaceNormal, s);
      if (res.inside && res.alpha > bestAlpha) { bestAlpha = res.alpha; bestHit = { handleId: s.handleId, kind: s.kind, ...res }; }
    }
    return bestHit || { handleId: 0, kind: -1, inside: false, u: 0, v: 0, normalDot: 0, normalFade: 0, depthFade: 0, lruFade: 0, alpha: 0 };
  }

  function reset() {
    for (let i = 0; i < maxDecals; i += 1) { slots[i].active = false; slots[i].lruFade = 0; }
    gpuBufferF32.fill(0);
    activeCount = 0;
  }

  return Object.freeze({
    spawnDecal, touchDecal, update, evaluateAtPoint, reset, dispose: reset,
    getGpuPack: () => ({ data: gpuBufferF32, activeCount, capacity: maxDecals, strideFloats: FT_DECAL_GPU_STRIDE_F32, storageBufferCount: FT_DECAL_STORAGE_BUFFER_COUNT }),
    getStats: () => ({ capacity: maxDecals, activeCount, totalSpawned, lruEvictedCount, expiredCount, storageBufferCount: FT_DECAL_STORAGE_BUFFER_COUNT }),
  });
}
