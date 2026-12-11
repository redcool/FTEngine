// ProfilerContracts.js — L1 全引擎性能监控域 Stage R1 契约骨架（Stage R2 补全零 GC 采样器与 HUD）。
// 固化圆桌 M-20261211-001 强制要求的 window.__ftProfiler.getSnapshot() 6 组零 GC 标准契约。

export const PROFILER_SCHEMA_VERSION = 1;

export const PROFILER_SNAPSHOT_GROUPS = Object.freeze([
  'frame',
  'render',
  'memory',
  'physics',
  'aiAndWorld',
  'viewport',
]);

/**
 * 构建符合 6 组零 GC 契约的默认空快照结构（供 Stage R1 契约对齐与 Stage R2 原地覆写复用）。
 */
export function createEmptyProfilerSnapshot() {
  return {
    schemaVersion: PROFILER_SCHEMA_VERSION,
    frame: { fps: 0, frameMs: 0, p99Ms: 0, fixedSteps: 0 },
    render: { backend: 'webgl2', drawCalls: 0, triangles: 0, activeTextureUnits: 0, drsScale: 1.0, passes: 0 },
    memory: { geometries: 0, textures: 0, vramEstimateBytes: 0, jsHeapBytes: 0 },
    physics: { activeBodies: 0, sleepingBodies: 0, xpbdParticles: 0, stepMs: 0, springArmHits: 0 },
    aiAndWorld: { activeAgents: 0, flowFieldSectors: 0, streamingQueue: 0, mainThreadUploadMs: 0, activeVoices: 0, netRttMs: 0 },
    viewport: { windowWidth: 0, windowHeight: 0, canvasWidth: 0, canvasHeight: 0, canvasAreaRatio: 0 },
  };
}

/**
 * Stage R1 轻量零开销 Profiler 契约适配器（Stage R2 将提供完整环形缓冲与 AgentProfilerBridge）。
 */
export function createNoopProfiler() {
  const snapshot = createEmptyProfilerSnapshot();
  return {
    schemaVersion: PROFILER_SCHEMA_VERSION,
    record(group, patch) {
      if (group && patch && snapshot[group] && typeof snapshot[group] === 'object') {
        Object.assign(snapshot[group], patch);
      }
    },
    getSnapshot() {
      return snapshot;
    },
    reset() {
      const fresh = createEmptyProfilerSnapshot();
      for (let i = 0; i < PROFILER_SNAPSHOT_GROUPS.length; i += 1) {
        const key = PROFILER_SNAPSHOT_GROUPS[i];
        Object.assign(snapshot[key], fresh[key]);
      }
    },
  };
}
