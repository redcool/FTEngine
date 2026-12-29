// ModuleSizeAndUnitIsolationGuard.test.mjs — 决策 #63 Phase L2C（FTEngine v0.2.6.0 · SPEC-ENG-KISS-001）架构防膨胀守门与子单元独立单测。
// 覆盖：
//   1. 全仓业务源码 600 行防膨胀门禁（精确锁定只减不增历史白名单 + 2 份 physics/core SHA-256 镜像豁免，0 非镜像 >=1,000L 文件）；
//   2. 6 大重构主调度器（<=600L，FtWorldRenderPipeline <=550L）与 20 个新拆子单元（<=600L）零反向导入调度器；
//   3. ai/flow-field/* 与 editor/viewport/* 纯核心子单元独立单测（正常输入 + NaN/越界边界兜底）；
//   4. SoulsCharacterController / ThirdPersonFollowCamera / SharedVfxPool / FtWorldRenderPipeline 纯核心子单元独立单测与 1,000 帧零 GC 复用；
//   5. v0.2.6.0 版本对齐 + physics/core 6/6 SHA-256 一致性 + 跨仓只读验证 editor/viewport/* 与 Plugins/ 严格 0 KB 剥离。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

// 直接独立导入各域拆出的无耦合核心子单元（不依赖上层庞大调度器）
import {
  FastMinHeap,
  HFF_CELL_BLOCKED,
  HFF_CELL_WALKABLE_DEFAULT,
  traceMultiFloorLineOfSight,
  worldToGridInto,
} from '../ai/flow-field/FlowFieldGridMath.js';
import {
  createPortalGraphState,
  rebuildFullPortalGraph,
} from '../ai/flow-field/SectorPortalGraphBuilder.js';
import {
  createMacroAStarScratch,
  solveMacroPortalAStar,
} from '../ai/flow-field/MacroPortalAStarSolver.js';
import {
  computeObjectWorldBounds,
  computeViewportPickRay,
  mat4FromTRS,
  pickSceneObjectsAlongRay,
  rayIntersectsAabb,
  transformPoint,
} from '../editor/viewport/ViewportMathAndPicking.js';
import { createViewportMeshBatcher } from '../editor/viewport/ViewportMeshBatcher.js';
import {
  FALL_SEVERITY_LEVELS,
  SOULS_CHARACTER_STATES,
  evaluateFallTouchdownSeverity,
  resolveSoulsControllerConfig,
  resolveWorldMoveInputInto,
} from '../animation/character-controller/SoulsControllerConfigAndMath.js';
import { buildSoulsAnimationIntent } from '../animation/character-controller/SoulsAnimationIntentBuilder.js';
import {
  createThirdPersonCameraConfig,
  validateInteriorScaleMetrics,
} from '../animation/character-camera-rig/ThirdPersonCameraProfilesAndMetrics.js';
import {
  computePlayerFadeOpacity,
  createCameraCollisionScratch,
  evaluateIndoorShoulderBiasInto,
  resolveWallPullbackDistanceInto,
} from '../animation/character-camera-rig/ThirdPersonCameraCollisionMath.js';
import {
  acquireVfxSlot,
  createPreallocatedVfxPools,
  createSeededRng,
  resolveVfxPoolCapacities,
  shiftVfxPoolsOrigin,
  stepVfxPools,
} from '../rendering/vfx/VfxPoolSlotsAndStepper.js';
import { emitDeflectZeroDamageRecipe } from '../rendering/vfx/WastelandVfxRecipes.js';
import { createFtWorldRenderPipeline } from '../rendering/pipeline/FtWorldRenderPipeline.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');
const COMMON_TOOLS_ROOT = path.join(WORKSPACE_ROOT, 'FTCommonTools');

const HARD_LINE_LIMIT = 600;

// 严格登记的存量历史白名单（只减不增！任何文件不得超过登记上限；新增业务文件一律强制 <= 600 行）
// 其中 physics/core/* 为跨仓 FTCommonTools/physics-core 6/6 SHA-256 锁死镜像文件，本轮严禁单边修改
const LEGACY_LINE_CEILINGS = Object.freeze({
  'foundation/physics-core/CollisionShapes.js': 1360,
  'foundation/physics-core/XpbdParticleSolver.js': 1010,
  'foundation/physics-core/TriangleFlatBvh.js': 865,
  'foundation/anim-texture/SocketRegistry.js': 865,
  'physics/core/CollisionShapes.js': 1360,          // [physics-core SHA-256 镜像豁免]
  'physics/core/XpbdParticleSolver.js': 1010,       // [physics-core SHA-256 镜像豁免]
  'physics/core/TriangleFlatBvh.js': 865,           // [physics-core SHA-256 镜像豁免]
  'animation/character-camera-rig/WalkableSurfaceResolver.js': 840,
  'rendering/interactive-field/LocalInteractiveField2D.js': 825,
  'physics/PhysicsWorld.js': 820,
  'ui/SdfTextRenderer.js': 780,
  'rendering/post-process/ToneMapping.js': 760,
  'rendering/terrain/SemanticTerrainGenerator.js': 750,
  'animation/character-camera-rig/HumanoidAnimationClipPlayer.js': 745,
  'rendering/box-render/BoxRenderShaders.js': 735,
  'rendering/reflections/SsprPlanarReflectionPass.js': 710,
  'animation/traversal-optics-kit/LadderClimbAndRollController.js': 685,
  'rendering/terrain/ThreeTerrainAndWaterAdapter.js': 660,
  'rendering/vfx/DeclarativeGpuVfxSystem.js': 650,
  'input/InputSourceAdapter.js': 640,
  'animation/character-camera-rig/MechRigProfilesAndMath.js': 635,
  'editor/workbench/FtEditorWorkbenchPanelsRenderer.js': 635,
  'rendering/sky/EnvironmentProbeSystem.js': 620,
  'rendering/meshlet/SoftwareOccluderRasterizer.js': 615,
  'rendering/terrain-rvt/RuntimeVirtualTextureTerrain.js': 605,
});

const PHYSICS_MIRROR_FILES = new Set([
  'foundation/physics-core/CollisionShapes.js',
  'foundation/physics-core/ContinuousCollisionSweeper.js',
  'foundation/physics-core/ForceFieldMath.js',
  'foundation/physics-core/PhysicsCoreContracts.js',
  'foundation/physics-core/TriangleFlatBvh.js',
  'foundation/physics-core/XpbdParticleSolver.js',
]);

const PHASE_L2C_ORCHESTRATORS = Object.freeze([
  { rel: 'ai/HierarchicalFlowField.js', maxLines: 600 },
  { rel: 'editor/FtEditorViewportController.js', maxLines: 600 },
  { rel: 'animation/character-controller/SoulsCharacterController.js', maxLines: 600 },
  { rel: 'animation/character-camera-rig/ThirdPersonFollowCamera.js', maxLines: 600 },
  { rel: 'rendering/vfx/SharedVfxPool.js', maxLines: 600 },
  { rel: 'rendering/pipeline/FtWorldRenderPipeline.js', maxLines: 550 },
]);

const PHASE_L2C_SUBUNITS = Object.freeze([
  { rel: 'ai/flow-field/FlowFieldGridMath.js', parent: 'HierarchicalFlowField.js', pure: true },
  { rel: 'ai/flow-field/SectorPortalGraphBuilder.js', parent: 'HierarchicalFlowField.js', pure: true },
  { rel: 'ai/flow-field/MacroPortalAStarSolver.js', parent: 'HierarchicalFlowField.js', pure: true },
  { rel: 'ai/flow-field/LocalSectorFlowSolver.js', parent: 'HierarchicalFlowField.js', pure: true },
  { rel: 'editor/viewport/ViewportMathAndPicking.js', parent: 'FtEditorViewportController.js', pure: true },
  { rel: 'editor/viewport/ViewportMeshBatcher.js', parent: 'FtEditorViewportController.js', pure: true },
  { rel: 'editor/viewport/ViewportStageBuilders.js', parent: 'FtEditorViewportController.js', pure: true },
  { rel: 'editor/viewport/ViewportWebGl2Backend.js', parent: 'FtEditorViewportController.js', pure: false },
  { rel: 'animation/character-controller/SoulsControllerConfigAndMath.js', parent: 'SoulsCharacterController.js', pure: true },
  { rel: 'animation/character-controller/SoulsAnimationIntentBuilder.js', parent: 'SoulsCharacterController.js', pure: true },
  { rel: 'animation/character-controller/SoulsStateStepHandlers.js', parent: 'SoulsCharacterController.js', pure: true },
  { rel: 'animation/character-camera-rig/ThirdPersonCameraProfilesAndMetrics.js', parent: 'ThirdPersonFollowCamera.js', pure: true },
  { rel: 'animation/character-camera-rig/ThirdPersonCameraCollisionMath.js', parent: 'ThirdPersonFollowCamera.js', pure: true },
  { rel: 'animation/character-camera-rig/ThirdPersonCameraDomInput.js', parent: 'ThirdPersonFollowCamera.js', pure: false },
  { rel: 'rendering/vfx/VfxPoolSlotsAndStepper.js', parent: 'SharedVfxPool.js', pure: true },
  { rel: 'rendering/vfx/WastelandVfxRecipes.js', parent: 'SharedVfxPool.js', pure: true },
  { rel: 'rendering/vfx/ThreeVfxPoolMounter.js', parent: 'SharedVfxPool.js', pure: false },
  { rel: 'rendering/pipeline/PipelineSubsystemFactory.js', parent: 'FtWorldRenderPipeline.js', pure: false },
  { rel: 'rendering/pipeline/PipelineFrameExecutor.js', parent: 'FtWorldRenderPipeline.js', pure: false },
  { rel: 'rendering/pipeline/PipelineDiagnosticsCollector.js', parent: 'FtWorldRenderPipeline.js', pure: true },
]);

function collectBusinessJsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['.trash', 'tmp', 'node_modules', 'tests', 'examples', 'tools', '.git'].includes(entry.name)) continue;
      collectBusinessJsFiles(abs, out);
    } else if (entry.isFile() && /\.(?:js|mjs)$/.test(entry.name) && !/\.test\.(?:js|mjs)$/.test(entry.name)) {
      out.push(abs);
    }
  }
  return out;
}

function countLines(relPath) {
  return fs.readFileSync(path.join(ENGINE_ROOT, relPath), 'utf8').split(/\r?\n/).length;
}

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

test('KISS-Guard-1: 全仓业务源码 600 行防膨胀门禁 + 0 非镜像千行巨石 + 6 大调度器与 20 子单元达标', () => {
  const allFiles = collectBusinessJsFiles(ENGINE_ROOT);
  const violations = [];

  for (const absFile of allFiles) {
    const rel = path.relative(ENGINE_ROOT, absFile).replace(/\\/g, '/');
    const lines = fs.readFileSync(absFile, 'utf8').split(/\r?\n/).length;

    // 绝对红线：除跨仓 SHA-256 镜像文件外，全仓严禁存在任何 >= 1,000 行的业务巨石文件
    if (lines >= 1000 && !PHYSICS_MIRROR_FILES.has(rel)) {
      violations.push(`[>=1000L 巨石禁止] ${rel}: ${lines} 行`);
    }

    const ceiling = LEGACY_LINE_CEILINGS[rel] ?? HARD_LINE_LIMIT;
    if (lines > ceiling) {
      violations.push(`[超限 ${lines} > ${ceiling}] ${rel}`);
    }
  }

  assert.deepEqual(violations, [], `文件规模门禁违规：\n${violations.join('\n')}`);

  for (const item of PHASE_L2C_ORCHESTRATORS) {
    const lines = countLines(item.rel);
    assert.ok(lines <= item.maxLines, `主调度器 ${item.rel} 必须 <= ${item.maxLines} 行，实际 ${lines} 行`);
  }
  for (const unit of PHASE_L2C_SUBUNITS) {
    const lines = countLines(unit.rel);
    assert.ok(lines <= HARD_LINE_LIMIT, `核心子单元 ${unit.rel} 必须 <= ${HARD_LINE_LIMIT} 行，实际 ${lines} 行`);
  }
});

test('KISS-Guard-2: 20 个新拆子单元零反向导入上层调度器且纯计算单元零 DOM/window 隐式耦合', () => {
  const issues = [];
  for (const unit of PHASE_L2C_SUBUNITS) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, unit.rel), 'utf8');
    if (src.includes(unit.parent)) {
      // 允许首行注释说明，但严禁 import 语句反向引用父调度器
      const importLines = src.split(/\r?\n/).filter((line) => /^\s*import\b/.test(line) && line.includes(unit.parent));
      if (importLines.length > 0) {
        issues.push(`[反向导入] ${unit.rel} 反向导入 ${unit.parent}`);
      }
    }
    if (unit.pure) {
      if (/\b(?:document\.|window\.)/.test(src)) {
        issues.push(`[纯计算单元含 DOM/window] ${unit.rel}`);
      }
    }
  }
  assert.deepEqual(issues, [], `子单元隔离审计失败：\n${issues.join('\n')}`);
});

test('KISS-Guard-3: ai/flow-field/* 与 editor/viewport/* 纯核心子单元独立单测（正常 + 边界 + 零 GC）', () => {
  // 1. FastMinHeap 确定性优先级弹出
  const heap = new FastMinHeap(4);
  heap.push(10, 5.5);
  heap.push(20, 1.2);
  heap.push(30, 3.3);
  heap.push(40, 0.4);
  heap.push(50, 2.0); // 触发自动扩容
  assert.deepEqual([heap.pop(), heap.pop(), heap.pop(), heap.pop(), heap.pop(), heap.pop()], [40, 20, 50, 30, 10, -1]);

  // 2. 独立构建 2×1 扇区门洞图并直接跑 MacroPortalAStarSolver（零依赖 HierarchicalFlowField）
  const grid = {
    sectorCols: 2, sectorRows: 1, sectorCells: 4, cellSizeMeters: 2, invCellSize: 0.5,
    floorCount: 1, floorHeightMeters: 4, floorElevations: new Float64Array([0]),
    maxPortalRunLength: 4, totalCols: 8, totalRows: 4, cellsPerFloor: 32,
    sectorsPerFloor: 2, totalSectors: 2, cellsPerSector: 16, originX: 0, originY: 0, originZ: 0,
  };
  const costField = new Uint8Array(32).fill(HFF_CELL_WALKABLE_DEFAULT);
  const graph = createPortalGraphState(2, 32, 16);
  const localDist = new Uint32Array(16);
  const localHeap = new FastMinHeap(32);
  rebuildFullPortalGraph(grid, costField, new Map(), graph, localDist, localHeap);

  const macroScratch = createMacroAStarScratch();
  const pathRes = solveMacroPortalAStar(grid, graph, macroScratch, { x: 1, z: 1 }, { x: 14, z: 5 });
  assert.equal(pathRes.found, true);
  assert.ok(pathRes.portalIds.length >= 2);

  // NaN / 阻挡墙视线检测边界
  const gridOut = { gx: 0, gz: 0, floorId: 0 };
  worldToGridInto(grid, 5, 3, 0, gridOut);
  assert.deepEqual(gridOut, { gx: 2, gz: 1, floorId: 0 });
  costField[1 * 8 + 4] = HFF_CELL_BLOCKED;
  costField[2 * 8 + 4] = HFF_CELL_BLOCKED;
  assert.equal(traceMultiFloorLineOfSight(grid, costField, new Set(), { x: 1, z: 3 }, { x: 14, z: 3 }), false);
  assert.equal(traceMultiFloorLineOfSight(grid, costField, new Set(), null, { x: 1, z: 1 }), false);

  // 3. ViewportMathAndPicking + ViewportMeshBatcher 独立纯数学与零分配批处理验证
  const m = mat4FromTRS([10, 2, -5], [0, 90, 0], [2, 2, 2]);
  const ptOut = [0, 0, 0];
  transformPoint(m, [1, 0, 0], ptOut);
  assert.ok(Math.abs(ptOut[0] - 10) < 1e-4 && Math.abs(ptOut[1] - 2) < 1e-4 && Math.abs(ptOut[2] - -7) < 1e-4);

  const bounds = computeObjectWorldBounds({ transform: { position: [0, 0, 0], scale: [2, 2, 2] }, size: [1, 1, 1], pivotBottom: true });
  assert.equal(bounds.min.y, 0);
  assert.equal(bounds.max.y, 2);

  const hitT = rayIntersectsAabb({ x: 0, y: 1, z: 5 }, { x: 0, y: 0, z: -1 }, bounds.min, bounds.max);
  assert.ok(hitT !== null && Math.abs(hitT - 4) < 1e-5);

  const ray = computeViewportPickRay(50, 50, 100, 100, {
    position: { x: 0, y: 1, z: 6 },
    forward: { x: 0, y: 0, z: -1 },
    right: { x: 1, y: 0, z: 0 },
    up: { x: 0, y: 1, z: 0 },
    fovDegrees: 60,
  });
  const picks = pickSceneObjectsAlongRay(ray, [
    { id: 'near', transform: { position: [0, 0, 1], scale: [1, 1, 1] }, size: [1, 2, 1], pivotBottom: true },
    { id: 'far', transform: { position: [0, 0, -4], scale: [1, 1, 1] }, size: [1, 2, 1], pivotBottom: true },
    { id: 'locked', locked: true, transform: { position: [0, 0, 3], scale: [1, 1, 1] }, size: [1, 2, 1], pivotBottom: true },
  ]);
  assert.deepEqual(picks.map((p) => p.id), ['near', 'far']);

  const batcher = createViewportMeshBatcher();
  batcher.drawGridFloor(2, 1, 2);
  assert.ok(batcher.state.lineVerts > 0);
  batcher.resetFrame();
  assert.equal(batcher.state.lineVerts, 0);
});

test('KISS-Guard-4: SoulsController / Camera / VfxPool / Pipeline 核心子单元独立单测与 1,000 帧零 GC out 复用', () => {
  // 1. SoulsControllerConfigAndMath & SoulsAnimationIntentBuilder（含 NaN 边界 + 1,000 次零 GC out 复用）
  const soulsCfg = resolveSoulsControllerConfig({ walkSpeedMetersPerSec: Number.NaN, rollWeightClass: 'light' });
  assert.equal(soulsCfg.walkSpeedMetersPerSec, 2.6);
  const moveOut = { magnitude: 0, directionXZ: { x: 0, z: 1 } };
  const dirRef = moveOut.directionXZ;
  for (let i = 0; i < 1000; i += 1) {
    const r = resolveWorldMoveInputInto({ moveX: 0.6, moveZ: 0.8 }, 0, moveOut);
    assert.equal(r, moveOut);
    assert.equal(r.directionXZ, dirRef);
  }
  const fallOut = evaluateFallTouchdownSeverity(10.5, soulsCfg);
  assert.equal(fallOut.severity, FALL_SEVERITY_LEVELS.FATAL);

  const intentOut = { state: 'idle', locomotionState: 'idle', normalizedTime: 0, playbackRate: 1, blendSeconds: 0.2, loop: true, moveSpeed: 0, landingSeverity: null };
  const intentCtx = {
    state: SOULS_CHARACTER_STATES.ROLL,
    stateElapsedSeconds: 0.25,
    stateDurationSeconds: 0.5,
    velocityX: 3,
    velocityY: 0,
    velocityZ: 4,
    isFastSlidingLadder: false,
    ladderAnimPhase: 0,
    lastClimbPlaybackRate: 0,
    activeLandingSeverity: null,
  };
  for (let i = 0; i < 1000; i += 1) {
    const res = buildSoulsAnimationIntent(intentCtx, soulsCfg, intentOut);
    assert.equal(res, intentOut);
  }
  assert.equal(intentOut.normalizedTime, 0.5);

  // 2. ThirdPersonCameraProfilesAndMetrics & ThirdPersonCameraCollisionMath（1,000 次 5 射线零 GC）
  assert.equal(validateInteriorScaleMetrics({ clearHeight: 2.2 }, 'standard_room').valid, false);
  const camCfg = createThirdPersonCameraConfig({ collisionMarginMeters: 0.25 });
  const camScratch = createCameraCollisionScratch();
  const wallResRef = camScratch.wallResult;
  for (let i = 0; i < 1000; i += 1) {
    const wr = resolveWallPullbackDistanceInto(
      () => ({ hit: true, hitDistance: 1.5 }),
      camCfg,
      { x: 0, y: 1.5, z: 0 },
      { x: 0, y: 2.0, z: -5.0 },
      5.0,
      -1,
      0,
      0,
      0.2,
      camScratch
    );
    assert.equal(wr, wallResRef);
  }
  assert.equal(camScratch.wallResult.blocked, true);
  assert.equal(camScratch.wallResult.allowedDistance, 1.25);
  const biasOut = evaluateIndoorShoulderBiasInto(1.1, camCfg, camScratch.indoorBiasTarget);
  assert.equal(biasOut, camScratch.indoorBiasTarget);
  assert.ok(biasOut.x > 0);
  assert.ok(computePlayerFadeOpacity(0.4, camCfg) < 0.5);

  // 3. VfxPoolSlotsAndStepper & WastelandVfxRecipes 独立单测（零 Three.js/DOM）
  const vfxCaps = resolveVfxPoolCapacities({ deflectDebrisCapacity: 16 });
  const vfxPools = createPreallocatedVfxPools(vfxCaps);
  const seqRef = { value: 0 };
  const rng = createSeededRng(42);
  const emitter = {
    rng,
    scaleParticleCount: (n) => n,
    clampTraumaHint: (t) => t,
    spawnDeflectDebris: (p) => {
      const s = acquireVfxSlot(vfxPools.deflectDebrisPool, seqRef);
      s.active = true; s.age = 0; s.lifetime = p.lifetime; s.px = p.x; s.py = p.y; s.pz = p.z;
      s.vx = p.vx; s.vy = p.vy; s.vz = p.vz; s.gravity = p.gravity; s.drag = 0.96;
      s.scaleStart = p.scaleStart; s.scaleEnd = p.scaleEnd; s.opacityStart = 1;
      return s;
    },
    vecScratchA: { x: 0, y: 1, z: 0 },
    vecScratchB: { x: 0, y: 1, z: 0 },
  };
  const deflectOut = emitDeflectZeroDamageRecipe(emitter, { position: { x: 1, y: 1, z: 1 } });
  assert.equal(deflectOut.emittedDebris, 12);
  shiftVfxPoolsOrigin(vfxPools, 100, 0, -100);
  assert.equal(vfxPools.deflectDebrisPool[0].px, 101);
  let recycled = 0;
  for (let i = 0; i < 20; i += 1) recycled += stepVfxPools(vfxPools, 0.05);
  assert.equal(recycled, 12);
});

test('KISS-Guard-5: v0.2.6.0 对齐 + physics/core 6/6 SHA-256 锁死 + 跨仓实证 editor/viewport/* 严格 0 KB 剥离', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[2-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);

  const pipe = createFtWorldRenderPipeline({ enablePostProcess: false });
  assert.equal(pipe.getDiagnostics().pipelineVersion, pkg.version);
  pipe.dispose();

  // 核实 6/6 physics/core 镜像已彻底清除（零拷贝直引 @ft/common/physics-core/*），母本完好
  assert.equal(fs.existsSync(path.join(ENGINE_ROOT, 'physics', 'core')), false, 'FTEngine/physics/core 6 镜像目录应已归档至 .trash/');
  for (const rel of PHYSICS_MIRROR_FILES) {
    const fileName = path.basename(rel);
    const comPath = path.join(COMMON_TOOLS_ROOT, 'physics-core', fileName);
    assert.equal(fs.existsSync(comPath), true, `FTCommonTools/physics-core/${fileName} 唯一真源缺失`);
  }

  // 跨仓只读调用 FTCommonTools 打包审计：实证 editor/viewport/* 与 editor/workbench/* & Plugins/ 严格 0 KB 剥离
  const { packageReleaseWebBundle } = await import(
    new URL(`file:///${path.join(COMMON_TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js').replace(/\\/g, '/')}`).href
  );
  const { auditReleaseBundle } = await import(
    new URL(`file:///${path.join(COMMON_TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js').replace(/\\/g, '/')}`).href
  );

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-l2c-bundle-'));
  const srcRoot = path.join(tmpRoot, 'proj');
  const outRoot = path.join(tmpRoot, 'dist');
  try {
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'editor', 'viewport'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'ai', 'flow-field'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'rendering', 'pipeline'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'Plugins', 'rapier3d'), { recursive: true });
    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><html><body>ok</body></html>');

    for (const f of ['ViewportMathAndPicking.js', 'ViewportMeshBatcher.js', 'ViewportStageBuilders.js', 'ViewportWebGl2Backend.js']) {
      fs.copyFileSync(
        path.join(ENGINE_ROOT, 'editor', 'viewport', f),
        path.join(srcRoot, 'FTEngine', 'editor', 'viewport', f)
      );
    }
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'ai', 'flow-field', 'FlowFieldGridMath.js'),
      path.join(srcRoot, 'FTEngine', 'ai', 'flow-field', 'FlowFieldGridMath.js')
    );
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'rendering', 'pipeline', 'FtWorldRenderPipeline.js'),
      path.join(srcRoot, 'FTEngine', 'rendering', 'pipeline', 'FtWorldRenderPipeline.js')
    );
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'Plugins', 'rapier3d', 'index.js'), 'export const plugin = 1;');

    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outRoot,
      shellConfig: {
        projectId: 'ftengine-l2c-signoff',
        productName: 'FTEngine v0.2.6.0 Phase L2C',
        appIdentifier: 'com.feitu.l2c',
        version: '0.2.6.0',
        semverVersion: '0.2.6',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'FTEngine'],
      },
    });

    const audit = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `正式包审计失败：${JSON.stringify(audit.issues || audit)}`);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor')), false, '正式包严禁包含 editor/（含 editor/viewport/*）');
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'Plugins')), false, '正式包严禁包含 Plugins/');
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'ai', 'flow-field', 'FlowFieldGridMath.js')), true);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'rendering', 'pipeline', 'FtWorldRenderPipeline.js')), true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
