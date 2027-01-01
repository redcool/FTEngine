// Decision188BatchCGfxMonolithSlim.test.mjs — 决策 #188 Batch C 四份图形与底层历史胖文件收官瘦身专项验证（<=200L）。
// 覆盖：主文件<=340L/子模块<=320L/L0零跨目录/0裸THREE/0空catch/0商标词/骨骼挂点/地形生成/SSPR/VFX零回归与4轮+0/+0。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { FLOATS_PER_BONE, createBoneTextureAtlas, writeColumnMajorMatrixToAtlas } from '../foundation/anim-texture/BoneTextureCodec.js';
import { createMultiClipBlendState } from '../foundation/anim-texture/MultiClipBlendTree.js';
import {
  STANDARD_SOCKET_SPECS, buildGpuSocketComputeWgslSnippet, buildGpuSocketVertexGlslSnippet,
  composeSocketLocalMatrixColumnMajor, createIdentityColumnMajorMatrix4, createSocketMatrixBuffer,
  createSocketRegistry, multiplyColumnMajorMatrix4, normalizeSocketTransform, patchMaterialWithGpuSocketAttachment,
} from '../foundation/anim-texture/SocketRegistry.js';
import {
  generateSemanticTerrain, normalizeSplat4ToUint8, sampleCatmullRomSpline, validateTerrainRecipe,
} from '../rendering/terrain/SemanticTerrainGenerator.js';
import {
  SSPR_MODES, createSsprPlanarReflectionPass, evaluateSsprArbitraryPlaneCpu, normalizeReflectionPlane,
  packSsprAtomicHashKey, projectWorldPointAcrossPlane, unpackSsprAtomicHashKey,
} from '../rendering/reflections/SsprPlanarReflectionPass.js';
import { buildVfxComputeWgslContract, createDeclarativeGpuVfxSystem } from '../rendering/vfx/DeclarativeGpuVfxSystem.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAIN_FILES = [
  'foundation/anim-texture/SocketRegistry.js',
  'rendering/terrain/SemanticTerrainGenerator.js',
  'rendering/reflections/SsprPlanarReflectionPass.js',
  'rendering/vfx/DeclarativeGpuVfxSystem.js',
];
const SUB_FILES = [
  'foundation/anim-texture/SocketRegistryMathAndBuffer.js',
  'foundation/anim-texture/SocketRegistryGpuShaders.js',
  'rendering/terrain/SemanticTerrainGeneratorMathAndSplines.js',
  'rendering/terrain/SemanticTerrainGeneratorSplinesAndDeltas.js',
  'rendering/reflections/SsprPlanarReflectionPassMathAndCpu.js',
  'rendering/reflections/SsprPlanarReflectionPassWgsl.js',
  'rendering/vfx/DeclarativeGpuVfxSystemWgslAndCurves.js',
  'rendering/vfx/DeclarativeGpuVfxSystemSimKernels.js',
];

test('D188-01: Batch C 四份主文件<=340L、子模块<=320L、L0纯净且0裸THREE/0空catch/0外部商标词', () => {
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const bareThreeRe = /\bTHREE\.[A-Za-z0-9_]+/;
  const drivePathRe = /\b[A-Za-z]:\\/;
  const legacyVfxTrademarkRe = new RegExp(`\\b${['nia', 'gara'].join('')}\\b`, 'i');

  const selfLines = readFileSync(fileURLToPath(import.meta.url), 'utf8').trimEnd().split(/\r?\n/).length;
  assert.ok(selfLines <= 200, `专项单测行数超限: ${selfLines}L`);

  for (const [list, limit] of [[MAIN_FILES, 340], [SUB_FILES, 320]]) {
    for (const rel of list) {
      const src = readFileSync(path.join(ROOT, rel), 'utf8');
      const lines = src.trimEnd().split(/\r?\n/).length;
      assert.ok(lines <= limit, `${rel} 超 ${limit}L 预算: ${lines}L`);
      assert.ok(!emptyCatchRe.test(src), `${rel} 含空 catch`);
      assert.ok(!bareThreeRe.test(src), `${rel} 含裸 THREE.*`);
      assert.ok(!drivePathRe.test(src), `${rel} 含本地盘符路径`);
      assert.ok(!legacyVfxTrademarkRe.test(src), `${rel} 含禁用外部粒子商标词`);
    }
  }
  for (const l0Rel of [MAIN_FILES[0], SUB_FILES[0], SUB_FILES[1]]) {
    const src = readFileSync(path.join(ROOT, l0Rel), 'utf8');
    assert.ok(!/from\s+['"]\.\.\//.test(src), `L0 ${l0Rel} 禁止跨上级目录导入`);
    assert.ok(!/\b(?:document|window)\./.test(src), `L0 ${l0Rel} 禁止触碰 DOM`);
  }
});

test('D188-02: SocketRegistry 挂点矩阵别名相乘、16B 对齐缓冲、注册求值与双轨着色器零回归', () => {
  assert.ok(STANDARD_SOCKET_SPECS.Socket_Hand_R && STANDARD_SOCKET_SPECS.Socket_Back);
  const norm = normalizeSocketTransform({ offset: [1, 2, 3], rotationDegrees: [0, 90, 0], scale: [1, 1, 1] });
  const m = composeSocketLocalMatrixColumnMajor(norm);
  const alias = new Float32Array(m);
  multiplyColumnMajorMatrix4(alias, alias, alias);
  assert.ok(Math.abs(alias[12] - 4) < 1e-4 && Math.abs(alias[14] - 2) < 1e-4);

  const buf = createSocketMatrixBuffer(4);
  assert.equal(buf.verifyAlignment().valid, true);

  const floatData = new Float32Array(2 * 2 * FLOATS_PER_BONE);
  const id = createIdentityColumnMajorMatrix4();
  for (let f = 0; f < 2; f += 1) {
    for (let b = 0; b < 2; b += 1) writeColumnMajorMatrixToAtlas(floatData, 2, f, b, id);
  }
  const atlas = createBoneTextureAtlas({
    boneCount: 2, totalFrames: 2, sampleFrameRate: 30, precision: 'float32',
    boneNames: ['Root', 'RightHand'],
    clips: [{ name: 'idle', startFrame: 0, endFrame: 1, durationSeconds: 0.1, sampleFrameRate: 30, isLooping: true }],
    floatData,
  });
  const registry = createSocketRegistry(atlas);
  registry.registerSocket({ socketId: 'wing_L', boneIndex: 0, offset: [-0.4, 1.2, -0.2] });
  registry.updateSocketTransform('wing_L', { offset: [-0.5, 1.3, -0.1] });
  const blend = createMultiClipBlendState({ layers: [{ clipName: 'idle', timeSeconds: 0, weight: 1 }] });
  const upload = registry.evaluateSocketsToBuffer(blend);
  assert.ok(upload.activeSocketCount >= 5 && upload.worldMatrixByteLength === upload.activeSocketCount * 64);
  assert.match(buildGpuSocketVertexGlslSnippet(), /evaluateGpuSocketTransform/);
  assert.match(buildGpuSocketComputeWgslSnippet(), /fn computeCharacterSockets/);
  const mat = { userData: {} };
  patchMaterialWithGpuSocketAttachment(null, mat, {}, {});
  assert.equal(typeof mat.onBeforeCompile, 'function');
});

test('D188-03: SemanticTerrainGenerator 四层堆栈、道路河道联动、洞穴与 ±100m 漂移零回归', () => {
  const recipe = {
    gridWidth: 33, gridHeight: 33, cellSizeMeters: 2, seed: 42,
    basePrimitives: [{ type: 'ridge', ax: 16, az: 16, bx: 48, bz: 48, width: 14, height: 10 }],
    stamps: [{ shape: 'plateau', centerX: 16, centerZ: 16, radius: 8, height: 5 }],
    roadSplines: [{ widthMeters: 4, points: [{ x: 4, z: 16 }, { x: 32, z: 16 }, { x: 60, z: 24 }] }],
    riverSplines: [{ widthMeters: 5, waterLevelOffsetMeters: -0.4, points: [{ x: 8, z: 44 }, { x: 32, z: 44 }, { x: 56, z: 48 }] }],
    initialDeltas: [{ type: 'raise', centerX: 48, centerZ: 12, radius: 6, strength: 3 }],
    holeRects: [{ minX: 10, maxX: 14, minZ: 10, maxZ: 14 }],
  };
  assert.equal(validateTerrainRecipe(recipe).valid, true);
  assert.ok(sampleCatmullRomSpline(recipe.roadSplines[0].points, 8).length >= 9);
  const splat = normalizeSplat4ToUint8(0.3, 0.4, 0.2, 0.1);
  assert.equal(splat[0] + splat[1] + splat[2] + splat[3], 255);

  const terrain = generateSemanticTerrain(recipe);
  assert.equal(terrain.baseHeight16.length, 33 * 33);
  assert.ok(terrain.riverRibbonMeshes.length === 1 && terrain.riverRibbonMeshes[0].vertexCount > 0);
  assert.equal(terrain.isHoleCell(6, 6), true);
  const isExcluded = terrain.createFoliageExclusionSampler();
  assert.equal(isExcluded(12, 12), true);
  const y0 = terrain.getMinHeight();
  terrain.applyOriginShift(-100, 2, -100);
  assert.equal(terrain.getOrigin().x, -100);
  assert.equal(terrain.getMinHeight(), y0 + 2);
});

test('D188-04: SsprPlanarReflectionPass 与 DeclarativeGpuVfxSystem 行为零回归及 4 轮 +0/+0', () => {
  const plane = normalizeReflectionPlane([0, 2, 0, -4]);
  assert.deepEqual(plane, [0, 1, 0, -2]);
  const mirrored = projectWorldPointAcrossPlane([1, 5, 3], plane);
  assert.equal(mirrored.abovePlane, true);
  assert.ok(Math.abs(mirrored.reflectedWorldPos[1] - (-1)) < 1e-5);
  const key = packSsprAtomicHashKey(12, 34, 0.5);
  assert.deepEqual(unpackSsprAtomicHashKey(key), { srcX: 12, srcY: 34, distQuantized: 2048 });
  const cpuSspr = evaluateSsprArbitraryPlaneCpu({
    width: 16, height: 16, plane: [0, 1, 0, 0],
    samples: [{ worldPos: [0, 4, 0], screenUv: [0.5, 0.5], reflectedScreenUv: [0.5, 0.5] }],
  });
  assert.ok(cpuSspr.projectedHits === 1 && cpuSspr.holeFilledCount > 0);

  let liveRts = 0;
  for (let round = 0; round < 4; round += 1) {
    const pass = createSsprPlanarReflectionPass({
      backend: 'webgpu', maxWidth: 640, maxHeight: 360,
      renderTargetFactory: (w, h, label) => {
        liveRts += 1;
        return { width: w, height: h, label, byteLength: w * h * 8, dispose() { liveRts -= 1; } };
      },
    });
    const r = pass.execute({ cameraPosition: [0, 3, 6] });
    assert.equal(r.ssprMode, SSPR_MODES.WEBGPU_ARBITRARY_PLANE);
    assert.equal(r.computeDispatches, 3);
    pass.applyOriginShift(-100, 0, 100);
    pass.setBackend('webgl2');
    assert.equal(pass.execute().ssprMode, SSPR_MODES.WEBGL2_IBL_FALLBACK);
    pass.dispose();
  }
  assert.equal(liveRts, 0, 'SSPR 4 轮创建/释放后活跃 RT 必须严格归零');

  const contract = buildVfxComputeWgslContract();
  assert.match(contract.wgsl, /@compute @workgroup_size\(64\)/);
  for (let round = 0; round < 4; round += 1) {
    const vfx = createDeclarativeGpuVfxSystem({ maxParticles: 64, seed: 100 + round });
    vfx.setGlobalWind({ dirX: 1, dirY: 0, dirZ: 0, strength: 3 });
    assert.equal(vfx.burst(16), 16);
    const diag = vfx.update(0.016);
    assert.equal(diag.runtimeAllocations, 0);
    assert.ok(diag.activeParticles > 0);
    vfx.applyOriginShift(-100, 0, 100);
    assert.equal(vfx.getDiagnostics().lastOriginShift.x, -100);
    vfx.reset();
    assert.equal(vfx.getDiagnostics().activeParticles, 0);
  }
});
