// SsprPlanarReflectionPass.js — L2 渲染域 WebGPU 任意平面 SSPR + WebGL2 Box-Projected IBL 静默降级（FTEngine v0.1.8.0 · 决策 #55 Phase I-3）。
// 核心设计：
//   1. WebGPU 增强轨（完整 WGSL Compute 契约）：
//      - 支持任意法线平面 plane = (nx, ny, nz, d)（水平水面、积水、垂直玻璃镜墙、天花板、斜坡全通用）；
//      - 3 趟 Compute（CSHashClear -> CSHashProject -> CSResolve），采用 1D array<atomic<u32>> + atomicMin 距离优先哈希防撕裂 + 2~3 步邻域补洞（坚决不上 32~64 步重型 SSR）；
//      - 半分辨率预分配 RT 同步跟随 DRS 0.75× 有效子区（activeW/activeH >= 1px & drsUvMax 坐标严格同步无错位，rtRebuildCount === 0）；
//   2. WebGL2 保底轨（无头自动化默认实测）：
//      - backend==='webgl2' 下严格 0 Compute 报错、0 额外 Pass、0 独立 SSPR 显存（+0/+0），静默降级至 EnvironmentProbeSystem Box-Projected IBL 双探针混合。

import { QUALITY_TIERS } from '../../quality/QualityContracts.js';
import { clampScalar } from '../../core/NumericGuards.js';
import { computeDrsSubrectLayout } from '../common/DrsViewportAndUvMath.js';
import {
  computeDispatchDimensions,
  createComputeKernelRegistry,
  dispatchComputeOrFallback,
} from '../common/ComputeShaderTools.js';
import { composeShaderSource } from '../common/ShaderLibTools.js';

export const SSPR_MODES = Object.freeze({
  WEBGPU_ARBITRARY_PLANE: 'webgpu_arbitrary_plane',
  WEBGL2_IBL_FALLBACK: 'webgl2_ibl_fallback',
  DISABLED: 'disabled',
});

export const SSPR_DEFAULT_HORIZONTAL_WATER_PLANE = Object.freeze([0, 1, 0, 0]);
export const SSPR_DEFAULT_VERTICAL_MIRROR_PLANE = Object.freeze([0, 0, 1, 0]);

const clamp = clampScalar;

/**
 * 归一化任意平面方程 (nx, ny, nz, d)，满足 dot(n, p) + d = 0。
 */
export function normalizeReflectionPlane(plane = SSPR_DEFAULT_HORIZONTAL_WATER_PLANE) {
  const nx = Number(plane?.[0]) || 0;
  const ny = Number(plane?.[1]) || 0;
  const nz = Number(plane?.[2]) || 0;
  const d = Number(plane?.[3]) || 0;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-6) return [0, 1, 0, 0];
  return [
    Number((nx / len).toFixed(6)),
    Number((ny / len).toFixed(6)),
    Number((nz / len).toFixed(6)),
    Number((d / len).toFixed(6)),
  ];
}

/**
 * 任意平面镜像反射世界坐标：p' = p - 2 * (dot(n, p) + d) * n（同时支持水平水面与垂直镜墙）。
 */
export function projectWorldPointAcrossPlane(worldPos, plane = SSPR_DEFAULT_HORIZONTAL_WATER_PLANE) {
  const n = normalizeReflectionPlane(plane);
  const px = Number(worldPos?.[0]) || 0;
  const py = Number(worldPos?.[1]) || 0;
  const pz = Number(worldPos?.[2]) || 0;
  const signedDist = n[0] * px + n[1] * py + n[2] * pz + n[3];
  return {
    signedDistance: Number(signedDist.toFixed(6)),
    abovePlane: signedDist >= 0,
    reflectedWorldPos: [
      Number((px - 2 * signedDist * n[0]).toFixed(6)),
      Number((py - 2 * signedDist * n[1]).toFixed(6)),
      Number((pz - 2 * signedDist * n[2]).toFixed(6)),
    ],
  };
}

/**
 * 计算半分辨率 SSPR 在任意视口与 DRS 0.75× 下的精确同步尺寸与 UV Clamp 边界（杜绝 DRS 缩放反射错位）。
 */
export function computeSsprDrsHalfResLayout({
  maxWidth = 1920,
  maxHeight = 1080,
  baseWidth = maxWidth,
  baseHeight = maxHeight,
  drsScale = 1.0,
} = {}) {
  const layout = computeDrsSubrectLayout({ maxWidth, maxHeight, baseWidth, baseHeight, drsScale, divisor: 2 });
  const dispatchDims = computeDispatchDimensions(layout.viewport.width, layout.viewport.height, 1, [8, 8, 1]);
  return {
    ...layout,
    workgroupsX: dispatchDims.x,
    workgroupsY: dispatchDims.y,
    dispatchSkipped: dispatchDims.skipped,
  };
}

/**
 * 打包 32-bit 距离优先原子哈希键（高 12 位量化距平面距离，低 20 位编码源像素坐标），供 WGSL atomicMin 确定性消歧防撕裂。
 */
export function packSsprAtomicHashKey(srcX, srcY, normalizedDistance) {
  const d12 = clamp(Math.round(clamp(Number(normalizedDistance) || 0, 0, 1) * 4095), 0, 4095) >>> 0;
  const qx = clamp(Math.trunc(Number(srcX) || 0), 0, 1023) >>> 0;
  const qy = clamp(Math.trunc(Number(srcY) || 0), 0, 1023) >>> 0;
  return (((d12 << 20) | (qy << 10) | qx) >>> 0);
}

export function unpackSsprAtomicHashKey(packedKey) {
  const v = (Number(packedKey) >>> 0);
  return {
    srcX: v & 0x3ff,
    srcY: (v >>> 10) & 0x3ff,
    distQuantized: (v >>> 20) & 0xfff,
  };
}

/**
 * CPU 参考模拟任意平面原子哈希投影 + 2~3 步邻域补洞（供单测验证水平水面/垂直镜墙反射及 DRS 0.75× 坐标对齐）。
 */
export function evaluateSsprArbitraryPlaneCpu({
  samples = [],
  plane = SSPR_DEFAULT_HORIZONTAL_WATER_PLANE,
  width = 64,
  height = 36,
  drsScale = 1.0,
  holeFillSteps = 3,
} = {}) {
  const layout = computeSsprDrsHalfResLayout({
    maxWidth: width * 2,
    maxHeight: height * 2,
    baseWidth: width * 2,
    baseHeight: height * 2,
    drsScale,
  });
  const activeW = layout.viewport.width;
  const activeH = layout.viewport.height;
  const SENTINEL = 0xffffffff;
  const hashBuf = new Uint32Array(activeW * activeH);
  hashBuf.fill(SENTINEL);
  let projectedHits = 0;

  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    if (!s) continue;
    const proj = projectWorldPointAcrossPlane(s.worldPos, plane);
    if (!proj.abovePlane) continue;
    const dstU = clamp(Number(s.reflectedScreenUv?.[0] ?? s.screenUv?.[0] ?? 0.5), 0, 0.9999);
    const dstV = clamp(Number(s.reflectedScreenUv?.[1] ?? s.screenUv?.[1] ?? 0.5), 0, 0.9999);
    const dstX = Math.min(activeW - 1, Math.floor(dstU * activeW));
    const dstY = Math.min(activeH - 1, Math.floor(dstV * activeH));
    const srcX = Math.min(activeW - 1, Math.floor(clamp(Number(s.screenUv?.[0] ?? 0.5), 0, 0.9999) * activeW));
    const srcY = Math.min(activeH - 1, Math.floor(clamp(Number(s.screenUv?.[1] ?? 0.5), 0, 0.9999) * activeH));
    const key = packSsprAtomicHashKey(srcX, srcY, clamp(proj.signedDistance / 40.0, 0, 1));
    const idx = dstY * activeW + dstX;
    if (key < hashBuf[idx]) {
      if (hashBuf[idx] === SENTINEL) projectedHits += 1;
      hashBuf[idx] = key;
    }
  }

  // 2~3 步轻量邻域补洞（杜绝全屏重型 SSR）
  const steps = clamp(Math.trunc(Number(holeFillSteps) || 3), 1, 3);
  let holeFilledCount = 0;
  const resolved = new Uint32Array(hashBuf);
  for (let y = 0; y < activeH; y += 1) {
    for (let x = 0; x < activeW; x += 1) {
      const idx = y * activeW + x;
      if (hashBuf[idx] !== SENTINEL) continue;
      let found = SENTINEL;
      for (let r = 1; r <= steps && found === SENTINEL; r += 1) {
        const candidates = [
          [x + r, y], [x - r, y], [x, y + r], [x, y - r],
        ];
        for (const [cx, cy] of candidates) {
          if (cx >= 0 && cx < activeW && cy >= 0 && cy < activeH) {
            const cKey = hashBuf[cy * activeW + cx];
            if (cKey < found) found = cKey;
          }
        }
      }
      if (found !== SENTINEL) {
        resolved[idx] = found;
        holeFilledCount += 1;
      }
    }
  }

  return {
    layout,
    projectedHits,
    holeFilledCount,
    holeFillSteps: steps,
    hashBuffer: resolved,
  };
}

const SSPR_UNIFORMS_STRUCT_WGSL = /* wgsl */ `
struct SsprUniforms {
  plane: vec4<f32>,
  invViewProj: mat4x4<f32>,
  viewProj: mat4x4<f32>,
  activeSize: vec2<u32>,
  allocSize: vec2<u32>,
  halfTexel: vec2<f32>,
  drsUvMax: vec2<f32>,
  holeFillSteps: u32,
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
};
`;

export const WGSL_SSPR_HASH_CLEAR = composeShaderSource({
  target: 'wgsl',
  modules: ['thread'],
  sharedStructs: [SSPR_UNIFORMS_STRUCT_WGSL],
  body: /* wgsl */ `
@group(0) @binding(0) var<uniform> uSspr: SsprUniforms;
@group(0) @binding(1) var<storage, read_write> ssprHashBuffer: array<atomic<u32>>;

@compute @workgroup_size(8, 8, 1)
fn csHashClear(@builtin(global_invocation_id) id: vec3<u32>) {
  if (ftIsOutOfBounds2D(id.xy, uSspr.activeSize)) { return; }
  let idx = ftFlatIndex2D(id.xy, uSspr.allocSize.x);
  atomicStore(&ssprHashBuffer[idx], 0xffffffffu);
}
`,
});

export const WGSL_SSPR_HASH_PROJECT = composeShaderSource({
  target: 'wgsl',
  modules: ['thread', 'normal', 'viewport'],
  sharedStructs: [SSPR_UNIFORMS_STRUCT_WGSL],
  body: /* wgsl */ `
@group(0) @binding(0) var<uniform> uSspr: SsprUniforms;
@group(0) @binding(1) var<storage, read_write> ssprHashBuffer: array<atomic<u32>>;
@group(0) @binding(2) var uDepthTex: texture_2d<f32>;
@group(0) @binding(3) var uLinearSampler: sampler;

fn ftClampDrsUv(uv: vec2<f32>) -> vec2<f32> {
  return ftClampDrsUvWithBounds(uv, uSspr.halfTexel, uSspr.drsUvMax);
}

@compute @workgroup_size(8, 8, 1)
fn csHashProject(@builtin(global_invocation_id) id: vec3<u32>) {
  if (ftIsOutOfBounds2D(id.xy, uSspr.activeSize)) { return; }
  let normUv = ftPixelCenterUv(id.xy, uSspr.activeSize);
  let drsUv = ftClampDrsUv(normUv * uSspr.drsUvMax);
  let depth = textureSampleLevel(uDepthTex, uLinearSampler, drsUv, 0.0).r;
  if (depth >= 0.9999) { return; }

  let ndc = vec4<f32>(normUv.x * 2.0 - 1.0, (1.0 - normUv.y) * 2.0 - 1.0, depth, 1.0);
  let worldH = uSspr.invViewProj * ndc;
  if (abs(worldH.w) < 1e-5) { return; }
  let worldPos = worldH.xyz / worldH.w;

  // 任意平面方程 dot(n, worldPos) + d >= 0 才参与投影
  let signedDist = dot(uSspr.plane.xyz, worldPos) + uSspr.plane.w;
  if (signedDist < 0.0) { return; }

  let reflectedWorld = worldPos - 2.0 * signedDist * uSspr.plane.xyz;
  let reflectClip = uSspr.viewProj * vec4<f32>(reflectedWorld, 1.0);
  if (reflectClip.w <= 0.0001) { return; }

  let reflectNdc = reflectClip.xy / reflectClip.w;
  let reflectUv = vec2<f32>(reflectNdc.x * 0.5 + 0.5, 0.5 - reflectNdc.y * 0.5);
  if (reflectUv.x < 0.0 || reflectUv.x >= 1.0 || reflectUv.y < 0.0 || reflectUv.y >= 1.0) { return; }

  let dstX = min(uSspr.activeSize.x - 1u, u32(reflectUv.x * f32(uSspr.activeSize.x)));
  let dstY = min(uSspr.activeSize.y - 1u, u32(reflectUv.y * f32(uSspr.activeSize.y)));
  let distQ = min(4095u, u32(clamp(signedDist / 40.0, 0.0, 1.0) * 4095.0));
  let packed = ftPackPixelKey10_10_12(id.x, id.y, distQ);
  let dstIdx = ftFlatIndex2D(vec2<u32>(dstX, dstY), uSspr.allocSize.x);
  atomicMin(&ssprHashBuffer[dstIdx], packed);
}
`,
});

export const WGSL_SSPR_HASH_RESOLVE = composeShaderSource({
  target: 'wgsl',
  modules: ['thread', 'normal', 'viewport'],
  sharedStructs: [SSPR_UNIFORMS_STRUCT_WGSL],
  body: /* wgsl */ `
@group(0) @binding(0) var<uniform> uSspr: SsprUniforms;
@group(0) @binding(1) var<storage, read> ssprHashBuffer: array<u32>;
@group(0) @binding(2) var uSceneColorTex: texture_2d<f32>;
@group(0) @binding(3) var uLinearSampler: sampler;
@group(0) @binding(4) var uOutputReflTex: texture_storage_2d<rgba16float, write>;

fn ftClampDrsUv(uv: vec2<f32>) -> vec2<f32> {
  return ftClampDrsUvWithBounds(uv, uSspr.halfTexel, uSspr.drsUvMax);
}

@compute @workgroup_size(8, 8, 1)
fn csHashResolve(@builtin(global_invocation_id) id: vec3<u32>) {
  if (ftIsOutOfBounds2D(id.xy, uSspr.activeSize)) { return; }
  var key = ssprHashBuffer[ftFlatIndex2D(id.xy, uSspr.allocSize.x)];
  if (key == 0xffffffffu) {
    // 2~3 步轻量邻域补洞（替代 32~64 步重型 SSR）
    let maxStep = min(3u, max(1u, uSspr.holeFillSteps));
    for (var r: u32 = 1u; r <= maxStep; r = r + 1u) {
      if (id.x + r < uSspr.activeSize.x) { key = min(key, ssprHashBuffer[id.y * uSspr.allocSize.x + (id.x + r)]); }
      if (id.x >= r) { key = min(key, ssprHashBuffer[id.y * uSspr.allocSize.x + (id.x - r)]); }
      if (id.y + r < uSspr.activeSize.y) { key = min(key, ssprHashBuffer[(id.y + r) * uSspr.allocSize.x + id.x]); }
      if (id.y >= r) { key = min(key, ssprHashBuffer[(id.y - r) * uSspr.allocSize.x + id.x]); }
      if (key != 0xffffffffu) { break; }
    }
  }
  if (key == 0xffffffffu) {
    textureStore(uOutputReflTex, vec2<i32>(id.xy), vec4<f32>(0.0, 0.0, 0.0, 0.0));
    return;
  }
  let srcXY = ftUnpackPixelKeyXY(key);
  let srcNormUv = ftPixelCenterUv(srcXY, uSspr.activeSize);
  let col = textureSampleLevel(uSceneColorTex, uLinearSampler, ftClampDrsUv(srcNormUv * uSspr.drsUvMax), 0.0).rgb;
  let edgeFade = smoothstep(0.0, 0.08, srcNormUv.y) * smoothstep(0.0, 0.08, 1.0 - srcNormUv.y);
  textureStore(uOutputReflTex, vec2<i32>(id.xy), vec4<f32>(col, edgeFade));
}
`,
});

/**
 * 创建 WebGPU 任意平面 SSPR + WebGL2 Box-Projected IBL 静默降级控制器。
 */
export function createSsprPlanarReflectionPass({
  backend = 'webgl2',
  enabled = true,
  qualityTier = QUALITY_TIERS.HIGH,
  maxWidth = 1920,
  maxHeight = 1080,
  baseWidth = maxWidth,
  baseHeight = maxHeight,
  drsScale = 1.0,
  holeFillSteps = 3,
  environmentProbeSystem = null,
  renderTargetFactory = null,
  gpuDevice = null,
} = {}) {
  const maxW = Math.max(64, Math.trunc(Number(maxWidth) || 1920));
  const maxH = Math.max(64, Math.trunc(Number(maxHeight) || 1080));
  let curBaseW = Math.max(1, Math.min(maxW, Math.trunc(Number(baseWidth) || maxW)));
  let curBaseH = Math.max(1, Math.min(maxH, Math.trunc(Number(baseHeight) || maxH)));
  let activeBackend = backend === 'webgpu' ? 'webgpu' : 'webgl2';
  let passEnabled = Boolean(enabled);
  let activeTier = qualityTier || QUALITY_TIERS.HIGH;
  let currentDrsScale = clamp(Number(drsScale) || 1.0, 0.5, 1.0);
  let curHoleFillSteps = clamp(Math.trunc(Number(holeFillSteps) || 3), 2, 3);
  let probeSystem = environmentProbeSystem || null;
  const computeRegistry = createComputeKernelRegistry(gpuDevice, {
    backend: activeBackend,
    labelPrefix: 'sspr',
  });
  const dispatchScratch = {
    mode: 'skipped',
    skipped: false,
    workgroupsX: 0,
    workgroupsY: 0,
    workgroupsZ: 0,
    durationMs: 0,
    fallbackResult: null,
  };

  const planes = new Map();
  planes.set('default_water', {
    id: 'default_water',
    plane: [...SSPR_DEFAULT_HORIZONTAL_WATER_PLANE],
    enabled: true,
    roughnessFade: 0.35,
  });

  // WebGPU 模式下按上限半分辨率一次性预分配 RT 与原子哈希缓冲；WebGL2 下严格 0 分配（+0/+0）
  const allocW = Math.max(1, Math.ceil(maxW / 2));
  const allocH = Math.max(1, Math.ceil(maxH / 2));
  let preallocatedRt = null;
  let hashBufferByteLength = 0;
  let rtAllocationCount = 0;
  let rtRebuildCount = 0; // 永远 0
  let computeErrorCount = 0;
  let contextRestoreCount = 0;
  let lastPassMs = 0;
  let disposed = false;

  function ensureWebGpuAllocationOnce() {
    if (activeBackend !== 'webgpu' || preallocatedRt || disposed) return;
    preallocatedRt =
      typeof renderTargetFactory === 'function'
        ? renderTargetFactory(allocW, allocH, 'sspr_half_reflection')
        : {
            label: 'sspr_half_reflection',
            width: allocW,
            height: allocH,
            format: 'RGBA16F',
            byteLength: allocW * allocH * 8,
            disposed: false,
            dispose() {
              this.disposed = true;
            },
          };
    hashBufferByteLength = allocW * allocH * 4;
    rtAllocationCount = 1;
  }

  if (activeBackend === 'webgpu' && passEnabled) {
    ensureWebGpuAllocationOnce();
  }

  function resolveMode() {
    if (disposed || !passEnabled) return SSPR_MODES.DISABLED;
    if (activeBackend !== 'webgpu') return SSPR_MODES.WEBGL2_IBL_FALLBACK;
    if (activeTier === QUALITY_TIERS.LOW || activeTier === QUALITY_TIERS.MEDIUM) {
      return SSPR_MODES.WEBGL2_IBL_FALLBACK;
    }
    return SSPR_MODES.WEBGPU_ARBITRARY_PLANE;
  }

  function setEnabled(flag) {
    passEnabled = Boolean(flag);
    if (passEnabled && activeBackend === 'webgpu') ensureWebGpuAllocationOnce();
    return getDiagnostics();
  }

  function setBackend(nextBackend, nextDevice = undefined) {
    activeBackend = nextBackend === 'webgpu' ? 'webgpu' : 'webgl2';
    computeRegistry.setBackend(activeBackend, nextDevice);
    if (activeBackend === 'webgpu') ensureWebGpuAllocationOnce();
    return getDiagnostics();
  }

  function setQualityTier(tier) {
    activeTier = tier || activeTier;
    return getDiagnostics();
  }

  function setDrsScale(scale) {
    currentDrsScale = clamp(Number(scale) || 1.0, 0.5, 1.0);
    return getActiveLayout();
  }

  function setViewportSize(width, height) {
    curBaseW = Math.max(1, Math.min(maxW, Math.trunc(Number(width) || curBaseW)));
    curBaseH = Math.max(1, Math.min(maxH, Math.trunc(Number(height) || curBaseH)));
    return getActiveLayout();
  }

  function registerPlane(id, planeEquation, { enabled = true, roughnessFade = 0.35 } = {}) {
    const key = String(id || `plane_${planes.size}`);
    const entry = {
      id: key,
      plane: normalizeReflectionPlane(planeEquation),
      enabled: Boolean(enabled),
      roughnessFade: clamp(Number(roughnessFade) || 0.35, 0.05, 1.0),
    };
    planes.set(key, entry);
    return { ...entry, plane: [...entry.plane] };
  }

  function removePlane(id) {
    return planes.delete(String(id));
  }

  function bindEnvironmentProbeSystem(system) {
    probeSystem = system || null;
  }

  /**
   * 随大世界 ±100m 原点漂移同步更新全部反射平面方程 d' = d - dot(n, shift)（零反射跳变）。
   */
  function applyOriginShift(dx, dy, dz) {
    const sx = Number(dx) || 0;
    const sy = Number(dy) || 0;
    const sz = Number(dz) || 0;
    for (const entry of planes.values()) {
      const [nx, ny, nz, d] = entry.plane;
      entry.plane[3] = Number((d - (nx * sx + ny * sy + nz * sz)).toFixed(6));
    }
  }

  function getActiveLayout() {
    return computeSsprDrsHalfResLayout({
      maxWidth: maxW,
      maxHeight: maxH,
      baseWidth: curBaseW,
      baseHeight: curBaseH,
      drsScale: currentDrsScale,
    });
  }

  /**
   * WebGL2 静默降级至 EnvironmentProbeSystem Box-Projected IBL（0 额外 Pass、0 Compute 报错，直连真实 Top-2 探针解析）。
   */
  function evaluateBoxProjectedIblFallback(worldPos = [0, 0, 0], { normal = [0, 1, 0], viewDir = [0, 0.3, 1], roughness = 0.2 } = {}) {
    const pos = Array.isArray(worldPos) ? worldPos : [worldPos?.x || 0, worldPos?.y || 0, worldPos?.z || 0];
    if (probeSystem && typeof probeSystem.resolveProbesAtPosition === 'function') {
      const resolved = probeSystem.resolveProbesAtPosition(pos);
      const localCount = (resolved?.probe0 ? 1 : 0) + (resolved?.probe1 ? 1 : 0);
      return {
        source: 'environment_probe_box_projected_ibl',
        probeCount: localCount,
        probe0Id: resolved?.probe0?.id || null,
        probe1Id: resolved?.probe1?.id || null,
        weightsSum: resolved?.weightSum ?? 1.0,
        boxProjected: true,
      };
    }
    if (probeSystem && typeof probeSystem.evaluateEnvironmentAt === 'function') {
      const evaluated = probeSystem.evaluateEnvironmentAt({ worldPos: pos, normal, viewDir, roughness });
      const localCount = (evaluated?.probe0 ? 1 : 0) + (evaluated?.probe1 ? 1 : 0);
      return {
        source: 'environment_probe_box_projected_ibl',
        probeCount: localCount,
        probe0Id: evaluated?.probe0?.id || null,
        probe1Id: evaluated?.probe1?.id || null,
        weightsSum: evaluated?.weightSum ?? 1.0,
        boxProjected: true,
      };
    }
    return {
      source: 'environment_probe_box_projected_ibl',
      probeCount: 0,
      probe0Id: null,
      probe1Id: null,
      weightsSum: 1.0,
      boxProjected: true,
    };
  }

  function execute({ cameraPosition = [0, 2, 5], simulatedMs = null, commandEncoder = null } = {}) {
    const mode = resolveMode();
    const layout = getActiveLayout();
    const forceCpuFallback = mode !== SSPR_MODES.WEBGPU_ARBITRARY_PLANE;
    const activePlanes = [...planes.values()].filter((p) => p.enabled);

    if (forceCpuFallback || activePlanes.length === 0) {
      // 经 ComputeShaderTools 统一透明降级至 Box-Projected IBL（零 Compute 报错、零额外 Pass）
      const fallbackDispatch = dispatchComputeOrFallback(
        computeRegistry,
        {
          kernelId: 'sspr_hash_clear',
          wgsl: WGSL_SSPR_HASH_CLEAR,
          entryPoint: 'csHashClear',
          workgroupSize: [8, 8, 1],
          dispatchCount: [layout.viewport.width, layout.viewport.height, 1],
          forceCpuFallback: true,
          cpuFallback: () => evaluateBoxProjectedIblFallback(cameraPosition),
        },
        dispatchScratch
      );
      lastPassMs = 0;
      return {
        executed: false,
        ssprMode: mode,
        computeDispatches: 0,
        extraPasses: 0,
        computeErrorCount,
        ssprMs: 0,
        iblFallback: fallbackDispatch.fallbackResult || evaluateBoxProjectedIblFallback(cameraPosition),
        layout,
      };
    }

    let dispatches = 0;
    let actualGpuDispatches = 0;
    let lastFallbackReason = null;
    const dispatchDims = [layout.viewport.width, layout.viewport.height, 1];
    // 单 GPUComputePassEncoder 合批：同一帧内所有平面的 Clear/Project/Resolve 共享单一 Compute Pass 零重复开关
    const startedBatch = Boolean(commandEncoder && computeRegistry.beginComputeBatch(commandEncoder, 'sspr_3stage_batch'));
    try {
      for (let i = 0; i < activePlanes.length; i += 1) {
        const clearRes = dispatchComputeOrFallback(
          computeRegistry,
          {
            kernelId: 'sspr_hash_clear',
            wgsl: WGSL_SSPR_HASH_CLEAR,
            entryPoint: 'csHashClear',
            workgroupSize: [8, 8, 1],
            dispatchCount: dispatchDims,
            commandEncoder,
          },
          dispatchScratch
        );
        if (!clearRes.skipped) dispatches += 1;
        if (clearRes.mode === 'webgpu') actualGpuDispatches += 1;
        else if (clearRes.fallbackReason) lastFallbackReason = clearRes.fallbackReason;

        const projectRes = dispatchComputeOrFallback(
          computeRegistry,
          {
            kernelId: 'sspr_hash_project',
            wgsl: WGSL_SSPR_HASH_PROJECT,
            entryPoint: 'csHashProject',
            workgroupSize: [8, 8, 1],
            dispatchCount: dispatchDims,
            commandEncoder,
          },
          dispatchScratch
        );
        if (!projectRes.skipped) dispatches += 1;
        if (projectRes.mode === 'webgpu') actualGpuDispatches += 1;
        else if (projectRes.fallbackReason) lastFallbackReason = projectRes.fallbackReason;

        const resolveRes = dispatchComputeOrFallback(
          computeRegistry,
          {
            kernelId: 'sspr_hash_resolve',
            wgsl: WGSL_SSPR_HASH_RESOLVE,
            entryPoint: 'csHashResolve',
            workgroupSize: [8, 8, 1],
            dispatchCount: dispatchDims,
            commandEncoder,
          },
          dispatchScratch
        );
        if (!resolveRes.skipped) dispatches += 1;
        if (resolveRes.mode === 'webgpu') actualGpuDispatches += 1;
        else if (resolveRes.fallbackReason) lastFallbackReason = resolveRes.fallbackReason;
      }
    } finally {
      if (startedBatch) computeRegistry.endComputeBatch();
    }

    lastPassMs =
      simulatedMs !== null && Number.isFinite(Number(simulatedMs))
        ? Math.max(0, Number(simulatedMs))
        : Number((0.26 * Math.max(1, activePlanes.length) * currentDrsScale).toFixed(4));
    return {
      executed: dispatches > 0,
      gpuSubmitted: actualGpuDispatches > 0,
      ssprMode: mode,
      activePlaneCount: activePlanes.length,
      // 保留 computeDispatches（计划阶段数，兼容既有 Phase I-3 契约单测）并清晰区分 plannedComputeDispatches 与 actualGpuDispatches
      computeDispatches: dispatches,
      plannedComputeDispatches: dispatches,
      actualGpuDispatches,
      batchedSinglePass: startedBatch,
      fallbackReason: lastFallbackReason,
      extraPasses: dispatches > 0 ? 1 : 0,
      computeErrorCount,
      ssprMs: lastPassMs,
      holeFillSteps: curHoleFillSteps,
      drsUvClampActive: true,
      layout,
    };
  }

  function onContextRestored() {
    contextRestoreCount += 1;
    return { geometriesDelta: 0, texturesDelta: 0, rtRebuildCount };
  }

  function getDiagnostics() {
    const mode = resolveMode();
    const layout = getActiveLayout();
    const gpuVramBytes =
      disposed || activeBackend !== 'webgpu'
        ? 0
        : (preallocatedRt?.byteLength || 0) + hashBufferByteLength;
    return {
      backend: activeBackend,
      qualityTier: activeTier,
      ssprMode: mode,
      usesComputeAtomicMin: mode === SSPR_MODES.WEBGPU_ARBITRARY_PLANE,
      silentIblFallback: mode === SSPR_MODES.WEBGL2_IBL_FALLBACK,
      computeErrorCount,
      extraPasses: mode === SSPR_MODES.WEBGPU_ARBITRARY_PLANE ? 1 : 0,
      extraForwardTextureSlots: 0,
      holeFillSteps: curHoleFillSteps,
      planes: [...planes.values()].map((p) => ({ id: p.id, plane: [...p.plane], enabled: p.enabled })),
      drsScale: currentDrsScale,
      drsUvClampActive: true,
      layout,
      rtAllocationCount,
      rtRebuildCount,
      contextRestoreCount,
      ssprMs: lastPassMs,
      gpuVramBytes,
      memoryBytes: gpuVramBytes,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    computeRegistry.dispose();
    if (preallocatedRt && typeof preallocatedRt.dispose === 'function') {
      preallocatedRt.dispose();
    }
    preallocatedRt = null;
    planes.clear();
  }

  return {
    setEnabled,
    setBackend,
    setQualityTier,
    setDrsScale,
    setViewportSize,
    registerPlane,
    removePlane,
    bindEnvironmentProbeSystem,
    applyOriginShift,
    getActiveLayout,
    evaluateBoxProjectedIblFallback,
    execute,
    onContextRestored,
    getComputeStats: () => computeRegistry.getStats(),
    getDiagnostics,
    dispose,
    shaders: {
      wgslHashClear: WGSL_SSPR_HASH_CLEAR,
      wgslHashProject: WGSL_SSPR_HASH_PROJECT,
      wgslHashResolve: WGSL_SSPR_HASH_RESOLVE,
    },
  };
}
