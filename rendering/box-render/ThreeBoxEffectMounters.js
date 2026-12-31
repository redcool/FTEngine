// ThreeBoxEffectMounters.js — L2 Box 渲染子域真 Three.js GPU 薄挂载器：室外云影 + 3D 体积扫描波前（FTEngine v0.3.3.0 · R1-DEF-08 · SPEC-ENG-KISS-001 <= 350L）。
// 核心纪律：
//   1. mountBoxCloudShadowToThree：室外地表流动云影投影 Mesh，uIsInterior=1.0 时严格清零绝不穿透室内屋顶；
//   2. mountBoxScanToThree：3D 体积雷达扫描波前 Mesh，网格透明度硬钳制 <= 0.28、接入 WarFog 零泄密门控、移动端严禁硬件 AdditiveBlending；
//   3. enabled: false 严格 0 VRAM / 0 DC，支持 ±100m 原点漂移与 4 轮挂载/销毁显存 +0/+0。

import { SAFE_BLEND_INTENTS } from '../common/GpuTextureAndBufferTools.js';
import { createFTGraphicsSync } from '../graphics/FtGraphicsContext.js';
import { BOX_SCAN_CONTRACT } from './BoxScanVolume.js';
import {
  resolveRenderingBackend, makeBackendColor, makeBackendMesh, makeBackendPlaneGeometry,
  makeBackendShaderMaterialWithBlending, makeBackendVec2, makeBackendVec4,
} from '../../backend-adapter/index.js';

export const THREE_GLSL3_BOX_CLOUD_SHADOW_VERT = /* glsl */ `
out vec3 vWorldPos;
out vec2 vUv;

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const THREE_GLSL3_BOX_CLOUD_SHADOW_FRAG = /* glsl */ `
precision highp float;

in vec3 vWorldPos;
in vec2 vUv;

uniform vec2 uCloudOffset;
uniform vec2 uOriginOffset;
uniform float uCloudScale;
uniform float uCloudCoverage;
uniform float uCloudDarkness;
uniform float uIsInterior;

out vec4 fragColor;

float ftCloudHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float ftCloudNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(ftCloudHash(i), ftCloudHash(i + vec2(1.0, 0.0)), u.x),
    mix(ftCloudHash(i + vec2(0.0, 1.0)), ftCloudHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

void main() {
  float exteriorMask = 1.0 - clamp(uIsInterior, 0.0, 1.0);
  if (exteriorMask <= 0.001 || uCloudDarkness <= 0.001) discard;
  vec2 gxz = vWorldPos.xz - uOriginOffset;
  vec2 p = gxz * uCloudScale + uCloudOffset;
  float n = ftCloudNoise(p) * 0.68 + ftCloudNoise(p * 2.13 + vec2(4.7, 1.9)) * 0.32;
  float edgeFade = smoothstep(0.0, 0.12, vUv.x) * smoothstep(1.0, 0.88, vUv.x)
    * smoothstep(0.0, 0.12, vUv.y) * smoothstep(1.0, 0.88, vUv.y);
  float cloudMask = smoothstep(1.0 - clamp(uCloudCoverage, 0.05, 0.95), 1.0, n) * edgeFade;
  float alpha = clamp(cloudMask * clamp(uCloudDarkness, 0.0, 0.72) * exteriorMask, 0.0, 0.72);
  if (alpha <= 0.005) discard;
  fragColor = vec4(0.03, 0.06, 0.11, alpha);
}
`;

export const THREE_GLSL3_BOX_SCAN_VERT = /* glsl */ `
out vec3 vWorldPos;
out vec3 vLocalPos;

void main() {
  vLocalPos = position;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const THREE_GLSL3_BOX_SCAN_FRAG = /* glsl */ `
precision highp float;

in vec3 vWorldPos;
in vec3 vLocalPos;

uniform vec4 uScanOriginRadius; // xyz=scanOrigin, w=currentRadius
uniform vec4 uScanParams;       // x=ringWidth, y=gridSpacing, z=gridAlpha(<=0.28), w=maxRadius
uniform vec3 uRingColor;
uniform float uOpacity;
uniform float uWarFogMask;
uniform vec2 uOriginOffset;

out vec4 fragColor;

void main() {
  if (uWarFogMask <= 0.01 || uScanOriginRadius.w <= 0.05) discard;
  vec3 rel = vWorldPos - uScanOriginRadius.xyz;
  float dist = length(rel);
  float curR = uScanOriginRadius.w;
  float ringW = max(0.25, uScanParams.x);
  if (dist > curR + ringW * 0.6 || dist > uScanParams.w) discard;

  float ringBand = 1.0 - smoothstep(0.0, ringW, abs(curR - dist));
  float trailFade = clamp(1.0 - max(0.0, curR - dist) / max(1.0, ringW * 4.0), 0.0, 1.0);
  vec2 gxz = (vWorldPos.xz - uOriginOffset) / max(0.25, uScanParams.y);
  vec2 g = abs(fract(gxz - 0.5) - 0.5) / max(fwidth(gxz), vec2(0.001));
  float gridLine = 1.0 - clamp(min(g.x, g.y), 0.0, 1.0);
  float clampedGridAlpha = min(0.28, max(0.0, uScanParams.z));

  float alpha = clamp((ringBand * 0.78 + gridLine * trailFade * clampedGridAlpha) * uOpacity * uWarFogMask, 0.0, 0.92);
  if (alpha < 0.01) discard;
  fragColor = vec4(uRingColor * (1.0 + ringBand * 0.45), alpha);
}
`;

/**
 * 挂载室外流动云影投影 Mesh（isInterior=true 自动清零，enabled: false 0 VRAM，4 轮 +0/+0）。
 */
export function mountBoxCloudShadowToThree({
  THREE = null,
  backendAdapter = null,
  scene = null,
  graphics = null,
  cloudShadowPass = null,
  enabled = true,
  deviceProfile = null,
  areaSize = [64, 64],
  position = [0, 0.04, 0],
  cloudScale = 0.036,
  coverage = 0.58,
  darkness = 0.42,
  windSpeed = [1.8, 1.1],
} = {}) {
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  if (!backendCtx.hasBackend) throw new Error('mountBoxCloudShadowToThree 需要 THREE|backendAdapter');

  let active = Boolean(enabled);
  let elapsedSeconds = 0;
  let originAccumX = 0;
  let originAccumY = 0;
  let originAccumZ = 0;
  let isInteriorFlag = false;
  let mesh = null;
  let geometry = null;
  let material = null;
  let disposed = false;
  const ownsGraphics = !graphics;
  const gfx = graphics || createFTGraphicsSync({ THREE: backendCtx.rawThree || THREE, deviceProfile });
  const cloudBlend = gfx.resolveBlending(SAFE_BLEND_INTENTS.ALPHA, { deviceProfile });

  const wM = Math.max(4, Number(areaSize?.[0] ?? 64) || 64);
  const dM = Math.max(4, Number(areaSize?.[1] ?? 64) || 64);

  function allocateGpu() {
    if (mesh || disposed || !active) return;
    geometry = makeBackendPlaneGeometry(backendCtx, wM, dM, 1, 1);
    if (typeof geometry?.rotateX === 'function') geometry.rotateX(-Math.PI / 2);
    material = makeBackendShaderMaterialWithBlending(backendCtx, {
      glsl3: true,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      blending: cloudBlend.blending,
      premultipliedAlpha: cloudBlend.premultipliedAlpha,
      uniforms: {
        uCloudOffset: { value: makeBackendVec2(backendCtx, 0, 0) },
        uOriginOffset: { value: makeBackendVec2(backendCtx, originAccumX, originAccumZ) },
        uCloudScale: { value: cloudScale },
        uCloudCoverage: { value: coverage },
        uCloudDarkness: { value: darkness },
        uIsInterior: { value: isInteriorFlag ? 1.0 : 0.0 },
      },
      vertexShader: THREE_GLSL3_BOX_CLOUD_SHADOW_VERT,
      fragmentShader: THREE_GLSL3_BOX_CLOUD_SHADOW_FRAG,
    });
    mesh = makeBackendMesh(backendCtx, geometry, material);
    mesh.position.set((Number(position[0]) || 0) + originAccumX, (Number(position[1]) || 0.04) + originAccumY, (Number(position[2]) || 0) + originAccumZ);
    mesh.renderOrder = 3;
    if (scene && typeof scene.add === 'function') scene.add(mesh);
  }

  function teardownGpu() {
    if (mesh && scene && typeof scene.remove === 'function') scene.remove(mesh);
    geometry?.dispose?.();
    material?.dispose?.();
    mesh = null;
    geometry = null;
    material = null;
  }

  if (active) allocateGpu();

  function setEnabled(next) {
    if (disposed) return false;
    const flag = Boolean(next);
    if (flag === active) return active;
    active = flag;
    if (active) allocateGpu();
    else teardownGpu();
    return active;
  }

  function update(dtSeconds = 1 / 60, { isInterior = false } = {}) {
    if (disposed || !active || !material) return { drawCalls: 0, isInterior: Boolean(isInterior) };
    const dt = Math.max(0, Number(dtSeconds) || 0);
    elapsedSeconds += dt;
    isInteriorFlag = Boolean(isInterior);
    if (cloudShadowPass && typeof cloudShadowPass.update === 'function') cloudShadowPass.update(dt);
    const wx = Number(windSpeed?.[0] ?? 1.8) || 0;
    const wz = Number(windSpeed?.[1] ?? 1.1) || 0;
    material.uniforms.uCloudOffset.value.set(elapsedSeconds * wx * cloudScale, elapsedSeconds * wz * cloudScale);
    material.uniforms.uOriginOffset.value.set(originAccumX, originAccumZ);
    material.uniforms.uIsInterior.value = isInteriorFlag ? 1.0 : 0.0;
    if (mesh) mesh.visible = !isInteriorFlag;
    return { drawCalls: isInteriorFlag ? 0 : 1, isInterior: isInteriorFlag };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = Number(dx) || 0;
    const sy = Number(dy) || 0;
    const sz = Number(dz) || 0;
    originAccumX += sx;
    originAccumY += sy;
    originAccumZ += sz;
    if (cloudShadowPass && typeof cloudShadowPass.applyOriginShift === 'function') {
      cloudShadowPass.applyOriginShift(sx, sy, sz);
    }
    if (mesh?.position) {
      mesh.position.x += sx; mesh.position.y += sy; mesh.position.z += sz;
    }
    if (material?.uniforms?.uOriginOffset?.value) {
      material.uniforms.uOriginOffset.value.set(originAccumX, originAccumZ);
    }
  }

  function dispose() {
    if (disposed) return;
    teardownGpu();
    active = false;
    if (ownsGraphics) gfx.dispose();
    disposed = true;
  }

  return {
    get mesh() { return mesh; },
    get enabled() { return active; },
    get graphics() { return gfx; },
    setEnabled,
    update,
    applyOriginShift,
    getMemoryBytes: () => (active && geometry ? 256 : 0),
    getDiagnostics: () => ({
      mounterName: 'ThreeBoxCloudShadowMounter',
      usesFtGraphics: true,
      renderBackend: gfx.renderBackend,
      enabled: active,
      isInterior: isInteriorFlag,
      memoryBytes: active && geometry ? 256 : 0,
      drawCalls: active && mesh && !isInteriorFlag ? 1 : 0,
      disposed,
    }),
    dispose,
  };
}

/**
 * 挂载 3D 体积雷达扫描波前 Mesh（网格透明度 <= 0.28 + WarFog 门控 + 移动端禁硬件 AdditiveBlending + 4 轮 +0/+0）。
 */
export function mountBoxScanToThree({
  THREE = null,
  backendAdapter = null,
  scene = null,
  graphics = null,
  boxScanVolume = null,
  enabled = true,
  deviceProfile = null,
  maxRadius = 26.0,
  ringWidth = 2.4,
  gridSpacing = 2.0,
  gridAlpha = 0.24,
  ringColorHex = BOX_SCAN_CONTRACT.defaultRingColorHex,
  position = [0, 0.08, 0],
  opacity = 0.88,
} = {}) {
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  if (!backendCtx.hasBackend) throw new Error('mountBoxScanToThree 需要 THREE|backendAdapter');

  let active = Boolean(enabled);
  let originAccumX = 0;
  let originAccumY = 0;
  let originAccumZ = 0;
  let currentRadius = 0;
  let pulseActive = false;
  let warFogMask = 1.0;
  const clampedGridAlpha = Math.min(BOX_SCAN_CONTRACT.maxGridAlpha, Math.max(0, Number(gridAlpha) || 0.24));
  const ownsGraphics = !graphics;
  const gfx = graphics || createFTGraphicsSync({ THREE: backendCtx.rawThree || THREE, deviceProfile });
  const blendPolicy = gfx.resolveBlending(SAFE_BLEND_INTENTS.LOCAL_SPARK, { deviceProfile });

  let mesh = null;
  let geometry = null;
  let material = null;
  let disposed = false;

  function allocateGpu() {
    if (mesh || disposed || !active) return;
    geometry = makeBackendPlaneGeometry(backendCtx, maxRadius * 2, maxRadius * 2, 1, 1);
    if (typeof geometry?.rotateX === 'function') geometry.rotateX(-Math.PI / 2);
    material = makeBackendShaderMaterialWithBlending(backendCtx, {
      glsl3: true,
      transparent: true,
      depthWrite: false,
      side: 'double',
      blending: blendPolicy.blending,
      premultipliedAlpha: blendPolicy.premultipliedAlpha,
      uniforms: {
        uScanOriginRadius: { value: makeBackendVec4(backendCtx, (Number(position[0]) || 0) + originAccumX, (Number(position[1]) || 0.08) + originAccumY, (Number(position[2]) || 0) + originAccumZ, 0) },
        uScanParams: { value: makeBackendVec4(backendCtx, ringWidth, gridSpacing, clampedGridAlpha, maxRadius) },
        uRingColor: { value: makeBackendColor(backendCtx, ringColorHex) || { hex: ringColorHex } },
        uOpacity: { value: opacity },
        uWarFogMask: { value: warFogMask },
        uOriginOffset: { value: makeBackendVec2(backendCtx, originAccumX, originAccumZ) },
      },
      vertexShader: THREE_GLSL3_BOX_SCAN_VERT,
      fragmentShader: THREE_GLSL3_BOX_SCAN_FRAG,
    });
    mesh = makeBackendMesh(backendCtx, geometry, material);
    mesh.position.set((Number(position[0]) || 0) + originAccumX, (Number(position[1]) || 0.08) + originAccumY, (Number(position[2]) || 0) + originAccumZ);
    mesh.renderOrder = 8;
    if (scene && typeof scene.add === 'function') scene.add(mesh);
  }

  function teardownGpu() {
    if (mesh && scene && typeof scene.remove === 'function') scene.remove(mesh);
    geometry?.dispose?.();
    material?.dispose?.();
    mesh = null;
    geometry = null;
    material = null;
  }

  if (active) allocateGpu();

  function setEnabled(next) {
    if (disposed) return false;
    const flag = Boolean(next);
    if (flag === active) return active;
    active = flag;
    if (active) allocateGpu();
    else teardownGpu();
    return active;
  }

  function triggerPulse(originOverride = null) {
    pulseActive = true;
    currentRadius = 0.2;
    if (originOverride && mesh?.position) {
      mesh.position.set(Number(originOverride[0]) || 0, Number(originOverride[1]) || 0.08, Number(originOverride[2]) || 0);
    }
    if (boxScanVolume && typeof boxScanVolume.triggerPulse === 'function') {
      boxScanVolume.triggerPulse(originOverride || undefined);
    }
  }

  function update(dtSeconds = 1 / 60, { expansionSpeed = 14.0, warFogVisible = 1.0, loopPulse = false } = {}) {
    if (disposed || !active || !material) return { drawCalls: 0, currentRadius: 0 };
    const dt = Math.max(0, Number(dtSeconds) || 0);
    warFogMask = Math.max(0, Math.min(1, Number(warFogVisible) ?? 1.0));
    if (boxScanVolume && typeof boxScanVolume.update === 'function') {
      const s = boxScanVolume.update(dt);
      if (s && Number.isFinite(s.currentRadius)) {
        currentRadius = s.currentRadius;
        pulseActive = Boolean(s.active);
      }
    } else if (pulseActive) {
      currentRadius += dt * Math.max(0.5, Number(expansionSpeed) || 14.0);
      if (currentRadius > maxRadius) {
        if (loopPulse) currentRadius = 0.2;
        else { pulseActive = false; currentRadius = 0; }
      }
    }
    const u = material.uniforms;
    u.uScanOriginRadius.value.set(mesh.position.x, mesh.position.y, mesh.position.z, currentRadius);
    u.uWarFogMask.value = warFogMask;
    u.uOriginOffset.value.set(originAccumX, originAccumZ);
    mesh.visible = pulseActive && currentRadius > 0.05 && warFogMask > 0.01;
    return { drawCalls: mesh.visible ? 1 : 0, currentRadius };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = Number(dx) || 0;
    const sy = Number(dy) || 0;
    const sz = Number(dz) || 0;
    originAccumX += sx;
    originAccumY += sy;
    originAccumZ += sz;
    if (boxScanVolume && typeof boxScanVolume.applyOriginShift === 'function') boxScanVolume.applyOriginShift(sx, sy, sz);
    if (mesh?.position) {
      mesh.position.x += sx; mesh.position.y += sy; mesh.position.z += sz;
    }
    if (material?.uniforms?.uOriginOffset?.value) {
      material.uniforms.uOriginOffset.value.set(originAccumX, originAccumZ);
    }
  }

  function dispose() {
    if (disposed) return;
    teardownGpu();
    active = false;
    if (ownsGraphics) gfx.dispose();
    disposed = true;
  }

  return {
    get mesh() { return mesh; },
    get enabled() { return active; },
    get graphics() { return gfx; },
    blendPolicy,
    setEnabled, triggerPulse, update, applyOriginShift,
    getMemoryBytes: () => (active && geometry ? 256 : 0),
    getDiagnostics: () => ({
      mounterName: 'ThreeBoxScanMounter',
      usesFtGraphics: true,
      renderBackend: gfx.renderBackend,
      enabled: active,
      currentRadius,
      clampedGridAlpha,
      warFogMask,
      hardwareAdditiveForbidden: blendPolicy.hardwareAdditiveForbidden,
      memoryBytes: active && geometry ? 256 : 0,
      drawCalls: active && mesh?.visible ? 1 : 0,
      disposed,
    }),
    dispose,
  };
}
