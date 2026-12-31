// FtThreeGeometryAndProbeHelpers.js — 面向 rendering/* 几何体/贴图/PMREM/带混合 ShaderMaterial 的后端桥接子单元（L1 · <=150L）。
// 独立于 FtThreeRenderHelpers.js，保证零突破行预算，并统一收口 Three.js 局部构造器与常量访问。

import { resolveThreeFilter, resolveThreeFormat, resolveThreeType, resolveThreeWrap } from './FtThreeCompatShim.js';
import { makeBackendShaderMaterial } from './FtThreeRenderHelpers.js';

const canUse = (ctx, ctor) => Boolean(ctx?.driver && (!ctx.rawThree || typeof ctx.rawThree[ctor] === 'function'));

export function makeBackendBufferGeometry(ctx) {
  return canUse(ctx, 'BufferGeometry') ? ctx.driver.createBufferGeometry() : null;
}

export function makeBackendBufferAttribute(ctx, array, itemSize = 3, { dynamicDraw = false } = {}) {
  const attr = typeof ctx?.rawThree?.BufferAttribute === 'function'
    ? new ctx.rawThree.BufferAttribute(array, itemSize)
    : { array, itemSize, count: Math.floor((array?.length || 0) / Math.max(1, itemSize)), needsUpdate: false };
  if (dynamicDraw && typeof attr.setUsage === 'function' && ctx?.rawThree?.DynamicDrawUsage !== undefined) {
    attr.setUsage(ctx.rawThree.DynamicDrawUsage);
  }
  return attr;
}

export function makeBackendPlaneGeometry(ctx, width = 1, height = 1, segX = 1, segY = 1) {
  if (typeof ctx?.rawThree?.PlaneGeometry === 'function') return new ctx.rawThree.PlaneGeometry(width, height, segX, segY);
  return ctx?.driver ? ctx.driver.createBufferGeometry({ attributes: { position: { array: new Float32Array(12), itemSize: 3 } } }) : null;
}

export function makeBackendSphereGeometry(ctx, radius = 1, segW = 16, segH = 12) {
  if (typeof ctx?.rawThree?.SphereGeometry === 'function') return new ctx.rawThree.SphereGeometry(radius, segW, segH);
  return ctx?.driver ? ctx.driver.createBufferGeometry({ attributes: { position: { array: new Float32Array(72), itemSize: 3 } } }) : null;
}

export function makeBackendScene(ctx) {
  if (typeof ctx?.rawThree?.Scene === 'function') return new ctx.rawThree.Scene();
  return ctx?.driver ? ctx.driver.createGroup('FT_VirtualScene') : null;
}

export function makeBackendShaderMaterialWithBlending(ctx, matOptions = {}) {
  const mat = makeBackendShaderMaterial(ctx, matOptions);
  if (!mat) return null;
  if (matOptions.blending !== undefined) mat.blending = matOptions.blending;
  if (matOptions.premultipliedAlpha !== undefined) mat.premultipliedAlpha = Boolean(matOptions.premultipliedAlpha);
  if (matOptions.polygonOffset !== undefined) mat.polygonOffset = Boolean(matOptions.polygonOffset);
  if (matOptions.polygonOffsetFactor !== undefined) mat.polygonOffsetFactor = matOptions.polygonOffsetFactor;
  return mat;
}

export function configureBackendTextureSampling(ctx, tex, {
  wrap = 'clamp', minFilter = 'linear', magFilter = 'linear',
  generateMipmaps = false, flipY = undefined, noColorSpace = false, anisotropy = undefined,
} = {}) {
  if (!tex) return tex;
  const ns = ctx?.rawThree;
  if (ns) {
    tex.wrapS = resolveThreeWrap(wrap, ns);
    tex.wrapT = resolveThreeWrap(wrap, ns);
    tex.minFilter = minFilter === 'linear_mipmap_linear'
      ? (ns.LinearMipmapLinearFilter ?? ns.LinearFilter ?? 1006)
      : resolveThreeFilter(minFilter, ns);
    tex.magFilter = resolveThreeFilter(magFilter, ns);
    tex.generateMipmaps = minFilter === 'linear_mipmap_linear' ? Boolean(ns.LinearMipmapLinearFilter) : Boolean(generateMipmaps);
    if (noColorSpace && 'colorSpace' in tex && ns.NoColorSpace !== undefined) tex.colorSpace = ns.NoColorSpace;
  } else {
    tex.wrapS = wrap; tex.wrapT = wrap; tex.minFilter = minFilter; tex.magFilter = magFilter;
    tex.generateMipmaps = Boolean(generateMipmaps);
    if (noColorSpace) tex.colorSpace = 'none';
  }
  if (flipY !== undefined && 'flipY' in tex) tex.flipY = Boolean(flipY);
  if (anisotropy !== undefined && 'anisotropy' in tex) tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

export function makeBackendImageTexture(ctx, imageSource, samplingOpts = {}) {
  if (typeof ctx?.rawThree?.Texture === 'function') {
    const tex = new ctx.rawThree.Texture(imageSource);
    return configureBackendTextureSampling(ctx, tex, samplingOpts);
  }
  if (ctx?.driver) {
    const tex = ctx.driver.createDataTexture({ width: imageSource?.width || 1, height: imageSource?.height || 1 });
    tex.image = imageSource;
    return configureBackendTextureSampling(ctx, tex, samplingOpts);
  }
  return null;
}

export function hasBackendImageTextureCtor(ctx) {
  return Boolean(ctx?.driver && (!ctx.rawThree || typeof ctx.rawThree.Texture === 'function'));
}

export function makeBackendManagedTexture(ctx, { kind = 'texture_2d', data = null, width = 1, height = 1, layers = 1, depth = 1, format = 'rgba', type = 'unsigned_byte', unpackAlignment = 1, generateMipmaps = false, linearFilter = true, clampToEdge = true } = {}) {
  if (!ctx?.driver) return null;
  const ns = ctx.rawThree;
  let tex = null;
  if (kind === 'texture_2d_array' && canUse(ctx, 'DataArrayTexture')) {
    tex = ctx.driver.createDataArrayTexture({ data, width, height, depth: layers, format, type });
  } else if (kind === 'texture_3d' && ns && typeof ns.Data3DTexture === 'function') {
    tex = new ns.Data3DTexture(data, width, height, depth);
    tex.format = resolveThreeFormat(format, ns);
    tex.type = resolveThreeType(type, ns);
  } else if (canUse(ctx, 'DataTexture')) {
    tex = ctx.driver.createDataTexture({ data, width, height, format, type });
  }
  if (!tex) return null;
  tex.unpackAlignment = unpackAlignment;
  tex.generateMipmaps = Boolean(generateMipmaps);
  if (ns) {
    if (linearFilter && ns.LinearFilter !== undefined) { tex.minFilter = ns.LinearFilter; tex.magFilter = ns.LinearFilter; }
    if (clampToEdge && ns.ClampToEdgeWrapping !== undefined) { tex.wrapS = ns.ClampToEdgeWrapping; tex.wrapT = ns.ClampToEdgeWrapping; }
  }
  tex.needsUpdate = true;
  return tex;
}

export function canBackendBakePmrem(ctx, renderer) {
  if (!renderer || typeof renderer.render !== 'function' || typeof renderer.getContext !== 'function' || !ctx?.rawThree) return false;
  const ns = ctx.rawThree;
  return Boolean(
    typeof ns.PMREMGenerator === 'function' && typeof ns.Scene === 'function' &&
    typeof ns.SphereGeometry === 'function' && typeof ns.ShaderMaterial === 'function'
  );
}

export function makeBackendPmremGenerator(ctx, renderer) {
  return typeof ctx?.rawThree?.PMREMGenerator === 'function' ? new ctx.rawThree.PMREMGenerator(renderer) : null;
}
