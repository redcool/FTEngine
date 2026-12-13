// ThreePostProcessComposer.js — FTEngine v0.3.1.0 真实 Three.js WebGL2 后效合成器主调度器（SPEC-ENG-KISS-001 <= 500L）。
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
  THREE_GLSL3_POST_QUAD_VERT,
  THREE_GLSL3_BLOOM_DOWNSAMPLE_FRAG,
  THREE_GLSL3_BLOOM_UPSAMPLE_FRAG,
  THREE_GLSL3_POST_COMPOSITE_FRAG,
};

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function nowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

function canAllocateThreeGpu(THREE, renderer) {
  return Boolean(
    THREE &&
      renderer &&
      typeof renderer.render === 'function' &&
      typeof renderer.setRenderTarget === 'function' &&
      typeof THREE.WebGLRenderTarget === 'function' &&
      typeof THREE.ShaderMaterial === 'function' &&
      typeof THREE.Scene === 'function' &&
      typeof THREE.OrthographicCamera === 'function' &&
      typeof THREE.PlaneGeometry === 'function' &&
      typeof THREE.Mesh === 'function'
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
  let viewportW = allocMaxW;
  let viewportH = allocMaxH;
  let currentDrsScale = clamp(Number(drsScaler?.currentScale ?? 1.0) || 1.0, 0.5, 1.0);
  let passEnabled = Boolean(enabled);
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

  let lastRenderMetrics = {
    executed: false,
    simulated: !hasGpuRuntime,
    reason: hasGpuRuntime ? 'idle' : 'headless_no_renderer',
    drawCalls: 0,
    bloomLevels: 0,
    gtaoActive: false,
    dofEnabled: false,
    gpuMs: 0,
    bloomMs: 0,
    compositeMs: 0,
    rtRebuildCount: 0,
    memoryBytes: 0,
  };

  function makeSkippedMetrics(simulated, reason) {
    lastRenderMetrics = {
      executed: false,
      simulated,
      reason,
      drawCalls: 0,
      bloomLevels: 0,
      gtaoActive: false,
      dofEnabled: false,
      gpuMs: 0,
      bloomMs: 0,
      compositeMs: 0,
      rtRebuildCount,
      memoryBytes,
    };
    return lastRenderMetrics;
  }

  function ensureAllocatedOnce() {
    if (allocated || disposed || !passEnabled || !hasGpuRuntime) return;
    gpu = allocatePostProcessGpuResources({
      THREE,
      renderer,
      allocMaxW,
      allocMaxH,
      toneMapping,
      blendDecision,
      interiorBlend,
      interiorPreviewRect,
      lutIntensity: clamp(Number(lutIntensity) || 0.9, 0, 1),
    });
    rtAllocationCount = gpu.rtAllocationCount;
    memoryBytes = gpu.memoryBytes;
    allocated = true;
  }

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
    viewportW = Math.max(1, Math.min(allocMaxW, Math.trunc(Number(width) || viewportW)));
    viewportH = Math.max(1, Math.min(allocMaxH, Math.trunc(Number(height) || viewportH)));
  }

  function setDrsScale(scale) {
    currentDrsScale = clamp(Number(scale) || 1.0, 0.5, 1.0);
  }

  function setLutData(rgbaUint8, source = 'runtime_upload') {
    if (!gpu?.lutTex || !gpu.lutTex.image?.data || !rgbaUint8) return false;
    gpu.lutTex.image.data.set(rgbaUint8);
    gpu.lutTex.needsUpdate = true;
    activeLutSource = String(source || 'runtime_upload');
    return true;
  }

  async function loadLutForPreset(presetId, { mode = 'default', fetcher = null } = {}) {
    const res = await resolveColorGradingLutResource(presetId, { mode, fetcher });
    if (res?.data) setLutData(res.data, res.source || 'procedural_fallback');
    else activeLutSource = res?.source || 'procedural_fallback';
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
        if (typeof renderer.setViewport === 'function') renderer.setViewport(0, 0, viewportW, viewportH);
        renderer.render(scene, camera);
      }
      return makeSkippedMetrics(!hasGpuRuntime, 'disabled');
    }

    if (!hasGpuRuntime || !scene || !camera) {
      return makeSkippedMetrics(true, !hasGpuRuntime ? 'headless_no_renderer' : 'missing_scene_or_camera');
    }

    ensureAllocatedOnce();

    const tStart = nowMs();
    const bloomDiag =
      simpleBloomPass && typeof simpleBloomPass.getDiagnostics === 'function'
        ? simpleBloomPass.getDiagnostics()
        : {
            bloomLevels: 4,
            threshold: 1.19,
            softKnee: 0.35,
            bloomClamp: 3.5,
            effectiveIntensity: 0.26,
            pyramid: computeSimpleBloomPyramid({
              maxWidth: allocMaxW,
              maxHeight: allocMaxH,
              baseWidth: viewportW,
              baseHeight: viewportH,
              drsScale: currentDrsScale,
              activeLevels: 4,
            }),
          };
    const gtaoDiag = gtaoLitePass?.getDiagnostics ? gtaoLitePass.getDiagnostics() : { gtaoActive: false };
    const dofDiag = simpleDofPass?.getDiagnostics
      ? simpleDofPass.getDiagnostics()
      : { dofEnabled: false, effectiveBlurStrength: 0 };
    const toneState = toneMapping?.getState
      ? toneMapping.getState()
      : { exposure: 1.06, warmthTint: [1.03, 1.0, 0.96], interiorMinAmbientFloor: 0.26, colorGrading: { enabled: true } };

    const pyr =
      bloomDiag.pyramid ||
      computeSimpleBloomPyramid({
        maxWidth: allocMaxW,
        maxHeight: allocMaxH,
        baseWidth: viewportW,
        baseHeight: viewportH,
        drsScale: currentDrsScale,
        activeLevels: Math.max(0, Math.min(4, bloomDiag.bloomLevels || 0)),
      });

    const baseW = Math.max(1, pyr.baseViewport.width);
    const baseH = Math.max(1, pyr.baseViewport.height);
    let drawCalls = 0;

    // Pass 1: 3D 场景 -> 预分配 sceneRt DRS 子区
    renderer.setRenderTarget(gpu.sceneRt);
    if (typeof renderer.setViewport === 'function') renderer.setViewport(0, 0, baseW, baseH);
    if (typeof renderer.setScissor === 'function') renderer.setScissor(0, 0, baseW, baseH);
    if (typeof renderer.setScissorTest === 'function') renderer.setScissorTest(true);
    if (typeof renderer.clear === 'function') renderer.clear(true, true, false);
    renderer.render(scene, camera);
    drawCalls += 1;

    // Pass 2 & 3: Dual-Kawase Bloom 降/上采样
    const tBloomStart = nowMs();
    const activeLevels = Math.max(0, Math.min(gpu.bloomDownRts.length, Number(bloomDiag.bloomLevels) || 0));
    let prevTex = gpu.sceneRt.texture;
    let prevHalfTexel = pyr.baseHalfTexel;
    let prevDrsUvMax = pyr.baseDrsUvMax;

    for (let i = 0; i < activeLevels; i += 1) {
      const lv = pyr.levels[i];
      const lw = Math.max(1, lv.viewport.width);
      const lh = Math.max(1, lv.viewport.height);
      gpu.postQuad.material = gpu.bloomDownMat;
      gpu.bloomDownMat.uniforms.uSourceTex.value = prevTex;
      gpu.bloomDownMat.uniforms.uSrcHalfTexel.value.set(prevHalfTexel.u, prevHalfTexel.v);
      gpu.bloomDownMat.uniforms.uSrcDrsUvMax.value.set(prevDrsUvMax.u, prevDrsUvMax.v);
      gpu.bloomDownMat.uniforms.uIsPrefilter.value = i === 0 ? 1 : 0;
      gpu.bloomDownMat.uniforms.uThreshold.value = bloomDiag.threshold;
      gpu.bloomDownMat.uniforms.uSoftKnee.value = bloomDiag.softKnee;
      gpu.bloomDownMat.uniforms.uBloomClamp.value = bloomDiag.bloomClamp;

      renderer.setRenderTarget(gpu.bloomDownRts[i]);
      if (typeof renderer.setViewport === 'function') renderer.setViewport(0, 0, lw, lh);
      if (typeof renderer.setScissor === 'function') renderer.setScissor(0, 0, lw, lh);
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
        const hw = Math.max(1, highLv.viewport.width);
        const hh = Math.max(1, highLv.viewport.height);
        gpu.postQuad.material = gpu.bloomUpMat;
        gpu.bloomUpMat.uniforms.uLowMipTex.value = lowTex;
        gpu.bloomUpMat.uniforms.uHighMipTex.value = gpu.bloomDownRts[i].texture;
        gpu.bloomUpMat.uniforms.uLowHalfTexel.value.set(lowLv.halfTexel.u, lowLv.halfTexel.v);
        gpu.bloomUpMat.uniforms.uLowDrsUvMax.value.set(lowLv.drsUvMax.u, lowLv.drsUvMax.v);
        gpu.bloomUpMat.uniforms.uHighHalfTexel.value.set(highLv.halfTexel.u, highLv.halfTexel.v);
        gpu.bloomUpMat.uniforms.uHighDrsUvMax.value.set(highLv.drsUvMax.u, highLv.drsUvMax.v);
        gpu.bloomUpMat.uniforms.uBloomClamp.value = bloomDiag.bloomClamp;

        renderer.setRenderTarget(gpu.bloomUpRts[i]);
        if (typeof renderer.setViewport === 'function') renderer.setViewport(0, 0, hw, hh);
        if (typeof renderer.setScissor === 'function') renderer.setScissor(0, 0, hw, hh);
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
    u.uLutIntensity.value =
      toneState.colorGrading?.enabled === false ? 0.0 : clamp(Number(lutIntensity) || 0.9, 0, 1);

    renderer.setRenderTarget(null);
    if (typeof renderer.setScissorTest === 'function') renderer.setScissorTest(false);
    if (typeof renderer.setViewport === 'function') renderer.setViewport(0, 0, viewportW, viewportH);
    renderer.render(gpu.postScene, gpu.postCamera);
    drawCalls += 1;

    const compositeMs = Number((nowMs() - tCompStart).toFixed(4));
    const gpuMs = Number((nowMs() - tStart).toFixed(4));

    lastRenderMetrics = {
      executed: true,
      simulated: false,
      reason: null,
      drawCalls,
      bloomLevels: activeLevels,
      gtaoActive: Boolean(gtaoDiag.gtaoActive),
      dofEnabled: Boolean(dofDiag.dofEnabled),
      aaMode: antiAliasing?.getState ? antiAliasing.getState().mode : 'edge_luma',
      gpuMs,
      bloomMs,
      compositeMs,
      rtRebuildCount,
      memoryBytes,
      baseViewport: { width: baseW, height: baseH },
      drsUvClampActive: true,
    };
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
      viewportWidth: viewportW,
      viewportHeight: viewportH,
      drsScale: currentDrsScale,
      rtAllocationCount,
      rtRebuildCount,
      memoryBytes,
      usesHardwareAdditiveBlending: false,
      activeLutSource,
      interiorBlend,
      interiorPreviewRect,
      contextRestoreCount,
      lastRender: { ...lastRenderMetrics },
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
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
      return {
        bloomDownMat: gpu?.bloomDownMat ?? null,
        bloomUpMat: gpu?.bloomUpMat ?? null,
        finalCompositeMat: gpu?.finalCompositeMat ?? null,
      };
    },
    setEnabled,
    setInteriorBlend,
    setInteriorPreviewRect,
    setViewportSize,
    setDrsScale,
    setLutData,
    loadLutForPreset,
    refreshLutFromController,
    onContextRestored,
    render,
    getMemoryBytes: () => memoryBytes,
    getDiagnostics,
    dispose,
  };
}
