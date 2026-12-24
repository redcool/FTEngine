// PhysicsPhaseH1SpringArmDitherGizmo.test.mjs — Phase H1 全量自动化单测（FTEngine v0.0.1.29 + 跨仓 0 KB 剥离复核）。

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import {
  COLLISION_LAYERS,
  TRIANGLE_BVH_NODE_STRIDE_BYTES,
  buildTriangleFlatBvh,
  createAabbShape,
  createCameraOcclusionDitherController,
  createCameraSpringArm,
  createObbShape,
  createPhysicsWorld,
  computeCameraNearPlaneSphereRadius,
} from '../physics/index.js';
import { createThirdPersonFollowCamera } from '../animation/character-camera-rig/ThirdPersonFollowCamera.js';
import {
  FT_PBR_ENVIRONMENT_TEXTURE_BUDGET,
  GLSL300_SCREEN_DOOR_DITHER_SNIPPET,
  SCREEN_DOOR_DITHER_CONTRACT,
  SCREEN_DOOR_DITHER_MODES,
  WGSL_SCREEN_DOOR_DITHER_SNIPPET,
  evaluateScreenDoorDitherCpu,
  getSharedScreenDoorBlueNoise64,
} from '../rendering/pbr/FtPbrShaderCore.js';
import {
  GIZMO_HANDLES,
  GIZMO_MODES,
  GIZMO_SPACES,
  applyGizmoAxisDragDelta,
  computeGizmoScreenScale,
  computePickRayFromPointerPx,
  createEditorCameraController,
  createEditorCommandStack,
  createFtEditorCommandBridge,
  createMultiSceneWorldManager,
  pickGizmoHandle,
  projectRayOntoGizmoAxis,
  projectWorldToScreenPx,
} from '../editor/index.js';
import { packageReleaseWebBundle } from '../../FTCommonTools/cross-platform-shell/WebBundlePackager.js';
import { auditReleaseBundle } from '../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(TEST_DIR, '..');

test('PhaseH1-1: 独立运行期 FTEngine/physics/ 物理隔离、版本 0.0.1.29 与 physics-kit 薄兼容层校验', () => {
  const pkg = JSON.parse(readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  const vp = String(pkg.version || '').split('.').map(Number);
  const isAtLeast = vp.length === 4 && (vp[0] > 0 || vp[1] > 0 || vp[2] > 1 || (vp[2] === 1 && vp[3] >= 29));
  assert.ok(isAtLeast, `FTEngine 版本应 >= 0.0.1.29，实际 ${pkg.version}`);

  const rootIndexSrc = readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  assert.equal(/^\s*(import|export)\b.*ft-editor/m.test(rootIndexSrc), false, 'FTEngine/index.js 严禁静态引入 ft-editor/');
  assert.equal(/export \* as physics from '\.\/physics\/index\.js'/.test(rootIndexSrc), true);

  const physicsFiles = [
    'physics/index.js',
    'physics/PhysicsWorld.js',
    'physics/CameraSpringArm.js',
    'physics/CameraOcclusionDitherController.js',
  ];
  for (const rel of physicsFiles) {
    const src = readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.equal(/^\s*(import|export)\b.*ft-editor/m.test(src), false, `${rel} 严禁反向引用 ft-editor/`);
    assert.equal(/\b(window|document)\b/.test(src), false, `${rel} 严禁依赖 DOM`);
    assert.equal(/PowerXXX/.test(src), false, `${rel} 严禁运行期引用 PowerXXX`);
    assert.equal(/\.(readPixels|mapAsync)\s*\(/.test(src), false, `${rel} 严禁 GPU 回读`);
  }

  const world = createPhysicsWorld();
  const stats = world.getStats();
  assert.equal(stats.legacyDuplicateGridRetired, true);
  assert.ok(stats.broadphaseMode.includes('UnifiedSceneSpatialIndex'));
  world.dispose();
});

test('PhaseH1-2: PhysicsWorld 合流 TLAS+BLAS 32B Flat BVH 与 CameraSpringArm 360° 严格 0 穿面 (<0.15ms) + ±100m 0 误差', () => {
  const world = createPhysicsWorld();

  // 搭建带墙角、门框、45° 斜屋顶与 0.2m 薄隔板的室内废楼 BLAS 三角网格
  const positions = [];
  const pushQuad = (a, b, c, d) => {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    positions.push(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2]);
  };
  // 45° 斜屋顶
  pushQuad([-4, 2.2, 1.4], [4, 2.2, 1.4], [4, 4.2, 3.4], [-4, 4.2, 3.4]);
  // 0.2m 薄隔板
  pushQuad([1.85, 0, -3.5], [1.85, 0, 3.5], [1.85, 3.8, 3.5], [1.85, 3.8, -3.5]);
  pushQuad([2.05, 0, -3.5], [2.05, 3.8, -3.5], [2.05, 3.8, 3.5], [2.05, 0, 3.5]);
  // L 墙角与门框立柱
  pushQuad([-2.4, 0, -2.4], [2.4, 0, -2.4], [2.4, 3.8, -2.4], [-2.4, 3.8, -2.4]);
  pushQuad([-2.4, 0, -2.4], [-2.4, 3.8, -2.4], [-2.4, 3.8, 3.6], [-2.4, 0, 3.6]);
  pushQuad([-0.9, 0, 2.4], [-0.5, 0, 2.4], [-0.5, 2.8, 2.4], [-0.9, 2.8, 2.4]);

  const blas = buildTriangleFlatBvh(new Float32Array(positions), null, { meshId: 'ruin_room_blas' });
  assert.equal(blas.nodeStrideBytes, TRIANGLE_BVH_NODE_STRIDE_BYTES);
  world.addStaticTriangleMesh({
    id: 'ruin_room_blas',
    blas,
    layer: COLLISION_LAYERS.STATIC_WORLD | COLLISION_LAYERS.CAMERA_COLLISION,
    materialId: 'concrete',
  });

  // 在相机和角色中间放置 1 根细柱，归入 CAMERA_DITHER 层：绝不应撞停弹簧臂！
  world.addStaticCollider({
    id: 'dither_small_pillar',
    shape: createAabbShape({ x: -0.15, y: 0, z: 0.7 }, { x: 0.15, y: 2.6, z: 1.0 }),
    layer: COLLISION_LAYERS.CAMERA_DITHER,
    materialId: 'metal',
  });

  const probeR = computeCameraNearPlaneSphereRadius({ nearMeters: 0.08, fovDegrees: 55, aspect: 16 / 10 });
  assert.ok(probeR >= 0.24 && probeR <= 0.45);

  const springArm = createCameraSpringArm({
    physicsWorld: world,
    probeRadiusMeters: probeR,
    wallMarginMeters: 0.02,
    recoveryHysteresisSeconds: 0.12,
  });

  // 360° 全方向扫描（先做 18 帧 V8 JIT 预热，避免 30 并发单测进程下的冷编译毛刺）
  const pivot = { x: 0, y: 1.6, z: 0 };
  for (let w = 0; w < 18; w += 1) {
    const wy = (w / 18) * Math.PI * 2;
    springArm.solve({ pivotPosition: pivot, armDirection: { x: Math.cos(wy), y: 0, z: Math.sin(wy) }, desiredDistance: 5.2, deltaSeconds: 1 / 60, instant: true });
  }
  let penetrations = 0;
  let blockedFrames = 0;
  const samples = 72;
  const t0 = performance.now();
  for (let i = 0; i < samples; i += 1) {
    const yaw = (i / samples) * Math.PI * 2;
    const pitch = (i % 3 === 0) ? 0.38 : (i % 3 === 1 ? 0.0 : -0.12);
    const armDir = {
      x: Math.cos(yaw) * Math.cos(pitch),
      y: Math.sin(pitch),
      z: Math.sin(yaw) * Math.cos(pitch),
    };
    const res = springArm.solve({
      pivotPosition: pivot,
      armDirection: armDir,
      desiredDistance: 5.2,
      deltaSeconds: 1 / 60,
      instant: true,
    });
    if (res.blocked) blockedFrames += 1;
    // 严禁撞到 CAMERA_DITHER 层细柱
    assert.notEqual(res.hitColliderId, 'dither_small_pillar');
    // 严格 0 穿面检查：最终球心距任何 CAMERA_COLLISION 三角面 >= probeR - 0.002
    const cp = world.closestPoint(res.cameraPosition, probeR + 0.5, {
      layerMask: COLLISION_LAYERS.CAMERA_COLLISION,
      includeDynamic: false,
    });
    if (cp && cp.distance < probeR - 0.002) {
      penetrations += 1;
    }
  }
  const avgMs = (performance.now() - t0) / samples;
  assert.ok(blockedFrames >= 30, `360° 扫描应有效触发遇阻缩臂，实际 blockedFrames=${blockedFrames}`);
  assert.equal(penetrations, 0, 'CameraSpringArm 360° 扫描穿透次数必须严格 === 0');
  assert.ok(avgMs < 0.15, `TLAS→BLAS CameraSpringArm 单次耗时应 < 0.15ms，实际 ${avgMs.toFixed(4)}ms`);

  // 验证遇阻 0 帧瞬切缩臂 + 离阻 0.12s 滞回防抽搐 + 平滑伸出
  const blockedNow = springArm.solve({
    pivotPosition: pivot,
    armDirection: { x: 1, y: 0, z: 0 },
    desiredDistance: 5.2,
    deltaSeconds: 1 / 60,
  });
  assert.equal(blockedNow.blocked, true);
  assert.ok(blockedNow.currentDistance < 1.65);

  // 转向开阔方向（+Z 出口方向，仅有 CAMERA_DITHER 细柱无 CAMERA_COLLISION 墙）
  const hold1 = springArm.solve({
    pivotPosition: pivot,
    armDirection: { x: 0.4, y: 0, z: 0.9165 },
    desiredDistance: 5.2,
    deltaSeconds: 0.05,
  });
  assert.equal(hold1.blocked, false);
  // 滞回期内保持不瞬间弹回
  assert.ok(Math.abs(hold1.currentDistance - blockedNow.currentDistance) < 1e-4);

  const recovered = springArm.solve({
    pivotPosition: pivot,
    armDirection: { x: 0.4, y: 0, z: 0.9165 },
    desiredDistance: 5.2,
    deltaSeconds: 0.1,
  });
  assert.ok(recovered.currentDistance > blockedNow.currentDistance, '超过滞回期应平滑伸出');

  // 兼容 ThirdPersonFollowCamera 桥接验证
  const followCam = createThirdPersonFollowCamera({
    wallCollisionResolver: springArm.createThirdPersonWallCollisionResolver(),
  });
  const camOut = followCam.update({
    targetPosition: { x: 0, y: 0, z: 0 },
    deltaSeconds: 1 / 60,
  });
  const camPosOut = camOut.cameraPosition || camOut.position;
  assert.ok(camPosOut && Number.isFinite(camPosOut.x));

  // ±100m 三连原点漂移 0.000000m 误差验证
  const beforeHit = world.sphereCast(pivot, { x: 1, y: 0, z: 0 }, probeR, 5.2, {
    layerMask: COLLISION_LAYERS.CAMERA_COLLISION,
  });
  world.applyOriginShift(-100, 0, 100);
  springArm.applyOriginShift(-100, 0, 100);
  world.applyOriginShift(100, 0, -100);
  springArm.applyOriginShift(100, 0, -100);
  world.applyOriginShift(-100, 0, 0);
  springArm.applyOriginShift(-100, 0, 0);
  const afterHit = world.sphereCast({ x: -100, y: 1.6, z: 0 }, { x: 1, y: 0, z: 0 }, probeR, 5.2, {
    layerMask: COLLISION_LAYERS.CAMERA_COLLISION,
  });
  assert.ok(beforeHit && afterHit);
  assert.ok(Math.abs(afterHit.distance - beforeHit.distance) < 1e-6);
  world.dispose();
});

test('PhaseH1-3: CameraOcclusionDitherController + FtPbrShaderCore 双档 ScreenDoorDither（IGN 0 槽 / BlueNoise64 0 额外显存 / depthWrite=true）', () => {
  assert.equal(SCREEN_DOOR_DITHER_CONTRACT.ignExtraTextureSlots, 0);
  assert.equal(SCREEN_DOOR_DITHER_CONTRACT.blueNoise64ExtraVramBytes, 0);
  assert.equal(SCREEN_DOOR_DITHER_CONTRACT.depthWriteRequired, true);
  assert.ok(FT_PBR_ENVIRONMENT_TEXTURE_BUDGET.TOTAL_TEXTURE_UNITS_USED <= 16);
  assert.ok(GLSL300_SCREEN_DOOR_DITHER_SNIPPET.includes('uDitherOpacity >= 0.999'));
  assert.ok(WGSL_SCREEN_DOOR_DITHER_SNIPPET.includes('evalInterleavedGradientNoise'));

  // 共享 64x64 BlueNoise 单例引用一致（0 额外显存）
  const bn1 = getSharedScreenDoorBlueNoise64();
  const bn2 = getSharedScreenDoorBlueNoise64();
  assert.strictEqual(bn1, bn2);
  assert.equal(bn1.byteLength, 4096);

  // Early-Z 保护验证：>= 0.999 直接跳过 discard
  const skipRes = evaluateScreenDoorDitherCpu({ fragX: 17, fragY: 23, opacity: 1.0, mode: SCREEN_DOOR_DITHER_MODES.IGN });
  assert.equal(skipRes.keep, true);
  assert.equal(skipRes.earlyZSkipped, true);

  // IGN 与 BlueNoise64 在 opacity=0.5 下的通过率均应接近 50%（±6%）
  for (const mode of [SCREEN_DOOR_DITHER_MODES.IGN, SCREEN_DOOR_DITHER_MODES.BLUE_NOISE_64]) {
    let kept = 0;
    const total = 64 * 64;
    for (let y = 0; y < 64; y += 1) {
      for (let x = 0; x < 64; x += 1) {
        if (evaluateScreenDoorDitherCpu({ fragX: x, fragY: y, opacity: 0.5, mode }).keep) kept += 1;
      }
    }
    const ratio = kept / total;
    assert.ok(ratio > 0.44 && ratio < 0.56, `${mode} 半透明覆盖率应接近 0.50，实际 ${ratio.toFixed(4)}`);
  }

  // CameraOcclusionDitherController 联动测试：小柱子 Dither 淡出 + 极近距主角淡出 + depthWrite 保持 true
  const world = createPhysicsWorld();
  world.addStaticCollider({
    id: 'small_pillar',
    shape: createObbShape({ center: { x: 0, y: 1.3, z: 1.5 }, halfExtents: { x: 0.2, y: 1.3, z: 0.2 } }),
    layer: COLLISION_LAYERS.CAMERA_DITHER,
  });
  const ditherCtrl = createCameraOcclusionDitherController({ physicsWorld: world, fadeDurationSeconds: 0.15 });

  let lastState = null;
  for (let i = 0; i < 12; i += 1) {
    lastState = ditherCtrl.update({
      cameraPosition: { x: 0, y: 1.5, z: 3.5 },
      pivotPosition: { x: 0, y: 1.5, z: 0 },
      deltaSeconds: 0.02,
    });
  }
  assert.equal(lastState.occludedCount, 1);
  assert.ok(ditherCtrl.getEntityOpacity('small_pillar') < 0.3);
  assert.equal(lastState.playerOpacity, 1.0);

  // 极近距角色淡出（相机距角色 0.5m < 1.1m）
  for (let i = 0; i < 12; i += 1) {
    lastState = ditherCtrl.update({
      cameraPosition: { x: 0, y: 1.5, z: 0.5 },
      pivotPosition: { x: 0, y: 1.5, z: 0 },
      deltaSeconds: 0.02,
    });
  }
  assert.ok(lastState.playerOpacity < 0.4 && lastState.playerOpacity >= 0.12);

  // 材质写入严格保持 depthWrite=true 且不改 transparent=true
  const fakeMat = { transparent: false, depthWrite: true, uniforms: { uDitherOpacity: { value: 1.0 } }, userData: {} };
  ditherCtrl.applyDitherOpacityToMaterial(fakeMat, lastState.playerOpacity);
  assert.equal(fakeMat.transparent, false);
  assert.equal(fakeMat.depthWrite, true);
  assert.ok(fakeMat.uniforms.uDitherOpacity.value < 0.4);
  world.dispose();
});

test('PhaseH1-4: FTEditor 3D 箭头直拖 Gizmo（10px 命中 / 1:1 3D 轴线投影 / 屏幕恒定缩放 / Undo-Redo / window.__ftEditor.dragGizmoAxis）', () => {
  const cam = createEditorCameraController({ target: { x: 0, y: 1, z: 0 }, distance: 10, yawRadians: -0.6, pitchRadians: -0.35 });
  const pose = cam.getCameraPose();
  const gizmoCenter = [0, 1, 0];

  const gScale = computeGizmoScreenScale(pose.position, gizmoCenter);
  assert.ok(Math.abs(gScale - 1.4) < 0.05);

  // 投影 +X 轴中段到屏幕像素坐标，模拟鼠标悬停/左键点击（带 4px 偏移仍在 10px 阈值内）
  const xMidWorld = [0.75 * gScale, 1, 0];
  const xMidPx = projectWorldToScreenPx(xMidWorld, pose, 1280, 800);
  assert.ok(xMidPx && xMidPx.visible);

  const pickX = pickGizmoHandle({
    pointerPx: { x: xMidPx.x + 4, y: xMidPx.y - 3 },
    viewportWidth: 1280,
    viewportHeight: 800,
    cameraPose: pose,
    gizmoCenter,
    mode: GIZMO_MODES.TRANSLATE,
    space: GIZMO_SPACES.WORLD,
    hitThresholdPx: 10,
  });
  assert.equal(pickX.hit, true);
  assert.equal(pickX.handle, GIZMO_HANDLES.X);
  assert.ok(pickX.pixelDistance <= 10);

  // 1:1 真实 3D 轴线投影精度检验：鼠标从 x=0.75*gScale 拖到 x=2.75*gScale（严格沿 +X 轴 +2.0m）
  const startRay = computePickRayFromPointerPx(xMidPx, 1280, 800, pose);
  const targetPx = projectWorldToScreenPx([0.75 * gScale + 2.0, 1, 0], pose, 1280, 800);
  const endRay = computePickRayFromPointerPx(targetPx, 1280, 800, pose);
  const p0 = projectRayOntoGizmoAxis({ ray: startRay, gizmoOrigin: gizmoCenter, axisDir: pickX.axisVec, cameraForward: pose.forward });
  const p1 = projectRayOntoGizmoAxis({ ray: endRay, gizmoOrigin: gizmoCenter, axisDir: pickX.axisVec, cameraForward: pose.forward });
  assert.ok(p0.hit && p1.hit);
  assert.ok(Math.abs((p1.scalarDistance - p0.scalarDistance) - 2.0) < 1e-3, '1:1 3D 轴线投影位移误差应 < 1mm');

  // Rotate 模式 32 段圆环拾取验证
  const ringPt = projectWorldToScreenPx([Math.cos(0.4) * 1.05 * gScale, 1, Math.sin(0.4) * 1.05 * gScale], pose, 1280, 800);
  const pickRotY = pickGizmoHandle({
    pointerPx: { x: ringPt.x, y: ringPt.y },
    viewportWidth: 1280,
    viewportHeight: 800,
    cameraPose: pose,
    gizmoCenter,
    mode: GIZMO_MODES.ROTATE,
    space: GIZMO_SPACES.WORLD,
    hitThresholdPx: 10,
  });
  assert.equal(pickRotY.hit, true);
  assert.equal(pickRotY.handle, GIZMO_HANDLES.Y);

  // Local 坐标系 + Ctrl 吸附验证
  const localMove = applyGizmoAxisDragDelta({
    startTransform: { position: [0, 0, 0], rotationDeg: [0, 90, 0], scale: [1, 1, 1] },
    mode: GIZMO_MODES.TRANSLATE,
    handle: GIZMO_HANDLES.X,
    delta: 1.33,
    space: GIZMO_SPACES.LOCAL,
    snapEnabled: true,
    gridStepMeters: 0.25,
  });
  // Y 轴旋转 90° 后本地 +X 指向世界 -Z，吸附至 -1.25m
  assert.ok(Math.abs(localMove.position[2] - (-1.25)) < 1e-3);

  // window.__ftEditor.dragGizmoAxis + 单次事务 Undo/Redo 合并验证
  const worldMgr = createMultiSceneWorldManager();
  worldMgr.loadManifest({
    worldId: 'gizmo_test',
    subScenes: [{ id: 'sc_main', name: 'Main', kind: 'base', path: 'content/data/scenes/sc_main.scene.json' }],
  });
  worldMgr.mountSubScene('sc_main', {
    sceneId: 'sc_main',
    entities: [{ id: 'crate_01', transform: { position: [1, 0, 2], rotation: [0, 0, 0], scale: [1, 1, 1] } }],
  });
  const cmdStack = createEditorCommandStack();
  const bridge = createFtEditorCommandBridge({ worldManager: worldMgr, commandStack: cmdStack });
  bridge.select('crate_01');
  const dragRes = bridge.dragGizmoAxis('x', 2.5, { mode: GIZMO_MODES.TRANSLATE, snapEnabled: true });
  assert.equal(dragRes.applied, true);
  assert.equal(dragRes.afterTransform.position[0], 3.5);

  bridge.dispatch({ type: 'undo' });
  assert.equal(worldMgr.getAllEntities()[0].transform.position[0], 1);
  bridge.dispatch({ type: 'redo' });
  assert.equal(worldMgr.getAllEntities()[0].transform.position[0], 3.5);
});

test('PhaseH1-5: 跨仓只读调用 WebBundlePackager + ReleaseBundleAuditor 实证 FTEngine/physics 保留且 ft-editor/ 严格 0 KB 剥离', async () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'ft-phase-h1-strip-'));
  try {
    const srcRoot = path.join(tmpRoot, 'game');
    const outRoot = path.join(tmpRoot, 'dist-web');
    mkdirSync(path.join(srcRoot, 'FTEngine', 'physics'), { recursive: true });
    mkdirSync(path.join(srcRoot, 'FTEngine', 'ft-editor'), { recursive: true });
    mkdirSync(path.join(srcRoot, 'content', 'data', 'scenes'), { recursive: true });
    mkdirSync(path.join(srcRoot, 'content', 'data', 'editor-layouts'), { recursive: true });

    writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><html><body><script type="module" src="./FTEngine/physics/PhysicsWorld.js"></script></body></html>');
    writeFileSync(path.join(srcRoot, 'FTEngine', 'physics', 'PhysicsWorld.js'), 'export const ok = true;\n');
    writeFileSync(path.join(srcRoot, 'FTEngine', 'ft-editor', 'GizmoAxisPicker.js'), 'export const devOnly = 1;\n');
    writeFileSync(path.join(srcRoot, 'content', 'data', 'scenes', 's1.scene.json'), '{"sceneId":"s1"}\n');
    writeFileSync(path.join(srcRoot, 'content', 'data', 'editor-layouts', 'human.layout.json'), '{"preset":"human"}\n');

    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outRoot,
      shellConfig: {
        projectId: 'phase-h1-strip-audit',
        productName: 'Phase H1 Release',
        appIdentifier: 'com.feitu.phaseh1',
        version: '0.0.1.29',
        semverVersion: '0.0.29',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'content', 'FTEngine'],
      },
    });
    const audit = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    const errCount = audit.issues.filter((i) => i.severity === 'ERROR').length;
    assert.equal(audit.passed, true, `正式包审计失败: ${JSON.stringify(audit.issues)}`);
    assert.equal(errCount, 0);
    assert.equal(readFileSync(path.join(outRoot, 'FTEngine', 'physics', 'PhysicsWorld.js'), 'utf8').includes('ok'), true);
    assert.throws(() => readFileSync(path.join(outRoot, 'FTEngine', 'ft-editor', 'GizmoAxisPicker.js')));
    assert.throws(() => readFileSync(path.join(outRoot, 'content', 'data', 'editor-layouts', 'human.layout.json')));
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});
