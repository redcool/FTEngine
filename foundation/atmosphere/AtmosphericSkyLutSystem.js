// AtmosphericSkyLutSystem.js — 物理大气天空 Sky-View LUT (192×108) + 可选 Froxel 体积雾 (80×45×32)（L0 foundation/atmosphere · <=370L）。
// 零 Three.js / 零 DOM 依赖、0 Storage Buffer：
//   - 服从场景主方向光（MainDirectionalLight）唯一权威（无主光时 sunIntensity === 0 暗夜态，亦保留离线高度角/方位角回退兼容既有测试）；
//   - 修复 Froxel uFrox[23] = curMieG 实调（值域 [-0.85, 0.92] 完整支持后向/均匀/前向散射）并叠加三维地貌涡流与地平线遮蔽层次。

import { getDefaultFtConfigRegistry } from '../config-system/index.js';
import { normalizeMainDirectionalLight } from './FtSky1ProceduralWgsl.js';

const _atmoCfg = getDefaultFtConfigRegistry().getDomain('atmosphere-post').atmosphere;

export const ATMOSPHERE_DEFAULTS = Object.freeze({
  skyLutSize: Object.freeze([192, 108]),
  aerialLutSize: Object.freeze([32, 32, 32]),
  froxelGridSize: Object.freeze([80, 45, 32]),
  rayleighScaleHeightKm: 8.0,
  mieScaleHeightKm: 1.2,
  mieG: _atmoCfg.mieG,
  sunElevationDeg: _atmoCfg.sunElevationDeg,
  sunAzimuthDeg: _atmoCfg.sunAzimuthDeg,
  turbidity: _atmoCfg.turbidity,
  enableFroxelFog: _atmoCfg.enableFroxelFog,
  maxFogDistMeters: _atmoCfg.maxFogDistMeters,
  baseFogDensity: _atmoCfg.baseFogDensity,
  rayleighBeta: Object.freeze([5.8e-3, 13.5e-3, 33.1e-3]),
  mieBeta: 21.0e-3,
});

const clamp = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));

function computeAtmosphereFromDir(sunDir, turbidity = 1.0, groundAlbedoRgb = [0.42, 0.34, 0.26], lightOverride = null) {
  const sinEl = clamp(sunDir[1], -1, 1);
  const elevDeg = (Math.asin(sinEl) * 180) / Math.PI;
  const clampedSin = Math.max(0.02, sinEl);
  const airMass = clamp(1.0 / (clampedSin + 0.15 * Math.pow(Math.max(0, elevDeg + 3.885), -1.253)), 1.0, 26.0);
  const tTurb = clamp(Number(turbidity) || 1.0, 0.5, 4.0);
  const tauR = ATMOSPHERE_DEFAULTS.rayleighBeta;
  const tauM = ATMOSPHERE_DEFAULTS.mieBeta * tTurb;
  const dayFactor = lightOverride && !lightOverride.active ? 0 : clamp((sinEl + 0.08) / 0.24, 0, 1);

  const transColor = [
    clamp(Math.exp(-(tauR[0] * 14.0 + tauM * 2.4) * airMass) * (0.25 + 0.75 * dayFactor), 0.03, 1.0),
    clamp(Math.exp(-(tauR[1] * 14.0 + tauM * 2.4) * airMass) * (0.20 + 0.80 * dayFactor), 0.03, 1.0),
    clamp(Math.exp(-(tauR[2] * 14.0 + tauM * 2.4) * airMass) * (0.18 + 0.82 * dayFactor), 0.04, 1.0),
  ];
  const sunColor = lightOverride
    ? (lightOverride.active ? [0, 1, 2].map((i) => Number((transColor[i] * lightOverride.color[i]).toFixed(4))) : [0, 0, 0])
    : transColor;
  const sunIntensity = lightOverride
    ? (lightOverride.active ? lightOverride.intensity : 0)
    : Number((0.15 + 3.35 * Math.pow(dayFactor, 1.15)).toFixed(3));
  const intMul = lightOverride ? (lightOverride.active ? clamp(lightOverride.intensity / 3.1, 0.0, 2.0) : 0) : 1.0;

  const skyZenith = [
    Number(((0.012 + 0.20 * dayFactor * (0.7 + 0.3 * sunColor[0])) * (0.2 + 0.8 * intMul)).toFixed(4)),
    Number(((0.022 + 0.39 * dayFactor * (0.7 + 0.3 * sunColor[1])) * (0.2 + 0.8 * intMul)).toFixed(4)),
    Number(((0.048 + 0.68 * dayFactor * (0.75 + 0.25 * sunColor[2])) * (0.2 + 0.8 * intMul)).toFixed(4)),
  ];
  const horizon = [
    Number(((0.025 + 0.62 * dayFactor * (0.45 + 0.55 * sunColor[0])) * (0.2 + 0.8 * intMul)).toFixed(4)),
    Number(((0.032 + 0.58 * dayFactor * (0.45 + 0.55 * sunColor[1])) * (0.2 + 0.8 * intMul)).toFixed(4)),
    Number(((0.055 + 0.60 * dayFactor * (0.40 + 0.60 * sunColor[2])) * (0.2 + 0.8 * intMul)).toFixed(4)),
  ];
  const groundBounce = [0, 1, 2].map((i) => Number((groundAlbedoRgb[i] * sunColor[i] * (0.12 + 0.42 * dayFactor) * intMul).toFixed(4)));
  const sh9 = new Float32Array(36);
  for (let c = 0; c < 3; c += 1) {
    sh9[c] = skyZenith[c] * 0.45 + horizon[c] * 0.35 + groundBounce[c] * 0.20;
    sh9[4 + c] = (skyZenith[c] - groundBounce[c]) * 0.38;
    sh9[8 + c] = sunColor[c] * sunDir[2] * 0.14 * dayFactor * intMul;
    sh9[12 + c] = sunColor[c] * sunDir[0] * 0.14 * dayFactor * intMul;
  }
  return {
    mainLightEnabled: lightOverride ? lightOverride.active : true,
    sunDir, sunColor, sunIntensity, skyZenith, horizon, groundBounce,
    airMass: Number(airMass.toFixed(3)), dayFactor, sh9,
  };
}

/** 按场景主方向光（MainDirectionalLight）实时派生大气散射参数（无主光时 sunIntensity 严格归零）。 */
export function evaluateAtmosphereFromMainLight(mainLight, { turbidity = 1.0, groundAlbedoRgb = [0.42, 0.34, 0.26] } = {}) {
  const ml = normalizeMainDirectionalLight(mainLight);
  return computeAtmosphereFromDir(ml.direction, turbidity, groundAlbedoRgb, ml);
}

/** 按太阳高度角与方位角计算大气散射参数（保留兼容离线预览与既有测试）。 */
export function evaluateAtmosphereDayCycle({
  sunElevationDeg = 32,
  sunAzimuthDeg = 42,
  turbidity = 1.0,
  groundAlbedoRgb = [0.42, 0.34, 0.26],
} = {}) {
  const elRad = (clamp(Number(sunElevationDeg), -12, 89.5) * Math.PI) / 180;
  const azRad = ((Number(sunAzimuthDeg) || 0) * Math.PI) / 180;
  const sunDir = [Math.cos(elRad) * Math.cos(azRad), Math.sin(elRad), Math.cos(elRad) * Math.sin(azRad)];
  return computeAtmosphereFromDir(sunDir, turbidity, groundAlbedoRgb, null);
}

/** 独立可编译 WGSL Compute：烘焙 192×108 Hillaire 2020 Sky-View 物理大气散射 LUT（0 Storage Buffer，支持 mieG ∈ [-0.85, 0.92]）。 */
export const WGSL_ATMOSPHERE_SKY_VIEW_LUT_COMPUTE = /* wgsl */ `
struct AtmoSkyUniforms {
  sunDirAndIntensity : vec4<f32>,
  sunColorAndMieG    : vec4<f32>,
  skyZenithAndTurb   : vec4<f32>,
  horizonAndLutDims  : vec4<f32>,
};
@group(0) @binding(0) var<uniform> uAtmo : AtmoSkyUniforms;
@group(0) @binding(1) var skyLutOut : texture_storage_2d<rgba16float, write>;

fn hgPhase(cosTheta : f32, g : f32) -> f32 {
  let g2 = g * g;
  let denom = max(0.0005, 1.0 + g2 - 2.0 * g * cosTheta);
  return (1.0 - g2) / (12.5663706 * pow(denom, 1.5));
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let lutW = i32(uAtmo.horizonAndLutDims.x); let lutH = i32(uAtmo.horizonAndLutDims.y);
  if (i32(gid.x) >= lutW || i32(gid.y) >= lutH) { return; }
  let uv = (vec2<f32>(f32(gid.x), f32(gid.y)) + vec2<f32>(0.5)) / vec2<f32>(f32(lutW), f32(lutH));
  let az = uv.x * 6.2831853;
  let vSigned = uv.y * 2.0 - 1.0;
  let elev = sign(vSigned) * vSigned * vSigned * 1.5707963;
  let viewDir = vec3<f32>(cos(elev) * cos(az), sin(elev), cos(elev) * sin(az));

  if (uAtmo.sunDirAndIntensity.w <= 1e-4) {
    let nightCol = uAtmo.skyZenithAndTurb.xyz * (1.0 - 0.55 * clamp(viewDir.y, 0.0, 1.0));
    textureStore(skyLutOut, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(max(nightCol, vec3<f32>(0.004, 0.007, 0.016)), 1.0));
    return;
  }
  let sunDir = normalize(uAtmo.sunDirAndIntensity.xyz);
  let cosTheta = dot(viewDir, sunDir);
  let rayleighPhase = 0.0596831 * (1.0 + cosTheta * cosTheta);
  let miePhase = hgPhase(cosTheta, clamp(uAtmo.sunColorAndMieG.w, -0.85, 0.92));

  let upFactor = clamp(viewDir.y, 0.0, 1.0);
  let horizonCurve = pow(1.0 - upFactor, 3.2);
  let skyBase = mix(uAtmo.skyZenithAndTurb.xyz, uAtmo.sunColorAndMieG.xyz * 0.72 + vec3<f32>(0.18, 0.22, 0.28), horizonCurve);
  let scatter = skyBase * (0.75 + 0.85 * rayleighPhase) + uAtmo.sunColorAndMieG.xyz * (miePhase * 0.45 * uAtmo.skyZenithAndTurb.w);
  let belowGround = mix(scatter, uAtmo.skyZenithAndTurb.xyz * 0.22 + vec3<f32>(0.06, 0.05, 0.04), smoothstep(0.02, -0.18, viewDir.y));
  let finalCol = max(belowGround, vec3<f32>(0.0)) * clamp(uAtmo.sunDirAndIntensity.w * 0.42, 0.04, 2.2);
  textureStore(skyLutOut, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(finalCol, 1.0));
}
`;

/** 独立可编译 WGSL Compute：80×45×32 Froxel 3D 体积雾积分（完整响应 mieG ∈ [-0.85, 0.92] 与三维光束可见性调制，0 Storage Buffer）。 */
export const WGSL_FROXEL_VOLUMETRIC_FOG_COMPUTE = /* wgsl */ `
struct FroxelFogUniforms {
  invViewProj    : mat4x4<f32>,
  camPosAndDist  : vec4<f32>, // xyz=camPos, w=maxFogDistMeters
  sunDirAndAniso : vec4<f32>, // xyz=sunDir, w=mieG [-0.85, 0.92]
  sunColAndDens  : vec4<f32>, // xyz=sunCol, w=baseDensity
  dimsAndHeight  : vec4<f32>, // x=gridX, y=gridY, z=gridZ, w=heightFalloff
};
@group(0) @binding(0) var<uniform> uFog : FroxelFogUniforms;
@group(0) @binding(1) var froxelOut : texture_storage_3d<rgba16float, write>;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let gx = i32(uFog.dimsAndHeight.x); let gy = i32(uFog.dimsAndHeight.y); let gz = i32(uFog.dimsAndHeight.z);
  if (i32(gid.x) >= gx || i32(gid.y) >= gy) { return; }

  let uv = (vec2<f32>(f32(gid.x), f32(gid.y)) + vec2<f32>(0.5)) / vec2<f32>(f32(gx), f32(gy));
  let clipFar = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.99, 1.0);
  let farH = uFog.invViewProj * clipFar;
  let rayDir = normalize(farH.xyz / max(abs(farH.w), 1e-5) - uFog.camPosAndDist.xyz);

  let sunDir = normalize(uFog.sunDirAndAniso.xyz);
  let g = clamp(uFog.sunDirAndAniso.w, -0.85, 0.92);
  let cosT = dot(rayDir, sunDir);
  let phase = min(2.6, (1.0 - g * g) / max(0.0005, 12.5663706 * pow(1.0 + g * g - 2.0 * g * cosT, 1.5)));
  let sunLum = max(uFog.sunColAndDens.x, max(uFog.sunColAndDens.y, uFog.sunColAndDens.z));
  let sunActive = sunLum > 1e-4;
  let sunHorizonVis = select(0.0, smoothstep(-0.06, 0.16, sunDir.y), sunActive);

  var accumLight = vec3<f32>(0.0);
  var transmittance : f32 = 1.0;
  let maxDist = max(20.0, uFog.camPosAndDist.w);
  let hFalloff = max(0.004, uFog.dimsAndHeight.w);
  let baseExt = max(0.0, uFog.sunColAndDens.w) * 3.8;
  var prevT : f32 = 0.0;

  for (var z : i32 = 0; z < 32; z = z + 1) {
    if (z >= gz) { break; }
    let zNorm = f32(z + 1) / f32(gz);
    let curT = maxDist * zNorm * zNorm;
    let dt = max(0.1, curT - prevT);
    let wp = uFog.camPosAndDist.xyz + rayDir * (prevT + dt * 0.5);
    let eddy = 0.78 + 0.44 * sin(wp.x * 0.045 + wp.z * 0.031) * cos(wp.z * 0.038 - wp.y * 0.06);
    let hProfile = 0.38 + 0.62 * exp(-max(0.0, wp.y - 6.0) * hFalloff);
    let hDens = baseExt * hProfile * eddy;
    let sliceT = exp(-hDens * dt);
    let shaftVis = sunHorizonVis * (0.45 + 0.55 * smoothstep(-4.0, 26.0, wp.y + dot(wp.xz, sunDir.xz) * 0.08));
    let ambScale = select(0.07, 0.34 + 0.66 * sunHorizonVis, sunActive);
    let ambScatter = vec3<f32>(0.24, 0.31, 0.40) * ambScale;
    let sunScatter = uFog.sunColAndDens.xyz * (0.28 * sunHorizonVis + phase * 1.45 * shaftVis);
    let inScatter = (ambScatter + sunScatter) * (1.0 - sliceT);
    accumLight += transmittance * inScatter;
    transmittance *= sliceT;
    textureStore(froxelOut, vec3<i32>(i32(gid.x), i32(gid.y), z), vec4<f32>(accumLight, transmittance));
    prevT = curT;
  }
}
`;

export const GLSL300_ATMOSPHERE_AERIAL_HELPER = /* glsl */ `
vec3 ftApplyAerialPerspective(vec3 surfaceRgb, vec3 viewDir, vec3 sunDir, vec3 skyHorizonRgb, vec3 sunColorRgb, float distMeters, float density) {
  float trans = exp(-max(0.0, distMeters) * max(0.0, density));
  float sunGlow = pow(max(0.0, dot(normalize(viewDir), normalize(sunDir))), 8.0);
  return mix(skyHorizonRgb + sunColorRgb * (sunGlow * 0.35), surfaceRgb, clamp(trans, 0.0, 1.0));
}
`;

/** 创建独立零耦合 WebGPU 物理大气天空 LUT + Froxel 体积雾系统（直连 atmosphere-post.json 与场景主方向光）。 */
export function createWebGpuAtmosphericSkyLutSystem({
  device = null,
  configRegistry = getDefaultFtConfigRegistry(),
  enableFroxelFog = undefined,
  sunElevationDeg = undefined,
  sunAzimuthDeg = undefined,
  turbidity = undefined,
  mieG = undefined,
  maxFogDistMeters = undefined,
  baseFogDensity = undefined,
} = {}) {
  const [lutW, lutH] = ATMOSPHERE_DEFAULTS.skyLutSize;
  const [fx, fy, fz] = ATMOSPHERE_DEFAULTS.froxelGridSize;
  const cfg0 = configRegistry.getDomain('atmosphere-post').atmosphere;

  let skyPipe = null, skyTex = null, skyView = null, skyUni = null, skyBg = null;
  const uSky = new Float32Array(16);
  let froxelPipe = null, froxelTex = null, froxelView = null, froxelUni = null, froxelBg = null;
  const uFrox = new Float32Array(32);

  let froxelOn = Boolean(enableFroxelFog ?? cfg0.enableFroxelFog);
  let curEl = Number(sunElevationDeg ?? cfg0.sunElevationDeg);
  let curAz = Number(sunAzimuthDeg ?? cfg0.sunAzimuthDeg);
  let curTurb = Number(turbidity ?? cfg0.turbidity);
  let curMieG = clamp(Number(mieG ?? cfg0.mieG), -0.85, 0.92);
  let curMaxFogDist = Number(maxFogDistMeters ?? cfg0.maxFogDistMeters);
  let curDens = Number(baseFogDensity ?? cfg0.baseFogDensity);
  let lastLightSig = '';
  let dirtySky = true, disposed = false;

  function applyConfig(c) {
    if (!c || disposed) return;
    if (c.sunElevationDeg !== undefined) curEl = Number(c.sunElevationDeg);
    if (c.sunAzimuthDeg !== undefined) curAz = Number(c.sunAzimuthDeg);
    if (c.turbidity !== undefined) curTurb = Number(c.turbidity);
    if (c.mieG !== undefined && Number.isFinite(Number(c.mieG))) curMieG = clamp(Number(c.mieG), -0.85, 0.92);
    if (c.enableFroxelFog !== undefined) froxelOn = Boolean(c.enableFroxelFog);
    if (c.fogMode !== undefined) froxelOn = c.fogMode === 'froxel_3d' || Boolean(c.enableFroxelFog);
    if (c.maxFogDistMeters !== undefined) curMaxFogDist = Number(c.maxFogDistMeters);
    if (c.baseFogDensity !== undefined) curDens = Math.max(0, Number(c.baseFogDensity));
    dirtySky = true;
  }
  const unsubConfig = configRegistry.onChange(({ domain, values, changedPath }) => {
    if (domain !== 'atmosphere-post' || !values?.atmosphere) return;
    if (!changedPath || changedPath === '*' || changedPath === 'atmosphere') applyConfig(values.atmosphere);
    else if (changedPath.startsWith('atmosphere.')) {
      const key = changedPath.slice('atmosphere.'.length);
      applyConfig({ [key]: values.atmosphere[key] });
    }
  });

  function ensureSky() {
    if (skyPipe || !device) return;
    const texU = (globalThis.GPUTextureUsage?.STORAGE_BINDING ?? 8) | (globalThis.GPUTextureUsage?.TEXTURE_BINDING ?? 4);
    const bufU = (globalThis.GPUBufferUsage?.UNIFORM ?? 0x40) | (globalThis.GPUBufferUsage?.COPY_DST ?? 0x8);
    skyPipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_ATMOSPHERE_SKY_VIEW_LUT_COMPUTE }), entryPoint: 'main' } });
    skyTex = device.createTexture({ size: [lutW, lutH, 1], format: 'rgba16float', usage: texU });
    skyView = skyTex.createView();
    skyUni = device.createBuffer({ size: 64, usage: bufU });
    skyBg = device.createBindGroup({ layout: skyPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: skyUni } }, { binding: 1, resource: skyView }] });
  }

  function ensureFroxel() {
    if (froxelPipe || !device) return;
    const texU = (globalThis.GPUTextureUsage?.STORAGE_BINDING ?? 8) | (globalThis.GPUTextureUsage?.TEXTURE_BINDING ?? 4);
    const bufU = (globalThis.GPUBufferUsage?.UNIFORM ?? 0x40) | (globalThis.GPUBufferUsage?.COPY_DST ?? 0x8);
    froxelPipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_FROXEL_VOLUMETRIC_FOG_COMPUTE }), entryPoint: 'main' } });
    froxelTex = device.createTexture({ size: [fx, fy, fz], dimension: '3d', format: 'rgba16float', usage: texU });
    froxelView = froxelTex.createView({ dimension: '3d' });
    froxelUni = device.createBuffer({ size: 128, usage: bufU });
    froxelBg = device.createBindGroup({ layout: froxelPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: froxelUni } }, { binding: 1, resource: froxelView }] });
  }

  if (device) ensureSky();

  function encode(encoder, { invVp16 = null, camPos3 = [0, 2, 0], mainLight = undefined } = {}) {
    if (disposed) return null;
    const cycle = mainLight !== undefined
      ? evaluateAtmosphereFromMainLight(mainLight, { turbidity: curTurb })
      : evaluateAtmosphereDayCycle({ sunElevationDeg: curEl, sunAzimuthDeg: curAz, turbidity: curTurb });
    const sig = `${cycle.sunDir[0].toFixed(4)},${cycle.sunDir[1].toFixed(4)},${cycle.sunDir[2].toFixed(4)},${cycle.sunIntensity.toFixed(3)},${curMieG.toFixed(3)},${curTurb.toFixed(2)}`;
    if (sig !== lastLightSig) { lastLightSig = sig; dirtySky = true; }

    if (device && encoder) {
      ensureSky();
      if (dirtySky && skyPipe) {
        dirtySky = false;
        uSky[0] = cycle.sunDir[0]; uSky[1] = cycle.sunDir[1]; uSky[2] = cycle.sunDir[2]; uSky[3] = cycle.sunIntensity;
        uSky[4] = cycle.sunColor[0]; uSky[5] = cycle.sunColor[1]; uSky[6] = cycle.sunColor[2]; uSky[7] = curMieG;
        uSky[8] = cycle.skyZenith[0]; uSky[9] = cycle.skyZenith[1]; uSky[10] = cycle.skyZenith[2]; uSky[11] = curTurb;
        uSky[12] = lutW; uSky[13] = lutH; uSky[14] = 32; uSky[15] = 0;
        device.queue.writeBuffer(skyUni, 0, uSky);
        const p = encoder.beginComputePass();
        p.setPipeline(skyPipe); p.setBindGroup(0, skyBg);
        p.dispatchWorkgroups(Math.ceil(lutW / 8), Math.ceil(lutH / 8), 1);
        p.end();
      }
      if (froxelOn && invVp16) {
        ensureFroxel();
        uFrox.set(invVp16, 0);
        uFrox[16] = camPos3[0]; uFrox[17] = camPos3[1]; uFrox[18] = camPos3[2]; uFrox[19] = curMaxFogDist;
        uFrox[20] = cycle.sunDir[0]; uFrox[21] = cycle.sunDir[1]; uFrox[22] = cycle.sunDir[2]; uFrox[23] = curMieG;
        uFrox[24] = cycle.sunColor[0]; uFrox[25] = cycle.sunColor[1]; uFrox[26] = cycle.sunColor[2]; uFrox[27] = curDens;
        uFrox[28] = fx; uFrox[29] = fy; uFrox[30] = fz; uFrox[31] = 0.014;
        device.queue.writeBuffer(froxelUni, 0, uFrox);
        const fp = encoder.beginComputePass();
        fp.setPipeline(froxelPipe); fp.setBindGroup(0, froxelBg);
        fp.dispatchWorkgroups(Math.ceil(fx / 8), Math.ceil(fy / 8), 1);
        fp.end();
      }
    } else if (froxelOn && invVp16) {
      uFrox.set(invVp16, 0);
      uFrox[20] = cycle.sunDir[0]; uFrox[21] = cycle.sunDir[1]; uFrox[22] = cycle.sunDir[2]; uFrox[23] = curMieG;
    }
    return cycle;
  }

  return {
    encode, applyConfig,
    setSunAngles(elevDeg, azDeg = curAz) { curEl = elevDeg; curAz = azDeg; dirtySky = true; },
    setTurbidity(t) { curTurb = t; dirtySky = true; },
    setMieG(g) { if (Number.isFinite(Number(g))) { curMieG = clamp(Number(g), -0.85, 0.92); dirtySky = true; } },
    setFroxelEnabled(v) { froxelOn = Boolean(v); },
    setFogDensity(d) { curDens = Math.max(0, Number(d) || 0); },
    getSkyLutView: () => skyView,
    getFroxelView: () => froxelView,
    getLastFroxelUniforms: () => new Float32Array(uFrox),
    get isFroxelEnabled() { return froxelOn; },
    getStats: () => ({
      skyLutSize: [lutW, lutH], froxelEnabled: froxelOn, froxelGridSize: [fx, fy, fz],
      sunElevationDeg: curEl, sunAzimuthDeg: curAz, turbidity: curTurb, mieG: curMieG,
      lastEncodedFroxelMieG: uFrox[23],
      maxFogDistMeters: curMaxFogDist, baseFogDensity: curDens, dirtySky, disposed,
    }),
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubConfig();
      skyTex?.destroy(); skyUni?.destroy(); froxelTex?.destroy(); froxelUni?.destroy();
    },
  };
}
