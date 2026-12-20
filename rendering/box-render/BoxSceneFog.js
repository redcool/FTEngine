// BoxSceneFog.js — 3D 可劈开交互浓雾盒与零改码 3D 战场迷雾（WarFog）运行期调度器（SPEC-ENG-KISS-001 <=440L）。
// 架构拆解（v0.7.0.0）：
//   - 常量契约、无缝 128×128 / 64×64 蓝噪生成器与双轨 GLSL/WGSL 着色器拆至 BoxSceneFogNoiseAndShaders.js（<=320L）；
//   - 本模块 100% 重导出上述全部公开符号，零破坏兼容既有调用与单测。

import {
  INTERACTIVE_FIELD_KERNELS,
  createLocalInteractiveField2D,
} from '../interactive-field/LocalInteractiveField2D.js';
import {
  PROXY_VOLUME_SHAPES,
  PROXY_CULL_MODES,
  evaluateBoxVolumeSoftMask,
  intersectRayBoxVolume,
} from './ProxyVolumeBase.js';
import {
  BOX_SCENE_FOG_MODES,
  BOX_SCENE_FOG_QUALITY,
  BOX_SCENE_FOG_ALGORITHMS,
  BOX_SCENE_FOG_HAZARDS,
  WAR_FOG_REVEAL_PRESETS,
  buildSeamlessFogMainNoise128x128,
  buildSeamlessFogDetailNoise128x128,
  sampleSeamlessTex2D,
  buildBlueNoise64x64Table,
  GLSL300_BOX_SCENE_FOG_FRAG,
  WGSL_BOX_SCENE_FOG_SHADER,
} from './BoxSceneFogNoiseAndShaders.js';

export {
  BOX_SCENE_FOG_MODES,
  BOX_SCENE_FOG_QUALITY,
  BOX_SCENE_FOG_ALGORITHMS,
  BOX_SCENE_FOG_HAZARDS,
  WAR_FOG_REVEAL_PRESETS,
  buildSeamlessFogMainNoise128x128,
  buildSeamlessFogDetailNoise128x128,
  buildBlueNoise64x64Table,
  GLSL300_BOX_SCENE_FOG_FRAG,
  WGSL_BOX_SCENE_FOG_SHADER,
};

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 创建 3D 交互浓雾盒与零改码 3D 战场迷雾（WarFog）。
 */
export function createBoxSceneFog(options = {}) {
  const id = String(options.id || 'box_scene_fog_main');
  let mode = options.mode === BOX_SCENE_FOG_MODES.WAR_FOG
    ? BOX_SCENE_FOG_MODES.WAR_FOG
    : BOX_SCENE_FOG_MODES.INTERACTIVE_FOG;
  let qualityTier = options.qualityTier === BOX_SCENE_FOG_QUALITY.LOW_SLICES
    ? BOX_SCENE_FOG_QUALITY.LOW_SLICES
    : BOX_SCENE_FOG_QUALITY.HIGH_RAYMARCH;
  let algorithm = Object.values(BOX_SCENE_FOG_ALGORITHMS).includes(options.algorithm)
    ? options.algorithm
    : BOX_SCENE_FOG_ALGORITHMS.CLASSIC_RAYMARCH;
  const hybridRaymarchSteps = clamp(Math.round(sanitizeFinite(options.hybridRaymarchSteps, 4)), 3, 4);
  let hazardType = Object.values(BOX_SCENE_FOG_HAZARDS).includes(options.hazardType)
    ? options.hazardType
    : BOX_SCENE_FOG_HAZARDS.NONE;

  const center = {
    x: sanitizeFinite(options.center?.x, 0),
    y: sanitizeFinite(options.center?.y, 2.2),
    z: sanitizeFinite(options.center?.z, 0),
  };
  const size = {
    x: Math.max(2, sanitizeFinite(options.size?.x, 64)),
    y: Math.max(1.5, sanitizeFinite(options.size?.y, 5.5)),
    z: Math.max(2, sanitizeFinite(options.size?.z, 64)),
  };
  const edgeSoftness = clamp(sanitizeFinite(options.edgeSoftness, 0.14), 0.02, 0.45);
  const baseDensity = clamp(sanitizeFinite(options.baseDensity, 1.0), 0.1, 2.5);

  const ownsField = !options.interactiveField;
  const advectField =
    options.interactiveField ||
    createLocalInteractiveField2D({
      kernel: INTERACTIVE_FIELD_KERNELS.ADVECT_DECAY,
      resolution: Math.floor(sanitizeFinite(options.fieldResolution, 256)),
      worldSizeMeters: Math.max(size.x, size.z),
      initialCenterX: center.x,
      initialCenterZ: center.z,
      fogRecoverySeconds: clamp(sanitizeFinite(options.fogRecoverySeconds, 5.5), 4.0, 8.0),
    });

  const warFogResolution = Math.max(64, Math.min(256, Math.floor(sanitizeFinite(options.warFogResolution, 128))));
  const warFogWorldSize = Math.max(size.x, size.z);
  const warFogMap = new Uint8Array(warFogResolution * warFogResolution);
  let warFogOriginX = center.x - warFogWorldSize * 0.5;
  let warFogOriginZ = center.z - warFogWorldSize * 0.5;
  let warFogRevealedCells = 0;

  const blueNoiseTable = buildBlueNoise64x64Table();
  let mainNoiseTex = buildSeamlessFogMainNoise128x128();
  let detailNoiseTex = buildSeamlessFogDetailNoise128x128();

  const proxyRegistry = options.proxyRegistry || null;
  let proxyEntry = null;
  if (proxyRegistry && typeof proxyRegistry.registerVolume === 'function') {
    proxyEntry = proxyRegistry.registerVolume({
      id,
      kind: 'box_scene_fog',
      shape: PROXY_VOLUME_SHAPES.BOX,
      center: { ...center },
      size: { ...size },
    });
  }

  const lanternState = {
    x: center.x, y: center.y, z: center.z,
    radius: 7.5, intensity: 0.0, color: [1.0, 0.80, 0.52],
  };

  let elapsedTime = 0;
  let lastCpuQueryMs = 0;
  let lastFogClearanceRatio = 0;
  let suppressedOverheadInFogCount = 0;
  let originShiftX = 0;
  let originShiftY = 0;
  let originShiftZ = 0;
  let disposed = false;

  const setMode = (m) => { mode = m === BOX_SCENE_FOG_MODES.WAR_FOG ? BOX_SCENE_FOG_MODES.WAR_FOG : BOX_SCENE_FOG_MODES.INTERACTIVE_FOG; };
  const setQualityTier = (t) => { qualityTier = t === BOX_SCENE_FOG_QUALITY.LOW_SLICES ? BOX_SCENE_FOG_QUALITY.LOW_SLICES : BOX_SCENE_FOG_QUALITY.HIGH_RAYMARCH; };
  const setHazardType = (h) => { hazardType = Object.values(BOX_SCENE_FOG_HAZARDS).includes(h) ? h : BOX_SCENE_FOG_HAZARDS.NONE; };
  const setAlgorithm = (a) => { if (Object.values(BOX_SCENE_FOG_ALGORITHMS).includes(a)) algorithm = a; return algorithm; };

  function getRaymarchSteps() {
    if (algorithm === BOX_SCENE_FOG_ALGORITHMS.DUAL_TILING) return 1;
    if (algorithm === BOX_SCENE_FOG_ALGORITHMS.HYBRID_RAYMARCH) return hybridRaymarchSteps;
    return qualityTier === BOX_SCENE_FOG_QUALITY.LOW_SLICES ? 3 : 8;
  }

  function getEstimatedTextureTapsPerPixel() {
    if (algorithm === BOX_SCENE_FOG_ALGORITHMS.DUAL_TILING) return 4;
    if (algorithm === BOX_SCENE_FOG_ALGORITHMS.HYBRID_RAYMARCH) return hybridRaymarchSteps * 3 + 1;
    return getRaymarchSteps() * 2 + 2;
  }

  function evaluateDualTilingNoiseAt(worldX, worldZ, timeSec = elapsedTime) {
    if (disposed || !mainNoiseTex || !detailNoiseTex) return { mainVal: 0.5, detailVal: 0.5, densityScale: 1.0 };
    const u = (worldX - originShiftX) * 0.035;
    const v = (worldZ - originShiftZ) * 0.035;
    const d1 = sampleSeamlessTex2D(detailNoiseTex, u * 3.0 + timeSec * 0.045, v * 3.0 + timeSec * 0.025);
    const d2 = sampleSeamlessTex2D(detailNoiseTex, v * 3.45 - timeSec * 0.032, u * 3.45 + timeSec * 0.04);
    const detailX = (d1[0] + d2[0]) * 0.5;
    const detailY = (d1[1] + d2[1]) * 0.5;
    const m = sampleSeamlessTex2D(
      mainNoiseTex,
      u * 1.6 + timeSec * 0.02 + detailX * 0.05,
      v * 1.6 - timeSec * 0.015 + detailY * 0.05
    );
    return {
      mainVal: Number(m[0].toFixed(5)),
      detailVal: Number(detailX.toFixed(5)),
      densityScale: Number((0.58 + 0.62 * m[0]).toFixed(5)),
    };
  }

  function syncLanternLight(lanternOrSpec) {
    if (!lanternOrSpec) { lanternState.intensity = 0; return; }
    const diag = typeof lanternOrSpec.getDiagnostics === 'function' ? lanternOrSpec.getDiagnostics() : null;
    const pos = lanternOrSpec.position || diag?.position || lanternOrSpec;
    lanternState.x = sanitizeFinite(pos.x, lanternState.x);
    lanternState.y = sanitizeFinite(pos.y, lanternState.y);
    lanternState.z = sanitizeFinite(pos.z, lanternState.z);
    lanternState.radius = Math.max(1.0, sanitizeFinite(lanternOrSpec.distance ?? lanternOrSpec.radius ?? diag?.distance, 7.5));
    lanternState.intensity = clamp(sanitizeFinite(lanternOrSpec.intensity ?? diag?.currentIntensity, 0.9), 0, 3.0);
    if (Array.isArray(lanternOrSpec.color)) lanternState.color = [...lanternOrSpec.color];
  }

  function carvePath({ x, worldX, z, worldZ, vx = 0, vz = 0, radius = 2.4, radiusMeters, strength = 1.0 } = {}) {
    if (disposed) return 0;
    const wx = sanitizeFinite(x ?? worldX, 0);
    const wz = sanitizeFinite(z ?? worldZ, 0);
    const r = Math.max(0.6, sanitizeFinite(radiusMeters ?? radius, 2.4));
    const touched = advectField.injectImpulse({
      worldX: wx, worldZ: wz, vx: sanitizeFinite(vx, 0), vz: sanitizeFinite(vz, 0),
      radiusMeters: r, strength: clamp(sanitizeFinite(strength, 1.0), 0.2, 1.5),
    });
    lastFogClearanceRatio = clamp(1 - advectField.sampleFogDensity(wx, wz), 0, 1);
    return touched;
  }

  function revealWarFog({
    x, worldX, z, worldZ,
    radiusMeters = WAR_FOG_REVEAL_PRESETS.ON_FOOT_RADIUS_METERS,
    coneDirX = null, coneDirZ = null,
    coneHalfAngleRad = WAR_FOG_REVEAL_PRESETS.BINOCULARS_HALF_ANGLE_RAD,
    revealAmount = 1.0,
  } = {}) {
    if (disposed) return 0;
    const wx = sanitizeFinite(x ?? worldX, 0);
    const wz = sanitizeFinite(z ?? worldZ, 0);
    const radius = Math.max(1.0, sanitizeFinite(radiusMeters, WAR_FOG_REVEAL_PRESETS.ON_FOOT_RADIUS_METERS));
    const hasCone =
      coneDirX !== null && coneDirX !== undefined &&
      coneDirZ !== null && coneDirZ !== undefined &&
      Number.isFinite(Number(coneDirX)) && Number.isFinite(Number(coneDirZ)) &&
      Math.hypot(Number(coneDirX), Number(coneDirZ)) > 1e-6;
    let cdx = 0, cdz = 1, cosHalf = -1;
    if (hasCone) {
      const len = Math.hypot(Number(coneDirX), Number(coneDirZ)) || 1;
      cdx = Number(coneDirX) / len;
      cdz = Number(coneDirZ) / len;
      cosHalf = Math.cos(clamp(sanitizeFinite(coneHalfAngleRad, WAR_FOG_REVEAL_PRESETS.BINOCULARS_HALF_ANGLE_RAD), 0.05, Math.PI));
    }
    const cellSize = warFogWorldSize / warFogResolution;
    const cx = (wx - warFogOriginX) / cellSize;
    const cz = (wz - warFogOriginZ) / cellSize;
    const radCells = Math.ceil(radius / cellSize);
    const minX = clamp(Math.floor(cx - radCells), 0, warFogResolution - 1);
    const maxX = clamp(Math.ceil(cx + radCells), 0, warFogResolution - 1);
    const minZ = clamp(Math.floor(cz - radCells), 0, warFogResolution - 1);
    const maxZ = clamp(Math.ceil(cz + radCells), 0, warFogResolution - 1);
    const targetByte = clamp(Math.round(clamp(sanitizeFinite(revealAmount, 1.0), 0, 1) * 255), 0, 255);

    let newlyRevealed = 0;
    for (let gz = minZ; gz <= maxZ; gz += 1) {
      const dz = (gz + 0.5) * cellSize + warFogOriginZ - wz;
      for (let gx = minX; gx <= maxX; gx += 1) {
        const dx = (gx + 0.5) * cellSize + warFogOriginX - wx;
        const dist = Math.hypot(dx, dz);
        if (dist > radius) continue;
        if (hasCone && dist > 0.5 && (dx * cdx + dz * cdz) / dist < cosHalf) continue;
        const edgeFade = dist > radius * 0.82 ? 1 - (dist - radius * 0.82) / Math.max(0.01, radius * 0.18) : 1;
        const nextVal = Math.round(targetByte * clamp(edgeFade, 0, 1));
        const idx = gz * warFogResolution + gx;
        if (nextVal > warFogMap[idx]) {
          if (warFogMap[idx] < 128 && nextVal >= 128) warFogRevealedCells += 1;
          warFogMap[idx] = nextVal;
          newlyRevealed += 1;
        }
      }
    }
    lastFogClearanceRatio = clamp(warFogRevealedCells / (warFogResolution * warFogResolution), 0, 1);
    return newlyRevealed;
  }

  function clearWarFogReveals() {
    warFogMap.fill(0);
    warFogRevealedCells = 0;
    lastFogClearanceRatio = 0;
  }

  function update(dtSec = 1 / 60, stepParams = {}) {
    if (disposed) return;
    const dt = Math.max(0, Math.min(0.1, sanitizeFinite(dtSec, 1 / 60)));
    elapsedTime += dt;
    if (mode === BOX_SCENE_FOG_MODES.INTERACTIVE_FOG) advectField.step(dt, stepParams);
  }

  function sampleFogDensity(wx, wz) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const px = sanitizeFinite(wx, 0);
    const pz = sanitizeFinite(wz, 0);
    if (Math.abs(px - center.x) > size.x * 0.5 || Math.abs(pz - center.z) > size.z * 0.5) {
      if (t0) lastCpuQueryMs = performance.now() - t0;
      return 0;
    }
    let density = 1.0;
    if (mode === BOX_SCENE_FOG_MODES.WAR_FOG) {
      const gx = clamp(Math.floor(((px - warFogOriginX) / warFogWorldSize) * warFogResolution), 0, warFogResolution - 1);
      const gz = clamp(Math.floor(((pz - warFogOriginZ) / warFogWorldSize) * warFogResolution), 0, warFogResolution - 1);
      density = clamp(1.0 - warFogMap[gz * warFogResolution + gx] / 255, 0, 1);
    } else {
      density = clamp(advectField.sampleFogDensity(px, pz), 0, 1);
    }
    if (t0) lastCpuQueryMs = performance.now() - t0;
    return Number(density.toFixed(4));
  }

  function isHiddenInFog(wx, wz, threshold = 0.85) {
    return sampleFogDensity(wx, wz) >= clamp(sanitizeFinite(threshold, 0.85), 0.05, 1.0);
  }

  function queryHazardAt(wx, wz) {
    const density = sampleFogDensity(wx, wz);
    const isHazardous = hazardType !== BOX_SCENE_FOG_HAZARDS.NONE && density >= 0.45;
    return { hazardType, fogDensity: density, dealsDamage: isHazardous, dpsScale: isHazardous ? Number(density.toFixed(3)) : 0 };
  }

  function evaluateCameraRayOpticalDepth(cameraPos, rayDir, maxSceneDist = 40) {
    const roLocal = [(cameraPos.x - center.x) / size.x, (cameraPos.y - center.y) / size.y, (cameraPos.z - center.z) / size.z];
    const rdLocal = [rayDir.x / size.x, rayDir.y / size.y, rayDir.z / size.z];
    const hit = intersectRayBoxVolume(roLocal, rdLocal, maxSceneDist);
    if (!hit.hit) return { visible: false, alpha: 0, opticalDepth: 0 };
    const steps = getRaymarchSteps();
    const dt = hit.thickness / steps;
    let optical = 0;
    for (let i = 0; i < steps; i += 1) {
      const t = hit.tEnter + (i + 0.5) * dt;
      const lx = roLocal[0] + rdLocal[0] * t;
      const ly = roLocal[1] + rdLocal[1] * t;
      const lz = roLocal[2] + rdLocal[2] * t;
      const boxMask = evaluateBoxVolumeSoftMask(lx, ly, lz, edgeSoftness);
      optical += boxMask * sampleFogDensity(center.x + lx * size.x, center.z + lz * size.z) * baseDensity * dt * 0.25;
    }
    const alpha = clamp(1 - Math.exp(-optical), 0, 0.96);
    return { visible: alpha > 0.001, alpha: Number(alpha.toFixed(4)), opticalDepth: Number(optical.toFixed(4)) };
  }

  function createOverheadVisibilityResolver(threshold = 0.85) {
    return (worldPos) => {
      const fogDensity = sampleFogDensity(sanitizeFinite(worldPos?.x ?? worldPos?.[0], 0), sanitizeFinite(worldPos?.z ?? worldPos?.[2], 0));
      return { hidden: fogDensity >= threshold, fogDensity };
    };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = sanitizeFinite(dx, 0), sy = sanitizeFinite(dy, 0), sz = sanitizeFinite(dz, 0);
    originShiftX += sx; originShiftY += sy; originShiftZ += sz;
    center.x += sx; center.y += sy; center.z += sz;
    warFogOriginX += sx; warFogOriginZ += sz;
    lanternState.x += sx; lanternState.y += sy; lanternState.z += sz;
    if (ownsField) advectField.applyOriginShift(sx, sy, sz);
    if (proxyEntry && !proxyRegistry) { proxyEntry.center.x += sx; proxyEntry.center.y += sy; proxyEntry.center.z += sz; }
  }

  function getMemBytes() {
    if (disposed) return 0;
    const fieldBytes = advectField.getDiagnostics().interactiveFieldMemBytes;
    const dualNoiseBytes = (mainNoiseTex ? mainNoiseTex.byteLength : 0) + (detailNoiseTex ? detailNoiseTex.byteLength : 0);
    return fieldBytes + warFogMap.byteLength + blueNoiseTable.byteLength + dualNoiseBytes;
  }

  function getDiagnostics() {
    const regDiag = proxyRegistry && typeof proxyRegistry.getDiagnostics === 'function' ? proxyRegistry.getDiagnostics() : null;
    return {
      id, mode, algorithm, qualityTier, hazardType,
      shape: PROXY_VOLUME_SHAPES.BOX, side: PROXY_CULL_MODES.BACK, depthWrite: false,
      raymarchSteps: getRaymarchSteps(), estimatedTextureTapsPerPixel: getEstimatedTextureTapsPerPixel(),
      fogClearanceRatio: Number(lastFogClearanceRatio.toFixed(4)), suppressedOverheadInFogCount,
      sharedCaptureCountPerFrame: regDiag ? regDiag.sharedCaptureCountPerFrame : 1,
      spherePixelSavingsRatio: regDiag ? regDiag.spherePixelSavingsRatio : 0.46,
      lastCpuQueryMs: Number(lastCpuQueryMs.toFixed(5)), warFogRevealedCells,
      lanternIntensity: lanternState.intensity, memBytes: getMemBytes(),
      originOffset: { x: originShiftX, y: originShiftY, z: originShiftZ }, disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    warFogMap.fill(0);
    mainNoiseTex = null;
    detailNoiseTex = null;
    if (ownsField) advectField.dispose();
    if (proxyRegistry && typeof proxyRegistry.unregisterVolume === 'function') proxyRegistry.unregisterVolume(id);
  }

  return {
    id, center, size, advectField, warFogMap, warFogResolution, blueNoiseTable, lanternState,
    getMainNoiseTexture: () => mainNoiseTex,
    getDetailNoiseTexture: () => detailNoiseTex,
    getMode: () => mode, setMode,
    getAlgorithm: () => algorithm, setAlgorithm,
    getEstimatedTextureTapsPerPixel, evaluateDualTilingNoiseAt,
    getQualityTier: () => qualityTier, setQualityTier,
    getHazardType: () => hazardType, setHazardType,
    getRaymarchSteps, syncLanternLight, carvePath, revealWarFog, clearWarFogReveals,
    update, step: update, sampleFogDensity, isHiddenInFog, queryHazardAt,
    evaluateCameraRayOpticalDepth, createOverheadVisibilityResolver,
    recordSuppressedOverheadCount: (c) => { suppressedOverheadInFogCount = Math.max(0, Math.floor(sanitizeFinite(c, 0))); },
    applyOriginShift, getDiagnostics, dispose,
    shaders: { glsl300Fragment: GLSL300_BOX_SCENE_FOG_FRAG, wgsl: WGSL_BOX_SCENE_FOG_SHADER },
  };
}
