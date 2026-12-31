// Decision164FogModesAndSkyHorizon.test.mjs — 决策 #164 Wave 1 专项回归单测（雾效三模真义 + Sky1 地平线零过曝亮线，<=240L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createFtConfigRegistry } from '../foundation/config-system/index.js';
import {
  FT_FOG_MODES,
  FT_SKY_MODES,
  evaluatePowerSky1Cpu,
  WGSL_FT_SKY1_PROCEDURAL_SNIPPET,
  WGSL_FROXEL_VOLUMETRIC_FOG_COMPUTE,
  WGSL_WEBGPU_ATMOSPHERE_COMPOSITE_COMPUTE,
  createWebGpuAtmosphericSkyLutSystem,
  createWebGpuAtmosphereCompositePass,
} from '../foundation/atmosphere/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

function sunFromAngles(elevDeg, azDeg = 8, intensity = 3.1) {
  const el = (elevDeg * Math.PI) / 180;
  const az = (azDeg * Math.PI) / 180;
  return {
    enabled: true,
    direction: [Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)],
    color: [1.0, 0.93, 0.82],
    intensity,
  };
}

function luma(rgb) {
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
}

test('D164-01 [P0]: Sky1 在日落 -1° / +5° / +15° / +35° 跨越地平线 ray.y ∈ [-0.02,+0.03] 连续平滑无白线突刺，且无主光保持诚实暗夜', () => {
  const raysY = [-0.02, -0.01, -0.005, -0.002, -0.0005, 0.0, 0.0005, 0.002, 0.005, 0.01, 0.02, 0.03];
  const azRad = (8 * Math.PI) / 180;
  const azDirs = [
    ['towardSun', Math.cos(azRad), Math.sin(azRad)],
    ['side90', -Math.sin(azRad), Math.cos(azRad)],
    ['opposite', -Math.cos(azRad), -Math.sin(azRad)],
  ];

  for (const elevDeg of [-1, 5, 15, 35]) {
    const sun = sunFromAngles(elevDeg, 8, 3.1);
    for (const [label, dx, dz] of azDirs) {
      const samples = raysY.map((ry) => evaluatePowerSky1Cpu([dx, ry, dz], sun, { cloudEnabled: false }));
      const refAbove = evaluatePowerSky1Cpu([dx, 0.05, dz], sun, { cloudEnabled: false });
      const refPeak = Math.max(0.25, ...refAbove);
      let prevLum = luma(samples[0]);
      for (let i = 0; i < samples.length; i += 1) {
        const c = samples[i];
        const chMax = Math.max(c[0], c[1], c[2]);
        assert.ok(Number.isFinite(chMax) && chMax >= 0, `Sky1 输出非法值 (${elevDeg}°, ${label}, ry=${raysY[i]})`);
        assert.ok(chMax < 2.5, `Sky1 地平线禁止出现纯白过曝亮线 (${elevDeg}°, ${label}, ry=${raysY[i]}): rgb=${c.map((v) => v.toFixed(3)).join(',')}`);
        assert.ok(chMax / refPeak < 2.2, `地平线相对高空亮度比失控 (${elevDeg}°, ${label}, ry=${raysY[i]}): ratio=${(chMax / refPeak).toFixed(2)}`);
        const curLum = luma(c);
        if (i > 0) {
          assert.ok(Math.abs(curLum - prevLum) < 0.25, `地平线相邻仰角亮度跳变过大 (${elevDeg}°, ${label}, ry=${raysY[i]}): Δ=${Math.abs(curLum - prevLum).toFixed(3)}`);
        }
        prevLum = curLum;
      }
    }
  }

  // 主光禁用时地平线与原太阳方向保持诚实暗夜零渗光
  const disabledSun = { enabled: false, direction: [0.99, -0.017, 0.14], color: [1, 0.9, 0.8], intensity: 3.1 };
  for (const ry of [-0.01, 0.0, 0.01, 0.4]) {
    const c = evaluatePowerSky1Cpu([Math.cos(azRad), ry, Math.sin(azRad)], disabledSun, { cloudEnabled: true });
    assert.ok(Math.max(c[0], c[1], c[2]) < 0.06, `无平行光时 Sky1 必须诚实暗夜: ry=${ry}, rgb=${c}`);
  }

  // 日间太阳仰角 +35° 时主光中心仍保留锐利 HG 太阳圆盘
  const daySun = sunFromAngles(35, 8, 3.1);
  const sunCenter = evaluatePowerSky1Cpu(daySun.direction, daySun, { cloudEnabled: false });
  assert.ok(Math.max(...sunCenter) > 4.0, `日间主光方向须保留鲜明 HG 太阳圆盘: ${sunCenter}`);
});

test('D164-02 [P0]: fogMode==0 (off) 严格零雾不漏空气透视，fogMode==2 (froxel_3d) 切片对齐/无双乘衰减/实调 mieG', () => {
  // 1) WebGpuAtmosphereCompositePass: fogMode == 0 严禁走 aerial 分支误加雾，fogMode == 2 严禁再乘 (1.0 - tr)
  const compWgsl = WGSL_WEBGPU_ATMOSPHERE_COMPOSITE_COMPUTE;
  assert.equal(compWgsl.includes('else if (skyMode != 0 && uAtmoComp.blendAndAerial.y > 0.01)'), false, 'fogMode==0 严禁误落入强制空气透视雾分支');
  assert.equal(compWgsl.includes('frox.rgb * (1.0 - tr)'), false, 'froxel_3d 严禁二次乘以 (1-tr) 导致体积雾过淡');
  assert.ok(compWgsl.includes('sqrt(Saturate(distM / maxFog))'), 'froxel_3d 深度切片映射须与 Froxel 平方距离分布 1:1 匹配');
  assert.ok(compWgsl.includes('baseCol * tr + frox.rgb'), 'froxel_3d 须按标准辐射传输方程 baseCol * tr + frox.rgb 合成');

  // 2) AtmosphericSkyLutSystem Froxel Compute: 有效消光强度 + mieG 前向散射 + 无光暗夜安全
  const froxWgsl = WGSL_FROXEL_VOLUMETRIC_FOG_COMPUTE;
  assert.ok(froxWgsl.includes('uFog.sunDirAndAniso.w'), 'Froxel 须读取实时 mieG');
  assert.ok(froxWgsl.includes('let baseExt = max(0.0, uFog.sunColAndDens.w) * 3.8;'), 'Froxel 须具备 20m~260m 清晰可见体积消光倍率');
  assert.ok(froxWgsl.includes('let hProfile = 0.38 + 0.62 * exp('), 'Froxel 须保留高原/峡谷基础体散射与谷底高度雾层次');

  // 3) 运行期 Uniform 传递验证：Froxel 实时透传 curMieG 与较低高度衰减 0.014，且 Composite 在 fogMode=off 正常编码天空
  const writes = [];
  const mockDev = {
    createShaderModule: ({ code }) => ({ code }),
    createComputePipeline: (d) => ({ d, getBindGroupLayout: () => ({}) }),
    createSampler: (d) => ({ d }),
    createBuffer: (d) => ({ size: d.size, destroy() {} }),
    createTexture: (d) => ({ d, createView: () => ({ id: 'v' }), destroy() {} }),
    createBindGroup: (d) => ({ d }),
    queue: { writeBuffer: (_b, _o, data) => writes.push(new Float32Array(data.buffer || data)) },
  };
  const mockEnc = { beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }) };
  const reg = createFtConfigRegistry();
  const atmo = createWebGpuAtmosphericSkyLutSystem({ device: mockDev, configRegistry: reg, enableFroxelFog: true, mieG: 0.84 });
  const idMat = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  atmo.encode(mockEnc, { invVp16: idMat, camPos3: [0, 20, 0], mainLight: sunFromAngles(28, 30, 3.1) });
  const uFrox = atmo.getLastFroxelUniforms();
  assert.ok(Math.abs(uFrox[23] - 0.84) < 1e-5, `Froxel mieG 未透传: ${uFrox[23]}`);
  assert.ok(uFrox[31] > 0 && uFrox[31] <= 0.02, `Froxel 高度衰减应柔和覆盖峡谷高差: ${uFrox[31]}`);

  const comp = createWebGpuAtmosphereCompositePass({ device: mockDev, configRegistry: reg, enabled: true, skyMode: FT_SKY_MODES.SKY1, fogMode: FT_FOG_MODES.OFF });
  const okOff = comp.encode(mockEnc, {
    width: 1280, height: 720, invVp16: idMat, mainLight: sunFromAngles(28, 30, 3.1),
    hdrSrcView: { id: 'a' }, depthView: { id: 'd' }, skyLutView: atmo.getSkyLutView(), froxelView: atmo.getFroxelView(), hdrDstView: { id: 'b' },
  });
  assert.equal(okOff, true);
  assert.equal(comp.getStats().fogMode, 'off');
  comp.dispose();
  atmo.dispose();
});

test('D164-03 [P0]: WGSL 地平线防爆炸钳位契约 + 行预算与 L0 代码卫生审计', () => {
  assert.ok(WGSL_FT_SKY1_PROCEDURAL_SNIPPET.includes('let h = max(1.0, length(sp));'), 'WGSL 必须钳位 h >= 1.0');
  assert.ok(WGSL_FT_SKY1_PROCEDURAL_SNIPPET.includes('let depth = clamp(exp(160.0 * (1.0 - h)), 0.0, 1.0);'), 'WGSL 必须钳位 depth ∈ [0,1]');
  assert.equal(WGSL_FT_SKY1_PROCEDURAL_SNIPPET.includes('-0.0001 / min(-0.001, ray.y)'), false, 'WGSL 必须彻底移除发散地面分支');

  const budgets = [
    ['foundation/atmosphere/FtSky1ProceduralWgsl.js', 320],
    ['foundation/atmosphere/AtmosphericSkyLutSystem.js', 370],
    ['foundation/atmosphere/WebGpuAtmosphereCompositePass.js', 365],
    ['tests/Decision164FogModesAndSkyHorizon.test.mjs', 240],
  ];
  const badHtmlProp = `${'.in'}${'nerHTML'}`;
  const emptyCatchRe = /catch\s*(\([^)]*\))?\s*\{\s*\}/;
  const driveRe = /\b[C-Z]:[\\/]/;
  for (const [rel, cap] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lineCount = src.split(/\r?\n/).length;
    assert.ok(lineCount <= cap, `${rel} (${lineCount}L) 超出行预算 <=${cap}L`);
    assert.equal(src.includes(badHtmlProp), false, `${rel} 禁止动态 HTML 拼接`);
    assert.equal(emptyCatchRe.test(src), false, `${rel} 禁止空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 禁止绝对盘符`);
    if (rel.startsWith('foundation/')) {
      assert.equal(/\b(document|window|HTMLElement)\b/.test(src), false, `L0 ${rel} 禁止 DOM 依赖`);
    }
  }
});
