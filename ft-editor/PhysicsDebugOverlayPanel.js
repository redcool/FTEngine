// PhysicsDebugOverlayPanel.js — FTEditor 开发期物理调试线框面板状态管理（Phase H3 · v0.0.1.31）。
// 置于 ft-editor/ 内，正式打包随 ft-editor/ 严格 0 KB 剥离；内部消费独立运行期 physics/PhysicsDebugDrawer.js。

import { createPhysicsDebugDrawer, PHYSICS_DEBUG_LAYER_COLORS } from '../physics/PhysicsDebugDrawer.js';

export const DEFAULT_PHYSICS_DEBUG_TOGGLES = Object.freeze({
  enabled: true,
  staticColliders: true,
  dynamicBodies: true,
  triggers: true,
  forceFields: true,
  ragdolls: true,
  joints: true,
  springArms: true,
});

/**
 * 创建 FTEditor 物理调试线框状态控制器（零 DOM 强耦合，支持无头与浏览器双模式）。
 */
export function createPhysicsDebugOverlayState({
  maxSegments = 4096,
  initialToggles = {},
} = {}) {
  const drawer = createPhysicsDebugDrawer({ maxSegments });
  const toggles = { ...DEFAULT_PHYSICS_DEBUG_TOGGLES, ...initialToggles };
  let lastSnapshot = {
    enabled: toggles.enabled,
    segmentCount: 0,
    vertexCount: 0,
    categoryCounts: {},
    memoryBytes: drawer.getMemoryBytes(),
  };

  function setToggles(patch = {}) {
    if (typeof patch === 'boolean') {
      toggles.enabled = patch;
    } else if (patch && typeof patch === 'object') {
      for (const k of Object.keys(DEFAULT_PHYSICS_DEBUG_TOGGLES)) {
        if (patch[k] !== undefined) toggles[k] = Boolean(patch[k]);
      }
    }
    return { ...toggles };
  }

  function update(sources = {}) {
    if (!toggles.enabled) {
      drawer.clear();
      lastSnapshot = {
        enabled: false,
        segmentCount: 0,
        vertexCount: 0,
        categoryCounts: {},
        memoryBytes: drawer.getMemoryBytes(),
      };
      return lastSnapshot;
    }
    const res = drawer.collect({ ...sources, toggles });
    lastSnapshot = {
      enabled: true,
      segmentCount: res.segmentCount,
      vertexCount: res.vertexCount,
      positionsSubarray: res.positionsSubarray,
      colorsSubarray: res.colorsSubarray,
      categoryCounts: res.categoryCounts,
      memoryBytes: drawer.getMemoryBytes(),
    };
    return lastSnapshot;
  }

  function getStats() {
    return {
      toggles: { ...toggles },
      layerColors: PHYSICS_DEBUG_LAYER_COLORS,
      ...drawer.getDiagnostics(),
      enabled: toggles.enabled,
    };
  }

  return {
    drawer,
    setToggles,
    update,
    getStats,
    getSnapshot() {
      return lastSnapshot;
    },
  };
}
