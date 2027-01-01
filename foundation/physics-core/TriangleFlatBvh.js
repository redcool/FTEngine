// TriangleFlatBvh.js — 32B/节点 底层线性 SAH 三角形 BLAS Flat BVH 编排入口（L0 零 DOM/零框架/零跨模块 · <=120L）。
// 职责：封装运行期句柄生命周期、双精度 ±100m 原点漂移与零拷贝序列化往返；SAH 构建与遍历查询分别收口于 TriangleFlatBvhBuilder 与 TriangleFlatBvhQueries。

import {
  TRIANGLE_BVH_NODE_STRIDE_BYTES,
  TRIANGLE_BVH_NODE_STRIDE_FLOATS,
  buildTriangleFlatBvhBuffers,
  expandBoxesToTrianglePositions,
} from './TriangleFlatBvhBuilder.js';
import {
  TRIANGLE_BVH_MAX_STACK_DEPTH,
  closestPointTriangleFlatBvh,
  overlapSphereTriangleFlatBvh,
  raycastTriangleFlatBvh,
  sphereCastTriangleFlatBvh,
} from './TriangleFlatBvhQueries.js';

export { TRIANGLE_BVH_NODE_STRIDE_BYTES, TRIANGLE_BVH_NODE_STRIDE_FLOATS };

function createRuntimeFromBuffers({ meshId = 'blas_mesh', nodeBuffer, nodeCount, triangleBuffer, triangleCount }) {
  const runtimeState = {
    meshId,
    nodeF32: new Float32Array(nodeBuffer),
    nodeI32: new Int32Array(nodeBuffer),
    triF32: new Float32Array(triangleBuffer),
    nodeCount,
    triangleCount,
    // 双精度原点漂移偏置，避免 Float32 ULP 累积误差
    originOffsetX: 0,
    originOffsetY: 0,
    originOffsetZ: 0,
    stack: new Int32Array(TRIANGLE_BVH_MAX_STACK_DEPTH),
    tmpA: { x: 0, y: 0, z: 0 },
    tmpB: { x: 0, y: 0, z: 0 },
    tmpC: { x: 0, y: 0, z: 0 },
    tmpOrigin: { x: 0, y: 0, z: 0 },
    tmpDir: { x: 0, y: 0, z: 0 },
    tmpPoint: { x: 0, y: 0, z: 0 },
  };

  function getWorldBounds() {
    if (nodeCount === 0) return { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } };
    const f = runtimeState.nodeF32;
    return {
      min: { x: f[0] + runtimeState.originOffsetX, y: f[1] + runtimeState.originOffsetY, z: f[2] + runtimeState.originOffsetZ },
      max: { x: f[4] + runtimeState.originOffsetX, y: f[5] + runtimeState.originOffsetY, z: f[6] + runtimeState.originOffsetZ },
    };
  }

  function applyOriginShift(dx, dy, dz) {
    runtimeState.originOffsetX += Number(dx) || 0;
    runtimeState.originOffsetY += Number(dy) || 0;
    runtimeState.originOffsetZ += Number(dz) || 0;
  }

  function serialize() {
    return {
      meshId,
      nodeStrideBytes: TRIANGLE_BVH_NODE_STRIDE_BYTES,
      nodeCount,
      triangleCount,
      nodeBuffer,
      triangleBuffer,
    };
  }

  return {
    meshId,
    nodeCount,
    triangleCount,
    nodeStrideBytes: TRIANGLE_BVH_NODE_STRIDE_BYTES,
    byteLength: nodeBuffer.byteLength + triangleBuffer.byteLength,
    getWorldBounds,
    raycast: (origin, direction, maxDistance) => raycastTriangleFlatBvh(runtimeState, origin, direction, maxDistance),
    sphereCast: (origin, direction, radius, maxDistance) => sphereCastTriangleFlatBvh(runtimeState, origin, direction, radius, maxDistance),
    closestPoint: (point, maxRadius) => closestPointTriangleFlatBvh(runtimeState, point, maxRadius),
    overlapSphere: (center, radius) => overlapSphereTriangleFlatBvh(runtimeState, center, radius),
    applyOriginShift,
    serialize,
  };
}

/**
 * 构建 32B/节点 底层线性 SAH 三角形 BLAS Flat BVH。
 */
export function buildTriangleFlatBvh(positions, indices = null, options = {}) {
  const meshId = String(options.meshId || 'blas_mesh');
  const built = buildTriangleFlatBvhBuffers(positions, indices, options);
  return createRuntimeFromBuffers({ meshId, ...built });
}

/**
 * 零拷贝反序列化 32B BLAS TriangleFlatBvh。
 */
export function deserializeTriangleFlatBvh(payload) {
  if (!payload || !(payload.nodeBuffer instanceof ArrayBuffer) || !(payload.triangleBuffer instanceof ArrayBuffer)) {
    throw new Error('deserializeTriangleFlatBvh 需要包含有效 ArrayBuffer 的 nodeBuffer 与 triangleBuffer');
  }
  return createRuntimeFromBuffers({
    meshId: payload.meshId || 'blas_mesh',
    nodeBuffer: payload.nodeBuffer,
    nodeCount: Number(payload.nodeCount) || Math.floor(payload.nodeBuffer.byteLength / TRIANGLE_BVH_NODE_STRIDE_BYTES),
    triangleBuffer: payload.triangleBuffer,
    triangleCount: Number(payload.triangleCount) || Math.floor(payload.triangleBuffer.byteLength / 36),
  });
}

/**
 * 便捷工具：将一组世界 AABB 盒体展开为三角网格并构建 BLAS TriangleFlatBvh。
 */
export function buildTriangleFlatBvhFromBoxes(boxes, options = {}) {
  const positions = expandBoxesToTrianglePositions(boxes);
  return buildTriangleFlatBvh(positions, null, options);
}
