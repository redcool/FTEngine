// WebGpuAtmosphereCompositePass.js — PowerLit Sky1 / Sky-View LUT 三模天空 + PowerXXX SphereFog / 3D Froxel 三模雾效统一合成 Pass（L0 · <=365L）。
// 零 Three.js / 零 DOM 依赖、0 Storage Buffer、4 槽视图键缓存 GPUBindGroup（稳态 0.00/帧）：
//   - 天空三模（skyMode: 'sky1' | 'sky_lut' | 'off'）：强制由场景主方向光（MainDirectionalLight）驱动，无主光时无平行光且自动转入暗夜星空/月空；
//   - 雾效三模（fogMode: 'off' | 'sphere_fog' | 'froxel_3d'）：一键同屏对比全设备省电 SphereFog（双色球形距离+高度雾+流动噪声）与 3D Froxel 体积光束。

import { getDefaultFtConfigRegistry } from '../config-system/index.js';
import { buildCoreShaderWgsl, buildSpaceDepthShaderWgsl } from '../ft-shader-compiler/shader-library/index.js';
import { buildFtSphereFogWgsl, FT_FOG_MODES, FT_SPHERE_FOG_DEFAULTS } from './FtSphereFogMath.js';
import {
  buildFtSky1ProceduralWgsl, FT_SKY1_PROCEDURAL_DEFAULTS, FT_SKY_MODES, normalizeMainDirectionalLight,
} from './FtSky1ProceduralWgsl.js';
import { buildFtSkyLutDetailBlendWgsl, FT_SKY_LUT_DETAIL_DEFAULTS } from './FtSkyLayerBlendMath.js';
import { buildAtmosphereSkyRayWgsl } from './FtSky1DualCloudHelper.js';

/** 独立可编译 WGSL Compute：Sky1 基础天空盒 (+可选 SkyLUT 细节叠加) + Off/SphereFog/Froxel 3D 三模雾效合成（0 Storage Buffer，透视+正交防闪烁）。 */
export const WGSL_WEBGPU_ATMOSPHERE_COMPOSITE_COMPUTE = /* wgsl */ `
${buildCoreShaderWgsl()}
${buildSpaceDepthShaderWgsl()}
${buildAtmosphereSkyRayWgsl()}
${buildFtSky1ProceduralWgsl()}
${buildFtSkyLutDetailBlendWgsl()}
${buildFtSphereFogWgsl()}

struct AtmoCompositeUniforms {
  invViewProj      : mat4x4<f32>,
  camPosAndMaxFog  : vec4<f32>, // xyz=camPos, w=maxFogDistMeters
  dimsAndModes     : vec4<f32>, // x=width, y=height, z=skyMode(0=off,1=sky1,2=sky_lut), w=fogMode(0=off,1=sphere,2=froxel)
  lightDirAndInt   : vec4<f32>, // xyz=mainLightDir, w=mainLightIntensity
  lightColAndAct   : vec4<f32>, // xyz=mainLightColor, w=mainLightActive(0/1)
  blendAndAerial   : vec4<f32>, // x=blendStrength, y=aerialStrength, z=timeSec, w=skyLutDetailStrength(0=关闭)
  sky1MainParams   : vec4<f32>, // x=thickness, y=exposure, z=sunSizeMin, w=moonSizeMin
  sky1CloudA       : vec4<f32>, // x=cloudOn(0/1), y=scale, z=speed, w=cloudIntensity
  sky1CloudB       : vec4<f32>, // x=distMin, y=distMax, z=disappearH, w=timeSec
  sky1Tint         : vec4<f32>, // xyz=skyTint
  sky1Ground       : vec4<f32>, // xyz=groundColor
  sfDistAndHeight  : vec4<f32>, // x=fogNear, y=fogFar, z=heightMin, w=heightMax
  sfNearCol        : vec4<f32>, // xyz=fogNearColor
  sfFarCol         : vec4<f32>, // xyz=fogFarColor
  sfHeightMinCol   : vec4<f32>, // xyz=heightFogMinColor
  sfHeightMaxCol   : vec4<f32>, // xyz=heightFogMaxColor
  sfNoiseTiling    : vec4<f32>, // xy=tiling, zw=offset*wind
  sfFlagsAndNoise  : vec4<f32>, // x=globalInt, y=hasHeight(0/1), z=noiseIntensity, w=noiseStartRate
};

@group(0) @binding(0) var<uniform> uAtmoComp : AtmoCompositeUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var depthTex : texture_2d<f32>;
@group(0) @binding(3) var skyLutTex : texture_2d<f32>;
@group(0) @binding(4) var froxelTex : texture_3d<f32>;
@group(0) @binding(5) var linearSamp : sampler;
@group(0) @binding(6) var hdrDstOut : texture_storage_2d<rgba16float, write>;

fn SampleSkyViewLut(viewDir : vec3<f32>) -> vec3<f32> {
  let d = SafeNormalize(viewDir);
  let az = atan2(d.z, d.x);
  let u = fract(az / TWO_PI + 1.0);
  let elev = asin(clamp(d.y, -1.0, 1.0));
  let s = select(-1.0, 1.0, elev >= 0.0);
  let vSigned = s * sqrt(abs(elev) / (PI * 0.5));
  let v = clamp(vSigned * 0.5 + 0.5, 0.004, 0.996);
  return textureSampleLevel(skyLutTex, linearSamp, vec2<f32>(u, v), 0.0).rgb;
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let wI = i32(uAtmoComp.dimsAndModes.x);
  let hI = i32(uAtmoComp.dimsAndModes.y);
  if (i32(gid.x) >= wI || i32(gid.y) >= hI) { return; }

  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let dims = vec2<f32>(f32(wI), f32(hI));
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / dims;
  let baseSample = textureLoad(hdrSrcTex, px, 0);
  let baseCol = baseSample.rgb;
  let rawD = textureLoad(depthTex, px, 0).r;
  let strength = Saturate(uAtmoComp.blendAndAerial.x);
  let skyMode = i32(round(uAtmoComp.dimsAndModes.z));
  let fogMode = i32(round(uAtmoComp.dimsAndModes.w));
  if (strength <= 0.001 || (skyMode == 0 && fogMode == 0)) {
    textureStore(hdrDstOut, px, baseSample);
    return;
  }

  let camPos = uAtmoComp.camPosAndMaxFog.xyz;
  let isSky = IsSkyDepth(rawD);
  let skyRay = ftComputeAtmosphereSkyRay(uv, dims, uAtmoComp.invViewProj);
  let viewDir = skyRay.viewDir;
  let worldPos = select(ComputeWorldSpacePosition(uv, rawD, uAtmoComp.invViewProj), skyRay.pNear + viewDir * 1000.0, isSky);
  let distM = select(length(worldPos - camPos), max(0.0, dot(worldPos - skyRay.pNear, skyRay.camFwd)), skyRay.isOrtho > 0.5);

  let detailStr = Saturate(uAtmoComp.blendAndAerial.w);
  var skyCol = baseCol;
  var lutCol = vec3<f32>(0.0);
  if (skyMode == 1) {
    skyCol = ftEvalPowerSky1(
      viewDir, uAtmoComp.lightDirAndInt, uAtmoComp.lightColAndAct,
      uAtmoComp.sky1MainParams, uAtmoComp.sky1CloudA, uAtmoComp.sky1CloudB,
      uAtmoComp.sky1Tint.xyz, uAtmoComp.sky1Ground.xyz
    );
    if (detailStr > 0.001) {
      lutCol = SampleSkyViewLut(viewDir);
      skyCol = ftOverlaySkyLutDetail(skyCol, lutCol, viewDir, uAtmoComp.lightDirAndInt, uAtmoComp.lightColAndAct.w, detailStr);
    }
  } else if (skyMode == 2) {
    skyCol = SampleSkyViewLut(viewDir);
  }

  if (isSky) {
    let outSky = select(baseCol, mix(baseCol, skyCol, strength), skyMode != 0);
    textureStore(hdrDstOut, px, vec4<f32>(ClampHdr(outSky, 64.0), 1.0));
    return;
  }

  var outCol = baseCol;
  if (fogMode == 1) {
    let fogged = ftBlendSphereFog(
      baseCol, worldPos, camPos, uAtmoComp.sfDistAndHeight,
      uAtmoComp.sfNearCol.xyz, uAtmoComp.sfFarCol.xyz,
      uAtmoComp.sfHeightMinCol.xyz, uAtmoComp.sfHeightMaxCol.xyz,
      uAtmoComp.sfNoiseTiling, uAtmoComp.sfFlagsAndNoise, uAtmoComp.blendAndAerial.z
    );
    outCol = mix(baseCol, fogged, strength);
  } else if (fogMode == 2) {
    let maxFog = max(20.0, uAtmoComp.camPosAndMaxFog.w);
    let zNorm = sqrt(Saturate(distM / maxFog));
    let sliceZ = clamp((zNorm * 32.0 - 0.5) / 32.0, 0.0, 1.0);
    let frox = textureSampleLevel(froxelTex, linearSamp, vec3<f32>(uv.x, uv.y, sliceZ), 0.0);
    let nearRamp = smoothstep(0.0, 3.0, distM);
    let tr = mix(1.0, clamp(frox.a, 0.06, 1.0), nearRamp);
    let fogged = baseCol * tr + frox.rgb * nearRamp;
    outCol = mix(baseCol, fogged, strength);
  }
  // fogMode == 0 (off): 严格保持 outCol = baseCol（零雾效、零强制空气透视雾，彻底根治 Off 反而有雾）
  textureStore(hdrDstOut, px, vec4<f32>(ClampHdr(outCol, 64.0), baseSample.a));
}
`;

/** 创建 Sky1 / SkyLUT 天空三模 + Off / SphereFog / Froxel 3D 雾效三模实景合成 Pass（0 Storage Buffer，稳态 0.00 BindGroup/帧）。 */
export function createWebGpuAtmosphereCompositePass({
  device = null, configRegistry = null, enabled = false, skyMode = undefined, fogMode = undefined,
  enableSkyLutDetail = undefined, skyLutDetailStrength = undefined, blendStrength = 1.0, aerialStrength = 0.65,
} = {}) {
  const reg = configRegistry || getDefaultFtConfigRegistry();
  const dom = reg?.getDomain?.('atmosphere-post') || {};
  let isEnabled = Boolean(enabled);
  let curSkyMode = String(skyMode ?? dom.atmosphere?.skyMode ?? FT_SKY_MODES.SKY1);
  let curFogMode = String(fogMode ?? dom.atmosphere?.fogMode ?? (dom.atmosphere?.enableFroxelFog ? FT_FOG_MODES.FROXEL_3D : FT_FOG_MODES.OFF));
  let curLutDetailOn = Boolean(enableSkyLutDetail ?? dom.atmosphere?.enableSkyLutDetail ?? FT_SKY_LUT_DETAIL_DEFAULTS.enabled);
  let curLutDetailStr = Math.max(0, Math.min(1, Number(skyLutDetailStrength ?? dom.atmosphere?.skyLutDetailStrength ?? FT_SKY_LUT_DETAIL_DEFAULTS.strength)));
  let curStrength = Math.max(0, Math.min(1.5, Number(blendStrength) || 1.0));
  let curAerial = Math.max(0, Math.min(3.0, Number.isFinite(Number(aerialStrength)) ? Number(aerialStrength) : 0.65));
  let cfgMaxFogDist = Number(dom.atmosphere?.maxFogDistMeters) || 260;

  const sky1State = {
    ...FT_SKY1_PROCEDURAL_DEFAULTS,
    ...(dom.sky1 ? {
      atmosphereThickness: dom.sky1.atmosphereThickness, exposure: dom.sky1.exposure,
      sunSizeRange: [dom.sky1.sunSizeMin, 1.0], moonSizeRange: [dom.sky1.moonSizeMin, 1.0],
      cloudEnabled: dom.sky1.cloudEnabled, cloudScale: dom.sky1.cloudScale, cloudSpeed: dom.sky1.cloudSpeed,
      cloudDistribution: [dom.sky1.cloudDistMin, dom.sky1.cloudDistMax],
      cloudIntensity: dom.sky1.cloudIntensity, cloudDisappearHeight: dom.sky1.cloudDisappearHeight,
    } : {}),
  };
  const sfState = {
    ...FT_SPHERE_FOG_DEFAULTS,
    ...(dom.sphereFog ? {
      globalFogIntensity: dom.sphereFog.globalIntensity, fogNear: dom.sphereFog.fogNear, fogFar: dom.sphereFog.fogFar,
      heightFogEnabled: dom.sphereFog.heightFogEnabled, heightFogMin: dom.sphereFog.heightFogMin, heightFogMax: dom.sphereFog.heightFogMax,
      noiseEnabled: dom.sphereFog.noiseEnabled, noiseIntensity: dom.sphereFog.noiseIntensity, noiseStartRate: dom.sphereFog.noiseStartRate,
      noiseTilingOffset: [dom.sphereFog.noiseScale, dom.sphereFog.noiseScale, dom.sphereFog.noiseSpeed, dom.sphereFog.noiseSpeed * 0.65],
    } : {}),
  };

  let bindGroupCreateCount = 0, disposed = false;
  let pipe = null, uniBuf = null, linearSamp = null;
  let fallbackSkyTex = null, fallbackSkyView = null, fallbackFroxelTex = null, fallbackFroxelView = null;
  const bgCache = [];
  const uF32 = new Float32Array(84); // mat4(16) + 17*vec4(68) = 84 f32 = 336B

  const unsubConfig = reg?.onChange ? reg.onChange(({ domain, values }) => {
    if (disposed || domain !== 'atmosphere-post' || !values) return;
    const at = values.atmosphere;
    if (at) {
      cfgMaxFogDist = Math.max(20, Number(at.maxFogDistMeters) || cfgMaxFogDist);
      if (at.skyMode) curSkyMode = String(at.skyMode);
      if (at.enableSkyLutDetail !== undefined) curLutDetailOn = Boolean(at.enableSkyLutDetail);
      if (at.skyLutDetailStrength !== undefined && Number.isFinite(Number(at.skyLutDetailStrength))) curLutDetailStr = Math.max(0, Math.min(1, Number(at.skyLutDetailStrength)));
      if (at.fogMode) curFogMode = String(at.fogMode);
      else if (at.enableFroxelFog !== undefined && curFogMode !== FT_FOG_MODES.SPHERE_FOG) {
        curFogMode = at.enableFroxelFog ? FT_FOG_MODES.FROXEL_3D : FT_FOG_MODES.OFF;
      }
    }
    if (values.sky1) {
      const s = values.sky1;
      for (const [k, t] of [['atmosphereThickness', 0], ['exposure', 0], ['cloudScale', 0], ['cloudSpeed', 0], ['cloudIntensity', 0], ['cloudDisappearHeight', 0]]) {
        if (s[k] !== undefined) sky1State[k] = Number(s[k]);
      }
      if (s.sunSizeMin !== undefined) sky1State.sunSizeRange = [Number(s.sunSizeMin), 1.0];
      if (s.moonSizeMin !== undefined) sky1State.moonSizeRange = [Number(s.moonSizeMin), 1.0];
      if (s.cloudEnabled !== undefined) sky1State.cloudEnabled = Boolean(s.cloudEnabled);
      if (s.cloudDistMin !== undefined || s.cloudDistMax !== undefined) {
        sky1State.cloudDistribution = [Number(s.cloudDistMin ?? sky1State.cloudDistribution[0]), Number(s.cloudDistMax ?? sky1State.cloudDistribution[1])];
      }
    }
    if (values.sphereFog) {
      const f = values.sphereFog;
      for (const k of ['fogNear', 'fogFar', 'heightFogMin', 'heightFogMax', 'noiseIntensity', 'noiseStartRate']) {
        if (f[k] !== undefined) sfState[k] = Number(f[k]);
      }
      if (f.globalIntensity !== undefined) sfState.globalFogIntensity = Number(f.globalIntensity);
      if (f.heightFogEnabled !== undefined) sfState.heightFogEnabled = Boolean(f.heightFogEnabled);
      if (f.noiseEnabled !== undefined) sfState.noiseEnabled = Boolean(f.noiseEnabled);
      if (f.noiseScale !== undefined || f.noiseSpeed !== undefined) {
        const sc = Number(f.noiseScale ?? sfState.noiseTilingOffset[0]), sp = Number(f.noiseSpeed ?? sfState.noiseTilingOffset[2]);
        sfState.noiseTilingOffset = [sc, sc, sp, sp * 0.65];
      }
    }
  }) : () => {};

  function ensureGpu() {
    if (pipe || !device || disposed) return Boolean(pipe);
    pipe = device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_ATMOSPHERE_COMPOSITE_COMPUTE }), entryPoint: 'main' },
    });
    const bufUsage = (globalThis.GPUBufferUsage?.UNIFORM ?? 0x40) | (globalThis.GPUBufferUsage?.COPY_DST ?? 0x8);
    const texUsage = (globalThis.GPUTextureUsage?.TEXTURE_BINDING ?? 4) | (globalThis.GPUTextureUsage?.COPY_DST ?? 2);
    uniBuf = device.createBuffer({ size: uF32.byteLength, usage: bufUsage });
    linearSamp = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat', addressModeV: 'clamp-to-edge' });
    fallbackSkyTex = device.createTexture({ size: [1, 1, 1], format: 'rgba16float', usage: texUsage });
    fallbackSkyView = fallbackSkyTex.createView();
    fallbackFroxelTex = device.createTexture({ size: [1, 1, 1], dimension: '3d', format: 'rgba16float', usage: texUsage });
    fallbackFroxelView = fallbackFroxelTex.createView({ dimension: '3d' });
    return true;
  }

  function resolveBindGroup(hdrSrcView, depthView, effSkyView, effFroxelView, hdrDstView) {
    for (let i = 0; i < bgCache.length; i += 1) {
      const e = bgCache[i];
      if (e.s === hdrSrcView && e.d === depthView && e.k === effSkyView && e.f === effFroxelView && e.o === hdrDstView) return e.bg;
    }
    const bg = device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniBuf } }, { binding: 1, resource: hdrSrcView },
        { binding: 2, resource: depthView }, { binding: 3, resource: effSkyView },
        { binding: 4, resource: effFroxelView }, { binding: 5, resource: linearSamp }, { binding: 6, resource: hdrDstView },
      ],
    });
    bindGroupCreateCount += 1;
    if (bgCache.length >= 4) bgCache.shift();
    bgCache.push({ s: hdrSrcView, d: depthView, k: effSkyView, f: effFroxelView, o: hdrDstView, bg });
    return bg;
  }

  let lastMainLightActive = true, lastEncodedSkyMode = null, lastEncodedFogMode = null, lastEncodedLutDetail = 0;
  function encode(encoder, {
    width = 1, height = 1, invVp16, camPos3 = [0, 2, 0],
    mainLight = undefined, sunDir3 = [0.5, 0.7, 0.5], sunColor3 = [1.0, 0.94, 0.84], sunIntensity = 3.1, mainLightEnabled = true,
    skyMode: reqSkyMode = undefined, fogMode: reqFogMode = undefined, froxelEnabled = undefined,
    skyLutDetailEnabled: reqLutDetailOn = undefined, skyLutDetailStrength: reqLutDetailStr = undefined,
    maxFogDistMeters = undefined, timeSec = 0,
    hdrSrcView = null, depthView = null, skyLutView = null, froxelView = null, hdrDstView = null, tsFrame = null,
  } = {}) {
    if (disposed || !isEnabled || !hdrSrcView || !depthView || !hdrDstView || !invVp16) return false;
    const effSkyStr = String(reqSkyMode ?? curSkyMode);
    const effFogStr = reqFogMode !== undefined
      ? String(reqFogMode)
      : (froxelEnabled !== undefined ? (froxelEnabled ? FT_FOG_MODES.FROXEL_3D : (curFogMode === FT_FOG_MODES.SPHERE_FOG ? FT_FOG_MODES.SPHERE_FOG : FT_FOG_MODES.OFF)) : curFogMode);
    const skyModeCode = effSkyStr === FT_SKY_MODES.SKY1 ? 1 : (effSkyStr === FT_SKY_MODES.SKY_LUT && skyLutView ? 2 : 0);
    const fogModeCode = effFogStr === FT_FOG_MODES.SPHERE_FOG ? 1 : (effFogStr === FT_FOG_MODES.FROXEL_3D && froxelView ? 2 : 0);
    if (skyModeCode === 0 && fogModeCode === 0) return false;
    if (!ensureGpu()) return false;

    const ml = mainLight !== undefined
      ? normalizeMainDirectionalLight(mainLight)
      : normalizeMainDirectionalLight({ enabled: mainLightEnabled, direction: sunDir3, color: sunColor3, intensity: sunIntensity });
    const effLutDetailOn = reqLutDetailOn !== undefined ? Boolean(reqLutDetailOn) : curLutDetailOn;
    const effLutDetailStr = skyModeCode === 1 && effLutDetailOn && skyLutView
      ? Math.max(0, Math.min(1, Number(reqLutDetailStr ?? curLutDetailStr) || 0))
      : 0;
    lastMainLightActive = ml.active;
    lastEncodedSkyMode = effSkyStr;
    lastEncodedFogMode = effFogStr;
    lastEncodedLutDetail = effLutDetailStr;
    const effFogDist = Number(maxFogDistMeters ?? cfgMaxFogDist) || 260;
    const tSec = Number(timeSec) || 0;

    uF32.set(invVp16, 0);
    uF32[16] = camPos3[0] || 0; uF32[17] = camPos3[1] || 0; uF32[18] = camPos3[2] || 0; uF32[19] = effFogDist;
    uF32[20] = Math.max(1, width); uF32[21] = Math.max(1, height); uF32[22] = skyModeCode; uF32[23] = fogModeCode;
    uF32[24] = ml.direction[0]; uF32[25] = ml.direction[1]; uF32[26] = ml.direction[2]; uF32[27] = ml.intensity;
    uF32[28] = ml.color[0]; uF32[29] = ml.color[1]; uF32[30] = ml.color[2]; uF32[31] = ml.active ? 1.0 : 0.0;
    uF32[32] = curStrength; uF32[33] = curAerial; uF32[34] = tSec; uF32[35] = effLutDetailStr;
    uF32[36] = sky1State.atmosphereThickness; uF32[37] = sky1State.exposure; uF32[38] = sky1State.sunSizeRange[0]; uF32[39] = sky1State.moonSizeRange[0];
    uF32[40] = sky1State.cloudEnabled ? 1.0 : 0.0; uF32[41] = sky1State.cloudScale; uF32[42] = sky1State.cloudSpeed; uF32[43] = sky1State.cloudIntensity;
    uF32[44] = sky1State.cloudDistribution[0]; uF32[45] = sky1State.cloudDistribution[1]; uF32[46] = sky1State.cloudDisappearHeight; uF32[47] = tSec;
    uF32[48] = sky1State.skyTint[0]; uF32[49] = sky1State.skyTint[1]; uF32[50] = sky1State.skyTint[2]; uF32[51] = 1.0;
    uF32[52] = sky1State.groundColor[0]; uF32[53] = sky1State.groundColor[1]; uF32[54] = sky1State.groundColor[2]; uF32[55] = 1.0;

    // SphereFog 动态随主方向光亮度与色调自适应（夜晚/无主光时自动压暗雾色，白天/夕阳呈现通透蓝金层次）
    const dayTint = ml.active ? Math.max(0.12, Math.min(1.15, (ml.direction[1] + 0.12) * 1.4)) : 0.05;
    uF32[56] = sfState.fogNear; uF32[57] = sfState.fogFar; uF32[58] = sfState.heightFogMin; uF32[59] = sfState.heightFogMax;
    for (let i = 0; i < 3; i += 1) {
      const lc = ml.active ? (0.45 + 0.55 * Math.min(1.2, ml.color[i])) : 0.5;
      uF32[60 + i] = sfState.fogNearColor[i] * dayTint * lc;
      uF32[64 + i] = sfState.fogFarColor[i] * dayTint * lc;
      uF32[68 + i] = sfState.heightFogMinColor[i] * dayTint * lc;
      uF32[72 + i] = sfState.heightFogMaxColor[i] * dayTint * lc;
    }
    uF32[76] = sfState.noiseTilingOffset[0]; uF32[77] = sfState.noiseTilingOffset[1];
    uF32[78] = sfState.noiseTilingOffset[2]; uF32[79] = sfState.noiseTilingOffset[3];
    uF32[80] = sfState.globalFogIntensity; uF32[81] = sfState.heightFogEnabled ? 1.0 : 0.0;
    uF32[82] = sfState.noiseEnabled ? sfState.noiseIntensity : 0.0; uF32[83] = sfState.noiseStartRate;
    device.queue.writeBuffer(uniBuf, 0, uF32);

    const effSkyView = skyLutView || fallbackSkyView;
    const effFroxelView = froxelView || fallbackFroxelView;
    const bg = resolveBindGroup(hdrSrcView, depthView, effSkyView, effFroxelView, hdrDstView);
    const tsW = tsFrame?.passWrites?.('atmosphere_sky');
    const pass = encoder.beginComputePass(tsW ? { timestampWrites: tsW } : undefined);
    pass.setPipeline(pipe);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1);
    pass.end();
    return true;
  }

  return {
    encode,
    setEnabled: (v) => { isEnabled = Boolean(v); },
    setSkyMode: (m) => { if (m === 'sky1' || m === 'sky_lut' || m === 'off') curSkyMode = m; },
    getSkyMode: () => curSkyMode,
    setSkyLutDetailEnabled: (v) => { curLutDetailOn = Boolean(v); },
    isSkyLutDetailEnabled: () => curLutDetailOn,
    setSkyLutDetailStrength: (v) => { if (Number.isFinite(Number(v))) curLutDetailStr = Math.max(0, Math.min(1, Number(v))); },
    getSkyLutDetailStrength: () => curLutDetailStr,
    setFogMode: (m) => { if (m === 'off' || m === 'sphere_fog' || m === 'froxel_3d') curFogMode = m; },
    getFogMode: () => curFogMode,
    setSky1Params: (patch = {}) => { Object.assign(sky1State, patch); },
    setSphereFogParams: (patch = {}) => { Object.assign(sfState, patch); },
    setBlendStrength: (v) => { curStrength = Math.max(0, Math.min(1.5, Number(v) || 0)); },
    setAerialStrength: (v) => { curAerial = Math.max(0, Math.min(3.0, Number(v) || 0)); },
    get isEnabled() { return isEnabled; },
    get isGpuAllocated() { return Boolean(pipe); },
    getStats: () => ({
      enabled: isEnabled, skyMode: lastEncodedSkyMode || curSkyMode, fogMode: lastEncodedFogMode || curFogMode,
      skyLutDetailEnabled: curLutDetailOn, skyLutDetailStrength: curLutDetailStr, lastEncodedLutDetail,
      mainLightActive: lastMainLightActive, blendStrength: curStrength, aerialStrength: curAerial,
      maxFogDistMeters: cfgMaxFogDist, sky1: { ...sky1State }, sphereFog: { ...sfState }, bindGroupCreateCount,
    }),
    dispose() {
      if (disposed) return;
      disposed = true; unsubConfig(); bgCache.length = 0;
      uniBuf?.destroy?.(); fallbackSkyTex?.destroy?.(); fallbackFroxelTex?.destroy?.();
      pipe = null; uniBuf = null; fallbackSkyTex = null; fallbackSkyView = null; fallbackFroxelTex = null; fallbackFroxelView = null;
    },
  };
}
