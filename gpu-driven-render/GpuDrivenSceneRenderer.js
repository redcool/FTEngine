// GpuDrivenSceneRenderer.js — WebGPU GPU-Driven（Compute + Indirect）与 WebGL2 自动降级统一宽基门面。
// 职责：
//   1. 对外暴露 1 套完全统一 API：registerAsset / addInstance / setActiveCells / applyOriginShift / cullAndPrepareFrame / dispose。
//   2. 自动探测后端：WebGPU 走 Compute Shader + Indirect Draw 零 CPU 回读路径；WebGL2 自动无缝降级至同源 CPU 剔除 + 常规/实例化渲染。
//   3. 默认透明模式采用 WBOIT（零排序直连 BoxPostEffects），同时完整预留 STANDARD_SORTED_ALPHA_BLEND 切换开关与材质分桶。
//   4. 零 DOM / WebGL 硬依赖，支持 Node 毫秒级全量确定性单测与浏览器原生 WebGPU / WebGL2 双轨运行。

import {
  GPU_LAYOUT_STRIDES,
  MATERIAL_BUCKETS,
  MESHLET_FIXED_INDEX_COUNT,
  TRANSPARENCY_MODES,
  resolveMaterialBucket,
} from './GpuDrivenContracts.js';
import { createGpuDrivenSceneBufferPool } from './GpuDrivenSceneBufferPool.js';
import {
  createThreeWebGpuMeshletBinding,
  detectGpuDrivenBackendCapabilities,
} from './GpuDrivenShadersAndTSL.js';
import {
  cullMeshletWorkListCpuReference,
  extractFrustumPlanesFromMatrix,
} from './MeshletCullingReference.js';

/**
 * 创建统一 GPU-Driven 场景渲染编排器（支持 WebGPU 满血与 WebGL2 无缝降级）。
 * @param {object} [options] - { preferredBackend, transparencyMode, enableFrustumCulling, enableBackfaceConeCulling }。
 */
export function createGpuDrivenSceneRenderer(options = {}) {
  const capabilities = detectGpuDrivenBackendCapabilities(options.env || globalThis);
  const preferredBackend = options.preferredBackend || 'auto';
  const activeBackend =
    preferredBackend === 'webgpu' || preferredBackend === 'webgl2'
      ? preferredBackend
      : capabilities.recommendedBackend;

  const transparencyMode =
    options.transparencyMode === TRANSPARENCY_MODES.SORTED_ALPHA_BLEND
      ? TRANSPARENCY_MODES.SORTED_ALPHA_BLEND
      : TRANSPARENCY_MODES.WBOIT;

  const config = Object.freeze({
    activeBackend,
    transparencyMode,
    enableFrustumCulling: options.enableFrustumCulling !== false,
    enableBackfaceConeCulling: options.enableBackfaceConeCulling !== false,
  });

  const bufferPool = createGpuDrivenSceneBufferPool();
  let threeWebGpuBinding = null;
  let lastFrameResult = null;
  let disposed = false;

  function ensureNotDisposed() {
    if (disposed) {
      throw new Error('GpuDrivenSceneRenderer 已销毁，不可继续调用');
    }
  }

  /**
   * 注册资产级 Meshlet（支持 .mlet.bin 二进制、已切分对象或原始几何体即时切片）。
   */
  function registerAsset(assetId, assetOrGeometryOrBinary, buildOptions = {}) {
    ensureNotDisposed();
    return bufferPool.registerAsset(assetId, assetOrGeometryOrBinary, buildOptions);
  }

  /**
   * 登记场景物体或群怪实例（透明物体若仅传 'transparent' 会按当前 transparencyMode 自动路由至 WBOIT 或 SortedAlpha）。
   */
  function addInstance(spec) {
    ensureNotDisposed();
    const resolvedSpec = { ...spec };
    if (spec.materialBucket === 'transparent') {
      resolvedSpec.materialBucket =
        transparencyMode === TRANSPARENCY_MODES.SORTED_ALPHA_BLEND
          ? MATERIAL_BUCKETS.TRANSPARENT_ALPHA_SORTED
          : MATERIAL_BUCKETS.TRANSPARENT_WBOIT;
    } else if (spec.materialBucket !== undefined) {
      resolvedSpec.materialBucket = resolveMaterialBucket(spec.materialBucket);
    }
    return bufferPool.addInstance(resolvedSpec);
  }

  function updateInstanceTransform(instanceId, matrixOrTrs) {
    ensureNotDisposed();
    return bufferPool.updateInstanceTransform(instanceId, matrixOrTrs);
  }

  function removeInstance(instanceId) {
    ensureNotDisposed();
    return bufferPool.removeInstance(instanceId);
  }

  /**
   * 对接 world-streaming 田字 2x2 区块：CPU Tier 0 粗剔除。
   */
  function setActiveCells(cellKeysIterable) {
    ensureNotDisposed();
    bufferPool.setActiveCells(cellKeysIterable);
  }

  /**
   * 对接 world-streaming 100m 整格原点漂移。
   */
  function applyOriginShift(deltaX, deltaZ) {
    ensureNotDisposed();
    bufferPool.applyOriginShift(deltaX, deltaZ);
  }

  /**
   * 绑定 Three.js WebGPURenderer + TSL 间接绘制对象（仅 WebGPU 轨道需要；WebGL2 下安全跳过）。
   */
  function attachThreeWebGpu(threeWebGpuNs, tslNs, bindOptions = {}) {
    ensureNotDisposed();
    if (threeWebGpuBinding) {
      threeWebGpuBinding.dispose();
    }
    const packed = bufferPool.packGpuBuffers();
    threeWebGpuBinding = createThreeWebGpuMeshletBinding(threeWebGpuNs, tslNs, packed, bindOptions);
    return threeWebGpuBinding;
  }

  function evaluateWorldSphereForWorkItem(packed, instanceIdx, meshletIdx) {
    const instF = packed.instanceDescriptorFloats;
    const mletF = packed.meshletDescriptorFloats;
    const iBase = instanceIdx * GPU_LAYOUT_STRIDES.INSTANCE_DESCRIPTOR_WORDS;
    const mBase = meshletIdx * GPU_LAYOUT_STRIDES.MESHLET_DESCRIPTOR_WORDS;
    const lx = mletF[mBase + 0];
    const ly = mletF[mBase + 1];
    const lz = mletF[mBase + 2];
    const wx = instF[iBase + 0] * lx + instF[iBase + 4] * ly + instF[iBase + 8] * lz + instF[iBase + 12];
    const wy = instF[iBase + 1] * lx + instF[iBase + 5] * ly + instF[iBase + 9] * lz + instF[iBase + 13];
    const wz = instF[iBase + 2] * lx + instF[iBase + 6] * ly + instF[iBase + 10] * lz + instF[iBase + 14];
    const worldRadius = mletF[mBase + 3] * instF[iBase + 20] + instF[iBase + 21];
    return { center: { x: wx, y: wy, z: wz }, radius: worldRadius };
  }

  /**
   * 执行单帧剔除与绘制指令准备（支持 Phase 1 视锥/背面锥 + Phase 2 Hi-Z 两阶段防闪帧 + Phase 3 太阳光阴影 Pass 复用）。
   */
  function cullAndPrepareFrame(cameraState, frameOptions = {}) {
    ensureNotDisposed();
    const packed = bufferPool.packGpuBuffers();
    const enableFrustum =
      frameOptions.enableFrustumCulling !== undefined
        ? Boolean(frameOptions.enableFrustumCulling)
        : config.enableFrustumCulling;
    const enableCone =
      frameOptions.enableBackfaceConeCulling !== undefined
        ? Boolean(frameOptions.enableBackfaceConeCulling)
        : config.enableBackfaceConeCulling;
    const hiZPyramid = frameOptions.hiZPyramid || null;
    const twoPhaseTracker = frameOptions.twoPhaseTracker || null;

    const frustumPlanes =
      cameraState.frustumPlanes ||
      extractFrustumPlanesFromMatrix(
        cameraState.viewProjectionMatrix,
        Boolean(cameraState.isZeroToOneDepth)
      );

    const cullResult = cullMeshletWorkListCpuReference(
      packed,
      {
        position: cameraState.position,
        frustumPlanes,
      },
      {
        enableFrustumCulling: enableFrustum,
        enableBackfaceConeCulling: enableCone,
      }
    );

    // Phase 2: 若传入已构建深度的 Hi-Z 深度金字塔，执行墙后保守遮挡剔除（可选记录两阶段候选杜绝闪帧）
    let hiZOccludedCount = 0;
    let totalVisibleAfterHiZ = 0;
    let totalVisibleTrianglesAfterHiZ = 0;
    let activeDrawCalls = 0;
    const finalVisibleByBucket = {};
    const finalIndirectArgsByBucket = {};

    if (twoPhaseTracker) {
      twoPhaseTracker.beginPhase1();
    }

    const useHiZ = Boolean(hiZPyramid && hiZPyramid.getHasValidDepth() && cameraState.viewProjectionMatrix);
    const mletW = packed.meshletDescriptorWords;

    for (const bucketId of Object.values(MATERIAL_BUCKETS)) {
      const vis = cullResult.visibleByBucket[bucketId];
      if (!vis || vis.visibleCount === 0) {
        finalVisibleByBucket[bucketId] = vis || { visibleCount: 0, data: new Uint32Array(0) };
        finalIndirectArgsByBucket[bucketId] = new Uint32Array([MESHLET_FIXED_INDEX_COUNT, 0, 0, 0]);
        continue;
      }

      if (!useHiZ) {
        finalVisibleByBucket[bucketId] = vis;
        finalIndirectArgsByBucket[bucketId] = cullResult.indirectArgsByBucket[bucketId];
        totalVisibleAfterHiZ += vis.visibleCount;
        activeDrawCalls += 1;
        continue;
      }

      const surviving = [];
      for (let i = 0; i < vis.visibleCount; i += 1) {
        const instIdx = vis.data[i * 2];
        const mletIdx = vis.data[i * 2 + 1];
        const sphere = evaluateWorldSphereForWorkItem(packed, instIdx, mletIdx);
        const occ = hiZPyramid.testSphereOccluded(
          sphere.center,
          sphere.radius,
          cameraState.viewProjectionMatrix,
          Boolean(cameraState.isZeroToOneDepth)
        );
        if (occ.occluded) {
          hiZOccludedCount += 1;
          if (twoPhaseTracker) {
            twoPhaseTracker.recordPhase1Occluded(bucketId, instIdx, mletIdx);
          }
        } else {
          surviving.push(instIdx, mletIdx);
          totalVisibleTrianglesAfterHiZ += mletW[mletIdx * GPU_LAYOUT_STRIDES.MESHLET_DESCRIPTOR_WORDS + 10];
        }
      }

      const visibleCount = surviving.length / 2;
      totalVisibleAfterHiZ += visibleCount;
      if (visibleCount > 0) activeDrawCalls += 1;
      finalVisibleByBucket[bucketId] = {
        visibleCount,
        data: new Uint32Array(surviving),
      };
      finalIndirectArgsByBucket[bucketId] = new Uint32Array([
        MESHLET_FIXED_INDEX_COUNT,
        visibleCount,
        0,
        0,
      ]);
    }

    if (!useHiZ) {
      totalVisibleTrianglesAfterHiZ = cullResult.stats.totalVisibleTriangles;
    }

    const activeBuckets = [];
    for (const bucketId of Object.values(MATERIAL_BUCKETS)) {
      const vis = finalVisibleByBucket[bucketId];
      if (vis && vis.visibleCount > 0) {
        activeBuckets.push({
          bucketId,
          visibleMeshletCount: vis.visibleCount,
          indirectArgs: finalIndirectArgsByBucket[bucketId],
        });
      }
    }

    // Phase 3: 可选太阳光正交阴影 Pass 复用同一套缓冲与视锥剔除（1~2 drawIndirect 生成全场景实时阴影）
    let shadowPass = null;
    if (frameOptions.sunShadowCameraState) {
      const shadowFrustum =
        frameOptions.sunShadowCameraState.frustumPlanes ||
        extractFrustumPlanesFromMatrix(
          frameOptions.sunShadowCameraState.viewProjectionMatrix,
          Boolean(frameOptions.sunShadowCameraState.isZeroToOneDepth)
        );
      const shadowCull = cullMeshletWorkListCpuReference(
        packed,
        {
          position: frameOptions.sunShadowCameraState.position || { x: 0, y: 120, z: 0 },
          frustumPlanes: shadowFrustum,
        },
        {
          enableFrustumCulling: true,
          enableBackfaceConeCulling: false,
        }
      );
      shadowPass = {
        visibleByBucket: shadowCull.visibleByBucket,
        indirectArgsByBucket: shadowCull.indirectArgsByBucket,
        stats: shadowCull.stats,
      };
    }

    const totalRegistered = packed.totalRegisteredWorkItems || 0;
    const totalCulled =
      (packed.cellCulledWorkItems || 0) +
      cullResult.stats.frustumCulledCount +
      cullResult.stats.backfaceConeCulledCount +
      hiZOccludedCount;

    lastFrameResult = {
      backend: activeBackend,
      transparencyMode,
      packVersion: packed.version,
      packedPool: packed,
      frustumPlanes,
      visibleByBucket: finalVisibleByBucket,
      indirectArgsByBucket: finalIndirectArgsByBucket,
      activeBuckets,
      shadowPass,
      stats: {
        ...cullResult.stats,
        hiZOccludedCount,
        totalVisibleMeshlets: totalVisibleAfterHiZ,
        totalVisibleTriangles: totalVisibleTrianglesAfterHiZ,
        indirectDrawCalls: activeDrawCalls,
        cullRatio: totalRegistered > 0 ? Number((totalCulled / totalRegistered).toFixed(4)) : 0,
        activeCullRatio:
          cullResult.stats.totalActiveWorkItems > 0
            ? Number(
                (
                  (cullResult.stats.totalActiveWorkItems - totalVisibleAfterHiZ) /
                  cullResult.stats.totalActiveWorkItems
                ).toFixed(4)
              )
            : 0,
        legacyInstanceDrawCalls: packed.activeInstanceCount,
        drawCallReductionRatio:
          packed.activeInstanceCount > 0
            ? Number((1 - activeDrawCalls / packed.activeInstanceCount).toFixed(4))
            : 0,
      },
    };

    return lastFrameResult;
  }

  /**
   * Phase 2 两阶段防闪帧补画（Two-Phase Recovery）：
   * 主渲染刷新本帧 Hi-Z 后调用，仅对 Phase 1 被上帧 Hi-Z 剔除的候选列表重测，捞回新露出 Meshlet 实现 0 闪帧！
   */
  function runTwoPhaseOcclusionRecovery(cameraState, updatedHiZPyramid, twoPhaseTracker) {
    ensureNotDisposed();
    if (!updatedHiZPyramid || !twoPhaseTracker) {
      return { recoveredByBucket: {}, totalRecoveredMeshlets: 0 };
    }
    const packed = bufferPool.packGpuBuffers();
    const candidatesByBucket = twoPhaseTracker.getPhase1Candidates();
    const recoveredByBucket = {};
    let totalRecovered = 0;

    for (const [bucketKey, pairs] of Object.entries(candidatesByBucket)) {
      const recoveredPairs = [];
      for (let i = 0; i + 1 < pairs.length; i += 2) {
        const instIdx = pairs[i];
        const mletIdx = pairs[i + 1];
        const sphere = evaluateWorldSphereForWorkItem(packed, instIdx, mletIdx);
        const occ = updatedHiZPyramid.testSphereOccluded(
          sphere.center,
          sphere.radius,
          cameraState.viewProjectionMatrix,
          Boolean(cameraState.isZeroToOneDepth)
        );
        if (!occ.occluded) {
          recoveredPairs.push(instIdx, mletIdx);
        }
      }
      const recoveredCount = recoveredPairs.length / 2;
      totalRecovered += recoveredCount;
      recoveredByBucket[bucketKey] = {
        visibleCount: recoveredCount,
        data: new Uint32Array(recoveredPairs),
        indirectArgs: new Uint32Array([MESHLET_FIXED_INDEX_COUNT, recoveredCount, 0, 0]),
      };
    }

    twoPhaseTracker.recordPhase2Recovered(totalRecovered);
    return {
      recoveredByBucket,
      totalRecoveredMeshlets: totalRecovered,
      twoPhaseStats: twoPhaseTracker.getStats(),
    };
  }

  function getSnapshot() {
    return {
      backend: activeBackend,
      capabilities,
      transparencyMode,
      disposed,
      poolStats: disposed ? null : bufferPool.getStats(),
      lastFrameStats: lastFrameResult ? { ...lastFrameResult.stats } : null,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (threeWebGpuBinding) {
      threeWebGpuBinding.dispose();
      threeWebGpuBinding = null;
    }
    bufferPool.clear();
    lastFrameResult = null;
  }

  return {
    config,
    capabilities,
    bufferPool,
    registerAsset,
    addInstance,
    updateInstanceTransform,
    removeInstance,
    setActiveCells,
    applyOriginShift,
    attachThreeWebGpu,
    cullAndPrepareFrame,
    runTwoPhaseOcclusionRecovery,
    getSnapshot,
    dispose,
  };
}
