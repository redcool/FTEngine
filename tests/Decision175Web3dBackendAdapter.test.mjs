// Decision175Web3dBackendAdapter.test.mjs — 决策 #175 Wave 1A 跨 Web 3D 框架抽象层、Three.js r155~r180 兼容驱动、Mock 驱动与零泄漏守门单测（<=260L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  FT_COLOR_SPACES, FT_MATERIAL_SIDES, FT_SHADOW_MAP_TYPES, FT_TEXTURE_FILTERS,
  FT_TEXTURE_FORMATS, FT_TEXTURE_TYPES, FT_TEXTURE_WRAPS, FT_TONE_MAPPINGS,
  FT_WEB3D_CONTRACT_VERSION, assertValidWeb3dBackendDriver, validateWeb3dBackendDriver,
  createBackendRegistry, createFtMockWeb3dDriver, createFtThreeBackendDriver,
  applyThreeRendererColorSpace, applyThreeTextureColorSpace,
} from '../backend-adapter/index.js';
import {
  buildThreeUsageBaselinePayload, runThreeUsageAudit, scanThreeUsage,
} from '../tools/audit-three-usage.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

/** 构造模拟 r155 / r170 / r180 Three.js 命名空间，验证各版本 Breaking Changes 兼容分支。 */
function createSimulatedThreeNamespace(revision) {
  const disposeLog = [];
  const makeDisposable = (kind) => ({
    disposed: false,
    dispose() { this.disposed = true; disposeLog.push(kind); },
  });
  class BaseRenderer {
    constructor(opts) {
      this.options = opts; this.shadowMap = { enabled: false, type: 0, autoUpdate: true }; this.outputColorSpace = '';
      if (revision < 165) this.useLegacyLights = true;
    }
    setPixelRatio(r) { this.pixelRatio = r; }
    setSize(w, h) { this.width = w; this.height = h; }
    dispose() { this.disposed = true; disposeLog.push('renderer'); }
  }
  const ns = {
    REVISION: String(revision),
    SRGBColorSpace: 'srgb', LinearSRGBColorSpace: 'srgb-linear', NoColorSpace: '',
    NoToneMapping: 0, LinearToneMapping: 1, ReinhardToneMapping: 2, CineonToneMapping: 3, ACESFilmicToneMapping: 4,
    BasicShadowMap: 0, PCFShadowMap: 1, PCFSoftShadowMap: 2, VSMShadowMap: 3,
    NearestFilter: 1003, LinearFilter: 1006, ClampToEdgeWrapping: 1001, RepeatWrapping: 1000,
    RGBAFormat: 1023, RedFormat: 1028, UnsignedByteType: 1009, HalfFloatType: 1016, UnsignedIntType: 1014,
    FrontSide: 0, BackSide: 1, DoubleSide: 2, GLSL3: '300 es',
    WebGLRenderer: BaseRenderer,
    DataTexture: class { constructor(d, w, h, f, t) { Object.assign(this, makeDisposable('data_tex'), { data: d, width: w, height: h, format: f, type: t, colorSpace: '' }); } },
    DataArrayTexture: class { constructor(d, w, h, dep) { Object.assign(this, makeDisposable('array_tex'), { data: d, width: w, height: h, depth: dep, colorSpace: '' }); } },
    CompressedTexture: class { constructor(m, w, h, f, t) { Object.assign(this, makeDisposable('comp_tex'), { mipmaps: m, width: w, height: h, format: f, type: t, colorSpace: '' }); } },
    DepthTexture: class { constructor(w, h) { Object.assign(this, makeDisposable('depth_tex'), { width: w, height: h }); } },
    WebGLRenderTarget: class { constructor(w, h, opts) { Object.assign(this, makeDisposable('rt'), { width: w, height: h, options: opts, texture: { colorSpace: '' }, depthTexture: opts.depthTexture || null }); } },
    ShaderMaterial: class { constructor(p) { Object.assign(this, makeDisposable('shader_mat'), p); } },
    MeshStandardMaterial: class { constructor(p) { Object.assign(this, makeDisposable('pbr_mat'), p); } },
    BufferAttribute: class { constructor(arr, itemSize, norm) { Object.assign(this, { array: arr, itemSize, normalized: norm }); } },
    BufferGeometry: class {
      constructor() { Object.assign(this, makeDisposable('geo'), { attributes: {}, index: null }); }
      setAttribute(k, v) { this.attributes[k] = v; }
      setIndex(i) { this.index = i; }
    },
    Mesh: class { constructor(g, m) { this.geometry = g; this.material = m; } },
    InstancedMesh: class { constructor(g, m, c) { Object.assign(this, makeDisposable('instanced'), { geometry: g, material: m, count: c }); } },
    Group: class { constructor() { this.children = []; } add(c) { this.children.push(c); } },
    PerspectiveCamera: class { constructor(fov, aspect, near, far) { Object.assign(this, { fov, aspect, near, far }); } },
    OrthographicCamera: class { constructor(l, r, t, b, near, far) { Object.assign(this, { left: l, right: r, top: t, bottom: b, near, far }); } },
    Vector2: class { constructor(x = 0, y = 0) { this.x = x; this.y = y; } },
    Vector3: class { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } },
    Vector4: class { constructor(x = 0, y = 0, z = 0, w = 1) { this.x = x; this.y = y; this.z = z; this.w = w; } },
    Matrix3: class { constructor() { this.elements = new Float32Array(9); } },
    Matrix4: class { constructor() { this.elements = new Float32Array(16); } },
    Quaternion: class { constructor(x = 0, y = 0, z = 0, w = 1) { Object.assign(this, { x, y, z, w }); } },
    Euler: class { constructor(x = 0, y = 0, z = 0, order = 'XYZ') { Object.assign(this, { x, y, z, order }); } },
    Box3: class { constructor(min, max) { this.min = min; this.max = max; } },
    Sphere: class { constructor(center, radius) { this.center = center; this.radius = radius; } },
    Ray: class { constructor(origin, direction) { this.origin = origin; this.direction = direction; } },
    Frustum: class { constructor() { this.planes = []; } },
    Color: class { constructor(v = 0xffffff) { this.value = v; } },
    __disposeLog: disposeLog,
  };
  if (revision >= 160) ns.AgXToneMapping = 6;
  if (revision >= 162) ns.NeutralToneMapping = 7;
  if (revision >= 180) ns.WebGPURenderer = class extends BaseRenderer { constructor(opts) { super(opts); this.isWebGPURenderer = true; } };
  return ns;
}

/** 同一套框架无关业务一致性套件，同时验证 Three.js 驱动（多版本）与零依赖 Mock 驱动行为一致。 */
function runSharedConformanceSuite(driver, shaderChunkStyle = 'modern') {
  const caps = assertValidWeb3dBackendDriver(driver);
  assert.equal(caps.contractVersion, FT_WEB3D_CONTRACT_VERSION);

  const renderer = driver.createRenderer({
    width: 1280, height: 720, pixelRatio: 1.5, outputColorSpace: FT_COLOR_SPACES.SRGB,
    toneMapping: FT_TONE_MAPPINGS.AGX, toneMappingExposure: 1.15,
    shadowMap: { enabled: true, type: FT_SHADOW_MAP_TYPES.PCF_SOFT },
  });
  assert.equal(driver.setOutputColorSpace(renderer, FT_COLOR_SPACES.LINEAR), FT_COLOR_SPACES.LINEAR);
  assert.equal(driver.setToneMapping(renderer, FT_TONE_MAPPINGS.ACES_FILMIC, 1.0), FT_TONE_MAPPINGS.ACES_FILMIC);
  assert.equal(driver.configureShadowMap(renderer, { enabled: true, type: FT_SHADOW_MAP_TYPES.PCF }), true);

  const dataTex = driver.createDataTexture({ data: new Uint8Array(16), width: 2, height: 2, format: FT_TEXTURE_FORMATS.RGBA, type: FT_TEXTURE_TYPES.UNSIGNED_BYTE, colorSpace: FT_COLOR_SPACES.SRGB });
  assert.equal(driver.setTextureColorSpace(dataTex, FT_COLOR_SPACES.LINEAR), FT_COLOR_SPACES.LINEAR);
  const arrTex = driver.createDataArrayTexture({ data: new Uint8Array(32), width: 2, height: 2, depth: 2 });
  const compTex = driver.createCompressedTexture({ mipmaps: [{ data: new Uint8Array(8), width: 2, height: 2 }], width: 2, height: 2 });
  const rt = driver.createRenderTarget({ width: 256, height: 256, count: 2, depthTexture: true, minFilter: FT_TEXTURE_FILTERS.LINEAR, wrapS: FT_TEXTURE_WRAPS.CLAMP_TO_EDGE });

  const shaderMat = driver.createShaderMaterial({ vertexShader: 'void main(){}', fragmentShader: 'void main(){}', glsl3: true, side: FT_MATERIAL_SIDES.DOUBLE });
  const pbrMat = driver.createPbrMaterial({ color: 0x336699, roughness: 0.4, metalness: 0.8 });
  driver.patchMaterialShader(pbrMat, {
    cacheKey: 'ft_d175_patch',
    uniforms: { uBoost: { value: 1.5 } },
    fragmentPatches: [{ anchor: 'colorspace_fragment', mode: 'before', code: 'gl_FragColor.rgb *= uBoost;' }],
  });
  const fragAnchor = shaderChunkStyle === 'legacy' ? '#include <encodings_fragment>' : '#include <colorspace_fragment>';
  const mockShader = { uniforms: {}, vertexShader: '#include <begin_vertex>', fragmentShader: `void main() { ${fragAnchor} }` };
  pbrMat.onBeforeCompile(mockShader, renderer);
  assert.equal(mockShader.uniforms.uBoost.value, 1.5);
  assert.equal(mockShader.fragmentShader.includes('gl_FragColor.rgb *= uBoost;'), true);

  const geo = driver.createBufferGeometry({ attributes: { position: { array: new Float32Array(9), itemSize: 3 } }, index: [0, 1, 2] });
  const mesh = driver.createMesh(geo, pbrMat, 'HeroRock');
  const inst = driver.createInstancedMesh(geo, shaderMat, 16, 'RockSwarm');
  const group = driver.createGroup('WorldRoot');
  const perspCam = driver.createPerspectiveCamera({ fov: 60, aspect: 1.77, near: 0.1, far: 1500 });
  const orthoCam = driver.createOrthographicCamera({ left: -20, right: 20, top: 20, bottom: -20 });
  assert.equal(mesh.name, 'HeroRock'); assert.equal(inst.count, 16); assert.equal(group.name, 'WorldRoot');
  assert.equal(perspCam.fov, 60); assert.equal(orthoCam.left, -20);

  const v3 = driver.math.createVec3(3, 4, 0);
  assert.equal(v3.x, 3);
  assert.ok(driver.math.createVec2(1, 2) && driver.math.createVec4(1, 2, 3, 4) && driver.math.createMat3() && driver.math.createMat4());
  assert.ok(driver.math.createQuat() && driver.math.createEuler() && driver.math.createBox3() && driver.math.createSphere() && driver.math.createRay() && driver.math.createFrustum() && driver.math.createColor(0xff0000));

  for (const res of [dataTex, arrTex, compTex, rt, shaderMat, pbrMat, geo, inst]) assert.equal(driver.disposeResource(res), true);
  assert.equal(driver.disposeRenderer(renderer), true);
  return { renderer, rt, caps };
}

test('D175-01: IFtWeb3dBackendDriver 契约校验与 FtWeb3dBackendRegistry 注册/切换/自动包装', () => {
  const invalid = validateWeb3dBackendDriver({ createRenderer() {} });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.missingMethods.length > 0 && invalid.missingMathMethods.length > 0);
  assert.throws(() => assertValidWeb3dBackendDriver({}), /不符合契约/);

  const registry = createBackendRegistry();
  const mockDriver = createFtMockWeb3dDriver();
  registry.registerBackendDriver('mock', mockDriver, { setActive: true });
  registry.registerBackendDriver('three-r170', () => createFtThreeBackendDriver(createSimulatedThreeNamespace(170)));
  assert.deepEqual(registry.listRegisteredBackendDrivers(), ['mock', 'three-r170']);
  assert.strictEqual(registry.getActiveBackendDriver(), mockDriver);

  const switched = registry.setActiveBackendDriver('three-r170');
  assert.equal(switched.capabilities().driverName, 'three');
  const wrapped = registry.createBackendAdapter(createSimulatedThreeNamespace(180));
  assert.equal(wrapped.capabilities().driverVersion, 'r180');
  assert.strictEqual(registry.createBackendAdapter(mockDriver), mockDriver);
  registry.resetBackendRegistry();
  assert.equal(registry.getActiveBackendDriver(), null);
  assert.equal(registry.createBackendAdapter(null, { fallbackToMock: true }).capabilities().driverName, 'mock');
});

test('D175-02: 双驱动一致性套件 — Three.js r155/r170/r180 兼容分支 + 零依赖 Mock 驱动 +0/+0 释放', () => {
  const ns155 = createSimulatedThreeNamespace(155);
  const res155 = runSharedConformanceSuite(createFtThreeBackendDriver(ns155), 'legacy');
  assert.equal(res155.caps.era, 'compat_r155_164');
  assert.equal(res155.renderer.useLegacyLights, false, 'r155 应关闭 useLegacyLights 启用物理光照');
  assert.equal(res155.rt.options.count, undefined, 'r155 不应强传 r162+ MRT count 选项');

  const ns170 = createSimulatedThreeNamespace(170);
  const res170 = runSharedConformanceSuite(createFtThreeBackendDriver(ns170), 'modern');
  assert.equal(res170.caps.era, 'modern_r165_174');
  assert.equal('useLegacyLights' in res170.renderer, false, 'r170+ 不得写入已移除的 useLegacyLights');
  assert.equal(res170.rt.options.count, 2, 'r170+ 应透传 MRT count');

  const ns180 = createSimulatedThreeNamespace(180);
  const driver180 = createFtThreeBackendDriver(ns180);
  const res180 = runSharedConformanceSuite(driver180, 'modern');
  assert.equal(res180.caps.supportsWebGpu, true, 'r180 WebGPURenderer 能力应正确上报');
  const gpuRenderer = driver180.createRenderer({ preferWebGpu: true });
  assert.equal(gpuRenderer.isWebGPURenderer, true);

  const legacyRenderer = {}, legacyTex = {};
  applyThreeRendererColorSpace(legacyRenderer, FT_COLOR_SPACES.SRGB, { sRGBEncoding: 3001, LinearEncoding: 3000 });
  applyThreeTextureColorSpace(legacyTex, FT_COLOR_SPACES.SRGB, { sRGBEncoding: 3001, LinearEncoding: 3000 });
  assert.equal(legacyRenderer.outputEncoding, 3001); assert.equal(legacyTex.encoding, 3001);

  // 零依赖 Mock 驱动跑完同一套件并验证资源台账严格归零（+0/+0）
  const mockDriver = createFtMockWeb3dDriver();
  runSharedConformanceSuite(mockDriver, 'modern');
  const ledger = mockDriver.getResourceLedger();
  assert.ok(ledger.created >= 10 && ledger.disposed === ledger.created && ledger.active === 0, `Mock 资源应严格归零: ${JSON.stringify(ledger)}`);
});

test('D175-03: audit-three-usage.mjs 现网基线 PASS + 精准拦截新增裸 from three / THREE.* 泄漏', () => {
  const liveAudit = runThreeUsageAudit({ engineRoot: ENGINE_ROOT });
  assert.equal(liveAudit.passed, true, `现网基线应零越界: ${liveAudit.violations.join('; ')}`);

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-audit-three-'));
  try {
    fs.mkdirSync(path.join(tempDir, 'backend-adapter', 'three-driver'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'rendering'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'tools'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'backend-adapter', 'three-driver', 'OkDriver.js'), "import * as THREE from 'three';\nexport const x = new THREE.Vector3();\n");
    fs.writeFileSync(path.join(tempDir, 'rendering', 'LegacyLegacy.js'), 'export const a = THREE.Vector3;\nexport const b = THREE.Matrix4;\n');
    fs.writeFileSync(path.join(tempDir, 'rendering', 'CommentOnly.js'), '// 说明：旧代码曾使用 THREE.GLSL3\nexport const ok = 1;\n');
    const baselinePath = path.join(tempDir, 'tools', 'baseline.json');
    fs.writeFileSync(baselinePath, JSON.stringify(buildThreeUsageBaselinePayload(scanThreeUsage({ engineRoot: tempDir })), null, 2));

    assert.equal(runThreeUsageAudit({ engineRoot: tempDir, baselinePath }).passed, true);

    // 减少引用应 PASS 并记入 improvedFiles
    fs.writeFileSync(path.join(tempDir, 'rendering', 'LegacyLegacy.js'), 'export const a = THREE.Vector3;\n');
    const reduced = runThreeUsageAudit({ engineRoot: tempDir, baselinePath });
    assert.equal(reduced.passed, true);
    assert.equal(reduced.improvedFiles.length, 1);

    // 新增越界裸 import 与 THREE.* 必须非零退出码拦截
    fs.writeFileSync(path.join(tempDir, 'rendering', 'NewLeak.js'), "import * as T from 'three';\nexport const v = THREE.Color;\n");
    const leaked = runThreeUsageAudit({ engineRoot: tempDir, baselinePath });
    assert.equal(leaked.passed, false);
    assert.ok(leaked.violations.some((msg) => msg.includes('NEW_THREE_LEAK') && msg.includes('NewLeak.js')));

    const cliFail = spawnSync(process.execPath, [path.join(ENGINE_ROOT, 'tools', 'audit-three-usage.mjs'), `--root=${tempDir}`, `--baseline=${baselinePath}`], { encoding: 'utf8' });
    assert.notEqual(cliFail.status, 0, '越界泄漏必须返回非零退出码');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('D175-04: 行预算、零 DOM/Three 隔离、0 空 catch、0 盘符与 0 动态 HTML 卫生门禁', () => {
  const budgets = [
    ['backend-adapter/FtWeb3dBackendContract.js', 240],
    ['backend-adapter/FtWeb3dBackendRegistry.js', 180],
    ['backend-adapter/FtMockMathPrimitives.js', 100],
    ['backend-adapter/FtMockWeb3dDriver.js', 200],
    ['backend-adapter/three-driver/FtThreeCompatShim.js', 240],
    ['backend-adapter/three-driver/FtThreeBackendDriver.js', 300],
    ['tools/audit-three-usage.mjs', 220],
    ['tests/Decision175Web3dBackendAdapter.test.mjs', 260],
  ];
  for (const [relPath, maxLines] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, relPath), 'utf8');
    const lines = src.trimEnd().split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${relPath} 行数 ${lines} 超出预算 ${maxLines}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${relPath} 禁止空 catch`);
    assert.equal(/(?:[A-Z]:\\Users\\|[A-Z]:\\Works\\|H:\\aiworks)/i.test(src), false, `${relPath} 禁止硬编码盘符`);
    assert.equal(/\.innerHTML\s*=/.test(src), false, `${relPath} 禁止动态 .innerHTML`);
    if (relPath.startsWith('backend-adapter/')) {
      assert.equal(/\b(?:document|window)\./.test(src), false, `${relPath} L1 禁止访问 DOM`);
      assert.equal(/\bfrom\s+['"]three/.test(src), false, `${relPath} 禁止静态强绑 from 'three'`);
    }
  }
});
