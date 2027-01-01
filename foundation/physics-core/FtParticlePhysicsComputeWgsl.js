// FtParticlePhysicsComputeWgsl.js — L0 统一粒子物理 XPBD+水体浮力原生 WGSL Compute 核与稳态 0-BindGroup 调度器（零 DOM/Three/跨模块 · <=240L · <=8 StorageBuffers）。

import {
  FT_PARTICLE_BODY_STRIDE_FLOATS,
  FT_PARTICLE_EXTENDED_STORAGE_BUFFER_COUNT,
  FT_PARTICLE_MAX_BODIES,
  WGSL_FT_PARTICLE_BODY_SOLVE_COMPUTE,
} from './FtParticlePhysicsBodyWgsl.js';

export const FT_PARTICLE_PHYSICS_WORKGROUP_SIZE = 64;
export const FT_PARTICLE_PHYSICS_STORAGE_BUFFER_COUNT = 6; // 基础 3 阶段核仅绑 6 StorageBuffers；含刚体/柔体扩展槽总计 8/8 <= 8
export const FT_PARTICLE_PHYSICS_MAX_CAPSULES = 8;
export const FT_PARTICLE_PHYSICS_UNIFORM_FLOATS = 92;      // 368 B (7×vec4 参数+水体 + 16×vec4 胶囊，16B 对齐)

/** 统一粒子物理 XPBD+水体浮力原生 WGSL Compute 着色模块（单 BindGroup 零竞争：预测水体浮力碰撞 / Jacobi 距离弯曲 / 速度摩擦回写）。 */
export const WGSL_FT_PARTICLE_PHYSICS_XPBD_COMPUTE = /* wgsl */ `
struct FtParticleSimUniforms {
  gravityAndDt      : vec4<f32>,
  windAndDrag       : vec4<f32>,
  boundsAndFriction : vec4<f32>,
  countsAndTime     : vec4<f32>,
  waterParams0      : vec4<f32>,          // x=enabled, y=surfaceY, z=buoyancyGain, w=waterLinearDrag
  waterParams1      : vec4<f32>,          // x=flowX, y=flowZ, z=waveAmp, w=waveFreq
  waterParams2      : vec4<f32>,          // x=waterQuadDrag, y=bodyCount, z=0, w=0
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
    if (xzLen > limitR && xzLen > 1e-6) { let s = limitR / xzLen; p.x = p.x * s; p.z = p.z * s; }
  }
  let capCount = min(8u, u32(max(0.0, uSim.countsAndTime.y)));
  for (var c : u32 = 0u; c < capCount; c = c + 1u) {
    let capA = uSim.capsules[c * 2u]; let capB = uSim.capsules[c * 2u + 1u];
    if (capB.w < 0.5) { continue; }
    let ab = capB.xyz - capA.xyz; let abLenSq = dot(ab, ab);
    let t = select(0.0, clamp(dot(p - capA.xyz, ab) / max(abLenSq, 1e-8), 0.0, 1.0), abLenSq > 1e-8);
    let closest = capA.xyz + ab * t; let diff = p - closest; let dist = length(diff);
    let minDist = radius + max(0.01, capA.w);
    if (dist < minDist) { p = closest + select(vec3<f32>(0.0, minDist, 0.0), (diff / max(dist, 1e-6)) * minDist, dist > 1e-6); }
  }
  return p;
}

@compute @workgroup_size(64, 1, 1)
fn csPredictAndCollide(@builtin(global_invocation_id) gid : vec3<u32>) {
  let idx = gid.x; let count = u32(max(0.0, uSim.countsAndTime.x));
  if (idx >= count) { return; }
  let pm = posInvMass[idx]; let pr = prevPosRadius[idx]; let particleMeta = metaPhase[idx];
  if (pm.w <= 0.0 || (particleMeta.x & 1u) == 0u || (particleMeta.x & 2u) != 0u) {
    prevPosRadius[idx] = vec4<f32>(pm.xyz, pr.w); posScratch[idx] = pm; return;
  }
  let dt = max(1e-5, uSim.gravityAndDt.w); let radius = max(0.01, pr.w); let vd = velDamping[idx];
  var acc = uSim.gravityAndDt.xyz + uSim.windAndDrag.xyz * pm.w;
  if (uSim.waterParams0.x > 0.5 && (particleMeta.x & 32u) != 0u) {
    let t = uSim.countsAndTime.w;
    let waveY = uSim.waterParams0.y + uSim.waterParams1.z * sin(pm.x * uSim.waterParams1.w + t * 1.6) * cos(pm.z * uSim.waterParams1.w * 0.8 + t * 1.2);
    let submerged = clamp((waveY - (pm.y - radius)) / (2.0 * radius), 0.0, 1.0);
    if (submerged > 0.0) {
      let linDrag = uSim.waterParams0.w; let quadDrag = uSim.waterParams2.x;
      acc.y = acc.y + abs(uSim.gravityAndDt.y) * uSim.waterParams0.z * submerged - vd.y * linDrag * submerged;
      acc.x = acc.x + (uSim.waterParams1.x - vd.x) * linDrag * submerged;
      acc.z = acc.z + (uSim.waterParams1.y - vd.z) * linDrag * submerged;
      acc = acc - vd.xyz * (length(vd.xyz) * quadDrag * submerged);
    }
  }
  let predVel = (vd.xyz + acc * dt) * max(0.0, 1.0 - max(0.0, uSim.windAndDrag.w) * dt);
  let predPos = ftProjectBoundsAndCapsules(pm.xyz + predVel * dt, radius);
  prevPosRadius[idx] = vec4<f32>(pm.xyz, radius);
  posInvMass[idx] = vec4<f32>(predPos, pm.w); posScratch[idx] = vec4<f32>(predPos, pm.w);
}

@compute @workgroup_size(64, 1, 1)
fn csSolveDistanceJacobi(@builtin(global_invocation_id) gid : vec3<u32>) {
  let idx = gid.x; let count = u32(max(0.0, uSim.countsAndTime.x));
  if (idx >= count) { return; }
  let pm = posInvMass[idx]; let particleMeta = metaPhase[idx];
  if (pm.w <= 0.0 || (particleMeta.x & 1u) == 0u || (particleMeta.x & 2u) != 0u || particleMeta.w == 0u) { posScratch[idx] = pm; return; }
  let dt = max(1e-5, uSim.gravityAndDt.w); let invDtSq = 1.0 / (dt * dt);
  var deltaPos = vec3<f32>(0.0, 0.0, 0.0);
  for (var k : u32 = 0u; k < particleMeta.w; k = k + 1u) {
    let link = distanceLinks[particleMeta.z + k]; let otherIdx = u32(max(0.0, link.x));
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
  let idx = gid.x; let count = u32(max(0.0, uSim.countsAndTime.x));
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
  posInvMass[idx] = vec4<f32>(pFinal, pm.w); velDamping[idx] = vec4<f32>(vel, vd.w);
}
`;

/** 将步进参数、水体浮力流场参数与最多 8 枚胶囊零 GC 打包进 92×f32 (368 B) Uniform 缓冲。 */
export function packParticlePhysicsUniforms(params, outFloat32) {
  const buf = outFloat32 || new Float32Array(FT_PARTICLE_PHYSICS_UNIFORM_FLOATS);
  buf[0] = params.gravity[0]; buf[1] = params.gravity[1]; buf[2] = params.gravity[2]; buf[3] = params.substepDt;
  buf[4] = params.wind[0]; buf[5] = params.wind[1]; buf[6] = params.wind[2]; buf[7] = params.linearDrag;
  buf[8] = params.groundY; buf[9] = params.groundFriction; buf[10] = params.restitution; buf[11] = params.boundsRadius;
  const capCount = Math.min(FT_PARTICLE_PHYSICS_MAX_CAPSULES, params.capsules.length);
  buf[12] = params.particleCount; buf[13] = capCount; buf[14] = params.linkCount; buf[15] = params.elapsedTime;
  const w = params.water || {};
  buf[16] = w.enabled ? 1 : 0; buf[17] = w.surfaceY ?? 0; buf[18] = w.buoyancyGain ?? 1.85; buf[19] = w.linearDrag ?? 1.8;
  buf[20] = w.flowX ?? 0; buf[21] = w.flowZ ?? 0; buf[22] = w.waveAmp ?? 0; buf[23] = w.waveFreq ?? 0.5;
  buf[24] = w.quadraticDrag ?? 0.35; buf[25] = params.bodyCount || 0; buf[26] = 0; buf[27] = 0;
  for (let c = 0; c < FT_PARTICLE_PHYSICS_MAX_CAPSULES; c += 1) {
    const b = 28 + c * 8, cap = params.capsules[c];
    if (cap && cap.active !== false) {
      buf[b] = cap.ax; buf[b + 1] = cap.ay; buf[b + 2] = cap.az; buf[b + 3] = cap.radius;
      buf[b + 4] = cap.bx; buf[b + 5] = cap.by; buf[b + 6] = cap.bz; buf[b + 7] = 1;
    } else for (let k = 0; k < 8; k += 1) buf[b + k] = 0;
  }
  return buf;
}

/** 创建 WebGPU 统一粒子物理 Compute 调度器（8/8 StorageBuffers，单共享 BindGroup，稳态严格 0 createBindGroup/帧）。 */
export function createWebGpuParticlePhysicsDispatcher(gpuDevice, particleCapacity, maxLinks = 4096, maxBodies = FT_PARTICLE_MAX_BODIES) {
  if (!gpuDevice || typeof gpuDevice.createBuffer !== 'function') return null;
  const uFlag = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST : 0x48;
  const sFlag = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST : 0x88;
  const cap = Math.max(16, Math.trunc(particleCapacity)), linkCap = Math.max(16, Math.trunc(maxLinks));
  const bodyCap = Math.max(4, Math.trunc(maxBodies));

  const buffers = [
    gpuDevice.createBuffer({ label: 'FtParticlePhys_Uniforms', size: FT_PARTICLE_PHYSICS_UNIFORM_FLOATS * 4, usage: uFlag }),
    gpuDevice.createBuffer({ label: 'FtParticlePhys_PosInvMass', size: cap * 16, usage: sFlag }),
    gpuDevice.createBuffer({ label: 'FtParticlePhys_PrevPosRadius', size: cap * 16, usage: sFlag }),
    gpuDevice.createBuffer({ label: 'FtParticlePhys_VelDamping', size: cap * 16, usage: sFlag }),
    gpuDevice.createBuffer({ label: 'FtParticlePhys_MetaPhase', size: cap * 16, usage: sFlag }),
    gpuDevice.createBuffer({ label: 'FtParticlePhys_DistanceLinks', size: linkCap * 16, usage: sFlag }),
    gpuDevice.createBuffer({ label: 'FtParticlePhys_PosScratch', size: cap * 16, usage: sFlag }),
    gpuDevice.createBuffer({ label: 'FtParticlePhys_BodyRestAndMeta', size: cap * 16, usage: sFlag }),
    gpuDevice.createBuffer({ label: 'FtParticlePhys_BodyStateData', size: bodyCap * FT_PARTICLE_BODY_STRIDE_FLOATS * 4, usage: sFlag }),
  ];

  const mainMod = gpuDevice.createShaderModule({ label: 'FtParticlePhys_XpbdCompute', code: WGSL_FT_PARTICLE_PHYSICS_XPBD_COMPUTE });
  const bodyMod = gpuDevice.createShaderModule({ label: 'FtParticlePhys_BodySolveCompute', code: WGSL_FT_PARTICLE_BODY_SOLVE_COMPUTE });
  const canExplicit = typeof gpuDevice.createBindGroupLayout === 'function' && typeof gpuDevice.createPipelineLayout === 'function';
  const types = ['uniform', 'storage', 'storage', 'storage', 'read-only-storage', 'read-only-storage', 'storage', 'read-only-storage', 'storage'];
  const sharedBgl = canExplicit ? gpuDevice.createBindGroupLayout({ label: 'FtParticlePhys_BGL', entries: types.map((type, binding) => ({ binding, visibility: 4, buffer: { type } })) }) : null;
  const pipeLayout = sharedBgl ? gpuDevice.createPipelineLayout({ label: 'FtParticlePhys_PL', bindGroupLayouts: [sharedBgl] }) : 'auto';
  const mkPipe = (module, entryPoint) => gpuDevice.createComputePipeline({ label: `FtParticlePhys_${entryPoint}`, layout: pipeLayout, compute: { module, entryPoint } });
  const predictPipe = mkPipe(mainMod, 'csPredictAndCollide');
  const distancePipe = mkPipe(mainMod, 'csSolveDistanceJacobi');
  const bodyPipe = mkPipe(bodyMod, 'csSolveRigidAndSoftBodies');
  const velocityPipe = mkPipe(mainMod, 'csUpdateVelocityAndDamping');

  const cachedBindGroup = gpuDevice.createBindGroup({
    label: 'FtParticlePhys_BG_Cached', layout: sharedBgl || predictPipe.getBindGroupLayout(0),
    entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
  });

  let disposed = false, totalBindGroupCreates = 1, bindGroupCreatesThisFrame = 0, totalDispatches = 0;

  function uploadState(soa, activeCount, linkCount, bodyCount = 0) {
    if (disposed || activeCount <= 0) return;
    gpuDevice.queue?.writeBuffer?.(buffers[1], 0, soa.posInvMass, 0, activeCount * 4);
    gpuDevice.queue?.writeBuffer?.(buffers[2], 0, soa.prevPosRadius, 0, activeCount * 4);
    gpuDevice.queue?.writeBuffer?.(buffers[3], 0, soa.velDamping, 0, activeCount * 4);
    gpuDevice.queue?.writeBuffer?.(buffers[4], 0, soa.metaPhase, 0, activeCount * 4);
    if (linkCount > 0) gpuDevice.queue?.writeBuffer?.(buffers[5], 0, soa.distanceLinks, 0, linkCount * 4);
    if (bodyCount > 0 && soa.bodyRestAndMeta && soa.bodyStateData) {
      gpuDevice.queue?.writeBuffer?.(buffers[7], 0, soa.bodyRestAndMeta, 0, activeCount * 4);
      gpuDevice.queue?.writeBuffer?.(buffers[8], 0, soa.bodyStateData, 0, bodyCount * FT_PARTICLE_BODY_STRIDE_FLOATS);
    }
  }

  function dispatchSubsteps(commandEncoder, uniformFloat32, activeCount, substepCount = 1, bodyCount = 0) {
    if (disposed || activeCount <= 0) return 0;
    bindGroupCreatesThisFrame = 0;
    gpuDevice.queue?.writeBuffer?.(buffers[0], 0, uniformFloat32);
    const owned = !commandEncoder && typeof gpuDevice.createCommandEncoder === 'function' ? gpuDevice.createCommandEncoder({ label: 'FtParticlePhys_Enc' }) : null;
    const enc = commandEncoder || owned;
    if (!enc) return 0;
    const pGroups = Math.ceil(activeCount / FT_PARTICLE_PHYSICS_WORKGROUP_SIZE);
    const bGroups = bodyCount > 0 ? Math.ceil(bodyCount / FT_PARTICLE_PHYSICS_WORKGROUP_SIZE) : 0;
    const pass = enc.beginComputePass({ label: 'FtParticlePhys_XpbdPass' });
    pass.setBindGroup(0, cachedBindGroup);
    for (let s = 0; s < substepCount; s += 1) {
      pass.setPipeline(predictPipe); pass.dispatchWorkgroups(pGroups, 1, 1);
      pass.setPipeline(distancePipe); pass.dispatchWorkgroups(pGroups, 1, 1);
      if (bGroups > 0) { pass.setPipeline(bodyPipe); pass.dispatchWorkgroups(bGroups, 1, 1); }
      pass.setPipeline(velocityPipe); pass.dispatchWorkgroups(pGroups, 1, 1);
    }
    pass.end();
    if (owned) gpuDevice.queue?.submit?.([owned.finish()]);
    const dispatched = (pGroups * 3 + bGroups) * substepCount;
    totalDispatches += dispatched;
    return dispatched;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (let i = 0; i < buffers.length; i += 1) buffers[i].destroy?.();
  }

  return Object.freeze({
    uploadState, dispatchSubsteps, dispose,
    getStats: () => ({ storageBufferCount: FT_PARTICLE_EXTENDED_STORAGE_BUFFER_COUNT, totalBindGroupCreates, bindGroupCreatesThisFrame, totalDispatches, disposed }),
  });
}
