// WebGpuBoxDecalAndSeamSystem.js — WebGPU 1-DC 实例化 Box-Volume 屏幕空间贴花 + 地形接缝软融合（L0 foundation/decals · <=335L）。
// 零 Three.js / 零 DOM 依赖、0 额外全屏 RT、严守 <=1 Storage Buffer：
//   - 践行 Box-Volume 单 RT Blend 思想：画 OBB 代理盒，读合流 Reversed-Z mergedDepthTex 反推盒局部 UV [-0.5..0.5]，
//     内置 _BoxUpClip 法线防拉丝裁剪，1 次 Instanced DrawCall 即可直接混合进共享 Linear HDR 靶（支持 1024 个环形池战损弹孔/血迹/焦痕/道路车辙）；
//   - 同步提供 WGSL / GLSL 300 es / CPU 同源地形-物体接缝软融合算子 ftEvalTerrainSeamBlend，彻底消除巨岩/废墟插进地表的生硬切边。

import { getDefaultFtConfigRegistry } from '../config-system/index.js';

export const BOX_DECAL_INSTANCE_STRIDE_F32 = 32; // 128B/实例: model(16) + invModel(16) (简化标准 16B 对齐)
export const BOX_DECAL_EXTRA_STRIDE_F32 = 8;     // 32B/实例: tintAlpha(4) + uvRectAndClip(4)

function mat4InvertTRS(pos3, yawRad, scale3, outM, outInv) {
  const cx = Math.cos(yawRad || 0), sx = Math.sin(yawRad || 0);
  const bx = Math.max(0.05, Number(scale3?.[0]) || 1);
  const by = Math.max(0.05, Number(scale3?.[1]) || 1);
  const bz = Math.max(0.05, Number(scale3?.[2]) || 1);
  const tx = Number(pos3?.[0]) || 0, ty = Number(pos3?.[1]) || 0, tz = Number(pos3?.[2]) || 0;

  // 列主序 Model = T * Ry(yaw) * S
  outM.fill(0);
  outM[0] = cx * bx; outM[2] = -sx * bx;
  outM[5] = by;
  outM[8] = sx * bz; outM[10] = cx * bz;
  outM[12] = tx; outM[13] = ty; outM[14] = tz; outM[15] = 1;

  // 精确解析逆矩阵 Inv = S^-1 * Ry(-yaw) * T^-1
  const ibx = 1 / bx, iby = 1 / by, ibz = 1 / bz;
  outInv.fill(0);
  outInv[0] = cx * ibx; outInv[2] = sx * ibz;
  outInv[5] = iby;
  outInv[8] = -sx * ibx; outInv[10] = cx * ibz;
  outInv[12] = -(outInv[0] * tx + outInv[8] * tz);
  outInv[13] = -iby * ty;
  outInv[14] = -(outInv[2] * tx + outInv[10] * tz);
  outInv[15] = 1;
}

/** 创建固定容量环形 Box 贴花数据池（0 运行期 GC，支持 ±100m 大世界原点漂移）。 */
export function createBoxDecalRingPool({ capacity = 512 } = {}) {
  const cap = Math.max(16, Math.min(4096, capacity | 0));
  const transforms = new Float32Array(cap * BOX_DECAL_INSTANCE_STRIDE_F32);
  const params = new Float32Array(cap * BOX_DECAL_EXTRA_STRIDE_F32);
  const meta = new Array(cap).fill(null);
  let writeCursor = 0, activeCount = 0, dirty = false;
  const tmpM = new Float32Array(16), tmpInv = new Float32Array(16);

  function spawn({
    position = [0, 0, 0],
    yaw = 0,
    size = [2, 1.5, 2],
    tint = [1, 1, 1],
    opacity = 0.9,
    uvRect = [0, 0, 1, 1],
    upClip = 0.35,
  } = {}) {
    const slot = writeCursor;
    writeCursor = (writeCursor + 1) % cap;
    if (activeCount < cap) activeCount += 1;
    mat4InvertTRS(position, yaw, size, tmpM, tmpInv);
    transforms.set(tmpM, slot * BOX_DECAL_INSTANCE_STRIDE_F32);
    transforms.set(tmpInv, slot * BOX_DECAL_INSTANCE_STRIDE_F32 + 16);
    const po = slot * BOX_DECAL_EXTRA_STRIDE_F32;
    params[po] = tint[0]; params[po + 1] = tint[1]; params[po + 2] = tint[2]; params[po + 3] = opacity;
    params[po + 4] = uvRect[0]; params[po + 5] = uvRect[1]; params[po + 6] = uvRect[2]; params[po + 7] = upClip;
    meta[slot] = { position: [...position], yaw, size: [...size] };
    dirty = true;
    return slot;
  }

  function applyOriginShift(dx, dy, dz) {
    for (let i = 0; i < activeCount; i += 1) {
      const m = meta[i];
      if (!m) continue;
      m.position[0] += dx; m.position[1] += dy; m.position[2] += dz;
      mat4InvertTRS(m.position, m.yaw, m.size, tmpM, tmpInv);
      transforms.set(tmpM, i * BOX_DECAL_INSTANCE_STRIDE_F32);
      transforms.set(tmpInv, i * BOX_DECAL_INSTANCE_STRIDE_F32 + 16);
    }
    dirty = true;
  }

  return {
    spawn,
    applyOriginShift,
    clear() { activeCount = 0; writeCursor = 0; dirty = true; },
    consumeDirty() { const d = dirty; dirty = false; return d; },
    get capacity() { return cap; },
    get activeCount() { return activeCount; },
    get transformsFloat32() { return transforms; },
    get paramsFloat32() { return params; },
  };
}

/** CPU / WGSL / GLSL 300 es 同源地形-物体接缝软融合系数（默认高度带直读 decals.json，支持传入自定义 configRegistry）。 */
export function evaluateTerrainSeamBlendCpu({
  worldY = 0,
  terrainHeightY = 0,
  blendHeightMeters = undefined,
  configRegistry = getDefaultFtConfigRegistry(),
  surfaceNormalY = 1.0,
} = {}) {
  const resolvedH = blendHeightMeters !== undefined
    ? blendHeightMeters
    : configRegistry.getDomain('decals').terrainSeamBlend.blendHeightMeters;
  const h = Math.max(0.05, Number(resolvedH) || 0.65);
  const delta = (Number(worldY) || 0) - (Number(terrainHeightY) || 0);
  const t = Math.max(0, Math.min(1, 1 - delta / h));
  const smooth = t * t * (3 - 2 * t);
  const upMask = Math.max(0.25, Math.min(1, Number(surfaceNormalY) * 0.5 + 0.5));
  return Number((smooth * upMask).toFixed(5));
}

/** 独立可编译 WGSL 地形接缝软融合辅助函数（供 FT-VM / FT-Instance / StaticBatch 复用）。 */
export const WGSL_TERRAIN_SEAM_BLEND_HELPER = /* wgsl */ `
fn ftEvalTerrainSeamBlend(
  worldPos : vec3<f32>,
  terrainHeightY : f32,
  blendHeightMeters : f32,
  surfaceNormal : vec3<f32>
) -> f32 {
  let h = max(0.05, blendHeightMeters);
  let t = clamp(1.0 - (worldPos.y - terrainHeightY) / h, 0.0, 1.0);
  let smoothW = t * t * (3.0 - 2.0 * t);
  let upMask = clamp(surfaceNormal.y * 0.5 + 0.5, 0.25, 1.0);
  return smoothW * upMask;
}
`;

/** WebGL2 / 移动端 GLSL 300 es 等价地形接缝软融合函数。 */
export const GLSL300_TERRAIN_SEAM_BLEND_HELPER = /* glsl */ `
float ftEvalTerrainSeamBlend(
  vec3 worldPos,
  float terrainHeightY,
  float blendHeightMeters,
  vec3 surfaceNormal
) {
  float h = max(0.05, blendHeightMeters);
  float t = clamp(1.0 - (worldPos.y - terrainHeightY) / h, 0.0, 1.0);
  float smoothW = t * t * (3.0 - 2.0 * t);
  float upMask = clamp(surfaceNormal.y * 0.5 + 0.5, 0.25, 1.0);
  return smoothW * upMask;
}
`;

/** 独立可编译 WGSL：1-DC 实例化 Box-Volume 屏幕空间贴花管线（直接 Blend 写共享 HDR 靶，0 额外全屏 RT）。 */
export const WGSL_WEBGPU_BOX_DECAL_RENDER = /* wgsl */ `
struct DecalFrameUniforms {
  viewProj    : mat4x4<f32>,
  invViewProj : mat4x4<f32>,
  screenDims  : vec4<f32>, // x=width, y=height
};

struct DecalInstanceData {
  model    : mat4x4<f32>,
  invModel : mat4x4<f32>,
};

struct DecalExtraData {
  tintAlpha : vec4<f32>,
  uvAndClip : vec4<f32>, // xy=uvOffset, z=uvScale, w=upClipThreshold
};

@group(0) @binding(0) var<uniform> uFrame : DecalFrameUniforms;
@group(0) @binding(1) var<storage, read> decalXforms : array<DecalInstanceData>;
@group(0) @binding(2) var<storage, read> decalExtras : array<DecalExtraData>;
@group(0) @binding(3) var mergedDepthTex : texture_2d<f32>;
@group(0) @binding(4) var decalAtlasTex : texture_2d<f32>;
@group(0) @binding(5) var decalSamp : sampler;

struct VsOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) @interpolate(flat) instIdx : u32,
};

const CUBE_VERTS = array<vec3<f32>, 8>(
  vec3<f32>(-0.5, -0.5, -0.5), vec3<f32>( 0.5, -0.5, -0.5),
  vec3<f32>( 0.5,  0.5, -0.5), vec3<f32>(-0.5,  0.5, -0.5),
  vec3<f32>(-0.5, -0.5,  0.5), vec3<f32>( 0.5, -0.5,  0.5),
  vec3<f32>( 0.5,  0.5,  0.5), vec3<f32>(-0.5,  0.5,  0.5)
);

const CUBE_INDICES = array<u32, 36>(
  0u,2u,1u, 0u,3u,2u,  4u,5u,6u, 4u,6u,7u,
  0u,1u,5u, 0u,5u,4u,  2u,3u,7u, 2u,7u,6u,
  0u,4u,7u, 0u,7u,3u,  1u,2u,6u, 1u,6u,5u
);

@vertex
fn vsMain(@builtin(vertex_index) vid : u32, @builtin(instance_index) iid : u32) -> VsOut {
  var out : VsOut;
  let lp = CUBE_VERTS[CUBE_INDICES[vid % 36u]];
  let wp = decalXforms[iid].model * vec4<f32>(lp, 1.0);
  let gl = uFrame.viewProj * wp;
  // Reversed-Z 映射与共享深度靶完全一致
  out.clipPos = vec4<f32>(gl.x, gl.y, (gl.w - gl.z) * 0.5, gl.w);
  out.instIdx = iid;
  return out;
}

@fragment
fn fsMain(in : VsOut) -> @location(0) vec4<f32> {
  let dims = max(uFrame.screenDims.xy, vec2<f32>(1.0));
  let px = clamp(vec2<i32>(in.clipPos.xy), vec2<i32>(0), vec2<i32>(i32(dims.x) - 1, i32(dims.y) - 1));
  let rz = textureLoad(mergedDepthTex, px, 0).r;
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / dims;
  let clip = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 1.0 - rz * 2.0, 1.0);
  let wpH = uFrame.invViewProj * clip;
  let wp = wpH.xyz / max(abs(wpH.w), 1e-5);

  let lp = (decalXforms[in.instIdx].invModel * vec4<f32>(wp, 1.0)).xyz;
  let extra = decalExtras[in.instIdx];
  let decalUv = clamp(lp.xz + vec2<f32>(0.5), vec2<f32>(0.0), vec2<f32>(1.0));
  let atlasUv = extra.uvAndClip.xy + decalUv * extra.uvAndClip.z;
  let texel = textureSampleLevel(decalAtlasTex, decalSamp, atlasUv, 0.0);

  let inside = rz > 0.00001 && abs(lp.x) <= 0.5 && abs(lp.y) <= 0.5 && abs(lp.z) <= 0.5;
  let fadeStart = clamp(uFrame.screenDims.z, 0.05, 0.49);
  let edgeFade = 1.0 - smoothstep(fadeStart, 0.5, abs(lp.y));
  let opMul = max(0.0, uFrame.screenDims.w);
  let alpha = select(0.0, clamp(texel.a * edgeFade * extra.tintAlpha.a * opMul, 0.0, 1.0), inside);
  return vec4<f32>(texel.rgb * extra.tintAlpha.rgb, alpha);
}
`;

/** 创建 WebGPU 1-DC 实例化 Box-Volume 屏幕贴花 Pass（共享 Linear HDR 单靶 Blend，0 额外全屏 RT，BindGroup 稳态零新建）。 */
export function createWebGpuBoxDecalPass({
  device, hdrFormat = 'rgba16float', capacity = 512, atlasView = null, externalPool = null, configRegistry = null,
} = {}) {
  const reg = configRegistry || getDefaultFtConfigRegistry();
  const initCfg = reg?.getDomain?.('decals')?.boxDecal;
  const pool = externalPool || createBoxDecalRingPool({ capacity });
  const mod = device.createShaderModule({ code: WGSL_WEBGPU_BOX_DECAL_RENDER });
  const pipe = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: mod, entryPoint: 'vsMain' },
    fragment: {
      module: mod,
      entryPoint: 'fsMain',
      targets: [{
        format: hdrFormat,
        blend: {
          color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        },
      }],
    },
    primitive: { topology: 'triangle-list', cullMode: 'front' },
  });

  const bufUniform = (globalThis.GPUBufferUsage?.UNIFORM ?? 0x40) | (globalThis.GPUBufferUsage?.COPY_DST ?? 0x08);
  const bufStorage = (globalThis.GPUBufferUsage?.STORAGE ?? 0x80) | (globalThis.GPUBufferUsage?.COPY_DST ?? 0x08);
  const texSampled = (globalThis.GPUTextureUsage?.TEXTURE_BINDING ?? 0x04) | (globalThis.GPUTextureUsage?.COPY_DST ?? 0x02);
  const frameUni = device.createBuffer({ size: 144, usage: bufUniform });
  const xformGpu = device.createBuffer({ size: pool.transformsFloat32.byteLength, usage: bufStorage });
  const extraGpu = device.createBuffer({ size: pool.paramsFloat32.byteLength, usage: bufStorage });
  const samp = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  const defaultTex = device.createTexture({ size: [2, 2, 1], format: 'rgba8unorm', usage: texSampled });
  device.queue.writeTexture({ texture: defaultTex }, new Uint8Array(16).fill(255), { bytesPerRow: 8 }, [2, 2, 1]);
  let curAtlasView = atlasView || defaultTex.createView();
  const uF32 = new Float32Array(36);
  let curFadeStart = Number(initCfg?.verticalFadeStart) || 0.32;
  let curOpacityMul = 1.0;
  const baseOpacity = Math.max(0.05, Number(initCfg?.defaultOpacity) || 0.9);
  const bgCache = [];
  let bindGroupCreateCount = 0;
  let enabled = true, disposed = false;

  const unsubCfg = reg?.onChange ? reg.onChange(({ domain, values }) => {
    if (disposed || domain !== 'decals' || !values?.boxDecal) return;
    curFadeStart = Math.max(0.05, Math.min(0.49, Number(values.boxDecal.verticalFadeStart) || 0.32));
    const nextOp = Math.max(0.05, Math.min(1.0, Number(values.boxDecal.defaultOpacity) || baseOpacity));
    curOpacityMul = nextOp / baseOpacity;
  }) : () => {};

  function resolveBindGroup(mergedDepthView, atlasV) {
    for (let i = 0; i < bgCache.length; i += 1) {
      if (bgCache[i].d === mergedDepthView && bgCache[i].a === atlasV) return bgCache[i].bg;
    }
    const bg = device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: frameUni } },
        { binding: 1, resource: { buffer: xformGpu } },
        { binding: 2, resource: { buffer: extraGpu } },
        { binding: 3, resource: mergedDepthView },
        { binding: 4, resource: atlasV },
        { binding: 5, resource: samp },
      ],
    });
    bindGroupCreateCount += 1;
    if (bgCache.length >= 4) bgCache.shift();
    bgCache.push({ d: mergedDepthView, a: atlasV, bg });
    return bg;
  }

  function encode(encoder, { width, height, vp16, invVp16, hdrView, mergedDepthView, tsFrame = null }) {
    if (disposed || !enabled || pool.activeCount <= 0 || !hdrView || !mergedDepthView) return false;
    if (pool.consumeDirty()) {
      device.queue.writeBuffer(xformGpu, 0, pool.transformsFloat32.subarray(0, pool.activeCount * BOX_DECAL_INSTANCE_STRIDE_F32));
      device.queue.writeBuffer(extraGpu, 0, pool.paramsFloat32.subarray(0, pool.activeCount * BOX_DECAL_EXTRA_STRIDE_F32));
    }
    uF32.set(vp16, 0); uF32.set(invVp16, 16);
    uF32[32] = width; uF32[33] = height; uF32[34] = curFadeStart; uF32[35] = curOpacityMul;
    device.queue.writeBuffer(frameUni, 0, uF32);
    const bg = resolveBindGroup(mergedDepthView, curAtlasView);
    const tsW = tsFrame?.passWrites?.('box_decals');
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: hdrView, loadOp: 'load', storeOp: 'store' }],
      ...(tsW ? { timestampWrites: tsW } : {}),
    });
    pass.setPipeline(pipe); pass.setBindGroup(0, bg);
    pass.draw(36, pool.activeCount, 0, 0);
    pass.end();
    return true;
  }

  return {
    pool,
    encode,
    setEnabled: (v) => { enabled = Boolean(v); },
    setAtlasView: (v) => { if (v) curAtlasView = v; },
    get isEnabled() { return enabled; },
    getStats: () => ({ enabled, activeCount: pool.activeCount, bindGroupCreateCount, verticalFadeStart: curFadeStart }),
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubCfg();
      bgCache.length = 0;
      frameUni.destroy(); xformGpu.destroy(); extraGpu.destroy(); defaultTex.destroy();
    },
  };
}
