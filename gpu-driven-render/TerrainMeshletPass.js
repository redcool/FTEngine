// TerrainMeshletPass.js — 将 CDLOD Terrain Meshlet 统一接入 gpu-driven-render 双轨提交通道（WebGPU 1 drawIndexedIndirect / WebGL2 1 drawElementsInstanced）。

export {
  TERRAIN_MESHLET_DESC_BYTES,
  TERRAIN_MESHLET_DESC_WORDS,
  createTerrainUnitPatchTemplate,
  WGSL_TERRAIN_MESHLET_CULL_COMPUTE,
  GLSL300_TERRAIN_MESHLET_VERT,
  createTerrainMeshletSystem,
} from '../terrain-system/TerrainMeshletBuilder.js';

/**
 * 创建面向 gpu-driven-render 管线的地形通道适配器（封装 WebGPU Indirect / WebGL2 Instanced 双轨提交摘要与诊断探针）。
 */
export function createGpuDrivenTerrainMeshletPass(terrainMeshletSystem, options = {}) {
  const preferWebGpu = Boolean(options.preferWebGpu);
  let lastSubmission = {
    backend: preferWebGpu ? 'webgpu_drawIndexedIndirect' : 'webgl2_drawElementsInstanced',
    drawCalls: 0,
    visibleMeshlets: 0,
    totalTriangles: 0,
  };

  function executePass(cameraState, cullOptions = {}) {
    const res = terrainMeshletSystem.cullAndBuildMeshlets(cameraState, cullOptions);
    lastSubmission = {
      backend: preferWebGpu ? 'webgpu_drawIndexedIndirect' : 'webgl2_drawElementsInstanced',
      drawCalls: res.terrainDrawCalls,
      visibleMeshlets: res.visibleMeshletCount,
      totalTriangles: res.visibleMeshletCount * terrainMeshletSystem.template.triangleCount,
      indirectArgs: res.drawIndexedIndirectArgs,
      descriptorF32: res.descriptorF32,
    };
    return lastSubmission;
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    terrainMeshletSystem.applyOriginShift(dx, dy, dz);
  }

  function getDiagnostics(materialProfile = null) {
    return {
      ...terrainMeshletSystem.getDiagnostics(materialProfile),
      submissionBackend: lastSubmission.backend,
      submittedTriangles: lastSubmission.totalTriangles,
    };
  }

  function dispose() {
    terrainMeshletSystem.dispose();
  }

  return {
    executePass,
    applyOriginShift,
    getDiagnostics,
    dispose,
  };
}
