// FtWater2ThreeMounter.js — FTWater 2.1 双轨水体实机挂载器（单 Mesh 密网格 Cube / Crest Clipmap + FlowMap + TilingOffset + KTX2 + 4轮 +0/+0，<=400L）。

import { SAFE_BLEND_INTENTS } from '../common/GpuTextureAndBufferTools.js';
import { createFTGraphicsSync } from '../graphics/FtGraphicsContext.js';
import {
  DEFAULT_SIDE_VOLUME_BOUNDS,
  buildWaterSideVolumeGeometryData,
  buildUnifiedWaterCubeGeometryData,
  THREE_GLSL3_FTWATER_SIDE_VERT,
  THREE_GLSL3_FTWATER_SIDE_FRAG,
} from '../../foundation/water/FtWaterSideVolumeMesh.js';
import { FT_WATER2_TRACKS, createFtWater2DualTrackController } from './FtWater2DualTrackController.js';
import { THREE_GLSL3_FTWATER2_VERT, THREE_GLSL3_FTWATER2_FRAG } from './FtWater2OpticalShaders.js';
import { FT_WATER2_FRESNEL_COLOR_DEFAULTS, FT_WATER2_WIND_DEFAULTS, clampWaterWindSpeed, resolveWaterFlowWeight, parseWaterColorRgb3, applyFtWater2OpticalUniformPatch } from './FtWater2OpticsMath.js';
import { FT_WATER_FLOW_PRESETS, FT_WATER_FLOW_DEFAULTS, createFtWaterFlowMapTexture } from './FtWaterFlowMap.js';
import { FT_WATER_DEFAULT_TILING_OFFSET } from './FtWaterKtx2TierLoader.js';
import {
  resolveRenderingBackend, makeBackendVec2, makeBackendVec3, makeBackendVec4, makeBackendMat4,
  makeBackendColorLinear, makeBackendBufferGeometry, makeBackendBufferAttribute,
  makeBackendDataTexture, makeBackendRgbaArrayTexture, makeBackendShaderMaterialWithBlending,
  makeBackendMesh, hasBackendDepthRtCtors, makeBackendDepthCaptureTarget,
} from '../../backend-adapter/index.js';

const finNum = (v, fb) => (Number.isFinite(Number(v)) ? Number(v) : fb);

/** 将 FTWater 2.1 双轨水体（单 Mesh 密网格 Cube / Clipmap + FlowMap + TilingOffset + PowerWater 5 联贴图）挂载至后端（兼容 backendAdapter 与旧版 THREE）。 */
export function mountFtWater2ToThree({
  THREE = null, backendAdapter = null, scene = null, graphics = null, controller = null, controllerOptions = {},
  enabled = true, deviceProfile = null, powerTextures = null, cutawayBox = null,
  flowPreset = FT_WATER_FLOW_PRESETS.STILL_OCEAN, flowStrength = FT_WATER_FLOW_DEFAULTS.flowStrength, flowSpeed = FT_WATER_FLOW_DEFAULTS.flowSpeed,
  waveTilingOffset = [FT_WATER_DEFAULT_TILING_OFFSET.tileScaleA, FT_WATER_DEFAULT_TILING_OFFSET.tileScaleB, 0, 0],
  waveTilingAngle = FT_WATER_DEFAULT_TILING_OFFSET.rotAngleRad,
  waterLevelY = 0.0, waveAmp = 0.58, choppiness = 1.18, windSpeed = controllerOptions.windSpeed ?? FT_WATER2_WIND_DEFAULTS.defaultWindSpeed,
  nearWaterColor = FT_WATER2_FRESNEL_COLOR_DEFAULTS.nearWaterColor, farWaterColor = FT_WATER2_FRESNEL_COLOR_DEFAULTS.farWaterColor,
  fresnelColorPower = FT_WATER2_FRESNEL_COLOR_DEFAULTS.fresnelColorPower, sunDirection = [0.38, 0.42, -0.825],
  sssIntensity = 1.15, refractionStrength = 0.038, causticsIntensity = 1.15, causticsDepth = 5.5,
  shoreFadeDepth = 0.18, foamDepth = 0.92, shallowDampDepth = 2.3,
  sparkleIntensity = 1.35, microNormalStrength = 1.0, seabedShape = [4.0, 0.14, 1.4, 0.0],
} = {}) {
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  if (!backendCtx.hasBackend) throw new Error('mountFtWater2ToThree 需要 backendAdapter 或 THREE 命名空间');
  let active = Boolean(enabled), disposed = false, extPowerTex = powerTextures;
  let curFlowPreset = flowPreset, curFlowStrength = finNum(flowStrength, 0.45), curFlowSpeed = finNum(flowSpeed, 0.28);
  let curWindSpeed = clampWaterWindSpeed(windSpeed), curFresnelPow = Math.max(0.5, finNum(fresnelColorPower, FT_WATER2_FRESNEL_COLOR_DEFAULTS.fresnelColorPower));
  let curNearCol = parseWaterColorRgb3(nearWaterColor, FT_WATER2_FRESNEL_COLOR_DEFAULTS.nearWaterColor);
  let curFarCol = parseWaterColorRgb3(farWaterColor, FT_WATER2_FRESNEL_COLOR_DEFAULTS.farWaterColor);
  let curTiling = [finNum(waveTilingOffset[0], 2.4), finNum(waveTilingOffset[1], 0.89), finNum(waveTilingOffset[2], 0), finNum(waveTilingOffset[3], 0)];
  let curTilingAngle = finNum(waveTilingAngle, FT_WATER_DEFAULT_TILING_OFFSET.rotAngleRad);
  let boxCfg = {
    enabled: Boolean(cutawayBox?.enabled),
    unifiedCube: Boolean(cutawayBox?.unifiedCube || cutawayBox?.mode === 'unified_cube'),
    minX: finNum(cutawayBox?.minX, DEFAULT_SIDE_VOLUME_BOUNDS.minX), maxX: finNum(cutawayBox?.maxX, DEFAULT_SIDE_VOLUME_BOUNDS.maxX),
    minZ: finNum(cutawayBox?.minZ, DEFAULT_SIDE_VOLUME_BOUNDS.minZ), maxZ: finNum(cutawayBox?.maxZ, DEFAULT_SIDE_VOLUME_BOUNDS.maxZ),
    bottomY: finNum(cutawayBox?.bottomY, DEFAULT_SIDE_VOLUME_BOUNDS.bottomY), stepMeters: finNum(cutawayBox?.stepMeters, DEFAULT_SIDE_VOLUME_BOUNDS.stepMeters),
    verticalRows: finNum(cutawayBox?.verticalRows, 8),
  };

  const ownsController = !controller, ctrl = controller || createFtWater2DualTrackController({ enabled: active, flowPreset: curFlowPreset, flowStrength: curFlowStrength, windSpeed: curWindSpeed, ...controllerOptions });
  const ownsGraphics = !graphics, gfx = graphics || createFTGraphicsSync({ THREE, backendAdapter, deviceProfile });
  const blendPolicy = gfx.resolveBlending(SAFE_BLEND_INTENTS.ALPHA, { deviceProfile });

  let mesh = null, clipmapGeometry = null, unifiedCubeGeometry = null, material = null;
  let sideMesh = null, sideGeometry = null, sideMaterial = null;
  let fftDispTex = null, fftNormTex = null, bakedDispTex = null, bakedNormTex = null, bakedTexKey = '';
  let dummyArrayTex = null, fallback1x1Tex = null, fallbackNoiseTex = null, flowMapTex = null, ownsFlowTex = false;
  let captureTarget = null, captureDepthTex = null, captureW = 0, captureH = 0, unifiedCubeStats = null;
  const resolvePowerTex = (key) => extPowerTex?.[key] || fallbackNoiseTex || fallback1x1Tex;

  function teardownSideVolume() {
    if (sideMesh && scene) scene.remove?.(sideMesh);
    sideGeometry?.dispose?.(); sideMaterial?.dispose?.();
    sideMesh = null; sideGeometry = null; sideMaterial = null;
  }

  function rebuildUnifiedCubeGeometry() {
    unifiedCubeGeometry?.dispose?.(); unifiedCubeGeometry = null; unifiedCubeStats = null;
    if (!active || disposed || !boxCfg.enabled || !boxCfg.unifiedCube) return;
    const cd = buildUnifiedWaterCubeGeometryData({
      minX: boxCfg.minX, maxX: boxCfg.maxX, minZ: boxCfg.minZ, maxZ: boxCfg.maxZ,
      bottomY: boxCfg.bottomY, stepMeters: Math.max(0.35, boxCfg.stepMeters), verticalRows: boxCfg.verticalRows,
    });
    unifiedCubeGeometry = makeBackendBufferGeometry(backendCtx);
    unifiedCubeGeometry.setAttribute('position', makeBackendBufferAttribute(backendCtx, cd.positions, 3));
    unifiedCubeGeometry.setAttribute('normal', makeBackendBufferAttribute(backendCtx, cd.normals, 3));
    unifiedCubeGeometry.setAttribute('uv', makeBackendBufferAttribute(backendCtx, cd.uvs, 2));
    unifiedCubeGeometry.setAttribute('aWaterMeta', makeBackendBufferAttribute(backendCtx, cd.waterMeta, 2));
    unifiedCubeGeometry.setIndex(makeBackendBufferAttribute(backendCtx, cd.indices, 1));
    unifiedCubeStats = { vertCount: cd.vertCount, triCount: cd.triCount, sharedPerimeterCount: cd.sharedPerimeterCount };
  }

  function syncCutawayMeshTopology() {
    teardownSideVolume();
    if (!active || disposed || !mesh || !material) return;
    const useUnified = boxCfg.enabled && boxCfg.unifiedCube;
    if (useUnified) {
      rebuildUnifiedCubeGeometry();
      mesh.geometry = unifiedCubeGeometry || clipmapGeometry;
      material.uniforms.uUnifiedCubeMode.value = 1.0;
      material.uniforms.uSideBottomY.value = boxCfg.bottomY;
      return;
    }
    unifiedCubeGeometry?.dispose?.(); unifiedCubeGeometry = null; unifiedCubeStats = null;
    mesh.geometry = clipmapGeometry;
    material.uniforms.uUnifiedCubeMode.value = 0.0;
    if (!boxCfg.enabled) return;
    const sd = buildWaterSideVolumeGeometryData(boxCfg);
    sideGeometry = makeBackendBufferGeometry(backendCtx);
    sideGeometry.setAttribute('position', makeBackendBufferAttribute(backendCtx, sd.positions, 3));
    sideGeometry.setAttribute('normal', makeBackendBufferAttribute(backendCtx, sd.normals, 3));
    sideGeometry.setAttribute('uv', makeBackendBufferAttribute(backendCtx, sd.uvs, 2));
    sideGeometry.setIndex(makeBackendBufferAttribute(backendCtx, sd.indices, 1));
    const tu = material.uniforms;
    sideMaterial = makeBackendShaderMaterialWithBlending(backendCtx, {
      glsl3: true, transparent: true, depthWrite: false, side: 'double',
      blending: blendPolicy.blending, premultipliedAlpha: blendPolicy.premultipliedAlpha,
      uniforms: {
        uOriginOffset: tu.uOriginOffset, uWaterLevelY: tu.uWaterLevelY, uTime: tu.uTime, uTrackMode: tu.uTrackMode,
        uWaveAmp: tu.uWaveAmp, uChoppiness: tu.uChoppiness, uShallowDampDepth: tu.uShallowDampDepth,
        uWaveDispArrayTex: tu.uWaveDispArrayTex, uBakedParamsA: tu.uBakedParamsA, uBakedParamsB: tu.uBakedParamsB,
        uWaveTilingOffset: tu.uWaveTilingOffset, uWaveTilingAngle: tu.uWaveTilingAngle,
        uBakedMinDisp: tu.uBakedMinDisp, uBakedMaxDisp: tu.uBakedMaxDisp,
        uFftCascadeLengths: tu.uFftCascadeLengths, uFftMaxRanges: tu.uFftMaxRanges, uSeabedShape: tu.uSeabedShape,
        uSideBottomY: { value: boxCfg.bottomY }, uMeniscusOverlap: { value: 0.001 },
        uSceneColorTex: tu.uSceneColorTex, uSceneDepthTex: tu.uSceneDepthTex,
        uNoise4LayersTex: tu.uNoise4LayersTex, uFractalSimplexTex: tu.uFractalSimplexTex,
        uHasSceneCapture: tu.uHasSceneCapture, uInvViewProj: tu.uInvViewProj, uViewportSize: tu.uViewportSize, uSunDir: tu.uSunDir,
        uSideBoxBounds: tu.uCutawayBoxBounds, uSideTopVolumeColor: tu.uSideTopVolumeColor,
        uSideDeepVolumeColor: tu.uSideDeepVolumeColor, uSideAbsorptionSigma: tu.uSideAbsorptionSigma,
        uSideRefractionStrength: { value: 0.007 },
      },
      vertexShader: THREE_GLSL3_FTWATER_SIDE_VERT, fragmentShader: THREE_GLSL3_FTWATER_SIDE_FRAG,
    });
    sideMesh = makeBackendMesh(backendCtx, sideGeometry, sideMaterial);
    sideMesh.frustumCulled = false; sideMesh.renderOrder = 11;
    scene?.add?.(sideMesh);
  }

  function syncBakedGpuTexturesIfNeeded() {
    if (!material) return;
    const packs = ctrl.oceanSeq.getFtw2Packs();
    if (!packs.dispPack) return;
    const key = `${packs.dispPack.width}x${packs.dispPack.layerCount}:${packs.dispPack.tileMeters}`;
    if (key === bakedTexKey && bakedDispTex) return;
    bakedDispTex?.dispose?.(); bakedNormTex?.dispose?.();
    const d = packs.dispPack, n = packs.normPack || packs.dispPack;
    bakedDispTex = makeBackendRgbaArrayTexture(backendCtx, d.pixels, d.width, d.height, d.layerCount);
    bakedNormTex = makeBackendRgbaArrayTexture(backendCtx, n.pixels, n.width, n.height, n.layerCount);
    bakedTexKey = key;
    material.uniforms.uBakedMinDisp.value.set(d.minDisp[0], d.minDisp[1], d.minDisp[2]);
    material.uniforms.uBakedMaxDisp.value.set(d.maxDisp[0], d.maxDisp[1], d.maxDisp[2]);
    material.uniforms.uBakedParamsA.value.w = d.tileMeters;
  }

  function allocateFlowTexture(preset) {
    if (ownsFlowTex) flowMapTex?.dispose?.();
    const created = createFtWaterFlowMapTexture(backendAdapter || THREE, { preset, size: 128, bounds: [boxCfg.minX, boxCfg.minZ, boxCfg.maxX, boxCfg.maxZ] });
    flowMapTex = created.texture || fallback1x1Tex;
    ownsFlowTex = Boolean(created.texture);
    if (material) material.uniforms.uFlowMapTex.value = flowMapTex;
  }

  function allocateGpu() {
    if (mesh || disposed || !active) return;
    const gd = ctrl.clipmap.geometryData;
    clipmapGeometry = makeBackendBufferGeometry(backendCtx);
    clipmapGeometry.setAttribute('position', makeBackendBufferAttribute(backendCtx, gd.positions, 3));
    clipmapGeometry.setAttribute('uv', makeBackendBufferAttribute(backendCtx, gd.uvs, 2));
    clipmapGeometry.setIndex(makeBackendBufferAttribute(backendCtx, gd.indices, 1));

    dummyArrayTex = makeBackendRgbaArrayTexture(backendCtx, new Uint8Array([128, 128, 128, 0, 128, 128, 128, 0, 128, 128, 128, 0]), 1, 1, 3);
    const liveFft = ctrl.getLiveFftBridgeBuffers();
    fftDispTex = makeBackendRgbaArrayTexture(backendCtx, liveFft.dispRgba, liveFft.resolution, liveFft.resolution, 3);
    fftNormTex = makeBackendRgbaArrayTexture(backendCtx, liveFft.normRgba, liveFft.resolution, liveFft.resolution, 3);
    fallback1x1Tex = makeBackendDataTexture(backendCtx, { data: new Uint8Array([90, 120, 150, 255]), width: 1, height: 1, format: 'rgba', type: 'unsigned_byte' });
    fallbackNoiseTex = makeBackendDataTexture(backendCtx, {
      data: new Uint8Array([118, 138, 124, 150, 146, 112, 162, 108, 152, 120, 104, 136, 110, 148, 134, 160]),
      width: 2, height: 2, format: 'rgba', type: 'unsigned_byte', wrapS: 'repeat', wrapT: 'repeat', minFilter: 'linear', magFilter: 'linear',
    });
    allocateFlowTexture(curFlowPreset);
    const ringCenters = Array.from({ length: 10 }, () => makeBackendVec4(backendCtx, 0, 0, 0, 0));
    material = makeBackendShaderMaterialWithBlending(backendCtx, {
      glsl3: true, transparent: true, depthWrite: true, side: 'front',
      blending: blendPolicy.blending, premultipliedAlpha: blendPolicy.premultipliedAlpha,
      uniforms: {
        uRingCenters: { value: ringCenters },
        uClipmapParams: { value: makeBackendVec4(backendCtx, gd.baseStepMeters, gd.halfCells, gd.ringCount, shallowDampDepth) },
        uShallowDampDepth: { value: shallowDampDepth }, uCameraLocalXZ: { value: makeBackendVec2(backendCtx, 0, 0) },
        uCutawayBoxBounds: { value: makeBackendVec4(backendCtx, boxCfg.minX, boxCfg.minZ, boxCfg.maxX, boxCfg.maxZ) },
        uCutawayBoxEnabled: { value: boxCfg.enabled ? 1.0 : 0.0 }, uUnifiedCubeMode: { value: boxCfg.enabled && boxCfg.unifiedCube ? 1.0 : 0.0 },
        uSideBottomY: { value: boxCfg.bottomY }, uOriginOffset: { value: makeBackendVec2(backendCtx, 0, 0) },
        uWaterLevelY: { value: waterLevelY }, uTime: { value: 0 }, uTrackMode: { value: 2 },
        uWaveAmp: { value: waveAmp }, uChoppiness: { value: choppiness }, uWindSpeed: { value: curWindSpeed },
        uWaveDispArrayTex: { value: fftDispTex }, uWaveNormArrayTex: { value: fftNormTex },
        uNoise4LayersTex: { value: resolvePowerTex('noise4layers') }, uNoise3LayersTex: { value: resolvePowerTex('noise3layers') },
        uFlowSpeedNoiseTex: { value: resolvePowerTex('flowSpeedNoise') }, uWindwakerFoamTex: { value: resolvePowerTex('windwakerFoam') },
        uFractalSimplexTex: { value: resolvePowerTex('fractalSimplex') }, uFlowMapTex: { value: flowMapTex },
        uFlowMapBounds: { value: makeBackendVec4(backendCtx, boxCfg.minX, boxCfg.minZ, boxCfg.maxX, boxCfg.maxZ) },
        uFlowParams: { value: makeBackendVec4(backendCtx, curFlowStrength, curFlowSpeed, resolveWaterFlowWeight(curFlowPreset), 0.0) },
        uBakedParamsA: { value: makeBackendVec4(backendCtx, 0, 1, 0, 32.0) }, uBakedParamsB: { value: makeBackendVec4(backendCtx, 0, 1, 0, 0.85) },
        uWaveTilingOffset: { value: makeBackendVec4(backendCtx, curTiling[0], curTiling[1], curTiling[2], curTiling[3]) },
        uWaveTilingAngle: { value: curTilingAngle },
        uBakedMinDisp: { value: makeBackendVec3(backendCtx, -0.67, -0.78, -0.31) }, uBakedMaxDisp: { value: makeBackendVec3(backendCtx, 0.65, 0.80, 0.31) },
        uFftCascadeLengths: { value: makeBackendVec3(backendCtx, liveFft.cascadeLengths[0], liveFft.cascadeLengths[1], liveFft.cascadeLengths[2]) },
        uFftMaxRanges: { value: makeBackendVec3(backendCtx, liveFft.maxRange[0], liveFft.maxRange[1], liveFft.maxRange[2]) },
        uSeabedShape: { value: makeBackendVec4(backendCtx, seabedShape[0], seabedShape[1], seabedShape[2], seabedShape[3]) },
        uSceneColorTex: { value: fallback1x1Tex }, uSceneDepthTex: { value: fallback1x1Tex },
        uHasSceneCapture: { value: 0.0 }, uInvViewProj: { value: makeBackendMat4(backendCtx) }, uViewProj: { value: makeBackendMat4(backendCtx) },
        uViewportSize: { value: makeBackendVec2(backendCtx, 1280, 720) }, uSunDir: { value: makeBackendVec3(backendCtx, sunDirection[0], sunDirection[1], sunDirection[2]) },
        uShallowColor: { value: makeBackendColorLinear(backendCtx, 0.006, 0.42, 0.38) }, uDeepColor: { value: makeBackendColorLinear(backendCtx, 0.005, 0.038, 0.125) },
        uNearWaterColor: { value: makeBackendColorLinear(backendCtx, curNearCol[0], curNearCol[1], curNearCol[2]) },
        uFarWaterColor: { value: makeBackendColorLinear(backendCtx, curFarCol[0], curFarCol[1], curFarCol[2]) }, uFresnelColorPower: { value: curFresnelPow },
        uSssColor: { value: makeBackendColorLinear(backendCtx, 0.016, 0.48, 0.42) }, uSkyZenithColor: { value: makeBackendColorLinear(backendCtx, 0.018, 0.048, 0.135) },
        uSkyHorizonColor: { value: makeBackendColorLinear(backendCtx, 0.285, 0.405, 0.525) }, uFoamColor: { value: makeBackendColorLinear(backendCtx, 0.92, 0.96, 1.00) },
        uAbsorptionSigma: { value: makeBackendVec3(backendCtx, 1.42, 0.36, 0.29) },
        uSideTopVolumeColor: { value: makeBackendColorLinear(backendCtx, 0.007, 0.078, 0.104) }, uSideDeepVolumeColor: { value: makeBackendColorLinear(backendCtx, 0.003, 0.028, 0.048) },
        uSideAbsorptionSigma: { value: makeBackendVec3(backendCtx, 0.58, 0.25, 0.27) },
        uSssIntensity: { value: sssIntensity }, uRefractionStrength: { value: refractionStrength },
        uCausticsIntensity: { value: causticsIntensity }, uCausticsDepth: { value: causticsDepth },
        uShoreFadeDepth: { value: shoreFadeDepth }, uFoamDepth: { value: foamDepth },
        uSparkleIntensity: { value: sparkleIntensity }, uMicroNormalStrength: { value: microNormalStrength },
      },
      vertexShader: THREE_GLSL3_FTWATER2_VERT, fragmentShader: THREE_GLSL3_FTWATER2_FRAG,
    });
    mesh = makeBackendMesh(backendCtx, clipmapGeometry, material);
    mesh.frustumCulled = false; mesh.renderOrder = 10;
    scene?.add?.(mesh);
    syncCutawayMeshTopology();
  }

  function teardownGpu() {
    teardownSideVolume();
    if (mesh && scene) scene.remove?.(mesh);
    clipmapGeometry?.dispose?.(); unifiedCubeGeometry?.dispose?.(); material?.dispose?.();
    fftDispTex?.dispose?.(); fftNormTex?.dispose?.(); bakedDispTex?.dispose?.(); bakedNormTex?.dispose?.();
    dummyArrayTex?.dispose?.(); fallback1x1Tex?.dispose?.(); fallbackNoiseTex?.dispose?.();
    if (ownsFlowTex) flowMapTex?.dispose?.();
    captureTarget?.dispose?.(); captureDepthTex?.dispose?.();
    mesh = null; clipmapGeometry = null; unifiedCubeGeometry = null; material = null; unifiedCubeStats = null;
    fftDispTex = null; fftNormTex = null; bakedDispTex = null; bakedNormTex = null; bakedTexKey = '';
    dummyArrayTex = null; fallback1x1Tex = null; fallbackNoiseTex = null; flowMapTex = null; ownsFlowTex = false;
    captureTarget = null; captureDepthTex = null; captureW = 0; captureH = 0;
  }

  if (active) allocateGpu();

  function setPowerTextures(texMap = null) {
    extPowerTex = texMap;
    if (!material) return;
    const u = material.uniforms;
    u.uNoise4LayersTex.value = resolvePowerTex('noise4layers'); u.uNoise3LayersTex.value = resolvePowerTex('noise3layers');
    u.uFlowSpeedNoiseTex.value = resolvePowerTex('flowSpeedNoise'); u.uWindwakerFoamTex.value = resolvePowerTex('windwakerFoam');
    u.uFractalSimplexTex.value = resolvePowerTex('fractalSimplex');
    if (sideMaterial) { sideMaterial.uniforms.uNoise4LayersTex.value = u.uNoise4LayersTex.value; sideMaterial.uniforms.uFractalSimplexTex.value = u.uFractalSimplexTex.value; }
  }

  function setCutawayBox(nextBox = {}) {
    boxCfg = {
      ...boxCfg, ...nextBox,
      enabled: nextBox.enabled !== undefined ? Boolean(nextBox.enabled) : boxCfg.enabled,
      unifiedCube: nextBox.unifiedCube !== undefined ? Boolean(nextBox.unifiedCube) : (nextBox.mode ? nextBox.mode === 'unified_cube' : boxCfg.unifiedCube),
    };
    if (material) {
      material.uniforms.uCutawayBoxEnabled.value = boxCfg.enabled ? 1.0 : 0.0;
      material.uniforms.uCutawayBoxBounds.value.set(boxCfg.minX, boxCfg.minZ, boxCfg.maxX, boxCfg.maxZ);
      material.uniforms.uFlowMapBounds.value.set(boxCfg.minX, boxCfg.minZ, boxCfg.maxX, boxCfg.maxZ);
    }
    syncCutawayMeshTopology();
    return { ...boxCfg };
  }

  function setFlowMapPreset(preset = FT_WATER_FLOW_PRESETS.STILL_OCEAN, { strength, speed } = {}) {
    curFlowPreset = Object.values(FT_WATER_FLOW_PRESETS).includes(preset) ? preset : FT_WATER_FLOW_PRESETS.STILL_OCEAN;
    if (Number.isFinite(Number(strength))) curFlowStrength = Math.max(0, Number(strength));
    if (Number.isFinite(Number(speed))) curFlowSpeed = Math.max(0.01, Number(speed));
    if (active && !disposed) allocateFlowTexture(curFlowPreset);
    if (material) material.uniforms.uFlowParams.value.set(curFlowStrength, curFlowSpeed, resolveWaterFlowWeight(curFlowPreset), 0.0);
    ctrl.setFlowPreset?.(curFlowPreset, { strength: curFlowStrength });
    return curFlowPreset;
  }

  function setFlowMapTexture(extTex) {
    if (!extTex) return false;
    if (ownsFlowTex) flowMapTex?.dispose?.();
    flowMapTex = extTex; ownsFlowTex = false;
    if (material) { material.uniforms.uFlowMapTex.value = extTex; material.uniforms.uFlowParams.value.z = 1.0; }
    return true;
  }

  function setWaveTilingOffset(offset4, rotAngleRad = curTilingAngle) {
    if (Array.isArray(offset4) && offset4.length >= 2) {
      curTiling = [finNum(offset4[0], curTiling[0]), finNum(offset4[1], curTiling[1]), finNum(offset4[2], curTiling[2]), finNum(offset4[3], curTiling[3])];
    }
    curTilingAngle = finNum(rotAngleRad, curTilingAngle);
    if (material) {
      material.uniforms.uWaveTilingOffset.value.set(curTiling[0], curTiling[1], curTiling[2], curTiling[3]);
      material.uniforms.uWaveTilingAngle.value = curTilingAngle;
    }
    return { waveTilingOffset: [...curTiling], waveTilingAngle: curTilingAngle };
  }

  function update(dtSeconds = 1 / 60, camera = null, webgpuEncoder = null) {
    if (disposed || !active || !material) return { drawCalls: 0 };
    const camX = camera?.position?.x ?? 0, camZ = camera?.position?.z ?? 0;
    const stepRes = ctrl.update(dtSeconds, camX, camZ, webgpuEncoder);
    const u = material.uniforms, rc = ctrl.clipmap.ringCenters;
    for (let i = 0; i < 10; i += 1) u.uRingCenters.value[i].set(rc[i * 4], rc[i * 4 + 1], rc[i * 4 + 2], rc[i * 4 + 3]);
    const [ox, oy, oz] = ctrl.clipmap.getOriginAccum();
    u.uCameraLocalXZ.value.set(camX, camZ); u.uOriginOffset.value.set(ox, oz);
    u.uWaterLevelY.value = waterLevelY + oy; u.uTime.value = stepRes.elapsedSeconds;

    const trk = ctrl.activeTrack;
    if (trk === FT_WATER2_TRACKS.FFT_WEBGPU) {
      const liveFft = ctrl.getLiveFftBridgeBuffers();
      u.uTrackMode.value = 2; u.uFftMaxRanges.value.set(liveFft.maxRange[0], liveFft.maxRange[1], liveFft.maxRange[2]);
      const fftDirty = typeof ctrl.consumeLiveFftDirtyFlag === 'function' ? ctrl.consumeLiveFftDirtyFlag() : true;
      if (fftDirty) { fftDispTex.needsUpdate = true; fftNormTex.needsUpdate = true; }
      u.uWaveDispArrayTex.value = fftDispTex; u.uWaveNormArrayTex.value = fftNormTex;
    } else if (trk === FT_WATER2_TRACKS.BLENDER_BAKED) {
      syncBakedGpuTexturesIfNeeded();
      if (bakedDispTex && bakedNormTex) {
        u.uTrackMode.value = 1;
        u.uBakedParamsA.value.x = stepRes.frameA.layer0; u.uBakedParamsA.value.y = stepRes.frameA.layer1; u.uBakedParamsA.value.z = stepRes.frameA.blend;
        u.uBakedParamsB.value.x = stepRes.frameB.layer0; u.uBakedParamsB.value.y = stepRes.frameB.layer1; u.uBakedParamsB.value.z = stepRes.frameB.blend;
        u.uWaveDispArrayTex.value = bakedDispTex; u.uWaveNormArrayTex.value = bakedNormTex;
      } else { u.uTrackMode.value = 0; u.uWaveDispArrayTex.value = dummyArrayTex; u.uWaveNormArrayTex.value = dummyArrayTex; }
    } else { u.uTrackMode.value = 0; u.uWaveDispArrayTex.value = dummyArrayTex; u.uWaveNormArrayTex.value = dummyArrayTex; }
    return { drawCalls: 1, sideVolumeDrawCalls: sideMesh ? 1 : 0, totalWaterDrawCalls: 1 + (sideMesh ? 1 : 0), unifiedCubeActive: Boolean(unifiedCubeGeometry), activeTrack: trk };
  }

  function renderWithRefraction(renderer, targetScene, camera) {
    if (disposed || !active || !mesh || !renderer || !targetScene || !camera) return false;
    if (!hasBackendDepthRtCtors(backendCtx)) { renderer.render(targetScene, camera); return false; }
    const sz = renderer.getDrawingBufferSize ? renderer.getDrawingBufferSize(makeBackendVec2(backendCtx, 1280, 720)) : { x: 1280, y: 720 };
    const w = Math.max(1, Math.trunc(sz.x || 1280)), h = Math.max(1, Math.trunc(sz.y || 720));
    if (!captureTarget || captureW !== w || captureH !== h) {
      captureTarget?.dispose?.(); captureDepthTex?.dispose?.();
      const cap = makeBackendDepthCaptureTarget(backendCtx, w, h, { isWebGl2: true, withDepth: true, attachDepthTex: true, useHalfFloat: true, nearestDepth: false });
      captureTarget = cap.rt; captureDepthTex = cap.depthTexture;
      captureW = w; captureH = h;
    }
    const prevTarget = renderer.getRenderTarget?.() ?? null;
    mesh.visible = false; if (sideMesh) sideMesh.visible = false;
    renderer.setRenderTarget(captureTarget); renderer.render(targetScene, camera); renderer.setRenderTarget(prevTarget);
    mesh.visible = true; if (sideMesh) sideMesh.visible = true;
    const u = material.uniforms;
    u.uSceneColorTex.value = captureTarget.texture; u.uSceneDepthTex.value = captureDepthTex;
    u.uHasSceneCapture.value = 1.0; u.uViewportSize.value.set(w, h); camera.updateMatrixWorld?.();
    if (u.uInvViewProj.value.multiplyMatrices && camera.matrixWorld && camera.projectionMatrixInverse) u.uInvViewProj.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
    if (u.uViewProj.value.multiplyMatrices && camera.projectionMatrix && camera.matrixWorldInverse) u.uViewProj.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    renderer.render(targetScene, camera);
    return true;
  }

  function setOpticalParams(p = {}) {
    if (p.windSpeed !== undefined) curWindSpeed = clampWaterWindSpeed(p.windSpeed, curWindSpeed);
    if (p.nearWaterColor !== undefined) curNearCol = parseWaterColorRgb3(p.nearWaterColor, curNearCol);
    if (p.farWaterColor !== undefined) curFarCol = parseWaterColorRgb3(p.farWaterColor, curFarCol);
    if (Number.isFinite(Number(p.fresnelColorPower))) curFresnelPow = Math.max(0.5, Math.min(12, Number(p.fresnelColorPower)));
    ctrl.setWaveParams(p);
    if (p.flowPreset !== undefined) setFlowMapPreset(p.flowPreset, { strength: p.flowStrength, speed: p.flowSpeed });
    else if (p.flowStrength !== undefined || p.flowSpeed !== undefined) {
      if (Number.isFinite(Number(p.flowStrength))) curFlowStrength = Math.max(0, Number(p.flowStrength));
      if (Number.isFinite(Number(p.flowSpeed))) curFlowSpeed = Math.max(0.01, Number(p.flowSpeed));
      if (material) material.uniforms.uFlowParams.value.set(curFlowStrength, curFlowSpeed, resolveWaterFlowWeight(curFlowPreset), 0.0);
      ctrl.setFlowPreset?.(curFlowPreset, { strength: curFlowStrength });
    }
    if (p.waveTilingOffset !== undefined || p.waveTilingAngle !== undefined) setWaveTilingOffset(p.waveTilingOffset || curTiling, p.waveTilingAngle);
    if (!material) return;
    const u = material.uniforms;
    applyFtWater2OpticalUniformPatch(u, p, { windSpeed: curWindSpeed, nearWaterColor: curNearCol, farWaterColor: curFarCol, fresnelColorPower: curFresnelPow });
    if (p.windSpeed !== undefined && ctrl.activeTrack === FT_WATER2_TRACKS.FFT_WEBGPU) {
      const mr = ctrl.getLiveFftBridgeBuffers().maxRange;
      u.uFftMaxRanges.value.set(mr[0], mr[1], mr[2]);
    }
  }

  return {
    controller: ctrl,
    get mesh() { return mesh; }, get material() { return material; },
    get sideMesh() { return sideMesh; }, get sideMaterial() { return sideMaterial; },
    get cutawayBox() { return { ...boxCfg }; }, get enabled() { return active; },
    setEnabled(flag) { if (disposed) return false; const next = Boolean(flag); if (next === active) return active; active = next; ctrl.setEnabled(active); if (active) allocateGpu(); else teardownGpu(); return active; },
    setPowerTextures, setCutawayBox, setFlowMapPreset, setFlowMapTexture, setWaveTilingOffset, setOpticalParams, update, renderWithRefraction,
    applyOriginShift: (dx, dy, dz) => ctrl.applyOriginShift(dx, dy, dz),
    getDiagnostics: () => ({
      mounterName: 'FtWater2ThreeMounter', enabled: active, drawCalls: active && mesh ? 1 : 0,
      sideVolumeEnabled: Boolean(active && (sideMesh || unifiedCubeGeometry)), sideVolumeDrawCalls: active && sideMesh ? 1 : 0,
      totalWaterDrawCalls: active && mesh ? (1 + (sideMesh ? 1 : 0)) : 0, unifiedCubeActive: Boolean(active && unifiedCubeGeometry),
      unifiedCubeStats, flowPreset: curFlowPreset, flowStrength: curFlowStrength, flowSpeed: curFlowSpeed, flowWeight: resolveWaterFlowWeight(curFlowPreset),
      windSpeed: curWindSpeed, nearWaterColor: [...curNearCol], farWaterColor: [...curFarCol], fresnelColorPower: curFresnelPow,
      waveTilingOffset: [...curTiling], waveTilingAngle: curTilingAngle,
      hasPowerTextures: Boolean(extPowerTex), hasBakedGpuTextures: Boolean(bakedDispTex && bakedNormTex),
      captureSize: [captureW, captureH], controller: ctrl.getDiagnostics(), disposed,
    }),
    dispose() { if (!disposed) { teardownGpu(); active = false; if (ownsController) ctrl.dispose(); if (ownsGraphics) gfx.dispose(); disposed = true; } },
  };
}
