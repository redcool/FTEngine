// Decision67PlaytestEngineFixes.test.mjs — 决策 #67（FTEngine v0.4.3.0）双游人类 PC 试玩 6 大引擎底座根治专项回归单测：
//   D67-1: Unity Statistics FtProfiler + GpuTimerQueryRing 非阻塞降级 + PerfOverlayHud 零每帧 DOM 分配
//   D67-2: FTEditor RenderDebugInspectorPanel 实时调参 + 跨仓 ReleaseBundleAuditor 0 KB 物理剥离
//   D67-3: CameraSpringArm/SoulsCameraRig 4 项根治（面靠墙不缩臂 / 不推上屋顶且贴顶滑移 / on_foot.pivotHeight=1.28 / 地面底线 >=0.32m）
//   D67-4: HumanoidAnimationClipPlayer playOneShotAction('land') 恢复原站立待机且不篡改 activeIdleState
//   D67-5: ProceduralSky 64³ FBM 柔云与 Worker p1_cloud_noise_64 逐字节一致 + 32³↔64³ 切换
//   D67-6: ThreePostProcessComposer MSAA 4× + 真 EdgeLuma FXAA + 390×844 DPR=2 DRS=0.75× 零黑边 + 4 轮 +0/+0 + v0.4.3.0 对齐

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  GPU_TIME_SOURCES,
  createFtProfiler,
  createGpuTimerQueryRing,
  createPerfOverlayHud,
} from '../profiler/index.js';
import { createRenderDebugInspectorPanel } from '../editor/RenderDebugInspectorPanel.js';
import { createPhysicsWorld } from '../physics/PhysicsWorld.js';
import { COLLISION_LAYERS } from '@ft/common/physics-core/PhysicsCoreContracts.js';
import { createAabbShape } from '@ft/common/physics-core/CollisionShapes.js';
import { computeCameraNearPlaneSphereRadius, createCameraSpringArm } from '../physics/CameraSpringArm.js';
import { CAMERA_MOUNT_PRESETS } from '../animation/character-camera-rig/ThirdPersonCameraProfilesAndMetrics.js';
import { createSoulsCameraRig } from '../world/camera/SoulsCameraRig.js';
import { createHumanoidAnimationClipPlayer } from '../animation/character-camera-rig/HumanoidAnimationClipPlayer.js';
import { buildProceduralCloudNoise3D, CLOUD_NOISE_TIERS } from '../rendering/sky/ProceduralSkyMathAndNoise.js';
import { createThreeSkyAndProbeAdapter } from '../rendering/sky/ThreeSkyAndProbeAdapter.js';
import { runCloudNoise64Kernel } from '../core/worker-jobs/SpatialAndCullingKernels.js';
import { createThreePostProcessComposer } from '../rendering/post-process/ThreePostProcessComposer.js';
import { THREE_GLSL3_POST_COMPOSITE_FRAG } from '../rendering/post-process/PostProcessShaderSources.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/index.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');

test('D67-1: Unity Statistics FtProfiler + GpuTimerQueryRing 异步非阻塞查询与降级 + PerfOverlayHud 零每帧 DOM', () => {
  // 1) 无头/无扩展降级
  const fallbackTimer = createGpuTimerQueryRing({ gl: null });
  assert.equal(fallbackTimer.source, GPU_TIME_SOURCES.CPU_ESTIMATE);
  fallbackTimer.recordCpuEstimateMs(4.25);
  assert.equal(fallbackTimer.pollCompletedMs(), 4.25);
  fallbackTimer.dispose();

  // 2) 带 EXT_disjoint_timer_query_webgl2 异步环形查询（零 gl.finish）
  let finishCalled = false;
  let querySeq = 0;
  const mockGl = {
    QUERY_RESULT_AVAILABLE: 0x8867,
    QUERY_RESULT: 0x8866,
    getExtension(name) {
      return name === 'EXT_disjoint_timer_query_webgl2'
        ? { TIME_ELAPSED_EXT: 0x88bf, GPU_DISJOINT_EXT: 0x8fbb }
        : null;
    },
    createQuery: () => ({ id: ++querySeq }),
    deleteQuery: () => {},
    beginQuery: () => {},
    endQuery: () => {},
    getParameter: () => false,
    getQueryParameter: (_q, p) => (p === 0x8867 ? true : 3_600_000), // 3.6ms
    finish() { finishCalled = true; },
  };
  const hwTimer = createGpuTimerQueryRing({ gl: mockGl, ringSize: 4 });
  assert.equal(hwTimer.source, GPU_TIME_SOURCES.TIMER_QUERY);
  assert.equal(hwTimer.beginFrameQuery(), true);
  assert.equal(hwTimer.endFrameQuery(), true);
  assert.equal(hwTimer.pollCompletedMs(), 3.6);
  assert.equal(finishCalled, false, '严禁调用 gl.finish() 阻塞管线');
  hwTimer.dispose();

  // 3) FtProfiler 零 GC 新增 Unity Statistics 槽 + PerfOverlayHud 零每帧 DOM 分配
  const profiler = createFtProfiler({ renderer: { getContext: () => mockGl, info: { render: { calls: 12, triangles: 4000 }, memory: { geometries: 8, textures: 5 } } } });
  profiler.recordCpuBreakdown({ mainMs: 3.1, simMs: 0.8, physicsMs: 0.5, aiMs: 0.4, renderSubmitMs: 1.1, audioMs: 0.1 });
  profiler.recordGpuStats({ batches: 12, setPassCalls: 5, vertices: 12000, vramEstMb: 48.5, shadowMapSize: 1024, activeParticles: 768 });
  profiler.recordFrame(16.6);
  const snapA = profiler.getSnapshot();
  const snapB = profiler.getSnapshot();
  assert.equal(snapA, snapB, 'getSnapshot() 必须原地刷新返回同一对象引用（0 GC）');
  assert.equal(snapA.schemaVersion, 2);
  assert.equal(snapA.cpu.physicsMs, 0.5);
  assert.equal(snapA.gpu.vramEstMb, 48.5);
  assert.equal(snapA.gpu.shadowMapSize, 1024);
  assert.equal(snapA.activeParticles, 768);

  const hud = createPerfOverlayHud({ position: 'top-right', hotkey: 'F3' });
  assert.equal(hud.mounted, false);
  assert.equal(hud.runtimeDomAllocations, 0);
  assert.equal(hud.toggleCollapsed(), true);
  assert.equal(hud.toggleCollapsed(), false);
  profiler.dispose();
});

test('D67-2: FTEditor RenderDebugInspectorPanel 实时调参 + 跨仓 ReleaseBundleAuditor 0 KB 物理剥离', async () => {
  const recorded = [];
  const mockSun = { intensity: 1.5, castShadow: true, shadow: { bias: -0.0005 } };
  const panel = createRenderDebugInspectorPanel({
    renderDebugBridge: {
      sunLight: mockSun,
      setParam(k, v) { recorded.push([k, v]); },
    },
  });
  panel.setParam('sunIntensity', 2.2);
  panel.setParam('bloomEnabled', false);
  panel.setParam('aaEdgeLumaEnabled', true);
  panel.setParam('drsScale', 0.85);
  panel.setParam('cloudResolution', 64);

  const st = panel.getState();
  assert.equal(mockSun.intensity, 2.2);
  assert.equal(st.bloomEnabled, false);
  assert.equal(st.drsScale, 0.85);
  assert.equal(st.cloudResolution, 64);
  assert.ok(recorded.length >= 5);

  const mockObj = { name: 'HeroMech', visible: true, material: { type: 'MeshStandardMaterial', roughness: 0.6, metalness: 0.4, side: 0 }, geometry: { attributes: { position: { count: 300 } } } };
  const insp = panel.inspectObject(mockObj);
  assert.equal(insp.vertices, 300);
  panel.setObjectMaterialProp('roughness', 0.25);
  assert.equal(mockObj.material.roughness, 0.25);
  panel.dispose();

  // 跨仓只读验证 RenderDebugInspectorPanel 随 editor/ 严格 0 KB 剥离
  const packagerPath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'cross-platform-shell', 'WebBundlePackager.js');
  const auditorPath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'qa-automation-toolkit', 'ReleaseBundleAuditor.js');
  if (fs.existsSync(packagerPath) && fs.existsSync(auditorPath)) {
    const { packageReleaseWebBundle } = await import(`file:///${packagerPath.replace(/\\/g, '/')}`);
    const { auditReleaseBundle } = await import(`file:///${auditorPath.replace(/\\/g, '/')}`);
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d67-strip-'));
    try {
      const srcRoot = path.join(tmpRoot, 'game');
      const outRoot = path.join(tmpRoot, 'dist');
      fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'editor'), { recursive: true });
      fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'profiler'), { recursive: true });
      fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
      fs.writeFileSync(path.join(srcRoot, 'main.js'), "import './FTEngine/profiler/PerfOverlayHud.js';\n");
      fs.copyFileSync(path.join(ENGINE_ROOT, 'profiler', 'PerfOverlayHud.js'), path.join(srcRoot, 'FTEngine', 'profiler', 'PerfOverlayHud.js'));
      fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'RenderDebugInspectorPanel.js'), path.join(srcRoot, 'FTEngine', 'editor', 'RenderDebugInspectorPanel.js'));
      await packageReleaseWebBundle({
        projectRootDirectory: srcRoot,
        outputDirectory: outRoot,
        shellConfig: {
          projectId: 'd67-strip', productName: 'D67 Strip', appIdentifier: 'com.feitu.d67',
          version: '0.4.3.0', semverVersion: '0.4.3', commercialMode: 'no-commercial',
          entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
        },
      });
      assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor', 'RenderDebugInspectorPanel.js')), false, 'RenderDebugInspectorPanel 必须 0 KB 剥离');
      const report = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
      assert.equal(report.passed, true, `正式包审计失败: ${JSON.stringify(report.issues || report)}`);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }
});

test('D67-3: CameraSpringArm + SoulsCameraRig 四大硬伤根治（面靠墙不缩臂 / 屋顶贴顶滑移不推顶 / pivotHeight=1.28 / 地面底线 >=0.32m）', () => {
  // 1) 步行枢轴降为胸肩重心 1.28m & 默认球半径上限收紧至 0.28m
  assert.equal(CAMERA_MOUNT_PRESETS.on_foot.pivotHeight, 1.28);
  assert.ok(computeCameraNearPlaneSphereRadius() <= 0.28 + 1e-6);

  // 2) 主角面靠墙（墙面在 z=-0.45，玩家在 z=0 面向 -Z，相机臂朝 +Z 远离墙面）严禁被身前墙拉到面前贴墙！
  const world = createPhysicsWorld();
  world.addStaticCollider({
    id: 'front_wall',
    shape: createAabbShape({ x: -6.0, y: 0.0, z: -0.95 }, { x: 6.0, y: 4.5, z: -0.45 }),
    layer: COLLISION_LAYERS.CAMERA_COLLISION,
  });
  const arm = createCameraSpringArm({ physicsWorld: world, initialDistanceMeters: 5.2 });
  const frontWallRes = arm.solve({
    pivotPosition: { x: 0, y: 1.28, z: 0 },
    armDirection: { x: 0, y: 0.15, z: 1.0 },
    desiredDistance: 5.2,
    instant: true,
  });
  assert.ok(frontWallRes.currentDistance >= 4.5, `面靠墙臂朝后绝不应缩臂贴墙，实得 ${frontWallRes.currentDistance}`);
  assert.ok(frontWallRes.cameraPosition.z >= 4.0);

  // 3) 室内带屋顶板（底面在 y=3.6，顶面在 y=4.0）：绝不可把相机推上屋顶（y >= 3.6），且允许贴顶平滑滑移
  world.addStaticCollider({
    id: 'b01_roof',
    shape: createAabbShape({ x: -8.0, y: 3.6, z: -8.0 }, { x: 8.0, y: 4.0, z: 8.0 }),
    layer: COLLISION_LAYERS.CAMERA_COLLISION,
  });
  const roofRes = arm.solve({
    pivotPosition: { x: 0, y: 1.28, z: 0 },
    armDirection: { x: 0, y: 0.65, z: 0.76 },
    desiredDistance: 5.2,
    instant: true,
    ceilingHeightMeters: 3.6,
  });
  assert.ok(roofRes.cameraPosition.y < 3.5, `相机严禁被推上屋顶，实得 y=${roofRes.cameraPosition.y}`);
  assert.equal(roofRes.ceilingGlided, true, '命中天花板下表面应进入贴顶平滑滑移');

  // 4) 拉远仰视防穿地底：groundHeightSampler 返回 y=0.0 时，最终相机严格 >= 0.32m
  const rig = createSoulsCameraRig({
    physicsWorld: world,
    groundHeightSampler: () => 0.0,
    minGroundClearanceMeters: 0.32,
  });
  rig.setDesiredDistance(8.0);
  rig.setOrbitAngles(0, -0.45, true); // 强力仰视，理想臂端明显低于地面 y=0
  const pose = rig.update({ deltaSeconds: 1 / 60, targetPosition: [0, 0, 0], instant: true });
  assert.ok(pose.position.y >= 0.32 - 1e-5, `相机绝不可穿入地底，实得 camY=${pose.position.y}`);
  rig.dispose();
});

test('D67-4: HumanoidAnimationClipPlayer playOneShotAction(land) 结束恢复站立 idle 且绝不永久篡改 activeIdleState', () => {
  const player = createHumanoidAnimationClipPlayer({
    defaultIdleState: 'idle',
    clips: {
      idle: { name: 'idle', duration: 1.2, tracks: [] },
      combat_idle: { name: 'combat_idle', duration: 1.2, tracks: [] },
      land: { name: 'land', duration: 0.3, tracks: [] },
    },
  });
  player.update(1 / 60, { moveSpeed: 0, isMoving: false });
  assert.equal(player.getSnapshot().currentState, 'idle');

  assert.equal(player.playOneShotAction('land', { durationSec: 0.2 }), true);
  assert.equal(player.getSnapshot().currentState, 'land');

  for (let i = 0; i < 20; i += 1) player.update(0.02, { moveSpeed: 0, isMoving: false });
  assert.equal(player.getSnapshot().currentState, 'idle', 'land 结束后必须恢复站立 idle 而非 combat_idle');
  assert.equal(player.getSnapshot().activeIdleState, 'idle', '默认绝不篡改 activeIdleState');
  player.dispose();
});

test('D67-5: ProceduralSky 64³ FBM 柔云主线程与 Worker p1_cloud_noise_64 逐字节同源且默认 PC 64³', () => {
  const mainVol = buildProceduralCloudNoise3D(CLOUD_NOISE_TIERS.PC_64, { useCache: false });
  const workerVol = runCloudNoise64Kernel({ resolution: 64 }).value;
  assert.equal(mainVol.resolution, 64);
  assert.equal(mainVol.byteLength, 64 * 64 * 64 * 4);
  assert.deepEqual(mainVol.data, new Uint8Array(workerVol.noiseOutBuf), '主线程与 Worker 64³ 柔云必须逐字节一致');

  const skyAdapter = createThreeSkyAndProbeAdapter();
  assert.equal(skyAdapter.getDiagnostics().cloudNoiseResolution, 64, '默认云噪声分辨率应升级为 64³ 柔云');
  assert.equal(skyAdapter.setCloudResolution(32), 32);
  assert.equal(skyAdapter.setCloudResolution(64), 64);
  skyAdapter.dispose();
});

test('D67-6: ThreePostProcessComposer MSAA 4× + 真 EdgeLuma FXAA + 390×844 DPR=2 DRS=0.75× 零黑边 + 4 轮 +0/+0 + v0.4.3.0', () => {
  assert.match(THREE_GLSL3_POST_COMPOSITE_FRAG, /uniform float uAaEnabled;/);
  assert.match(THREE_GLSL3_POST_COMPOSITE_FRAG, /ftSampleSceneEdgeLumaAa/);

  let createdRtSamples = null;
  let clearCount = 0;
  const THREE = {
    HalfFloatType: 1, UnsignedByteType: 2, UnsignedIntType: 3, DepthFormat: 4,
    NearestFilter: 5, LinearFilter: 6, RGBAFormat: 7, ClampToEdgeWrapping: 8,
    NoBlending: 0, NormalBlending: 1, GLSL3: '300 es',
    Vector2: class { constructor(x, y) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; return this; } },
    Vector3: class { constructor(x, y, z) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } },
    DepthTexture: class { constructor(w, h) { this.width = w; this.height = h; } dispose() {} },
    DataTexture: class { constructor(d, w, h) { this.image = { data: d }; this.width = w; this.height = h; } dispose() {} },
    WebGLRenderTarget: class {
      constructor(w, h, opts = {}) {
        this.width = w; this.height = h; this.samples = opts.samples || 0;
        if (opts.depthBuffer) createdRtSamples = this.samples;
        this.texture = {}; this.depthTexture = opts.depthTexture || null;
        this.viewport = { set() {} }; this.scissor = { set() {} };
      }
      dispose() {}
    },
    ShaderMaterial: class { constructor(opts) { this.uniforms = opts.uniforms; } dispose() {} },
    Scene: class { add() {} },
    OrthographicCamera: class {},
    PlaneGeometry: class { dispose() {} },
    Mesh: class { constructor(g, m) { this.geometry = g; this.material = m; } },
  };
  const mockRenderer = {
    capabilities: { isWebGL2: true, maxSamples: 4 },
    info: { render: { calls: 6, triangles: 2000 }, memory: { geometries: 4, textures: 3 } },
    getPixelRatio: () => 2,
    setRenderTarget() {},
    setViewport() {},
    setScissor() {},
    setScissorTest() {},
    clear() { clearCount += 1; },
    render() {},
  };

  const composer = createThreePostProcessComposer({
    THREE, renderer: mockRenderer, maxWidth: 390, maxHeight: 844, msaaSamples: 4, pixelRatio: 1, aaEnabled: true,
  });
  composer.setDrsScale(0.75);
  const res = composer.render({}, { near: 0.1, far: 200 });
  assert.equal(res.executed, true);
  assert.equal(createdRtSamples, 4, 'PC WebGL2 sceneRt 应启用 MSAA 4×');
  assert.equal(res.baseViewport.width, 292);
  assert.equal(res.baseViewport.height, 633);
  assert.equal(res.rtRebuildCount, 0);
  assert.ok(clearCount >= 2, '离屏 Bloom RT 渲染前应清屏防残影');
  assert.equal(composer.setAaEnabled(false), false);
  assert.equal(composer.setAaEnabled(true), true);

  const mem0 = composer.getMemoryBytes();
  for (let r = 0; r < 4; r += 1) {
    composer.setEnabled(false);
    composer.setEnabled(true);
    composer.render({}, { near: 0.1, far: 200 });
  }
  assert.equal(composer.getMemoryBytes(), mem0, '4 轮启停显存净增必须 +0');
  composer.dispose();
  assert.equal(composer.getMemoryBytes(), 0);

  // 版本对齐 & KISS 规模守门
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[4-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);
  const lc = (rel) => fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8').split(/\r?\n/).length;
  assert.ok(lc('profiler/GpuTimerQueryRing.js') <= 250);
  assert.ok(lc('profiler/FtProfiler.js') <= 450);
  assert.ok(lc('profiler/PerfOverlayHud.js') <= 350);
  assert.ok(lc('editor/RenderDebugInspectorPanel.js') <= 400);
  assert.ok(lc('rendering/post-process/ThreePostProcessComposer.js') <= 500);
  assert.ok(lc('rendering/post-process/PostProcessShaderSources.js') <= 500);
});
