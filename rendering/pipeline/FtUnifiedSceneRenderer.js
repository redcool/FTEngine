// FtUnifiedSceneRenderer.js — FTEngine 全链路统一四轨场景渲染总接口（FTEngine v1.0.0 · <=315L）。
// 严格落实三层架构（L0 foundation/* 通用内核 → L3 FTEngine 统一四轨接口 → 游戏项目一键接入）：
//   Stage 1 (CPU 宏观粗剔除): @ft/common/spatial-index（StaticFlatBvh + 4m/16m/64m 3D 空间网格 + ZonePortalGraph）
//   Stage 2A (WebGPU 主力轨): @ft/common/gpu-hiz（Two-Phase 零闪帧保守 Hi-Z）+ @ft/common/virtual-mesh（HW/SW 混合 VisBuffer + 四轨单靶合流）
//   Stage 2B (WebGL2 保底轨): CPU 128×64 软光栅 Hi-Z + SceneRenderTrackDispatcher（VirtualMesh / FT-Instance / FT-StaticBatch / SingleObject 四轨）
//   辅助监控: 全局 X-Ray 透视 + 1 秒窗口真实累计 FPS 统计（4 轮创建/销毁严格 +0/+0）。

import {
  createUnifiedSceneSpatialIndex,
  extractFrustumPlanesFromMatrix,
  SPATIAL_ENTITY_CATEGORIES,
  SPATIAL_CULLER_TYPES,
  createSpatialCuller,
} from '@ft/common/spatial-index/index.js';
import { createWebGpuHiZPyramid } from '@ft/common/gpu-hiz/index.js';
import {
  createWebGpuVirtualMeshRenderer,
  buildVirtualMeshDagToFtvm,
  extractLodMeshFromFtvm,
  loadVirtualMeshSceneFromManifest,
} from '@ft/common/virtual-mesh/index.js';
import { createSoftwareOccluderRasterizer } from '../meshlet/SoftwareOccluderRasterizer.js';
import { createSceneXRayViewModeController } from '../common/SceneXRayViewModeController.js';
import { createOneSecondFpsMeter } from '../../profiler/OneSecondFpsMeter.js';
import {
  SCENE_RENDER_TRACKS,
  resolveAutoRenderTrack,
  createSceneRenderTrackDispatcher,
} from './SceneRenderTrackDispatcher.js';

export {
  SCENE_RENDER_TRACKS,
  SPATIAL_ENTITY_CATEGORIES,
  SPATIAL_CULLER_TYPES,
  buildVirtualMeshDagToFtvm,
  extractLodMeshFromFtvm,
  loadVirtualMeshSceneFromManifest,
};

/**
 * 创建 FTEngine 统一场景渲染器（一步打通 CPU FlatBVH/3D网格粗剔除 → WebGPU Two-Phase GPU Hi-Z VirtualMesh / WebGL2 FT-Instance）。
 */
export async function createFtUnifiedSceneRenderer({
  THREE = null,
  scene = null,
  webgpuCanvas = null,
  ftvmBuffers = [],
  geometries = [],
  materials = [],
  singleMaterial = null,
  instances = [],
  occluderBoxes = [],
  preferredTrack = 'auto',
  enableGpuHiZ = true,
  enableCpuHiZ = true,
  enableCsm = true,
  csmTimeSlicing = true,
  shadowFilterMode = 'power3',
  enableScreenSpaceShadow = true,
  ssShadowHalfRes = false,
  pcssSoftness = 1.0,
  vramPagePoolBytes = 64 * 1024 * 1024,
  streamingMode = 'auto',
  pbrMaterials = null,
  customPbrTextures = null,
  pbrTextureSize = 256,
  sunDirection = [0.58, 0.72, 0.38],
  fogDensity = 0.0022,
  impostorDist = 3000,
  targetSourceTris = 0,
  tsrMode = 'native',
  enableFrameGen = false,
  cullerType = null,
  cullerOptions = {},
  errorThresholdPx = 1.0,
  maxInstances = 100000,
  cullDistance = 420,
  chunkSize = 64,
  env = globalThis,
} = {}) {
  // 1. CPU 宏观空间索引（默认统一底盘；亦可通过 cullerType 一键切换 FlatBVH / Hash3DSpace / CullingGroup / 自定义插件！）
  const spatialIndex = createUnifiedSceneSpatialIndex();
  let spatialCuller = cullerType ? createSpatialCuller(cullerType, cullerOptions) : null;
  if (spatialCuller && instances.length > 0) spatialCuller.setItems(instances);
  const fpsMeter = createOneSecondFpsMeter({ windowMs: 1000 });

  // 2. WebGPU VirtualMesh 主力轨（零拷贝注入 @ft/common/gpu-hiz + Demand-Paged 流式页池 + Power 3-Tap 分帧 CSM + FT-TSR/FrameGen）
  let webgpuVm = null;
  const wantWebGpu = (preferredTrack === 'auto' || preferredTrack === SCENE_RENDER_TRACKS.VIRTUAL_MESH)
    && webgpuCanvas && ftvmBuffers.length > 0;
  if (wantWebGpu) {
    const res = await createWebGpuVirtualMeshRenderer({
      canvas: webgpuCanvas,
      ftvmBuffers,
      instances,
      materials: pbrMaterials,
      customPbrTextures,
      pbrTextureSize,
      errorThresholdPx,
      vramPagePoolBytes,
      streamingMode,
      createHiZPyramid: createWebGpuHiZPyramid,
      enableHiZ: enableGpuHiZ,
      enableCsm,
      csmTimeSlicing,
      shadowFilterMode,
      enableScreenSpaceShadow,
      ssShadowHalfRes,
      pcssSoftness,
      sunDirection,
      fogDensity,
      impostorDist,
      targetSourceTris,
      tsrMode,
      enableFrameGen,
      navigatorObj: env?.navigator,
    });
    if (res.supported) webgpuVm = res;
  }

  // WebGPU 启用时走 GPU Hi-Z，仅在 WebGL2 保底轨按需分配 CPU 128×64 软光栅遮挡器
  const cpuOccluder = (!webgpuVm && enableCpuHiZ) ? createSoftwareOccluderRasterizer({ width: 128, height: 64 }) : null;
  if (cpuOccluder && occluderBoxes.length > 0) cpuOccluder.registerOccluderBoxes(occluderBoxes);

  // 3. WebGL2 保底四轨（自动衔接 VirtualMesh WebGL2 / FT-Instance / FT-StaticBatch / SingleObject + 全局 X-Ray）
  let wglDispatcher = null;
  let xrayCtrl = null;
  if (THREE && scene && (geometries.length > 0 || ftvmBuffers.length > 0)) {
    const resolvedTrack = preferredTrack === 'auto'
      ? resolveAutoRenderTrack({
        env,
        preferredTrack: 'auto',
        hasVirtualMeshAsset: Boolean(ftvmBuffers[0]),
        instanceCount: instances.length,
      }).track
      : preferredTrack;
    wglDispatcher = createSceneRenderTrackDispatcher({
      THREE, scene, geometries, materials, singleMaterial,
      ftvmBuffer: ftvmBuffers[0] || null,
      maxInstances, cullDistance, chunkSize,
      virtualMeshErrorThresholdPx: errorThresholdPx,
      preferredTrack: resolvedTrack,
      env,
    });
    if (instances.length > 0) wglDispatcher.setInstances(instances);
    xrayCtrl = createSceneXRayViewModeController({ THREE, scene });
  }

  let activeBackend = webgpuVm ? 'webgpu_virtual_mesh' : (wglDispatcher ? `webgl2_${wglDispatcher.activeTrack}` : 'none');
  let curHiZEnabled = Boolean(enableGpuHiZ);
  let lastCpuCoarseStats = { staticVisible: 0, dynamicVisible: 0 };
  let lastFrameStats = null;
  let disposed = false;

  function registerStaticChunk(chunkKey, items, opts = {}) {
    if (disposed) return null;
    return spatialIndex.registerStaticChunk(chunkKey, items, opts);
  }

  function setOccluderBoxes(boxes = []) {
    if (!cpuOccluder || disposed) return;
    cpuOccluder.clearOccluders();
    if (boxes.length > 0) cpuOccluder.registerOccluderBoxes(boxes);
  }

  function setInstances(list = []) {
    if (disposed) return;
    if (spatialCuller) spatialCuller.setItems(list);
    if (wglDispatcher) wglDispatcher.setInstances(list);
  }

  /** 运行期热切换 CPU 宏观空间剔除策略（flat_bvh / hash_3d_space / culling_group / hybrid_scene / 自定义插件），喂入相同数据无缝切换！ */
  function switchCuller(type, opts = {}, items = null) {
    if (disposed) return null;
    spatialCuller?.dispose();
    spatialCuller = type ? createSpatialCuller(type, opts) : null;
    if (spatialCuller && Array.isArray(items)) spatialCuller.setItems(items);
    return spatialCuller;
  }

  const setHiZEnabled = (f) => { curHiZEnabled = Boolean(f); webgpuVm?.setHiZEnabled(curHiZEnabled); };
  const setCsmEnabled = (f) => webgpuVm?.setCsmEnabled(Boolean(f));
  const setCsmTimeSlicing = (f) => webgpuVm?.setCsmTimeSlicing(Boolean(f));
  const setShadowFilterMode = (m) => webgpuVm?.setShadowFilterMode(m);
  const setScreenSpaceShadowEnabled = (f) => webgpuVm?.setScreenSpaceShadowEnabled?.(Boolean(f));
  const setScreenSpaceShadowHalfRes = (f) => webgpuVm?.setScreenSpaceShadowHalfRes?.(Boolean(f));
  const setPcssSoftness = (v) => webgpuVm?.setPcssSoftness?.(v);
  const getSceneBuffers = () => webgpuVm?.getSceneBuffers?.() || null;
  const setSunDirection = (x, y, z) => webgpuVm?.setSunDirection(x, y, z);
  const setEnvironmentColors = (cfg) => webgpuVm?.setEnvironmentColors?.(cfg);
  const setItemVisible = (id, v) => wglDispatcher?.setItemVisible?.(id, v) ?? null;
  const setTsrMode = (m) => webgpuVm?.setTsrMode?.(m);
  const setFrameGenEnabled = (f) => webgpuVm?.setFrameGenEnabled?.(Boolean(f));
  const setGtaoEnabled = (f) => webgpuVm?.setGtaoEnabled?.(Boolean(f));
  const setDynamicLights = (l) => webgpuVm?.setDynamicLights?.(l) ?? 0;
  const setWaterConfig = (p) => webgpuVm?.setWaterConfig?.(p);
  const setWaterEnabled = (f) => webgpuVm?.setWaterEnabled?.(Boolean(f));
  const setAutoDrsEnabled = (f) => webgpuVm?.setAutoDrsEnabled?.(Boolean(f));
  const spawnInstance = (s) => webgpuVm?.spawnInstance?.(s) ?? -1;
  const despawnInstance = (s) => webgpuVm?.despawnInstance?.(s) ?? false;
  const updateInstanceTransform = (s, p) => webgpuVm?.updateInstanceTransform?.(s, p) ?? false;
  const pickAtPixel = (px, py) => webgpuVm?.pickAtPixel?.(px, py) ?? Promise.resolve({ hit: false });
  const pickAtNormalizedUv = (u, v) => webgpuVm?.pickAtNormalizedUv?.(u, v) ?? Promise.resolve({ hit: false });
  const setPassEnabled = (n, f) => webgpuVm?.setPassEnabled?.(n, Boolean(f)) ?? false;
  const getPassSummary = () => webgpuVm?.getPassSummary?.() || [];
  const getMaterialRegistry = () => webgpuVm?.getMaterialRegistry?.() || null;
  const getStreamingStats = () => webgpuVm?.getStreamingStats?.() || null;
  const setXRayMode = (m) => { webgpuVm?.setViewMode(m); xrayCtrl?.setMode(m); };
  const setErrorThresholdPx = (px) => { webgpuVm?.setErrorThresholdPx(px); wglDispatcher?.setErrorThresholdPx?.(px); };

  function applyOriginShift(dx, dy, dz) {
    if (disposed) return;
    spatialIndex.applyOriginShift(dx, dy, dz);
    spatialCuller?.applyOriginShift(dx, dy, dz);
    cpuOccluder?.applyOriginShift(dx, dy, dz);
    webgpuVm?.applyOriginShift(dx, dy, dz);
    wglDispatcher?.applyOriginShift(dx, dy, dz);
  }

  /** 执行完整单帧渲染调度：CPU 可插拔空间粗剔除 → WebGPU Two-Phase Hi-Z Indirect / WebGL2 保底轨。 */
  function update(camera, opts = {}) {
    if (disposed || !camera) return null;
    camera.updateMatrixWorld?.();

    const vp16 = opts.vp16 || null;
    // Stage 1: CPU 宏观空间视锥粗剔除（支持可插拔 ISpatialCuller 策略或默认 UnifiedSceneSpatialIndex）
    if (vp16) {
      const planes = extractFrustumPlanesFromMatrix(vp16);
      const camPos = camera.position || { x: 0, y: 0, z: 0 };
      if (spatialCuller) {
        const res = spatialCuller.queryFrustum(planes, camPos);
        lastCpuCoarseStats = { culler: spatialCuller.name, visibleCount: res.count, staticVisible: res.count, dynamicVisible: 0 };
      } else {
        const vis = spatialIndex.queryRenderVisible(planes, camPos);
        lastCpuCoarseStats = {
          culler: 'unified_spatial_index',
          staticVisible: vis.stats.totalStaticVisible,
          dynamicVisible: vis.stats.totalDynamicVisible,
        };
      }
      if (cpuOccluder && curHiZEnabled && !webgpuVm) {
        cpuOccluder.rasterizeToHiZ(vp16);
      }
    }

    // Stage 2: GPU / WebGL2 渲染
    if (webgpuVm && vp16) {
      const h = opts.height || webgpuCanvas?.height || 720;
      const w = opts.width || webgpuCanvas?.width || 1280;
      const projScale = h / (2 * Math.tan((((Number(camera.fov) || 54) * Math.PI) / 180) * 0.5));
      webgpuVm.renderFrame({
        vp16,
        camPos3: [camera.position?.x || 0, camera.position?.y || 0, camera.position?.z || 0],
        projScale,
        nearPlane: Number(camera.near) || 0.5,
        width: w,
        height: h,
      });
      lastFrameStats = { backend: 'webgpu_virtual_mesh', cpuCoarse: lastCpuCoarseStats, gpu: webgpuVm.getStats() };
    } else if (wglDispatcher) {
      const st = wglDispatcher.update(camera, {
        ...opts,
        hiZ: (cpuOccluder && curHiZEnabled) ? cpuOccluder : null,
      });
      lastFrameStats = { backend: `webgl2_${wglDispatcher.activeTrack}`, cpuCoarse: lastCpuCoarseStats, webgl2: st };
    }

    const nowMs = typeof opts.nowMs === 'number' ? opts.nowMs : performance.now();
    fpsMeter.tick(nowMs, Number(opts.gpuMs) || 0);
    return lastFrameStats;
  }

  function getStats() {
    return {
      activeBackend,
      hiZEnabled: curHiZEnabled,
      cpuCoarse: lastCpuCoarseStats,
      fpsReport: fpsMeter.lastReport,
      webgpu: webgpuVm ? webgpuVm.getStats() : null,
      webgl2Track: wglDispatcher ? wglDispatcher.activeTrack : null,
      lastFrame: lastFrameStats,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    spatialCuller?.dispose();
    webgpuVm?.dispose();
    wglDispatcher?.dispose();
    xrayCtrl?.dispose();
    cpuOccluder?.dispose();
  }

  return {
    spatialIndex, getCuller: () => spatialCuller, switchCuller, fpsMeter, webgpuVm, wglDispatcher, xrayCtrl, cpuOccluder,
    registerStaticChunk, setOccluderBoxes, setInstances, setHiZEnabled, setCsmEnabled, setCsmTimeSlicing, setShadowFilterMode,
    setScreenSpaceShadowEnabled, setScreenSpaceShadowHalfRes, setPcssSoftness, getSceneBuffers,
    setSunDirection, setEnvironmentColors, setItemVisible, setTsrMode, setFrameGenEnabled, setGtaoEnabled, setDynamicLights, setWaterConfig, setWaterEnabled, setAutoDrsEnabled,
    spawnInstance, despawnInstance, updateInstanceTransform, pickAtPixel, pickAtNormalizedUv, setPassEnabled, getPassSummary,
    getMaterialRegistry, getStreamingStats, setXRayMode, setErrorThresholdPx, applyOriginShift, update, getStats, dispose,
    get activeBackend() { return activeBackend; }, get isDisposed() { return disposed; },
  };
}
