// Decision163NonBlockingV1000.test.mjs — 决策 #163 Wave 1 专项回归单测（v1000 异步管线/分帧构图/固定6大菜单/Statistics与卫生护栏，<=240L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  generateDefaultWastelandPbrTextureArrayData,
  generateDefaultWastelandPbrTextureArrayDataAsync,
  buildPbrTextureArrayAsync,
} from '../foundation/virtual-mesh/VirtualMeshPbrTextureArrayBuilder.js';
import { packGpuInstancesFloat32 } from '../foundation/ft-instance/index.js';
import { buildV1000PipelinePrewarmSpecs } from '../examples/v1000-helper/V1000PipelinePrewarmSpecs.js';
import {
  createBootMetricsTracker,
  createRenderPipelineSafeAsync,
  createComputePipelineSafeAsync,
  installAsyncPrewarmCacheOnDevice,
  buildSlicedInstancesAsync,
} from '../examples/v1000-helper/V1000AsyncBootToolkit.js';
import {
  V1000_CANONICAL_MENU_GROUP_IDS,
  mountV1000CanonicalFtMenu,
  createV1000PersistentGpuStatusAndStats,
} from '../examples/v1000-helper/V1000CanonicalMenuAndHud.js';
import * as EditorMod from '../editor/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function makeMockGpuDevice({ withAsync = true } = {}) {
  const writes = [];
  const destroyed = [];
  let asyncComputeCalls = 0, asyncRenderCalls = 0, syncComputeCalls = 0, syncRenderCalls = 0;
  const dev = {
    features: { has: () => false },
    queue: { writeTexture: (...args) => writes.push(args) },
    createSampler: (desc) => ({ desc }),
    createTexture: (desc) => ({
      desc,
      createView: (v) => ({ desc, v }),
      destroy: () => destroyed.push(desc),
    }),
    createShaderModule: (desc) => ({ code: desc.code }),
    createBindGroupLayout: (desc) => ({ entries: desc.entries }),
    createPipelineLayout: (desc) => ({ bgls: desc.bindGroupLayouts }),
    createComputePipeline: (desc) => { syncComputeCalls += 1; return { kind: 'compute_sync', desc }; },
    createRenderPipeline: (desc) => { syncRenderCalls += 1; return { kind: 'render_sync', desc }; },
  };
  if (withAsync) {
    dev.createComputePipelineAsync = async (desc) => { asyncComputeCalls += 1; return { kind: 'compute_async', desc }; };
    dev.createRenderPipelineAsync = async (desc) => { asyncRenderCalls += 1; return { kind: 'render_async', desc }; };
  }
  return {
    dev, writes, destroyed,
    counts: () => ({ asyncComputeCalls, asyncRenderCalls, syncComputeCalls, syncRenderCalls }),
  };
}

test('D163-01: generateDefaultWastelandPbrTextureArrayDataAsync 与同步结果逐字节 100% 等价并按层让帧', async () => {
  const syncData = generateDefaultWastelandPbrTextureArrayData({ size: 64, layerCount: 4 });
  let yields = 0;
  const progressLog = [];
  const asyncData = await generateDefaultWastelandPbrTextureArrayDataAsync({
    size: 64, layerCount: 4, yieldEveryLayers: 1,
    yieldFn: async () => { yields += 1; },
    onProgress: (p) => progressLog.push(p),
  });
  assert.equal(asyncData.size, syncData.size);
  assert.equal(asyncData.layerCount, syncData.layerCount);
  assert.equal(asyncData.mipLevels, syncData.mipLevels);
  assert.equal(yields, 4);
  assert.equal(progressLog.length, 4);
  assert.equal(progressLog[3].progress, 1);
  for (let l = 0; l < 4; l += 1) {
    for (let m = 0; m < syncData.mipLevels; m += 1) {
      assert.equal(Buffer.compare(Buffer.from(asyncData.layers[l].albedoMips[m]), Buffer.from(syncData.layers[l].albedoMips[m])), 0);
      assert.equal(Buffer.compare(Buffer.from(asyncData.layers[l].ormMips[m]), Buffer.from(syncData.layers[l].ormMips[m])), 0);
      assert.equal(Buffer.compare(Buffer.from(asyncData.layers[l].normalMips[m]), Buffer.from(syncData.layers[l].normalMips[m])), 0);
    }
  }
});

test('D163-02: buildPbrTextureArrayAsync 分帧合成并上传全部 Mip 且正确 dispose', async () => {
  const mock = makeMockGpuDevice();
  let yields = 0;
  const res = await buildPbrTextureArrayAsync(mock.dev, {
    size: 64, layerCount: 4, yieldEveryLayers: 1,
    yieldFn: async () => { yields += 1; },
  });
  assert.equal(res.size, 64);
  assert.equal(res.layerCount, 4);
  assert.equal(res.mipLevels, 7);
  assert.equal(res.ownsTextures, true);
  assert.equal(mock.writes.length, 4 * 7 * 3);
  assert.ok(yields >= 8, `合成+上传两阶段均应分帧让出, got ${yields}`);
  res.dispose();
  assert.equal(mock.destroyed.length, 3);
});

test('D163-03: V1000AsyncBootToolkit 异步编译管线、缓存命中、平滑同步回退与分帧实例打包', async () => {
  let fakeNow = 100;
  const tracker = createBootMetricsTracker({ nowFn: () => { fakeNow += 8; return fakeNow; }, yieldFn: async () => {} });
  const asyncMock = makeMockGpuDevice({ withAsync: true });
  const cache = installAsyncPrewarmCacheOnDevice(asyncMock.dev, tracker);
  const specs = buildV1000PipelinePrewarmSpecs({ canvasFormat: 'bgra8unorm', hdrFormat: 'rgba16float' });
  await cache.prewarmSpecsAsync(specs, { batchSize: 4 });
  const cnt = asyncMock.counts();
  assert.ok(cnt.asyncComputeCalls >= 20, `应异步编译 Compute 管线, got ${cnt.asyncComputeCalls}`);
  assert.ok(cnt.asyncRenderCalls >= 10, `应异步编译 Render 管线, got ${cnt.asyncRenderCalls}`);
  assert.equal(cnt.syncComputeCalls, 0);
  assert.equal(cnt.syncRenderCalls, 0);

  // 模拟渲染器随后同步调用相同 WGSL，应 100% 命中预热缓存而不重新同步编译
  const sampleSpec = specs.find((s) => s.kind === 'compute');
  const mod = asyncMock.dev.createShaderModule({ code: sampleSpec.code });
  const hitPipe = asyncMock.dev.createComputePipeline({ layout: 'auto', compute: { module: mod, entryPoint: 'main' } });
  assert.equal(hitPipe.kind, 'compute_async');
  assert.equal(asyncMock.counts().syncComputeCalls, 0);
  const restoreStats = cache.restore();
  assert.equal(restoreStats.hitCount, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(asyncMock.dev, 'createComputePipeline'), false);

  // 不支持 Async 的 mock 设备自动回退同步
  const syncOnly = makeMockGpuDevice({ withAsync: false });
  const pC = await createComputePipelineSafeAsync(syncOnly.dev, { layout: 'auto' });
  const pR = await createRenderPipelineSafeAsync(syncOnly.dev, { layout: 'auto' });
  assert.equal(pC.kind, 'compute_sync');
  assert.equal(pR.kind, 'render_sync');

  const { instItems, instancesFloat32 } = await buildSlicedInstancesAsync(2500, { sliceSize: 500, packFn: packGpuInstancesFloat32, tracker });
  assert.equal(instItems.length, 2500);
  assert.equal(instancesFloat32.length, 2500 * 16);
  const metrics = tracker.finalize('done');
  assert.ok(metrics.asyncPipelineCount >= 30);
  assert.ok(metrics.yieldCount >= 10);
  assert.ok(Number.isFinite(metrics.maxBlockingSliceMs) && metrics.maxBlockingSliceMs >= 0);
});

test('D163-04: v1000 固定 6 大 FT 主菜单（无删减灰置）与常驻 GPU 状态 / Statistics 开关', () => {
  let statsToggled = 0;
  const menu = mountV1000CanonicalFtMenu({
    editorMod: EditorMod, container: null, windowObject: null,
    canonicalHandlers: {
      rendering_quick_statistics: () => { statsToggled += 1; },
      file_new_scene: () => {},
    },
  });
  const groups = menu.menuRegistry.listMenus();
  assert.deepEqual(groups.map((g) => g.id), [...V1000_CANONICAL_MENU_GROUP_IDS]);
  const allItems = groups.flatMap((g) => g.items);
  assert.ok(allItems.length >= 29, `固定菜单条目不应删减, got ${allItems.length}`);
  const undoItem = allItems.find((i) => i.id === 'edit_undo');
  assert.ok(undoItem, 'edit_undo 必须保留原位');
  assert.equal(undoItem.enabled, false, '未支持操作必须灰置而非删减');
  assert.ok(allItems.some((i) => i.id === 'file_publish_build_profiles'));
  assert.ok(allItems.some((i) => i.id === 'tools_remote_debugger'));
  assert.equal(menu.menuRegistry.triggerItem('rendering_quick_statistics'), true);
  assert.equal(statsToggled, 1);
  menu.dispose();

  const hud = createV1000PersistentGpuStatusAndStats({ doc: null, win: null, container: null });
  assert.equal(hud.isOpen(), false);
  assert.equal(hud.toggle(), true);
  assert.equal(hud.close(), false);
  hud.update({ fps: 60, frameMs: 16.6, gpuMs: 1.8, thermalPacing: 'vsync_60' });
  hud.dispose();
});

test('D163-05: 静态架构与代码卫生护栏（v1000 非阻塞链路/异步管线/0动态HTML/0空catch/0Emoji/L0纯洁）', () => {
  const relFiles = [
    'foundation/virtual-mesh/VirtualMeshPbrTextureArrayBuilder.js',
    'examples/v1000-helper/V1000PipelinePrewarmSpecs.js',
    'examples/v1000-helper/V1000AsyncBootToolkit.js',
    'examples/v1000-helper/V1000CanonicalMenuAndHud.js',
    'examples/v1000-unified-4track-webgpu-hybrid-demo.html',
    'tests/Decision163NonBlockingV1000.test.mjs',
  ];
  const badHtmlProp = `${'.in'}${'nerHTML'}`;
  const driveRe = /\b[C-Z]:[\\/]/;
  const emptyCatchRe = /catch\s*(\([^)]*\))?\s*\{\s*\}/;
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;

  for (const rel of relFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(src.includes(badHtmlProp), false, `${rel} 禁止动态 HTML 拼接`);
    assert.equal(emptyCatchRe.test(src), false, `${rel} 禁止空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 禁止绝对盘符`);
    if (rel.startsWith('examples/')) {
      assert.equal(emojiRe.test(src), false, `${rel} 禁止 Emoji`);
    }
  }
  const builderSrc = fs.readFileSync(path.join(ROOT, 'foundation/virtual-mesh/VirtualMeshPbrTextureArrayBuilder.js'), 'utf8');
  assert.ok(builderSrc.split(/\r?\n/).length <= 450, 'VirtualMeshPbrTextureArrayBuilder 须 <=450L');
  assert.equal(/\b(document|window|HTMLElement)\b/.test(builderSrc), false, 'L0 禁止 DOM 依赖');

  const toolkitSrc = fs.readFileSync(path.join(ROOT, 'examples/v1000-helper/V1000AsyncBootToolkit.js'), 'utf8');
  assert.ok(toolkitSrc.includes('createRenderPipelineAsync') && toolkitSrc.includes('createComputePipelineAsync'));
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'examples/v1000-unified-4track-webgpu-hybrid-demo.html'), 'utf8');
  for (const token of ['buildPbrTextureArrayAsync', 'initPrewarmedV1000WebGpu', 'createFtAsyncAssetLoader', 'yieldFrame', 'window.__v1000BootMetrics', 'mountV1000CanonicalFtMenu', 'createV1000PersistentGpuStatusAndStats']) {
    assert.ok(htmlSrc.includes(token), `v1000 缺少关键接入: ${token}`);
  }
});
