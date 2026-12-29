// VirtualMeshTileResolveHelpersWgsl.js — Tile 延迟着色器独立 WGSL 辅助库（抽离内联 CSM Fallback + PBR1 5 模式全能着色 + BentNormal 驱动 SH16 + 可热配 Specular AA，L0 · <=280L）。
// 零 Three.js / 零 DOM 依赖；严格对齐 WebGL2 FtPbrPbr1Snippets.js（Standard / GGX Aniso / CharlieD 含动态光 / ThinFilm / 3-Layer 4S + Fdez-Agüera 粗糙金属多散射）。

/** 默认环境配色表（保持露西峡谷/废土现有暖沙色调零退化，支持雪山/夜景/室内/科幻任意场景通过 Uniform 动态换色）。 */
export const DEFAULT_VM_ENV_COLORS = Object.freeze({
  skyZenith: [0.14, 0.28, 0.48],
  skyHorizon: [0.54, 0.43, 0.34],
  groundAlbedo: [0.58, 0.46, 0.33],
  reflGround: [0.38, 0.27, 0.19],
  reflSky: [0.48, 0.66, 0.92],
  horizonGlow: [0.85, 0.64, 0.44],
  dustColor: [0.36, 0.25, 0.16],
  fogColor: [0.46, 0.36, 0.28],
});

/** 将环境配色补丁写入 Resolve Uniform 尾段（offsetF32 = 120，占 8 × vec4<f32> = 128B）。 */
export function writeVmEnvColorsToUniform(f32, cfg = {}, offsetF32 = 120) {
  const pick = (k) => (Array.isArray(cfg?.[k]) && cfg[k].length >= 3 ? cfg[k] : DEFAULT_VM_ENV_COLORS[k]);
  const keys = ['skyZenith', 'skyHorizon', 'groundAlbedo', 'reflGround', 'reflSky', 'horizonGlow', 'dustColor', 'fogColor'];
  for (let i = 0; i < keys.length; i += 1) {
    const c = pick(keys[i]);
    const o = offsetF32 + i * 4;
    f32[o] = Number(c[0]) || 0;
    f32[o + 1] = Number(c[1]) || 0;
    f32[o + 2] = Number(c[2]) || 0;
    f32[o + 3] = 1.0;
  }
}

/** 创建 VM Tile Resolve 的 Specular AA 与 GIVolume 球谐/IBL 状态桥接器（精简主渲染器行数）。 */
export function createVmGiVolumeAndSpecAaBridge({ resolveF32, curEnvColors, defaultSh9, configRegistry }) {
  const initAa = configRegistry?.getDomain?.('lighting-gi')?.specularAa;
  const state = {
    specAaEnabled: initAa?.enabled ?? true,
    specAaStr: Number(initAa?.strength ?? 1.0),
    specAaMaxVar: Number(initAa?.maxVariance ?? 0.18),
    skyVis: 1.0, iblInt: 1.0, iblRoughBias: 0.0, active: false,
  };
  const unsub = configRegistry?.onChange ? configRegistry.onChange(({ domain, values }) => {
    if (domain !== 'lighting-gi' || !values?.specularAa) return;
    if (values.specularAa.enabled !== undefined) state.specAaEnabled = Boolean(values.specularAa.enabled);
    if (Number.isFinite(Number(values.specularAa.strength))) state.specAaStr = Math.max(0, Math.min(2.0, Number(values.specularAa.strength)));
    if (Number.isFinite(Number(values.specularAa.maxVariance))) state.specAaMaxVar = Math.max(0.02, Math.min(0.45, Number(values.specularAa.maxVariance)));
  }) : () => {};
  return {
    state,
    setSpecularAaParams({ enabled: en, strength: st, maxVariance: mv } = {}) {
      if (en !== undefined) state.specAaEnabled = Boolean(en);
      if (Number.isFinite(Number(st))) state.specAaStr = Math.max(0, Math.min(2.0, Number(st)));
      if (Number.isFinite(Number(mv))) state.specAaMaxVar = Math.max(0.02, Math.min(0.45, Number(mv)));
      return { enabled: state.specAaEnabled, strength: state.specAaStr, maxVariance: state.specAaMaxVar };
    },
    setShCoeffs9(f32) {
      if (f32 && f32.length >= 36) { resolveF32.set(f32.subarray(0, 36), 84); resolveF32.fill(0, 152, 180); state.active = false; }
    },
    applyGiVolumeEval(ev) {
      if (!ev) {
        resolveF32.set(defaultSh9, 84); resolveF32.fill(0, 152, 180); state.active = false;
        writeVmEnvColorsToUniform(resolveF32, curEnvColors, 120); return;
      }
      if (ev.sh9Vec4?.length >= 36) resolveF32.set(ev.sh9Vec4.subarray(0, 36), 84);
      if (ev.sh16Band3Vec4?.length >= 28) resolveF32.set(ev.sh16Band3Vec4.subarray(0, 28), 152);
      state.skyVis = ev.skyVisibility ?? 1.0; state.iblInt = ev.iblIntensity ?? 1.0;
      state.iblRoughBias = ev.iblRoughnessBias ?? 0.0; state.active = true;
      if (ev.reflSky && ev.reflGround && ev.horizonGlow) {
        writeVmEnvColorsToUniform(resolveF32, { ...curEnvColors, reflSky: Array.from(ev.reflSky), reflGround: Array.from(ev.reflGround), horizonGlow: Array.from(ev.horizonGlow) }, 120);
      }
    },
    dispose: unsub,
  };
}

/** 返回内联 CSM / PCSS 回退采样片段（屏幕阴影图关闭时合入主 Tile Resolve 着色器，经主着色器全量原生 WGSL 编译校验）。 */
export function getVmTileCsmFallbackWgsl() {
  return /* wgsl */ `
const POISSON9 : array<vec2<f32>, 9> = array<vec2<f32>, 9>(
  vec2<f32>(0.0, 0.0), vec2<f32>(0.94, 0.14), vec2<f32>(-0.88, -0.22),
  vec2<f32>(0.21, 0.91), vec2<f32>(-0.28, -0.89), vec2<f32>(0.64, -0.68),
  vec2<f32>(-0.62, 0.71), vec2<f32>(0.42, 0.36), vec2<f32>(-0.41, -0.39)
);

fn sampleCsmShadow(wp : vec3<f32>, n : vec3<f32>, cascade : i32, lvp : mat4x4<f32>, fragXy : vec2<f32>, fm : u32) -> f32 {
  let slope = clamp(1.0 - max(dot(n, normalize(uRes.sunDirAndIntensity.xyz)), 0.0), 0.0, 1.0);
  let baseBias = select(select(max(0.008, uRes.shCoeffs[6].w), 0.24, cascade == 1), 0.58, cascade >= 2);
  let clip = lvp * vec4<f32>(wp + n * (baseBias * (1.0 + slope * 1.8)), 1.0);
  let invW = 1.0 / max(clip.w, 0.0001);
  let u = clip.x * invW * 0.5 + 0.5; let v = 0.5 - clip.y * invW * 0.5; let z = (clip.z * 0.5 + clip.w * 0.5) * invW;
  let inB = u >= 0.01 && u <= 0.99 && v >= 0.01 && v <= 0.99 && z >= 0.0 && z <= 1.0;
  let uvS = clamp(vec2<f32>(u, v), vec2<f32>(0.002), vec2<f32>(0.998));
  let zBias = select(select(max(0.00018, uRes.shCoeffs[7].w), 0.0012, cascade == 1), 0.0020, cascade >= 2) * (1.0 + slope * 1.6);
  let zSafe = clamp(z - zBias, 0.0, 1.0);
  let texel = 1.0 / max(uRes.cascadeSplits.w, 256.0); let psize = texel * max(0.5, uRes.sunColorAndBias.w);
  if (fm == 1u) { return select(1.0, textureSampleCompareLevel(csmTex, shadowCmpSampler, uvS, cascade, zSafe), inB); }
  if (fm == 2u) {
    let c0 = textureSampleCompareLevel(csmTex, shadowCmpSampler, uvS, cascade, zSafe);
    let cL = textureSampleCompareLevel(csmTex, shadowCmpSampler, clamp(uvS + vec2<f32>(-psize, 0.0), vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
    let cT = textureSampleCompareLevel(csmTex, shadowCmpSampler, clamp(uvS + vec2<f32>(0.0, -psize), vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
    return select(1.0, c0 * 0.2 + cL * 0.4 + cT * 0.4, inB);
  }
  if (fm == 3u) {
    let c0 = textureSampleCompareLevel(csmTex, shadowCmpSampler, uvS, cascade, zSafe);
    let cL = textureSampleCompareLevel(csmTex, shadowCmpSampler, clamp(uvS + vec2<f32>(-psize, 0.0), vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
    let cT = textureSampleCompareLevel(csmTex, shadowCmpSampler, clamp(uvS + vec2<f32>(0.0, -psize), vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
    let cR = textureSampleCompareLevel(csmTex, shadowCmpSampler, clamp(uvS + vec2<f32>(psize, 0.0), vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
    let cB = textureSampleCompareLevel(csmTex, shadowCmpSampler, clamp(uvS + vec2<f32>(0.0, psize), vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
    return select(1.0, c0 * 0.2 + (cL + cT) * 0.25 + (cR + cB) * 0.15, inB);
  }
  if (fm == 5u || fm == 6u) {
    let penS = select(select(uRes.shCoeffs[2].w, uRes.shCoeffs[3].w, cascade == 1), uRes.shCoeffs[4].w, cascade >= 2);
    let maxPen = max(1.5, uRes.shCoeffs[5].w);
    let pRes = select(
      vmEvalPcssFast3(csmTex, shadowCmpSampler, csmMinMipTex, uvS, cascade, zSafe, zBias, texel, penS, maxPen, fragXy).x,
      vmEvalOptimizedPcss(csmTex, shadowCmpSampler, csmMinMipTex, uvS, cascade, zSafe, zBias, texel, penS, maxPen, fragXy).x,
      fm == 5u
    );
    return select(1.0, pRes, inB);
  }
  let ang = hash21(fragXy) * 6.2831853; let ca = cos(ang); let sa = sin(ang); let r = texel * max(1.0, uRes.sunColorAndBias.w * 1.4);
  var sum : f32 = 0.0;
  for (var k : u32 = 0u; k < 9u; k = k + 1u) {
    let o = POISSON9[k];
    sum += textureSampleCompareLevel(csmTex, shadowCmpSampler, clamp(uvS + vec2<f32>(o.x * ca - o.y * sa, o.x * sa + o.y * ca) * r, vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
  }
  return select(1.0, sum / 9.0, inB);
}

fn rvProjectCascadeEdge(wp : vec3<f32>, lvp : mat4x4<f32>) -> vec2<f32> {
  let clip = lvp * vec4<f32>(wp, 1.0);
  let invW = 1.0 / max(clip.w, 0.0001);
  let u = clip.x * invW * 0.5 + 0.5; let v = 0.5 - clip.y * invW * 0.5; let z = (clip.z * 0.5 + clip.w * 0.5) * invW;
  return vec2<f32>(max(abs(u - 0.5), abs(v - 0.5)), select(1.0, 0.0, z >= 0.004 && z <= 0.996));
}

fn evalFtPbrShadow(wp : vec3<f32>, n : vec3<f32>, viewDist : f32, fragXy : vec2<f32>) -> vec2<f32> {
  let fm = uRes.resolutionAndMode.w;
  if (fm == 0u) { return vec2<f32>(1.0, 0.0); }
  let b0 = rvProjectCascadeEdge(wp, uRes.lightVP0);
  let b1 = rvProjectCascadeEdge(wp, uRes.lightVP1);
  let b2 = rvProjectCascadeEdge(wp, uRes.lightVP2);
  let in0 = b0.y < 0.5 && b0.x < 0.485; let in1 = b1.y < 0.5 && b1.x < 0.485; let in2 = b2.y < 0.5 && b2.x < 0.485;
  if (in0) {
    let s0 = sampleCsmShadow(wp, n, 0, uRes.lightVP0, fragXy, fm);
    if (b0.x > 0.415 && in1) { return vec2<f32>(mix(s0, sampleCsmShadow(wp, n, 1, uRes.lightVP1, fragXy, fm), smoothstep(0.415, 0.485, b0.x)), 0.0); }
    return vec2<f32>(s0, 0.0);
  }
  if (in1) {
    let s1 = sampleCsmShadow(wp, n, 1, uRes.lightVP1, fragXy, fm);
    if (b1.x > 0.415 && in2) { return vec2<f32>(mix(s1, sampleCsmShadow(wp, n, 2, uRes.lightVP2, fragXy, fm), smoothstep(0.415, 0.485, b1.x)), 1.0); }
    return vec2<f32>(s1, 1.0);
  }
  if (in2) { return vec2<f32>(mix(sampleCsmShadow(wp, n, 2, uRes.lightVP2, fragXy, fm), 1.0, smoothstep(0.425, 0.485, b2.x)), 2.0); }
  return vec2<f32>(1.0, 2.0);
}
`;
}

/** 对齐 PBR1 全 5 材质模型 + GTAO BentNormal 驱动 16 阶球谐 SH16 + 可热配 Specular AA + 粗糙金属多散射补偿 + 通用工具函数。 */
export const WGSL_VM_TILE_PBR1_HELPERS = /* wgsl */ `
fn ftDecodeTileGtaoBentNormal(aoSample : vec4<f32>, geomN : vec3<f32>, bentStrength : f32) -> vec3<f32> {
  let rawBn = aoSample.rgb * 2.0 - vec3<f32>(1.0);
  let lenSq = dot(rawBn, rawBn);
  if (bentStrength <= 0.001 || lenSq < 0.05) { return geomN; }
  return normalize(mix(geomN, rawBn * inverseSqrt(lenSq), clamp(bentStrength, 0.0, 1.0)));
}
fn ftEvalTileSpecularAaRoughness(rough : f32, normVar : f32, aaStrength : f32, maxVariance : f32) -> f32 {
  let capV = select(0.18, clamp(maxVariance, 0.02, 0.45), maxVariance > 0.005);
  let v = clamp(max(normVar, 0.0) * max(aaStrength, 0.0), 0.0, capV);
  return sqrt(clamp(rough * rough + v, 0.03 * 0.03, 0.98 * 0.98));
}
fn ftEvalTileSh16Irradiance(n : vec3<f32>, sh0_8 : array<vec4<f32>, 9>, sh9_15 : array<vec4<f32>, 7>) -> vec3<f32> {
  let xx = n.x * n.x; let yy = n.y * n.y; let zz = n.z * n.z;
  var irr = sh0_8[0].rgb * 0.282095 + sh0_8[1].rgb * (0.488603 * n.y) + sh0_8[2].rgb * (0.488603 * n.z) + sh0_8[3].rgb * (0.488603 * n.x);
  irr += sh0_8[4].rgb * (1.092548 * n.x * n.y) + sh0_8[5].rgb * (1.092548 * n.y * n.z) + sh0_8[6].rgb * (0.315392 * (3.0 * zz - 1.0));
  irr += sh0_8[7].rgb * (1.092548 * n.x * n.z) + sh0_8[8].rgb * (0.546274 * (xx - yy));
  irr += sh9_15[0].rgb * (0.590044 * (3.0 * xx - zz) * n.z) + sh9_15[1].rgb * (2.890611 * n.x * n.z * n.y);
  irr += sh9_15[2].rgb * (0.457046 * n.z * (4.0 * yy - xx - zz)) + sh9_15[3].rgb * (0.373176 * n.y * (2.0 * yy - 3.0 * xx - 3.0 * zz));
  irr += sh9_15[4].rgb * (0.457046 * n.x * (4.0 * yy - xx - zz)) + sh9_15[5].rgb * (1.445306 * (xx - zz) * n.y);
  irr += sh9_15[6].rgb * (0.590044 * (xx - 3.0 * zz) * n.x);
  return max(irr, vec3<f32>(0.015, 0.018, 0.024));
}
fn vmDecodeTanOct16(packed : u32) -> vec4<f32> {
  let ox = (f32(packed & 127u) / 127.0) * 2.0 - 1.0;
  let oy = (f32((packed >> 7u) & 127u) / 127.0) * 2.0 - 1.0;
  var t = vec3<f32>(ox, oy, 1.0 - abs(ox) - abs(oy));
  if (t.z < 0.0) { t = vec3<f32>((1.0 - abs(t.y)) * select(-1.0, 1.0, t.x >= 0.0), (1.0 - abs(t.x)) * select(-1.0, 1.0, t.y >= 0.0), t.z); }
  return vec4<f32>(normalize(t), select(1.0, -1.0, ((packed >> 14u) & 1u) != 0u));
}
fn hash21(p : vec2<f32>) -> f32 { return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715)))); }
fn ftHsvToRgb(hsv : vec3<f32>) -> vec3<f32> {
  let k = vec4<f32>(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  let p = abs(fract(hsv.xxx + k.xyz) * 6.0 - k.www);
  return hsv.z * mix(k.xxx, clamp(p - k.xxx, vec3<f32>(0.0), vec3<f32>(1.0)), hsv.y);
}
fn ftGgxAnisoNoPi(th : f32, bh : f32, nh : f32, rT : f32, rB : f32) -> f32 {
  let a2 = rT * rB;
  let v = vec3<f32>(rB * th, rT * bh, a2 * nh);
  let s = dot(v, v);
  return clamp((a2 * a2 * a2) / max(s * s, 1e-5), 0.0, 64.0);
}
fn ftCharlieD(rough : f32, ndh : f32) -> f32 {
  let invR = 1.0 / max(rough, 0.06);
  return clamp((2.0 + invR) * pow(max(1.0 - ndh * ndh, 0.0078125), invR * 0.5) / 6.2831853, 0.0, 64.0);
}
fn ftCharlieV(ndv : f32, ndl : f32) -> f32 {
  return 1.0 / max(4.0 * (ndl + ndv - ndl * ndv), 0.05);
}
// Fdez-Agüera / Turquin 零贴图粗糙金属多散射能量补偿近似（显著修复 roughness > 0.5 金属偏暗失能）
fn ftRoughMetalMultiScatterGain(F0 : vec3<f32>, roughAa : f32, ndv : f32) -> vec3<f32> {
  let ess = clamp(1.0 - roughAa * (0.28 + 0.24 * (1.0 - ndv)), 0.35, 1.0);
  let ems = 1.0 - ess;
  let fAvg = F0 + (vec3<f32>(1.0) - F0) * (1.0 / 21.0);
  let fMs = (fAvg * fAvg * ems) / max(vec3<f32>(0.05), vec3<f32>(1.0) - fAvg * ems);
  return vec3<f32>(1.0) + fMs * (1.0 / ess);
}
fn ftEvalPbr1DirectLight(
  n : vec3<f32>, T : vec3<f32>, B : vec3<f32>, V : vec3<f32>, L : vec3<f32>,
  baseCol : vec3<f32>, F0 : vec3<f32>, multiScatterGain : vec3<f32>,
  roughAa : f32, a2 : f32, k : f32, metal : f32, pbrMode : u32, extraStr : f32, lightCol : vec3<f32>
) -> vec3<f32> {
  let ndl = max(dot(n, L), 0.0);
  let ndv = max(dot(n, V), 0.001);
  let H = normalize(L + V);
  let ndh = max(dot(n, H), 0.0);
  let vdh = max(dot(V, H), 0.0);
  let F = F0 + (vec3<f32>(1.0) - F0) * pow(1.0 - vdh, 5.0);
  var specDirect = vec3<f32>(0.0);
  if (ndl > 0.0) {
    let denom = ndh * ndh * (a2 - 1.0) + 1.0;
    var D = a2 / max(3.14159265 * denom * denom, 0.0001);
    if (pbrMode == 1u) {
      let anisoBias = clamp(extraStr * 0.45, 0.12, 0.42);
      let rT = clamp(roughAa + anisoBias, 0.05, 0.95);
      let rB = clamp(roughAa - anisoBias * 0.75, 0.05, 0.95);
      D = ftGgxAnisoNoPi(dot(T, H), dot(B, H), ndh, rT, rB) * 0.3183099;
    }
    let G = (ndv / (ndv * (1.0 - k) + k)) * (ndl / (ndl * (1.0 - k) + k));
    specDirect = min((D * G * F) / max(4.0 * ndv * ndl, 0.001), vec3<f32>(10.0)) * multiScatterGain;
    if (pbrMode == 2u) {
      // 完整 CharlieD + Neubelt 可见度项 + 粗糙度能量衰减（同时覆盖太阳光与全部 60 盏 Tile 动态光！）
      let sheenCol = mix(vec3<f32>(0.75), baseCol, 0.45);
      let sheenStr = max(0.25, extraStr);
      specDirect += sheenCol * (ftCharlieD(roughAa, ndh) * ftCharlieV(ndv, ndl) * sheenStr * (0.45 + 0.55 * roughAa));
    }
  }
  let kD = (vec3<f32>(1.0) - F) * (1.0 - metal);
  var outLit = (kD * baseCol * 0.3183099 + specDirect) * lightCol * ndl;
  if (pbrMode == 4u) {
    // 对齐 WebGL2 PBR1 3-Layer 4S：Wrapped Lambert + 3-ALU 逆光透红散射（覆盖太阳光与动态点光）
    let sssStr = max(0.35, extraStr);
    let nlWrap = clamp((dot(n, L) + 0.36) / 1.36, 0.0, 1.0);
    let wrapDelta = max(0.0, nlWrap - ndl * 0.68);
    let backDot = clamp(dot(V, normalize(-L + n * 0.3)), 0.0, 1.0);
    let backTerm = pow(backDot, 3.0) * 0.55;
    outLit += baseCol * vec3<f32>(0.78, 0.32, 0.22) * (wrapDelta + backTerm) * sssStr * lightCol;
  }
  return outLit;
}
fn vmHashRgb(id : u32) -> vec3<f32> {
  var h : u32 = id * 747796405u + 2891336453u; h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u; h = (h >> 22u) ^ h;
  return mix(vec3<f32>(0.22), vec3<f32>(0.96), vec3<f32>(f32((h >> 16u) & 255u) / 255.0, f32((h >> 8u) & 255u) / 255.0, f32(h & 255u) / 255.0));
}
fn vmUvCheckerRgb(uv : vec2<f32>, cellsPerTile : f32) -> vec3<f32> {
  let g = uv * cellsPerTile; let cell = vec2<i32>(floor(g)); let sub = fract(g);
  let parity = ((cell.x + cell.y) & 1) != 0; let macroQ = ((cell.x >> 2) & 1) + (((cell.y >> 2) & 1) << 1);
  let tint = select(select(vec3<f32>(0.16, 0.36, 0.68), vec3<f32>(0.14, 0.50, 0.36), macroQ == 1), select(vec3<f32>(0.62, 0.38, 0.14), vec3<f32>(0.54, 0.20, 0.34), macroQ == 3), macroQ >= 2);
  let tileCol = select(tint * 0.42, mix(vec3<f32>(0.78), tint, 0.28), parity);
  return tileCol * (0.35 + 0.65 * smoothstep(0.03, 0.075, min(min(sub.x, 1.0 - sub.x), min(sub.y, 1.0 - sub.y))));
}
`;
