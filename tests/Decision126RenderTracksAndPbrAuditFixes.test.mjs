// Decision126RenderTracksAndPbrAuditFixes.test.mjs — 工单 T-20261225-001（决策 #126 渲染四轨调度与 FT_PBR 复审收口）全 7 项零外部依赖回归单测。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  SCENE_RENDER_TRACKS,
  resolveAutoRenderTrack,
  createSceneRenderTrackDispatcher,
} from '../rendering/pipeline/SceneRenderTrackDispatcher.js';
import { createFtUnifiedSceneRenderer } from '../rendering/pipeline/FtUnifiedSceneRenderer.js';
import {
  createFtStaticBatchChunkMerger,
  createThreeStaticBatchRenderer,
} from '../foundation/ft-instance/index.js';
import {
  buildVirtualMeshDagToFtvm,
  DEFAULT_VM_ENV_COLORS,
  writeVmEnvColorsToUniform,
  getVmTileCsmFallbackWgsl,
  WGSL_VM_TILE_PBR1_HELPERS,
  WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE,
} from '../foundation/virtual-mesh/index.js';
import {
  installThreePowerShadowFilterPatch,
  restoreThreeShadowFilterPatch,
} from '../rendering/shadows/ThreePowerShadowFilterPatch.js';

const ENGINE_ROOT = path.resolve(import.meta.dirname, '..');
const COMMON_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

function createMockThree() {
  class Vec3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    setScalar(s) { this.x = s; this.y = s; this.z = s; return this; }
  }
  class Quat { constructor() { this.x = 0; this.y = 0; this.z = 0; this.w = 1; } }
  class Matrix4 {
    constructor() { this.elements = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); }
    fromArray(a) { for (let i = 0; i < 16; i += 1) this.elements[i] = a[i]; return this; }
    multiplyMatrices() { return this; }
    decompose(pos, quat, scale) {
      const e = this.elements;
      pos.set(e[12], e[13], e[14]);
      const sx = Math.hypot(e[0], e[1], e[2]) || 1;
      const sy = Math.hypot(e[4], e[5], e[6]) || 1;
      const sz = Math.hypot(e[8], e[9], e[10]) || 1;
      scale.set(sx, sy, sz);
      quat.w = 1;
      return this;
    }
  }
  class BufferAttribute {
    constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; this.version = 0; }
    set needsUpdate(v) { if (v) this.version += 1; }
  }
  class BufferGeometry {
    constructor() { this.attributes = {}; this.index = null; this.drawRange = { start: 0, count: Infinity }; this.disposed = false; }
    setAttribute(k, attr) { this.attributes[k] = attr; return this; }
    setIndex(attr) { this.index = attr; return this; }
    setDrawRange(start, count) { this.drawRange = { start, count }; }
    dispose() { this.disposed = true; }
  }
  class Node {
    constructor() { this.children = []; this.parent = null; this.position = new Vec3(); this.quaternion = new Quat(); this.scale = new Vec3(1, 1, 1); this.rotation = { x: 0, y: 0, z: 0 }; this.visible = true; this.userData = {}; }
    add(c) { c.parent = this; this.children.push(c); return this; }
    remove(c) { const idx = this.children.indexOf(c); if (idx >= 0) { this.children.splice(idx, 1); c.parent = null; } return this; }
  }
  class Mesh extends Node { constructor(geo, mat) { super(); this.geometry = geo; this.material = mat; } }
  class InstancedMesh extends Mesh {
    constructor(geo, mat, cap) { super(geo, mat); this.count = 0; this.instanceMatrix = new BufferAttribute(new Float32Array(cap * 16), 16); }
    dispose() {}
  }
  const makeTriGeo = (scale = 1) => {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0, scale, 0, 0, 0, scale, 0]), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1]), 2));
    g.setIndex(new BufferAttribute(new Uint16Array([0, 1, 2]), 1));
    return g;
  };
  return {
    Scene: Node, Group: Node, Mesh, InstancedMesh, BufferGeometry, BufferAttribute, Matrix4,
    makeTriGeo,
    ShaderChunk: {
      shadowmap_pars_fragment: '#if defined( USE_SHADOWMAP )\n#elif defined( SHADOWMAP_TYPE_PCF_SOFT )\n\tshadow = 1.0;\n#elif defined( SHADOWMAP_TYPE_VSM )\n#endif',
      lights_fragment_begin: '#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )\n\t// original_three_dir_lights\n#endif\n#if ( NUM_RECT_AREA_LIGHTS > 0 ) && defined( RE_Direct_RectArea )\n#endif',
    },
  };
}

function makeMiniFtvm() {
  return buildVirtualMeshDagToFtvm({
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3, 0, 3, 1, 1, 3, 2]),
  }, { maxTrisPerCluster: 128 }).buffer;
}

test('TC-D126-01 (P1): resolveAutoRenderTrack 兼容 hasVirtualMeshAsset + FtUnifiedSceneRenderer 自动选轨绝不误传对象', async () => {
  const webgpuEnv = { navigator: { gpu: {} } };
  const webgl2Env = { navigator: {} };

  assert.equal(resolveAutoRenderTrack({ env: webgpuEnv, hasVirtualMeshAsset: true, instanceCount: 1 }).track, SCENE_RENDER_TRACKS.FT_NANITE);
  assert.equal(resolveAutoRenderTrack({ env: webgl2Env, hasVirtualMeshAsset: false, instanceCount: 8 }).track, SCENE_RENDER_TRACKS.FT_INSTANCE);
  assert.equal(resolveAutoRenderTrack({ env: webgl2Env, hasVirtualMeshAsset: false, instanceCount: 1 }).track, SCENE_RENDER_TRACKS.SINGLE_OBJECT);
  assert.equal(resolveAutoRenderTrack({ env: webgl2Env, preferredTrack: SCENE_RENDER_TRACKS.FT_STATIC_BATCH, instanceCount: 1 }).track, SCENE_RENDER_TRACKS.FT_STATIC_BATCH);
  assert.equal(resolveAutoRenderTrack({ env: webgl2Env, preferredTrack: { track: SCENE_RENDER_TRACKS.FT_INSTANCE }, instanceCount: 1 }).track, SCENE_RENDER_TRACKS.FT_INSTANCE);

  const THREE = createMockThree();
  const geo = THREE.makeTriGeo(1);
  const mat = { id: 'mat_std' };

  const sceneA = new THREE.Scene();
  const rInst = await createFtUnifiedSceneRenderer({
    THREE, scene: sceneA, geometries: [geo], materials: [mat],
    instances: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 8, y: 0, z: 0 }],
    preferredTrack: 'auto', env: webgl2Env,
  });
  assert.equal(rInst.wglDispatcher.activeTrack, SCENE_RENDER_TRACKS.FT_INSTANCE, '多实例 WebGL2 auto 应路由至 ft_instance');
  rInst.dispose();

  const sceneB = new THREE.Scene();
  const rVm = await createFtUnifiedSceneRenderer({
    THREE, scene: sceneB, geometries: [geo], materials: [mat],
    ftvmBuffers: [makeMiniFtvm()],
    instances: [{ x: 0, y: 0, z: 0 }],
    preferredTrack: 'auto', env: webgpuEnv,
  });
  assert.equal(rVm.wglDispatcher.activeTrack, SCENE_RENDER_TRACKS.FT_NANITE, '有 ftvm + WebGPU 能力时 auto 应路由至 ft_nanite');
  rVm.dispose();
});

test('TC-D126-02 (P1): StaticBatch 同步 indicesDirty/setItemVisible/异构多材质 + SingleObject matrix16 + 4轮 +0/+0', () => {
  const THREE = createMockThree();
  const geoA = THREE.makeTriGeo(1);
  const geoB = THREE.makeTriGeo(2);
  const matA = { id: 'metal' };
  const matB = { id: 'wood' };
  const cam = { position: { x: 0, y: 10, z: 30 } };
  const scene = new THREE.Scene();

  for (let round = 0; round < 4; round += 1) {
    const batch = createThreeStaticBatchRenderer({
      THREE, scene, materialsMap: { metal: matA, wood: matB }, chunkSize: 32, cullDistance: 300,
    });
    const id1 = batch.addStaticMesh({ geometry: geoA, x: 2, y: 0, z: 2, materialKey: 'metal', itemId: 'm1' });
    const id2 = batch.addStaticMesh({ geometry: geoA, x: 6, y: 0, z: 2, materialKey: 'metal', itemId: 'm2' });
    const id3 = batch.addStaticMesh({ geometry: geoB, x: 4, y: 0, z: 4, materialKey: 'wood', itemId: 'w1' });
    batch.update(cam, { maxChunksPerFrame: 8, maxMergeBudgetMs: 20 });

    assert.equal(batch.chunkMeshes.size, 2, '同一 32m 块内 2 种材质应分桶生成 2 个异构合批 Mesh');
    const metalMesh = batch.chunkMeshes.get('0,0|metal');
    const woodMesh = batch.chunkMeshes.get('0,0|wood');
    assert.strictEqual(metalMesh.material, matA);
    assert.strictEqual(woodMesh.material, matB);

    const prevVer = metalMesh.geometry.index.version;
    batch.setItemVisible(id1, false);
    assert.ok(metalMesh.geometry.index.version > prevVer, 'setItemVisible 必须触发 geometry.index.needsUpdate = true');
    assert.equal(metalMesh.visible, true);

    batch.setItemVisible(id2, false);
    assert.equal(metalMesh.visible, false, '块内全物体隐藏后 mesh.visible 必须置 false');
    batch.setItemVisible(id3, false);
    assert.equal(woodMesh.visible, false);

    batch.dispose();
    assert.equal(scene.children.length, 0, `第 ${round + 1} 轮 dispose 后场景残留应严格为 0`);
  }

  // SceneRenderTrackDispatcher: SINGLE_OBJECT matrix16 + FT_STATIC_BATCH chunkSize/setItemVisible
  const m16 = new Float32Array([2, 0, 0, 0, 0, 3, 0, 0, 0, 0, 4, 0, 12, 5, -7, 1]);
  const dispSingle = createSceneRenderTrackDispatcher({
    THREE, scene, geometries: [geoA], materials: [matA], preferredTrack: SCENE_RENDER_TRACKS.SINGLE_OBJECT,
  });
  dispSingle.setInstances([{ matrix16: m16, itemId: 'hero_m16' }]);
  const singleMesh = scene.children[0].children[0];
  assert.equal(singleMesh.position.x, 12);
  assert.equal(singleMesh.position.y, 5);
  assert.equal(singleMesh.position.z, -7);
  assert.equal(singleMesh.scale.x, 2);
  assert.equal(singleMesh.scale.y, 3);
  assert.equal(singleMesh.scale.z, 4);
  dispSingle.setItemVisible('hero_m16', false);
  assert.equal(singleMesh.visible, false);
  dispSingle.dispose();

  const dispBatch = createSceneRenderTrackDispatcher({
    THREE, scene, geometries: [geoA], materials: [matA], chunkSize: 32, preferredTrack: SCENE_RENDER_TRACKS.FT_STATIC_BATCH,
  });
  assert.equal(dispBatch.chunkSize, 32);
  dispBatch.setInstances([{ x: 1, y: 0, z: 1, itemId: 'sb_1' }]);
  dispBatch.update(cam, { maxChunksPerFrame: 4, maxMergeBudgetMs: 20 });
  dispBatch.setItemVisible('sb_1', false);
  assert.equal(dispBatch.staticBatchAdapter.chunkMeshes.get('0,0|0').visible, false);
  dispBatch.dispose();
  assert.equal(scene.children.length, 0);
});

test('TC-D126-03 (P2): FtStaticBatchChunkMerger 非均匀缩放 (2, 0.5, 1) 逆转置法线与切向量严格正交且奇异矩阵防 NaN', () => {
  const merger = createFtStaticBatchChunkMerger({ chunkSize: 64 });
  const invS2 = Math.SQRT1_2;
  const nonUniformMat = new Float32Array([2, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 1, 0, 3, 1, -2, 1]);
  merger.addStaticMesh({
    positions: new Float32Array([0, 0, 0, 1, 1, 0, 0, 0, 1]),
    normals: new Float32Array([-invS2, invS2, 0, -invS2, invS2, 0, -invS2, invS2, 0]),
    indices: new Uint32Array([0, 1, 2]),
    matrix16: nonUniformMat,
    materialKey: 'slope',
  });
  const singularMat = new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5, 0, 0, 1]);
  merger.addStaticMesh({
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
    matrix16: singularMat,
    materialKey: 'singular',
  });
  merger.flushAll();

  const chSlope = merger.getMergedChunks().find((c) => c.materialKey === 'slope');
  const tx = chSlope.positions[3] - chSlope.positions[0];
  const ty = chSlope.positions[4] - chSlope.positions[1];
  const tz = chSlope.positions[5] - chSlope.positions[2];
  const nx = chSlope.normals[0], ny = chSlope.normals[1], nz = chSlope.normals[2];
  assert.ok(Math.abs(Math.hypot(nx, ny, nz) - 1) < 1e-5, '变换后法线必须为单位向量');
  assert.ok(Math.abs(tx * nx + ty * ny + tz * nz) < 1e-5, `非均匀缩放后切向量与法线必须严格正交，dot=${tx * nx + ty * ny + tz * nz}`);

  const chSing = merger.getMergedChunks().find((c) => c.materialKey === 'singular');
  for (let i = 0; i < chSing.normals.length; i += 1) {
    assert.ok(Number.isFinite(chSing.normals[i]), '奇异矩阵法线不得出现 NaN');
  }
});

test('TC-D126-04 (P2): WebGpuTileMaterialResolve <=450L + 去沙漠硬编码 + PBR1 Aniso/CharlieD/4S/多散射 + FTCommonTools 垫片齐备', () => {
  const resolveSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'foundation', 'virtual-mesh', 'WebGpuTileMaterialResolve.js'), 'utf8');
  const resolveLines = resolveSrc.trim().split(/\r?\n/).length;
  assert.ok(resolveLines <= 450, `WebGpuTileMaterialResolve.js 必须 <=450L，实测 ${resolveLines}L`);

  for (const sym of ['envSkyZenith', 'envSkyHorizon', 'envGroundAlbedo', 'envReflGround', 'envReflSky', 'envHorizonGlow', 'envDustColor', 'envFogColor']) {
    assert.ok(WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.includes(`uRes.${sym}`), `WGSL 缺少可配环境色 Uniform uRes.${sym}`);
  }
  assert.ok(!resolveSrc.includes('vec3<f32>(0.46, 0.36, 0.28)'), '不得保留硬编码沙漠雾色');
  assert.ok(!resolveSrc.includes('vec3<f32>(0.54, 0.43, 0.34)'), '不得保留硬编码沙漠地平线色');

  for (const sym of ['ftGgxAnisoNoPi', 'ftCharlieD', 'ftCharlieV', 'ftRoughMetalMultiScatterGain', 'ftEvalPbr1DirectLight', 'pbrMode == 1u', 'pbrMode == 2u', 'pbrMode == 4u']) {
    assert.ok(WGSL_VM_TILE_PBR1_HELPERS.includes(sym), `PBR1 Helper 缺少 ${sym}`);
  }
  assert.ok(getVmTileCsmFallbackWgsl().includes('evalFtPbrShadow'));
  assert.equal((WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.match(/ftEvalPbr1DirectLight\(/g) || []).length, 3, '太阳光与 60 盏 Tile 动态光必须共用 ftEvalPbr1DirectLight');

  const uF32 = new Float32Array(152);
  writeVmEnvColorsToUniform(uF32, { fogColor: [0.75, 0.84, 0.96] }, 120);
  assert.ok(Math.abs(uF32[148] - 0.75) < 1e-5 && Math.abs(uF32[150] - 0.96) < 1e-5);
  assert.ok(Math.abs(uF32[120] - DEFAULT_VM_ENV_COLORS.skyZenith[0]) < 1e-5);

  for (const [sub, file] of [
    ['virtual-mesh', 'VirtualMeshTileResolveHelpersWgsl.js'],
    ['virtual-mesh', 'VmVertexSoaCodec.js'],
    ['virtual-mesh', 'WebGpuTileMaterialBinner.js'],
    ['virtual-mesh', 'WebGpuUnifiedHybridPass.js'],
    ['ft-instance', 'WebGpuInstanceCuller.js'],
  ]) {
    assert.equal(fs.existsSync(path.join(COMMON_ROOT, sub, file)), true, `缺少 FTCommonTools 垫片: ${sub}/${file}`);
  }
});

test('TC-D126-05 (P2): ThreePowerShadowFilterPatch 支持 exclusiveCsmBlend 显式开关与多方向光安全契约', () => {
  const mockThree = createMockThree();
  const origLights = mockThree.ShaderChunk.lights_fragment_begin;

  const rOn = installThreePowerShadowFilterPatch(mockThree, { mode: 'power3', exclusiveCsmBlend: true });
  assert.equal(rOn.applied, true);
  assert.equal(rOn.exclusiveCsmBlend, true);
  assert.ok(mockThree.ShaderChunk.lights_fragment_begin.includes('ftCsmVis'), '默认开启应注入 Bounds-Based 独占 CSM 选层');

  const rOff = installThreePowerShadowFilterPatch(mockThree, { mode: 'power5', exclusiveCsmBlend: false });
  assert.equal(rOff.applied, true);
  assert.equal(rOff.exclusiveCsmBlend, false);
  assert.ok(mockThree.ShaderChunk.shadowmap_pars_fragment.includes('power5'), '关闭 exclusiveCsmBlend 仍应保留 Power 5-Tap 锐利滤波');
  assert.ok(!mockThree.ShaderChunk.lights_fragment_begin.includes('ftCsmVis'), 'exclusiveCsmBlend=false 必须回退标准逐灯阴影以支持多独立方向光');
  assert.equal(mockThree.ShaderChunk.lights_fragment_begin, origLights);

  restoreThreeShadowFilterPatch(mockThree);
  assert.equal(mockThree.ShaderChunk.lights_fragment_begin, origLights);
});

test('TC-D126-06 (卫生): 全仓 docs/*.md 与 README.md 零盘符链接 + FT_VM_Demo.jpg <=350KB 且被 README 引用', () => {
  const readme = fs.readFileSync(path.join(ENGINE_ROOT, 'README.md'), 'utf8');
  assert.ok(readme.includes('./docs/FT_VM_Demo.jpg'), 'README.md 应引用 docs/FT_VM_Demo.jpg');
  const jpgStat = fs.statSync(path.join(ENGINE_ROOT, 'docs', 'FT_VM_Demo.jpg'));
  assert.ok(jpgStat.size <= 350 * 1024, `docs/FT_VM_Demo.jpg 必须 <=350KB，实测 ${(jpgStat.size / 1024).toFixed(1)}KB`);

  const leaks = [];
  function walkMd(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === 'tmp' || ent.name === '.trash') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walkMd(full);
      else if (ent.isFile() && ent.name.endsWith('.md')) {
        const txt = fs.readFileSync(full, 'utf8');
        if (/file:\/\/\/[A-Za-z]:|[A-Za-z]:\\/.test(txt)) {
          leaks.push(path.relative(ENGINE_ROOT, full).replace(/\\/g, '/'));
        }
      }
    }
  }
  walkMd(path.join(ENGINE_ROOT, 'docs'));
  if (/file:\/\/\/[A-Za-z]:|[A-Za-z]:\\/.test(readme)) leaks.push('README.md');
  assert.deepEqual(leaks, [], `发现本机盘符残留文档: ${leaks.join(', ')}`);
});
