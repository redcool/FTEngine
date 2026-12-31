// TrailRenderer.js — L2 打击感拖尾渲染器主调度器（FTEngine v0.3.0.0 · 决策 #63 Phase L3A）。
// 核心能力：
//   1. 支持 blade（双锚点刀光弧面）与 projectile（朝相机 Billboard 弹道）双模式；
//   2. 预分配固定缓冲 + 预分配 outSummary 槽位，稳态 1,000 帧写入与重建严格 0 堆分配；
//   3. 严格接入 GpuTextureAndBufferTools.resolveSafeBlendingMode（移动端/iOS 与 0 伤冷铁禁硬件 AdditiveBlending）与 DeviceDispatchTools 减动效限幅；
//   4. 原生支持 ±100m 原点漂移无撕裂与真实 Three.js WebGL2 ShaderMaterial（GLSL 300 es 经 audit-shaders 真编译+linkProgram 验证）。

import { clampScalar, sanitizeFinite } from '../../core/NumericGuards.js';
import {
  createReducedMotionPolicy,
  detectRuntimeDeviceProfile,
} from '../../core/DeviceDispatchTools.js';
import {
  SAFE_BLEND_INTENTS,
  resolveSafeBlendingMode,
} from '../common/GpuTextureAndBufferTools.js';
import {
  TRAIL_MODES,
  buildTrailRibbonVerticesInto,
  clearTrailRibbonRingBuffer,
  createTrailMeshBuffers,
  createTrailRibbonRingBuffer,
  markTrailRibbonBreak,
  pushTrailSample,
  shiftTrailRibbonOrigin,
  stepTrailRibbonAges,
} from './TrailRibbonGeometry.js';
import {
  resolveRenderingBackend, makeBackendBufferGeometry, makeBackendBufferAttribute,
  makeBackendShaderMaterialWithBlending, makeBackendMesh, makeBackendVec3,
} from '../../backend-adapter/index.js';

export const THREE_GLSL3_TRAIL_VERT = /* glsl */ `
in float aAlpha;

out vec2 vUv;
out float vAlpha;

void main() {
  vUv = uv;
  vAlpha = aAlpha;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const THREE_GLSL3_TRAIL_FRAG = /* glsl */ `
precision highp float;

in vec2 vUv;
in float vAlpha;

uniform vec3 uCoreColor;
uniform vec3 uEdgeColor;
uniform float uOpacity;
uniform float uIntensityCap;
uniform float uEmissiveGain;
uniform float uPremultipliedAlpha;
uniform float uHasTrailMap;
uniform sampler2D uTrailMap;

out vec4 fragColor;

void main() {
  float across = abs(vUv.y - 0.5) * 2.0;
  float coreFactor = pow(clamp(1.0 - across, 0.0, 1.0), 1.65);
  float headBoost = smoothstep(1.0, 0.0, vUv.x);
  float edgeFade = smoothstep(1.0, 0.12, across);
  vec4 mapSample = uHasTrailMap > 0.5 ? texture(uTrailMap, vUv) : vec4(1.0);
  float alpha = clamp(vAlpha * edgeFade * uOpacity * mapSample.a, 0.0, 1.0);
  if (alpha <= 0.002) {
    discard;
  }
  vec3 color = mix(uEdgeColor, uCoreColor, coreFactor) * mapSample.rgb * (0.72 + 0.48 * headBoost) * uEmissiveGain;
  color = min(color, vec3(uIntensityCap));
  vec3 outRgb = mix(color, color * alpha, step(0.5, uPremultipliedAlpha));
  fragColor = vec4(outRgb, alpha);
}
`;

function hexToRgbTuple(hex, fallbackR, fallbackG, fallbackB) {
  if (Array.isArray(hex) && hex.length >= 3) {
    return [
      clampScalar(sanitizeFinite(hex[0], fallbackR), 0, 3.5),
      clampScalar(sanitizeFinite(hex[1], fallbackG), 0, 3.5),
      clampScalar(sanitizeFinite(hex[2], fallbackB), 0, 3.5),
    ];
  }
  if (typeof hex === 'string') {
    const cleaned = hex.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
      const n = parseInt(cleaned, 16);
      return [((n >> 16) & 0xff) / 255, ((n >> 8) & 0xff) / 255, (n & 0xff) / 255];
    }
    if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
      return [
        parseInt(cleaned[0] + cleaned[0], 16) / 255,
        parseInt(cleaned[1] + cleaned[1], 16) / 255,
        parseInt(cleaned[2] + cleaned[2], 16) / 255,
      ];
    }
  }
  if (typeof hex === 'number' && Number.isFinite(hex)) {
    const n = Math.trunc(hex) & 0xffffff;
    return [((n >> 16) & 0xff) / 255, ((n >> 8) & 0xff) / 255, (n & 0xff) / 255];
  }
  return [fallbackR, fallbackG, fallbackB];
}

/**
 * 创建 L2 打击感拖尾渲染器（零 DOM / 零 Three.js 硬依赖核心调度器，可挂载至 Three.js 或无头单测）。
 * @param {object} [options]
 */
export function createTrailRenderer(options = {}) {
  const maxSamples = Math.max(4, Math.min(256, Math.trunc(sanitizeFinite(options.maxSamples, 32))));
  let mode = options.mode === TRAIL_MODES.PROJECTILE ? TRAIL_MODES.PROJECTILE : TRAIL_MODES.BLADE;
  let lifetimeSeconds = Math.max(0.02, sanitizeFinite(options.lifetimeSeconds, 0.22));
  let widthMeters = Math.max(0.01, sanitizeFinite(options.widthMeters, 0.24));
  let tailTaper = clampScalar(sanitizeFinite(options.tailTaper, 0.78), 0, 0.98);
  let minDistanceMeters = Math.max(0, sanitizeFinite(options.minDistanceMeters, 0.005));
  let opacity = clampScalar(sanitizeFinite(options.opacity, 0.92), 0, 1);
  let emissiveGain = clampScalar(sanitizeFinite(options.emissiveGain, 1.0), 0.1, 3.5);
  let hdrIntensityCap = clampScalar(sanitizeFinite(options.hdrIntensityCap, 3.5), 0.5, 3.5);
  let trailMapTexture = options.trailMap || null;

  const coreColorRgb = hexToRgbTuple(options.coreColor ?? options.colorHex, 1.0, 0.92, 0.72);
  const edgeColorRgb = hexToRgbTuple(options.edgeColor, 0.95, 0.42, 0.14);

  const deviceProfile = options.deviceProfile || detectRuntimeDeviceProfile();
  const ownsReducedMotionPolicy = !options.reducedMotionPolicy;
  const reducedMotionPolicy =
    options.reducedMotionPolicy || createReducedMotionPolicy(deviceProfile, options.eventBus || null);

  const blendIntent = options.blendIntent || SAFE_BLEND_INTENTS.LOCAL_SPARK;
  const allowDesktopControlledAdditive = Boolean(options.allowDesktopControlledAdditive);
  let blendPolicy = resolveSafeBlendingMode(options.THREE || null, blendIntent, deviceProfile, {
    allowDesktopControlledAdditive,
  });

  const ring = createTrailRibbonRingBuffer(maxSamples);
  const meshBuffers = createTrailMeshBuffers(maxSamples);

  // 预分配复用配置与输出槽位，确保稳态 update() 严格 0 堆分配
  const buildOptionsSlot = {
    mode,
    widthScale: 1.0,
    alphaScale: 1.0,
    tailTaper,
  };
  const summarySlot = {
    mode,
    activeSampleCount: 0,
    vertexCount: 0,
    indexCount: 0,
    alphaScale: 1.0,
    widthScale: 1.0,
    drawCalls: 0,
    hardwareAdditiveForbidden: blendPolicy.hardwareAdditiveForbidden,
  };

  let originShiftCount = 0;
  let emittedSampleCount = 0;
  let disposed = false;

  function emitBladeSample(rootPos, tipPos, customLifetime = lifetimeSeconds) {
    if (disposed || !rootPos || !tipPos) return false;
    const isRA = Array.isArray(rootPos), isTA = Array.isArray(tipPos);
    const pushed = pushTrailSample(
      ring,
      isRA ? rootPos[0] : rootPos.x, isRA ? rootPos[1] : rootPos.y, isRA ? rootPos[2] : rootPos.z,
      isTA ? tipPos[0] : tipPos.x, isTA ? tipPos[1] : tipPos.y, isTA ? tipPos[2] : tipPos.z,
      customLifetime, widthMeters, minDistanceMeters
    );
    emittedSampleCount += 1;
    return pushed;
  }

  function emitProjectileSample(pos, customWidth = widthMeters, customLifetime = lifetimeSeconds) {
    if (disposed || !pos) return false;
    const isA = Array.isArray(pos);
    const px = isA ? pos[0] : pos.x, py = isA ? pos[1] : pos.y, pz = isA ? pos[2] : pos.z;
    const pushed = pushTrailSample(ring, px, py, pz, px, py, pz, customLifetime, customWidth, minDistanceMeters);
    emittedSampleCount += 1;
    return pushed;
  }

  function emitSample(sample) {
    if (!sample) return false;
    if (sample.root && sample.tip) {
      return emitBladeSample(sample.root, sample.tip, sample.lifetime ?? lifetimeSeconds);
    }
    const p = sample.position || sample;
    return emitProjectileSample(p, sample.width ?? widthMeters, sample.lifetime ?? lifetimeSeconds);
  }

  /**
   * 推进丝带年龄并原地重建顶点缓冲（稳态 1,000 帧严格 0 堆对象分配）。
   */
  function update(dtSeconds, cameraPos = null, outSummary = summarySlot) {
    if (disposed) {
      outSummary.activeSampleCount = 0;
      outSummary.vertexCount = 0;
      outSummary.indexCount = 0;
      outSummary.drawCalls = 0;
      return outSummary;
    }

    stepTrailRibbonAges(ring, dtSeconds);

    const rmState = reducedMotionPolicy.getState();
    const alphaScale = rmState.enabled ? Math.min(0.5, rmState.bloomScale) : 1.0;
    const widthScale = rmState.enabled ? 0.8 : 1.0;

    buildOptionsSlot.mode = mode;
    buildOptionsSlot.widthScale = widthScale;
    buildOptionsSlot.alphaScale = alphaScale;
    buildOptionsSlot.tailTaper = tailTaper;

    buildTrailRibbonVerticesInto(ring, cameraPos, buildOptionsSlot, meshBuffers);

    outSummary.mode = mode;
    outSummary.activeSampleCount = meshBuffers.activeSampleCount;
    outSummary.vertexCount = meshBuffers.vertexCount;
    outSummary.indexCount = meshBuffers.indexCount;
    outSummary.alphaScale = alphaScale;
    outSummary.widthScale = widthScale;
    outSummary.drawCalls = meshBuffers.indexCount > 0 ? 1 : 0;
    outSummary.hardwareAdditiveForbidden = blendPolicy.hardwareAdditiveForbidden;
    return outSummary;
  }

  function applyOriginShift(dx, dy, dz) {
    if (disposed) return 0;
    originShiftCount += 1;
    return shiftTrailRibbonOrigin(ring, dx, dy, dz);
  }

  function clear() {
    clearTrailRibbonRingBuffer(ring);
    meshBuffers.activeSampleCount = 0;
    meshBuffers.vertexCount = 0;
    meshBuffers.indexCount = 0;
  }

  function breakStrip() {
    if (!disposed) markTrailRibbonBreak(ring);
  }

  function resolveBlendingForThree(threeNamespace, overrideIntent = blendIntent, overrideOptions = null) {
    blendPolicy = resolveSafeBlendingMode(
      threeNamespace,
      overrideIntent,
      deviceProfile,
      overrideOptions || { allowDesktopControlledAdditive }
    );
    return blendPolicy;
  }

  function getDiagnostics() {
    return {
      mode,
      maxSamples,
      activeSampleCount: meshBuffers.activeSampleCount,
      vertexCount: meshBuffers.vertexCount,
      indexCount: meshBuffers.indexCount,
      emittedSampleCount,
      originShiftCount,
      reducedMotionEnabled: reducedMotionPolicy.getState().enabled,
      blendPolicy,
      coreColorRgb: [...coreColorRgb],
      edgeColorRgb: [...edgeColorRgb],
      emissiveGain,
      opacity,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    clear();
    if (ownsReducedMotionPolicy && typeof reducedMotionPolicy.dispose === 'function') {
      reducedMotionPolicy.dispose();
    }
    disposed = true;
  }

  return {
    emitBladeSample,
    emitProjectileSample,
    emitSample,
    update,
    applyOriginShift,
    breakStrip,
    clear,
    setMode: (nextMode) => {
      mode = nextMode === TRAIL_MODES.PROJECTILE ? TRAIL_MODES.PROJECTILE : TRAIL_MODES.BLADE;
    },
    setColors: (coreHex, edgeHex) => {
      const c = hexToRgbTuple(coreHex, coreColorRgb[0], coreColorRgb[1], coreColorRgb[2]);
      const e = hexToRgbTuple(edgeHex, edgeColorRgb[0], edgeColorRgb[1], edgeColorRgb[2]);
      coreColorRgb[0] = c[0];
      coreColorRgb[1] = c[1];
      coreColorRgb[2] = c[2];
      edgeColorRgb[0] = e[0];
      edgeColorRgb[1] = e[1];
      edgeColorRgb[2] = e[2];
    },
    setOpacity: (nextOpacity) => {
      opacity = clampScalar(sanitizeFinite(nextOpacity, opacity), 0, 1);
    },
    setEmissiveGain: (gain) => {
      emissiveGain = clampScalar(sanitizeFinite(gain, emissiveGain), 0.1, 3.5);
    },
    setTrailMap: (tex) => {
      trailMapTexture = tex || null;
    },
    getMeshBuffers: () => meshBuffers,
    getRingBuffer: () => ring,
    getBlendPolicy: () => blendPolicy,
    getColors: () => ({
      coreColorRgb,
      edgeColorRgb,
      opacity,
      emissiveGain,
      hdrIntensityCap,
      trailMap: trailMapTexture,
    }),
    resolveBlendingForThree,
    getDiagnostics,
    dispose,
  };
}

/**
 * 将 TrailRenderer 挂载到真实 Three.js 场景（单 Mesh + 预分配 BufferAttribute + GLSL3 ShaderMaterial，dispose 4 轮显存 +0/+0）。
 * @param {{ THREE: object, scene?: object | null, trailRenderer: object, blendIntent?: string, deviceProfile?: object | null, allowDesktopControlledAdditive?: boolean, renderOrder?: number }} params
 */
export function mountTrailRendererToThree(params = {}) {
  const { THREE = null, backendAdapter = null, scene = null, trailRenderer } = params;
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  if (!backendCtx.hasBackend || !trailRenderer) {
    throw new Error('mountTrailRendererToThree 需要 THREE|backendAdapter 与 trailRenderer 实例');
  }

  const buffers = trailRenderer.getMeshBuffers();
  const blendPolicy = trailRenderer.resolveBlendingForThree(
    backendCtx.rawThree || THREE,
    params.blendIntent ?? trailRenderer.getBlendPolicy().intent,
    { allowDesktopControlledAdditive: Boolean(params.allowDesktopControlledAdditive) }
  );

  const geometry = makeBackendBufferGeometry(backendCtx);
  const positionAttr = makeBackendBufferAttribute(backendCtx, buffers.positions, 3, { dynamicDraw: true });
  const uvAttr = makeBackendBufferAttribute(backendCtx, buffers.uvs, 2, { dynamicDraw: true });
  const alphaAttr = makeBackendBufferAttribute(backendCtx, buffers.alphas, 1, { dynamicDraw: true });
  geometry.setAttribute('position', positionAttr);
  geometry.setAttribute('uv', uvAttr);
  geometry.setAttribute('aAlpha', alphaAttr);
  const indexAttr = makeBackendBufferAttribute(backendCtx, buffers.indices, 1, { dynamicDraw: true });
  geometry.setIndex(indexAttr);
  geometry.setDrawRange?.(0, 0);

  const { coreColorRgb, edgeColorRgb, opacity, emissiveGain, hdrIntensityCap, trailMap } = trailRenderer.getColors();
  const effectiveCap = Math.min(hdrIntensityCap, blendPolicy.hardwareAdditiveForbidden ? Math.min(hdrIntensityCap, 2.6) : hdrIntensityCap);
  const material = makeBackendShaderMaterialWithBlending(backendCtx, {
    glsl3: true,
    vertexShader: THREE_GLSL3_TRAIL_VERT,
    fragmentShader: THREE_GLSL3_TRAIL_FRAG,
    side: 'double',
    transparent: true,
    depthWrite: blendPolicy.depthWrite,
    blending: blendPolicy.blending,
    premultipliedAlpha: blendPolicy.premultipliedAlpha,
    uniforms: {
      uCoreColor: { value: makeBackendVec3(backendCtx, coreColorRgb[0], coreColorRgb[1], coreColorRgb[2]) },
      uEdgeColor: { value: makeBackendVec3(backendCtx, edgeColorRgb[0], edgeColorRgb[1], edgeColorRgb[2]) },
      uOpacity: { value: opacity },
      uIntensityCap: { value: effectiveCap },
      uEmissiveGain: { value: emissiveGain },
      uPremultipliedAlpha: { value: blendPolicy.premultipliedAlpha ? 1.0 : 0.0 },
      uHasTrailMap: { value: trailMap ? 1.0 : 0.0 },
      uTrailMap: { value: trailMap || null },
    },
  });

  const mesh = makeBackendMesh(backendCtx, geometry, material);
  mesh.frustumCulled = false;
  mesh.visible = false;
  mesh.renderOrder = Number.isFinite(params.renderOrder) ? params.renderOrder : 12;
  if (scene && typeof scene.add === 'function') {
    scene.add(mesh);
  }

  let disposed = false;

  function sync() {
    if (disposed) return 0;
    const drawCount = buffers.indexCount;
    mesh.visible = drawCount > 0;
    geometry.setDrawRange(0, drawCount);
    if (drawCount > 0) {
      positionAttr.needsUpdate = true;
      uvAttr.needsUpdate = true;
      alphaAttr.needsUpdate = true;
      indexAttr.needsUpdate = true;
    }
    const colors = trailRenderer.getColors();
    material.uniforms.uCoreColor.value.set(colors.coreColorRgb[0], colors.coreColorRgb[1], colors.coreColorRgb[2]);
    material.uniforms.uEdgeColor.value.set(colors.edgeColorRgb[0], colors.edgeColorRgb[1], colors.edgeColorRgb[2]);
    material.uniforms.uOpacity.value = colors.opacity;
    material.uniforms.uEmissiveGain.value = colors.emissiveGain;
    material.uniforms.uHasTrailMap.value = colors.trailMap ? 1.0 : 0.0;
    material.uniforms.uTrailMap.value = colors.trailMap || null;
    return drawCount;
  }

  function dispose() {
    if (disposed) return;
    if (scene && typeof scene.remove === 'function') scene.remove(mesh);
    geometry.dispose(); material.dispose(); disposed = true;
  }

  return { mesh, geometry, material, blendPolicy, sync, isDisposed: () => disposed, dispose };
}

export { TRAIL_MODES };
