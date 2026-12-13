// EnvironmentProbeAndShPhaseG2.test.mjs — 决策 #48 Phase G2 收官全链路自动化单测（含跨仓只读 0 KB 正式包剥离复核）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ENVIRONMENT_PROBE_LIMITS,
  HDR_ENV_ENCODINGS,
  SH_LAYOUT_BYTES,
  SH_MODES,
  blendShProbes,
  computeCubemapTexelSolidAngle,
  createEnvironmentProbeSystem,
  createProceduralSkyAndClouds,
  decodeHdrEnvironment,
  evaluateBoxProjectedDirection,
  evaluateSh16Cpu,
  evaluateSh9Cpu,
  perceptualRoughnessToMipLevel,
  projectEnvironmentToDualSh,
} from '../rendering/sky/index.js';
import {
  FT_PBR_ENVIRONMENT_TEXTURE_BUDGET,
  GLSL300_FT_PBR_ENV_IBL_SH_SNIPPET,
  evaluateFtPbrWithEnvironmentCpu,
} from '../rendering/pbr/index.js';
import { createUnifiedSceneSpatialIndex } from '../core/scene-spatial/index.js';
import { createDayTimeSystem } from '../world/weather-daytime/index.js';
import { BOX_SCENE_FOG_ALGORITHMS, createBoxSceneFog } from '../rendering/box-render/index.js';
import {
  createDayTimeEditorState,
  createEditorSaveBridge,
  createFtEditorCommandBridge,
  createWorldToolsAndPaletteState,
} from '../editor/index.js';

// 只读导入 FTCommonTools 正式包打包器与发版体检器（严禁修改 FTCommonTools）
import { packageReleaseWebBundle } from '../../FTCommonTools/cross-platform-shell/WebBundlePackager.js';
import { auditReleaseBundle } from '../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

test('PhaseG2-1: 独立运行期 sky-environment/ 物理隔离（零 DOM / 零 ft-editor / 零 PowerXXX / 零回读）与版本 0.0.1.28', () => {
  const skyDir = path.join(ENGINE_ROOT, 'rendering', 'sky');
  const files = fs.readdirSync(skyDir).filter((f) => f.endsWith('.js'));
  assert.ok(files.includes('SphericalHarmonicsCore.js'));
  assert.ok(files.includes('EnvironmentProbeSystem.js'));
  assert.ok(files.includes('ProceduralSkyAndClouds.js'));

  for (const file of files) {
    const src = fs.readFileSync(path.join(skyDir, file), 'utf8');
    assert.equal(/ft-editor/i.test(src), false, `sky-environment/${file} 禁止反向依赖 ft-editor`);
    assert.equal(/PowerXXX/i.test(src), false, `sky-environment/${file} 禁止引用 PowerXXX`);
    assert.equal(/\b(document|HTMLElement|window\.document)\b/.test(src), false, `sky-environment/${file} 禁止依赖 DOM`);
    assert.equal(/\.(readPixels|mapAsync)\s*\(/.test(src), false, `sky-environment/${file} 禁止运行期 GPU 回读`);
  }

  const rootIndex = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  assert.equal(/from\s+['"][^'"]*ft-editor/.test(rootIndex), false);
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  const verParts = String(pkg.version || '').split('.').map(Number);
  const isAtLeast = verParts.length === 4 && (verParts[0] > 0 || verParts[1] > 0 || verParts[2] > 1 || (verParts[2] === 1 && verParts[3] >= 28));
  assert.ok(isAtLeast, `package.json 版本应 >= 0.0.1.28，当前为 ${pkg.version}`);
});

test('PhaseG2-2: SphericalHarmonicsCore 精确立体角确定性积分 + SH9(112B) vs SH16(192B) 高频锐度对比 + Hanning 抗振铃 + CPU 线性预混', () => {
  // 1. 校验 6 面精确总立体角 === 4 * PI（误差 < 1e-6）
  const faceSize = 16;
  let sumOmega = 0;
  for (let iy = 0; iy < faceSize; iy += 1) {
    for (let ix = 0; ix < faceSize; ix += 1) {
      sumOmega += computeCubemapTexelSolidAngle(ix, iy, faceSize);
    }
  }
  const sixFacesOmega = sumOmega * 6;
  assert.ok(Math.abs(sixFacesOmega - 4 * Math.PI) < 1e-6, `6 面精确总立体角偏差: ${sixFacesOmega}`);

  // 2. 恒定白场投影误差 < 1e-4（SH9 与 SH16 均严格还原 [1, 1, 1]）
  const whiteSh = projectEnvironmentToDualSh({
    sampleDirectionRgb: () => [1, 1, 1],
    faceSize: 16,
    sh16WindowingStrength: 0.0,
  });
  assert.equal(whiteSh.sh9ByteLength, SH_LAYOUT_BYTES.SH9_BYTES);
  assert.equal(whiteSh.sh9PackedVec4.byteLength, 112);
  assert.equal(whiteSh.sh16ByteLength, SH_LAYOUT_BYTES.SH16_BYTES);
  assert.equal(whiteSh.sh16PackedVec4.byteLength, 192);

  const w9 = evaluateSh9Cpu(whiteSh.sh9, 0.3, 0.8, 0.52);
  const w16 = evaluateSh16Cpu(whiteSh.sh16, 0.3, 0.8, 0.52);
  assert.ok(Math.abs(w9[0] - 1.0) < 1e-4 && Math.abs(w9[1] - 1.0) < 1e-4 && Math.abs(w9[2] - 1.0) < 1e-4);
  assert.ok(Math.abs(w16[0] - 1.0) < 1e-4 && Math.abs(w16[1] - 1.0) < 1e-4 && Math.abs(w16[2] - 1.0) < 1e-4);

  // 3. 强方向点状太阳 HDR 环境：SH16_Radiance 峰值方向锐度显著高于 SH9_Irradiance；Hanning 有效压制振铃且输出 >= 0
  const sharpSunSampler = (dx, dy, dz) => {
    const d = Math.max(0, dx * 0 + dy * 0.8 + dz * 0.6);
    const sun = Math.pow(d, 24) * 12.0;
    return [0.05 + sun, 0.05 + sun * 0.85, 0.08 + sun * 0.5];
  };
  const sharpNoWin = projectEnvironmentToDualSh({ sampleDirectionRgb: sharpSunSampler, faceSize: 16, sh16WindowingStrength: 0.0 });
  const sharpWithWin = projectEnvironmentToDualSh({ sampleDirectionRgb: sharpSunSampler, faceSize: 16, sh16WindowingStrength: 0.25 });

  const peak9 = evaluateSh9Cpu(sharpNoWin.sh9, 0, 0.8, 0.6)[0];
  const peak16 = evaluateSh16Cpu(sharpNoWin.sh16, 0, 0.8, 0.6)[0];
  assert.ok(peak16 > peak9 * 1.4, `SH16_Radiance 方向锐度应显著高于 Lambert SH9: peak16=${peak16}, peak9=${peak9}`);

  // 反方向测试：Hanning 窗函数压低高阶振铃并保证输出非负
  const backWin = evaluateSh16Cpu(sharpWithWin.sh16, 0, -0.8, -0.6);
  assert.ok(backWin[0] >= 0 && backWin[1] >= 0 && backWin[2] >= 0);

  // 4. CPU 线性预混零 GC 验证（50% A + 50% B === 0.5*(A+B)）
  const outBlend = new Float32Array(27);
  blendShProbes([whiteSh.sh9, sharpNoWin.sh9], [0.5, 0.5], outBlend, SH_MODES.SH9_IRRADIANCE);
  const bVal = evaluateSh9Cpu(outBlend, 0, 1, 0);
  const aVal = evaluateSh9Cpu(whiteSh.sh9, 0, 1, 0);
  const sVal = evaluateSh9Cpu(sharpNoWin.sh9, 0, 1, 0);
  assert.ok(Math.abs(bVal[0] - (aVal[0] * 0.5 + sVal[0] * 0.5)) < 1e-4);
});

test('PhaseG2-3: EnvironmentProbeSystem 空间底盘接入 + Top-2 优先级/权重守恒 + Box Projection + Phase E 室内保底 + 分帧 PMREM +0/+0 + ±100m 零误差', () => {
  const spatial = createUnifiedSceneSpatialIndex();
  const sys = createEnvironmentProbeSystem({
    spatialIndex: spatial,
    pmremFaceSize: ENVIRONMENT_PROBE_LIMITS.PMREM_MOBILE_SIZE,
    shFaceSize: 12,
  });

  // 注册室外大盒与室内小盒（同 importance 下小盒胜出；高 importance 更胜出）
  sys.registerProbeVolume({
    id: 'outdoor_yard',
    isInterior: false,
    boxMin: [-20, 0, -20],
    boxMax: [20, 12, 20],
    blendDistance: 2.0,
    importance: 5,
    boxProjection: true,
  });
  sys.registerProbeVolume({
    id: 'ruin_interior_f1',
    isInterior: true,
    boxMin: [-5, 0, -5],
    boxMax: [5, 4, 5],
    blendDistance: 1.5,
    importance: 10,
    boxProjection: true,
    interiorMinAmbientFloor: 0.16,
  });

  // 1. 室内中心：室内盒 100% 接管，且满足权重守恒 w0+w1+wGlobal === 1.0 与可读底光保护 >= 0.14
  const atInterior = sys.resolveProbesAtPosition([0, 2, 0]);
  assert.equal(atInterior.probe0.id, 'ruin_interior_f1');
  assert.ok(Math.abs(atInterior.weightSum - 1.0) < 1e-5);
  assert.ok(atInterior.interiorMinAmbientFloor >= 0.14);

  const envInterior = sys.evaluateEnvironmentAt({ worldPos: [0, 2, 0], normal: [0, -1, 0], roughness: 0.35 });
  assert.ok(envInterior.shRgb[0] >= 0.14, `室内底光护栏应防止压成死黑: shR=${envInterior.shRgb[0]}`);

  // 2. 边界柔边过渡（x = 4.25 位于室内盒 blendDistance=1.5 内 -> w0=0.5, w1=0.5, wGlobal=0）
  const atDoorway = sys.resolveProbesAtPosition([4.25, 2, 0]);
  assert.ok(atDoorway.weight0 > 0.4 && atDoorway.weight0 < 0.6);
  assert.ok(atDoorway.weight1 > 0.4 && atDoorway.weight1 < 0.6);
  assert.ok(Math.abs(atDoorway.weightSum - 1.0) < 1e-5);

  // 3. 远离所有局部盒 -> 100% 平滑回落全局默认 IBL
  const atFarWild = sys.resolveProbesAtPosition([45, 2, 45]);
  assert.equal(atFarWild.weight0, 0);
  assert.equal(atFarWild.weightGlobal, 1);

  // 4. 标准 .rgb 解码、Mip 映射与 Box Projection 视差校正验证
  const dec = decodeHdrEnvironment([0.5, 0.25, 0.125, 0.5], HDR_ENV_ENCODINGS.RGBM, 6.0);
  assert.ok(Math.abs(dec[0] - 1.5) < 1e-5 && Math.abs(dec[1] - 0.75) < 1e-5 && Math.abs(dec[2] - 0.375) < 1e-5);
  assert.ok(perceptualRoughnessToMipLevel(0.5, 6) > 3.5);
  const bpDir = evaluateBoxProjectedDirection([1, 0, 0], [3, 2, 0], [0, 2, 0], [-5, 0, -5], [5, 4, 5], true);
  assert.ok(Math.abs(bpDir[0] - 1) < 1e-5);
  const bpAngled = evaluateBoxProjectedDirection([0.707, 0.707, 0], [3, 1, 0], [0, 2, 0], [-5, 0, -5], [5, 4, 5], true);
  assert.notEqual(bpAngled[1], 0.707);

  // 5. 分帧天空 PMREM 烘焙：太阳静止严格 0 开销；锚点切换 6 帧完成，4 轮切态显存净增严格 +0/+0
  const sky = createProceduralSkyAndClouds();
  const dayTime = createDayTimeSystem({ initialHour: 12.0 });
  const memSamples = [];
  const anchors = ['noon', 'dusk', 'night', 'dawn'];
  for (const a of anchors) {
    dayTime.jumpToAnchor(a);
    sky.syncFromDayTime(dayTime);
    for (let f = 0; f < 6; f += 1) {
      sys.syncAndStepSkyPmremBake({ dayTimeFrameOrSystem: dayTime, skySystem: sky, facesPerFrame: 1 });
    }
    // 太阳静止再来 5 帧 -> 严格 0 烘焙开销
    const idleRes = sys.syncAndStepSkyPmremBake({ dayTimeFrameOrSystem: dayTime, skySystem: sky, facesPerFrame: 1 });
    assert.equal(idleRes.bakedFacesThisFrame, 0);
    assert.equal(idleRes.zeroCostIdle, true);
    memSamples.push(sys.getDiagnostics().pmremMemBytes);
  }
  assert.ok(memSamples.every((m) => m === memSamples[0] && m === 6 * 64 * 64 * 4));

  // 6. ±100m 三连原点漂移 0.000000m 误差
  const envBefore = sys.evaluateEnvironmentAt({ worldPos: [4.25, 2, 0], normal: [0, 1, 0], roughness: 0.4 });
  const shifts = [[100, 0, -100], [-100, 0, 100], [100, 0, 100]];
  let ax = 0, az = 0;
  for (const [dx, dy, dz] of shifts) {
    sys.applyOriginShift(dx, dy, dz);
    spatial.applyOriginShift(dx, dy, dz);
    ax += dx; az += dz;
  }
  const envAfter = sys.evaluateEnvironmentAt({ worldPos: [4.25 + ax, 2, az], normal: [0, 1, 0], roughness: 0.4 });
  assert.deepEqual(envAfter.iblRgb, envBefore.iblRgb);
  assert.deepEqual(envAfter.shRgb, envBefore.shRgb);

  sky.dispose();
  sys.dispose();
  assert.equal(sys.getDiagnostics().pmremMemBytes, 0);
});

test('PhaseG2-4: FtPbrShaderCore 零破坏接入统一 IBL + SH9/SH16 且严格不超 WebGL2 16 纹理单元上限', () => {
  assert.equal(FT_PBR_ENVIRONMENT_TEXTURE_BUDGET.MAX_LOCAL_IBL_SLOTS, 2);
  assert.equal(FT_PBR_ENVIRONMENT_TEXTURE_BUDGET.GLOBAL_IBL_SLOTS, 1);
  assert.equal(FT_PBR_ENVIRONMENT_TEXTURE_BUDGET.SH_TEXTURE_SLOTS, 0);
  assert.ok(FT_PBR_ENVIRONMENT_TEXTURE_BUDGET.TOTAL_TEXTURE_UNITS_USED <= 16);
  assert.ok(GLSL300_FT_PBR_ENV_IBL_SH_SNIPPET.includes('textureLod(uIblProbe0, r0, mip).rgb'));
  assert.equal(GLSL300_FT_PBR_ENV_IBL_SH_SNIPPET.includes('.rbg'), false, '严禁 .rbg 通道笔误');

  const envSys = createEnvironmentProbeSystem({ shFaceSize: 12 });
  const res9 = evaluateFtPbrWithEnvironmentCpu({
    baseColor: [0.7, 0.65, 0.6],
    metallic: 0.7,
    roughness: 0.3,
    environmentProbeSystem: envSys,
    shMode: SH_MODES.SH9_IRRADIANCE,
  });
  const res16 = evaluateFtPbrWithEnvironmentCpu({
    baseColor: [0.7, 0.65, 0.6],
    metallic: 0.7,
    roughness: 0.3,
    environmentProbeSystem: envSys,
    shMode: SH_MODES.SH16_RADIANCE,
  });
  assert.ok(res9.totalRgb.every((c) => Number.isFinite(c) && c >= 0));
  assert.ok(res16.totalRgb.every((c) => Number.isFinite(c) && c >= 0));
  assert.ok(res9.giSpec[0] > 0 && res9.giDiff[0] > 0);
  envSys.dispose();
});

test('PhaseG2-5: FTEditor 天空云滑块(0.032/0.06) + 探针盒 Gizmo + 一键烘焙 + 对比切换与 window.__ftEditor 5 项新指令', async () => {
  const sky = createProceduralSkyAndClouds();
  const dayTime = createDayTimeSystem({ initialHour: 12.0 });
  const probeSys = createEnvironmentProbeSystem({ shFaceSize: 8 });
  const fog = createBoxSceneFog({ algorithm: BOX_SCENE_FOG_ALGORITHMS.DUAL_TILING });
  const savedPayloads = [];
  const saveBridge = createEditorSaveBridge({
    fetchImpl: async (_url, init) => {
      savedPayloads.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });

  const dayTimeEditor = createDayTimeEditorState({ dayTimeSystem: dayTime, skySystem: sky, saveBridge });
  const worldTools = createWorldToolsAndPaletteState({ environmentProbeSystem: probeSys, boxSceneFog: fog });
  const bridge = createFtEditorCommandBridge({
    dayTimeSystem: dayTime,
    dayTimeEditorState: dayTimeEditor,
    skySystem: sky,
    worldToolsState: worldTools,
    saveBridge,
  });

  // 验证全部 5 项新指令
  const skyCfg = bridge.setSkyCloudParams({ domeProjection: [0.032, 0.06], atmosphereThickness: 1.45, cloudDistribution: [0.22, 0.56] });
  assert.deepEqual(skyCfg.domeProjection, [0.032, 0.06]);
  assert.equal(sky.config.atmosphereThickness, 1.45);

  const saveDaytime = await dayTimeEditor.saveActivePreset();
  assert.equal(saveDaytime.saved, true);
  assert.ok(JSON.parse(savedPayloads[0].content).skyAndClouds.atmosphereThickness === 1.45);

  const probeGizmo = bridge.placeEnvironmentProbe({ id: 'ruin_room_a', isInterior: true, boxMin: [-4, 0, -4], boxMax: [4, 3.5, 4], blendDistance: 1.2 });
  assert.equal(probeGizmo.id, 'ruin_room_a');
  assert.deepEqual(probeGizmo.innerBoxMin, [-2.8, 1.2, -2.8]);

  const bakeRep = bridge.bakeEnvironmentProbe('ruin_room_a');
  assert.equal(bakeRep.probeId, 'ruin_room_a');
  assert.equal(bakeRep.sh9ByteLength, 112);
  assert.equal(bakeRep.sh16ByteLength, 192);

  assert.equal(bridge.setShMode(SH_MODES.SH16_RADIANCE), SH_MODES.SH16_RADIANCE);
  assert.equal(probeSys.getShMode(), SH_MODES.SH16_RADIANCE);

  assert.equal(bridge.setFogAlgorithm(BOX_SCENE_FOG_ALGORITHMS.HYBRID_RAYMARCH), BOX_SCENE_FOG_ALGORITHMS.HYBRID_RAYMARCH);
  assert.equal(fog.getAlgorithm(), BOX_SCENE_FOG_ALGORITHMS.HYBRID_RAYMARCH);

  const sceneEnvExport = worldTools.exportSceneEnvironmentJson();
  assert.equal(sceneEnvExport.shMode, SH_MODES.SH16_RADIANCE);
  assert.equal(sceneEnvExport.environmentProbes.length, 1);

  sky.dispose();
  probeSys.dispose();
  fog.dispose();
});

test('PhaseG2-6: 跨仓只读 0 KB 正式包剥离复核（含 skyAndClouds daytime.json 与 environmentProbes scene.json）', async () => {
  const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-phase-g2-strip-'));
  try {
    const projectDir = path.join(scratchRoot, 'mock-phase-g-game');
    const outputDir = path.join(scratchRoot, 'dist-web');

    // 全部 9 类运行期 JSON（KISS 零新增目录：skyAndClouds 挂于 daytime.json，environmentProbes 挂于 scene.json）
    const runtimeFixtures = {
      'content/data/prefabs/hero.prefab.json': { prefabId: 'hero' },
      'content/data/scenes/steelbone.scene.json': {
        sceneId: 'steelbone',
        shMode: 'SH16_Radiance',
        environmentProbes: [{ id: 'ruin_f1', boxMin: [-5, 0, -5], boxMax: [5, 4, 5], blendDistance: 1.5, importance: 10 }],
        entities: [],
      },
      'content/data/stories/intro.story.json': { storyId: 'intro', steps: [] },
      'content/data/worlds/valley.world.json': { worldId: 'valley', subScenes: [] },
      'content/data/animations/run.anim.json': { clipId: 'run', tracks: [] },
      'content/data/daytime/wasteland_default.daytime.json': {
        daytimeId: 'wasteland_default',
        skyAndClouds: { domeProjection: [0.032, 0.06], atmosphereThickness: 1.2 },
      },
      'content/data/weather/wasteland_weather.weather.json': { weatherSetId: 'wasteland_weather' },
      'content/data/audio/sfx_wind.audio.json': { cueId: 'sfx_wind', bus: 'Ambient' },
      'content/data/vfx/vfx_sparks.vfx.json': { recipeId: 'vfx_sparks' },
    };

    for (const [rel, obj] of Object.entries(runtimeFixtures)) {
      const abs = path.join(projectDir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, JSON.stringify(obj, null, 2), 'utf8');
    }

    // 混入开发态 ft-editor/ 与 editor-layouts/（正式包必须严格 0 KB 剥离）
    fs.mkdirSync(path.join(projectDir, 'FTEngine', 'ft-editor'), { recursive: true });
    fs.mkdirSync(path.join(projectDir, 'content', 'data', 'editor-layouts'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'FTEngine', 'ft-editor', 'WorldToolsAndPalettePanel.js'), 'export const DEV = 1;\n', 'utf8');
    fs.writeFileSync(path.join(projectDir, 'content', 'data', 'editor-layouts', 'human.layout.json'), '{"preset":"human"}\n', 'utf8');

    // 拷贝真实纯运行期 FTEngine/rendering/sky/
    const skySrc = path.join(ENGINE_ROOT, 'rendering', 'sky');
    const skyDst = path.join(projectDir, 'FTEngine', 'rendering', 'sky');
    fs.mkdirSync(skyDst, { recursive: true });
    for (const f of fs.readdirSync(skySrc).filter((n) => n.endsWith('.js'))) {
      fs.copyFileSync(path.join(skySrc, f), path.join(skyDst, f));
    }
    fs.writeFileSync(
      path.join(projectDir, 'index.html'),
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Phase G Release</title></head><body><script type="module" src="./FTEngine/rendering/sky/index.js"></script></body></html>\n',
      'utf8'
    );

    await packageReleaseWebBundle({
      projectRootDirectory: projectDir,
      outputDirectory: outputDir,
      shellConfig: {
        projectId: 'phase-g-strip-audit',
        productName: 'Phase G Release',
        appIdentifier: 'com.feitu.phaseg',
        version: '0.0.1.28',
        semverVersion: '0.0.28',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'content', 'FTEngine'],
      },
    });

    for (const rel of Object.keys(runtimeFixtures)) {
      assert.equal(fs.existsSync(path.join(outputDir, rel)), true, `正式包必须保留 ${rel}`);
    }
    assert.equal(fs.existsSync(path.join(outputDir, 'FTEngine', 'ft-editor')), false, 'ft-editor/ 必须严格 0 KB 剥离');
    assert.equal(fs.existsSync(path.join(outputDir, 'content', 'data', 'editor-layouts')), false, 'editor-layouts/ 必须严格 0 KB 剥离');
    assert.equal(fs.existsSync(path.join(outputDir, 'FTEngine', 'rendering', 'sky', 'EnvironmentProbeSystem.js')), true);

    const audit = auditReleaseBundle({ bundleDirectory: outputDir, targetPlatform: 'web' });
    const errCount = audit.issues.filter((i) => i.severity === 'ERROR').length;
    assert.equal(audit.passed, true, `正式包体检失败: ${JSON.stringify(audit.issues)}`);
    assert.equal(errCount, 0);
  } finally {
    fs.rmSync(scratchRoot, { recursive: true, force: true });
  }
});
