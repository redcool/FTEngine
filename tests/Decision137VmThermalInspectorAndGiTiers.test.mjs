// Decision137VmThermalInspectorAndGiTiers.test.mjs — 决策 #137 Wave 1 专项回归单测（<=415L）。
// 覆盖：1) 帧率护温档 (VSync 60 / 120 / 无上限) 零离屏空烧；2) 6 处 GPUBindGroup 稳态 0.00/帧缓存 + 4K 半分辨 + 4 轮 +0/+0；
//       3) Per-Pass 独立计时桶与关闭 Pass 历史 EWMA 清零；4) 高/中/低三档漫射 GI 固化；5) 大纲与后效 Inspector 双向绑定及 --release 0 B 剥离；
//       6) 微 LOD 单调色阶、Jackie 38B 前景槽位保护及全改动模块规模/0空catch/0盘符/0 innerHTML 纪律红线。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createFtConfigRegistry } from '../foundation/config-system/index.js';
import { FT_LOOP_MODES, FT_THERMAL_PACING_MODES, createFtUncappedFrameLoop } from '../foundation/render-pipeline/index.js';
import { createWebGpuAtmosphereCompositePass } from '../foundation/atmosphere/index.js';
import { createUnifiedBoxDecalSystem, BOX_DECAL_KINDS } from '../foundation/decals/index.js';
import { createWebGpuHiZSsrPass, WGSL_WEBGPU_HIZ_SSR_HALFRES_TRACE } from '../foundation/reflections/index.js';
import {
  createWebGpuSimpleBloomPass, createWebGpuSimpleDofPass, createWebGpuSoftParticlesPass,
  WGSL_WEBGPU_SIMPLE_BLOOM_INPLACE_ADD, WGSL_WEBGPU_SIMPLE_DOF_UPSAMPLE,
} from '../foundation/post-process/index.js';
import {
  DYNAMIC_GI_MODES, DIFFUSE_GI_QUALITY_TIERS, applyDiffuseGiQualityTier,
  createWebGpuColorMipmapGiPass, createWebGpuDynamicGiSwitcher,
} from '../foundation/dynamic-gi/index.js';
import { createWebGpuTimestampProfiler } from '../foundation/virtual-mesh/WebGpuTimestampProfiler.js';
import { createWebGpuScreenSpaceGtaoPass } from '../foundation/virtual-mesh/WebGpuScreenSpaceGtaoPass.js';
import { createWebGpuScreenSpaceShadowPass } from '../foundation/virtual-mesh/WebGpuScreenSpaceShadowPass.js';
import { WGSL_VM_DEBUG_PALETTES, WGSL_VM_CORE_DATA_STRUCTS } from '../foundation/virtual-mesh/VmWgslCommon.js';
import { WGSL_VIRTUAL_MESH_CHUNK_INST_CULL_COMPUTE } from '../foundation/virtual-mesh/WebGpuVirtualMeshChunkCull.js';
import { WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE } from '../foundation/virtual-mesh/VirtualMeshWgslShaders.js';
import { WGSL_VIRTUAL_MESH_BVH8_TRAVERSE_COMPUTE } from '../foundation/virtual-mesh/VirtualMeshClusterBvh.js';
import { createEditorPanelWindowManager } from '../editor/EditorPanelWindowManager.js';
import { createFtInspectorPanel } from '../editor/FtInspectorPanel.js';
import { createFtSceneOutlinerPanel } from '../editor/FtSceneOutlinerPanel.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createMockWebGpuDevice({ withTimestamp = false } = {}) {
  globalThis.GPUBufferUsage ||= { UNIFORM: 0x40, STORAGE: 0x80, COPY_DST: 0x08, COPY_SRC: 0x04, QUERY_RESOLVE: 0x200, MAP_READ: 0x01 };
  globalThis.GPUTextureUsage ||= { STORAGE_BINDING: 0x08, TEXTURE_BINDING: 0x04, COPY_DST: 0x02 };
  globalThis.GPUMapMode ||= { READ: 1 };
  let liveTextures = 0, liveBuffers = 0, bindGroupCalls = 0, querySets = 0;
  let nextTs = 1000000n;
  const recordedBuckets = [];
  const mappedU64 = new BigUint64Array(64);
  const makePass = () => ({
    setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, draw() {}, end() {},
  });
  const encoder = {
    beginComputePass(desc) { if (desc?.timestampWrites) recordedBuckets.push(desc.timestampWrites); return makePass(); },
    beginRenderPass(desc) { if (desc?.timestampWrites) recordedBuckets.push(desc.timestampWrites); return makePass(); },
    resolveQuerySet(_qs, first, count) {
      for (let i = first; i < first + count; i += 1) { mappedU64[i] = nextTs; nextTs += 500000n; }
    },
    copyBufferToBuffer() {},
  };
  const device = {
    features: { has: (f) => withTimestamp && f === 'timestamp-query' },
    createShaderModule: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createSampler: () => ({}),
    createBindGroup: () => { bindGroupCalls += 1; return { id: bindGroupCalls }; },
    createQuerySet: () => { querySets += 1; return { destroy() { querySets -= 1; } }; },
    createBuffer: ({ size = 16 } = {}) => {
      liveBuffers += 1;
      return {
        size,
        mapAsync: async () => {},
        getMappedRange: (off = 0, len = size) => mappedU64.buffer.slice(off, off + len),
        unmap() {},
        destroy() { liveBuffers -= 1; },
      };
    },
    createTexture: ({ size = [1, 1, 1] } = {}) => {
      liveTextures += 1;
      return {
        size,
        createView: () => ({ texSize: size }),
        destroy() { liveTextures -= 1; },
      };
    },
    queue: { writeBuffer() {}, writeTexture() {} },
  };
  return {
    device,
    encoder,
    get liveTextures() { return liveTextures; },
    get liveBuffers() { return liveBuffers; },
    get bindGroupCalls() { return bindGroupCalls; },
    get querySets() { return querySets; },
    resetBindGroupCounter() { bindGroupCalls = 0; },
  };
}

function createMiniDom() {
  const mkNode = (tag) => {
    const listeners = new Map(), classSet = new Set();
    const node = {
      tagName: String(tag).toUpperCase(), id: '', type: '', value: '', checked: false, title: '', textContent: '',
      dataset: {}, style: {}, children: [], parentNode: null, ownerDocument: null,
      get firstChild() { return node.children[0] || null; },
      get className() { return Array.from(classSet).join(' '); },
      set className(v) { classSet.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => classSet.add(c)); },
      classList: {
        add: (...cs) => cs.forEach((c) => classSet.add(c)), remove: (...cs) => cs.forEach((c) => classSet.delete(c)),
        toggle: (c, f) => { const on = f !== undefined ? Boolean(f) : !classSet.has(c); if (on) classSet.add(c); else classSet.delete(c); return on; },
        contains: (c) => classSet.has(c),
      },
      appendChild(ch) { if (!ch) return ch; if (ch.parentNode) ch.parentNode.removeChild(ch); ch.parentNode = node; node.children.push(ch); return ch; },
      append(...chs) { chs.forEach((c) => node.appendChild(c)); },
      removeChild(ch) { const i = node.children.indexOf(ch); if (i >= 0) { node.children.splice(i, 1); ch.parentNode = null; } return ch; },
      remove() { if (node.parentNode) node.parentNode.removeChild(node); },
      setAttribute(k, v) { node[k] = String(v); }, getAttribute(k) { return node[k] ?? null; },
      addEventListener(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, []); listeners.get(ev).push(fn); },
      removeEventListener(ev, fn) { const a = listeners.get(ev); if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } },
      dispatch(ev, p = {}) { for (const fn of [...(listeners.get(ev) || [])]) fn({ target: node, preventDefault() {}, stopPropagation() {}, ...p }); },
      getBoundingClientRect: () => ({ left: 900, top: 142, width: 328, height: 320, bottom: 462 }),
    };
    return node;
  };
  const doc = {
    head: mkNode('head'), body: mkNode('body'), getElementById: () => null,
    createElement(t) { const n = mkNode(t); n.ownerDocument = doc; return n; },
    createTextNode(txt) { const n = mkNode('#text'); n.textContent = String(txt); return n; },
  };
  doc.head.ownerDocument = doc; doc.body.ownerDocument = doc;
  const findAll = (r, pred, out = []) => { if (pred(r)) out.push(r); for (const c of r.children || []) findAll(c, pred, out); return out; };
  return { doc, findAll };
}

test('D137-01 [P0]: 帧率护温档 (VSync 60 / 120 FPS / 无上限) 零离屏空烧与高温提示判定', () => {
  let simNow = 1000;
  let rendered = 0;
  let rafCb = null;
  const loop = createFtUncappedFrameLoop({
    mode: FT_LOOP_MODES.OFFSCREEN_PUMP,
    thermalPacing: FT_THERMAL_PACING_MODES.VSYNC_60,
    nowFn: () => simNow,
    rafFn: (cb) => { rafCb = cb; return 1; },
    cancelRafFn: () => { rafCb = null; },
    canPumpMore: () => true,
    onRenderFrame: () => { rendered += 1; return { submitted: true }; },
  });
  assert.equal(loop.getFpsCap(), 60);
  assert.equal(loop.getThermalPacing(), FT_THERMAL_PACING_MODES.VSYNC_60);
  loop.start();
  assert.equal(rendered, 0, 'VSync 60 启动不得预泵离屏丢弃帧');
  assert.equal(loop.notifyGpuFrameDone(), 0, 'VSync 60 下 GPU 完成回调严禁死泵下一帧');
  simNow += 16.7;
  rafCb?.(simNow);
  assert.equal(rendered, 1, 'VSync 60 每拍 rAF 严格渲染 1 帧');
  assert.equal(loop.isHighThermalLoad({ gpuMs: 8.5, fps: 60 }), false, 'VSync 60 护温档不弹烤机高温警告');

  loop.setThermalPacing(FT_THERMAL_PACING_MODES.UNCAPPED);
  assert.equal(loop.isUncapped(), true);
  assert.ok(rendered >= 4, '切换无上限烤机档立即激活离屏满队列泵');
  assert.equal(loop.isHighThermalLoad({ gpuMs: 6.97, fps: 139 }), true, '139 FPS * 6.97ms = 96.9% (>85%) 触发温和高温提示');
  loop.dispose();
});

test('D137-02 [P0]: 6 处 GPUBindGroup 稳态 0.00/帧缓存 + 4K 智能半分辨 + 4 轮 +0/+0 显存卫生', () => {
  const env = createMockWebGpuDevice();
  const baseTex = env.liveTextures, baseBuf = env.liveBuffers;
  const idMat = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const hdrA = { id: 'hdrA' }, hdrB = { id: 'hdrB' }, depthV = { id: 'depth' }, skyV = { id: 'sky' }, froxV = { id: 'frox' };

  for (let round = 0; round < 4; round += 1) {
    const reg = createFtConfigRegistry();
    const atmoComp = createWebGpuAtmosphereCompositePass({ device: env.device, configRegistry: reg, enabled: true });
    const decals = createUnifiedBoxDecalSystem({ backend: 'webgpu', device: env.device, configRegistry: reg });
    decals.spawnDecal({ kind: BOX_DECAL_KINDS.SCORCH, position: [0, 0, -5] });
    const ssr = createWebGpuHiZSsrPass({ device: env.device, configRegistry: reg, enabled: true });
    const bloom = createWebGpuSimpleBloomPass({ device: env.device, configRegistry: reg, enabled: true });
    const dof = createWebGpuSimpleDofPass({ device: env.device, configRegistry: reg, enabled: true });
    const cmGi = createWebGpuColorMipmapGiPass({ device: env.device, configRegistry: reg, enabled: true });
    const softP = createWebGpuSoftParticlesPass({ device: env.device, configRegistry: reg, enabled: true });

    // 预热 2 帧（覆盖 A->B 与 B->A 双乒乓视图组合），随后连续跑 10 帧 4K (3840x2160)
    for (let f = 0; f < 12; f += 1) {
      if (f === 2) env.resetBindGroupCounter();
      const src = (f & 1) === 0 ? hdrA : hdrB;
      const dst = (f & 1) === 0 ? hdrB : hdrA;
      assert.equal(atmoComp.encode(env.encoder, { width: 3840, height: 2160, invVp16: idMat, hdrSrcView: src, depthView: depthV, skyLutView: skyV, froxelView: froxV, hdrDstView: dst }), true);
      assert.equal(decals.encode(env.encoder, { width: 3840, height: 2160, vp16: idMat, invVp16: idMat, hdrView: src, mergedDepthView: depthV }), true);
      assert.equal(softP.encode(env.encoder, { width: 3840, height: 2160, vp16: idMat, invVp16: idMat, hdrView: src, mergedDepthView: depthV }), true);
      assert.equal(cmGi.encode(env.encoder, { width: 3840, height: 2160, vp16: idMat, invVp16: idMat, hdrSrcView: src, mergedDepthView: depthV, hdrDstView: dst, frameTag: f + 1 }), true);
      assert.equal(ssr.encode(env.encoder, { width: 3840, height: 2160, vp16: idMat, invVp16: idMat, camPos3: [0, 2, 0], hdrSrcView: src, mergedDepthView: depthV, hdrDstView: dst }), true);
      assert.equal(bloom.encode(env.encoder, { width: 3840, height: 2160, hdrSrcView: src, hdrDstView: src, inPlaceAdditive: true }), 'in_place');
      assert.equal(dof.encode(env.encoder, { width: 3840, height: 2160, hdrSrcView: src, mergedDepthView: depthV, hdrDstView: dst }), true);
    }
    assert.equal(env.bindGroupCalls, 0, `第 ${round + 1} 轮稳态 10 帧 GPUBindGroup 新建数必须严格为 0.00/帧`);
    assert.equal(ssr.getStats().halfResActive, true);
    assert.deepEqual(ssr.getStats().halfResSize, [1920, 1080]);
    assert.equal(dof.getStats().halfResActive, true);
    assert.deepEqual(dof.getStats().halfResSize, [1920, 1080]);
    assert.equal(cmGi.getStats().halfResActive, true);
    assert.deepEqual(cmGi.getStats().halfResSize, [1920, 1080]);
    assert.equal(bloom.getStats().halfResActive, true);

    // 切回 1080p 自动释放半分辨 RT
    ssr.encode(env.encoder, { width: 1920, height: 1080, vp16: idMat, invVp16: idMat, camPos3: [0, 2, 0], hdrSrcView: hdrA, mergedDepthView: depthV, hdrDstView: hdrB });
    dof.encode(env.encoder, { width: 1920, height: 1080, hdrSrcView: hdrA, mergedDepthView: depthV, hdrDstView: hdrB });
    cmGi.encode(env.encoder, { width: 1920, height: 1080, vp16: idMat, invVp16: idMat, hdrSrcView: hdrA, mergedDepthView: depthV, hdrDstView: hdrB, frameTag: 99 });
    assert.equal(ssr.getStats().halfResSize, null);
    assert.equal(dof.getStats().halfResSize, null);
    assert.equal(cmGi.getStats().halfResSize, null);

    atmoComp.dispose(); decals.dispose(); ssr.dispose(); bloom.dispose(); dof.dispose(); cmGi.dispose(); softP.dispose();
  }
  assert.equal(env.liveTextures, baseTex, '4 轮 4K/1080p 切换与销毁 +0 纹理泄漏');
  assert.equal(env.liveBuffers, baseBuf, '4 轮 4K/1080p 切换与销毁 +0 缓冲泄漏');
});

test('D137-03 [P0]: Per-Pass 独立计时桶 (ss_gtao / ss_shadow) 与关闭 Pass 后历史 EWMA 衰减清零', async () => {
  const env = createMockWebGpuDevice({ withTimestamp: true });
  const prof = createWebGpuTimestampProfiler(env.device, { sampleIntervalFrames: 1 });
  const gtao = createWebGpuScreenSpaceGtaoPass({ device: env.device });
  const ssShd = createWebGpuScreenSpaceShadowPass({ device: env.device, csmArrayView: {}, shadowCmpSampler: {} });
  const idMat = new Float32Array(16); idMat[0] = 1; idMat[5] = 1; idMat[10] = 1; idMat[15] = 1;

  // 第 1 采样帧：同时跑 resolve + ss_gtao + ss_shadow + hiz_ssr
  const f1 = prof.beginFrame(3);
  f1.passWrites('resolve');
  gtao.encode(env.encoder, { fullW: 640, fullH: 360, vp16: idMat, invVp16: idMat, camPos3: [0, 0, 0], sunDir3: [0, 1, 0], hwDepthView: {}, swDepthBuf: {} }, f1);
  ssShd.encode(env.encoder, { fullW: 640, fullH: 360, invVp16: idMat, camPos3: [0, 0, 0], sunDir3: [0, 1, 0], splits3: [10, 30, 90], shadowMapSize: 1024, mergedDepthView: {}, csmMinMipView: {}, ssAoContactView: {} }, f1);
  f1.passWrites('hiz_ssr');
  const did1 = f1.resolve(env.encoder);
  f1.pollAfterSubmit(did1);
  await new Promise((r) => setTimeout(r, 5));

  const st1 = prof.getStats();
  assert.ok(st1.byBucket.ss_gtao > 0, 'GTAO 独立写入 ss_gtao 桶，不再污染 resolve 桶');
  assert.ok(st1.byBucket.ss_shadow > 0, 'ScreenSpaceShadow 独立写入 ss_shadow 桶，不再污染 resolve 桶');
  assert.ok(st1.byBucket.hiz_ssr > 0);

  // 关闭 hiz_ssr 后连续采样 14 帧：hiz_ssr 桶必须自动衰减清零并被移除
  for (let i = 0; i < 14; i += 1) {
    const fn = prof.beginFrame(4 + i);
    fn.passWrites('resolve');
    const d = fn.resolve(env.encoder);
    fn.pollAfterSubmit(d);
    await new Promise((r) => setTimeout(r, 2));
  }
  assert.equal(prof.getStats().byBucket.hiz_ssr, undefined, '已关闭 Pass 的历史 EWMA 必须衰减清除，不留陈旧死值');
  gtao.dispose(); ssShd.dispose(); prof.dispose();
});

test('D137-04 [P0]: 正式固化高/中/低三档漫射 GI 标准 (low=SH16 / medium=SH16+Mip无3-Tap / high=+1Bounce)', () => {
  const env = createMockWebGpuDevice();
  const reg = createFtConfigRegistry();
  const sw = createWebGpuDynamicGiSwitcher({ device: env.device, configRegistry: reg });
  const idMat = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const frameCtx = {
    width: 1280, height: 720, vp16: idMat, invVp16: idMat, camPos3: [0, 4, 0], mergedDepthView: { id: 'd' },
    hdrGammaBlit: { getHdrView: () => ({ id: 'a' }), getScratchHdrView: () => ({ id: 'b' }), swapHdrPingPong() {} },
  };

  // 1) low 档：纯 SH16，0 Pass 执行
  applyDiffuseGiQualityTier(sw, DIFFUSE_GI_QUALITY_TIERS.LOW);
  assert.equal(sw.getMode(), DYNAMIC_GI_MODES.SH16);
  assert.equal(sw.getQualityTier(), 'low');
  assert.equal(sw.encodeOverlay(env.encoder, frameCtx), false);

  // 2) medium 档：color_mipmap_global，跑 4x2 低频方向色带但彻底跳过 6 级金字塔重算
  applyDiffuseGiQualityTier(sw, DIFFUSE_GI_QUALITY_TIERS.MEDIUM);
  assert.equal(sw.getMode(), DYNAMIC_GI_MODES.COLOR_MIPMAP_GLOBAL);
  assert.equal(sw.getQualityTier(), 'medium');
  assert.equal(reg.getParam('lighting-gi', 'diffuseGiTier'), 'medium');
  assert.equal(sw.encodeOverlay(env.encoder, frameCtx), true);
  assert.equal(sw.getStats().colorMipmap.globalOnly, true);
  assert.equal(sw.getStats().colorMipmap.pyramidExecCount, 0, '中档必须跳过 6 级金字塔重算');
  assert.equal(sw.getStats().colorMipmap.downPassExecCount, 1);

  // 3) high 档：color_mipmap 1-Bounce，激活金字塔法线锥 1 次漫射反弹
  applyDiffuseGiQualityTier(sw, DIFFUSE_GI_QUALITY_TIERS.HIGH);
  assert.equal(sw.getMode(), DYNAMIC_GI_MODES.COLOR_MIPMAP);
  assert.equal(sw.getQualityTier(), 'high');
  assert.equal(sw.encodeOverlay(env.encoder, frameCtx), true);
  assert.equal(sw.getStats().colorMipmap.globalOnly, false);
  assert.equal(sw.getStats().colorMipmap.pyramidExecCount, 1);
  sw.dispose();
});

test('D137-05 [P0]: FtSceneOutlinerPanel + PostProcessVolume Inspector 三参注册、双向热更绑定与 --release 0 B 剥离', () => {
  const { doc, findAll } = createMiniDom();
  const reg = createFtConfigRegistry();
  const wm = createEditorPanelWindowManager({ windowObj: { innerWidth: 1920, innerHeight: 1080 }, persistLayout: false });
  const effectStates = { simple_bloom: false, soft_particles: false };
  let inspectedId = null;

  const inspector = createFtInspectorPanel({
    container: doc.body,
    windowManager: wm,
    configRegistry: reg,
    postProcessAdapter: {
      getEffectEnabled: (id) => Boolean(effectStates[id]),
      setEffectEnabled: (id, on) => { effectStates[id] = Boolean(on); },
      onSelectEffect: (id) => { inspectedId = id; inspector.setSelection({ kind: 'postprocess', id, label: id }); },
    },
  });
  const outliner = createFtSceneOutlinerPanel({
    container: doc.body,
    windowManager: wm,
    getSceneSnapshot: () => ({
      postEffects: effectStates,
      cameras: [{ id: 'main_game_camera', label: 'MainCamera', previewActive: false }],
      lights: [{ id: 0, type: 'point', label: 'PointLight_01' }],
      objects: [{ id: 0, label: 'Lucy_Statue', category: 'stanford_lucy', materialName: '卡拉拉白石' }],
    }),
    onSelectNode: (node) => {
      inspectedId = node.id;
      inspector.setSelection(node);
      inspector.open();
    },
    onTogglePostEffect: (id, on) => { effectStates[id] = on; reg.setParam('atmosphere-post', 'simpleBloom.enabled', on); },
  });

  // 验证三参窗口注册成功（不再误把配置对象当 panelId 字符串！）
  assert.ok(wm.getPanelState('ft_inspector'), 'FtInspectorPanel 必须以三参正确注册到 EditorPanelWindowManager');
  assert.ok(wm.getPanelState('ft_scene_outliner'), 'FtSceneOutlinerPanel 必须正确注册到 EditorPanelWindowManager');

  outliner.open();
  outliner.selectNode('postprocess', 'simple_bloom');
  assert.equal(inspectedId, 'simple_bloom');
  assert.equal(inspector.isOpen, true);

  // 拖动 Inspector 内的 SimpleBloom 强度滑块 -> FtConfigRegistry 双向实时生效
  const bloomSlider = findAll(inspector.rootElement, (n) => n.dataset?.ftConfigPath === 'atmosphere-post.simpleBloom.intensity')[0];
  assert.ok(bloomSlider, 'Inspector 应自动渲染 simpleBloom.intensity 滑块');
  bloomSlider.value = '0.86';
  bloomSlider.dispatch('input');
  assert.equal(reg.getParam('atmosphere-post', 'simpleBloom.intensity'), 0.86);

  // 软粒子 Schema 与 Inspector 调节联动
  outliner.selectNode('postprocess', 'soft_particles');
  const spSlider = findAll(inspector.rootElement, (n) => n.dataset?.ftConfigPath === 'atmosphere-post.softParticles.particleCount')[0];
  assert.ok(spSlider, 'SoftParticles 必须完整注册进 atmosphere-post.json 并可在 Inspector 调节');
  spSlider.value = '640';
  spSlider.dispatch('input');
  assert.equal(reg.getParam('atmosphere-post', 'softParticles.particleCount'), 640);

  outliner.dispose();
  inspector.dispose();
  assert.equal(wm.getPanelState('ft_inspector'), null);
  assert.equal(wm.getPanelState('ft_scene_outliner'), null);
  wm.dispose();

  // 验证正式版发布剥离器对 editor/ 目录（含新增面板）物理 0 B 剥离
  const pkgExports = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8')).exports;
  assert.equal(fs.existsSync(path.join(ENGINE_ROOT, 'editor', 'FtSceneOutlinerPanel.js')), true);
  assert.equal(fs.existsSync(path.join(ENGINE_ROOT, 'editor', 'FtPostProcessInspectorView.js')), true);
  assert.equal(Object.keys(pkgExports).some((k) => k === '.'), true);
  const runtimeIndex = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  assert.equal(runtimeIndex.includes('./editor'), false, '运行期主入口严禁静态引用 editor/，确保 --release 0 B 物理剥离');
});

test('D137-06 [P0]: 微 LOD 单调色阶、Jackie 38B 前景槽位保护与全改动模块规模/0空catch/0盘符/0 innerHTML 审计', () => {
  assert.ok(WGSL_VM_DEBUG_PALETTES.includes('vec3<f32>(0.12, 0.88, 0.44)'), 'LOD0 翠绿单调起点');
  assert.ok(WGSL_VM_DEBUG_PALETTES.includes('vec3<f32>(0.44, 0.20, 0.84)'), 'LOD5+ 深紫单调终点');
  assert.ok(WGSL_VM_CORE_DATA_STRUCTS.includes('dot(dirL, scale3)') && WGSL_VM_CORE_DATA_STRUCTS.includes('qStep'), '非均匀缩放方向投影与视距量化迟滞');
  assert.ok(WGSL_VIRTUAL_MESH_CHUNK_INST_CULL_COMPUTE.includes('distToCam > max(48.0, wr * 3.5)'), '近中景雕像禁整栋粗剔闪退根 LOD');
  assert.ok(WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE.includes('let isPriority = (tile.instanceId < u32(uCull.errorAndCounts.z)) || (distCam < 48.0);'), '前景显式实例 16% 专用槽位保护');
  assert.ok(WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE.includes('nonPriSwAlloc') && WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE.includes('nonPriHwAlloc') && !WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE.includes('atomicSub'), 'DAG 剔除必须使用 O(1) 独立配额计数零 atomicSub 杜绝并发覆写与 CAS 争用');
  assert.ok(!WGSL_VIRTUAL_MESH_BVH8_TRAVERSE_COMPUTE.includes('atomicSub'), 'BVH8 遍历必须严格单调零 atomicSub');

  for (const wgsl of [WGSL_WEBGPU_HIZ_SSR_HALFRES_TRACE, WGSL_WEBGPU_SIMPLE_BLOOM_INPLACE_ADD, WGSL_WEBGPU_SIMPLE_DOF_UPSAMPLE]) {
    assert.equal((wgsl.match(/var<\s*storage\s*,/g) || []).length, 0, 'L0 后效新增 WGSL 严禁引入 Storage Buffer');
  }

  const v0920Src = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html'), 'utf8');
  assert.equal(v0920Src.includes('vm_scene_hud'), false, 'v0920 残留错误面板名 vm_scene_hud 必须彻底清零');
  assert.ok(v0920Src.includes('btn-top-outliner') && v0920Src.includes('lod-legend') && v0920Src.includes('btn-pace-60'));

  const checkedModules = [
    ['foundation/render-pipeline/FtUncappedFrameLoop.js', 420],
    ['foundation/atmosphere/WebGpuAtmosphereCompositePass.js', 420],
    ['foundation/decals/WebGpuBoxDecalAndSeamSystem.js', 420],
    ['foundation/reflections/WebGpuHiZSsrPass.js', 420],
    ['foundation/post-process/WebGpuSimplePostShaders.js', 420],
    ['foundation/post-process/WebGpuSimplePostPasses.js', 420],
    ['foundation/post-process/WebGpuSoftParticlesPass.js', 420],
    ['foundation/dynamic-gi/WebGpuColorPyramidPass.js', 420],
    ['foundation/dynamic-gi/ColorMipmapGiShaders.js', 420],
    ['foundation/dynamic-gi/ColorMipmapDynamicGi.js', 420],
    ['foundation/dynamic-gi/DynamicGiPipelineSwitcher.js', 420],
    ['foundation/virtual-mesh/WebGpuTimestampProfiler.js', 420],
    ['foundation/virtual-mesh/WebGpuScreenSpaceGtaoPass.js', 420],
    ['foundation/virtual-mesh/WebGpuScreenSpaceShadowPass.js', 420],
    ['foundation/virtual-mesh/VmWgslCommon.js', 420],
    ['foundation/virtual-mesh/WebGpuVirtualMeshChunkCull.js', 420],
    ['foundation/virtual-mesh/VirtualMeshClusterBvh.js', 420],
    ['foundation/virtual-mesh/VirtualMeshWgslShaders.js', 420],
    ['foundation/virtual-mesh/VirtualMeshRenderGraph.js', 420],
    ['foundation/virtual-mesh/WebGpuVirtualMeshRenderer.js', 450],
    ['editor/FtPostProcessInspectorView.js', 240],
    ['editor/FtSceneOutlinerPanel.js', 360],
    ['editor/FtInspectorPanel.js', 400],
    ['tests/Decision137VmThermalInspectorAndGiTiers.test.mjs', 415],
  ];
  for (const [rel, limit] of checkedModules) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.trim().split(/\r?\n/).length;
    assert.ok(lines <= limit, `${rel} 超出 ${limit}L 规模上限: 实测 ${lines}L`);
    assert.equal((src.match(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/g) || []).length, 0, `${rel} 严禁空 catch`);
    assert.equal(/[A-Za-z]:\\\\|file:\/\/\/[A-Za-z]:/i.test(src), false, `${rel} 严禁硬编码本地盘符`);
    if (rel.startsWith('editor/')) {
      assert.equal(src.includes('.innerHTML'), false, `${rel} 严禁使用 .innerHTML`);
    }
  }
});
