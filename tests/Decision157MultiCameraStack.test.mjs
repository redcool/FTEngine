// Decision157MultiCameraStack.test.mjs — 决策 #157 多相机渲染栈 (Base+Overlay / 32-bit CullingMask / 30Hz PiP RT / 1P~4P分屏共享CSM) 回归单测（<=280L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LAYER_WORLD, LAYER_VIEWMODEL, LAYER_MINIMAP_ICON, LAYER_WATER, LAYER_VFX, LAYER_UI3D,
  FT_CAMERA_TYPES, normalizeViewportRect, resolvePixelViewport,
  isObjectVisibleToCameraMask, filterItemsByCullingMask, applyCullingMaskToObject,
  createFtRenderCameraStack, createFtPipRenderTargetPool,
  FT_SPLIT_PRESETS, computeCompensatedVerticalFov, computeSplitScreenLayout,
} from '../rendering/camera-stack/index.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dir, '..');

function createMockRenderer() {
  const calls = [];
  let shadowPasses = 0;
  return {
    autoClear: true,
    shadowMap: { enabled: true, autoUpdate: true, needsUpdate: false },
    calls,
    get shadowPasses() { return shadowPasses; },
    setRenderTarget(rt) { calls.push({ op: 'rt', id: rt?.id || (rt ? 'rt' : 'screen') }); },
    setViewport(x, y, w, h) { calls.push({ op: 'vp', x, y, w, h }); },
    setScissor(x, y, w, h) { calls.push({ op: 'sc', x, y, w, h }); },
    setScissorTest(v) { calls.push({ op: 'scTest', v }); },
    clear(c, d, s) { calls.push({ op: 'clear', c, d, s }); },
    render(_scene, cam) {
      if (this.shadowMap.enabled && (this.shadowMap.autoUpdate || this.shadowMap.needsUpdate)) {
        shadowPasses += 1;
        this.shadowMap.needsUpdate = false;
      }
      calls.push({ op: 'render', camId: cam.id, mask: cam.layers.mask, aspect: Number((cam.aspect || 0).toFixed(3)) });
    },
  };
}

function createMockCam(id, aspect = 16 / 9) {
  let projUpdates = 0;
  return {
    id, aspect, fov: 58, layers: { mask: 0xffffffff >>> 0 },
    updateProjectionMatrix() { projUpdates += 1; },
    get projUpdates() { return projUpdates; },
  };
}

test('D157-01 [C1]: Base+Overlay 严格 priority 排序、清缓冲语义（Base 清色清深 / Overlay 仅清深防穿墙）与 32-bit CullingMask 精准过滤', () => {
  assert.equal(LAYER_WORLD, 1);
  assert.equal(LAYER_VIEWMODEL, 2);
  assert.equal(LAYER_MINIMAP_ICON, 4);
  assert.equal(LAYER_WATER, 8);
  assert.equal(LAYER_VFX, 16);
  assert.equal(LAYER_UI3D, 32);

  const worldObj = { id: 'wall', layers: { mask: 1 }, userData: {} };
  const weaponObj = { id: 'rifle', layers: { mask: 1 }, userData: {} };
  const minimapObj = { id: 'icon', layerMask: LAYER_MINIMAP_ICON };
  const vfxObj = { id: 'spark', layerIndex: 4 };
  applyCullingMaskToObject(worldObj, LAYER_WORLD);
  applyCullingMaskToObject(weaponObj, LAYER_VIEWMODEL);

  const allItems = [worldObj, weaponObj, minimapObj, vfxObj];
  assert.deepEqual(filterItemsByCullingMask(allItems, LAYER_WORLD | LAYER_VFX).map((x) => x.id), ['wall', 'spark']);
  assert.deepEqual(filterItemsByCullingMask(allItems, LAYER_VIEWMODEL).map((x) => x.id), ['rifle']);
  assert.deepEqual(filterItemsByCullingMask(allItems, LAYER_WORLD | LAYER_MINIMAP_ICON).map((x) => x.id), ['wall', 'icon']);
  assert.equal(isObjectVisibleToCameraMask(LAYER_VIEWMODEL, LAYER_WORLD), false);
  assert.equal(isObjectVisibleToCameraMask(LAYER_VIEWMODEL, LAYER_VIEWMODEL | LAYER_UI3D), true);

  const renderer = createMockRenderer();
  const baseCam = createMockCam('base');
  const overlayCam = createMockCam('overlay');
  const ppCalls = [];
  const stack = createFtRenderCameraStack({ shareMainLightCsm: true });

  // 故意乱序注册：先注册高 priority Overlay，再注册低 priority Base
  stack.addCamera({ id: 'overlay_gun', type: FT_CAMERA_TYPES.OVERLAY, camera: overlayCam, priority: 20, cullingMask: LAYER_VIEWMODEL });
  stack.addCamera({ id: 'base_world', type: FT_CAMERA_TYPES.BASE, camera: baseCam, priority: 0, cullingMask: LAYER_WORLD | LAYER_VFX, postProcessPass: () => ppCalls.push('base_pp') });

  const tel = stack.renderFrame({ renderer, scene: {}, canvasWidth: 1280, canvasHeight: 720, nowMs: 100 });
  assert.deepEqual(tel.executedOrder.map((e) => e.id), ['base_world', 'overlay_gun']);
  assert.equal(tel.executedOrder[0].clearColor, true);
  assert.equal(tel.executedOrder[0].clearDepth, true);
  assert.equal(tel.executedOrder[1].clearColor, false, 'Overlay 相机严禁清空 Base 颜色缓冲');
  assert.equal(tel.executedOrder[1].clearDepth, true, 'Overlay 相机必须仅清深度以防 1P 武器穿墙');
  assert.deepEqual(ppCalls, ['base_pp']);

  const clears = renderer.calls.filter((c) => c.op === 'clear');
  assert.deepEqual(clears, [{ op: 'clear', c: true, d: true, s: false }, { op: 'clear', c: false, d: true, s: false }]);
  const renders = renderer.calls.filter((c) => c.op === 'render');
  assert.equal(renders[0].mask, (LAYER_WORLD | LAYER_VFX) >>> 0);
  assert.equal(renders[1].mask, LAYER_VIEWMODEL);
  assert.equal(tel.csmPassesThisFrame, 1);
  assert.equal(renderer.shadowPasses, 1);
  stack.dispose();
});

test('D157-02 [C2]: FtPipRenderTargetPool 30Hz/20Hz 降频节流、mirrorX、resize 与 4 轮重建显存严格 +0/+0 无泄漏', () => {
  for (let round = 0; round < 4; round += 1) {
    let liveRt = 0;
    const pool = createFtPipRenderTargetPool({
      renderTargetFactory: ({ width, height }) => {
        liveRt += 1;
        return {
          id: `rt_${round}_${liveRt}`, width, height, texture: { width, height },
          setSize(w, h) { this.width = w; this.height = h; },
          dispose() { liveRt -= 1; },
        };
      },
    });
    const mirror = pool.acquire({ id: 'rear_mirror', width: 512, height: 256, updateHz: 30, mirrorX: true });
    const mini = pool.acquire({ id: 'minimap', width: 256, height: 256, updateHz: 20, mirrorX: false });
    assert.equal(mirror.mirrorX, true);
    assert.equal(mini.width, 256);
    assert.equal(liveRt, 2);

    const stack = createFtRenderCameraStack({ shareMainLightCsm: true });
    const renderer = createMockRenderer();
    stack.addCamera({ id: 'pip_m', type: FT_CAMERA_TYPES.BASE, camera: createMockCam('pip_m'), priority: -10, pipTargetId: 'rear_mirror', mirrorX: true, cullingMask: LAYER_WORLD });
    stack.addCamera({ id: 'pip_map', type: FT_CAMERA_TYPES.BASE, camera: createMockCam('pip_map'), priority: -5, pipTargetId: 'minimap', cullingMask: LAYER_WORLD | LAYER_MINIMAP_ICON });
    stack.addCamera({ id: 'main', type: FT_CAMERA_TYPES.BASE, camera: createMockCam('main'), priority: 0, cullingMask: LAYER_WORLD });

    // 模拟 60Hz 连续 12 帧（每帧 16.666ms，总时长 ~200ms）：30Hz 应渲染 ~6 帧、20Hz 应渲染 ~4 帧
    for (let f = 0; f < 12; f += 1) {
      const tel = stack.renderFrame({ renderer, scene: {}, canvasWidth: 1280, canvasHeight: 720, nowMs: f * 16.667, pipPool: pool });
      assert.equal(tel.csmPassesThisFrame, 1, 'Base + 双 PiP 相机单帧也必须严格仅渲染 1 次主光 CSM');
    }
    const st = pool.getStats();
    const mirrorSt = st.targets.find((t) => t.id === 'rear_mirror');
    const miniSt = st.targets.find((t) => t.id === 'minimap');
    assert.ok(mirrorSt.renderCount >= 5 && mirrorSt.renderCount <= 7, `30Hz 应约渲染 6 次，实得 ${mirrorSt.renderCount}`);
    assert.ok(mirrorSt.skippedCount >= 5, `30Hz 应跳过 >=5 次，实得 ${mirrorSt.skippedCount}`);
    assert.ok(miniSt.renderCount >= 4 && miniSt.renderCount <= 5, `20Hz 应约渲染 4 次，实得 ${miniSt.renderCount}`);
    assert.ok(miniSt.skippedCount >= 7, `20Hz 应跳过 >=7 次，实得 ${miniSt.skippedCount}`);

    assert.equal(pool.resize('rear_mirror', 384, 192), true);
    assert.equal(pool.getTarget('rear_mirror').width, 384);
    pool.dispose();
    stack.dispose();
    assert.equal(liveRt, 0, `第 ${round + 1} 轮 dispose() 后活跃 RT 必须归零`);
    assert.equal(pool.getStats().liveDelta, 0);
  }
});

test('D157-03 [C3]: 1P~4P 分屏归一化视口、自适应 FOV 补偿与 4P 分屏严格共享 1 次主光 CSM 阴影', () => {
  const l1 = computeSplitScreenLayout({ preset: FT_SPLIT_PRESETS.P1, canvasWidth: 1280, canvasHeight: 720 });
  const l2h = computeSplitScreenLayout({ preset: FT_SPLIT_PRESETS.P2_HORIZONTAL, canvasWidth: 1280, canvasHeight: 720, gapPx: 2 });
  const l2v = computeSplitScreenLayout({ preset: FT_SPLIT_PRESETS.P2_VERTICAL, canvasWidth: 1280, canvasHeight: 720, gapPx: 2 });
  const l3 = computeSplitScreenLayout({ preset: FT_SPLIT_PRESETS.P3_QUAD_STATUS, canvasWidth: 1280, canvasHeight: 720, gapPx: 2 });
  const l4 = computeSplitScreenLayout({ preset: FT_SPLIT_PRESETS.P4_GRID, canvasWidth: 1280, canvasHeight: 720, gapPx: 2 });

  assert.equal(l1.slots.length, 1);
  assert.equal(l2h.slots.length, 2);
  assert.equal(l2v.slots.length, 2);
  assert.equal(l3.playerCount, 3);
  assert.equal(l3.slots[3].isStatusSlot, true);
  assert.equal(l4.slots.length, 4);

  // 窄视口 (左右2P) 垂直 FOV 应自动放大补偿，宽扁视口 (上下2P) 垂直 FOV 应适度收紧
  assert.ok(l2h.slots[0].compensatedFovDeg > 58, `左右 2P 窄视口应放大 FOV 补偿: ${l2h.slots[0].compensatedFovDeg}`);
  assert.ok(l2v.slots[0].compensatedFovDeg < 58, `上下 2P 宽视口应适度收紧 FOV: ${l2v.slots[0].compensatedFovDeg}`);
  assert.equal(computeCompensatedVerticalFov(58, 16 / 9, 16 / 9), 58);

  // 4P 分屏真渲染验证：4 台相机、4 独立视口/aspect、单帧仅 1 次主光 CSM（节省 3 次阴影遍历）
  let externalCsmCalls = 0;
  const renderer = createMockRenderer();
  const stack = createFtRenderCameraStack({ sharedShadowUpdater: () => { externalCsmCalls += 1; }, shareMainLightCsm: true });
  const cams = l4.slots.map((slot, i) => {
    const cam = createMockCam(slot.id, 1.0);
    stack.addCamera({ id: slot.id, type: FT_CAMERA_TYPES.BASE, camera: cam, priority: i, viewport: slot.viewport, cullingMask: LAYER_WORLD });
    return cam;
  });

  const tel = stack.renderFrame({ renderer, scene: {}, canvasWidth: 1280, canvasHeight: 720, nowMs: 16 });
  assert.equal(tel.camerasRenderedThisFrame, 4);
  assert.equal(tel.csmPassesThisFrame, 1);
  assert.equal(tel.savedShadowPassesThisFrame, 3);
  assert.equal(externalCsmCalls, 1);
  assert.equal(renderer.shadowPasses, 0, '使用外部 sharedShadowUpdater 后原生 shadowMap 不得重复渲染');
  assert.ok(cams.every((c) => Math.abs(c.aspect - (1280 / 720)) < 0.05 && c.projUpdates >= 1));

  // normalizeViewportRect & resolvePixelViewport 边界钳制
  const vp = resolvePixelViewport(normalizeViewportRect({ x: 0.5, y: 0.5, width: 0.9, height: 0.9 }), 1000, 500);
  assert.deepEqual({ px: vp.px, py: vp.py, pw: vp.pw, ph: vp.ph }, { px: 500, py: 250, pw: 500, ph: 250 });
  stack.dispose();
});

test('D157-04 [C4/C5]: v1160 演示台契约、宋韵敦煌主题、全模块行数预算与 0 innerHTML / 0 Emoji / 0 空 catch / 0 盘符守门', () => {
  const html = fs.readFileSync(path.join(ROOT, 'examples/v1160-multi-camera-stack-pip-splitscreen-demo.html'), 'utf8');
  for (const tok of ['data-ft-theme="song_dunhuang"', 'createFtShowcaseHost', 'overlay_viewmodel', 'pip_dual_rt', 'split_2p', 'split_4p', 'mask-grid', 'window.__FT_V1160_API__']) {
    assert.ok(html.includes(tok), `v1160 缺少 ${tok}`);
  }
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  const caps = [
    ['rendering/camera-stack/FtCameraStack.js', 320, true],
    ['rendering/camera-stack/FtPipRenderTargetPool.js', 240, true],
    ['rendering/camera-stack/FtSplitScreenLayout.js', 180, true],
    ['rendering/camera-stack/index.js', 45, true],
    ['examples/multi-camera/V1160MultiCameraRuntime.js', 380, false],
    ['examples/v1160-multi-camera-stack-pip-splitscreen-demo.html', 380, false],
    ['tests/Decision157MultiCameraStack.test.mjs', 280, false],
  ];
  for (const [rel, maxL, isL2] of caps) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(src.split(/\r?\n/).length <= maxL, `${rel} 超出预算 ${maxL}L`);
    assert.equal(/\.innerHTML\s*[+]?=/.test(src), false, `${rel} 严禁 .innerHTML`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 严禁空 catch`);
    assert.equal(/\b[A-Za-z]:[\\/]|file:\/\/\/[A-Za-z]:/i.test(src), false, `${rel} 严禁硬编码盘符`);
    if (rel.includes('v1160') || rel.includes('V1160')) assert.equal(emojiRe.test(src), false, `${rel} 严禁 Emoji`);
    if (isL2) assert.doesNotMatch(src, /\bdocument\.|from\s+['"][^'"]*(?:editor|build-deploy|remote-debugger|ui\/|audio\/|physics\/)/, `${rel} 严守 L2 DAG`);
  }
});
