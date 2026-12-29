// DynamicGiPipelineSwitcher.js — 独立零耦合动态 GI 策略热切换器（默认 sh16 零分配/零开销，共享 6 级 Color Pyramid，L0 · <=310L）。
// 践行「默认 SH16/9 基线 0 干扰 + ColorMipmap 简洁 1-Bounce 一键 A/B 试验 + SSGI 明确归为备用/实验留档」：
//   - sh16         : 默认 SH16/9 基础全局光（零额外 Pass、零显存占用、100% 原始基线帧率）
//   - color_mipmap : ColorMipmap 1-Bounce GI（试验 · 屏幕空间法线 3-Tap 锥采 1 次环境色/亮度漫射反弹）
//   - clipmap_ddgi : 3 级嵌套环形 Clipmap DDGI（6×6+1px 八面体 Gutter + 3 级平滑过渡消条带）
//   - ssrc         : 4 级屏幕空间辐射级联 SSRC（确定性零噪点）
//   - ssgi         : SSGI（备用/实验 · 留档）

import { getDefaultFtConfigRegistry } from '../config-system/index.js';
import { createWebGpuColorPyramidPass } from './WebGpuColorPyramidPass.js';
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
  Object.freeze({ value: 'color_mipmap', label: 'ColorMipmap 1-Bounce GI（试验 · 1次环境色/亮度漫射反弹）' }),
  Object.freeze({ value: 'clipmap_ddgi', label: 'Clipmap DDGI（1px八面体Gutter + 3级平滑过渡）' }),
  Object.freeze({ value: 'ssrc', label: 'SSRC 4级屏幕空间辐射级联（确定性零噪点）' }),
  Object.freeze({ value: 'ssgi', label: 'SSGI（备用/实验 · 留档）' }),
]);

/** 独立可编译 WGSL Compute：将 3 级 Clipmap DDGI 探针图集按合流深度重建世界坐标后平滑叠加至 HDR 靶（0 Storage Buffer）。 */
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

  let ddgi = ftSampleClipmapDdgi3Cascades(
    ddgiIrrTex, ddgiDepthTex, atlasSamp, wpC, n, v,
    uDp.c0OrigSpace, uDp.c1OrigSpace, uDp.c2OrigSpace, vec3<i32>(8, 4, 8)
  );
  let bounce = max(ddgi.rgb, vec3<f32>(0.0)) * (ddgi.a * intensity * 0.28);
  let clamped = min(bounce, vec3<f32>(max(0.25, uDp.dimsAndInt.w)));
  textureStore(hdrDstOut, px, vec4<f32>(baseSample.rgb + clamped, baseSample.a));
}
`;

/** 创建惰性动态 GI 模式切换器（默认 sh16 时零显存、零 Pass、零开销；自动共享 6 级 Color Pyramid 并响应 lighting-gi.json 热改）。 */
export function createWebGpuDynamicGiSwitcher({
  device,
  initialMode = DYNAMIC_GI_MODES.SH16,
  configRegistry = getDefaultFtConfigRegistry(),
} = {}) {
  let mode = Object.values(DYNAMIC_GI_MODES).includes(initialMode) ? initialMode : DYNAMIC_GI_MODES.SH16;
  let sharedPyramid = null, colorMipPass = null, ssrcPass = null, ssgiPass = null;
  let ddgiSys = null, ddgiCompPipe = null, ddgiCompUni = null;
  const uDdgiF32 = new Float32Array(36);
  let overlaySeq = 0, disposed = false;

  const ensureSharedPyramid = () => {
    if (!sharedPyramid && device) sharedPyramid = createWebGpuColorPyramidPass({ device });
    return sharedPyramid;
  };

  const unsub = configRegistry.onChange(({ domain, values, changedPath }) => {
    if (domain !== 'lighting-gi' || !values || disposed) return;
    if (changedPath === 'defaultMode' || changedPath === '*') {
      if (Object.values(DYNAMIC_GI_MODES).includes(values.defaultMode)) mode = values.defaultMode;
    }
    if (changedPath === 'colorMipmap.enabled' && values.colorMipmap) {
      mode = values.colorMipmap.enabled ? DYNAMIC_GI_MODES.COLOR_MIPMAP : DYNAMIC_GI_MODES.SH16;
    }
    if (colorMipPass && values.colorMipmap) colorMipPass.applyConfig?.(values.colorMipmap);
    if (ssrcPass && values.ssrc) ssrcPass.setIntensity(values.ssrc.intensity);
    if (ssgiPass && values.ssgi) ssgiPass.applyConfig?.(values.ssgi);
    if (ddgiSys && values.clipmapDdgi) {
      ddgiSys.setIntensity(values.clipmapDdgi.giIntensity);
      ddgiSys.setBlendMode(values.clipmapDdgi.blendMode);
    }
  });

  function ensureDdgiComp() {
    if (ddgiSys || !device) return;
    ddgiSys = createWebGpuClipmapDdgiSystem({ device, enabled: true, configRegistry });
    ddgiCompPipe = device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code: WGSL_DDGI_POST_COMPOSITE_COMPUTE }), entryPoint: 'main' },
    });
    ddgiCompUni = device.createBuffer({ size: 144, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  /** 直接挂入 WebGpuVirtualMeshRenderer.renderFrame({ onTransparentOverlay }) 或 SFC dynamic_gi 节点即可无侵入生效！ */
  function encodeOverlay(encoder, f) {
    if (disposed || mode === DYNAMIC_GI_MODES.SH16 || !f?.hdrGammaBlit) return false;
    const hdrSrcView = f.hdrGammaBlit.getHdrView();
    const hdrDstView = f.hdrGammaBlit.getScratchHdrView();
    if (!hdrSrcView || !hdrDstView || !f.mergedDepthView) return false;

    overlaySeq += 1;
    const frameTag = Number.isFinite(f.frameCounter) ? f.frameCounter : overlaySeq;
    let drew = false;
    if (mode === DYNAMIC_GI_MODES.COLOR_MIPMAP) {
      if (!colorMipPass) {
        colorMipPass = createWebGpuColorMipmapGiPass({ device, enabled: true, configRegistry, colorPyramidPass: ensureSharedPyramid() });
      }
      colorMipPass.setEnabled(true);
      drew = colorMipPass.encode(encoder, {
        width: f.width, height: f.height, vp16: f.vp16, invVp16: f.invVp16, camPos3: f.camPos3,
        hdrSrcView, mergedDepthView: f.mergedDepthView, ssAoContactView: f.ssAoContactView, hdrDstView, frameTag,
      });
    } else if (mode === DYNAMIC_GI_MODES.SSRC) {
      if (!ssrcPass) ssrcPass = createWebGpuRadianceCascadesPass({ device, enabled: true, intensity: 0.34 });
      ssrcPass.setEnabled(true);
      drew = ssrcPass.encode(encoder, {
        width: f.width, height: f.height, hdrSrcView, mergedDepthView: f.mergedDepthView, hdrDstView,
      });
    } else if (mode === DYNAMIC_GI_MODES.SSGI) {
      if (!ssgiPass) {
        ssgiPass = createWebGpuSsgiPostPass({ device, enabled: true, configRegistry, colorPyramidPass: ensureSharedPyramid() });
      }
      ssgiPass.setEnabled(true);
      drew = ssgiPass.encode(encoder, {
        width: f.width, height: f.height, vp16: f.vp16, prevVp16: f.prevVp16, invVp16: f.invVp16,
        hdrSrcView, mergedDepthView: f.mergedDepthView, hdrDstView, frameTag,
      });
    } else if (mode === DYNAMIC_GI_MODES.CLIPMAP_DDGI && f.invVp16 && f.camPos3) {
      ensureDdgiComp();
      if (ddgiSys) {
        ddgiSys.encodeUpdate(encoder, { camPos3: f.camPos3, sunDir3: f.sunDir3 });
        const st = ddgiSys.getStats();
        for (let i = 0; i < 8; i += 1) uDdgiF32[i] = f.invVp16[i];
        for (let r = 0; r < 4; r += 1) {
          uDdgiF32[8 + r] = -2.0 * f.invVp16[8 + r];
          uDdgiF32[12 + r] = f.invVp16[8 + r] + f.invVp16[12 + r];
        }
        uDdgiF32[16] = f.width; uDdgiF32[17] = f.height; uDdgiF32[18] = st.giIntensity; uDdgiF32[19] = 1.6;
        uDdgiF32[20] = f.camPos3[0]; uDdgiF32[21] = f.camPos3[1]; uDdgiF32[22] = f.camPos3[2]; uDdgiF32[23] = 0;
        for (let c = 0; c < 3; c += 1) {
          const o = st.origins[c] || [0, 0, 0];
          uDdgiF32[24 + c * 4] = o[0]; uDdgiF32[25 + c * 4] = o[1]; uDdgiF32[26 + c * 4] = o[2];
          uDdgiF32[27 + c * 4] = st.spacings?.[c] ?? DEFAULT_DDGI_CASCADES[c].spacing;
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
    }

    if (drew) f.hdrGammaBlit.swapHdrPingPong();
    return drew;
  }

  return {
    encodeOverlay,
    setMode(nextMode) {
      if (Object.values(DYNAMIC_GI_MODES).includes(nextMode)) {
        if (nextMode !== mode) ssgiPass?.resetHistory?.();
        mode = nextMode;
      }
      return mode;
    },
    getMode: () => mode,
    isColorMipmapOneBounceActive: () => mode === DYNAMIC_GI_MODES.COLOR_MIPMAP,
    setColorMipmapOneBounceActive(active) {
      const on = Boolean(active);
      mode = on ? DYNAMIC_GI_MODES.COLOR_MIPMAP : DYNAMIC_GI_MODES.SH16;
      configRegistry?.setParam?.('lighting-gi', 'colorMipmap.enabled', on);
      return on;
    },
    toggleColorMipmapOneBounce() {
      const next = mode !== DYNAMIC_GI_MODES.COLOR_MIPMAP;
      mode = next ? DYNAMIC_GI_MODES.COLOR_MIPMAP : DYNAMIC_GI_MODES.SH16;
      configRegistry?.setParam?.('lighting-gi', 'colorMipmap.enabled', next);
      return next;
    },
    getColorPyramidPass: () => sharedPyramid,
    setColorMipmapGain(gain) {
      const g = Math.max(0, Math.min(0.35, Number.isFinite(Number(gain)) ? Number(gain) : 0.22));
      colorMipPass?.setGain?.(g);
      configRegistry?.setParam?.('lighting-gi', 'colorMipmap.gain', g);
      return g;
    },
    getColorMipmapGain() {
      return colorMipPass?.getStats?.().gain ?? configRegistry?.getDomain?.('lighting-gi')?.colorMipmap?.gain ?? 0.22;
    },
    setSecondBounceGain(gain2) {
      const g2 = Math.max(0, Math.min(0.18, Number(gain2) || 0));
      colorMipPass?.setSecondBounceGain?.(g2);
      configRegistry?.setParam?.('lighting-gi', 'colorMipmap.secondBounceGain', g2);
      return g2;
    },
    getSecondBounceGain() {
      return colorMipPass?.getStats?.().secondBounceGain ?? configRegistry?.getDomain?.('lighting-gi')?.colorMipmap?.secondBounceGain ?? 0;
    },
    setPseudoSsrEnabled(flag) {
      const on = Boolean(flag);
      colorMipPass?.setPseudoSsrEnabled?.(on);
      configRegistry?.setParam?.('lighting-gi', 'colorMipmap.pseudoSsrEnabled', on);
      return on;
    },
    setPseudoSsrIntensity(intensity) {
      const v = Math.max(0, Math.min(1.0, Number(intensity) || 0));
      colorMipPass?.setPseudoSsrIntensity?.(v);
      configRegistry?.setParam?.('lighting-gi', 'colorMipmap.pseudoSsrIntensity', v);
      return v;
    },
    getPseudoSsrEnabled() {
      return colorMipPass?.getStats?.().pseudoSsrEnabled ?? configRegistry?.getDomain?.('lighting-gi')?.colorMipmap?.pseudoSsrEnabled ?? false;
    },
    getStats: () => ({
      mode,
      colorPyramid: sharedPyramid?.getStats?.() || null,
      colorMipmap: colorMipPass?.getStats?.() || null,
      clipmapDdgi: ddgiSys?.getStats?.() || null,
      ssgi: ssgiPass?.getStats?.() || null,
      disposed,
    }),
    dispose() {
      if (disposed) return;
      disposed = true;
      unsub();
      colorMipPass?.dispose(); ssrcPass?.dispose(); ssgiPass?.dispose(); ddgiSys?.dispose();
      ddgiCompUni?.destroy(); sharedPyramid?.dispose();
    },
  };
}
