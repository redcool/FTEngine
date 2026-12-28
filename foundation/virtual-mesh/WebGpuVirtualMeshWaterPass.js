// WebGpuVirtualMeshWaterPass.js — 基于统一 32-bit 合流场景深度 + HDR A/B Ping-Pong 的 PowerWater 级软岸边折射水体 Pass（零读写竞争、零硬切、前景防穿帮，<=210L）。
// 架构亮点：
//   1. 读取 mergedDepthTex(r32float, max(hwDepth, swDepth)) 与只读 HDR 场景快照 (hdrSrcTex)，写入副 HDR 靶 (hdrDstTex) 后 swap Ping-Pong —— 100% 规避同 RT 读写闪烁；
//   2. Beer-Lambert 水深吸收 + 软岸边渐变 (smoothstep softEdgeMeters) 彻底消灭水面与沙滩/岩石硬切 + 岸边泡沫带；
//   3. 折射前景防穿帮守卫（refractedDepth > waterDepth 时自动退回未扰动 UV，杜绝站在水里的角色腿部/石柱重影穿帮）+ Schlick Fresnel + 多波叠加太阳高光！

import { WGSL_VM_SAMPLE_SCREEN_SPACE_SHADOW_HELPER } from './WebGpuScreenSpaceShadowPass.js';
import { compileWebGpuModuleWithDiagnostics } from '../ft-shader-compiler/FtLiveShaderRegistry.js';

export const WGSL_VM_WATER_PINGPONG_COMPUTE = /* wgsl */ `
struct VmWaterUniforms {
  invViewProj : mat4x4<f32>,
  viewProj : mat4x4<f32>,
  camPosAndLevel : vec4<f32>,   // xyz=camPos, w=waterLevelY
  sunDirAndTime : vec4<f32>,    // xyz=sunDir, w=timeSec
  sunColAndFog : vec4<f32>,     // rgb=sunColor*intensity, w=fogDensity
  shallowColAndEdge : vec4<f32>,// rgb=shallowTint, w=softEdgeMeters
  deepColAndRefract : vec4<f32>,// rgb=deepTint, w=refractStrength
  boundsXZ : vec4<f32>,         // x=minX, y=maxX, z=minZ, w=maxZ
  dims : vec4<u32>,             // x=width, y=height, z=0, w=0
};

@group(0) @binding(0) var<uniform> uW : VmWaterUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var mergedDepthTex : texture_2d<f32>;
@group(0) @binding(3) var linSampler : sampler;
@group(0) @binding(4) var hdrDstTex : texture_storage_2d<rgba16float, write>;
@group(0) @binding(5) var ssShadowTex : texture_2d<f32>;

${WGSL_VM_SAMPLE_SCREEN_SPACE_SHADOW_HELPER}

fn unprojectWaterRevZ(ndcX : f32, ndcY : f32, revD : f32) -> vec3<f32> {
  let ndcZ = 1.0 - 2.0 * revD;
  let w4 = uW.invViewProj * vec4<f32>(ndcX, ndcY, ndcZ, 1.0);
  let invW = 1.0 / select(max(w4.w, 1e-5), min(w4.w, -1e-5), w4.w < 0.0);
  return w4.xyz * invW;
}

fn evalWaveNormal(xz : vec2<f32>, t : f32) -> vec3<f32> {
  // 4 方向叠加波浪（低频涌浪 + 中高频粼粼波纹，纯解析零纹理采样）
  let p1 = dot(xz, vec2<f32>(0.55, 0.32)) + t * 1.35;
  let p2 = dot(xz, vec2<f32>(-0.41, 0.78)) - t * 1.68;
  let p3 = dot(xz, vec2<f32>(1.65, -1.12)) + t * 2.45;
  let p4 = dot(xz, vec2<f32>(-2.40, -1.85)) - t * 3.10;
  let dx = 0.042 * cos(p1) * 0.55 - 0.032 * cos(p2) * 0.41 + 0.016 * cos(p3) * 1.65 - 0.010 * cos(p4) * 2.40;
  let dz = 0.042 * cos(p1) * 0.32 + 0.032 * cos(p2) * 0.78 - 0.016 * cos(p3) * 1.12 - 0.010 * cos(p4) * 1.85;
  return normalize(vec3<f32>(-dx, 1.0, -dz));
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let w = uW.dims.x;
  let h = uW.dims.y;
  if (gid.x >= w || gid.y >= h) { return; }
  let coord = vec2<i32>(i32(gid.x), i32(gid.y));
  let srcCol = textureLoad(hdrSrcTex, coord, 0);

  let uv = (vec2<f32>(f32(gid.x), f32(gid.y)) + 0.5) / vec2<f32>(f32(w), f32(h));
  let ndcX = uv.x * 2.0 - 1.0;
  let ndcY = 1.0 - uv.y * 2.0;

  // 反投影视线射线并与水平面 y = waterLevel 求交
  let camPos = uW.camPosAndLevel.xyz;
  let waterY = uW.camPosAndLevel.w;
  let farP = unprojectWaterRevZ(ndcX, ndcY, 0.001);
  let rayDir = normalize(farP - camPos);
  if (abs(rayDir.y) < 1e-4) { textureStore(hdrDstTex, coord, srcCol); return; }
  let tHit = (waterY - camPos.y) / rayDir.y;
  if (tHit <= 0.15 || tHit > 1200.0) { textureStore(hdrDstTex, coord, srcCol); return; }

  let hitP = camPos + rayDir * tHit;
  let edgeDist = min(min(hitP.x - uW.boundsXZ.x, uW.boundsXZ.y - hitP.x), min(hitP.z - uW.boundsXZ.z, uW.boundsXZ.w - hitP.z));
  if (edgeDist <= 0.0) {
    textureStore(hdrDstTex, coord, srcCol);
    return;
  }

  // 计算水面像素自身 Reversed-Z 深度，并与合流 32-bit 场景深度比对（被前方岩石/雕像遮挡则不画水！）
  let wClip = uW.viewProj * vec4<f32>(hitP, 1.0);
  if (wClip.w <= 0.05) { textureStore(hdrDstTex, coord, srcCol); return; }
  let waterRevZ = clamp((wClip.w - wClip.z) * 0.5 / wClip.w, 0.0, 1.0);
  let sceneRevZ = textureLoad(mergedDepthTex, coord, 0).r;
  if (sceneRevZ > waterRevZ + 1e-5) {
    textureStore(hdrDstTex, coord, srcCol);
    return;
  }

  // 真实水深（垂直深度 + 视线光程深度），驱动软岸边过渡、边界柔化与 Beer-Lambert 吸收（根治拉远方形切边！）
  var vertDepth : f32 = 8.0;
  var opticalDist : f32 = 10.0;
  if (sceneRevZ > 0.00002) {
    let scenePos = unprojectWaterRevZ(ndcX, ndcY, sceneRevZ);
    vertDepth = max(0.0, waterY - scenePos.y);
    opticalDist = max(0.0, length(scenePos - camPos) - tHit);
  }
  let softEdge = max(0.08, uW.shallowColAndEdge.w);
  let boundsFade = smoothstep(0.0, max(8.0, softEdge * 10.0), edgeDist);
  let farDistFade = 1.0 - smoothstep(880.0, 1180.0, tHit);
  let shoreAlpha = smoothstep(0.0, softEdge, vertDepth) * boundsFade * farDistFade;
  if (shoreAlpha <= 0.002) {
    textureStore(hdrDstTex, coord, srcCol);
    return;
  }

  // 2. 多波叠加法线 + 带前景防穿帮守卫的屏幕空间折射！
  let nW = evalWaveNormal(hitP.xz, uW.sunDirAndTime.w);
  let refOfs = nW.xz * uW.deepColAndRefract.w * shoreAlpha / max(1.0, tHit * 0.08);
  let refUv = clamp(uv + refOfs, vec2<f32>(0.002), vec2<f32>(0.998));
  let refCoord = vec2<i32>(i32(refUv.x * f32(w)), i32(refUv.y * f32(h)));
  let refDepth = textureLoad(mergedDepthTex, clamp(refCoord, vec2<i32>(0), vec2<i32>(i32(w) - 1, i32(h) - 1)), 0).r;
  // 前景防穿帮守卫：若折射目标落在水面之前（如水中的雕塑/角色小腿），退回原 UV 杜绝边缘重影！
  let safeRefUv = select(refUv, uv, refDepth > waterRevZ + 1e-4);
  let bgRefract = max(textureSampleLevel(hdrSrcTex, linSampler, safeRefUv, 0.0).rgb, vec3<f32>(0.0));

  // 3. Beer-Lambert 水深光谱吸收 + 浅滩水底折射透视 + Schlick Fresnel 天空/太阳反射 + 岸边泡沫
  let absorb = exp(-opticalDist * vec3<f32>(0.42, 0.15, 0.085));
  let waterScatter = mix(uW.deepColAndRefract.rgb, uW.shallowColAndEdge.rgb, exp(-vertDepth * 0.45));
  let underCol = bgRefract * absorb + waterScatter * (1.0 - absorb) * 0.72;

  let V = -rayDir;
  let ndv = max(dot(nW, V), 0.001);
  let fresnel = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
  let R = reflect(rayDir, nW);
  let skyRefl = mix(vec3<f32>(0.48, 0.40, 0.34), vec3<f32>(0.24, 0.48, 0.84), smoothstep(-0.05, 0.65, R.y));
  let sunDir = normalize(uW.sunDirAndTime.xyz);
  let H = normalize(sunDir + V);
  // 直接按屏幕坐标复用屏幕阴影图快捷方式，无需水体 Pass 再绑定 3 级联 CSM 矩阵与深度图！
  let waterShadow = vmSampleScreenSpaceShadow(ssShadowTex, gid.xy, vec2<u32>(w, h)).r;
  let spec = uW.sunColAndFog.rgb * pow(max(dot(nW, H), 0.0), 180.0) * 1.45 * (0.25 + 0.75 * waterShadow);
  var waterCol = mix(underCol, skyRefl, clamp(fresnel * 0.92, 0.04, 0.94)) + spec;

  // 柔和岸边浪沫线（仅贴合 0..0.26m 浅水边沿，无硬边界）
  let foamWave = 0.5 + 0.5 * sin(hitP.x * 2.6 + hitP.z * 2.1 - uW.sunDirAndTime.w * 2.8);
  let foamMask = smoothstep(0.32, 0.04, vertDepth) * smoothstep(0.0, 0.06, vertDepth) * (0.45 + 0.55 * foamWave);
  waterCol = mix(waterCol, vec3<f32>(0.92, 0.94, 0.96), foamMask * 0.52);

  let fogF = clamp(1.0 - exp(-tHit * uW.sunColAndFog.w), 0.0, 0.88);
  waterCol = mix(waterCol, vec3<f32>(0.46, 0.36, 0.28), fogF);
  let outRgb = mix(srcCol.rgb, waterCol, shoreAlpha);
  textureStore(hdrDstTex, coord, vec4<f32>(outRgb, 1.0));
}
`;

/** 创建基于统一场景深度 + HDR Ping-Pong 的独立水体折射 RenderGraph 零件（可热开关、零泄漏释放）。 */
export function createWebGpuVirtualMeshWaterPass({
  device,
  enabled = false,
  waterLevel = 0.28,
  softEdgeMeters = 0.55,
  refractStrength = 0.022,
  shallowColor = [0.16, 0.52, 0.48],
  deepColor = [0.03, 0.14, 0.22],
  boundsXZ = [-120, 120, -260, 120],
} = {}) {
  let pipe = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: WGSL_VM_WATER_PINGPONG_COMPUTE }), entryPoint: 'main' },
  });
  const linSampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
  const uniGpu = device.createBuffer({ size: 240, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const uniBuf = new ArrayBuffer(240), uniF32 = new Float32Array(uniBuf), uniU32 = new Uint32Array(uniBuf);
  const whiteShTex = device.createTexture({ size: [1, 1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: whiteShTex }, new Uint8Array([255, 0, 0, 0]), { bytesPerRow: 4 }, [1, 1, 1]);
  const whiteShView = whiteShTex.createView();

  let isEnabled = Boolean(enabled);
  let cfg = {
    waterLevel: Number(waterLevel) || 0.28,
    softEdgeMeters: Math.max(0.08, Number(softEdgeMeters) || 0.55),
    refractStrength: Math.max(0, Number(refractStrength) || 0.022),
    shallowColor: [...shallowColor],
    deepColor: [...deepColor],
    boundsXZ: [...boundsXZ],
  };
  let bg = null, lastSrc = null, lastDst = null, lastDepth = null, lastSh = null, disposed = false;

  function setConfig(patch = {}) {
    if (patch.enabled !== undefined) isEnabled = Boolean(patch.enabled);
    if (patch.waterLevel !== undefined) cfg.waterLevel = Number(patch.waterLevel) || 0;
    if (patch.softEdgeMeters !== undefined) cfg.softEdgeMeters = Math.max(0.08, Number(patch.softEdgeMeters) || 0.55);
    if (patch.refractStrength !== undefined) cfg.refractStrength = Math.max(0, Number(patch.refractStrength) || 0.022);
    if (Array.isArray(patch.shallowColor)) cfg.shallowColor = [...patch.shallowColor];
    if (Array.isArray(patch.deepColor)) cfg.deepColor = [...patch.deepColor];
    if (Array.isArray(patch.boundsXZ) && patch.boundsXZ.length >= 4) cfg.boundsXZ = [...patch.boundsXZ];
  }

  function encode(encoder, { width, height, vp16, invVp16, camPos3, sunDir3, sunColor3, sunIntensity, fogDensity, timeSec, hdrSrcView, hdrDstView, mergedDepthView, ssShadowView = null }, tsFrame = null) {
    if (disposed || !isEnabled || !hdrSrcView || !hdrDstView || !mergedDepthView) return false;
    const boundSh = ssShadowView || whiteShView;
    if (lastSrc !== hdrSrcView || lastDst !== hdrDstView || lastDepth !== mergedDepthView || lastSh !== boundSh || !bg) {
      lastSrc = hdrSrcView; lastDst = hdrDstView; lastDepth = mergedDepthView; lastSh = boundSh;
      bg = device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniGpu } },
          { binding: 1, resource: hdrSrcView },
          { binding: 2, resource: mergedDepthView },
          { binding: 3, resource: linSampler },
          { binding: 4, resource: hdrDstView },
          { binding: 5, resource: boundSh },
        ],
      });
    }
    uniF32.set(invVp16, 0);
    uniF32.set(vp16, 16);
    uniF32[32] = camPos3[0]; uniF32[33] = camPos3[1]; uniF32[34] = camPos3[2]; uniF32[35] = cfg.waterLevel;
    uniF32[36] = sunDir3[0]; uniF32[37] = sunDir3[1]; uniF32[38] = sunDir3[2]; uniF32[39] = timeSec;
    uniF32[40] = sunColor3[0] * sunIntensity; uniF32[41] = sunColor3[1] * sunIntensity; uniF32[42] = sunColor3[2] * sunIntensity; uniF32[43] = fogDensity;
    uniF32[44] = cfg.shallowColor[0]; uniF32[45] = cfg.shallowColor[1]; uniF32[46] = cfg.shallowColor[2]; uniF32[47] = cfg.softEdgeMeters;
    uniF32[48] = cfg.deepColor[0]; uniF32[49] = cfg.deepColor[1]; uniF32[50] = cfg.deepColor[2]; uniF32[51] = cfg.refractStrength;
    uniF32[52] = cfg.boundsXZ[0]; uniF32[53] = cfg.boundsXZ[1]; uniF32[54] = cfg.boundsXZ[2]; uniF32[55] = cfg.boundsXZ[3];
    uniU32[56] = width; uniU32[57] = height; uniU32[58] = 0; uniU32[59] = 0;
    device.queue.writeBuffer(uniGpu, 0, uniBuf);

    const pass = encoder.beginComputePass(tsFrame ? { timestampWrites: tsFrame.passWrites('resolve') } : undefined);
    pass.setPipeline(pipe);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1);
    pass.end();
    return true;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    uniGpu.destroy();
    whiteShTex.destroy();
  }

  async function recompileShader(code) {
    if (disposed) return { ok: false, compileMs: 0, diagnostics: [] };
    const res = await compileWebGpuModuleWithDiagnostics(device, code);
    if (!res.ok) return { ok: false, compileMs: res.compileMs, diagnostics: res.diagnostics };
    try {
      pipe = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: res.module, entryPoint: 'main' } });
      bg = null;
      return { ok: true, compileMs: res.compileMs, diagnostics: res.diagnostics };
    } catch (err) {
      return { ok: false, compileMs: res.compileMs, diagnostics: [{ type: 'error', lineNum: 1, linePos: 1, message: err?.message || String(err) }] };
    }
  }

  return {
    encode,
    recompileShader,
    getShaderSource: () => WGSL_VM_WATER_PINGPONG_COMPUTE,
    setConfig,
    setEnabled(flag) { isEnabled = Boolean(flag); },
    get isEnabled() { return isEnabled; },
    getConfig: () => ({ ...cfg, enabled: isEnabled }),
    dispose,
  };
}
