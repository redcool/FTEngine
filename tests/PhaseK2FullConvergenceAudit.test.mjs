// PhaseK2FullConvergenceAudit.test.mjs — 决策 #61 Phase K2 收官棒（FTEngine v0.2.2.0）全仓架构防腐与收敛终验单测。
// 硬门禁锁死：
//   1. 全仓运行期代码（排除 ShaderLibTools.js 与 tests/）0 重复 IGN (52.9829189)、0 重复 OctNormal 定义、0 重复 Rec.709 Luma；
//   2. 全仓运行期代码（排除 GpuTextureAndBufferTools.js 与 tests/）0 重复压缩纹理扩展探测；
//   3. 全仓运行期代码（排除 ComputeShaderTools.js 与 tests/）0 裸 dispatchWorkgroups(，且全部剩余 Compute 模块统一防 0 派发；
//   4. SharedVfxPool / ThreeBoxRenderAdapter / SimpleBloomPass 经 resolveSafeBlendingMode 在移动端/iOS 与后效合成下严禁硬件 AdditiveBlending；
//   5. InputManager / QualityPresetMatrix / 4 处减动效消费者统一共享 DeviceDispatchTools；
//   6. FTEngine v0.2.2.0 版本对齐与跨仓只读 FTCommonTools v0.0.1.37 0 KB 剥离终验。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PLATFORM_TIERS,
  detectRuntimeDeviceProfile,
  createReducedMotionPolicy,
} from '../core/DeviceDispatchTools.js';
import {
  WGSL_INTERACTIVE_FIELD_COMPUTE,
  computeInteractiveFieldDispatchDims,
} from '../rendering/interactive-field/LocalInteractiveField2D.js';
import {
  WGSL_TERRAIN_DEFORM_COMPUTE,
  computeTerrainDeformDispatchDims,
} from '../rendering/terrain/DeformableHeightField.js';
import {
  WGSL_TERRAIN_MESHLET_CULL_COMPUTE,
  computeTerrainMeshletDispatchDims,
} from '../rendering/terrain/TerrainMeshletBuilder.js';
import { buildVfxComputeWgslContract } from '../rendering/vfx/DeclarativeGpuVfxSystem.js';
import {
  createSharedVfxPool,
  mountSharedVfxPoolToThree,
} from '../rendering/vfx/SharedVfxPool.js';
import { createBoxLightMaterial } from '../rendering/box-render/ThreeBoxRenderAdapter.js';
import {
  SIMPLE_BLOOM_COMPOSITE_CONTRACT,
  createSimpleBloomPass,
} from '../rendering/post-process/SimpleBloomPass.js';
import { applyWastelandMechWeathering } from '../rendering/vfx/WastelandMechWeathering.js';
import { createSafeAreaLayoutAdapter } from '../ui/SafeAreaLayoutAdapter.js';
import { createInputManager } from '../input/InputManager.js';
import { recommendQualityTier } from '../quality/QualityPresetMatrix.js';
import { QUALITY_TIERS } from '../quality/QualityContracts.js';
import { createFtWorldRenderPipeline } from '../rendering/pipeline/FtWorldRenderPipeline.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');
const COMMON_TOOLS_ROOT = path.join(WORKSPACE_ROOT, 'FTCommonTools');

const RUNTIME_DOMAINS = [
  'core',
  'profiler',
  'quality',
  'rendering',
  'physics',
  'animation',
  'ai',
  'world',
  'audio',
  'network',
  'input',
  'ui',
];

function collectRuntimeJsFiles() {
  const out = [];
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'tests' || ent.name === '.trash' || ent.name === 'tmp') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && (ent.name.endsWith('.js') || ent.name.endsWith('.mjs'))) {
        out.push(full);
      }
    }
  }
  for (const dom of RUNTIME_DOMAINS) {
    walk(path.join(ENGINE_ROOT, dom));
  }
  return out;
}

test('PhaseK2-1: 静态防腐审计——全仓运行期 0 重复 IGN(52.9829189)、0 重复 OctNormal 定义、0 重复 Rec.709 Luma', () => {
  const files = collectRuntimeJsFiles();
  const ignHits = [];
  const octHits = [];
  const lumaHits = [];

  for (const absFile of files) {
    const rel = path.relative(ENGINE_ROOT, absFile).replace(/\\/g, '/');
    if (rel === 'rendering/common/ShaderLibTools.js') continue;
    const text = fs.readFileSync(absFile, 'utf8');

    if (/52\.9829189|0\.06711056/.test(text)) {
      ignHits.push(rel);
    }
    if (/\b(?:vec2|vec3|fn)\s+(?:ftOctEncode|ftOctDecode|ftEncodeOctNormal|ftDecodeOctNormal)\s*\(/.test(text)) {
      octHits.push(rel);
    }
    if (/0\.2126\s*\*\s*[a-zA-Z_]\w*\s*\+\s*0\.7152\s*\*\s*[a-zA-Z_]\w*\s*\+\s*0\.0722/.test(text)) {
      lumaHits.push(rel);
    }
  }

  assert.deepEqual(ignHits, [], `发现未收敛的重复 IGN 常量: ${ignHits.join(', ')}`);
  assert.deepEqual(octHits, [], `发现未收敛的重复 OctNormal 定义: ${octHits.join(', ')}`);
  assert.deepEqual(lumaHits, [], `发现未收敛的重复 Rec.709 Luma 公式: ${lumaHits.join(', ')}`);
});

test('PhaseK2-2: 静态防腐审计——全仓运行期 0 重复压缩纹理扩展探测', () => {
  const files = collectRuntimeJsFiles();
  const probeHits = [];

  for (const absFile of files) {
    const rel = path.relative(ENGINE_ROOT, absFile).replace(/\\/g, '/');
    if (rel === 'rendering/common/GpuTextureAndBufferTools.js') continue;
    const text = fs.readFileSync(absFile, 'utf8');

    if (/WEBGL_compressed_texture_astc|EXT_texture_compression_bptc|EXT_texture_compression_rgtc/.test(text)) {
      probeHits.push(rel);
    }
  }

  assert.deepEqual(probeHits, [], `发现未收敛的重复压缩纹理扩展探测: ${probeHits.join(', ')}`);
});

test('PhaseK2-3: 静态与行为防腐——全仓 0 裸 dispatchWorkgroups( 且 5 个剩余 Compute 模块全部接入 ShaderLibTools + 防 0 派发', () => {
  const files = collectRuntimeJsFiles();
  const bareDispatchHits = [];

  for (const absFile of files) {
    const rel = path.relative(ENGINE_ROOT, absFile).replace(/\\/g, '/');
    if (rel === 'rendering/common/ComputeShaderTools.js') continue;
    const text = fs.readFileSync(absFile, 'utf8');
    if (/\.dispatchWorkgroups\s*\(/.test(text)) {
      bareDispatchHits.push(rel);
    }
  }
  assert.deepEqual(bareDispatchHits, [], `发现绕过 ComputeShaderTools 的裸 dispatchWorkgroups: ${bareDispatchHits.join(', ')}`);

  // 验证 4 个新收敛 Compute 模块均使用 ShaderLibTools 标记并具备防 0 派发
  assert.ok(WGSL_INTERACTIVE_FIELD_COMPUTE.includes('[FTShaderLib: thread]'));
  assert.equal(computeInteractiveFieldDispatchDims(0).skipped, true);
  assert.equal(computeInteractiveFieldDispatchDims(256).x, 32);

  assert.ok(WGSL_TERRAIN_DEFORM_COMPUTE.includes('[FTShaderLib: thread]'));
  assert.equal(computeTerrainDeformDispatchDims(0, 64).skipped, true);
  assert.equal(computeTerrainDeformDispatchDims(64, 64).x, 8);

  assert.ok(WGSL_TERRAIN_MESHLET_CULL_COMPUTE.includes('[FTShaderLib: culling]'));
  assert.equal(computeTerrainMeshletDispatchDims(0).skipped, true);
  assert.equal(computeTerrainMeshletDispatchDims(130).x, 3);

  const vfxContract = buildVfxComputeWgslContract();
  assert.ok(vfxContract.wgsl.includes('[FTShaderLib: noise]'));
  assert.ok(vfxContract.wgsl.includes('ftHashCurl3D'));
  assert.ok(vfxContract.workgroupsX > 0 && vfxContract.dispatchSkipped === false);
});

test('PhaseK2-4: 安全混合决议 2——SharedVfxPool / ThreeBoxRenderAdapter / SimpleBloomPass 在移动端与后效合成严禁硬件 AdditiveBlending', () => {
  class StubGeo {}
  class StubMat {
    constructor(opts = {}) {
      Object.assign(this, opts);
    }
    dispose() {}
  }
  class StubObj {
    constructor() {
      this.children = [];
      this.visible = true;
    }
    add(c) { this.children.push(c); }
    remove() {}
  }
  class StubInstanced extends StubObj {
    constructor(g, m, c) {
      super();
      this.geometry = g;
      this.material = m;
      this.count = c;
    }
  }
  class StubMesh extends StubObj {
    constructor(g, m) {
      super();
      this.geometry = g;
      this.material = m;
    }
  }
  class StubVec2 { constructor(x = 0, y = 0) { this.x = x; this.y = y; } }
  class StubVec3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } }
  class StubVec4 { constructor(x = 0, y = 0, z = 0, w = 0) { this.x = x; this.y = y; this.z = z; this.w = w; } }
  class StubMat4 { makeScale() { return this; } }
  class StubColor {}

  const mockThree = {
    NormalBlending: 1,
    AdditiveBlending: 2,
    DoubleSide: 2,
    FrontSide: 0,
    BackSide: 1,
    GLSL3: '300 es',
    Group: StubObj,
    BoxGeometry: StubGeo,
    IcosahedronGeometry: StubGeo,
    CylinderGeometry: StubGeo,
    RingGeometry: StubGeo,
    MeshBasicMaterial: StubMat,
    RawShaderMaterial: StubMat,
    InstancedMesh: StubInstanced,
    Mesh: StubMesh,
    Vector2: StubVec2,
    Vector3: StubVec3,
    Vector4: StubVec4,
    Matrix4: StubMat4,
    Color: StubColor,
  };

  const iosProfile = detectRuntimeDeviceProfile({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile',
    maxTouchPoints: 5,
  });
  const desktopProfile = detectRuntimeDeviceProfile({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
  });

  // 1. SharedVfxPool 在 iOS/移动端即便传入 allowDesktopControlledAdditive 也严禁硬件 AdditiveBlending
  const pool = createSharedVfxPool({ seed: 42 });
  const mobileMounted = mountSharedVfxPoolToThree(mockThree, pool, null, {
    deviceProfile: iosProfile,
    allowDesktopControlledAdditive: true,
  });
  const allMobileMats = mobileMounted.rootGroup.children.map((c) => c.material).filter(Boolean);
  assert.ok(allMobileMats.length > 0);
  for (const m of allMobileMats) {
    assert.notEqual(m.blending, mockThree.AdditiveBlending, 'iOS/移动端 VFX 严禁硬件 AdditiveBlending');
  }
  mobileMounted.dispose();

  // 2. ThreeBoxRenderAdapter 在 iOS/移动端严禁硬件 AdditiveBlending，桌面默认受控允许
  const mobileLightMat = createBoxLightMaterial(mockThree, { deviceProfile: iosProfile });
  assert.equal(mobileLightMat.blending, mockThree.NormalBlending);
  assert.equal(mobileLightMat.premultipliedAlpha, true);

  const desktopLightMat = createBoxLightMaterial(mockThree, { deviceProfile: desktopProfile });
  assert.equal(desktopLightMat.blending, mockThree.AdditiveBlending);

  // 3. SimpleBloomPass 后效合成永远禁止硬件 AdditiveBlending
  assert.equal(SIMPLE_BLOOM_COMPOSITE_CONTRACT.usesHardwareAdditiveBlend, false);
  assert.equal(SIMPLE_BLOOM_COMPOSITE_CONTRACT.safeBlendMode.hardwareAdditiveForbidden, true);
});

test('PhaseK2-5: DeviceDispatchTools 全链路联动（InputManager / QualityPresetMatrix / 4 处减动效共享策略）', () => {
  const deckProfile = detectRuntimeDeviceProfile({
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) SteamOS',
    gamepadId: 'Valve Steam Deck Controller (Neptune)',
    prefersReducedMotion: true,
  });
  assert.equal(deckProfile.platformTier, PLATFORM_TIERS.STEAMDECK);

  // QualityPresetMatrix 直接消费 deviceProfile
  assert.equal(recommendQualityTier({ deviceProfile: deckProfile }), QUALITY_TIERS.MEDIUM);
  assert.equal(
    recommendQualityTier({
      deviceProfile: detectRuntimeDeviceProfile({
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile',
        hardwareConcurrency: 4,
      }),
      maxTextureSize: 4096,
    }),
    QUALITY_TIERS.LOW
  );

  // InputManager 复用 DeviceDispatchTools 判定 SteamDeck
  const inputMgr = createInputManager({ targetWindow: null });
  inputMgr.handleGamepadConnected({ index: 0, id: 'Valve Steam Deck Controller (Neptune)' });
  const gpList = inputMgr.getDiagnostics().connectedGamepads;
  assert.equal(gpList.length, 1);
  assert.equal(gpList[0].isSteamDeck, true);
  inputMgr.dispose();

  // 4 处减动效消费者共享同一 createReducedMotionPolicy
  const sharedPolicy = createReducedMotionPolicy(deckProfile);
  assert.equal(sharedPolicy.getState().enabled, true);

  const bloom = createSimpleBloomPass({ reducedMotionPolicy: sharedPolicy, enabled: true });
  assert.equal(bloom.getDiagnostics().prefersReducedMotion, true);
  bloom.dispose();

  const vfxPool = createSharedVfxPool({ reducedMotionPolicy: sharedPolicy });
  assert.equal(vfxPool.getStats().prefersReducedMotion, true);

  const mat = { userData: {}, needsUpdate: false };
  const weathering = applyWastelandMechWeathering(mat, { reducedMotionPolicy: sharedPolicy });
  weathering.triggerHitFlash(1.0);
  assert.ok(weathering.uniforms.uHitFlash.value <= 0.45);

  const safeArea = createSafeAreaLayoutAdapter({ targetWindow: null, targetDocument: null, reducedMotionPolicy: sharedPolicy });
  assert.equal(safeArea.getDiagnostics().prefersReducedMotion, true);
  assert.equal(safeArea.compute({ viewportWidth: 390, viewportHeight: 844 }).transitionDurationMs, 0);
  sharedPolicy.dispose();
});

test('PhaseK2-6: FTEngine v0.2.x 封版对齐与跨仓只读 FTCommonTools 0 KB 剥离终验', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[2-9]|[1-9]\d+)\.\d+\.\d+$/);
  const pipeline = createFtWorldRenderPipeline({ enableShadows: false });
  assert.equal(pipeline.getDiagnostics().pipelineVersion, pkg.version);
  pipeline.dispose();

  const { packageReleaseWebBundle } = await import(
    new URL(`file:///${path.join(COMMON_TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js').replace(/\\/g, '/')}`).href
  );
  const { auditReleaseBundle } = await import(
    new URL(`file:///${path.join(COMMON_TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js').replace(/\\/g, '/')}`).href
  );

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-k2-bundle-'));
  const srcRoot = path.join(tmpRoot, 'proj');
  const outRoot = path.join(tmpRoot, 'dist');
  try {
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'core'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'rendering', 'common'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'Plugins', 'rapier3d'), { recursive: true });
    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><html><body>ok</body></html>');

    for (const rel of [
      'core/NumericGuards.js',
      'core/DeviceDispatchTools.js',
      'core/GpuResourceLifecycleContract.js',
      'rendering/common/ComputeShaderTools.js',
      'rendering/common/ShaderLibTools.js',
      'rendering/common/GpuTextureAndBufferTools.js',
    ]) {
      fs.copyFileSync(path.join(ENGINE_ROOT, rel), path.join(srcRoot, 'FTEngine', rel));
    }
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'editor', 'AiDebugGizmosOverlay.js'),
      path.join(srcRoot, 'FTEngine', 'editor', 'AiDebugGizmosOverlay.js')
    );
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'Plugins', 'rapier3d', 'index.js'),
      path.join(srcRoot, 'FTEngine', 'Plugins', 'rapier3d', 'index.js')
    );

    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outRoot,
      engineRootDirectory: ENGINE_ROOT,
      commonToolsRootDirectory: COMMON_TOOLS_ROOT,
      shellConfig: {
        projectId: 'ftengine-k2-signoff',
        productName: 'FTEngine v0.2.2.0 Phase K2',
        appIdentifier: 'com.feitu.k2',
        version: '0.2.2.0',
        semverVersion: '0.2.2',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'FTEngine'],
      },
    });

    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'core', 'DeviceDispatchTools.js')), true);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'rendering', 'common', 'ShaderLibTools.js')), true);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor')), false);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'Plugins')), false);

    const audit = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `v0.2.2.0 正式包审计失败: ${JSON.stringify(audit.issues)}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
