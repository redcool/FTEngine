import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  RENDER_GRAPH_STAGES,
  assertValidRenderPass,
  createRenderGraphScheduler,
  registerRenderTrack,
  createRenderTrack,
  listRenderTracks,
  assertValidRenderTrack,
  SPATIAL_CULLER_TYPES,
  createSpatialCuller,
  createMaterialArrayRegistry,
  createFtUnifiedSceneRenderer,
} from '../rendering/pipeline/index.js';

const ROOT = path.resolve(import.meta.dirname, '..');

// 正交测试投影矩阵（x/y in [-50,50], z in [-100,0]），便于确定性验证视锥剔除
const ORTHO_VP16 = new Float32Array([
  1 / 50, 0, 0, 0,
  0, 1 / 50, 0, 0,
  0, 0, -2 / 100, 0,
  0, 0, -1, 1,
]);

test('TC-V093-01: RenderGraphScheduler 严格按 L0→L6 阶段序执行、支持单 Pass 开关归因且逆序 4 轮 +0/+0 释放', () => {
  for (let round = 0; round < 4; round += 1) {
    const graph = createRenderGraphScheduler();
    const trace = [];
    const freed = [];

    graph.addPass({ name: 'present', stage: RENDER_GRAPH_STAGES.PRESENT, execute: () => trace.push('present'), dispose: () => freed.push('present') });
    graph.addPass({ name: 'cull', stage: RENDER_GRAPH_STAGES.CULL, execute: () => trace.push('cull'), dispose: () => freed.push('cull') });
    graph.addPass({ name: 'post', stage: RENDER_GRAPH_STAGES.POST, execute: () => trace.push('post'), dispose: () => freed.push('post') });
    graph.addPass({ name: 'opaque', stage: RENDER_GRAPH_STAGES.OPAQUE, execute: () => trace.push('opaque'), dispose: () => freed.push('opaque') });
    graph.addPass({ name: 'shadow', stage: RENDER_GRAPH_STAGES.SHADOW, execute: () => trace.push('shadow'), dispose: () => freed.push('shadow') });

    const r1 = graph.executeFrame({});
    assert.deepEqual(r1.order, ['cull', 'shadow', 'opaque', 'post', 'present']);
    assert.equal(r1.executed, 5);

    graph.setPassEnabled('shadow', false);
    const r2 = graph.executeFrame({});
    assert.deepEqual(r2.order, ['cull', 'opaque', 'post', 'present']);
    assert.equal(graph.getPassSummary().length, 5);

    assert.throws(() => assertValidRenderPass({ name: 'broken' }), TypeError);
    graph.dispose();
    assert.deepEqual(freed, ['present', 'post', 'opaque', 'shadow', 'cull']);
    assert.equal(graph.passCount, 0);
  }
});

test('TC-V093-02: RenderTrackRegistry 支持一行注册可扩展自定义渲染轨并严格拦截非法契约', () => {
  registerRenderTrack('custom_mesh_shader_mock', (opts) => ({
    name: 'custom_mesh_shader_mock',
    budget: opts.budget || 1000,
    update: () => ({ drawn: 42 }),
    applyOriginShift: () => {},
    getStats: () => ({ backend: 'custom_mesh_shader_mock' }),
    dispose: () => {},
  }));
  assert.ok(listRenderTracks().includes('custom_mesh_shader_mock'));
  const track = createRenderTrack('custom_mesh_shader_mock', { budget: 2048 });
  assert.equal(track.update().drawn, 42);
  assert.equal(track.getStats().backend, 'custom_mesh_shader_mock');
  assert.throws(() => assertValidRenderTrack({ update() {} }), TypeError);
  track.dispose();
});

test('TC-V093-03: FtUnifiedSceneRenderer 支持运行期热切换全部 4 种 ISpatialCuller 且喂入相同数据产出一致结果', async () => {
  const items = [
    { id: 'hero_a', x: 0, y: 0, z: -20, radius: 2, isStatic: true },
    { id: 'npc_b',  x: 15, y: 5, z: -60, radius: 2, isStatic: false },
    { id: 'far_c',  x: 300, y: 0, z: -20, radius: 2, isStatic: true },
  ];
  const unified = await createFtUnifiedSceneRenderer({
    cullerType: SPATIAL_CULLER_TYPES.CULLING_GROUP,
    cullerOptions: { distanceBands: [35, 90, 200] },
    instances: items,
    enableCpuHiZ: false,
  });

  const mockCam = { position: { x: 0, y: 0, z: 0 }, fov: 54, near: 0.5, updateMatrixWorld() {} };
  for (const cullerType of Object.values(SPATIAL_CULLER_TYPES)) {
    unified.switchCuller(cullerType, { distanceBands: [35, 90, 200] }, items);
    unified.update(mockCam, { vp16: ORTHO_VP16, nowMs: 16 });
    const st = unified.getStats();
    assert.equal(st.cpuCoarse.culler, cullerType);
    assert.equal(st.cpuCoarse.visibleCount, 2, `${cullerType} should see 2 visible items`);
  }

  // 验证从引擎总入口也能零拷贝使用 MaterialArrayRegistry 契约
  const matReg = createMaterialArrayRegistry();
  assert.equal(matReg.layerCount, 8);
  assert.equal(matReg.getLegendEntries().length, 8);
  unified.dispose();
  assert.equal(unified.isDisposed, true);
});

test('TC-V093-04: 架构收口新增文件规模守门（<=320L）+ 0 空 catch + 架构图谱文档完备', () => {
  const checks = [
    ['rendering/pipeline/RenderPipelineContracts.js', 210],
    ['rendering/pipeline/FtUnifiedSceneRenderer.js', 320],
  ];
  for (const [rel, cap] of checks) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} exceeded cap: ${lines} > ${cap}`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} contains empty catch`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'docs/architecture/渲染管线架构复盘与防耦合设计铁律.md')));
  assert.ok(fs.existsSync(path.join(ROOT, 'docs/architecture/FTEngine渲染引擎完整分层架构图谱.md')));
});
