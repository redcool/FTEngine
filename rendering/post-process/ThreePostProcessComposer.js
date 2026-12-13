// ThreePostProcessComposer.js — FTEngine v0.3.4.0 真实 Three.js WebGL2 后效合成器主调度器（SPEC-ENG-KISS-001 <= 500L）。
// 核心纪律：
//   1. 一次性预分配上限 RenderTarget（sceneRt + 4 级 Dual-Kawase + 256×16 Strip LUT），Low↔Ultra 与 DRS 切档 rtRebuildCount === 0、显存 +0/+0；
//   2. enabled: false 时严格 0 RT / 0 VRAM / 0 DC（支持 setEnabled(true) 惰性一次性分配）；
//   3. 严禁硬件 THREE.AdditiveBlending：片元显式 col + bloom * intensity 合成；
//   4. 奇数视口（292×633）强制每级 gl.viewport >= 1px 与 DRS UV Clamp 零黑边；全屏均匀 uInteriorBlend 室内底光护航；
//   5. 无头 Node 诚实返回 { executed: false, simulated: true, reason: 'headless_no_renderer' }，绝不伪造真 GPU 执行。

import { SAFE_BLEND_INTENTS, resolveSafeBlendingMode } from '../common/GpuTextureAndBufferTools.js';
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
  THREE_GLSL3_POST_QUAD_VERT, THREE_GLSL3_BLOOM_DOWNSAMPLE_FRAG,
  THREE_GLSL3_BLOOM_UPSAMPLE_FRAG, THREE_GLSL3_POST_COMPOSITE_FRAG,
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

/**
 * 创建真实 Three.js WebGL2 后效合成器（预分配上限 RT、0 重建、0 硬件 AdditiveBlending、奇数视口防黑边）。
 */
export function createThreePostProcessComposer({
  THREE = null,
  renderer = null,
  maxWidth = 1280,
  maxHeight = 800,
  simpleBloomPass = null,
  gtaoLitePass = null,
  simpleDofPass = null,
  toneMapping = null,
  antiAliasing = null,
  drsScaler = null,
  enabled = true,
  deviceProfile = null,
  lutIntensity = 0.9,
} = {}) {
  const allocMaxW = Math.max(1, Math.trunc(Number(maxWidth) || 1280));
  const allocMaxH = Math.max(1, Math.trunc(Number(maxHeight) || 800));
  // R1-DEF-02：输出逻辑视口 outputW/H 与内部 RT 包络 allocMaxW/H 彻底解耦，确保 390×844 竖屏与 1920×1080 满屏 0 黑边且 rtRebuildCount===0
  let outputW = allocMaxW;
  let outputH = allocMaxH;
  let currentDrsScale = clamp(Number(drsScaler?.currentScale ?? 1.0) || 1.0, 0.5, 1.0);
  let passEnabled = Boolean(enabled);
  let currentLutIntensity = Number.isFinite(Number(lutIntensity)) ? clamp(Number(lutIntensity), 0, 1) : 0.9;
  let interiorBlend = 0.0;
  let interiorPreviewRect = false;
  let disposed = false;

  const hasGpuRuntime = canAllocateThreeGpu(THREE, renderer);
  const blendDecision = resolveSafeBlendingMode(THREE, SAFE_BLEND_INTENTS.POST_BLOOM_COMPOSITE, deviceProfile);

  let gpu = null;
  let allocated = false;
  let rtAllocationCount = 0;
  let rtRebuildCount = 0;
  let memoryBytes = 0;
  let contextRestoreCount = 0;
  let activeLutSource = 'procedural_fallback';
  let loadedExternalLutPresetId = '';
  let lastUploadedLutKey = '';
  let lutUploadCount = 0;

  // R1-DEF-19 / R2-DEF-02：预分配 lastRenderMetrics 与 baseViewport 槽位，稳态 render() 严格 0 新对象分配
  const reusableBaseViewport = { width: allocMaxW, height: allocMaxH };
  const lastRenderMetrics = {
    executed: false,
    simulated: !hasGpuRuntime,
    reason: hasGpuRuntime ? 'idle' : 'headless_no_renderer',
    drawCalls: 0,
    sceneDrawCalls: 0,
    sceneTriangles: 0,
    totalDrawCalls: 0,
    bloomLevels: 0,
    gtaoActive: false,
    dofEnabled: false,
    aaMode: 'edge_luma',
    gpuMs: 0,
    bloomMs: 0,
    compositeMs: 0,
    rtRebuildCount: 0,
    memoryBytes: 0,
    baseViewport: reusableBaseViewport,
    drsUvClampActive: true,
  };

  function resolveToneLutState(state) {
    const cg = state?.colorGrading || {};
    const activeId = state?.lutPresetId || cg.activeLutId || cg.activePresetId || '';
    const targetId = cg.targetLutId || activeId;
    const blend = state?.lutTransitionProgress ?? cg.lutBlend ?? cg.transitionProgress ?? 1;
    const lutEnabled =
      state?.lutEnabled !== false &&
      cg.lutEnabled !== false &&
      cg.enabled !== false &&
      (cg.lutIntensity === undefined || Number(cg.lutIntensity) > 1e-4);
    return { activeId, targetId, key: activeId ? `${activeId}:${targetId}:${Number(blend).toFixed(3)}` : '', lutEnabled };
  }

  // R2-DEF-01：离屏 RT 直接写物理 rt.viewport/scissor，彻底免疫 r170 shadowMap.render() 覆盖与 HiDPI DPR 错乘
  function bindOffscreenSubrect(rt, physW, physH) {
    const w = Math.max(1, Math.trunc(physW));
    const h = Math.max(1, Math.trunc(physH));
    if (rt?.viewport?.set && rt?.scissor?.set) {
      rt.viewport.set(0, 0, w, h);
      rt.scissor.set(0, 0, w, h);
      rt.scissorTest = true;
      renderer.setRenderTarget(rt);
      return;
    }
    renderer.setRenderTarget(rt);
    const dpr = typeof renderer.getPixelRatio === 'function' ? Math.max(0.01, Number(renderer.getPixelRatio()) || 1) : 1;
    if (typeof renderer.setViewport === 'function') renderer.setViewport(0, 0, w / dpr, h / dpr);
    if (typeof renderer.setScissor === 'function') renderer.setScissor(0, 0, w / dpr, h / dpr);
    if (typeof renderer.setScissorTest === 'function') renderer.setScissorTest(true);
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
    });
    rtAllocationCount = gpu.rtAllocationCount;
    memoryBytes = gpu.memoryBytes;
    allocated = true;
    const initLut = resolveToneLutState(toneMapping?.getState?.());
    if (initLut.key) lastUploadedLutKey = initLut.key;
  }

  const contextTarget = typeof renderer?.domElement?.addEventListener === 'function' ? renderer.domElement : null;
  const handleWebglContextRestored = () => onContextRestored();
  if (contextTarget) contextTarget.addEventListener('webglcontextrestored', handleWebglContextRestored, false);

  if (passEnabled && hasGpuRuntime) ensureAllocatedOnce();

  function setEnabled(flag) {
    passEnabled = Boolean(flag);
    if (passEnabled && hasGpuRuntime) ensureAllocatedOnce();
    return getDiagnostics();
  }

  function setInteriorBlend(blend) {
    interiorBlend = clamp(Number(blend) || 0, 0, 1);
    if (gpu?.finalCompositeMat?.uniforms?.uInteriorBlend) {
      gpu.finalCompositeMat.uniforms.uInteriorBlend.value = interiorBlend;
    }
    return interiorBlend;
  }

  function setInteriorPreviewRect(flag) {
    interiorPreviewRect = Boolean(flag);
    if (gpu?.finalCompositeMat?.uniforms?.uInteriorPreviewRect) {
      gpu.finalCompositeMat.uniforms.uInteriorPreviewRect.value = interiorPreviewRect ? 1.0 : 0.0;
    }
    return interiorPreviewRect;
  }

  function setViewportSize(width, height) {
    const w = Math.trunc(Number(width));
    const h = Math.trunc(Number(height));
    if (Number.isFinite(w) && w >= 1) outputW = w;
    if (Number.isFinite(h) && h >= 1) outputH = h;
  }

  function setLutIntensity(value) {
    if (Number.isFinite(Number(value))) {
      currentLutIntensity = clamp(Number(value), 0, 1);
      if (gpu?.finalCompositeMat?.uniforms?.uLutIntensity) {
        gpu.finalCompositeMat.uniforms.uLutIntensity.value = currentLutIntensity;
      }
    }
    return currentLutIntensity;
  }

  function setDrsScale(scale) {
    currentDrsScale = clamp(Number(scale) || 1.0, 0.5, 1.0);
  }

  function setLutData(rgbaUint8, source = 'runtime_upload', lutKey = null, externalPresetId = null) {
    if (!gpu?.lutTex || !gpu.lutTex.image?.data || !rgbaUint8) return false;
    gpu.lutTex.image.data.set(rgbaUint8);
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
      fetcher === undefined && typeof globalThis.fetch === 'function'
        ? (...args) => globalThis.fetch(...args)
        : fetcher ?? null;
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
        renderer.setRenderTarget(null);
        if (typeof renderer.setScissorTest === 'function') renderer.setScissorTest(false);
        if (typeof renderer.setViewport === 'function') renderer.setViewport(0, 0, outputW, outputH);
        renderer.render(scene, camera);
      }
      return makeSkippedMetrics(!hasGpuRuntime, 'disabled');
    }

    if (!hasGpuRuntime || !scene || !camera) {
      return makeSkippedMetrics(true, !hasGpuRuntime ? 'headless_no_renderer' : 'missing_scene_or_camera');
    }

    ensureAllocatedOnce();

    const tStart = nowMs();
    const activeBaseW = Math.min(allocMaxW, Math.max(1, outputW));
    const activeBaseH = Math.min(allocMaxH, Math.max(1, outputH));
    const bloomDiag =
      simpleBloomPass && typeof simpleBloomPass.getDiagnostics === 'function'
        ? simpleBloomPass.getDiagnostics()
        : {
            bloomLevels: 4,
            threshold: 1.19,
            softKnee: 0.35,
            bloomClamp: 3.5,
            effectiveIntensity: 0.26,
          };
    const gtaoDiag = gtaoLitePass?.getDiagnostics ? gtaoLitePass.getDiagnostics() : { gtaoActive: false };
    const dofDiag = simpleDofPass?.getDiagnostics
      ? simpleDofPass.getDiagnostics()
      : { dofEnabled: false, effectiveBlurStrength: 0 };
    const toneState = toneMapping?.getState
      ? toneMapping.getState()
      : { exposure: 1.06, warmthTint: [1.03, 1.0, 0.96], interiorMinAmbientFloor: 0.26, lutEnabled: true, colorGrading: { enabled: true } };

    // R1-DEF-03 / R2-DEF-03 / R3-DEF-03：对齐 colorGrading 真实字段；外部 KTX2 LUT 命中当前/目标预设时跳过过渡期程序化覆写
    const toneLut = resolveToneLutState(toneState);
    if (toneLut.activeId && toneLut.key !== lastUploadedLutKey) {
      const externalCoversTransition =
        Boolean(loadedExternalLutPresetId) &&
        activeLutSource === 'shared_assets_ktx2' &&
        (toneLut.targetId === loadedExternalLutPresetId || toneLut.activeId === loadedExternalLutPresetId);
      if (externalCoversTransition) {
        lastUploadedLutKey = toneLut.key;
      } else {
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

    // Pass 1: 3D 场景 -> 预分配 sceneRt 物理 DRS 子区（R2-DEF-01 免疫 shadowMap 与 DPR 错乘 + R2-DEF-02 采集真实场景统计）
    bindOffscreenSubrect(gpu.sceneRt, baseW, baseH);
    if (typeof renderer.clear === 'function') renderer.clear(true, true, false);
    const infoAutoReset = renderer.info?.autoReset !== false;
    const callsBefore = Number(renderer.info?.render?.calls) || 0;
    const trisBefore = Number(renderer.info?.render?.triangles) || 0;
    renderer.render(scene, camera);
    const callsAfter = Number(renderer.info?.render?.calls) || 0;
    const trisAfter = Number(renderer.info?.render?.triangles) || 0;
    const sceneDrawCalls = infoAutoReset ? callsAfter : Math.max(0, callsAfter - callsBefore);
    const sceneTriangles = infoAutoReset ? trisAfter : Math.max(0, trisAfter - trisBefore);
    drawCalls += 1;

    // Pass 2 & 3: Dual-Kawase Bloom 降/上采样
    const tBloomStart = nowMs();
    const activeLevels = Math.max(0, Math.min(gpu.bloomDownRts.length, Number(bloomDiag.bloomLevels) || 0));
    let prevTex = gpu.sceneRt.texture;
    let prevHalfTexel = pyr.baseHalfTexel;
    let prevDrsUvMax = pyr.baseDrsUvMax;

    for (let i = 0; i < activeLevels; i += 1) {
      const lv = pyr.levels[i];
      gpu.postQuad.material = gpu.bloomDownMat;
      gpu.bloomDownMat.uniforms.uSourceTex.value = prevTex;
      gpu.bloomDownMat.uniforms.uSrcHalfTexel.value.set(prevHalfTexel.u, prevHalfTexel.v);
      gpu.bloomDownMat.uniforms.uSrcDrsUvMax.value.set(prevDrsUvMax.u, prevDrsUvMax.v);
      gpu.bloomDownMat.uniforms.uIsPrefilter.value = i === 0 ? 1 : 0;
      gpu.bloomDownMat.uniforms.uThreshold.value = bloomDiag.threshold;
      gpu.bloomDownMat.uniforms.uSoftKnee.value = bloomDiag.softKnee;
      gpu.bloomDownMat.uniforms.uBloomClamp.value = bloomDiag.bloomClamp;

      bindOffscreenSubrect(gpu.bloomDownRts[i], lv.viewport.width, lv.viewport.height);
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
        gpu.bloomUpMat.uniforms.uLowMipTex.value = lowTex;
        gpu.bloomUpMat.uniforms.uHighMipTex.value = gpu.bloomDownRts[i].texture;
        gpu.bloomUpMat.uniforms.uLowHalfTexel.value.set(lowLv.halfTexel.u, lowLv.halfTexel.v);
        gpu.bloomUpMat.uniforms.uLowDrsUvMax.value.set(lowLv.drsUvMax.u, lowLv.drsUvMax.v);
        gpu.bloomUpMat.uniforms.uHighHalfTexel.value.set(highLv.halfTexel.u, highLv.halfTexel.v);
        gpu.bloomUpMat.uniforms.uHighDrsUvMax.value.set(highLv.drsUvMax.u, highLv.drsUvMax.v);
        gpu.bloomUpMat.uniforms.uBloomClamp.value = bloomDiag.bloomClamp;

        bindOffscreenSubrect(gpu.bloomUpRts[i], highLv.viewport.width, highLv.viewport.height);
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

    // Pass 4: 满屏合成（片元显式相加 + GTAO + DOF + GTTone + 256×16 LUT + 全屏均匀 uInteriorBlend）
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

    renderer.setRenderTarget(null);
    if (typeof renderer.setScissorTest === 'function') renderer.setScissorTest(false);
    if (typeof renderer.setViewport === 'function') renderer.setViewport(0, 0, outputW, outputH);
    renderer.render(gpu.postScene, gpu.postCamera);
    drawCalls += 1;

    const compositeMs = Number((nowMs() - tCompStart).toFixed(4));
    const gpuMs = Number((nowMs() - tStart).toFixed(4));
    const postPassCalls = Math.max(1, drawCalls - 1);

    reusableBaseViewport.width = baseW;
    reusableBaseViewport.height = baseH;
    lastRenderMetrics.executed = true;
    lastRenderMetrics.simulated = false;
    lastRenderMetrics.reason = null;
    lastRenderMetrics.drawCalls = drawCalls;
    lastRenderMetrics.sceneDrawCalls = sceneDrawCalls;
    lastRenderMetrics.sceneTriangles = sceneTriangles;
    lastRenderMetrics.totalDrawCalls = (sceneDrawCalls > 0 ? sceneDrawCalls : 1) + postPassCalls;
    lastRenderMetrics.bloomLevels = activeLevels;
    lastRenderMetrics.gtaoActive = Boolean(gtaoDiag.gtaoActive);
    lastRenderMetrics.dofEnabled = Boolean(dofDiag.dofEnabled);
    lastRenderMetrics.aaMode = antiAliasing?.getState ? antiAliasing.getState().mode : 'edge_luma';
    lastRenderMetrics.gpuMs = gpuMs;
    lastRenderMetrics.bloomMs = bloomMs;
    lastRenderMetrics.compositeMs = compositeMs;
    lastRenderMetrics.rtRebuildCount = rtRebuildCount;
    lastRenderMetrics.memoryBytes = memoryBytes;
    lastRenderMetrics.drsUvClampActive = true;
    return lastRenderMetrics;
  }

  function getDiagnostics() {
    return {
      composerName: 'ThreePostProcessComposer',
      enabled: passEnabled,
      hasGpuRuntime,
      allocated,
      maxWidth: allocMaxW,
      maxHeight: allocMaxH,
      viewportWidth: outputW,
      viewportHeight: outputH,
      drsScale: currentDrsScale,
      rtAllocationCount,
      rtRebuildCount,
      memoryBytes,
      usesHardwareAdditiveBlending: false,
      hasDepthTexture: Boolean(gpu?.hasDepthTexture),
      gtaoUsesRealDepth: Boolean(gpu?.hasDepthTexture),
      activeLutSource,
      lutIntensity: currentLutIntensity,
      lutUploadCount,
      lastUploadedLutKey,
      interiorBlend,
      interiorPreviewRect,
      contextRestoreCount,
      autoContextListenerAttached: Boolean(contextTarget),
      lastRender: { ...lastRenderMetrics },
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    if (contextTarget && typeof contextTarget.removeEventListener === 'function') {
      contextTarget.removeEventListener('webglcontextrestored', handleWebglContextRestored, false);
    }
    disposePostProcessGpuResources(gpu);
    gpu = null;
    allocated = false;
    memoryBytes = 0;
    disposed = true;
  }

  return {
    get enabled() { return passEnabled; },
    get activeLutSource() { return activeLutSource; },
    get materials() {
      return { bloomDownMat: gpu?.bloomDownMat ?? null, bloomUpMat: gpu?.bloomUpMat ?? null, finalCompositeMat: gpu?.finalCompositeMat ?? null };
    },
    setEnabled, setInteriorBlend, setInteriorPreviewRect, setViewportSize, setLutIntensity,
    setDrsScale, setLutData, loadLutForPreset, refreshLutFromController, onContextRestored,
    render, getMemoryBytes: () => memoryBytes, getDiagnostics, dispose,
  };
}
