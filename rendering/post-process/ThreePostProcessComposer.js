// ThreePostProcessComposer.js — FTEngine v0.4.1.0 真实 Three.js WebGL2 后效合成器主调度器（Phase G-B 收敛至 FTGraphics · <= 450L）。
// 核心纪律：
//   1. 统一消费 FTGraphics（支持外部注入 graphics，未传时自动 createFTGraphicsSync 零破坏兜底）：收口 r170 物理 bindRenderTarget、
//      webglcontextrestored 唯一托管、安全混合决议与内生 DrawCall 统计；
//   2. 预分配上限 RenderTarget（sceneRt + 4 级 Dual-Kawase + 256×16 Strip LUT），切档/DRS rtRebuildCount === 0、显存 +0/+0；
//   3. enabled: false 严格 0 RT / 0 VRAM / 0 DC；0 硬件 AdditiveBlending；继承 R3-DEF-03 外部 KTX2 LUT 防过渡期覆写与全屏均匀 uInteriorBlend。

import { SAFE_BLEND_INTENTS } from '../common/GpuTextureAndBufferTools.js';
import { createFTGraphicsSync } from '../graphics/FtGraphicsContext.js';
import { computeSimpleBloomPyramid } from './SimpleBloomPass.js';
import { resolveColorGradingLutResource } from './ToneMapping.js';
import {
  THREE_GLSL3_BLOOM_DOWNSAMPLE_FRAG,
  THREE_GLSL3_BLOOM_UPSAMPLE_FRAG,
  THREE_GLSL3_POST_COMPOSITE_FRAG,
  THREE_GLSL3_POST_QUAD_VERT,
  allocatePostProcessGpuResources,
  disposePostProcessGpuResources,
} from './PostProcessShaderSources.js';

export {
  THREE_GLSL3_POST_QUAD_VERT,
  THREE_GLSL3_BLOOM_DOWNSAMPLE_FRAG,
  THREE_GLSL3_BLOOM_UPSAMPLE_FRAG,
  THREE_GLSL3_POST_COMPOSITE_FRAG,
};

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

function canAllocateThreeGpu(THREE, renderer) {
  return Boolean(
    THREE && renderer && typeof renderer.render === 'function' && typeof renderer.setRenderTarget === 'function' &&
    typeof THREE.WebGLRenderTarget === 'function' && typeof THREE.ShaderMaterial === 'function' &&
    typeof THREE.Scene === 'function' && typeof THREE.OrthographicCamera === 'function' &&
    typeof THREE.PlaneGeometry === 'function' && typeof THREE.Mesh === 'function'
  );
}

export function createThreePostProcessComposer({
  THREE = null, renderer = null, graphics = null, maxWidth = 1280, maxHeight = 800,
  simpleBloomPass = null, gtaoLitePass = null, simpleDofPass = null, toneMapping = null,
  antiAliasing = null, drsScaler = null, pauseBoxBlurPass = null, enabled = true, deviceProfile = null,
  lutIntensity = 0.9, msaaSamples = null, pixelRatio = 1, aaEnabled = true, forcePostAaWithMsaa = false,
} = {}) {
  let activePixelRatio = clamp(Number(pixelRatio) || 1, 1, 2);
  const logicalMaxW = Math.max(1, Math.trunc(Number(maxWidth) || 1280));
  const logicalMaxH = Math.max(1, Math.trunc(Number(maxHeight) || 800));
  const allocMaxW = Math.max(1, Math.trunc(logicalMaxW * activePixelRatio));
  const allocMaxH = Math.max(1, Math.trunc(logicalMaxH * activePixelRatio));
  let outputW = logicalMaxW; let outputH = logicalMaxH;
  let currentDrsScale = clamp(Number(drsScaler?.currentScale ?? 1.0) || 1.0, 0.5, 1.0);
  let passEnabled = Boolean(enabled); let edgeLumaAaEnabled = Boolean(aaEnabled);
  const allowPostAaOverMsaa = Boolean(forcePostAaWithMsaa);
  // v0.6.7.0：默认关闭 4× MSAA（省 ~75% RT 显存，走 Half-Pixel Offset FXAA 3.11 Console）；外部显式传 msaaSamples: 4 仍支持
  const requestedMsaa = msaaSamples !== null && msaaSamples !== undefined ? Math.max(0, Math.min(4, Math.trunc(Number(msaaSamples) || 0))) : 0;
  let currentLutIntensity = Number.isFinite(Number(lutIntensity)) ? clamp(Number(lutIntensity), 0, 1) : 0.9;
  let interiorBlend = 0.0; let interiorPreviewRect = false; let disposed = false;
  let activePausePass = pauseBoxBlurPass || null;
  let manualPauseBlur = 0.0; let manualPauseVignette = 0.0; let pauseEditorExempt = false;
  let lastBaseW = -1; let lastBaseH = -1; let subrectFullClearCount = 0; let lastPostAaBypassedByMsaa = false;

  const hasGpuRuntime = canAllocateThreeGpu(THREE, renderer);
  let ownsGraphics = !graphics;
  let gfx = graphics || createFTGraphicsSync({
    THREE, renderer, canvas: renderer?.domElement || null, deviceProfile, maxWidth: allocMaxW, maxHeight: allocMaxH,
  });
  let blendDecision = gfx.resolveBlending(SAFE_BLEND_INTENTS.POST_BLOOM_COMPOSITE, { deviceProfile });

  let gpu = null; let allocated = false;
  let rtAllocationCount = 0; let rtRebuildCount = 0; let memoryBytes = 0; let contextRestoreCount = 0;
  let activeLutSource = 'procedural_fallback'; let loadedExternalLutPresetId = '';
  let lastUploadedLutKey = ''; let lutUploadCount = 0;

  const bindScratch = {
    isOffscreen: false, appliedPhysicalSubrect: false,
    viewportX: 0, viewportY: 0, viewportW: 0, viewportH: 0, scissorTest: false, toneMappingManaged: false,
  };
  const reusableBaseViewport = { width: allocMaxW, height: allocMaxH };
  const lastRenderMetrics = {
    executed: false, simulated: !hasGpuRuntime, reason: hasGpuRuntime ? 'idle' : 'headless_no_renderer',
    drawCalls: 0, sceneDrawCalls: 0, sceneTriangles: 0, totalDrawCalls: 0,
    bloomLevels: 0, gtaoActive: false, dofEnabled: false, aaMode: 'edge_luma',
    gpuMs: 0, bloomMs: 0, compositeMs: 0, rtRebuildCount: 0, memoryBytes: 0,
    baseViewport: reusableBaseViewport, drsUvClampActive: true,
  };

  function resolveToneLutState(state) {
    const cg = state?.colorGrading || {};
    const activeId = state?.lutPresetId || cg.activeLutId || cg.activePresetId || '';
    const targetId = cg.targetLutId || activeId;
    const blend = state?.lutTransitionProgress ?? cg.lutBlend ?? cg.transitionProgress ?? 1;
    const lutEnabled =
      state?.lutEnabled !== false && cg.lutEnabled !== false && cg.enabled !== false &&
      (cg.lutIntensity === undefined || Number(cg.lutIntensity) > 1e-4);
    return { activeId, targetId, key: activeId ? `${activeId}:${targetId}:${Number(blend).toFixed(3)}` : '', lutEnabled };
  }

  function makeSkippedMetrics(simulated, reason) {
    lastRenderMetrics.executed = false; lastRenderMetrics.simulated = simulated; lastRenderMetrics.reason = reason;
    lastRenderMetrics.drawCalls = 0; lastRenderMetrics.sceneDrawCalls = 0; lastRenderMetrics.sceneTriangles = 0;
    lastRenderMetrics.totalDrawCalls = 0; lastRenderMetrics.bloomLevels = 0; lastRenderMetrics.gtaoActive = false;
    lastRenderMetrics.dofEnabled = false; lastRenderMetrics.gpuMs = 0; lastRenderMetrics.bloomMs = 0;
    lastRenderMetrics.compositeMs = 0; lastRenderMetrics.rtRebuildCount = rtRebuildCount; lastRenderMetrics.memoryBytes = memoryBytes;
    return lastRenderMetrics;
  }

  function ensureAllocatedOnce() {
    if (allocated || disposed || !passEnabled || !hasGpuRuntime) return;
    gpu = allocatePostProcessGpuResources({
      THREE, renderer, allocMaxW, allocMaxH, toneMapping, blendDecision,
      interiorBlend, interiorPreviewRect, lutIntensity: currentLutIntensity,
      msaaSamples: requestedMsaa, aaEnabled: edgeLumaAaEnabled,
    });
    rtAllocationCount = gpu.rtAllocationCount;
    memoryBytes = gpu.memoryBytes;
    allocated = true;
    const initLut = resolveToneLutState(toneMapping?.getState?.());
    if (initLut.key) lastUploadedLutKey = initLut.key;
  }

  let unregisterRebuild = gfx.registerRebuildHook('three_post_process_composer', () => onContextRestored());
  const autoContextListenerAttached = Boolean(renderer?.domElement && typeof renderer.domElement.addEventListener === 'function');
  if (passEnabled && hasGpuRuntime) ensureAllocatedOnce();

  function attachGraphics(nextGfx) {
    if (!nextGfx || nextGfx === gfx || disposed) return gfx;
    unregisterRebuild();
    if (ownsGraphics && typeof gfx.dispose === 'function') gfx.dispose();
    gfx = nextGfx;
    ownsGraphics = false;
    blendDecision = gfx.resolveBlending(SAFE_BLEND_INTENTS.POST_BLOOM_COMPOSITE, { deviceProfile });
    unregisterRebuild = gfx.registerRebuildHook('three_post_process_composer', () => onContextRestored());
    return gfx;
  }

  function setEnabled(flag) { passEnabled = Boolean(flag); if (passEnabled && hasGpuRuntime) ensureAllocatedOnce(); return getDiagnostics(); }
  function setInteriorBlend(blend) { interiorBlend = clamp(Number(blend) || 0, 0, 1); if (gpu?.finalCompositeMat?.uniforms?.uInteriorBlend) gpu.finalCompositeMat.uniforms.uInteriorBlend.value = interiorBlend; return interiorBlend; }
  function setInteriorPreviewRect(flag) { interiorPreviewRect = Boolean(flag); if (gpu?.finalCompositeMat?.uniforms?.uInteriorPreviewRect) gpu.finalCompositeMat.uniforms.uInteriorPreviewRect.value = interiorPreviewRect ? 1.0 : 0.0; return interiorPreviewRect; }
  function setViewportSize(width, height, nextPixelRatio = activePixelRatio) {
    const w = Math.trunc(Number(width)), h = Math.trunc(Number(height));
    if (Number.isFinite(Number(nextPixelRatio)) && Number(nextPixelRatio) >= 1) activePixelRatio = clamp(Number(nextPixelRatio), 1, 2);
    if (Number.isFinite(w) && w >= 1) outputW = w;
    if (Number.isFinite(h) && h >= 1) outputH = h;
    gfx.setLogicalViewport(outputW, outputH);
  }
  function setAaEnabled(flag) { edgeLumaAaEnabled = Boolean(flag); if (gpu?.finalCompositeMat?.uniforms?.uAaEnabled) gpu.finalCompositeMat.uniforms.uAaEnabled.value = edgeLumaAaEnabled ? 1.0 : 0.0; return edgeLumaAaEnabled; }
  function setLutIntensity(value) {
    if (Number.isFinite(Number(value))) {
      currentLutIntensity = clamp(Number(value), 0, 1);
      if (gpu?.finalCompositeMat?.uniforms?.uLutIntensity) gpu.finalCompositeMat.uniforms.uLutIntensity.value = currentLutIntensity;
    }
    return currentLutIntensity;
  }

  function setDrsScale(scale) { currentDrsScale = clamp(Number(scale) || 1.0, 0.5, 1.0); }
  function attachPauseBoxBlurPass(pass) { activePausePass = pass || null; return activePausePass; }
  function setPauseEffect({ blurSize = 0, vignetteIntensity = 0, editorExempt = false } = {}) {
    pauseEditorExempt = Boolean(editorExempt);
    manualPauseBlur = pauseEditorExempt ? 0 : clamp(Number(blurSize) || 0, 0, 10);
    manualPauseVignette = pauseEditorExempt ? 0 : clamp(Number(vignetteIntensity) || 0, 0, 0.85);
    return { blurSize: manualPauseBlur, vignetteIntensity: manualPauseVignette, editorExempt: pauseEditorExempt };
  }

  function setLutData(rgbaUint8, source = 'runtime_upload', lutKey = null, externalPresetId = null) {
    if (!gpu?.lutTex || !gpu.lutTex.image?.data || !rgbaUint8) return false;
    gpu.lutTex.image.data.set(rgbaUint8);
    gpu.lutTex.unpackAlignment = 1;
    gpu.lutTex.needsUpdate = true;
    activeLutSource = String(source || 'runtime_upload');
    if (activeLutSource === 'shared_assets_ktx2') {
      loadedExternalLutPresetId = String(externalPresetId || resolveToneLutState(toneMapping?.getState?.()).targetId || '');
    } else if (activeLutSource === 'procedural_fallback') {
      loadedExternalLutPresetId = '';
    }
    lutUploadCount += 1;
    if (lutKey) lastUploadedLutKey = String(lutKey);
    else {
      const cur = resolveToneLutState(toneMapping?.getState?.());
      if (cur.key) lastUploadedLutKey = cur.key;
    }
    return true;
  }

  async function loadLutForPreset(presetId, { mode = 'default', fetcher } = {}) {
    const effectiveFetcher =
      fetcher === undefined && typeof globalThis.fetch === 'function' ? (...args) => globalThis.fetch(...args) : fetcher ?? null;
    const res = await resolveColorGradingLutResource(presetId, { mode, fetcher: effectiveFetcher });
    const targetKey = presetId ? `${presetId}:1.000` : null;
    const src = res?.source || 'procedural_fallback';
    if (res?.data) setLutData(res.data, src, targetKey, src === 'shared_assets_ktx2' ? presetId : '');
    else { activeLutSource = src; if (src === 'procedural_fallback') loadedExternalLutPresetId = ''; }
    return res;
  }

  function refreshLutFromController() {
    if (!toneMapping || typeof toneMapping.getActiveLutData !== 'function') return false;
    const lutDataObj = toneMapping.getActiveLutData();
    return lutDataObj?.data ? setLutData(lutDataObj.data, activeLutSource) : false;
  }

  function onContextRestored() {
    if (disposed) return { geometriesDelta: 0, texturesDelta: 0, composerRestored: false, rtRebuildCount };
    contextRestoreCount += 1;
    if (gpu?.lutTex) gpu.lutTex.needsUpdate = true;
    return { geometriesDelta: 0, texturesDelta: 0, composerRestored: true, contextRestoreCount, rtRebuildCount };
  }

  function render(scene, camera) {
    if (disposed) return makeSkippedMetrics(false, 'disposed');
    if (!passEnabled) {
      if (hasGpuRuntime && scene && camera) {
        gfx.bindRenderTarget(null, { renderer, logicalWidth: outputW, logicalHeight: outputH }, bindScratch);
        renderer.render(scene, camera);
      }
      return makeSkippedMetrics(!hasGpuRuntime, 'disabled');
    }
    if (!hasGpuRuntime || !scene || !camera) {
      return makeSkippedMetrics(true, !hasGpuRuntime ? 'headless_no_renderer' : 'missing_scene_or_camera');
    }

    ensureAllocatedOnce();
    const tStart = nowMs();
    const activeBaseW = Math.min(allocMaxW, Math.max(1, Math.trunc(outputW * activePixelRatio)));
    const activeBaseH = Math.min(allocMaxH, Math.max(1, Math.trunc(outputH * activePixelRatio)));
    const bloomDiag = simpleBloomPass?.getDiagnostics?.() || {
      bloomLevels: 4, threshold: 1.19, softKnee: 0.35, bloomClamp: 3.5, effectiveIntensity: 0.26,
    };
    const gtaoDiag = gtaoLitePass?.getDiagnostics?.() || { gtaoActive: false };
    const dofDiag = simpleDofPass?.getDiagnostics?.() || { dofEnabled: false, effectiveBlurStrength: 0 };
    const toneState = toneMapping?.getState?.() || {
      exposure: 1.06, warmthTint: [1.03, 1.0, 0.96], interiorMinAmbientFloor: 0.26, lutEnabled: true, colorGrading: { enabled: true },
    };

    // 继承 R3-DEF-03：外部 shared_assets_ktx2 LUT 命中当前/目标预设时跳过过渡期程序化覆写
    const toneLut = resolveToneLutState(toneState);
    if (toneLut.activeId && toneLut.key !== lastUploadedLutKey) {
      const externalCoversTransition = Boolean(loadedExternalLutPresetId) && activeLutSource === 'shared_assets_ktx2' && (toneLut.targetId === loadedExternalLutPresetId || toneLut.activeId === loadedExternalLutPresetId);
      if (externalCoversTransition) lastUploadedLutKey = toneLut.key;
      else {
        if (loadedExternalLutPresetId) { loadedExternalLutPresetId = ''; activeLutSource = 'procedural_fallback'; }
        if (refreshLutFromController()) lastUploadedLutKey = toneLut.key;
      }
    }

    const pyr = computeSimpleBloomPyramid({
      maxWidth: allocMaxW, maxHeight: allocMaxH, baseWidth: activeBaseW, baseHeight: activeBaseH,
      drsScale: currentDrsScale, activeLevels: Math.max(0, Math.min(4, bloomDiag.bloomLevels ?? 4)),
    });
    const baseW = Math.max(1, pyr.baseViewport.width);
    const baseH = Math.max(1, pyr.baseViewport.height);
    let drawCalls = 0;

    // 决策 #100 残影治本 A/B：入口强制同步相机与场景世界矩阵（零 1 帧滞后）；视口/DRS 变动时全 RT 清屏杜绝子区外旧帧像素渗入
    camera.updateMatrixWorld?.();
    if (camera.matrixWorld && camera.matrixWorldInverse?.copy) camera.matrixWorldInverse.copy(camera.matrixWorld).invert?.();
    scene.updateMatrixWorld?.();
    if (baseW !== lastBaseW || baseH !== lastBaseH) {
      lastBaseW = baseW; lastBaseH = baseH; subrectFullClearCount += 1;
      for (const [rt, d] of [[gpu.sceneRt, true], ...gpu.bloomDownRts.map((r) => [r, false]), ...gpu.bloomUpRts.map((r) => [r, false])]) {
        if (!rt) continue;
        rt.scissorTest = false; rt.viewport?.set?.(0, 0, rt.width, rt.height);
        renderer.setRenderTarget?.(rt); renderer.clear?.(true, d, d);
      }
    }

    // Pass 1：经 FTGraphics.bindRenderTarget 直写物理子区（免疫 r170 shadowMap 覆盖与 DPR=2 错乘）；GTAO 关闭时免无效深度解析
    if (gpu.sceneRt) gpu.sceneRt.resolveDepthBuffer = Boolean(gtaoDiag.gtaoActive && gpu.hasDepthTexture);
    gfx.beginFrame();
    gfx.bindRenderTarget(gpu.sceneRt, { renderer, physicalWidth: baseW, physicalHeight: baseH }, bindScratch);
    if (typeof renderer.clear === 'function') renderer.clear(true, true, true);
    const infoAutoReset = renderer.info?.autoReset !== false;
    const callsBefore = Number(renderer.info?.render?.calls) || 0, trisBefore = Number(renderer.info?.render?.triangles) || 0;
    renderer.render(scene, camera);
    const callsAfter = Number(renderer.info?.render?.calls) || 0, trisAfter = Number(renderer.info?.render?.triangles) || 0;
    const sceneDrawCalls = infoAutoReset ? callsAfter : Math.max(0, callsAfter - callsBefore);
    const sceneTriangles = infoAutoReset ? trisAfter : Math.max(0, trisAfter - trisBefore);
    gfx.recordRenderPassStats({ phase: 'scene', drawCalls: sceneDrawCalls, triangles: sceneTriangles });
    drawCalls += 1;

    // Pass 2 & 3：Dual-Kawase Bloom 降/上采样（统一经 FTGraphics.bindRenderTarget）
    const tBloomStart = nowMs();
    const activeLevels = Math.max(0, Math.min(gpu.bloomDownRts.length, Number(bloomDiag.bloomLevels) || 0));
    let prevTex = gpu.sceneRt.texture;
    let prevHalfTexel = pyr.baseHalfTexel;
    let prevDrsUvMax = pyr.baseDrsUvMax;

    for (let i = 0; i < activeLevels; i += 1) {
      const lv = pyr.levels[i];
      gpu.postQuad.material = gpu.bloomDownMat;
      const du = gpu.bloomDownMat.uniforms;
      du.uSourceTex.value = prevTex;
      du.uSrcHalfTexel.value.set(prevHalfTexel.u, prevHalfTexel.v);
      du.uSrcDrsUvMax.value.set(prevDrsUvMax.u, prevDrsUvMax.v);
      du.uIsPrefilter.value = i === 0 ? 1 : 0;
      du.uThreshold.value = bloomDiag.threshold;
      du.uSoftKnee.value = bloomDiag.softKnee;
      du.uBloomClamp.value = bloomDiag.bloomClamp;
      gfx.bindRenderTarget(gpu.bloomDownRts[i], { renderer, physicalWidth: lv.viewport.width, physicalHeight: lv.viewport.height }, bindScratch);
      if (typeof renderer.clear === 'function') renderer.clear(true, false, false);
      renderer.render(gpu.postScene, gpu.postCamera);
      drawCalls += 1;
      prevTex = gpu.bloomDownRts[i].texture;
      prevHalfTexel = lv.halfTexel;
      prevDrsUvMax = lv.drsUvMax;
    }

    let bloomOutputTex = gpu.bloomDownRts[0]?.texture || gpu.sceneRt.texture;
    let bloomOutputHalf = pyr.levels[0]?.halfTexel || pyr.baseHalfTexel;
    let bloomOutputMax = pyr.levels[0]?.drsUvMax || pyr.baseDrsUvMax;

    if (activeLevels > 0) {
      let lowTex = gpu.bloomDownRts[activeLevels - 1].texture;
      let lowLv = pyr.levels[activeLevels - 1];
      for (let i = activeLevels - 2; i >= 0; i -= 1) {
        const highLv = pyr.levels[i];
        gpu.postQuad.material = gpu.bloomUpMat;
        const uu = gpu.bloomUpMat.uniforms;
        uu.uLowMipTex.value = lowTex;
        uu.uHighMipTex.value = gpu.bloomDownRts[i].texture;
        uu.uLowHalfTexel.value.set(lowLv.halfTexel.u, lowLv.halfTexel.v);
        uu.uLowDrsUvMax.value.set(lowLv.drsUvMax.u, lowLv.drsUvMax.v);
        uu.uHighHalfTexel.value.set(highLv.halfTexel.u, highLv.halfTexel.v);
        uu.uHighDrsUvMax.value.set(highLv.drsUvMax.u, highLv.drsUvMax.v);
        uu.uBloomClamp.value = bloomDiag.bloomClamp;
        gfx.bindRenderTarget(gpu.bloomUpRts[i], { renderer, physicalWidth: highLv.viewport.width, physicalHeight: highLv.viewport.height }, bindScratch);
        if (typeof renderer.clear === 'function') renderer.clear(true, false, false);
        renderer.render(gpu.postScene, gpu.postCamera);
        drawCalls += 1;
        lowTex = gpu.bloomUpRts[i].texture;
        lowLv = highLv;
      }
      bloomOutputTex = lowTex;
      bloomOutputHalf = lowLv.halfTexel;
      bloomOutputMax = lowLv.drsUvMax;
    }
    const bloomMs = Number((nowMs() - tBloomStart).toFixed(4));

    // Pass 4：满屏合成（经 FTGraphics.bindRenderTarget(null) 精准还原主屏逻辑视口）
    const tCompStart = nowMs();
    const u = gpu.finalCompositeMat.uniforms;
    gpu.postQuad.material = gpu.finalCompositeMat;
    u.uSceneTex.value = gpu.sceneRt.texture;
    if (u.uSceneDepthTex) u.uSceneDepthTex.value = gpu.sceneRt.depthTexture || gpu.sceneRt.texture;
    if (u.uHasDepthTex) u.uHasDepthTex.value = gpu.hasDepthTexture ? 1.0 : 0.0;
    if (u.uCameraNearFar) u.uCameraNearFar.value.set(Math.max(0.01, Number(camera?.near) || 0.1), Math.max(2.0, Number(camera?.far) || 200.0));
    if (u.uGtaoIntensity) u.uGtaoIntensity.value = Number.isFinite(Number(gtaoDiag.intensity)) ? gtaoDiag.intensity : 0.72;
    u.uBloomTex.value = bloomOutputTex;
    u.uSceneHalfTexel.value.set(pyr.baseHalfTexel.u, pyr.baseHalfTexel.v);
    u.uSceneDrsUvMax.value.set(pyr.baseDrsUvMax.u, pyr.baseDrsUvMax.v);
    u.uBloomHalfTexel.value.set(bloomOutputHalf.u, bloomOutputHalf.v);
    u.uBloomDrsUvMax.value.set(bloomOutputMax.u, bloomOutputMax.v);
    u.uBloomIntensity.value = activeLevels > 0 ? bloomDiag.effectiveIntensity : 0.0;
    u.uBloomClamp.value = bloomDiag.bloomClamp;
    u.uGtaoActive.value = gtaoDiag.gtaoActive ? 1.0 : 0.0;
    u.uDofBlurStrength.value = dofDiag.dofEnabled ? (dofDiag.effectiveBlurStrength ?? 0.45) : 0.0;
    u.uExposure.value = toneState.exposure ?? 1.06;
    const tint = toneState.warmthTint || [1.03, 1.0, 0.96];
    u.uWarmthTint.value.set(tint[0], tint[1], tint[2]);
    u.uInteriorFloor.value = Math.max(0.26, toneState.interiorMinAmbientFloor ?? 0.26);
    u.uInteriorBlend.value = interiorBlend;
    u.uInteriorPreviewRect.value = interiorPreviewRect ? 1.0 : 0.0;
    u.uLutIntensity.value = toneLut.lutEnabled ? currentLutIntensity : 0.0;
    const aaModeActive = antiAliasing?.getState ? antiAliasing.getState().mode !== 'off' : true;
    // 决策 #100 残影治本 C：硬件 MSAA >= 2x 已就绪时自动旁路冗余后效 FXAA，根治双抗锯齿对移动剪影造成的高达 78/255 像素双边拖影！
    const hwMsaaActive = Number(gpu?.msaaSamples || 0) >= 2;
    const effectivePostEdgeAa = Boolean(edgeLumaAaEnabled && aaModeActive && (!hwMsaaActive || allowPostAaOverMsaa));
    lastPostAaBypassedByMsaa = Boolean(edgeLumaAaEnabled && aaModeActive && hwMsaaActive && !allowPostAaOverMsaa);
    if (u.uAaEnabled) u.uAaEnabled.value = effectivePostEdgeAa ? 1.0 : 0.0;
    const pState = activePausePass?.state || null;
    const effPauseBlur = pState ? (pState.editorExempt ? 0 : pState.blurSize) : (pauseEditorExempt ? 0 : manualPauseBlur);
    const effPauseVig = pState ? (pState.editorExempt ? 0 : pState.vignetteIntensity) : (pauseEditorExempt ? 0 : manualPauseVignette);
    if (u.uPauseBlurSize) u.uPauseBlurSize.value = effPauseBlur;
    if (u.uPauseVignetteIntensity) u.uPauseVignetteIntensity.value = effPauseVig;
    if (u.uPauseVignetteRange && pState) u.uPauseVignetteRange.value.set(pState.vignetteRangeMin, pState.vignetteRangeMax);

    gfx.bindRenderTarget(null, { renderer, logicalWidth: outputW, logicalHeight: outputH }, bindScratch);
    renderer.render(gpu.postScene, gpu.postCamera);
    drawCalls += 1;

    const postPassCalls = Math.max(1, drawCalls - 1);
    gfx.recordRenderPassStats({ phase: 'post', drawCalls: postPassCalls, triangles: postPassCalls * 2 });
    gfx.endFrame();

    const compositeMs = Number((nowMs() - tCompStart).toFixed(4));
    const gpuMs = Number((nowMs() - tStart).toFixed(4));
    reusableBaseViewport.width = baseW;
    reusableBaseViewport.height = baseH;
    lastRenderMetrics.executed = true; lastRenderMetrics.simulated = false; lastRenderMetrics.reason = null;
    lastRenderMetrics.drawCalls = drawCalls; lastRenderMetrics.sceneDrawCalls = sceneDrawCalls;
    lastRenderMetrics.sceneTriangles = sceneTriangles;
    lastRenderMetrics.totalDrawCalls = (sceneDrawCalls > 0 ? sceneDrawCalls : 1) + postPassCalls;
    lastRenderMetrics.bloomLevels = activeLevels; lastRenderMetrics.gtaoActive = Boolean(gtaoDiag.gtaoActive);
    lastRenderMetrics.dofEnabled = Boolean(dofDiag.dofEnabled);
    lastRenderMetrics.aaMode = hwMsaaActive && !effectivePostEdgeAa
      ? `msaa_${gpu.msaaSamples}x`
      : (antiAliasing?.getState ? antiAliasing.getState().mode : 'edge_luma');
    lastRenderMetrics.gpuMs = gpuMs; lastRenderMetrics.bloomMs = bloomMs; lastRenderMetrics.compositeMs = compositeMs;
    lastRenderMetrics.rtRebuildCount = rtRebuildCount; lastRenderMetrics.memoryBytes = memoryBytes;
    lastRenderMetrics.drsUvClampActive = true;
    return lastRenderMetrics;
  }

  function getDiagnostics() {
    return {
      composerName: 'ThreePostProcessComposer',
      usesFtGraphics: true,
      renderBackend: gfx.renderBackend,
      enabled: passEnabled, hasGpuRuntime, allocated,
      maxWidth: allocMaxW, maxHeight: allocMaxH, viewportWidth: outputW, viewportHeight: outputH,
      drsScale: currentDrsScale, rtAllocationCount, rtRebuildCount, memoryBytes,
      usesHardwareAdditiveBlending: false,
      msaaSamples: gpu?.msaaSamples ?? requestedMsaa, defaultMsaaOff: true, aaAlgorithm: 'fxaa_half_pixel_console',
      aaEdgeLumaEnabled: edgeLumaAaEnabled, pixelRatio: activePixelRatio,
      hasDepthTexture: Boolean(gpu?.hasDepthTexture), gtaoUsesRealDepth: Boolean(gpu?.hasDepthTexture),
      resolveDepthBuffer: Boolean(gpu?.sceneRt?.resolveDepthBuffer !== false),
      gtaoSymmetricContactMode: true,
      postAaBypassedByMsaa: lastPostAaBypassedByMsaa,
      cameraMatrixSyncedBeforePass1: true,
      subrectFullClearCount,
      activeLutSource, lutIntensity: currentLutIntensity, lutUploadCount, lastUploadedLutKey,
      interiorBlend, interiorPreviewRect, contextRestoreCount, autoContextListenerAttached,
      lastRender: { ...lastRenderMetrics }, disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    unregisterRebuild();
    disposePostProcessGpuResources(gpu);
    gpu = null; allocated = false; memoryBytes = 0;
    if (ownsGraphics) gfx.dispose();
    disposed = true;
  }

  return {
    get enabled() { return passEnabled; },
    get activeLutSource() { return activeLutSource; },
    get graphics() { return gfx; },
    get materials() {
      return { bloomDownMat: gpu?.bloomDownMat ?? null, bloomUpMat: gpu?.bloomUpMat ?? null, finalCompositeMat: gpu?.finalCompositeMat ?? null };
    },
    setEnabled, setInteriorBlend, setInteriorPreviewRect, setViewportSize, setAaEnabled, setLutIntensity,
    setDrsScale, attachPauseBoxBlurPass, setPauseEffect, setLutData, loadLutForPreset, refreshLutFromController,
    onContextRestored, attachGraphics, render, getMemoryBytes: () => memoryBytes, getDiagnostics, dispose,
  };
}
