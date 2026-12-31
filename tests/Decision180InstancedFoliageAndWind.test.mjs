// Decision180InstancedFoliageAndWind.test.mjs — 决策 #180 Wave 1A GPU 实例化植被/草地风场与角色拨草交互系统单测（<=240L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_FOLIAGE_SCHEMA, FT_FOLIAGE_MAX_INTERACTORS, FT_FOLIAGE_INSTANCE_STRIDE_FLOATS,
  FT_FOLIAGE_UNIFORM_FLOATS, WGSL_FT_FOLIAGE_WIND_VERTEX, GLSL300_FT_FOLIAGE_WIND_VERTEX,
  computeSmoothDensityKeepRatio, evaluateFoliageVertexDisplacement,
  createFtInstancedFoliageAndWindSystem,
} from '../foundation/foliage/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

/** 按 WGSL / GLSL 同一 560B Uniform 内存布局独立解码求值，校验 CPU↔GPU 着色器数学误差 < 1e-4。 */
function evalFromPackedUniforms(blade, u) {
  const h = Math.max(0, Math.min(1, blade.heightT));
  const bw = (h * h) / Math.max(blade.bendDamping, 0.2);
  const wx = u[0], wz = u[1], spd = u[2], t = u[3];
  const gust = 0.5 + 0.5 * Math.sin((blade.x * wx + blade.z * wz) * u[5] - t * u[6]);
  const sway = spd * 0.08 + u[4] * gust * 0.28;
  const flut = Math.sin(t * u[7] + blade.x * 1.37 + blade.z * 1.91) * (0.04 * Math.min(spd + u[4], 1.0) * (0.3 + spd * 0.15));
  let bx = 0, by = 0, bz = 0;
  const accumSphere = (basePos, basePar) => {
    for (let i = 0; i < 8; i += 1) {
      const o = basePos + i * 4, str = u[basePar + i * 4], rad = u[o + 3];
      if (str <= 1e-4 || rad <= 1e-3) continue;
      const dx = blade.x - u[o], dy = blade.y - u[o + 1], dz = blade.z - u[o + 2];
      const d = Math.hypot(dx, dy, dz);
      if (d >= rad) continue;
      const f = 1 - d / rad, pm = f * f * str, hl = Math.hypot(dx, dz);
      const px = hl > 1e-4 ? dx / hl : wx, pz = hl > 1e-4 ? dz / hl : wz;
      bx += px * pm * rad * 0.45; by -= pm * 0.35; bz += pz * pm * rad * 0.45;
    }
  };
  accumSphere(12, 44);
  accumSphere(76, 108);
  const tx = (wx * sway - wz * flut + bx) * bw;
  const tz = (wz * sway + wx * flut + bz) * bw;
  const ty = by * bw - Math.min((tx * tx + tz * tz) * 0.25, 0.45 * h);
  return [tx, ty, tz];
}

test('D180-01: 100K+ 株扁平 SoA 分块散布 + 视锥与距离平滑密度渐变剔除（零 pop-in）', () => {
  const sys = createFtInstancedFoliageAndWindSystem({
    maxInstances: 110000, maxPackedInstances: 110000, chunkSizeMeters: 32, fadeStartDist: 30, fadeEndDist: 90,
  });
  const count = sys.scatterProceduralFoliage({ count: 105000, worldSize: 256, originX: -128, originZ: -128, seed: 18001 });
  assert.equal(count, 105000);
  const diag = sys.getDiagnostics();
  assert.equal(diag.schema, FT_FOLIAGE_SCHEMA);
  assert.ok(diag.chunkCount >= 64, `256m/32m 应分出 >=64 空间块，实际=${diag.chunkCount}`);

  // 平滑密度函数单调性校验
  assert.equal(computeSmoothDensityKeepRatio(10, 30, 90), 1.0);
  assert.equal(computeSmoothDensityKeepRatio(95, 30, 90), 0.0);
  const midA = computeSmoothDensityKeepRatio(45, 30, 90);
  const midB = computeSmoothDensityKeepRatio(75, 30, 90);
  assert.ok(midA > midB && midB > 0 && midA < 1, '渐隐区间密度保留率必须严格单调递减');

  // 相机全向 vs 半空间视锥平面（仅保留 x >= 0）
  const fullVis = sys.cullAndPackVisibleInstances({ x: 0, y: 2, z: 0 });
  assert.ok(fullVis.visibleCount > 5000 && fullVis.visibleCount < 105000, `距离渐变应显著削减远景实例，实际=${fullVis.visibleCount}`);
  assert.equal(fullVis.packedFloat32.length % FT_FOLIAGE_INSTANCE_STRIDE_FLOATS, 0);

  const halfFrustum = new Float32Array([
    1, 0, 0, 0,   // x >= 0
    0, 1, 0, 500, 0, -1, 0, 500, 0, 0, 1, 500, 0, 0, -1, 500, -1, 0, 0, 500,
  ]);
  const halfVis = sys.cullAndPackVisibleInstances({ x: 0, y: 2, z: 0 }, { frustumPlanes: halfFrustum });
  assert.ok(halfVis.visibleCount < fullVis.visibleCount * 0.68, '视锥分块剔除必须剪掉背面区块');
  sys.dispose();
});

test('D180-02: 阵风波阵面传播、8 角色压弯球交互与离去平滑弹性回弹 + CPU↔GPU 误差 < 1e-4', () => {
  const sys = createFtInstancedFoliageAndWindSystem({ bendRecoveryRate: 3.0 });
  sys.setWind({ dirX: 1, dirZ: 0, speed: 3.0, gustStrength: 1.5, gustWaveFreq: 0.25, gustWaveSpeed: 2.5, flutterFreq: 0 });

  // 1. 阵风波阵面沿 +X 以 v = gustWaveSpeed / gustWaveFreq = 10 m/s 精确传播
  const sampleAt = (x) => sys.evaluateAt({ x, y: 0, z: 0, heightT: 1.0, bendDamping: 1.0 });
  sys.step(0.0);
  const d0 = sampleAt(0);
  // 等待 1.0s，波阵面传播 10m 到 x=10 处，相位完全一致
  for (let i = 0; i < 10; i += 1) sys.step(0.1);
  const d10 = sampleAt(10);
  assert.ok(Math.abs(d0[0] - d10[0]) < 1e-5, `阵风波阵面应精确沿风向推进 10m: d0=${d0[0]}, d10=${d10[0]}`);

  // 2. 8 角色同时接入 + 单角色靠近压弯与离去平滑弹性回弹（非 1 帧突跳归零）
  sys.setWind({ speed: 0, gustStrength: 0, flutterFreq: 0 });
  for (let i = 0; i < FT_FOLIAGE_MAX_INTERACTORS; i += 1) {
    assert.equal(sys.upsertInteractor(i, { x: i * 10, y: 0, z: 0, radius: 2.4, strength: 1.2 }), true);
  }
  const blade = { x: 0.8, y: 0, z: 0.0, heightT: 1.0, bendDamping: 1.0 };
  const bent = sys.evaluateAt(blade);
  assert.ok(bent[0] > 0.35 && bent[1] < -0.1, `角色靠近应沿径向推弯并下压草叶，实际=${bent}`);

  // 校验 CPU 求值与 560B GPU Uniform 解码严格一致（误差 < 1e-4）
  const packedU = sys.packWindUniforms();
  assert.equal(packedU.length, FT_FOLIAGE_UNIFORM_FLOATS);
  const gpuRef = evalFromPackedUniforms(blade, packedU);
  for (let c = 0; c < 3; c += 1) {
    assert.ok(Math.abs(bent[c] - gpuRef[c]) < 1e-5, `CPU 与 GPU 着色公式分量 ${c} 误差超标`);
  }

  // 角色移远离开 → 尾迹球接力平滑弹性回弹（不瞬间归零，随时间单调回正）
  sys.upsertInteractor(0, { x: 80, y: 0, z: 80, radius: 2.4, strength: 1.2 });
  sys.step(0.1);
  const rec1 = sys.evaluateAt(blade);
  for (let i = 0; i < 6; i += 1) sys.step(0.1);
  const rec2 = sys.evaluateAt(blade);
  for (let i = 0; i < 25; i += 1) sys.step(0.1);
  const rec3 = sys.evaluateAt(blade);
  assert.ok(rec1[0] > 0.2 && rec1[0] < bent[0], `离去初期应保留回弹位移而非瞬归 0: rec1=${rec1[0]}, bent=${bent[0]}`);
  assert.ok(rec2[0] > 0.01 && rec2[0] < rec1[0], `中期应平滑单调衰减: rec2=${rec2[0]}`);
  assert.ok(Math.abs(rec3[0]) < 1e-3, `3s 后应完全弹性复原归零: rec3=${rec3[0]}`);
  sys.dispose();
});

test('D180-03: WebGPU 稳态 0 BindGroup/帧、100m 原点漂移无误差与 4 轮重建/销毁 +0/+0', () => {
  let aliveGpuBufs = 0;
  const mockDevice = {
    createBuffer(desc) {
      aliveGpuBufs += 1;
      let destroyed = false;
      return { label: desc.label, size: desc.size, destroy() { if (!destroyed) { destroyed = true; aliveGpuBufs -= 1; } } };
    },
    createBindGroup(desc) { return { label: desc.label }; },
    queue: { writeBuffer() {} },
  };
  for (let round = 0; round < 4; round += 1) {
    const sys = createFtInstancedFoliageAndWindSystem({ maxInstances: 4096, maxPackedInstances: 4096 });
    sys.scatterProceduralFoliage({ count: 2048, worldSize: 64, originX: -32, originZ: -32 });
    sys.upsertInteractor(0, { x: 2, y: 0, z: 3, radius: 2.0, strength: 1.0 });
    sys.setWind({ speed: 0, gustStrength: 0, flutterFreq: 0 });
    const dispBefore = evaluateFoliageVertexDisplacement({ x: 2.6, y: 0, z: 3.0, heightT: 1, bendDamping: 1 }, sys.getWindState());
    sys.applyOriginShift(-100, 5, 100);
    const dispAfter = evaluateFoliageVertexDisplacement({ x: -97.4, y: 5, z: 103.0, heightT: 1, bendDamping: 1 }, sys.getWindState());
    assert.ok(Math.abs(dispBefore[0] - dispAfter[0]) < 1e-5, '100m 原点漂移前后交互压弯位移必须 0 误差');

    for (let f = 0; f < 30; f += 1) {
      sys.step(1 / 60);
      sys.cullAndPackVisibleInstances({ x: -100, y: 5, z: 100 });
      const sync = sys.syncWebGpuBuffers(mockDevice, { id: 'layout' });
      assert.equal(sync.bindGroupCreates, 1, '稳态 30 帧期间 BindGroup 仅允许首次创建 1 次');
      assert.equal(sync.storageBufferCount, 1);
    }
    sys.dispose();
    assert.equal(sys.getDiagnostics().cpuBytes, 0);
    assert.equal(aliveGpuBufs, 0, 'dispose 后所有 GPU Buffer 必须 100% 释放 (+0/+0)');
  }
});

test('D180-04: WGSL StorageBuffer <=8、GLSL 同源与 L0 零 DOM/Three 纪律红线审计', () => {
  const storageMatches = WGSL_FT_FOLIAGE_WIND_VERTEX.match(/var<\s*storage\b/g) || [];
  assert.equal(storageMatches.length, 1, '植被风场 WGSL 仅允许占用 1 个 StorageBuffer');
  assert.ok(GLSL300_FT_FOLIAGE_WIND_VERTEX.includes('ftEvalFoliageWindAndBendGlsl'));

  const files = [
    ['foundation/foliage/FtFoliageWindShaders.js', 190],
    ['foundation/foliage/FtInstancedFoliageAndWindSystem.js', 320],
    ['tests/Decision180InstancedFoliageAndWind.test.mjs', 240],
  ];
  for (const [rel, maxLines] of files) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${rel} 行数超预算: ${lines} > ${maxLines}`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 含空 catch`);
    assert.equal(/\b[A-Za-z]:\\/.test(src), false, `${rel} 含硬编码盘符`);
    assert.equal(/\.innerHTML\s*=/.test(src), false, `${rel} 含动态 .innerHTML`);
    if (!rel.startsWith('tests/')) {
      assert.equal(/\b(?:window|document)\b/.test(src), false, `${rel} 严禁引用 DOM`);
      assert.equal(/\bTHREE\./.test(src), false, `${rel} 严禁引用 THREE.*`);
    }
  }
});
