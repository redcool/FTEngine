// FtWater2ThreeMounter.js — FTWater 2.0 Three.js/WebGL2+WebGPU 双轨水体实机挂载器（1-DC Crest Clipmap + 真深度防穿帮折射 + 4 轮显存 +0/+0，决策 #136 Wave 2 · <=360L）。

import { SAFE_BLEND_INTENTS } from '../common/GpuTextureAndBufferTools.js';
import { createFTGraphicsSync } from '../graphics/FtGraphicsContext.js';
import {
  FT_WATER2_TRACKS,
  createFtWater2DualTrackController,
} from './FtWater2DualTrackController.js';
import {
  THREE_GLSL3_FTWATER2_VERT,
  THREE_GLSL3_FTWATER2_FRAG,
} from './FtWater2OpticalShaders.js';

function makeVec2(THREE, x, y) {
  return typeof THREE.Vector2 === 'function' ? new THREE.Vector2(x, y) : { x, y, set(nx, ny) { this.x = nx; this.y = ny; return this; } };
}
function makeVec3(THREE, x, y, z) {
  return typeof THREE.Vector3 === 'function' ? new THREE.Vector3(x, y, z) : { x, y, z, set(nx, ny, nz) { this.x = nx; this.y = ny; this.z = nz; return this; } };
}
function makeVec4(THREE, x, y, z, w) {
  return typeof THREE.Vector4 === 'function' ? new THREE.Vector4(x, y, z, w) : { x, y, z, w, set(nx, ny, nz, nw) { this.x = nx; this.y = ny; this.z = nz; this.w = nw; return this; } };
}
function makeMat4(THREE) {
  return typeof THREE.Matrix4 === 'function' ? new THREE.Matrix4() : { elements: new Float32Array(16), multiplyMatrices() { return this; } };
}
function makeColorLinear(THREE, r, g, b) {
  return typeof THREE.Color === 'function' ? new THREE.Color(r, g, b) : { r, g, b };
}

function createRgbaArrayTex(THREE, bytes, width, height, layers) {
  const tex = typeof THREE.DataArrayTexture === 'function'
    ? new THREE.DataArrayTexture(bytes, width, height, layers)
    : new THREE.DataTexture(bytes, width, height);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.unpackAlignment = 1;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** 将 FTWater 2.0 双轨水体（Crest 7~8 环 Clipmap + WebGPU FFT / Blender 64 帧烘焙 / Gerstner）挂载至 Three.js 场景。 */
export function mountFtWater2ToThree({
  THREE,
  scene = null,
  graphics = null,
  controller = null,
  controllerOptions = {},
  enabled = true,
  deviceProfile = null,
  waterLevelY = 0.0,
  waveAmp = 0.55,
  choppiness = 1.15,
  sunDirection = [0.38, 0.34, -0.86],
  sssIntensity = 1.25,
  refractionStrength = 0.036,
  causticsIntensity = 1.25,
  causticsDepth = 5.5,
  shoreFadeDepth = 0.24,
  foamDepth = 0.85,
  shallowDampDepth = 2.4,
  seabedShape = [4.0, 0.14, 1.4, 0.0],
} = {}) {
  if (!THREE) throw new Error('mountFtWater2ToThree 需要 THREE 命名空间');
  let active = Boolean(enabled);
  let disposed = false;
  const ownsController = !controller;
  const ctrl = controller || createFtWater2DualTrackController({ enabled: active, ...controllerOptions });
  const ownsGraphics = !graphics;
  const gfx = graphics || createFTGraphicsSync({ THREE, deviceProfile });
  const blendPolicy = gfx.resolveBlending(SAFE_BLEND_INTENTS.ALPHA, { deviceProfile });

  let mesh = null, geometry = null, material = null;
  let fftDispTex = null, fftNormTex = null;
  let bakedDispTex = null, bakedNormTex = null, bakedTexKey = '';
  let dummyArrayTex = null, fallback1x1Tex = null;
  let captureTarget = null, captureDepthTex = null, captureW = 0, captureH = 0;

  function makeRingCenterUniforms() {
    const arr = [];
    for (let i = 0; i < 10; i += 1) arr.push(makeVec4(THREE, 0, 0, 0, 0));
    return arr;
  }

  function syncBakedGpuTexturesIfNeeded() {
    if (!material) return;
    const packs = ctrl.oceanSeq.getFtw2Packs();
    if (!packs.dispPack) return;
    const key = `${packs.dispPack.width}x${packs.dispPack.layerCount}:${packs.dispPack.tileMeters}`;
    if (key === bakedTexKey && bakedDispTex) return;
    bakedDispTex?.dispose?.();
    bakedNormTex?.dispose?.();
    const d = packs.dispPack;
    const n = packs.normPack || packs.dispPack;
    bakedDispTex = createRgbaArrayTex(THREE, d.pixels, d.width, d.height, d.layerCount);
    bakedNormTex = createRgbaArrayTex(THREE, n.pixels, n.width, n.height, n.layerCount);
    bakedTexKey = key;
    const u = material.uniforms;
    u.uBakedMinDisp.value.set(d.minDisp[0], d.minDisp[1], d.minDisp[2]);
    u.uBakedMaxDisp.value.set(d.maxDisp[0], d.maxDisp[1], d.maxDisp[2]);
    u.uBakedParamsA.value.w = d.tileMeters;
  }

  function allocateGpu() {
    if (mesh || disposed || !active) return;
    const gd = ctrl.clipmap.geometryData;
    geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(gd.positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(gd.uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(gd.indices, 1));

    dummyArrayTex = createRgbaArrayTex(THREE, new Uint8Array([128, 128, 128, 0, 128, 128, 128, 0, 128, 128, 128, 0]), 1, 1, 3);
    const liveFft = ctrl.getLiveFftBridgeBuffers();
    fftDispTex = createRgbaArrayTex(THREE, liveFft.dispRgba, liveFft.resolution, liveFft.resolution, 3);
    fftNormTex = createRgbaArrayTex(THREE, liveFft.normRgba, liveFft.resolution, liveFft.resolution, 3);
    if (typeof THREE.DataTexture === 'function') {
      fallback1x1Tex = new THREE.DataTexture(new Uint8Array([90, 120, 150, 255]), 1, 1);
      fallback1x1Tex.needsUpdate = true;
    }

    const glslOpt = THREE.GLSL3 ? { glslVersion: THREE.GLSL3 } : {};
    material = new THREE.ShaderMaterial({
      ...glslOpt,
      transparent: true,
      depthWrite: true,
      side: THREE.FrontSide ?? 0,
      blending: blendPolicy.blending,
      premultipliedAlpha: blendPolicy.premultipliedAlpha,
      uniforms: {
        uRingCenters: { value: makeRingCenterUniforms() },
        uClipmapParams: { value: makeVec4(THREE, gd.baseStepMeters, gd.halfCells, gd.ringCount, shallowDampDepth) },
        uCameraLocalXZ: { value: makeVec2(THREE, 0, 0) },
        uOriginOffset: { value: makeVec2(THREE, 0, 0) },
        uWaterLevelY: { value: waterLevelY },
        uTime: { value: 0 },
        uTrackMode: { value: 2 },
        uWaveAmp: { value: waveAmp },
        uChoppiness: { value: choppiness },
        uWaveDispArrayTex: { value: fftDispTex },
        uWaveNormArrayTex: { value: fftNormTex },
        uBakedParamsA: { value: makeVec4(THREE, 0, 1, 0, 32.0) },
        uBakedParamsB: { value: makeVec4(THREE, 0, 1, 0, 0.85) },
        uBakedMinDisp: { value: makeVec3(THREE, -0.67, -0.78, -0.31) },
        uBakedMaxDisp: { value: makeVec3(THREE, 0.65, 0.80, 0.31) },
        uFftCascadeLengths: { value: makeVec3(THREE, liveFft.cascadeLengths[0], liveFft.cascadeLengths[1], liveFft.cascadeLengths[2]) },
        uFftMaxRanges: { value: makeVec3(THREE, liveFft.maxRange[0], liveFft.maxRange[1], liveFft.maxRange[2]) },
        uSeabedShape: { value: makeVec4(THREE, seabedShape[0], seabedShape[1], seabedShape[2], seabedShape[3]) },
        uSceneColorTex: { value: fallback1x1Tex },
        uSceneDepthTex: { value: fallback1x1Tex },
        uHasSceneCapture: { value: 0.0 },
        uInvViewProj: { value: makeMat4(THREE) },
        uViewProj: { value: makeMat4(THREE) },
        uViewportSize: { value: makeVec2(THREE, 1280, 720) },
        uSunDir: { value: makeVec3(THREE, sunDirection[0], sunDirection[1], sunDirection[2]) },
        uShallowColor: { value: makeColorLinear(THREE, 0.032, 0.42, 0.44) },
        uDeepColor: { value: makeColorLinear(THREE, 0.005, 0.032, 0.092) },
        uSssColor: { value: makeColorLinear(THREE, 0.03, 0.62, 0.48) },
        uSkyZenithColor: { value: makeColorLinear(THREE, 0.06, 0.21, 0.54) },
        uSkyHorizonColor: { value: makeColorLinear(THREE, 0.46, 0.68, 0.88) },
        uFoamColor: { value: makeColorLinear(THREE, 0.93, 0.97, 1.0) },
        uAbsorptionSigma: { value: makeVec3(THREE, 0.48, 0.145, 0.068) },
        uSssIntensity: { value: sssIntensity },
        uRefractionStrength: { value: refractionStrength },
        uCausticsIntensity: { value: causticsIntensity },
        uCausticsDepth: { value: causticsDepth },
        uShoreFadeDepth: { value: shoreFadeDepth },
        uFoamDepth: { value: foamDepth },
      },
      vertexShader: THREE_GLSL3_FTWATER2_VERT,
      fragmentShader: THREE_GLSL3_FTWATER2_FRAG,
    });

    mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 10;
    scene?.add?.(mesh);
  }

  function teardownGpu() {
    if (mesh && scene) scene.remove?.(mesh);
    geometry?.dispose?.(); material?.dispose?.();
    fftDispTex?.dispose?.(); fftNormTex?.dispose?.();
    bakedDispTex?.dispose?.(); bakedNormTex?.dispose?.();
    dummyArrayTex?.dispose?.(); fallback1x1Tex?.dispose?.();
    captureTarget?.dispose?.(); captureDepthTex?.dispose?.();
    mesh = null; geometry = null; material = null;
    fftDispTex = null; fftNormTex = null; bakedDispTex = null; bakedNormTex = null; bakedTexKey = '';
    dummyArrayTex = null; fallback1x1Tex = null; captureTarget = null; captureDepthTex = null;
    captureW = 0; captureH = 0;
  }

  if (active) allocateGpu();

  function update(dtSeconds = 1 / 60, camera = null, webgpuEncoder = null) {
    if (disposed || !active || !material) return { drawCalls: 0 };
    const camX = camera?.position?.x ?? 0;
    const camZ = camera?.position?.z ?? 0;
    const stepRes = ctrl.update(dtSeconds, camX, camZ, webgpuEncoder);
    const u = material.uniforms;
    const rc = ctrl.clipmap.ringCenters;
    for (let i = 0; i < 10; i += 1) {
      u.uRingCenters.value[i].set(rc[i * 4], rc[i * 4 + 1], rc[i * 4 + 2], rc[i * 4 + 3]);
    }
    const [ox, oy, oz] = ctrl.clipmap.getOriginAccum();
    u.uCameraLocalXZ.value.set(camX, camZ);
    u.uOriginOffset.value.set(ox, oz);
    u.uWaterLevelY.value = waterLevelY + oy;
    u.uTime.value = stepRes.elapsedSeconds;

    const trk = ctrl.activeTrack;
    if (trk === FT_WATER2_TRACKS.FFT_WEBGPU) {
      const liveFft = ctrl.getLiveFftBridgeBuffers();
      u.uTrackMode.value = 2;
      u.uFftMaxRanges.value.set(liveFft.maxRange[0], liveFft.maxRange[1], liveFft.maxRange[2]);
      fftDispTex.needsUpdate = true;
      fftNormTex.needsUpdate = true;
      u.uWaveDispArrayTex.value = fftDispTex;
      u.uWaveNormArrayTex.value = fftNormTex;
    } else if (trk === FT_WATER2_TRACKS.BLENDER_BAKED) {
      syncBakedGpuTexturesIfNeeded();
      if (bakedDispTex && bakedNormTex) {
        u.uTrackMode.value = 1;
        u.uBakedParamsA.value.x = stepRes.frameA.layer0;
        u.uBakedParamsA.value.y = stepRes.frameA.layer1;
        u.uBakedParamsA.value.z = stepRes.frameA.blend;
        u.uBakedParamsB.value.x = stepRes.frameB.layer0;
        u.uBakedParamsB.value.y = stepRes.frameB.layer1;
        u.uBakedParamsB.value.z = stepRes.frameB.blend;
        u.uWaveDispArrayTex.value = bakedDispTex;
        u.uWaveNormArrayTex.value = bakedNormTex;
      } else {
        u.uTrackMode.value = 0;
        u.uWaveDispArrayTex.value = dummyArrayTex;
        u.uWaveNormArrayTex.value = dummyArrayTex;
      }
    } else {
      u.uTrackMode.value = 0;
      u.uWaveDispArrayTex.value = dummyArrayTex;
      u.uWaveNormArrayTex.value = dummyArrayTex;
    }
    return { drawCalls: 1, activeTrack: trk };
  }

  function renderWithRefraction(renderer, targetScene, camera) {
    if (disposed || !active || !mesh || !renderer || !targetScene || !camera) return false;
    if (typeof THREE.WebGLRenderTarget !== 'function' || typeof THREE.DepthTexture !== 'function') {
      renderer.render(targetScene, camera);
      return false;
    }
    const sz = renderer.getDrawingBufferSize ? renderer.getDrawingBufferSize(makeVec2(THREE, 1280, 720)) : { x: 1280, y: 720 };
    const w = Math.max(1, Math.trunc(sz.x || 1280)), h = Math.max(1, Math.trunc(sz.y || 720));
    if (!captureTarget || captureW !== w || captureH !== h) {
      captureTarget?.dispose?.(); captureDepthTex?.dispose?.();
      captureDepthTex = new THREE.DepthTexture(w, h);
      captureDepthTex.type = THREE.UnsignedIntType;
      captureTarget = new THREE.WebGLRenderTarget(w, h, {
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
        type: THREE.HalfFloatType ?? THREE.UnsignedByteType,
        depthBuffer: true, depthTexture: captureDepthTex,
      });
      captureW = w; captureH = h;
    }
    const prevTarget = renderer.getRenderTarget?.() ?? null;
    mesh.visible = false;
    renderer.setRenderTarget(captureTarget);
    renderer.render(targetScene, camera);
    renderer.setRenderTarget(prevTarget);
    mesh.visible = true;

    const u = material.uniforms;
    u.uSceneColorTex.value = captureTarget.texture;
    u.uSceneDepthTex.value = captureDepthTex;
    u.uHasSceneCapture.value = 1.0;
    u.uViewportSize.value.set(w, h);
    camera.updateMatrixWorld?.();
    if (u.uInvViewProj.value.multiplyMatrices && camera.matrixWorld && camera.projectionMatrixInverse) {
      u.uInvViewProj.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
    }
    if (u.uViewProj.value.multiplyMatrices && camera.projectionMatrix && camera.matrixWorldInverse) {
      u.uViewProj.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    }
    renderer.render(targetScene, camera);
    return true;
  }

  function setOpticalParams(p = {}) {
    ctrl.setWaveParams(p);
    if (!material) return;
    const u = material.uniforms;
    if (Number.isFinite(Number(p.waveAmplitude))) u.uWaveAmp.value = Number(p.waveAmplitude);
    if (Number.isFinite(Number(p.choppiness))) u.uChoppiness.value = Number(p.choppiness);
    if (Number.isFinite(Number(p.sssIntensity))) u.uSssIntensity.value = Number(p.sssIntensity);
    if (Number.isFinite(Number(p.refractionStrength))) u.uRefractionStrength.value = Number(p.refractionStrength);
    if (Number.isFinite(Number(p.causticsIntensity))) u.uCausticsIntensity.value = Number(p.causticsIntensity);
    if (Number.isFinite(Number(p.causticsDepth))) u.uCausticsDepth.value = Number(p.causticsDepth);
    if (Number.isFinite(Number(p.absorptionScale))) {
      const s = Math.max(0.15, Number(p.absorptionScale));
      u.uAbsorptionSigma.value.set(0.48 * s, 0.145 * s, 0.068 * s);
    }
    if (Array.isArray(p.sunDirection) && p.sunDirection.length >= 3) {
      u.uSunDir.value.set(p.sunDirection[0], p.sunDirection[1], p.sunDirection[2]);
    }
  }

  function setEnabled(flag) {
    if (disposed) return false;
    const next = Boolean(flag);
    if (next === active) return active;
    active = next;
    ctrl.setEnabled(active);
    if (active) allocateGpu(); else teardownGpu();
    return active;
  }

  function dispose() {
    if (disposed) return;
    teardownGpu();
    active = false;
    if (ownsController) ctrl.dispose();
    if (ownsGraphics) gfx.dispose();
    disposed = true;
  }

  return {
    controller: ctrl,
    get mesh() { return mesh; },
    get material() { return material; },
    get enabled() { return active; },
    setEnabled,
    setOpticalParams,
    update,
    renderWithRefraction,
    applyOriginShift: (dx, dy, dz) => ctrl.applyOriginShift(dx, dy, dz),
    getDiagnostics: () => ({
      mounterName: 'FtWater2ThreeMounter',
      enabled: active,
      drawCalls: active && mesh ? 1 : 0,
      hasBakedGpuTextures: Boolean(bakedDispTex && bakedNormTex),
      captureSize: [captureW, captureH],
      controller: ctrl.getDiagnostics(),
      disposed,
    }),
    dispose,
  };
}
