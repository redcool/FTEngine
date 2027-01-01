// FtDualBackendParityScene.js — WebGPU vs WebGL2 同场景双轨对比唯一基准蓝图、等价性防作弊校验与同口径报告器（L2 · 零 DOM/Three · <=280L）。
// 固化 2026-12-31 21:00 永久规范：WebGPU 与 WebGL2 对比必须运行 100% 同一场景（相机/光源/材质/实体逐项一致），
// 仅按后端能力显式分轨：WebGPU 旗舰轨 (FT-VM+FT-Instance+FT-SRPBatcher) vs WebGL2 基准轨 (FT-Instance+FT-SRPBatcher)。

import {
  FT_PARITY_COLOR_CALIBRATION_DEFAULTS,
  normalizeParityColorCalibration,
  measureDualBackendColorDrift,
} from './FtParityColorCalibration.js';

export const FT_DUAL_BACKEND_PARITY_SCHEMA = 'ft.parity.dual-backend-scene/v1';

export const FT_DUAL_BACKEND_STACK_CONTRACTS = Object.freeze({
  webgpu: Object.freeze({
    backend: 'webgpu', tierLabel: 'WebGPU Flagship Track', usesVirtualMesh: true,
    requiredTracks: Object.freeze(['FT-VM', 'FT-Instance', 'FT-SRPBatcher']),
    lightingModel: '3d_clustered_32x18x24',
    shadowPolicy: Object.freeze({
      maxDirectionalShadowLights: 4, shadowModes: Object.freeze(['atlas_adaptive', 'vsm_virtual']),
      defaultShadowMode: 'atlas_adaptive', atlasResolutionOptions: Object.freeze([4096, 2048]), maxLocalShadowLights: 32,
    }),
  }),
  webgl2: Object.freeze({
    backend: 'webgl2', tierLabel: 'WebGL2 Baseline Track', usesVirtualMesh: false,
    requiredTracks: Object.freeze(['FT-Instance', 'FT-SRPBatcher']),
    lightingModel: 'forward_plus_4slot_fixed',
    shadowPolicy: Object.freeze({
      maxDirectionalShadowLights: 1, csmCascadeOptions: Object.freeze([3, 1]),
      defaultCsmCascades: 3, maxLocalShadowSlices: 8, localShadowAtlasRes: 2048,
    }),
  }),
});

const CANONICAL_CAMERAS = Object.freeze([
  { id: 'main', label: '主景英雄视角', position: [0, 14.5, 42.0], target: [0, 4.2, 0], fovDeg: 52, near: 0.2, far: 450 },
  { id: 'closeup', label: '材质球与雕像近景特写', position: [7.2, 3.6, 12.8], target: [0, 2.4, 0], fovDeg: 45, near: 0.15, far: 300 },
  { id: 'overview', label: '400+柱阵俯视全景', position: [38.0, 34.0, 46.0], target: [0, 2.0, -4.0], fovDeg: 55, near: 0.25, far: 600 },
]);

const CANONICAL_LIGHTS = Object.freeze([
  { id: 'dir_sun_main', type: 'directional', direction: [0.46, 0.78, 0.42], color: [1.0, 0.95, 0.86], intensity: 2.35, castShadow: true },
  { id: 'point_warm_left', type: 'point', position: [-9.5, 5.2, 6.0], color: [1.0, 0.68, 0.36], intensity: 14.0, radius: 22.0, falloff: 4.0, castShadow: true },
  { id: 'point_cool_right', type: 'point', position: [9.5, 5.2, 6.0], color: [0.38, 0.72, 1.0], intensity: 13.5, radius: 22.0, falloff: 4.0, castShadow: true },
  { id: 'spot_hero_key', type: 'spot', position: [0.0, 12.0, 13.5], direction: [0.0, -0.72, -0.69], color: [1.0, 0.92, 0.74], intensity: 20.0, radius: 32.0, falloff: 3.5, innerAngleDeg: 18, outerAngleDeg: 34, castShadow: true },
]);

const CANONICAL_MATERIALS = Object.freeze([
  { id: 'mat_pbr_00', name: 'polished_gold', albedo: [0.95, 0.78, 0.38], metallic: 1.0, roughness: 0.14, variantIndex: 0 },
  { id: 'mat_pbr_01', name: 'brushed_bronze', albedo: [0.78, 0.54, 0.32], metallic: 0.92, roughness: 0.32, variantIndex: 0 },
  { id: 'mat_pbr_02', name: 'aged_iron', albedo: [0.44, 0.46, 0.50], metallic: 0.88, roughness: 0.52, variantIndex: 1 },
  { id: 'mat_pbr_03', name: 'oxidized_copper', albedo: [0.34, 0.66, 0.58], metallic: 0.55, roughness: 0.46, variantIndex: 1 },
  { id: 'mat_pbr_04', name: 'celadon_jade', albedo: [0.52, 0.74, 0.64], metallic: 0.05, roughness: 0.22, variantIndex: 2 },
  { id: 'mat_pbr_05', name: 'cinnabar_lacquer', albedo: [0.76, 0.24, 0.18], metallic: 0.08, roughness: 0.26, variantIndex: 2 },
  { id: 'mat_pbr_06', name: 'dunhuang_ochre', albedo: [0.80, 0.62, 0.36], metallic: 0.02, roughness: 0.68, variantIndex: 3 },
  { id: 'mat_pbr_07', name: 'limestone_carved', albedo: [0.74, 0.71, 0.64], metallic: 0.0, roughness: 0.78, variantIndex: 3 },
  { id: 'mat_pbr_08', name: 'obsidian_mirror', albedo: [0.12, 0.13, 0.16], metallic: 0.15, roughness: 0.10, variantIndex: 4 },
  { id: 'mat_pbr_09', name: 'terracotta_clay', albedo: [0.68, 0.40, 0.28], metallic: 0.0, roughness: 0.84, variantIndex: 4 },
  { id: 'mat_pbr_10', name: 'alabaster_marble', albedo: [0.90, 0.88, 0.83], metallic: 0.0, roughness: 0.34, variantIndex: 5 },
  { id: 'mat_pbr_11', name: 'weathered_basalt', albedo: [0.28, 0.30, 0.34], metallic: 0.04, roughness: 0.88, variantIndex: 5 },
]);

const round3 = (v) => Math.round((Number(v) || 0) * 1000) / 1000;

function createMulberry32(seed) {
  let state = (Math.trunc(Number(seed) || 17801) >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 确定性 FNV-1a 32-bit 十六进制摘要（用于跨后端场景蓝图逐项防作弊核验）。 */
export function computeCanonicalParityHash(payload) {
  const text = JSON.stringify(payload);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function buildCanonicalEntities(pillarRows, pillarCols, statueCount, seed) {
  const rng = createMulberry32(seed);
  const materialSpheres = CANONICAL_MATERIALS.map((mat, idx) => {
    const angle = -Math.PI * 0.42 + (idx / Math.max(1, CANONICAL_MATERIALS.length - 1)) * Math.PI * 0.84;
    return {
      id: `sphere_${idx}`, kind: 'pbr_sphere', trackHint: 'FT-SRPBatcher',
      materialId: mat.id, variantIndex: mat.variantIndex, radius: 0.72,
      position: [round3(Math.sin(angle) * 8.6), 1.45, round3(Math.cos(angle) * 5.2 + 2.5)],
      rotationY: round3(angle), scale: 1.0,
    };
  });

  const pillars = [];
  const halfX = (pillarCols - 1) * 0.5;
  const halfZ = (pillarRows - 1) * 0.5;
  for (let r = 0; r < pillarRows; r += 1) {
    for (let c = 0; c < pillarCols; c += 1) {
      const idx = r * pillarCols + c;
      let px = (c - halfX) * 4.4 + (rng() - 0.5) * 0.45;
      const pz = (r - halfZ) * 4.4 - 6.0 + (rng() - 0.5) * 0.45;
      // 保留中轴英雄视廊，确保主景与特写相机清晰直视材质球与雕像基座
      if (Math.abs(px) < 11.5 && pz > -10.5 && pz < 14.5) px += px >= 0 ? 12.5 : -12.5;
      const heightScale = round3(0.85 + rng() * 1.35);
      pillars.push({
        id: `pillar_${idx}`, kind: 'instanced_pillar', trackHint: 'FT-Instance',
        materialId: CANONICAL_MATERIALS[idx % CANONICAL_MATERIALS.length].id,
        position: [round3(px), round3(heightScale * 2.2), round3(pz)],
        rotationY: round3(rng() * Math.PI * 2),
        scale: [round3(0.75 + rng() * 0.35), heightScale, round3(0.75 + rng() * 0.35)],
      });
    }
  }

  const statuePedestals = [];
  for (let i = 0; i < statueCount; i += 1) {
    const isInner = i < 8;
    const ringCount = isInner ? 8 : Math.max(1, statueCount - 8);
    const angle = ((isInner ? i : i - 8) / ringCount) * Math.PI * 2;
    const rad = isInner ? 13.0 : 21.5;
    statuePedestals.push({
      id: `statue_pedestal_${i}`, kind: 'statue_pedestal',
      trackHint: i % 2 === 0 ? 'FT-VM|FT-SRPBatcher' : 'FT-SRPBatcher',
      materialId: CANONICAL_MATERIALS[(i * 3) % CANONICAL_MATERIALS.length].id,
      variantIndex: i % 6,
      position: [round3(Math.sin(angle) * rad), 0.0, round3(Math.cos(angle) * rad - 4.0)],
      rotationY: round3(-angle), scale: round3(0.95 + (i % 4) * 0.12),
    });
  }
  return { materialSpheres, pillars, statuePedestals };
}

function computeDescriptorHashes(desc) {
  const camerasHash = computeCanonicalParityHash(desc.cameras);
  const lightsHash = computeCanonicalParityHash(desc.lights);
  const materialsHash = computeCanonicalParityHash(desc.materials);
  const entitiesHash = computeCanonicalParityHash(desc.entities);
  const colorCalibrationHash = computeCanonicalParityHash(desc.colorCalibration || FT_PARITY_COLOR_CALIBRATION_DEFAULTS);
  return { camerasHash, lightsHash, materialsHash, entitiesHash, colorCalibrationHash, sceneParityHash: computeCanonicalParityHash({ camerasHash, lightsHash, materialsHash, entitiesHash, colorCalibrationHash }) };
}

/** 创建确定性、框架无关的 WebGPU / WebGL2 唯一同场景基准蓝图描述器（含统一曝光/Gamma/ToneMap 校准契约）。 */
export function createFtDualBackendParitySceneDescriptor({
  backend = 'webgpu', pillarRows = 20, pillarCols = 20, statueCount = 24, seed = 17801, colorCalibration = null,
} = {}) {
  const normBackend = String(backend || 'webgpu').toLowerCase() === 'webgl2' ? 'webgl2' : 'webgpu';
  const safeRows = Math.max(20, Math.trunc(Number(pillarRows) || 20));
  const safeCols = Math.max(20, Math.trunc(Number(pillarCols) || 20));
  const safeStatues = Math.max(6, Math.trunc(Number(statueCount) || 24));
  const cameras = CANONICAL_CAMERAS.map((c) => ({ ...c, position: [...c.position], target: [...c.target] }));
  const lights = CANONICAL_LIGHTS.map((l) => ({
    ...l, color: [...l.color],
    ...(l.position ? { position: [...l.position] } : {}),
    ...(l.direction ? { direction: [...l.direction] } : {}),
  }));
  const materials = CANONICAL_MATERIALS.map((m) => ({ ...m, albedo: [...m.albedo] }));
  const entities = buildCanonicalEntities(safeRows, safeCols, safeStatues, seed);
  const normCalibration = normalizeParityColorCalibration(colorCalibration);
  const descriptor = {
    schema: FT_DUAL_BACKEND_PARITY_SCHEMA, backend: normBackend, seed: Math.trunc(Number(seed) || 17801),
    renderStack: FT_DUAL_BACKEND_STACK_CONTRACTS[normBackend],
    colorCalibration: normCalibration,
    cameras, lights, materials, entities,
    entitiesSummary: {
      totalEntities: entities.materialSpheres.length + entities.pillars.length + entities.statuePedestals.length,
      materialSphereCount: entities.materialSpheres.length,
      instancedPillarCount: entities.pillars.length,
      statuePedestalCount: entities.statuePedestals.length,
    },
    parityHashes: null,
  };
  descriptor.parityHashes = computeDescriptorHashes(descriptor);
  return descriptor;
}

/** 强校验 WebGPU 与 WebGL2 两个场景描述器是否 100% 为同一场景（实算重哈希防篡改、防各测各的作弊）。 */
export function validateParitySceneEquivalence(webgpuDesc, webgl2Desc) {
  const violations = [];
  if (!webgpuDesc || !webgl2Desc || typeof webgpuDesc !== 'object' || typeof webgl2Desc !== 'object') {
    return { equivalent: false, violations: ['missing_descriptor'], summary: null };
  }
  if (webgpuDesc.schema !== FT_DUAL_BACKEND_PARITY_SCHEMA || webgl2Desc.schema !== FT_DUAL_BACKEND_PARITY_SCHEMA) violations.push('schema_mismatch');
  if (webgpuDesc.backend !== 'webgpu') violations.push(`expected_webgpu_backend_got_${String(webgpuDesc.backend)}`);
  if (webgl2Desc.backend !== 'webgl2') violations.push(`expected_webgl2_backend_got_${String(webgl2Desc.backend)}`);

  const gpuTracks = webgpuDesc.renderStack?.requiredTracks || [];
  const glTracks = webgl2Desc.renderStack?.requiredTracks || [];
  if (!gpuTracks.includes('FT-VM') || !gpuTracks.includes('FT-Instance') || !gpuTracks.includes('FT-SRPBatcher')) violations.push('webgpu_stack_contract_incomplete');
  if (webgl2Desc.renderStack?.usesVirtualMesh || !glTracks.includes('FT-Instance') || !glTracks.includes('FT-SRPBatcher')) violations.push('webgl2_stack_contract_invalid');
  if ((webgl2Desc.renderStack?.shadowPolicy?.maxLocalShadowSlices ?? 99) > 8) violations.push('webgl2_local_shadow_slice_cap_exceeded');

  const liveGpu = computeDescriptorHashes(webgpuDesc);
  const liveGl = computeDescriptorHashes(webgl2Desc);
  if (webgpuDesc.parityHashes?.sceneParityHash && webgpuDesc.parityHashes.sceneParityHash !== liveGpu.sceneParityHash) violations.push('webgpu_descriptor_mutated_after_hash');
  if (webgl2Desc.parityHashes?.sceneParityHash && webgl2Desc.parityHashes.sceneParityHash !== liveGl.sceneParityHash) violations.push('webgl2_descriptor_mutated_after_hash');
  if (liveGpu.camerasHash !== liveGl.camerasHash) violations.push('cameras_mismatch');
  if (liveGpu.lightsHash !== liveGl.lightsHash) violations.push('lights_mismatch');
  if (liveGpu.materialsHash !== liveGl.materialsHash) violations.push('materials_mismatch');
  if (liveGpu.entitiesHash !== liveGl.entitiesHash) violations.push('entities_mismatch');
  const colorDrift = measureDualBackendColorDrift(webgpuDesc.colorCalibration, webgl2Desc.colorCalibration);
  if (liveGpu.colorCalibrationHash !== liveGl.colorCalibrationHash || !colorDrift.withinTolerance) violations.push('color_calibration_mismatch');

  const gpuPillars = webgpuDesc.entities?.pillars?.length || 0;
  const glPillars = webgl2Desc.entities?.pillars?.length || 0;
  if (gpuPillars < 400 || glPillars < 400) violations.push('instanced_pillar_count_below_400');
  const gpuTotal = (webgpuDesc.entities?.materialSpheres?.length || 0) + gpuPillars + (webgpuDesc.entities?.statuePedestals?.length || 0);
  const glTotal = (webgl2Desc.entities?.materialSpheres?.length || 0) + glPillars + (webgl2Desc.entities?.statuePedestals?.length || 0);
  if (gpuTotal !== glTotal) violations.push(`entity_count_mismatch_${gpuTotal}_vs_${glTotal}`);

  return {
    equivalent: violations.length === 0, violations,
    summary: {
      webgpuSceneHash: liveGpu.sceneParityHash, webgl2SceneHash: liveGl.sceneParityHash,
      entityCountWebGpu: gpuTotal, entityCountWebGl2: glTotal, colorDrift,
      checkedDimensions: ['schema', 'backends', 'renderStacks', 'colorCalibration', 'cameras', 'lights', 'materials', 'entities'],
    },
  };
}

function normalizeMetrics(raw = {}) {
  const fps = Math.max(0, Number(raw.fps) || 0);
  const frameMs = Number.isFinite(Number(raw.frameMs)) && Number(raw.frameMs) > 0 ? Number(raw.frameMs) : (fps > 0 ? 1000 / fps : 0);
  return {
    fps: round3(fps), frameMs: round3(frameMs),
    drawCalls: Math.max(0, Math.trunc(Number(raw.drawCalls) || 0)),
    triangles: Math.max(0, Math.trunc(Number(raw.triangles) || 0)),
    vramMb: round3(Math.max(0, Number(raw.vramMb) || 0)),
    sceneParityHash: raw.sceneParityHash ? String(raw.sceneParityHash) : null,
  };
}

/** 按完全同口径计算 WebGPU vs WebGL2 对比报告（FPS/帧耗/DrawCall 降幅/像素差异摘要与 PASS/WARN/FAIL 判定）。 */
export function computeDualBackendParityReport(webgpuMetrics = {}, webgl2Metrics = {}, {
  pixelDiffPct = null, ssim = null, maxAllowedPixelDiffPct = 12.0, minPassFps = 30.0,
} = {}) {
  const gpu = normalizeMetrics(webgpuMetrics);
  const gl = normalizeMetrics(webgl2Metrics);
  const warnings = [];
  const failures = [];
  if (gpu.sceneParityHash && gl.sceneParityHash && gpu.sceneParityHash !== gl.sceneParityHash) {
    failures.push(`scene_parity_hash_mismatch:${gpu.sceneParityHash}!=${gl.sceneParityHash}`);
  }
  if (gpu.fps <= 0 || gl.fps <= 0) failures.push('non_positive_fps_measurement');

  const fpsDelta = round3(gpu.fps - gl.fps);
  const fpsSpeedupRatio = gl.fps > 0 ? round3(gpu.fps / gl.fps) : 0;
  const frameMsDelta = round3(gpu.frameMs - gl.frameMs);
  const frameTimeSavingsPct = gl.frameMs > 0 ? round3(((gl.frameMs - gpu.frameMs) / gl.frameMs) * 100) : 0;
  const drawCallDelta = gl.drawCalls - gpu.drawCalls;
  const drawCallReductionPct = gl.drawCalls > 0 ? round3((drawCallDelta / gl.drawCalls) * 100) : 0;

  const hasPixDiff = Number.isFinite(Number(pixelDiffPct));
  const safePixDiff = hasPixDiff ? round3(Math.max(0, Number(pixelDiffPct))) : null;
  const withinTolerance = hasPixDiff ? safePixDiff <= maxAllowedPixelDiffPct : true;
  if (hasPixDiff && !withinTolerance) warnings.push(`pixel_diff_exceeds_threshold:${safePixDiff}%>${maxAllowedPixelDiffPct}%`);
  if (gpu.fps > 0 && gpu.fps < minPassFps) warnings.push(`webgpu_fps_below_floor:${gpu.fps}<${minPassFps}`);
  if (gl.fps > 0 && gl.fps < minPassFps) warnings.push(`webgl2_fps_below_floor:${gl.fps}<${minPassFps}`);
  if (gl.fps > 0 && gpu.fps < gl.fps * 0.85) warnings.push(`webgpu_slower_than_webgl2_baseline:${fpsSpeedupRatio}x`);

  const verdict = failures.length > 0 ? 'FAIL' : (warnings.length > 0 ? 'WARN' : 'PASS');
  const pixelSummary = hasPixDiff
    ? `pixelDiff=${safePixDiff}% (limit<=${maxAllowedPixelDiffPct}%${Number.isFinite(Number(ssim)) ? `, SSIM=${round3(ssim)}` : ''})`
    : 'pixelDiff=not_measured_in_headless';
  return {
    schema: FT_DUAL_BACKEND_PARITY_SCHEMA, verdict, webgpu: gpu, webgl2: gl,
    comparison: { fpsDelta, fpsSpeedupRatio, frameMsDelta, frameTimeSavingsPct, drawCallDelta, drawCallReductionPct },
    visualParity: { pixelDiffPct: safePixDiff, ssim: Number.isFinite(Number(ssim)) ? round3(ssim) : null, maxAllowedPixelDiffPct, withinTolerance, summary: pixelSummary },
    warnings, failures,
  };
}
