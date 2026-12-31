// V1050KissRefactorAndEditorShell.test.mjs — KISS 拆分优化（FtPipelineHooks）+ 左上角 FT 菜单栏 + SFC FrameDebugger 图形帧调试器回归门禁单测。

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createFtPipelineHooks,
  createDefaultFtRenderPipeline,
} from '../foundation/render-pipeline/index.js';
import {
  DEFAULT_EDITOR_MENU_GROUPS,
  GIZMO_MODES,
  GIZMO_SPACES,
  UNIVERSAL_GIZMO_LAYOUT,
  pickGizmoHandle,
  projectWorldToScreenPx,
  SCENE_VIEW_FACES,
  projectAxisToOrientationGizmo,
  createFtSceneOrientationGizmo,
  createFtGizmoToolbarWidget,
  createFtEditorMenuRegistry,
  createFtEditorTopMenuBar,
  createFtFrameDebuggerPanel,
} from '../editor/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

describe('V1050 · KISS 管线钩子拆分 + FT 顶层菜单栏 + SFC FrameDebugger', () => {
  it('TC-V1050-01: FtPipelineHooks 独立管理前后钩子，FtRenderPipelineControl 瘦身 <=330L 且支持 clearAllInterrupts', () => {
    const events = [];
    const hooks = createFtPipelineHooks();
    const unsubBefore = hooks.onBeforeFrame(() => events.push('before_frame'));
    const unsubPass = hooks.addPassHook('pass_a', {
      before: () => events.push('before_a'),
      after: () => events.push('after_a'),
    });
    hooks.emitBeforeFrame({}, {});
    hooks.emitBeforePass({ feature: { id: 'pass_a' } });
    hooks.emitAfterPass({ feature: { id: 'pass_a' } });
    assert.deepEqual(events, ['before_frame', 'before_a', 'after_a']);
    assert.equal(hooks.getHookCounts().targetedPass, 1);
    unsubBefore();
    unsubPass();
    assert.equal(hooks.getHookCounts().targetedPass, 0);

    const { pipeline } = createDefaultFtRenderPipeline({
      recipe: [
        { id: 'pass_1', type: 'custom_callback', enabled: true },
        { id: 'pass_2', type: 'custom_callback', enabled: true },
      ],
      services: { callbacks: { pass_1: () => {}, pass_2: () => {} } },
    });
    pipeline.setFeatureInterrupt('pass_1', true);
    pipeline.setFeatureInterrupt('pass_2', true);
    assert.equal(pipeline.clearAllInterrupts(), true);
    assert.equal(pipeline.getFeature('pass_1').interrupt, false);
    assert.equal(pipeline.getFeature('pass_2').interrupt, false);
    pipeline.dispose();

    const controlLines = fs.readFileSync(path.join(ENGINE_ROOT, 'foundation/render-pipeline/FtRenderPipelineControl.js'), 'utf8').split('\n').length;
    assert.ok(controlLines <= 330, `FtRenderPipelineControl.js should stay lean after KISS split (got ${controlLines}L)`);
  });

  it('TC-V1050-02: FtEditorMenuRegistry 预置固定 6 大标准菜单分组并支持零耦合注册、勾选同步与禁用保护', () => {
    assert.deepEqual(DEFAULT_EDITOR_MENU_GROUPS.map((g) => g.id), ['file', 'edit', 'scene', 'rendering', 'tools', 'view']);
    const registry = createFtEditorMenuRegistry();
    let triggeredCount = 0;
    let isPanelOpen = false;

    registry.registerItem('rendering', {
      id: 'frame_debugger',
      label: '帧调试器',
      shortcut: 'F10',
      getChecked: () => isPanelOpen,
      onAction: () => { isPanelOpen = !isPanelOpen; triggeredCount += 1; },
    });
    registry.registerItem('tools', {
      id: 'disabled_tool',
      label: '禁用工具',
      enabled: false,
      onAction: () => { triggeredCount += 100; },
    });

    assert.equal(registry.triggerItem('frame_debugger'), true);
    assert.equal(triggeredCount, 1);
    assert.equal(registry.triggerItem('disabled_tool'), false);
    assert.equal(triggeredCount, 1);

    const renderingMenu = registry.listMenus().find((m) => m.id === 'rendering');
    assert.equal(renderingMenu.items[0].checked, true);

    const topBar = createFtEditorTopMenuBar({ menuRegistry: registry, container: null, windowObject: null, initiallyExpanded: false });
    assert.equal(topBar.getState().isExpanded, false);
    topBar.toggleMenuBar();
    assert.equal(topBar.getState().isExpanded, true);
    topBar.openGroup('rendering');
    assert.equal(topBar.getState().activeGroupId, 'rendering');
    topBar.collapseMenuBar();
    assert.equal(topBar.getState().isExpanded, false);
    assert.equal(topBar.getState().activeGroupId, null);
    topBar.dispose();
  });

  it('TC-V1050-03: FtFrameDebuggerPanel 基于 SFC 单步断点步进、通道切换与关闭零残留还原', () => {
    const executed = [];
    const { pipeline } = createDefaultFtRenderPipeline({
      recipe: [
        { id: 'cull', type: 'custom_callback', label: 'L3 Cull', enabled: true },
        { id: 'resolve', type: 'custom_callback', label: 'L5 Resolve', enabled: true },
        { id: 'bloom', type: 'custom_callback', label: 'L6 Bloom', enabled: false },
        { id: 'blit', type: 'custom_callback', label: 'L6 Blit', enabled: true },
      ],
      services: {
        callbacks: {
          cull: () => executed.push('cull'),
          resolve: () => executed.push('resolve'),
          bloom: () => executed.push('bloom'),
          blit: () => executed.push('blit'),
        },
      },
    });

    let lastViewMode = 'lit';
    const debuggerPanel = createFtFrameDebuggerPanel({
      pipelineControl: pipeline,
      container: null,
      windowObject: null,
      onViewModeChange: (modeId) => { lastViewMode = modeId; },
    });

    debuggerPanel.open();
    debuggerPanel.startCapture(1); // 停在激活列表第 2 个（resolve）
    assert.equal(debuggerPanel.isCapturing, true);
    assert.equal(pipeline.getFeature('resolve').interrupt, true);
    assert.equal(pipeline.getFeature('cull').interrupt, false);

    pipeline.executeFrame({ width: 1280, height: 720, gpuTimingsByPassId: { resolve: 1.25 } });
    assert.deepEqual(executed, ['cull', 'resolve']);
    assert.equal(debuggerPanel.getSnapshot().selectedTiming.gpuMs, 1.25);

    debuggerPanel.stepPrevious();
    assert.equal(pipeline.getFeature('cull').interrupt, true);
    assert.equal(pipeline.getFeature('resolve').interrupt, false);

    debuggerPanel.stepNext();
    assert.equal(pipeline.getFeature('resolve').interrupt, true);

    debuggerPanel.setChannelMode('ss_shadow');
    assert.equal(lastViewMode, 'ss_shadow');

    // 关闭 FrameDebugger 自动清除所有断点并恢复 lit 视效
    debuggerPanel.close();
    assert.equal(debuggerPanel.isCapturing, false);
    assert.equal(lastViewMode, 'lit');
    assert.equal(pipeline.getFeature('resolve').interrupt, false);

    executed.length = 0;
    pipeline.executeFrame({ width: 1280, height: 720 });
    assert.deepEqual(executed, ['cull', 'resolve', 'blit']);

    debuggerPanel.dispose();
    pipeline.dispose();
  });

  it('TC-V1050-05: 全能合一 Gizmo 支持 5 层优先级拾取（中心整体缩放/外端单轴缩放/箭头平移/旋转弧线/双轴面）及正交投影 1:1 拾取', () => {
    const cameraPose = {
      position: { x: 0, y: 0, z: 10 },
      right: { x: 1, y: 0, z: 0 },
      up: { x: 0, y: 1, z: 0 },
      forward: { x: 0, y: 0, z: -1 },
      fovDegrees: 56,
    };
    const center = { x: 0, y: 0, z: 0 };
    const gs = Math.max(0.35, Math.min(25, 10 * 0.14));
    const proj = (pt) => projectWorldToScreenPx(pt, cameraPose, 1280, 800);

    // 1. 中心小方块 -> 整体缩放 (uniform)
    const centerPx = proj(center);
    const hitCenter = pickGizmoHandle({ pointerPx: centerPx, viewportWidth: 1280, viewportHeight: 800, cameraPose, gizmoCenter: center, mode: GIZMO_MODES.UNIVERSAL });
    assert.equal(hitCenter.hit, true);
    assert.equal(hitCenter.effectiveMode, GIZMO_MODES.SCALE);
    assert.equal(hitCenter.handle, 'uniform');

    // 2. X 轴末端小方块 -> 单轴缩放 X
    const scaleXPx = proj({ x: UNIVERSAL_GIZMO_LAYOUT.scaleCubeRadius * gs, y: 0, z: 0 });
    const hitScaleX = pickGizmoHandle({ pointerPx: scaleXPx, viewportWidth: 1280, viewportHeight: 800, cameraPose, gizmoCenter: center, mode: GIZMO_MODES.UNIVERSAL });
    assert.equal(hitScaleX.hit, true);
    assert.equal(hitScaleX.effectiveMode, GIZMO_MODES.SCALE);
    assert.equal(hitScaleX.handle, 'x');

    // 3. Y 轴箭头中段 -> 平移 Y
    const moveYPx = proj({ x: 0, y: UNIVERSAL_GIZMO_LAYOUT.translateArrowLength * 0.65 * gs, z: 0 });
    const hitMoveY = pickGizmoHandle({ pointerPx: moveYPx, viewportWidth: 1280, viewportHeight: 800, cameraPose, gizmoCenter: center, mode: GIZMO_MODES.UNIVERSAL });
    assert.equal(hitMoveY.hit, true);
    assert.equal(hitMoveY.effectiveMode, GIZMO_MODES.TRANSLATE);
    assert.equal(hitMoveY.handle, 'y');

    // 4. XY 象限 1/4 旋转弧线（绕 Z 轴）-> 旋转 Z
    const midAngle = (UNIVERSAL_GIZMO_LAYOUT.rotateArcStartRad + UNIVERSAL_GIZMO_LAYOUT.rotateArcEndRad) * 0.5;
    const arcRad = UNIVERSAL_GIZMO_LAYOUT.rotateArcRadius * gs;
    const rotZPx = proj({ x: Math.cos(midAngle) * arcRad, y: Math.sin(midAngle) * arcRad, z: 0 });
    const hitRotZ = pickGizmoHandle({ pointerPx: rotZPx, viewportWidth: 1280, viewportHeight: 800, cameraPose, gizmoCenter: center, mode: GIZMO_MODES.UNIVERSAL });
    assert.equal(hitRotZ.hit, true);
    assert.equal(hitRotZ.effectiveMode, GIZMO_MODES.ROTATE);
    assert.equal(hitRotZ.handle, 'z');

    // 5. XY 双轴平面内部 -> 平移 XY
    const planeMid = (UNIVERSAL_GIZMO_LAYOUT.planeInnerRadius + UNIVERSAL_GIZMO_LAYOUT.planeOuterRadius) * 0.5 * gs;
    const planeXyPx = proj({ x: planeMid, y: planeMid, z: 0 });
    const hitPlaneXy = pickGizmoHandle({ pointerPx: planeXyPx, viewportWidth: 1280, viewportHeight: 800, cameraPose, gizmoCenter: center, mode: GIZMO_MODES.UNIVERSAL });
    assert.equal(hitPlaneXy.hit, true);
    assert.equal(hitPlaneXy.effectiveMode, GIZMO_MODES.TRANSLATE);
    assert.equal(hitPlaneXy.handle, 'xy');

    // 6. 正交投影下依然准确命中
    const orthoPose = { ...cameraPose, isOrthographic: true, orthoHalfHeight: 8 };
    const orthoCenterPx = projectWorldToScreenPx(center, orthoPose, 1280, 800);
    const hitOrtho = pickGizmoHandle({ pointerPx: orthoCenterPx, viewportWidth: 1280, viewportHeight: 800, cameraPose: orthoPose, gizmoCenter: center, mode: GIZMO_MODES.UNIVERSAL });
    assert.equal(hitOrtho.hit, true);
    assert.equal(hitOrtho.handle, 'uniform');
  });

  it('TC-V1050-06: 右上角视角球（六向对齐 + 透视/正交切换）与 TSR 工具条飞控防撞快捷键验证', () => {
    assert.equal(SCENE_VIEW_FACES.length, 6);
    const projectedX = projectAxisToOrientationGizmo([1, 0, 0], { right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, -1] });
    assert.ok(projectedX.x > 60 && Math.abs(projectedX.y - 38) < 0.2);

    let snappedFace = null;
    let orthoState = false;
    const orientGizmo = createFtSceneOrientationGizmo({
      container: null,
      onSnapView: (info) => { snappedFace = info.face; },
      onToggleProjection: (flag) => { orthoState = flag; },
    });
    orientGizmo.snapToFace('top');
    assert.equal(snappedFace, 'top');
    orientGizmo.toggleProjection();
    assert.equal(orthoState, true);
    assert.equal(orientGizmo.isOrthographic, true);
    orientGizmo.dispose();

    // 验证飞控防撞：flying=true 时 W/E/R/T 不抢键；flying=false 时 W 切世界/本地，E/R/T/Q 正常切换
    let flying = true;
    const listeners = {};
    const mockWindow = {
      addEventListener: (ev, fn) => { listeners[ev] = fn; },
      removeEventListener: (ev) => { delete listeners[ev]; },
    };
    const toolbar = createFtGizmoToolbarWidget({
      container: null,
      windowObj: mockWindow,
      initialMode: GIZMO_MODES.UNIVERSAL,
      isCameraFlying: () => flying,
    });
    listeners.keydown({ key: 'w', target: null });
    listeners.keydown({ key: 'e', target: null });
    assert.equal(toolbar.getSpace(), GIZMO_SPACES.WORLD, 'W must not toggle space while flying');
    assert.equal(toolbar.getMode(), GIZMO_MODES.UNIVERSAL, 'E must not switch mode while flying');

    flying = false;
    listeners.keydown({ key: 'w', target: null });
    assert.equal(toolbar.getSpace(), GIZMO_SPACES.LOCAL);
    listeners.keydown({ key: 'e', target: null });
    assert.equal(toolbar.getMode(), GIZMO_MODES.ROTATE);
    listeners.keydown({ key: 'r', target: null });
    assert.equal(toolbar.getMode(), GIZMO_MODES.SCALE);
    listeners.keydown({ key: 't', target: null });
    assert.equal(toolbar.getMode(), GIZMO_MODES.TRANSLATE);
    listeners.keydown({ key: 'q', target: null });
    assert.equal(toolbar.getMode(), GIZMO_MODES.UNIVERSAL);
    toolbar.dispose();
  });

  it('TC-V1050-04: 大峡谷 v0920 完整接入 FT 顶层菜单栏 + FrameDebugger + 视角球 + 全能 Gizmo，全部新文件严守代码纪律', () => {
    const html = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html'), 'utf8');
    for (const token of [
      'createFtEditorMenuRegistry',
      'createFtEditorTopMenuBar',
      'createFtFrameDebuggerPanel',
      'createFtSceneOrientationGizmo',
      'GIZMO_MODES.UNIVERSAL',
      'setOrthographicMode',
      'showFloatingToggle: false',
      'toggle_frame_debugger',
    ]) {
      assert.ok(html.includes(token), `v0920 must wire "${token}"`);
    }

    const newFiles = [
      'foundation/render-pipeline/FtPipelineHooks.js',
      'foundation/render-pipeline/FtRenderPipelineControl.js',
      'editor/FtEditorMenuRegistry.js',
      'editor/FtEditorTopMenuBar.js',
      'editor/FtFrameDebuggerPanel.js',
      'editor/UniversalGizmoMath.js',
      'editor/FtSceneOrientationGizmo.js',
      'editor/FtGizmoToolbarWidget.js',
    ];
    for (const rel of newFiles) {
      const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
      const lineCount = src.split('\n').length;
      assert.ok(lineCount <= 350, `${rel} exceeds KISS 350L target (${lineCount}L)`);
      assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} has empty catch`);
      assert.equal(/[A-Za-z]:\\/.test(src), false, `${rel} has drive letter`);
      assert.equal(/from\s+['"]three['"]/.test(src), false, `${rel} must not import three`);
    }
  });
});
