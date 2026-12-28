// V1090DebugSuiteAndLiveShader.test.mjs — 验证动态录屏时序异常分析器 + Unity 级毫秒 Shader 热编译注册表与面板契约。

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { analyzeFramePairDiff, analyzeTemporalSequence } from '../tools/VisualTemporalMetrics.mjs';
import {
  compileWebGpuModuleWithDiagnostics,
  buildCompactShaderDiff,
  createFtLiveShaderRegistry,
} from '../foundation/ft-shader-compiler/index.js';
import { createFtShaderHotReloadPanel } from '../editor/FtShaderHotReloadPanel.js';
import { createFtUncappedFrameLoop, FT_LOOP_MODES } from '../foundation/render-pipeline/index.js';

const __dir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dir, '..');

function makeSolidFrame(w, h, r, g, b) {
  const buf = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    buf[i * 4] = r; buf[i * 4 + 1] = g; buf[i * 4 + 2] = b; buf[i * 4 + 3] = 255;
  }
  return buf;
}

function paintBlock(buf, w, h, x0, y0, bw, bh, r, g, b) {
  for (let y = y0; y < Math.min(h, y0 + bh); y += 1) {
    for (let x = x0; x < Math.min(w, x0 + bw); x += 1) {
      const i = (y * w + x) * 4;
      buf[i] = r; buf[i + 1] = g; buf[i + 2] = b;
    }
  }
}

describe('V1090 Visual Temporal Regression Analyzer & Unity-Speed Live Shader Hot-Reload', () => {
  it('V1090-1: VisualTemporalMetrics 精准捕捉静态闪烁、平滑运镜局部突变、相机瞬移与帧率崩塌', () => {
    const w = 32, h = 24;
    const fA = makeSolidFrame(w, h, 80, 90, 100);
    const fB = makeSolidFrame(w, h, 80, 90, 100);
    const diffClean = analyzeFramePairDiff(fA, fB, w, h);
    assert.equal(diffClean.meanAbsDiff, 0);
    assert.equal(diffClean.changedPixelRatio, 0);

    // 1. 静置阶段闪烁检测
    const fFlick = makeSolidFrame(w, h, 115, 125, 135);
    const flickRep = analyzeTemporalSequence([
      { tMs: 0, phase: 'static_idle', width: w, height: h, rgba: fA, fps: 120, inFlightFrames: 2, maxFramesInFlight: 3 },
      { tMs: 160, phase: 'static_idle', width: w, height: h, rgba: fFlick, fps: 120, inFlightFrames: 2, maxFramesInFlight: 3 },
      { tMs: 320, phase: 'static_idle', width: w, height: h, rgba: fA, fps: 120, inFlightFrames: 2, maxFramesInFlight: 3 },
    ]);
    assert.ok(flickRep.issues.some((x) => x.code === 'STATIC_FLICKER'));

    // 2. 平滑运镜局部块突变（Popping/切边）检测
    const o1 = makeSolidFrame(w, h, 80, 80, 80);
    const o2 = makeSolidFrame(w, h, 83, 83, 83);
    const o3 = makeSolidFrame(w, h, 86, 86, 86);
    const oPop = makeSolidFrame(w, h, 89, 89, 89);
    paintBlock(oPop, w, h, 8, 6, 8, 8, 240, 240, 240);
    const o5 = makeSolidFrame(w, h, 92, 92, 92);
    paintBlock(o5, w, h, 8, 6, 8, 8, 242, 242, 242);
    const popRep = analyzeTemporalSequence([
      { tMs: 0, phase: 'orbit_sweep', width: w, height: h, rgba: o1, fps: 90, cameraPose: { position: [0, 5, 20], yaw: 0 } },
      { tMs: 100, phase: 'orbit_sweep', width: w, height: h, rgba: o2, fps: 90, cameraPose: { position: [1, 5, 20], yaw: 0.05 } },
      { tMs: 200, phase: 'orbit_sweep', width: w, height: h, rgba: o3, fps: 90, cameraPose: { position: [2, 5, 20], yaw: 0.10 } },
      { tMs: 300, phase: 'orbit_sweep', width: w, height: h, rgba: oPop, fps: 90, cameraPose: { position: [3, 5, 20], yaw: 0.15 } },
      { tMs: 400, phase: 'orbit_sweep', width: w, height: h, rgba: o5, fps: 90, cameraPose: { position: [4, 5, 20], yaw: 0.20 } },
    ]);
    assert.ok(popRep.issues.some((x) => x.code === 'MOTION_POPPING_SPIKE'));

    // 3. 相机瞬移 + 帧率崩塌 + inFlight 泄漏硬拦截
    const badRep = analyzeTemporalSequence([
      { tMs: 0, phase: 'chord_zoom', width: w, height: h, rgba: fA, fps: 3.2, inFlightFrames: 7, maxFramesInFlight: 3, cameraPose: { position: [0, 0, 10], yaw: 0 } },
      { tMs: 100, phase: 'chord_zoom', width: w, height: h, rgba: fA, fps: 2.8, inFlightFrames: 7, maxFramesInFlight: 3, cameraPose: { position: [90, 0, 10], yaw: 1.5 } },
    ]);
    assert.equal(badRep.passed, false);
    assert.ok(badRep.issues.some((x) => x.code === 'CAMERA_TELEPORT'));
    assert.ok(badRep.issues.some((x) => x.code === 'CAMERA_YAW_JUMP'));
    assert.ok(badRep.issues.some((x) => x.code === 'FPS_COLLAPSE'));
    assert.ok(badRep.issues.some((x) => x.code === 'INFLIGHT_LEAK'));
  });

  it('V1090-2: FtLiveShaderRegistry 支持毫秒热替换、语法报错保活旧管线、Diff 生成与一键还原', async () => {
    const reg = createFtLiveShaderRegistry();
    let liveCode = 'fn main() { let x = 1.0; }';
    reg.registerShader({
      id: 'pbr_test',
      label: 'FT_PBR Test',
      source: liveCode,
      async onRecompile(code) {
        if (code.includes('BROKEN')) {
          return { ok: false, compileMs: 4.5, diagnostics: [{ type: 'error', lineNum: 1, linePos: 12, message: 'unresolved identifier BROKEN' }] };
        }
        liveCode = code;
        return { ok: true, compileMs: 8.2, diagnostics: [] };
      },
    });

    const okRes = await reg.recompileShader('pbr_test', 'fn main() { let x = 2.5; }');
    assert.equal(okRes.ok, true);
    assert.equal(okRes.revision, 1);
    assert.equal(okRes.dirty, true);
    assert.equal(liveCode, 'fn main() { let x = 2.5; }');

    const diff = reg.getDiff('pbr_test');
    assert.match(diff, /- L1:.*1\.0/);
    assert.match(diff, /\+ L1:.*2\.5/);

    // 语法错误时必须保活旧管线（liveCode 与 revision 不变）
    const failRes = await reg.recompileShader('pbr_test', 'fn main() { BROKEN }');
    assert.equal(failRes.ok, false);
    assert.equal(failRes.diagnostics[0].lineNum, 1);
    assert.equal(liveCode, 'fn main() { let x = 2.5; }');
    assert.equal(reg.getShader('pbr_test').revision, 1);

    // 一键还原回原版
    const revRes = await reg.revertShader('pbr_test');
    assert.equal(revRes.ok, true);
    assert.equal(revRes.dirty, false);
    assert.equal(liveCode, 'fn main() { let x = 1.0; }');

    // Mock WebGPU device diagnostics 校验
    const mockDev = {
      createShaderModule() {
        return {
          async getCompilationInfo() {
            return { messages: [{ type: 'error', lineNum: 7, linePos: 3, message: 'expected semicolon' }] };
          },
        };
      },
    };
    const diagRes = await compileWebGpuModuleWithDiagnostics(mockDev, 'bad wgsl');
    assert.equal(diagRes.ok, false);
    assert.equal(diagRes.diagnostics[0].lineNum, 7);
    assert.equal(buildCompactShaderDiff('a\nb', 'a\nc'), '- L2: b\n+ L2: c');

    const panel = createFtShaderHotReloadPanel({ registry: reg, container: null });
    assert.equal(panel.isOpen, false);
    panel.open();
    assert.equal(panel.isOpen, true);
    panel.dispose();
    reg.dispose();
  });

  it('V1090-3: 热编译挂钩模块与新文件严格满足行数上限（Resolve <=450L, 其余 <=600L）', () => {
    const resolveLines = readFileSync(resolve(rootDir, 'foundation/virtual-mesh/WebGpuTileMaterialResolve.js'), 'utf8').split(/\r?\n/).length;
    assert.ok(resolveLines <= 450, `WebGpuTileMaterialResolve.js must be <=450L, got ${resolveLines}`);

    for (const rel of [
      'foundation/virtual-mesh/WebGpuVirtualMeshRenderer.js',
      'foundation/virtual-mesh/WebGpuScreenSpaceGtaoPass.js',
      'foundation/virtual-mesh/WebGpuVirtualMeshWaterPass.js',
      'foundation/ft-shader-compiler/FtLiveShaderRegistry.js',
      'editor/FtShaderHotReloadPanel.js',
      'foundation/render-pipeline/FtUncappedFrameLoop.js',
      'tools/VisualTemporalMetrics.mjs',
    ]) {
      const lines = readFileSync(resolve(rootDir, rel), 'utf8').split(/\r?\n/).length;
      assert.ok(lines <= 600, `${rel} exceeded 600L (${lines}L)`);
    }
  });

  it('V1090-4: FtUncappedFrameLoop 支持 WebGPU 离屏泵、拒帧不计假 FPS、60Hz UI 节流与无锁/VSync 热切换', () => {
    let fakeNow = 0;
    let rafCb = null;
    let completedGpu = 0;
    let inFlight = 0;
    let uiCalls = 0;
    let statsSnap = null;
    const loop = createFtUncappedFrameLoop({
      mode: FT_LOOP_MODES.OFFSCREEN_PUMP,
      uncapped: true,
      presentIntervalMs: 16,
      statsWindowMs: 1000,
      maxPumpBurst: 4,
      canPumpMore: () => inFlight < 3,
      getCompletedGpuFrames: () => completedGpu,
      onRenderFrame: () => { inFlight += 1; return { submitted: true }; },
      onUiOverlay: () => { uiCalls += 1; },
      onStats1s: (rep) => { statsSnap = rep; },
      nowFn: () => fakeNow,
      rafFn: (cb) => { rafCb = cb; return 1; },
      cancelRafFn: () => { rafCb = null; },
      docObj: { hidden: false },
    });

    loop.start();
    assert.equal(inFlight, 3, '启动后应立即泵满 3 帧离屏队列');
    // 模拟 500 帧 GPU 完成回调（突破 60Hz/160Hz rAF 锁）
    for (let i = 0; i < 500; i += 1) {
      fakeNow += 2;
      inFlight -= 1;
      completedGpu += 1;
      loop.notifyGpuFrameDone();
    }
    // 触发 2 次间隔仅 2ms 的 rAF，UI 覆层必须节流至 60Hz（仅执行 1 次）
    rafCb(fakeNow);
    fakeNow += 2;
    rafCb(fakeNow);
    assert.equal(uiCalls, 1);
    assert.ok(statsSnap && statsSnap.fps >= 490, `真实完成帧 FPS 应 >=490，实际 ${statsSnap?.fps}`);

    loop.setUncapped(false);
    assert.equal(loop.isUncapped(), false);
    loop.dispose();
    assert.equal(loop.isRunning(), false);
  });

  it('V1090-5: FtUncappedRafBridge 兼容旧版 rAF 演示破锁并在自管循环页自动让位', async () => {
    const { installFtUncappedRafBridge } = await import('../foundation/render-pipeline/FtUncappedRafBridge.js');
    const src = readFileSync(resolve(rootDir, 'foundation/render-pipeline/FtUncappedRafBridge.js'), 'utf8');
    assert.ok(src.split(/\r?\n/).length <= 200, 'FtUncappedRafBridge.js 须 <= 200L');

    let nativeCalls = 0;
    let fakeNow = 1000;
    const mockWin = {
      location: { search: '?uncapped=1' },
      document: { hidden: false },
      sessionStorage: { _m: new Map(), getItem(k) { return this._m.get(k) ?? null; }, setItem(k, v) { this._m.set(k, v); } },
      requestAnimationFrame(cb) { nativeCalls += 1; setTimeout(() => cb(fakeNow), 5); return nativeCalls; },
      cancelAnimationFrame() {},
      addEventListener() {},
      removeEventListener() {},
    };
    const bridge = installFtUncappedRafBridge(mockWin, { defaultUncapped: true, presentIntervalMs: 16, nowFn: () => fakeNow });
    assert.ok(bridge && bridge.isUncapped());

    // 旧版 rAF 演示：在 16ms 窗内连续 3 帧通过 MessageChannel 零延迟推进（不调用 nativeRaf）
    let frames = 0;
    await new Promise((resolve) => {
      function tick() {
        frames += 1;
        fakeNow += 2;
        if (frames < 3) mockWin.requestAnimationFrame(tick);
        else resolve();
      }
      mockWin.requestAnimationFrame(tick);
    });
    assert.equal(frames, 3);
    assert.equal(nativeCalls, 0, '无锁区间内旧版 rAF 应由 MessageChannel 驱动而非阻塞在 nativeRaf');

    // 自管循环标志开启时必须零侵入让位回原生 rAF
    mockWin.__ftManagesOwnUncappedLoop = true;
    mockWin.requestAnimationFrame(() => {});
    assert.equal(nativeCalls, 1, '自管无锁循环页面必须直接透传原生 rAF');

    bridge.setUncapped(false);
    assert.equal(bridge.isUncapped(), false);
    bridge.dispose();
    assert.equal(mockWin.__ftUncappedBridge, undefined);
  });

  it('V1090-6: 实时材质热更新 + 像素级 Roughness→SSR 透传 + FtInspectorPanel 与视图菜单完整性', async () => {
    const { createMaterialArrayRegistry } = await import('../foundation/virtual-mesh/MaterialArrayRegistry.js');
    const { createFtInspectorPanel } = await import('../editor/FtInspectorPanel.js');

    const reg = createMaterialArrayRegistry({
      materials: [{ name: '大峡谷红岩地表', albedo: [0.84, 0.54, 0.36], roughness: 0.86, metallic: 0.0, ao: 0.9, dust: 0.1 }],
    });
    assert.equal(reg.getMaterialSnapshot(0).roughness, 0.86);
    assert.equal(reg.updateMaterial(0, { roughness: 0.06, metallic: 0.12, dust: 0.0 }), true);
    assert.equal(reg.getMaterialSnapshot(0).roughness, 0.06);
    assert.ok(Math.abs(reg.packFloat32()[3] - 0.06) < 1e-5, '打包 GPU 材质缓冲应立即反映 roughness=0.06');
    assert.equal(reg.resetMaterial(0), true);
    assert.equal(reg.getMaterialSnapshot(0).roughness, 0.86);

    const insp = createFtInspectorPanel({ container: null, initiallyOpen: false });
    assert.equal(insp.isOpen, false);
    insp.open();
    assert.equal(insp.isOpen, true);
    insp.setSelection({ kind: 'mesh', id: 0, label: 'Terrain', materialId: 0, position: [0, 0, -70], rotationDeg: [0, 0, 0], scale: [1, 1, 1] });
    assert.equal(insp.getSelection()?.label, 'Terrain');
    insp.close();
    insp.dispose();

    // 源码红线与契约核验：Resolve <=450L、Renderer <=600L、Inspector <=360L，且 HDR.a 粗糙度直通 SSR
    const resolveSrc = readFileSync(resolve(rootDir, 'foundation/virtual-mesh/WebGpuTileMaterialResolve.js'), 'utf8');
    const rendererSrc = readFileSync(resolve(rootDir, 'foundation/virtual-mesh/WebGpuVirtualMeshRenderer.js'), 'utf8');
    const ssrSrc = readFileSync(resolve(rootDir, 'foundation/reflections/WebGpuHiZSsrPass.js'), 'utf8');
    const inspSrc = readFileSync(resolve(rootDir, 'editor/FtInspectorPanel.js'), 'utf8');
    assert.ok(resolveSrc.split(/\r?\n/).length <= 450, 'WebGpuTileMaterialResolve.js <=450L');
    assert.ok(rendererSrc.split(/\r?\n/).length <= 600, 'WebGpuVirtualMeshRenderer.js <=600L');
    assert.ok(inspSrc.split(/\r?\n/).length <= 360, 'FtInspectorPanel.js <=360L');
    assert.match(resolveSrc, /textureStore\(hdrOutTex, coord, vec4<f32>\(color, rough\)\)/);
    assert.match(ssrSrc, /let surfRough = clamp\(baseSample\.a/);
  });
});
