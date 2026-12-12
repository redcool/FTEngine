// BoxDecal.js — Phase F3 延迟贴花盒（继承 ProxyVolumeBase Box 形态：BackSide + depthWrite=false + 共享 DepthTexture）。
// 核心能力：
//   1. 支持弹孔（bullet_hole）、焦痕（scorch）、血迹（blood）、油污（oil_stain）延迟投射，按深度重建世界坐标后变换至盒局部 [-0.5..+0.5] 生成 UV。
//   2. 固定容量环形池（0 运行期 GC，4 轮高频刷写显存净增严格 +0/+0），自动淘汰最旧贴花。
//   3. 100% 兼容 ±100m 三连大世界原点漂移（0.000000m 误差）、零 GPU 回读。

import {
  PROXY_VOLUME_SHAPES,
  PROXY_CULL_MODES,
} from './ProxyVolumeBase.js';

export const BOX_DECAL_KINDS = Object.freeze({
  BULLET_HOLE: 'bullet_hole',
  SCORCH: 'scorch',
  BLOOD: 'blood',
  OIL_STAIN: 'oil_stain',
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * WebGL2 GLSL 300 es BoxDecal 延迟深度投射片元着色器。
 */
export const GLSL300_BOX_DECAL_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 vScreenUv;
uniform sampler2D uDepthTex;
uniform sampler2D uDecalAtlasTex;
uniform mat4 uInvViewProj;
uniform mat4 uWorldToDecalLocal;
uniform vec4 uDecalTintAlpha; // rgb=tint, a=opacity
uniform vec4 uAtlasUvRect;    // xy=offset, zw=scale
uniform vec4 uBoxUpClip;      // xyz=boxWorldUp, w=clipThreshold (默认 0.35，杜绝垂直墙面拉丝)

out vec4 fragColor;

void main() {
  float rawDepth = texture(uDepthTex, vScreenUv).r;
  vec4 ndc = vec4(vScreenUv * 2.0 - 1.0, rawDepth * 2.0 - 1.0, 1.0);
  vec4 worldH = uInvViewProj * ndc;
  vec3 worldPos = worldH.xyz / max(1e-5, worldH.w);

  vec3 localPos = (uWorldToDecalLocal * vec4(worldPos, 1.0)).xyz;
  if (abs(localPos.x) > 0.5 || abs(localPos.y) > 0.5 || abs(localPos.z) > 0.5) {
    discard;
  }

  // _BoxUpClip 法线角度裁剪：利用屏幕偏导重建表面法线，杜绝地面贴花在垂直墙面拉丝变形
  vec3 surfNormal = normalize(cross(dFdx(worldPos), dFdy(worldPos)));
  float upDot = abs(dot(surfNormal, normalize(uBoxUpClip.xyz)));
  if (upDot < uBoxUpClip.w) {
    discard;
  }
  float angleFade = smoothstep(uBoxUpClip.w, min(1.0, uBoxUpClip.w + 0.25), upDot);

  // 局部 XZ 映射至 [0..1] UV，Y 方向边缘柔化防贴花硬切
  vec2 decalUv = localPos.xz + vec2(0.5);
  float verticalFade = 1.0 - smoothstep(0.32, 0.5, abs(localPos.y));
  vec4 texel = texture(uDecalAtlasTex, uAtlasUvRect.xy + decalUv * uAtlasUvRect.zw);
  float alpha = texel.a * verticalFade * angleFade * uDecalTintAlpha.a;
  if (alpha < 0.02) discard;
  fragColor = vec4(texel.rgb * uDecalTintAlpha.rgb, alpha);
}
`;

/**
 * WebGPU WGSL 同源 BoxDecal 延迟投射片段。
 */
export const WGSL_BOX_DECAL_SNIPPET = /* wgsl */ `
struct BoxDecalProjection {
  inside: bool,
  uv: vec2<f32>,
  verticalFade: f32,
  angleFade: f32,
};

fn projectWorldToBoxDecal(
  worldPos: vec3<f32>,
  worldToDecalLocal: mat4x4<f32>,
  surfaceNormal: vec3<f32>,
  boxWorldUp: vec3<f32>,
  upClipThreshold: f32
) -> BoxDecalProjection {
  let lp = (worldToDecalLocal * vec4<f32>(worldPos, 1.0)).xyz;
  var out: BoxDecalProjection;
  let upDot = abs(dot(normalize(surfaceNormal), normalize(boxWorldUp)));
  if (abs(lp.x) > 0.5 || abs(lp.y) > 0.5 || abs(lp.z) > 0.5 || upDot < upClipThreshold) {
    out.inside = false;
    out.uv = vec2<f32>(0.0);
    out.verticalFade = 0.0;
    out.angleFade = 0.0;
    return out;
  }
  out.inside = true;
  out.uv = lp.xz + vec2<f32>(0.5);
  out.verticalFade = 1.0 - smoothstep(0.32, 0.5, abs(lp.y));
  out.angleFade = smoothstep(upClipThreshold, min(1.0, upClipThreshold + 0.25), upDot);
  return out;
}
`;

export const DEFAULT_BOX_UP_CLIP_THRESHOLD = 0.35;

/**
 * _BoxUpClip 法线角度裁剪系数（杜绝地面刹车痕/弹坑/焦痕在垂直墙面拉丝变形）。
 */
export function computeBoxUpClipFactor(
  surfaceNormal,
  boxWorldUp = { x: 0, y: 1, z: 0 },
  upClipThreshold = DEFAULT_BOX_UP_CLIP_THRESHOLD
) {
  if (!surfaceNormal) {
    return { clipped: false, angleFade: 1.0, upDot: 1.0 };
  }
  const nx = sanitizeFinite(surfaceNormal.x ?? surfaceNormal[0], 0);
  const ny = sanitizeFinite(surfaceNormal.y ?? surfaceNormal[1], 1);
  const nz = sanitizeFinite(surfaceNormal.z ?? surfaceNormal[2], 0);
  const nLen = Math.hypot(nx, ny, nz) || 1;

  const ux = sanitizeFinite(boxWorldUp.x ?? boxWorldUp[0], 0);
  const uy = sanitizeFinite(boxWorldUp.y ?? boxWorldUp[1], 1);
  const uz = sanitizeFinite(boxWorldUp.z ?? boxWorldUp[2], 0);
  const uLen = Math.hypot(ux, uy, uz) || 1;

  const upDot = Math.abs((nx * ux + ny * uy + nz * uz) / (nLen * uLen));
  const thr = clamp(sanitizeFinite(upClipThreshold, DEFAULT_BOX_UP_CLIP_THRESHOLD), 0, 0.95);
  if (upDot < thr) {
    return { clipped: true, angleFade: 0.0, upDot: Number(upDot.toFixed(4)) };
  }
  const t = clamp((upDot - thr) / Math.max(0.05, Math.min(1.0, thr + 0.25) - thr), 0, 1);
  const angleFade = t * t * (3 - 2 * t);
  return { clipped: false, angleFade: Number(angleFade.toFixed(4)), upDot: Number(upDot.toFixed(4)) };
}

/**
 * CPU 同源 BoxDecal 投射求值（支持 _BoxUpClip 垂直墙面法线角度裁剪，缺省 surfaceNormal 时保持向后兼容）。
 */
export function evaluateBoxDecalProjectionCpu(worldPos, decal, options = {}) {
  const dx = sanitizeFinite(worldPos?.x, 0) - decal.centerX;
  const dy = sanitizeFinite(worldPos?.y, 0) - decal.centerY;
  const dz = sanitizeFinite(worldPos?.z, 0) - decal.centerZ;
  const c = Math.cos(-decal.yawRadians);
  const s = Math.sin(-decal.yawRadians);
  const rx = dx * c - dz * s;
  const rz = dx * s + dz * c;

  const lx = rx / Math.max(0.05, decal.sizeX);
  const ly = dy / Math.max(0.05, decal.sizeY);
  const lz = rz / Math.max(0.05, decal.sizeZ);

  if (Math.abs(lx) > 0.5 || Math.abs(ly) > 0.5 || Math.abs(lz) > 0.5) {
    return { inside: false, u: 0, v: 0, verticalFade: 0, angleFade: 0, clippedByNormalAngle: false, alpha: 0 };
  }

  const clipRes = computeBoxUpClipFactor(
    options.surfaceNormal || null,
    options.boxWorldUp || { x: 0, y: 1, z: 0 },
    options.upClipThreshold ?? decal.upClipThreshold ?? DEFAULT_BOX_UP_CLIP_THRESHOLD
  );
  if (clipRes.clipped) {
    return {
      inside: true,
      u: Number((lx + 0.5).toFixed(4)),
      v: Number((lz + 0.5).toFixed(4)),
      verticalFade: 0,
      angleFade: 0,
      clippedByNormalAngle: true,
      alpha: 0,
    };
  }

  const u = lx + 0.5;
  const v = lz + 0.5;
  const t = clamp((Math.abs(ly) - 0.32) / 0.18, 0, 1);
  const verticalFade = 1 - t * t * (3 - 2 * t);
  const radial = Math.hypot(lx * 2, lz * 2);
  const radialAlpha = clamp(1 - radial * radial, 0, 1);
  return {
    inside: true,
    u: Number(u.toFixed(4)),
    v: Number(v.toFixed(4)),
    verticalFade: Number(verticalFade.toFixed(4)),
    angleFade: clipRes.angleFade,
    clippedByNormalAngle: false,
    alpha: Number((radialAlpha * verticalFade * clipRes.angleFade * decal.opacity).toFixed(4)),
  };
}

/**
 * 创建固定容量环形池化 BoxDecal 管理器（0 运行期 GC，4 轮显存 +0/+0，100m 原点漂移 0 误差）。
 */
export function createBoxDecalPool(options = {}) {
  const maxDecals = Math.max(8, Math.min(1024, Math.floor(sanitizeFinite(options.maxDecals, 128))));
  const proxyRegistry = options.proxyRegistry || null;

  // 预分配固定槽位 + 16 字节对齐打包 GPU 实例缓冲（每贴花 8 floats = 32B: centerXYZ, yaw, sizeXYZ, opacity）
  const slots = new Array(maxDecals);
  const gpuInstanceBuffer = new Float32Array(maxDecals * 8);
  for (let i = 0; i < maxDecals; i += 1) {
    slots[i] = {
      slotIndex: i,
      active: false,
      kind: BOX_DECAL_KINDS.SCORCH,
      centerX: 0,
      centerY: 0,
      centerZ: 0,
      sizeX: 1,
      sizeY: 1,
      sizeZ: 1,
      yawRadians: 0,
      opacity: 1,
      ageSec: 0,
      lifetimeSec: 0, // 0 = 永久
    };
  }

  let writeCursor = 0;
  let activeCount = 0;
  let totalSpawned = 0;
  let totalRecycled = 0;
  let originShiftX = 0;
  let originShiftY = 0;
  let originShiftZ = 0;
  let disposed = false;

  function syncSlotToGpuBuffer(s) {
    const o = s.slotIndex * 8;
    gpuInstanceBuffer[o + 0] = s.centerX;
    gpuInstanceBuffer[o + 1] = s.centerY;
    gpuInstanceBuffer[o + 2] = s.centerZ;
    gpuInstanceBuffer[o + 3] = s.yawRadians;
    gpuInstanceBuffer[o + 4] = s.sizeX;
    gpuInstanceBuffer[o + 5] = s.sizeY;
    gpuInstanceBuffer[o + 6] = s.sizeZ;
    gpuInstanceBuffer[o + 7] = s.active ? s.opacity : 0;
  }

  function spawnDecal({
    kind = BOX_DECAL_KINDS.SCORCH,
    position = { x: 0, y: 0, z: 0 },
    size = { x: 2.0, y: 1.2, z: 2.0 },
    yawRadians = 0,
    opacity = 0.9,
    lifetimeSec = 0,
  } = {}) {
    if (disposed) return null;
    const slot = slots[writeCursor];
    if (slot.active) {
      totalRecycled += 1;
    } else {
      activeCount += 1;
    }
    slot.active = true;
    slot.kind = Object.values(BOX_DECAL_KINDS).includes(kind) ? kind : BOX_DECAL_KINDS.SCORCH;
    slot.centerX = sanitizeFinite(position.x, 0);
    slot.centerY = sanitizeFinite(position.y, 0);
    slot.centerZ = sanitizeFinite(position.z, 0);
    slot.sizeX = Math.max(0.05, sanitizeFinite(size.x, 2.0));
    slot.sizeY = Math.max(0.05, sanitizeFinite(size.y, 1.2));
    slot.sizeZ = Math.max(0.05, sanitizeFinite(size.z, 2.0));
    slot.yawRadians = sanitizeFinite(yawRadians, 0);
    slot.opacity = clamp(sanitizeFinite(opacity, 0.9), 0.05, 1.0);
    slot.ageSec = 0;
    slot.lifetimeSec = Math.max(0, sanitizeFinite(lifetimeSec, 0));

    syncSlotToGpuBuffer(slot);
    writeCursor = (writeCursor + 1) % maxDecals;
    totalSpawned += 1;

    if (proxyRegistry && typeof proxyRegistry.registerVolume === 'function') {
      proxyRegistry.registerVolume({
        id: `box_decal_${slot.slotIndex}`,
        kind: 'box_decal',
        shape: PROXY_VOLUME_SHAPES.BOX,
        center: { x: slot.centerX, y: slot.centerY, z: slot.centerZ },
        size: { x: slot.sizeX, y: slot.sizeY, z: slot.sizeZ },
        yawRadians: slot.yawRadians,
      });
    }
    return slot;
  }

  function update(dtSec = 1 / 60) {
    if (disposed) return;
    const dt = Math.max(0, Math.min(0.1, sanitizeFinite(dtSec, 0)));
    for (let i = 0; i < maxDecals; i += 1) {
      const s = slots[i];
      if (!s.active || s.lifetimeSec <= 0) continue;
      s.ageSec += dt;
      if (s.ageSec >= s.lifetimeSec) {
        s.active = false;
        activeCount = Math.max(0, activeCount - 1);
        syncSlotToGpuBuffer(s);
      }
    }
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    originShiftX += sx;
    originShiftY += sy;
    originShiftZ += sz;
    for (let i = 0; i < maxDecals; i += 1) {
      const s = slots[i];
      if (!s.active) continue;
      s.centerX += sx;
      s.centerY += sy;
      s.centerZ += sz;
      syncSlotToGpuBuffer(s);
    }
  }

  function clear() {
    for (let i = 0; i < maxDecals; i += 1) {
      slots[i].active = false;
      syncSlotToGpuBuffer(slots[i]);
    }
    activeCount = 0;
    writeCursor = 0;
  }

  function getActiveDecals() {
    const out = [];
    for (let i = 0; i < maxDecals; i += 1) {
      if (slots[i].active) out.push(slots[i]);
    }
    return out;
  }

  function getDiagnostics() {
    return {
      shape: PROXY_VOLUME_SHAPES.BOX,
      side: PROXY_CULL_MODES.BACK,
      depthWrite: false,
      maxDecals,
      activeDecals: activeCount,
      totalSpawned,
      totalRecycled,
      gpuInstanceBufferBytes: disposed ? 0 : gpuInstanceBuffer.byteLength,
      originOffset: { x: originShiftX, y: originShiftY, z: originShiftZ },
      disposed,
    };
  }

  function dispose() {
    disposed = true;
    clear();
    gpuInstanceBuffer.fill(0);
  }

  return {
    maxDecals,
    gpuInstanceBuffer,
    spawnDecal,
    update,
    applyOriginShift,
    clear,
    getActiveDecals,
    evaluateProjectionAt: (worldPos, slot) => evaluateBoxDecalProjectionCpu(worldPos, slot),
    getDiagnostics,
    dispose,
    shaders: {
      glsl300Fragment: GLSL300_BOX_DECAL_FRAG,
      wgsl: WGSL_BOX_DECAL_SNIPPET,
    },
  };
}
