// WebGpuVirtualMeshRendererControls.js — WebGpuVirtualMeshRenderer 运行期光影/材质/双模阴影控制面子模块（L0 · 决策 #192 瘦身抽离 · <=180L）。
// 职责：封装光源、全光源统一 Shadow Color、双模镂空/透光阴影、材质、后效与视口参数控制 API，保持主渲染器严格 <=360L。

import { SHADOW_FILTER_MODE_IDS } from './WebGpuScreenSpaceShadowPass.js';
import { selectPrimaryAndAdditionalDirLights } from './WebGpuAdditionalLightShadowPass.js';
import { VSM_SHADOW_MODES, normalizeVsmShadowMode } from './WebGpuVirtualShadowMapPass.js';
import { FT_TSR_PRESETS } from './WebGpuFtTsrPass.js';
import { writeVmEnvColorsToUniform } from './VirtualMeshTileResolveHelpersWgsl.js';
import { normalizeShadowColor } from '../shadows/FtShadowColorMath.js';
import { packAdditionalDirLightsToFloat32 } from './WebGpuVirtualMeshRendererHelpers.js';

const VIEW_MODE_MAP = Object.freeze({
  lit: 0, meshlet: 1, lod: 2, normals: 3, csm: 4, uv: 5, hybrid: 6, material: 7,
  albedo: 8, normal_map: 9, metallic: 10, roughness: 11, occlusion: 12, vertex_color: 13, ss_shadow: 14, contact_shadow: 15,
});

/** 创建 VirtualMesh 渲染器的光影/材质/画质控制 API 表面，与主帧循环共享纯状态对象 state。 */
export function createVmRendererControlSurface({
  state, device, isAlive,
  hiZ, csm, additionalShadowPass, vsmPass, csmMinMipPass, ssShadowPass, shadowTransmittancePass,
  gtaoPass, tileLightCuller, waterPass, picker, dynamicPool, materialRegistry, materialGpu,
  hdrGammaBlit, swRaster, tileResolve, tsrPass, frameGenPass, rtPool, budgetGovernor, giAaBridge,
  resolveF32, curEnvColors, addDirLightsF32, addDirShadowColorsF32, invEffVpScratch,
  markAllDynamicShadowsDirty, invalidateStaticShadows,
}) {
  const setAutoDrsEnabled = (flag) => { state.autoDrsEnabled = Boolean(flag); if (!state.autoDrsEnabled) budgetGovernor.reset(); };
  const setGtaoEnabled = (f) => gtaoPass.setEnabled(Boolean(f));
  const setGtaoParams = (p) => gtaoPass.setParams(p);
  const setBentNormalEnabled = (f) => gtaoPass.setBentNormalEnabled(Boolean(f));
  const setScreenSpaceShadowEnabled = (f) => ssShadowPass.setEnabled(Boolean(f));
  const setScreenSpaceShadowHalfRes = (f) => ssShadowPass.setHalfRes(Boolean(f));
  const setScreenSpaceShadowBilateral = (f) => ssShadowPass.setBilateralBlur(Boolean(f));
  const setPcssMinMipEnabled = (f) => csmMinMipPass.setEnabled(Boolean(f));
  const setCsmSplits = (s3) => csm.setSplits(s3);
  const setDynamicLights = (l) => tileLightCuller.setLights(l);
  const setWaterConfig = (p) => waterPass.setConfig(p);
  const setWaterEnabled = (f) => waterPass.setEnabled(Boolean(f));
  const setPcssSoftness = (v) => { state.curPcssSoftness = Math.max(0.1, Math.min(4.0, Number(v) || 1.0)); };
  const setPcssMaxPenumbraTexels = (v) => { state.curPcssMaxPen = Math.max(1.5, Math.min(12, Number(v) || 6.0)); ssShadowPass.setMaxPenumbraTexels(state.curPcssMaxPen); };
  const setBlitAaMode = (m, s) => hdrGammaBlit.setAaMode(m, s);
  const setTsrMode = (mode) => { const m = FT_TSR_PRESETS[mode] ? mode : 'native'; if (m !== state.curTsrMode) { state.curTsrMode = m; tsrPass.resetHistory(); frameGenPass.reset(); } };
  const setFrameGenEnabled = (flag) => { state.curFrameGen = Boolean(flag); state.hasPendingInterp = false; frameGenPass.reset(); };
  const setErrorThresholdPx = (px) => { state.curErrorPx = Math.max(0.25, Math.min(16, Number(px) || 1.0)); budgetGovernor.reset(); };
  const setHiZEnabled = (f) => { state.hiZEnabled = Boolean(f && hiZ); };
  const setCsmEnabled = (f) => { state.csmEnabled = Boolean(f); };
  const setCsmTimeSlicing = (f) => csm.setTimeSlicingEnabled(Boolean(f));
  const setCsmStaticCache = (f) => csm.setStaticCacheEnabled(Boolean(f));
  const setShadowMode = (m) => { state.curShadowMode = normalizeVsmShadowMode(m); vsmPass.setEnabled(state.curShadowMode === VSM_SHADOW_MODES.VSM_VIRTUAL); return state.curShadowMode; };
  const getShadowMode = () => state.curShadowMode;
  const setVsmPhysicalPoolResolution = (r) => vsmPass.setPhysicalPoolResolution(r);
  const setVsmDebugOverlay = (f) => vsmPass.setDebugOverlay(Boolean(f));
  const setShadowAtlasResolution = (r) => { vsmPass.setPhysicalPoolResolution(r); return additionalShadowPass.setAtlasResolution(r); };
  const setDynamicShadowCasters = (c) => { additionalShadowPass.setDynamicShadowCasters(c); vsmPass.setDynamicCasters(c); };
  const setShadowFilterMode = (name) => { state.curShadowFilter = typeof name === 'number' ? name : (SHADOW_FILTER_MODE_IDS[name] ?? 2); };

  /** 全光源统一 Shadow Color：主太阳阴影色（支持 [r,g,b] / {r,g,b} / 0xRRGGBB 或 { shadowColor, shadowStrength }）。 */
  function setSunShadowColor(rgb3OrOpts = [0, 0, 0], shadowStrength = undefined) {
    if (rgb3OrOpts && typeof rgb3OrOpts === 'object' && !Array.isArray(rgb3OrOpts) && !ArrayBuffer.isView(rgb3OrOpts) && ('shadowColor' in rgb3OrOpts || 'shadowStrength' in rgb3OrOpts)) {
      state.curSunShadowColor = normalizeShadowColor(rgb3OrOpts.shadowColor, rgb3OrOpts.shadowStrength);
    } else {
      state.curSunShadowColor = normalizeShadowColor(rgb3OrOpts, shadowStrength);
    }
    return [...state.curSunShadowColor];
  }
  const getSunShadowColor = () => [...state.curSunShadowColor];

  /** Mode 1 默认开：1024² r8unorm 0-discard 光源空间透光率图热开关。 */
  const setShadowTransmittanceEnabled = (flag) => shadowTransmittancePass.setTransmittanceEnabled(Boolean(flag));
  const isShadowTransmittanceEnabled = () => shadowTransmittancePass.isTransmittanceEnabled();
  const setShadowTransmittanceCasters = (list = []) => shadowTransmittancePass.setTransmittanceCasters(list);

  /** Mode 2 默认关：为指定实例槽显式设置 shadowCasterCutoff（>0 在 2450..2500 且 Cascade 0 激活）。 */
  function setInstanceShadowCasterCutoff(slot, cutoff = 0.0, opts = {}) {
    const ok = shadowTransmittancePass.setInstanceShadowCasterCutoff(slot, cutoff, opts);
    if (ok) invalidateStaticShadows();
    return ok;
  }
  const getInstanceShadowCasterCutoff = (slot) => shadowTransmittancePass.getInstanceShadowCasterCutoff(slot);
  const getShadowCutoutStats = () => shadowTransmittancePass.getStats();

  const setSunDirection = (x, y, z) => { const l = Math.hypot(x, y, z) || 1; state.curSunDir = [x / l, y / l, z / l]; };
  function setSunLight(p = {}) {
    if (!p || typeof p !== 'object') return getSunLight();
    if (Array.isArray(p.direction) && p.direction.length >= 3) setSunDirection(p.direction[0], p.direction[1], p.direction[2]);
    if (Array.isArray(p.color) && p.color.length >= 3) state.curSunColor = [0, 1, 2].map((i) => Math.max(0, Number(p.color[i]) || 0));
    if (p.intensity !== undefined && Number.isFinite(Number(p.intensity))) state.baseSunInt = Math.max(0, Number(p.intensity));
    if (p.enabled !== undefined) state.mainSunEnabled = Boolean(p.enabled);
    if (p.shadowColor !== undefined || p.shadowStrength !== undefined) setSunShadowColor(p.shadowColor, p.shadowStrength);
    state.curSunInt = state.mainSunEnabled ? state.baseSunInt : 0;
    return getSunLight();
  }
  const getSunLight = () => ({
    enabled: state.mainSunEnabled && state.curSunInt > 1e-5,
    direction: [...state.curSunDir], color: [...state.curSunColor], shadowColor: [...state.curSunShadowColor],
    intensity: state.curSunInt, baseIntensity: state.baseSunInt,
  });

  const setAdditionalDirectionalLights = (list = []) => {
    const { activeCount } = packAdditionalDirLightsToFloat32(list, addDirLightsF32, addDirShadowColorsF32);
    state.addDirLightsSnap = Array.isArray(list) ? list.filter((L) => L && L.enabled !== false && Number(L.intensity ?? 1) > 1e-5).slice(0, 3).map((L) => ({ ...L, shadowColor: normalizeShadowColor(L.shadowColor, L.shadowStrength) })) : [];
    return activeCount;
  };
  const setDirectionalLights = (dirLights = [], opts = {}) => {
    const { primary, additional } = selectPrimaryAndAdditionalDirLights(dirLights, opts);
    setSunLight(primary ? { enabled: true, direction: primary.direction, color: primary.color, intensity: primary.intensity, shadowColor: primary.shadowColor, shadowStrength: primary.shadowStrength } : { enabled: false, intensity: 0 });
    return { primary, additionalCount: setAdditionalDirectionalLights(additional) };
  };
  const getAdditionalDirectionalLights = () => state.addDirLightsSnap.map((L) => ({ ...L }));
  const setEnvironmentColors = (p = {}) => { if (p && typeof p === 'object') { Object.assign(curEnvColors, p); writeVmEnvColorsToUniform(resolveF32, curEnvColors, 120); } };
  const setFogDensity = (d) => { state.curFog = Math.max(0, Math.min(0.05, Number(d) || 0)); };
  const setImpostorDistance = (m) => { state.curImpDist = Math.max(140, Math.min(10000, Number(m) || 3000)); };
  const setSwThresholdPx = (px) => { state.curSwPx = Math.max(4, Math.min(40, Number(px) || 18)); };
  const setPcfRadius = (px) => { state.curPcfRad = Math.max(0.5, Math.min(6, Number(px) || 1.15)); };
  const resetHiZ = () => { if (!hiZ || !isAlive()) return; const enc = device.createCommandEncoder(); hiZ.clearToFar(enc); device.queue.submit([enc.finish()]); };
  const setViewMode = (modeName) => { state.curViewMode = typeof modeName === 'number' ? modeName : (VIEW_MODE_MAP[modeName] ?? 0); };

  const spawnInstance = (spec) => { const s = dynamicPool.spawnInstance(spec); if (s >= 0) markAllDynamicShadowsDirty(); return s; };
  const despawnInstance = (slot) => { const ok = dynamicPool.despawnInstance(slot); if (ok) markAllDynamicShadowsDirty(); return ok; };
  const clearDynamicInstances = () => { const n = dynamicPool.clearAll(); if (n > 0) markAllDynamicShadowsDirty(); return n; };
  const updateInstanceAnimRow = (slot, row) => { const ok = dynamicPool.updateInstanceAnimRow(slot, row); if (ok) markAllDynamicShadowsDirty(); return ok; };
  const updateMaterial = (id, patch) => (isAlive() && materialRegistry.updateMaterial(id, patch) ? (device.queue.writeBuffer(materialGpu, 0, materialRegistry.packFloat32()), true) : false);
  const resetMaterial = (id) => (isAlive() && materialRegistry.resetMaterial(id) ? (device.queue.writeBuffer(materialGpu, 0, materialRegistry.packFloat32()), true) : false);
  const pickAtPixel = (px, py) => picker.pickAtPixel({ px, py, width: rtPool.rtWidth, height: rtPool.rtHeight, invVp16: invEffVpScratch, hwVisView: rtPool.visView, swVisBuf: swRaster.getSwVisBuffer(), mergedDepthView: rtPool.mergedDepthView });
  const pickAtNormalizedUv = (u, v) => pickAtPixel(Math.max(0, Math.min(1, Number(u) || 0)) * rtPool.rtWidth, Math.max(0, Math.min(1, Number(v) || 0)) * rtPool.rtHeight);

  const getSceneBuffers = () => ({
    hdrView: hdrGammaBlit.getHdrView(), scratchHdrView: hdrGammaBlit.getScratchHdrView(),
    mergedDepthView: rtPool.mergedDepthView, depthView: rtPool.depthView,
    ssShadowView: ssShadowPass.getOutputView(), ssShadowEnabled: ssShadowPass.isEnabled,
    csmMinMipView: csmMinMipPass.getOutputView(), shadowTransmittanceView: shadowTransmittancePass.getTransmittanceView(),
  });
  const getLiveShaderTargets = () => [
    { id: 'vm_tile_pbr_resolve', label: 'L5 · FT_PBR Tile Resolve', language: 'wgsl', stage: 'compute', source: tileResolve.getShaderSource(), onRecompile: tileResolve.recompileShader },
    { id: 'vm_ss_gtao_contact', label: 'L5 · GTAO + 接触阴影', language: 'wgsl', stage: 'compute', source: gtaoPass.getShaderSource(), onRecompile: gtaoPass.recompileShader },
    { id: 'vm_water_refract', label: 'L5 · 软岸边折射水体', language: 'wgsl', stage: 'compute', source: waterPass.getShaderSource(), onRecompile: waterPass.recompileShader },
  ];

  return {
    setErrorThresholdPx, setHiZEnabled, setCsmEnabled, setCsmTimeSlicing, setCsmStaticCache, setCsmSplits,
    setGtaoEnabled, setGtaoParams, setBentNormalEnabled, setSpecularAaParams: giAaBridge.setSpecularAaParams, applyGiVolumeEval: giAaBridge.applyGiVolumeEval,
    setScreenSpaceShadowEnabled, setScreenSpaceShadowHalfRes, setScreenSpaceShadowBilateral, setPcssMinMipEnabled, setPcssSoftness, setPcssMaxPenumbraTexels,
    setDynamicLights, setWaterConfig, setWaterEnabled, setAutoDrsEnabled, pickAtPixel, pickAtNormalizedUv,
    spawnInstance, despawnInstance, updateInstanceAnimRow, clearDynamicInstances, getDynamicPoolStats: dynamicPool.getStats,
    updateMaterial, resetMaterial, getMaterial: (id) => materialRegistry.getMaterialSnapshot(id),
    setShadowMode, getShadowMode, setVsmPhysicalPoolResolution, setVsmDebugOverlay, setShadowFilterMode, setShadowAtlasResolution,
    setDynamicShadowCasters, setSunDirection, setSunLight, getSunLight, setSunShadowColor, getSunShadowColor,
    setShadowTransmittanceEnabled, isShadowTransmittanceEnabled, setShadowTransmittanceCasters,
    setInstanceShadowCasterCutoff, getInstanceShadowCasterCutoff, getShadowCutoutStats,
    setDirectionalLights, setAdditionalDirectionalLights, getAdditionalDirectionalLights, setEnvironmentColors,
    setFogDensity, setImpostorDistance, setSwThresholdPx, setPcfRadius, setShCoeffs9: giAaBridge.setShCoeffs9,
    resetHiZ, setViewMode, setTsrMode, setBlitAaMode, setFrameGenEnabled, getSceneBuffers, getLiveShaderTargets,
  };
}
