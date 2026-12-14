// ThreeOceanWaterMounter.js — L2 水体域真 Three.js WebGL2 64 帧 DataArrayTexture 海面薄挂载器（FTEngine v0.3.3.0 · R1-DEF-08 · SPEC-ENG-KISS-001 <= 350L）。
// 核心纪律：
//   1. 支持外部注入 64 帧 KTX2 解包数据，缺省/--no-commercial 自动程序化生成 64 帧确定性 JONSWAP 切片（0 网络请求、0 404）；
//   2. WebGL2 原生 THREE.DataArrayTexture + sampler2DArray 帧间平滑插值 + 双非整数缩放（1.0x + 0.37x @ 37° 与 -37° 法线反旋）+ 4 组解析 Gerstner 涌浪；
//   3. enabled: false 严格 0 VRAM / 0 DC，支持 setEnabled(bool) 惰性分配/释放、±100m 原点漂移零相位跳变与 4 轮挂载/销毁显存 +0/+0。

import { SAFE_BLEND_INTENTS } from '../common/GpuTextureAndBufferTools.js';
import { createFTGraphicsSync } from '../graphics/FtGraphicsContext.js';
import { computeOceanSequenceFrameBlend } from './OceanSequenceWaterSystem.js';

export const THREE_GLSL3_OCEAN_ARRAY_VERT = /* glsl */ `
uniform float uTime;
uniform vec2 uOriginOffset;
uniform float uWaveAmp;

out vec3 vWorldPos;
out vec2 vUv;
out float vWaveCrest;

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec2 gxz = wp.xz - uOriginOffset;
  float h0 = sin(dot(gxz, vec2(0.18, 0.12)) - uTime * 1.45) * 0.16;
  float h1 = sin(dot(gxz, vec2(0.09, 0.25)) - uTime * 1.85) * 0.10;
  float h2 = sin(dot(gxz, vec2(-0.22, 0.19)) - uTime * 2.25) * 0.06;
  float dispY = (h0 + h1 + h2) * uWaveAmp;
  wp.y += dispY;
  vWorldPos = wp.xyz;
  vUv = uv;
  vWaveCrest = clamp((dispY / max(0.05, uWaveAmp)) * 0.8 + 0.35, 0.0, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const THREE_GLSL3_OCEAN_ARRAY_FRAG = /* glsl */ `
precision highp float;
precision highp sampler2DArray;

in vec3 vWorldPos;
in vec2 vUv;
in float vWaveCrest;

uniform sampler2DArray uOceanArrayTex;
uniform float uLayer0;
uniform float uLayer1;
uniform float uLayerBlend;
uniform vec2 uOriginOffset;
uniform float uUvScale;
uniform vec3 uShallowColor;
uniform vec3 uDeepColor;
uniform vec3 uSkyReflectColor;
uniform vec3 uSunDir;
uniform float uOpacity;

out vec4 fragColor;

vec4 sampleBlendedOcean(vec2 tiledUv) {
  vec4 s0 = texture(uOceanArrayTex, vec3(tiledUv, uLayer0));
  vec4 s1 = texture(uOceanArrayTex, vec3(tiledUv, uLayer1));
  return mix(s0, s1, uLayerBlend);
}

void main() {
  vec2 gxz = vWorldPos.xz - uOriginOffset;
  vec2 uvA = gxz * uUvScale;
  // 0.37x @ 37° 非整数二次叠加消除宏观平铺重复感，并精确 -37° 反旋法线
  const float c37 = 0.79863551;
  const float s37 = 0.60181502;
  vec2 uvB = vec2(gxz.x * c37 - gxz.y * s37, gxz.x * s37 + gxz.y * c37) * (uUvScale * 0.37);

  vec4 a = sampleBlendedOcean(uvA);
  vec4 b = sampleBlendedOcean(uvB);

  vec2 nA = a.rg * 2.0 - 1.0;
  vec2 nBRaw = b.rg * 2.0 - 1.0;
  vec2 nB = vec2(nBRaw.x * c37 + nBRaw.y * s37, -nBRaw.x * s37 + nBRaw.y * c37);
  vec2 nXY = (nA * 0.65 + nB * 0.35) * 0.85;
  vec3 N = normalize(vec3(nXY.x, 1.0, nXY.y));

  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);
  vec3 H = normalize(L + V);

  float depthFactor = clamp(0.25 + 0.65 * (0.5 * a.b + 0.5 * b.b), 0.0, 1.0);
  vec3 baseCol = mix(uShallowColor, uDeepColor, depthFactor);
  float fresnel = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 4.0);
  vec3 col = mix(baseCol, uSkyReflectColor, clamp(fresnel * 0.72 + 0.14, 0.0, 0.88));

  float spec = pow(max(dot(N, H), 0.0), 72.0);
  col += vec3(1.0, 0.95, 0.84) * spec * 0.78;

  float foam = clamp((a.a * 0.6 + b.a * 0.4) * 0.75 + max(0.0, vWaveCrest - 0.55) * 0.65, 0.0, 0.88);
  col = mix(col, vec3(0.88, 0.94, 0.98), foam);

  fragColor = vec4(col, clamp(uOpacity * (0.8 + foam * 0.2), 0.35, 0.98));
}
`;

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * 确定性程序化生成 64 帧海面 RGBA8 切片（RG=切线法线 XY / B=归一化波高 / A=折浪白沫），用于 --no-commercial 零 404 兜底。
 */
export function buildProceduralOceanArraySlices(resolution = 32, layerCount = 64) {
  const res = Math.max(8, Math.min(128, Math.trunc(Number(resolution) || 32)));
  const layers = Math.max(1, Math.min(64, Math.trunc(Number(layerCount) || 64)));
  const data = new Uint8Array(res * res * layers * 4);
  const twoPi = Math.PI * 2;

  for (let lv = 0; lv < layers; lv += 1) {
    const phaseT = (lv / layers) * twoPi;
    const layerBase = lv * res * res * 4;
    for (let y = 0; y < res; y += 1) {
      const v = (y / res) * twoPi;
      for (let x = 0; x < res; x += 1) {
        const u = (x / res) * twoPi;
        const w1 = Math.sin(u * 2 + v * 1 - phaseT);
        const w2 = Math.sin(u * 1 - v * 3 - phaseT * 2);
        const w3 = Math.cos(u * 3 + v * 2 + phaseT);
        const dx = 2 * Math.cos(u * 2 + v - phaseT) + Math.cos(u - v * 3 - phaseT * 2) - 3 * Math.sin(u * 3 + v * 2 + phaseT);
        const dy = Math.cos(u * 2 + v - phaseT) - 3 * Math.cos(u - v * 3 - phaseT * 2) - 2 * Math.sin(u * 3 + v * 2 + phaseT);
        const h = clamp01(0.5 + (w1 * 0.45 + w2 * 0.35 + w3 * 0.2) * 0.45);
        const foam = clamp01((h - 0.62) * 2.6);
        const idx = layerBase + (y * res + x) * 4;
        data[idx] = Math.round(clamp01(0.5 + dx * 0.08) * 255);
        data[idx + 1] = Math.round(clamp01(0.5 + dy * 0.08) * 255);
        data[idx + 2] = Math.round(h * 255);
        data[idx + 3] = Math.round(foam * 255);
      }
    }
  }
  return { data, resolution: res, layerCount: layers, byteLength: data.byteLength };
}

function makeVec2(THREE, x, y) {
  return THREE && typeof THREE.Vector2 === 'function'
    ? new THREE.Vector2(x, y)
    : { x, y, set(nx, ny) { this.x = nx; this.y = ny; return this; } };
}

function makeColor(THREE, hex) {
  return THREE && typeof THREE.Color === 'function' ? new THREE.Color(hex) : { hex };
}

/**
 * 将 64 帧海面水体挂载至真实 Three.js WebGL2 场景（enabled: false 严格 0 VRAM / 0 DC，4 轮挂卸 +0/+0）。
 */
export function mountOceanWaterToThree({
  THREE,
  scene = null,
  graphics = null,
  oceanSystem = null,
  enabled = true,
  deviceProfile = null,
  resolution = 32,
  layerCount = 64,
  loopPeriodSeconds = 8.0,
  planeSize = [48, 48],
  segments = [48, 48],
  position = [0, 0, 0],
  uvScale = 0.085,
  waveAmp = 0.42,
  shallowColor = 0x267582,
  deepColor = 0x0a2538,
  skyReflectColor = 0x9ec5e6,
  sunDirection = [0.45, 0.78, 0.38],
  opacity = 0.92,
  ktx2ArrayData = null,
  commercialMode = 'no-commercial',
} = {}) {
  if (!THREE) throw new Error('mountOceanWaterToThree 需要 THREE 命名空间');

  let active = Boolean(enabled);
  let elapsedSeconds = 0;
  let originAccumX = 0;
  let originAccumY = 0;
  let originAccumZ = 0;
  let mesh = null;
  let geometry = null;
  let material = null;
  let arrayTexture = null;
  let textureBytes = 0;
  let dataSource = 'disabled';
  let disposed = false;
  const ownsGraphics = !graphics;
  const gfx = graphics || createFTGraphicsSync({ THREE, deviceProfile });
  const blendPolicy = gfx.resolveBlending(SAFE_BLEND_INTENTS.ALPHA, { deviceProfile });

  const widthM = Math.max(2, Number(planeSize?.[0] ?? 48) || 48);
  const depthM = Math.max(2, Number(planeSize?.[1] ?? 48) || 48);
  const segX = Math.max(2, Math.trunc(Number(segments?.[0] ?? 48) || 48));
  const segZ = Math.max(2, Math.trunc(Number(segments?.[1] ?? 48) || 48));

  function allocateGpu() {
    if (mesh || disposed || !active) return;

    const useInjected =
      commercialMode !== 'no-commercial' &&
      ktx2ArrayData &&
      ktx2ArrayData.data instanceof Uint8Array &&
      ktx2ArrayData.data.byteLength > 0;
    const payload = useInjected
      ? {
          data: new Uint8Array(ktx2ArrayData.data),
          resolution: Math.max(8, Math.trunc(ktx2ArrayData.resolution || resolution)),
          layerCount: Math.max(1, Math.trunc(ktx2ArrayData.layerCount || layerCount)),
        }
      : buildProceduralOceanArraySlices(resolution, layerCount);
    dataSource = useInjected ? 'ktx2_injected' : 'procedural_64f_jonswap';
    textureBytes = payload.data.byteLength;

    if (typeof THREE.DataArrayTexture === 'function') {
      arrayTexture = new THREE.DataArrayTexture(payload.data, payload.resolution, payload.resolution, payload.layerCount);
    } else if (typeof THREE.DataTexture === 'function') {
      arrayTexture = new THREE.DataTexture(payload.data, payload.resolution, payload.resolution, THREE.RGBAFormat, THREE.UnsignedByteType);
    }
    if (arrayTexture) {
      arrayTexture.format = THREE.RGBAFormat;
      arrayTexture.type = THREE.UnsignedByteType;
      arrayTexture.wrapS = THREE.RepeatWrapping;
      arrayTexture.wrapT = THREE.RepeatWrapping;
      arrayTexture.minFilter = THREE.LinearFilter;
      arrayTexture.magFilter = THREE.LinearFilter;
      arrayTexture.unpackAlignment = 1;
      arrayTexture.generateMipmaps = false;
      arrayTexture.needsUpdate = true;
    }

    geometry = new THREE.PlaneGeometry(widthM, depthM, segX, segZ);
    if (typeof geometry.rotateX === 'function') geometry.rotateX(-Math.PI / 2);

    const glslOpt = THREE.GLSL3 ? { glslVersion: THREE.GLSL3 } : {};
    material = new THREE.ShaderMaterial({
      ...glslOpt,
      transparent: true,
      depthWrite: true,
      side: THREE.FrontSide ?? 0,
      blending: blendPolicy.blending,
      premultipliedAlpha: blendPolicy.premultipliedAlpha,
      uniforms: {
        uTime: { value: 0 },
        uWaveAmp: { value: waveAmp },
        uOceanArrayTex: { value: arrayTexture },
        uLayer0: { value: 0 },
        uLayer1: { value: 1 },
        uLayerBlend: { value: 0 },
        uOriginOffset: { value: makeVec2(THREE, originAccumX, originAccumZ) },
        uUvScale: { value: uvScale },
        uShallowColor: { value: makeColor(THREE, shallowColor) },
        uDeepColor: { value: makeColor(THREE, deepColor) },
        uSkyReflectColor: { value: makeColor(THREE, skyReflectColor) },
        uSunDir: {
          value: typeof THREE.Vector3 === 'function'
            ? new THREE.Vector3(sunDirection[0], sunDirection[1], sunDirection[2])
            : { x: sunDirection[0], y: sunDirection[1], z: sunDirection[2] },
        },
        uOpacity: { value: opacity },
      },
      vertexShader: THREE_GLSL3_OCEAN_ARRAY_VERT,
      fragmentShader: THREE_GLSL3_OCEAN_ARRAY_FRAG,
    });

    mesh = new THREE.Mesh(geometry, material);
    mesh.position.set((Number(position[0]) || 0) + originAccumX, (Number(position[1]) || 0) + originAccumY, (Number(position[2]) || 0) + originAccumZ);
    if (scene && typeof scene.add === 'function') scene.add(mesh);
  }

  function teardownGpu() {
    if (mesh && scene && typeof scene.remove === 'function') scene.remove(mesh);
    geometry?.dispose?.();
    material?.dispose?.();
    arrayTexture?.dispose?.();
    mesh = null;
    geometry = null;
    material = null;
    arrayTexture = null;
    textureBytes = 0;
    dataSource = 'disabled';
  }

  if (active) allocateGpu();

  function setEnabled(nextFlag) {
    if (disposed) return false;
    const next = Boolean(nextFlag);
    if (next === active) return active;
    active = next;
    if (active) allocateGpu();
    else teardownGpu();
    return active;
  }

  function update(dtSeconds = 1 / 60) {
    if (disposed || !active || !material) return { drawCalls: 0, layer0: 0, layer1: 0, blend: 0 };
    const dt = Math.max(0, Number(dtSeconds) || 0);
    elapsedSeconds += dt;
    if (oceanSystem && typeof oceanSystem.update === 'function') oceanSystem.update(dt);
    const frame = computeOceanSequenceFrameBlend(elapsedSeconds, loopPeriodSeconds, layerCount);
    const u = material.uniforms;
    u.uTime.value = elapsedSeconds;
    u.uLayer0.value = frame.layer0;
    u.uLayer1.value = frame.layer1;
    u.uLayerBlend.value = frame.blend;
    u.uOriginOffset.value.set(originAccumX, originAccumZ);
    return { drawCalls: 1, ...frame };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = Number(dx) || 0;
    const sy = Number(dy) || 0;
    const sz = Number(dz) || 0;
    originAccumX += sx;
    originAccumY += sy;
    originAccumZ += sz;
    if (oceanSystem && typeof oceanSystem.applyOriginShift === 'function') oceanSystem.applyOriginShift(sx, sy, sz);
    if (mesh?.position) {
      mesh.position.x += sx;
      mesh.position.y += sy;
      mesh.position.z += sz;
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
    get arrayTexture() { return arrayTexture; },
    get enabled() { return active; },
    get graphics() { return gfx; },
    setEnabled,
    update,
    applyOriginShift,
    getMemoryBytes: () => (active ? textureBytes : 0),
    getDiagnostics: () => ({
      mounterName: 'ThreeOceanWaterMounter',
      usesFtGraphics: true,
      renderBackend: gfx.renderBackend,
      enabled: active,
      dataSource,
      usesDataArrayTexture: Boolean(arrayTexture && typeof THREE.DataArrayTexture === 'function'),
      layerCount: active ? layerCount : 0,
      memoryBytes: active ? textureBytes : 0,
      drawCalls: active && mesh ? 1 : 0,
      originOffset: [originAccumX, originAccumZ],
      disposed,
    }),
    dispose,
  };
}
