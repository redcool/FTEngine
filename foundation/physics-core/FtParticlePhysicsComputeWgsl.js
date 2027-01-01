// FtParticlePhysicsComputeWgsl.js — L0 统一粒子物理 XPBD 原生 WGSL Compute 着色核与稳态 0-BindGroup 调度器（零 DOM/Three/跨模块 import · <=240L · 6 StorageBuffers <=8）。

export const FT_PARTICLE_PHYSICS_WORKGROUP_SIZE = 64;
export const FT_PARTICLE_PHYSICS_STORAGE_BUFFER_COUNT = 6; // posInvMass/prevPosRadius/velDamping/metaPhase/distanceLinks/posScratch，严守 <= 8
export const FT_PARTICLE_PHYSICS_MAX_CAPSULES = 8;
export const FT_PARTICLE_PHYSICS_UNIFORM_FLOATS = 80;      // 320 B (4×vec4 参数 + 16×vec4 胶囊，16B 对齐)

/** 统一粒子物理 XPBD 原生 WGSL Compute 着色模块（3 阶段单 BindGroup 零竞争：预测碰撞 / Jacobi 距离约束 / 速度摩擦回写）。 */
export const WGSL_FT_PARTICLE_PHYSICS_XPBD_COMPUTE = /* wgsl */ `
struct FtParticleSimUniforms {
  gravityAndDt      : vec4<f32>,
  windAndDrag       : vec4<f32>,
  boundsAndFriction : vec4<f32>,
  countsAndTime     : vec4<f32>,
  capsules          : array<vec4<f32>, 16>,
};

@group(0) @binding(0) var<uniform> uSim : FtParticleSimUniforms;
@group(0) @binding(1) var<storage, read_write> posInvMass : array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> prevPosRadius : array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> velDamping : array<vec4<f32>>;
@group(0) @binding(4) var<storage, read> metaPhase : array<vec4<u32>>;
@group(0) @binding(5) var<storage, read> distanceLinks : array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> posScratch : array<vec4<f32>>;

fn ftProjectBoundsAndCapsules(posIn : vec3<f32>, radius : f32) -> vec3<f32> {
  var p = posIn;
  let minY = uSim.boundsAndFriction.x + radius;
  if (p.y < minY) { p.y = minY; }
  let maxR = uSim.boundsAndFriction.w;
  if (maxR > 0.0) {
    let limitR = max(radius, maxR - radius);
    let xzLen = length(p.xz);
    if (xzLen > limitR && xzLen > 1e-6) {
      let scale = limitR / xzLen;
      p.x = p.x * scale; p.z = p.z * scale;
    }
  }
  let capCount = min(8u, u32(max(0.0, uSim.countsAndTime.y)));
  for (var c : u32 = 0u; c < capCount; c = c + 1u) {
    let capA = uSim.capsules[c * 2u];
    let capB = uSim.capsules[c * 2u + 1u];
    if (capB.w < 0.5) { continue; }
    let ab = capB.xyz - capA.xyz;
    let abLenSq = dot(ab, ab);
    var t = 0.0;
    if (abLenSq > 1e-8) { t = clamp(dot(p - capA.xyz, ab) / abLenSq, 0.0, 1.0); }
    let closest = capA.xyz + ab * t;
    let diff = p - closest;
    let dist = length(diff);
    let minDist = radius + max(0.01, capA.w);
    if (dist < minDist) { p = closest + select(vec3<f32>(0.0, minDist, 0.0), (diff / max(dist, 1e-6)) * minDist, dist > 1e-6); }
  }
  return p;
}

@compute @workgroup_size(64, 1, 1)
fn csPredictAndCollide(@builtin(global_invocation_id) gid : vec3<u32>) {
  let idx = gid.x;
  let count = u32(max(0.0, uSim.countsAndTime.x));
  if (idx >= count) { return; }
  let pm = posInvMass[idx]; let pr = prevPosRadius[idx]; let particleMeta = metaPhase[idx];
  if (pm.w <= 0.0 || (particleMeta.x & 1u) == 0u || (particleMeta.x & 2u) != 0u) {
    prevPosRadius[idx] = vec4<f32>(pm.xyz, pr.w); posScratch[idx] = pm; return;
  }
  let dt = max(1e-5, uSim.gravityAndDt.w); let radius = max(0.01, pr.w); let vd = velDamping[idx];
  let acc = uSim.gravityAndDt.xyz + uSim.windAndDrag.xyz * pm.w;
  let predVel = (vd.xyz + acc * dt) * max(0.0, 1.0 - max(0.0, uSim.windAndDrag.w) * dt);
  let predPos = ftProjectBoundsAndCapsules(pm.xyz + predVel * dt, radius);
  prevPosRadius[idx] = vec4<f32>(pm.xyz, radius);
  posInvMass[idx] = vec4<f32>(predPos, pm.w); posScratch[idx] = vec4<f32>(predPos, pm.w);
}

@compute @workgroup_size(64, 1, 1)
fn csSolveDistanceJacobi(@builtin(global_invocation_id) gid : vec3<u32>) {
  let idx = gid.x;
  let count = u32(max(0.0, uSim.countsAndTime.x));
  if (idx >= count) { return; }
  let pm = posInvMass[idx]; let particleMeta = metaPhase[idx];
  if (pm.w <= 0.0 || (particleMeta.x & 1u) == 0u || (particleMeta.x & 2u) != 0u || particleMeta.w == 0u) { posScratch[idx] = pm; return; }
  let dt = max(1e-5, uSim.gravityAndDt.w); let invDtSq = 1.0 / (dt * dt);
  var deltaPos = vec3<f32>(0.0, 0.0, 0.0);
  for (var k : u32 = 0u; k < particleMeta.w; k = k + 1u) {
    let link = distanceLinks[particleMeta.z + k];
    let otherIdx = u32(max(0.0, link.x));
    if (otherIdx >= count) { continue; }
    let otherPm = posInvMass[otherIdx]; let wSum = pm.w + otherPm.w;
    if (wSum <= 1e-8) { continue; }
    let diff = pm.xyz - otherPm.xyz; let dist = length(diff);
    if (dist <= 1e-6) { continue; }
    let lambda = -(dist - link.y) / (wSum + max(0.0, link.z) * invDtSq);
    deltaPos = deltaPos + (diff / dist) * (lambda * pm.w * link.w);
  }
  posScratch[idx] = vec4<f32>(pm.xyz + deltaPos, pm.w);
}

@compute @workgroup_size(64, 1, 1)
fn csUpdateVelocityAndDamping(@builtin(global_invocation_id) gid : vec3<u32>) {
  let idx = gid.x;
  let count = u32(max(0.0, uSim.countsAndTime.x));
  if (idx >= count) { return; }
  let pm = posScratch[idx]; let pr = prevPosRadius[idx]; let particleMeta = metaPhase[idx];
  if (pm.w <= 0.0 || (particleMeta.x & 1u) == 0u || (particleMeta.x & 2u) != 0u) { posInvMass[idx] = pm; return; }
  let dt = max(1e-5, uSim.gravityAndDt.w); let radius = max(0.01, pr.w);
  let pFinal = ftProjectBoundsAndCapsules(pm.xyz, radius);
  var vel = (pFinal - pr.xyz) / dt;
  if (pFinal.y <= uSim.boundsAndFriction.x + radius + 1e-4) {
    let tangScale = 1.0 - clamp(uSim.boundsAndFriction.y, 0.0, 0.98);
    vel.x = vel.x * tangScale; vel.z = vel.z * tangScale;
    if (vel.y < 0.0) { vel.y = -vel.y * clamp(uSim.boundsAndFriction.z, 0.0, 0.95); }
  }
  let vd = velDamping[idx];
  vel = vel * max(0.0, 1.0 - max(0.0, vd.w) * dt);
  posInvMass[idx] = vec4<f32>(pFinal, pm.w);
  velDamping[idx] = vec4<f32>(vel, vd.w);
}
`;

/** 将步进参数与最多 8 枚胶囊零 GC 打包进 80×f32 (320 B) Uniform 缓冲。 */
export function packParticlePhysicsUniforms(params, outFloat32) {
  const buf = outFloat32 || new Float32Array(FT_PARTICLE_PHYSICS_UNIFORM_FLOATS);
  buf[0] = params.gravity[0]; buf[1] = params.gravity[1]; buf[2] = params.gravity[2]; buf[3] = params.substepDt;
  buf[4] = params.wind[0]; buf[5] = params.wind[1]; buf[6] = params.wind[2]; buf[7] = params.linearDrag;
  buf[8] = params.groundY; buf[9] = params.groundFriction; buf[10] = params.restitution; buf[11] = params.boundsRadius;
  const capCount = Math.min(FT_PARTICLE_PHYSICS_MAX_CAPSULES, params.capsules.length);
  buf[12] = params.particleCount; buf[13] = capCount; buf[14] = params.linkCount; buf[15] = params.elapsedTime;
  for (let c = 0; c < FT_PARTICLE_PHYSICS_MAX_CAPSULES; c += 1) {
    const b = 16 + c * 8;
    const cap = params.capsules[c];
    if (cap && cap.active !== false) {
      buf[b] = cap.ax; buf[b + 1] = cap.ay; buf[b + 2] = cap.az; buf[b + 3] = cap.radius;
      buf[b + 4] = cap.bx; buf[b + 5] = cap.by; buf[b + 6] = cap.bz; buf[b + 7] = 1;
    } else {
      for (let k = 0; k < 8; k += 1) buf[b + k] = 0;
    }
  }
  return buf;
}

/** 创建 WebGPU 粒子物理 Compute 调度器（初始化一次性缓存单 BindGroup，稳态 0 createBindGroup/帧）。 */
export function createWebGpuParticlePhysicsDispatcher(gpuDevice, particleCapacity, maxLinks = 4096) {
  if (!gpuDevice || typeof gpuDevice.createBuffer !== 'function') return null;
  const uFlag = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST : 0x48;
  const sFlag = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST : 0x88;
  const cap = Math.max(16, Math.trunc(particleCapacity));
  const linkCap = Math.max(16, Math.trunc(maxLinks));

  const buffers = [
    gpuDevice.createBuffer({ label: 'FtParticlePhys_Uniforms', size: FT_PARTICLE_PHYSICS_UNIFORM_FLOATS * 4, usage: uFlag }),
    gpuDevice.createBuffer({ label: 'FtParticlePhys_PosInvMass', size: cap * 16, usage: sFlag }),
    gpuDevice.createBuffer({ label: 'FtParticlePhys_PrevPosRadius', size: cap * 16, usage: sFlag }),
    gpuDevice.createBuffer({ label: 'FtParticlePhys_VelDamping', size: cap * 16, usage: sFlag }),
    gpuDevice.createBuffer({ label: 'FtParticlePhys_MetaPhase', size: cap * 16, usage: sFlag }),
    gpuDevice.createBuffer({ label: 'FtParticlePhys_DistanceLinks', size: linkCap * 16, usage: sFlag }),
    gpuDevice.createBuffer({ label: 'FtParticlePhys_PosScratch', size: cap * 16, usage: sFlag }),
  ];

  const shaderModule = gpuDevice.createShaderModule({ label: 'FtParticlePhys_XpbdCompute', code: WGSL_FT_PARTICLE_PHYSICS_XPBD_COMPUTE });
  const canExplicit = typeof gpuDevice.createBindGroupLayout === 'function' && typeof gpuDevice.createPipelineLayout === 'function';
  const types = ['uniform', 'storage', 'storage', 'storage', 'read-only-storage', 'read-only-storage', 'storage'];
  const sharedBgl = canExplicit ? gpuDevice.createBindGroupLayout({
    label: 'FtParticlePhys_BGL',
    entries: types.map((type, binding) => ({ binding, visibility: 4, buffer: { type } })),
  }) : null;
  const pipeLayout = sharedBgl ? gpuDevice.createPipelineLayout({ label: 'FtParticlePhys_PL', bindGroupLayouts: [sharedBgl] }) : 'auto';
  const mkPipe = (entryPoint) => gpuDevice.createComputePipeline({ label: `FtParticlePhys_${entryPoint}`, layout: pipeLayout, compute: { module: shaderModule, entryPoint } });
  const predictPipe = mkPipe('csPredictAndCollide');
  const distancePipe = mkPipe('csSolveDistanceJacobi');
  const velocityPipe = mkPipe('csUpdateVelocityAndDamping');

  const cachedBindGroup = gpuDevice.createBindGroup({
    label: 'FtParticlePhys_BG_Cached',
    layout: sharedBgl || predictPipe.getBindGroupLayout(0),
    entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
  });

  let disposed = false, totalBindGroupCreates = 1, bindGroupCreatesThisFrame = 0, totalDispatches = 0;

  function uploadState(soa, activeCount, linkCount) {
    if (disposed || activeCount <= 0) return;
    gpuDevice.queue?.writeBuffer?.(buffers[1], 0, soa.posInvMass, 0, activeCount * 4);
    gpuDevice.queue?.writeBuffer?.(buffers[2], 0, soa.prevPosRadius, 0, activeCount * 4);
    gpuDevice.queue?.writeBuffer?.(buffers[3], 0, soa.velDamping, 0, activeCount * 4);
    gpuDevice.queue?.writeBuffer?.(buffers[4], 0, soa.metaPhase, 0, activeCount * 4);
    if (linkCount > 0) gpuDevice.queue?.writeBuffer?.(buffers[5], 0, soa.distanceLinks, 0, linkCount * 4);
  }

  function dispatchSubsteps(commandEncoder, uniformFloat32, activeCount, substepCount = 1) {
    if (disposed || activeCount <= 0) return 0;
    bindGroupCreatesThisFrame = 0;
    gpuDevice.queue?.writeBuffer?.(buffers[0], 0, uniformFloat32);
    const owned = !commandEncoder && typeof gpuDevice.createCommandEncoder === 'function' ? gpuDevice.createCommandEncoder({ label: 'FtParticlePhys_Enc' }) : null;
    const enc = commandEncoder || owned;
    if (!enc) return 0;
    const groups = Math.ceil(activeCount / FT_PARTICLE_PHYSICS_WORKGROUP_SIZE);
    const pass = enc.beginComputePass({ label: 'FtParticlePhys_XpbdPass' });
    pass.setBindGroup(0, cachedBindGroup);
    for (let s = 0; s < substepCount; s += 1) {
      pass.setPipeline(predictPipe); pass.dispatchWorkgroups(groups, 1, 1);
      pass.setPipeline(distancePipe); pass.dispatchWorkgroups(groups, 1, 1);
      pass.setPipeline(velocityPipe); pass.dispatchWorkgroups(groups, 1, 1);
    }
    pass.end();
    if (owned) gpuDevice.queue?.submit?.([owned.finish()]);
    totalDispatches += groups * 3 * substepCount;
    return groups * 3 * substepCount;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (let i = 0; i < buffers.length; i += 1) buffers[i].destroy?.();
  }

  return Object.freeze({
    uploadState, dispatchSubsteps, dispose,
    getStats: () => ({ storageBufferCount: FT_PARTICLE_PHYSICS_STORAGE_BUFFER_COUNT, totalBindGroupCreates, bindGroupCreatesThisFrame, totalDispatches, disposed }),
  });
}
