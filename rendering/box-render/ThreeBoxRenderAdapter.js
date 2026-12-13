// ThreeBoxRenderAdapter.js — Three.js WebGL2/WebGPU 适配层与 BoxRenderPassOrchestrator 集中编排器。
// 通过依赖注入 threeNamespace 实现零硬编码 import，确保 Node 单测可注入轻量 Mock 验证完整编排与显存回收。

import {
  SAFE_BLEND_INTENTS,
  resolveSafeBlendingMode,
} from '../common/GpuTextureAndBufferTools.js';
import {
  BOX_LIGHT_TYPES,
  BOX_RENDER_BACKENDS,
  createBoxLightConfig,
  createBoxPostEffectsConfig,
  createBoxRenderConfig,
} from './BoxRenderContracts.js';
import {
  buildBoxLightingFragmentShaderGlsl300,
  buildBoxLightingVertexShaderGlsl300,
  buildBoxPostEffectsFragmentShaderGlsl300,
  buildBoxPostEffectsVertexShaderGlsl300,
  buildBoxRenderWebGpuWgslSnippets,
} from './BoxRenderShaders.js';

const DEGREES_TO_RADIANS = Math.PI / 180;

/**
 * 探测运行环境可用的最佳渲染后端（支持强制回退 WebGL2，满足 SteamDeck 硬约束）。
 * @param {{ preferredBackend?: string, navigatorLike?: object }} [options] - 探测配置。
 * @returns {{ activeBackend: string, isWebGpuAvailable: boolean }} 探测结果。
 */
export function detectBoxRenderBackend(options = {}) {
  const nav =
    options.navigatorLike !== undefined
      ? options.navigatorLike
      : typeof navigator !== 'undefined'
        ? navigator
        : null;
  const isWebGpuAvailable = Boolean(nav && nav.gpu);
  const activeBackend =
    options.preferredBackend === BOX_RENDER_BACKENDS.WEBGPU && isWebGpuAvailable
      ? BOX_RENDER_BACKENDS.WEBGPU
      : BOX_RENDER_BACKENDS.WEBGL2;

  return { activeBackend, isWebGpuAvailable };
}

/**
 * 创建带 DepthTexture（与可选 MRT 法线纹理位）的场景 Color + Depth 采集 RenderTarget。
 * @param {object} threeNamespace - 外部注入的 Three.js 命名空间。
 * @param {number} width - 初始宽度（像素）。
 * @param {number} height - 初始高度（像素）。
 * @param {{ enableMrtNormalSlot?: boolean }} [options] - 采集目标配置。
 * @returns {object} 采集目标封装对象（包含 renderTarget、depthTexture、resize、dispose）。
 */
export function createSceneColorDepthCaptureTarget(
  threeNamespace,
  width,
  height,
  options = {}
) {
  const safeWidth = Math.max(1, Math.floor(Number(width || 1)));
  const safeHeight = Math.max(1, Math.floor(Number(height || 1)));

  const depthTexture = new threeNamespace.DepthTexture(safeWidth, safeHeight);
  if (threeNamespace.DepthFormat !== undefined) {
    depthTexture.format = threeNamespace.DepthFormat;
  }
  if (threeNamespace.UnsignedIntType !== undefined) {
    depthTexture.type = threeNamespace.UnsignedIntType;
  }
  if (threeNamespace.NearestFilter !== undefined) {
    depthTexture.minFilter = threeNamespace.NearestFilter;
    depthTexture.magFilter = threeNamespace.NearestFilter;
  }

  const renderTargetOptions = {
    minFilter: threeNamespace.LinearFilter,
    magFilter: threeNamespace.LinearFilter,
    depthBuffer: true,
    stencilBuffer: false,
    depthTexture,
  };
  if (options.enableMrtNormalSlot) {
    renderTargetOptions.count = 2;
  }

  const renderTarget = new threeNamespace.WebGLRenderTarget(
    safeWidth,
    safeHeight,
    renderTargetOptions
  );

  return {
    renderTarget,
    depthTexture,
    getColorTexture() {
      return Array.isArray(renderTarget.textures) ? renderTarget.textures[0] : renderTarget.texture;
    },
    getNormalTexture() {
      return Array.isArray(renderTarget.textures) && renderTarget.textures.length > 1
        ? renderTarget.textures[1]
        : null;
    },
    resize(nextWidth, nextHeight) {
      const clampedW = Math.max(1, Math.floor(Number(nextWidth || 1)));
      const clampedH = Math.max(1, Math.floor(Number(nextHeight || 1)));
      renderTarget.setSize(clampedW, clampedH);
    },
    dispose() {
      depthTexture.dispose();
      renderTarget.dispose();
    },
  };
}

/**
 * 创建 BoxLighting 材质（WebGL2 GLSL 300 es，默认背面剔除 + 关闭深度写入防止相机入盒消失 + 加法混合）。
 * @param {object} threeNamespace - Three.js 命名空间。
 * @param {object} [rawLightConfig] - 光源参数。
 * @param {{ sceneColorTexture?: object, sceneDepthTexture?: object, sceneNormalTexture?: object, lightCookieTexture?: object }} [bindings] - 屏幕贴图绑定。
 * @returns {object} Three.js RawShaderMaterial（附带 updateConfig 与 syncFromMeshAndCamera 方法）。
 */
export function createBoxLightMaterial(threeNamespace, rawLightConfig = {}, bindings = {}) {
  let config = createBoxLightConfig(rawLightConfig);
  const outerCos = Math.cos(config.spotOuterAngleDegrees * DEGREES_TO_RADIANS * 0.5);
  const innerCos = Math.cos(config.spotInnerAngleDegrees * DEGREES_TO_RADIANS * 0.5);

  const uniforms = {
    uFullScreenOn: { value: config.fullScreenOn ? 1.0 : 0.0 },
    uScreenRange: { value: new threeNamespace.Vector4(...config.screenRange) },
    uSceneColorTexture: { value: bindings.sceneColorTexture || null },
    uSceneDepthTexture: { value: bindings.sceneDepthTexture || null },
    uSceneNormalTexture: { value: bindings.sceneNormalTexture || null },
    uLightCookieTexture: { value: bindings.lightCookieTexture || null },
    uScreenSize: { value: new threeNamespace.Vector2(1280, 720) },
    uInverseViewProjectionMatrix: { value: new threeNamespace.Matrix4() },
    uCameraWorldPosition: { value: new threeNamespace.Vector3() },
    uTimeSeconds: { value: 0 },
    uNormalReconstructionMode: { value: config.normalReconstructionMode },
    uDebugVisualizeNormal: { value: config.debugVisualizeNormal ? 1.0 : 0.0 },
    uLightType: { value: config.lightType },
    uLightWorldPosition: { value: new threeNamespace.Vector3() },
    uLightWorldDirection: { value: new threeNamespace.Vector3(0, -1, 0) },
    uLightColor: { value: new threeNamespace.Vector3(...config.lightColor) },
    uLightRadius: { value: config.radius },
    uLightIntensity: { value: config.intensity },
    uLightFalloff: { value: config.falloff },
    uSpotLightCosAngles: { value: new threeNamespace.Vector2(outerCos, innerCos) },
    uUseLightCookie: { value: config.useLightCookie ? 1.0 : 0.0 },
    uVolumeEnabled: { value: config.volumeEnabled ? 1.0 : 0.0 },
    uVolumeColor: { value: new threeNamespace.Vector3(...config.volumeColor) },
    uVolumeDensity: { value: config.volumeDensity },
    uWholeVolumeAttenuation: { value: config.wholeVolumeAttenuation },
    uVolumeExtinction: { value: config.volumeExtinction },
    uVolumeTexScale: { value: config.volumeTexScale },
    uVolumeTexSpeed: { value: config.volumeTexSpeed },
  };

  const safeLightBlend = resolveSafeBlendingMode(
    threeNamespace,
    SAFE_BLEND_INTENTS.LOCAL_SPARK,
    rawLightConfig?.deviceProfile || bindings?.deviceProfile || null,
    { allowDesktopControlledAdditive: rawLightConfig?.allowDesktopControlledAdditive !== false }
  );

  const material = new threeNamespace.RawShaderMaterial({
    glslVersion: threeNamespace.GLSL3,
    vertexShader: buildBoxLightingVertexShaderGlsl300(),
    fragmentShader: buildBoxLightingFragmentShaderGlsl300(),
    uniforms,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    // 3D 光照盒使用 BackSide 只渲染背面：无论相机在盒外还是走入盒内，背面始终可见，彻底防止相机入盒光照闪烁消失
    side: config.fullScreenOn ? threeNamespace.FrontSide : threeNamespace.BackSide,
    blending: safeLightBlend.blending,
    premultipliedAlpha: safeLightBlend.premultipliedAlpha,
  });

  const scratchViewProjection = new threeNamespace.Matrix4();
  const scratchForwardDirection = new threeNamespace.Vector3();

  material.userData = material.userData || {};
  material.userData.boxLightConfig = config;
  material.userData.wgslContract = buildBoxRenderWebGpuWgslSnippets().boxLightingUniformStructWgsl;

  material.updateBoxLightConfig = (nextPartialConfig) => {
    config = createBoxLightConfig({ ...config, ...nextPartialConfig });
    material.userData.boxLightConfig = config;
    uniforms.uFullScreenOn.value = config.fullScreenOn ? 1.0 : 0.0;
    uniforms.uScreenRange.value.set(...config.screenRange);
    uniforms.uNormalReconstructionMode.value = config.normalReconstructionMode;
    uniforms.uDebugVisualizeNormal.value = config.debugVisualizeNormal ? 1.0 : 0.0;
    uniforms.uLightType.value = config.lightType;
    uniforms.uLightColor.value.set(...config.lightColor);
    uniforms.uLightRadius.value = config.radius;
    uniforms.uLightIntensity.value = config.intensity;
    uniforms.uLightFalloff.value = config.falloff;
    uniforms.uSpotLightCosAngles.value.set(
      Math.cos(config.spotOuterAngleDegrees * DEGREES_TO_RADIANS * 0.5),
      Math.cos(config.spotInnerAngleDegrees * DEGREES_TO_RADIANS * 0.5)
    );
    uniforms.uUseLightCookie.value = config.useLightCookie ? 1.0 : 0.0;
    uniforms.uVolumeEnabled.value = config.volumeEnabled ? 1.0 : 0.0;
    uniforms.uVolumeColor.value.set(...config.volumeColor);
    uniforms.uVolumeDensity.value = config.volumeDensity;
    uniforms.uWholeVolumeAttenuation.value = config.wholeVolumeAttenuation;
    uniforms.uVolumeExtinction.value = config.volumeExtinction;
    uniforms.uVolumeTexScale.value = config.volumeTexScale;
    uniforms.uVolumeTexSpeed.value = config.volumeTexSpeed;
    material.side = config.fullScreenOn ? threeNamespace.FrontSide : threeNamespace.BackSide;
    return config;
  };

  material.syncFromMeshAndCamera = (lightBoxMesh, camera, screenWidth, screenHeight, timeSeconds) => {
    uniforms.uScreenSize.value.set(screenWidth, screenHeight);
    uniforms.uTimeSeconds.value = timeSeconds;

    scratchViewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    uniforms.uInverseViewProjectionMatrix.value.copy(scratchViewProjection).invert();
    uniforms.uCameraWorldPosition.value.setFromMatrixPosition(camera.matrixWorld);

    if (lightBoxMesh && lightBoxMesh.matrixWorld) {
      uniforms.uLightWorldPosition.value.setFromMatrixPosition(lightBoxMesh.matrixWorld);
      const elements = lightBoxMesh.matrixWorld.elements;
      // 遵循 Three.js 约定：盒体局部 -Z 为默认聚光/平行光照射方向
      scratchForwardDirection.set(-elements[8], -elements[9], -elements[10]).normalize();
      uniforms.uLightWorldDirection.value.copy(scratchForwardDirection);
    }
  };

  return material;
}

/**
 * 创建 BoxPostEffects 单 Pass 五合一后效盒材质（支持全屏与 3D 局部区域盒）。
 * @param {object} threeNamespace - Three.js 命名空间。
 * @param {object} [rawPostConfig] - 后效参数。
 * @param {{ sceneColorTexture?: object, sceneDepthTexture?: object }} [bindings] - 屏幕贴图绑定。
 * @returns {object} Three.js RawShaderMaterial（附带 updateBoxPostConfig 与 syncFromCamera 方法）。
 */
export function createBoxPostEffectsMaterial(threeNamespace, rawPostConfig = {}, bindings = {}) {
  let config = createBoxPostEffectsConfig(rawPostConfig);

  const uniforms = {
    uFullScreenOn: { value: config.fullScreenOn ? 1.0 : 0.0 },
    uScreenRange: { value: new threeNamespace.Vector4(...config.screenRange) },
    uBoxWorldMaskEnabled: { value: config.boxWorldMaskEnabled ? 1.0 : 0.0 },
    uBoxEdgeSoftness: { value: config.boxEdgeSoftness },
    uSceneColorTexture: { value: bindings.sceneColorTexture || null },
    uSceneDepthTexture: { value: bindings.sceneDepthTexture || null },
    uScreenSize: { value: new threeNamespace.Vector2(1280, 720) },
    uInverseViewProjectionMatrix: { value: new threeNamespace.Matrix4() },
    uCameraWorldPosition: { value: new threeNamespace.Vector3() },
    uTimeSeconds: { value: 0 },
    uNoiseEnabled: { value: config.noiseEnabled ? 1.0 : 0.0 },
    uNoiseTexelScale: { value: config.noiseTexelScale },
    uNoiseDirection: { value: new threeNamespace.Vector2(...config.noiseDirection) },
    uNoiseSpeed: { value: config.noiseSpeed },
    uNoiseScale: { value: config.noiseScale },
    uLensDistortionEnabled: { value: config.lensDistortionEnabled ? 1.0 : 0.0 },
    uLensDistortionIntensity: { value: config.lensDistortionIntensity },
    uLensDistortionAmplitude: { value: config.lensDistortionAmplitude },
    uLensDistortionCenter: { value: new threeNamespace.Vector2(...config.lensDistortionCenter) },
    uLensDistortionScale: { value: config.lensDistortionScale },
    uBlurEnabled: { value: config.blurEnabled ? 1.0 : 0.0 },
    uBlurSize: { value: config.blurSize },
    uBlurStepCount: { value: config.blurStepCount },
    uChromaticEnabled: { value: config.chromaticAberrationEnabled ? 1.0 : 0.0 },
    uChromaticCenter: { value: new threeNamespace.Vector2(...config.chromaticCenter) },
    uChromaticScale: { value: config.chromaticScale },
    uVignetteEnabled: { value: config.vignetteEnabled ? 1.0 : 0.0 },
    uVignetteRoundOn: { value: config.vignetteRoundOn ? 1.0 : 0.0 },
    uVignetteIntensity: { value: config.vignetteIntensity },
    uVignetteCenter: { value: new threeNamespace.Vector2(...config.vignetteCenter) },
    uVignetteRange: { value: new threeNamespace.Vector2(...config.vignetteRange) },
    uVignetteOval: { value: new threeNamespace.Vector2(...config.vignetteOval) },
    uVignetteColorInner: { value: new threeNamespace.Vector4(...config.vignetteColorInner) },
    uVignetteColorOuter: { value: new threeNamespace.Vector4(...config.vignetteColorOuter) },
  };

  const material = new threeNamespace.RawShaderMaterial({
    glslVersion: threeNamespace.GLSL3,
    vertexShader: buildBoxPostEffectsVertexShaderGlsl300(),
    fragmentShader: buildBoxPostEffectsFragmentShaderGlsl300(),
    uniforms,
    transparent: false,
    depthWrite: false,
    depthTest: false,
    side: config.fullScreenOn ? threeNamespace.FrontSide : threeNamespace.BackSide,
  });

  const scratchViewProjection = new threeNamespace.Matrix4();
  material.userData = material.userData || {};
  material.userData.boxPostConfig = config;
  material.userData.wgslContract = buildBoxRenderWebGpuWgslSnippets().boxPostUniformStructWgsl;

  material.updateBoxPostConfig = (nextPartialConfig) => {
    config = createBoxPostEffectsConfig({ ...config, ...nextPartialConfig });
    material.userData.boxPostConfig = config;
    uniforms.uFullScreenOn.value = config.fullScreenOn ? 1.0 : 0.0;
    uniforms.uScreenRange.value.set(...config.screenRange);
    uniforms.uBoxWorldMaskEnabled.value = config.boxWorldMaskEnabled ? 1.0 : 0.0;
    uniforms.uBoxEdgeSoftness.value = config.boxEdgeSoftness;
    uniforms.uNoiseEnabled.value = config.noiseEnabled ? 1.0 : 0.0;
    uniforms.uNoiseTexelScale.value = config.noiseTexelScale;
    uniforms.uNoiseDirection.value.set(...config.noiseDirection);
    uniforms.uNoiseSpeed.value = config.noiseSpeed;
    uniforms.uNoiseScale.value = config.noiseScale;
    uniforms.uLensDistortionEnabled.value = config.lensDistortionEnabled ? 1.0 : 0.0;
    uniforms.uLensDistortionIntensity.value = config.lensDistortionIntensity;
    uniforms.uLensDistortionAmplitude.value = config.lensDistortionAmplitude;
    uniforms.uLensDistortionCenter.value.set(...config.lensDistortionCenter);
    uniforms.uLensDistortionScale.value = config.lensDistortionScale;
    uniforms.uBlurEnabled.value = config.blurEnabled ? 1.0 : 0.0;
    uniforms.uBlurSize.value = config.blurSize;
    uniforms.uBlurStepCount.value = config.blurStepCount;
    uniforms.uChromaticEnabled.value = config.chromaticAberrationEnabled ? 1.0 : 0.0;
    uniforms.uChromaticCenter.value.set(...config.chromaticCenter);
    uniforms.uChromaticScale.value = config.chromaticScale;
    uniforms.uVignetteEnabled.value = config.vignetteEnabled ? 1.0 : 0.0;
    uniforms.uVignetteRoundOn.value = config.vignetteRoundOn ? 1.0 : 0.0;
    uniforms.uVignetteIntensity.value = config.vignetteIntensity;
    uniforms.uVignetteCenter.value.set(...config.vignetteCenter);
    uniforms.uVignetteRange.value.set(...config.vignetteRange);
    uniforms.uVignetteOval.value.set(...config.vignetteOval);
    uniforms.uVignetteColorInner.value.set(...config.vignetteColorInner);
    uniforms.uVignetteColorOuter.value.set(...config.vignetteColorOuter);
    material.side = config.fullScreenOn ? threeNamespace.FrontSide : threeNamespace.BackSide;
    return config;
  };

  material.syncFromCamera = (camera, screenWidth, screenHeight, timeSeconds) => {
    uniforms.uScreenSize.value.set(screenWidth, screenHeight);
    uniforms.uTimeSeconds.value = timeSeconds;
    scratchViewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    uniforms.uInverseViewProjectionMatrix.value.copy(scratchViewProjection).invert();
    uniforms.uCameraWorldPosition.value.setFromMatrixPosition(camera.matrixWorld);
  };

  return material;
}

/**
 * 创建 BoxRenderPassOrchestrator（集中流程编排器）：
 * 统一调度 1) 场景 Color+Depth RT 采集 -> 2) BoxLight 延迟光照与体积雾叠加 -> 3) BoxPostEffects 单 Pass 后效盒。
 * @param {object} threeNamespace - Three.js 命名空间。
 * @param {object} [options] - 编排器配置。
 * @returns {object} BoxRenderPassOrchestrator 实例。
 */
export function createBoxRenderPassOrchestrator(threeNamespace, options = {}) {
  const config = createBoxRenderConfig(options);
  const backendInfo = detectBoxRenderBackend({
    preferredBackend: config.preferredBackend,
    navigatorLike: options.navigatorLike,
  });

  let viewportWidth = Math.max(1, Math.floor(Number(options.width || 1280)));
  let viewportHeight = Math.max(1, Math.floor(Number(options.height || 720)));

  const sceneCapture = createSceneColorDepthCaptureTarget(
    threeNamespace,
    Math.round(viewportWidth * config.resolutionScale),
    Math.round(viewportHeight * config.resolutionScale),
    { enableMrtNormalSlot: config.enableMrtNormalSlot }
  );

  const unitBoxGeometry = new threeNamespace.BoxGeometry(1, 1, 1);
  const lightScene = new threeNamespace.Scene();
  const postScene = new threeNamespace.Scene();

  const lightEntries = [];
  const postEntries = [];
  let isDisposed = false;

  function assertNotDisposed() {
    if (isDisposed) {
      throw new Error('BoxRenderPassOrchestrator 已销毁，禁止继续操作');
    }
  }

  return {
    config,
    backendInfo,
    sceneCapture,

    addBoxLight(lightConfig = {}) {
      assertNotDisposed();
      const material = createBoxLightMaterial(
        threeNamespace,
        {
          normalReconstructionMode: config.normalReconstructionMode,
          ...lightConfig,
        },
        {
          sceneColorTexture: sceneCapture.getColorTexture(),
          sceneDepthTexture: sceneCapture.depthTexture,
          sceneNormalTexture: sceneCapture.getNormalTexture(),
          lightCookieTexture: lightConfig.lightCookieTexture || null,
        }
      );
      const mesh = new threeNamespace.Mesh(unitBoxGeometry, material);
      mesh.frustumCulled = false;
      lightScene.add(mesh);
      const entry = { mesh, material };
      lightEntries.push(entry);
      return entry;
    },

    addBoxPostEffect(postConfig = {}) {
      assertNotDisposed();
      const material = createBoxPostEffectsMaterial(threeNamespace, postConfig, {
        sceneColorTexture: sceneCapture.getColorTexture(),
        sceneDepthTexture: sceneCapture.depthTexture,
      });
      const mesh = new threeNamespace.Mesh(unitBoxGeometry, material);
      mesh.frustumCulled = false;
      postScene.add(mesh);
      const entry = { mesh, material };
      postEntries.push(entry);
      return entry;
    },

    setNormalReconstructionMode(mode) {
      assertNotDisposed();
      for (const entry of lightEntries) {
        entry.material.updateBoxLightConfig({ normalReconstructionMode: mode });
      }
    },

    resize(nextWidth, nextHeight) {
      assertNotDisposed();
      viewportWidth = Math.max(1, Math.floor(Number(nextWidth || 1)));
      viewportHeight = Math.max(1, Math.floor(Number(nextHeight || 1)));
      sceneCapture.resize(
        Math.round(viewportWidth * config.resolutionScale),
        Math.round(viewportHeight * config.resolutionScale)
      );
    },

    /**
     * 执行完整帧渲染：采集主场景 Color+Depth RT -> 叠加全部 BoxLight -> 执行 BoxPostEffects 输出至屏幕。
     */
    renderFrame(renderer, mainScene, camera, timeSeconds = 0) {
      assertNotDisposed();
      const renderWidth = Math.round(viewportWidth * config.resolutionScale);
      const renderHeight = Math.round(viewportHeight * config.resolutionScale);

      // Pass 1：将主不透明场景渲染至 Color + DepthTexture 离屏目标
      renderer.setRenderTarget(sceneCapture.renderTarget);
      renderer.clear();
      renderer.render(mainScene, camera);

      // Pass 2：保持主场景作为底图，在屏幕或后效源缓冲上叠加全部 3D/全屏 BoxLight
      const previousAutoClear = renderer.autoClear;
      renderer.autoClear = false;
      for (const entry of lightEntries) {
        entry.mesh.updateMatrixWorld(true);
        entry.material.syncFromMeshAndCamera(entry.mesh, camera, renderWidth, renderHeight, timeSeconds);
      }
      if (lightEntries.length > 0) {
        renderer.render(lightScene, camera);
      }

      // Pass 3：输出到主帧缓冲，执行单 Pass 五合一 BoxPostEffects
      renderer.setRenderTarget(null);
      renderer.clear();
      for (const entry of postEntries) {
        entry.mesh.updateMatrixWorld(true);
        entry.material.syncFromCamera(camera, viewportWidth, viewportHeight, timeSeconds);
      }
      if (postEntries.length > 0) {
        renderer.render(postScene, camera);
      } else {
        renderer.render(mainScene, camera);
      }
      renderer.autoClear = previousAutoClear;
    },

    getStatistics() {
      return {
        activeBackend: backendInfo.activeBackend,
        isWebGpuAvailable: backendInfo.isWebGpuAvailable,
        lightCount: lightEntries.length,
        postEffectCount: postEntries.length,
        viewportWidth,
        viewportHeight,
        isDisposed,
      };
    },

    dispose() {
      if (isDisposed) return;
      isDisposed = true;
      for (const entry of lightEntries) {
        entry.material.dispose();
      }
      for (const entry of postEntries) {
        entry.material.dispose();
      }
      lightEntries.length = 0;
      postEntries.length = 0;
      unitBoxGeometry.dispose();
      sceneCapture.dispose();
    },
  };
}
