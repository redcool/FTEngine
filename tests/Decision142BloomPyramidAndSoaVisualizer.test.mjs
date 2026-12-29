// Decision142BloomPyramidAndSoaVisualizer.test.mjs — 决策 #142 Wave 1 (T-20261229-027) 专项回归单测（<=380L）。
// 覆盖：1) SimpleBloom Jimenez 13-Tap 双线性预滤/下采 + 4 级 (1/2→1/4→1/8→1/16) 9-Tap Tent 渐进金字塔、稳态 0 BindGroup、原位合流与 4 轮 +0/+0；
//       2) 远景 1px 金佛像高光 16 相位零漏采、中心单峰无 4 角重影、径向单调平滑无色块断层与保色 Soft-Reinhard 数学证明；
//       3) FtEcsSoaMemoryInspectorPanel 顶层 GO (UUID/entityId/64-bit掩码) ↔ 10 大 SoA 连续池透视、双向选中、O(1) swap-remove 与 Play 原位跳动；
//       4) WebBundlePackager --release 0 B 物理剥离 + 代码卫生红线审计。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createFtConfigRegistry } from '../foundation/config-system/index.js';
import {
  SIMPLE_BLOOM_PYRAMID_LEVELS,
  WGSL_WEBGPU_SIMPLE_BLOOM_PREFILTER,
  WGSL_WEBGPU_SIMPLE_BLOOM_DOWNSAMPLE,
  WGSL_WEBGPU_SIMPLE_BLOOM_UPSAMPLE_TENT,
  WGSL_WEBGPU_SIMPLE_BLOOM_COMPOSITE,
  WGSL_WEBGPU_SIMPLE_BLOOM_INPLACE_ADD,
  computeSimpleBloomPyramidSizes,
  evaluateSimpleBloomPyramidCpu,
  createWebGpuSimpleBloomPass,
} from '../foundation/post-process/index.js';
import {
  createFtSceneGraphWorld,
  createFtComponentRegistry,
  createFtSceneTransactionBus,
  stepFtAnimatorsSoa,
} from '../foundation/scene-graph/index.js';
import { createEditorPanelWindowManager } from '../editor/EditorPanelWindowManager.js';
import {
  SOA_MEMORY_POOL_TABS,
  formatEntityMask64,
  createFtEcsSoaMemoryInspectorPanel,
} from '../editor/FtEcsSoaMemoryInspectorPanel.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

function createMockWebGpuEnv() {
  globalThis.GPUBufferUsage ||= { UNIFORM: 0x40, COPY_DST: 0x08 };
  globalThis.GPUTextureUsage ||= { STORAGE_BINDING: 0x08, TEXTURE_BINDING: 0x04, COPY_DST: 0x02 };
  let liveTex = 0, liveBuf = 0, bgCalls = 0, computeDispatches = 0, renderDraws = 0, tsWrites = 0;
  const mkPass = () => ({
    setPipeline() {}, setBindGroup() {},
    dispatchWorkgroups() { computeDispatches += 1; },
    draw() { renderDraws += 1; },
    end() {},
  });
  const encoder = {
    beginComputePass(d) { if (d?.timestampWrites) tsWrites += 1; return mkPass(); },
    beginRenderPass(d) { if (d?.timestampWrites) tsWrites += 1; return mkPass(); },
  };
  const device = {
    createShaderModule: ({ code }) => ({ code }),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createSampler: () => ({ linear: true }),
    createBindGroup: () => { bgCalls += 1; return { id: bgCalls }; },
    createBuffer: ({ size }) => { liveBuf += 1; let dead = false; return { size, destroy() { if (!dead) { dead = true; liveBuf -= 1; } } }; },
    createTexture: ({ size }) => { liveTex += 1; let dead = false; return { size, createView: () => ({ size }), destroy() { if (!dead) { dead = true; liveTex -= 1; } } }; },
    queue: { writeBuffer() {}, writeTexture() {} },
  };
  return {
    device, encoder,
    get liveTex() { return liveTex; },
    get liveBuf() { return liveBuf; },
    get bgCalls() { return bgCalls; },
    get computeDispatches() { return computeDispatches; },
    get renderDraws() { return renderDraws; },
    get tsWrites() { return tsWrites; },
    resetFrameCounters() { bgCalls = 0; computeDispatches = 0; renderDraws = 0; tsWrites = 0; },
  };
}

function createMiniDom() {
  const byId = new Map();
  const mkNode = (tag) => {
    const listeners = new Map(), classes = new Set();
    const node = {
      tagName: String(tag).toUpperCase(), id: '', className: '', textContent: '', title: '', type: '',
      dataset: {}, style: {}, children: [], parentElement: null,
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        toggle: (c, f) => { const on = f === undefined ? !classes.has(c) : Boolean(f); if (on) classes.add(c); else classes.delete(c); return on; },
        contains: (c) => classes.has(c),
      },
      appendChild(ch) { if (ch) { ch.parentElement = node; node.children.push(ch); if (ch.id) byId.set(ch.id, ch); } return ch; },
      append(...chs) { chs.forEach((c) => node.appendChild(c)); },
      replaceChildren(...chs) { node.children.forEach((c) => { c.parentElement = null; }); node.children = []; node.append(...chs); },
      remove() { if (node.parentElement) { node.parentElement.children = node.parentElement.children.filter((x) => x !== node); node.parentElement = null; } },
      addEventListener(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, new Set()); listeners.get(ev).add(fn); },
      removeEventListener(ev, fn) { listeners.get(ev)?.delete(fn); },
      trigger(ev, payload = {}) { for (const fn of [...(listeners.get(ev) || [])]) fn({ currentTarget: node, target: node, ...payload }); },
      listenerCount() { let n = 0; for (const s of listeners.values()) n += s.size; return n; },
    };
    return node;
  };
  const head = mkNode('head'), body = mkNode('body');
  const doc = {
    head, body,
    createElement: (tag) => mkNode(tag),
    getElementById: (id) => byId.get(id) || null,
  };
  const walk = (n, out = []) => { out.push(n); for (const c of n.children) walk(c, out); return out; };
  return { doc, body, mkNode, walk };
}

test('TC-D142-01 [P0]: SimpleBloom 4 级金字塔 (1/2→1/4→1/8→1/16) + 稳态 0.00 BindGroup/帧 + 原位合流 + 4 轮 +0/+0', () => {
  assert.equal(SIMPLE_BLOOM_PYRAMID_LEVELS, 4);
  assert.deepEqual(computeSimpleBloomPyramidSizes(3840, 2160, 4), [[1920, 1080], [960, 540], [480, 270], [240, 135]]);
  assert.deepEqual(computeSimpleBloomPyramidSizes(1920, 1080, 4), [[960, 540], [480, 270], [240, 135], [120, 68]]);

  for (const wgsl of [
    WGSL_WEBGPU_SIMPLE_BLOOM_PREFILTER, WGSL_WEBGPU_SIMPLE_BLOOM_DOWNSAMPLE,
    WGSL_WEBGPU_SIMPLE_BLOOM_UPSAMPLE_TENT, WGSL_WEBGPU_SIMPLE_BLOOM_COMPOSITE, WGSL_WEBGPU_SIMPLE_BLOOM_INPLACE_ADD,
  ]) {
    assert.equal(/\bvar<storage\b/.test(wgsl), false, 'SimpleBloom 金字塔严禁使用 Storage Buffer');
    assert.match(wgsl, /textureSampleLevel/, '各级金字塔采样必须采用硬件双线性 textureSampleLevel');
  }
  assert.doesNotMatch(WGSL_WEBGPU_SIMPLE_BLOOM_PREFILTER, /textureLoad\(/, 'Mip 0 预滤必须淘汰旧版漏采 textureLoad 点采');
  assert.match(WGSL_WEBGPU_SIMPLE_BLOOM_PREFILTER, /karisWeight/, 'Mip 0 预滤须包含 5 组 Karis 抗亚像素萤火虫加权');

  const env = createMockWebGpuEnv();
  const reg = createFtConfigRegistry();
  const baseListeners = reg.getDiagnostics?.().listenerCount ?? 0;
  const hdrA = { id: 'hdrA' }, hdrB = { id: 'hdrB' };
  const fakeTsFrame = { passWrites: (bk) => ({ bucket: bk }) };

  for (let round = 0; round < 4; round += 1) {
    const bloom = createWebGpuSimpleBloomPass({ device: env.device, configRegistry: reg, enabled: true });
    for (let f = 0; f < 14; f += 1) {
      if (f === 2) env.resetFrameCounters();
      const src = (f & 1) === 0 ? hdrA : hdrB;
      const res = bloom.encode(env.encoder, { width: 3840, height: 2160, hdrSrcView: src, hdrDstView: src, inPlaceAdditive: true, tsFrame: fakeTsFrame });
      assert.equal(res, 'in_place');
    }
    assert.equal(env.bgCalls, 0, `第 ${round + 1} 轮 4K 原位合流稳态 12 帧 GPUBindGroup 新建必须严格为 0`);
    // 每帧 4 级下采 + 3 级 Tent 上采 = 7 次 Compute Dispatch + 1 次原位全屏三角形 Draw
    assert.equal(env.computeDispatches, 12 * 7);
    assert.equal(env.renderDraws, 12);
    assert.equal(env.tsWrites, 12 * 2);

    const st4k = bloom.getStats();
    assert.equal(st4k.pyramidLevels, 4);
    assert.deepEqual(st4k.pyramidSizes, [[1920, 1080], [960, 540], [480, 270], [240, 135]]);
    assert.equal(st4k.halfResActive, true);

    // 验证显式 Compute 合成模式与 1080p 变分辨率重建同样 0 泄漏
    assert.equal(bloom.encode(env.encoder, { width: 1920, height: 1080, hdrSrcView: hdrA, hdrDstView: hdrB, inPlaceAdditive: false }), true);
    assert.deepEqual(bloom.getStats().pyramidSizes[0], [960, 540]);
    bloom.dispose();
  }
  assert.equal(env.liveTex, 0, '4 轮金字塔创建/变分辨率/销毁后纹理必须严格 +0');
  assert.equal(env.liveBuf, 0, '4 轮金字塔创建/变分辨率/销毁后 Uniform 缓冲必须严格 +0');
  assert.equal(reg.getDiagnostics?.().listenerCount ?? 0, baseListeners, '4 轮销毁后 ConfigRegistry 监听器必须严格归零');
});

test('TC-D142-02 [P0]: 远景 1px 金佛像高光 16 相位零漏采 + 中心单峰无 4 角重影 + 径向平滑无色块断层', () => {
  const W = 64, H = 64;
  // 采用人类截图实测参数：intensity=1.36, threshold=0.50, softKnee=0.45, bloomClamp=1.00
  const params = { intensity: 1.36, threshold: 0.50, softKnee: 0.45, bloomClamp: 1.00 };
  const lumaAt = (buf, x, y) => {
    const i = (y * W + x) * 3;
    return buf[i] * 0.2126 + buf[i + 1] * 0.7152 + buf[i + 2] * 0.0722;
  };

  // 1) 遍历 4x4 = 16 个奇偶亚对齐像素位置：旧版 1/4 textureLoad 会漏掉 75% 像素变 0，新版 16/16 全覆盖且总能量高度一致
  const energies = [];
  for (let dy = 0; dy < 4; dy += 1) {
    for (let dx = 0; dx < 4; dx += 1) {
      const img = new Float32Array(W * H * 3);
      for (let p = 0; p < W * H; p += 1) { img[p * 3] = 0.22; img[p * 3 + 1] = 0.18; img[p * 3 + 2] = 0.14; }
      const px = 30 + dx, py = 30 + dy;
      img[(py * W + px) * 3] = 6.5; img[(py * W + px) * 3 + 1] = 4.4; img[(py * W + px) * 3 + 2] = 0.9;
      const { bloomOut } = evaluateSimpleBloomPyramidCpu(img, W, H, params);
      let sumE = 0;
      for (let i = 0; i < bloomOut.length; i += 3) sumE += bloomOut[i] * 0.2126 + bloomOut[i + 1] * 0.7152 + bloomOut[i + 2] * 0.0722;
      energies.push(sumE);
    }
  }
  const minE = Math.min(...energies), maxE = Math.max(...energies);
  assert.ok(minE > 1.0 && (minE / maxE) >= 0.88, `16 相位远景 1px 高光严禁漏采闪灭: min=${minE.toFixed(4)}, max=${maxE.toFixed(4)}, ratio=${(minE / maxE).toFixed(3)}`);

  // 2) 单峰无 4 角重影 + 径向严格单调平滑衰减 + 保色 Soft-Reinhard 金黄色相不泛白
  const cx = 32, cy = 32;
  const src = new Float32Array(W * H * 3);
  src[(cy * W + cx) * 3] = 12.0; src[(cy * W + cx) * 3 + 1] = 8.0; src[(cy * W + cx) * 3 + 2] = 1.2;
  const { bloomOut } = evaluateSimpleBloomPyramidCpu(src, W, H, params);

  const cIdx = (cy * W + cx) * 3;
  assert.ok(bloomOut[cIdx] <= params.bloomClamp + 1e-6, '输出能量须受 bloomClamp 严格约束');
  const hueRatio = bloomOut[cIdx] / Math.max(1e-6, bloomOut[cIdx + 1]);
  assert.ok(Math.abs(hueRatio - (12.0 / 8.0)) < 0.08, `保色 Soft-Reinhard 须保留黄金高光 R/G 色相比例 (1.50 vs ${hueRatio.toFixed(3)})`);

  // 验证中心点为全局极大值（绝无旧版 ±1.25 4-corner 中心黑洞重影）且水平/对角线径向单调平滑下降
  const radialX = [];
  for (let r = 0; r <= 14; r += 1) radialX.push(lumaAt(bloomOut, cx + r, cy));
  assert.ok(radialX[0] >= radialX[1] && radialX[1] > radialX[3] && radialX[3] > radialX[6] && radialX[6] > radialX[12] && radialX[12] > 0,
    `4 级金字塔径向衰减必须单调丝滑且具备宽广电影光晕尾翼: ${radialX.map((v) => v.toFixed(4)).join(', ')}`);
  const diagCorner = lumaAt(bloomOut, cx + 2, cy + 2);
  const axisSide = lumaAt(bloomOut, cx + 2, cy);
  assert.ok(diagCorner < radialX[0] && diagCorner < axisSide * 1.05, '对角线严禁出现 4 角撕裂重影峰值');

  // 二阶差分平滑度校验（无 4x4 阶梯方块断层）
  let maxSecondDiff = 0;
  for (let r = 2; r <= 12; r += 1) {
    const d2 = Math.abs(radialX[r + 1] - 2 * radialX[r] + radialX[r - 1]);
    if (d2 > maxSecondDiff) maxSecondDiff = d2;
  }
  assert.ok(maxSecondDiff < radialX[0] * 0.32, `径向二阶差分必须平滑无阶梯色块跳变: maxD2=${maxSecondDiff.toFixed(5)}, peak=${radialX[0].toFixed(5)}`);
});

test('TC-D142-03 [P0]: FtEcsSoaMemoryInspectorPanel 10 池 16B 对齐透视 + 双向选中 + O(1) swap-remove + Play 原位跳动 + 4 轮 +0/+0', () => {
  assert.equal(SOA_MEMORY_POOL_TABS.length, 10, '必须覆盖 TransformSoA + 全部 9 大内置 SoA 组件池');
  const mFmt = formatEntityMask64(0b0010_0101, 0x12);
  assert.equal(mFmt.hex, '0x00000012_00000025');
  assert.equal(mFmt.binLow16, '0000_0000_0010_0101');

  const dom = createMiniDom();
  const registry = createFtComponentRegistry();
  const world = createFtSceneGraphWorld({ worldName: 'SoA_Visualizer_Test', isEditMode: true });
  const bus = createFtSceneTransactionBus({ world, registry });

  const goA = world.createGameObject({ id: 'go_alpha', name: 'Alpha_Turret', position: [1, 2, 3] });
  goA.addComponent(registry.instantiate('FtMeshRenderer', { color: '#ff8800', roughness: 0.4 }).component);
  goA.addComponent(registry.instantiate('FtCollider', { shape: 'box', size: [1, 2, 1] }).component);

  const goB = world.createGameObject({ id: 'go_bravo', name: 'Bravo_MidCrate', position: [4, 0.5, -2] });
  goB.addComponent(registry.instantiate('FtMeshRenderer', { color: '#38bdf8', roughness: 0.6 }).component);
  goB.addComponent(registry.instantiate('FtAudioSource', { volume: 0.8 }).component);

  const goC = world.createGameObject({ id: 'go_charlie', name: 'Charlie_TailKnight', position: [8, 1, 5] });
  goC.addComponent(registry.instantiate('FtMeshRenderer', { color: '#eab308', metallic: 0.75 }).component);
  goC.addComponent(registry.instantiate('FtAnimator', { clipName: 'Run', speed: 2.0, playing: true }).component);
  goC.addComponent(registry.instantiate('FtParticleEmitter', { emitRate: 40 }).component);
  goC.addComponent(registry.instantiate('FtLightComponent', { intensity: 12 }).component);
  goC.addComponent(registry.instantiate('FtCameraComponent', { fovDeg: 60 }).component);
  goC.addComponent(registry.instantiate('FtRenderTrackBridgeComponent', { instanceCount: 32 }).component);
  goC.addComponent(registry.instantiate('FtGiVolume', { priority: 5, skyVisibility: 0.2 }).component);

  // 1) 4 轮创建/打开/全 10 页签切换/销毁，WindowManager 面板与 DOM 严格 +0/+0
  const wm = createEditorPanelWindowManager({ persistLayout: false });
  for (let r = 0; r < 4; r += 1) {
    const p = createFtEcsSoaMemoryInspectorPanel({
      world, bus, registry, windowManager: wm, documentObject: dom.doc, defaultOpen: true, liveRefreshIntervalMs: 500,
    });
    for (const tab of SOA_MEMORY_POOL_TABS) {
      p.setActivePool(tab.type);
      const snap = p.getSnapshot();
      assert.equal(snap.pool.exists, true, `${tab.type} 池必须可实时透视`);
      assert.equal(snap.pool.all16ByteAligned, true, `${tab.type} 所有底层 ArrayBuffer 必须 16B 对齐`);
      assert.ok(snap.pool.totalAlignedBytes >= 16);
    }
    p.dispose();
  }
  assert.equal(dom.body.children.length, 0, '4 轮 dispose 后 body 残留节点必须为 0');

  // 2) 双向选中联动 + O(1) swap-remove 中间槽删除尾槽补洞 + Ctrl+Z 撤销还原
  let selectedFromPanel = null;
  const panel = createFtEcsSoaMemoryInspectorPanel({
    world, bus, registry, windowManager: wm, documentObject: dom.doc, defaultOpen: false,
    onSelectGameObject: (go) => { selectedFromPanel = go; },
  });
  panel.setLiveRefresh(false);
  panel.open();
  panel.setActivePool('FtMeshRenderer');
  const snapBefore = panel.getSnapshot();
  assert.equal(snapBefore.pool.count, 3);
  assert.equal(snapBefore.pool.rows[1].goId, 'go_bravo');
  assert.equal(snapBefore.pool.rows[2].goId, 'go_charlie');

  // 点击右栏 denseIndex=2 行联动选中顶层 GO
  const row2 = dom.walk(panel.rootElement).find((n) => n.tagName === 'TR' && n.dataset?.denseIndex === '2');
  assert.ok(row2, '右栏必须渲染 denseIndex=2 槽位行');
  row2.trigger('click');
  assert.equal(selectedFromPanel?.id, 'go_charlie');

  // 触发中间删除演示：删除 dense[1] (go_bravo)，验证原尾槽 dense[2] (go_charlie) 原位搬移至 dense[1]
  const swapEv = panel.triggerSwapRemoveDemo();
  assert.ok(swapEv);
  assert.equal(swapEv.removedFromDense, 1);
  assert.equal(swapEv.tailPrevDense, 2);
  assert.equal(swapEv.tailNewDense, 1);
  assert.equal(swapEv.movedTailEntityId, goC.entityId);
  const snapAfter = panel.getSnapshot();
  assert.equal(snapAfter.pool.count, 2);
  assert.equal(snapAfter.pool.rows[1].entityId, goC.entityId, '原尾槽实体必须零空洞搬移至中间槽 dense[1]');

  assert.equal(bus.undo().ok, true, 'swap-remove 演示必须走事务总线并支持 Ctrl+Z 一步无损撤销');
  assert.equal(world.objectCount, 3);

  // 3) Play 运行态底层 Float32Array (FtAnimator.normalizedTime & Transform.localPosition) 原位实时跳动
  panel.setActivePool('FtAnimator');
  const t0 = panel.getSnapshot().pool.rows[0].cells.normalizedTime;
  world.setEditMode(false);
  stepFtAnimatorsSoa(world, 0.25);
  goC.transform.setLocalPosition(12.5, 1.0, -3.25);
  panel.refresh();
  const t1 = panel.getSnapshot().pool.rows[0].cells.normalizedTime;
  assert.notEqual(t1, t0, `Play 态 FtAnimator.normalizedTime 槽位必须原位实时跳动 (${t0} -> ${t1})`);
  panel.setActivePool('Transform');
  const charlieTfRow = panel.getSnapshot().pool.rows.find((r) => r.entityId === goC.entityId);
  assert.equal(charlieTfRow.cells.localPosition, '[12.50, 1.00, -3.25]');

  panel.dispose();
  wm.dispose?.();
  world.dispose();
});

test('TC-D142-04 [P0]: FtEcsSoaMemoryInspectorPanel --release 0 B 物理剥离 + 全改动模块代码卫生红线审计', async () => {
  const budgets = [
    ['foundation/post-process/SimpleBloomPyramidMath.js', 160],
    ['foundation/post-process/WebGpuSimplePostShaders.js', 320],
    ['foundation/post-process/WebGpuSimplePostPasses.js', 415],
    ['editor/FtEcsSoaMemorySnapshot.js', 175],
    ['editor/FtEcsSoaMemoryInspectorPanel.js', 360],
    ['examples/v1100-data-driven-gameobject-editor-demo.html', 420],
  ];
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/g;
  const driveRe = /(?:file:\/\/\/[A-Za-z]:|(?:^|[\s"'`(,=])[A-Za-z]:[/\\])/;

  for (const [rel, cap] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/);
    assert.ok(lines.length <= cap, `${rel} 行数 ${lines.length}L 超出预算 ${cap}L`);
    const hdrCap = lines[0].match(/<=(\d+)L/);
    if (hdrCap) assert.ok(lines.length <= Number(hdrCap[1]), `${rel} (${lines.length}L) 超出首行预算 <=${hdrCap[1]}L`);
    assert.equal((src.match(emptyCatchRe) || []).length, 0, `${rel} 存在空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 存在硬编码盘符`);
    assert.doesNotMatch(src, /\.innerHTML\b/, `${rel} 严禁使用 .innerHTML`);
    if (rel.startsWith('foundation/')) {
      assert.doesNotMatch(src, /\bdocument\.|\bwindow\.|from\s+['"]three['"]/, `${rel} L0 严禁依赖 DOM 或 Three.js`);
    }
  }

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d142-strip-'));
  try {
    const src = path.join(tmpRoot, 'game'), out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d142-release');\n");
    for (const f of ['FtEcsSoaMemoryInspectorPanel.js', 'FtEcsSoaMemorySnapshot.js']) {
      fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', f), path.join(src, 'FTEngine', 'editor', f));
    }
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: {
        projectId: 'd142-soa-strip-check', productName: 'FTEngine D142 Audit', appIdentifier: 'com.feitu.d142audit',
        version: '0.11.2.0', semverVersion: '0.11.2', commercialMode: 'no-commercial', entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
    });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false, '--release 必须 0 B 物理剥离 editor/FtEcsSoaMemoryInspectorPanel.js');
    const audit = auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `ReleaseBundleAuditor 未通过: ${JSON.stringify(audit.violations || audit.errors)}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
