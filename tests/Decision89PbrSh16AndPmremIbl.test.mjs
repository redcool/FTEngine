import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SH_MODES,
  evaluateSh9Cpu,
  evaluateSh16Cpu,
  projectEnvironmentToDualSh,
  convertFtSh9ToThreeSphericalHarmonics3,
  writeShCoeffsToVec3Array16,
  createDiurnalAndInteriorShController,
  createPmremReflectionProbeBaker,
  createThreeSkyAndProbeAdapter,
  DAYLIGHT_DEFAULT,
  applyDaylightDefaultToThree,
  PMREM_PROBE_DEFAULTS,
} from '../rendering/sky/index.js';
import {
  FT_PBR_UNIFIED_FRAG_LIGHTS_MAPS_PATCH,
  THREE_GLSL3_FT_PBR_RUNTIME_FRAG,
  WGSL_FT_PBR_RUNTIME_SHADER,
  convertSceneToFtPbr,
} from '../rendering/pbr/index.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';
import { createFtConsoleCommandRouter } from '../profiler/FtConsoleCommandRouter.js';
import { createRenderDebugInspectorPanel } from '../editor/RenderDebugInspectorPanel.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

// 与 Three.js r170 SphericalHarmonics3.getIrradianceAt 逐行一致的参考求值器
function evalThreeSh3Irradiance(coeffs9, nx, ny, nz) {
  const r =
    coeffs9[0].x * 0.886227 +
    coeffs9[1].x * (2.0 * 0.511664 * ny) +
    coeffs9[2].x * (2.0 * 0.511664 * nz) +
    coeffs9[3].x * (2.0 * 0.511664 * nx) +
    coeffs9[4].x * (2.0 * 0.429043 * nx * ny) +
    coeffs9[5].x * (2.0 * 0.429043 * ny * nz) +
    coeffs9[6].x * (0.743125 * nz * nz - 0.247708) +
    coeffs9[7].x * (2.0 * 0.429043 * nx * nz) +
    coeffs9[8].x * (0.429043 * (nx * nx - ny * ny));
  const g =
    coeffs9[0].y * 0.886227 +
    coeffs9[1].y * (2.0 * 0.511664 * ny) +
    coeffs9[2].y * (2.0 * 0.511664 * nz) +
    coeffs9[3].y * (2.0 * 0.511664 * nx) +
    coeffs9[4].y * (2.0 * 0.429043 * nx * ny) +
    coeffs9[5].y * (2.0 * 0.429043 * ny * nz) +
    coeffs9[6].y * (0.743125 * nz * nz - 0.247708) +
    coeffs9[7].y * (2.0 * 0.429043 * nx * nz) +
    coeffs9[8].y * (0.429043 * (nx * nx - ny * ny));
  const b =
    coeffs9[0].z * 0.886227 +
    coeffs9[1].z * (2.0 * 0.511664 * ny) +
    coeffs9[2].z * (2.0 * 0.511664 * nz) +
    coeffs9[3].z * (2.0 * 0.511664 * nx) +
    coeffs9[4].z * (2.0 * 0.429043 * nx * ny) +
    coeffs9[5].z * (2.0 * 0.429043 * ny * nz) +
    coeffs9[6].z * (0.743125 * nz * nz - 0.247708) +
    coeffs9[7].z * (2.0 * 0.429043 * nx * nz) +
    coeffs9[8].z * (0.429043 * (nx * nx - ny * ny));
  return [r, g, b];
}

test('D89-01: convertFtSh9ToThreeSphericalHarmonics3 精确基函数转换（6 主轴 + 斜向误差 < 1e-4）', () => {
  const projected = projectEnvironmentToDualSh({
    faceSize: 12,
    sampleDirectionRgb: (x, y, z) => [
      0.45 + 0.35 * Math.max(0, x) + 0.25 * Math.max(0, y) + 0.15 * Math.max(0, z),
      0.32 + 0.22 * Math.max(0, y) + 0.28 * Math.max(0, -x),
      0.28 + 0.50 * Math.max(0, y) + 0.18 * Math.max(0, -z),
    ],
  });
  const threeCoeffs = convertFtSh9ToThreeSphericalHarmonics3(projected.sh9);
  const dirs = [
    [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
    [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)],
    [-0.6, 0.8, 0.0],
  ];
  const outCpu = [0, 0, 0];
  for (const [nx, ny, nz] of dirs) {
    evaluateSh9Cpu(projected.sh9, nx, ny, nz, outCpu);
    const threeIrr = evalThreeSh3Irradiance(threeCoeffs, nx, ny, nz);
    for (let c = 0; c < 3; c += 1) {
      const expectedIrr = outCpu[c] * Math.PI;
      assert.ok(Math.abs(threeIrr[c] - expectedIrr) < 1e-4, `轴向(${nx},${ny},${nz}) 通道 ${c} 误差超标: ${threeIrr[c]} vs ${expectedIrr}`);
    }
  }
});

test('D89-02 (PM-SH16-01/02): FT_PBR 正交清零 PMREM iblIrradiance 与内置 irradiance（防双加）+ SH16 默认/SH9/Off 热切 + 0 额外纹理槽', () => {
  assert.ok(FT_PBR_UNIFIED_FRAG_LIGHTS_MAPS_PATCH.includes('iblIrradiance = vec3(0.0);'), 'PM-SH16-01 必须清零 PMREM 漫射 iblIrradiance');
  assert.ok(FT_PBR_UNIFIED_FRAG_LIGHTS_MAPS_PATCH.includes('irradiance = vec3(0.0);'), 'PM-SH16-02 必须清零内置 LightProbe/Hemi irradiance');
  assert.ok(FT_PBR_UNIFIED_FRAG_LIGHTS_MAPS_PATCH.includes('evaluateFtShEnvironment('), 'FT_PBR 必须直接求值 SH16/SH9');
  assert.ok(FT_PBR_UNIFIED_FRAG_LIGHTS_MAPS_PATCH.includes('radiance *= max(0.0, uFtIblIntensity)'), 'PM-SH16-04 必须驱动镜面 radiance 亮度');
  assert.ok(THREE_GLSL3_FT_PBR_RUNTIME_FRAG.includes('evaluateFtShEnvironment('), '独立 GLSL3 片元必须接入 SH16/SH9');
  assert.ok(WGSL_FT_PBR_RUNTIME_SHADER.includes('evaluateFtShEnvironment('), 'PM-SH16-05 WebGPU WGSL 必须同源接入 SH16/SH9');

  const fakeScene = {
    children: [
      {
        name: 'WallMesh',
        material: {
          type: 'MeshStandardMaterial',
          side: 0,
          transparent: false,
          userData: {},
          clone() { return { ...this, userData: { ...this.userData }, dispose() {} }; },
        },
      },
    ],
  };
  const pbr = convertSceneToFtPbr(fakeScene);
  assert.equal(pbr.getAmbientShDiagnostics().shMode, SH_MODES.SH16_RADIANCE, '默认必须启用 SH16_Radiance');
  assert.equal(pbr.getAmbientShDiagnostics().extraShTextureSlots, 0, 'SH 额外纹理槽必须严格为 0');

  const legacyHemi = { intensity: 0.85 };
  const mockScene = { environment: null, environmentIntensity: 1.0, add() {}, remove() {} };
  const adapter = createThreeSkyAndProbeAdapter({ scene: mockScene, pbrAdapter: pbr, hemisphereLight: legacyHemi });
  assert.equal(legacyHemi.intensity, 0, 'PM-SH16-02 bindToScene 默认必须将旧 HemisphereLight 降权至 0 防抬灰');
  assert.equal(pbr.getAmbientShDiagnostics().shEnabled, true);
  assert.equal(pbr.getAmbientShDiagnostics().shModeUniform, 1.0);
  assert.equal(mockScene.environmentIntensity, 1.2, '白天默认 IBL 强度应为 1.20');
  assert.equal(pbr.getAmbientShDiagnostics().iblIntensity, 1.0, '场景支持 environmentIntensity 时 uFtIblIntensity 保持 1.0 严防连乘');

  adapter.setShMode('9');
  assert.equal(pbr.getAmbientShDiagnostics().shMode, SH_MODES.SH9_IRRADIANCE);
  assert.equal(pbr.getAmbientShDiagnostics().shModeUniform, 0.0);

  adapter.setShMode('off');
  assert.equal(pbr.getAmbientShDiagnostics().shMode, 'off');
  assert.equal(pbr.getAmbientShDiagnostics().shModeUniform, -1.0);

  adapter.dispose();
  pbr.dispose();
});

test('D89-03 (PM-SH16-03): 室外 4 昼夜锚点 + 室内 2 份(昼/夜)探针盒 1,000 帧零 GC 混合与晨昏冷暖色相验证', () => {
  const ctrl = createDiurnalAndInteriorShController();
  const dawn = ctrl.evaluateInto(6.0, 0.0);
  const rgbDawnHoriz = evaluateSh16Cpu(dawn.sh16, 1, 0, 0, [0, 0, 0]);
  const rgbDawnZenith = evaluateSh16Cpu(dawn.sh16, 0, 1, 0, [0, 0, 0]);
  assert.ok(rgbDawnHoriz[0] > rgbDawnHoriz[2], `黎明地平线应偏暖橙(R>B): ${rgbDawnHoriz}`);
  assert.ok(rgbDawnZenith[2] > rgbDawnZenith[0], `黎明天顶应偏冷蓝(B>R): ${rgbDawnZenith}`);

  const noonRef = ctrl.evaluateInto(12.0, 0.0);
  const sh9Buf = noonRef.sh9;
  const sh16Buf = noonRef.sh16;
  const noonRgb9 = evaluateSh9Cpu(sh9Buf, 0, 1, 0, [0, 0, 0]);
  const noonRgb16 = evaluateSh16Cpu(sh16Buf, 0, 1, 0, [0, 0, 0]);
  assert.ok(noonRgb9[2] > 0.15 && noonRgb16[2] > 0.15, '正午 SH9/SH16 天顶辐照应充足非黑');

  // 1,000 帧稳态循环严格复用同一批 TypedArray / scratch 槽位（0 新对象引用）
  const vec16 = Array.from({ length: 16 }, () => ({ x: 0, y: 0, z: 0 }));
  for (let i = 0; i < 1000; i += 1) {
    const snap = ctrl.evaluateInto((i * 0.24) % 24, (i % 20) / 20);
    assert.equal(snap, noonRef);
    assert.equal(snap.sh9, sh9Buf);
    assert.equal(snap.sh16, sh16Buf);
    writeShCoeffsToVec3Array16(snap.sh16, vec16, SH_MODES.SH16_RADIANCE);
  }
});

test('D89-04 (PM-SH16-03/04): 双份昼夜 PMREM Reflection Probe 4 轮重建/销毁严格 +0/+0 显存与失上下文重建', () => {
  let liveRts = 0;
  let liveGenerators = 0;
  let liveGeos = 0;
  let liveMats = 0;
  const fakeListeners = new Map();

  const mockThree = {
    BackSide: 1,
    Vector3: class { constructor(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    Scene: class { add() {} remove() {} },
    SphereGeometry: class { constructor() { liveGeos += 1; } dispose() { liveGeos -= 1; } },
    ShaderMaterial: class { constructor() { liveMats += 1; } dispose() { liveMats -= 1; } },
    Mesh: class {},
    PMREMGenerator: class {
      constructor() { liveGenerators += 1; }
      compileCubemapShader() {}
      fromScene() {
        liveRts += 1;
        return { texture: { id: liveRts }, dispose() { liveRts -= 1; } };
      }
      dispose() { liveGenerators -= 1; }
    },
  };
  const mockCanvas = {
    addEventListener(k, fn) { fakeListeners.set(k, fn); },
    removeEventListener(k) { fakeListeners.delete(k); },
  };
  const mockRenderer = { domElement: mockCanvas, render() {}, getContext() { return {}; } };
  const mockScene = { environment: null, environmentIntensity: 1.0 };

  for (let round = 0; round < 4; round += 1) {
    const baker = createPmremReflectionProbeBaker({ THREE: mockThree, renderer: mockRenderer, scene: mockScene });
    assert.equal(baker.hasGpuTextures, true);
    assert.equal(liveRts, 2, '每轮应恰好常驻 Day + Night 2 份 PMREM');
    assert.equal(mockScene.environment, baker.dayTexture);
    assert.equal(mockScene.environmentIntensity, PMREM_PROBE_DEFAULTS.DAY_IBL_INTENSITY);

    // 模拟 webglcontextrestored 触发自动重建且不泄漏旧 RT
    fakeListeners.get('webglcontextrestored')?.();
    assert.equal(liveRts, 2, '失上下文重建后仍应严格保持 2 份 PMREM（旧 RT 已释放）');

    baker.syncWithDiurnal({ nightFactor: 0.9, recommendedIblIntensity: 0.65 });
    assert.equal(baker.activeSlot, 'night');
    assert.equal(mockScene.environment, baker.nightTexture);

    baker.dispose();
    assert.equal(liveRts, 0);
    assert.equal(liveGenerators, 0);
    assert.equal(liveGeos, 0);
    assert.equal(liveMats, 0);
    assert.equal(baker.getEstimatedVramBytes(), 0);
    assert.equal(mockScene.environment, null);
    assert.equal(fakeListeners.size, 0);
  }
});

test('D89-05 (PM-SH16-04/05): r.ShMode/r.ShIntensity/r.IblIntensity 控制台 + FTEditor 滑块 + DAYLIGHT_DEFAULT + 归仓 0 断链 + v0.6.4.0 & <=450L/0空catch', () => {
  assert.equal(DAYLIGHT_DEFAULT.shMode, SH_MODES.SH16_RADIANCE);
  assert.equal(DAYLIGHT_DEFAULT.shIntensity, 1.0);
  assert.equal(DAYLIGHT_DEFAULT.iblIntensity, 1.20);

  const mockScene = { environment: null, environmentIntensity: 1.0 };
  const mockHemi = { color: { set() {} }, groundColor: { set() {} }, intensity: 0.85 };
  const sky = createThreeSkyAndProbeAdapter({ scene: mockScene });
  const applied = applyDaylightDefaultToThree({ scene: mockScene, hemisphereLight: mockHemi, skyAndProbes: sky });
  assert.equal(applied.shMode, SH_MODES.SH16_RADIANCE);
  assert.equal(applied.iblIntensity, 1.20);
  assert.equal(mockHemi.intensity, 0.0, '传入 skyAndProbes 时 applyDaylightDefaultToThree 应降权旧 HemisphereLight');

  const router = createFtConsoleCommandRouter({ skyAndProbes: sky });
  assert.equal(router.exec('r.ShMode 9').value, SH_MODES.SH9_IRRADIANCE);
  assert.equal(router.exec('r.ShMode 16').value, SH_MODES.SH16_RADIANCE);
  assert.equal(router.exec('r.ShMode off').value, 'off');
  assert.equal(router.exec('r.ShIntensity 1.35').value, 1.35);
  assert.equal(router.exec('r.IblIntensity 1.50').value, 1.50);
  assert.equal(mockScene.environmentIntensity, 1.50);

  const panel = createRenderDebugInspectorPanel({ scene: mockScene, skyAndProbes: sky });
  assert.equal(panel.getState().shMode, SH_MODES.SH16_RADIANCE);
  assert.equal(panel.getState().iblIntensity, 1.20);
  panel.setParam('shMode', '9');
  assert.equal(sky.getDiagnostics().shMode, SH_MODES.SH9_IRRADIANCE);
  panel.setParam('iblIntensity', 1.45);
  assert.equal(mockScene.environmentIntensity, 1.45);
  panel.dispose();
  sky.dispose();

  // 版本号与文档随码归仓守门
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[6-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.match(PIPELINE_VERSION, /^0\.(?:[6-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.match(FT_GRAPHICS_VERSION, /^0\.(?:[6-9]|[1-9]\d+)\.\d+\.\d+$/);
  const migratedDoc = path.join(ENGINE_ROOT, 'docs', 'rendering', 'PBR全局SH16与SH9球谐环境探针及双份PMREM反射探针真上屏设计案.md');
  assert.equal(fs.existsSync(migratedDoc), true, '设计案必须随码归仓至 FTEngine/docs/rendering/');
  const docsReadme = fs.readFileSync(path.join(ENGINE_ROOT, 'docs', 'README.md'), 'utf8');
  assert.ok(docsReadme.includes('PBR全局SH16与SH9球谐环境探针及双份PMREM反射探针真上屏设计案.md'));

  // PM-SH16-03 文件规模 <=450L 与 R8 0 空 catch 守门
  const caps = [
    ['rendering/sky/ShThreeBridgeAndPresets.js', 240],
    ['rendering/sky/PmremReflectionProbeBaker.js', 240],
    ['rendering/sky/ThreeSkyAndProbeAdapter.js', 380],
    ['rendering/sky/DaylightLightingPreset.js', 100],
    ['rendering/pbr/FtPbrRuntimeShaders.js', 390],
    ['rendering/pbr/FtPbrMaterialAdapter.js', 440],
    ['profiler/FtConsoleCommandRouter.js', 400],
    ['editor/RenderDebugInspectorPanel.js', 400],
    ['editor/mountFtDevToolsDefault.js', 450],
  ];
  for (const [rel, cap] of caps) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁存在空 catch {} (R8)`);
  }
});
