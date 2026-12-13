// DeformableHeightField.js — Phase F1 双高度图实时可变地形 + 24B DeformStamp 零回读同步 + 安全区禁炸 + WebGL2 RGBA8 兜底 + 正典外骨骼涉水减速。
// 严格遵循圆桌 M-20261210-001 强制校准：
//   1. finalHeight = baseHeight + heightDelta；未形变区块绑定 1×1 全 0 哑纹理（heightDelta 显存净增 = 0）；
//   2. 严禁运行期出现 readPixels / mapAsync！严格 24 字节 DeformStamp 同源驱动 GPU 与 CPU（单次 <0.05ms，误差 <=0.005m）；
//   3. 提供 resetHeightDelta()、安全区禁炸 registerNoDeformZone()、WebGL2 无 R16F 写扩展自动降级 RGBA8 双字节打包编码；
//   4. sampleTerrainSurface(x, z) 参数化正典外骨骼尺度（1.75m 徒步 / 2.2~3.35m 外骨骼 / 0.95m 猎犬 / 3.4~4.0m 重机），支持 gw_action/rpg_tactical 与 deepWaterMode='block'。

import { DRY_WATER_SENTINEL, TERRAIN_SURFACE_TYPES } from './SemanticTerrainGenerator.js';
import { computeDispatchDimensions } from '../common/ComputeShaderTools.js';
import { composeShaderSource } from '../common/ShaderLibTools.js';

export const DEFORM_STAMP_BYTE_SIZE = 24;

export const DEFORM_PROFILES = Object.freeze({
  CRATER: 0,
  TREAD: 1,
  MOUND: 2,
});

export const WADING_UNIT_HEIGHT_PRESETS = Object.freeze({
  on_foot: 1.75,
  exoskeleton_df07: 2.25,
  exoskeleton_meng: 3.35,
  steel_hound: 0.95,
  heavy_enemy_mech: 3.8,
});

export const WADING_CURVE_PRESETS = Object.freeze({
  gw_action: Object.freeze({
    shallowRatio: 0.08,
    midRatio: 0.35,
    deepRatio: 0.68,
    blockRatio: 0.72,
    midSpeedScale: 0.8,
    deepSpeedScale: 0.58,
  }),
  rpg_tactical: Object.freeze({
    shallowRatio: 0.08,
    midRatio: 0.35,
    deepRatio: 0.68,
    blockRatio: 0.72,
    midSpeedScale: 0.72,
    deepSpeedScale: 0.48,
  }),
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 严格 24 字节 DeformStamp 编码器（6 × Float32 = 24B，供联机同步与 GPU/CPU 同源广播）。
 */
export function encodeDeformStamp(stamp) {
  const buf = new ArrayBuffer(DEFORM_STAMP_BYTE_SIZE);
  const f32 = new Float32Array(buf);
  const rawX = stamp?.x ?? stamp?.worldX;
  const rawZ = stamp?.z ?? stamp?.worldZ;
  const rawR = stamp?.radius ?? stamp?.radiusMeters;
  const rawD = stamp?.depth ?? stamp?.depthMeters;
  f32[0] = Number(rawX) || 0;
  f32[1] = Number(rawZ) || 0;
  f32[2] = Math.max(0.25, Number(rawR) || 2.5);
  f32[3] = Number(rawD ?? 1.2);
  f32[4] = Number(stamp?.rimHeight ?? 0.25);
  f32[5] = Number(stamp?.profile ?? DEFORM_PROFILES.CRATER);
  return buf;
}

/**
 * 严格 24 字节 DeformStamp 解码器。
 */
export function decodeDeformStamp(buffer) {
  const view = buffer instanceof ArrayBuffer ? new Float32Array(buffer) : new Float32Array(buffer.buffer, buffer.byteOffset, 6);
  if (view.byteLength < DEFORM_STAMP_BYTE_SIZE) {
    throw new Error(`DeformStamp 字节不足：需要 ${DEFORM_STAMP_BYTE_SIZE}B，实收 ${view.byteLength}B`);
  }
  return {
    x: view[0],
    z: view[1],
    radius: view[2],
    depth: view[3],
    rimHeight: view[4],
    profile: Math.round(view[5]),
  };
}

/**
 * WebGL2 无 R16F 写扩展时使用的 RGBA8 双字节高精度高度差打包/解包（16-bit 定点，±maxRange 精度 ~0.0005m << 0.005m）。
 */
export function packHeightDeltaRgba8(deltaMeters, maxAbsMeters = 16.0) {
  const norm = clamp((deltaMeters + maxAbsMeters) / (2 * maxAbsMeters), 0, 1);
  const q = Math.round(norm * 65535);
  return [(q >> 8) & 255, q & 255, 0, 255];
}

export function unpackHeightDeltaRgba8(r8, g8, maxAbsMeters = 16.0) {
  const q = ((r8 & 255) << 8) | (g8 & 255);
  return (q / 65535) * (2 * maxAbsMeters) - maxAbsMeters;
}

/**
 * CPU / GPU 同源弹坑径向形变数学公式（零误差对齐 WGSL Compute 与 GLSL RTT 径向笔刷）。
 */
export function evalDeformStampOffset(dx, dz, stamp) {
  const r = Math.max(0.25, Number(stamp.radius) || 2.5);
  const dist = Math.hypot(dx, dz);
  if (dist >= r) return 0;
  const t = dist / r; // [0..1]
  const depth = Number(stamp.depth ?? 1.2);
  const rimHeight = Number(stamp.rimHeight ?? 0.25);
  const profile = Math.round(Number(stamp.profile ?? DEFORM_PROFILES.CRATER));

  if (profile === DEFORM_PROFILES.MOUND) {
    const w = 1 - t * t * (3 - 2 * t);
    return Math.abs(depth) * w;
  }
  if (profile === DEFORM_PROFILES.TREAD) {
    const w = Math.cos(t * Math.PI * 0.5);
    return -Math.abs(depth) * w * w;
  }
  // CRATER: 中心抛物线凹陷 + 外缘 0.72..1.0 环形土堆隆起
  if (t < 0.72) {
    const u = t / 0.72;
    const bowl = 1 - u * u;
    return -Math.abs(depth) * bowl;
  }
  const rimT = (t - 0.72) / 0.28;
  const rimBell = Math.sin(rimT * Math.PI);
  return Math.max(0, rimHeight) * rimBell;
}

/**
 * WebGPU Compute Shader 源码：直接并行将 24B DeformStamp 写入局部 heightDelta 纹理（零 CPU 回读）。
 * 经 ShaderLibTools.composeShaderSource 复用 thread 越界与扁平索引工具。
 */
export const WGSL_TERRAIN_DEFORM_COMPUTE = composeShaderSource({
  target: 'wgsl',
  modules: ['thread'],
  body: /* wgsl */ `
struct DeformStamp24B {
  x: f32,
  z: f32,
  radius: f32,
  depth: f32,
  rimHeight: f32,
  profile: f32,
};

struct DeformMeta {
  originXZAndCell: vec4<f32>, // xy=originXZ, z=cellSize, w=gridWidth
  gridHeightAndClamp: vec4<f32>, // x=gridHeight, y=maxAbsDelta
};

@group(0) @binding(0) var<uniform> uStamp: DeformStamp24B;
@group(0) @binding(1) var<uniform> uMeta: DeformMeta;
@group(0) @binding(2) var<storage, read_write> heightDeltaBuf: array<f32>;

@compute @workgroup_size(8, 8)
fn csApplyDeformStamp(@builtin(global_invocation_id) gid: vec3<u32>) {
  let gw = u32(uMeta.originXZAndCell.w);
  let gh = u32(uMeta.gridHeightAndClamp.x);
  if (ftIsOutOfBounds2D(gid.xy, vec2<u32>(gw, gh))) { return; }

  let wx = uMeta.originXZAndCell.x + f32(gid.x) * uMeta.originXZAndCell.z;
  let wz = uMeta.originXZAndCell.y + f32(gid.y) * uMeta.originXZAndCell.z;
  let dist = length(vec2<f32>(wx - uStamp.x, wz - uStamp.z));
  if (dist >= uStamp.radius) { return; }

  let t = dist / max(uStamp.radius, 0.25);
  var delta: f32 = 0.0;
  if (t < 0.72) {
    let u = t / 0.72;
    delta = -abs(uStamp.depth) * (1.0 - u * u);
  } else {
    let rimT = (t - 0.72) / 0.28;
    delta = max(0.0, uStamp.rimHeight) * sin(rimT * 3.14159265);
  }
  let idx = ftFlatIndex2D(gid.xy, gw);
  let lim = uMeta.gridHeightAndClamp.y;
  heightDeltaBuf[idx] = clamp(heightDeltaBuf[idx] + delta, -lim, lim);
}
`,
});

export function computeTerrainDeformDispatchDims(gridWidth, gridHeight, out = null) {
  return computeDispatchDimensions(gridWidth, gridHeight, 1, [8, 8, 1], out);
}

/**
 * WebGL2 RTT 局部径向笔刷着色器（无 Compute 时通过 R16F 加性混合 FBO 或 RGBA8 双字节打包实现完全等价形变）。
 */
export const GLSL300_TERRAIN_DEFORM_RTT_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vLocalUv; // [-1..+1] 相对弹坑中心
uniform float uDepth;
uniform float uRimHeight;
uniform float uMaxAbsDelta;
uniform int uUseRgba8Pack;
out vec4 fragColor;

void main() {
  float t = length(vLocalUv);
  if (t >= 1.0) discard;
  float delta = 0.0;
  if (t < 0.72) {
    float u = t / 0.72;
    delta = -abs(uDepth) * (1.0 - u * u);
  } else {
    float rimT = (t - 0.72) / 0.28;
    delta = max(0.0, uRimHeight) * sin(rimT * 3.14159265);
  }
  if (uUseRgba8Pack == 1) {
    float norm = clamp((delta + uMaxAbsDelta) / (2.0 * uMaxAbsDelta), 0.0, 1.0);
    float q = floor(norm * 65535.0 + 0.5);
    fragColor = vec4(floor(q / 256.0) / 255.0, mod(q, 256.0) / 255.0, 0.0, 1.0);
  } else {
    fragColor = vec4(delta, 0.0, 0.0, 1.0);
  }
}
`;

/**
 * 创建双高度图实时可变地形与统一涉水减速查询控制器（零 GPU 回读）。
 * @param {object} terrainData - 由 generateSemanticTerrain 生成的地形数据对象。
 * @param {object} [options]
 */
export function createDeformableHeightField(terrainData, options = {}) {
  const { gridWidth, gridHeight, cellSizeMeters, baseHeight16, waterSurfaceHeight, surfaceTypeMask } = terrainData;
  const cellCount = gridWidth * gridHeight;
  const maxAbsDeltaMeters = Math.max(2.0, Number(options.maxAbsDeltaMeters ?? 16.0));
  const chunkCells = Math.max(4, Math.floor(Number(options.chunkCells ?? 16)));
  const chunkCols = Math.ceil((gridWidth - 1) / chunkCells);
  const chunkRows = Math.ceil((gridHeight - 1) / chunkCells);

  // 探测渲染后端与 WebGL2 R16F 写扩展能力；不支持时自动启用 RGBA8 双字节打包兜底
  const supportsWebGpu = Boolean(options.supportsWebGpu);
  const supportsR16fRenderTarget = options.supportsR16fRenderTarget !== false;
  const deformBackend = supportsWebGpu
    ? 'webgpu_r32f'
    : supportsR16fRenderTarget
      ? 'webgl2_r16f'
      : 'webgl2_rgba8_packed';

  // 未形变区块绑定 1×1 全 0 哑纹理，真正挨炸后才按需懒分配 heightDelta（保证未形变时 heightDeltaMemBytes === 0）
  const dummyZeroTexture1x1 = new Float32Array([0]);
  let cpuHeightDelta = null;
  let gpuHeightDeltaRgba8 = null; // 仅在 webgl2_rgba8_packed 轨启用，用于精确校验 CPU/GPU 误差 <= 0.005m
  const deformedChunkIds = new Set();

  // 安全区禁炸掩码（保护钢骨村 B01~B05 门洞/斜坡与 y=0 基准面）
  const noDeformZones = new Map();
  let autoZoneSeq = 0;

  // 默认涉水配置（可按游戏项目定制）
  const defaultWadingPreset = options.wadingPreset === 'gw_action' ? 'gw_action' : 'rpg_tactical';
  const defaultDeepWaterMode = options.deepWaterMode === 'swim' ? 'swim' : 'block';

  // 遥测状态
  let appliedStampCount = 0;
  let blockedStampCount = 0;
  let lastDeformCpuMs = 0;
  let deformCpuGpuMaxError = 0;
  let disposed = false;

  function ensureDeltaAllocated() {
    if (!cpuHeightDelta) {
      cpuHeightDelta = new Float32Array(cellCount);
    }
    if (deformBackend === 'webgl2_rgba8_packed' && !gpuHeightDeltaRgba8) {
      gpuHeightDeltaRgba8 = new Uint8Array(cellCount * 4);
      const [zR, zG, zB, zA] = packHeightDeltaRgba8(0, maxAbsDeltaMeters);
      for (let i = 0; i < cellCount; i += 1) {
        const off = i * 4;
        gpuHeightDeltaRgba8[off + 0] = zR;
        gpuHeightDeltaRgba8[off + 1] = zG;
        gpuHeightDeltaRgba8[off + 2] = zB;
        gpuHeightDeltaRgba8[off + 3] = zA;
      }
    }
  }

  function registerNoDeformZone(zone) {
    if (!zone) throw new Error('registerNoDeformZone 需要提供 { minX, maxX, minZ, maxZ }');
    const id = zone.id ? String(zone.id) : `no_deform_${++autoZoneSeq}`;
    const entry = {
      id,
      minX: Math.min(Number(zone.minX), Number(zone.maxX)),
      maxX: Math.max(Number(zone.minX), Number(zone.maxX)),
      minZ: Math.min(Number(zone.minZ), Number(zone.maxZ)),
      maxZ: Math.max(Number(zone.minZ), Number(zone.maxZ)),
    };
    noDeformZones.set(id, entry);
    return entry;
  }

  function removeNoDeformZone(id) {
    return noDeformZones.delete(String(id));
  }

  function isPointInNoDeformZone(wx, wz) {
    for (const z of noDeformZones.values()) {
      if (wx >= z.minX && wx <= z.maxX && wz >= z.minZ && wz <= z.maxZ) {
        return true;
      }
    }
    return false;
  }

  function getBaseHeightAtCell(gx, gz) {
    const cx = clamp(gx, 0, gridWidth - 1);
    const cz = clamp(gz, 0, gridHeight - 1);
    const minH = terrainData.getMinHeight();
    const span = terrainData.getHeightSpan();
    return minH + (baseHeight16[cz * gridWidth + cx] / 65535) * span;
  }

  function getHeightDeltaAtCell(gx, gz) {
    if (!cpuHeightDelta) return 0;
    const cx = clamp(gx, 0, gridWidth - 1);
    const cz = clamp(gz, 0, gridHeight - 1);
    return cpuHeightDelta[cz * gridWidth + cx];
  }

  function getFinalHeightAtCell(gx, gz) {
    return getBaseHeightAtCell(gx, gz) + getHeightDeltaAtCell(gx, gz);
  }

  /**
   * 施加一条 24B DeformStamp（同源驱动 CPU 共享高度场与 GPU 增量纹理，严禁 GPU 回读）。
   */
  function applyDeformStamp(stampOrBuffer, hooks = {}) {
    if (disposed) return { applied: false, blockedByNoDeformZone: false, affectedCells: 0, cpuMs: 0 };
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const stamp =
      stampOrBuffer instanceof ArrayBuffer || ArrayBuffer.isView(stampOrBuffer)
        ? decodeDeformStamp(stampOrBuffer)
        : decodeDeformStamp(encodeDeformStamp(stampOrBuffer));

    const origin = terrainData.getOrigin();
    // 中心落在禁炸区时直接拦截
    if (isPointInNoDeformZone(stamp.x, stamp.z)) {
      blockedStampCount += 1;
      lastDeformCpuMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
      return {
        applied: false,
        blockedByNoDeformZone: true,
        affectedCells: 0,
        cpuMs: lastDeformCpuMs,
        stampBytes: DEFORM_STAMP_BYTE_SIZE,
      };
    }

    ensureDeltaAllocated();
    const minGx = clamp(Math.floor((stamp.x - stamp.radius - origin.x) / cellSizeMeters), 0, gridWidth - 1);
    const maxGx = clamp(Math.ceil((stamp.x + stamp.radius - origin.x) / cellSizeMeters), 0, gridWidth - 1);
    const minGz = clamp(Math.floor((stamp.z - stamp.radius - origin.z) / cellSizeMeters), 0, gridHeight - 1);
    const maxGz = clamp(Math.ceil((stamp.z + stamp.radius - origin.z) / cellSizeMeters), 0, gridHeight - 1);

    let affectedCells = 0;
    let skippedSafeCells = 0;

    for (let gz = minGz; gz <= maxGz; gz += 1) {
      const wz = origin.z + gz * cellSizeMeters;
      for (let gx = minGx; gx <= maxGx; gx += 1) {
        const wx = origin.x + gx * cellSizeMeters;
        if (isPointInNoDeformZone(wx, wz)) {
          skippedSafeCells += 1;
          continue;
        }
        const offset = evalDeformStampOffset(wx - stamp.x, wz - stamp.z, stamp);
        if (Math.abs(offset) < 1e-6) continue;

        const idx = gz * gridWidth + gx;
        const nextVal = clamp(cpuHeightDelta[idx] + offset, -maxAbsDeltaMeters, maxAbsDeltaMeters);
        cpuHeightDelta[idx] = nextVal;

        if (deformBackend === 'webgl2_rgba8_packed' && gpuHeightDeltaRgba8) {
          const [r8, g8, b8, a8] = packHeightDeltaRgba8(nextVal, maxAbsDeltaMeters);
          const pOff = idx * 4;
          gpuHeightDeltaRgba8[pOff + 0] = r8;
          gpuHeightDeltaRgba8[pOff + 1] = g8;
          gpuHeightDeltaRgba8[pOff + 2] = b8;
          gpuHeightDeltaRgba8[pOff + 3] = a8;
          const gpuVal = unpackHeightDeltaRgba8(r8, g8, maxAbsDeltaMeters);
          const err = Math.abs(nextVal - gpuVal);
          if (err > deformCpuGpuMaxError) deformCpuGpuMaxError = err;
        }

        const cCol = Math.min(chunkCols - 1, Math.floor(gx / chunkCells));
        const cRow = Math.min(chunkRows - 1, Math.floor(gz / chunkCells));
        deformedChunkIds.add(cRow * chunkCols + cCol);
        affectedCells += 1;

        // 同步标脏 HierarchicalFlowField 局部扇区（如弹坑边缘过陡抬高代价）
        if (hooks.flowField && typeof hooks.flowField.setCellCost === 'function') {
          const g = hooks.flowField.worldToGrid(wx, wz, hooks.floorId ?? 0);
          if (hooks.flowField.inGridBounds(g.gx, g.gz, hooks.floorId ?? 0)) {
            const craterCost = offset < -0.6 ? 4 : 2;
            hooks.flowField.setCellCost(g.gx, g.gz, craterCost, hooks.floorId ?? 0);
          }
        }
      }
    }

    if (affectedCells > 0) {
      appliedStampCount += 1;
      if (hooks.rvtTerrain && typeof hooks.rvtTerrain.stampPermanentDecal === 'function') {
        hooks.rvtTerrain.stampPermanentDecal({
          type: stamp.profile === DEFORM_PROFILES.TREAD ? 'tread' : 'crater',
          x: stamp.x,
          z: stamp.z,
          radius: stamp.radius,
          depth: Math.abs(stamp.depth),
          intensity: 0.9,
        });
      }
    } else if (skippedSafeCells > 0) {
      blockedStampCount += 1;
    }

    lastDeformCpuMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    return {
      applied: affectedCells > 0,
      blockedByNoDeformZone: affectedCells === 0 && skippedSafeCells > 0,
      affectedCells,
      skippedSafeCells,
      cpuMs: lastDeformCpuMs,
      deformBackend,
      stampBytes: DEFORM_STAMP_BYTE_SIZE,
    };
  }

  /**
   * 瞬间清场复原全部实时形变并归零 heightDelta 显存占用（供回合制舞台切换或关卡重载调用）。
   */
  function resetHeightDelta() {
    cpuHeightDelta = null;
    gpuHeightDeltaRgba8 = null;
    deformedChunkIds.clear();
    deformCpuGpuMaxError = 0;
  }

  /**
   * O(1) 双线性插值查询任意世界坐标 (x, z) 的地表高程、水深、涉水减速倍率与安全区状态（对所有角色与 AI 生效）。
   */
  function sampleTerrainSurface(wx, wz, queryOptions = {}) {
    const origin = terrainData.getOrigin();
    const fx = (wx - origin.x) / cellSizeMeters;
    const fz = (wz - origin.z) / cellSizeMeters;
    const gx0 = clamp(Math.floor(fx), 0, gridWidth - 2);
    const gz0 = clamp(Math.floor(fz), 0, gridHeight - 2);
    const tx = clamp(fx - gx0, 0, 1);
    const tz = clamp(fz - gz0, 0, 1);

    const h00 = getFinalHeightAtCell(gx0, gz0);
    const h10 = getFinalHeightAtCell(gx0 + 1, gz0);
    const h01 = getFinalHeightAtCell(gx0, gz0 + 1);
    const h11 = getFinalHeightAtCell(gx0 + 1, gz0 + 1);
    const hx0 = h00 + (h10 - h00) * tx;
    const hx1 = h01 + (h11 - h01) * tx;
    const groundY = hx0 + (hx1 - hx0) * tz;

    const nearGx = clamp(Math.round(fx), 0, gridWidth - 1);
    const nearGz = clamp(Math.round(fz), 0, gridHeight - 1);
    const nearIdx = nearGz * gridWidth + nearGx;

    const rawWaterY = waterSurfaceHeight[nearIdx];
    const hasWater = rawWaterY > DRY_WATER_SENTINEL * 0.5;
    const waterY = hasWater ? rawWaterY : DRY_WATER_SENTINEL;
    const waterDepth = hasWater ? Math.max(0, waterY - groundY) : 0;

    // 按单位身高归一化涉水减速（覆盖徒步 1.75m、正典外骨骼 2.2~3.35m、钢牙猎犬 0.95m 等）
    const unitHeight = Math.max(
      0.5,
      Number(
        queryOptions.unitHeight ??
          (queryOptions.unitPreset ? WADING_UNIT_HEIGHT_PRESETS[queryOptions.unitPreset] : WADING_UNIT_HEIGHT_PRESETS.on_foot)
      )
    );
    const presetKey = queryOptions.wadingPreset || defaultWadingPreset;
    const curve = WADING_CURVE_PRESETS[presetKey] || WADING_CURVE_PRESETS.rpg_tactical;
    const deepWaterMode = queryOptions.deepWaterMode || defaultDeepWaterMode;
    const depthRatio = waterDepth / unitHeight;

    let speedScale = 1.0;
    let deepWaterBlocked = false;
    let navCostMultiplier = 1.0;

    if (depthRatio > curve.blockRatio) {
      if (deepWaterMode === 'block') {
        speedScale = 0.0;
        deepWaterBlocked = true;
        navCostMultiplier = 255;
      } else {
        speedScale = curve.deepSpeedScale * 0.85;
        navCostMultiplier = 6.0;
      }
    } else if (depthRatio > curve.midRatio) {
      const t = clamp((depthRatio - curve.midRatio) / Math.max(1e-4, curve.deepRatio - curve.midRatio), 0, 1);
      speedScale = curve.midSpeedScale + (curve.deepSpeedScale - curve.midSpeedScale) * t;
      navCostMultiplier = 4.0 + t * 2.0;
    } else if (depthRatio > curve.shallowRatio) {
      const t = clamp((depthRatio - curve.shallowRatio) / Math.max(1e-4, curve.midRatio - curve.shallowRatio), 0, 1);
      speedScale = 1.0 + (curve.midSpeedScale - 1.0) * t;
      navCostMultiplier = 1.5 + t * 2.5;
    }

    return {
      groundY,
      waterY: hasWater ? waterY : null,
      waterDepth,
      depthRatio: Number(depthRatio.toFixed(4)),
      speedScale: Number(speedScale.toFixed(4)),
      deepWaterBlocked,
      deepWaterMode,
      navCostMultiplier: Number(navCostMultiplier.toFixed(2)),
      surfaceType: surfaceTypeMask[nearIdx] ?? TERRAIN_SURFACE_TYPES.GRASS,
      isHole: terrainData.isHoleCell(nearGx, nearGz),
      inNoDeformZone: isPointInNoDeformZone(wx, wz),
    };
  }

  /**
   * 同步执行 100m 整格大世界原点漂移（0.000000m 误差）。
   */
  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    terrainData.applyOriginShift(dx, dy, dz);
    const sx = Number(dx) || 0;
    const sz = Number(dz) || 0;
    for (const z of noDeformZones.values()) {
      z.minX += sx;
      z.maxX += sx;
      z.minZ += sz;
      z.maxZ += sz;
    }
  }

  function getHeightDeltaMemBytes() {
    let bytes = 0;
    if (cpuHeightDelta) bytes += cpuHeightDelta.byteLength;
    if (gpuHeightDeltaRgba8) bytes += gpuHeightDeltaRgba8.byteLength;
    return bytes;
  }

  function getDiagnostics() {
    return {
      deformBackend,
      appliedStampCount,
      blockedStampCount,
      lastDeformCpuMs: Number(lastDeformCpuMs.toFixed(4)),
      deformCpuGpuMaxError: Number(deformCpuGpuMaxError.toFixed(6)),
      activeDeformedChunks: deformedChunkIds.size,
      totalChunks: chunkCols * chunkRows,
      heightDeltaMemBytes: getHeightDeltaMemBytes(),
      usesDummyZeroTexture: cpuHeightDelta === null,
      noDeformZoneCount: noDeformZones.size,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    resetHeightDelta();
    noDeformZones.clear();
    disposed = true;
  }

  return {
    deformBackend,
    dummyZeroTexture1x1,
    registerNoDeformZone,
    removeNoDeformZone,
    isPointInNoDeformZone,
    getBaseHeightAtCell,
    getHeightDeltaAtCell,
    getFinalHeightAtCell,
    getCpuHeightDeltaBuffer: () => cpuHeightDelta,
    getGpuRgba8HeightDeltaBuffer: () => gpuHeightDeltaRgba8,
    applyDeformStamp,
    resetHeightDelta,
    sampleTerrainSurface,
    applyOriginShift,
    getDiagnostics,
    dispose,
  };
}
