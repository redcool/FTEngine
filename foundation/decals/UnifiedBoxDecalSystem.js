// UnifiedBoxDecalSystem.js — 跨平台统一 BoxDecal 调度器 + FT Shader Compiler (WGSL->GLSL 300 es) 单真源样板（L0 foundation/decals · <=360L）。
// 零 Three.js / 零 DOM 依赖：
//   1. 统一数据与调度：一套环形池（零 GC、支持生命周期衰减与 ±100m 原点漂移）同时驱动 WebGPU 1-DC 实例化与 WebGL2 发射器，消灭双份拷贝；
//   2. 统一着色器真源：通过 FT Shader Compiler 从 1 份 FT_BOX_DECAL_SHADER_SCHEMA 编译出 WebGPU WGSL + WebGL2 GLSL 300 es（内置 isReversedZ 深度标志双平台 100% 一致）；
//   3. 全部默认参数直读 FTEngine/foundation/config-system/defaults/decals.json（支持项目配置覆盖与 FTEditor 热改）。

import { getDefaultFtConfigRegistry } from '../config-system/index.js';
import { FT_SHADER_STAGES, FT_SHADER_TARGETS, defineFtShaderSchema, createFtShaderCompiler } from '../ft-shader-compiler/index.js';
import {
  BOX_DECAL_INSTANCE_STRIDE_F32,
  BOX_DECAL_EXTRA_STRIDE_F32,
  createWebGpuBoxDecalPass,
} from './WebGpuBoxDecalAndSeamSystem.js';

export const BOX_DECAL_KINDS = Object.freeze({
  BULLET_HOLE: 'bullet_hole',
  SCORCH: 'scorch',
  BLOOD: 'blood',
  OIL_STAIN: 'oil_stain',
});

const _decalDefaults = getDefaultFtConfigRegistry().getDomain('decals').boxDecal;
export const DEFAULT_BOX_UP_CLIP_THRESHOLD = _decalDefaults.upClipThreshold;

function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
function num(v, fb = 0) { const n = Number(v); return Number.isFinite(n) ? n : fb; }

function readVec3(v, fx = 0, fy = 0, fz = 0) {
  if (Array.isArray(v) || ArrayBuffer.isView(v)) return [num(v[0], fx), num(v[1], fy), num(v[2], fz)];
  return [num(v?.x, fx), num(v?.y, fy), num(v?.z, fz)];
}

/** _BoxUpClip 法线角度裁剪系数（杜绝地面刹车痕/弹坑/焦痕在垂直墙面拉丝变形）。 */
export function computeBoxUpClipFactor(surfaceNormal, boxWorldUp = { x: 0, y: 1, z: 0 }, upClipThreshold = DEFAULT_BOX_UP_CLIP_THRESHOLD) {
  if (!surfaceNormal) return { clipped: false, angleFade: 1.0, upDot: 1.0 };
  const [nx, ny, nz] = readVec3(surfaceNormal, 0, 1, 0);
  const [ux, uy, uz] = readVec3(boxWorldUp, 0, 1, 0);
  const upDot = Math.abs((nx * ux + ny * uy + nz * uz) / ((Math.hypot(nx, ny, nz) || 1) * (Math.hypot(ux, uy, uz) || 1)));
  const thr = clamp(num(upClipThreshold, DEFAULT_BOX_UP_CLIP_THRESHOLD), 0, 0.95);
  if (upDot < thr) return { clipped: true, angleFade: 0.0, upDot: Number(upDot.toFixed(4)) };
  const t = clamp((upDot - thr) / Math.max(0.05, Math.min(1.0, thr + 0.25) - thr), 0, 1);
  return { clipped: false, angleFade: Number((t * t * (3 - 2 * t)).toFixed(4)), upDot: Number(upDot.toFixed(4)) };
}

/** CPU 同源 BoxDecal 投射求值（支持 _BoxUpClip 垂直墙面法线角度裁剪）。 */
export function evaluateBoxDecalProjectionCpu(worldPos, decal, options = {}) {
  const [wx, wy, wz] = readVec3(worldPos, 0, 0, 0);
  const dx = wx - decal.centerX, dy = wy - decal.centerY, dz = wz - decal.centerZ;
  const c = Math.cos(-decal.yawRadians), s = Math.sin(-decal.yawRadians);
  const lx = (dx * c - dz * s) / Math.max(0.05, decal.sizeX);
  const ly = dy / Math.max(0.05, decal.sizeY);
  const lz = (dx * s + dz * c) / Math.max(0.05, decal.sizeZ);
  if (Math.abs(lx) > 0.5 || Math.abs(ly) > 0.5 || Math.abs(lz) > 0.5) {
    return { inside: false, u: 0, v: 0, verticalFade: 0, angleFade: 0, clippedByNormalAngle: false, alpha: 0 };
  }
  const clipRes = computeBoxUpClipFactor(options.surfaceNormal || null, options.boxWorldUp || { x: 0, y: 1, z: 0 }, options.upClipThreshold ?? decal.upClipThreshold ?? DEFAULT_BOX_UP_CLIP_THRESHOLD);
  if (clipRes.clipped) {
    return { inside: true, u: Number((lx + 0.5).toFixed(4)), v: Number((lz + 0.5).toFixed(4)), verticalFade: 0, angleFade: 0, clippedByNormalAngle: true, alpha: 0 };
  }
  const t = clamp((Math.abs(ly) - 0.32) / 0.18, 0, 1);
  const verticalFade = 1 - t * t * (3 - 2 * t);
  const radialAlpha = clamp(1 - (lx * lx * 4 + lz * lz * 4), 0, 1);
  return {
    inside: true,
    u: Number((lx + 0.5).toFixed(4)),
    v: Number((lz + 0.5).toFixed(4)),
    verticalFade: Number(verticalFade.toFixed(4)),
    angleFade: clipRes.angleFade,
    clippedByNormalAngle: false,
    alpha: Number((radialAlpha * verticalFade * clipRes.angleFade * decal.opacity).toFixed(4)),
  };
}

/** 唯一跨平台 BoxDecal 着色器 Schema（经 FT Shader Compiler 编译输出 WebGPU WGSL + WebGL2 GLSL 300 es，支持正Z/Reversed-Z统一深度）。 */
export const FT_BOX_DECAL_SHADER_SCHEMA = defineFtShaderSchema({
  name: 'ft_unified_box_decal_frag',
  stage: FT_SHADER_STAGES.FRAGMENT,
  entryPoint: 'fsBoxDecal',
  opaque: false,
  uniforms: [{
    name: 'uDecal',
    structName: 'FtBoxDecalUniforms',
    group: 0,
    binding: 0,
    fields: [
      { name: 'invViewProj', type: 'mat4x4<f32>' },
      { name: 'worldToDecalLocal', type: 'mat4x4<f32>' },
      { name: 'tintAlpha', type: 'vec4<f32>' },
      { name: 'atlasUvRect', type: 'vec4<f32>' },
      { name: 'boxUpAndDepthMode', type: 'vec4<f32>' }, // xyz=boxWorldUp, w=upClipThreshold
      { name: 'depthFlags', type: 'vec4<f32>' },        // x=isReversedZ (1=WebGPU, 0=WebGL2), y=verticalFadeStart
    ],
  }],
  textures: [
    { name: 'uDepthTex', type: 'texture_2d<f32>', group: 0, binding: 1 },
    { name: 'uDecalAtlasTex', type: 'texture_2d<f32>', group: 0, binding: 2 },
  ],
  samplers: [
    { name: 'uDecalSamp', type: 'sampler', group: 0, binding: 3 },
  ],
  inputs: [{ name: 'vScreenUv', type: 'vec2<f32>', location: 0 }],
  outputs: [{ name: 'color', type: 'vec4<f32>', location: 0 }],
  bodyWgsl: `
  let rawD : f32 = textureSampleLevel(uDepthTex, uDecalSamp, vScreenUv, 0.0).r;
  let ndcZ : f32 = mix(rawD * 2.0 - 1.0, 1.0 - rawD * 2.0, clamp(uDecal.depthFlags.x, 0.0, 1.0));
  let ndc : vec4<f32> = vec4<f32>(vScreenUv.x * 2.0 - 1.0, vScreenUv.y * 2.0 - 1.0, ndcZ, 1.0);
  let worldH : vec4<f32> = uDecal.invViewProj * ndc;
  let worldPos : vec3<f32> = worldH.xyz / max(abs(worldH.w), 1e-5);
  let lp : vec3<f32> = (uDecal.worldToDecalLocal * vec4<f32>(worldPos, 1.0)).xyz;
  let nRaw : vec3<f32> = cross(dpdx(worldPos), dpdy(worldPos));
  let surfN : vec3<f32> = normalize(select(vec3<f32>(0.0, 1.0, 0.0), nRaw, dot(nRaw, nRaw) > 1e-10));
  let upDot : f32 = abs(dot(surfN, normalize(uDecal.boxUpAndDepthMode.xyz)));
  let clipThr : f32 = uDecal.boxUpAndDepthMode.w;
  let angleFade : f32 = smoothstep(clipThr, min(1.0, clipThr + 0.25), upDot);
  let decalUv : vec2<f32> = clamp(lp.xz + vec2<f32>(0.5), vec2<f32>(0.0), vec2<f32>(1.0));
  let vFade : f32 = 1.0 - smoothstep(uDecal.depthFlags.y, 0.5, abs(lp.y));
  let texel : vec4<f32> = textureSampleLevel(uDecalAtlasTex, uDecalSamp, uDecal.atlasUvRect.xy + decalUv * uDecal.atlasUvRect.zw, 0.0);
  let inside : bool = abs(lp.x) <= 0.5 && abs(lp.y) <= 0.5 && abs(lp.z) <= 0.5 && upDot >= clipThr;
  let alpha : f32 = select(0.0, texel.a * vFade * angleFade * uDecal.tintAlpha.a, inside);
  return vec4<f32>(texel.rgb * uDecal.tintAlpha.rgb, alpha);
`,
});

/** 通过 FT Shader Compiler 从唯一 Schema 编译出 WebGPU WGSL + WebGL2 GLSL 300 es（支持传入 Rust Naga 交叉编译器）。 */
export function compileUnifiedBoxDecalShaders({ nagaInvoker = null, preferNaga = true } = {}) {
  const compiler = createFtShaderCompiler({ nagaInvoker });
  return compiler.compile(FT_BOX_DECAL_SHADER_SCHEMA, {
    targets: [FT_SHADER_TARGETS.WGSL, FT_SHADER_TARGETS.GLSL300],
    preferNaga,
  });
}

const _defaultCompiled = compileUnifiedBoxDecalShaders({ preferNaga: false });
export const WGSL_UNIFIED_BOX_DECAL_FRAG = _defaultCompiled.outputs.wgsl;
export const GLSL300_UNIFIED_BOX_DECAL_FRAG = _defaultCompiled.outputs.glsl300;

function writeSlotMatrices(slot, xformsOut, paramsOut, offsetIdx) {
  const cx = Math.cos(slot.yawRadians), sx = Math.sin(slot.yawRadians);
  const bx = slot.sizeX, by = slot.sizeY, bz = slot.sizeZ;
  const tx = slot.centerX, ty = slot.centerY, tz = slot.centerZ;
  const mo = offsetIdx * BOX_DECAL_INSTANCE_STRIDE_F32;
  const io = mo + 16;
  xformsOut.fill(0, mo, mo + 32);
  xformsOut[mo + 0] = cx * bx; xformsOut[mo + 2] = -sx * bx; xformsOut[mo + 5] = by;
  xformsOut[mo + 8] = sx * bz; xformsOut[mo + 10] = cx * bz;
  xformsOut[mo + 12] = tx; xformsOut[mo + 13] = ty; xformsOut[mo + 14] = tz; xformsOut[mo + 15] = 1;
  const ibx = 1 / bx, iby = 1 / by, ibz = 1 / bz;
  xformsOut[io + 0] = cx * ibx; xformsOut[io + 2] = sx * ibz; xformsOut[io + 5] = iby;
  xformsOut[io + 8] = -sx * ibx; xformsOut[io + 10] = cx * ibz;
  xformsOut[io + 12] = -(xformsOut[io + 0] * tx + xformsOut[io + 8] * tz);
  xformsOut[io + 13] = -iby * ty;
  xformsOut[io + 14] = -(xformsOut[io + 2] * tx + xformsOut[io + 10] * tz);
  xformsOut[io + 15] = 1;

  const po = offsetIdx * BOX_DECAL_EXTRA_STRIDE_F32;
  paramsOut[po + 0] = slot.tint[0]; paramsOut[po + 1] = slot.tint[1]; paramsOut[po + 2] = slot.tint[2];
  paramsOut[po + 3] = slot.active ? slot.opacity : 0;
  paramsOut[po + 4] = slot.uvRect[0]; paramsOut[po + 5] = slot.uvRect[1];
  paramsOut[po + 6] = slot.uvRect[2]; paramsOut[po + 7] = slot.upClipThreshold;
}

/** 创建跨平台统一 BoxDecal 调度系统（唯一入口同时调度 WebGPU 1-DC 实例化与 WebGL2 发射器，零重复逻辑）。 */
export function createUnifiedBoxDecalSystem({
  backend = 'webgl2',
  device = null,
  hdrFormat = 'rgba16float',
  atlasView = null,
  maxDecals = null,
  capacity = null,
  proxyRegistry = null,
  configRegistry = getDefaultFtConfigRegistry(),
  nagaInvoker = null,
  webgl2Emitter = null,
} = {}) {
  const initDomain = configRegistry.getDomain('decals');
  let liveDecalCfg = {
    defaultOpacity: initDomain.boxDecal.defaultOpacity,
    upClipThreshold: initDomain.boxDecal.upClipThreshold,
    verticalFadeStart: initDomain.boxDecal.verticalFadeStart,
    terrainSeamBlendHeight: initDomain.terrainSeamBlend.blendHeightMeters,
  };
  const cap = Math.max(8, Math.min(4096, Math.floor(num(maxDecals ?? capacity, initDomain.boxDecal.capacity))));
  const slots = new Array(cap);
  const gpuInstanceBuffer = new Float32Array(cap * 8);
  const transformsFloat32 = new Float32Array(cap * BOX_DECAL_INSTANCE_STRIDE_F32);
  const paramsFloat32 = new Float32Array(cap * BOX_DECAL_EXTRA_STRIDE_F32);

  for (let i = 0; i < cap; i += 1) {
    slots[i] = {
      slotIndex: i, active: false, kind: BOX_DECAL_KINDS.SCORCH,
      centerX: 0, centerY: 0, centerZ: 0, sizeX: 1, sizeY: 1, sizeZ: 1,
      yawRadians: 0, opacity: liveDecalCfg.defaultOpacity, upClipThreshold: liveDecalCfg.upClipThreshold,
      tint: [1, 1, 1], uvRect: [0, 0, 1, 1], ageSec: 0, lifetimeSec: 0,
    };
  }

  let writeCursor = 0, activeCount = 0, totalSpawned = 0, totalRecycled = 0;
  let originShiftX = 0, originShiftY = 0, originShiftZ = 0, dirty = false, disposed = false;

  const unsubConfig = configRegistry.onChange(({ domain, values }) => {
    if (disposed || domain !== 'decals' || !values) return;
    if (values.boxDecal) {
      liveDecalCfg.defaultOpacity = clamp(num(values.boxDecal.defaultOpacity, liveDecalCfg.defaultOpacity), 0.05, 1.0);
      liveDecalCfg.upClipThreshold = clamp(num(values.boxDecal.upClipThreshold, liveDecalCfg.upClipThreshold), 0, 0.95);
      liveDecalCfg.verticalFadeStart = clamp(num(values.boxDecal.verticalFadeStart, liveDecalCfg.verticalFadeStart), 0.05, 0.48);
    }
    if (values.terrainSeamBlend) {
      liveDecalCfg.terrainSeamBlendHeight = Math.max(0.05, num(values.terrainSeamBlend.blendHeightMeters, liveDecalCfg.terrainSeamBlendHeight));
    }
    for (let i = 0; i < cap; i += 1) {
      if (!slots[i].active) continue;
      slots[i].upClipThreshold = liveDecalCfg.upClipThreshold;
      syncSlot(slots[i]);
    }
  });

  function syncSlot(s) {
    const o = s.slotIndex * 8;
    gpuInstanceBuffer[o] = s.centerX; gpuInstanceBuffer[o + 1] = s.centerY; gpuInstanceBuffer[o + 2] = s.centerZ;
    gpuInstanceBuffer[o + 3] = s.yawRadians;
    gpuInstanceBuffer[o + 4] = s.sizeX; gpuInstanceBuffer[o + 5] = s.sizeY; gpuInstanceBuffer[o + 6] = s.sizeZ;
    gpuInstanceBuffer[o + 7] = s.active ? s.opacity : 0;
    writeSlotMatrices(s, transformsFloat32, paramsFloat32, s.slotIndex);
    dirty = true;
  }

  function spawnDecal({
    kind = BOX_DECAL_KINDS.SCORCH,
    position = { x: 0, y: 0, z: 0 },
    size = { x: 2.0, y: 1.2, z: 2.0 },
    yawRadians = 0,
    yaw = null,
    opacity = null,
    tint = [1, 1, 1],
    uvRect = [0, 0, 1, 1],
    upClipThreshold = null,
    lifetimeSec = 0,
  } = {}) {
    if (disposed) return null;
    const liveCfg = configRegistry.getDomain('decals').boxDecal;
    const slot = slots[writeCursor];
    if (slot.active) totalRecycled += 1; else activeCount += 1;
    const [px, py, pz] = readVec3(position, 0, 0, 0);
    const [sx, sy, sz] = readVec3(size, 2.0, 1.2, 2.0);
    slot.active = true;
    slot.kind = Object.values(BOX_DECAL_KINDS).includes(kind) ? kind : BOX_DECAL_KINDS.SCORCH;
    slot.centerX = px; slot.centerY = py; slot.centerZ = pz;
    slot.sizeX = Math.max(0.05, sx); slot.sizeY = Math.max(0.05, sy); slot.sizeZ = Math.max(0.05, sz);
    slot.yawRadians = num(yaw ?? yawRadians, 0);
    slot.opacity = clamp(num(opacity, liveCfg.defaultOpacity), 0.05, 1.0);
    slot.upClipThreshold = clamp(num(upClipThreshold, liveCfg.upClipThreshold), 0, 0.95);
    slot.tint = [num(tint[0], 1), num(tint[1], 1), num(tint[2], 1)];
    slot.uvRect = [num(uvRect[0], 0), num(uvRect[1], 0), num(uvRect[2], 1), num(uvRect[3], 1)];
    slot.ageSec = 0; slot.lifetimeSec = Math.max(0, num(lifetimeSec, 0));
    syncSlot(slot);
    writeCursor = (writeCursor + 1) % cap;
    totalSpawned += 1;
    if (proxyRegistry && typeof proxyRegistry.registerVolume === 'function') {
      proxyRegistry.registerVolume({
        id: `box_decal_${slot.slotIndex}`, kind: 'box_decal', shape: 'box',
        center: { x: slot.centerX, y: slot.centerY, z: slot.centerZ },
        size: { x: slot.sizeX, y: slot.sizeY, z: slot.sizeZ }, yawRadians: slot.yawRadians,
      });
    }
    return slot;
  }

  function update(dtSec = 1 / 60) {
    if (disposed) return;
    const dt = Math.max(0, Math.min(0.1, num(dtSec, 0)));
    for (let i = 0; i < cap; i += 1) {
      const s = slots[i];
      if (!s.active || s.lifetimeSec <= 0) continue;
      s.ageSec += dt;
      if (s.ageSec >= s.lifetimeSec) {
        s.active = false; activeCount = Math.max(0, activeCount - 1); syncSlot(s);
      }
    }
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = num(dx, 0), sy = num(dy, 0), sz = num(dz, 0);
    originShiftX += sx; originShiftY += sy; originShiftZ += sz;
    for (let i = 0; i < cap; i += 1) {
      if (!slots[i].active) continue;
      slots[i].centerX += sx; slots[i].centerY += sy; slots[i].centerZ += sz;
      syncSlot(slots[i]);
    }
  }

  function clear() {
    for (let i = 0; i < cap; i += 1) { slots[i].active = false; syncSlot(slots[i]); }
    activeCount = 0; writeCursor = 0;
  }

  const sharedPoolView = {
    get capacity() { return cap; },
    get activeCount() { return activeCount; },
    get transformsFloat32() { return transformsFloat32; },
    get paramsFloat32() { return paramsFloat32; },
    consumeDirty() { const d = dirty; dirty = false; return d; },
  };

  const webgpuPass = (backend === 'webgpu' && device)
    ? createWebGpuBoxDecalPass({ device, hdrFormat, capacity: cap, atlasView, externalPool: sharedPoolView })
    : null;
  const compiledShaders = nagaInvoker ? compileUnifiedBoxDecalShaders({ nagaInvoker, preferNaga: true }) : _defaultCompiled;

  function encode(encoderOrCtx, frameCtx) {
    if (disposed || activeCount <= 0) return false;
    if (backend === 'webgpu' && webgpuPass) return webgpuPass.encode(encoderOrCtx, frameCtx);
    if (typeof webgl2Emitter === 'function') {
      return Boolean(webgl2Emitter(encoderOrCtx, {
        activeCount, gpuInstanceBuffer, transformsFloat32, paramsFloat32,
        glsl300Fragment: compiledShaders.outputs.glsl300, ...frameCtx,
      }));
    }
    return false;
  }

  return {
    backend,
    maxDecals: cap,
    gpuInstanceBuffer,
    transformsFloat32,
    paramsFloat32,
    spawnDecal,
    update,
    applyOriginShift,
    clear,
    encode,
    getActiveDecals: () => slots.filter((s) => s.active),
    evaluateProjectionAt: (worldPos, slot, opts) => evaluateBoxDecalProjectionCpu(worldPos, slot, opts),
    getDiagnostics: () => ({
      backend, shape: 'box', side: 'back', depthWrite: false,
      maxDecals: cap, activeDecals: activeCount, totalSpawned, totalRecycled,
      gpuInstanceBufferBytes: disposed ? 0 : gpuInstanceBuffer.byteLength,
      originOffset: { x: originShiftX, y: originShiftY, z: originShiftZ },
      decalConfig: { ...liveDecalCfg },
      shaderBackends: compiledShaders.backends, disposed,
    }),
    shaders: {
      schema: FT_BOX_DECAL_SHADER_SCHEMA,
      wgsl: compiledShaders.outputs.wgsl,
      glsl300Fragment: compiledShaders.outputs.glsl300,
      backends: compiledShaders.backends,
    },
    dispose() {
      if (disposed) return;
      disposed = true; unsubConfig(); clear(); gpuInstanceBuffer.fill(0); webgpuPass?.dispose();
    },
  };
}
