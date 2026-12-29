// WebGpuSoftParticlesPass.js — WebGPU 1-DC GPU 软粒子管线（峡谷风沙/浮尘/火星，L0 foundation/post-process · <=345L）。
// 零 Three.js / 零 DOM 依赖、0 Storage Buffer、0 额外全屏 RT、0-discard 硬件 Blend 直接混入共享 Linear HDR 靶：
//   - 读合流 Reversed-Z 深度靶（_MergedDepth）经 invViewProj 精确还原世界距离差，实现柔和深度羽化（杜绝烟尘插入岩壁/地面硬切缝）；
//   - 读屏幕空间阴影图（_SsShadow）让浮尘/沙雾天然接收太阳阴影并叠加太阳前向 Mie 散射高光；
//   - 直连 atmosphere-post.json softParticles Schema 热更 + 严格惰性 GPU 分配。

import { getDefaultFtConfigRegistry } from '../config-system/index.js';

export const SOFT_PARTICLES_DEFAULTS = Object.freeze({
  particleCount: 220,
  spawnRadiusMeters: 42.0,
  spawnHeightMeters: 20.0,
  softRangeMeters: 2.2,
  intensity: 0.72,
  particleSizeMeters: 1.85,
  windSpeed: 1.4,
});

/** 独立可编译 WGSL：1-DC 实例化朝向相机软粒子 Billboard（0 Storage Buffer、0-discard、Reversed-Z 软深度羽化 + 太阳阴影接收）。 */
export const WGSL_WEBGPU_SOFT_PARTICLES_RENDER = /* wgsl */ `
struct SoftParticleUniforms {
  viewProj       : mat4x4<f32>,
  invViewProj    : mat4x4<f32>,
  camPosAndTime  : vec4<f32>, // xyz=camPos, w=timeSec
  camRightAndRad : vec4<f32>, // xyz=camRight, w=spawnRadiusMeters
  camUpAndHeight : vec4<f32>, // xyz=camUp, w=spawnHeightMeters
  sunDirAndSize  : vec4<f32>, // xyz=sunDir, w=particleSizeMeters
  sunColAndInt   : vec4<f32>, // xyz=sunColor, w=intensity
  screenAndSoft  : vec4<f32>, // x=width, y=height, z=softRangeMeters, w=windSpeed
};

@group(0) @binding(0) var<uniform> uSoft : SoftParticleUniforms;
@group(0) @binding(1) var mergedDepthTex : texture_2d<f32>;
@group(0) @binding(2) var ssShadowTex : texture_2d<f32>;

struct VsOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) localUv       : vec2<f32>,
  @location(1) worldPos      : vec3<f32>,
  @location(2) dustToneAndA  : vec4<f32>, // rgb=particleTint, a=kind(0=dust,1=ember)
};

const QUAD_CORNERS = array<vec2<f32>, 6>(
  vec2<f32>(-1.0, -1.0), vec2<f32>( 1.0, -1.0), vec2<f32>( 1.0,  1.0),
  vec2<f32>(-1.0, -1.0), vec2<f32>( 1.0,  1.0), vec2<f32>(-1.0,  1.0)
);

fn hash11(p : f32) -> f32 {
  let x = fract(p * 0.1031);
  let y = x * (x + 33.33);
  return fract(y * (y + y));
}

fn wrapCoord(v : f32, span : f32) -> f32 {
  let halfSpan = span * 0.5;
  return fract((v + halfSpan) / max(span, 0.01)) * span - halfSpan;
}

@vertex
fn vsMain(@builtin(vertex_index) vid : u32, @builtin(instance_index) iid : u32) -> VsOut {
  var out : VsOut;
  let fid = f32(iid) + 1.0;
  let h0 = hash11(fid * 1.17);
  let h1 = hash11(fid * 2.93 + 17.0);
  let h2 = hash11(fid * 5.41 + 43.0);
  let h3 = hash11(fid * 8.13 + 91.0);

  let spanXZ = max(6.0, uSoft.camRightAndRad.w * 2.0);
  let spanY = max(4.0, uSoft.camUpAndHeight.w);
  let t = uSoft.camPosAndTime.w;
  let wind = uSoft.screenAndSoft.w;

  // 在相机周围循环包裹的三维风沙与微火星体积盒（无缝随镜头跟随，0 边界跳变）
  let driftX = (h0 - 0.5) * spanXZ + t * (1.2 + h3 * 1.8) * wind + sin(t * 0.45 + fid) * 1.4;
  let driftY = (h1 - 0.5) * spanY + sin(t * 0.35 + fid * 1.7) * 0.9 - t * (0.12 + 0.18 * h2);
  let driftZ = (h2 - 0.5) * spanXZ + t * (0.55 + h0 * 0.9) * wind + cos(t * 0.38 + fid * 0.8) * 1.1;

  let center = vec3<f32>(
    uSoft.camPosAndTime.x + wrapCoord(driftX - uSoft.camPosAndTime.x, spanXZ),
    uSoft.camPosAndTime.y + wrapCoord(driftY - uSoft.camPosAndTime.y, spanY),
    uSoft.camPosAndTime.z + wrapCoord(driftZ - uSoft.camPosAndTime.z, spanXZ)
  );

  let isEmber = select(0.0, 1.0, h3 > 0.86);
  let baseSize = max(0.08, uSoft.sunDirAndSize.w);
  let size = select(baseSize * (0.55 + h0 * 1.25), baseSize * (0.09 + h1 * 0.12), isEmber > 0.5);

  let corner = QUAD_CORNERS[vid % 6u];
  let rot = t * (0.12 + h2 * 0.25) * select(1.0, -1.0, h1 > 0.5) + h0 * 6.28318;
  let cs = cos(rot);
  let sn = sin(rot);
  let rCorner = vec2<f32>(corner.x * cs - corner.y * sn, corner.x * sn + corner.y * cs);

  let rightV = normalize(uSoft.camRightAndRad.xyz);
  let upV = normalize(uSoft.camUpAndHeight.xyz);
  let wp = center + (rightV * rCorner.x + upV * rCorner.y) * size;

  let gl = uSoft.viewProj * vec4<f32>(wp, 1.0);
  out.clipPos = vec4<f32>(gl.x, gl.y, (gl.w - gl.z) * 0.5, gl.w);
  out.localUv = corner;
  out.worldPos = wp;
  let dustTint = mix(vec3<f32>(0.74, 0.58, 0.42), vec3<f32>(0.90, 0.76, 0.56), h1);
  let emberTint = vec3<f32>(2.4, 0.88, 0.28);
  out.dustToneAndA = vec4<f32>(mix(dustTint, emberTint, isEmber), isEmber);
  return out;
}

@fragment
fn fsMain(in : VsOut) -> @location(0) vec4<f32> {
  let r2 = dot(in.localUv, in.localUv);
  let radial = pow(clamp(1.0 - r2, 0.0, 1.0), select(1.65, 2.6, in.dustToneAndA.a > 0.5));

  let dims = max(uSoft.screenAndSoft.xy, vec2<f32>(1.0));
  let px = clamp(vec2<i32>(in.clipPos.xy), vec2<i32>(0), vec2<i32>(i32(dims.x) - 1, i32(dims.y) - 1));
  let sceneRz = textureLoad(mergedDepthTex, px, 0).r;

  // Reversed-Z 软深度羽化：还原场景表面世界距离，与粒子世界距离做平滑渐隐（杜绝贴地硬切缝）
  let camPos = uSoft.camPosAndTime.xyz;
  let partVec = in.worldPos - camPos;
  let partDist = length(partVec);
  var softFade : f32 = 1.0;
  if (sceneRz > 0.00001) {
    let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / dims;
    let clip = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 1.0 - sceneRz * 2.0, 1.0);
    let sceneH = uSoft.invViewProj * clip;
    let sceneWp = sceneH.xyz / max(abs(sceneH.w), 1e-5);
    let sceneDist = length(sceneWp - camPos);
    let gap = sceneDist - partDist;
    softFade = smoothstep(0.0, max(0.15, uSoft.screenAndSoft.z), gap);
  }

  let nearFade = smoothstep(1.2, 4.5, partDist);
  let farFade = 1.0 - smoothstep(uSoft.camRightAndRad.w * 0.55, uSoft.camRightAndRad.w * 0.98, partDist);
  let ssLit = clamp(textureLoad(ssShadowTex, px, 0).r, 0.12, 1.0);

  let viewDir = partVec / max(partDist, 1e-4);
  let sunDir = normalize(uSoft.sunDirAndSize.xyz);
  let forwardScatter = pow(max(dot(viewDir, sunDir), 0.0), 4.0) * 0.55;
  let litCol = in.dustToneAndA.rgb * (vec3<f32>(0.32, 0.30, 0.28) + uSoft.sunColAndInt.rgb * (0.68 + forwardScatter) * ssLit);
  let finalCol = mix(litCol, in.dustToneAndA.rgb, in.dustToneAndA.a);

  let baseOp = select(0.24, 0.88, in.dustToneAndA.a > 0.5);
  let alpha = clamp(radial * softFade * nearFade * farFade * baseOp * uSoft.sunColAndInt.w, 0.0, 0.92);
  return vec4<f32>(finalCol, alpha);
}
`;

function deriveCamBasisFromVp(vp16) {
  // 从列主序 ViewProj 矩阵提取世界空间 Right / Up 方向（避免调用方额外传相机轴；严格保留 0 分量，防朝向 ±X/±Y 倾斜 45°）
  const rx = Number(vp16[0]) || 0, ry = Number(vp16[4]) || 0, rz = Number(vp16[8]) || 0;
  const rLen = Math.hypot(rx, ry, rz);
  const ux = Number(vp16[1]) || 0, uy = Number(vp16[5]) || 0, uz = Number(vp16[9]) || 0;
  const uLen = Math.hypot(ux, uy, uz);
  return {
    right: rLen > 1e-6 ? [rx / rLen, ry / rLen, rz / rLen] : [1, 0, 0],
    up: uLen > 1e-6 ? [ux / uLen, uy / uLen, uz / uLen] : [0, 1, 0],
  };
}

function finiteOr(v, fallback) {
  if (v === '' || v === null || v === undefined || typeof v === 'boolean') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** 创建 WebGPU 1-DC 软粒子渲染 Pass（默认关闭、严格惰性 GPU 分配、0 Storage Buffer、直连 atmosphere-post.json 热更新）。 */
export function createWebGpuSoftParticlesPass({
  device = null,
  configRegistry = null,
  hdrFormat = 'rgba16float',
  enabled = undefined,
  particleCount = undefined,
  spawnRadiusMeters = undefined,
  spawnHeightMeters = SOFT_PARTICLES_DEFAULTS.spawnHeightMeters,
  softRangeMeters = undefined,
  intensity = undefined,
  particleSizeMeters = undefined,
  windSpeed = undefined,
} = {}) {
  const reg = configRegistry || getDefaultFtConfigRegistry();
  const cfg0 = reg?.getDomain?.('atmosphere-post')?.softParticles;
  let isEnabled = Boolean(enabled ?? cfg0?.enabled ?? false);
  let count = Math.max(16, Math.min(2048, Math.trunc(finiteOr(particleCount ?? cfg0?.particleCount, SOFT_PARTICLES_DEFAULTS.particleCount))));
  let curRadius = Math.max(4, finiteOr(spawnRadiusMeters ?? cfg0?.spawnRadiusMeters, SOFT_PARTICLES_DEFAULTS.spawnRadiusMeters));
  let curHeight = Math.max(2, finiteOr(spawnHeightMeters, SOFT_PARTICLES_DEFAULTS.spawnHeightMeters));
  let curSoftRange = Math.max(0.15, finiteOr(softRangeMeters ?? cfg0?.softRangeMeters, SOFT_PARTICLES_DEFAULTS.softRangeMeters));
  let curIntensity = Math.max(0, Math.min(2.5, finiteOr(intensity ?? cfg0?.intensity, SOFT_PARTICLES_DEFAULTS.intensity)));
  let curSize = Math.max(0.1, finiteOr(particleSizeMeters ?? cfg0?.particleSizeMeters, SOFT_PARTICLES_DEFAULTS.particleSizeMeters));
  let curWind = Math.max(-10, Math.min(10, finiteOr(windSpeed ?? cfg0?.windSpeed, SOFT_PARTICLES_DEFAULTS.windSpeed)));
  let bindGroupCreateCount = 0;
  let disposed = false;

  function applyConfig(c, syncEnabled = true) {
    if (!c) return;
    if (syncEnabled) isEnabled = Boolean(c.enabled);
    count = Math.max(16, Math.min(2048, Math.trunc(finiteOr(c.particleCount, count))));
    curRadius = Math.max(4, Math.min(200, finiteOr(c.spawnRadiusMeters, curRadius)));
    curSoftRange = Math.max(0.15, Math.min(20, finiteOr(c.softRangeMeters, curSoftRange)));
    curIntensity = Math.max(0, Math.min(2.5, finiteOr(c.intensity, curIntensity)));
    curSize = Math.max(0.1, Math.min(10, finiteOr(c.particleSizeMeters, curSize)));
    curWind = Math.max(-10, Math.min(10, finiteOr(c.windSpeed, curWind)));
  }
  const unsubConfig = reg?.onChange ? reg.onChange(({ domain, values, changedPath }) => {
    if (!disposed && domain === 'atmosphere-post') applyConfig(values?.softParticles, !changedPath || changedPath === '*' || changedPath === 'softParticles.enabled');
  }) : () => {};

  let pipe = null, uniBuf = null, fallbackShadowTex = null, fallbackShadowView = null;
  let cachedBg = null, cachedDepthView = null, cachedShadowView = null;
  const uF32 = new Float32Array(56); // 2 * mat4(32) + 6 * vec4(24) = 56 f32 = 224B

  function ensureGpuResources() {
    if (pipe || !device || disposed) return Boolean(pipe);
    const mod = device.createShaderModule({ code: WGSL_WEBGPU_SOFT_PARTICLES_RENDER });
    pipe = device.createRenderPipeline({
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
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    const bufUsage = (globalThis.GPUBufferUsage?.UNIFORM ?? 0x40) | (globalThis.GPUBufferUsage?.COPY_DST ?? 0x8);
    const texUsage = (globalThis.GPUTextureUsage?.TEXTURE_BINDING ?? 4) | (globalThis.GPUTextureUsage?.COPY_DST ?? 2);
    uniBuf = device.createBuffer({ size: uF32.byteLength, usage: bufUsage });
    fallbackShadowTex = device.createTexture({
      size: [1, 1, 1], format: 'rgba8unorm',
      usage: texUsage,
    });
    device.queue.writeTexture({ texture: fallbackShadowTex }, new Uint8Array([255, 255, 255, 255]), { bytesPerRow: 4 }, [1, 1, 1]);
    fallbackShadowView = fallbackShadowTex.createView();
    return true;
  }

  function encode(encoder, {
    width = 1,
    height = 1,
    vp16,
    invVp16,
    camPos3 = [0, 0, 0],
    camRight3 = null,
    camUp3 = null,
    sunDir3 = [0.5, 0.7, 0.5],
    sunColor3 = [1.0, 0.92, 0.78],
    timeSec = 0,
    hdrView = null,
    mergedDepthView = null,
    ssShadowView = null,
    tsFrame = null,
  } = {}) {
    if (disposed || !isEnabled || curIntensity <= 0.001 || !hdrView || !mergedDepthView || !vp16 || !invVp16) return false;
    if (!ensureGpuResources()) return false;

    const basis = (camRight3 && camUp3) ? { right: camRight3, up: camUp3 } : deriveCamBasisFromVp(vp16);
    uF32.set(vp16, 0);
    uF32.set(invVp16, 16);
    uF32[32] = finiteOr(camPos3[0], 0); uF32[33] = finiteOr(camPos3[1], 0); uF32[34] = finiteOr(camPos3[2], 0); uF32[35] = finiteOr(timeSec, 0);
    uF32[36] = basis.right[0]; uF32[37] = basis.right[1]; uF32[38] = basis.right[2]; uF32[39] = curRadius;
    uF32[40] = basis.up[0]; uF32[41] = basis.up[1]; uF32[42] = basis.up[2]; uF32[43] = curHeight;
    uF32[44] = finiteOr(sunDir3[0], 0.5); uF32[45] = finiteOr(sunDir3[1], 0.7); uF32[46] = finiteOr(sunDir3[2], 0.5); uF32[47] = curSize;
    uF32[48] = finiteOr(sunColor3[0], 1.0); uF32[49] = finiteOr(sunColor3[1], 0.92); uF32[50] = finiteOr(sunColor3[2], 0.78); uF32[51] = curIntensity;
    uF32[52] = Math.max(1, width); uF32[53] = Math.max(1, height); uF32[54] = curSoftRange; uF32[55] = curWind;
    device.queue.writeBuffer(uniBuf, 0, uF32);

    const effectiveShadowView = ssShadowView || fallbackShadowView;
    if (!cachedBg || cachedDepthView !== mergedDepthView || cachedShadowView !== effectiveShadowView) {
      cachedDepthView = mergedDepthView;
      cachedShadowView = effectiveShadowView;
      cachedBg = device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniBuf } },
          { binding: 1, resource: mergedDepthView },
          { binding: 2, resource: effectiveShadowView },
        ],
      });
      bindGroupCreateCount += 1;
    }
    const tsW = tsFrame?.passWrites?.('soft_particles');
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: hdrView, loadOp: 'load', storeOp: 'store' }],
      ...(tsW ? { timestampWrites: tsW } : {}),
    });
    pass.setPipeline(pipe);
    pass.setBindGroup(0, cachedBg);
    pass.draw(6, count, 0, 0);
    pass.end();
    return true;
  }

  return {
    encode,
    applyConfig,
    setEnabled: (v) => { isEnabled = Boolean(v); },
    setIntensity: (v) => { curIntensity = Math.max(0, Math.min(2.5, finiteOr(v, curIntensity))); },
    setSoftRange: (v) => { curSoftRange = Math.max(0.15, Math.min(20, finiteOr(v, curSoftRange))); },
    setParticleCount: (n) => { count = Math.max(16, Math.min(2048, Math.trunc(finiteOr(n, count)))); },
    setParticleSize: (s) => { curSize = Math.max(0.1, Math.min(10, finiteOr(s, curSize))); },
    setWindSpeed: (w) => { curWind = Math.max(-10, Math.min(10, finiteOr(w, curWind))); },
    setSpawnRadius: (r) => { curRadius = Math.max(4, Math.min(200, finiteOr(r, curRadius))); },
    get isEnabled() { return isEnabled; },
    get isGpuAllocated() { return Boolean(pipe); },
    getStats: () => ({
      enabled: isEnabled,
      gpuAllocated: Boolean(pipe),
      particleCount: count,
      spawnRadiusMeters: curRadius,
      softRangeMeters: curSoftRange,
      particleSizeMeters: curSize,
      intensity: curIntensity,
      windSpeed: curWind,
      bindGroupCreateCount,
    }),
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubConfig();
      uniBuf?.destroy?.();
      fallbackShadowTex?.destroy?.();
      pipe = null; uniBuf = null; fallbackShadowTex = null; fallbackShadowView = null;
      cachedBg = null; cachedDepthView = null; cachedShadowView = null;
    },
  };
}
