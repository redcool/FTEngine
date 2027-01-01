// TerrainDynamicWaterMountHelper.js — L2 开放世界动态波纹水面着色器与网格挂载子单元（<=220L · 零 DOM · 零裸 THREE）。
// 从 ThreeTerrainAndWaterAdapter.js 按 KISS 单一职责拆出：独占动态水波 GLSL 300 es 着色器、DataTexture 上传、原位 uniform 更新与 +0/+0 释放。

import {
  canBackendMountTerrainOrWater,
  makeBackendDataTexture,
  makeBackendMesh,
  makeBackendPlaneGeometry,
  makeBackendShaderMaterial,
  makeBackendTerrainSurfaceMaterial,
  makeBackendVec3,
  makeBackendVec4,
} from '../../backend-adapter/index.js';

export const THREE_GLSL3_DYNAMIC_WATER_VERT = /* glsl */ `
uniform float uTime;
uniform sampler2D uWaveFieldTex;
uniform vec4 uFieldBounds; // xy = minXZ, zw = invSizeXZ

out vec2 vUv;
out vec3 vWorldPos;
out float vWaveHeight;

void main() {
  vUv = uv;
  vec4 worldPos4 = modelMatrix * vec4(position, 1.0);
  vec2 fieldUv = clamp((worldPos4.xz - uFieldBounds.xy) * uFieldBounds.zw, vec2(0.0), vec2(1.0));
  float ripple = (texture(uWaveFieldTex, fieldUv).r - 0.5) * 2.0;
  float swell = sin(worldPos4.x * 0.65 + uTime * 1.8) * cos(worldPos4.z * 0.52 - uTime * 1.4) * 0.035;
  float h = swell + ripple * 0.12;
  worldPos4.y += h;
  vWorldPos = worldPos4.xyz;
  vWaveHeight = h;
  gl_Position = projectionMatrix * viewMatrix * worldPos4;
}
`;

export const THREE_GLSL3_DYNAMIC_WATER_FRAG = /* glsl */ `
precision highp float;

in vec2 vUv;
in vec3 vWorldPos;
in float vWaveHeight;

uniform float uTime;
uniform sampler2D uWaveFieldTex;
uniform vec4 uFieldBounds; // xy = minXZ, zw = invSizeXZ
uniform vec3 uShallowColor;
uniform vec3 uDeepColor;
uniform vec3 uSkyReflectColor;
uniform vec3 uSunDir;
uniform float uOpacity;

out vec4 fragColor;

void main() {
  vec2 fieldUv = clamp((vWorldPos.xz - uFieldBounds.xy) * uFieldBounds.zw, vec2(0.002), vec2(0.998));
  float eps = 1.0 / 128.0;
  float hL = texture(uWaveFieldTex, fieldUv - vec2(eps, 0.0)).r;
  float hR = texture(uWaveFieldTex, fieldUv + vec2(eps, 0.0)).r;
  float hD = texture(uWaveFieldTex, fieldUv - vec2(0.0, eps)).r;
  float hU = texture(uWaveFieldTex, fieldUv + vec2(0.0, eps)).r;
  float hC = texture(uWaveFieldTex, fieldUv).r;

  // 双层动态滚动微浪法线 + LocalInteractiveField2D 涉水同心波纹扰动
  float w1 = sin(vWorldPos.x * 1.9 + uTime * 2.4 + vWorldPos.z * 0.9) * 0.08;
  float w2 = cos(vWorldPos.z * 2.3 - uTime * 1.9 - vWorldPos.x * 1.1) * 0.07;
  vec3 N = normalize(vec3((hL - hR) * 2.4 + w1, 1.0, (hD - hU) * 2.4 + w2));
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);
  vec3 H = normalize(L + V);

  // 岸边浅水过渡与菲涅耳天光反射
  float bankDist = min(vUv.x, 1.0 - vUv.x);
  float depthFactor = smoothstep(0.0, 0.32, bankDist);
  vec3 waterBase = mix(uShallowColor, uDeepColor, depthFactor);

  float ndotv = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = pow(1.0 - ndotv, 4.0);
  vec3 col = mix(waterBase, uSkyReflectColor, clamp(fresnel * 0.72 + 0.12, 0.0, 0.88));

  float spec = pow(max(dot(N, H), 0.0), 64.0);
  col += vec3(1.0, 0.95, 0.85) * spec * 0.65;

  // 岸边浅水白沫 + 涉水波峰微白沫
  float rippleCrest = clamp(abs(hC - 0.5) * 3.2, 0.0, 1.0);
  float shoreWave = 0.5 + 0.5 * sin(vWorldPos.z * 2.8 + uTime * 3.0);
  float shoreFoam = (1.0 - smoothstep(0.02, 0.14 + shoreWave * 0.04, bankDist)) * 0.55;
  float foam = clamp(shoreFoam + rippleCrest * 0.48 + max(0.0, vWaveHeight) * 1.2, 0.0, 0.85);
  col = mix(col, vec3(0.86, 0.93, 0.96), foam);

  float alpha = clamp(uOpacity * (0.72 + depthFactor * 0.28 + foam * 0.2), 0.35, 0.96);
  fragColor = vec4(col, alpha);
}
`;

/** 创建动态波纹水面 GPU 资源挂载助手（支持惰性创建/销毁、原位 uniform 更新与上下文恢复）。 */
export function createDynamicWaterSurfaceMount({
  backendCtx, scene = null, interactiveField, waterConfig, originShiftTotal,
} = {}) {
  let waterMesh = null;
  let waterGeometry = null;
  let waterMaterial = null;
  let waterWaveDataTexture = null;
  let waterWaveTextureBytes = 0;

  function disposeGpu() {
    if (waterMesh && scene && typeof scene.remove === 'function') scene.remove(waterMesh);
    waterGeometry?.dispose?.(); waterMaterial?.dispose?.(); waterWaveDataTexture?.dispose?.();
    waterMesh = null; waterGeometry = null; waterMaterial = null; waterWaveDataTexture = null; waterWaveTextureBytes = 0;
  }

  function mountIfNeeded(elapsedWaterTime = 0) {
    if (waterMesh || !canBackendMountTerrainOrWater(backendCtx)) return;
    waterGeometry = makeBackendPlaneGeometry(backendCtx, waterConfig.width, waterConfig.depth, 16, 48);
    if (typeof waterGeometry?.rotateX === 'function') waterGeometry.rotateX(-Math.PI * 0.5);
    const waveRes = interactiveField.resolution || 128;
    interactiveField.syncRgba8UploadBuffer?.();
    if (interactiveField.rgba8UploadBuffer) {
      waterWaveDataTexture = makeBackendDataTexture(backendCtx, {
        data: interactiveField.rgba8UploadBuffer, width: waveRes, height: waveRes,
        format: 'rgba', type: 'unsigned_byte', wrapS: 'clamp', wrapT: 'clamp',
        minFilter: 'linear', magFilter: 'linear', generateMipmaps: false,
      });
      if (waterWaveDataTexture) {
        if ('anisotropy' in waterWaveDataTexture) waterWaveDataTexture.anisotropy = 1;
        waterWaveTextureBytes = interactiveField.rgba8UploadBuffer.byteLength;
      }
    }
    const bounds = typeof interactiveField.getWorldBounds === 'function'
      ? interactiveField.getWorldBounds()
      : { minX: -16, maxX: 16, minZ: -16, maxZ: 16 };
    const invWidth = 1 / Math.max(1e-3, bounds.maxX - bounds.minX);
    const invDepth = 1 / Math.max(1e-3, bounds.maxZ - bounds.minZ);

    if (waterWaveDataTexture) {
      waterMaterial = makeBackendShaderMaterial(backendCtx, {
        glsl3: true, transparent: true, depthWrite: false,
        uniforms: {
          uTime: { value: elapsedWaterTime },
          uWaveFieldTex: { value: waterWaveDataTexture },
          uFieldBounds: { value: makeBackendVec4(backendCtx, bounds.minX, bounds.minZ, invWidth, invDepth) },
          uShallowColor: { value: makeBackendVec3(backendCtx, ...waterConfig.shallowColor) },
          uDeepColor: { value: makeBackendVec3(backendCtx, ...waterConfig.deepColor) },
          uSkyReflectColor: { value: makeBackendVec3(backendCtx, ...waterConfig.skyReflectColor) },
          uSunDir: { value: makeBackendVec3(backendCtx, 0.45, 0.82, 0.35) },
          uOpacity: { value: waterConfig.opacity },
        },
        vertexShader: THREE_GLSL3_DYNAMIC_WATER_VERT,
        fragmentShader: THREE_GLSL3_DYNAMIC_WATER_FRAG,
      });
    }
    if (!waterMaterial) {
      waterMaterial = makeBackendTerrainSurfaceMaterial(backendCtx, {
        color: 0x1d6c88, roughness: 0.22, metalness: 0.12, transparent: true, opacity: waterConfig.opacity,
      });
    }
    if (!waterMaterial) return;
    waterMesh = makeBackendMesh(backendCtx, waterGeometry, waterMaterial, 'FtSplineWaterSurface');
    const mountX = waterConfig.centerX + originShiftTotal[0];
    const mountY = waterConfig.waterY + originShiftTotal[1];
    const mountZ = waterConfig.centerZ + originShiftTotal[2];
    waterMesh.position.set?.(mountX, mountY, mountZ);
    if (!waterMesh.position.set) { waterMesh.position.x = mountX; waterMesh.position.y = mountY; waterMesh.position.z = mountZ; }
    if (waterMesh.rotation) waterMesh.rotation.y = waterConfig.rotationY;
    if (scene && typeof scene.add === 'function') scene.add(waterMesh);
  }

  function syncUniforms(elapsedWaterTime, sunDirection = null) {
    if (waterWaveDataTexture) waterWaveDataTexture.needsUpdate = true;
    const uniforms = waterMaterial?.uniforms;
    if (!uniforms) return;
    if (uniforms.uTime) uniforms.uTime.value = elapsedWaterTime;
    if (uniforms.uFieldBounds && typeof interactiveField.getWorldBounds === 'function') {
      const b = interactiveField.getWorldBounds();
      uniforms.uFieldBounds.value.set(b.minX, b.minZ, 1 / Math.max(1e-3, b.maxX - b.minX), 1 / Math.max(1e-3, b.maxZ - b.minZ));
    }
    if (Array.isArray(sunDirection) && uniforms.uSunDir?.value?.set) {
      uniforms.uSunDir.value.set(sunDirection[0] || 0.45, sunDirection[1] || 0.82, sunDirection[2] || 0.35);
    }
  }

  function applyOriginShift(dx, dy, dz) {
    if (waterMesh?.position) { waterMesh.position.x += dx; waterMesh.position.y += dy; waterMesh.position.z += dz; }
  }

  function onContextRestored() {
    if (waterWaveDataTexture) {
      interactiveField.syncRgba8UploadBuffer?.();
      waterWaveDataTexture.needsUpdate = true;
    }
    return Boolean(waterWaveDataTexture);
  }

  return {
    get mesh() { return waterMesh; },
    get waveDataTexture() { return waterWaveDataTexture; },
    get textureBytes() { return waterWaveTextureBytes; },
    mountIfNeeded, syncUniforms, applyOriginShift, onContextRestored, disposeGpu,
  };
}
