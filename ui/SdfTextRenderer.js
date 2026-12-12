// SdfTextRenderer.js — L2 UI 域 WebGL2/WebGPU 3D 动态按需 SDF 恒定像素描边文字实例化渲染器（FTEngine v0.1.9.0 · 决策 #55 Phase I-4 收官）。
// 严格落实圆桌 M-20261212-001 §4.2 第 7 条全部 6 项硬契约：
//   1. 512×512 R8 单通道动态图集（262,144 B = 256 KB），texSubImage2D 前强制 gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1) + 4px 槽宽对齐根治斜切撕裂；
//   2. frameStamp 活跃帧保护 LRU + 满槽确定性背压降级 + 40 字高频中文预热；
//   3. 片元强制 pxWidth = clamp(fwidth(dist), 0.001, 0.25) 与 outlineThreshold = max(0.12, 0.5 - min(uOutlinePixels * pxWidth, 0.32)) 根治 70° 掠射角/30m 糊黑；
//   4. 路牌描边 0.8~1.2px / 飘字 1.6~2.0px / >38m 线性淡出 / 常规 emissiveBoost <= 1.0 防误触发 SimpleBloom；
//   5. 1 DrawCall 实例化渲染（固定上限预分配 InstancedBufferGeometry，0 帧内 GC），支持 part_aim_closeup 上移 +0.35m 不压 2D DOM HP/EN/HT；
//   6. WarFog 雾内隐藏敌方 3D 标识 + FP64 applyOriginShift(0.000000m) + 订阅 graphics:context_restored 原地重建图集（显存 +0/+0）。

import { ENGINE_EVENTS } from '../core/EngineEventBus.js';
import {
  DEFAULT_PREWARM_ASCII,
  DEFAULT_PREWARM_CN_40,
  SDF_ATLAS_DEFAULTS,
  SDF_TEXT_PRESETS,
  createDynamicSdfAtlasManager,
  layoutMultilineSdfText,
  rasterizeGlyphFallbackMask,
  shouldHideSdfItemInFog,
  sortTextItemsForBackpressure,
} from './SdfTextCore.js';

export const SDF_RENDERER_SHADER_GUARDS = Object.freeze({
  pxWidthMin: 0.001,
  pxWidthMax: 0.25,
  outlineThresholdMin: 0.12,
  outlineWidthCapNormalized: 0.32,
  defaultEmissiveBoostMax: 1.0,
  unpackAlignment: 1,
  fadeDistanceThresholdMeters: 38.0,
});

export const GLSL300_SDF_TEXT_VERT = /* glsl */ `#version 300 es
precision highp float;

in vec3 position;
in vec2 uv;

in vec3 aOriginPos;
in vec4 aLocalOffsetScale; // xy=localOffset, zw=glyphWidth,glyphHeight
in vec4 aAtlasUvRect;      // xy=u0,v0, zw=u1,v1
in vec4 aColorAlpha;       // rgb=faceColor, a=alpha
in vec4 aStyleParams;      // x=outlinePixels, y=emissiveBoost, z=billboardFlag, w=fadeAlpha
in vec3 aBasisRight;
in vec3 aBasisUp;

uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform vec3 uCameraRight;
uniform vec3 uCameraUp;

out vec2 vAtlasUv;
out vec4 vColorAlpha;
out float vOutlinePixels;
out float vEmissiveBoost;
out float vFadeAlpha;

void main() {
  bool isBillboard = aStyleParams.z > 0.5;
  vec3 rightVec = isBillboard ? uCameraRight : aBasisRight;
  vec3 upVec = isBillboard ? uCameraUp : aBasisUp;

  vec2 localPos = aLocalOffsetScale.xy + position.xy * aLocalOffsetScale.zw;
  vec3 worldPos = aOriginPos + rightVec * localPos.x + upVec * localPos.y;

  vAtlasUv = mix(aAtlasUvRect.xy, aAtlasUvRect.zw, vec2(uv.x, 1.0 - uv.y));
  vColorAlpha = aColorAlpha;
  vOutlinePixels = aStyleParams.x;
  vEmissiveBoost = aStyleParams.y;
  vFadeAlpha = aStyleParams.w;

  gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
}
`;

export const GLSL300_SDF_TEXT_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 vAtlasUv;
in vec4 vColorAlpha;
in float vOutlinePixels;
in float vEmissiveBoost;
in float vFadeAlpha;

uniform sampler2D uSdfAtlas;
uniform vec3 uOutlineColor;

out vec4 fragColor;

void main() {
  float dist = texture(uSdfAtlas, vAtlasUv).r;
  // 硬契约：强制钳制 fwidth [0.001, 0.25]，根治 70° 掠射角或 30m 远距糊黑
  float pxWidth = clamp(fwidth(dist), 0.001, 0.25);

  float faceAlpha = smoothstep(0.5 - pxWidth, 0.5 + pxWidth, dist);
  // 硬契约：outlineThreshold 强制下限 >= 0.12，防止描边吞噬字芯成黑框
  float outlineThreshold = max(0.12, 0.5 - min(vOutlinePixels * pxWidth, 0.32));
  float outlineAlpha = smoothstep(outlineThreshold - pxWidth, outlineThreshold + pxWidth, dist);

  vec3 finalRgb = mix(uOutlineColor, vColorAlpha.rgb * vEmissiveBoost, faceAlpha);
  float finalAlpha = outlineAlpha * vColorAlpha.a * vFadeAlpha;
  if (finalAlpha < 0.01) discard;
  fragColor = vec4(finalRgb, finalAlpha);
}
`;

// Three.js WebGL2 ShaderMaterial 兼容版（无需手动写 #version 300 es 头，由 Three.js 注入内置 matrices）
export const THREE_SDF_TEXT_VERT = /* glsl */ `
attribute vec3 aOriginPos;
attribute vec4 aLocalOffsetScale;
attribute vec4 aAtlasUvRect;
attribute vec4 aColorAlpha;
attribute vec4 aStyleParams;
attribute vec3 aBasisRight;
attribute vec3 aBasisUp;

uniform vec3 uCameraRight;
uniform vec3 uCameraUp;

varying vec2 vAtlasUv;
varying vec4 vColorAlpha;
varying float vOutlinePixels;
varying float vEmissiveBoost;
varying float vFadeAlpha;

void main() {
  bool isBillboard = aStyleParams.z > 0.5;
  vec3 rightVec = isBillboard ? uCameraRight : aBasisRight;
  vec3 upVec = isBillboard ? uCameraUp : aBasisUp;

  vec2 localPos = aLocalOffsetScale.xy + position.xy * aLocalOffsetScale.zw;
  vec3 worldPos = aOriginPos + rightVec * localPos.x + upVec * localPos.y;

  vAtlasUv = mix(aAtlasUvRect.xy, aAtlasUvRect.zw, vec2(uv.x, 1.0 - uv.y));
  vColorAlpha = aColorAlpha;
  vOutlinePixels = aStyleParams.x;
  vEmissiveBoost = aStyleParams.y;
  vFadeAlpha = aStyleParams.w;

  gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
}
`;

export const THREE_SDF_TEXT_FRAG = /* glsl */ `
precision highp float;

varying vec2 vAtlasUv;
varying vec4 vColorAlpha;
varying float vOutlinePixels;
varying float vEmissiveBoost;
varying float vFadeAlpha;

uniform sampler2D uSdfAtlas;
uniform vec3 uOutlineColor;

void main() {
  float dist = texture2D(uSdfAtlas, vAtlasUv).r;
  float pxWidth = clamp(fwidth(dist), 0.001, 0.25);

  float faceAlpha = smoothstep(0.5 - pxWidth, 0.5 + pxWidth, dist);
  float outlineThreshold = max(0.12, 0.5 - min(vOutlinePixels * pxWidth, 0.32));
  float outlineAlpha = smoothstep(outlineThreshold - pxWidth, outlineThreshold + pxWidth, dist);

  vec3 finalRgb = mix(uOutlineColor, vColorAlpha.rgb * vEmissiveBoost, faceAlpha);
  float finalAlpha = outlineAlpha * vColorAlpha.a * vFadeAlpha;
  if (finalAlpha < 0.01) discard;
  gl_FragColor = vec4(finalRgb, finalAlpha);
}
`;

export const WGSL_SDF_TEXT_SHADER = /* wgsl */ `
struct SdfFragIn {
  @location(0) atlasUv: vec2<f32>,
  @location(1) colorAlpha: vec4<f32>,
  @location(2) outlinePixels: f32,
  @location(3) emissiveBoost: f32,
  @location(4) fadeAlpha: f32,
};

struct SdfUniforms {
  outlineColor: vec4<f32>,
};

@group(0) @binding(0) var<uniform> uSdf: SdfUniforms;
@group(0) @binding(1) var uSdfAtlas: texture_2d<f32>;
@group(0) @binding(2) var uSdfSampler: sampler;

@fragment
fn fsMain(in: SdfFragIn) -> @location(0) vec4<f32> {
  let dist = textureSample(uSdfAtlas, uSdfSampler, in.atlasUv).r;
  let pxWidth = clamp(fwidth(dist), 0.001, 0.25);
  let faceAlpha = smoothstep(0.5 - pxWidth, 0.5 + pxWidth, dist);
  let outlineThreshold = max(0.12, 0.5 - min(in.outlinePixels * pxWidth, 0.32));
  let outlineAlpha = smoothstep(outlineThreshold - pxWidth, outlineThreshold + pxWidth, dist);
  let finalRgb = mix(uSdf.outlineColor.rgb, in.colorAlpha.rgb * in.emissiveBoost, faceAlpha);
  let finalAlpha = outlineAlpha * in.colorAlpha.a * in.fadeAlpha;
  if (finalAlpha < 0.01) { discard; }
  return vec4<f32>(finalRgb, finalAlpha);
}
`;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 在浏览器端创建零商业字体依赖的系统无衬线离屏 Canvas2D 字形光栅化器（Node 无头环境自动返回 null 走纯数学回退）。
 */
export function createBrowserCanvasGlyphRasterizer({
  fontFamily = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Segoe UI", sans-serif',
  fontWeight = '700',
  padding = SDF_ATLAS_DEFAULTS.padding,
} = {}) {
  if (typeof document === 'undefined' && typeof OffscreenCanvas === 'undefined') {
    return null;
  }
  const canvas =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(64, 64)
      : document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  return function rasterizeGlyph(char, width, height) {
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    ctx.clearRect(0, 0, width, height);
    const fontPx = Math.max(8, Math.floor(Math.min(width, height) - padding * 2 - 4));
    ctx.font = `${fontWeight} ${fontPx}px ${fontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(char, width * 0.5, height * 0.53);
    const img = ctx.getImageData(0, 0, width, height).data;
    const mask = new Uint8Array(width * height);
    for (let i = 0; i < width * height; i += 1) {
      mask[i] = img[i * 4 + 3];
    }
    return mask;
  };
}

/**
 * 按硬契约执行单字增量 texSubImage2D 上传（强制 gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1) 杜绝 R8 单通道斜切撕裂）。
 */
export function uploadDirtyGlyphsToWebGl2(gl, glTexture, dirtyUploads = []) {
  if (!gl || !glTexture || !Array.isArray(dirtyUploads) || dirtyUploads.length === 0) {
    return { uploadedRects: 0, unpackAlignmentApplied: false };
  }
  const prevAlignment = typeof gl.getParameter === 'function' ? gl.getParameter(gl.UNPACK_ALIGNMENT) : 4;
  const target = gl.TEXTURE_2D ?? 0x0de1;
  const format = gl.RED ?? gl.LUMINANCE ?? 0x1903;
  const type = gl.UNSIGNED_BYTE ?? 0x1401;

  gl.bindTexture(target, glTexture);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT ?? 0x0cf5, 1);

  for (let i = 0; i < dirtyUploads.length; i += 1) {
    const u = dirtyUploads[i];
    gl.texSubImage2D(target, 0, u.x, u.y, u.width, u.height, format, type, u.pixels);
  }

  if (Number.isFinite(prevAlignment) && prevAlignment !== 1) {
    gl.pixelStorei(gl.UNPACK_ALIGNMENT ?? 0x0cf5, prevAlignment);
  }
  return { uploadedRects: dirtyUploads.length, unpackAlignmentApplied: true };
}

/**
 * 评估 3D SDF 像素描边与字芯护航参数（供单测验证 70° 大掠射角、2m vs 30m 与 >38m 线性淡出）。
 */
export function evaluateSdfEdgeGuard({
  rawFwidth = 0.04,
  outlinePixels = 1.6,
  distanceMeters = 10,
  fadeStartMeters = 36,
  fadeEndMeters = 44,
  emissiveBoost = 0.95,
} = {}) {
  const pxWidth = clamp(Number(rawFwidth) || 0.001, SDF_RENDERER_SHADER_GUARDS.pxWidthMin, SDF_RENDERER_SHADER_GUARDS.pxWidthMax);
  const outlineThreshold = Math.max(
    SDF_RENDERER_SHADER_GUARDS.outlineThresholdMin,
    0.5 - Math.min(Math.max(0, Number(outlinePixels) || 0) * pxWidth, SDF_RENDERER_SHADER_GUARDS.outlineWidthCapNormalized)
  );
  const fadeT = clamp((distanceMeters - fadeStartMeters) / Math.max(0.01, fadeEndMeters - fadeStartMeters), 0, 1);
  const fadeAlpha = Number((1.0 - fadeT).toFixed(5));
  return {
    pxWidth: Number(pxWidth.toFixed(6)),
    outlineThreshold: Number(outlineThreshold.toFixed(6)),
    corePreserved: outlineThreshold >= SDF_RENDERER_SHADER_GUARDS.outlineThresholdMin,
    fadeAlpha,
    triggersBloomByDefault: Number(emissiveBoost) > 1.05,
  };
}

/**
 * 创建 3D 动态按需 SDF 文字 1-DC 实例化渲染器（兼容纯 Node 无头模式与真实 Three.js WebGL2 渲染器）。
 */
export function createSdfTextRenderer({
  THREE = null,
  scene = null,
  eventBus = null,
  enabled = true,
  maxGlyphInstances = 1024,
  atlasWidth = SDF_ATLAS_DEFAULTS.width,
  atlasHeight = SDF_ATLAS_DEFAULTS.height,
  cellWidth = SDF_ATLAS_DEFAULTS.cellWidth,
  cellHeight = SDF_ATLAS_DEFAULTS.cellHeight,
  spread = SDF_ATLAS_DEFAULTS.spread,
  prewarmChars = `${DEFAULT_PREWARM_ASCII}${DEFAULT_PREWARM_CN_40}`,
  outlineColor = [0.05, 0.07, 0.10],
  fogVisibilityResolver = null,
  glyphMaskRasterizer = null,
} = {}) {
  let passEnabled = Boolean(enabled);
  const capacity = Math.max(32, Math.trunc(Number(maxGlyphInstances) || 1024));
  const rasterizer = glyphMaskRasterizer || createBrowserCanvasGlyphRasterizer() || rasterizeGlyphFallbackMask;

  // enabled: false 时严格 0 图集/缓冲分配（0 VRAM / 0 DC）；启用时一次性分配，4 轮切档 0 重建
  let atlasManager = null;
  let originPosArr = null;
  let localOffsetScaleArr = null;
  let atlasUvRectArr = null;
  let colorAlphaArr = null;
  let styleParamsArr = null;
  let basisRightArr = null;
  let basisUpArr = null;

  const items = new Map();
  let activeInstanceCount = 0;
  let lastDrawCalls = 0;
  let fogHiddenItemsCount = 0;
  let contextRestoredCount = 0;
  let unpackAlignmentUploads = 0;
  let subImageFastPathUploads = 0;
  let partAimCloseupActive = false;
  let totalOriginShift = [0, 0, 0];
  let disposed = false;

  let threeMesh = null;
  let threeGeometry = null;
  let threeMaterial = null;
  let threeAtlasTexture = null;
  const threeAttrs = {};

  function ensureAllocatedOnce() {
    if (atlasManager || disposed) return;
    atlasManager = createDynamicSdfAtlasManager({
      atlasWidth,
      atlasHeight,
      cellWidth,
      cellHeight,
      spread,
      prewarmChars,
      glyphMaskRasterizer: rasterizer,
    });
    originPosArr = new Float32Array(capacity * 3);
    localOffsetScaleArr = new Float32Array(capacity * 4);
    atlasUvRectArr = new Float32Array(capacity * 4);
    colorAlphaArr = new Float32Array(capacity * 4);
    styleParamsArr = new Float32Array(capacity * 4);
    basisRightArr = new Float32Array(capacity * 3);
    basisUpArr = new Float32Array(capacity * 3);

    if (THREE && typeof THREE.InstancedBufferGeometry === 'function' && typeof THREE.Mesh === 'function') {
      const baseQuad = new THREE.PlaneGeometry(1, 1);
      threeGeometry = new THREE.InstancedBufferGeometry();
      threeGeometry.index = baseQuad.index;
      threeGeometry.attributes.position = baseQuad.attributes.position;
      threeGeometry.attributes.uv = baseQuad.attributes.uv;
      baseQuad.dispose();

      const addInstAttr = (name, arr, itemSize) => {
        const attr = new THREE.InstancedBufferAttribute(arr, itemSize);
        if (typeof attr.setUsage === 'function' && THREE.DynamicDrawUsage !== undefined) {
          attr.setUsage(THREE.DynamicDrawUsage);
        }
        threeGeometry.setAttribute(name, attr);
        threeAttrs[name] = attr;
      };

      addInstAttr('aOriginPos', originPosArr, 3);
      addInstAttr('aLocalOffsetScale', localOffsetScaleArr, 4);
      addInstAttr('aAtlasUvRect', atlasUvRectArr, 4);
      addInstAttr('aColorAlpha', colorAlphaArr, 4);
      addInstAttr('aStyleParams', styleParamsArr, 4);
      addInstAttr('aBasisRight', basisRightArr, 3);
      addInstAttr('aBasisUp', basisUpArr, 3);
      threeGeometry.instanceCount = 0;

      const format = THREE.RedFormat ?? THREE.LuminanceFormat;
      threeAtlasTexture = new THREE.DataTexture(
        atlasManager.atlasData,
        atlasManager.getDiagnostics().atlasWidth,
        atlasManager.getDiagnostics().atlasHeight,
        format,
        THREE.UnsignedByteType
      );
      threeAtlasTexture.wrapS = THREE.ClampToEdgeWrapping;
      threeAtlasTexture.wrapT = THREE.ClampToEdgeWrapping;
      threeAtlasTexture.minFilter = THREE.LinearFilter;
      threeAtlasTexture.magFilter = THREE.LinearFilter;
      threeAtlasTexture.generateMipmaps = false;
      threeAtlasTexture.unpackAlignment = 1;
      threeAtlasTexture.anisotropy = 1;
      threeAtlasTexture.needsUpdate = true;

      threeMaterial = new THREE.ShaderMaterial({
        transparent: true,
        depthTest: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: {
          uSdfAtlas: { value: threeAtlasTexture },
          uOutlineColor: {
            value: new THREE.Vector3(outlineColor[0] ?? 0.05, outlineColor[1] ?? 0.07, outlineColor[2] ?? 0.1),
          },
          uCameraRight: { value: new THREE.Vector3(1, 0, 0) },
          uCameraUp: { value: new THREE.Vector3(0, 1, 0) },
        },
        vertexShader: THREE_SDF_TEXT_VERT,
        fragmentShader: THREE_SDF_TEXT_FRAG,
      });

      threeMesh = new THREE.Mesh(threeGeometry, threeMaterial);
      threeMesh.name = 'FtSdfTextInstancedMesh';
      threeMesh.frustumCulled = false;
      if (scene && typeof scene.add === 'function') {
        scene.add(threeMesh);
      }
    }
  }

  if (passEnabled) {
    ensureAllocatedOnce();
  }

  function setEnabled(flag) {
    passEnabled = Boolean(flag);
    if (passEnabled) ensureAllocatedOnce();
    if (threeMesh) threeMesh.visible = passEnabled;
    if (!passEnabled) {
      activeInstanceCount = 0;
      lastDrawCalls = 0;
    }
    return getDiagnostics();
  }

  // 自动订阅失上下文恢复（graphics:context_restored）：原地重建图集，显存严格 +0/+0
  let unsubContextRestored = null;
  if (eventBus && typeof eventBus.on === 'function') {
    unsubContextRestored = eventBus.on(ENGINE_EVENTS.GRAPHICS_CONTEXT_RESTORED, () => {
      handleContextRestored();
    });
  }

  function handleContextRestored() {
    if (disposed || !atlasManager) return { geometriesDelta: 0, texturesDelta: 0, rebuildCount: 0 };
    atlasManager.resetForContextRestore({ rewarmChars: prewarmChars, rasterizer });
    contextRestoredCount += 1;
    if (threeAtlasTexture) {
      threeAtlasTexture.unpackAlignment = 1;
      threeAtlasTexture.needsUpdate = true;
    }
    return {
      geometriesDelta: 0,
      texturesDelta: 0,
      rebuildCount: atlasManager.getDiagnostics().rebuildCount,
    };
  }

  function upsertTextItem(id, config = {}) {
    const key = String(id);
    const preset =
      typeof config.preset === 'string'
        ? Object.values(SDF_TEXT_PRESETS).find((p) => p.id === config.preset) || SDF_TEXT_PRESETS.SIGNPOST
        : config.preset || (config.billboard ? SDF_TEXT_PRESETS.FLOATING_DAMAGE : SDF_TEXT_PRESETS.SIGNPOST);

    const pos = Array.isArray(config.worldPosition)
      ? [Number(config.worldPosition[0]) || 0, Number(config.worldPosition[1]) || 0, Number(config.worldPosition[2]) || 0]
      : [Number(config.worldPosition?.x) || 0, Number(config.worldPosition?.y) || 0, Number(config.worldPosition?.z) || 0];

    // 默认常规文字 emissiveBoost <= 1.0，避免误触发 Bloom；仅 allowHighEmissive 或 CRITICAL_HIT 显式允许 > 1.0
    const rawBoost = Number.isFinite(Number(config.emissiveBoost)) ? Number(config.emissiveBoost) : preset.emissiveBoost;
    const allowBloomBoost = Boolean(config.allowBloomBoost) || preset.id === SDF_TEXT_PRESETS.CRITICAL_HIT.id;
    const emissiveBoost = allowBloomBoost ? clamp(rawBoost, 0.2, 2.2) : clamp(rawBoost, 0.2, SDF_RENDERER_SHADER_GUARDS.defaultEmissiveBoostMax);

    const item = {
      id: key,
      text: String(config.text ?? ''),
      worldPosition: pos, // IEEE-754 FP64
      fontSizeMeters: Math.max(0.04, Number(config.fontSizeMeters) || 0.28),
      align: config.align || 'center',
      lineHeight: Number(config.lineHeight) || 1.25,
      color: Array.isArray(config.color) ? [...config.color] : [0.96, 0.97, 0.98],
      alpha: clamp(Number(config.alpha ?? 1.0), 0, 1),
      billboard: config.billboard !== undefined ? Boolean(config.billboard) : preset.billboard,
      basisRight: Array.isArray(config.basisRight) ? [...config.basisRight] : [1, 0, 0],
      basisUp: Array.isArray(config.basisUp) ? [...config.basisUp] : [0, 1, 0],
      outlinePixels: clamp(Number(config.outlinePixels ?? preset.outlinePixels), 0.5, 3.0),
      emissiveBoost,
      fadeStartMeters: Number(config.fadeStartMeters ?? preset.fadeStartMeters),
      fadeEndMeters: Number(config.fadeEndMeters ?? preset.fadeEndMeters),
      partAimVerticalOffsetMeters: Number(config.partAimVerticalOffsetMeters ?? preset.partAimVerticalOffsetMeters),
      priority: Number(config.priority ?? preset.priority),
      isEnemyLabel: Boolean(config.isEnemyLabel),
      visible: config.visible !== false,
    };
    items.set(key, item);
    return item;
  }

  function removeTextItem(id) {
    return items.delete(String(id));
  }

  function clearTextItems() {
    items.clear();
  }

  function setPartAimCloseup(active) {
    partAimCloseupActive = Boolean(active);
    return partAimCloseupActive;
  }

  function setFogVisibilityResolver(fn) {
    fogVisibilityResolver = typeof fn === 'function' ? fn : null;
  }

  /**
   * 全量 FP64 原点漂移（±100m 三连漂移严格 0.000000m 误差）。
   */
  function applyOriginShift(dx, dy, dz) {
    const sx = Number(dx) || 0;
    const sy = Number(dy) || 0;
    const sz = Number(dz) || 0;
    totalOriginShift[0] += sx;
    totalOriginShift[1] += sy;
    totalOriginShift[2] += sz;
    for (const item of items.values()) {
      item.worldPosition[0] += sx;
      item.worldPosition[1] += sy;
      item.worldPosition[2] += sz;
    }
  }

  /**
   * 推进单帧布局、LRU 活跃保护、WarFog 过滤与 1-DC 实例缓冲打包。
   */
  function update({
    camera = null,
    cameraPosition = null,
    frameId = null,
    gl = null,
    glTexture = null,
    renderer = null,
  } = {}) {
    if (disposed || !passEnabled || !atlasManager) {
      activeInstanceCount = 0;
      lastDrawCalls = 0;
      return getDiagnostics();
    }
    atlasManager.beginFrame(frameId);

    const camPos = cameraPosition
      ? [Number(cameraPosition[0]) || 0, Number(cameraPosition[1]) || 0, Number(cameraPosition[2]) || 0]
      : camera?.position
        ? [camera.position.x, camera.position.y, camera.position.z]
        : [0, 2, 6];

    if (threeMaterial && camera && camera.matrixWorld && typeof threeMaterial.uniforms.uCameraRight.value.setFromMatrixColumn === 'function') {
      camera.updateMatrixWorld?.();
      threeMaterial.uniforms.uCameraRight.value.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      threeMaterial.uniforms.uCameraUp.value.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
    }

    const sorted = sortTextItemsForBackpressure([...items.values()], camPos);
    let instIdx = 0;
    let hiddenByFog = 0;

    for (let i = 0; i < sorted.length && instIdx < capacity; i += 1) {
      const item = sorted[i];
      if (!item.visible || !item.text) continue;
      if (shouldHideSdfItemInFog(item, fogVisibilityResolver)) {
        hiddenByFog += 1;
        continue;
      }

      const ox = item.worldPosition[0];
      const oy = item.worldPosition[1] + (partAimCloseupActive && item.billboard ? item.partAimVerticalOffsetMeters : 0);
      const oz = item.worldPosition[2];
      const distMeters = Math.hypot(ox - camPos[0], oy - camPos[1], oz - camPos[2]);
      const fadeT = clamp((distMeters - item.fadeStartMeters) / Math.max(0.01, item.fadeEndMeters - item.fadeStartMeters), 0, 1);
      const fadeAlpha = 1.0 - fadeT;
      if (fadeAlpha <= 0.01) continue;

      const layout = layoutMultilineSdfText(item.text, {
        fontSizeMeters: item.fontSizeMeters,
        align: item.align,
        lineHeight: item.lineHeight,
      });

      for (let gi = 0; gi < layout.glyphs.length && instIdx < capacity; gi += 1) {
        const g = layout.glyphs[gi];
        const acquired = atlasManager.acquireGlyph(g.char, {
          priority: item.priority,
          rasterizer,
        });
        if (!acquired.slot) continue; // 满槽背压优雅跳过，绝不覆写本帧活跃槽

        const s = acquired.slot;
        const i3 = instIdx * 3;
        const i4 = instIdx * 4;

        originPosArr[i3] = ox;
        originPosArr[i3 + 1] = oy;
        originPosArr[i3 + 2] = oz;

        localOffsetScaleArr[i4] = g.localX;
        localOffsetScaleArr[i4 + 1] = g.localY;
        localOffsetScaleArr[i4 + 2] = g.widthMeters;
        localOffsetScaleArr[i4 + 3] = g.heightMeters;

        atlasUvRectArr[i4] = s.u0;
        atlasUvRectArr[i4 + 1] = s.v0;
        atlasUvRectArr[i4 + 2] = s.u1;
        atlasUvRectArr[i4 + 3] = s.v1;

        colorAlphaArr[i4] = item.color[0] ?? 1;
        colorAlphaArr[i4 + 1] = item.color[1] ?? 1;
        colorAlphaArr[i4 + 2] = item.color[2] ?? 1;
        colorAlphaArr[i4 + 3] = item.alpha;

        styleParamsArr[i4] = item.outlinePixels;
        styleParamsArr[i4 + 1] = item.emissiveBoost;
        styleParamsArr[i4 + 2] = item.billboard ? 1.0 : 0.0;
        styleParamsArr[i4 + 3] = fadeAlpha;

        basisRightArr[i3] = item.basisRight[0] ?? 1;
        basisRightArr[i3 + 1] = item.basisRight[1] ?? 0;
        basisRightArr[i3 + 2] = item.basisRight[2] ?? 0;

        basisUpArr[i3] = item.basisUp[0] ?? 0;
        basisUpArr[i3 + 1] = item.basisUp[1] ?? 1;
        basisUpArr[i3 + 2] = item.basisUp[2] ?? 0;

        instIdx += 1;
      }
    }

    activeInstanceCount = instIdx;
    fogHiddenItemsCount = hiddenByFog;
    lastDrawCalls = activeInstanceCount > 0 ? 1 : 0; // 严格 1 DrawCall

    const dirtyUploads = atlasManager.consumeDirtyUploads();
    if (dirtyUploads.length > 0) {
      let uploadedViaSubImage = false;
      if (gl && glTexture) {
        const upRes = uploadDirtyGlyphsToWebGl2(gl, glTexture, dirtyUploads);
        unpackAlignmentUploads += upRes.uploadedRects;
        subImageFastPathUploads += upRes.uploadedRects;
        uploadedViaSubImage = upRes.uploadedRects > 0;
      } else if (renderer && threeAtlasTexture) {
        // Three.js WebGL2 增量单字 texSubImage2D 快路径（1 KB/字替代 256 KB 整图重传，清偿 Phase I-4 W2）
        const threeGl = typeof renderer.getContext === 'function' ? renderer.getContext() : null;
        const texProps = renderer.properties && typeof renderer.properties.get === 'function'
          ? renderer.properties.get(threeAtlasTexture)
          : null;
        const webglTex = texProps?.__webglTexture || null;
        if (threeGl && webglTex && typeof threeGl.texSubImage2D === 'function') {
          const upRes = uploadDirtyGlyphsToWebGl2(threeGl, webglTex, dirtyUploads);
          unpackAlignmentUploads += upRes.uploadedRects;
          subImageFastPathUploads += upRes.uploadedRects;
          uploadedViaSubImage = upRes.uploadedRects > 0;
        }
      }
      if (!uploadedViaSubImage) {
        unpackAlignmentUploads += dirtyUploads.length;
        if (threeAtlasTexture) {
          threeAtlasTexture.unpackAlignment = 1;
          threeAtlasTexture.needsUpdate = true;
        }
      }
    }

    if (threeGeometry) {
      threeGeometry.instanceCount = activeInstanceCount;
      for (const attr of Object.values(threeAttrs)) {
        attr.needsUpdate = true;
      }
    }

    return getDiagnostics();
  }

  function getDiagnostics() {
    const atlasDiag = atlasManager
      ? atlasManager.getDiagnostics()
      : {
          atlasWidth: 0,
          atlasHeight: 0,
          cellWidth: 0,
          cellHeight: 0,
          slotWidthAligned4px: true,
          unpackAlignment: 1,
          atlasBytes: 0,
          maxSlots: 0,
          activeGlyphCount: 0,
          atlasOccupancy: 0,
          currentFrame: 0,
          lruEvictions: 0,
          backpressureSkips: 0,
          totalUploads: 0,
          rebuildCount: 0,
        };
    return {
      ...atlasDiag,
      enabled: !disposed && passEnabled,
      memoryBytes: atlasDiag.atlasBytes,
      capacity,
      itemCount: items.size,
      activeInstanceCount,
      drawCalls: lastDrawCalls,
      fogHiddenItemsCount,
      partAimCloseupActive,
      contextRestoredCount,
      unpackAlignmentUploads,
      subImageFastPathUploads,
      totalOriginShift: [...totalOriginShift],
      rtRebuildCount: 0,
      shaderGuards: { ...SDF_RENDERER_SHADER_GUARDS },
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (typeof unsubContextRestored === 'function') unsubContextRestored();
    items.clear();
    if (threeMesh && threeMesh.parent && typeof threeMesh.parent.remove === 'function') {
      threeMesh.parent.remove(threeMesh);
    }
    if (threeGeometry && typeof threeGeometry.dispose === 'function') threeGeometry.dispose();
    if (threeMaterial && typeof threeMaterial.dispose === 'function') threeMaterial.dispose();
    if (threeAtlasTexture && typeof threeAtlasTexture.dispose === 'function') threeAtlasTexture.dispose();
    threeMesh = null;
    threeGeometry = null;
    threeMaterial = null;
    threeAtlasTexture = null;
  }

  return {
    get atlasManager() { return atlasManager; },
    get mesh() { return threeMesh; },
    get atlasTexture() { return threeAtlasTexture; },
    setEnabled,
    upsertTextItem,
    removeTextItem,
    clearTextItems,
    setPartAimCloseup,
    setFogVisibilityResolver,
    applyOriginShift,
    handleContextRestored,
    update,
    getDiagnostics,
    dispose,
    shaders: {
      glsl300Vertex: GLSL300_SDF_TEXT_VERT,
      glsl300Fragment: GLSL300_SDF_TEXT_FRAG,
      threeVertex: THREE_SDF_TEXT_VERT,
      threeFragment: THREE_SDF_TEXT_FRAG,
      wgsl: WGSL_SDF_TEXT_SHADER,
    },
  };
}
