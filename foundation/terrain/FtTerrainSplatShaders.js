// FtTerrainSplatShaders.js — L0 高度场四通道 Splat + 陡坡 Triplanar 同源 WGSL / GLSL 300 es 片段着色核（零 DOM/零 Three · <=180L）。
// 严格对齐 0 StorageBuffer 约束：仅使用 Uniform 与标准纹理采样，通过 audit:shaders WebGPU 原生与 WebGL2 实编译门禁。

export const FT_TERRAIN_SCHEMA = 'ft.terrain.clipmap-splat/v1';

/** 4 通道 Splat 语义（R=沙地 / G=岩石 / B=碎砾 / A=草地，兼容 Houdini 高度场导出）。 */
export const FT_TERRAIN_SPLAT_CHANNELS = Object.freeze(['sand', 'rock', 'gravel', 'grass']);

/** WGSL 原生 4 通道 Splat + 陡坡自动 Triplanar 防拉丝片段着色器（0 StorageBuffer）。 */
export const WGSL_FT_TERRAIN_SPLAT_TRIPLANAR = /* wgsl */ `
struct FtTerrainSplatUniforms {
  uvAndSlopeParams : vec4<f32>, // x=planarTileScale, y=triplanarTileScale, z=slopeStartCos, w=slopeEndCos
  sharpAndRough    : vec4<f32>, // x=triplanarSharpness, y=cliffRockLayerIdx, z=macroFadeDist, w=roughnessBias
  layerRoughness   : vec4<f32>, // r=sandRough, g=rockRough, b=gravelRough, a=grassRough
  sunDirAndInt     : vec4<f32>, // xyz=unitSunDir, w=sunIntensity
  sunColorAndAmb   : vec4<f32>, // rgb=sunColor, w=ambientStrength
};

struct FtTerrainFragIn {
  @location(0) worldPos    : vec3<f32>,
  @location(1) worldNormal : vec3<f32>,
  @location(2) splatUv     : vec2<f32>,
  @location(3) camDist     : f32,
};

@group(0) @binding(0) var<uniform> uTerrain : FtTerrainSplatUniforms;
@group(0) @binding(1) var uSplatMapTex : texture_2d<f32>;
@group(0) @binding(2) var uLayerAlbedoArr : texture_2d_array<f32>;
@group(0) @binding(3) var uTerrainSamp : sampler;

fn ftNormalizeSplat4(rawW : vec4<f32>) -> vec4<f32> {
  let clamped = max(rawW, vec4<f32>(0.0));
  let sum = clamped.x + clamped.y + clamped.z + clamped.w;
  if (sum <= 1e-5) { return vec4<f32>(1.0, 0.0, 0.0, 0.0); }
  return clamped / sum;
}

fn ftComputeTriplanarBlendWeights(worldNormal : vec3<f32>, sharpness : f32) -> vec3<f32> {
  let s = clamp(sharpness, 1.0, 16.0);
  let p = pow(max(abs(normalize(worldNormal)), vec3<f32>(1e-4)), vec3<f32>(s));
  return p / max(p.x + p.y + p.z, 1e-5);
}

fn ftComputeCliffTriplanarMask(normalY : f32, slopeStartCos : f32, slopeEndCos : f32) -> f32 {
  // normalY 越小表示坡度越陡；从 slopeStartCos 到 slopeEndCos 平滑切入 Triplanar 消除崖壁拉伸
  let lo = min(slopeStartCos, slopeEndCos);
  let hi = max(slopeStartCos, slopeEndCos);
  let span = max(hi - lo, 1e-4);
  let t = clamp((hi - clamp(normalY, 0.0, 1.0)) / span, 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

fn ftSampleTriplanarLayer(worldPos : vec3<f32>, triW : vec3<f32>, tileScale : f32, layerIdx : i32) -> vec3<f32> {
  let uvX = worldPos.zy * tileScale;
  let uvY = worldPos.xz * tileScale;
  let uvZ = worldPos.xy * tileScale;
  let colX = textureSample(uLayerAlbedoArr, uTerrainSamp, uvX, layerIdx).rgb;
  let colY = textureSample(uLayerAlbedoArr, uTerrainSamp, uvY, layerIdx).rgb;
  let colZ = textureSample(uLayerAlbedoArr, uTerrainSamp, uvZ, layerIdx).rgb;
  return colX * triW.x + colY * triW.y + colZ * triW.z;
}

@fragment
fn fsTerrainSplatTriplanar(inp : FtTerrainFragIn) -> @location(0) vec4<f32> {
  let wn = normalize(inp.worldNormal);
  let splatW = ftNormalizeSplat4(textureSample(uSplatMapTex, uTerrainSamp, inp.splatUv));
  let planarUv = inp.worldPos.xz * max(uTerrain.uvAndSlopeParams.x, 1e-4);
  let cSand = textureSample(uLayerAlbedoArr, uTerrainSamp, planarUv, 0).rgb;
  let cRockPlanar = textureSample(uLayerAlbedoArr, uTerrainSamp, planarUv, 1).rgb;
  let cGravel = textureSample(uLayerAlbedoArr, uTerrainSamp, planarUv, 2).rgb;
  let cGrass = textureSample(uLayerAlbedoArr, uTerrainSamp, planarUv, 3).rgb;
  let planarAlbedo = cSand * splatW.x + cRockPlanar * splatW.y + cGravel * splatW.z + cGrass * splatW.w;

  let cliffMask = ftComputeCliffTriplanarMask(wn.y, uTerrain.uvAndSlopeParams.z, uTerrain.uvAndSlopeParams.w);
  let triW = ftComputeTriplanarBlendWeights(wn, uTerrain.sharpAndRough.x);
  let cliffLayer = clamp(i32(uTerrain.sharpAndRough.y), 0, 3);
  let cliffAlbedo = ftSampleTriplanarLayer(inp.worldPos, triW, max(uTerrain.uvAndSlopeParams.y, 1e-4), cliffLayer);
  let albedo = mix(planarAlbedo, cliffAlbedo, cliffMask);

  let roughPlanar = dot(splatW, uTerrain.layerRoughness);
  let rough = clamp(mix(roughPlanar, uTerrain.layerRoughness.y, cliffMask) + uTerrain.sharpAndRough.w, 0.04, 1.0);
  let sunDir = normalize(uTerrain.sunDirAndInt.xyz);
  let ndl = max(dot(wn, sunDir), 0.0);
  let lit = albedo * (uTerrain.sunColorAndAmb.rgb * (ndl * uTerrain.sunDirAndInt.w) + vec3<f32>(uTerrain.sunColorAndAmb.w));
  return vec4<f32>(lit, rough);
}
`;

/** GLSL 300 es 1:1 同源 4 通道 Splat + 陡坡 Triplanar 着色函数片段（WebGL2 真编译门禁通过）。 */
export const GLSL300_FT_TERRAIN_SPLAT_TRIPLANAR = /* glsl */ `
vec4 ftNormalizeSplat4(vec4 rawW) {
  vec4 clamped = max(rawW, vec4(0.0));
  float sum = clamped.x + clamped.y + clamped.z + clamped.w;
  if (sum <= 1e-5) return vec4(1.0, 0.0, 0.0, 0.0);
  return clamped / sum;
}

vec3 ftComputeTriplanarBlendWeights(vec3 worldNormal, float sharpness) {
  float s = clamp(sharpness, 1.0, 16.0);
  vec3 p = pow(max(abs(normalize(worldNormal)), vec3(1e-4)), vec3(s));
  return p / max(p.x + p.y + p.z, 1e-5);
}

float ftComputeCliffTriplanarMask(float normalY, float slopeStartCos, float slopeEndCos) {
  float lo = min(slopeStartCos, slopeEndCos);
  float hi = max(slopeStartCos, slopeEndCos);
  float span = max(hi - lo, 1e-4);
  float t = clamp((hi - clamp(normalY, 0.0, 1.0)) / span, 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

vec3 ftEvalTerrainSplat4TriplanarGlsl(
  vec4 rawSplat, vec3 worldNormal,
  vec3 sandCol, vec3 rockPlanarCol, vec3 gravelCol, vec3 grassCol,
  vec3 cliffTriplanarCol, float slopeStartCos, float slopeEndCos
) {
  vec4 splatW = ftNormalizeSplat4(rawSplat);
  vec3 planarAlbedo = sandCol * splatW.x + rockPlanarCol * splatW.y + gravelCol * splatW.z + grassCol * splatW.w;
  float cliffMask = ftComputeCliffTriplanarMask(normalize(worldNormal).y, slopeStartCos, slopeEndCos);
  return mix(planarAlbedo, cliffTriplanarCol, cliffMask);
}
`;
