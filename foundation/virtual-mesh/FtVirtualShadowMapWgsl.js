// FtVirtualShadowMapWgsl.js — L0 UE5 风格虚拟阴影图 VSM 全套原生 WGSL 着色器（Pass 1 屏幕深度按需页请求反馈 + Pass 2 子页清深/静态页恢复 + Pass 3 亚像素采样与页热力调试，<=260L）。
// 零 StorageBuffer 增量设计：TileResolve 仅绑定 3 张只读纹理（vsmPhysicalPoolTex / vsmPageTableTex / vsmClipmapMetaTex），严守 8/8 StorageBuffer 与 <=16 SampledTextures！

/** Pass 1 · 屏幕深度按需反馈 Compute：从 mergedDepthTex 反推世界坐标与最优 Clipmap 级，向 8KB 位掩码原子标记可见虚拟页（屏幕外 0 请求）。 */
export const WGSL_VSM_PAGE_REQUEST_COMPUTE = /* wgsl */ `
struct VsmFeedbackUniforms {
  invViewProj : mat4x4<f32>,
  dimsAndStep : vec4<u32>, // x=fullW, y=fullH, z=sampleStep(4), w=clipmapLevels(4)
};

@group(0) @binding(0) var<uniform> uVsmFb : VsmFeedbackUniforms;
@group(0) @binding(1) var mergedDepthTex : texture_2d<f32>;
@group(0) @binding(2) var vsmClipmapMetaTex : texture_2d<f32>;
@group(0) @binding(3) var<storage, read_write> requestBitmask : array<atomic<u32>>;

fn vsmFbReconstructWp(uv : vec2<f32>, revZ : f32) -> vec3<f32> {
  let ndc = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 1.0 - 2.0 * revZ, 1.0);
  let w4 = uVsmFb.invViewProj * ndc;
  return w4.xyz / select(select(-1e-6, 1e-6, w4.w >= 0.0), w4.w, abs(w4.w) > 1e-6);
}

fn vsmFbLoadClipVp(level : i32) -> mat4x4<f32> {
  return mat4x4<f32>(
    textureLoad(vsmClipmapMetaTex, vec2<i32>(0, level), 0),
    textureLoad(vsmClipmapMetaTex, vec2<i32>(1, level), 0),
    textureLoad(vsmClipmapMetaTex, vec2<i32>(2, level), 0),
    textureLoad(vsmClipmapMetaTex, vec2<i32>(3, level), 0)
  );
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let stepU = max(1u, uVsmFb.dimsAndStep.z);
  let px = gid.x * stepU + (stepU >> 1u);
  let py = gid.y * stepU + (stepU >> 1u);
  if (px >= uVsmFb.dimsAndStep.x || py >= uVsmFb.dimsAndStep.y) { return; }
  let revZ = textureLoad(mergedDepthTex, vec2<i32>(i32(px), i32(py)), 0).r;
  if (revZ <= 0.00001) { return; }
  let fullRes = vec2<f32>(max(f32(uVsmFb.dimsAndStep.x), 1.0), max(f32(uVsmFb.dimsAndStep.y), 1.0));
  let wp = vsmFbReconstructWp((vec2<f32>(f32(px), f32(py)) + vec2<f32>(0.5)) / fullRes, revZ);
  let levels = min(4i, i32(max(1u, uVsmFb.dimsAndStep.w)));

  for (var c : i32 = 0; c < levels; c = c + 1) {
    let vp = vsmFbLoadClipVp(c);
    let clip = vp * vec4<f32>(wp, 1.0);
    let invW = 1.0 / max(clip.w, 0.0001);
    let u = clip.x * invW * 0.5 + 0.5;
    let v = 0.5 - clip.y * invW * 0.5;
    let z = (clip.z * 0.5 + clip.w * 0.5) * invW;
    if (u >= 0.005 && u <= 0.995 && v >= 0.005 && v <= 0.995 && z >= 0.001 && z <= 0.999) {
      let info0 = textureLoad(vsmClipmapMetaTex, vec2<i32>(4, c), 0);
      let ox = i32(round(info0.x));
      let oy = i32(round(info0.y));
      let relX = clamp(i32(floor(u * 128.0)), 0, 127);
      let relY = clamp(i32(floor(v * 128.0)), 0, 127);
      let wx = (ox - 64) + relX;
      let wy = (oy + 63) - relY;
      let vpx = u32(wx) & 127u;
      let vpy = u32(wy) & 127u;
      let flatIdx = u32(c) * 16384u + vpy * 128u + vpx;
      let wordIdx = flatIdx >> 5u;
      if (wordIdx < arrayLength(&requestBitmask)) {
        atomicOr(&requestBitmask[wordIdx], 1u << (flatIdx & 31u));
      }
      return;
    }
  }
}
`;

/** Pass 2A · 物理页池单页 128×128 裁剪清深顶点着色器（配合 depthLoadOp:'load' + setScissorRect 绝不破坏邻页缓存）。 */
export const WGSL_VSM_PAGE_CLEAR_VERT = /* wgsl */ `
@vertex
fn main(@builtin(vertex_index) vid : u32) -> @builtin(position) vec4<f32> {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  return vec4<f32>(p[vid], 1.0, 1.0);
}
`;

/** Pass 2B · 物理页池静态基页深度恢复着色器（WebGPU 合规 textureLoad → @builtin(frag_depth) + setScissorRect，规避 depth32float 局部拷贝限制）。 */
export const WGSL_VSM_PAGE_COPY_SHADER = /* wgsl */ `
@group(0) @binding(0) var srcVsmStaticPool : texture_depth_2d;
@vertex
fn vs_main(@builtin(vertex_index) vid : u32) -> @builtin(position) vec4<f32> {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  return vec4<f32>(p[vid], 1.0, 1.0);
}
@fragment
fn fs_main(@builtin(position) fc : vec4<f32>) -> @builtin(frag_depth) f32 {
  return textureLoad(srcVsmStaticPool, vec2<i32>(fc.xy), 0);
}
`;

/** Pass 3 · 嵌合至 WebGpuTileMaterialResolve 的 VSM 虚拟页表查表 + 1px 护边 4-Tap 旋转 PCF 采样 + 页缓存热力可视化调试函数。 */
export const WGSL_VSM_SHADOW_SAMPLER_HELPER = /* wgsl */ `
fn ftVsmLoadClipVp(metaTex : texture_2d<f32>, level : i32) -> mat4x4<f32> {
  return mat4x4<f32>(
    textureLoad(metaTex, vec2<i32>(0, level), 0),
    textureLoad(metaTex, vec2<i32>(1, level), 0),
    textureLoad(metaTex, vec2<i32>(2, level), 0),
    textureLoad(metaTex, vec2<i32>(3, level), 0)
  );
}

fn ftVsmIgnAngle(fragXy : vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(fragXy, vec2<f32>(0.06711056, 0.00583715)))) * 6.2831853;
}

// 返回 vec4(shadowLit, clipmapLevel, debugState(0=unmapped,1=hit,2=rendered,3=dynamic), pageBorderDist)
fn ftSampleVsmVirtualShadow(
  poolTex : texture_depth_2d,
  pageTex : texture_2d<u32>,
  metaTex : texture_2d<f32>,
  cmpSamp : sampler_comparison,
  wp : vec3<f32>,
  nGeom : vec3<f32>,
  sunDir : vec3<f32>,
  fragXy : vec2<f32>,
  pcfRadius : f32
) -> vec4<f32> {
  let metaDims = textureDimensions(metaTex);
  let pageDims = textureDimensions(pageTex);
  if (metaDims.x < 6u || metaDims.y < 4u || pageDims.x < 128u || pageDims.y < 512u) {
    return vec4<f32>(1.0, 0.0, 0.0, 1.0);
  }
  let slope = clamp(1.0 - max(dot(nGeom, sunDir), 0.0), 0.0, 1.0);
  let ang = ftVsmIgnAngle(fragXy);
  let ca = cos(ang); let sa = sin(ang);
  var offs = array<vec2<f32>, 4>(
    vec2<f32>(0.85, 0.35), vec2<f32>(-0.85, -0.35),
    vec2<f32>(-0.35, 0.85), vec2<f32>(0.35, -0.85)
  );

  for (var c : i32 = 0; c < 4; c = c + 1) {
    let info1 = textureLoad(metaTex, vec2<i32>(5, c), 0);
    let poolInv = info1.x;
    let pagePx = max(32.0, info1.y);
    if (poolInv <= 1e-6) { continue; }
    let nBias = info1.w * (1.0 + slope * 1.65);
    let clip = ftVsmLoadClipVp(metaTex, c) * vec4<f32>(wp + nGeom * nBias, 1.0);
    let invW = 1.0 / max(clip.w, 0.0001);
    let u = clip.x * invW * 0.5 + 0.5;
    let v = 0.5 - clip.y * invW * 0.5;
    let z = (clip.z * 0.5 + clip.w * 0.5) * invW;
    if (u <= 0.004 || u >= 0.996 || v <= 0.004 || v >= 0.996 || z <= 0.001 || z >= 0.999) { continue; }

    let info0 = textureLoad(metaTex, vec2<i32>(4, c), 0);
    let ox = i32(round(info0.x));
    let oy = i32(round(info0.y));
    let gx = u * 128.0; let gy = v * 128.0;
    let relX = clamp(i32(floor(gx)), 0, 127);
    let relY = clamp(i32(floor(gy)), 0, 127);
    let localU = fract(gx); let localV = fract(gy);
    let wx = (ox - 64) + relX;
    let wy = (oy + 63) - relY;
    let vpx = i32(u32(wx) & 127u);
    let vpy = i32(u32(wy) & 127u);
    let entry = textureLoad(pageTex, vec2<i32>(vpx, c * 128 + vpy), 0).r;
    if ((entry & 1u) == 0u) { continue; }

    let physX = f32((entry >> 1u) & 63u);
    let physY = f32((entry >> 7u) & 63u);
    let dbgState = f32((entry >> 13u) & 3u);
    let guard = 1.0 / pagePx;
    let safeLocal = clamp(vec2<f32>(localU, localV), vec2<f32>(guard), vec2<f32>(1.0 - guard));
    let tileOriginPx = vec2<f32>(physX, physY) * pagePx;
    let pMin = (tileOriginPx + vec2<f32>(1.0)) * poolInv;
    let pMax = (tileOriginPx + vec2<f32>(pagePx - 1.0)) * poolInv;
    let baseUv = (tileOriginPx + safeLocal * pagePx) * poolInv;
    let zSafe = clamp(z - info1.z * (1.0 + slope * 1.5), 0.0, 1.0);
    let rad = poolInv * clamp(pcfRadius, 0.5, 2.5);
    var lit : f32 = 0.0;
    for (var k : i32 = 0; k < 4; k = k + 1) {
      let o = offs[k];
      let rot = vec2<f32>(o.x * ca - o.y * sa, o.x * sa + o.y * ca) * rad;
      lit += textureSampleCompareLevel(poolTex, cmpSamp, clamp(baseUv + rot, pMin, pMax), zSafe);
    }
    let border = min(min(localU, 1.0 - localU), min(localV, 1.0 - localV));
    return vec4<f32>(lit * 0.25, f32(c), dbgState, border);
  }
  return vec4<f32>(1.0, 3.0, 0.0, 1.0);
}

// UE5 VSM 物理页网格与缓存状态可视化叠加：绿=静态缓存命中 / 红=本帧新绘 / 蓝=动态脏页 / 橙=回退未命中
fn ftApplyVsmDebugOverlay(baseCol : vec3<f32>, vsmDbg : vec4<f32>) -> vec3<f32> {
  let st = i32(round(vsmDbg.z));
  var tint = vec3<f32>(0.82, 0.56, 0.16);
  if (st == 1) { tint = vec3<f32>(0.12, 0.88, 0.42); }
  else if (st == 2) { tint = vec3<f32>(0.96, 0.22, 0.24); }
  else if (st == 3) { tint = vec3<f32>(0.20, 0.56, 0.98); }
  let isBorder = vsmDbg.w < 0.022;
  let blended = mix(baseCol, tint, 0.34);
  return select(blended, mix(tint, vec3<f32>(1.0), 0.35), isBorder);
}
`;
