// NightAuditR3SealingFixes.test.mjs — 决策 #64 夜班 R3 终极收官（FTEngine v0.3.5.0 · T-20261214-003）全量封版回归单测。
// 逐条锁定 R3-DEF-01..06（2 P1 + 4 P2）：
//   1. R3-DEF-01: world/save-system/ 与 animation/state-machine/ 主体迁入子目录纯向下导出（零 ../）+ 顶层兼容壳；
//   2. R3-DEF-02: Ktx2RuntimeTranscoder 源 vkFormat 同构守门 + 只读实测 SharedAssets 全部 35 张 .ktx2 四档能力矩阵；
//   3. R3-DEF-03: ThreePostProcessComposer 过渡期保护外部 shared_assets_ktx2 LUT 防程序化覆写；
//   4. R3-DEF-04: BoxScanVolume.update() 返状态且脉冲结束自动收环（mesh.visible === false）；
//   5. R3-DEF-05: 4 项 GPU Mounter 懒启用叠加 originAccumX/Y/Z；
//   6. R3-DEF-06: ShellFur & SSPR Mounter setEnabled(false) 调 teardownGpu() 真释放（4 轮启停 +0/+0）+ v0.3.5.0 对齐。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as SaveSub from '../world/save-system/index.js';
import * as SaveTop from '../world/SaveSystem.js';
import * as WorldDomain from '../world/index.js';
import * as FsmSub from '../animation/state-machine/index.js';
import * as FsmTop from '../animation/AnimationStateMachine.js';
import * as AnimDomain from '../animation/index.js';
import {
  GPU_TEXTURE_FORMATS,
  createKtx2RuntimeTranscoder,
  parseKtx2HeaderAndMetadata,
  resolveAstcBlockFromVkFormat,
} from '../rendering/pbr/Ktx2RuntimeTranscoder.js';
import { createThreePostProcessComposer } from '../rendering/post-process/ThreePostProcessComposer.js';
import {
  COLOR_GRADING_LUT_PRESETS,
  createToneMappingController,
} from '../rendering/post-process/ToneMapping.js';
import { createBoxScanVolume } from '../rendering/box-render/BoxScanVolume.js';
import { mountBoxCloudShadowToThree, mountBoxScanToThree } from '../rendering/box-render/ThreeBoxEffectMounters.js';
import { mountOceanWaterToThree } from '../rendering/water/ThreeOceanWaterMounter.js';
import { mountFoliageWindToThree } from '../rendering/foliage/ThreeFoliageWindMounter.js';
import { mountShellFurToThree } from '../rendering/foliage/ThreeShellFurMounter.js';
import { mountSsprReflectionToThree } from '../rendering/reflections/ThreeSsprMounter.js';
import { QUALITY_TIERS } from '../quality/QualityContracts.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');
const SHARED_ASSETS_KTX2 = path.join(WORKSPACE_ROOT, 'SharedAssets', 'textures-ktx2');

function countLines(relPath) {
  return fs.readFileSync(path.join(ENGINE_ROOT, relPath), 'utf8').split(/\r?\n/).length;
}

function createTrackedMockThree() {
  let geoAlive = 0;
  let matAlive = 0;
  let texAlive = 0;

  class Vec2 { constructor(x = 0, y = 0) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; return this; } }
  class Vec3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    normalize() { const l = Math.hypot(this.x, this.y, this.z) || 1; this.x /= l; this.y /= l; this.z /= l; return this; }
  }
  class Vec4 { constructor(x = 0, y = 0, z = 0, w = 0) { this.x = x; this.y = y; this.z = z; this.w = w; } set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; } }
  class Color { constructor(h) { this.hex = h; } }
  class Matrix4 {}
  class Quaternion { setFromUnitVectors() { return this; } }
  class Object3D {
    constructor() { this.position = new Vec3(); this.rotation = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } }; this.scale = new Vec3(1, 1, 1); this.matrix = new Matrix4(); }
    updateMatrix() {}
  }
  class BufferAttribute { constructor(arr, s) { this.array = arr; this.itemSize = s; } }
  class Geo {
    constructor() { geoAlive += 1; this.disposed = false; this.attributes = { position: { array: new Float32Array(24) } }; }
    rotateX() {}
    setAttribute(k, a) { this.attributes[k] = a; }
    setIndex() {}
    dispose() { if (!this.disposed) { this.disposed = true; geoAlive -= 1; } }
  }
  class Mat {
    constructor(o = {}) { matAlive += 1; this.disposed = false; Object.assign(this, o); }
    dispose() { if (!this.disposed) { this.disposed = true; matAlive -= 1; } }
  }
  class Tex {
    constructor(data, w, h) { texAlive += 1; this.disposed = false; this.image = { data, width: w, height: h }; this.needsUpdate = false; }
    dispose() { if (!this.disposed) { this.disposed = true; texAlive -= 1; } }
  }
  class RT {
    constructor(w, h) {
      this.width = w; this.height = h;
      this.viewport = new Vec4(0, 0, w, h); this.scissor = new Vec4(0, 0, w, h); this.scissorTest = false;
      this.texture = new Tex(null, w, h); this.depthTexture = null;
    }
    dispose() { this.texture.dispose(); this.depthTexture?.dispose?.(); }
  }
  class Mesh {
    constructor(g, m) { this.geometry = g; this.material = m; this.position = new Vec3(); this.rotation = { x: 0, y: 0, z: 0 }; this.quaternion = new Quaternion(); this.visible = true; }
    dispose() {}
  }
  class InstancedMesh extends Mesh {
    constructor(g, m, c) { super(g, m); this.count = c; this.instanceMatrix = { needsUpdate: false }; }
    setMatrixAt() {}
  }
  class Group {
    constructor() { this.children = []; this.position = new Vec3(); }
    add(c) { this.children.push(c); }
    remove(c) { this.children = this.children.filter((x) => x !== c); }
  }

  const THREE = {
    GLSL3: '300 es', RGBAFormat: 1023, UnsignedByteType: 1009, DepthFormat: 1026, UnsignedIntType: 1012,
    LinearFilter: 1006, NearestFilter: 1003, ClampToEdgeWrapping: 1001, RepeatWrapping: 1000,
    FrontSide: 0, DoubleSide: 2, NoBlending: 0, NormalBlending: 1,
    Vector2: Vec2, Vector3: Vec3, Vector4: Vec4, Color, Matrix4, Quaternion, Object3D,
    BufferAttribute, BufferGeometry: Geo, PlaneGeometry: Geo, SphereGeometry: Geo,
    ShaderMaterial: Mat, DataTexture: Tex, DataArrayTexture: Tex, DepthTexture: Tex,
    WebGLRenderTarget: RT, Mesh, InstancedMesh, Group, Scene: Group,
    OrthographicCamera: class {},
  };

  const renderer = {
    info: { autoReset: true, render: { calls: 10, triangles: 500 } },
    getPixelRatio: () => 1,
    setRenderTarget() {},
    setViewport() {},
    setScissor() {},
    setScissorTest() {},
    clear() {},
    render() {},
  };

  return {
    THREE,
    renderer,
    getAliveCounts: () => ({ geoAlive, matAlive, texAlive }),
  };
}

test('R3-DEF-01 [P1]: world/save-system 与 animation/state-machine 主体归位子目录 + 0 ../ + 顶层兼容', async () => {
  // 子域直接解构主工厂，且子域入口 0 向上 ../ 引用
  assert.equal(typeof SaveSub.createSaveSystem, 'function');
  assert.equal(SaveSub.createSaveSystem, SaveTop.createSaveSystem);
  assert.equal(SaveSub.createSaveSystem, WorldDomain.createSaveSystem);

  assert.equal(typeof FsmSub.createAnimationStateMachine, 'function');
  assert.equal(FsmSub.createAnimationStateMachine, FsmTop.createAnimationStateMachine);
  assert.equal(FsmSub.createAnimationStateMachine, AnimDomain.createAnimationStateMachine);

  const saveIdxSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'world/save-system/index.js'), 'utf8');
  const fsmIdxSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'animation/state-machine/index.js'), 'utf8');
  assert.doesNotMatch(saveIdxSrc, /from\s+['"]\.\.\//);
  assert.doesNotMatch(fsmIdxSrc, /from\s+['"]\.\.\//);

  // 实测功能闭环
  const saveSys = SaveSub.createSaveSystem({ namespace: 'r3_seal' });
  await saveSys.saveSlot('slot_0', { hp: 99 });
  const loaded = await saveSys.loadSlot('slot_0');
  assert.equal(loaded.data.hp, 99);

  const fsm = FsmSub.createAnimationStateMachine({ initialState: 'IDLE', states: [{ id: 'IDLE', clip: 'idle', duration: 1 }] });
  const slot = FsmSub.createAnimationStateMachineOutSlot();
  fsm.evaluate(0.016, slot);
  assert.equal(slot.stateId, 'IDLE');
});

test('R3-DEF-02 [P1]: Ktx2RuntimeTranscoder 源 vkFormat 同构守门 + 只读实测 SharedAssets 35 张 .ktx2 全矩阵', async () => {
  const ktxFiles = [];
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile() && ent.name.endsWith('.ktx2')) ktxFiles.push(p);
    }
  }
  walk(SHARED_ASSETS_KTX2);
  assert.ok(ktxFiles.length >= 35, `预期至少 35 张 SharedAssets .ktx2，实得 ${ktxFiles.length}`);

  const defaultTc = createKtx2RuntimeTranscoder();
  const pcTc = createKtx2RuntimeTranscoder({ capabilities: { bc7: true, bc5: true, astc: false, etc2: false } });
  const mobileTc = createKtx2RuntimeTranscoder({ capabilities: { bc7: false, bc5: false, astc: true, etc2: true } });
  const rgbaTc = createKtx2RuntimeTranscoder({ capabilities: { bc7: false, bc5: false, astc: false, etc2: false } });

  let lutCount = 0;
  let nativeAstcCount = 0;

  for (const file of ktxFiles) {
    const bytes = new Uint8Array(fs.readFileSync(file));
    const parsed = parseKtx2HeaderAndMetadata(bytes);
    const nativeAstc = resolveAstcBlockFromVkFormat(parsed.vkFormat);

    // 规则 A：4/4 非压缩 RGBA8 LUT (vkFormat=37/43) 在所有能力档位均不得截断或标压缩
    if (parsed.vkFormat === 37 || parsed.vkFormat === 43) {
      lutCount += 1;
      for (const tc of [defaultTc, pcTc, mobileTc, rgbaTc]) {
        const res = await tc.transcodeKtx2(bytes);
        assert.equal(res.isBlockCompressed, false, `${path.basename(file)} 不可误标为块压缩`);
        assert.equal(res.targetFormat, GPU_TEXTURE_FORMATS.RGBA8_UNORM);
        const expectedFull = parsed.pixelWidth * parsed.pixelHeight * 4 * parsed.layerCount;
        assert.equal(res.levels[0].data.byteLength, expectedFull, `${path.basename(file)} RGBA8 字节数不得截断`);
      }
    }

    // 规则 B：原生 ASTC 资产在 PC (bc7:true, astc:false) 严禁误拷入 BC7 缓冲
    if (nativeAstc) {
      nativeAstcCount += 1;
      const pcRes = await pcTc.transcodeKtx2(bytes);
      assert.equal(pcRes.isBlockCompressed, false, `${path.basename(file)} 原生 ASTC 在 PC 无 WASM 不可伪装 BC7`);
      assert.equal(pcRes.sourceFormatMismatch, true);
      assert.equal(pcRes.targetFormat, GPU_TEXTURE_FORMATS.RGBA8_UNORM);

      // 移动端 ASTC 匹配同构块尺寸时允许原生直通压缩
      const mobRes = await mobileTc.transcodeKtx2(bytes, { preferredAstcBlock: nativeAstc });
      if (mobRes.targetFormat.includes('astc') && mobRes.targetFormat.includes(nativeAstc)) {
        assert.equal(mobRes.isBlockCompressed, true);
        assert.equal(mobRes.sourceFormatMismatch, false);
      }
    }
  }

  assert.ok(lutCount >= 4, `预期至少 4 张 RGBA8 LUT，实测 ${lutCount}`);
  assert.ok(nativeAstcCount >= 9, `预期至少 9 张原生 ASTC，实测 ${nativeAstcCount}`);
});

test('R3-DEF-03 [P2]: ThreePostProcessComposer 过渡期保护外部 shared_assets_ktx2 LUT 防程序化覆写', () => {
  const { THREE, renderer } = createTrackedMockThree();
  const toneMapping = createToneMappingController({ initialPreset: 'steel_village_dawn' });
  const composer = createThreePostProcessComposer({
    THREE, renderer, maxWidth: 640, maxHeight: 360, toneMapping,
  });

  const scene = {};
  const cam = { near: 0.1, far: 100 };
  composer.render(scene, cam);

  // 触发 0.4s 平滑切舞台过渡 + 加载外部 shared_assets_ktx2 LUT（写入独特特征字节 0xA5）
  toneMapping.transitionLutPreset(COLOR_GRADING_LUT_PRESETS.WASTELAND_DUSK_BATTLE.id, 0.4);
  const ktxSentinel = new Uint8Array(256 * 16 * 4).fill(0xa5);
  composer.setLutData(ktxSentinel, 'shared_assets_ktx2', null, COLOR_GRADING_LUT_PRESETS.WASTELAND_DUSK_BATTLE.id);
  const uploadsAfterKtx = composer.getDiagnostics().lutUploadCount;

  // 连续推进 10 帧过渡（toneLut.key 帧帧变化），绝不得用程序化 LUT 覆写 KTX2 贴图
  for (let i = 0; i < 10; i += 1) {
    toneMapping.update(0.05);
    composer.render(scene, cam);
  }
  assert.equal(composer.getDiagnostics().lutUploadCount, uploadsAfterKtx, '过渡期不得触发程序化覆写');
  assert.equal(composer.activeLutSource, 'shared_assets_ktx2');

  // 切换到另一个全新预设且未加载新 KTX2 时，正常回退刷新
  toneMapping.transitionLutPreset(COLOR_GRADING_LUT_PRESETS.BAIHE_ACID_MIST.id, 0);
  composer.render(scene, cam);
  assert.ok(composer.getDiagnostics().lutUploadCount > uploadsAfterKtx);
  composer.dispose();
});

test('R3-DEF-04 [P2]: BoxScanVolume.update() 返状态且脉冲结束自动收环（mesh.visible === false）', () => {
  const { THREE } = createTrackedMockThree();
  const scene = new THREE.Scene();
  const scanVol = createBoxScanVolume({ maxRadius: 10, expansionSpeed: 20 });
  const scanMount = mountBoxScanToThree({ THREE, scene, boxScanVolume: scanVol, maxRadius: 10 });

  scanMount.triggerPulse([0, 0.1, 0]);
  const mid = scanMount.update(0.2);
  assert.equal(mid.drawCalls, 1);
  assert.equal(scanMount.mesh.visible, true);

  // 脉冲越过 maxRadius 结束，mesh.visible 必须自动归 false 收环
  const end = scanMount.update(1.0);
  assert.equal(end.drawCalls, 0);
  assert.equal(scanMount.mesh.visible, false, '脉冲结束后不得残留静止青环');
  scanMount.dispose();
});

test('R3-DEF-05 [P2]: 4 项 GPU Mounter 懒启用叠加 originAccumX/Y/Z 零偏移', () => {
  const { THREE } = createTrackedMockThree();
  const scene = new THREE.Scene();

  const ocean = mountOceanWaterToThree({ THREE, scene, enabled: false, position: [1, 2, 3] });
  const cloud = mountBoxCloudShadowToThree({ THREE, scene, enabled: false, position: [1, 2, 3] });
  const scan = mountBoxScanToThree({ THREE, scene, enabled: false, position: [1, 2, 3] });
  const grass = mountFoliageWindToThree({ THREE, scene, enabled: false, position: [1, 2, 3], instanceCount: 16 });

  for (const m of [ocean, cloud, scan, grass]) {
    m.applyOriginShift(100, -5, -80);
    m.setEnabled(true);
    assert.equal(m.mesh.position.x, 101);
    assert.equal(m.mesh.position.y, -3);
    assert.equal(m.mesh.position.z, -77);
    m.dispose();
  }
});

test('R3-DEF-06 [P2] & v0.3.5.0: ShellFur & SSPR 停用真释放（4 轮启停 +0/+0）+ 规模护栏与版本对齐', () => {
  const { THREE, getAliveCounts } = createTrackedMockThree();
  const scene = new THREE.Scene();

  const fur = mountShellFurToThree({ THREE, scene, enabled: true, qualityTier: QUALITY_TIERS.HIGH });
  const sspr = mountSsprReflectionToThree({ THREE, scene, enabled: true, backend: 'webgl2' });

  for (let r = 0; r < 4; r += 1) {
    fur.setEnabled(false);
    sspr.setEnabled(false);
    assert.equal(fur.getDiagnostics().mounted, false);
    assert.equal(fur.getMemoryBytes(), 0);
    assert.equal(sspr.getDiagnostics().mounted, false);
    assert.equal(sspr.getMemoryBytes(), 0);
    assert.deepEqual(getAliveCounts(), { geoAlive: 0, matAlive: 0, texAlive: 0 }, 'setEnabled(false) 必须真实释放 GPU 资源');

    fur.setEnabled(true);
    sspr.setEnabled(true);
    assert.equal(fur.getDiagnostics().mounted, true);
    assert.equal(sspr.getDiagnostics().mounted, true);
  }
  fur.dispose();
  sspr.dispose();
  assert.deepEqual(getAliveCounts(), { geoAlive: 0, matAlive: 0, texAlive: 0 });

  assert.ok(countLines('rendering/post-process/ThreePostProcessComposer.js') <= 500);
  assert.ok(countLines('world/save-system/SaveSystem.js') <= 450);
  assert.ok(countLines('animation/state-machine/AnimationStateMachine.js') <= 450);

  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  const [maj, min, pat] = String(pkg.version || '').split('.').map(Number);
  assert.ok(maj > 0 || min > 3 || (min === 3 && pat >= 5), `Expected version >= 0.3.5.0, got ${pkg.version}`);
  assert.equal(PIPELINE_VERSION, pkg.version);
});
