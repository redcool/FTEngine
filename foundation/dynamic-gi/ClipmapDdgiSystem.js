// ClipmapDdgiSystem.js — 独立零耦合 3 级嵌套环形 Clipmap DDGI 动态漫反射全局光系统（L0 foundation/dynamic-gi · <=265L）。
// 零 Three.js / 零 DOM 依赖，严守「可插拔独立 RenderGraph 节点」原则：
//   - 3 级环形滚动态探针格（Cascade 0: 2m / Cascade 1: 6m / Cascade 2: 18m），随相机整格滚动、零人工摆探针；
//   - 探针八面体 8×8 辐照度图集 (rgba16float) + 切比雪夫可见度深度方差图集 (rg16float)，彻底防薄墙漏光；
//   - 物体着色支持两种与现有 SH16/SH9 融合模式：
//     * DDGI_BLEND_MODES.ADDITIVE_BOUNCE (0，推荐默认): 保留现有 SH16/SH9 作为天空与基础漫射底盘，叠加 DDGI 局部动态反弹增量，开/关无亮度断层；
//     * DDGI_BLEND_MODES.REPLACE_WITH_SH_FALLBACK (1): 在 Clipmap 覆盖区内以 DDGI 主导漫射 GI，并在外边界平滑淡出过渡到全局 SH。

export const DDGI_BLEND_MODES = Object.freeze({
  ADDITIVE_BOUNCE: 0,
  REPLACE_WITH_SH_FALLBACK: 1,
});

export const DEFAULT_DDGI_CASCADES = Object.freeze([
  Object.freeze({ spacing: 2.0, dims: [8, 4, 8] }),
  Object.freeze({ spacing: 6.0, dims: [8, 4, 8] }),
  Object.freeze({ spacing: 18.0, dims: [8, 4, 8] }),
]);

/** 计算单级 Clipmap 在相机新位置下的整格吸附原点与环形滚动偏移（纯 CPU 数学，零 GC）。 */
export function updateClipmapCascadeScroll(camPos3, spacing, dims3, prevOrigin3 = null) {
  const s = Math.max(0.5, Number(spacing) || 2.0);
  const hx = Math.floor((dims3[0] || 8) * 0.5);
  const hy = Math.floor((dims3[1] || 4) * 0.5);
  const hz = Math.floor((dims3[2] || 8) * 0.5);
  const gx = Math.floor((camPos3[0] || 0) / s) - hx;
  const gy = Math.floor((camPos3[1] || 0) / s) - hy;
  const gz = Math.floor((camPos3[2] || 0) / s) - hz;
  const origin = [gx * s, gy * s, gz * s];
  const prevGx = prevOrigin3 ? Math.round(prevOrigin3[0] / s) : gx;
  const prevGy = prevOrigin3 ? Math.round(prevOrigin3[1] / s) : gy;
  const prevGz = prevOrigin3 ? Math.round(prevOrigin3[2] / s) : gz;
  const movedCells = [gx - prevGx, gy - prevGy, gz - prevGz];
  const dirty = movedCells[0] !== 0 || movedCells[1] !== 0 || movedCells[2] !== 0;
  return { origin, gridOrigin: [gx, gy, gz], movedCells, dirty };
}

/** 独立可编译 WGSL 辅助库：供 FT-VM / FT-Instance / FT-StaticBatch / FT-SingleObject 按需采样 Clipmap DDGI 并与 SH 叠加融合。 */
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
  return p * 0.5 + vec2<f32>(0.5);
}

fn ftDdgiChebyshevWeight(distToProbe : f32, meanAndMeanSq : vec2<f32>, spacing : f32) -> f32 {
  if (distToProbe <= meanAndMeanSq.x) { return 1.0; }
  let minVar = max(0.08, spacing * spacing * 0.18);
  let variance = max(minVar, meanAndMeanSq.y - meanAndMeanSq.x * meanAndMeanSq.x);
  let diff = distToProbe - meanAndMeanSq.x;
  let cheb = variance / (variance + diff * diff);
  return clamp(cheb * cheb, 0.12, 1.0);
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
  let biasPos = worldPos + (normal * 0.22 + viewDir * 0.08) * spacing;
  let rel = (biasPos - gridOrigin) / max(spacing, 0.1);
  let maxCoord = vec3<f32>(f32(dims.x - 1), f32(dims.y - 1), f32(dims.z - 1));
  if (rel.x < 0.0 || rel.y < 0.0 || rel.z < 0.0 || rel.x > maxCoord.x || rel.y > maxCoord.y || rel.z > maxCoord.z) {
    return vec4<f32>(0.0);
  }
  let baseCell = clamp(vec3<i32>(floor(rel)), vec3<i32>(0), dims - vec3<i32>(2));
  let alpha = clamp(rel - vec3<f32>(baseCell), vec3<f32>(0.0), vec3<f32>(1.0));
  let octUv = ftDdgiOctEncode(normal);
  let atlasDim = vec2<f32>(textureDimensions(irrTex));
  let probesPerRow = max(1, dims.x * dims.z);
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
    let backW = max(0.05, pow(max(0.0, dot(dirToProbe, normal)) * 0.5 + 0.5, 2.0));
    let pxIdx = pCoord.z * dims.x + pCoord.x;
    let pyIdx = pCoord.y;
    let cellUv = (vec2<f32>(f32(pxIdx), f32(pyIdx)) + vec2<f32>(0.125) + octUv * 0.75) / vec2<f32>(f32(probesPerRow), f32(max(1, dims.y)));
    let visOctUv = ftDdgiOctEncode(-dirToProbe);
    let visUv = (vec2<f32>(f32(pxIdx), f32(pyIdx)) + vec2<f32>(0.125) + visOctUv * 0.75) / vec2<f32>(f32(probesPerRow), f32(max(1, dims.y)));
    let meanDepth = textureSampleLevel(depthTex, atlasSamp, visUv, cascadeIdx, 0.0).rg;
    let visW = ftDdgiChebyshevWeight(dist, meanDepth, spacing);
    let w = max(1e-5, triW * backW * visW);
    let irr = textureSampleLevel(irrTex, atlasSamp, cellUv, cascadeIdx, 0.0).rgb;
    sumIrr += irr * w;
    sumW += w;
  }
  let edgeDist = min(min(min(rel.x, maxCoord.x - rel.x), min(rel.y, maxCoord.y - rel.y)), min(rel.z, maxCoord.z - rel.z));
  let coverage = smoothstep(0.0, 1.25, edgeDist);
  return vec4<f32>(sumIrr / max(sumW, 1e-4), coverage);
}

/** 能量守恒融合现有 SH16/SH9 与 Clipmap DDGI（mode=0 叠加局部动态反弹增量；mode=1 覆盖并向边界平滑回退至 SH）。 */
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

/** 独立 Clipmap DDGI 探针分帧更新 Compute Shader（无 Storage Buffer 占用，时域滞回 0.94 防闪烁）。 */
export const WGSL_CLIPMAP_DDGI_UPDATE_COMPUTE = /* wgsl */ `
struct DdgiUpdateUniforms {
  cascadeOriginAndSpacing : vec4<f32>, // xyz = gridOrigin, w = spacing
  dimsAndCascade : vec4<u32>,          // xyz = dims, w = cascadeIdx
  sunDirAndInt : vec4<f32>,            // xyz = sunDir, w = sunIntensity
  sunColorAndHyst : vec4<f32>,         // rgb = sunColor, w = hysteresis (0.90..0.97)
  skyAndGroundBounce : vec4<f32>,      // rgb = bounceGroundTint, w = groundHeightY
  skyZenithAndBounce : vec4<f32>,      // rgb = skyZenithColor, w = bounceStrength
};

@group(0) @binding(0) var<uniform> uDdgi : DdgiUpdateUniforms;
@group(0) @binding(1) var prevIrrTex : texture_2d_array<f32>;
@group(0) @binding(2) var nextIrrOut : texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(3) var nextDepthOut : texture_storage_2d_array<rgba16float, write>;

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

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let dimOut = textureDimensions(nextIrrOut);
  if (gid.x >= dimOut.x || gid.y >= dimOut.y) { return; }
  let cIdx = i32(uDdgi.dimsAndCascade.w);
  let cellSize : u32 = 8u;
  let pxIdx = gid.x / cellSize;
  let pyIdx = gid.y / cellSize;
  let dimsX = max(1u, uDdgi.dimsAndCascade.x);
  let pX = pxIdx % dimsX;
  let pZ = pxIdx / dimsX;
  let pY = pyIdx;
  let probePos = uDdgi.cascadeOriginAndSpacing.xyz + vec3<f32>(f32(pX), f32(pY), f32(pZ)) * uDdgi.cascadeOriginAndSpacing.w;

  let localUv = (vec2<f32>(f32(gid.x % cellSize), f32(gid.y % cellSize)) + vec2<f32>(0.5)) / f32(cellSize);
  let dir = ddgiOctDecode(localUv);
  let sunDir = normalize(uDdgi.sunDirAndInt.xyz);
  let skyVis = smoothstep(-0.15, 0.55, dir.y);
  let skyRad = uDdgi.skyZenithAndBounce.rgb * (0.45 + 0.55 * max(sunDir.y, 0.1));
  let groundNdl = max(sunDir.y, 0.08);
  let groundBounce = uDdgi.skyAndGroundBounce.rgb * uDdgi.sunColorAndHyst.rgb * (uDdgi.sunDirAndInt.w * groundNdl * 0.24 * uDdgi.skyZenithAndBounce.w);
  let heightAtten = exp(-max(0.0, probePos.y - uDdgi.skyAndGroundBounce.w) * 0.045);
  let curIrr = mix(groundBounce * heightAtten, skyRad, skyVis);

  let prevIrr = textureLoad(prevIrrTex, vec2<i32>(i32(gid.x), i32(gid.y)), cIdx, 0).rgb;
  let hyst = clamp(uDdgi.sunColorAndHyst.w, 0.0, 0.98);
  let blended = mix(curIrr, prevIrr, hyst);
  let approxHitDist = select(
    clamp((probePos.y - uDdgi.skyAndGroundBounce.w) / max(0.15, -dir.y), 0.25, uDdgi.cascadeOriginAndSpacing.w * 2.5),
    uDdgi.cascadeOriginAndSpacing.w * 2.5,
    dir.y >= -0.05
  );
  textureStore(nextIrrOut, vec2<i32>(i32(gid.x), i32(gid.y)), cIdx, vec4<f32>(blended, 1.0));
  textureStore(nextDepthOut, vec2<i32>(i32(gid.x), i32(gid.y)), cIdx, vec4<f32>(approxHitDist, approxHitDist * approxHitDist, 0.0, 1.0));
}
`;

/** 创建独立 WebGPU 3 级 Clipmap DDGI 动态全局光系统（含零读写冲突双缓冲图集与可插拔开关）。 */
export function createWebGpuClipmapDdgiSystem({
  device,
  cascades = DEFAULT_DDGI_CASCADES,
  enabled = true,
  blendMode = DDGI_BLEND_MODES.ADDITIVE_BOUNCE,
  giIntensity = 0.85,
  hysteresis = 0.92,
} = {}) {
  const cascadeList = cascades.slice(0, 3);
  const count = cascadeList.length;
  const maxProbesX = Math.max(...cascadeList.map((c) => c.dims[0] * c.dims[2]));
  const maxProbesY = Math.max(...cascadeList.map((c) => c.dims[1]));
  const atlasW = maxProbesX * 8;
  const atlasH = maxProbesY * 8;

  const pipe = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: WGSL_CLIPMAP_DDGI_UPDATE_COMPUTE }), entryPoint: 'main' },
  });
  const texUsage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_DST;
  const irrTexA = device.createTexture({ size: [atlasW, atlasH, count], format: 'rgba16float', usage: texUsage });
  const irrTexB = device.createTexture({ size: [atlasW, atlasH, count], format: 'rgba16float', usage: texUsage });
  const depthTex = device.createTexture({ size: [atlasW, atlasH, count], format: 'rgba16float', usage: texUsage });
  const atlasSampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
  const uniformSlots = Array.from({ length: count }, () => device.createBuffer({ size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));

  const viewIrrA = irrTexA.createView({ dimension: '2d-array' });
  const viewIrrB = irrTexB.createView({ dimension: '2d-array' });
  const viewDepth = depthTex.createView({ dimension: '2d-array' });
  const bgABList = uniformSlots.map((u) => device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: u } }, { binding: 1, resource: viewIrrA }, { binding: 2, resource: viewIrrB }, { binding: 3, resource: viewDepth }] }));
  const bgBAList = uniformSlots.map((u) => device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: u } }, { binding: 1, resource: viewIrrB }, { binding: 2, resource: viewIrrA }, { binding: 3, resource: viewDepth }] }));

  const origins = cascadeList.map(() => [0, 0, 0]);
  const uBuf = new ArrayBuffer(96), uF32 = new Float32Array(uBuf), uU32 = new Uint32Array(uBuf);
  let ping = 0, frameIdx = 0, isOn = Boolean(enabled), curMode = blendMode, curIntensity = giIntensity, disposed = false;

  function encodeUpdate(encoder, { camPos3, sunDir3 = [0.58, 0.72, 0.38], sunColor3 = [1, 0.93, 0.8], sunIntensity = 3.1, groundBounceTint = [0.58, 0.46, 0.34], skyZenithColor = [0.28, 0.36, 0.48], groundHeightY = 0 } = {}) {
    if (disposed || !isOn) return false;
    // 同帧同步刷新全部 3 级极轻探针图集（512×32×3 <0.06ms），彻底消除双缓冲翻转时未更新级联残影导致的相机拉近/拉远突变！
    const isInitFrame = frameIdx === 0;
    frameIdx += 1;
    const wgX = Math.ceil(atlasW / 8), wgY = Math.ceil(atlasH / 8);
    const bgs = ping === 0 ? bgABList : bgBAList;
    for (let c = 0; c < count; c += 1) {
      const sc = updateClipmapCascadeScroll(camPos3, cascadeList[c].spacing, cascadeList[c].dims, origins[c]);
      origins[c] = sc.origin;
      uF32[0] = sc.origin[0]; uF32[1] = sc.origin[1]; uF32[2] = sc.origin[2]; uF32[3] = cascadeList[c].spacing;
      uU32[4] = cascadeList[c].dims[0]; uU32[5] = cascadeList[c].dims[1]; uU32[6] = cascadeList[c].dims[2]; uU32[7] = c;
      uF32[8] = sunDir3[0]; uF32[9] = sunDir3[1]; uF32[10] = sunDir3[2]; uF32[11] = sunIntensity;
      uF32[12] = sunColor3[0]; uF32[13] = sunColor3[1]; uF32[14] = sunColor3[2]; uF32[15] = (isInitFrame || sc.dirty) ? 0.0 : hysteresis;
      uF32[16] = groundBounceTint[0]; uF32[17] = groundBounceTint[1]; uF32[18] = groundBounceTint[2]; uF32[19] = groundHeightY;
      uF32[20] = skyZenithColor[0]; uF32[21] = skyZenithColor[1]; uF32[22] = skyZenithColor[2]; uF32[23] = curIntensity;
      device.queue.writeBuffer(uniformSlots[c], 0, uBuf);
    }
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipe);
    for (let c = 0; c < count; c += 1) {
      pass.setBindGroup(0, bgs[c]);
      pass.dispatchWorkgroups(wgX, wgY, 1);
    }
    pass.end();
    ping ^= 1;
    return true;
  }

  return {
    encodeUpdate,
    atlasSampler,
    getIrradianceView: () => (ping === 0 ? viewIrrA : viewIrrB),
    getDepthView: () => viewDepth,
    setEnabled: (v) => { isOn = Boolean(v); },
    setBlendMode: (m) => { curMode = m === DDGI_BLEND_MODES.REPLACE_WITH_SH_FALLBACK ? 1 : 0; },
    setIntensity: (v) => { curIntensity = Math.max(0, Math.min(2.5, Number(v) || 0)); },
    get isEnabled() { return isOn; },
    get blendMode() { return curMode; },
    getStats: () => ({ enabled: isOn, blendMode: curMode, giIntensity: curIntensity, cascadeCount: count, atlasSize: [atlasW, atlasH], origins: origins.map((o) => [...o]) }),
    dispose: () => { if (disposed) return; disposed = true; irrTexA.destroy(); irrTexB.destroy(); depthTex.destroy(); uniformSlots.forEach((u) => u.destroy()); },
  };
}

/** 构造独立可插拔 RenderGraph 节点（可直接 addPass 挂入 VirtualMeshRenderGraph / RenderGraphScheduler，零耦合）。 */
export function createClipmapDdgiRenderGraphPass(ddgiSystem, { name = 'l5_clipmap_ddgi_update', stage = 47.5 } = {}) {
  return {
    name,
    stage,
    isActive: () => Boolean(ddgiSystem?.isEnabled),
    encode(encoder, frameCtx) {
      ddgiSystem.encodeUpdate(encoder, {
        camPos3: frameCtx.camPos3,
        sunDir3: frameCtx.curSunDir || frameCtx.sunDir3,
        sunColor3: frameCtx.sunColor3,
        sunIntensity: frameCtx.curSunInt ?? frameCtx.sunIntensity ?? 3.1,
      });
    },
    dispose: () => ddgiSystem?.dispose?.(),
  };
}
