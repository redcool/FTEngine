// FtGpuVfxWgsl.js — L0 FT-GPU-Particle (ft-gpu-particle) 原生 WGSL Compute/Billboard 着色器与稳态 0-BindGroup 调度器（<=240L · 4 StorageBuffer <=8）。

export const FT_VFX_WORKGROUP_SIZE = 64;
export const FT_VFX_CURVE_STOPS = 8;
export const FT_VFX_STORAGE_BUFFER_COUNT = 4; // posSize / velScale / lifeState / colorRgba，严守 <= 8
export const FT_VFX_UNIFORM_FLOATS = 64;      // 256 B，16B 对齐（含 4 组控制 vec4 + 2 组尺寸曲线 + 8 组色彩曲线）

/** 原生 WGSL Compute 粒子步进核（含无散度 3D 解析 CurlNoise、重力/风场/阻尼、Size/ColorOverLife 8 段查表）。 */
export const WGSL_FT_GPU_VFX_SIM_COMPUTE = /* wgsl */ `
struct FtVfxSimParams {
  timeAndCapacity : vec4<f32>,  // x=deltaTime, y=elapsedTime, z=capacity, w=flags
  gravityAndDrag  : vec4<f32>,  // xyz=gravity, w=linearDrag
  windAndCurl     : vec4<f32>,  // xyz=windForce, w=curlStrength
  curlAndFloor    : vec4<f32>,  // x=curlFreq, y=curlTimeScale, z=floorY, w=bounceRestitution
  sizeCurve0      : vec4<f32>,  // stops 0..3
  sizeCurve1      : vec4<f32>,  // stops 4..7
  colorCurve      : array<vec4<f32>, 8>,
};

@group(0) @binding(0) var<uniform> uParams : FtVfxSimParams;
@group(0) @binding(1) var<storage, read_write> uPosSize : array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> uVelScale : array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> uLifeState : array<vec4<f32>>;
@group(0) @binding(4) var<storage, read_write> uColorRgba : array<vec4<f32>>;

fn ftSampleCurlNoise3D(pos : vec3<f32>, freq : f32, t : f32) -> vec3<f32> {
  let p = pos * freq + vec3<f32>(t * 0.73, t * 0.41, -t * 0.59);
  // 解析旋度场：由平滑三角势场求旋度保证天然近似无散度，且与 CPU 回退 1:1 同源
  let cx = cos(p.y + sin(p.z * 1.13)) - sin(p.z - cos(p.x * 0.91));
  let cy = cos(p.z + sin(p.x * 1.07)) - sin(p.x - cos(p.y * 0.97));
  let cz = cos(p.x + sin(p.y * 1.19)) - sin(p.y - cos(p.z * 0.89));
  return vec3<f32>(cx, cy, cz) * 0.5;
}

fn ftReadSizeStop(idx : u32) -> f32 {
  if (idx == 0u) { return uParams.sizeCurve0.x; }
  if (idx == 1u) { return uParams.sizeCurve0.y; }
  if (idx == 2u) { return uParams.sizeCurve0.z; }
  if (idx == 3u) { return uParams.sizeCurve0.w; }
  if (idx == 4u) { return uParams.sizeCurve1.x; }
  if (idx == 5u) { return uParams.sizeCurve1.y; }
  if (idx == 6u) { return uParams.sizeCurve1.z; }
  return uParams.sizeCurve1.w;
}

fn ftSampleSizeCurve(tNorm : f32) -> f32 {
  let scaled = clamp(tNorm, 0.0, 1.0) * 7.0;
  let i0 = u32(floor(scaled));
  let i1 = min(i0 + 1u, 7u);
  let frac = scaled - f32(i0);
  return mix(ftReadSizeStop(i0), ftReadSizeStop(i1), frac);
}

fn ftSampleColorCurve(tNorm : f32) -> vec4<f32> {
  let scaled = clamp(tNorm, 0.0, 1.0) * 7.0;
  let i0 = u32(floor(scaled));
  let i1 = min(i0 + 1u, 7u);
  let frac = scaled - f32(i0);
  return mix(uParams.colorCurve[i0], uParams.colorCurve[i1], frac);
}

@compute @workgroup_size(64, 1, 1)
fn csStepGpuVfx(@builtin(global_invocation_id) gid : vec3<u32>) {
  let capacity = u32(uParams.timeAndCapacity.z);
  let idx = gid.x;
  if (idx >= capacity) { return; }

  var life = uLifeState[idx];
  if (life.w < 0.5 || life.y <= 0.0) { return; }

  let dt = max(0.0, min(0.1, uParams.timeAndCapacity.x));
  let nextAge = life.x + dt;
  if (nextAge >= life.y) {
    uLifeState[idx] = vec4<f32>(life.y, life.y, life.z, 0.0);
    uPosSize[idx].w = 0.0;
    uColorRgba[idx].a = 0.0;
    return;
  }

  var posSize = uPosSize[idx];
  var velScale = uVelScale[idx];
  let curlVec = ftSampleCurlNoise3D(
    posSize.xyz,
    uParams.curlAndFloor.x,
    uParams.timeAndCapacity.y * uParams.curlAndFloor.y + life.z * 6.283185
  );
  let accel = uParams.gravityAndDrag.xyz + uParams.windAndCurl.xyz + curlVec * uParams.windAndCurl.w;
  let dragFactor = max(0.0, 1.0 - max(0.0, uParams.gravityAndDrag.w) * dt);
  var vel = (velScale.xyz + accel * dt) * dragFactor;
  var pos = posSize.xyz + vel * dt;

  if (uParams.timeAndCapacity.w > 0.5 && pos.y < uParams.curlAndFloor.z) {
    pos.y = uParams.curlAndFloor.z;
    vel.y = abs(vel.y) * clamp(uParams.curlAndFloor.w, 0.0, 0.98);
  }

  let lifeNorm = clamp(nextAge / max(1e-4, life.y), 0.0, 1.0);
  let curSize = max(0.0, velScale.w * ftSampleSizeCurve(lifeNorm));
  uPosSize[idx] = vec4<f32>(pos, curSize);
  uVelScale[idx] = vec4<f32>(vel, velScale.w);
  uLifeState[idx] = vec4<f32>(nextAge, life.y, life.z, 1.0);
  uColorRgba[idx] = ftSampleColorCurve(lifeNorm);
}
`;

/** 原生 WGSL 实例化公告板粒子渲染着色器（仅占 2 只读 StorageBuffer，与 Compute SoA 零拷贝共享）。 */
export const WGSL_FT_GPU_VFX_BILLBOARD_RENDER = /* wgsl */ `
struct FtVfxCameraUniforms {
  viewProj    : mat4x4<f32>,
  cameraRight : vec4<f32>,
  cameraUp    : vec4<f32>,
};

@group(0) @binding(0) var<uniform> uCamera : FtVfxCameraUniforms;
@group(0) @binding(1) var<storage, read> uPosSize : array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> uColorRgba : array<vec4<f32>>;

struct VfxVsOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) localUv : vec2<f32>,
  @location(1) tintRgba : vec4<f32>,
};

@vertex
fn vsGpuVfxBillboard(
  @builtin(vertex_index) vertIdx : u32,
  @builtin(instance_index) instIdx : u32
) -> VfxVsOut {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(-0.5, -0.5), vec2<f32>(0.5, -0.5), vec2<f32>(0.5, 0.5),
    vec2<f32>(-0.5, -0.5), vec2<f32>(0.5, 0.5), vec2<f32>(-0.5, 0.5)
  );
  let corner = corners[vertIdx % 6u];
  let ps = uPosSize[instIdx];
  let col = uColorRgba[instIdx];
  let worldPos = ps.xyz + (uCamera.cameraRight.xyz * corner.x + uCamera.cameraUp.xyz * corner.y) * ps.w;
  var out : VfxVsOut;
  out.clipPos = uCamera.viewProj * vec4<f32>(worldPos, 1.0);
  out.localUv = corner + vec2<f32>(0.5, 0.5);
  out.tintRgba = col;
  return out;
}

@fragment
fn fsGpuVfxBillboard(inData : VfxVsOut) -> @location(0) vec4<f32> {
  let d = length((inData.localUv - vec2<f32>(0.5, 0.5)) * 2.0);
  let radial = smoothstep(1.0, 0.15, d);
  let alpha = inData.tintRgba.a * radial;
  if (alpha < 0.004) { discard; }
  return vec4<f32>(inData.tintRgba.rgb * alpha, alpha);
}
`;

/** 将编译后的 FT-GPU-Particle 图模拟参数写入预分配 64×f32（256 B）Uniform 缓冲（零 GC）。 */
export function packVfxSimUniformsToFloat32(compiledSpec, deltaTime, elapsedTime, capacity, outFloat32) {
  const buf = outFloat32 || new Float32Array(FT_VFX_UNIFORM_FLOATS);
  buf[0] = deltaTime; buf[1] = elapsedTime; buf[2] = capacity; buf[3] = compiledSpec.floorEnabled ? 1 : 0;
  buf[4] = compiledSpec.gravity[0]; buf[5] = compiledSpec.gravity[1]; buf[6] = compiledSpec.gravity[2]; buf[7] = compiledSpec.drag;
  buf[8] = compiledSpec.wind[0]; buf[9] = compiledSpec.wind[1]; buf[10] = compiledSpec.wind[2]; buf[11] = compiledSpec.curlStrength;
  buf[12] = compiledSpec.curlFrequency; buf[13] = compiledSpec.curlTimeScale; buf[14] = compiledSpec.floorY; buf[15] = compiledSpec.bounceRestitution;
  for (let i = 0; i < 8; i += 1) buf[16 + i] = compiledSpec.sizeCurve[i];
  for (let i = 0; i < 32; i += 1) buf[24 + i] = compiledSpec.colorCurve[i];
  return buf;
}

/** 创建 WebGPU 粒子 Compute 调度器（初始化一次性缓存 BindGroup，稳态 0 createBindGroup/帧）。 */
export function createWebGpuVfxDispatcher(gpuDevice, particleCapacity) {
  if (!gpuDevice || typeof gpuDevice.createBuffer !== 'function') return null;
  const usageUniform = (typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST : 0x48);
  const usageStorage = (typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST : 0x88);
  const vec4Bytes = Math.max(64, particleCapacity) * 16;

  const uniformBuf = gpuDevice.createBuffer({ label: 'FtGpuVfx_Uniforms', size: FT_VFX_UNIFORM_FLOATS * 4, usage: usageUniform });
  const posSizeBuf = gpuDevice.createBuffer({ label: 'FtGpuVfx_PosSize', size: vec4Bytes, usage: usageStorage });
  const velScaleBuf = gpuDevice.createBuffer({ label: 'FtGpuVfx_VelScale', size: vec4Bytes, usage: usageStorage });
  const lifeStateBuf = gpuDevice.createBuffer({ label: 'FtGpuVfx_LifeState', size: vec4Bytes, usage: usageStorage });
  const colorRgbaBuf = gpuDevice.createBuffer({ label: 'FtGpuVfx_ColorRgba', size: vec4Bytes, usage: usageStorage });

  const module = gpuDevice.createShaderModule({ label: 'FtGpuVfx_SimCompute', code: WGSL_FT_GPU_VFX_SIM_COMPUTE });
  const pipeline = gpuDevice.createComputePipeline({ label: 'FtGpuVfx_SimPipe', layout: 'auto', compute: { module, entryPoint: 'csStepGpuVfx' } });
  const cachedBindGroup = gpuDevice.createBindGroup({
    label: 'FtGpuVfx_SimBG_Cached',
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uniformBuf } },
      { binding: 1, resource: { buffer: posSizeBuf } },
      { binding: 2, resource: { buffer: velScaleBuf } },
      { binding: 3, resource: { buffer: lifeStateBuf } },
      { binding: 4, resource: { buffer: colorRgbaBuf } },
    ],
  });

  let disposed = false;
  let totalBindGroupCreates = 1;
  let frameBindGroupCreates = 0;

  function dispatchStep(commandEncoder, uniformFloat32, activeCount = particleCapacity) {
    if (disposed || !commandEncoder) return 0;
    frameBindGroupCreates = 0;
    gpuDevice.queue?.writeBuffer?.(uniformBuf, 0, uniformFloat32);
    const pass = commandEncoder.beginComputePass({ label: 'FtGpuVfx_SimPass' });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, cachedBindGroup);
    const groups = Math.ceil(Math.max(1, Math.min(particleCapacity, activeCount)) / FT_VFX_WORKGROUP_SIZE);
    pass.dispatchWorkgroups(groups, 1, 1);
    pass.end();
    return groups;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    uniformBuf.destroy?.(); posSizeBuf.destroy?.(); velScaleBuf.destroy?.(); lifeStateBuf.destroy?.(); colorRgbaBuf.destroy?.();
  }

  return Object.freeze({
    dispatchStep, dispose,
    buffers: Object.freeze({ uniformBuf, posSizeBuf, velScaleBuf, lifeStateBuf, colorRgbaBuf }),
    getStats: () => ({ storageBufferCount: FT_VFX_STORAGE_BUFFER_COUNT, totalBindGroupCreates, bindGroupCreatesThisFrame: frameBindGroupCreates, disposed }),
  });
}
