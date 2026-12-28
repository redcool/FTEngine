// DynamicGiPipelineSwitcher.js — 独立零耦合动态 GI 策略热切换器（默认 sh16 零分配/零开销，L0 foundation/dynamic-gi · <=225L）。
// 践行「默认 SH16/9 基线 0 干扰 + 惰性创建可插拔 GI 零件」：
//   - sh16         : 默认 SH16/9 基础全局光（零额外 Pass、零显存占用、100% 原始基线帧率）
//   - color_mipmap : 上一帧 ColorTexture 高级 Mipmap 四象限低频动态色溢（~0.03ms，移动友好）
//   - clipmap_ddgi : 3 级嵌套环形 Clipmap DDGI 探针 + SH 叠加（无漏光动态漫射）
//   - ssrc         : 4 级屏幕空间辐射级联 SSRC（确定性零噪点）
//   - ssgi         : 6 方向屏幕空间短距反弹光后处理

import { getDefaultFtConfigRegistry } from '../config-system/index.js';
import {
  DEFAULT_DDGI_CASCADES,
  WGSL_CLIPMAP_DDGI_SAMPLE_HELPER,
  createWebGpuClipmapDdgiSystem,
} from './ClipmapDdgiSystem.js';
import { createWebGpuSsgiPostPass } from './WebGpuSsgiPostPass.js';
import { createWebGpuRadianceCascadesPass } from './WebGpuRadianceCascadesPass.js';
import { createWebGpuColorMipmapGiPass } from './ColorMipmapDynamicGi.js';

export const DYNAMIC_GI_MODES = Object.freeze({
  SH16: 'sh16',
  COLOR_MIPMAP: 'color_mipmap',
  CLIPMAP_DDGI: 'clipmap_ddgi',
  SSRC: 'ssrc',
  SSGI: 'ssgi',
});

export const DYNAMIC_GI_MODE_OPTIONS = Object.freeze([
  Object.freeze({ value: 'sh16', label: 'SH16/9 基础全局光（默认 · 0 额外开销）' }),
  Object.freeze({ value: 'color_mipmap', label: 'ColorMipmap 上一帧高Mip动态色溢（~0.03ms）' }),
  Object.freeze({ value: 'clipmap_ddgi', label: 'Clipmap DDGI (3级探针) + SH 叠加' }),
  Object.freeze({ value: 'ssrc', label: 'SSRC 4级屏幕空间辐射级联（确定性零噪点）' }),
  Object.freeze({ value: 'ssgi', label: 'SSGI 屏幕空间 6向反弹光（后处理）' }),
]);

/** 独立可编译 WGSL Compute：将 3 级 Clipmap DDGI 探针图集按合流深度重建世界坐标后叠加至 HDR 靶（0 Storage Buffer）。 */
export const WGSL_DDGI_POST_COMPOSITE_COMPUTE = /* wgsl */ `
struct DdgiPostUniforms {
  invViewProj  : mat4x4<f32>,
  dimsAndInt   : vec4<f32>, // x=width, y=height, z=intensity, w=maxBounceLum
  camPosAndPad : vec4<f32>, // xyz=camPos
  c0OrigSpace  : vec4<f32>, // xyz=origin, w=spacing
  c1OrigSpace  : vec4<f32>,
  c2OrigSpace  : vec4<f32>,
};

@group(0) @binding(0) var<uniform> uDp : DdgiPostUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var mergedDepthTex : texture_2d<f32>;
@group(0) @binding(3) var ddgiIrrTex : texture_2d_array<f32>;
@group(0) @binding(4) var ddgiDepthTex : texture_2d_array<f32>;
@group(0) @binding(5) var atlasSamp : sampler;
@group(0) @binding(6) var hdrDstOut : texture_storage_2d<rgba16float, write>;

${WGSL_CLIPMAP_DDGI_SAMPLE_HELPER}

fn ddgiPostWorldPos(px : vec2<i32>, dims : vec2<f32>, rzDepth : f32) -> vec3<f32> {
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / dims;
  // uDp.invViewProj 已在 CPU FP64 预乘 Reversed-Z 变换矩阵，彻底杜绝 1.0 - 2*rz 在 f32 中的有效位灾难性抵消与深度色带！
  let clip = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, rzDepth, 1.0);
  let wp = uDp.invViewProj * clip;
  return wp.xyz / select(max(wp.w, 1e-6), min(wp.w, -1e-6), wp.w < 0.0);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let wI = i32(uDp.dimsAndInt.x);
  let hI = i32(uDp.dimsAndInt.y);
  if (i32(gid.x) >= wI || i32(gid.y) >= hI) { return; }

  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let baseSample = textureLoad(hdrSrcTex, px, 0);
  let baseCol = baseSample.rgb;
  let dC = textureLoad(mergedDepthTex, px, 0).r;
  let intensity = uDp.dimsAndInt.z;
  if (dC <= 0.00001 || intensity <= 0.001) {
    textureStore(hdrDstOut, px, baseSample);
    return;
  }

  let dims = vec2<f32>(f32(wI), f32(hI));
  let wpC = ddgiPostWorldPos(px, dims, dC);
  let dR = max(0.00001, textureLoad(mergedDepthTex, vec2<i32>(min(wI - 1, px.x + 1), px.y), 0).r);
  let dL = max(0.00001, textureLoad(mergedDepthTex, vec2<i32>(max(0, px.x - 1), px.y), 0).r);
  let dU = max(0.00001, textureLoad(mergedDepthTex, vec2<i32>(px.x, max(0, px.y - 1)), 0).r);
  let dD = max(0.00001, textureLoad(mergedDepthTex, vec2<i32>(px.x, min(hI - 1, px.y + 1)), 0).r);
  let dxVec = select(wpC - ddgiPostWorldPos(vec2<i32>(max(0, px.x - 1), px.y), dims, dL), ddgiPostWorldPos(vec2<i32>(min(wI - 1, px.x + 1), px.y), dims, dR) - wpC, abs(dR - dC) <= abs(dC - dL));
  let dyVec = select(wpC - ddgiPostWorldPos(vec2<i32>(px.x, min(hI - 1, px.y + 1)), dims, dD), ddgiPostWorldPos(vec2<i32>(px.x, max(0, px.y - 1)), dims, dU) - wpC, abs(dU - dC) <= abs(dC - dD));
  let nRaw = cross(dxVec, dyVec);
  let v = normalize(uDp.camPosAndPad.xyz - wpC);
  var n = normalize(select(vec3<f32>(0.0, 1.0, 0.0), nRaw, dot(nRaw, nRaw) > 1e-12));
  if (dot(n, v) < 0.0) { n = -n; }
  let gDims = vec3<i32>(8, 4, 8);

  // 从外到内（Cascade 2 → Cascade 1 → Cascade 0）嵌套混合，确保覆盖区内 cov 严格连续无台阶色带！
  let d2 = ftSampleDdgiCascade(ddgiIrrTex, ddgiDepthTex, atlasSamp, 2, wpC, n, v, uDp.c2OrigSpace.xyz, uDp.c2OrigSpace.w, gDims);
  let d1 = ftSampleDdgiCascade(ddgiIrrTex, ddgiDepthTex, atlasSamp, 1, wpC, n, v, uDp.c1OrigSpace.xyz, uDp.c1OrigSpace.w, gDims);
  let d0 = ftSampleDdgiCascade(ddgiIrrTex, ddgiDepthTex, atlasSamp, 0, wpC, n, v, uDp.c0OrigSpace.xyz, uDp.c0OrigSpace.w, gDims);
  let w2 = smoothstep(0.0, 1.0, d2.a);
  let w1 = smoothstep(0.0, 1.0, d1.a);
  let w0 = smoothstep(0.0, 1.0, d0.a);
  var ddgiCol = d2.rgb;
  var ddgiCov = w2;
  ddgiCol = mix(ddgiCol, d1.rgb, w1);
  ddgiCov = max(ddgiCov, w1);
  ddgiCol = mix(ddgiCol, d0.rgb, w0);
  ddgiCov = max(ddgiCov, w0);

  // 保持 R/G/B 白平衡的柔和漫射反弹增量（移除导致蓝偏色带的硬减 0.18 截断）
  let bounce = max(ddgiCol, vec3<f32>(0.0)) * (ddgiCov * intensity * 0.28);
  let clamped = min(bounce, vec3<f32>(max(0.25, uDp.dimsAndInt.w)));
  textureStore(hdrDstOut, px, vec4<f32>(baseCol + clamped, baseSample.a));
}
`;

/** 创建惰性动态 GI 模式切换器（默认 sh16 时零显存、零 Pass、零开销；自动响应 lighting-gi.json 热改即时生效）。 */
export function createWebGpuDynamicGiSwitcher({
  device,
  initialMode = DYNAMIC_GI_MODES.SH16,
  configRegistry = getDefaultFtConfigRegistry(),
} = {}) {
  let mode = Object.values(DYNAMIC_GI_MODES).includes(initialMode) ? initialMode : DYNAMIC_GI_MODES.SH16;
  let colorMipPass = null, ssrcPass = null, ssgiPass = null, ddgiSys = null, ddgiCompPipe = null, ddgiCompUni = null;
  const uDdgiF32 = new Float32Array(36);
  let disposed = false;

  const unsub = configRegistry.onChange(({ domain, values, changedPath }) => {
    if (domain !== 'lighting-gi' || !values) return;
    if (changedPath === 'defaultMode' || changedPath === '*') {
      if (Object.values(DYNAMIC_GI_MODES).includes(values.defaultMode)) mode = values.defaultMode;
    }
    if (colorMipPass && values.colorMipmap) colorMipPass.applyConfig?.(values.colorMipmap);
    if (ssrcPass && values.ssrc) ssrcPass.setIntensity(values.ssrc.intensity);
    if (ssgiPass && values.ssgi) {
      ssgiPass.setIntensity(values.ssgi.intensity);
      ssgiPass.setMaxRadiusPx(values.ssgi.maxRadiusPx);
    }
    if (ddgiSys && values.clipmapDdgi) {
      ddgiSys.setIntensity(values.clipmapDdgi.giIntensity);
      ddgiSys.setBlendMode(values.clipmapDdgi.blendMode);
    }
  });

  function ensureDdgiComp() {
    if (ddgiSys) return;
    ddgiSys = createWebGpuClipmapDdgiSystem({ device, enabled: true, giIntensity: 0.48 });
    ddgiCompPipe = device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code: WGSL_DDGI_POST_COMPOSITE_COMPUTE }), entryPoint: 'main' },
    });
    ddgiCompUni = device.createBuffer({ size: 144, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  /** 直接挂入 WebGpuVirtualMeshRenderer.renderFrame({ onTransparentOverlay }) 即可无侵入生效！ */
  function encodeOverlay(encoder, f) {
    if (disposed || mode === DYNAMIC_GI_MODES.SH16 || !f?.hdrGammaBlit) return false;
    const hdrSrcView = f.hdrGammaBlit.getHdrView();
    const hdrDstView = f.hdrGammaBlit.getScratchHdrView();
    if (!hdrSrcView || !hdrDstView || !f.mergedDepthView) return false;

    let drew = false;
    if (mode === DYNAMIC_GI_MODES.COLOR_MIPMAP) {
      if (!colorMipPass) colorMipPass = createWebGpuColorMipmapGiPass({ device, enabled: true, configRegistry });
      colorMipPass.setEnabled(true);
      drew = colorMipPass.encode(encoder, {
        width: f.width, height: f.height, invVp16: f.invVp16,
        hdrSrcView, mergedDepthView: f.mergedDepthView, hdrDstView,
      });
    } else if (mode === DYNAMIC_GI_MODES.SSRC) {
      if (!ssrcPass) ssrcPass = createWebGpuRadianceCascadesPass({ device, enabled: true, intensity: 0.34 });
      ssrcPass.setEnabled(true);
      drew = ssrcPass.encode(encoder, {
        width: f.width, height: f.height, hdrSrcView, mergedDepthView: f.mergedDepthView, hdrDstView,
      });
    } else if (mode === DYNAMIC_GI_MODES.SSGI) {
      if (!ssgiPass) ssgiPass = createWebGpuSsgiPostPass({ device, enabled: true, intensity: 0.32 });
      ssgiPass.setEnabled(true);
      drew = ssgiPass.encode(encoder, {
        width: f.width, height: f.height, invVp16: f.invVp16,
        hdrSrcView, mergedDepthView: f.mergedDepthView, hdrDstView,
      });
    } else if (mode === DYNAMIC_GI_MODES.CLIPMAP_DDGI && f.invVp16 && f.camPos3) {
      ensureDdgiComp();
      ddgiSys.encodeUpdate(encoder, { camPos3: f.camPos3, sunDir3: f.sunDir3 });
      const orig = ddgiSys.getStats().origins;
      // FP64 预乘 Reversed-Z 逆映射矩阵（col2 = -2*col2, col3 = col2 + col3），彻底消除 GPU f32 深度反投影色带！
      for (let i = 0; i < 8; i += 1) uDdgiF32[i] = f.invVp16[i];
      for (let r = 0; r < 4; r += 1) {
        uDdgiF32[8 + r] = -2.0 * f.invVp16[8 + r];
        uDdgiF32[12 + r] = f.invVp16[8 + r] + f.invVp16[12 + r];
      }
      uDdgiF32[16] = f.width; uDdgiF32[17] = f.height; uDdgiF32[18] = 0.42; uDdgiF32[19] = 1.6;
      uDdgiF32[20] = f.camPos3[0]; uDdgiF32[21] = f.camPos3[1]; uDdgiF32[22] = f.camPos3[2]; uDdgiF32[23] = 0;
      for (let c = 0; c < 3; c += 1) {
        const o = orig[c] || [0, 0, 0];
        uDdgiF32[24 + c * 4] = o[0]; uDdgiF32[25 + c * 4] = o[1]; uDdgiF32[26 + c * 4] = o[2];
        uDdgiF32[27 + c * 4] = DEFAULT_DDGI_CASCADES[c].spacing;
      }
      device.queue.writeBuffer(ddgiCompUni, 0, uDdgiF32);
      const bg = device.createBindGroup({
        layout: ddgiCompPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: ddgiCompUni } },
          { binding: 1, resource: hdrSrcView },
          { binding: 2, resource: f.mergedDepthView },
          { binding: 3, resource: ddgiSys.getIrradianceView() },
          { binding: 4, resource: ddgiSys.getDepthView() },
          { binding: 5, resource: ddgiSys.atlasSampler },
          { binding: 6, resource: hdrDstView },
        ],
      });
      const pass = encoder.beginComputePass();
      pass.setPipeline(ddgiCompPipe); pass.setBindGroup(0, bg);
      pass.dispatchWorkgroups(Math.ceil(f.width / 8), Math.ceil(f.height / 8), 1);
      pass.end();
      drew = true;
    }

    if (drew) f.hdrGammaBlit.swapHdrPingPong();
    return drew;
  }

  return {
    encodeOverlay,
    setMode(nextMode) {
      if (Object.values(DYNAMIC_GI_MODES).includes(nextMode)) mode = nextMode;
      return mode;
    },
    getMode: () => mode,
    setColorMipmapGain(gain) {
      const g = Math.max(0, Math.min(0.35, Number(gain) || 0));
      colorMipPass?.setGain?.(g);
      configRegistry?.setValue?.('lighting-gi', 'colorMipmap.gain', g);
      return g;
    },
    getColorMipmapGain() {
      return colorMipPass?.getStats?.().gain ?? configRegistry?.getDomain?.('lighting-gi')?.colorMipmap?.gain ?? 0.02;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsub();
      colorMipPass?.dispose(); ssrcPass?.dispose(); ssgiPass?.dispose(); ddgiSys?.dispose(); ddgiCompUni?.destroy();
    },
  };
}
