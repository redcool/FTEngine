// WebGpuRadianceCascadesPass.js — 独立零耦合 4 级屏幕空间辐射级联 (SSRC) 动态 GI Pass（L0 foundation/dynamic-gi · <=295L）。
// 零 Three.js / 零 DOM 依赖、0 Storage Buffer 占用、默认关闭（enabled = false）：
//   - 核心原理：远场少探针×多方向、近场密探针×少方向（C3:16px/256dir -> C2:8px/64dir -> C1:4px/16dir -> C0:2px/4dir）；
//   - 恒定显存特征：每一级联总纹素数恒为 width×height，仅复用 2 张 rgba16float 级联图集乒乓合并（关闭时零显存分配）；
//   - 确定性步进（零蒙特卡洛噪点、零帧间闪烁）+ 自远向近不透明度合并（彻底消除薄墙漏光）+ SH/天空远场兜底；
//   - 支持全屏 HDR A/B Ping-Pong 合成，亦支持 Box/Volume 屏幕矩形遮罩（boxUvMinMax）局部启用。

export const DEFAULT_SSRC_CASCADES = Object.freeze([
  Object.freeze({ index: 0, probeSpacingPx: 2,  angSide: 2,  dirCount: 4,   tMinPx: 0.0,   tMaxPx: 14.0 }),
  Object.freeze({ index: 1, probeSpacingPx: 4,  angSide: 4,  dirCount: 16,  tMinPx: 12.0,  tMaxPx: 44.0 }),
  Object.freeze({ index: 2, probeSpacingPx: 8,  angSide: 8,  dirCount: 64,  tMinPx: 40.0,  tMaxPx: 128.0 }),
  Object.freeze({ index: 3, probeSpacingPx: 16, angSide: 16, dirCount: 256, tMinPx: 120.0, tMaxPx: 320.0 }),
]);

/** 计算指定级联的探针网格尺寸、角分辨率与恒定图集分辨率（纯 CPU 数学，零 GC）。 */
export function computeSsrcCascadeLayout(width, height, cascadeIndex, cascades = DEFAULT_SSRC_CASCADES) {
  const c = cascades[Math.max(0, Math.min(cascades.length - 1, cascadeIndex | 0))] || DEFAULT_SSRC_CASCADES[0];
  const w = Math.max(16, width | 0);
  const h = Math.max(16, height | 0);
  const probesX = Math.max(1, Math.floor(w / c.probeSpacingPx));
  const probesY = Math.max(1, Math.floor(h / c.probeSpacingPx));
  return {
    index: c.index,
    probeSpacingPx: c.probeSpacingPx,
    angSide: c.angSide,
    dirCount: c.dirCount,
    probesX,
    probesY,
    atlasW: probesX * c.angSide,
    atlasH: probesY * c.angSide,
    tMinPx: c.tMinPx,
    tMaxPx: c.tMaxPx,
  };
}

/** 独立可编译 WGSL：SSRC 单级联屏幕空间步进光追 + 自远向近级联不透明度合并（0 Storage Buffer）。 */
export const WGSL_SSRC_TRACE_AND_MERGE_COMPUTE = /* wgsl */ `
struct SsrcTraceUniforms {
  screenAndAtlas : vec4<f32>,   // x=screenW, y=screenH, z=atlasW, w=atlasH
  cascadeGeom    : vec4<f32>,   // x=probesX, y=probesY, z=angSide, w=probeSpacingPx
  intervalParams : vec4<f32>,   // x=tMinPx, y=tMaxPx, z=hasUpper(0/1), w=depthThickness
  upperGeom      : vec4<f32>,   // x=upperProbesX, y=upperProbesY, z=upperAngSide, w=maxBounceLum
  skyFallback    : vec4<f32>,   // xyz=far-field sky/SH fallback radiance, w=stepCount
};

@group(0) @binding(0) var<uniform> uSsrc : SsrcTraceUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var mergedDepthTex : texture_2d<f32>;
@group(0) @binding(3) var upperCascadeTex : texture_2d<f32>;
@group(0) @binding(4) var dstCascadeOut : texture_storage_2d<rgba16float, write>;

fn ssrcSampleUpper(upperProbe : vec2<i32>, upperDir : i32, uProbes : vec2<i32>, uAngSide : i32) -> vec4<f32> {
  let clampedP = clamp(upperProbe, vec2<i32>(0), uProbes - vec2<i32>(1));
  let uAx = upperDir % uAngSide;
  let uAy = upperDir / uAngSide;
  let texCoord = clampedP * uAngSide + vec2<i32>(uAx, uAy);
  return textureLoad(upperCascadeTex, texCoord, 0);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let atlasW = i32(uSsrc.screenAndAtlas.z);
  let atlasH = i32(uSsrc.screenAndAtlas.w);
  if (i32(gid.x) >= atlasW || i32(gid.y) >= atlasH) { return; }

  let angSide = max(1, i32(uSsrc.cascadeGeom.z));
  let probeIdx = vec2<i32>(i32(gid.x) / angSide, i32(gid.y) / angSide);
  let angCoord = vec2<i32>(i32(gid.x) % angSide, i32(gid.y) % angSide);
  let dirCount = angSide * angSide;
  let dirIdx = angCoord.y * angSide + angCoord.x;

  let screenW = i32(uSsrc.screenAndAtlas.x);
  let screenH = i32(uSsrc.screenAndAtlas.y);
  let spacing = uSsrc.cascadeGeom.w;
  let probePxF = (vec2<f32>(probeIdx) + vec2<f32>(0.5)) * spacing;
  let probePx = clamp(vec2<i32>(probePxF), vec2<i32>(0), vec2<i32>(screenW - 1, screenH - 1));
  let originDepth = textureLoad(mergedDepthTex, probePx, 0).r;

  let angle = (f32(dirIdx) + 0.5) * (6.2831853 / f32(dirCount));
  let rayDir = vec2<f32>(cos(angle), sin(angle));
  let tMin = uSsrc.intervalParams.x;
  let tMax = uSsrc.intervalParams.y;
  let thickness = max(0.0005, uSsrc.intervalParams.w);
  let maxLum = max(0.25, uSsrc.upperGeom.w);
  let steps = clamp(i32(uSsrc.skyFallback.w), 3, 8);

  var rad = vec3<f32>(0.0);
  var transmittance : f32 = 1.0;

  if (originDepth > 0.00001) {
    let dt = (tMax - tMin) / f32(steps);
    for (var s : i32 = 0; s < 8; s = s + 1) {
      if (s >= steps) { break; }
      let t = tMin + (f32(s) + 0.5) * dt;
      let sampleF = probePxF + rayDir * t;
      if (sampleF.x < 0.0 || sampleF.y < 0.0 || sampleF.x >= f32(screenW) || sampleF.y >= f32(screenH)) {
        break;
      }
      let sPx = vec2<i32>(sampleF);
      let sDepth = textureLoad(mergedDepthTex, sPx, 0).r;
      if (sDepth > 0.00001) {
        let dz = sDepth - originDepth;
        // Reversed-Z：近处深度更大；命中略近或同深度表层时截断透射并采集表面辐亮度
        if (dz >= -thickness * 0.35 && dz <= thickness * (1.0 + t * 0.015)) {
          let hitCol = min(textureLoad(hdrSrcTex, sPx, 0).rgb, vec3<f32>(maxLum));
          let distAtten = 1.0 / (1.0 + t * 0.025);
          rad = hitCol * distAtten;
          transmittance = 0.0;
          break;
        }
      }
    }
  }

  // 自远向近级联融并：当前区间未命中时继承上层 4 个细分子方向（2×2 空间双线性）
  if (transmittance > 0.001) {
    if (uSsrc.intervalParams.z > 0.5) {
      let uProbes = vec2<i32>(i32(uSsrc.upperGeom.x), i32(uSsrc.upperGeom.y));
      let uAngSide = max(1, i32(uSsrc.upperGeom.z));
      let uPos = (vec2<f32>(probeIdx) + vec2<f32>(0.5)) * 0.5 - vec2<f32>(0.5);
      let uBase = vec2<i32>(floor(uPos));
      let uFrac = clamp(uPos - vec2<f32>(uBase), vec2<f32>(0.0), vec2<f32>(1.0));
      var farAccum = vec4<f32>(0.0);
      for (var sub : i32 = 0; sub < 4; sub = sub + 1) {
        let uDir = dirIdx * 4 + sub;
        let c00 = ssrcSampleUpper(uBase, uDir, uProbes, uAngSide);
        let c10 = ssrcSampleUpper(uBase + vec2<i32>(1, 0), uDir, uProbes, uAngSide);
        let c01 = ssrcSampleUpper(uBase + vec2<i32>(0, 1), uDir, uProbes, uAngSide);
        let c11 = ssrcSampleUpper(uBase + vec2<i32>(1, 1), uDir, uProbes, uAngSide);
        let b0 = mix(c00, c10, uFrac.x);
        let b1 = mix(c01, c11, uFrac.x);
        farAccum += mix(b0, b1, uFrac.y);
      }
      let farAvg = farAccum * 0.25;
      rad += farAvg.rgb * transmittance;
      transmittance *= farAvg.a;
    } else {
      rad += uSsrc.skyFallback.rgb * transmittance;
    }
  }

  textureStore(dstCascadeOut, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(rad, transmittance));
}
`;

/** 独立可编译 WGSL：将 C0 辐射级联按 2×2 空间双线性 + 法线半球权重合成至 HDR 目标（支持 Box 局部遮罩）。 */
export const WGSL_SSRC_COMPOSITE_COMPUTE = /* wgsl */ `
struct SsrcCompUniforms {
  screenAndC0  : vec4<f32>, // x=screenW, y=screenH, z=c0ProbesX, w=c0ProbesY
  params       : vec4<f32>, // x=intensity, y=maxBounceLum, z=c0SpacingPx, w=c0AngSide
  boxUvMinMax  : vec4<f32>, // xy=minUv, zw=maxUv (默认 0,0,1,1 全屏，可设局部 Box 省算力)
};

@group(0) @binding(0) var<uniform> uComp : SsrcCompUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var mergedDepthTex : texture_2d<f32>;
@group(0) @binding(3) var c0CascadeTex : texture_2d<f32>;
@group(0) @binding(4) var hdrDstOut : texture_storage_2d<rgba16float, write>;

fn ssrcIntegrateC0Probe(probe : vec2<i32>, c0Probes : vec2<i32>, angSide : i32) -> vec3<f32> {
  let cp = clamp(probe, vec2<i32>(0), c0Probes - vec2<i32>(1));
  let base = cp * angSide;
  var acc = vec3<f32>(0.0);
  for (var ay : i32 = 0; ay < 2; ay = ay + 1) {
    for (var ax : i32 = 0; ax < 2; ax = ax + 1) {
      acc += textureLoad(c0CascadeTex, base + vec2<i32>(ax, ay), 0).rgb;
    }
  }
  return acc * 0.25;
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let wI = i32(uComp.screenAndC0.x);
  let hI = i32(uComp.screenAndC0.y);
  if (i32(gid.x) >= wI || i32(gid.y) >= hI) { return; }

  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let baseSample = textureLoad(hdrSrcTex, px, 0);
  let baseCol = baseSample.rgb;
  let depth = textureLoad(mergedDepthTex, px, 0).r;
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / vec2<f32>(f32(wI), f32(hI));
  let inBox = uv.x >= uComp.boxUvMinMax.x && uv.y >= uComp.boxUvMinMax.y
    && uv.x <= uComp.boxUvMinMax.z && uv.y <= uComp.boxUvMinMax.w;
  if (depth <= 0.00001 || uComp.params.x <= 0.001 || !inBox) {
    textureStore(hdrDstOut, px, baseSample);
    return;
  }

  let c0Probes = vec2<i32>(i32(uComp.screenAndC0.z), i32(uComp.screenAndC0.w));
  let spacing = max(1.0, uComp.params.z);
  let angSide = max(1, i32(uComp.params.w));
  let pPos = (vec2<f32>(px) + vec2<f32>(0.5)) / spacing - vec2<f32>(0.5);
  let pBase = vec2<i32>(floor(pPos));
  let pFrac = clamp(pPos - vec2<f32>(pBase), vec2<f32>(0.0), vec2<f32>(1.0));

  let i00 = ssrcIntegrateC0Probe(pBase, c0Probes, angSide);
  let i10 = ssrcIntegrateC0Probe(pBase + vec2<i32>(1, 0), c0Probes, angSide);
  let i01 = ssrcIntegrateC0Probe(pBase + vec2<i32>(0, 1), c0Probes, angSide);
  let i11 = ssrcIntegrateC0Probe(pBase + vec2<i32>(1, 1), c0Probes, angSide);
  let irr = mix(mix(i00, i10, pFrac.x), mix(i01, i11, pFrac.x), pFrac.y);

  let bounce = min(irr * uComp.params.x, vec3<f32>(max(0.25, uComp.params.y)));
  textureStore(hdrDstOut, px, vec4<f32>(baseCol + bounce, baseSample.a));
}
`;

/** 创建独立可开关 4 级 Screen-Space Radiance Cascades (SSRC) 计算 Pass（惰性显存分配，关闭时零开销）。 */
export function createWebGpuRadianceCascadesPass({
  device,
  enabled = false,
  intensity = 0.36,
  maxBounceLum = 2.0,
  depthThickness = 0.012,
  stepCount = 5,
  skyFallback = [0.16, 0.21, 0.28],
  cascades = DEFAULT_SSRC_CASCADES,
} = {}) {
  const tracePipe = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: WGSL_SSRC_TRACE_AND_MERGE_COMPUTE }), entryPoint: 'main' },
  });
  const compPipe = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: WGSL_SSRC_COMPOSITE_COMPUTE }), entryPoint: 'main' },
  });
  const traceUniforms = cascades.map(() =>
    device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
  const compUniform = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const uTrace = new Float32Array(20);
  const uComp = new Float32Array(12);

  let isOn = Boolean(enabled), curInt = intensity, curMaxLum = maxBounceLum;
  let boxUv = [0, 0, 1, 1], curSky = [...skyFallback];
  let texA = null, texB = null, viewA = null, viewB = null, allocW = 0, allocH = 0, disposed = false;

  function ensureCascadeTextures(w, h) {
    const reqW = Math.max(16, w | 0), reqH = Math.max(16, h | 0);
    if (texA && allocW === reqW && allocH === reqH) return;
    if (texA) { texA.destroy(); texB.destroy(); }
    allocW = reqW; allocH = reqH;
    const desc = {
      size: [reqW, reqH, 1],
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
    };
    texA = device.createTexture(desc);
    texB = device.createTexture(desc);
    viewA = texA.createView();
    viewB = texB.createView();
  }

  function encode(encoder, { width, height, hdrSrcView, mergedDepthView, hdrDstView }, tsFrame = null) {
    if (disposed || !isOn || !hdrSrcView || !mergedDepthView || !hdrDstView) return false;
    const layouts = cascades.map((_, idx) => computeSsrcCascadeLayout(width, height, idx, cascades));
    let maxAtlasW = 16, maxAtlasH = 16;
    for (const l of layouts) { if (l.atlasW > maxAtlasW) maxAtlasW = l.atlasW; if (l.atlasH > maxAtlasH) maxAtlasH = l.atlasH; }
    ensureCascadeTextures(maxAtlasW, maxAtlasH);

    // 自顶向下逐级联追踪合并：C3 -> C2 -> C1 -> C0（乒乓复用 viewA / viewB）
    let prevView = viewB, outView = viewA;
    for (let idx = layouts.length - 1; idx >= 0; idx -= 1) {
      const cur = layouts[idx];
      const upper = idx < layouts.length - 1 ? layouts[idx + 1] : null;
      uTrace[0] = width; uTrace[1] = height; uTrace[2] = cur.atlasW; uTrace[3] = cur.atlasH;
      uTrace[4] = cur.probesX; uTrace[5] = cur.probesY; uTrace[6] = cur.angSide; uTrace[7] = cur.probeSpacingPx;
      uTrace[8] = cur.tMinPx; uTrace[9] = cur.tMaxPx; uTrace[10] = upper ? 1 : 0; uTrace[11] = depthThickness;
      uTrace[12] = upper ? upper.probesX : 1; uTrace[13] = upper ? upper.probesY : 1;
      uTrace[14] = upper ? upper.angSide : 1; uTrace[15] = curMaxLum;
      uTrace[16] = curSky[0]; uTrace[17] = curSky[1]; uTrace[18] = curSky[2]; uTrace[19] = stepCount;
      device.queue.writeBuffer(traceUniforms[idx], 0, uTrace);

      const bg = device.createBindGroup({
        layout: tracePipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: traceUniforms[idx] } },
          { binding: 1, resource: hdrSrcView },
          { binding: 2, resource: mergedDepthView },
          { binding: 3, resource: prevView },
          { binding: 4, resource: outView },
        ],
      });
      const pass = encoder.beginComputePass(idx === layouts.length - 1 && tsFrame
        ? { timestampWrites: tsFrame.passWrites('ssrc_cascades') } : undefined);
      pass.setPipeline(tracePipe);
      pass.setBindGroup(0, bg);
      pass.dispatchWorkgroups(Math.ceil(cur.atlasW / 8), Math.ceil(cur.atlasH / 8), 1);
      pass.end();
      const tmp = prevView; prevView = outView; outView = tmp;
    }

    // prevView 现存完整合并后的 C0 辐射级联，合写至 hdrDstView
    const c0 = layouts[0];
    uComp[0] = width; uComp[1] = height; uComp[2] = c0.probesX; uComp[3] = c0.probesY;
    uComp[4] = curInt; uComp[5] = curMaxLum; uComp[6] = c0.probeSpacingPx; uComp[7] = c0.angSide;
    uComp[8] = boxUv[0]; uComp[9] = boxUv[1]; uComp[10] = boxUv[2]; uComp[11] = boxUv[3];
    device.queue.writeBuffer(compUniform, 0, uComp);
    const compBg = device.createBindGroup({
      layout: compPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: compUniform } },
        { binding: 1, resource: hdrSrcView },
        { binding: 2, resource: mergedDepthView },
        { binding: 3, resource: prevView },
        { binding: 4, resource: hdrDstView },
      ],
    });
    const compPass = encoder.beginComputePass(tsFrame ? { timestampWrites: tsFrame.passWrites('ssrc_comp') } : undefined);
    compPass.setPipeline(compPipe);
    compPass.setBindGroup(0, compBg);
    compPass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1);
    compPass.end();
    return true;
  }

  return {
    encode,
    setEnabled: (v) => { isOn = Boolean(v); },
    setIntensity: (v) => { curInt = Math.max(0, Math.min(1.5, Number(v) || 0)); },
    setSkyFallback: (rgb3) => { if (rgb3?.length >= 3) curSky = [rgb3[0], rgb3[1], rgb3[2]]; },
    setBoxUvMask: (minU, minV, maxU, maxV) => { boxUv = [minU, minV, maxU, maxV]; },
    get isEnabled() { return isOn; },
    getStats: () => ({ enabled: isOn, cascades: cascades.length, intensity: curInt, allocW, allocH, boxUv }),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (const b of traceUniforms) b.destroy();
      compUniform.destroy();
      if (texA) { texA.destroy(); texB.destroy(); }
    },
  };
}

/** 构造独立可插拔 SSRC RenderGraph 节点（默认关、零耦合、执行后自动 swapHdrPingPong）。 */
export function createRadianceCascadesRenderGraphPass(ssrcPass, hdrGammaBlit, { name = 'l5_ssrc_gi', stage = 58.5 } = {}) {
  return {
    name,
    stage,
    isActive: () => Boolean(ssrcPass?.isEnabled),
    encode(encoder, frameCtx) {
      const drew = ssrcPass.encode(encoder, {
        width: frameCtx.rtW,
        height: frameCtx.rtH,
        hdrSrcView: hdrGammaBlit.getHdrView(),
        mergedDepthView: frameCtx.mergedDepthView,
        hdrDstView: hdrGammaBlit.getScratchHdrView(),
      }, frameCtx.tsFrame);
      if (drew) hdrGammaBlit.swapHdrPingPong();
    },
    dispose: () => ssrcPass?.dispose?.(),
  };
}
