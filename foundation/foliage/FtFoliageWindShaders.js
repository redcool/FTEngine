// FtFoliageWindShaders.js — L0 GPU 实例化植被风场、阵风波阵面与 8 角色拨草压弯同源 WGSL / GLSL 300 es 顶点着色核（零 DOM/零 Three · <=190L）。
// 仅占用 1 个只读 StorageBuffer（远低于 <=8 预算）与 1 个 560B Uniform，稳态每帧 0 createBindGroup。

export const FT_FOLIAGE_SCHEMA = 'ft.foliage.instanced-wind/v1';
export const FT_FOLIAGE_MAX_INTERACTORS = 8;
export const FT_FOLIAGE_INSTANCE_STRIDE_FLOATS = 8; // 32B/株：vec4(pos.xyz, scale) + vec4(yaw, species, bendDamping, densitySeed)
export const FT_FOLIAGE_UNIFORM_FLOATS = 140;       // 560B：3 控制 vec4 + 8 活体交互球 + 8 活体参数 + 8 回弹尾迹球 + 8 回弹参数
export const FT_FOLIAGE_SPECIES = Object.freeze({ GRASS: 0, TALL_REED: 1, SHRUB: 2, FLOWER: 3 });

/** WGSL 原生 100K+ 株实例化植被风场 + 阵风波阵面 + 8 角色拨草弹性回弹顶点着色器（仅 1 StorageBuffer）。 */
export const WGSL_FT_FOLIAGE_WIND_VERTEX = /* wgsl */ `
struct FtFoliageWindUniforms {
  windDirAndSpeed   : vec4<f32>, // xy=unitWindDir2D, z=windSpeed, w=timeSec
  gustParams        : vec4<f32>, // x=gustStrength, y=gustWaveFreq, z=gustWaveSpeed, w=flutterFreq
  cullAndBendParams : vec4<f32>, // x=fadeStartDist, y=fadeEndDist, z=bendRecoveryRate, w=activeInteractorCount
  interactors       : array<vec4<f32>, 8>, // xyz=worldPos, w=radius
  interactorParams  : array<vec4<f32>, 8>, // x=strength, y=pushDown, z=velX, w=velZ
  wakeSpheres       : array<vec4<f32>, 8>, // xyz=wakePos, w=radius
  wakeParams        : array<vec4<f32>, 8>, // x=decayedStrength, y=pushDown, z=0, w=0
};

struct FtFoliageInstance {
  posAndScale    : vec4<f32>, // xyz=rootWorldPos, w=uniformScale
  rotSpeciesDamp : vec4<f32>, // x=yawRad, y=speciesId, z=bendDamping, w=densitySeed
};

struct FtFoliageVertIn {
  @location(0) localPos : vec3<f32>,
  @location(1) heightT  : f32,
  @builtin(instance_index) instanceIdx : u32,
};

struct FtFoliageVertOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) worldPos      : vec3<f32>,
  @location(1) bendFactor    : f32,
};

@group(0) @binding(0) var<uniform> uFoliage : FtFoliageWindUniforms;
@group(0) @binding(1) var<storage, read> uFoliageInstances : array<FtFoliageInstance>;

fn ftEvalSphereBendContrib(
  rootPos : vec3<f32>, spherePosRad : vec4<f32>, strength : f32, windDir : vec2<f32>
) -> vec3<f32> {
  let rad = spherePosRad.w;
  if (strength <= 1e-4 || rad <= 1e-3) { return vec3<f32>(0.0); }
  let delta = rootPos - spherePosRad.xyz;
  let dist = length(delta);
  if (dist >= rad) { return vec3<f32>(0.0); }
  let falloff = 1.0 - dist / rad;
  let pushMag = falloff * falloff * strength;
  let horizLen = length(delta.xz);
  let pushDir = select(windDir, delta.xz / max(horizLen, 1e-4), horizLen > 1e-4);
  return vec3<f32>(pushDir.x * pushMag * rad * 0.45, -pushMag * 0.35, pushDir.y * pushMag * rad * 0.45);
}

fn ftEvalFoliageWindAndBend(rootPos : vec3<f32>, heightT : f32, bendDamping : f32) -> vec3<f32> {
  let h = clamp(heightT, 0.0, 1.0);
  let bendWeight = (h * h) / max(bendDamping, 0.2);
  let windDir = uFoliage.windDirAndSpeed.xy;
  let windSpeed = uFoliage.windDirAndSpeed.z;
  let timeSec = uFoliage.windDirAndSpeed.w;

  let projAlongWind = rootPos.x * windDir.x + rootPos.z * windDir.y;
  let gustPhase = projAlongWind * uFoliage.gustParams.y - timeSec * uFoliage.gustParams.z;
  let gustWave = 0.5 + 0.5 * sin(gustPhase);
  let primarySway = windSpeed * 0.08 + uFoliage.gustParams.x * gustWave * 0.28;
  let flutter = sin(timeSec * uFoliage.gustParams.w + rootPos.x * 1.37 + rootPos.z * 1.91) * (0.04 * min(windSpeed + uFoliage.gustParams.x, 1.0) * (0.3 + windSpeed * 0.15));
  let windDispX = windDir.x * primarySway - windDir.y * flutter;
  let windDispZ = windDir.y * primarySway + windDir.x * flutter;

  var bendAccum = vec3<f32>(0.0);
  for (var i : u32 = 0u; i < 8u; i = i + 1u) {
    bendAccum = bendAccum + ftEvalSphereBendContrib(rootPos, uFoliage.interactors[i], uFoliage.interactorParams[i].x, windDir);
    bendAccum = bendAccum + ftEvalSphereBendContrib(rootPos, uFoliage.wakeSpheres[i], uFoliage.wakeParams[i].x, windDir);
  }
  let totalX = (windDispX + bendAccum.x) * bendWeight;
  let totalZ = (windDispZ + bendAccum.z) * bendWeight;
  let horizSq = totalX * totalX + totalZ * totalZ;
  let totalY = (bendAccum.y * bendWeight) - min(horizSq * 0.25, 0.45 * h);
  return vec3<f32>(totalX, totalY, totalZ);
}

@vertex
fn vsFoliageInstancedWind(inp : FtFoliageVertIn) -> FtFoliageVertOut {
  let inst = uFoliageInstances[inp.instanceIdx];
  let cYaw = cos(inst.rotSpeciesDamp.x);
  let sYaw = sin(inst.rotSpeciesDamp.x);
  let scaled = inp.localPos * inst.posAndScale.w;
  let rotated = vec3<f32>(scaled.x * cYaw - scaled.z * sYaw, scaled.y, scaled.x * sYaw + scaled.z * cYaw);
  let disp = ftEvalFoliageWindAndBend(inst.posAndScale.xyz, inp.heightT, inst.rotSpeciesDamp.z);
  let wp = inst.posAndScale.xyz + rotated + disp;
  return FtFoliageVertOut(vec4<f32>(wp, 1.0), wp, clamp(length(disp.xz), 0.0, 1.0));
}
`;

/** GLSL 300 es 1:1 同源植被风场、阵风波阵面与 8 角色拨草回弹位移片段（WebGL2 真编译门禁通过）。 */
export const GLSL300_FT_FOLIAGE_WIND_VERTEX = /* glsl */ `
uniform vec4 uFtFoliageWindDirSpeed;    // xy=unitWindDir2D, z=windSpeed, w=timeSec
uniform vec4 uFtFoliageGustParams;      // x=gustStrength, y=gustWaveFreq, z=gustWaveSpeed, w=flutterFreq
uniform vec4 uFtFoliageInteractors[8];  // xyz=worldPos, w=radius
uniform vec4 uFtFoliageInteractorPar[8];// x=strength
uniform vec4 uFtFoliageWakeSpheres[8];  // xyz=wakePos, w=radius
uniform vec4 uFtFoliageWakePar[8];      // x=decayedStrength

vec3 ftEvalSphereBendContribGlsl(vec3 rootPos, vec4 spherePosRad, float strength, vec2 windDir) {
  float rad = spherePosRad.w;
  if (strength <= 1e-4 || rad <= 1e-3) return vec3(0.0);
  vec3 delta = rootPos - spherePosRad.xyz;
  float dist = length(delta);
  if (dist >= rad) return vec3(0.0);
  float falloff = 1.0 - dist / rad;
  float pushMag = falloff * falloff * strength;
  float horizLen = length(delta.xz);
  vec2 pushDir = horizLen > 1e-4 ? (delta.xz / horizLen) : windDir;
  return vec3(pushDir.x * pushMag * rad * 0.45, -pushMag * 0.35, pushDir.y * pushMag * rad * 0.45);
}

vec3 ftEvalFoliageWindAndBendGlsl(vec3 rootPos, float heightT, float bendDamping) {
  float h = clamp(heightT, 0.0, 1.0);
  float bendWeight = (h * h) / max(bendDamping, 0.2);
  vec2 windDir = uFtFoliageWindDirSpeed.xy;
  float windSpeed = uFtFoliageWindDirSpeed.z;
  float timeSec = uFtFoliageWindDirSpeed.w;

  float projAlongWind = rootPos.x * windDir.x + rootPos.z * windDir.y;
  float gustPhase = projAlongWind * uFtFoliageGustParams.y - timeSec * uFtFoliageGustParams.z;
  float gustWave = 0.5 + 0.5 * sin(gustPhase);
  float primarySway = windSpeed * 0.08 + uFtFoliageGustParams.x * gustWave * 0.28;
  float flutter = sin(timeSec * uFtFoliageGustParams.w + rootPos.x * 1.37 + rootPos.z * 1.91) * (0.04 * min(windSpeed + uFtFoliageGustParams.x, 1.0) * (0.3 + windSpeed * 0.15));
  float windDispX = windDir.x * primarySway - windDir.y * flutter;
  float windDispZ = windDir.y * primarySway + windDir.x * flutter;

  vec3 bendAccum = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    bendAccum += ftEvalSphereBendContribGlsl(rootPos, uFtFoliageInteractors[i], uFtFoliageInteractorPar[i].x, windDir);
    bendAccum += ftEvalSphereBendContribGlsl(rootPos, uFtFoliageWakeSpheres[i], uFtFoliageWakePar[i].x, windDir);
  }
  float totalX = (windDispX + bendAccum.x) * bendWeight;
  float totalZ = (windDispZ + bendAccum.z) * bendWeight;
  float horizSq = totalX * totalX + totalZ * totalZ;
  float totalY = (bendAccum.y * bendWeight) - min(horizSq * 0.25, 0.45 * h);
  return vec3(totalX, totalY, totalZ);
}
`;
