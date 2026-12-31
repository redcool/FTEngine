// WebGpuOceanFftCompute.js — FTWater 2.0 WebGPU 3 级联 JONSWAP 频谱与 2D Stockham Butterfly IFFT 计算管线（决策 #136 Wave 2 · <=360L）。
// 核心契约：
//   1. 片上 Workgroup Shared Memory 2D Stockham Auto-Sort Butterfly IFFT（支持 128² 与 256²，严格统一控制流 workgroupBarrier）；
//   2. 3 级联非谐波覆盖（[14m, 58m, 240m]），输出 3 层连续 Displacement(XYZ)+Foam 与 NormalSlope(RG)+Crest(B)+Foam(A) texture_2d_array<f32>；
//   3. 0 每帧对象分配，4 轮创建/销毁显存 +0/+0。

import {
  createComputeKernelRegistry,
  dispatchComputeOrFallback,
} from '../common/ComputeShaderTools.js';
import {
  DEFAULT_OCEAN_FFT_CASCADES,
  evaluateJonswapDirectionalSpectrum,
  buildJonswapInitialSpectrumCpu,
  stockhamFft1dCpu,
  evaluateOceanFftCascadeCpu,
} from './OceanJonswapStockhamMath.js';
export { WGSL_OCEAN_PERSISTENT_FOAM_COMPUTE } from './FtWaterCrestFftUpgrades.js';

export {
  DEFAULT_OCEAN_FFT_CASCADES,
  evaluateJonswapDirectionalSpectrum,
  buildJonswapInitialSpectrumCpu,
  stockhamFft1dCpu,
  evaluateOceanFftCascadeCpu,
};

export const WGSL_OCEAN_FFT_STOCKHAM_COMPUTE = /* wgsl */ `
struct OceanFftUniforms {
  res: u32,
  halfRes: u32,
  log2Res: u32,
  cascadeCount: u32,
  timeSec: f32,
  choppiness: f32,
  foamThreshold: f32,
  foamIntensity: f32,
  cascadeLengths: vec4<f32>,
};

@group(0) @binding(0) var<uniform> uFft: OceanFftUniforms;
@group(0) @binding(1) var<storage, read> h0Buf: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> fftSrc: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> fftDst: array<vec4<f32>>;

var<workgroup> wgData: array<vec4<f32>, 256>;

fn runStockhamButterflyShared(tid: u32) {
  for (var s: u32 = 0u; s < 8u; s = s + 1u) {
    let isActive = (s < uFft.log2Res) && (tid < uFft.halfRes);
    var out0 = vec4<f32>(0.0);
    var out1 = vec4<f32>(0.0);
    var j0: u32 = 0u;
    var j1: u32 = 0u;
    if (isActive) {
      let m = 1u << s;
      let q = tid >> s;
      let r = tid & (m - 1u);
      let a = wgData[tid];
      let b = wgData[tid + uFft.halfRes];
      let ang = 3.14159265359 * f32(r) / f32(m);
      let c = cos(ang);
      let sn = sin(ang);
      let wb = vec4<f32>(b.x * c - b.y * sn, b.x * sn + b.y * c, b.z * c - b.w * sn, b.z * sn + b.w * c);
      out0 = a + wb;
      out1 = a - wb;
      j0 = (q << (s + 1u)) + r;
      j1 = j0 + m;
    }
    workgroupBarrier();
    if (isActive) {
      wgData[j0] = out0;
      wgData[j1] = out1;
    }
    workgroupBarrier();
  }
}

@compute @workgroup_size(16, 16, 1)
fn csEvolveSpectrum(@builtin(global_invocation_id) gid: vec3<u32>) {
  let N = uFft.res;
  if (gid.x >= N || gid.y >= N || gid.z >= uFft.cascadeCount) { return; }
  let L = uFft.cascadeLengths[gid.z];
  let dk = 6.28318530718 / max(1.0, L);
  let mx = select(i32(gid.x) - i32(N), i32(gid.x), gid.x <= uFft.halfRes);
  let my = select(i32(gid.y) - i32(N), i32(gid.y), gid.y <= uFft.halfRes);
  let kx = f32(mx) * dk;
  let kz = f32(my) * dk;
  let kLen = sqrt(kx * kx + kz * kz);
  let flatIdx = (gid.z * N + gid.y) * N + gid.x;
  if (kLen < 1e-6 || gid.x == uFft.halfRes || gid.y == uFft.halfRes) {
    fftDst[flatIdx] = vec4<f32>(0.0);
    return;
  }
  let h0 = h0Buf[flatIdx];
  let depthH = uFft.cascadeLengths.w;
  let dispTan = select(1.0, tanh(min(18.0, kLen * depthH)), depthH > 0.05);
  let w = sqrt(9.81 * kLen * dispTan) * uFft.timeSec;
  let c = cos(w);
  let s = sin(w);
  let hRe = (h0.x * c - h0.y * s) + (h0.z * c + h0.w * s);
  let hIm = (h0.x * s + h0.y * c) + (-h0.z * s + h0.w * c);
  let invK = uFft.choppiness / kLen;
  let dxRe = -(kx * invK) * hIm;
  let dxIm = (kx * invK) * hRe;
  let dzRe = -(kz * invK) * hIm;
  let dzIm = (kz * invK) * hRe;
  fftDst[flatIdx] = vec4<f32>(hRe - dxIm, hIm + dxRe, dzRe, dzIm);
}

@compute @workgroup_size(256, 1, 1)
fn csStockhamHorizontal(@builtin(local_invocation_id) lid: vec3<u32>, @builtin(workgroup_id) wid: vec3<u32>) {
  let N = uFft.res;
  let tid = lid.x;
  let rowBase = (wid.z * N + wid.y) * N;
  if (tid < N && wid.y < N && wid.z < uFft.cascadeCount) {
    wgData[tid] = fftSrc[rowBase + tid];
  }
  workgroupBarrier();
  runStockhamButterflyShared(tid);
  if (tid < N && wid.y < N && wid.z < uFft.cascadeCount) {
    fftDst[rowBase + tid] = wgData[tid];
  }
}

@compute @workgroup_size(256, 1, 1)
fn csStockhamVertical(@builtin(local_invocation_id) lid: vec3<u32>, @builtin(workgroup_id) wid: vec3<u32>) {
  let N = uFft.res;
  let tid = lid.x;
  let sliceBase = wid.z * N * N;
  if (tid < N && wid.y < N && wid.z < uFft.cascadeCount) {
    wgData[tid] = fftSrc[sliceBase + tid * N + wid.y];
  }
  workgroupBarrier();
  runStockhamButterflyShared(tid);
  if (tid < N && wid.y < N && wid.z < uFft.cascadeCount) {
    fftDst[sliceBase + tid * N + wid.y] = wgData[tid];
  }
}
`;

export const WGSL_OCEAN_FFT_ASSEMBLE_COMPUTE = /* wgsl */ `
struct OceanFftUniforms {
  res: u32,
  halfRes: u32,
  log2Res: u32,
  cascadeCount: u32,
  timeSec: f32,
  choppiness: f32,
  foamThreshold: f32,
  foamIntensity: f32,
  cascadeLengths: vec4<f32>,
};

@group(0) @binding(0) var<uniform> uFft: OceanFftUniforms;
@group(0) @binding(1) var<storage, read> spatialBuf: array<vec4<f32>>;
@group(0) @binding(2) var outDispFoam: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(3) var outNormSlope: texture_storage_2d_array<rgba16float, write>;

fn readDisp(c: u32, x: u32, y: u32, N: u32) -> vec3<f32> {
  let v = spatialBuf[(c * N + y) * N + x];
  return vec3<f32>(v.y, v.x, v.z);
}

@compute @workgroup_size(8, 8, 1)
fn csAssembleOceanArrays(@builtin(global_invocation_id) gid: vec3<u32>) {
  let N = uFft.res;
  if (gid.x >= N || gid.y >= N || gid.z >= uFft.cascadeCount) { return; }
  let L = max(1.0, uFft.cascadeLengths[gid.z]);
  let inv2Step = 0.5 / (L / f32(N));
  let xm = (gid.x + N - 1u) % N;
  let xp = (gid.x + 1u) % N;
  let ym = (gid.y + N - 1u) % N;
  let yp = (gid.y + 1u) % N;

  let dc = readDisp(gid.z, gid.x, gid.y, N);
  let dxm = readDisp(gid.z, xm, gid.y, N);
  let dxp = readDisp(gid.z, xp, gid.y, N);
  let dym = readDisp(gid.z, gid.x, ym, N);
  let dyp = readDisp(gid.z, gid.x, yp, N);

  let step2 = (2.0 * L) / f32(N);
  let tx = vec3<f32>(step2 + dxp.x - dxm.x, dxp.y - dxm.y, dxp.z - dxm.z);
  let tz = vec3<f32>(dyp.x - dym.x, dyp.y - dym.y, step2 + dyp.z - dym.z);
  let nCross = cross(tz, tx);
  let safeNy = max(0.22 * step2 * step2, abs(nCross.y));
  let slopeX = -nCross.x / safeNy;
  let slopeZ = -nCross.z / safeNy;
  let jxx = 1.0 + (dxp.x - dxm.x) * inv2Step;
  let jzz = 1.0 + (dyp.z - dym.z) * inv2Step;
  let jxz = (dyp.x - dym.x) * inv2Step;
  let jzx = (dxp.z - dxm.z) * inv2Step;
  let jac = jxx * jzz - jxz * jzx;
  let foam = clamp((uFft.foamThreshold - jac) * uFft.foamIntensity, 0.0, 1.0);

  let coord = vec2<i32>(i32(gid.x), i32(gid.y));
  let layer = i32(gid.z);
  textureStore(outDispFoam, coord, layer, vec4<f32>(dc.x, dc.y, dc.z, foam));
  textureStore(outNormSlope, coord, layer, vec4<f32>(slopeX, slopeZ, dc.y, foam));
}
`;

/** 创建原生 WebGPU 3 级联 JONSWAP Stockham Butterfly IFFT 计算引擎（0 每帧分配，4 轮销毁 +0/+0）。 */
export function createWebGpuOceanFftCompute(device, options = {}) {
  if (!device) throw new Error('createWebGpuOceanFftCompute 需要有效的 GPUDevice');
  let spec = buildJonswapInitialSpectrumCpu(options);
  let choppiness = Number.isFinite(Number(options.choppiness)) ? Number(options.choppiness) : 1.15;
  let foamThreshold = Number.isFinite(Number(options.foamThreshold)) ? Number(options.foamThreshold) : 0.78;
  let foamIntensity = Number.isFinite(Number(options.foamIntensity)) ? Number(options.foamIntensity) : 1.65;
  let waterDepthMeters = Number.isFinite(Number(options.waterDepthMeters)) ? Math.max(0, Number(options.waterDepthMeters)) : 0;
  let dispatchCount = 0;
  let disposed = false;

  const uBuf = device.createBuffer({ size: 48, usage: 0x0040 | 0x0008 });
  const uU32 = new Uint32Array(12);
  const uF32 = new Float32Array(uU32.buffer);
  const computeReg = createComputeKernelRegistry(device, { backend: 'webgpu', labelPrefix: 'ftwater2_fft' });
  const scratchDispatch = {};
  const bglStock = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: 4, buffer: { type: 'uniform' } },
      { binding: 1, visibility: 4, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: 4, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: 4, buffer: { type: 'storage' } },
    ],
  });
  const bglAssem = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: 4, buffer: { type: 'uniform' } },
      { binding: 1, visibility: 4, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: 4, storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '2d-array' } },
      { binding: 3, visibility: 4, storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '2d-array' } },
    ],
  });
  const plStock = device.createPipelineLayout({ bindGroupLayouts: [bglStock] });
  const plAssem = device.createPipelineLayout({ bindGroupLayouts: [bglAssem] });
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat' });

  let resState = null;
  function allocateResolutionResources() {
    resState?.h0Gpu?.destroy?.(); resState?.pingGpu?.destroy?.(); resState?.pongGpu?.destroy?.();
    resState?.dispTex?.destroy?.(); resState?.normTex?.destroy?.();
    const N = spec.resolution;
    const byteLen = spec.h0Data.byteLength;
    const h0Gpu = device.createBuffer({ size: byteLen, usage: 0x0080 | 0x0008 });
    const pingGpu = device.createBuffer({ size: byteLen, usage: 0x0080 | 0x0004 });
    const pongGpu = device.createBuffer({ size: byteLen, usage: 0x0080 });
    device.queue.writeBuffer(h0Gpu, 0, spec.h0Data);
    const texDesc = { size: [N, N, 3], format: 'rgba16float', usage: 0x04 | 0x08 | 0x01 };
    const dispTex = device.createTexture(texDesc);
    const normTex = device.createTexture(texDesc);
    const dispView = dispTex.createView({ dimension: '2d-array' });
    const normView = normTex.createView({ dimension: '2d-array' });
    const bgPingWrite = device.createBindGroup({ layout: bglStock, entries: [
      { binding: 0, resource: { buffer: uBuf } }, { binding: 1, resource: { buffer: h0Gpu } },
      { binding: 2, resource: { buffer: pongGpu } }, { binding: 3, resource: { buffer: pingGpu } },
    ] });
    const bgPongWrite = device.createBindGroup({ layout: bglStock, entries: [
      { binding: 0, resource: { buffer: uBuf } }, { binding: 1, resource: { buffer: h0Gpu } },
      { binding: 2, resource: { buffer: pingGpu } }, { binding: 3, resource: { buffer: pongGpu } },
    ] });
    const bgAssemble = device.createBindGroup({ layout: bglAssem, entries: [
      { binding: 0, resource: { buffer: uBuf } }, { binding: 1, resource: { buffer: pingGpu } },
      { binding: 2, resource: dispView }, { binding: 3, resource: normView },
    ] });
    resState = { h0Gpu, pingGpu, pongGpu, dispTex, normTex, dispView, normView, bgPingWrite, bgPongWrite, bgAssemble, vramBytes: byteLen * 3 + N * N * 3 * 8 * 2 };
  }
  allocateResolutionResources();

  function dispatch(commandEncoder, timeSeconds = 0) {
    if (disposed || !commandEncoder) return false;
    const N = spec.resolution;
    uU32[0] = N; uU32[1] = N >> 1; uU32[2] = spec.log2Res; uU32[3] = 3;
    uF32[4] = Number(timeSeconds) || 0; uF32[5] = choppiness; uF32[6] = foamThreshold; uF32[7] = foamIntensity;
    uF32[8] = spec.cascadeLengths[0]; uF32[9] = spec.cascadeLengths[1]; uF32[10] = spec.cascadeLengths[2]; uF32[11] = waterDepthMeters;
    device.queue.writeBuffer(uBuf, 0, uU32);
    computeReg.beginComputeBatch(commandEncoder, 'FTWater2_OceanFFT_3Cascade');
    dispatchComputeOrFallback(computeReg, { kernelId: 'fft_evolve', wgsl: WGSL_OCEAN_FFT_STOCKHAM_COMPUTE, entryPoint: 'csEvolveSpectrum', layout: plStock, bindGroup: resState.bgPingWrite, dispatchCount: [N, N, 3], workgroupSize: [16, 16, 1] }, scratchDispatch);
    dispatchComputeOrFallback(computeReg, { kernelId: 'fft_horiz', wgsl: WGSL_OCEAN_FFT_STOCKHAM_COMPUTE, entryPoint: 'csStockhamHorizontal', layout: plStock, bindGroup: resState.bgPongWrite, dispatchCount: [256, N, 3], workgroupSize: [256, 1, 1] }, scratchDispatch);
    dispatchComputeOrFallback(computeReg, { kernelId: 'fft_vert', wgsl: WGSL_OCEAN_FFT_STOCKHAM_COMPUTE, entryPoint: 'csStockhamVertical', layout: plStock, bindGroup: resState.bgPingWrite, dispatchCount: [256, N, 3], workgroupSize: [256, 1, 1] }, scratchDispatch);
    dispatchComputeOrFallback(computeReg, { kernelId: 'fft_assem', wgsl: WGSL_OCEAN_FFT_ASSEMBLE_COMPUTE, entryPoint: 'csAssembleOceanArrays', layout: plAssem, bindGroup: resState.bgAssemble, dispatchCount: [N, N, 3], workgroupSize: [8, 8, 1] }, scratchDispatch);
    computeReg.endComputeBatch();
    dispatchCount += 1;
    return true;
  }

  function rebuildSpectrum(nextOpts = {}) {
    if (disposed) return;
    const prevN = spec.resolution;
    spec = buildJonswapInitialSpectrumCpu({ ...options, ...nextOpts, resolution: nextOpts.resolution ?? prevN });
    if (spec.resolution !== prevN) allocateResolutionResources();
    else device.queue.writeBuffer(resState.h0Gpu, 0, spec.h0Data);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    computeReg.dispose();
    resState?.h0Gpu?.destroy?.(); resState?.pingGpu?.destroy?.(); resState?.pongGpu?.destroy?.();
    resState?.dispTex?.destroy?.(); resState?.normTex?.destroy?.();
    uBuf?.destroy?.();
    resState = null;
  }

  return {
    dispatch,
    rebuildSpectrum,
    setParams(p = {}) {
      if (Number.isFinite(Number(p.choppiness))) choppiness = Number(p.choppiness);
      if (Number.isFinite(Number(p.foamThreshold))) foamThreshold = Number(p.foamThreshold);
      if (Number.isFinite(Number(p.foamIntensity))) foamIntensity = Number(p.foamIntensity);
      if (Number.isFinite(Number(p.waterDepthMeters))) waterDepthMeters = Math.max(0, Number(p.waterDepthMeters));
    },
    getTextures: () => (resState ? { dispFoamArrayTex: resState.dispTex, dispFoamArrayView: resState.dispView, normalSlopeArrayTex: resState.normTex, normalSlopeArrayView: resState.normView, sampler } : null),
    getSpectrumPack: () => spec,
    getDiagnostics: () => ({ resolution: spec.resolution, cascadeCount: 3, cascadeLengths: [...spec.cascadeLengths], dispatchCount, vramBytes: disposed || !resState ? 0 : resState.vramBytes, disposed }),
    dispose,
  };
}
