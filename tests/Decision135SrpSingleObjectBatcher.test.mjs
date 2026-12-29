// Decision135SrpSingleObjectBatcher.test.mjs — 决策 #135 Wave 1 FT SingleObject 对标 Unity SRP Batcher 专项回归单测（<=405L）。
// 覆盖：1) 2,000 异构单物体 × 6 FT_PBR 变体分桶（drawCalls===visibleCount、pipelineSwitches<=6、WebGPU/Three 双栈一致）；
//       2) 16B/256B 对齐持久化缓冲、静止帧 0 B 上传、位图连续脏段合并（含首槽 0、跨 32 位词段、末槽 1999 与非连续孤岛）、逆转置法线；
//       3) 零拷贝直连 FtEcsComponentPool / TransformSoAStore / FtSceneGraphRenderBridge、setItemVisible、freeSlots 复用与漂移 0 误差；
//       4) 1,000 帧稳态零堆分配、4 轮创建/销毁 +0/+0 与 L3 代码卫生红线。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_SRP_PER_OBJECT_PAYLOAD_BYTES,
  FT_SRP_DEFAULT_ALIGN_BYTES,
  WGSL_FT_SRP_SINGLE_OBJECT_SHADER,
  createFtSrpPerObjectBuffer,
  createFtSrpSingleObjectBatcher,
  createSceneRenderTrackDispatcher,
  SCENE_RENDER_TRACKS,
  createFtSceneGraphRenderBridge,
  FtSceneGraphWorld,
  createFtComponentRegistry,
} from '../index.js';
import { FT_PBR_VARIANT_CATALOG } from '../rendering/pbr/FtPbrVariantMatrix.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createMockThree() {
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    setScalar(s) { this.x = s; this.y = s; this.z = s; return this; }
  }
  class Quaternion {
    constructor() { this.x = 0; this.y = 0; this.z = 0; this.w = 1; }
  }
  class Matrix4 {
    constructor() { this.elements = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); }
    fromArray(arr) { for (let i = 0; i < 16; i += 1) this.elements[i] = arr[i]; return this; }
    decompose(pos, _quat, scl) {
      const e = this.elements;
      pos.set(e[12], e[13], e[14]);
      scl.set(Math.hypot(e[0], e[1], e[2]) || 1, Math.hypot(e[4], e[5], e[6]) || 1, Math.hypot(e[8], e[9], e[10]) || 1);
      return this;
    }
    multiplyMatrices(a, b) {
      const ae = a.elements, be = b.elements, te = this.elements;
      for (let c = 0; c < 4; c += 1) {
        for (let r = 0; r < 4; r += 1) {
          te[c * 4 + r] = ae[r] * be[c * 4] + ae[4 + r] * be[c * 4 + 1] + ae[8 + r] * be[c * 4 + 2] + ae[12 + r] * be[c * 4 + 3];
        }
      }
      return this;
    }
  }
  class Group {
    constructor() { this.name = ''; this.children = []; this.parent = null; this.visible = true; }
    add(...items) {
      for (const it of items) {
        if (!it) continue;
        if (it.parent && it.parent !== this) it.parent.remove(it);
        it.parent = this;
        if (!this.children.includes(it)) this.children.push(it);
      }
      return this;
    }
    remove(it) {
      const idx = this.children.indexOf(it);
      if (idx >= 0) { this.children.splice(idx, 1); it.parent = null; }
      return this;
    }
  }
  class Mesh extends Group {
    constructor(geometry = null, material = null) {
      super();
      this.isMesh = true;
      this.geometry = geometry;
      this.material = material;
      this.position = new Vector3();
      this.quaternion = new Quaternion();
      this.rotation = { x: 0, y: 0, z: 0 };
      this.scale = new Vector3(1, 1, 1);
      this.renderOrder = 0;
      this.userData = {};
    }
  }
  class InstancedMesh extends Mesh {
    constructor(g, m, count) { super(g, m); this.count = count; this.instanceMatrix = { array: new Float32Array(count * 16), needsUpdate: false }; }
    dispose() {}
  }
  class BufferAttribute { constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; this.count = array.length / itemSize; } }
  class BufferGeometry {
    constructor() { this.attributes = {}; this.index = null; }
    setAttribute(k, a) { this.attributes[k] = a; }
    setIndex(a) { this.index = a; }
    dispose() {}
  }
  return { Vector3, Quaternion, Matrix4, Group, Mesh, InstancedMesh, BufferAttribute, BufferGeometry, DynamicDrawUsage: 35048 };
}

function createMockWebGpuAndGl() {
  globalThis.GPUBufferUsage ??= { UNIFORM: 0x40, STORAGE: 0x80, COPY_DST: 0x08 };
  let aliveGpuBuffers = 0, aliveGlUbos = 0;
  const writes = [], glSubWrites = [];
  const device = {
    createBuffer: ({ size, usage }) => {
      aliveGpuBuffers += 1;
      let dead = false;
      return { size, usage, destroy: () => { if (!dead) { dead = true; aliveGpuBuffers -= 1; } } };
    },
    queue: {
      writeBuffer: (_buf, dstOffset, _src, srcOffset, byteLength) => {
        writes.push({ dstOffset, srcOffset, byteLength });
      },
    },
  };
  const gl = {
    UNIFORM_BUFFER: 0x8a11,
    DYNAMIC_DRAW: 0x88e8,
    createBuffer: () => { aliveGlUbos += 1; return { id: aliveGlUbos }; },
    deleteBuffer: () => { aliveGlUbos -= 1; },
    bindBuffer: () => {},
    bufferData: () => {},
    bufferSubData: (_target, dstByteOffset, _src, srcFloatOffset, floatLen) => {
      glSubWrites.push({ dstByteOffset, srcFloatOffset, byteLength: floatLen * 4 });
    },
  };
  return { device, gl, writes, glSubWrites, getAlive: () => ({ aliveGpuBuffers, aliveGlUbos }) };
}

test('D135-01 [P0]: 2,000 异构单物体跨 6 个 FT_PBR 变体分桶排序（pipelineSwitches <= 6 · drawCalls === visibleCount）', () => {
  assert.equal(FT_SRP_PER_OBJECT_PAYLOAD_BYTES, 144);
  assert.equal(FT_SRP_DEFAULT_ALIGN_BYTES, 256);
  assert.ok(WGSL_FT_SRP_SINGLE_OBJECT_SHADER.includes('struct FtSrpPerObjectUniforms'));

  const THREE = createMockThree();
  const scene = new THREE.Group();
  const { device, writes, getAlive } = createMockWebGpuAndGl();
  const geos = Array.from({ length: 12 }, (_, i) => ({
    id: `geo_${i}`, vertexBuffer: { vb: i }, indexBuffer: { ib: i }, indexCount: 36 + i * 6,
  }));
  const mats = Array.from({ length: 18 }, (_, i) => {
    const vKey = FT_PBR_VARIANT_CATALOG[i % 6].variantKey;
    return { id: `mat_${i}`, userData: { ftShaderVariantKey: vKey }, pipeline: { vKey }, bindGroup: { bg: i } };
  });

  const disp = createSceneRenderTrackDispatcher({
    THREE, scene, geometries: geos, materials: mats, device, cullDistance: 1000,
    preferredTrack: SCENE_RENDER_TRACKS.SINGLE_OBJECT,
  });

  // 故意打乱变体顺序（相邻物体变体均不同，旧架构将产生 ~2,000 次 Pipeline 切换！）
  const items = [];
  for (let i = 0; i < 2000; i += 1) {
    const mIdx = (i * 7 + 5) % mats.length;
    const gIdx = (i * 11 + 3) % geos.length;
    items.push({
      itemId: `obj_${i}`, x: (i % 50) * 2 - 50, y: 0, z: -Math.floor(i / 50) * 2,
      scale: 1, radius: 1, geometry: geos[gIdx], material: mats[mIdx], materialKey: `mat_${mIdx}`,
      r: (i % 10) / 10, g: 0.5, b: 0.8, roughness: 0.3, metallic: 0.2,
    });
  }
  disp.setInstances(items);
  const cam = { position: { x: 0, y: 10, z: 20 } };
  const st1 = disp.update(cam, { enableFrustum: false });
  assert.equal(st1.visibleTotal, 2000);
  assert.equal(st1.drawCalls, 2000, '异构单物体必须保持正常逐物体 DrawCall 调用');
  assert.equal(st1.bucketCount, 6, 'FT_PBR 6 变体应精确聚为 6 个桶');
  assert.ok(st1.pipelineSwitches <= 6 && st1.pipelineSwitches === 6, `pipelineSwitches 必须 <= 6，实测 ${st1.pipelineSwitches}`);
  assert.equal(st1.bindGroupSwitches, 18, '同变体桶内按材质二次聚合，18 种材质仅切 18 次 BindGroup');
  assert.equal(st1.dirtyUploadBytes, 2000 * 256, '首帧一次性合并上传 2,000 * 256B');
  assert.equal(writes.length, 1, '首帧连续 2,000 槽必须合并为 1 次 writeBuffer');

  // 校验 Three.js renderOrder 与 group.children 严格按变体桶连续排布
  const children = disp.srpSingleBatcher.group.children;
  assert.equal(children.length, 2000);
  let variantTransitions = 0;
  for (let i = 1; i < children.length; i += 1) {
    assert.ok(children[i].renderOrder > children[i - 1].renderOrder);
    if (children[i].userData.ftShaderVariantKey !== children[i - 1].userData.ftShaderVariantKey) variantTransitions += 1;
  }
  assert.equal(variantTransitions, 5, 'Three.js 渲染序在 2,000 物体间仅发生 5 次变体边界切换');

  // 校验原生 WebGPU RenderPass 编码器真实指令流：严格 6 次 setPipeline、2,000 次 drawIndexed、256B 动态偏移对齐
  let hwPipeCalls = 0, hwBg0Calls = 0, hwBg1Calls = 0, hwVbCalls = 0, hwDraws = 0;
  const mockPass = {
    setPipeline: () => { hwPipeCalls += 1; },
    setBindGroup: (idx, _bg, dyn) => {
      if (idx === 0) { hwBg0Calls += 1; assert.equal(dyn[0] % 256, 0, 'WebGPU 动态 Uniform 偏移必须严格 256B 对齐'); }
      if (idx === 1) hwBg1Calls += 1;
    },
    setVertexBuffer: () => { hwVbCalls += 1; },
    setIndexBuffer: () => {},
    drawIndexed: () => { hwDraws += 1; },
    draw: () => { hwDraws += 1; },
  };
  disp.srpSingleBatcher.encodeWebGpuPass(mockPass, { perFrameBindGroup: { frameBg: true }, useDynamicOffset: true });
  assert.equal(hwPipeCalls, 6, 'WebGPU setPipeline 必须严格仅调用 6 次（降幅 99.7%）');
  assert.equal(hwBg1Calls, 18);
  assert.equal(hwBg0Calls, 2000);
  assert.ok(hwVbCalls <= 18 * 12, '同材质+同几何体相邻绘制自动省去重复 VB/IB 绑定');
  assert.equal(hwDraws, 2000);

  disp.dispose();
  assert.equal(getAlive().aliveGpuBuffers, 0);
});

test('D135-02 [P0]: 16B/256B 对齐校验 + 静止帧 0 B 上传 + 边界/跨词/非连续脏区精准合并 + 非均匀缩放逆转置法线', () => {
  assert.throws(() => createFtSrpPerObjectBuffer({ slotAlignmentBytes: 24 }), /RangeError|multiple of 16/);
  const tightBuf = createFtSrpPerObjectBuffer({ slotAlignmentBytes: 16 });
  assert.equal(tightBuf.slotStrideBytes, 144, '16B 对齐紧凑模式步幅应为 144B');
  tightBuf.dispose();
  const midBuf = createFtSrpPerObjectBuffer({ slotAlignmentBytes: 32 });
  assert.equal(midBuf.slotStrideBytes, 160, '32B 对齐模式步幅应为 160B');
  midBuf.dispose();

  const { device, gl, writes, glSubWrites, getAlive } = createMockWebGpuAndGl();
  const batcher = createFtSrpSingleObjectBatcher({ device, gl, initialCapacity: 2048, slotAlignmentBytes: 256 });
  const list = Array.from({ length: 2000 }, (_, i) => ({
    itemId: i, x: i * 0.5, y: 0, z: 0, r: 0, g: 0.5, b: 1, roughness: 0, metallic: 0,
  }));
  batcher.setInstances(list);
  batcher.update({ position: { x: 0, y: 0, z: 0 } });
  writes.length = 0; glSubWrites.length = 0;

  // 1. 合法 0 值保护（r=0, roughness=0, metallic=0 绝不被误判为 NaN 或覆写默认值）
  const view = batcher.getPerObjectBufferView();
  assert.equal(view[28], 0); assert.equal(view[32], 0); assert.equal(view[33], 0);

  // 2. 静止帧严格 0 B 上传、0 writeBuffer 调用
  for (let f = 0; f < 5; f += 1) {
    const stStatic = batcher.update({ position: { x: 0, y: 0, z: 0 } });
    assert.equal(stStatic.dirtyUploadBytes, 0, '静止帧必须上传 0 B');
    assert.equal(stStatic.dirtyRangeCount, 0);
  }
  assert.equal(writes.length, 0);
  assert.equal(glSubWrites.length, 0);

  // 3. 单帧仅改 10 个槽位（首槽 0 + 跨 32 位边界连续 8 槽 29..36 + 末槽 1999）：必须精确拆为 3 段共 2,560 B！
  const nonUniformMat = new Float32Array([2, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 4, 0, 9, 8, 7, 1]);
  batcher.updateObject(0, { matrix16: nonUniformMat });
  for (let s = 29; s <= 36; s += 1) batcher.updateObject(s, { x: s + 100 });
  batcher.updateObject(1999, { roughness: 0.92 });

  const stDirty = batcher.update({ position: { x: 0, y: 0, z: 0 } });
  assert.equal(stDirty.dirtyUploadBytes, 10 * 256, '仅改 10 个物体必须只上传 10 * 256B = 2,560B');
  assert.equal(stDirty.dirtyRangeCount, 3, '首槽 + 跨词连续8槽 + 末槽应精确合并为 3 段非连续脏区');
  assert.deepEqual(writes.map((w) => [w.dstOffset, w.byteLength]), [
    [0, 256],
    [29 * 256, 8 * 256],
    [1999 * 256, 256],
  ]);
  assert.equal(glSubWrites.length, 3, 'WebGL2 UBO bufferSubData 必须同步执行 3 段增量更新');

  // 4. 校验槽 0 的非均匀缩放 (2, 0.5, 4) 逆转置法线矩阵 = diag(0.5, 2.0, 0.25) 与奇异矩阵防 NaN
  assert.ok(Math.abs(view[16] - 0.5) < 1e-6 && Math.abs(view[21] - 2.0) < 1e-6 && Math.abs(view[26] - 0.25) < 1e-6);
  batcher.updateObject(0, { matrix16: new Float32Array(16) });
  assert.equal(Number.isNaN(view[16]), false);
  assert.equal(view[16], 1);

  batcher.dispose();
  assert.deepEqual(getAlive(), { aliveGpuBuffers: 0, aliveGlUbos: 0 });
});

test('D135-03 [P0]: 零拷贝直连 ECS SoA / FtSceneGraphRenderBridge + setItemVisible + freeSlots 复用 + 原点漂移 0 误差', () => {
  const THREE = createMockThree();
  const scene = new THREE.Group();
  const { device, getAlive } = createMockWebGpuAndGl();
  const registry = createFtComponentRegistry();
  const world = new FtSceneGraphWorld({ worldName: 'SrpEcsWorld' });
  const mats = FT_PBR_VARIANT_CATALOG.map((v, idx) => ({ id: `m_${idx}`, userData: { ftShaderVariantKey: v.variantKey } }));

  const disp = createSceneRenderTrackDispatcher({
    THREE, scene, geometries: [{ id: 'g0' }], materials: mats, device,
    preferredTrack: SCENE_RENDER_TRACKS.SINGLE_OBJECT,
  });
  const bridge = createFtSceneGraphRenderBridge({
    world,
    dispatcher: disp,
    resolveMaterial: (slot) => mats[((slot.materialId % 6) + 6) % 6],
  });

  const gos = [];
  for (let i = 0; i < 120; i += 1) {
    const go = world.createGameObject({ name: `E_${i}`, position: [i, 1, -i * 0.5] });
    go.addComponent(registry.instantiate('FtMeshRenderer', {
      materialId: i % 6, color: '#4488cc', roughness: 0.4, metallic: 0.1,
    }).component);
    gos.push(go);
  }
  const cam = { position: { x: 0, y: 0, z: 0 } };
  const s1 = bridge.sync(cam);
  assert.equal(s1.trackStats.visibleTotal, 120);
  assert.equal(s1.trackStats.pipelineSwitches, 6);

  // 静止帧通过 Bridge -> Dispatcher -> SRP Batcher 全链 0 B 上传
  const s2 = bridge.sync(cam);
  assert.equal(s2.dispatcherUpdated, false);
  assert.equal(s2.trackStats.dirtyUploadBytes, 0);

  // 仅移动 3 个实体 + 修改 2 个实体材质属性：原地增量更新 5 槽 (5 * 256B)，绝不重建 Mesh！
  const firstMeshRef = disp.srpSingleBatcher.group.children[0];
  gos[5].transform.setLocalPosition(25, 4, -8);
  gos[6].transform.setLocalPosition(26, 4, -8);
  gos[7].transform.setLocalPosition(27, 4, -8);
  gos[40].getComponent('FtMeshRenderer').props.roughness = 0.88;
  gos[90].getComponent('FtMeshRenderer').props.metallic = 0.95;
  const s3 = bridge.sync(cam);
  assert.equal(s3.dispatcherUpdated, true);
  assert.equal(s3.trackStats.dirtyUploadBytes, 5 * 256, 'Bridge 增量联动必须仅上传变动的 5 个槽位');
  assert.equal(disp.srpSingleBatcher.group.children[0], firstMeshRef, '增量更新严禁销毁重建既有 THREE.Mesh');

  // setItemVisible 隐藏整个变体桶（materialId===0 共 20 个实体）后 pipelineSwitches 自动从 6 降至 5
  for (let i = 0; i < 120; i += 6) disp.setItemVisible(gos[i].entityId, false);
  const sHide = disp.update(cam);
  assert.equal(sHide.visibleTotal, 100);
  assert.equal(sHide.pipelineSwitches, 5, '整桶隐藏后必须跳过该桶 setPipeline');
  for (let i = 0; i < 120; i += 6) disp.setItemVisible(gos[i].entityId, true);

  // 原点漂移往返 0.000000 误差
  const buf = disp.srpSingleBatcher.getPerObjectBufferView();
  const slot0 = disp.srpSingleBatcher.getSlotIndex(gos[0].entityId);
  const xBefore = buf[slot0 * 64 + 12], zBefore = buf[slot0 * 64 + 14];
  bridge.applyOriginShift(100, -50, 200);
  bridge.applyOriginShift(-100, 50, -200);
  assert.equal(Math.abs(buf[slot0 * 64 + 12] - xBefore), 0);
  assert.equal(Math.abs(buf[slot0 * 64 + 14] - zBefore), 0);

  // 直连 batcher.syncFromEcsWorld + 动态销毁 24 实体再新建 24 实体：freeSlots 100% 复用，highWaterSlot 零膨胀
  const directBatcher = createFtSrpSingleObjectBatcher({ device });
  directBatcher.syncFromEcsWorld(world);
  assert.equal(directBatcher.update(cam).dirtyUploadBytes, 120 * 256);
  directBatcher.syncFromEcsWorld(world);
  assert.equal(directBatcher.update(cam).dirtyUploadBytes, 0, 'syncFromEcsWorld 静止帧必须 0 B 上传');
  const hwBefore = directBatcher.getStats().highWaterSlot;
  for (let i = 0; i < 24; i += 1) gos[i].destroy();
  directBatcher.syncFromEcsWorld(world);
  assert.equal(directBatcher.activeCount, 96);
  assert.equal(directBatcher.getStats().freeSlotCount, 24);
  for (let i = 0; i < 24; i += 1) {
    const gNew = world.createGameObject({ name: `Re_${i}`, position: [i, 2, 0] });
    gNew.addComponent(registry.instantiate('FtMeshRenderer', { materialId: i % 6 }).component);
  }
  directBatcher.syncFromEcsWorld(world);
  assert.equal(directBatcher.activeCount, 120);
  assert.equal(directBatcher.getStats().highWaterSlot, hwBefore, '动态增删必须 100% 复用 freeSlots 零槽位泄漏');

  directBatcher.dispose(); bridge.dispose(); disp.dispose();
  assert.equal(getAlive().aliveGpuBuffers, 0);
});

test('D135-04 [P0]: 1,000 帧稳态零返回对象分配 + 4 轮四轨切换/销毁 +0/+0 + L3 代码卫生红线', () => {
  const THREE = createMockThree();
  const scene = new THREE.Group();
  const { device, gl, getAlive } = createMockWebGpuAndGl();

  for (let round = 0; round < 4; round += 1) {
    const disp = createSceneRenderTrackDispatcher({
      THREE, scene, geometries: [{ id: 'g0', attributes: { position: { array: new Float32Array(9) } } }],
      materials: [{ id: 'm0' }], device, gl, preferredTrack: SCENE_RENDER_TRACKS.SINGLE_OBJECT,
    });
    const objs = Array.from({ length: 500 }, (_, i) => ({ itemId: i, x: i, y: 0, z: 0, variantIndex: i % 6 }));
    disp.setInstances(objs);
    const cam = { position: { x: 250, y: 0, z: 0 } };
    const firstRef = disp.update(cam);
    for (let f = 0; f < 250; f += 1) {
      const curRef = disp.update(cam);
      assert.equal(curRef, firstRef, '稳态热路径必须复用同一统计槽对象实现零临时对象分配');
      assert.equal(curRef.dirtyUploadBytes, 0);
    }
    disp.setTrack(SCENE_RENDER_TRACKS.FT_INSTANCE);
    disp.setTrack(SCENE_RENDER_TRACKS.SINGLE_OBJECT);
    disp.dispose();
    assert.equal(scene.children.length, 0, `第 ${round + 1} 轮 dispose 后场景子节点必须归 0`);
    assert.deepEqual(getAlive(), { aliveGpuBuffers: 0, aliveGlUbos: 0 }, `第 ${round + 1} 轮 GPU/UBO 缓冲必须归 0`);
  }

  // 静态代码卫生校验：FtSrpSingleObjectBatcher <= 380L、全部模块 <= 420L、0 空 catch、0 盘符、0 L4 反向导入
  const reCatch = new RegExp('catch\\s*(?:\\([^)]*\\))?\\s*\\{\\s*\\}');
  const reDrive = new RegExp('(?:file:///[A-Za-z]:|\\b[A-Za-z]:\\\\)');
  const checkFiles = [
    ['rendering/pipeline/FtSrpSingleObjectBatcher.js', 380],
    ['rendering/pipeline/FtSrpPerObjectBuffer.js', 320],
    ['rendering/pipeline/SceneRenderTrackDispatcher.js', 260],
    ['rendering/pipeline/FtSceneGraphRenderBridge.js', 320],
  ];
  for (const [rel, maxL] of checkFiles) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxL, `${rel} 行数 ${lines} 超出预算 ${maxL}L`);
    assert.equal(reCatch.test(src), false, `${rel} 存在空 catch`);
    assert.equal(reDrive.test(src), false, `${rel} 存在硬编码盘符`);
    assert.doesNotMatch(src, /from\s+['"][^'"]*(?:editor|mcp)\//, `L3 ${rel} 严禁反向导入 editor/ 或 mcp/`);
  }
});
