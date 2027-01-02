// Decision193SkyboxOrthoAndWaterOptics.test.mjs — 决策 #193 Wave 1A 专项回归单测（<=290L · 0空catch · 0盘符）。
// 覆盖：
//   1. FT VM 正交相机平移 100m & 缩放天穹射线严格 0 跳变（<1e-6）+ 透视通用射线收敛 + 无纯色块展开；
//   2. FT VM Sky1 双层球壳积云/卷云自阴影与太阳银边对齐 FtSky1CloudDome（0 外部贴图 / 0 StorageBuffer / 暗夜诚实）；
//   3. FTWater N·V Fresnel 近/远双色（N·V=1.0 趋近 nearWaterColor，N·V=0.05 趋近 farWaterColor + 实时 Uniform 同步）；
//   4. FTWater FlowMap 静海非零且随 flowStrength 单调增强 + windSpeed (3→22 m/s) 全 3 轨显著联动 + 4 轮 +0/+0 与卫生门禁。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  computeAtmosphereSkyRayCpu,
  evaluateSky1DualLayerCloudsCpu,
  evaluatePowerSky1Cpu,
  WGSL_FT_SKY1_PROCEDURAL_SNIPPET,
  WGSL_WEBGPU_ATMOSPHERE_COMPOSITE_COMPUTE,
} from '../foundation/atmosphere/index.js';
import {
  FT_WATER2_FRESNEL_COLOR_DEFAULTS,
  FT_WATER2_TRACKS,
  FT_WATER_FLOW_PRESETS,
  evaluateFtWater2OpticsCpu,
  evaluateWaterWindResponseCpu,
  evaluateWaterFlowContributionCpu,
  evaluateFlowFieldAtWorld,
  resolveWaterFlowWeight,
  WGSL_FTWATER2_OPTICAL_SHADER,
  THREE_GLSL3_FTWATER2_VERT,
  THREE_GLSL3_FTWATER2_FRAG,
  mountFtWater2ToThree,
} from '../rendering/water/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

function makeLookBasis(yawRad, pitchRad) {
  const cy = Math.cos(yawRad), sy = Math.sin(yawRad), cp = Math.cos(pitchRad), sp = Math.sin(pitchRad);
  const fwd = [sy * cp, sp, -cy * cp];
  const rLen = Math.hypot(cy, sy) || 1;
  const right = [cy / rLen, 0, sy / rLen];
  const up = [
    right[1] * fwd[2] - right[2] * fwd[1],
    right[2] * fwd[0] - right[0] * fwd[2],
    right[0] * fwd[1] - right[1] * fwd[0],
  ];
  return { right, up, fwd };
}

/** 构造标准 Three.js 约定列主序 invViewProj（正交矩阵：第 4 行为 [0,0,0,1]，ndcZ=-1 近面，+1 远面）。 */
function makeOrthoInvVp({ pos = [0, 20, 40], yaw = 0.25, pitch = -0.15, halfW = 32, halfH = 18, near = 0.5, far = 2400 } = {}) {
  const { right, up, fwd } = makeLookBasis(yaw, pitch);
  const zHalf = (far - near) * 0.5;
  const zMid = (far + near) * 0.5;
  const m = new Float32Array(16);
  // invV * invP_ortho：col0=halfW*R, col1=halfH*U, col2=zHalf*F, col3=pos + zMid*F
  m[0] = right[0] * halfW; m[1] = right[1] * halfW; m[2] = right[2] * halfW; m[3] = 0;
  m[4] = up[0] * halfH;    m[5] = up[1] * halfH;    m[6] = up[2] * halfH;    m[7] = 0;
  m[8] = fwd[0] * zHalf;   m[9] = fwd[1] * zHalf;   m[10] = fwd[2] * zHalf;  m[11] = 0;
  m[12] = pos[0] + fwd[0] * zMid; m[13] = pos[1] + fwd[1] * zMid; m[14] = pos[2] + fwd[2] * zMid; m[15] = 1;
  return { invVp: m, right, up, fwd };
}

/** 构造标准 Three.js 约定列主序透视 invViewProj（fovY/aspect/near/far）。 */
function makePerspInvVp({ pos = [5, 12, 30], yaw = 0.3, pitch = -0.1, fovDeg = 60, aspect = 16 / 9, near = 0.1, far = 6000 } = {}) {
  const { right, up, fwd } = makeLookBasis(yaw, pitch);
  const t = Math.tan((fovDeg * Math.PI) / 360);
  const c0 = t * aspect, c1 = t;
  const invA = -(far - near) / (2 * far * near);
  const invB = (far + near) / (2 * far * near);
  // invP_persp = [[c0,0,0,0],[0,c1,0,0],[0,0,0,-1],[0,0,invA,invB]] (row-wise)
  // invV = [R, U, -F, P] (col-wise)
  const m = new Float32Array(16);
  m[0] = right[0] * c0; m[1] = right[1] * c0; m[2] = right[2] * c0; m[3] = 0;
  m[4] = up[0] * c1;    m[5] = up[1] * c1;    m[6] = up[2] * c1;    m[7] = 0;
  m[8] = pos[0] * invA; m[9] = pos[1] * invA; m[10] = pos[2] * invA; m[11] = invA;
  m[12] = fwd[0] + pos[0] * invB; m[13] = fwd[1] + pos[1] * invB; m[14] = fwd[2] + pos[2] * invB; m[15] = invB;
  return { invVp: m, right, up, fwd };
}

function createWaterMockThree() {
  let liveGeo = 0, liveMat = 0, liveTex = 0;
  class BufferAttribute { constructor(a, s) { this.array = a; this.itemSize = s; this.count = a.length / s; } }
  class BufferGeometry { constructor() { liveGeo += 1; this.attributes = {}; this.index = null; this._d = false; } setAttribute(k, a) { this.attributes[k] = a; } setIndex(a) { this.index = a; } dispose() { if (!this._d) { this._d = true; liveGeo -= 1; } } }
  class ShaderMaterial { constructor(o) { liveMat += 1; Object.assign(this, o); this._d = false; } dispose() { if (!this._d) { this._d = true; liveMat -= 1; } } }
  class DataTexture { constructor(d, w, h) { liveTex += 1; this.data = d; this.width = w; this.height = h; this._d = false; } dispose() { if (!this._d) { this._d = true; liveTex -= 1; } } }
  class DataArrayTexture extends DataTexture { constructor(d, w, h, l) { super(d, w, h); this.depth = l; } }
  class Mesh { constructor(g, m) { this.geometry = g; this.material = m; this.visible = true; } }
  class Color {
    constructor(r = 0, g = 0, b = 0) { this.r = r; this.g = g; this.b = b; this.setRgbCalls = 0; }
    setRGB(r, g, b) { this.r = r; this.g = g; this.b = b; this.setRgbCalls += 1; return this; }
    set() { throw new Error('真实 Three.js Color.set 不接受 (r,g,b) 三参，须调用 setRGB'); }
  }
  class Vector2 { constructor(x = 0, y = 0) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; } }
  class Vector3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; } }
  class Vector4 { constructor(x = 0, y = 0, z = 0, w = 0) { this.x = x; this.y = y; this.z = z; this.w = w; } set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; } }
  class Matrix4 { constructor() { this.elements = new Float32Array(16); } multiplyMatrices() { return this; } }
  return {
    counts: () => ({ liveGeo, liveMat, liveTex }),
    THREE: {
      GLSL3: '300 es', FrontSide: 0, DoubleSide: 2, RGBAFormat: 1023, UnsignedByteType: 1009,
      RepeatWrapping: 1000, ClampToEdgeWrapping: 1001, LinearFilter: 1006, NormalBlending: 1,
      BufferAttribute, BufferGeometry, ShaderMaterial, DataTexture, DataArrayTexture, Mesh, Color, Vector2, Vector3, Vector4, Matrix4,
    },
  };
}

test('D193-01 [P0]: FT VM 正交相机平移 100m & 缩放天穹方向 0 跳变 (<1e-6)，透视射线精确收敛且 WGSL 0 StorageBuffer', () => {
  const oBase = makeOrthoInvVp({ pos: [0, 20, 40], yaw: 0.4, pitch: 0.12, halfW: 32, halfH: 18 });
  const oMoved = makeOrthoInvVp({ pos: [100, 65, -80], yaw: 0.4, pitch: 0.12, halfW: 32, halfH: 18 });
  const oZoomed = makeOrthoInvVp({ pos: [100, 65, -80], yaw: 0.4, pitch: 0.12, halfW: 128, halfH: 72 });
  const oRotated = makeOrthoInvVp({ pos: [0, 20, 40], yaw: 1.15, pitch: 0.12, halfW: 32, halfH: 18 });

  const uvs = [[0.1, 0.1], [0.5, 0.1], [0.9, 0.1], [0.1, 0.5], [0.5, 0.5], [0.9, 0.5], [0.1, 0.9], [0.5, 0.9], [0.9, 0.9]];
  let maxMoveErr = 0, maxZoomErr = 0;
  for (const uv of uvs) {
    const r0 = computeAtmosphereSkyRayCpu(uv, oBase.invVp, { width: 1920, height: 1080 });
    const r1 = computeAtmosphereSkyRayCpu(uv, oMoved.invVp, { width: 1920, height: 1080 });
    const r2 = computeAtmosphereSkyRayCpu(uv, oZoomed.invVp, { width: 1920, height: 1080 });
    assert.equal(r0.isOrthographic, true, '必须由 invViewProj 自动识别正交矩阵');
    assert.equal(r1.isOrthographic, true);
    maxMoveErr = Math.max(maxMoveErr, Math.hypot(r0.viewDir[0] - r1.viewDir[0], r0.viewDir[1] - r1.viewDir[1], r0.viewDir[2] - r1.viewDir[2]));
    maxZoomErr = Math.max(maxZoomErr, Math.hypot(r0.viewDir[0] - r2.viewDir[0], r0.viewDir[1] - r2.viewDir[1], r0.viewDir[2] - r2.viewDir[2]));
  }
  assert.ok(maxMoveErr < 1e-6, `正交相机平移 >100m 天空方向跳变须 <1e-6，实得 ${maxMoveErr}`);
  assert.ok(maxZoomErr < 1e-6, `正交相机缩放 4x 天空方向跳变须 <1e-6，实得 ${maxZoomErr}`);

  // 确认屏幕左右边界具温和视场展宽（非纯色块），且旋转相机时天穹方向平滑跟随
  const leftR = computeAtmosphereSkyRayCpu([0.05, 0.5], oBase.invVp, { width: 1920, height: 1080 });
  const rightR = computeAtmosphereSkyRayCpu([0.95, 0.5], oBase.invVp, { width: 1920, height: 1080 });
  const dotLR = leftR.viewDir[0] * rightR.viewDir[0] + leftR.viewDir[1] * rightR.viewDir[1] + leftR.viewDir[2] * rightR.viewDir[2];
  assert.ok(dotLR < 0.85, `正交天穹左右边界须平滑展宽避免纯色块，dot=${dotLR}`);
  const cBase = computeAtmosphereSkyRayCpu([0.5, 0.5], oBase.invVp, { width: 1920, height: 1080 });
  const cRot = computeAtmosphereSkyRayCpu([0.5, 0.5], oRotated.invVp, { width: 1920, height: 1080 });
  assert.ok(Math.hypot(cBase.viewDir[0] - cRot.viewDir[0], cBase.viewDir[1] - cRot.viewDir[1], cBase.viewDir[2] - cRot.viewDir[2]) > 0.5);

  // 透视相机通用射线精确收敛到相机主轴与视锥角
  const pCam = makePerspInvVp({ pos: [12, 35, 90], yaw: 0.35, pitch: -0.1, fovDeg: 60, aspect: 16 / 9 });
  const pCenter = computeAtmosphereSkyRayCpu([0.5, 0.5], pCam.invVp, { width: 1920, height: 1080 });
  assert.equal(pCenter.isOrthographic, false, '透视矩阵不得误判为正交');
  const dotFwd = pCenter.viewDir[0] * pCam.fwd[0] + pCenter.viewDir[1] * pCam.fwd[1] + pCenter.viewDir[2] * pCam.fwd[2];
  assert.ok(dotFwd > 0.99999, `透视中心射线须与相机朝向重合，dot=${dotFwd}`);

  assert.ok(WGSL_WEBGPU_ATMOSPHERE_COMPOSITE_COMPUTE.includes('ftComputeAtmosphereSkyRay('));
  assert.equal(WGSL_WEBGPU_ATMOSPHERE_COMPOSITE_COMPUTE.includes('var<storage'), false);
});

test('D193-02 [P0]: FT VM Sky1 升级双层球壳积云+高空卷云+自阴影银边对齐 FtSky1CloudDome（零贴图、零奇点）', () => {
  const daySun = { enabled: true, direction: [0.42, 0.52, -0.744], color: [1.0, 0.95, 0.86], intensity: 3.1 };
  const zenith = evaluatePowerSky1Cpu([0, 1, 0], daySun, { cloudEnabled: false });
  assert.ok(zenith[2] > zenith[0] * 2.0, `日间天顶须呈现通透深钴蓝基调，实得 ${zenith}`);

  let maxCumulus = 0, maxCirrus = 0, maxAlpha = 0, minLum = 99, maxLum = 0;
  for (let i = 0; i < 36; i += 1) {
    const az = (i / 36) * Math.PI * 2;
    for (const el of [0.18, 0.42, 0.72]) {
      const ch = Math.sqrt(1 - el * el);
      const d = evaluateSky1DualLayerCloudsCpu([Math.cos(az) * ch, el, Math.sin(az) * ch], daySun.direction, daySun.color, { cloudScale: 0.22, cloudSpeed: 0.018, cloudIntensity: 1.05, exposure: 1.15 }, 0);
      maxCumulus = Math.max(maxCumulus, d.cumulusMask);
      maxCirrus = Math.max(maxCirrus, d.cirrusMask);
      maxAlpha = Math.max(maxAlpha, d.alpha);
      const lum = d.cloudRgb[0] + d.cloudRgb[1] + d.cloudRgb[2];
      if (d.cumulusMask > 0.2) { minLum = Math.min(minLum, lum); maxLum = Math.max(maxLum, lum); }
    }
  }
  assert.ok(maxCumulus > 0.45, `须生成饱满积云团簇，实得 maxCumulus=${maxCumulus}`);
  assert.ok(maxCirrus > 0.12, `须生成高空卷云层，实得 maxCirrus=${maxCirrus}`);
  assert.ok(maxAlpha > 0.45 && maxLum > minLum * 1.12, `云层须具备太阳自阴影明暗层次 (min=${minLum}, max=${maxLum})`);

  const atHor = evaluateSky1DualLayerCloudsCpu([1, 0.001, 0], daySun.direction, daySun.color, { cloudScale: 0.22 }, 0);
  assert.ok(Number.isFinite(atHor.shellDist) && atHor.shellDist < 12.0 && atHor.alpha < 0.05, '地平线球壳投影须有限无奇点且平滑消融');
  assert.ok(WGSL_FT_SKY1_PROCEDURAL_SNIPPET.includes('fn ftEvalSky1DualClouds('));
});

test('D193-03 [P0]: FTWater N·V Fresnel 近/远双色（N·V=1.0 趋近 nearWaterColor、N·V=0.05 趋近 farWaterColor + Mounter 同步）', () => {
  const near = FT_WATER2_FRESNEL_COLOR_DEFAULTS.nearWaterColor;
  const far = FT_WATER2_FRESNEL_COLOR_DEFAULTS.farWaterColor;
  const steep = evaluateFtWater2OpticsCpu({ normalWS: [0, 1, 0], viewDirWS: [0, 1, 0], nearWaterColor: near, farWaterColor: far, fresnelColorPower: 3.2 });
  const grazing = evaluateFtWater2OpticsCpu({ normalWS: [0, 1, 0], viewDirWS: [0, 0.05, Math.sqrt(1 - 0.0025)], nearWaterColor: near, farWaterColor: far, fresnelColorPower: 3.2 });

  assert.ok(steep.fresnelColorT < 1e-6, `垂直俯视 N·V=1.0 时 fresnelColorT 须为 0，实得 ${steep.fresnelColorT}`);
  const distSteepToNear = Math.hypot(steep.fresnelWaterColor[0] - near[0], steep.fresnelWaterColor[1] - near[1], steep.fresnelWaterColor[2] - near[2]);
  assert.ok(distSteepToNear < 1e-6, `N·V=1.0 须严格收敛到 nearWaterColor，误差 ${distSteepToNear}`);

  assert.ok(grazing.fresnelColorT > 0.80, `掠射 N·V=0.05 时 fresnelColorT 须 >0.80，实得 ${grazing.fresnelColorT}`);
  const distGrazToFar = Math.hypot(grazing.fresnelWaterColor[0] - far[0], grazing.fresnelWaterColor[1] - far[1], grazing.fresnelWaterColor[2] - far[2]);
  const distGrazToNear = Math.hypot(grazing.fresnelWaterColor[0] - near[0], grazing.fresnelWaterColor[1] - near[1], grazing.fresnelWaterColor[2] - near[2]);
  assert.ok(distGrazToFar < distGrazToNear * 0.25, `N·V=0.05 须显著趋近 farWaterColor (toFar=${distGrazToFar}, toNear=${distGrazToNear})`);

  assert.ok(THREE_GLSL3_FTWATER2_FRAG.includes('uNearWaterColor') && THREE_GLSL3_FTWATER2_FRAG.includes('uFarWaterColor') && THREE_GLSL3_FTWATER2_FRAG.includes('uFresnelColorPower'));
  assert.ok(WGSL_FTWATER2_OPTICAL_SHADER.includes('nearWaterColor') && WGSL_FTWATER2_OPTICAL_SHADER.includes('farWaterColor') && WGSL_FTWATER2_OPTICAL_SHADER.includes('fresnelColorT'));
});

test('D193-04 [P0]: FTWater FlowMap 静海非零且随流速单调增强 + windSpeed(3→22 m/s) 全 3 轨联动 + 4 轮 +0/+0 与代码卫生', () => {
  // 1) 根治 step(0.5, uFlowParams.z) 归零 Bug：静海预设下必须非零且随 flowStrength 单调递增
  assert.equal(THREE_GLSL3_FTWATER2_FRAG.includes('step(0.5, uFlowParams.z)'), false, '严禁残留 step(0.5, uFlowParams.z) 静海归零 Bug');
  assert.ok(THREE_GLSL3_FTWATER2_FRAG.includes('clamp(uFlowParams.z, 0.0, 2.0)'), 'FlowMap 须采用连续权重 clamp(uFlowParams.z, 0.0, 2.0)');
  const stillW = resolveWaterFlowWeight(FT_WATER_FLOW_PRESETS.STILL_OCEAN);
  assert.ok(stillW >= 0.5, `still_ocean 连续流场权重须清晰非零，实得 ${stillW}`);
  const stillField = evaluateFlowFieldAtWorld(FT_WATER_FLOW_PRESETS.STILL_OCEAN, 4, -8);
  const fLow = evaluateWaterFlowContributionCpu([stillField.u, stillField.v], stillField.speedMask, stillW, 0.2);
  const fMid = evaluateWaterFlowContributionCpu([stillField.u, stillField.v], stillField.speedMask, stillW, 1.0);
  const fHigh = evaluateWaterFlowContributionCpu([stillField.u, stillField.v], stillField.speedMask, stillW, 2.0);
  assert.ok(fLow.effectiveMag > 0.01 && fMid.effectiveMag > fLow.effectiveMag * 4 && fHigh.effectiveMag > fMid.effectiveMag * 1.9);

  // 2) windSpeed (3 → 12.5 → 22 m/s) 在全部 3 轨产生大幅单调位移/微浪流速/法线斜率/白沫增益
  for (const trk of [FT_WATER2_TRACKS.FFT_WEBGPU, FT_WATER2_TRACKS.BLENDER_BAKED, FT_WATER2_TRACKS.GERSTNER_FALLBACK]) {
    const w3 = evaluateWaterWindResponseCpu(3, trk);
    const w12 = evaluateWaterWindResponseCpu(12.5, trk);
    const w22 = evaluateWaterWindResponseCpu(22, trk);
    assert.ok(w3.ampMul < w12.ampMul && w12.ampMul < w22.ampMul && w22.ampMul / w3.ampMul > 3.5, `${trk} 振幅随风速增幅不足`);
    assert.ok(w3.speedMul < w22.speedMul && w22.speedMul / w3.speedMul > 4.0, `${trk} 微浪流速随风速增幅不足`);
    assert.ok(w3.slopeMul < w22.slopeMul && w22.slopeMul / w3.slopeMul > 4.0, `${trk} 碎浪法线锐度随风速增幅不足`);
    assert.ok(w3.foamMul < w22.foamMul && w22.foamMul / w3.foamMul > 10.0, `${trk} 白沫覆盖随风速增幅不足`);
  }
  assert.ok(THREE_GLSL3_FTWATER2_VERT.includes('uniform float uWindSpeed;') && THREE_GLSL3_FTWATER2_FRAG.includes('uniform float uWindSpeed;'));

  // 3) Mounter 全量实时调参（含真实 Three.js Color.setRGB 校验、3 轨风速 + FFT maxRange 刷新、4 轮 +0/+0）
  const tracker = createWaterMockThree();
  const sceneSet = new Set();
  const mockScene = { add(o) { sceneSet.add(o); }, remove(o) { sceneSet.delete(o); } };
  for (let round = 0; round < 4; round += 1) {
    const m = mountFtWater2ToThree({
      THREE: tracker.THREE, scene: mockScene,
      cutawayBox: { enabled: true, unifiedCube: true, minX: -12, maxX: 12, minZ: -10, maxZ: 8, bottomY: -6.0, stepMeters: 1.0 },
      controllerOptions: { noCommercial: true, liveCpuFftBridgeResolution: 32, preferredTrack: FT_WATER2_TRACKS.FFT_WEBGPU },
    });
    const u = m.material.uniforms;
    assert.ok(u.uFlowParams.value.z >= 0.5, 'Mounter 默认静海 uFlowParams.z 须非零有效');
    m.setOpticalParams({ nearWaterColor: [0.05, 0.52, 0.48], farWaterColor: [0.01, 0.04, 0.22], fresnelColorPower: 4.0, flowStrength: 1.6 });
    assert.ok(u.uNearWaterColor.value.setRgbCalls >= 1 && Math.abs(u.uNearWaterColor.value.g - 0.52) < 1e-6);
    assert.ok(u.uFarWaterColor.value.setRgbCalls >= 1 && Math.abs(u.uFarWaterColor.value.b - 0.22) < 1e-6);
    assert.equal(u.uFresnelColorPower.value, 4.0);
    assert.equal(u.uFlowParams.value.x, 1.6);

    m.setOpticalParams({ windSpeed: 3.0 });
    m.update(1 / 60, { position: { x: 0, y: 5, z: 12 } });
    const rangeLow = u.uFftMaxRanges.value.x + u.uFftMaxRanges.value.y + u.uFftMaxRanges.value.z;
    assert.equal(u.uWindSpeed.value, 3.0);

    m.setOpticalParams({ windSpeed: 22.0 });
    m.update(1 / 60, { position: { x: 0, y: 5, z: 12 } });
    const rangeHigh = u.uFftMaxRanges.value.x + u.uFftMaxRanges.value.y + u.uFftMaxRanges.value.z;
    assert.equal(u.uWindSpeed.value, 22.0);
    assert.ok(rangeHigh > rangeLow * 1.5, `FFT 轨 22 m/s 须同步刷新 uFftMaxRanges (${rangeLow} -> ${rangeHigh})`);
    assert.equal(m.getDiagnostics().windSpeed, 22.0);

    m.dispose();
    assert.equal(sceneSet.size, 0);
    assert.deepEqual(tracker.counts(), { liveGeo: 0, liveMat: 0, liveTex: 0 });
  }

  // 4) 行预算、L0 纯净度、0 空 catch、0 盘符、0 裸 THREE.* 与 0 外部粒子商标词门禁
  const budgets = [
    ['foundation/atmosphere/FtSky1DualCloudHelper.js', 280],
    ['foundation/atmosphere/FtSky1ProceduralWgsl.js', 320],
    ['foundation/atmosphere/WebGpuAtmosphereCompositePass.js', 365],
    ['rendering/water/FtWater2OpticsMath.js', 240],
    ['rendering/water/FtWaterFlowMap.js', 220],
    ['rendering/water/FtWater2OpticalShaders.js', 340],
    ['rendering/water/FtWater2ThreeMounter.js', 400],
    ['tests/Decision193SkyboxOrthoAndWaterOptics.test.mjs', 290],
  ];
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\/[^\n]*)?\s*\}/;
  const driveRe = new RegExp('(?:file:///[A-Za-z]:|(?:^|[\\s"\'`(,=])[A-Za-z]:[/\\\\])');
  const bareThreeRe = /\bTHREE\.[A-Z]/;
  for (const [rel, cap] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} (${lines}L) 超出行预算 <=${cap}L`);
    assert.equal(emptyCatchRe.test(src), false, `${rel} 存在空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 存在硬编码盘符`);
    if (!rel.startsWith('tests/')) {
      assert.equal(bareThreeRe.test(src), false, `${rel} 禁止裸 THREE.* 引用`);
      assert.equal(src.includes('.inner' + 'HTML'), false, `${rel} 禁止动态 HTML 拼接`);
    }
    if (rel.startsWith('foundation/')) {
      assert.equal(/\b(document|window|HTMLElement)\b/.test(src), false, `L0 ${rel} 禁止 DOM 依赖`);
    }
  }
});
