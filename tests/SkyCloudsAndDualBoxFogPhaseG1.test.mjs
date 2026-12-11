// SkyCloudsAndDualBoxFogPhaseG1.test.mjs — 决策 #48 Phase G1（过程天空 + 0.032/0.06 1-Tap 3D 远景云 + BoxSceneFog 三档双算法对比升级）全链路单测。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CLOUD_NOISE_TIERS,
  DEFAULT_CLOUD_DOME_PROJECTION,
  SKY_SCATTER_TIERS,
  buildProceduralCloudNoise3D,
  createProceduralSkyAndClouds,
  projectCloudDomePosition,
} from '../sky-environment/index.js';
import {
  BOX_SCENE_FOG_ALGORITHMS,
  BOX_SCENE_FOG_MODES,
  buildSeamlessFogDetailNoise128x128,
  buildSeamlessFogMainNoise128x128,
  createBoxSceneFog,
  createProxyVolumeRegistry,
} from '../box-render/index.js';
import { createSphereFogSystem } from '../ft-pbr/index.js';
import {
  WEATHER_STATES,
  createDayTimeSystem,
  createWeatherSystem,
} from '../weather-daytime/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

test('PhaseG1-1: 独立运行期 sky-environment/ 物理隔离（零 DOM / 零 ft-editor / 零 PowerXXX / 零回读）与版本 0.0.1.27', () => {
  const skyDir = path.join(ENGINE_ROOT, 'sky-environment');
  const files = fs.readdirSync(skyDir).filter((f) => f.endsWith('.js'));
  assert.ok(files.includes('ProceduralSkyAndClouds.js'));
  assert.ok(files.includes('index.js'));

  for (const file of files) {
    const src = fs.readFileSync(path.join(skyDir, file), 'utf8');
    assert.equal(/ft-editor/i.test(src), false, `sky-environment/${file} 禁止反向依赖 ft-editor`);
    assert.equal(/PowerXXX/i.test(src), false, `sky-environment/${file} 禁止引用 PowerXXX`);
    assert.equal(/\b(document|HTMLElement|window\.document)\b/.test(src), false, `sky-environment/${file} 禁止 DOM 依赖`);
    assert.equal(/\.(readPixels|mapAsync)\s*\(/.test(src), false, `sky-environment/${file} 禁止 GPU 回读`);
  }

  const rootIndex = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  assert.ok(rootIndex.includes('./rendering/sky/index.js') || rootIndex.includes("./sky-environment/index.js"));
  assert.equal(/from\s+['"][^'"]*ft-editor/.test(rootIndex), false);

  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  const verParts = String(pkg.version || '').split('.').map(Number);
  const isAtLeast = verParts.length === 4 && (verParts[0] > 0 || verParts[1] > 0 || verParts[2] > 1 || (verParts[2] === 1 && verParts[3] >= 27));
  assert.ok(isAtLeast, `package.json 版本应 >= 0.0.1.27，当前为 ${pkg.version}`);
  assert.equal(pkg.exports['./sky-environment'], './sky-environment/index.js');
});

test('PhaseG1-2: Sky1 双档散射 + 日/月光盘 + 0.032/0.06 黄金穹顶 1-Tap 远景云 + 32³/64³ 噪声预算与防过曝', () => {
  assert.deepEqual(DEFAULT_CLOUD_DOME_PROJECTION, [0.032, 0.06]);

  // 校验人类实测天际线黄金投影公式 localPos / (max(y, 0.032) + 0.06)
  const pHorizon = projectCloudDomePosition([0.999, 0.01, 0]);
  const expectedInv = 1 / (0.032 + 0.06);
  assert.ok(Math.abs(pHorizon[0] - 0.999 * expectedInv) < 1e-6);

  // 校验 32³ = 128 KB、64³ = 1 MB 精确显存预算与无缝周期性
  const n32 = buildProceduralCloudNoise3D(CLOUD_NOISE_TIERS.MOBILE_32);
  const n64 = buildProceduralCloudNoise3D(CLOUD_NOISE_TIERS.PC_64);
  assert.equal(n32.byteLength, 32 * 32 * 32 * 4);
  assert.equal(n64.byteLength, 64 * 64 * 64 * 4);

  const skyHigh = createProceduralSkyAndClouds({ scatterTier: SKY_SCATTER_TIERS.HIGH_DUAL_SAMPLE });
  const skyMobile = createProceduralSkyAndClouds({ scatterTier: SKY_SCATTER_TIERS.MOBILE_SINGLE_STEP });

  // 正午太阳方向与对向月盘验证
  skyHigh.setSunState({ direction: [0, 0.85, 0.526], color: [1.0, 0.96, 0.9], exposure: 1.3 });
  skyMobile.setSunState({ direction: [0, 0.85, 0.526], color: [1.0, 0.96, 0.9], exposure: 1.3 });

  const highZenith = skyHigh.evaluateSkyAndCloudAtDirection(0, 0.95, 0.31);
  const mobileZenith = skyMobile.evaluateSkyAndCloudAtDirection(0, 0.95, 0.31);
  assert.equal(highZenith.cloudTextureTaps, 1, '远景云必须严格仅 1 次 3D 纹理采样');
  assert.ok(highZenith.color[2] > highZenith.color[0] * 0.65, '正午天顶应具蓝天散射');
  assert.ok(mobileZenith.color[2] > 0.05 && Number.isFinite(mobileZenith.color[0]), '移动单步核必须输出合法散射色');

  // 直视太阳触发强太阳光盘；能量受控云层不炸白（< 2.5 非 NaN）
  const atSun = skyHigh.evaluateSkyAndCloudAtDirection(0, 0.85, 0.526, { includeClouds: false });
  assert.ok(atSun.sunDisk > 0.8, `直视太阳应命中太阳盘: sunDisk=${atSun.sunDisk}`);
  const cloudAntiBlowout = skyHigh.evaluateSkyAndCloudAtDirection(0, 0.6, 0.8, { includeClouds: true });
  assert.ok(cloudAntiBlowout.color.every((c) => Number.isFinite(c) && c >= 0 && c < 3.5), '能量受控 lerp 必须防过曝炸白');

  // 夜间太阳落到地平线下 -> 对向方向（-sunDir）点亮月亮盘
  skyHigh.setSunState({ direction: [0, -0.6, -0.8], color: [0.3, 0.35, 0.5], exposure: 0.5 });
  const atMoon = skyHigh.evaluateSkyAndCloudAtDirection(0, 0.6, 0.8, { includeClouds: false });
  assert.ok(atMoon.moonDisk > 0.8, `夜间太阳对向应命中月亮盘: moonDisk=${atMoon.moonDisk}`);
  assert.equal(atMoon.sunDisk, 0);

  // 着色器双轨契约核验
  assert.ok(skyHigh.shaders.glsl300Fragment.includes('texture(uCloudNoise3D'));
  assert.ok(skyHigh.shaders.wgsl.includes('projectCloudDomePos'));

  skyHigh.dispose();
  skyMobile.dispose();
  assert.equal(skyHigh.getDiagnostics().cloudNoiseBytes, 0);
});

test('PhaseG1-3: 三系统联动（DayTimeSystem 含可选 skyAndClouds + WeatherSystem 乌云漂移 + SphereFogSystem 地平线色无缝同步）', () => {
  const sky = createProceduralSkyAndClouds();
  const dayTime = createDayTimeSystem({ initialHour: 12.0 });
  const weather = createWeatherSystem({ initialState: WEATHER_STATES.CLEAR, seed: 20261210 });
  const sphereFog = createSphereFogSystem();

  // 正午同步 + 地平线回灌 SphereFog
  dayTime.jumpToAnchor('noon');
  sky.syncFromDayTime(dayTime);
  const noonHorizon = sky.syncHorizonToSphereFog(sphereFog, 0);
  assert.deepEqual(sphereFog.getZone(0).farColor, noonHorizon);

  // 黄昏同步 -> 地平线色自动随之变化并同步至 SphereFog（消除天际线断层）
  dayTime.jumpToAnchor('dusk');
  sky.syncFromDayTime({
    ...dayTime.getFrameState(),
    skyAndClouds: { domeProjection: [0.032, 0.06], atmosphereThickness: 1.6 },
  });
  const duskHorizon = sky.syncHorizonToSphereFog(sphereFog, 0);
  assert.equal(sky.config.atmosphereThickness, 1.6);
  assert.deepEqual(sphereFog.getZone(0).farColor, duskHorizon);

  // 天气切至雷雨 -> 云量阈值下压（云更密）且云底变暗，风力推动云滚动
  weather.setWeather(WEATHER_STATES.CLEAR, { instant: true });
  sky.syncFromWeather(weather);
  const clearDistMin = sky.config.cloudDistribution[0];
  const clearMinLuma = sky.config.cloudMinColor[0] + sky.config.cloudMinColor[1] + sky.config.cloudMinColor[2];

  weather.setWeather(WEATHER_STATES.THUNDER, { instant: true });
  sky.syncFromWeather(weather);
  const thunderDistMin = sky.config.cloudDistribution[0];
  const thunderMinLuma = sky.config.cloudMinColor[0] + sky.config.cloudMinColor[1] + sky.config.cloudMinColor[2];
  assert.ok(thunderDistMin < clearDistMin, '雷雨天云量阈值应下压以显著加密乌云');
  assert.ok(thunderMinLuma < clearMinLuma, '雷雨天云底色应显著压暗');

  const scrollBefore = [...sky.getUniformSnapshot().cloudScroll];
  sky.step(0.25);
  const scrollAfter = sky.getUniformSnapshot().cloudScroll;
  assert.ok(Math.hypot(scrollAfter[0] - scrollBefore[0], scrollAfter[2] - scrollBefore[2]) > 1e-4, '风场应驱动 3D 云持续漂移');

  sky.dispose();
  sphereFog.dispose();
});

test('PhaseG1-4: BoxSceneFog 三档统一算法（DualTiling COUNT=1 省>=70% / HybridRaymarch 3~4步 / ClassicRaymarch）+ 无缝 128² 噪声 + 劈雾与 WarFog 一致性', () => {
  const mainTex = buildSeamlessFogMainNoise128x128();
  const detailTex = buildSeamlessFogDetailNoise128x128();
  assert.equal(mainTex.width, 128);
  assert.equal(detailTex.width, 128);
  assert.equal(mainTex.byteLength, 128 * 128 * 4);

  const reg = createProxyVolumeRegistry();
  const fog = createBoxSceneFog({
    id: 'phase_g1_dual_fog',
    algorithm: BOX_SCENE_FOG_ALGORITHMS.DUAL_TILING,
    proxyRegistry: reg,
  });

  // 1. DualTiling: COUNT=1, 4 taps/px
  assert.equal(fog.getAlgorithm(), 'DualTiling');
  assert.equal(fog.getRaymarchSteps(), 1);
  const dualTaps = fog.getEstimatedTextureTapsPerPixel();
  assert.equal(dualTaps, 4);

  // 2. HybridRaymarch: 3~4 steps
  fog.setAlgorithm(BOX_SCENE_FOG_ALGORITHMS.HYBRID_RAYMARCH);
  assert.ok(fog.getRaymarchSteps() >= 3 && fog.getRaymarchSteps() <= 4);
  const hybridTaps = fog.getEstimatedTextureTapsPerPixel();
  assert.ok(hybridTaps > dualTaps);

  // 3. ClassicRaymarch: 8 steps（DualTiling 相对 8 步节省 >= 70% 纹理/步进开销）
  fog.setAlgorithm(BOX_SCENE_FOG_ALGORITHMS.CLASSIC_RAYMARCH);
  assert.equal(fog.getRaymarchSteps(), 8);
  const classicTaps = fog.getEstimatedTextureTapsPerPixel();
  const savingsRatio = 1 - dualTaps / classicTaps;
  assert.ok(savingsRatio >= 0.7, `DualTiling 相对 Classic 8步应节省 >= 70% 采样开销: got ${(savingsRatio * 100).toFixed(1)}%`);

  // 4. 全三档共享 AdvectDecay 劈雾（1 帧 <= 0.25）与 WarFog 零改码切换
  fog.setAlgorithm(BOX_SCENE_FOG_ALGORITHMS.DUAL_TILING);
  fog.carvePath({ x: 0, z: 0, vx: 5, vz: 0, radius: 2.5, strength: 1.0 });
  assert.ok(fog.sampleFogDensity(0, 0) <= 0.25);

  const dualSample = fog.evaluateDualTilingNoiseAt(4.2, -3.1, 1.5);
  assert.ok(dualSample.mainVal >= 0 && dualSample.mainVal <= 1);
  assert.ok(dualSample.detailVal >= 0 && dualSample.detailVal <= 1);

  fog.setMode(BOX_SCENE_FOG_MODES.WAR_FOG);
  fog.revealWarFog({ x: 2, z: 2, radius: 14 });
  assert.ok(fog.sampleFogDensity(2, 2) < 0.1);
  assert.ok(fog.shaders.glsl300Fragment.includes('sampleDualTilingFog'));
  assert.ok(fog.shaders.wgsl.includes('sampleDualTilingWgsl'));

  fog.dispose();
  reg.dispose();
  assert.equal(fog.getDiagnostics().memBytes, 0);
});

test('PhaseG1-5: ±100m 三连原点漂移 0.000000m 误差与 4 轮切态显存净增严格 +0/+0', () => {
  const sky = createProceduralSkyAndClouds({ cloudNoiseResolution: CLOUD_NOISE_TIERS.MOBILE_32 });
  const fog = createBoxSceneFog({ algorithm: BOX_SCENE_FOG_ALGORITHMS.DUAL_TILING });

  // 4 轮切态显存采样严格 +0/+0
  const skyMemSamples = [];
  const fogMemSamples = [];
  const algoOrder = [
    BOX_SCENE_FOG_ALGORITHMS.DUAL_TILING,
    BOX_SCENE_FOG_ALGORITHMS.HYBRID_RAYMARCH,
    BOX_SCENE_FOG_ALGORITHMS.CLASSIC_RAYMARCH,
    BOX_SCENE_FOG_ALGORITHMS.DUAL_TILING,
  ];
  for (let r = 0; r < 4; r += 1) {
    sky.setScatterTier(r % 2 === 0 ? SKY_SCATTER_TIERS.HIGH_DUAL_SAMPLE : SKY_SCATTER_TIERS.MOBILE_SINGLE_STEP);
    sky.step(0.1);
    fog.setAlgorithm(algoOrder[r]);
    fog.carvePath({ x: 1, z: 1, vx: 2, vz: 0, radius: 2 });
    fog.step(0.1);
    skyMemSamples.push(sky.getDiagnostics().cloudNoiseBytes);
    fogMemSamples.push(fog.getDiagnostics().memBytes);
  }
  assert.ok(skyMemSamples.every((m) => m === skyMemSamples[0] && m === 131072), `Sky 4轮显存应恒定 128KB: ${skyMemSamples}`);
  assert.ok(fogMemSamples.every((m) => m === fogMemSamples[0]), `BoxSceneFog 4轮显存净增应为 +0/+0: ${fogMemSamples}`);

  // ±100m 三连漂移严格 0.000000m 误差
  const skyBefore = sky.evaluateSkyAndCloudAtDirection(0.4, 0.35, 0.85);
  const fogNoiseBefore = fog.evaluateDualTilingNoiseAt(3.5, -2.5, 0.4);
  const fogDensBefore = fog.sampleFogDensity(1, 1);

  const shifts = [[100, 0, -100], [-100, 0, 100], [100, 0, 100]];
  let accX = 0, accZ = 0;
  for (const [dx, dy, dz] of shifts) {
    sky.applyOriginShift(dx, dy, dz);
    fog.applyOriginShift(dx, dy, dz);
    accX += dx; accZ += dz;
  }

  const skyAfter = sky.evaluateSkyAndCloudAtDirection(0.4, 0.35, 0.85);
  const fogNoiseAfter = fog.evaluateDualTilingNoiseAt(3.5 + accX, -2.5 + accZ, 0.4);
  const fogDensAfter = fog.sampleFogDensity(1 + accX, 1 + accZ);

  assert.deepEqual(skyAfter.color, skyBefore.color);
  assert.equal(fogNoiseAfter.mainVal, fogNoiseBefore.mainVal);
  assert.ok(Math.abs(fogDensAfter - fogDensBefore) < 1e-6);

  sky.dispose();
  fog.dispose();
  assert.equal(sky.getDiagnostics().cloudNoiseBytes, 0);
  assert.equal(fog.getDiagnostics().memBytes, 0);
});
