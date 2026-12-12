// RenderStatsCollector.js — L1 性能监控域零 GC 渲染与画质状态采集器（FTEngine v0.1.1.0 Stage R2）。

function sanitizeNonNeg(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function createRenderStatsCollector() {
  const state = {
    backend: 'webgl2',
    qualityPreset: 'high',
    drsScale: 1.0,
    resolutionScale: 1.0,
    drawCalls: 0,
    triangles: 0,
    activeTextureUnits: 0,
    passTextureUnits: { forward: 0, water: 0, box: 0, post: 0 },
    normalMrtMode: 'full',
    aaMode: 'edge_luma',
    terrainTextureMode: 'splat4_orm',
  };

  function update(patch = null) {
    if (!patch || typeof patch !== 'object') return;
    if (patch.backend !== undefined) state.backend = String(patch.backend);
    if (patch.qualityPreset !== undefined) state.qualityPreset = String(patch.qualityPreset);
    if (patch.drsScale !== undefined) state.drsScale = Number(sanitizeNonNeg(patch.drsScale, 1.0).toFixed(4));
    if (patch.resolutionScale !== undefined) state.resolutionScale = Number(sanitizeNonNeg(patch.resolutionScale, 1.0).toFixed(4));
    if (patch.drawCalls !== undefined) state.drawCalls = Math.trunc(sanitizeNonNeg(patch.drawCalls, 0));
    if (patch.triangles !== undefined) state.triangles = Math.trunc(sanitizeNonNeg(patch.triangles, 0));
    if (patch.activeTextureUnits !== undefined) state.activeTextureUnits = Math.trunc(sanitizeNonNeg(patch.activeTextureUnits, 0));
    if (patch.passTextureUnits && typeof patch.passTextureUnits === 'object') {
      const ptu = patch.passTextureUnits;
      if (ptu.forward !== undefined) state.passTextureUnits.forward = Math.trunc(sanitizeNonNeg(ptu.forward, 0));
      if (ptu.water !== undefined) state.passTextureUnits.water = Math.trunc(sanitizeNonNeg(ptu.water, 0));
      if (ptu.box !== undefined) state.passTextureUnits.box = Math.trunc(sanitizeNonNeg(ptu.box, 0));
      if (ptu.post !== undefined) state.passTextureUnits.post = Math.trunc(sanitizeNonNeg(ptu.post, 0));
    }
    if (patch.normalMrtMode !== undefined) state.normalMrtMode = String(patch.normalMrtMode);
    if (patch.aaMode !== undefined) state.aaMode = String(patch.aaMode);
    if (patch.terrainTextureMode !== undefined) state.terrainTextureMode = String(patch.terrainTextureMode);
  }

  /**
   * 鸭子类型只读读取 Three.js WebGLRenderer.info.render（不导入 three，严格守 L1 边界）。
   */
  function readFromThreeRenderer(renderer) {
    const infoRender = renderer?.info?.render;
    if (!infoRender) return false;
    state.drawCalls = Math.trunc(sanitizeNonNeg(infoRender.calls, state.drawCalls));
    state.triangles = Math.trunc(sanitizeNonNeg(infoRender.triangles, state.triangles));
    return true;
  }

  function writeInto(targetSnapshot) {
    targetSnapshot.backend = state.backend;
    targetSnapshot.qualityPreset = state.qualityPreset;
    targetSnapshot.drsScale = state.drsScale;
    targetSnapshot.resolutionScale = state.resolutionScale;
    targetSnapshot.drawCalls = state.drawCalls;
    targetSnapshot.triangles = state.triangles;
    targetSnapshot.activeTextureUnits = state.activeTextureUnits;
    if (targetSnapshot.passTextureUnits) {
      targetSnapshot.passTextureUnits.forward = state.passTextureUnits.forward;
      targetSnapshot.passTextureUnits.water = state.passTextureUnits.water;
      targetSnapshot.passTextureUnits.box = state.passTextureUnits.box;
      targetSnapshot.passTextureUnits.post = state.passTextureUnits.post;
      const maxPass = Math.max(
        state.passTextureUnits.forward,
        state.passTextureUnits.water,
        state.passTextureUnits.box,
        state.passTextureUnits.post
      );
      targetSnapshot.maxPassTextureUnits = maxPass;
      targetSnapshot.passTextureUnitsWithinLimit = maxPass <= 16;
    }
    targetSnapshot.normalMrtMode = state.normalMrtMode;
    targetSnapshot.aaMode = state.aaMode;
    targetSnapshot.terrainTextureMode = state.terrainTextureMode;
  }

  function reset() {
    state.drawCalls = 0;
    state.triangles = 0;
    state.activeTextureUnits = 0;
    state.passTextureUnits.forward = 0;
    state.passTextureUnits.water = 0;
    state.passTextureUnits.box = 0;
    state.passTextureUnits.post = 0;
  }

  return {
    update,
    readFromThreeRenderer,
    writeInto,
    reset,
  };
}
