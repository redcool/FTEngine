// Decision147Sky1SphereFogSimpleDof.test.mjs — 决策 #147 Wave 1 专项回归单测（<=360L · 0空catch · 0盘符）。
// 覆盖：
//   1. PowerPost SimpleDOF：Reversed-Z -> 真实相机米制线性深度、中间清晰焦段 + 前景/远景严格对称模糊、_Debug 红色可视化、4K 0-BindGroup 与 +0/+0；
//   2. Froxel 3D uFrox[23] === curMieG (-0.85~0.92) 修复 + PowerXXX SphereFog 三端同源（球形距离双色 + 高度雾 + 流动梯度噪声）；
//   3. PowerLit Sky1（光学厚度积分 + HG 相位太阳/月亮 + CalcCloud2 地平线透视流动云层）+ 主方向光唯一权威（无主光时主平行光严格归零）；
//   4. PostProcess Inspector 双向绑定、v0920/v1000 接入契约与全改动模块行数/0空catch/0盘符/0 innerHTML 卫生审计。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createFtConfigRegistry } from '../foundation/config-system/index.js';
import {
  reconstructLinearEyeDepthCpu,
  evaluatePowerSimpleDofRateCpu,
  evaluatePowerSimpleDofPixelCpu,
  createWebGpuSimpleDofPass,
  WGSL_WEBGPU_SIMPLE_DOF_COMPUTE,
  WGSL_WEBGPU_SIMPLE_DOF_UPSAMPLE,
} from '../foundation/post-process/index.js';
import {
  FT_FOG_MODES,
  FT_SKY_MODES,
  calcSphereFogFactorsCpu,
  calcSphereFogNoiseCpu,
  evaluateFtSphereFogCpu,
  WGSL_FT_SPHERE_FOG_SNIPPET,
  GLSL300_FT_SPHERE_FOG_SNIPPET,
  normalizeMainDirectionalLight,
  evaluatePowerSky1Cpu,
  deriveSky1EnvironmentFromMainLight,
  evaluateAtmosphereFromMainLight,
  WGSL_FT_SKY1_PROCEDURAL_SNIPPET,
  createWebGpuAtmosphericSkyLutSystem,
  createWebGpuAtmosphereCompositePass,
} from '../foundation/atmosphere/index.js';
import { POST_PROCESS_EFFECT_SPECS, renderPostProcessInspectorSection } from '../editor/FtPostProcessInspectorView.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

function createMockWebGpuEnv() {
  let liveTex = 0, liveBuf = 0, bgCount = 0, viewSeq = 1;
  const device = {
    createShaderModule: ({ code }) => ({ code }),
    createBindGroupLayout: (desc) => ({ desc }),
    createPipelineLayout: (desc) => ({ desc }),
    createComputePipeline: (desc) => ({ desc, getBindGroupLayout: () => ({}) }),
    createSampler: (desc) => ({ desc }),
    createBuffer: (desc) => {
      liveBuf += 1;
      let dead = false;
      return { size: desc.size, destroy() { if (!dead) { dead = true; liveBuf -= 1; } } };
    },
    createTexture: (desc) => {
      liveTex += 1;
      let dead = false;
      return {
        desc,
        createView: () => ({ id: `v_${viewSeq++}` }),
        destroy() { if (!dead) { dead = true; liveTex -= 1; } },
      };
    },
    createBindGroup: (desc) => { bgCount += 1; return { desc }; },
    queue: { writeBuffer() {} },
  };
  const makeEncoder = () => {
    const dispatches = [];
    return {
      dispatches,
      beginComputePass: () => ({
        setPipeline() {}, setBindGroup() {},
        dispatchWorkgroups(x, y, z = 1) { dispatches.push([x, y, z]); },
        end() {},
      }),
    };
  };
  return {
    device, makeEncoder,
    get liveTex() { return liveTex; },
    get liveBuf() { return liveBuf; },
    get bgCount() { return bgCount; },
    resetBgCount() { bgCount = 0; },
  };
}

function reversedZFromLinearDepth(depthM, nearP, farP) {
  const zGl = ((farP + nearP) / (farP - nearP)) - ((2 * farP * nearP) / (depthM * (farP - nearP)));
  return (1.0 - zGl) * 0.5;
}

test('TC-D147-01 [P0]: PowerPost SimpleDOF 米制线性深度反算、中间清晰带+前景/远景严格对称模糊、_Debug 可视化与 4K 0-BindGroup', () => {
  const nearP = 0.1, farP = 12000;
  for (const targetM of [0.1, 1.5, 12.0, 28.0, 85.0, 640.0, 4800.0]) {
    const rz = reversedZFromLinearDepth(targetM, nearP, farP);
    const rec = reconstructLinearEyeDepthCpu(rz, nearP, farP);
    assert.ok(Math.abs(rec - targetM) / targetM < 1e-6, `Reversed-Z 线性深度反算误差过大: target=${targetM}, got=${rec}`);
  }
  assert.equal(reconstructLinearEyeDepthCpu(0.0, nearP, farP), farP, '天空盒 rawDepth=0 必须精确映射至 farPlane');

  // 中间清晰焦段 [focusDistance - depthRange, focusDistance + depthRange] = [20m, 40m] 内 rate 严格为 0
  const dofCfg = { focusDistance: 30, depthRange: 10, transitionMeters: 32 };
  for (const d of [20, 24, 30, 36, 40]) {
    assert.equal(evaluatePowerSimpleDofRateCpu(d, dofCfg), 0, `清晰焦段 ${d}m 处模糊权重必须为 0`);
  }
  // 前景 (30 - 10 - delta) 与远景 (30 + 10 + delta) 两头模糊权重严格 1:1 对称且单调递增！
  let prevRate = 0;
  for (const delta of [2, 6, 12, 20, 34]) {
    const fgRate = evaluatePowerSimpleDofRateCpu(20 - delta, dofCfg);
    const bgRate = evaluatePowerSimpleDofRateCpu(40 + delta, dofCfg);
    assert.ok(Math.abs(fgRate - bgRate) < 1e-12, `前景 ${20 - delta}m 与远景 ${40 + delta}m 模糊率必须严格对称`);
    assert.ok(fgRate > prevRate, `离焦距离增大时模糊率必须单调递增 (${fgRate} <= ${prevRate})`);
    prevRate = fgRate;
  }
  assert.equal(evaluatePowerSimpleDofRateCpu(40 + 40, dofCfg), 1, '超出过渡带后模糊率平滑饱和至 1.0');

  // _Debug 焦段可视化：清晰带保持 100% 原色，前景/远景模糊区叠加鲜明暗红标识
  const sharpRgb = [0.32, 0.58, 0.82], blurredSample = [0.30, 0.54, 0.76];
  const inFocusDbg = evaluatePowerSimpleDofPixelCpu({ sharpRgb, blurredRgb: blurredSample, linearDepthM: 30, ...dofCfg, debugMode: true });
  assert.deepEqual(inFocusDbg.rgb, sharpRgb, 'Debug 模式下清晰焦段必须 100% 保持清晰原色');
  const nearBlurDbg = evaluatePowerSimpleDofPixelCpu({ sharpRgb, blurredRgb: blurredSample, linearDepthM: 2, ...dofCfg, transitionMeters: 16, debugMode: true });
  const farBlurDbg = evaluatePowerSimpleDofPixelCpu({ sharpRgb, blurredRgb: blurredSample, linearDepthM: 80, ...dofCfg, transitionMeters: 16, debugMode: true });
  assert.ok(nearBlurDbg.rgb[0] > 0.75 && nearBlurDbg.rgb[0] > nearBlurDbg.rgb[1] * 5, '前景失焦 Debug 必须呈现鲜明红色标识');
  assert.ok(farBlurDbg.rgb[0] > 0.75 && farBlurDbg.rgb[0] > farBlurDbg.rgb[2] * 4, '远景失焦 Debug 必须呈现鲜明红色标识');

  // 4 轮创建 -> 4K 稳态 0.00 BindGroup/帧 -> 切 1080p 自动释放 halfTex -> dispose +0/+0
  const env = createMockWebGpuEnv();
  const reg = createFtConfigRegistry();
  const baseListeners = reg.listenerCount;
  const srcA = { id: 'hdrA' }, dstA = { id: 'hdrB' }, depthV = { id: 'depthM' };
  for (let round = 0; round < 4; round += 1) {
    const dof = createWebGpuSimpleDofPass({ device: env.device, configRegistry: reg });
    assert.equal(dof.encode(env.makeEncoder(), { width: 3840, height: 2160, hdrSrcView: srcA, mergedDepthView: depthV, hdrDstView: dstA }), false);
    dof.setEnabled(true);
    dof.setParams({ focusDistance: 42, depthRange: 12, blurSize: 2.2, debugMode: true });
    // 首 2 帧预热双乒乓槽位后，连续 8 帧稳态 0 新建 BindGroup
    dof.encode(env.makeEncoder(), { width: 3840, height: 2160, nearPlane: 0.1, farPlane: 6000, hdrSrcView: srcA, mergedDepthView: depthV, hdrDstView: dstA });
    dof.encode(env.makeEncoder(), { width: 3840, height: 2160, nearPlane: 0.1, farPlane: 6000, hdrSrcView: dstA, mergedDepthView: depthV, hdrDstView: srcA });
    env.resetBgCount();
    for (let f = 0; f < 8; f += 1) {
      const s = f % 2 === 0 ? srcA : dstA, d = f % 2 === 0 ? dstA : srcA;
      assert.equal(dof.encode(env.makeEncoder(), { width: 3840, height: 2160, nearPlane: 0.1, farPlane: 6000, hdrSrcView: s, mergedDepthView: depthV, hdrDstView: d }), true);
    }
    assert.equal(env.bgCount, 0, 'SimpleDOF 4K 稳态必须严格 0.00 BindGroup/帧');
    assert.equal(dof.getStats().halfResActive, true);
    assert.equal(dof.getStats().debugMode, true);
    dof.encode(env.makeEncoder(), { width: 1280, height: 720, nearPlane: 0.1, farPlane: 6000, hdrSrcView: srcA, mergedDepthView: depthV, hdrDstView: dstA });
    assert.equal(dof.getStats().halfResSize, null, '切回 720p 后必须立即销毁半分辨缓存纹理');
    dof.dispose();
  }
  assert.equal(env.liveTex, 0);
  assert.equal(env.liveBuf, 0);
  assert.equal(reg.listenerCount, baseListeners);
  assert.ok(!WGSL_WEBGPU_SIMPLE_DOF_COMPUTE.includes('var<storage') && !WGSL_WEBGPU_SIMPLE_DOF_UPSAMPLE.includes('var<storage'));
});

test('TC-D147-02 [P0]: Froxel uFrox[23] === curMieG (-0.85~0.92) 根治写死 0.65 Bug + FtSphereFogMath 三端同源验证', () => {
  const env = createMockWebGpuEnv();
  const reg = createFtConfigRegistry();
  const atmo = createWebGpuAtmosphericSkyLutSystem({ device: env.device, configRegistry: reg, enableFroxelFog: true, mieG: 0.76 });
  const idMat = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

  for (const targetG of [-0.82, -0.35, 0.0, 0.45, 0.78, 0.91]) {
    reg.setParam('atmosphere-post', 'atmosphere.mieG', targetG);
    atmo.encode(env.makeEncoder(), { invVp16: idMat, camPos3: [0, 12, 0], mainLight: { enabled: true, direction: [0.5, 0.7, 0.5], intensity: 3.1 } });
    const u23 = atmo.getLastFroxelUniforms()[23];
    assert.ok(Math.abs(u23 - targetG) < 1e-5, `uFrox[23] 必须实时等于 curMieG (${targetG})，严禁写死 0.65，实测 ${u23}`);
  }
  atmo.dispose();
  assert.equal(env.liveTex, 0);
  assert.equal(env.liveBuf, 0);

  // PowerXXX SphereFog：球形距离雾 + 高度雾 + 流动梯度噪声
  const camPos = [0, 20, 0];
  const fNear = calcSphereFogFactorsCpu([0, 20, -10], camPos, { fogNear: 18, fogFar: 200, heightFogMin: -5, heightFogMax: 45 });
  assert.equal(fNear.fogX, 0, '距离 <= fogNear 时球形距离雾因子必须为 0');
  const fMid = calcSphereFogFactorsCpu([0, 20, -110], camPos, { fogNear: 18, fogFar: 200, heightFogMin: -5, heightFogMax: 45 });
  const fFar = calcSphereFogFactorsCpu([0, 20, -240], camPos, { fogNear: 18, fogFar: 200, heightFogMin: -5, heightFogMax: 45 });
  assert.ok(fMid.fogX > 0.1 && fMid.fogX < 0.95 && fFar.fogX === 1.0, '球形距离雾应在 near~far 平滑递增并在 far 饱和为 1');

  // 高度雾：谷底低处浓、山顶高处散开归零
  const lowValley = evaluateFtSphereFogCpu([0.2, 0.2, 0.2], [0, -8, -110], camPos, { fogNear: 10, fogFar: 220, heightFogMin: -5, heightFogMax: 40, noiseEnabled: false });
  const highPeak = evaluateFtSphereFogCpu([0.2, 0.2, 0.2], [0, 60, -110], camPos, { fogNear: 10, fogFar: 220, heightFogMin: -5, heightFogMax: 40, noiseEnabled: false });
  assert.ok(lowValley.heightFactor > 0.85 && highPeak.heightFactor === 0, '高度雾必须在低谷浓聚、高于 heightFogMax 严格归零');

  // 流动噪声门限与时间演化
  const nearNoNoise = evaluateFtSphereFogCpu([0.2, 0.2, 0.2], [0, 20, -45], camPos, { fogNear: 10, fogFar: 220, noiseEnabled: true, noiseIntensity: 0.3, noiseStartRate: 0.5 }, 5.0);
  const nearNoiseOff = evaluateFtSphereFogCpu([0.2, 0.2, 0.2], [0, 20, -45], camPos, { fogNear: 10, fogFar: 220, noiseEnabled: false, noiseIntensity: 0.3, noiseStartRate: 0.5 }, 5.0);
  assert.equal(nearNoNoise.depthFactor, nearNoiseOff.depthFactor, 'fogX <= noiseStartRate 时噪声扰动必须为 0');
  const nzT0 = calcSphereFogNoiseCpu([23.4, 7.1, -130.6], {}, 0.0);
  const nzT1 = calcSphereFogNoiseCpu([23.4, 7.1, -130.6], {}, 14.5);
  assert.notEqual(nzT0, nzT1, 'SphereFog 梯度噪声必须随时间流动');
  assert.ok(WGSL_FT_SPHERE_FOG_SNIPPET.includes('fn ftBlendSphereFog(') && GLSL300_FT_SPHERE_FOG_SNIPPET.includes('vec3 ftBlendSphereFog('));
});

test('TC-D147-03 [P0]: PowerLit Sky1 (太阳/月亮 HG 相位 + CalcCloud2 云层) + 主方向光唯一权威与无主光零平行光契约', () => {
  const mainSun = { enabled: true, direction: [0.58, 0.68, 0.45], color: [1.0, 0.94, 0.84], intensity: 3.1 };
  const nSun = normalizeMainDirectionalLight(mainSun);
  assert.equal(nSun.active, true);

  // 1) 主光方向存在强烈 HG 太阳圆盘峰值，偏离 45° 迅速衰减
  const sunPeak = evaluatePowerSky1Cpu(nSun.direction, mainSun, { cloudEnabled: false });
  const offSun = evaluatePowerSky1Cpu([-0.58, 0.68, 0.45], mainSun, { cloudEnabled: false });
  assert.ok(sunPeak[0] > offSun[0] * 10 && sunPeak[1] > 4.0, `主光方向必须绘制鲜明 HG 太阳圆盘: peak=${sunPeak[0]}, off=${offSun[0]}`);

  // 2) 反方向月亮圆盘（当主光沉入地平线下时，反方向升至天穹上方出现清晰月亮）
  const belowHorizonSun = { enabled: true, direction: [0.75, -0.52, 0.41], color: [0.8, 0.85, 1.0], intensity: 1.5 };
  const nLow = normalizeMainDirectionalLight(belowHorizonSun);
  const moonDir = [-nLow.direction[0], -nLow.direction[1], -nLow.direction[2]];
  const moonPeak = evaluatePowerSky1Cpu(moonDir, belowHorizonSun, { cloudEnabled: false });
  const moonSide = evaluatePowerSky1Cpu([moonDir[0], moonDir[1] * 0.7, -moonDir[2]], belowHorizonSun, { cloudEnabled: false });
  assert.ok(moonPeak[2] > moonSide[2] * 3.0, '主光反方向必须由 HG 相位绘制清晰月亮圆盘与月晕');

  // 3) CalcCloud2 流动云层：开关生效且随时间流动
  const cloudView = [0.42, 0.16, 0.89];
  const noCloud = evaluatePowerSky1Cpu(cloudView, mainSun, { cloudEnabled: false }, 0);
  const cloudT0 = evaluatePowerSky1Cpu(cloudView, mainSun, { cloudEnabled: true, cloudIntensity: 1.2 }, 0);
  const cloudT1 = evaluatePowerSky1Cpu(cloudView, mainSun, { cloudEnabled: true, cloudIntensity: 1.2 }, 28);
  assert.ok(cloudT0[0] > noCloud[0] + 0.01, '开启 CalcCloud2 后近地平线必须叠加透视云层亮度');
  assert.ok(Math.abs(cloudT0[0] - cloudT1[0]) > 1e-4, 'Sky1 云层必须随风速时间流动');

  // 4) 旋转主方向光 -> 太阳位置与 SH9 方向项同步联动
  const eastSun = { enabled: true, direction: [0.85, 0.48, 0.21], color: [1.0, 0.9, 0.8], intensity: 3.1 };
  const westSun = { enabled: true, direction: [-0.85, 0.48, 0.21], color: [1.0, 0.9, 0.8], intensity: 3.1 };
  const envEast = deriveSky1EnvironmentFromMainLight(eastSun);
  const envWest = deriveSky1EnvironmentFromMainLight(westSun);
  assert.ok(envEast.sh9[12] > 0 && envWest.sh9[12] < 0, '旋转主光东西方位时，天空派生 SH9 X 方向梯度必须同步翻转');

  // 5) 核心架构铁律：无主方向光或禁用主方向光时，主平行光强度严格归零 (sunIntensity === 0)，绝不虚构太阳！
  for (const disabledLight of [null, undefined, { enabled: false, direction: [0, 1, 0], intensity: 5.0 }, { enabled: true, intensity: 0 }]) {
    const norm = normalizeMainDirectionalLight(disabledLight);
    assert.equal(norm.active, false);
    assert.equal(norm.intensity, 0);
    const sky1Env = deriveSky1EnvironmentFromMainLight(disabledLight);
    const lutEnv = evaluateAtmosphereFromMainLight(disabledLight);
    assert.equal(sky1Env.sunIntensity, 0, '禁用主方向光时 Sky1 派生平行光强度必须严格为 0');
    assert.equal(lutEnv.sunIntensity, 0, '禁用主方向光时 SkyLUT 派生平行光强度必须严格为 0');
    const darkAtOldSun = evaluatePowerSky1Cpu(nSun.direction, disabledLight);
    assert.ok(Math.max(...darkAtOldSun) < 0.06, '无主方向光时旧太阳方向严禁残留太阳圆盘，必须转入暗夜态');
  }

  // 6) WebGpuAtmosphereCompositePass 三模天空 × 三模雾效稳态 0.00 BindGroup/帧与 +0/+0 显存卫生
  const env = createMockWebGpuEnv();
  const reg = createFtConfigRegistry();
  const idMat = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const sA = { id: 'cA' }, sB = { id: 'cB' }, dep = { id: 'cD' }, skyV = { id: 'sV' }, froxV = { id: 'fV' };
  for (let r = 0; r < 4; r += 1) {
    const comp = createWebGpuAtmosphereCompositePass({ device: env.device, configRegistry: reg, enabled: true, skyMode: FT_SKY_MODES.SKY1, fogMode: FT_FOG_MODES.SPHERE_FOG });
    comp.encode(env.makeEncoder(), { width: 1920, height: 1080, invVp16: idMat, mainLight: mainSun, hdrSrcView: sA, depthView: dep, skyLutView: skyV, froxelView: froxV, hdrDstView: sB });
    comp.encode(env.makeEncoder(), { width: 1920, height: 1080, invVp16: idMat, mainLight: mainSun, hdrSrcView: sB, depthView: dep, skyLutView: skyV, froxelView: froxV, hdrDstView: sA });
    env.resetBgCount();
    for (const [sm, fm, ml] of [
      [FT_SKY_MODES.SKY1, FT_FOG_MODES.OFF, mainSun],
      [FT_SKY_MODES.SKY1, FT_FOG_MODES.SPHERE_FOG, mainSun],
      [FT_SKY_MODES.SKY_LUT, FT_FOG_MODES.FROXEL_3D, mainSun],
      [FT_SKY_MODES.SKY1, FT_FOG_MODES.SPHERE_FOG, { enabled: false }],
    ]) {
      assert.equal(comp.encode(env.makeEncoder(), { width: 1920, height: 1080, invVp16: idMat, skyMode: sm, fogMode: fm, mainLight: ml, hdrSrcView: sA, depthView: dep, skyLutView: skyV, froxelView: froxV, hdrDstView: sB }), true);
    }
    assert.equal(env.bgCount, 0, '切换天空/雾效三模与开关主光时必须 100% 复用缓存 BindGroup (0.00/帧)');
    assert.equal(comp.getStats().mainLightActive, false);
    assert.equal(comp.encode(env.makeEncoder(), { width: 1920, height: 1080, invVp16: idMat, skyMode: FT_SKY_MODES.OFF, fogMode: FT_FOG_MODES.OFF, hdrSrcView: sA, depthView: dep, hdrDstView: sB }), false);
    comp.dispose();
  }
  assert.equal(env.liveTex, 0);
  assert.equal(env.liveBuf, 0);
  assert.ok(WGSL_FT_SKY1_PROCEDURAL_SNIPPET.includes('fn ftEvalPowerSky1(') && !WGSL_FT_SKY1_PROCEDURAL_SNIPPET.includes('var<storage'));
});

test('TC-D147-04 [P0]: PostProcess Inspector 新控件绑定 + v0920/v1000 主光因果链 + 全模块行数/0空catch/0盘符/0 innerHTML 审计', () => {
  assert.ok(POST_PROCESS_EFFECT_SPECS.simple_dof.params.includes('simpleDof.debugMode'));
  assert.ok(POST_PROCESS_EFFECT_SPECS.simple_dof.params.includes('simpleDof.focusDistance'));
  assert.ok(POST_PROCESS_EFFECT_SPECS.simple_dof.params.includes('simpleDof.depthRange'));
  assert.ok(POST_PROCESS_EFFECT_SPECS.froxel_fog.params.includes('atmosphere.fogMode'));
  assert.ok(POST_PROCESS_EFFECT_SPECS.froxel_fog.params.includes('sphereFog.fogFar'));
  assert.ok(POST_PROCESS_EFFECT_SPECS.atmosphere_sky.params.includes('atmosphere.skyMode'));
  assert.ok(POST_PROCESS_EFFECT_SPECS.atmosphere_sky.params.includes('sky1.cloudEnabled'));

  // Mini DOM 检验 Inspector 渲染 SimpleDOF debugMode / focusDistance 与 Sky1 skyMode 下拉框
  const makeEl = (tag) => {
    const el = { tagName: tag.toUpperCase(), className: '', textContent: '', style: {}, dataset: {}, children: [], listeners: {},
      appendChild(c) { this.children.push(c); return c; },
      append(...cs) { cs.forEach((c) => this.appendChild(c)); },
      addEventListener(ev, fn) { this.listeners[ev] = fn; },
    };
    return el;
  };
  const doc = { createElement: makeEl };
  const reg = createFtConfigRegistry();
  const body = makeEl('div');
  renderPostProcessInspectorSection({ doc, bodyEl: body, selection: { id: 'simple_dof' }, configRegistry: reg });
  const collectPaths = (node, acc = []) => {
    if (node.dataset?.ftConfigPath) acc.push(node.dataset.ftConfigPath);
    for (const c of (node.children || [])) collectPaths(c, acc);
    return acc;
  };
  const dofPaths = collectPaths(body);
  assert.ok(dofPaths.includes('atmosphere-post.simpleDof.debugMode') && dofPaths.includes('atmosphere-post.simpleDof.focusDistance'));

  // 检验 v0920 & v1000 彻底拆除 SkyLUT 反写主光方向，并暴露主方向光 / 三模天空 / 三模雾 / SimpleDOF API
  const v0920 = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html'), 'utf8');
  const v1000 = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v1000-unified-4track-webgpu-hybrid-demo.html'), 'utf8');
  assert.equal(v0920.includes('vmRenderer.setSunDirection(cycle.sunDir'), false, 'v0920 严禁再由 SkyLUT 反向覆盖场景主光方向');
  for (const sym of ['setMainDirectionalLight', 'setSkyMode', 'setFogMode', 'setFroxelMieG', 'setSimpleDofParams', 'sel-sky-mode', 'sel-fog-mode']) {
    assert.ok(v0920.includes(sym), `v0920 缺少 ${sym}`);
    assert.ok(v1000.includes(sym), `v1000 缺少 ${sym}`);
  }

  const budgets = [
    ['foundation/atmosphere/FtSphereFogMath.js', 220],
    ['foundation/atmosphere/FtSky1ProceduralWgsl.js', 320],
    ['foundation/atmosphere/AtmosphericSkyLutSystem.js', 370],
    ['foundation/atmosphere/WebGpuAtmosphereCompositePass.js', 365],
    ['foundation/post-process/WebGpuSimplePostShaders.js', 320],
    ['foundation/post-process/WebGpuSimpleDofPass.js', 260],
    ['foundation/post-process/WebGpuSimplePostPasses.js', 300],
    ['editor/FtPostProcessInspectorView.js', 240],
    ['foundation/virtual-mesh/WebGpuVirtualMeshRenderer.js', 450],
    ['tests/Decision147Sky1SphereFogSimpleDof.test.mjs', 360],
  ];
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/g;
  const driveRe = new RegExp('(?:file:///[A-Za-z]:|(?:^|[\\s"\'`(,=])[A-Za-z]:[/\\\\])');
  const innerHtmlRe = new RegExp('\\.inner' + 'HTML\\b');
  for (const [rel, cap] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/);
    assert.ok(lines.length <= cap, `${rel} 行数 ${lines.length}L 超出上限 ${cap}L`);
    const hdr = lines[0].match(/<=(\d+)L/);
    if (hdr) assert.ok(lines.length <= Number(hdr[1]), `${rel} (${lines.length}L) 超出首行声明 <=${hdr[1]}L`);
    assert.equal((src.match(emptyCatchRe) || []).length, 0, `${rel} 存在空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 存在硬编码盘符`);
    assert.doesNotMatch(src, innerHtmlRe, `${rel} 严禁使用动态HTML注入`);
  }
});
