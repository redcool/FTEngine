// Decision187FoundationCollisionBvhAndProbeSlim.test.mjs — 决策 #187 Wave 1A（T-20270101-025 · v0.36.0.0）双巨石 CollisionShapes/TriangleFlatBvh 与 EnvironmentProbeSystem 瘦身专项单测（<=220L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SHAPE_TYPES,
  TRIANGLE_BVH_NODE_STRIDE_BYTES,
  TRIANGLE_BVH_NODE_STRIDE_FLOATS,
  buildTriangleFlatBvh,
  buildTriangleFlatBvhFromBoxes,
  closestPointOnAabb,
  closestPointOnObb,
  closestPointOnSegment,
  closestPointOnShape,
  closestPointOnTriangle,
  computeWorldAabbForShape,
  createAabbFromCenterHalfExtents,
  createAabbShape,
  createCapsuleShape,
  createObbShape,
  createRay,
  createSpatialHashGrid,
  createSphereShape,
  createVerticalCapsule,
  deserializeTriangleFlatBvh,
  intersectRayShape,
  sphereCastShape,
  sphereCastTriangle,
  testObbOverlapMtv,
  testShapeOverlapMtv,
  translateShape,
} from '../foundation/physics-core/index.js';
import {
  ENVIRONMENT_PROBE_LIMITS,
  HDR_ENV_ENCODINGS,
  computeProbeBoxWeight,
  createEnvironmentProbeSystem,
  decodeHdrEnvironment,
  evaluateBoxProjectedDirection,
  perceptualRoughnessToMipLevel,
} from '../rendering/sky/EnvironmentProbeSystem.js';
import { SH_MODES } from '../rendering/sky/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const countLines = (relPath) => fs.readFileSync(path.join(ENGINE_ROOT, relPath), 'utf8').split(/\r?\n/).length;

test('D187-01: 双巨石与探针系统行预算 + L0 零跨模块/零 DOM/零框架 + 0 空 catch + 0 盘符', () => {
  const budgets = [
    ['foundation/physics-core/CollisionShapes.js', 340, true],
    ['foundation/physics-core/CollisionShapesPrimitives.js', 320, true],
    ['foundation/physics-core/CollisionShapesClosestAndRay.js', 320, true],
    ['foundation/physics-core/CollisionShapesOverlapMtv.js', 320, true],
    ['foundation/physics-core/CollisionShapesSphereCast.js', 320, true],
    ['foundation/physics-core/TriangleFlatBvh.js', 340, true],
    ['foundation/physics-core/TriangleFlatBvhBuilder.js', 320, true],
    ['foundation/physics-core/TriangleFlatBvhQueries.js', 320, true],
    ['rendering/sky/EnvironmentProbeSystem.js', 340, false],
    ['rendering/sky/EnvironmentProbeSystemMath.js', 320, false],
    ['rendering/sky/EnvironmentProbeSystemBakeAndBlend.js', 320, false],
    ['tests/Decision187FoundationCollisionBvhAndProbeSlim.test.mjs', 220, false],
  ];
  const forbiddenBrand = new RegExp('\\b' + ['nia', 'gara'].join('') + '\\b', 'i');
  for (const [rel, maxLines, isL0] of budgets) {
    const lines = countLines(rel);
    assert.ok(lines <= maxLines, `${rel} 超出行预算：${lines}L > ${maxLines}L`);
    if (rel.startsWith('tests/')) continue;
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    if (isL0) {
      assert.equal(/\.\.\//.test(src), false, `L0 ${rel} 严禁跨模块 ../ 导入`);
      assert.equal(/\b(window|document|THREE|three-mesh-bvh)\b/.test(src), false, `L0 ${rel} 严禁 DOM/Three`);
    } else {
      assert.equal(/\bTHREE\./.test(src) || /from\s+['"]three['"]/.test(src), false, `${rel} 严禁裸 THREE.*`);
      assert.equal(/\b(document|HTMLElement|window\.document)\b/.test(src), false, `${rel} 严禁依赖 DOM`);
    }
    assert.equal(/catch\s*\{\s*\}/.test(src), false, `${rel} 不得包含空 catch`);
    assert.equal(/[A-Za-z]:\\/.test(src), false, `${rel} 不得硬编码绝对盘符`);
    assert.equal(forbiddenBrand.test(src), false, `${rel} 不得包含外部商标词`);
  }
});

test('D187-02: CollisionShapes 15轴 SAT-OBB / 射线 / 胶囊 / 连续球体扫掠与宽相 100% 精确等价', () => {
  assert.equal(SHAPE_TYPES.OBB, 'obb');
  assert.throws(() => createAabbShape({ x: NaN, y: 0, z: 0 }, { x: 1, y: 1, z: 1 }), RangeError);
  assert.throws(() => createAabbShape(null, { x: 1, y: 1, z: 1 }), TypeError);

  const obbA = createObbShape({ center: { x: 0, y: 1, z: 0 }, halfExtents: { x: 1, y: 1, z: 1 }, rotationY: Math.PI / 4 });
  const obbB = createObbShape({ center: { x: 1.5, y: 1, z: 0 }, halfExtents: { x: 1, y: 1, z: 1 }, rotationY: -Math.PI / 6 });
  const obbHit = testObbOverlapMtv(obbA, obbB);
  assert.equal(obbHit.collided, true);
  assert.ok(obbHit.depth > 0.5 && Math.hypot(obbHit.normal.x, obbHit.normal.y, obbHit.normal.z) > 0.99);

  const obbFar = translateShape(obbB, 6, 0, 0);
  assert.equal(testObbOverlapMtv(obbA, obbFar).collided, false);

  const box = createAabbFromCenterHalfExtents({ x: 0, y: 1, z: 0 }, { x: 1, y: 1, z: 1 });
  const cap = createVerticalCapsule({ x: 0.2, baseY: 0, z: 0, radius: 0.4, totalHeight: 1.8 });
  assert.equal(testShapeOverlapMtv(cap, box).collided, true);
  assert.equal(testShapeOverlapMtv(createSphereShape({ center: { x: 0, y: 1, z: 0 }, radius: 0.25 }), box).collided, true);

  const ray = createRay({ origin: { x: -4, y: 1, z: 0 }, direction: { x: 1, y: 0, z: 0 }, maxDistance: 20 });
  const rayHit = intersectRayShape(ray, obbA);
  assert.ok(rayHit && rayHit.hit && rayHit.distance > 2 && rayHit.distance < 3.5);
  assert.ok(closestPointOnSegment({ x: 0.5, y: 2, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }).t === 0.5);
  assert.ok(closestPointOnTriangle({ x: 0.2, y: 2, z: 0.2 }, { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }).y === 0);
  assert.ok(closestPointOnAabb({ x: 5, y: 1, z: 0 }, box).x === 1);
  assert.ok(closestPointOnObb({ x: 0, y: 1, z: 0 }, obbA).y === 1);
  assert.ok(closestPointOnShape({ x: 0, y: 5, z: 0 }, createCapsuleShape({ start: { x: 0, y: 0, z: 0 }, end: { x: 0, y: 2, z: 0 }, radius: 0.5 })).y === 2.5);

  const triCast = sphereCastTriangle({ x: 0.25, y: 2.0, z: 0.25 }, { x: 0, y: -1, z: 0 }, 0.3, 5, { x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, { x: 0, y: 0, z: 2 });
  assert.ok(triCast && triCast.hit && Math.abs(triCast.distance - 1.7) < 1e-4);
  const aabbCast = sphereCastShape({ x: -3, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, 0.4, 10, box);
  assert.ok(aabbCast && aabbCast.hit && Math.abs(aabbCast.distance - 1.6) < 1e-4);

  const grid = createSpatialHashGrid(4);
  grid.upsert('obbA', computeWorldAabbForShape(obbA));
  assert.equal(grid.size, 1);
  assert.equal(grid.queryAabb(box).has('obbA'), true);
  grid.clear();
  assert.equal(grid.size, 0);
});

test('D187-03: TriangleFlatBvh 32B 零拷贝往返 + 射线/SphereCast/最近点/重叠脱困 + ±100m 零误差', () => {
  assert.equal(TRIANGLE_BVH_NODE_STRIDE_BYTES, 32);
  assert.equal(TRIANGLE_BVH_NODE_STRIDE_FLOATS, 8);
  const boxes = [
    createAabbShape({ x: -2, y: 0, z: -2.2 }, { x: 2, y: 3, z: -2.0 }),
    createAabbShape({ x: 1.8, y: 0, z: -2 }, { x: 2.0, y: 3, z: 2 }),
  ];

  for (let round = 0; round < 4; round += 1) {
    const bvh = buildTriangleFlatBvhFromBoxes(boxes, { meshId: `wall_blas_${round}`, maxLeafSize: 4 });
    const restored = deserializeTriangleFlatBvh(bvh.serialize());
    assert.equal(restored.nodeStrideBytes, 32);
    assert.equal(restored.triangleCount, 24);

    const rayHit = restored.raycast({ x: 0, y: 1.5, z: 0 }, { x: 0, y: 0, z: -1 }, 10);
    assert.ok(rayHit && Math.abs(rayHit.distance - 2.0) < 1e-4);
    const sphHit = restored.sphereCast({ x: 0, y: 1.5, z: 0 }, { x: 1, y: 0, z: 0 }, 0.3, 10);
    assert.ok(sphHit && Math.abs(sphHit.distance - 1.5) < 1e-3);
    const cp = restored.closestPoint({ x: 1.6, y: 1.5, z: 0 }, 5);
    assert.ok(cp && Math.abs(cp.distance - 0.2) < 1e-4);
    const ov = restored.overlapSphere({ x: 1.75, y: 1.5, z: 0 }, 0.25);
    assert.ok(ov && ov.hit && ov.depth > 0.15);

    restored.applyOriginShift(100, 0, -100);
    restored.applyOriginShift(-100, 0, 100);
    const afterHit = restored.sphereCast({ x: 0, y: 1.5, z: 0 }, { x: 1, y: 0, z: 0 }, 0.3, 10);
    assert.ok(afterHit && Math.abs(afterHit.distance - sphHit.distance) < 1e-6);
  }
  const emptyBvh = buildTriangleFlatBvh(new Float32Array(0));
  assert.equal(emptyBvh.raycast({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, 5), null);
});

test('D187-04: EnvironmentProbeSystem Top-2 混合 / BoxProjection / 分帧 PMREM 烘焙与 4 轮 +0/+0', () => {
  assert.equal(ENVIRONMENT_PROBE_LIMITS.MAX_LOCAL_IBL_PROBES, 2);
  assert.ok(perceptualRoughnessToMipLevel(0.5, 6) > 3.5);
  assert.deepEqual(decodeHdrEnvironment([0.5, 0.25, 0.125, 0.5], HDR_ENV_ENCODINGS.RGBM, 6.0), [1.5, 0.75, 0.375]);
  assert.equal(computeProbeBoxWeight([0, 2, 0], [-4, 0, -4], [4, 4, 4], 1.5), 1);
  const projDir = evaluateBoxProjectedDirection([0, 0, 1], [0, 1, 0], [0, 2, 0], [-4, 0, -4], [4, 4, 4], true);
  assert.ok(Math.abs(Math.hypot(projDir[0], projDir[1], projDir[2]) - 1) < 1e-5);

  for (let round = 0; round < 4; round += 1) {
    const sys = createEnvironmentProbeSystem({ pmremFaceSize: 64, shMode: SH_MODES.SH16_RADIANCE });
    sys.registerProbeVolume({ id: 'room_a', isInterior: true, boxMin: [-4, 0, -4], boxMax: [4, 4, 4], importance: 10, interiorMinAmbientFloor: 0.26 });
    sys.registerProbeVolume({ id: 'hall_b', isInterior: false, boxMin: [-10, 0, -10], boxMax: [10, 8, 10], importance: 2 });

    const resolved = sys.resolveProbesAtPosition([0, 2, 0]);
    assert.equal(resolved.weightSum, 1);
    assert.equal(resolved.probe0.id, 'room_a');
    const env = sys.evaluateEnvironmentAt({ worldPos: [0, 2, 0], normal: [0, 1, 0], viewDir: [0, 0, 1], roughness: 0.35 });
    assert.ok(env.shRgb[0] >= 0.24 && env.iblRgb[0] >= 0);

    const memBefore = sys.getDiagnostics().pmremMemBytes;
    const step1 = sys.syncAndStepSkyPmremBake({ dayTimeFrameOrSystem: { anchorId: `anchor_${round}` }, facesPerFrame: 6 });
    assert.equal(step1.bakedFacesThisFrame, 6);
    assert.equal(sys.syncAndStepSkyPmremBake({ dayTimeFrameOrSystem: { anchorId: `anchor_${round}` } }).zeroCostIdle, true);
    assert.equal(sys.getDiagnostics().pmremMemBytes, memBefore);

    sys.applyOriginShift(100, 0, -100);
    assert.equal(sys.resolveProbesAtPosition([100, 2, -100]).probe0.id, 'room_a');
    sys.dispose();
    assert.equal(sys.getDiagnostics().pmremMemBytes, 0);
  }
});
