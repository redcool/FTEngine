// Decision160SfcStagesAndWboit.test.mjs — 决策 #160 专项门禁：SFC 14 渲染阶段 + 数值 RenderQueue (1000~5000) + 默认 WBOIT 无排序透明 + F9 阶段可视化（<=300L）。

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_RENDER_STAGES, FT_RENDER_STAGE_NAMES, FT_RENDER_STAGE_ORDER,
  FT_RENDER_QUEUE, FT_RENDER_QUEUE_RANGES, FT_TRANSPARENT_MODES, FT_RT_KEYS,
  DEFAULT_SFC_PIPELINE_RECIPE, normalizeRenderStage, getRenderStageName,
  normalizeQueueRange, matchesRenderQueue, resolveTransparentMode, sortDrawItemsForQueue,
  createFtRenderPassRegistry, registerBuiltinSfcPasses, createFtRenderPipelineControl, createDefaultFtRenderPipeline,
} from '../foundation/render-pipeline/index.js';
import { createFtPassProfilerOverlay } from '../editor/FtPassProfilerOverlay.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

function makeMockDevice() {
  const created = [], destroyed = [];
  return {
    created, destroyed,
    device: {
      createTexture: (desc) => {
        created.push(desc);
        return { desc, createView: () => ({ viewOf: desc.format }), destroy: () => destroyed.push(desc) };
      },
    },
  };
}

function makeMockDom() {
  const byId = new Map();
  const mkEl = (tag) => ({
    tagName: tag.toUpperCase(), id: '', className: '', title: '', style: {}, disabled: false, children: [], _text: '',
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v ?? ''); if (this._text === '') this.children.length = 0; },
    appendChild(c) { this.children.push(c); if (c.id) byId.set(c.id, c); return c; },
    append(...nodes) { for (const n of nodes) this.appendChild(n); },
    addEventListener() {}, remove() {},
  });
  const head = mkEl('head'), body = mkEl('body');
  const doc = { head, body, createElement: mkEl, getElementById: (id) => byId.get(id) || null };
  body.ownerDocument = doc;
  return { doc, body };
}

function collectByClass(node, cls, out = []) {
  if (!node) return out;
  if (String(node.className || '').split(/\s+/).includes(cls)) out.push(node);
  for (const ch of node.children || []) collectByClass(ch, cls, out);
  return out;
}

describe('Decision #160 · SFC 14 标准渲染阶段 + RenderQueue (1000~5000) + 默认 WBOIT 无排序透明', () => {
  it('TC-D160-01: 14 标准阶段枚举单调完备 + insertFeatureAtStage / sortFeaturesByStage / listFeaturesByStage 精确锚定', () => {
    assert.equal(Object.keys(FT_RENDER_STAGES).length, 14);
    assert.deepEqual(FT_RENDER_STAGE_ORDER, [100, 200, 300, 400, 450, 500, 600, 700, 800, 900, 1000, 1100, 1200, 1300]);
    assert.equal(normalizeRenderStage('ALPHA_TEST'), 450);
    assert.equal(normalizeRenderStage('BeforeTransparents'), 700);
    assert.equal(getRenderStageName(FT_RENDER_STAGES.FINAL_PRESENT), 'FinalPresent');
    assert.equal(FT_RENDER_STAGE_NAMES[800], 'Transparents');

    const log = [];
    const reg = registerBuiltinSfcPasses(createFtRenderPassRegistry());
    const cbs = Object.fromEntries(['prepare', 'shadow', 'opaque', 'alpha', 'sky', 'wboit', 'post', 'final']
      .map((k) => [`p_${k}`, () => log.push(k)]));
    const ctrl = createFtRenderPipelineControl({
      passRegistry: reg,
      features: [
        { id: 'p_post', type: 'custom_callback', stage: 'Post', enabled: true },
        { id: 'p_opaque', type: 'custom_callback', stage: 'Opaques', enabled: true },
      ],
      services: { callbacks: cbs },
    });
    ctrl.sortFeaturesByStage();
    ctrl.insertFeatureAtStage('SHADOWS', { id: 'p_shadow', type: 'custom_callback', enabled: true });
    ctrl.insertFeatureAtStage('Prepare', { id: 'p_prepare', type: 'custom_callback', enabled: true });
    ctrl.insertFeatureAtStage(FT_RENDER_STAGES.ALPHA_TEST, { id: 'p_alpha', type: 'custom_callback', enabled: true });
    ctrl.insertFeatureAtStage('Skybox', { id: 'p_sky', type: 'custom_callback', enabled: true });
    ctrl.insertFeatureAtStage('Transparents', { id: 'p_wboit', type: 'custom_callback', enabled: true });
    ctrl.insertFeatureAtStage('FinalPresent', { id: 'p_final', type: 'custom_callback', enabled: true });

    const res = ctrl.executeFrame({ width: 640, height: 360 });
    assert.deepEqual(log, ['prepare', 'shadow', 'opaque', 'alpha', 'sky', 'wboit', 'post', 'final']);
    assert.equal(res.timings[3].stageName, 'AlphaTest');

    const groupedAll = ctrl.listFeaturesByStage({ includeEmpty: true });
    assert.equal(groupedAll.length, 14);
    assert.equal(groupedAll.find((g) => g.stage === FT_RENDER_STAGES.SKYBOX).features[0].id, 'p_sky');
    ctrl.dispose();
  });

  it('TC-D160-02: 6 段 RenderQueue (1000~5000) 过滤与实体 SRP Batcher 分桶排序 (queue -> shaderVariant -> materialId)', () => {
    assert.deepEqual(FT_RENDER_QUEUE_RANGES.BACKGROUND, [1000, 1999]);
    assert.deepEqual(FT_RENDER_QUEUE_RANGES.OPAQUE, [2000, 2449]);
    assert.deepEqual(FT_RENDER_QUEUE_RANGES.ALPHA_TEST, [2450, 2499]);
    assert.deepEqual(FT_RENDER_QUEUE_RANGES.SKYBOX, [2500, 2500]);
    assert.deepEqual(FT_RENDER_QUEUE_RANGES.TRANSPARENT, [3000, 3999]);
    assert.deepEqual(FT_RENDER_QUEUE_RANGES.BOX_RENDER, [4000, 5000]);
    assert.deepEqual(normalizeQueueRange([500, 6000]), [1000, 5000]);
    assert.equal(matchesRenderQueue(2450, FT_RENDER_QUEUE_RANGES.ALPHA_TEST), true);
    assert.equal(matchesRenderQueue(2449, FT_RENDER_QUEUE_RANGES.ALPHA_TEST), false);
    assert.equal(matchesRenderQueue(FT_RENDER_QUEUE.BOX_RENDER, 'box_render'), true);

    const items = [
      { id: 'sky', renderQueue: 2500, shaderVariant: 'sky1', materialId: 'm0' },
      { id: 'o_b2', renderQueue: 2000, shaderVariant: 'pbr_b', materialId: 'mat_2' },
      { id: 'o_a2', renderQueue: 2000, shaderVariant: 'pbr_a', materialId: 'mat_2' },
      { id: 'o_a1', renderQueue: 2000, shaderVariant: 'pbr_a', materialId: 'mat_1' },
      { id: 'o_late', renderQueue: 2100, shaderVariant: 'pbr_a', materialId: 'mat_0' },
      { id: 'cutout', renderQueue: 2460, shaderVariant: 'foliage', materialId: 'leaf' },
    ];
    const opaques = sortDrawItemsForQueue(items, { queueRange: FT_RENDER_QUEUE_RANGES.OPAQUE });
    assert.deepEqual(opaques.map((x) => x.id), ['o_a1', 'o_a2', 'o_b2', 'o_late']);
    assert.equal(opaques.sortMeta.sortedByDistance, false);
    assert.deepEqual(sortDrawItemsForQueue(items, { queueRange: 'alpha_test' }).map((x) => x.id), ['cutout']);
  });

  it('TC-D160-03: 透明区间 [3000,3999] 默认 WBOIT 跳过距离排序 vs 显式 sorted_alpha 按 queue 升序 + 由远到近排序', () => {
    assert.equal(resolveTransparentMode(undefined, [3000, 3999]), FT_TRANSPARENT_MODES.WBOIT);
    assert.equal(resolveTransparentMode('sorted_alpha', [3000, 3999]), FT_TRANSPARENT_MODES.SORTED_ALPHA);
    assert.equal(resolveTransparentMode(undefined, [2000, 2449]), null);

    const eye = [0, 0, 0];
    const transItems = [
      { id: 'near_3000', renderQueue: 3000, position: [0, 0, 2] },
      { id: 'far_3000', renderQueue: 3000, position: [0, 0, 20] },
      { id: 'mid_3000', renderQueue: 3000, position: [0, 0, 8] },
      { id: 'near_3200', renderQueue: 3200, position: [0, 0, 1] },
      { id: 'box_4000', renderQueue: 4000, position: [0, 0, 5] },
    ];
    const wboitList = sortDrawItemsForQueue(transItems, { queueRange: [3000, 3999], cameraEye: eye });
    assert.equal(wboitList.sortMeta.transparentMode, 'wboit');
    assert.equal(wboitList.sortMeta.sortedByDistance, false);
    assert.deepEqual(wboitList.map((x) => x.id), ['near_3000', 'far_3000', 'mid_3000', 'near_3200']);

    const sortedAlpha = sortDrawItemsForQueue(transItems, { queueRange: [3000, 3999], transparentMode: 'sorted_alpha', cameraEye: eye });
    assert.equal(sortedAlpha.sortMeta.transparentMode, 'sorted_alpha');
    assert.equal(sortedAlpha.sortMeta.sortedByDistance, true);
    assert.deepEqual(sortedAlpha.map((x) => x.id), ['far_3000', 'mid_3000', 'near_3000', 'near_3200']);
  });

  it('TC-D160-04: DrawObjectsPass WBOIT 惰性声明 _WboitAccumTexture(rgba16float)/_WboitRevealageTexture(r8unorm) 与 sorted_alpha 兼容', () => {
    const mock = makeMockDevice(), seen = [];
    const { pipeline } = createDefaultFtRenderPipeline({
      backend: 'webgpu', device: mock.device,
      services: { trackRenderers: { dispatch: (args) => seen.push(args) }, callbacks: { final_gamma_blit: () => true } },
    });

    // 默认 draw_transparent_wboit 关闭：零 WBOIT 目标声明与显存分配
    pipeline.executeFrame({ width: 1280, height: 720 });
    assert.equal(pipeline.blackboard.getTargetDescriptor(FT_RT_KEYS.WBOIT_ACCUM_TEXTURE), null);
    assert.equal(mock.created.length, 0);

    // 启用 WBOIT 透明 Pass 后自动惰性声明并分配 rgba16float + r8unorm
    seen.length = 0;
    pipeline.setFeatureEnabled('draw_transparent_wboit', true);
    pipeline.executeFrame({ width: 1280, height: 720 });
    assert.equal(pipeline.blackboard.getTargetDescriptor(FT_RT_KEYS.WBOIT_ACCUM_TEXTURE)?.format, 'rgba16float');
    assert.equal(pipeline.blackboard.getTargetDescriptor(FT_RT_KEYS.WBOIT_REVEALAGE_TEXTURE)?.format, 'r8unorm');
    assert.equal(mock.created.length, 2);

    const wboitCall = seen.find((c) => c.feature.id === 'draw_transparent_wboit');
    assert.equal(wboitCall.transparentMode, 'wboit');
    assert.deepEqual(wboitCall.queueRange, [3000, 3999]);
    assert.equal(wboitCall.depthWrite, false);
    assert.deepEqual(wboitCall.wboitTargets, [FT_RT_KEYS.WBOIT_ACCUM_TEXTURE, FT_RT_KEYS.WBOIT_REVEALAGE_TEXTURE]);

    // 兼容水面/折射玻璃的显式 sorted_alpha Pass
    pipeline.insertFeatureAtStage('Transparents', {
      id: 'draw_water_sorted', type: 'draw_objects', enabled: true,
      params: { renderTrack: 'auto', queue: 'transparent', queueRange: [3000, 3500], transparentMode: 'sorted_alpha' },
    });
    seen.length = 0;
    pipeline.executeFrame({ width: 1280, height: 720 });
    const waterCall = seen.find((c) => c.feature.id === 'draw_water_sorted');
    assert.equal(waterCall.transparentMode, 'sorted_alpha');
    assert.equal(waterCall.wboitTargets, null);
    assert.equal(waterCall.sortMode, 'back_to_front');
    assert.deepEqual(waterCall.sortItems([
      { id: 'w_near', renderQueue: 3100, cameraDist: 5 },
      { id: 'w_far', renderQueue: 3100, cameraDist: 40 },
    ]).map((x) => x.id), ['w_far', 'w_near']);
    pipeline.dispose();
    assert.equal(mock.destroyed.length, 2);
  });

  it('TC-D160-05: 旧无 stage 配方 100% 向后兼容 + 默认配方零基线开销 + F9 阶段/Queue 徽章可视化 (0 innerHTML)', () => {
    const reg = registerBuiltinSfcPasses(createFtRenderPassRegistry());
    const legacy = createFtRenderPipelineControl({
      passRegistry: reg,
      features: [
        { id: 'legacy_opaque', type: 'draw_objects', enabled: true, params: { renderTrack: 'ft_instance', queue: 'opaque' } },
        { id: 'legacy_sky', type: 'custom_callback', enabled: true },
        { id: 'legacy_trans', type: 'draw_objects', enabled: true, params: { renderTrack: 'auto', queue: 'transparent' } },
        { id: 'legacy_box_decal', type: 'custom_callback', enabled: true, params: { queueRange: [4000, 5000] } },
        { id: 'legacy_bloom', type: 'custom_callback', enabled: true },
        { id: 'legacy_final_blit', type: 'blit_to_target', enabled: true },
      ],
      services: {
        trackRenderers: { dispatch: () => {} },
        callbacks: { legacy_sky: () => {}, legacy_box_decal: () => {}, legacy_bloom: () => {} },
      },
    });
    const report = legacy.getStartupReport();
    assert.equal(report.passDetails.find((p) => p.id === 'legacy_sky').stageName, 'Skybox');
    assert.equal(report.passDetails.find((p) => p.id === 'legacy_trans').transparentMode, 'wboit');
    assert.equal(report.passDetails.find((p) => p.id === 'legacy_bloom').stageName, 'Post');
    assert.equal(report.passDetails.find((p) => p.id === 'legacy_final_blit').stageName, 'FinalPresent');

    const { body } = makeMockDom();
    const overlay = createFtPassProfilerOverlay({
      pipelineControl: legacy, container: body, windowObj: null, initiallyOpen: true, refreshIntervalMs: 0,
    });
    legacy.executeFrame({ width: 800, height: 600 });
    overlay.refresh();
    const snap = overlay.getSnapshot();
    assert.equal(snap.rows.find((r) => r.id === 'legacy_opaque').stageBadge, 'Opaques');
    assert.equal(snap.rows.find((r) => r.id === 'legacy_trans').stageBadge, 'Transparents·WBOIT');
    assert.equal(snap.rows.find((r) => r.id === 'legacy_box_decal').stageBadge, 'BoxRender');
    assert.equal(snap.rows.find((r) => r.id === 'legacy_trans').queueBadge, 'Queue [3000..3999]');

    const stageEls = collectByClass(body, 'ft-sfc-stage').map((n) => n.textContent);
    const queueEls = collectByClass(body, 'ft-sfc-queue').map((n) => n.textContent);
    assert.ok(stageEls.includes('Opaques') && stageEls.includes('Skybox') && stageEls.includes('Transparents·WBOIT') && stageEls.includes('BoxRender'));
    assert.ok(queueEls.includes('Queue [2000..2449]') && queueEls.includes('Queue [3000..3999]'));
    assert.equal(DEFAULT_SFC_PIPELINE_RECIPE.features.filter((f) => f.enabled).length, 5);
    overlay.dispose();
    legacy.dispose();
  });

  it('TC-D160-06: 源码工程纪律门禁（<=220L/<=360L/<=300L、L0 零 DOM/Three、0 .innerHTML、0 空 catch、0 盘符）', () => {
    const budgets = [
      ['foundation/render-pipeline/FtRenderStageAndQueue.js', 220, true],
      ['foundation/render-pipeline/FtRenderTargetBlackboard.js', 360, true],
      ['foundation/render-pipeline/FtRenderPassRegistry.js', 360, true],
      ['foundation/render-pipeline/FtPipelineHooks.js', 360, true],
      ['foundation/render-pipeline/FtRenderPipelineControl.js', 360, true],
      ['foundation/render-pipeline/FtBuiltinSfcPasses.js', 360, true],
      ['foundation/render-pipeline/index.js', 360, true],
      ['editor/FtPassProfilerOverlay.js', 360, false],
      ['tests/Decision160SfcStagesAndWboit.test.mjs', 300, false],
    ];
    for (const [rel, maxLines, isL0] of budgets) {
      const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
      const lines = src.split('\n').length;
      assert.ok(lines <= maxLines, `${rel} exceeds ${maxLines}L (${lines}L)`);
      assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} has empty catch`);
      assert.equal(/[A-Za-z]:\\/.test(src), false, `${rel} has drive letter`);
      if (rel.startsWith('editor/')) assert.equal(/\.innerHTML\b/.test(src), false, `${rel} must not use .innerHTML`);
      if (isL0) {
        assert.equal(/from\s+['"]three['"]/.test(src), false, `L0 ${rel} must not import three`);
        assert.equal(/\bdocument\./.test(src), false, `L0 ${rel} must not touch document`);
      }
    }
  });
});
