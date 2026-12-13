// TerrainWaterSplatConfig.js — L2 地形与水体纯无耦合配置与 4-Splat 语义/多角色涉水子单元（FTEngine v0.3.2.0 · R1-DEF-07）。
// 严守 SPEC-ENG-KISS-001：100% 零 DOM、零 Three.js 硬依赖、零反向导入父模块。

// 对齐 SharedAssets/textures-ktx2/terrain/wasteland_steelbone 4-Splat 通道语义（R路 / G沙砾 / B草 / A焦岩）
export const SHARED_ASSETS_SPLAT_PALETTE_RGB = Object.freeze([
  Object.freeze([0.46, 0.42, 0.36]), // R: 焦油/砂石道路 (road)
  Object.freeze([0.50, 0.44, 0.34]), // G: 荒野沙砾 (gravel)
  Object.freeze([0.38, 0.44, 0.29]), // B: 废土枯草 (grass)
  Object.freeze([0.27, 0.26, 0.25]), // A: 干裂焦岩 (charred_rock)
]);

export const SPLAT_CHANNEL_SEMANTICS = Object.freeze({
  R: 'road',
  G: 'gravel',
  B: 'grass',
  A: 'charred_rock',
});

export function normalizeWorldOrigin(rawOrigin) {
  if (Array.isArray(rawOrigin)) {
    return [Number(rawOrigin[0]) || 0, Number(rawOrigin[1]) || 0, Number(rawOrigin[2]) || 0];
  }
  if (rawOrigin && typeof rawOrigin === 'object') {
    return [Number(rawOrigin.x) || 0, Number(rawOrigin.y) || 0, Number(rawOrigin.z) || 0];
  }
  return [0, 0, 0];
}

export function resolveColorTuple(raw, fallback) {
  if (Array.isArray(raw) && raw.length >= 3) {
    return [Number(raw[0]) || 0, Number(raw[1]) || 0, Number(raw[2]) || 0];
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const n = Math.trunc(raw) & 0xffffff;
    return [((n >> 16) & 0xff) / 255, ((n >> 8) & 0xff) / 255, (n & 0xff) / 255];
  }
  return fallback;
}

/**
 * 解析可定制水体平面尺寸、朝向与色板配置（支持 bounds / orientation / colors 覆写）。
 */
export function resolveWaterPlaneConfig(waterOptions = {}, resolvedWorldSize = 128, worldOrigin = [0, 0, 0]) {
  const bounds = waterOptions.bounds || {};
  const colors = waterOptions.colors || {};
  const width = Math.max(2, Number(bounds.width ?? waterOptions.width) || resolvedWorldSize * 0.35);
  const depth = Math.max(2, Number(bounds.depth ?? bounds.length ?? waterOptions.depth) || resolvedWorldSize);
  const centerX = (Number(bounds.centerX ?? bounds.x) || 0) + worldOrigin[0];
  const centerZ = (Number(bounds.centerZ ?? bounds.z) || 0) + worldOrigin[2];
  const rawWaterY = bounds.y ?? waterOptions.waterLevelMeters;
  const waterY = (rawWaterY !== undefined && rawWaterY !== null && Number.isFinite(Number(rawWaterY)) ? Number(rawWaterY) : -0.15) + worldOrigin[1];
  const rotationY = Number(waterOptions.orientation?.rotationY ?? waterOptions.rotationY) || 0;

  return {
    width,
    depth,
    centerX,
    centerZ,
    waterY,
    rotationY,
    shallowColor: resolveColorTuple(colors.shallow ?? waterOptions.shallowColor, [0.14, 0.36, 0.42]),
    deepColor: resolveColorTuple(colors.deep ?? waterOptions.deepColor, [0.05, 0.14, 0.22]),
    skyReflectColor: resolveColorTuple(colors.skyReflect ?? waterOptions.skyReflectColor, [0.58, 0.72, 0.84]),
    opacity: Math.max(0.1, Math.min(1.0, Number(colors.opacity ?? waterOptions.opacity ?? 0.88) || 0.88)),
  };
}

/**
 * 批量注入多角色涉水波纹（兼容单 playerPosition 与多角色 wadingActors[]，稳态零额外数组分配）。
 */
export function injectWadingActorsRipples(
  interactiveField,
  { wadingActors = null, playerPosition = [0, 0, 0], playerSpeedMetersPerSec = 0, isWading = false } = {}
) {
  if (!interactiveField || typeof interactiveField.injectImpulse !== 'function') return 0;
  let injected = 0;

  if (Array.isArray(wadingActors) && wadingActors.length > 0) {
    for (let i = 0; i < wadingActors.length; i += 1) {
      const a = wadingActors[i];
      if (!a || a.isWading === false) continue;
      const wx = Number(a.worldX ?? a.x ?? a.position?.[0] ?? a.position?.x) || 0;
      const wz = Number(a.worldZ ?? a.z ?? a.position?.[2] ?? a.position?.z) || 0;
      const spd = Math.max(0, Number(a.speedMetersPerSec ?? a.speed) || 0);
      const rad = Math.max(0.25, Number(a.radiusMeters ?? a.radius) || 0.9);
      interactiveField.injectImpulse({
        worldX: wx,
        worldZ: wz,
        radiusMeters: rad,
        strength: Math.min(1.0, 0.35 + spd * 0.12),
      });
      injected += 1;
    }
    return injected;
  }

  if (isWading) {
    const px = Number(playerPosition?.[0] ?? playerPosition?.x) || 0;
    const pz = Number(playerPosition?.[2] ?? playerPosition?.z) || 0;
    interactiveField.injectImpulse({
      worldX: px,
      worldZ: pz,
      radiusMeters: 0.9,
      strength: Math.min(1.0, 0.35 + (Number(playerSpeedMetersPerSec) || 0) * 0.12),
    });
    injected += 1;
  }
  return injected;
}
