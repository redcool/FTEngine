// FtMaterialSchema.js — FTEngine 统一跨轨 PBR 材质描述符（Single-Source Material Schema，L0 零依赖，<=140L）。
// 保证同一份 JSON 材质配置在 FT-VM / FT-Instance / FT-StaticBatch / FT-SingleObject（WebGPU WGSL 与 WebGL2 GLSL 双端）拥有 100% 一致的物理参数与 64B GPU 布局！

export const FT_PBR_SHADING_MODES = Object.freeze({
  standard: 0,
  aniso: 1,
  charlie: 2,
  thinFilm: 3,
  sss4s: 4,
});

export const FT_MATERIAL_GPU_STRIDE_F32 = 16;   // 64 Bytes (4 × vec4<f32>)
export const FT_MATERIAL_GPU_STRIDE_BYTES = 64;

function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
function num(v, fb) { const n = Number(v); return Number.isFinite(n) ? n : fb; }

/** 规范化任意 JSON / 对象材质描述为确定性物理参数（消除缺省/越界差异，确保双端 1:1 对齐）。 */
export function normalizeFtMaterialDescriptor(raw = {}) {
  const modeKey = typeof raw.pbrMode === 'number'
    ? Object.keys(FT_PBR_SHADING_MODES).find((k) => FT_PBR_SHADING_MODES[k] === raw.pbrMode) || 'standard'
    : (FT_PBR_SHADING_MODES[raw.pbrMode] !== undefined ? raw.pbrMode : 'standard');
  const pbrModeId = FT_PBR_SHADING_MODES[modeKey] ?? 0;
  const col = Array.isArray(raw.albedo) ? raw.albedo : (Array.isArray(raw.color) ? raw.color : [0.8, 0.8, 0.8]);
  const emi = Array.isArray(raw.emissive) ? raw.emissive : [0, 0, 0];
  return {
    id: String(raw.id || raw.name || 'ft_mat'),
    pbrMode: modeKey,
    pbrModeId,
    albedo: [clamp(num(col[0], 0.8), 0, 1), clamp(num(col[1], 0.8), 0, 1), clamp(num(col[2], 0.8), 0, 1)],
    roughness: clamp(num(raw.roughness, 0.55), 0.04, 0.98),
    metallic: clamp(num(raw.metallic ?? raw.metalness, 0.0), 0, 1),
    aoStrength: clamp(num(raw.aoStrength, 1.0), 0, 1),
    emissive: [Math.max(0, num(emi[0], 0)), Math.max(0, num(emi[1], 0)), Math.max(0, num(emi[2], 0))],
    emissiveStrength: Math.max(0, num(raw.emissiveStrength, 0)),
    uvTiling: Math.max(0.05, num(raw.uvTiling, 1.0)),
    rimStrength: clamp(num(raw.rimStrength, 0.0), 0, 2),
    dustStrength: clamp(num(raw.dustStrength, 0.0), 0, 1),
    bumpStrength: clamp(num(raw.bumpStrength, 0.85), 0, 2.5),
    specialStrength: clamp(num(raw.specialStrength ?? raw.thinFilmStrength ?? raw.sssStrength ?? raw.sheen ?? raw.anisoOffset, 0.0), 0, 2),
    textureLayer: Math.max(0, Math.trunc(num(raw.textureLayer ?? raw.materialId, 0))),
  };
}

/** 将材质描述符打包为严格 64B (4 × vec4<f32>) GPU 缓冲区条目，WGSL Storage 与 GLSL UBO/DataTexture 逐字节同源。 */
export function packFtMaterialToGpuFloat32(desc, outF32 = new Float32Array(16), offsetF32 = 0) {
  const m = normalizeFtMaterialDescriptor(desc);
  const o = offsetF32;
  // vec4 0: albedo.rgb, roughness
  outF32[o] = m.albedo[0]; outF32[o + 1] = m.albedo[1]; outF32[o + 2] = m.albedo[2]; outF32[o + 3] = m.roughness;
  // vec4 1: metallic, aoStrength, emissiveStrength, pbrModeId
  outF32[o + 4] = m.metallic; outF32[o + 5] = m.aoStrength; outF32[o + 6] = m.emissiveStrength; outF32[o + 7] = m.pbrModeId;
  // vec4 2: emissive.rgb, uvTiling
  outF32[o + 8] = m.emissive[0]; outF32[o + 9] = m.emissive[1]; outF32[o + 10] = m.emissive[2]; outF32[o + 11] = m.uvTiling;
  // vec4 3: rimStrength, dustStrength, bumpStrength, specialStrength
  outF32[o + 12] = m.rimStrength; outF32[o + 13] = m.dustStrength; outF32[o + 14] = m.bumpStrength; outF32[o + 15] = m.specialStrength;
  return outF32;
}

/** 批量打包材质数组为紧凑 GPU 材质表 Float32Array（供 FT-VM / FT-Instance / FT-StaticBatch / FT-SingleObject 共用）。 */
export function packFtMaterialTable(list = []) {
  const count = Math.max(1, list.length);
  const data = new Float32Array(count * FT_MATERIAL_GPU_STRIDE_F32);
  const normalized = [];
  for (let i = 0; i < count; i += 1) {
    const m = normalizeFtMaterialDescriptor(list[i] || {});
    normalized.push(m);
    packFtMaterialToGpuFloat32(m, data, i * FT_MATERIAL_GPU_STRIDE_F32);
  }
  return { count, strideBytes: FT_MATERIAL_GPU_STRIDE_BYTES, data, normalized };
}
