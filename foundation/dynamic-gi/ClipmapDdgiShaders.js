// ClipmapDdgiShaders.js — 决策 #134 Clipmap DDGI 6×6+1px 标准八面体镜像 Gutter 边框与 3 级联平滑交叉过渡 WGSL 核（L0 · <=240L）。
// 严守 0 Storage Buffer、workgroupBarrier() 统一控制流与标准 texel-center [1.0/8, 7.0/8] 采样区间（36/36 无重复方向 + 0 跨探针渗色）。

export const WGSL_CLIPMAP_DDGI_SAMPLE_HELPER = /* wgsl */ `
fn ftDdgiOctEncode(dirIn : vec3<f32>) -> vec2<f32> {
  let d = normalize(dirIn);
  let invL1 = 1.0 / max(1e-5, abs(d.x) + abs(d.y) + abs(d.z));
  var p = d.xy * invL1;
  if (d.z < 0.0) {
    let sx = select(-1.0, 1.0, p.x >= 0.0);
    let sy = select(-1.0, 1.0, p.y >= 0.0);
    p = vec2<f32>((1.0 - abs(p.y)) * sx, (1.0 - abs(p.x)) * sy);
  }
  return clamp(p * 0.5 + vec2<f32>(0.5), vec2<f32>(0.0), vec2<f32>(1.0));
}

/** 标准 NVIDIA DDGI 映射至 8×8 探针格内部 6×6 区间 [1.0/8, 7.0/8]（配合 (lid-0.5)/6 纹素中心 + 1px 镜像 Gutter 实现无缝八面体折边插值且 0 跨探针渗色）。 */
fn ftDdgiProbeCellUv(pxIdx : i32, pyIdx : i32, octUv : vec2<f32>, atlasGrid : vec2<f32>) -> vec2<f32> {
  let innerOffset = vec2<f32>(1.0 / 8.0) + clamp(octUv, vec2<f32>(0.0), vec2<f32>(1.0)) * (6.0 / 8.0);
  return (vec2<f32>(f32(pxIdx), f32(pyIdx)) + innerOffset) / max(atlasGrid, vec2<f32>(1.0));
}

fn ftDdgiChebyshevWeight(distToProbe : f32, meanAndMeanSq : vec2<f32>, spacing : f32) -> f32 {
  if (distToProbe <= meanAndMeanSq.x) { return 1.0; }
  let minVar = max(0.14, spacing * spacing * 0.24);
  let variance = max(minVar, meanAndMeanSq.y - meanAndMeanSq.x * meanAndMeanSq.x);
  let diff = distToProbe - meanAndMeanSq.x;
  let cheb = variance / (variance + diff * diff);
  return clamp(cheb * cheb * cheb, 0.16, 1.0);
}

fn ftSampleDdgiCascade(
  irrTex : texture_2d_array<f32>,
  depthTex : texture_2d_array<f32>,
  atlasSamp : sampler,
  cascadeIdx : i32,
  worldPos : vec3<f32>,
  normal : vec3<f32>,
  viewDir : vec3<f32>,
  gridOrigin : vec3<f32>,
  spacing : f32,
  dims : vec3<i32>
) -> vec4<f32> {
  let biasPos = worldPos + (normal * 0.14 + viewDir * 0.05) * spacing;
  let rel = (biasPos - gridOrigin) / max(spacing, 0.1);
  let maxCoord = vec3<f32>(f32(dims.x - 1), f32(dims.y - 1), f32(dims.z - 1));
  if (rel.x < 0.0 || rel.y < 0.0 || rel.z < 0.0 || rel.x > maxCoord.x || rel.y > maxCoord.y || rel.z > maxCoord.z) {
    return vec4<f32>(0.0);
  }
  let baseCell = clamp(vec3<i32>(floor(rel)), vec3<i32>(0), dims - vec3<i32>(2));
  let alpha = clamp(rel - vec3<f32>(baseCell), vec3<f32>(0.0), vec3<f32>(1.0));
  let octUv = ftDdgiOctEncode(normal);
  let atlasGrid = vec2<f32>(f32(max(1, dims.x * dims.z)), f32(max(1, dims.y)));
  var sumIrr = vec3<f32>(0.0);
  var sumW : f32 = 0.0;

  for (var i : i32 = 0; i < 8; i = i + 1) {
    let off = vec3<i32>(i & 1, (i >> 1) & 1, (i >> 2) & 1);
    let pCoord = baseCell + off;
    let pPos = gridOrigin + vec3<f32>(pCoord) * spacing;
    let toProbe = pPos - biasPos;
    let dist = max(0.001, length(toProbe));
    let dirToProbe = toProbe / dist;
    let triW = mix(1.0 - alpha.x, alpha.x, f32(off.x))
      * mix(1.0 - alpha.y, alpha.y, f32(off.y))
      * mix(1.0 - alpha.z, alpha.z, f32(off.z));
    // C∞ 连续包裹反面权重（消除 dot=0 导数折点引起的斜坡晶格条带）
    let smoothBackface = pow(clamp(dot(dirToProbe, normal) * 0.5 + 0.5, 0.0, 1.0), 2.0) + 0.2;
    let pxIdx = pCoord.z * dims.x + pCoord.x;
    let pyIdx = pCoord.y;
    let cellUv = ftDdgiProbeCellUv(pxIdx, pyIdx, octUv, atlasGrid);
    let visUv = ftDdgiProbeCellUv(pxIdx, pyIdx, ftDdgiOctEncode(-dirToProbe), atlasGrid);
    let meanDepth = textureSampleLevel(depthTex, atlasSamp, visUv, cascadeIdx, 0.0).rg;
    let visW = ftDdgiChebyshevWeight(dist, meanDepth, spacing);
    let w = max(1e-5, triW * smoothBackface * visW);
    sumIrr += textureSampleLevel(irrTex, atlasSamp, cellUv, cascadeIdx, 0.0).rgb * w;
    sumW += w;
  }
  let edgeDist = min(min(min(rel.x, maxCoord.x - rel.x), min(rel.y, maxCoord.y - rel.y)), min(rel.z, maxCoord.z - rel.z));
  let coverage = smoothstep(0.0, 1.85, edgeDist);
  return vec4<f32>(sumIrr / max(sumW, 1e-4), coverage);
}

/** 3 级联（Cascade 2 → 1 → 0）重叠区 smoothstep 无缝交叉淡入淡出，彻底消灭级联硬切台阶。 */
fn ftSampleClipmapDdgi3Cascades(
  irrTex : texture_2d_array<f32>,
  depthTex : texture_2d_array<f32>,
  atlasSamp : sampler,
  worldPos : vec3<f32>,
  normal : vec3<f32>,
  viewDir : vec3<f32>,
  c0OrigSpace : vec4<f32>,
  c1OrigSpace : vec4<f32>,
  c2OrigSpace : vec4<f32>,
  dims : vec3<i32>
) -> vec4<f32> {
  let d2 = ftSampleDdgiCascade(irrTex, depthTex, atlasSamp, 2, worldPos, normal, viewDir, c2OrigSpace.xyz, c2OrigSpace.w, dims);
  let d1 = ftSampleDdgiCascade(irrTex, depthTex, atlasSamp, 1, worldPos, normal, viewDir, c1OrigSpace.xyz, c1OrigSpace.w, dims);
  let d0 = ftSampleDdgiCascade(irrTex, depthTex, atlasSamp, 0, worldPos, normal, viewDir, c0OrigSpace.xyz, c0OrigSpace.w, dims);
  let a0 = smoothstep(0.0, 1.0, d0.a);
  let a1 = (1.0 - a0) * smoothstep(0.0, 1.0, d1.a);
  let a2 = (1.0 - a0 - a1) * smoothstep(0.0, 1.0, d2.a);
  let cov = clamp(a0 + a1 + a2, 0.0, 1.0);
  if (cov <= 1e-5) { return vec4<f32>(0.0); }
  let col = (d0.rgb * a0 + d1.rgb * a1 + d2.rgb * a2) / cov;
  return vec4<f32>(col, cov);
}

fn ftCombineShAndDdgi(shIrr : vec3<f32>, ddgiRes : vec4<f32>, giIntensity : f32, blendMode : u32) -> vec3<f32> {
  let cov = clamp(ddgiRes.a, 0.0, 1.0);
  if (cov <= 0.001 || giIntensity <= 0.001) { return shIrr; }
  if (blendMode == 0u) {
    let bounceDelta = max(ddgiRes.rgb - shIrr * 0.55, vec3<f32>(0.0));
    return shIrr + bounceDelta * (cov * giIntensity);
  }
  return mix(shIrr, ddgiRes.rgb * giIntensity, cov);
}
`;

/** 独立 Clipmap DDGI 探针更新 Compute：每个 8×8 Workgroup 更新 1 颗探针（内部 6×6 + workgroupBarrier 填充 1px 八面体折叠镜像 Gutter）。 */
export const WGSL_CLIPMAP_DDGI_UPDATE_COMPUTE = /* wgsl */ `
struct DdgiUpdateUniforms {
  cascadeOriginAndSpacing : vec4<f32>,
  dimsAndCascade : vec4<u32>,
  sunDirAndInt : vec4<f32>,
  sunColorAndHyst : vec4<f32>,
  skyAndGroundBounce : vec4<f32>,
  skyZenithAndBounce : vec4<f32>,
};

@group(0) @binding(0) var<uniform> uDdgi : DdgiUpdateUniforms;
@group(0) @binding(1) var prevIrrTex : texture_2d_array<f32>;
@group(0) @binding(2) var nextIrrOut : texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(3) var nextDepthOut : texture_storage_2d_array<rgba16float, write>;

var<workgroup> wgProbeIrr : array<vec3<f32>, 64>;
var<workgroup> wgProbeDepth : array<vec2<f32>, 64>;

fn ddgiOctDecode(uv : vec2<f32>) -> vec3<f32> {
  let p = uv * 2.0 - vec2<f32>(1.0);
  var v = vec3<f32>(p.x, p.y, 1.0 - abs(p.x) - abs(p.y));
  if (v.z < 0.0) {
    let sx = select(-1.0, 1.0, v.x >= 0.0);
    let sy = select(-1.0, 1.0, v.y >= 0.0);
    v = vec3<f32>((1.0 - abs(v.y)) * sx, (1.0 - abs(v.x)) * sy, v.z);
  }
  return normalize(v);
}

fn resolveOctGutterSrc(lx : u32, ly : u32) -> vec2<u32> {
  if (lx >= 1u && lx <= 6u && ly >= 1u && ly <= 6u) { return vec2<u32>(lx, ly); }
  if (lx == 0u && ly == 0u) { return vec2<u32>(6u, 6u); }
  if (lx == 7u && ly == 0u) { return vec2<u32>(1u, 6u); }
  if (lx == 0u && ly == 7u) { return vec2<u32>(6u, 1u); }
  if (lx == 7u && ly == 7u) { return vec2<u32>(1u, 1u); }
  if (ly == 0u) { return vec2<u32>(7u - lx, 1u); }
  if (ly == 7u) { return vec2<u32>(7u - lx, 6u); }
  if (lx == 0u) { return vec2<u32>(1u, 7u - ly); }
  return vec2<u32>(6u, 7u - ly);
}

@compute @workgroup_size(8, 8, 1)
fn main(
  @builtin(global_invocation_id) gid : vec3<u32>,
  @builtin(local_invocation_id) lid : vec3<u32>,
  @builtin(workgroup_id) wid : vec3<u32>
) {
  let dimOut = textureDimensions(nextIrrOut);
  let inBounds = gid.x < dimOut.x && gid.y < dimOut.y;
  let cIdx = i32(uDdgi.dimsAndCascade.w);
  let dimsX = max(1u, uDdgi.dimsAndCascade.x);
  let pX = wid.x % dimsX;
  let pZ = wid.x / dimsX;
  let pY = wid.y;
  let spacing = uDdgi.cascadeOriginAndSpacing.w;
  let probePos = uDdgi.cascadeOriginAndSpacing.xyz + vec3<f32>(f32(pX), f32(pY), f32(pZ)) * spacing;

  let lIdx = lid.y * 8u + lid.x;
  if (lid.x >= 1u && lid.x <= 6u && lid.y >= 1u && lid.y <= 6u) {
    let innerUv = (vec2<f32>(f32(lid.x), f32(lid.y)) - vec2<f32>(0.5)) / 6.0;
    let dir = ddgiOctDecode(innerUv);
    let sunDir = normalize(uDdgi.sunDirAndInt.xyz);
    let skyVis = smoothstep(-0.22, 0.58, dir.y);
    let skyRad = uDdgi.skyZenithAndBounce.rgb * (0.45 + 0.55 * max(sunDir.y, 0.1));
    let groundNdl = max(sunDir.y, 0.08);
    let groundBounce = uDdgi.skyAndGroundBounce.rgb * uDdgi.sunColorAndHyst.rgb
      * (uDdgi.sunDirAndInt.w * groundNdl * 0.24 * uDdgi.skyZenithAndBounce.w);
    let heightAtten = exp(-max(0.0, probePos.y - uDdgi.skyAndGroundBounce.w) * 0.038);
    let curIrr = mix(groundBounce * heightAtten, skyRad, skyVis);
    let safePx = clamp(vec2<i32>(i32(gid.x), i32(gid.y)), vec2<i32>(0), vec2<i32>(i32(dimOut.x) - 1, i32(dimOut.y) - 1));
    let prevIrr = textureLoad(prevIrrTex, safePx, cIdx, 0).rgb;
    let hyst = clamp(uDdgi.sunColorAndHyst.w, 0.0, 0.98);
    wgProbeIrr[lIdx] = mix(curIrr, prevIrr, hyst);
    let approxHitDist = select(
      clamp((probePos.y - uDdgi.skyAndGroundBounce.w) / max(0.15, -dir.y), 0.25, spacing * 2.5),
      spacing * 2.5,
      dir.y >= -0.05
    );
    wgProbeDepth[lIdx] = vec2<f32>(approxHitDist, approxHitDist * approxHitDist);
  }
  workgroupBarrier();

  if (inBounds) {
    let src = resolveOctGutterSrc(lid.x, lid.y);
    let sIdx = src.y * 8u + src.x;
    let outIrr = wgProbeIrr[sIdx];
    let outDep = wgProbeDepth[sIdx];
    let outPx = vec2<i32>(i32(gid.x), i32(gid.y));
    textureStore(nextIrrOut, outPx, cIdx, vec4<f32>(outIrr, 1.0));
    textureStore(nextDepthOut, outPx, cIdx, vec4<f32>(outDep.x, outDep.y, 0.0, 1.0));
  }
}
`;
