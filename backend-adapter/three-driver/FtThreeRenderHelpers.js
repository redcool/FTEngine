// FtThreeRenderHelpers.js — 面向 rendering/* 渲染域的统一后端适配桥接工具（L1 · <=180L）。
// 集中收口 Three.js 局部构造器与兼容检测，使上层渲染模块同时兼容 IFtWeb3dBackendDriver（含 MockDriver）与旧版 { THREE } 注入。

import { FT_TEXTURE_TYPES } from '../FtWeb3dBackendContract.js';
import { createFtThreeBackendDriver } from './FtThreeBackendDriver.js';
import { resolveThreeFilter, resolveThreeType } from './FtThreeCompatShim.js';

function isCompliantDriver(candidate) {
  return Boolean(
    candidate && typeof candidate === 'object' &&
    typeof candidate.capabilities === 'function' &&
    candidate.math && typeof candidate.createRenderTarget === 'function'
  );
}

const LEGACY_THREE_DRIVER_CACHE = new WeakMap();

/** 将外部传入的 backendAdapter 或旧版 THREE 命名空间归一化为统一适配上下文（支持部分字段 Mock，并复用驱动包装零重复分配）。 */
export function resolveRenderingBackend(backendAdapter = null, legacyThree = null) {
  const chosenDriver = isCompliantDriver(backendAdapter) ? backendAdapter : (isCompliantDriver(legacyThree) ? legacyThree : null);
  if (chosenDriver) {
    const rawThree = typeof chosenDriver.getRawNamespace === 'function' ? chosenDriver.getRawNamespace() : null;
    return { driver: chosenDriver, rawThree, hasBackend: true, isMock: !rawThree };
  }
  if (legacyThree && typeof legacyThree === 'object') {
    let driver = LEGACY_THREE_DRIVER_CACHE.get(legacyThree);
    if (!driver) {
      driver = createFtThreeBackendDriver(legacyThree);
      LEGACY_THREE_DRIVER_CACHE.set(legacyThree, driver);
    }
    return { driver, rawThree: legacyThree, hasBackend: true, isMock: false };
  }
  return { driver: null, rawThree: null, hasBackend: false, isMock: false };
}

const canUseCtor = (ctx, ctorName) => Boolean(ctx?.driver && (!ctx.rawThree || typeof ctx.rawThree[ctorName] === 'function'));

export function makeBackendVec2(ctx, x = 0, y = 0) {
  return canUseCtor(ctx, 'Vector2') ? ctx.driver.math.createVec2(x, y) : { x, y, set(nx, ny) { this.x = nx; this.y = ny; return this; } };
}
export function makeBackendVec3(ctx, x = 0, y = 0, z = 0) {
  return canUseCtor(ctx, 'Vector3') ? ctx.driver.math.createVec3(x, y, z) : { x, y, z, set(nx, ny, nz) { this.x = nx; this.y = ny; this.z = nz; return this; } };
}
export function makeBackendVec4(ctx, x = 0, y = 0, z = 0, w = 0) {
  return canUseCtor(ctx, 'Vector4') ? ctx.driver.math.createVec4(x, y, z, w) : { x, y, z, w, set(nx, ny, nz, nw) { this.x = nx; this.y = ny; this.z = nz; this.w = nw; return this; } };
}
export function makeBackendMat4(ctx) {
  if (canUseCtor(ctx, 'Matrix4')) return ctx.driver.math.createMat4();
  const elements = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  return { elements, copy(m) { if (m?.elements) this.elements.set(m.elements); return this; }, fromArray(a, o = 0) { for (let i = 0; i < 16; i += 1) this.elements[i] = a[o + i] || 0; return this; } };
}

export const makeBackendColor = (ctx, value = 0xffffff) => (canUseCtor(ctx, 'Color') ? ctx.driver.math.createColor(value) : null);
export const makeBackendQuat = (ctx) => (canUseCtor(ctx, 'Quaternion') ? ctx.driver.math.createQuat() : null);
export const makeBackendEuler = (ctx) => (canUseCtor(ctx, 'Euler') ? ctx.driver.math.createEuler() : null);
export const makeBackendFrustum = (ctx) => (canUseCtor(ctx, 'Frustum') ? ctx.driver.math.createFrustum() : null);
export const makeBackendSphere = (ctx, radius = 1) => (canUseCtor(ctx, 'Sphere') ? ctx.driver.math.createSphere(makeBackendVec3(ctx, 0, 0, 0), radius) : null);

export function makeBackendGroup(ctx, name = '') {
  if (!canUseCtor(ctx, 'Group')) return null;
  const group = ctx.driver.createGroup(name);
  if (group && !group.userData) group.userData = {};
  return group;
}

export function makeBackendMesh(ctx, geometry, material, name = '') {
  if (!canUseCtor(ctx, 'Mesh')) return null;
  const mesh = ctx.driver.createMesh(geometry, material, name);
  if (mesh && !mesh.userData) mesh.userData = {};
  return mesh;
}

export function makeBackendInstancedMesh(ctx, geometry, material, count = 1, name = '', { dynamicDraw = false } = {}) {
  if (!canUseCtor(ctx, 'InstancedMesh')) return null;
  const instanced = ctx.driver.createInstancedMesh(geometry, material, count, name);
  if (instanced && !instanced.userData) instanced.userData = {};
  if (dynamicDraw && instanced?.instanceMatrix?.setUsage) instanced.instanceMatrix.setUsage(ctx.rawThree?.DynamicDrawUsage ?? 35048);
  return instanced;
}

export const makeBackendShaderMaterial = (ctx, matOptions = {}) => (canUseCtor(ctx, 'ShaderMaterial') ? ctx.driver.createShaderMaterial(matOptions) : null);
export const makeBackendPbrMaterial = (ctx, matOptions = {}) => (canUseCtor(ctx, 'MeshStandardMaterial') ? ctx.driver.createPbrMaterial(matOptions) : null);
export const makeBackendPerspectiveCamera = (ctx, camOptions = {}) => (canUseCtor(ctx, 'PerspectiveCamera') ? ctx.driver.createPerspectiveCamera(camOptions) : null);

export function makeBackendDataTexture(ctx, texOptions = {}) {
  if (!canUseCtor(ctx, 'DataTexture')) return null;
  const opts = { ...texOptions };
  if (opts.type === FT_TEXTURE_TYPES.FLOAT && ctx.rawThree && ctx.rawThree.FloatType === undefined) {
    opts.type = FT_TEXTURE_TYPES.UNSIGNED_BYTE;
    opts.data = opts.byteFallbackData || new Uint8Array((opts.width || 1) * (opts.height || 1) * 4);
  }
  return ctx.driver.createDataTexture(opts);
}

export function makeBackendRenderTarget(ctx, rtOptions = {}) {
  if (!canUseCtor(ctx, 'WebGLRenderTarget')) return null;
  const canHalfFloat = !ctx.rawThree || ctx.rawThree.HalfFloatType !== undefined;
  const effectiveOpts = { ...rtOptions, type: rtOptions.type === FT_TEXTURE_TYPES.HALF_FLOAT && !canHalfFloat ? FT_TEXTURE_TYPES.UNSIGNED_BYTE : rtOptions.type };
  const target = ctx.driver.createRenderTarget(effectiveOpts);
  if (rtOptions.generateMipmaps === false && target?.texture) target.texture.generateMipmaps = false;
  if (target?.depthTexture && ctx.rawThree) {
    if (rtOptions.depthFilter) {
      const f = resolveThreeFilter(rtOptions.depthFilter, ctx.rawThree);
      target.depthTexture.minFilter = f; target.depthTexture.magFilter = f;
    }
    if (rtOptions.depthFormat && ctx.rawThree.DepthFormat !== undefined) target.depthTexture.format = ctx.rawThree.DepthFormat;
    if (rtOptions.depthType) target.depthTexture.type = resolveThreeType(rtOptions.depthType, ctx.rawThree);
  }
  return target;
}

export function makeBackendStandaloneDepthTexture(ctx, width = 1, height = 1, { nearest = true } = {}) {
  if (!ctx?.rawThree || typeof ctx.rawThree.DepthTexture !== 'function') return null;
  const dt = new ctx.rawThree.DepthTexture(width, height);
  if (ctx.rawThree.UnsignedIntType !== undefined) dt.type = ctx.rawThree.UnsignedIntType;
  if (ctx.rawThree.DepthFormat !== undefined) dt.format = ctx.rawThree.DepthFormat;
  if (nearest && ctx.rawThree.NearestFilter !== undefined) { dt.minFilter = ctx.rawThree.NearestFilter; dt.magFilter = ctx.rawThree.NearestFilter; }
  return dt;
}

export function makeBackendBoxGeometry(ctx, w = 1, h = 1, d = 1) {
  if (typeof ctx?.rawThree?.BoxGeometry === 'function') return new ctx.rawThree.BoxGeometry(w, h, d);
  return ctx?.driver ? ctx.driver.createBufferGeometry({ attributes: { position: { array: new Float32Array(72), itemSize: 3 } } }) : null;
}

export function attachBackendBufferAttribute(ctx, geometry, name, typedArray, itemSize = 3) {
  if (!geometry || typeof geometry.setAttribute !== 'function') return false;
  const attr = typeof ctx?.rawThree?.BufferAttribute === 'function'
    ? new ctx.rawThree.BufferAttribute(typedArray, itemSize)
    : { array: typedArray, itemSize, count: Math.floor(typedArray.length / Math.max(1, itemSize)) };
  geometry.setAttribute(name, attr);
  return true;
}

export function makeBackendDirectionalLight(ctx, color = 0xffffff, intensity = 1) {
  if (typeof ctx?.rawThree?.DirectionalLight === 'function') return new ctx.rawThree.DirectionalLight(color, intensity);
  if (!ctx?.driver) return null;
  return {
    name: '', visible: true, castShadow: false, intensity, color: makeBackendColor(ctx, color),
    position: makeBackendVec3(ctx, 0, 10, 0),
    target: { name: '', position: makeBackendVec3(ctx, 0, 0, 0), updateMatrixWorld() {} },
    shadow: {
      mapSize: { x: 512, y: 512, set(w, h) { this.x = w; this.y = h; } }, bias: 0, normalBias: 0, map: null,
      camera: { left: -10, right: 10, top: 10, bottom: -10, near: 0.5, far: 500, updateProjectionMatrix() {} },
    },
    updateMatrixWorld() {}, dispose() {},
  };
}

export function makeBackendDepthMaterial(ctx) {
  if (typeof ctx?.rawThree?.MeshDepthMaterial === 'function') return new ctx.rawThree.MeshDepthMaterial();
  return ctx?.driver ? ctx.driver.createShaderMaterial({ vertexShader: '', fragmentShader: '' }) : null;
}

export const getBackendShaderChunkTable = (backendOrThree) => resolveRenderingBackend(backendOrThree, backendOrThree).rawThree?.ShaderChunk || null;
export const getBackendNoToneMappingConst = (ctx) => ctx?.rawThree?.NoToneMapping ?? 0;
export const hasBackendHalfFloatSupport = (ctx) => Boolean(ctx?.driver && (!ctx.rawThree || ctx.rawThree.HalfFloatType !== undefined));

export function canBackendAllocatePostProcessGpu(ctx, renderer) {
  if (!renderer || typeof renderer.render !== 'function' || typeof renderer.setRenderTarget !== 'function' || !ctx?.driver) return false;
  if (!ctx.rawThree) return true;
  const ns = ctx.rawThree;
  return Boolean(
    typeof ns.WebGLRenderTarget === 'function' && typeof ns.ShaderMaterial === 'function' &&
    typeof ns.Scene === 'function' && typeof ns.OrthographicCamera === 'function' &&
    typeof ns.PlaneGeometry === 'function' && typeof ns.Mesh === 'function'
  );
}
