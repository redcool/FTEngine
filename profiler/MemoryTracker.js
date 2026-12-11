// MemoryTracker.js — L1 性能监控域显存稳态与 Soak 漂移零 GC 追踪器（FTEngine v0.1.1.0 Stage R2）。

function sanitizeInt(v, fallback = 0) {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function createMemoryTracker() {
  let geometries = 0;
  let textures = 0;
  let programs = 0;
  let textureSlotsUsed = 0;

  let baselineMarked = false;
  let baselineGeometries = 0;
  let baselineTextures = 0;

  function update({ geometries: g, textures: t, programs: p, textureSlotsUsed: slots } = {}) {
    if (g !== undefined) geometries = sanitizeInt(g, geometries);
    if (t !== undefined) textures = sanitizeInt(t, textures);
    if (p !== undefined) programs = sanitizeInt(p, programs);
    if (slots !== undefined) textureSlotsUsed = sanitizeInt(slots, textureSlotsUsed);
    if (!baselineMarked) {
      baselineGeometries = geometries;
      baselineTextures = textures;
      baselineMarked = true;
    }
  }

  /**
   * 鸭子类型只读读取 Three.js WebGLRenderer.info.memory & programs（零 three 依赖）。
   */
  function readFromThreeRenderer(renderer, activeSlots = undefined) {
    const mem = renderer?.info?.memory;
    if (!mem) return false;
    const progCount = Array.isArray(renderer?.info?.programs)
      ? renderer.info.programs.length
      : programs;
    update({
      geometries: mem.geometries,
      textures: mem.textures,
      programs: progCount,
      textureSlotsUsed: activeSlots !== undefined ? activeSlots : textureSlotsUsed,
    });
    return true;
  }

  function markSoakBaseline() {
    baselineGeometries = geometries;
    baselineTextures = textures;
    baselineMarked = true;
    return { baselineGeometries, baselineTextures };
  }

  function writeInto(targetSnapshot) {
    targetSnapshot.memory.geometries = geometries;
    targetSnapshot.memory.textures = textures;
    targetSnapshot.memory.programs = programs;
    targetSnapshot.memory.textureSlotsUsed = textureSlotsUsed;

    targetSnapshot.gpuMemory.geometries = geometries;
    targetSnapshot.gpuMemory.textures = textures;
    targetSnapshot.gpuMemory.programs = programs;

    targetSnapshot.soakDelta.geometriesDelta = geometries - baselineGeometries;
    targetSnapshot.soakDelta.texturesDelta = textures - baselineTextures;
  }

  function reset() {
    geometries = 0;
    textures = 0;
    programs = 0;
    textureSlotsUsed = 0;
    baselineMarked = false;
    baselineGeometries = 0;
    baselineTextures = 0;
  }

  return {
    update,
    readFromThreeRenderer,
    markSoakBaseline,
    writeInto,
    reset,
  };
}
