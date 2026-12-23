// ThreeOceanWaterMounter.js — L2 水体域真 Three.js WebGL2 64 帧 DataArrayTexture 海面薄挂载器（FTEngine v0.3.3.0 · R1-DEF-08 · SPEC-ENG-KISS-001 <= 350L）。
// 核心纪律：
//   1. 支持外部注入 64 帧 KTX2 解包数据，缺省/--no-commercial 自动程序化生成 64 帧确定性 JONSWAP 切片（0 网络请求、0 404）；
//   2. WebGL2 原生 THREE.DataArrayTexture + sampler2DArray 帧间平滑插值 + 双非整数缩放（1.0x + 0.37x @ 37° 与 -37° 法线反旋）+ 4 组解析 Gerstner 涌浪；
//   3. enabled: false 严格 0 VRAM / 0 DC，支持 setEnabled(bool) 惰性分配/释放、±100m 原点漂移零相位跳变与 4 轮挂载/销毁显存 +0/+0。

import { SAFE_BLEND_INTENTS } from '../common/GpuTextureAndBufferTools.js';
import { createFTGraphicsSync } from '../graphics/FtGraphicsContext.js';
import { computeOceanSequenceFrameBlend } from './OceanSequenceWaterSystem.js';
import {
  THREE_GLSL3_POWER_WATER_VERT,
  THREE_GLSL3_POWER_WATER_FRAG,
} from './PowerWaterRefractionShaders.js';

export const THREE_GLSL3_OCEAN_ARRAY_VERT = THREE_GLSL3_POWER_WATER_VERT;
export const THREE_GLSL3_OCEAN_ARRAY_FRAG = THREE_GLSL3_POWER_WATER_FRAG;

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * 确定性程序化生成 64 帧海面 RGBA8 切片（RG=切线法线 XY / B=归一化波高 / A=折浪白沫），用于 --no-commercial 零 404 兜底。
 */
export function buildProceduralOceanArraySlices(resolution = 48, layerCount = 64) {
  const res = Math.max(8, Math.min(128, Math.trunc(Number(resolution) || 48)));
  const layers = Math.max(1, Math.min(64, Math.trunc(Number(layerCount) || 64)));
  const data = new Uint8Array(res * res * layers * 4);
  const twoPi = Math.PI * 2;
  // 6 组多频 JONSWAP 风格波谱（长涌 + 中涟漪 + 细毛细波），严格整数周期 0 接缝循环
  const bands = [
    [2, 1, 1, 0.30], [1, -3, 2, 0.22], [-3, 2, 1, 0.18],
    [4, 3, 2, 0.13], [-5, -2, 3, 0.10], [3, -6, 3, 0.07],
  ];

  for (let lv = 0; lv < layers; lv += 1) {
    const phaseT = (lv / layers) * twoPi;
    const layerBase = lv * res * res * 4;
    for (let y = 0; y < res; y += 1) {
      const v = (y / res) * twoPi;
      for (let x = 0; x < res; x += 1) {
        const u = (x / res) * twoPi;
        let hSum = 0, dx = 0, dy = 0;
        for (let b = 0; b < bands.length; b += 1) {
          const [kx, ky, kt, amp] = bands[b];
          const ph = u * kx + v * ky - phaseT * kt;
          hSum += Math.sin(ph) * amp;
          const c = Math.cos(ph) * amp;
          dx += c * kx;
          dy += c * ky;
        }
        const h = clamp01(0.5 + hSum * 0.48);
        const foam = clamp01((h - 0.66) * 2.8);
        const idx = layerBase + (y * res + x) * 4;
        data[idx] = Math.round(clamp01(0.5 + dx * 0.11) * 255);
        data[idx + 1] = Math.round(clamp01(0.5 + dy * 0.11) * 255);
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
  foamColor = 0xe4f3fa,
  causticsColor = 0x9ceeff,
  sunDirection = [0.45, 0.78, 0.38],
  flowDir = [0.0, 0.0],
  refractionStrength = 0.032,
  depthMax = 4.2,
  shoreFadeDepth = 0.45,
  foamDepth = 0.72,
  causticsDepth = 3.6,
  causticsIntensity = 0.95,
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
  let sceneCaptureTarget = null;
  let sceneCaptureDepthTex = null;
  let captureW = 0;
  let captureH = 0;
  let fallback1x1Tex = null;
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

    if (typeof THREE.DataTexture === 'function') {
      fallback1x1Tex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
      fallback1x1Tex.needsUpdate = true;
    }

    const glslOpt = THREE.GLSL3 ? { glslVersion: THREE.GLSL3 } : {};
    const makeMat4 = () => (THREE && typeof THREE.Matrix4 === 'function' ? new THREE.Matrix4() : { elements: new Float32Array(16) });
    material = new THREE.ShaderMaterial({
      ...glslOpt,
      transparent: true,
      depthWrite: false,
      side: THREE.FrontSide ?? 0,
      blending: blendPolicy.blending,
      premultipliedAlpha: blendPolicy.premultipliedAlpha,
      uniforms: {
        uTime: { value: 0 },
        uWaveAmp: { value: waveAmp },
        uOceanArrayTex: { value: arrayTexture },
        uSceneColorTex: { value: fallback1x1Tex },
        uSceneDepthTex: { value: fallback1x1Tex },
        uHasSceneCapture: { value: 0.0 },
        uInvViewProj: { value: makeMat4() },
        uCameraNearFar: { value: makeVec2(THREE, 0.5, 500.0) },
        uViewportSize: { value: makeVec2(THREE, 1280, 720) },
        uLayer0: { value: 0 },
        uLayer1: { value: 1 },
        uLayerBlend: { value: 0 },
        uOriginOffset: { value: makeVec2(THREE, originAccumX, originAccumZ) },
        uFlowDir: { value: makeVec2(THREE, Number(flowDir?.[0]) || 0, Number(flowDir?.[1]) || 0) },
        uUvScale: { value: uvScale },
        uShallowColor: { value: makeColor(THREE, shallowColor) },
        uDeepColor: { value: makeColor(THREE, deepColor) },
        uSkyReflectColor: { value: makeColor(THREE, skyReflectColor) },
        uFoamColor: { value: makeColor(THREE, foamColor) },
        uCausticsColor: { value: makeColor(THREE, causticsColor) },
        uSunDir: {
          value: typeof THREE.Vector3 === 'function'
            ? new THREE.Vector3(sunDirection[0], sunDirection[1], sunDirection[2])
            : { x: sunDirection[0], y: sunDirection[1], z: sunDirection[2] },
        },
        uRefractionStrength: { value: refractionStrength },
        uDepthMax: { value: depthMax },
        uShoreFadeDepth: { value: shoreFadeDepth },
        uFoamDepth: { value: foamDepth },
        uCausticsDepth: { value: causticsDepth },
        uCausticsIntensity: { value: causticsIntensity },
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
    fallback1x1Tex?.dispose?.();
    sceneCaptureTarget?.dispose?.();
    sceneCaptureDepthTex?.dispose?.();
    mesh = null;
    geometry = null;
    material = null;
    arrayTexture = null;
    fallback1x1Tex = null;
    sceneCaptureTarget = null;
    sceneCaptureDepthTex = null;
    captureW = 0; captureH = 0;
    textureBytes = 0;
    dataSource = 'disabled';
  }

  /** 外部直接绑定不透明 SceneColor + SceneDepth（例如接 ThreePostProcessComposer 零二次渲染）。 */
  function setSceneCaptureTextures(colorTex, depthTex, nearP = 0.5, farP = 500, vpW = 1280, vpH = 720, camera = null) {
    if (!material) return false;
    const u = material.uniforms;
    u.uSceneColorTex.value = colorTex || fallback1x1Tex;
    u.uSceneDepthTex.value = depthTex || fallback1x1Tex;
    u.uHasSceneCapture.value = (colorTex && depthTex) ? 1.0 : 0.0;
    u.uCameraNearFar.value.set(Math.max(0.01, Number(nearP) || 0.5), Math.max(1, Number(farP) || 500));
    u.uViewportSize.value.set(Math.max(1, Number(vpW) || 1280), Math.max(1, Number(vpH) || 720));
    if (camera && u.uInvViewProj?.value?.multiplyMatrices && camera.matrixWorld && camera.projectionMatrixInverse) {
      camera.updateMatrixWorld?.();
      u.uInvViewProj.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
    }
    return Boolean(colorTex && depthTex);
  }

  /** 独立 Water Pass 真屏幕折射渲染：先抓不透明水底/礁石 Color+Depth，再渲染带折射/焦散/岸边柔边的水面。 */
  function renderWithRefraction(renderer, targetScene, camera) {
    if (disposed || !active || !mesh || !renderer || !targetScene || !camera) return false;
    if (typeof THREE.WebGLRenderTarget !== 'function' || typeof THREE.DepthTexture !== 'function') {
      renderer.render(targetScene, camera);
      return false;
    }
    const sz = renderer.getDrawingBufferSize ? renderer.getDrawingBufferSize(makeVec2(THREE, 1280, 720)) : { x: 1280, y: 720 };
    const w = Math.max(1, Math.trunc(sz.x || 1280)), h = Math.max(1, Math.trunc(sz.y || 720));
    if (!sceneCaptureTarget || captureW !== w || captureH !== h) {
      sceneCaptureTarget?.dispose?.();
      sceneCaptureDepthTex?.dispose?.();
      sceneCaptureDepthTex = new THREE.DepthTexture(w, h);
      sceneCaptureDepthTex.type = THREE.UnsignedIntType;
      sceneCaptureTarget = new THREE.WebGLRenderTarget(w, h, {
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
        type: THREE.HalfFloatType ?? THREE.UnsignedByteType,
        depthBuffer: true, depthTexture: sceneCaptureDepthTex,
      });
      captureW = w; captureH = h;
    }
    const prevTarget = renderer.getRenderTarget?.() ?? null;
    const prevVis = mesh.visible;
    mesh.visible = false;
    renderer.setRenderTarget(sceneCaptureTarget);
    renderer.render(targetScene, camera);
    renderer.setRenderTarget(prevTarget);
    mesh.visible = prevVis;
    setSceneCaptureTextures(sceneCaptureTarget.texture, sceneCaptureDepthTex, camera.near, camera.far, w, h, camera);
    renderer.render(targetScene, camera);
    return true;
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
    get material() { return material; },
    get enabled() { return active; },
    get graphics() { return gfx; },
    setEnabled,
    setSceneCaptureTextures,
    renderWithRefraction,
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
