// FtThreeSceneAndRtHelpers.js — 面向 rendering/* 实例化/3D纹理/数组纹理/深度捕获RT/场景构造的后端桥接子单元（L1 · <=160L）。
// 独立于 FtThreeRenderHelpers.js 与 FtThreeGeometryAndProbeHelpers.js，保证零突破行预算，并统一收口 Three.js 局部构造器与常量。

import { FT_TEXTURE_FORMATS, FT_TEXTURE_TYPES } from '../FtWeb3dBackendContract.js';
import { resolveThreeFilter, resolveThreeFormat, resolveThreeType, resolveThreeWrap } from './FtThreeCompatShim.js';

const hasCtor = (ctx, name) => Boolean(ctx?.driver && (!ctx.rawThree || typeof ctx.rawThree[name] === 'function'));

export const hasBackendInstancedMeshCtor = (ctx) => hasCtor(ctx, 'InstancedMesh');
export const hasBackendDataArrayTextureCtor = (ctx) => hasCtor(ctx, 'DataArrayTexture');
export const hasBackendDepthRtCtors = (ctx) => hasCtor(ctx, 'WebGLRenderTarget') && hasCtor(ctx, 'DepthTexture');
export const canBackendMountTerrainOrWater = (ctx) => hasCtor(ctx, 'PlaneGeometry') && hasCtor(ctx, 'Mesh');
export const canBackendMountShellFur = (ctx) => Boolean(
  hasCtor(ctx, 'ShaderMaterial') && hasCtor(ctx, 'Mesh') && (hasCtor(ctx, 'SphereGeometry') || hasCtor(ctx, 'PlaneGeometry'))
);
export const resolveBackendNoBlending = (ctx, fallback = 0) => (ctx?.rawThree?.NoBlending !== undefined ? ctx.rawThree.NoBlending : fallback);

export function makeBackendColorLinear(ctx, r = 1, g = 1, b = 1) {
  if (typeof ctx?.rawThree?.Color === 'function') return new ctx.rawThree.Color(r, g, b);
  return { r, g, b };
}

export function makeBackendObject3D(ctx) {
  if (typeof ctx?.rawThree?.Object3D === 'function') return new ctx.rawThree.Object3D();
  const v = (x = 0, y = 0, z = 0) => ({ x, y, z, set(nx, ny, nz) { this.x = nx; this.y = ny; this.z = nz; } });
  return { position: v(), rotation: v(), scale: v(1, 1, 1), matrix: { elements: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) }, updateMatrix() {} };
}

export function makeBackendOrthoCamera(ctx, left = -1, right = 1, top = 1, bottom = -1, near = 0, far = 1) {
  return hasCtor(ctx, 'OrthographicCamera') ? ctx.driver.createOrthographicCamera({ left, right, top, bottom, near, far }) : null;
}

export function makeBackendLightProbe(ctx, name = 'FtAmbientLightProbeFallback') {
  if (typeof ctx?.rawThree?.LightProbe !== 'function') return null;
  const probe = new ctx.rawThree.LightProbe(); probe.name = name; return probe;
}

export function makeBackendInstancedBufferGeometry(ctx) {
  return typeof ctx?.rawThree?.InstancedBufferGeometry === 'function' ? new ctx.rawThree.InstancedBufferGeometry() : (ctx?.driver ? ctx.driver.createBufferGeometry() : null);
}

export function makeBackendInstancedBufferAttribute(ctx, array, itemSize = 4, { dynamicDraw = true } = {}) {
  const ns = ctx?.rawThree;
  const attr = typeof ns?.InstancedBufferAttribute === 'function'
    ? new ns.InstancedBufferAttribute(array, itemSize)
    : { array, itemSize, count: Math.floor((array?.length || 0) / Math.max(1, itemSize)), needsUpdate: false, setUsage() {} };
  if (dynamicDraw && typeof attr.setUsage === 'function' && ns?.DynamicDrawUsage !== undefined) attr.setUsage(ns.DynamicDrawUsage);
  return attr;
}

export function makeBackendData3DTexture(ctx, data, resolution) {
  const ns = ctx?.rawThree;
  if (ns) {
    if (typeof ns.Data3DTexture !== 'function') return null;
    const tex = new ns.Data3DTexture(data, resolution, resolution, resolution);
    tex.format = resolveThreeFormat(FT_TEXTURE_FORMATS.RGBA, ns); tex.type = resolveThreeType(FT_TEXTURE_TYPES.UNSIGNED_BYTE, ns);
    tex.minFilter = resolveThreeFilter('linear', ns); tex.magFilter = resolveThreeFilter('linear', ns);
    const rep = resolveThreeWrap('repeat', ns); tex.wrapS = rep; tex.wrapT = rep; tex.wrapR = rep; tex.needsUpdate = true;
    return tex;
  }
  return ctx?.driver ? ctx.driver.createDataTexture({ data, width: resolution, height: resolution }) : null;
}

export function makeBackendRgbaArrayTexture(ctx, bytes, width, height, layers, { wrapS = 'repeat', wrapT = 'repeat', linear = true, unpackAlignment = 1 } = {}) {
  if (!ctx?.driver) return null;
  const ns = ctx.rawThree, filter = linear ? 'linear' : 'nearest';
  const common = { data: bytes, width, height, format: 'rgba', type: 'unsigned_byte', wrapS, wrapT, minFilter: filter, magFilter: filter, generateMipmaps: false };
  const tex = hasBackendDataArrayTextureCtor(ctx)
    ? ctx.driver.createDataArrayTexture({ ...common, depth: layers })
    : (hasCtor(ctx, 'DataTexture') ? ctx.driver.createDataTexture(common) : null);
  if (!tex) return null;
  if (ns) {
    tex.format = resolveThreeFormat(FT_TEXTURE_FORMATS.RGBA, ns); tex.type = resolveThreeType(FT_TEXTURE_TYPES.UNSIGNED_BYTE, ns);
    tex.wrapS = resolveThreeWrap(wrapS, ns); tex.wrapT = resolveThreeWrap(wrapT, ns);
    tex.minFilter = resolveThreeFilter(filter, ns); tex.magFilter = resolveThreeFilter(filter, ns);
  }
  tex.unpackAlignment = unpackAlignment; tex.generateMipmaps = false; tex.needsUpdate = true;
  return tex;
}

/** 统一创建支持 WebGL2 DepthTexture / MSAA 的离屏捕获目标（供后效与水体折射 Pass 复用）。 */
export function makeBackendDepthCaptureTarget(ctx, width, height, {
  isWebGl2 = true, withDepth = true, attachDepthTex = true, samples = 0,
  useHalfFloat = true, nearestDepth = true,
} = {}) {
  if (!hasCtor(ctx, 'WebGLRenderTarget')) return { rt: null, depthTexture: null };
  const rw = Math.max(1, Math.trunc(width));
  const rh = Math.max(1, Math.trunc(height));
  const ns = ctx.rawThree;
  let depthTexture = null;
  if (withDepth && attachDepthTex && isWebGl2 && hasCtor(ctx, 'DepthTexture')) {
    if (ns && typeof ns.DepthTexture === 'function') {
      depthTexture = new ns.DepthTexture(rw, rh, ns.UnsignedIntType ?? ns.UnsignedShortType);
      if (ns.DepthFormat !== undefined) depthTexture.format = ns.DepthFormat;
      if (nearestDepth) {
        depthTexture.minFilter = ns.NearestFilter ?? ns.LinearFilter;
        depthTexture.magFilter = ns.NearestFilter ?? ns.LinearFilter;
      }
      depthTexture.generateMipmaps = false;
    } else if (!ns) {
      depthTexture = { width: rw, height: rh, dispose() {} };
    }
  }
  if (ns) {
    const rtType = useHalfFloat && isWebGl2 && ns.HalfFloatType !== undefined ? ns.HalfFloatType : ns.UnsignedByteType;
    const rtOpts = {
      minFilter: ns.LinearFilter, magFilter: ns.LinearFilter, format: ns.RGBAFormat, type: rtType,
      depthBuffer: withDepth, depthTexture: depthTexture || undefined, stencilBuffer: false,
      resolveDepthBuffer: Boolean(withDepth && attachDepthTex), resolveStencilBuffer: false, generateMipmaps: false,
    };
    if (samples > 0) rtOpts.samples = samples;
    const rt = new ns.WebGLRenderTarget(rw, rh, rtOpts);
    if (withDepth && attachDepthTex) { rt.resolveDepthBuffer = true; rt.resolveStencilBuffer = false; }
    if (depthTexture && !rt.depthTexture) rt.depthTexture = depthTexture;
    if (rt.texture) {
      rt.texture.wrapS = ns.ClampToEdgeWrapping; rt.texture.wrapT = ns.ClampToEdgeWrapping; rt.texture.anisotropy = 1;
    }
    return { rt, depthTexture: rt.depthTexture || depthTexture };
  }
  const rt = ctx.driver.createRenderTarget({
    width: rw, height: rh, samples, depthBuffer: withDepth, depthTexture: Boolean(depthTexture),
    type: useHalfFloat ? FT_TEXTURE_TYPES.HALF_FLOAT : FT_TEXTURE_TYPES.UNSIGNED_BYTE,
  });
  return { rt, depthTexture: rt?.depthTexture || depthTexture };
}

export function makeBackendTerrainSurfaceMaterial(ctx, opts = {}) {
  const ns = ctx?.rawThree;
  if (ns) {
    const MatCtor = ns.MeshStandardMaterial || ns.MeshBasicMaterial;
    return typeof MatCtor === 'function' ? new MatCtor(opts) : null;
  }
  return ctx?.driver ? ctx.driver.createPbrMaterial(opts) : null;
}

export function makeBackendRawOrShaderMaterial(ctx, matOptions = {}) {
  if (!ctx?.driver) return null;
  const ns = ctx.rawThree;
  if (ns && typeof ns.ShaderMaterial !== 'function' && typeof ns.RawShaderMaterial === 'function') {
    return ctx.driver.createShaderMaterial({ ...matOptions, raw: true });
  }
  return hasCtor(ctx, 'ShaderMaterial') ? ctx.driver.createShaderMaterial(matOptions) : null;
}
