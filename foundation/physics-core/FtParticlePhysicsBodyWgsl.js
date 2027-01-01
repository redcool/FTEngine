// FtParticlePhysicsBodyWgsl.js — L0 统一粒子刚体(Shape-Matching 3×3极分解)与体积保持柔体原生 WGSL Compute 核（零 DOM/Three/跨模块 · <=220L · 8/8 StorageBuffers）。

export const FT_PARTICLE_BODY_TYPES = Object.freeze({
  RIGID_SHAPE_MATCHING: 1,
  SOFT_VOLUME: 2,
});
export const FT_PARTICLE_MAX_BODIES = 64;
export const FT_PARTICLE_BODY_STRIDE_FLOATS = 16; // 每体 4×vec4<f32> = 64 B，16B 对齐
export const FT_PARTICLE_EXTENDED_STORAGE_BUFFER_COUNT = 8; // posInvMass/prevPosRadius/velDamping/metaPhase/distanceLinks/posScratch/bodyRestAndMeta/bodyStateData，严守 <= 8

/**
 * 原生 WGSL Compute 刚体+柔体求解核（单线程负责单刚体/柔体不相交连续区间，零数据竞争，与主 XPBD 共享同 1 个缓存 BindGroup）：
 *   - bodyType == 1: Shape-Matching 粒子刚体（质量加权质心 + 3×3 协方差 + 5 轮 Müller 四元数极分解 + 刚度投影）
 *   - bodyType == 2: 体积保持柔体（质心径向膨胀/压缩恢复，抗大变形塌陷零反转）
 */
export const WGSL_FT_PARTICLE_BODY_SOLVE_COMPUTE = /* wgsl */ `
struct FtBodySimUniforms {
  gravityAndDt      : vec4<f32>,
  windAndDrag       : vec4<f32>,
  boundsAndFriction : vec4<f32>,
  countsAndTime     : vec4<f32>,
  waterParams0      : vec4<f32>,
  waterParams1      : vec4<f32>,
  waterParams2      : vec4<f32>,
  capsules          : array<vec4<f32>, 16>,
};

@group(0) @binding(0) var<uniform> uSim : FtBodySimUniforms;
@group(0) @binding(6) var<storage, read_write> posScratch : array<vec4<f32>>;
@group(0) @binding(7) var<storage, read> bodyRestAndMeta : array<vec4<f32>>;
@group(0) @binding(8) var<storage, read_write> bodyStateData : array<vec4<f32>>;

fn ftQuatToMat3Rows(q : vec4<f32>) -> mat3x3<f32> {
  let xx = q.x * q.x; let yy = q.y * q.y; let zz = q.z * q.z;
  let xy = q.x * q.y; let xz = q.x * q.z; let yz = q.y * q.z;
  let wx = q.w * q.x; let wy = q.w * q.y; let wz = q.w * q.z;
  return mat3x3<f32>(
    vec3<f32>(1.0 - 2.0 * (yy + zz), 2.0 * (xy - wz), 2.0 * (xz + wy)),
    vec3<f32>(2.0 * (xy + wz), 1.0 - 2.0 * (xx + zz), 2.0 * (yz - wx)),
    vec3<f32>(2.0 * (xz - wy), 2.0 * (yz + wx), 1.0 - 2.0 * (xx + yy))
  );
}

fn ftExtractRotationQuat(aRow0 : vec3<f32>, aRow1 : vec3<f32>, aRow2 : vec3<f32>, qInit : vec4<f32>) -> vec4<f32> {
  var q = qInit;
  for (var iter : u32 = 0u; iter < 5u; iter = iter + 1u) {
    let rRows = ftQuatToMat3Rows(q);
    let rCol0 = vec3<f32>(rRows[0].x, rRows[1].x, rRows[2].x);
    let rCol1 = vec3<f32>(rRows[0].y, rRows[1].y, rRows[2].y);
    let rCol2 = vec3<f32>(rRows[0].z, rRows[1].z, rRows[2].z);
    let aCol0 = vec3<f32>(aRow0.x, aRow1.x, aRow2.x);
    let aCol1 = vec3<f32>(aRow0.y, aRow1.y, aRow2.y);
    let aCol2 = vec3<f32>(aRow0.z, aRow1.z, aRow2.z);
    let num = cross(rCol0, aCol0) + cross(rCol1, aCol1) + cross(rCol2, aCol2);
    let denom = abs(dot(rCol0, aCol0) + dot(rCol1, aCol1) + dot(rCol2, aCol2)) + 1e-6;
    let omega = num / denom;
    let w = length(omega);
    if (w < 1e-6) { break; }
    let halfAng = w * 0.5;
    let dq = vec4<f32>(omega * (sin(halfAng) / w), cos(halfAng));
    let nx = dq.w * q.x + dq.x * q.w + dq.y * q.z - dq.z * q.y;
    let ny = dq.w * q.y - dq.x * q.z + dq.y * q.w + dq.z * q.x;
    let nz = dq.w * q.z + dq.x * q.y - dq.y * q.x + dq.z * q.w;
    let nw = dq.w * q.w - dq.x * q.x - dq.y * q.y - dq.z * q.z;
    let nextQ = vec4<f32>(nx, ny, nz, nw);
    q = nextQ / max(length(nextQ), 1e-6);
  }
  return q;
}

@compute @workgroup_size(64, 1, 1)
fn csSolveRigidAndSoftBodies(@builtin(global_invocation_id) gid : vec3<u32>) {
  let bIdx = gid.x;
  let bodyCount = u32(max(0.0, uSim.waterParams2.y));
  if (bIdx >= bodyCount) { return; }

  let base = bIdx * 4u;
  let header = bodyStateData[base];
  let startIdx = u32(max(0.0, header.x));
  let count = u32(max(0.0, header.y));
  let bodyType = u32(max(0.0, header.z));
  let stiffness = clamp(header.w, 0.01, 1.0);
  if (count < 3u) { return; }

  var com = vec3<f32>(0.0, 0.0, 0.0);
  var totalMass = 0.0;
  for (var k : u32 = 0u; k < count; k = k + 1u) {
    let pm = posScratch[startIdx + k];
    let m = select(1.0, 1.0 / pm.w, pm.w > 1e-6);
    com = com + pm.xyz * m;
    totalMass = totalMass + m;
  }
  if (totalMass <= 1e-6) { return; }
  com = com / totalMass;
  bodyStateData[base + 1u] = vec4<f32>(com, totalMass);

  if (bodyType == 1u) {
    var aRow0 = vec3<f32>(0.0, 0.0, 0.0);
    var aRow1 = vec3<f32>(0.0, 0.0, 0.0);
    var aRow2 = vec3<f32>(0.0, 0.0, 0.0);
    for (var k : u32 = 0u; k < count; k = k + 1u) {
      let pm = posScratch[startIdx + k];
      let m = select(1.0, 1.0 / pm.w, pm.w > 1e-6);
      let pRel = pm.xyz - com;
      let qRest = bodyRestAndMeta[startIdx + k].xyz;
      aRow0 = aRow0 + qRest * (m * pRel.x);
      aRow1 = aRow1 + qRest * (m * pRel.y);
      aRow2 = aRow2 + qRest * (m * pRel.z);
    }
    let nextQ = ftExtractRotationQuat(aRow0, aRow1, aRow2, bodyStateData[base + 2u]);
    bodyStateData[base + 2u] = nextQ;
    let rRows = ftQuatToMat3Rows(nextQ);
    for (var k : u32 = 0u; k < count; k = k + 1u) {
      let pm = posScratch[startIdx + k];
      if (pm.w <= 0.0) { continue; }
      let qRest = bodyRestAndMeta[startIdx + k].xyz;
      let goal = com + vec3<f32>(dot(rRows[0], qRest), dot(rRows[1], qRest), dot(rRows[2], qRest));
      posScratch[startIdx + k] = vec4<f32>(pm.xyz + (goal - pm.xyz) * stiffness, pm.w);
    }
  } else if (bodyType == 2u) {
    let volInfo = bodyStateData[base + 3u];
    let restRadiusSum = max(1e-4, volInfo.x);
    let volStiff = clamp(volInfo.y, 0.0, 1.0);
    var curRadiusSum = 0.0;
    for (var k : u32 = 0u; k < count; k = k + 1u) {
      curRadiusSum = curRadiusSum + length(posScratch[startIdx + k].xyz - com);
    }
    let volErr = clamp((restRadiusSum - curRadiusSum) / max(curRadiusSum, 1e-4), -0.5, 1.5);
    bodyStateData[base + 3u] = vec4<f32>(restRadiusSum, volStiff, curRadiusSum / restRadiusSum, volInfo.w);
    for (var k : u32 = 0u; k < count; k = k + 1u) {
      let pm = posScratch[startIdx + k];
      if (pm.w <= 0.0) { continue; }
      let rel = pm.xyz - com;
      let dist = length(rel);
      let restR = max(0.02, bodyRestAndMeta[startIdx + k].w);
      let dir = select(normalize(bodyRestAndMeta[startIdx + k].xyz + vec3<f32>(0.0, 1e-4, 0.0)), rel / max(dist, 1e-5), dist > 1e-5);
      posScratch[startIdx + k] = vec4<f32>(pm.xyz + dir * (volErr * restR * volStiff), pm.w);
    }
  }
}
`;
