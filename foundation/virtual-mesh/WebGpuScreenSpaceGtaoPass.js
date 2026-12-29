// WebGpuScreenSpaceGtaoPass.js — 半分辨率 Reversed-Z 深度 GTAO 环境光遮蔽 + 4-Step 屏幕空间接触阴影独立 Pass（L5 前置增强，<=295L）。
// 零 Three.js/DOM 依赖；输入 HW depth32float + SW swDepthBuf 合并最近深度，输出 rgba8unorm (R=GTAO, G=ContactShadow) 供 Tile Resolve 零额外 Storage Buffer 采样！

import { getDefaultFtConfigRegistry } from '../config-system/index.js';
import { compileWebGpuModuleWithDiagnostics } from '../ft-shader-compiler/FtLiveShaderRegistry.js';

export const WGSL_VM_SS_GTAO_CONTACT_COMPUTE = /* wgsl */ `
struct GtaoUniforms {
  viewProj    : mat4x4<f32>,
  invViewProj : mat4x4<f32>,
  camPosAndRad: vec4<f32>,  // xyz = camPos, w = aoRadiusMeters
  sunDirAndLen: vec4<f32>,  // xyz = sunDir, w = contactShadowMaxDistMeters
  dimsAndFlags: vec4<u32>,  // x = halfW, y = halfH, z = fullW, w = fullH
};

@group(0) @binding(0) var<uniform> uG : GtaoUniforms;
@group(0) @binding(1) var hwDepthTex : texture_depth_2d;
@group(0) @binding(2) var<storage, read> swDepthBuf : array<u32>;
@group(0) @binding(3) var rawOutTex : texture_storage_2d<rgba8unorm, write>;

fn loadMergedDepth(fullCoord : vec2<i32>) -> f32 {
  let fx = clamp(fullCoord.x, 0, i32(uG.dimsAndFlags.z) - 1);
  let fy = clamp(fullCoord.y, 0, i32(uG.dimsAndFlags.w) - 1);
  let hwD = textureLoad(hwDepthTex, vec2<i32>(fx, fy), 0);
  let swIdx = u32(fy) * uG.dimsAndFlags.z + u32(fx);
  let swD = select(0.0, bitcast<f32>(swDepthBuf[swIdx]), swIdx < arrayLength(&swDepthBuf));
  return max(hwD, swD); // Reversed-Z: 1.0=近, 0.0=远
}

fn reconstructWorldPos(uv : vec2<f32>, revZ : f32) -> vec3<f32> {
  // 逆映射 Reversed-Z clip.z = (clip.w - glZ) * 0.5 => ndcZ = 1.0 - 2.0 * revZ
  let ndc = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 1.0 - 2.0 * revZ, 1.0);
  let w4 = uG.invViewProj * ndc;
  return w4.xyz / select(select(-1e-6, 1e-6, w4.w >= 0.0), w4.w, abs(w4.w) > 1e-6);
}

fn hash12(p : vec2<f32>) -> f32 {
  var p3 = fract(vec3<f32>(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (gid.x >= uG.dimsAndFlags.x || gid.y >= uG.dimsAndFlags.y) { return; }
  let halfRes = vec2<f32>(f32(uG.dimsAndFlags.x), f32(uG.dimsAndFlags.y));
  let fullRes = vec2<f32>(f32(uG.dimsAndFlags.z), f32(uG.dimsAndFlags.w));
  let fc = vec2<i32>(i32(gid.x * 2u), i32(gid.y * 2u));
  let uv = (vec2<f32>(f32(fc.x) + 0.5, f32(fc.y) + 0.5)) / fullRes;
  let dC = loadMergedDepth(fc);
  if (dC <= 0.00001) {
    textureStore(rawOutTex, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(1.0, 1.0, 0.0, 1.0));
    return;
  }

  let wpC = reconstructWorldPos(uv, dC);
  let camDist = max(0.25, length(wpC - uG.camPosAndRad.xyz));
  // 中心差分估计屏幕几何法线（取最近侧防跨边缘法线污染）
  let dR = loadMergedDepth(fc + vec2<i32>(2, 0));
  let dL = loadMergedDepth(fc - vec2<i32>(2, 0));
  let dU = loadMergedDepth(fc - vec2<i32>(0, 2));
  let dD = loadMergedDepth(fc + vec2<i32>(0, 2));
  let pxStep = vec2<f32>(2.0) / fullRes;
  let wpX = select(
    reconstructWorldPos(uv - vec2<f32>(pxStep.x, 0.0), dL) - wpC,
    wpC - reconstructWorldPos(uv + vec2<f32>(pxStep.x, 0.0), dR),
    abs(dR - dC) <= abs(dL - dC)
  );
  let wpY = select(
    reconstructWorldPos(uv - vec2<f32>(0.0, pxStep.y), dU) - wpC,
    wpC - reconstructWorldPos(uv + vec2<f32>(0.0, pxStep.y), dD),
    abs(dD - dC) <= abs(dU - dC)
  );
  let nRaw = cross(wpY, wpX);
  let nLen = length(nRaw);
  // 投影无关视线方向：正交与透视相机均严格指向屏幕外侧，防负近面正交法线翻转产生闪烁噪点
  let rayDelta = reconstructWorldPos(uv, min(1.0, dC + 0.02)) - reconstructWorldPos(uv, max(0.0, dC - 0.02));
  let V = select(normalize(uG.camPosAndRad.xyz - wpC), normalize(rayDelta), length(rayDelta) > 1e-5);
  var N = select(V, nRaw / max(nLen, 1e-6), nLen > 1e-6);
  if (dot(N, V) < 0.0) { N = -N; }

  // 1. 6-方向 × 2-步轻量 Horizon GTAO（自动随相机距离缩放屏幕半径，远景平滑淡出避免噪点）
  let radM = max(0.25, uG.camPosAndRad.w);
  let pxRad = clamp((radM * fullRes.y * 0.42) / camDist, 3.0, 38.0);
  let ang0 = hash12(vec2<f32>(f32(gid.x), f32(gid.y))) * 6.2831853;
  var occ : f32 = 0.0;
  for (var i : u32 = 0u; i < 6u; i = i + 1u) {
    let a = ang0 + f32(i) * 1.04719755;
    let dir2 = vec2<f32>(cos(a), sin(a));
    var maxCos : f32 = 0.0;
    for (var st : u32 = 1u; st <= 2u; st = st + 1u) {
      let offPx = dir2 * (pxRad * f32(st) * 0.5);
      let sCoord = fc + vec2<i32>(i32(round(offPx.x)), i32(round(offPx.y)));
      let sUv = (vec2<f32>(f32(sCoord.x) + 0.5, f32(sCoord.y) + 0.5)) / fullRes;
      if (sUv.x < 0.005 || sUv.x > 0.995 || sUv.y < 0.005 || sUv.y > 0.995) { continue; }
      let dS = loadMergedDepth(sCoord);
      if (dS <= 0.00001) { continue; }
      let diff = reconstructWorldPos(sUv, dS) - wpC;
      let dist = length(diff);
      if (dist > 0.01 && dist < radM * 1.65) {
        let horizon = max(0.0, dot(diff / dist, N) - 0.14);
        let falloff = clamp(1.0 - (dist / (radM * 1.65)), 0.0, 1.0);
        maxCos = max(maxCos, horizon * falloff);
      }
    }
    occ += maxCos;
  }
  let edgeFade = smoothstep(0.0, 0.045, min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y)));
  let distFade = (1.0 - smoothstep(45.0, 140.0, camDist)) * edgeFade;
  let gtao = clamp(1.0 - (occ / 6.0) * 0.85 * distFade, 0.35, 1.0);

  // 2. 4-Step 屏幕空间接触阴影（沿太阳方向步进 0.35m 补齐鼻翼/衣领/鞋底/石缝的毫米级接触暗影，屏幕边缘平滑淡出防切边）
  let sunDir = normalize(uG.sunDirAndLen.xyz);
  let maxStepM = min(uG.sunDirAndLen.w, max(0.18, camDist * 0.045));
  var contactLit : f32 = 1.0;
  if (camDist < 75.0 && dot(N, sunDir) > 0.05 && edgeFade > 0.01) {
    let jitter = 0.5 + 0.5 * hash12(vec2<f32>(f32(gid.y) + 7.1, f32(gid.x) + 3.7));
    for (var s : u32 = 1u; s <= 4u; s = s + 1u) {
      let t = (f32(s) - 0.5 + jitter * 0.35) * (maxStepM * 0.25);
      let sampleWp = wpC + N * (0.015 + camDist * 0.0012) + sunDir * t;
      let clip = uG.viewProj * vec4<f32>(sampleWp, 1.0);
      if (clip.w <= 0.05) { break; }
      let suv = vec2<f32>(clip.x / clip.w * 0.5 + 0.5, 0.5 - clip.y / clip.w * 0.5);
      if (suv.x < 0.005 || suv.x > 0.995 || suv.y < 0.005 || suv.y > 0.995) { break; }
      let rayRevZ = clamp((clip.w - clip.z) * 0.5 / clip.w, 0.0, 1.0);
      let sc = vec2<i32>(i32(suv.x * fullRes.x), i32(suv.y * fullRes.y));
      let hitRevZ = loadMergedDepth(sc);
      if (hitRevZ > rayRevZ) {
        let hitWp = reconstructWorldPos(suv, hitRevZ);
        let thick = length(hitWp - sampleWp);
        if (thick > 0.012 && thick < maxStepM * 1.15) {
          let fade = 1.0 - smoothstep(0.55, 1.0, f32(s) * 0.25);
          contactLit = min(contactLit, mix(1.0, 0.38, fade * (1.0 - smoothstep(35.0, 75.0, camDist)) * edgeFade));
          break;
        }
      }
    }
  }
  // B 通道改存对数线性视距（0..255m 平滑铺满 8-bit 精度），彻底根治 Reversed-Z 8-bit 量化导致的 GTAO 阶梯切边！
  let logDistCode = clamp(log2(1.0 + camDist) * 0.125, 0.0, 1.0);
  textureStore(rawOutTex, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(gtao, contactLit, logDistCode, 1.0));
}
`;

export const WGSL_VM_SS_GTAO_BLUR_COMPUTE = /* wgsl */ `
struct BlurParams { halfW : u32, halfH : u32, _p0 : u32, _p1 : u32, };
@group(0) @binding(0) var<uniform> uB : BlurParams;
@group(0) @binding(1) var rawInTex : texture_2d<f32>;
@group(0) @binding(2) var blurOutTex : texture_storage_2d<rgba8unorm, write>;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (gid.x >= uB.halfW || gid.y >= uB.halfH) { return; }
  let c = vec2<i32>(i32(gid.x), i32(gid.y));
  let center = textureLoad(rawInTex, c, 0);
  var sum = center.rg * 2.0;
  var wSum : f32 = 2.0;
  for (var dy : i32 = -1; dy <= 1; dy = dy + 1) {
    for (var dx : i32 = -1; dx <= 1; dx = dx + 1) {
      if (dx == 0 && dy == 0) { continue; }
      let sc = vec2<i32>(clamp(c.x + dx, 0, i32(uB.halfW) - 1), clamp(c.y + dy, 0, i32(uB.halfH) - 1));
      let s = textureLoad(rawInTex, sc, 0);
      let w = exp(-abs(s.b - center.b) * 42.0);
      sum += s.rg * w;
      wSum += w;
    }
  }
  let avg = sum / max(wSum, 0.001);
  textureStore(blurOutTex, c, vec4<f32>(avg.x, avg.y, center.b, 1.0));
}
`;

/** 创建半分辨率 GTAO + 屏幕空间接触阴影独立 RenderGraph 零件（可热开关、直连 lighting-gi.json 热更、独立 ss_gtao 计时桶）。 */
export function createWebGpuScreenSpaceGtaoPass({ device, configRegistry = null, aoRadiusMeters = undefined, contactShadowMaxDist = undefined } = {}) {
  const reg = configRegistry || getDefaultFtConfigRegistry();
  const initGtao = reg?.getDomain?.('lighting-gi')?.gtao;
  let curAoRadius = Math.max(0.25, Math.min(4.0, Number(aoRadiusMeters ?? initGtao?.aoRadiusMeters) || 1.15));
  let curContactDist = Math.max(0.1, Math.min(2.0, Number(contactShadowMaxDist ?? initGtao?.contactShadowMaxDist) || 0.55));
  let rawPipe = device.createComputePipeline({
    layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_VM_SS_GTAO_CONTACT_COMPUTE }), entryPoint: 'main' },
  });
  const blurPipe = device.createComputePipeline({
    layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_VM_SS_GTAO_BLUR_COMPUTE }), entryPoint: 'main' },
  });
  const uniformGpu = device.createBuffer({ size: 176, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const blurUniGpu = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const uBuf = new ArrayBuffer(176), uF32 = new Float32Array(uBuf), uU32 = new Uint32Array(uBuf);

  // 1×1 白默认回退纹理（禁用 GTAO 时返回 AO=1.0, Contact=1.0，零管线分支）
  const whiteTex = device.createTexture({ size: [1, 1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: whiteTex }, new Uint8Array([255, 255, 255, 255]), { bytesPerRow: 4 }, [1, 1, 1]);
  const whiteView = whiteTex.createView();

  let curW = 0, curH = 0, rawTex = null, rawView = null, outTex = null, outView = null;
  let rawBg = null, blurBg = null, lastDepth = null, lastSw = null;
  let enabled = true, disposed = false;

  const unsubConfig = reg?.onChange ? reg.onChange(({ domain, values }) => {
    if (disposed || domain !== 'lighting-gi' || !values?.gtao) return;
    curAoRadius = Math.max(0.25, Math.min(4.0, Number(values.gtao.aoRadiusMeters) || curAoRadius));
    curContactDist = Math.max(0.1, Math.min(2.0, Number(values.gtao.contactShadowMaxDist) || curContactDist));
  }) : () => {};

  function ensureSize(fullW, fullH, hwDepthView, swDepthBuf) {
    const hw = Math.max(1, fullW >> 1), hh = Math.max(1, fullH >> 1);
    if (hw !== curW || hh !== curH || !rawTex) {
      rawTex?.destroy(); outTex?.destroy();
      curW = hw; curH = hh; lastDepth = null; lastSw = null;
      const usage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
      rawTex = device.createTexture({ size: [hw, hh, 1], format: 'rgba8unorm', usage });
      outTex = device.createTexture({ size: [hw, hh, 1], format: 'rgba8unorm', usage });
      rawView = rawTex.createView(); outView = outTex.createView();
      device.queue.writeBuffer(blurUniGpu, 0, new Uint32Array([hw, hh, 0, 0]));
      blurBg = device.createBindGroup({
        layout: blurPipe.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: blurUniGpu } }, { binding: 1, resource: rawView }, { binding: 2, resource: outView }],
      });
    }
    if (lastDepth !== hwDepthView || lastSw !== swDepthBuf || !rawBg) {
      lastDepth = hwDepthView; lastSw = swDepthBuf;
      rawBg = device.createBindGroup({
        layout: rawPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniformGpu } },
          { binding: 1, resource: hwDepthView },
          { binding: 2, resource: { buffer: swDepthBuf } },
          { binding: 3, resource: rawView },
        ],
      });
    }
  }

  function encode(encoder, { fullW, fullH, vp16, invVp16, camPos3, sunDir3, hwDepthView, swDepthBuf }, tsFrame = null) {
    if (disposed || !enabled || !hwDepthView || !swDepthBuf) return whiteView;
    ensureSize(fullW, fullH, hwDepthView, swDepthBuf);
    uF32.set(vp16, 0);
    uF32.set(invVp16, 16);
    uF32[32] = camPos3[0]; uF32[33] = camPos3[1]; uF32[34] = camPos3[2]; uF32[35] = curAoRadius;
    uF32[36] = sunDir3[0]; uF32[37] = sunDir3[1]; uF32[38] = sunDir3[2]; uF32[39] = curContactDist;
    uU32[40] = curW; uU32[41] = curH; uU32[42] = fullW; uU32[43] = fullH;
    device.queue.writeBuffer(uniformGpu, 0, uBuf);
    const tsW = tsFrame?.passWrites?.('ss_gtao');
    const p1 = encoder.beginComputePass(tsW ? { timestampWrites: tsW } : undefined);
    p1.setPipeline(rawPipe); p1.setBindGroup(0, rawBg); p1.dispatchWorkgroups(Math.ceil(curW / 8), Math.ceil(curH / 8), 1); p1.end();
    const p2 = encoder.beginComputePass();
    p2.setPipeline(blurPipe); p2.setBindGroup(0, blurBg); p2.dispatchWorkgroups(Math.ceil(curW / 8), Math.ceil(curH / 8), 1); p2.end();
    return outView;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    unsubConfig();
    rawTex?.destroy(); outTex?.destroy(); whiteTex.destroy(); uniformGpu.destroy(); blurUniGpu.destroy();
  }

  async function recompileShader(code) {
    if (disposed) return { ok: false, compileMs: 0, diagnostics: [] };
    const res = await compileWebGpuModuleWithDiagnostics(device, code);
    if (!res.ok) return { ok: false, compileMs: res.compileMs, diagnostics: res.diagnostics };
    try {
      rawPipe = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: res.module, entryPoint: 'main' } });
      rawBg = null;
      return { ok: true, compileMs: res.compileMs, diagnostics: res.diagnostics };
    } catch (err) {
      return { ok: false, compileMs: res.compileMs, diagnostics: [{ type: 'error', lineNum: 1, linePos: 1, message: err?.message || String(err) }] };
    }
  }

  return {
    encode,
    recompileShader,
    getShaderSource: () => WGSL_VM_SS_GTAO_CONTACT_COMPUTE,
    setEnabled(flag) { enabled = Boolean(flag); },
    setParams({ aoRadiusMeters: r, contactShadowMaxDist: d } = {}) {
      if (Number.isFinite(r)) curAoRadius = Math.max(0.25, Math.min(4.0, r));
      if (Number.isFinite(d)) curContactDist = Math.max(0.1, Math.min(2.0, d));
    },
    getStats: () => ({ enabled, aoRadiusMeters: curAoRadius, contactShadowMaxDist: curContactDist }),
    get isEnabled() { return enabled; },
    getOutputView: () => (enabled && outView ? outView : whiteView),
    getWhiteView: () => whiteView,
    dispose,
  };
}
