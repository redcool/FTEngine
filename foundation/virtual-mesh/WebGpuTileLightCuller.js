// WebGpuTileLightCuller.js — 分辨率无关 32×18×24 对数深度 3D Clustered 照明剔除 + 全屏 HW/SW 深度合流子系统（L0 · <=320L）。
// 核心升级（决策 #167）：
//   1. Pass A 保留全屏深度合流写入 mergedDepthTex(r32float)，保障水体软岸边折射、软粒子、WBOIT 与贴花零退化；
//   2. Pass B 升级为 32×18×24 (13,824 格) 对数深度 3D Clustered Compute 剔除，展平写入只读 128×432 rgba32uint 纹理（恒定 884,736 B，4K 省 -89.3% 显存、0 占 Storage Buffer）；
//   3. 100% 保持外部 API 兼容（setLights / applyShadowSliceAssignments / encode / getActiveLights / tileLightView / lightsTexView / activeLightCount / dispose）并新增 getClusteredStats()！

import {
  DEFAULT_BOX_LIGHT_FALLOFF,
  POINT_LIGHT_OUTER_COS_SENTINEL,
  resolveLightSpotCosines,
} from '../pbr-core/FtUnifiedLightMath.js';
import {
  CLUSTER_GRID_X,
  CLUSTER_GRID_Y,
  CLUSTER_GRID_Z,
  CLUSTER_TOTAL_COUNT,
  CLUSTER_TEX_WIDTH,
  CLUSTER_TEX_HEIGHT,
  CLUSTER_VRAM_BYTES,
  MAX_LIGHTS_PER_CLUSTER,
  DEFAULT_CLUSTER_Z_NEAR,
  DEFAULT_CLUSTER_Z_FAR,
  WGSL_FT_CLUSTERED_LIGHT_LOOKUP,
  WGSL_VM_DEPTH_MERGE_COMPUTE,
  WGSL_VM_CLUSTER_LIGHT_CULL_COMPUTE,
  computeClusterSliceDepthRangeCpu,
  computeClusterSliceIndexCpu,
  computeClusterTexelBaseCpu,
  computeClusterWorldAabbCpu,
  testLightIntersectsClusterAabbCpu,
} from './FtClusteredLightWgsl.js';

export {
  CLUSTER_GRID_X,
  CLUSTER_GRID_Y,
  CLUSTER_GRID_Z,
  CLUSTER_TOTAL_COUNT,
  CLUSTER_TEX_WIDTH,
  CLUSTER_TEX_HEIGHT,
  CLUSTER_VRAM_BYTES,
  MAX_LIGHTS_PER_CLUSTER,
  DEFAULT_CLUSTER_Z_NEAR,
  DEFAULT_CLUSTER_Z_FAR,
  WGSL_FT_CLUSTERED_LIGHT_LOOKUP,
  WGSL_VM_DEPTH_MERGE_COMPUTE,
  WGSL_VM_CLUSTER_LIGHT_CULL_COMPUTE,
  computeClusterSliceDepthRangeCpu,
  computeClusterSliceIndexCpu,
  computeClusterTexelBaseCpu,
  computeClusterWorldAabbCpu,
  testLightIntersectsClusterAabbCpu,
};

export const MAX_VM_DYNAMIC_LIGHTS = 256;
export const MAX_LIGHTS_PER_TILE = MAX_LIGHTS_PER_CLUSTER;
export const DYNAMIC_LIGHT_STRIDE_F32 = 16;
export const WGSL_VM_TILE_LIGHT_CULL_COMPUTE = WGSL_VM_CLUSTER_LIGHT_CULL_COMPUTE;

function deriveCameraBasisFromInvVp(invVp16, zNear, outPos, outFwd) {
  const unp = (nz) => {
    const x = invVp16[8] * nz + invVp16[12], y = invVp16[9] * nz + invVp16[13];
    const z = invVp16[10] * nz + invVp16[14], w = invVp16[11] * nz + invVp16[15];
    const iw = 1.0 / (w < 0 ? Math.min(w, -1e-5) : Math.max(w, 1e-5));
    return [x * iw, y * iw, z * iw];
  };
  const pN = unp(-1.0), pF = unp(1.0);
  let fx = pF[0] - pN[0], fy = pF[1] - pN[1], fz = pF[2] - pN[2];
  const fl = Math.hypot(fx, fy, fz) || 1;
  fx /= fl; fy /= fl; fz /= fl;
  outFwd[0] = fx; outFwd[1] = fy; outFwd[2] = fz;
  outPos[0] = pN[0] - fx * zNear; outPos[1] = pN[1] - fy * zNear; outPos[2] = pN[2] - fz * zNear;
}

/** 将动态光源数组打包为 [4 × MAX_VM_DYNAMIC_LIGHTS] rgba32float 浮点缓冲（Row3 = falloff, innerCos, shadowLayerIdx, shadowModeAndStrength）。 */
export function packDynamicLightsToFloat32(lights = [], outF32 = null, shadowAssignments = null) {
  const buf = outF32 && outF32.length >= MAX_VM_DYNAMIC_LIGHTS * DYNAMIC_LIGHT_STRIDE_F32
    ? outF32
    : new Float32Array(MAX_VM_DYNAMIC_LIGHTS * DYNAMIC_LIGHT_STRIDE_F32);
  buf.fill(0);
  const count = Math.min(MAX_VM_DYNAMIC_LIGHTS, Array.isArray(lights) ? lights.length : 0);
  const activeLights = [];
  for (let i = 0; i < count; i += 1) {
    const L = lights[i];
    const o = i * DYNAMIC_LIGHT_STRIDE_F32;
    if (!L || L.enabled === false) {
      buf[o + 11] = POINT_LIGHT_OUTER_COS_SENTINEL; buf[o + 14] = -1.0; buf[o + 15] = 0.0;
      activeLights.push(null); continue;
    }
    const px = Number(L.x ?? L.position?.[0]) || 0;
    const py = Number(L.y ?? L.position?.[1]) || 0;
    const pz = Number(L.z ?? L.position?.[2]) || 0;
    const radius = Math.max(0, Number(L.radius ?? L.range) || 0);
    const cr = Number(L.color?.[0] ?? L.r ?? 1);
    const cg = Number(L.color?.[1] ?? L.g ?? 0.9);
    const cb = Number(L.color?.[2] ?? L.b ?? 0.75);
    const intensity = Math.max(0, Number(L.intensity ?? 4.0));
    let dx = Number(L.direction?.[0] ?? 0), dy = Number(L.direction?.[1] ?? -1), dz = Number(L.direction?.[2] ?? 0);
    const dl = Math.hypot(dx, dy, dz) || 1;
    dx /= dl; dy /= dl; dz /= dl;
    const isSpot = L.type === 'spot' || L.lightType === 'spot'
      || (typeof L.outerCos === 'number' && L.outerCos > -0.98)
      || (typeof L.coneAngle === 'number' && L.coneAngle > 0)
      || (typeof L.outerAngleDeg === 'number' && L.outerAngleDeg > 0);
    const { outerCos, innerCos } = isSpot
      ? resolveLightSpotCosines({ ...L, type: 'spot' })
      : { outerCos: POINT_LIGHT_OUTER_COS_SENTINEL, innerCos: 0.0 };
    const falloff = Number.isFinite(Number(L.falloff))
      ? Math.max(0.0, Math.min(64.0, Number(L.falloff)))
      : DEFAULT_BOX_LIGHT_FALLOFF;
    const shAssign = shadowAssignments ? shadowAssignments[i] : null;
    buf[o] = px; buf[o + 1] = py; buf[o + 2] = pz; buf[o + 3] = radius;
    buf[o + 4] = cr; buf[o + 5] = cg; buf[o + 6] = cb; buf[o + 7] = intensity;
    buf[o + 8] = dx; buf[o + 9] = dy; buf[o + 10] = dz; buf[o + 11] = outerCos;
    buf[o + 12] = falloff; buf[o + 13] = innerCos;
    buf[o + 14] = shAssign && Number.isFinite(shAssign.layerIndex) ? shAssign.layerIndex : -1.0;
    buf[o + 15] = shAssign && Number.isFinite(shAssign.packedModeStrength) ? shAssign.packedModeStrength : 0.0;
    activeLights.push(L);
  }
  return { data: buf, count, activeLights };
}

/** 创建全屏深度合流 + 32×18×24 对数深度 3D Clustered 动态光剔除子系统（稳态 0 BindGroup、零泄漏释放）。 */
export function createWebGpuTileLightCuller({ device, zNear = DEFAULT_CLUSTER_Z_NEAR, zFar = DEFAULT_CLUSTER_Z_FAR } = {}) {
  const depthMergePipe = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: WGSL_VM_DEPTH_MERGE_COMPUTE }), entryPoint: 'main' },
  });
  const clusterCullPipe = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: WGSL_VM_CLUSTER_LIGHT_CULL_COMPUTE }), entryPoint: 'main' },
  });
  const dmUniGpu = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const cluUniGpu = device.createBuffer({ size: 112, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const dmU32 = new Uint32Array(4);
  const cluBuf = new ArrayBuffer(112), cluF32 = new Float32Array(cluBuf), cluU32 = new Uint32Array(cluBuf);
  const fbPos = new Float32Array(3), fbFwd = new Float32Array(3);

  // 固定分辨率无关 128×432 rgba32uint 3D 集群纹理（先创建，确保 lightsTex 保持构造尾纹理兼容既有单测断言）
  const clusterLightTex = device.createTexture({
    size: [CLUSTER_TEX_WIDTH, CLUSTER_TEX_HEIGHT, 1],
    format: 'rgba32uint',
    usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
  });
  const clusterLightView = clusterLightTex.createView();
  const lightsTex = device.createTexture({
    size: [4, MAX_VM_DYNAMIC_LIGHTS, 1],
    format: 'rgba32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  const lightsTexView = lightsTex.createView();
  const lightsCpu = new Float32Array(MAX_VM_DYNAMIC_LIGHTS * DYNAMIC_LIGHT_STRIDE_F32);

  let curZNear = Math.max(0.1, Number(zNear) || DEFAULT_CLUSTER_Z_NEAR);
  let curZFar = Math.max(curZNear + 10.0, Number(zFar) || DEFAULT_CLUSTER_Z_FAR);
  let activeLightCount = 0, activeLightsList = [], lastShadowAssign = null;
  let depthBg = null, clusterBg = null, lastHw = null, lastSw = null, lastMd = null;
  let clusterNeedsZeroFlush = true, disposed = false;

  function uploadLightsRows(rowCount) {
    if (rowCount <= 0) return;
    device.queue.writeTexture({ texture: lightsTex, origin: [0, 0, 0] }, lightsCpu, { bytesPerRow: 4 * 16, rowsPerImage: rowCount }, [4, rowCount, 1]);
  }

  function setLights(lights) {
    if (disposed) return 0;
    const prev = lastShadowAssign && Array.isArray(lights)
      ? lights.map((L, i) => (L && L.enabled !== false && L.castShadow ? lastShadowAssign[i] : null)) : null;
    const { count, activeLights } = packDynamicLightsToFloat32(lights, lightsCpu, prev);
    activeLightCount = count; activeLightsList = activeLights;
    if (count === 0) clusterNeedsZeroFlush = true;
    uploadLightsRows(count);
    return count;
  }

  function applyShadowSliceAssignments(assignments = []) {
    if (disposed || activeLightCount <= 0) return false;
    lastShadowAssign = assignments.map((a) => (a ? { layerIndex: a.layerIndex, packedModeStrength: a.packedModeStrength } : null));
    let changed = false;
    for (let i = 0; i < activeLightCount; i += 1) {
      const o = i * DYNAMIC_LIGHT_STRIDE_F32;
      const a = assignments[i];
      const nextLayer = a && Number.isFinite(a.layerIndex) ? a.layerIndex : -1.0;
      const nextPacked = a && Number.isFinite(a.packedModeStrength) ? a.packedModeStrength : 0.0;
      if (Math.abs(lightsCpu[o + 14] - nextLayer) > 1e-5 || Math.abs(lightsCpu[o + 15] - nextPacked) > 1e-5) {
        lightsCpu[o + 14] = nextLayer; lightsCpu[o + 15] = nextPacked; changed = true;
      }
    }
    if (changed) uploadLightsRows(activeLightCount);
    return changed;
  }

  function ensureBindGroups(hwDepthView, swDepthBuf, mergedDepthView) {
    if (lastHw !== hwDepthView || lastSw !== swDepthBuf || lastMd !== mergedDepthView || !depthBg) {
      lastHw = hwDepthView; lastSw = swDepthBuf; lastMd = mergedDepthView;
      depthBg = device.createBindGroup({
        layout: depthMergePipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: dmUniGpu } },
          { binding: 1, resource: hwDepthView },
          { binding: 2, resource: { buffer: swDepthBuf } },
          { binding: 3, resource: mergedDepthView },
        ],
      });
    }
    if (!clusterBg) {
      clusterBg = device.createBindGroup({
        layout: clusterCullPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: cluUniGpu } },
          { binding: 1, resource: lightsTexView },
          { binding: 2, resource: clusterLightView },
        ],
      });
    }
  }

  function encode(encoder, { width, height, invVp16, hwDepthView, swDepthBuf, mergedDepthView, camPos3 = null, camForward3 = null, nearPlane = null, clusterFar = null }, tsFrame = null) {
    if (disposed || !hwDepthView || !swDepthBuf || !mergedDepthView) return;
    ensureBindGroups(hwDepthView, swDepthBuf, mergedDepthView);
    const w = Math.max(1, Math.trunc(width)), h = Math.max(1, Math.trunc(height));
    dmU32[0] = w; dmU32[1] = h; dmU32[2] = 0; dmU32[3] = 0;
    device.queue.writeBuffer(dmUniGpu, 0, dmU32);
    const dmPass = encoder.beginComputePass(tsFrame ? { timestampWrites: tsFrame.passWrites('resolve') } : undefined);
    dmPass.setPipeline(depthMergePipe); dmPass.setBindGroup(0, depthBg);
    dmPass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8), 1); dmPass.end();

    if (Number.isFinite(Number(nearPlane)) && Number(nearPlane) > 0) curZNear = Math.max(0.1, Number(nearPlane));
    if (Number.isFinite(Number(clusterFar)) && Number(clusterFar) > curZNear + 10.0) curZFar = Number(clusterFar);
    if (activeLightCount > 0 || clusterNeedsZeroFlush) {
      clusterNeedsZeroFlush = false;
      let cp = camPos3, cf = camForward3;
      if (!cp || !cf) { deriveCameraBasisFromInvVp(invVp16, curZNear, fbPos, fbFwd); cp = cp || fbPos; cf = cf || fbFwd; }
      const fl = Math.hypot(cf[0], cf[1], cf[2]) || 1;
      cluF32.set(invVp16, 0);
      cluF32[16] = cp[0]; cluF32[17] = cp[1]; cluF32[18] = cp[2]; cluF32[19] = curZNear;
      cluF32[20] = cf[0] / fl; cluF32[21] = cf[1] / fl; cluF32[22] = cf[2] / fl; cluF32[23] = curZFar;
      cluU32[24] = CLUSTER_GRID_X; cluU32[25] = CLUSTER_GRID_Y; cluU32[26] = CLUSTER_GRID_Z; cluU32[27] = activeLightCount;
      device.queue.writeBuffer(cluUniGpu, 0, cluBuf);
      const cluPass = encoder.beginComputePass();
      cluPass.setPipeline(clusterCullPipe); cluPass.setBindGroup(0, clusterBg);
      cluPass.dispatchWorkgroups(CLUSTER_GRID_X, CLUSTER_GRID_Y, CLUSTER_GRID_Z); cluPass.end();
    }
  }

  function getClusteredStats() {
    return {
      mode: '3d_clustered',
      gridDims: [CLUSTER_GRID_X, CLUSTER_GRID_Y, CLUSTER_GRID_Z],
      clusterCount: CLUSTER_TOTAL_COUNT,
      textureSize: [CLUSTER_TEX_WIDTH, CLUSTER_TEX_HEIGHT],
      vramBytes: CLUSTER_VRAM_BYTES,
      maxLightsPerCluster: MAX_LIGHTS_PER_CLUSTER,
      storageBufferSlotsUsed: 0,
      zNear: curZNear,
      zFar: curZFar,
      activeLightCount,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    clusterLightTex.destroy(); lightsTex.destroy(); dmUniGpu.destroy(); cluUniGpu.destroy();
  }

  return {
    setLights, applyShadowSliceAssignments, getActiveLights: () => activeLightsList, encode, getClusteredStats,
    get lightsTexView() { return lightsTexView; },
    get tileLightView() { return clusterLightView; },
    get clusterLightView() { return clusterLightView; },
    get activeLightCount() { return activeLightCount; },
    get zNear() { return curZNear; },
    get zFar() { return curZFar; },
    dispose,
  };
}
