// FtUnifiedSceneRenderer.js — FTEngine 全链路统一场景渲染总接口（FTEngine v0.8.3.0 · <=240L）。
// 严格落实三层架构（FTCommonTools 通用组件 → FTEngine 统一渲染接口 → 游戏项目一键接入）：
//   Stage 1 (CPU 宏观粗剔除): @ft/common/spatial-index（StaticFlatBvh + 4m/16m/64m 3D 空间网格 + ZonePortalGraph）
//   Stage 2A (WebGPU 主力轨): @ft/common/gpu-hiz（Two-Phase 零闪帧保守 Hi-Z）+ @ft/common/virtual-mesh（2D Dispatch + drawIndirect VisBuffer）
//   Stage 2B (WebGL2 保底轨): CPU 128×64 软光栅 Hi-Z + SceneRenderTrackDispatcher（VirtualMesh WebGL2 / FT-Instance / SingleObject）
//   辅助监控: 全局 6 档 X-Ray 透视 + 1 秒窗口真实累计 FPS 统计（4 轮创建/销毁严格 +0/+0）。

import {
  createUnifiedSceneSpatialIndex,
  extractFrustumPlanesFromMatrix,
  SPATIAL_ENTITY_CATEGORIES,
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
  vramPagePoolBytes = 64 * 1024 * 1024,
  streamingMode = 'auto',
  pbrMaterials = null,
  sunDirection = [0.58, 0.72, 0.38],
  errorThresholdPx = 1.0,
  maxInstances = 100000,
  cullDistance = 420,
  env = globalThis,
} = {}) {
  // 1. CPU 宏观空间索引（StaticFlatBvh + 4m/16m/64m MultiScaleSpatialGrid + ZonePortalGraph）
  const spatialIndex = createUnifiedSceneSpatialIndex();
  const fpsMeter = createOneSecondFpsMeter({ windowMs: 1000 });

  // 2. WebGPU VirtualMesh 主力轨（零拷贝注入 @ft/common/gpu-hiz + Demand-Paged 流式页池 + Power 3-Tap 分帧 CSM）
  let webgpuVm = null;
  const wantWebGpu = (preferredTrack === 'auto' || preferredTrack === SCENE_RENDER_TRACKS.VIRTUAL_MESH)
    && webgpuCanvas && ftvmBuffers.length > 0;
  if (wantWebGpu) {
    const res = await createWebGpuVirtualMeshRenderer({
      canvas: webgpuCanvas,
      ftvmBuffers,
      instances,
      materials: pbrMaterials,
      errorThresholdPx,
      vramPagePoolBytes,
      streamingMode,
      createHiZPyramid: createWebGpuHiZPyramid,
      enableHiZ: enableGpuHiZ,
      enableCsm,
      csmTimeSlicing,
      shadowFilterMode,
      sunDirection,
      navigatorObj: env?.navigator,
    });
    if (res.supported) webgpuVm = res;
  }

  // WebGPU 启用时走 GPU Hi-Z，仅在 WebGL2 保底轨按需分配 CPU 128×64 软光栅遮挡器
  const cpuOccluder = (!webgpuVm && enableCpuHiZ) ? createSoftwareOccluderRasterizer({ width: 128, height: 64 }) : null;
  if (cpuOccluder && occluderBoxes.length > 0) cpuOccluder.registerOccluderBoxes(occluderBoxes);

  // 3. WebGL2 保底轨（自动衔接 VirtualMesh WebGL2 / FT-Instance / SingleObject + 全局 X-Ray）
  let wglDispatcher = null;
  let xrayCtrl = null;
  if (THREE && scene && (geometries.length > 0 || ftvmBuffers.length > 0)) {
    wglDispatcher = createSceneRenderTrackDispatcher({
      THREE, scene, geometries, materials, singleMaterial,
      ftvmBuffer: ftvmBuffers[0] || null,
      maxInstances, cullDistance,
      virtualMeshErrorThresholdPx: errorThresholdPx,
      preferredTrack: preferredTrack === 'auto'
        ? resolveAutoRenderTrack({ env, hasVirtualMeshAsset: Boolean(ftvmBuffers[0]) })
        : preferredTrack,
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
    if (wglDispatcher) wglDispatcher.setInstances(list);
  }

  function setHiZEnabled(flag) {
    curHiZEnabled = Boolean(flag);
    webgpuVm?.setHiZEnabled(curHiZEnabled);
  }
  function setCsmEnabled(flag) { webgpuVm?.setCsmEnabled(Boolean(flag)); }
  function setCsmTimeSlicing(flag) { webgpuVm?.setCsmTimeSlicing(Boolean(flag)); }
  function setShadowFilterMode(mode) { webgpuVm?.setShadowFilterMode(mode); }
  function setSunDirection(x, y, z) { webgpuVm?.setSunDirection(x, y, z); }
  function getStreamingStats() { return webgpuVm?.getStreamingStats?.() || null; }

  function setXRayMode(mode) {
    webgpuVm?.setViewMode(mode);
    xrayCtrl?.setMode(mode);
  }

  function setErrorThresholdPx(px) {
    webgpuVm?.setErrorThresholdPx(px);
    wglDispatcher?.setErrorThresholdPx?.(px);
  }

  function applyOriginShift(dx, dy, dz) {
    if (disposed) return;
    spatialIndex.applyOriginShift(dx, dy, dz);
    cpuOccluder?.applyOriginShift(dx, dy, dz);
    webgpuVm?.applyOriginShift(dx, dy, dz);
    wglDispatcher?.applyOriginShift(dx, dy, dz);
  }

  /** 执行完整单帧渲染调度：CPU FlatBVH+3D网格粗剔除 → WebGPU Two-Phase Hi-Z Indirect / WebGL2 保底轨。 */
  function update(camera, opts = {}) {
    if (disposed || !camera) return null;
    camera.updateMatrixWorld?.();

    const vp16 = opts.vp16 || null;
    // Stage 1: CPU FlatBVH + 3D 空间网格视锥粗剔除（宏观区块与动态体）
    if (vp16) {
      const planes = extractFrustumPlanesFromMatrix(vp16);
      const vis = spatialIndex.queryRenderVisible(planes, camera.position || { x: 0, y: 0, z: 0 });
      lastCpuCoarseStats = {
        staticVisible: vis.stats.totalStaticVisible,
        dynamicVisible: vis.stats.totalDynamicVisible,
      };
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
    webgpuVm?.dispose();
    wglDispatcher?.dispose();
    xrayCtrl?.dispose();
    cpuOccluder?.dispose();
  }

  return {
    spatialIndex,
    fpsMeter,
    webgpuVm,
    wglDispatcher,
    xrayCtrl,
    cpuOccluder,
    registerStaticChunk,
    setOccluderBoxes,
    setInstances,
    setHiZEnabled,
    setCsmEnabled,
    setCsmTimeSlicing,
    setShadowFilterMode,
    setSunDirection,
    getStreamingStats,
    setXRayMode,
    setErrorThresholdPx,
    applyOriginShift,
    update,
    getStats,
    dispose,
    get activeBackend() { return activeBackend; },
    get isDisposed() { return disposed; },
  };
}
