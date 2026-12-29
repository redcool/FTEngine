// NightAuditR1Fixes.test.mjs — 决策 #64 夜班全员会诊 R1 修复 Wave 1（FTEngine v0.3.2.0）全量量化验证单测
// 覆盖 7 项核心 P0（R1-DEF-01~07）+ 8 项 P1/P2（R1-DEF-10/11/12/13/14/15/16/19）+ 4 枚真实 SharedAssets KTX2 LUT 真解压校验。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createFtWorldRenderPipeline } from '../index.js';
import { COMMERCIAL_MODES, createAssetManager, createEngineEventBus } from '../core/index.js';
import { disposeAssetResource } from '../core/asset-manager/AssetResourceDisposer.js';
import {
  createKtx2RuntimeTranscoder,
  parseKtx2HeaderAndMetadata,
} from '../rendering/pbr/Ktx2RuntimeTranscoder.js';
const KTX2_SUPERCOMPRESSION = { NONE: 0, BASIS_LZ: 1, ZSTD: 2, ZLIB: 3 };
import { inflateZlibSync, unpackKtx2LevelPayload } from '../rendering/pbr/Ktx2ZlibInflateUnit.js';
import {
  COLOR_GRADING_LUT_PRESETS,
  createToneMappingController,
  resolveColorGradingLutResource,
} from '../rendering/post-process/ToneMapping.js';
import { createThreePostProcessComposer } from '../rendering/post-process/ThreePostProcessComposer.js';
import {
  SPLAT_CHANNEL_SEMANTICS,
  createThreeTerrainAndWaterAdapter,
} from '../rendering/terrain/index.js';
import {
  TRAIL_MODES,
  createTrailPool,
  createTrailRenderer,
  mountTrailPoolToThree,
} from '../rendering/vfx/index.js';
import { createSdfTextRenderer } from '../ui/SdfTextRenderer.js';
import { createLocalizationManager } from '../ui/LocalizationManager.js';
import { createExplorerLanternLightRig } from '../animation/character-camera-rig/ExplorerLanternLightRig.js';
import {
  applyStateMachineOutputToClipPlayer,
  applyStateMachineOutputToMechAnimator,
  createAnimationStateMachine,
} from '../animation/AnimationStateMachine.js';
import { CONDITION_OPS, selectBestTransition } from '../animation/state-machine/index.js';
import { createSaveSystem } from '../world/SaveSystem.js';
import { normalizeSaveSchemaVersion } from '../world/save-system/index.js';
import {
  createCameraImpulseRig,
  createHitstopController,
  createSoulsCameraRig,
} from '../world/camera/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');

function createMockThree() {
  let nextTexId = 1;
  let nextGeoId = 1;
  class Vector2 {
    constructor(x = 0, y = 0) { this.x = x; this.y = y; }
    set(x, y) { this.x = x; this.y = y; return this; }
  }
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  }
  class Color {
    constructor(v = 0) { this.v = v; this.r = 1; this.g = 1; this.b = 1; }
    setHex(h) { this.v = h; return this; }
    setRGB(r, g, b) { this.r = r; this.g = g; this.b = b; return this; }
    set(v) { this.v = v; return this; }
  }
  class BufferAttribute {
    constructor(array, itemSize) {
      this.array = array;
      this.itemSize = itemSize;
      this.count = Math.floor(array.length / itemSize);
      this.needsUpdate = false;
    }
    setUsage() { return this; }
  }
  class BufferGeometry {
    constructor() {
      this.id = nextGeoId++;
      this.attributes = {};
      this.index = null;
      this.drawRange = { start: 0, count: 0 };
      this.disposed = false;
    }
    setAttribute(name, attr) { this.attributes[name] = attr; return this; }
    setIndex(attr) { this.index = attr; return this; }
    setDrawRange(start, count) { this.drawRange = { start, count }; }
    computeVertexNormals() {}
    dispose() { this.disposed = true; }
  }
  class PlaneGeometry extends BufferGeometry {
    constructor(w, h, segW = 1, segH = 1) {
      super();
      const count = (segW + 1) * (segH + 1);
      this.attributes.position = new BufferAttribute(new Float32Array(count * 3), 3);
      this.attributes.uv = new BufferAttribute(new Float32Array(count * 2), 2);
    }
    rotateX() { return this; }
  }
  class DataTexture {
    constructor(data, w, h, format, type) {
      this.id = nextTexId++;
      this.image = { data, width: w, height: h };
      this.format = format;
      this.type = type;
      this.needsUpdate = false;
      this.disposed = false;
    }
    dispose() { this.disposed = true; }
  }
  class WebGLRenderTarget {
    constructor(w, h, opts = {}) {
      this.width = w;
      this.height = h;
      this.texture = new DataTexture(null, w, h, opts.format, opts.type);
      this.disposed = false;
    }
    dispose() { this.disposed = true; this.texture.dispose(); }
  }
  class ShaderMaterial {
    constructor(opts = {}) {
      this.uniforms = opts.uniforms || {};
      this.vertexShader = opts.vertexShader || '';
      this.fragmentShader = opts.fragmentShader || '';
      this.transparent = Boolean(opts.transparent);
      this.depthTest = opts.depthTest ?? true;
      this.depthWrite = opts.depthWrite ?? true;
      this.blending = opts.blending ?? 1;
      this.disposed = false;
    }
    dispose() { this.disposed = true; }
  }
  class MeshStandardMaterial {
    constructor(opts = {}) { Object.assign(this, opts); this.disposed = false; }
    dispose() { this.disposed = true; }
  }
  class Mesh {
    constructor(geometry, material) {
      this.geometry = geometry;
      this.material = material;
      this.position = new Vector3();
      this.rotation = new Vector3();
      this.scale = new Vector3(1, 1, 1);
      this.visible = true;
      this.renderOrder = 0;
      this.frustumCulled = true;
    }
  }
  class Group {
    constructor() {
      this.children = [];
      this.position = new Vector3();
      this.rotation = new Vector3();
      this.visible = true;
    }
    add(c) { this.children.push(c); }
    remove(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); }
  }
  class Scene extends Group {}
  class OrthographicCamera {
    constructor() { this.position = new Vector3(); }
  }
  return {
    Vector2, Vector3, Color, BufferAttribute, BufferGeometry, PlaneGeometry,
    DataTexture, WebGLRenderTarget, ShaderMaterial, MeshStandardMaterial, Mesh, Group, Scene, OrthographicCamera,
    RGBAFormat: 1023, RedFormat: 1028, UnsignedByteType: 1009, HalfFloatType: 1016,
    LinearFilter: 1006, NearestFilter: 1003, ClampToEdgeWrapping: 1001, RepeatWrapping: 1000,
    DoubleSide: 2, FrontSide: 0, BackSide: 1, NormalBlending: 1, CustomBlending: 5,
    AddEquation: 100, OneFactor: 201, OneMinusSrcAlphaFactor: 205, DynamicDrawUsage: 35048,
    NoColorSpace: '',
  };
}

// 1. R1-DEF-01: 纯 JS ZLIB 真解压 + 4 枚真实 SharedAssets .ktx2 LUT 真解 + sc=1/2 诚实降级
test('R1-DEF-01: real SharedAssets ZLIB KTX2 LUTs inflate into non-gray color ramps & invalid/Basis fallback honestly', async () => {
  const lutDir = path.join(WORKSPACE_ROOT, 'SharedAssets', 'textures-ktx2', 'luts');
  const lutFiles = [
    ['neutral', 'lut_neutral_256x16.ktx2'],
    ['steelbone_morning', 'lut_steelbone_morning_256x16.ktx2'],
    ['wasteland_dusk_battle', 'lut_wasteland_dusk_battle_256x16.ktx2'],
    ['baihe_acid_mist', 'lut_baihe_acid_mist_256x16.ktx2'],
  ];
  const transcoder = createKtx2RuntimeTranscoder();

  for (const [presetName, fileName] of lutFiles) {
    const fullPath = path.join(lutDir, fileName);
    assert.equal(fs.existsSync(fullPath), true, `Missing SharedAssets LUT: ${fullPath}`);
    const bytes = new Uint8Array(fs.readFileSync(fullPath));
    const parsed = parseKtx2HeaderAndMetadata(bytes);
    assert.equal(parsed.supercompressionScheme, KTX2_SUPERCOMPRESSION.ZLIB);
    assert.equal(parsed.pixelWidth, 256);
    assert.equal(parsed.pixelHeight, 16);

    const lv0 = parsed.levels[0];
    const rawSlice = bytes.subarray(lv0.byteOffset, lv0.byteOffset + lv0.byteLength);
    const unpacked = unpackKtx2LevelPayload(rawSlice, parsed, lv0.uncompressedByteLength);
    assert.equal(unpacked.ok, true, `${fileName} ZLIB inflate must succeed: ${unpacked.error}`);
    assert.equal(unpacked.bytes.byteLength, 256 * 16 * 4);

    // 通过 ToneMapping.resolveColorGradingLutResource 完整路径解码
    const lutRes = await resolveColorGradingLutResource(presetName, {
      mode: 'default',
      fetcher: async () => ({ ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }),
    });
    assert.equal(lutRes.source, 'shared_assets_ktx2', `${fileName} must decode as shared_assets_ktx2`);
    assert.equal(lutRes.data.byteLength, 256 * 16 * 4);
    assert.equal(lutRes.networkFetched, true);

    // 校验不是纯灰常数 (180,176,168,255)：暗端与亮端必须有明显色阶方差
    const rDark = lutRes.data[0];
    const lastOffset = (15 * 256 + 255) * 4;
    const rBright = lutRes.data[lastOffset];
    assert.ok(rBright - rDark > 120, `${fileName} must preserve real color ramp (dark=${rDark}, bright=${rBright})`);

    // 同步校验 createKtx2RuntimeTranscoder.transcodeKtx2 对 ZLIB 真实解压不返回假常数灰
    const tc = await transcoder.transcodeKtx2(bytes, { forceFallbackRgba8: true });
    assert.equal(tc.isBlockCompressed, false);
    assert.equal(tc.unpackedSupercompression, true);
    assert.equal(tc.levels[0].data.byteLength, 256 * 16 * 4);
    assert.ok(tc.levels[0].data[lastOffset] - tc.levels[0].data[0] > 120);
  }

  // 损坏的 ZLIB KTX2 必须诚实回退到 procedural_fallback
  const badBytes = new Uint8Array(fs.readFileSync(path.join(lutDir, 'lut_neutral_256x16.ktx2')));
  badBytes[badBytes.length - 10] ^= 0xff;
  badBytes[badBytes.length - 20] ^= 0xaa;
  const badLut = await resolveColorGradingLutResource('neutral', {
    mode: 'default',
    fetcher: async () => ({ ok: true, arrayBuffer: async () => badBytes.buffer.slice(badBytes.byteOffset, badBytes.byteOffset + badBytes.byteLength) }),
  });
  assert.equal(badLut.source, 'procedural_fallback');

  // sc=1 (BasisLZ) 且 vkFormat=0 无 WASM 解码器时，绝不撒谎声称 isBlockCompressed=true
  const fakeBasis = new Uint8Array(128);
  fakeBasis.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const dv = new DataView(fakeBasis.buffer);
  dv.setUint32(12, 0, true); // vkFormat=0 (Basis/UASTC)
  dv.setUint32(20, 64, true); // w
  dv.setUint32(24, 64, true); // h
  dv.setUint32(40, 1, true); // levelCount=1
  dv.setUint32(44, KTX2_SUPERCOMPRESSION.BASIS_LZ, true);
  dv.setBigUint64(80, 104n, true);
  dv.setBigUint64(88, 16n, true);
  dv.setBigUint64(96, 16n, true);
  const basisRes = await transcoder.transcodeKtx2(fakeBasis, {
    capabilities: { bc7: true, astc: true },
  });
  assert.equal(basisRes.isBlockCompressed, false, 'Un-transcoded BasisLZ without WASM must NOT claim isBlockCompressed=true');
  assert.equal(basisRes.usedFallbackRgba8, true);

  // 顺验 inflateZlibSync 拒绝非法头
  assert.throws(() => inflateZlibSync(new Uint8Array([0x00, 0x00])));
});

// 2. R1-DEF-02 + R1-DEF-03 + R1-DEF-19: 390x844/1920x1080 0 黑边 + LUT 自动上传 + lutIntensity=0 + 0 GC
test('R1-DEF-02/03/19: ThreePostProcessComposer portrait/FHD zero black bars, auto LUT upload, lutIntensity=0, 0 GC', () => {
  const THREE = createMockThree();
  const recordedViewports = [];
  const renderer = {
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    getViewport: (v) => v.set(0, 0, 1280, 800),
    setViewport: (x, y, w, h) => recordedViewports.push([x, y, w, h]),
    setScissorTest: () => {},
    render: () => {},
  };
  const toneMapping = createToneMappingController({
    lutPresetId: COLOR_GRADING_LUT_PRESETS.STEELBONE_MORNING.id,
    lutIntensity: 0.85,
  });
  const composer = createThreePostProcessComposer({
    THREE,
    renderer,
    toneMapping,
    maxWidth: 1280,
    maxHeight: 800,
    initialDrsScale: 0.75,
  });

  // 竖屏 390x844（高超 allocMaxH 800）：最终 Pass 4 视口必须是完整 (0, 0, 390, 844) 零黑边且 rtRebuildCount=0
  composer.setViewportSize(390, 844);
  recordedViewports.length = 0;
  const m1 = composer.render({}, {}, { deltaSeconds: 1 / 60 });
  const lastVp1 = recordedViewports[recordedViewports.length - 1];
  assert.deepEqual(lastVp1, [0, 0, 390, 844]);
  assert.equal(composer.getDiagnostics().rtRebuildCount, 0);

  // 1920x1080（宽高均超 allocMax 1280x800）：最终 Pass 4 视口必须是完整 (0, 0, 1920, 1080) 零黑边且 rtRebuildCount=0
  composer.setViewportSize(1920, 1080);
  recordedViewports.length = 0;
  const m2 = composer.render({}, {}, { deltaSeconds: 1 / 60 });
  const lastVp2 = recordedViewports[recordedViewports.length - 1];
  assert.deepEqual(lastVp2, [0, 0, 1920, 1080]);
  assert.equal(composer.getDiagnostics().rtRebuildCount, 0);
  // R1-DEF-19: 稳态复用同一 lastRenderMetrics 对象（0 GC）
  assert.strictEqual(m1, m2, 'ThreePostProcessComposer.render() must reuse preallocated metrics object');

  // R1-DEF-03: 切换舞台 LUT 预设自动刷新上传 + setLutIntensity(0) 不被误置 0.9
  const uploadsBefore = composer.getDiagnostics().lutUploadCount;
  toneMapping.transitionLutPreset(COLOR_GRADING_LUT_PRESETS.WASTELAND_DUSK_BATTLE.id, 0);
  composer.render({}, {}, { deltaSeconds: 1 / 60 });
  const diagAfterSwitch = composer.getDiagnostics();
  assert.ok(diagAfterSwitch.lutUploadCount > uploadsBefore, 'Switching LUT preset must auto-upload LUT texture');
  assert.ok(String(diagAfterSwitch.lastUploadedLutKey).includes(COLOR_GRADING_LUT_PRESETS.WASTELAND_DUSK_BATTLE.id));

  composer.setLutIntensity(0);
  composer.render({}, {}, { deltaSeconds: 1 / 60 });
  assert.equal(composer.getDiagnostics().lutIntensity, 0, 'lutIntensity=0 must NOT be coerced to 0.9');

  composer.dispose();
});

// 3. R1-DEF-04 + R1-DEF-19: SdfTextRenderer.prewarm() 联通 + minVisibleDistanceMeters + setGroupVisible
test('R1-DEF-04/19: SdfTextRenderer.prewarm() works with LocalizationManager, budget warning, minDist & group visibility', () => {
  const sdfRenderer = createSdfTextRenderer({
    maxGlyphInstances: 256,
    minVisibleDistanceMeters: 1.5,
  });
  const directWarmed = sdfRenderer.prewarm('暴击弱点弹开');
  assert.equal(directWarmed, 6);

  const i18n = createLocalizationManager({
    locale: 'zh-CN',
    dictionaries: {
      'zh-CN': { a: '钢骨村哨站工坊弹药补给', b: '弱点暴击装甲弹开' },
      'en-US': { a: 'Steelbone Outpost Supply', b: 'Weakpoint Crit' },
    },
  });
  let budgetWarned = false;
  const preRes = i18n.prewarmSdfTextTarget(sdfRenderer, {
    maxGlyphs: 6,
    onBudgetExceeded: () => { budgetWarned = true; },
  });
  assert.equal(preRes.warmedCount, 6);
  assert.equal(preRes.budgetExceeded, true);
  assert.equal(budgetWarned, true);

  // 分组显隐与 minVisibleDistanceMeters 裁剪
  sdfRenderer.upsertTextItem('too_close', {
    text: '近距',
    worldPosition: [0, 0, -0.5],
    group: 'hud',
  });
  sdfRenderer.upsertTextItem('npc_sign', {
    text: '工坊',
    worldPosition: [0, 0, -5.0],
    group: 'npc',
  });
  sdfRenderer.setGroupVisible('npc', false);
  const resHidden = sdfRenderer.update({ cameraPosition: [0, 0, 0] });
  assert.equal(resHidden.activeInstanceCount, 0, 'Both too_close (<1.5m) and hidden npc group must be culled');

  sdfRenderer.setGroupVisible('npc', true);
  const resShown = sdfRenderer.update({ cameraPosition: [0, 0, 0] });
  assert.equal(resShown.activeInstanceCount, 2, 'Showing npc group must emit 2 glyph instances');
  sdfRenderer.dispose();
});

// 4. R1-DEF-05: PipelineFrameExecutor 提灯签名对齐 + ExplorerLanternLightRig 双签名兼容
test('R1-DEF-05: FtWorldRenderPipeline.update properly drives lanternRig indoor mode & position; dual update signature works', () => {
  const pipeline = createFtWorldRenderPipeline({
    terrainRecipe: { worldWidthMeters: 32, worldDepthMeters: 32, gridWidth: 17, gridHeight: 17 },
    interactiveFieldOptions: { resolution: 32, worldSizeMeters: 16 },
  });
  for (let i = 0; i < 40; i += 1) {
    pipeline.update(1 / 30, {
      isInterior: true,
      playerPosition: [4.5, 1.0, -3.2],
      playerYaw: 0.4,
    });
  }
  const lanternState = pipeline.lanternRig.getState();
  assert.equal(lanternState.zoneMode, 'indoor');
  assert.ok(lanternState.intensity > 0.5, `Indoor lantern intensity must ramp up, got ${lanternState.intensity}`);
  assert.ok(Math.abs(lanternState.position.x - 4.5) < 1.5, `Lantern must track player x=4.5, got ${lanternState.position.x}`);

  // 单对象签名直调也必须兼容
  const rig = createExplorerLanternLightRig();
  const s = rig.update({ deltaSeconds: 0.5, playerPosition: { x: 2, y: 0, z: -5 }, playerYaw: 0, isIndoor: true });
  assert.equal(s.zoneMode, 'indoor');
  assert.ok(Math.abs(s.position.x - 2) < 1.5);
  pipeline.dispose();
});

// 5. R1-DEF-06 + R1-DEF-11: SaveSystem 兼容旧裸档 + maxManualSlots + Quota 自剪 + save-system 薄 index
test('R1-DEF-06/11: SaveSystem migrates legacy naked RPG saves, enforces maxManualSlots & prunes quarantine on QuotaExceededError', async () => {
  assert.equal(normalizeSaveSchemaVersion('0.2.1.0'), 1);
  assert.equal(normalizeSaveSchemaVersion(0), 0);

  let quotaFailOnce = true;
  const backing = new Map();
  const flakyStorage = {
    async getItem(k) { return backing.has(k) ? backing.get(k) : null; },
    async setItem(k, v) {
      if (quotaFailOnce && k.endsWith(':slot:slot_2')) {
        quotaFailOnce = false;
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      backing.set(k, v);
    },
    async removeItem(k) { backing.delete(k); },
    async listKeys(prefix = '') { return Array.from(backing.keys()).filter((k) => !prefix || k.startsWith(prefix)); },
  };

  const saveSys = createSaveSystem({
    namespace: 'rpg_r1_test',
    latestVersion: 2,
    minStartVersion: 0,
    maxManualSlots: 3,
    enableBackupSnapshot: true,
    maxQuarantineEntries: 2,
    storage: flakyStorage,
    migrations: [
      { fromVersion: 1, toVersion: 2, migrate: (d) => ({ ...d, hp: d.partyHp ?? d.hp ?? 100, migrated: true }) },
    ],
  });

  // 兼容 RPG 裸旧档（无 envelope/checksum，字符串版本 '0.2.1.0'）
  const legacyRes = await saveSys.importLegacyRawPayload('slot_0', { version: '0.2.1.0', partyHp: 77 });
  assert.equal(legacyRes.ok, true);
  assert.equal(legacyRes.data.hp, 77);
  assert.equal(legacyRes.data.migrated, true);

  // maxManualSlots=3 校验：slot_3 超界拒绝
  await assert.rejects(() => saveSys.saveSlot('slot_3', { hp: 50 }), /超出|maxManualSlots|range/i);

  // 预写入 2 条隔离记录，并在 slot_2 遇 QuotaExceededError 时自动清隔离重试成功
  backing.set('rpg_r1_test:corrupt_backup:slot_0:100', 'corrupt1');
  backing.set('rpg_r1_test:corrupt_backup:slot_0:200', 'corrupt2');
  const retryRes = await saveSys.saveSlot('slot_2', { hp: 99 });
  assert.equal(retryRes.ok, true, 'Save must auto-prune quarantine and retry on QuotaExceededError');
  assert.ok(retryRes.quotaPrunedCount >= 2);
});

// 6. R1-DEF-07: ThreeTerrainAndWaterAdapter worldOrigin + 4-Splat 语义对齐 + setWaterEnabled(0 VRAM) + wadingActors[]
test('R1-DEF-07: ThreeTerrainAndWaterAdapter aligns 4-Splat channels, worldOrigin, lazy water 0 VRAM & wadingActors[]', () => {
  assert.deepEqual(SPLAT_CHANNEL_SEMANTICS, {
    R: 'road',
    G: 'gravel',
    B: 'grass',
    A: 'charred_rock',
  });

  const THREE = createMockThree();
  const scene = new THREE.Scene();
  const adapter = createThreeTerrainAndWaterAdapter({
    THREE,
    scene,
    worldOrigin: [100, 0, -50],
    terrainRecipe: { worldWidthMeters: 32, worldDepthMeters: 32, gridWidth: 17, gridHeight: 17 },
    interactiveFieldOptions: { resolution: 32, worldSizeMeters: 16 },
    waterOptions: {
      enabled: false,
      bounds: { width: 20, depth: 12, centerX: 2, centerZ: -3 },
      orientationRad: Math.PI / 4,
      shallowColor: 0x337766,
      deepColor: 0x0b2233,
    },
  });

  assert.equal(adapter.getDiagnostics().waterEnabled, false);
  assert.equal(adapter.waterMesh, null, 'Disabled water must allocate 0 mesh / 0 VRAM');
  assert.equal(adapter.getDiagnostics().hasWaterWaveDataTexture, false);
  const memWithoutWater = adapter.getMemoryBytes();
  assert.equal(adapter.terrainMesh.position.x, 100);
  assert.equal(adapter.terrainMesh.position.z, -50);

  // 动态开关水体 4 轮显存归零检查
  for (let i = 0; i < 4; i += 1) {
    adapter.setWaterEnabled(true);
    assert.ok(adapter.waterMesh !== null);
    assert.ok(adapter.getMemoryBytes() > memWithoutWater);
    adapter.setWaterEnabled(false);
    assert.equal(adapter.waterMesh, null);
    assert.equal(adapter.getMemoryBytes(), memWithoutWater);
  }

  // 启用水体后传入多角色 wadingActors[] 批量注入波纹
  adapter.setWaterEnabled(true);
  adapter.update(1 / 60, {
    wadingActors: [
      { position: [100, 0, -50], velocity: [3, 0, 0], radiusMeters: 0.8 },
      { position: [102, 0, -48], velocity: [0, 0, 2.5], radiusMeters: 0.7 },
    ],
  });
  assert.equal(adapter.getDiagnostics().totalWadingActorsInjected, 2);
  adapter.dispose();
});

// 7. R1-DEF-10: AssetResourceDisposer + AssetManager 5 项加固
test('R1-DEF-10: AssetResourceDisposer cleans ShaderMaterial uniforms/boneTexture & AssetManager handles concurrency/tags/no-commercial', async () => {
  const texA = { isTexture: true, disposed: false, dispose() { this.disposed = true; } };
  const boneTex = { isTexture: true, disposed: false, dispose() { this.disposed = true; } };
  const rtB = { isWebGLRenderTarget: true, disposed: false, dispose() { this.disposed = true; } };
  const stats = disposeAssetResource({
    material: {
      uniforms: { uMap: { value: texA }, uPrev: { value: rtB } },
      dispose() {},
    },
    skeleton: { boneTexture: boneTex },
  });
  assert.equal(texA.disposed, true);
  assert.equal(boneTex.disposed, true);
  assert.equal(rtB.disposed, true);
  assert.ok(stats.texturesDisposed >= 2);

  // --no-commercial 无 fallbackFactory 时硬短路不触发商业 loader，返回零 404 占位符
  let loaderCalled = 0;
  const mgrNoFallback = createAssetManager({ commercialMode: COMMERCIAL_MODES.NO_COMMERCIAL });
  const ncRes = await mgrNoFallback.load('models/hero.glb', () => { loaderCalled += 1; return {}; });
  assert.equal(loaderCalled, 0);
  assert.equal(ncRes.__noCommercialPlaceholder, true);

  // 路径归一化 + 多 Tag releaseByTag 保留 + preloadBatch 并发限流与进度 + disposeAll 竞态防幽灵
  let inFlight = 0;
  let maxInFlight = 0;
  const progressLog = [];
  const mgr = createAssetManager({
    commercialMode: COMMERCIAL_MODES.COMMERCIAL,
    defaultLoader: async (k) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 8));
      inFlight -= 1;
      return { key: k, disposed: false, dispose() { this.disposed = true; } };
    },
  });
  const batch = await mgr.preloadBatch(
    [
      { assetKey: './props\\crate_01.glb', tags: ['chunk_a', 'shared'] },
      { assetKey: 'props/crate_02.glb', tags: ['chunk_a'] },
      { assetKey: 'props/crate_03.glb', tags: ['chunk_a'] },
      { assetKey: 'props/crate_04.glb', tags: ['chunk_a'] },
    ],
    { concurrency: 2, onProgress: (p) => progressLog.push(p.completed) }
  );
  assert.equal(batch.length, 4);
  assert.ok(maxInFlight <= 2, `concurrency=2 violated: maxInFlight=${maxInFlight}`);
  assert.equal(progressLog[progressLog.length - 1], 4);
  assert.equal(mgr.has('props/crate_01.glb'), true, 'Normalized key must match');

  // 释放 chunk_a：带 shared 的 crate_01 仍应存活，其余 3 个释放
  mgr.releaseByTag('chunk_a');
  assert.equal(mgr.has('props/crate_01.glb'), true, 'Multi-tag asset must stay alive while other tags remain');
  assert.equal(mgr.has('props/crate_02.glb'), false);

  // disposeAll 竞态：fallbackFactory 未返回前调用 disposeAll，不应残留幽灵 entry
  let resolveFallback;
  const mgrRace = createAssetManager({
    commercialMode: COMMERCIAL_MODES.NO_COMMERCIAL,
    fallbackFactory: () => new Promise((r) => { resolveFallback = r; }),
  });
  const pendingP = mgrRace.load('ghost/item.glb');
  mgrRace.disposeAll();
  resolveFallback({ dispose() {} });
  await pendingP;
  assert.equal(mgrRace.getDiagnostics().activeEntryCount, 0);
});

// 8. R1-DEF-12 + R1-DEF-11: AnimationStateMachine anyState 忽略冷却 + blockAnyState + 桥接 1D 混合 + state-machine 薄 index
test('R1-DEF-12/11: AnimationStateMachine anyState ignores cooldown, supports blockAnyState/bypass & clip/mech bridges', () => {
  assert.equal(typeof selectBestTransition, 'function');
  const fsm = createAnimationStateMachine({
    initialState: 'IDLE',
    initialParams: { speed: 0.5 },
    states: [
      {
        id: 'IDLE', clip: 'idle', loop: true, duration: 1.0,
        blend1D: { param: 'speed', nodes: [{ threshold: 0, clip: 'idle' }, { threshold: 1, clip: 'run' }] },
      },
      { id: 'EXECUTION', clip: 'exec', loop: false, duration: 1.0, blockAnyState: true, clampAtEnd: true },
      { id: 'HIT', clip: 'hit', loop: false, duration: 0.4, cooldownSeconds: 1.0, autoExitOnFinish: 'IDLE' },
      { id: 'DEAD', clip: 'dead', loop: false, duration: 1.2, clampAtEnd: true },
    ],
    transitions: [
      { from: 'IDLE', to: 'EXECUTION', priority: 10, cooldownSeconds: 5.0, conditions: [{ param: 'speed', op: CONDITION_OPS.GT, value: 0.9 }] },
    ],
    anyStateTransitions: [
      { to: 'HIT', priority: 50, allowSelf: true, conditions: [{ param: 'hit', op: CONDITION_OPS.TRIGGER }] },
      { to: 'DEAD', priority: 100, bypassBlockAnyState: true, conditions: [{ param: 'dead', op: CONDITION_OPS.TRIGGER }] },
    ],
  });

  // 1D 混合桥接检查
  let capturedBlend = null;
  const out0 = fsm.evaluate(0.05);
  applyStateMachineOutputToClipPlayer(out0, {
    setBlendWeights(clipA, wA, clipB, wB) { capturedBlend = { clipA, wA, clipB, wB }; },
  });
  assert.ok(capturedBlend && capturedBlend.clipA === 'idle' && Math.abs(capturedBlend.wA - 0.5) < 1e-6);

  // 进入受击后立刻再次连续受击（验证 anyState 默认 ignoreCooldown=true，0 漏打断）
  fsm.setTrigger('hit');
  const outHit1 = fsm.evaluate(0.02);
  assert.equal(outHit1.stateId, 'HIT');
  assert.equal(outHit1.previousClipName, 'idle');
  fsm.setTrigger('hit');
  const outHit2 = fsm.evaluate(0.02);
  assert.equal(outHit2.stateId, 'HIT');
  assert.equal(outHit2.transitioned, true);

  // autoExitOnFinish 自动回 IDLE
  for (let i = 0; i < 30; i += 1) fsm.evaluate(0.02);
  assert.equal(fsm.getCurrentStateId(), 'IDLE');

  // blockAnyState 拦截普通 hit，但 bypassBlockAnyState 允许 DEAD
  fsm.setParam('speed', 0.95);
  fsm.evaluate(0.02);
  assert.equal(fsm.getCurrentStateId(), 'EXECUTION');
  fsm.setTrigger('hit');
  fsm.evaluate(0.02);
  assert.equal(fsm.getCurrentStateId(), 'EXECUTION', 'blockAnyState must block regular HIT');
  fsm.setTrigger('dead');
  const outDead = fsm.evaluate(0.02);
  assert.equal(outDead.stateId, 'DEAD', 'bypassBlockAnyState must override blockAnyState');

  // 机甲桥接检查
  let mechAction = null;
  applyStateMachineOutputToMechAnimator(outDead, { triggerCombatAction(a) { mechAction = a; } });
  assert.equal(mechAction, 'dead');
});

// 9. R1-DEF-13: SoulsCameraRig 接入 impulseRig（含 BLAS 弹簧臂钳制与 rollRad up）+ Hitstop 失焦清零
test('R1-DEF-13: SoulsCameraRig applies BLAS-clamped impulseRig with roll up-vector & Hitstop clears on blur event', () => {
  const bus = createEngineEventBus();
  const hitstop = createHitstopController({ eventBus: bus });
  hitstop.trigger('HEAVY_HIT', { durationMs: 60 });
  assert.equal(hitstop.getDiagnostics().isFrozen, true);
  bus.emit('input:focus_lost', {});
  assert.equal(hitstop.getDiagnostics().isFrozen, false, 'Hitstop must clear on input:focus_lost');

  const impulseRig = createCameraImpulseRig();
  // 模拟一个紧贴 z=1.5 的后墙 sphereCast，确认震动不会穿破 z=1.5
  const wallProbe = (origin, dir, dist) => {
    if (dir.z > 0.1 && origin.z + dir.z * dist > 1.5) {
      return { hit: true, distance: Math.max(0.2, (1.5 - origin.z) / dir.z) };
    }
    return { hit: false, distance: dist };
  };
  const camRig = createSoulsCameraRig({
    impulseRig,
    springArmOptions: { sphereCast: wallProbe, desiredDistance: 3.5, probeRadius: 0.25 },
  });
  impulseRig.addImpulse({ pos: [0.3, 0.2, 2.0], rot: [0.05, 0.05, 0.12], intensity: 1.0 });
  const pose = camRig.update(1 / 60, { targetPosition: { x: 0, y: 1.5, z: 0 } });
  assert.ok(pose.position.z <= 1.55, `Impulse camera z must stay clamped by spring arm wall, got ${pose.position.z}`);
  assert.ok(Math.abs(pose.up.x) > 1e-4, `rollRad must tilt camera up.x, got ${pose.up.x}`);
  hitstop.dispose();
  camRig.dispose();
});

// 10. R1-DEF-14: TrailRenderer #RRGGBB + HDR emissiveGain + breakStrip + uTrailMap + 1-DC TrailPool
test('R1-DEF-14: TrailRenderer supports #RRGGBB, HDR emissiveGain, breakStrip zero ghost thread, uTrailMap & 1-DC TrailPool', () => {
  const trail = createTrailRenderer({
    mode: TRAIL_MODES.BLADE,
    coreColor: '#ffaa00',
    edgeColor: '#ff2200',
    emissiveGain: 2.5,
  });
  assert.equal(trail.getDiagnostics().emissiveGain, 2.5);
  trail.emitBladeSample([0, 0, 0], [0, 2, 0]);
  trail.emitBladeSample([1, 0, 0], [1, 2, 0]);
  trail.breakStrip();
  trail.emitBladeSample([5, 0, 0], [5, 2, 0]);
  trail.emitBladeSample([6, 0, 0], [6, 2, 0]);
  const r = trail.update(0.016, [0, 1, 8]);
  // 4 个采样点中间有 1 次断条 -> 应只有 2 段（2*6=12 索引），而非 3 段（18 索引），彻底无鬼影拉丝
  assert.equal(r.indexCount, 12, `Expected 12 indices across 2 disconnected strips, got ${r.indexCount}`);

  // 1-DC TrailPool 4 轮挂卸显存校验
  const THREE = createMockThree();
  const scene = new THREE.Scene();
  const pool = createTrailPool({ maxTrails: 4, maxSamplesPerTrail: 16, mode: TRAIL_MODES.PROJECTILE });
  for (let round = 0; round < 4; round += 1) {
    const mount = mountTrailPoolToThree({ THREE, scene, trailPool: pool });
    const s1 = pool.acquireTrail({ mode: TRAIL_MODES.PROJECTILE });
    const s2 = pool.acquireTrail({ mode: TRAIL_MODES.PROJECTILE });
    pool.emitSample(s1, { x: 0, y: 1, z: 0 });
    pool.emitSample(s1, { x: 1, y: 1, z: 0 });
    pool.emitSample(s2, { x: 0, y: 2, z: 0 });
    pool.emitSample(s2, { x: 1, y: 2, z: 0 });
    const upd = pool.update(0.016, { x: 0, y: 1, z: 8 });
    mount.sync();
    assert.equal(upd.drawCalls, 1);
    assert.equal(upd.indexCount, 12);
    pool.releaseTrail(s1);
    pool.releaseTrail(s2);
    mount.dispose();
  }
  pool.dispose();
  trail.dispose();
});

// 11. R1-DEF-15 + 版本一致性校验 (>= v0.3.2.0)
test('R1-DEF-15 & v0.3.2.0: package.json, pipelineVersion, DemoHub 44 Demos & L3B demo registered', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[3-9]|[1-9]\d+)\.\d+\.\d+$/);
  const pipeline = createFtWorldRenderPipeline({
    terrainRecipe: { worldWidthMeters: 16, worldDepthMeters: 16, gridWidth: 9, gridHeight: 9 },
    interactiveFieldOptions: { resolution: 16, worldSizeMeters: 8 },
  });
  assert.equal(pipeline.getDiagnostics().pipelineVersion, pkg.version);
  pipeline.dispose();

  const l3bDemoPath = path.join(ENGINE_ROOT, 'examples', 'phase-l3b-save-i18n-anim-fsm-demo.html');
  assert.equal(fs.existsSync(l3bDemoPath), true);
  const hubHtml = fs.readFileSync(path.join(ENGINE_ROOT, 'examples', 'index.html'), 'utf8');
  assert.ok(hubHtml.includes('phase-l3b-save-i18n-anim-fsm-demo.html'));
  const demoMatch = hubHtml.match(/(\d+)\s+Demos/);
  assert.ok(demoMatch && Number(demoMatch[1]) >= 44, `DemoHub 应至少登记 44 Demos，实得 ${demoMatch?.[0]}`);
});
