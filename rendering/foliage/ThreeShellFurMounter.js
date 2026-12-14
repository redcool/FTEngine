// ThreeShellFurMounter.js — L2 植被/材质域真 Three.js 1-DC InstancedMesh 多层壳体短毛挂载器（FTEngine v0.3.4.0 · SPEC-ENG-KISS-001 <= 350L）。
// 核心纪律：
//   1. High / Medium 封顶 <= 4 层实例化壳体（1 DrawCall，根部暗 AO + 重力下垂 + 风吹微动）；
//   2. Low 档自动关闭全部壳体（extraDrawCalls === 0）退化为 CharlieD 单层绒毛高光材质；
//   3. 严守零 DOM、零硬件 AdditiveBlending、enabled: false 严格 0 VRAM / 0 DC、±100m 漂移与 4 轮挂载/销毁显存 +0/+0。

import { QUALITY_TIERS } from '../../quality/QualityContracts.js';
import { SAFE_BLEND_INTENTS } from '../common/GpuTextureAndBufferTools.js';
import { createFTGraphicsSync } from '../graphics/FtGraphicsContext.js';
import { resolveShellFurLayerConfig } from './ShellFurRenderer.js';

export const THREE_GLSL3_SHELL_FUR_MOUNT_VERT = /* glsl */ `
uniform float uTime;
uniform float uShellCount;
uniform float uShellLength;
uniform float uGravityDroop;
uniform vec3 uWindVec;
uniform float uIsShellPass;

out vec2 vUv;
out vec3 vNormalWS;
out vec3 vWorldPos;
out float vLayerH;

void main() {
  vUv = uv;
  float layerH = uIsShellPass > 0.5
    ? clamp(float(gl_InstanceID + 1) / max(1.0, uShellCount), 0.0, 1.0)
    : 0.0;
  vLayerH = layerH;

  #ifdef USE_INSTANCING
  mat4 worldMat = uIsShellPass > 0.5 ? (modelMatrix * instanceMatrix) : modelMatrix;
  #else
  mat4 worldMat = modelMatrix;
  #endif
  vec3 normalWS = normalize(mat3(worldMat) * normal);
  vec4 worldPos = worldMat * vec4(position, 1.0);

  if (uIsShellPass > 0.5) {
    float h2 = layerH * layerH;
    float sway = sin(uTime * 2.4 + worldPos.x * 3.1 + worldPos.z * 2.7) * 0.5 + 0.5;
    vec3 windDisp = uWindVec * (0.65 + 0.35 * sway) * h2;
    worldPos.xyz += normalWS * (uShellLength * layerH) + vec3(windDisp.x, -uGravityDroop * h2 + windDisp.y, windDisp.z);
  }

  vNormalWS = normalWS;
  vWorldPos = worldPos.xyz;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

export const THREE_GLSL3_SHELL_FUR_MOUNT_FRAG = /* glsl */ `
precision highp float;

in vec2 vUv;
in vec3 vNormalWS;
in vec3 vWorldPos;
in float vLayerH;

uniform vec3 uBaseColor;
uniform vec3 uTipColor;
uniform vec3 uSunDir;
uniform float uRootAo;
uniform float uStrandTiling;
uniform float uIsShellPass;
uniform float uCharlieFallback;

out vec4 fragColor;

float ftHashFurStrand(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec3 N = normalize(vNormalWS);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);

  if (uIsShellPass > 0.5) {
    vec2 cell = floor(vUv * max(8.0, uStrandTiling));
    float strand = ftHashFurStrand(cell);
    float radial = length(fract(vUv * max(8.0, uStrandTiling)) - vec2(0.5)) * 1.45;
    if (strand < vLayerH * 0.86 || radial > (1.0 - vLayerH * 0.45)) discard;
  }

  float ndotl = max(dot(N, L), 0.0);
  float ndotv = clamp(dot(N, V), 0.0, 1.0);
  float rimSheen = pow(1.0 - ndotv, uCharlieFallback > 0.5 ? 2.2 : 3.0) * (uCharlieFallback > 0.5 ? 0.48 : 0.24);
  float ao = uIsShellPass > 0.5 ? mix(uRootAo, 1.0, vLayerH) : mix(uRootAo, 0.85, 0.45);
  vec3 albedo = mix(uBaseColor, uTipColor, vLayerH * 0.85);
  vec3 col = albedo * (0.32 + 0.68 * ndotl) * ao + uTipColor * rimSheen;
  fragColor = vec4(col, 1.0);
}
`;

function makeVec3(THREE, x, y, z) {
  if (THREE && typeof THREE.Vector3 === 'function') return new THREE.Vector3(x, y, z);
  return {
    x, y, z,
    set(nx, ny, nz) { this.x = nx; this.y = ny; this.z = nz; return this; },
  };
}

/**
 * 在真实 Three.js 场景中挂载多层实例化壳体短毛（默认 High 4 层 1 DC；Low 自动 0 壳体 CharlieD 回退）。
 */
export function mountShellFurToThree({
  THREE = null,
  scene = null,
  graphics = null,
  enabled = true,
  deviceProfile = null,
  qualityTier = QUALITY_TIERS.HIGH,
  shellLayers = 4,
  radius = 0.65,
  position = [0, 0.75, 0],
  shellLength = 0.055,
  rootAo = 0.36,
  gravityDroop = 0.016,
  strandTiling = 56.0,
  baseColor = [0.32, 0.27, 0.21],
  tipColor = [0.68, 0.58, 0.44],
  windVec = [0.018, 0, 0.012],
} = {}) {
  let isEnabled = Boolean(enabled);
  let currentTier = String(qualityTier || QUALITY_TIERS.HIGH).toLowerCase();
  let requestedLayers = Math.max(1, Math.trunc(Number(shellLayers) || 4));
  let layerCfg = resolveShellFurLayerConfig(currentTier, requestedLayers);
  const pos = [Number(position?.[0]) || 0, Number(position?.[1]) || 0, Number(position?.[2]) || 0];
  const safeRadius = Math.max(0.15, Number(radius) || 0.65);

  let group = null;
  let geometry = null;
  let baseMaterial = null;
  let shellMaterial = null;
  let baseMesh = null;
  let shellInstancedMesh = null;
  let memoryBytes = 0;
  let elapsed = 0;
  let originShiftTotal = [0, 0, 0];
  let disposed = false;
  const ownsGraphics = !graphics;
  const gfx = graphics || createFTGraphicsSync({ THREE, deviceProfile });
  const blendPolicy = gfx.resolveBlending(SAFE_BLEND_INTENTS.COLD_IRON_OPAQUE, { deviceProfile });

  const maxCapLayers = Math.max(4, Math.min(8, requestedLayers));

  function canMountThree() {
    return Boolean(
      THREE &&
        typeof THREE.ShaderMaterial === 'function' &&
        typeof THREE.Mesh === 'function' &&
        (typeof THREE.SphereGeometry === 'function' || typeof THREE.PlaneGeometry === 'function')
    );
  }

  function applyLayerConfigToGpu() {
    layerCfg = resolveShellFurLayerConfig(currentTier, requestedLayers);
    if (baseMaterial?.uniforms?.uCharlieFallback) {
      baseMaterial.uniforms.uCharlieFallback.value = layerCfg.usesCharlieFallback ? 1.0 : 0.0;
    }
    if (shellMaterial?.uniforms?.uShellCount) {
      shellMaterial.uniforms.uShellCount.value = Math.max(1, layerCfg.activeLayerCount);
    }
    if (shellInstancedMesh) {
      shellInstancedMesh.count = Math.min(maxCapLayers, layerCfg.activeLayerCount);
      shellInstancedMesh.visible = isEnabled && layerCfg.activeLayerCount > 0;
    }
    if (baseMesh) {
      baseMesh.visible = isEnabled;
    }
  }

  function mountGpuIfNeeded() {
    if (!isEnabled || disposed || group || !canMountThree()) return;

    geometry =
      typeof THREE.SphereGeometry === 'function'
        ? new THREE.SphereGeometry(safeRadius, 24, 16)
        : new THREE.PlaneGeometry(safeRadius * 2, safeRadius * 2, 8, 8);

    const makeUniforms = (isShell) => ({
      uTime: { value: elapsed },
      uShellCount: { value: Math.max(1, layerCfg.activeLayerCount) },
      uShellLength: { value: Number(shellLength) || 0.055 },
      uGravityDroop: { value: Number(gravityDroop) || 0.016 },
      uWindVec: { value: makeVec3(THREE, windVec[0] || 0, windVec[1] || 0, windVec[2] || 0) },
      uIsShellPass: { value: isShell ? 1.0 : 0.0 },
      uCharlieFallback: { value: layerCfg.usesCharlieFallback ? 1.0 : 0.0 },
      uBaseColor: { value: makeVec3(THREE, baseColor[0] ?? 0.32, baseColor[1] ?? 0.27, baseColor[2] ?? 0.21) },
      uTipColor: { value: makeVec3(THREE, tipColor[0] ?? 0.68, tipColor[1] ?? 0.58, tipColor[2] ?? 0.44) },
      uSunDir: { value: makeVec3(THREE, 0.45, 0.82, 0.35) },
      uRootAo: { value: Math.max(0.1, Math.min(0.95, Number(rootAo) || 0.36)) },
      uStrandTiling: { value: Math.max(12.0, Number(strandTiling) || 56.0) },
    });

    const shaderOpts = (isShell) => ({
      ...(THREE.GLSL3 ? { glslVersion: THREE.GLSL3 } : {}),
      side: isShell && THREE.DoubleSide !== undefined ? THREE.DoubleSide : THREE.FrontSide,
      blending: blendPolicy.blending,
      depthWrite: blendPolicy.depthWrite,
      uniforms: makeUniforms(isShell),
      vertexShader: THREE_GLSL3_SHELL_FUR_MOUNT_VERT,
      fragmentShader: THREE_GLSL3_SHELL_FUR_MOUNT_FRAG,
    });

    baseMaterial = new THREE.ShaderMaterial(shaderOpts(false));
    shellMaterial = new THREE.ShaderMaterial(shaderOpts(true));
    baseMesh = new THREE.Mesh(geometry, baseMaterial);
    baseMesh.name = 'FtShellFurBaseMesh';

    if (typeof THREE.InstancedMesh === 'function') {
      shellInstancedMesh = new THREE.InstancedMesh(geometry, shellMaterial, maxCapLayers);
      shellInstancedMesh.name = 'FtShellFurInstancedShells';
      const idMat = typeof THREE.Matrix4 === 'function' ? new THREE.Matrix4() : null;
      if (idMat && typeof shellInstancedMesh.setMatrixAt === 'function') {
        for (let i = 0; i < maxCapLayers; i += 1) shellInstancedMesh.setMatrixAt(i, idMat);
        if (shellInstancedMesh.instanceMatrix) shellInstancedMesh.instanceMatrix.needsUpdate = true;
      }
    }

    group = typeof THREE.Group === 'function' ? new THREE.Group() : { name: 'FtShellFurGroup', position: { x: 0, y: 0, z: 0 }, add() {} };
    group.name = 'FtShellFurGroup';
    const gx = pos[0] + originShiftTotal[0];
    const gy = pos[1] + originShiftTotal[1];
    const gz = pos[2] + originShiftTotal[2];
    if (group.position?.set) group.position.set(gx, gy, gz);
    else if (group.position) { group.position.x = gx; group.position.y = gy; group.position.z = gz; }

    group.add?.(baseMesh);
    if (shellInstancedMesh) group.add?.(shellInstancedMesh);
    if (scene && typeof scene.add === 'function') scene.add(group);

    const posBytes = geometry.attributes?.position?.array?.byteLength || 8192;
    const instBytes = maxCapLayers * 64;
    memoryBytes = posBytes * 2 + instBytes;
    applyLayerConfigToGpu();
  }

  function teardownGpu() {
    if (group && scene && typeof scene.remove === 'function') scene.remove(group);
    geometry?.dispose?.();
    baseMaterial?.dispose?.();
    shellMaterial?.dispose?.();
    shellInstancedMesh?.dispose?.();
    group = null;
    geometry = null;
    baseMaterial = null;
    shellMaterial = null;
    baseMesh = null;
    shellInstancedMesh = null;
    memoryBytes = 0;
  }

  if (isEnabled) mountGpuIfNeeded();

  function setEnabled(flag) {
    if (disposed) return false;
    isEnabled = Boolean(flag);
    if (isEnabled) {
      mountGpuIfNeeded();
      applyLayerConfigToGpu();
    } else {
      teardownGpu();
    }
    return isEnabled;
  }

  function setQualityTier(nextTier, nextLayers = requestedLayers) {
    if (disposed) return layerCfg;
    currentTier = String(nextTier || QUALITY_TIERS.HIGH).toLowerCase();
    requestedLayers = Math.max(1, Math.trunc(Number(nextLayers) || requestedLayers));
    applyLayerConfigToGpu();
    return layerCfg;
  }

  function update(dtSeconds = 1 / 60, { windVector = null, sunDirection = null } = {}) {
    if (disposed || !isEnabled) return null;
    elapsed += Math.max(0, Number(dtSeconds) || 0);
    const mats = [baseMaterial, shellMaterial];
    for (let i = 0; i < mats.length; i += 1) {
      const u = mats[i]?.uniforms;
      if (!u) continue;
      if (u.uTime) u.uTime.value = elapsed;
      if (Array.isArray(windVector) && u.uWindVec?.value?.set) {
        u.uWindVec.value.set(windVector[0] || 0, windVector[1] || 0, windVector[2] || 0);
      }
      if (Array.isArray(sunDirection) && u.uSunDir?.value?.set) {
        u.uSunDir.value.set(sunDirection[0] || 0.45, sunDirection[1] || 0.82, sunDirection[2] || 0.35);
      }
    }
    return {
      activeLayerCount: layerCfg.activeLayerCount,
      extraDrawCalls: layerCfg.extraDrawCalls,
      usesCharlieFallback: layerCfg.usesCharlieFallback,
    };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    if (disposed) return;
    originShiftTotal[0] += Number(dx) || 0;
    originShiftTotal[1] += Number(dy) || 0;
    originShiftTotal[2] += Number(dz) || 0;
    if (group?.position) {
      group.position.x += Number(dx) || 0;
      group.position.y += Number(dy) || 0;
      group.position.z += Number(dz) || 0;
    }
  }

  function getMemoryBytes() {
    return disposed || !isEnabled ? 0 : memoryBytes;
  }

  function getDiagnostics() {
    return {
      mounterName: 'ThreeShellFurMounter',
      usesFtGraphics: true,
      renderBackend: gfx.renderBackend,
      enabled: isEnabled,
      mounted: Boolean(group),
      qualityTier: currentTier,
      activeLayerCount: isEnabled ? layerCfg.activeLayerCount : 0,
      extraDrawCalls: isEnabled && group ? layerCfg.extraDrawCalls : 0,
      usesCharlieFallback: layerCfg.usesCharlieFallback,
      usesHardwareAdditiveBlending: false,
      originShiftTotal: [...originShiftTotal],
      memoryBytes: getMemoryBytes(),
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    teardownGpu();
    if (ownsGraphics) gfx.dispose();
    disposed = true;
  }

  return {
    get group() { return group; },
    get baseMesh() { return baseMesh; },
    get shellInstancedMesh() { return shellInstancedMesh; },
    get graphics() { return gfx; },
    get materials() { return { baseMaterial, shellMaterial }; },
    setEnabled,
    setQualityTier,
    update,
    applyOriginShift,
    getMemoryBytes,
    getDiagnostics,
    dispose,
  };
}
