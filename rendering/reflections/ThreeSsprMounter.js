// ThreeSsprMounter.js — L2 反射域真 Three.js 任意平面 SSPR / WebGL2 Box-Projected IBL 安全降级挂载器（FTEngine v0.3.4.0 · SPEC-ENG-KISS-001 <= 350L）。
// 核心纪律：
//   1. WebGL2 下严格 0 Compute 报错、0 额外 RT 显存，挂载实时 Box-Projected 平面菲涅耳反射面片（支持水平水面与垂直镜墙任意平面）；
//   2. WebGPU 下完整联通 SsprPlanarReflectionPass 任意平面 Compute 契约；
//   3. 严守零 DOM、零硬件 AdditiveBlending、enabled: false 严格 0 VRAM / 0 DC、±100m 漂移与 4 轮挂载/销毁显存 +0/+0。

import { QUALITY_TIERS } from '../../quality/QualityContracts.js';
import { SAFE_BLEND_INTENTS } from '../common/GpuTextureAndBufferTools.js';
import { createFTGraphicsSync } from '../graphics/FtGraphicsContext.js';
import {
  SSPR_DEFAULT_HORIZONTAL_WATER_PLANE,
  SSPR_MODES,
  createSsprPlanarReflectionPass,
  normalizeReflectionPlane,
} from './SsprPlanarReflectionPass.js';
import {
  resolveRenderingBackend, makeBackendMesh, makeBackendPlaneGeometry,
  makeBackendQuat, makeBackendShaderMaterialWithBlending, makeBackendVec3,
} from '../../backend-adapter/index.js';

export const THREE_GLSL3_SSPR_PLANAR_VERT = /* glsl */ `
out vec2 vUv;
out vec3 vWorldPos;
out vec3 vNormalWS;

void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vNormalWS = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const THREE_GLSL3_SSPR_PLANAR_FRAG = /* glsl */ `
precision highp float;

in vec2 vUv;
in vec3 vWorldPos;
in vec3 vNormalWS;

uniform float uTime;
uniform vec3 uSkyZenithColor;
uniform vec3 uSkyHorizonColor;
uniform vec3 uGroundBounceColor;
uniform vec3 uSunDir;
uniform vec3 uBoxMin;
uniform vec3 uBoxMax;
uniform float uRoughness;
uniform float uReflectivity;
uniform float uRippleStrength;
uniform float uOpacity;

out vec4 fragColor;

// Box-Projected IBL 反射方向校正（WebGL2 保底零 Compute 误差）
vec3 ftBoxProjectDir(vec3 worldPos, vec3 reflDir, vec3 bMin, vec3 bMax) {
  vec3 safeDir = reflDir + vec3(
    abs(reflDir.x) < 1e-4 ? 1e-4 : 0.0,
    abs(reflDir.y) < 1e-4 ? 1e-4 : 0.0,
    abs(reflDir.z) < 1e-4 ? 1e-4 : 0.0
  );
  vec3 tMax = (bMax - worldPos) / safeDir;
  vec3 tMin = (bMin - worldPos) / safeDir;
  vec3 tFar = max(tMax, tMin);
  float dist = max(0.05, min(min(tFar.x, tFar.y), tFar.z));
  vec3 hitPos = worldPos + safeDir * dist;
  vec3 center = (bMin + bMax) * 0.5;
  return normalize(hitPos - center);
}

void main() {
  vec3 baseN = normalize(vNormalWS);
  float r1 = sin(vWorldPos.x * 2.1 + uTime * 1.9 + vWorldPos.z * 1.4);
  float r2 = cos(vWorldPos.z * 2.5 - uTime * 1.6 - vWorldPos.x * 1.2);
  vec3 rippleOffset = vec3(r1, 0.0, r2) * uRippleStrength;
  vec3 N = normalize(baseN + rippleOffset * (1.0 - abs(baseN.y) * 0.35));
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 R = reflect(-V, N);
  vec3 projR = ftBoxProjectDir(vWorldPos, R, uBoxMin, uBoxMax);

  // 采样 Box-Projected 过程天穹/地平线/铁锈地面反射色
  float up = clamp(projR.y, -1.0, 1.0);
  vec3 envCol = up >= 0.0
    ? mix(uSkyHorizonColor, uSkyZenithColor, pow(up, 0.65))
    : mix(uSkyHorizonColor * 0.72, uGroundBounceColor, clamp(-up * 1.4, 0.0, 1.0));

  vec3 L = normalize(uSunDir);
  float sunSpec = pow(max(dot(R, L), 0.0), mix(96.0, 14.0, clamp(uRoughness, 0.0, 1.0)));
  vec3 sunGlint = vec3(1.0, 0.92, 0.76) * sunSpec * (1.15 - uRoughness * 0.7);

  float ndotv = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = mix(0.14, 1.0, pow(1.0 - ndotv, 4.0));
  vec3 col = envCol * (0.65 + 0.35 * (1.0 - uRoughness)) + sunGlint;

  // 边缘柔和过渡防硬矩形接缝
  vec2 edge = min(vUv, 1.0 - vUv);
  float edgeFade = smoothstep(0.0, 0.08, min(edge.x, edge.y));
  float alpha = clamp(uOpacity * fresnel * uReflectivity * edgeFade, 0.08, 0.92);
  fragColor = vec4(col, alpha);
}
`;

/**
 * 在真实 Three.js / 统一后端场景中挂载任意平面 SSPR（WebGPU）或 Box-Projected IBL 平面反射（WebGL2 零报错安全降级）。
 */
export function mountSsprReflectionToThree({
  THREE = null,
  backendAdapter = null,
  scene = null,
  graphics = null,
  enabled = true,
  backend = 'webgl2',
  deviceProfile = null,
  qualityTier = QUALITY_TIERS.HIGH,
  plane = SSPR_DEFAULT_HORIZONTAL_WATER_PLANE,
  width = 8.0,
  height = 8.0,
  position = [0, 0.03, 0],
  boxMin = [-18, -2, -18],
  boxMax = [18, 16, 18],
  roughness = 0.14,
  reflectivity = 0.88,
  rippleStrength = 0.035,
  opacity = 0.85,
  skyZenithColor = [0.16, 0.34, 0.62],
  skyHorizonColor = [0.68, 0.74, 0.80],
  groundBounceColor = [0.22, 0.19, 0.16],
} = {}) {
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  let isEnabled = Boolean(enabled);
  const ownsGraphics = !graphics;
  const gfx = graphics || createFTGraphicsSync({ THREE: backendCtx.rawThree || THREE, preferredBackend: backend, deviceProfile });
  const blendPolicy = gfx.resolveBlending(SAFE_BLEND_INTENTS.ALPHA, { deviceProfile });
  const resolvedBackend = graphics
    ? (gfx.computeBackend === 'webgpu' ? 'webgpu' : 'webgl2')
    : (String(backend || 'webgl2').toLowerCase() === 'webgpu' ? 'webgpu' : 'webgl2');
  let currentPlane = normalizeReflectionPlane(plane);
  const pos = [Number(position?.[0]) || 0, Number(position?.[1]) || 0, Number(position?.[2]) || 0];
  const bMin = [Number(boxMin?.[0]) || -18, Number(boxMin?.[1]) || -2, Number(boxMin?.[2]) || -18];
  const bMax = [Number(boxMax?.[0]) || 18, Number(boxMax?.[1]) || 16, Number(boxMax?.[2]) || 18];

  const ssprPass = createSsprPlanarReflectionPass({
    enabled: isEnabled,
    backend: resolvedBackend,
    graphics: gfx,
    qualityTier,
    plane: currentPlane,
  });

  let mesh = null;
  let geometry = null;
  let material = null;
  let memoryBytes = 0;
  let elapsed = 0;
  let originShiftTotal = [0, 0, 0];
  let disposed = false;

  function orientMeshToPlane() {
    if (!mesh) return;
    const [nx, ny, nz] = currentPlane;
    const targetVec = makeBackendVec3(backendCtx, nx, ny, nz);
    if (makeBackendQuat(backendCtx) && typeof targetVec?.normalize === 'function' && mesh.quaternion?.setFromUnitVectors) {
      mesh.quaternion.setFromUnitVectors(makeBackendVec3(backendCtx, 0, 0, 1), targetVec.normalize());
    } else if (mesh.rotation) {
      mesh.rotation.x = Math.abs(ny) > 0.7 ? -Math.PI * 0.5 : 0;
      mesh.rotation.y = Math.abs(nx) > 0.7 ? Math.PI * 0.5 : 0;
    }
  }

  function mountGpuIfNeeded() {
    if (!isEnabled || disposed || mesh || !backendCtx.hasBackend) return;
    geometry = makeBackendPlaneGeometry(backendCtx, Math.max(0.5, Number(width) || 8), Math.max(0.5, Number(height) || 8), 4, 4);
    material = makeBackendShaderMaterialWithBlending(backendCtx, {
      glsl3: true,
      transparent: true,
      depthWrite: false,
      blending: blendPolicy.blending,
      premultipliedAlpha: blendPolicy.premultipliedAlpha,
      side: 'double',
      uniforms: {
        uTime: { value: elapsed },
        uSkyZenithColor: { value: makeBackendVec3(backendCtx, skyZenithColor[0], skyZenithColor[1], skyZenithColor[2]) },
        uSkyHorizonColor: { value: makeBackendVec3(backendCtx, skyHorizonColor[0], skyHorizonColor[1], skyHorizonColor[2]) },
        uGroundBounceColor: { value: makeBackendVec3(backendCtx, groundBounceColor[0], groundBounceColor[1], groundBounceColor[2]) },
        uSunDir: { value: makeBackendVec3(backendCtx, 0.45, 0.82, 0.35) },
        uBoxMin: { value: makeBackendVec3(backendCtx, bMin[0] + originShiftTotal[0], bMin[1] + originShiftTotal[1], bMin[2] + originShiftTotal[2]) },
        uBoxMax: { value: makeBackendVec3(backendCtx, bMax[0] + originShiftTotal[0], bMax[1] + originShiftTotal[1], bMax[2] + originShiftTotal[2]) },
        uRoughness: { value: Math.max(0.02, Math.min(0.95, Number(roughness) || 0.14)) },
        uReflectivity: { value: Math.max(0.05, Math.min(1.0, Number(reflectivity) || 0.88)) },
        uRippleStrength: { value: Math.max(0.0, Math.min(0.25, Number(rippleStrength) || 0.035)) },
        uOpacity: { value: Math.max(0.1, Math.min(1.0, Number(opacity) || 0.85)) },
      },
      vertexShader: THREE_GLSL3_SSPR_PLANAR_VERT,
      fragmentShader: THREE_GLSL3_SSPR_PLANAR_FRAG,
    });
    if (!geometry || !material) { geometry?.dispose?.(); material?.dispose?.(); geometry = null; material = null; return; }
    mesh = makeBackendMesh(backendCtx, geometry, material, 'FtSsprPlanarReflectionSurface');
    if (!mesh) { geometry.dispose?.(); material.dispose?.(); geometry = null; material = null; return; }
    const mx = pos[0] + originShiftTotal[0];
    const my = pos[1] + originShiftTotal[1];
    const mz = pos[2] + originShiftTotal[2];
    if (mesh.position?.set) mesh.position.set(mx, my, mz);
    else if (mesh.position) { mesh.position.x = mx; mesh.position.y = my; mesh.position.z = mz; }
    orientMeshToPlane();
    if (scene && typeof scene.add === 'function') scene.add(mesh);

    memoryBytes = geometry.attributes?.position?.array?.byteLength || 1024;
  }

  function teardownGpu() {
    if (mesh && scene && typeof scene.remove === 'function') scene.remove(mesh);
    geometry?.dispose?.();
    material?.dispose?.();
    mesh = null;
    geometry = null;
    material = null;
    memoryBytes = 0;
  }

  if (isEnabled) mountGpuIfNeeded();

  function setEnabled(flag) {
    if (disposed) return false;
    isEnabled = Boolean(flag);
    ssprPass.setEnabled?.(isEnabled);
    if (isEnabled) mountGpuIfNeeded();
    else teardownGpu();
    return isEnabled;
  }

  function setPlane(nextPlane) {
    if (disposed) return currentPlane;
    currentPlane = normalizeReflectionPlane(nextPlane);
    ssprPass.setReflectionPlane?.(currentPlane);
    orientMeshToPlane();
    return currentPlane;
  }

  function update(dtSeconds = 1 / 60, { sunDirection = null, drsScale = 1.0 } = {}) {
    if (disposed || !isEnabled) return null;
    elapsed += Math.max(0, Number(dtSeconds) || 0);
    if (material?.uniforms) {
      if (material.uniforms.uTime) material.uniforms.uTime.value = elapsed;
      if (Array.isArray(sunDirection) && material.uniforms.uSunDir?.value?.set) {
        material.uniforms.uSunDir.value.set(sunDirection[0] || 0.45, sunDirection[1] || 0.82, sunDirection[2] || 0.35);
      }
    }
    const passDiag = ssprPass.update?.({ drsScale, plane: currentPlane }) || ssprPass.getDiagnostics?.() || null;
    return {
      mode: resolvedBackend === 'webgpu' ? SSPR_MODES.WEBGPU_ARBITRARY_PLANE : SSPR_MODES.WEBGL2_IBL_FALLBACK,
      drawCalls: mesh ? 1 : 0,
      passDiag,
    };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    if (disposed) return;
    const sx = Number(dx) || 0;
    const sy = Number(dy) || 0;
    const sz = Number(dz) || 0;
    originShiftTotal[0] += sx;
    originShiftTotal[1] += sy;
    originShiftTotal[2] += sz;
    const [nx, ny, nz, d] = currentPlane;
    currentPlane = normalizeReflectionPlane([nx, ny, nz, d - (nx * sx + ny * sy + nz * sz)]);
    ssprPass.setReflectionPlane?.(currentPlane);
    if (mesh?.position) {
      mesh.position.x += sx;
      mesh.position.y += sy;
      mesh.position.z += sz;
    }
    if (material?.uniforms?.uBoxMin?.value?.set) {
      material.uniforms.uBoxMin.value.set(bMin[0] + originShiftTotal[0], bMin[1] + originShiftTotal[1], bMin[2] + originShiftTotal[2]);
    }
    if (material?.uniforms?.uBoxMax?.value?.set) {
      material.uniforms.uBoxMax.value.set(bMax[0] + originShiftTotal[0], bMax[1] + originShiftTotal[1], bMax[2] + originShiftTotal[2]);
    }
  }

  function getMemoryBytes() {
    if (disposed || !isEnabled) return 0;
    const passMem = typeof ssprPass.getMemoryBytes === 'function' ? ssprPass.getMemoryBytes() : 0;
    return memoryBytes + passMem;
  }

  function getDiagnostics() {
    return {
      mounterName: 'ThreeSsprMounter',
      usesFtGraphics: true,
      renderBackend: gfx.renderBackend,
      computeBackend: gfx.computeBackend,
      enabled: isEnabled,
      mounted: Boolean(mesh),
      backend: resolvedBackend,
      mode: !isEnabled
        ? SSPR_MODES.DISABLED
        : resolvedBackend === 'webgpu'
          ? SSPR_MODES.WEBGPU_ARBITRARY_PLANE
          : SSPR_MODES.WEBGL2_IBL_FALLBACK,
      plane: [...currentPlane],
      usesHardwareAdditiveBlending: false,
      drawCalls: isEnabled && mesh ? 1 : 0,
      originShiftTotal: [...originShiftTotal],
      memoryBytes: getMemoryBytes(),
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    teardownGpu();
    ssprPass?.dispose?.();
    if (ownsGraphics) gfx.dispose();
    disposed = true;
  }

  return {
    ssprPass,
    get graphics() { return gfx; },
    get mesh() { return mesh; },
    get material() { return material; },
    setEnabled,
    setPlane,
    update,
    applyOriginShift,
    getMemoryBytes,
    getDiagnostics,
    dispose,
  };
}
