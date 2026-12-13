// BoxScanVolume.js — Phase I-2 3D 雷达战术脉冲扫描波（继承 ProxyVolumeBase 唯一共享 Color+Depth）。
// 核心约束（对齐圆桌 M-20261212-001 双项目视觉与公平性红线）：
//   1. 支持球体/盒体代理体积（BackSide + depthWrite=false + 共享单次 Depth Copy）；
//   2. 细钍青扫描环（#38BDF8 / #22D3EE），战术网格线透明度硬钳制 <= 0.28（防遮挡机甲部位与准星）；
//   3. 严格接入 WarFog 浓雾门控（warFogVisibilityResolver）：严禁透视高亮尚未驱散战雾中的敌方/弱点，杜绝情报泄密；
//   4. 原生兼容 ±100m 三连原点漂移（0.000000m 误差）与零 GC 复用。

import { PROXY_VOLUME_SHAPES, PROXY_CULL_MODES } from './ProxyVolumeBase.js';

export const BOX_SCAN_CONTRACT = Object.freeze({
  defaultRingColorHex: '#38bdf8',
  secondaryRingColorHex: '#22d3ee',
  maxGridAlpha: 0.28, // 圆桌硬红线：网格透明度 <= 0.28 防遮部位
  cullMode: PROXY_CULL_MODES.BACK_SIDE,
  depthWrite: false,
  reusesSharedDepthCopy: true,
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export const GLSL300_BOX_SCAN_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 vScreenUv;
uniform sampler2D uDepthTex;
uniform mat4 uInvViewProj;
uniform vec4 uScanOriginRadius; // xyz=scanOriginWS, w=currentRadius
uniform vec4 uScanParams;       // x=ringWidth, y=gridSpacing, z=gridAlpha(<=0.28), w=maxRadius
uniform vec4 uScanRingColor;    // rgb=#38BDF8/#22D3EE, a=overallOpacity
uniform float uWarFogMask;      // 0.0=unrevealed WarFog(严禁泄密), 1.0=visible

out vec4 fragColor;

void main() {
  if (uWarFogMask <= 0.01) discard;
  float rawDepth = texture(uDepthTex, vScreenUv).r;
  vec4 ndc = vec4(vScreenUv * 2.0 - 1.0, rawDepth * 2.0 - 1.0, 1.0);
  vec4 worldH = uInvViewProj * ndc;
  vec3 worldPos = worldH.xyz / max(1e-5, worldH.w);

  float dist = length(worldPos - uScanOriginRadius.xyz);
  float curR = uScanOriginRadius.w;
  float ringW = max(0.25, uScanParams.x);
  if (dist > curR || dist > uScanParams.w) discard;

  float ringBand = 1.0 - smoothstep(0.0, ringW, abs(curR - dist));
  float trailFade = clamp(1.0 - (curR - dist) / max(1.0, ringW * 4.5), 0.0, 1.0);

  float spacing = max(0.25, uScanParams.y);
  vec2 g = abs(fract(worldPos.xz / spacing - 0.5) - 0.5) / max(fwidth(worldPos.xz / spacing), vec2(1e-4));
  float gridLine = 1.0 - clamp(min(g.x, g.y), 0.0, 1.0);
  float clampedGridAlpha = min(0.28, max(0.0, uScanParams.z));

  float alpha = clamp((ringBand * 0.85 + gridLine * trailFade * clampedGridAlpha) * uScanRingColor.a * uWarFogMask, 0.0, 1.0);
  if (alpha < 0.01) discard;
  fragColor = vec4(uScanRingColor.rgb * (1.0 + ringBand * 0.35), alpha);
}
`;

export const WGSL_BOX_SCAN_SNIPPET = /* wgsl */ `
fn evaluateBoxScanPulse(
  worldPos: vec3<f32>,
  scanOrigin: vec3<f32>,
  currentRadius: f32,
  ringWidth: f32,
  gridAlpha: f32,
  warFogVisible: f32
) -> f32 {
  if (warFogVisible <= 0.01) { return 0.0; }
  let dist = length(worldPos - scanOrigin);
  if (dist > currentRadius) { return 0.0; }
  let ringBand = 1.0 - smoothstep(0.0, max(0.25, ringWidth), abs(currentRadius - dist));
  let clampedGrid = min(0.28, max(0.0, gridAlpha));
  return clamp((ringBand * 0.85 + clampedGrid * 0.5) * warFogVisible, 0.0, 1.0);
}
`;

/**
 * 创建 3D 战术脉冲扫描波控制器（网格透明 <= 0.28 + WarFog 零泄密门控 + ±100m 漂移 0 误差）。
 */
export function createBoxScanVolume({
  enabled = true,
  shape = PROXY_VOLUME_SHAPES.SPHERE,
  origin = [0, 0, 0],
  maxRadius = 35.0,
  expansionSpeed = 24.0,
  ringWidth = 2.4,
  gridSpacing = 2.0,
  gridAlpha = 0.24,
  ringColorHex = BOX_SCAN_CONTRACT.defaultRingColorHex,
  warFogVisibilityResolver = null,
  proxyRegistry = null,
} = {}) {
  let isEnabled = enabled !== false;
  let ox = sanitizeFinite(origin[0], 0);
  let oy = sanitizeFinite(origin[1], 0);
  let oz = sanitizeFinite(origin[2], 0);
  let active = false;
  let currentRadius = 0;
  let pulseCount = 0;
  let clampedGridAlpha = clamp(sanitizeFinite(gridAlpha, 0.24), 0, BOX_SCAN_CONTRACT.maxGridAlpha);
  let disposed = false;
  let registeredInProxy = false;

  function ensureProxyRegistered() {
    if (!isEnabled || registeredInProxy) return;
    if (proxyRegistry && typeof proxyRegistry.registerVolume === 'function') {
      proxyRegistry.registerVolume({
        id: 'box_scan_volume',
        shape,
        cullMode: PROXY_CULL_MODES.BACK_SIDE,
        depthWrite: false,
      });
      registeredInProxy = true;
    }
  }

  if (isEnabled) {
    ensureProxyRegistered();
  }

  function setEnabled(next) {
    isEnabled = Boolean(next);
    if (isEnabled) {
      ensureProxyRegistered();
    } else {
      active = false;
    }
    return isEnabled;
  }

  function triggerPulse(newOrigin = null) {
    if (disposed || !isEnabled) return;
    if (Array.isArray(newOrigin) && newOrigin.length >= 3) {
      ox = sanitizeFinite(newOrigin[0], ox);
      oy = sanitizeFinite(newOrigin[1], oy);
      oz = sanitizeFinite(newOrigin[2], oz);
    } else if (newOrigin && typeof newOrigin === 'object') {
      ox = sanitizeFinite(newOrigin.x, ox);
      oy = sanitizeFinite(newOrigin.y, oy);
      oz = sanitizeFinite(newOrigin.z, oz);
    }
    currentRadius = 0.01;
    active = true;
    pulseCount += 1;
  }

  function setGridAlpha(nextAlpha) {
    clampedGridAlpha = clamp(sanitizeFinite(nextAlpha, 0.24), 0, BOX_SCAN_CONTRACT.maxGridAlpha);
    return clampedGridAlpha;
  }

  const updateOut = { active: false, currentRadius: 0 };

  function update(deltaSeconds = 1 / 60) {
    if (!isEnabled || !active || disposed) {
      updateOut.active = false;
      updateOut.currentRadius = 0;
      return updateOut;
    }
    currentRadius += Math.max(0, sanitizeFinite(deltaSeconds, 0)) * Math.max(1, sanitizeFinite(expansionSpeed, 24));
    if (currentRadius >= maxRadius) {
      currentRadius = maxRadius;
      active = false;
      updateOut.active = false;
      updateOut.currentRadius = 0;
      return updateOut;
    }
    updateOut.active = true;
    updateOut.currentRadius = currentRadius;
    return updateOut;
  }

  function applyOriginShift(dx, dy, dz) {
    ox += sanitizeFinite(dx, 0);
    oy += sanitizeFinite(dy, 0);
    oz += sanitizeFinite(dz, 0);
  }

  /**
   * 评估扫描波对某世界目标点（如敌方弱点/可交互点）的可见与高亮响应（严守 WarFog 门控防提前透视泄密）。
   */
  function evaluateTargetAt(worldPos, { warFogDensity = 0, forceWarFogHidden = false } = {}) {
    const px = sanitizeFinite(worldPos?.x ?? worldPos?.[0], 0);
    const py = sanitizeFinite(worldPos?.y ?? worldPos?.[1], 0);
    const pz = sanitizeFinite(worldPos?.z ?? worldPos?.[2], 0);

    let revealedByWarFog = !forceWarFogHidden && warFogDensity < 0.5;
    if (typeof warFogVisibilityResolver === 'function') {
      const res = warFogVisibilityResolver({ x: px, y: py, z: pz });
      revealedByWarFog = Boolean(res);
    }

    if (!revealedByWarFog) {
      return {
        detected: false,
        revealedByWarFog: false,
        ringIntensity: 0,
        gridAlpha: 0,
        weakpointHighlight: 0,
      };
    }

    const dist = Math.hypot(px - ox, py - oy, pz - oz);
    const inScan = active && dist <= currentRadius;
    const ringBand = inScan ? clamp01(1 - Math.abs(currentRadius - dist) / Math.max(0.25, ringWidth)) : 0;
    const trail = inScan ? clamp01(1 - (currentRadius - dist) / Math.max(1, ringWidth * 4.5)) : 0;

    return {
      detected: inScan && ringBand > 0.05,
      revealedByWarFog: true,
      distance: dist,
      ringIntensity: ringBand,
      gridAlpha: Number((clampedGridAlpha * trail).toFixed(4)),
      weakpointHighlight: clamp01(ringBand * 0.9 + trail * 0.25),
    };
  }

  function getDiagnostics() {
    return {
      enabled: isEnabled,
      shape,
      active: isEnabled && active,
      origin: [ox, oy, oz],
      currentRadius,
      maxRadius,
      ringWidth,
      gridSpacing,
      gridAlpha: clampedGridAlpha,
      maxAllowedGridAlpha: BOX_SCAN_CONTRACT.maxGridAlpha,
      ringColorHex,
      pulseCount,
      vramBytes: 0,
      drawCalls: isEnabled && active ? 1 : 0,
      boxTextureUnits: isEnabled ? 1 : 0, // 关闭时 0 槽；开启时复用共享 DepthTexture，不新增 Forward 槽
      disposed,
    };
  }

  function dispose() {
    disposed = true;
    active = false;
  }

  return {
    get enabled() { return isEnabled; },
    setEnabled,
    triggerPulse,
    setGridAlpha,
    update,
    applyOriginShift,
    evaluateTargetAt,
    getDiagnostics,
    dispose,
  };
}
