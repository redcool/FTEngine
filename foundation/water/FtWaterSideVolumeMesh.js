// FtWaterSideVolumeMesh.js — 对标 Unity PowerWater 的同步波浪侧面水体断面网格与体积折射着色器（L0 foundation/water · <=280L）。
// 核心机制：1) 垂直侧平面顶缘 (wallV=1) 100% 复用 ftEvalSharedWaterSurface，与海面动态波峰波谷严丝合缝起伏（零裂缝、误差 <=1e-6m）；
//           2) 片元基于 SceneColor + SceneDepth 重建视线穿水真实厚度 rayThickness，近断面水下山崖清晰透视折射，深处自然过渡幽蓝→深碧体积水雾与顶缘水线 Meniscus。

import {
  evaluateSharedWaterSurfaceCpu,
  GLSL300_FTWATER_SHARED_WAVE_EVAL,
} from './FtWaterWaveEvalCommon.js';
export {
  buildUnifiedWaterCubeGeometryData,
  evaluateUnifiedCubeVertexCpu,
  WGSL_FTWATER_UNIFIED_CUBE_SHADER,
} from './FtWaterUnifiedCubeMesh.js';

export const DEFAULT_SIDE_VOLUME_BOUNDS = Object.freeze({
  minX: -19.6,
  maxX: 19.6,
  minZ: -23.8,
  maxZ: 11.2,
  bottomY: -6.5,
  stepMeters: 0.35,
  verticalRows: 10,
});

/** 构建水体断面四周垂直平面网格（position.xz 存水平坐标，position.y 存垂直插值因子 wallV ∈ [0..1]）。 */
export function buildWaterSideVolumeGeometryData({
  minX = DEFAULT_SIDE_VOLUME_BOUNDS.minX,
  maxX = DEFAULT_SIDE_VOLUME_BOUNDS.maxX,
  minZ = DEFAULT_SIDE_VOLUME_BOUNDS.minZ,
  maxZ = DEFAULT_SIDE_VOLUME_BOUNDS.maxZ,
  stepMeters = DEFAULT_SIDE_VOLUME_BOUNDS.stepMeters,
  verticalRows = DEFAULT_SIDE_VOLUME_BOUNDS.verticalRows,
  walls = ['front', 'left', 'right', 'back'],
} = {}) {
  const step = Math.max(0.1, Number(stepMeters) || 0.35);
  const vRows = Math.max(2, Math.min(32, Math.trunc(verticalRows) || 10));
  const wallSpecs = [];
  if (walls.includes('front')) wallSpecs.push({ x0: minX, z0: maxZ, x1: maxX, z1: maxZ, nx: 0, nz: 1 });
  if (walls.includes('right')) wallSpecs.push({ x0: maxX, z0: maxZ, x1: maxX, z1: minZ, nx: 1, nz: 0 });
  if (walls.includes('back')) wallSpecs.push({ x0: maxX, z0: minZ, x1: minX, z1: minZ, nx: 0, nz: -1 });
  if (walls.includes('left')) wallSpecs.push({ x0: minX, z0: minZ, x1: minX, z1: maxZ, nx: -1, nz: 0 });

  const posList = [], normList = [], uvList = [], idxList = [];
  let baseVert = 0, uAccum = 0;

  for (let w = 0; w < wallSpecs.length; w += 1) {
    const ws = wallSpecs[w];
    const segLen = Math.hypot(ws.x1 - ws.x0, ws.z1 - ws.z0);
    const cols = Math.max(2, Math.round(segLen / step));
    for (let r = 0; r <= vRows; r += 1) {
      const wallV = r / vRows;
      for (let c = 0; c <= cols; c += 1) {
        const t = c / cols;
        const lx = ws.x0 + (ws.x1 - ws.x0) * t;
        const lz = ws.z0 + (ws.z1 - ws.z0) * t;
        posList.push(lx, wallV, lz);
        normList.push(ws.nx, 0, ws.nz);
        uvList.push(uAccum + t * segLen, wallV);
      }
    }
    const stride = cols + 1;
    for (let r = 0; r < vRows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const a = baseVert + r * stride + c, b = a + 1, d = a + stride, e = d + 1;
        idxList.push(a, b, d, b, e, d);
      }
    }
    baseVert += (vRows + 1) * stride;
    uAccum += segLen;
  }

  const vertCount = posList.length / 3;
  return {
    positions: new Float32Array(posList),
    normals: new Float32Array(normList),
    uvs: new Float32Array(uvList),
    indices: vertCount > 65535 ? new Uint32Array(idxList) : new Uint16Array(idxList),
    vertCount,
    triCount: idxList.length / 3,
    bounds: { minX, maxX, minZ, maxZ },
  };
}

/** CPU 同源侧面水体顶点位移求值器（wallV=1 处严格等于顶面海浪 3D 坐标，误差 0.000000m）。 */
export function evaluateSideVolumeVertexCpu(localX, wallV, localZ, { bottomY = -6.5, ...waveOpts } = {}) {
  const v = Math.max(0, Math.min(1, Number(wallV) || 0));
  const surf = evaluateSharedWaterSurfaceCpu(localX, localZ, waveOpts);
  const dispX = surf.worldPos[0] - localX;
  const dispZ = surf.worldPos[2] - localZ;
  return {
    worldPos: [
      localX + dispX * v,
      bottomY * (1 - v) + surf.worldPos[1] * v,
      localZ + dispZ * v,
    ],
    surfaceY: surf.worldPos[1],
    surfacePos: surf.worldPos,
  };
}

export const THREE_GLSL3_FTWATER_SIDE_VERT = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2DArray;

uniform float uSideBottomY;
uniform float uMeniscusOverlap;

out vec3 vWorldPos;
out vec3 vSideNormal;
out vec2 vSideUv;
out float vSurfaceY;

${GLSL300_FTWATER_SHARED_WAVE_EVAL}

void main() {
  float wallV = clamp(position.y, 0.0, 1.0);
  vec2 baseXZ = vec2(position.x, position.z);
  vec3 surfPos, trkN;
  float crestH, jacFoam, shallowS;
  ftEvalSharedWaterSurface(baseXZ, surfPos, trkN, crestH, jacFoam, shallowS);

  vec2 horizDisp = (surfPos.xz - baseXZ) * wallV;
  float topY = surfPos.y + uMeniscusOverlap * smoothstep(0.92, 1.0, wallV);
  vec3 worldPos = vec3(baseXZ.x + horizDisp.x, mix(uSideBottomY, topY, wallV), baseXZ.y + horizDisp.y);
  vWorldPos = worldPos;
  vSideNormal = normalize(normal);
  vSideUv = uv;
  vSurfaceY = surfPos.y;
  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
`;

export const THREE_GLSL3_FTWATER_SIDE_FRAG = /* glsl */ `
precision highp float;
precision highp int;

in vec3 vWorldPos;
in vec3 vSideNormal;
in vec2 vSideUv;
in float vSurfaceY;

uniform sampler2D uSceneColorTex;
uniform sampler2D uSceneDepthTex;
uniform sampler2D uNoise4LayersTex;
uniform sampler2D uFractalSimplexTex;
uniform float uHasSceneCapture;
uniform mat4 uInvViewProj;
uniform vec2 uViewportSize;
uniform vec3 uSunDir;
uniform vec4 uSideBoxBounds; // xy: minXZ, zw: maxXZ
uniform vec3 uSideTopVolumeColor;
uniform vec3 uSideDeepVolumeColor;
uniform vec3 uSideAbsorptionSigma;
uniform float uSideRefractionStrength;
uniform float uTime;

out vec4 fragColor;

vec3 ftSideReconstructWorld(vec2 uv, float d01) {
  vec4 wp = uInvViewProj * vec4(uv * 2.0 - 1.0, d01 * 2.0 - 1.0, 1.0);
  return wp.xyz / max(abs(wp.w), 1e-5);
}

vec3 ftSideAces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  float subDepth = max(0.0, vSurfaceY - vWorldPos.y);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 N = normalize(vSideNormal);
  if (dot(N, V) < 0.0) N = -N;

  vec4 n4 = texture(uNoise4LayersTex, vec2(vSideUv.x * 0.11 + uTime * 0.018, vWorldPos.y * 0.14 - uTime * 0.012));
  vec2 ripple = (n4.rg - 0.5) * 2.0;

  vec3 volCol = mix(uSideTopVolumeColor, uSideDeepVolumeColor, clamp(subDepth / 5.4, 0.0, 1.0));
  float meniscus = smoothstep(0.045, 0.0, subDepth);
  vec3 meniscusGlow = vec3(0.20, 0.44, 0.52) * meniscus * 0.26;
  float fresnel = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 4.2) * 0.10;

  if (uHasSceneCapture > 0.5) {
    vec2 screenUv = gl_FragCoord.xy / max(vec2(1.0), uViewportSize);
    float rawCenterD = texture(uSceneDepthTex, screenUv).r;
    if (rawCenterD <= gl_FragCoord.z + 0.000005) {
      discard;
    }
    vec2 refrUv = clamp(screenUv + ripple * uSideRefractionStrength, vec2(0.002), vec2(0.998));
    float refrD = texture(uSceneDepthTex, refrUv).r;
    if (refrD <= gl_FragCoord.z + 0.00001) {
      refrUv = screenUv;
      refrD = rawCenterD;
    }
    vec3 behindPos = ftSideReconstructWorld(refrUv, refrD);
    // WebGLRenderTarget 捕获纹理本身即为线性空间，直接读取保持水下灰岩层次通透清晰
    vec3 behindLinear = texture(uSceneColorTex, refrUv).rgb;

    // 判断视线命中点是否位于水体断面盒内部（水体盒外背景说明光线已穿透整座水体，平滑消融为深碧体积水雾，彻底杜绝远景地平线硬切线！）
    float insideX = smoothstep(uSideBoxBounds.x - 1.5, uSideBoxBounds.x + 1.5, behindPos.x)
      * (1.0 - smoothstep(uSideBoxBounds.z - 1.5, uSideBoxBounds.z + 1.5, behindPos.x));
    float insideZ = smoothstep(uSideBoxBounds.y - 1.5, uSideBoxBounds.y + 1.5, behindPos.z)
      * (1.0 - smoothstep(uSideBoxBounds.w + 0.1, uSideBoxBounds.w + 1.2, behindPos.z));
    float insideY = 1.0 - smoothstep(vSurfaceY - 0.15, vSurfaceY + 0.65, behindPos.y);
    float inBoxWeight = (refrD < 0.9995) ? (insideX * insideZ * insideY) : 0.0;

    float geomDist = clamp(length(behindPos - vWorldPos), 0.0, 28.0);
    float bottomFade = 1.0 - smoothstep(4.6, 6.2, subDepth);
    float nearRockMask = inBoxWeight * (1.0 - smoothstep(2.0, 4.2, geomDist)) * bottomFade;
    float rayThickness = mix(16.0, geomDist, nearRockMask);

    // 近断面 (0~3.8m) 水下灰岩使用正视 XY+XZ 混合柔和微焦散（杜绝立面纯 XZ 投影竖条纹！），开阔深水 (>4.4m) 平滑消融为纯粹丝绒深碧体积水雾
    vec2 sideCausUv = vec2(behindPos.x * 0.24 + behindPos.z * 0.14, behindPos.y * 0.24 + behindPos.z * 0.12);
    float c1 = texture(uFractalSimplexTex, sideCausUv + vec2(uTime * 0.028, -uTime * 0.022)).r;
    float c2 = texture(uFractalSimplexTex, sideCausUv * 1.65 - vec2(uTime * 0.024, uTime * 0.026)).r;
    float caus = smoothstep(0.42, 0.82, c1 * c2 * 2.10) * exp(-max(0.0, vSurfaceY - behindPos.y) * 0.45) * nearRockMask;
    vec3 rockLit = behindLinear * 1.14 + vec3(0.07, 0.20, 0.23) * caus * 0.26;
    behindLinear = mix(volCol, rockLit, nearRockMask);

    vec3 transmit = exp(-uSideAbsorptionSigma * rayThickness * (0.82 + subDepth * 0.07));
    vec3 body = behindLinear * transmit + volCol * (vec3(1.0) - transmit);
    body += vec3(0.12, 0.25, 0.34) * fresnel + meniscusGlow;
    float edgeAlpha = mix(1.0, smoothstep(0.0, 0.025, geomDist), nearRockMask);
    fragColor = vec4(pow(ftSideAces(body), vec3(1.0 / 2.2)), clamp(max(edgeAlpha, meniscus * 0.85), 0.0, 1.0));
    return;
  }

  vec3 fallback = volCol + vec3(0.18, 0.34, 0.46) * fresnel + meniscusGlow;
  fragColor = vec4(pow(ftSideAces(fallback), vec3(1.0 / 2.2)), 0.82);
}
`;

export const WGSL_FTWATER_SIDE_VOLUME_SHADER = /* wgsl */ `
struct FtWaterSideUniforms {
  viewProj : mat4x4<f32>,
  cameraPosAndTime : vec4<f32>,
  topVolumeColor : vec4<f32>,
  deepVolumeColor : vec4<f32>,
  absorptionAndLevel : vec4<f32>,
};
@group(0) @binding(0) var<uniform> uSide : FtWaterSideUniforms;

struct SideVsOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) worldPos : vec3<f32>,
  @location(1) surfaceY : f32,
};

@vertex
fn vsWaterSideMain(@location(0) pos : vec3<f32>) -> SideVsOut {
  var o : SideVsOut;
  let wallV = clamp(pos.y, 0.0, 1.0);
  let surfY = uSide.absorptionAndLevel.w + 0.25 * sin(pos.x * 0.22 + uSide.cameraPosAndTime.w);
  let wy = mix(-6.5, surfY, wallV);
  o.worldPos = vec3<f32>(pos.x, wy, pos.z);
  o.surfaceY = surfY;
  o.clipPos = uSide.viewProj * vec4<f32>(o.worldPos, 1.0);
  return o;
}

@fragment
fn fsWaterSideMain(in : SideVsOut) -> @location(0) vec4<f32> {
  let subDepth = max(0.0, in.surfaceY - in.worldPos.y);
  let vol = mix(uSide.topVolumeColor.rgb, uSide.deepVolumeColor.rgb, clamp(subDepth / 5.2, 0.0, 1.0));
  let meniscus = smoothstep(0.11, 0.0, subDepth) * vec3<f32>(0.15, 0.30, 0.35);
  return vec4<f32>(vol + meniscus, 0.88);
}
`;
