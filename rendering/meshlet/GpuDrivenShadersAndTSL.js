// GpuDrivenShadersAndTSL.js — WebGPU 原生 WGSL Compute 剔除/Vertex Pulling 着色器源码 + Three.js TSL/Indirect 装配器与双轨能力探测。
// 职责：
//   1. 提供零外网依赖、开箱即用的标准 WGSL Compute Shader：
//      - ResetIndirectCompute：每帧清零 IndirectDrawArgs.instanceCount；
//      - CullMeshletsCompute：每线程处理 1 个 (instanceId, meshletId)，执行视锥 6 平面 + 背面法线锥剔除，
//        通过 atomicAdd(&indirectArgs.instanceCount, 1u) 零 CPU 回读填充 Indirect Draw Buffer。
//   2. 提供标准 WGSL Vertex Pulling 渲染管线源码（支持 Opaque PBR、AlphaTest、默认 WBOIT 输出与预留 Sorted AlphaBlend）。
//   3. 提供 Three.js WebGPURenderer + TSL + IndirectStorageBufferAttribute / geometry.setIndirect() 工厂适配器。
//   4. 提供运行时能力探测 detectGpuDrivenBackendCapabilities()，确保 WebGL2 / SteamDeck 自动安全降级。

import {
  MATERIAL_BUCKETS,
  MESHLET_FIXED_INDEX_COUNT,
} from './GpuDrivenContracts.js';

/**
 * WGSL Compute Shader：每帧清零 IndirectDrawArgs.instanceCount。
 */
export const WGSL_RESET_INDIRECT_COMPUTE = /* wgsl */ `
struct DrawIndirectArgs {
  vertexCount: u32,
  instanceCount: atomic<u32>,
  firstVertex: u32,
  firstInstance: u32,
};

@group(0) @binding(0) var<storage, read_write> indirectArgs: DrawIndirectArgs;

@compute @workgroup_size(1)
fn main() {
  indirectArgs.vertexCount = ${MESHLET_FIXED_INDEX_COUNT}u;
  atomicStore(&indirectArgs.instanceCount, 0u);
  indirectArgs.firstVertex = 0u;
  indirectArgs.firstInstance = 0u;
}
`;

/**
 * WGSL Compute Shader（模拟 Task Shader）：
 * 每线程处理 1 个活跃 Meshlet 工作项，执行世界包围球视锥 6 平面剔除 + 背面法线锥剔除，
 * 通过 atomicAdd 动态写入可见列表与 IndirectDrawArgs.instanceCount（零 CPU 回读）。
 */
export const WGSL_MESHLET_CULL_COMPUTE = /* wgsl */ `
struct CullUniforms {
  frustumPlanes: array<vec4<f32>, 6>,
  cameraPosAndWorkCount: vec4<f32>, // xyz = cameraPos, w = activeWorkCount
  cullFlags: vec4<u32>,             // x = enableFrustum, y = enableBackfaceCone, z = writeSortKey, w = pad
};

struct MeshletDescriptor {
  boundSphere: vec4<f32>,       // xyz = local center, w = local radius
  coneAxisAndCutoff: vec4<f32>, // xyz = local cone axis, w = sin(halfAngle) (>=0.999 disables)
  offsetsAndMeta: vec4<u32>,    // x = vertexOffset, y = indexOffset, z = triCount, w = flags
};

struct InstanceDescriptor {
  col0: vec4<f32>,
  col1: vec4<f32>,
  col2: vec4<f32>,
  col3: vec4<f32>,
  meshletMeta: vec4<u32>,       // x = meshletStart, y = meshletCount, z = bucket, w = flags
  extraParams: vec4<f32>,       // x = maxScale, y = animPad, z = colorPacked(bits), w = alphaCutoff
};

struct WorkItem {
  instanceId: u32,
  meshletId: u32,
};

struct DrawIndirectArgs {
  vertexCount: u32,
  instanceCount: atomic<u32>,
  firstVertex: u32,
  firstInstance: u32,
};

@group(0) @binding(0) var<uniform> cullUniforms: CullUniforms;
@group(0) @binding(1) var<storage, read> meshlets: array<MeshletDescriptor>;
@group(0) @binding(2) var<storage, read> instances: array<InstanceDescriptor>;
@group(0) @binding(3) var<storage, read> activeWorkList: array<WorkItem>;
@group(0) @binding(4) var<storage, read_write> visibleWorkList: array<WorkItem>;
@group(0) @binding(5) var<storage, read_write> indirectArgs: DrawIndirectArgs;

const FLAG_IS_SKINNED: u32 = 1u;
const FLAG_DOUBLE_SIDED: u32 = 2u;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let workIdx = gid.x;
  let activeCount = u32(cullUniforms.cameraPosAndWorkCount.w);
  if (workIdx >= activeCount) {
    return;
  }

  let work = activeWorkList[workIdx];
  let inst = instances[work.instanceId];
  let mlet = meshlets[work.meshletId];

  let worldMat = mat4x4<f32>(inst.col0, inst.col1, inst.col2, inst.col3);
  let worldCenter = (worldMat * vec4<f32>(mlet.boundSphere.xyz, 1.0)).xyz;
  let worldRadius = mlet.boundSphere.w * inst.extraParams.x + inst.extraParams.y;

  // 1. 视锥 6 平面球体剔除
  if (cullUniforms.cullFlags.x != 0u) {
    for (var p: u32 = 0u; p < 6u; p = p + 1u) {
      let plane = cullUniforms.frustumPlanes[p];
      if (dot(plane.xyz, worldCenter) + plane.w < -worldRadius) {
        return;
      }
    }
  }

  // 2. 背面法线锥剔除（动态蒙皮角色与双面薄片自动跳过）
  let combinedFlags = inst.meshletMeta.w | mlet.offsetsAndMeta.w;
  let skipCone = (cullUniforms.cullFlags.y == 0u)
    || ((combinedFlags & (FLAG_IS_SKINNED | FLAG_DOUBLE_SIDED)) != 0u)
    || (mlet.coneAxisAndCutoff.w >= 0.999);

  if (!skipCone) {
    let viewVec = worldCenter - cullUniforms.cameraPosAndWorkCount.xyz;
    let viewDist = length(viewVec);
    if (viewDist > worldRadius + 0.0001) {
      let rotMat = mat3x3<f32>(inst.col0.xyz, inst.col1.xyz, inst.col2.xyz);
      let worldAxis = normalize(rotMat * mlet.coneAxisAndCutoff.xyz);
      if (dot(viewVec / viewDist, worldAxis) >= mlet.coneAxisAndCutoff.w + worldRadius / viewDist) {
        return;
      }
    }
  }

  // 3. 原子写入紧凑可见工作列表与 IndirectDrawArgs.instanceCount
  let slot = atomicAdd(&indirectArgs.instanceCount, 1u);
  visibleWorkList[slot] = work;
}
`;

/**
 * WGSL Vertex Pulling 渲染着色器（支持 Opaque PBR、AlphaTest 与 WBOIT 透明双输出）。
 */
export const WGSL_MESHLET_VERTEX_PULLING_RENDER = /* wgsl */ `
struct FrameUniforms {
  viewProjection: mat4x4<f32>,
  sunDirectionAndMode: vec4<f32>, // xyz = normalized sun dir, w = debugMeshletColorWeight (0..1)
  cameraPositionAndAlpha: vec4<f32>, // xyz = camPos, w = alphaCutoffOverride
};

struct GlobalVertex {
  posPad: vec4<f32>,
  nrmPad: vec4<f32>,
  uvMatAlpha: vec4<f32>,
};

struct MeshletDescriptor {
  boundSphere: vec4<f32>,
  coneAxisAndCutoff: vec4<f32>,
  offsetsAndMeta: vec4<u32>,
};

struct InstanceDescriptor {
  col0: vec4<f32>,
  col1: vec4<f32>,
  col2: vec4<f32>,
  col3: vec4<f32>,
  meshletMeta: vec4<u32>,
  extraParams: vec4<f32>,
};

struct WorkItem {
  instanceId: u32,
  meshletId: u32,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldNormal: vec3<f32>,
  @location(1) uv: vec2<f32>,
  @location(2) baseColor: vec3<f32>,
  @location(3) @interpolate(flat) meshletId: u32,
  @location(4) @interpolate(flat) alphaCutoff: f32,
};

@group(0) @binding(0) var<uniform> frameUniforms: FrameUniforms;
@group(0) @binding(1) var<storage, read> globalVertices: array<GlobalVertex>;
@group(0) @binding(2) var<storage, read> globalIndices: array<u32>;
@group(0) @binding(3) var<storage, read> meshlets: array<MeshletDescriptor>;
@group(0) @binding(4) var<storage, read> instances: array<InstanceDescriptor>;
@group(0) @binding(5) var<storage, read> visibleWorkList: array<WorkItem>;

fn unpackRgb24(packed: u32) -> vec3<f32> {
  let r = f32((packed >> 16u) & 255u) / 255.0;
  let g = f32((packed >> 8u) & 255u) / 255.0;
  let b = f32(packed & 255u) / 255.0;
  return vec3<f32>(r, g, b);
}

fn hashMeshletColor(id: u32) -> vec3<f32> {
  let h = id * 747796405u + 2891336453u;
  let r = f32((h >> 16u) & 255u) / 255.0;
  let g = f32((h >> 8u) & 255u) / 255.0;
  let b = f32(h & 255u) / 255.0;
  return mix(vec3<f32>(0.25), vec3<f32>(0.98), vec3<f32>(r, g, b));
}

@vertex
fn vsMain(
  @builtin(vertex_index) vertexIdx: u32,
  @builtin(instance_index) instanceIdx: u32
) -> VsOut {
  let work = visibleWorkList[instanceIdx];
  let inst = instances[work.instanceId];
  let mlet = meshlets[work.meshletId];

  let pulledIndex = globalIndices[mlet.offsetsAndMeta.y + vertexIdx];
  let v = globalVertices[pulledIndex];

  let worldMat = mat4x4<f32>(inst.col0, inst.col1, inst.col2, inst.col3);
  let rotMat = mat3x3<f32>(inst.col0.xyz, inst.col1.xyz, inst.col2.xyz);

  var out: VsOut;
  let worldPos = worldMat * vec4<f32>(v.posPad.xyz, 1.0);
  out.clipPos = frameUniforms.viewProjection * worldPos;
  out.worldNormal = normalize(rotMat * v.nrmPad.xyz);
  out.uv = v.uvMatAlpha.xy;
  out.baseColor = unpackRgb24(bitcast<u32>(inst.extraParams.z));
  out.meshletId = work.meshletId;
  out.alphaCutoff = max(v.uvMatAlpha.w, inst.extraParams.w);
  return out;
}

@fragment
fn fsOpaqueAndAlphaTest(input: VsOut) -> @location(0) vec4<f32> {
  // AlphaTest 桶使用程序化孔洞/铁丝网纹理示意或业务贴图 alpha，<= cutoff 直接丢弃
  if (input.alphaCutoff > 0.01) {
    let cell = fract(input.uv * 8.0) - vec2<f32>(0.5);
    let maskAlpha = select(1.0, 0.0, length(cell) < 0.24);
    if (maskAlpha < input.alphaCutoff) {
      discard;
    }
  }
  let n = normalize(input.worldNormal);
  let ndl = max(dot(n, normalize(frameUniforms.sunDirectionAndMode.xyz)), 0.0);
  let hemi = n.y * 0.5 + 0.5;
  let debugMix = clamp(frameUniforms.sunDirectionAndMode.w, 0.0, 1.0);
  let albedo = mix(input.baseColor, hashMeshletColor(input.meshletId), debugMix);
  let lit = albedo * (0.30 + 0.70 * ndl + 0.16 * hemi);
  return vec4<f32>(lit, 1.0);
}

// WBOIT 顺序无关透明输出结构（McGuire 2013：零排序，直连 BoxPostEffects 合成）
struct WboitOut {
  @location(0) accum: vec4<f32>,
  @location(1) reveal: vec4<f32>,
};

@fragment
fn fsWboitTransparent(input: VsOut) -> WboitOut {
  let n = normalize(input.worldNormal);
  let ndl = max(dot(n, normalize(frameUniforms.sunDirectionAndMode.xyz)), 0.0);
  let color = input.baseColor * (0.35 + 0.65 * ndl);
  let alpha = 0.42;
  let z = clamp(input.clipPos.z, 0.001, 0.999);
  let weight = clamp(alpha * pow(1.0 - z, 3.0) * 1000.0, 0.01, 3000.0);
  var out: WboitOut;
  out.accum = vec4<f32>(color * alpha, alpha) * weight;
  out.reveal = vec4<f32>(alpha, 0.0, 0.0, 1.0);
  return out;
}
`;

/**
 * 探测当前运行环境对 WebGPU GPU-Driven（Compute + Indirect）与 WebGL2 的支持能力。
 */
export function detectGpuDrivenBackendCapabilities(env = globalThis) {
  const hasNavigatorGpu = Boolean(env?.navigator && 'gpu' in env.navigator && env.navigator.gpu);
  const hasWebGl2 =
    typeof env?.WebGL2RenderingContext !== 'undefined' ||
    Boolean(env?.document && typeof env.document.createElement === 'function');

  return {
    webgpuAvailable: hasNavigatorGpu,
    webgl2Available: hasWebGl2,
    recommendedBackend: hasNavigatorGpu ? 'webgpu' : 'webgl2',
  };
}

/**
 * Three.js WebGPURenderer + TSL + IndirectStorageBufferAttribute 装配工厂。
 * 接收外部传入的 threeWebGpu 命名空间（如 import * as THREE from 'three/webgpu'）与 TSL 节点集合，
 * 零硬编码外部依赖，自动为每个启用材质桶绑定 geometry.setIndirect(indirectBuffer)。
 */
export function createThreeWebGpuMeshletBinding(threeWebGpuNs, tslNs, packedPool, options = {}) {
  if (!threeWebGpuNs || typeof threeWebGpuNs.IndirectStorageBufferAttribute !== 'function') {
    throw new Error('createThreeWebGpuMeshletBinding 需要支持 IndirectStorageBufferAttribute 的 three/webgpu 命名空间');
  }
  if (!tslNs || typeof tslNs.storage !== 'function') {
    throw new Error('createThreeWebGpuMeshletBinding 需要有效的 three/tsl 命名空间');
  }

  const enabledBuckets = options.enabledBuckets || [
    MATERIAL_BUCKETS.OPAQUE_PBR,
    MATERIAL_BUCKETS.ALPHA_TEST,
  ];

  const bucketBindings = new Map();

  for (const bucketId of enabledBuckets) {
    const indirectArgs = new Uint32Array([MESHLET_FIXED_INDEX_COUNT, 0, 0, 0]);
    const indirectAttribute = new threeWebGpuNs.IndirectStorageBufferAttribute(indirectArgs, 4);
    const workCount = Math.max(1, packedPool.workListsByBucket[bucketId]?.workCount || 0);
    const visibleWorkAttribute = new threeWebGpuNs.StorageBufferAttribute(
      new Uint32Array(workCount * 2),
      2
    );

    const geometry = new threeWebGpuNs.BufferGeometry();
    // 使用虚拟占位顶点缓冲长度 = 192（64 三角形固定槽位），由 Vertex Pulling 拉取真实顶点
    geometry.setAttribute(
      'position',
      new threeWebGpuNs.BufferAttribute(new Float32Array(MESHLET_FIXED_INDEX_COUNT * 3), 3)
    );
    if (typeof geometry.setIndirect === 'function') {
      geometry.setIndirect(indirectAttribute);
    }

    bucketBindings.set(bucketId, {
      bucketId,
      indirectAttribute,
      indirectStorageNode: tslNs.storage(indirectAttribute, 'uint', 4),
      visibleWorkAttribute,
      visibleWorkStorageNode: tslNs.storage(visibleWorkAttribute, 'uvec2', workCount),
      geometry,
      maxWorkCount: workCount,
    });
  }

  return {
    bucketBindings,
    wgslSources: {
      resetCompute: WGSL_RESET_INDIRECT_COMPUTE,
      cullCompute: WGSL_MESHLET_CULL_COMPUTE,
      renderVertexPulling: WGSL_MESHLET_VERTEX_PULLING_RENDER,
    },
    dispose() {
      for (const binding of bucketBindings.values()) {
        if (binding.geometry && typeof binding.geometry.dispose === 'function') {
          binding.geometry.dispose();
        }
      }
      bucketBindings.clear();
    },
  };
}
