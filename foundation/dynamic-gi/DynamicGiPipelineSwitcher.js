// DynamicGiPipelineSwitcher.js — 独立零耦合动态 GI 策略热切换器（四档漫射 GI 标准：low / medium / high / ultra_micro_lumen + 共享 Soft-Reinhard 6 级 Color Pyramid，L0 · <=410L）。
// 正式固化人类拍板的四档漫射 GI 标准：
//   - low               (低端)   : sh16               (纯 SH16/9 基础全局光，0 额外 Pass，0 显存占用)
//   - medium            (中端)   : color_mipmap_global (SH16 + ColorMapMip 极轻量全局低频环境色带，跳过 3-Tap 与 6 级金字塔重算)
//   - high              (高端)   : color_mipmap        (SH16 + ColorMapMip + 1 次漫射弹射 3-Tap 法线锥反弹 + 屏边 EMA 回退)
//   - ultra_micro_lumen (超高端) : micro_lumen         (近场 1-Bounce ColorMip + 屏外/远场零条带 Clipmap DDGI 轻融合，0 Surface Cache！)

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
import { WGSL_MICRO_LUMEN_COMPOSITE_COMPUTE, createWebGpuMicroLumenPass } from './MicroLumenCompositePass.js';

export { WGSL_MICRO_LUMEN_COMPOSITE_COMPUTE };

export const DYNAMIC_GI_MODES = Object.freeze({
  SH16: 'sh16',
  COLOR_MIPMAP_GLOBAL: 'color_mipmap_global',
  COLOR_MIPMAP: 'color_mipmap',
  MICRO_LUMEN: 'micro_lumen',
  CLIPMAP_DDGI: 'clipmap_ddgi',
  SSRC: 'ssrc',
  SSGI: 'ssgi',
});

export const DIFFUSE_GI_QUALITY_TIERS = Object.freeze({
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
  ULTRA_MICRO_LUMEN: 'ultra_micro_lumen',
});

export const DIFFUSE_GI_TIER_SPECS = Object.freeze({
  low: Object.freeze({ tier: 'low', mode: 'sh16', label: '低档 · 纯 SH16（0 额外开销）' }),
  medium: Object.freeze({ tier: 'medium', mode: 'color_mipmap_global', label: '中档 · SH16 + ColorMapMip（全局低频色带）' }),
  high: Object.freeze({ tier: 'high', mode: 'color_mipmap', label: '高档 · SH16 + ColorMapMip + 1次漫射弹射' }),
  ultra_micro_lumen: Object.freeze({ tier: 'ultra_micro_lumen', mode: 'micro_lumen', label: '微Lumen · 近场1-Bounce + 屏外/远场DDGI轻融合' }),
});

export const DYNAMIC_GI_MODE_OPTIONS = Object.freeze([
  Object.freeze({ value: 'sh16', label: '【低档】SH16/9 基础全局光（默认 · 0 额外开销）' }),
  Object.freeze({ value: 'color_mipmap_global', label: '【中档】SH16 + ColorMapMip（极轻量全局低频环境色带）' }),
  Object.freeze({ value: 'color_mipmap', label: '【高档】SH16 + ColorMapMip + 1-Bounce（1次漫射反弹+屏边回退）' }),
  Object.freeze({ value: 'micro_lumen', label: '【微Lumen】近场1-Bounce ColorMip + 屏外/远场零条带DDGI轻融合' }),
  Object.freeze({ value: 'clipmap_ddgi', label: 'Clipmap DDGI（1px八面体Gutter + 3级平滑过渡）' }),
  Object.freeze({ value: 'ssrc', label: 'SSRC 4级屏幕空间辐射级联（确定性零噪点）' }),
  Object.freeze({ value: 'ssgi', label: 'SSGI（备用/实验 · 留档）' }),
]);

/** 独立三档漫射 GI 统一下发工具函数（支持直接传入 giSwitcher 实例、configRegistry 或 { switcher, configRegistry }）。 */
export function applyDiffuseGiQualityTier(targetOrTier, maybeTier = undefined) {
  const rawTier = typeof targetOrTier === 'string' ? targetOrTier : maybeTier;
  const normTier = DIFFUSE_GI_TIER_SPECS[String(rawTier || '').toLowerCase()] ? String(rawTier).toLowerCase() : 'low';
  const spec = DIFFUSE_GI_TIER_SPECS[normTier];
  if (targetOrTier && typeof targetOrTier === 'object') {
    if (typeof targetOrTier.setQualityTier === 'function') return targetOrTier.setQualityTier(normTier);
    const reg = typeof targetOrTier.setParam === 'function' ? targetOrTier : targetOrTier.configRegistry;
    const sw = targetOrTier.switcher || targetOrTier.giSwitcher;
    if (reg?.setParam) {
      reg.setParam('lighting-gi', 'diffuseGiTier', normTier);
      reg.setParam('lighting-gi', 'defaultMode', spec.mode);
      reg.setParam('lighting-gi', 'colorMipmap.enabled', normTier === 'high' || normTier === 'ultra_micro_lumen');
    }
    if (sw?.setMode) sw.setMode(spec.mode);
  }
  return spec;
}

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
  let sharedPyramid = null, colorMipPass = null, microLumenPass = null, ssrcPass = null, ssgiPass = null;
  let ddgiSys = null, ddgiCompPipe = null, ddgiCompUni = null;
  const ddgiBgCache = [];
  const uDdgiF32 = new Float32Array(36);
  let overlaySeq = 0, isSyncingTier = false, disposed = false;

  const ensureSharedPyramid = () => {
    if (!sharedPyramid && device) sharedPyramid = createWebGpuColorPyramidPass({ device, configRegistry });
    return sharedPyramid;
  };

  const resolveTierFromMode = (m) => {
    if (m === DYNAMIC_GI_MODES.SH16) return DIFFUSE_GI_QUALITY_TIERS.LOW;
    if (m === DYNAMIC_GI_MODES.COLOR_MIPMAP_GLOBAL) return DIFFUSE_GI_QUALITY_TIERS.MEDIUM;
    if (m === DYNAMIC_GI_MODES.COLOR_MIPMAP) return DIFFUSE_GI_QUALITY_TIERS.HIGH;
    if (m === DYNAMIC_GI_MODES.MICRO_LUMEN) return DIFFUSE_GI_QUALITY_TIERS.ULTRA_MICRO_LUMEN;
    return null;
  };

  const unsub = configRegistry.onChange(({ domain, values, changedPath }) => {
    if (domain !== 'lighting-gi' || !values || disposed || isSyncingTier) return;
    if (changedPath === 'diffuseGiTier' && DIFFUSE_GI_TIER_SPECS[values.diffuseGiTier]) {
      mode = DIFFUSE_GI_TIER_SPECS[values.diffuseGiTier].mode;
    } else if (changedPath === 'defaultMode' || changedPath === '*') {
      if (Object.values(DYNAMIC_GI_MODES).includes(values.defaultMode)) mode = values.defaultMode;
    } else if (changedPath === 'colorMipmap.enabled' && values.colorMipmap) {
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
    if (ddgiCompPipe || !device) return;
    if (!ddgiSys) ddgiSys = createWebGpuClipmapDdgiSystem({ device, enabled: true, configRegistry });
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
    if (mode === DYNAMIC_GI_MODES.COLOR_MIPMAP || mode === DYNAMIC_GI_MODES.COLOR_MIPMAP_GLOBAL) {
      const wantGlobalOnly = mode === DYNAMIC_GI_MODES.COLOR_MIPMAP_GLOBAL;
      if (!colorMipPass) {
        colorMipPass = createWebGpuColorMipmapGiPass({ device, enabled: true, globalOnly: wantGlobalOnly, configRegistry, colorPyramidPass: ensureSharedPyramid() });
      }
      colorMipPass.setEnabled(true);
      colorMipPass.setGlobalOnly(wantGlobalOnly);
      drew = colorMipPass.encode(encoder, {
        width: f.width, height: f.height, vp16: f.vp16, invVp16: f.invVp16, camPos3: f.camPos3,
        hdrSrcView, mergedDepthView: f.mergedDepthView, ssAoContactView: f.ssAoContactView, hdrDstView, frameTag,
      }, f.tsFrame || null);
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
    } else if (mode === DYNAMIC_GI_MODES.MICRO_LUMEN && f.invVp16 && f.camPos3) {
      if (!ddgiSys && device) ddgiSys = createWebGpuClipmapDdgiSystem({ device, enabled: true, configRegistry });
      if (!microLumenPass && device) {
        microLumenPass = createWebGpuMicroLumenPass({ device, configRegistry, colorPyramidPass: ensureSharedPyramid(), ddgiSystem: ddgiSys });
      }
      drew = Boolean(microLumenPass?.encode(encoder, {
        width: f.width, height: f.height, vp16: f.vp16, invVp16: f.invVp16, camPos3: f.camPos3, sunDir3: f.sunDir3,
        hdrSrcView, mergedDepthView: f.mergedDepthView, ssAoContactView: f.ssAoContactView, hdrDstView, frameTag,
      }, f.tsFrame || null));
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
        let bg = null;
        for (let i = 0; i < ddgiBgCache.length; i += 1) {
          if (ddgiBgCache[i].s === hdrSrcView && ddgiBgCache[i].d === f.mergedDepthView && ddgiBgCache[i].o === hdrDstView) { bg = ddgiBgCache[i].bg; break; }
        }
        if (!bg) {
          bg = device.createBindGroup({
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
          if (ddgiBgCache.length >= 4) ddgiBgCache.shift();
          ddgiBgCache.push({ s: hdrSrcView, d: f.mergedDepthView, o: hdrDstView, bg });
        }
        const tsW = f.tsFrame?.passWrites?.('color_mip_gi');
        const pass = encoder.beginComputePass(tsW ? { timestampWrites: tsW } : undefined);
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
    getQualityTier: () => resolveTierFromMode(mode) || 'custom',
    setQualityTier(tier) {
      const norm = DIFFUSE_GI_TIER_SPECS[String(tier || '').toLowerCase()] ? String(tier).toLowerCase() : 'low';
      const spec = DIFFUSE_GI_TIER_SPECS[norm];
      if (spec.mode !== mode) ssgiPass?.resetHistory?.();
      mode = spec.mode;
      colorMipPass?.setGlobalOnly?.(norm === 'medium');
      if (configRegistry?.setParam) {
        isSyncingTier = true;
        try {
          configRegistry.setParam('lighting-gi', 'diffuseGiTier', norm);
          configRegistry.setParam('lighting-gi', 'defaultMode', spec.mode);
          configRegistry.setParam('lighting-gi', 'colorMipmap.enabled', norm === 'high' || norm === 'ultra_micro_lumen');
        } finally {
          isSyncingTier = false;
        }
      }
      return spec;
    },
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
      qualityTier: resolveTierFromMode(mode) || 'custom',
      colorPyramid: sharedPyramid?.getStats?.() || null,
      colorMipmap: colorMipPass?.getStats?.() || null,
      microLumen: microLumenPass?.getStats?.() || null,
      clipmapDdgi: ddgiSys?.getStats?.() || null,
      ssgi: ssgiPass?.getStats?.() || null,
      disposed,
    }),
    dispose() {
      if (disposed) return;
      disposed = true;
      unsub();
      ddgiBgCache.length = 0;
      colorMipPass?.dispose(); microLumenPass?.dispose(); ssrcPass?.dispose(); ssgiPass?.dispose(); ddgiSys?.dispose();
      ddgiCompUni?.destroy(); sharedPyramid?.dispose();
    },
  };
}
