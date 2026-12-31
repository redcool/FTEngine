// PmremReflectionProbeBaker.js — L2 双份常驻昼夜 PMREM Reflection Probe（Specular IBL）程序 HDR 天空烘焙器（FTEngine v0.6.4.0 · PM-SH16-03/04 · <= 230L）。
// 严守零商业 HDR 依赖（--no-commercial 100% 原生可用）、零 DOM、无 WebGL 上下文安全退让、接管 webglcontextrestored 与 4 轮重建/销毁 +0/+0 显存！

import { clamp01, clampScalar, sanitizeFinite } from '../../core/NumericGuards.js';
import {
  resolveRenderingBackend, canBackendBakePmrem, makeBackendPmremGenerator,
  makeBackendScene, makeBackendSphereGeometry, makeBackendShaderMaterial, makeBackendMesh, makeBackendVec3,
} from '../../backend-adapter/index.js';

export const PMREM_PROBE_DEFAULTS = Object.freeze({
  DAY_IBL_INTENSITY: 1.20,
  NIGHT_IBL_INTENSITY: 0.65,
  INDOOR_IBL_INTENSITY: 0.48,
  PC_ENV_RESOLUTION: 128,
  MOBILE_ENV_RESOLUTION: 64,
});

const PMREM_HDR_SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const PMREM_HDR_SKY_FRAG = /* glsl */ `
precision highp float;
uniform vec3 uZenithColor;
uniform vec3 uHorizonColor;
uniform vec3 uGroundColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  vec3 col = d.y >= 0.0
    ? mix(uHorizonColor, uZenithColor, pow(clamp(d.y, 0.0, 1.0), 0.65))
    : mix(uHorizonColor * 0.82, uGroundColor, pow(clamp(-d.y, 0.0, 1.0), 0.55));
  float sDot = max(dot(d, normalize(uSunDir)), 0.0);
  col += uSunColor * (pow(sDot, 14.0) * 0.65 + smoothstep(0.985, 0.996, sDot) * 2.4) * uSunIntensity;
  gl_FragColor = vec4(col, 1.0);
}`;

function buildEnvSkyConfig(kind) {
  if (kind === 'night') {
    return { zenith: [0.06, 0.11, 0.26], horizon: [0.12, 0.18, 0.34], ground: [0.04, 0.05, 0.08], sunDir: [-0.35, 0.72, -0.60], sunColor: [0.55, 0.72, 1.15], sunIntensity: 1.85 };
  }
  // 真实户外高动态对比天空：深湛蓝天顶 + 明亮地平线 + 沉稳地表反射 + 锐利太阳盘，使金属球反射出清晰天际线与高光！
  return { zenith: [0.22, 0.46, 0.96], horizon: [0.76, 0.82, 0.90], ground: [0.16, 0.14, 0.11], sunDir: [0.38, 0.76, 0.52], sunColor: [1.85, 1.65, 1.32], sunIntensity: 3.10 };
}

/** 创建双份昼夜常驻 PMREM 反射探针烘焙器（启动烘焙 Day 11:00 + Night 00:00，支持失上下文重建与 4 轮 +0/+0 回收）。 */
export function createPmremReflectionProbeBaker({
  THREE = null, backendAdapter = null, renderer = null, scene = null,
  resolution = PMREM_PROBE_DEFAULTS.PC_ENV_RESOLUTION,
  initialIblIntensity = PMREM_PROBE_DEFAULTS.DAY_IBL_INTENSITY,
} = {}) {
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  const safeRes = Number(resolution) <= PMREM_PROBE_DEFAULTS.MOBILE_ENV_RESOLUTION
    ? PMREM_PROBE_DEFAULTS.MOBILE_ENV_RESOLUTION : PMREM_PROBE_DEFAULTS.PC_ENV_RESOLUTION;

  let pmremGenerator = null;
  let dayRt = null;
  let nightRt = null;
  let activeSlot = 'day';
  let iblIntensity = clampScalar(sanitizeFinite(initialIblIntensity, PMREM_PROBE_DEFAULTS.DAY_IBL_INTENSITY), 0, 2.5);
  let targetScene = scene || null;
  let targetRenderer = renderer || null;
  let bakeCount = 0;
  let restoreListenerCanvas = null;
  let disposed = false;

  const canBakeGpu = (r) => canBackendBakePmrem(backendCtx, r);

  function bakeSingleSkyTarget(gen, kind) {
    const cfg = buildEnvSkyConfig(kind);
    const envScene = makeBackendScene(backendCtx);
    const geo = makeBackendSphereGeometry(backendCtx, 12, 24, 16);
    const mat = makeBackendShaderMaterial(backendCtx, {
      vertexShader: PMREM_HDR_SKY_VERT, fragmentShader: PMREM_HDR_SKY_FRAG,
      side: 'back', depthWrite: false,
      uniforms: {
        uZenithColor: { value: makeBackendVec3(backendCtx, ...cfg.zenith) },
        uHorizonColor: { value: makeBackendVec3(backendCtx, ...cfg.horizon) },
        uGroundColor: { value: makeBackendVec3(backendCtx, ...cfg.ground) },
        uSunDir: { value: makeBackendVec3(backendCtx, ...cfg.sunDir) },
        uSunColor: { value: makeBackendVec3(backendCtx, ...cfg.sunColor) },
        uSunIntensity: { value: cfg.sunIntensity },
      },
    });
    const dome = makeBackendMesh(backendCtx, geo, mat);
    envScene.add(dome);
    const rt = gen.fromScene(envScene, 0.02);
    envScene.remove(dome); geo?.dispose?.(); mat?.dispose?.();
    return rt;
  }

  function releaseTargets() {
    dayRt?.dispose?.(); nightRt?.dispose?.(); pmremGenerator?.dispose?.();
    dayRt = null; nightRt = null; pmremGenerator = null;
  }

  function applyToScene(nextScene = targetScene) {
    if (nextScene) targetScene = nextScene;
    if (!targetScene) return false;
    const activeRt = activeSlot === 'night' ? nightRt : dayRt;
    if (activeRt?.texture) targetScene.environment = activeRt.texture;
    if ('environmentIntensity' in targetScene) targetScene.environmentIntensity = iblIntensity;
    return Boolean(activeRt?.texture);
  }

  const onContextRestored = () => { if (!disposed && targetRenderer) bakeDualProbes(targetRenderer, targetScene); };

  function detachContextListener() {
    restoreListenerCanvas?.removeEventListener?.('webglcontextrestored', onContextRestored);
    restoreListenerCanvas = null;
  }

  function bakeDualProbes(nextRenderer = targetRenderer, nextScene = targetScene) {
    if (disposed) return { baked: false, mode: 'disposed' };
    if (nextRenderer) targetRenderer = nextRenderer;
    if (nextScene) targetScene = nextScene;
    releaseTargets();
    if (!canBakeGpu(targetRenderer)) {
      if (targetScene && 'environmentIntensity' in targetScene) targetScene.environmentIntensity = iblIntensity;
      return { baked: false, mode: 'headless_noop', activeSlot, iblIntensity };
    }
    pmremGenerator = makeBackendPmremGenerator(backendCtx, targetRenderer);
    pmremGenerator.compileCubemapShader?.();
    dayRt = bakeSingleSkyTarget(pmremGenerator, 'day');
    nightRt = bakeSingleSkyTarget(pmremGenerator, 'night');
    bakeCount += 1;

    detachContextListener();
    const domCanvas = targetRenderer.domElement || null;
    if (domCanvas?.addEventListener) {
      domCanvas.addEventListener('webglcontextrestored', onContextRestored);
      restoreListenerCanvas = domCanvas;
    }
    applyToScene(targetScene);
    return { baked: true, mode: 'gpu_dual_pmrem', activeSlot, iblIntensity, bakeCount };
  }

  function setActiveSlot(slot) {
    activeSlot = slot === 'night' ? 'night' : 'day';
    applyToScene(targetScene);
    return activeSlot;
  }

  function setIblIntensity(value) {
    iblIntensity = clampScalar(sanitizeFinite(value, iblIntensity), 0, 2.5);
    if (targetScene && 'environmentIntensity' in targetScene) targetScene.environmentIntensity = iblIntensity;
    return iblIntensity;
  }

  function syncWithDiurnal({ nightFactor = 0, recommendedIblIntensity = null } = {}) {
    const nextSlot = clamp01(sanitizeFinite(nightFactor, 0)) >= 0.62 ? 'night' : 'day';
    if (nextSlot !== activeSlot) activeSlot = nextSlot;
    if (recommendedIblIntensity !== null && recommendedIblIntensity !== undefined) {
      iblIntensity = clampScalar(sanitizeFinite(recommendedIblIntensity, iblIntensity), 0, 2.5);
    }
    applyToScene(targetScene);
    return { activeSlot, iblIntensity };
  }

  function getEstimatedVramBytes() {
    if (!dayRt && !nightRt) return 0;
    const perProbe = Math.round(safeRes * safeRes * 6 * 8 * 1.33);
    return (dayRt ? perProbe : 0) + (nightRt ? perProbe : 0);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    detachContextListener();
    if (targetScene && (targetScene.environment === dayRt?.texture || targetScene.environment === nightRt?.texture)) {
      targetScene.environment = null;
    }
    releaseTargets();
    targetScene = null; targetRenderer = null;
  }

  if (targetRenderer) bakeDualProbes(targetRenderer, targetScene);

  return {
    get activeSlot() { return activeSlot; },
    get iblIntensity() { return iblIntensity; },
    get dayTexture() { return dayRt?.texture || null; },
    get nightTexture() { return nightRt?.texture || null; },
    get hasGpuTextures() { return Boolean(dayRt?.texture && nightRt?.texture); },
    get bakeCount() { return bakeCount; },
    get disposed() { return disposed; },
    bakeDualProbes, applyToScene, setActiveSlot, setIblIntensity, syncWithDiurnal, getEstimatedVramBytes,
    getDiagnostics: () => ({ activeSlot, iblIntensity, resolution: safeRes, hasDayTexture: Boolean(dayRt?.texture), hasNightTexture: Boolean(nightRt?.texture), bakeCount, estimatedVramBytes: getEstimatedVramBytes(), disposed }),
    dispose,
  };
}
