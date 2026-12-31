// FtBackendAdapterBridge.js — L1 核心层跨 Web3D 框架轻量适配桥接器（FTEngine 决策 #175 Wave 1B · <= 240L）。
// 职责：
//   1. 为 core / physics / animation / world 四大子域提供统一跨框架抽象收口，彻底消除子域内的裸 Three 构造与版本差异；
//   2. 100% 向后兼容既有调用方传入的传统 Three 命名空间（WeakMap 缓存包装，零每帧 GC）；
//   3. 原生桥接 IFtWeb3dBackendDriver（FtThreeBackendDriver / FtMockWeb3dDriver / 无头 Mock / 未来自研 WebGPU 驱动）。

export const FT_SYSTEMS_BACKEND_CONTRACT_VERSION = 'ft.web3d.backend/v1';

const driverBridgeCache = new WeakMap();
const DEFAULT_CONSTANTS = Object.freeze({
  DoubleSide: 2, RepeatWrapping: 1000, RGBAFormat: 1023, LoopRepeat: 2201, LoopOnce: 2200,
});

export function isSystemsBackendDriver(candidate) {
  if (!candidate || typeof candidate !== 'object') return false;
  if (candidate.isFtWeb3dBackendDriver === true) return true;
  return typeof candidate.createGroup === 'function' || typeof candidate.createBufferGeometry === 'function' || typeof candidate.createDataTexture === 'function';
}

function applyColorSpaceToTexture(texture, space, legacyNs) {
  if (!texture || typeof texture !== 'object') return texture;
  const isSrgb = String(space || 'linear').trim().toLowerCase() === 'srgb';
  // 统一吸收 r152+ colorSpace 与旧版 encoding 差异，杜绝子域分散判断
  if (isSrgb) {
    if (legacyNs?.SRGBColorSpace !== undefined) texture.colorSpace = legacyNs.SRGBColorSpace;
    else if (legacyNs?.sRGBEncoding !== undefined) texture.encoding = legacyNs.sRGBEncoding;
    else if ('colorSpace' in texture) texture.colorSpace = 'srgb';
  } else if (legacyNs?.LinearSRGBColorSpace !== undefined) texture.colorSpace = legacyNs.LinearSRGBColorSpace;
  else if (legacyNs?.NoColorSpace !== undefined) texture.colorSpace = legacyNs.NoColorSpace;
  else if (legacyNs?.LinearEncoding !== undefined) texture.encoding = legacyNs.LinearEncoding;
  else if ('colorSpace' in texture) texture.colorSpace = '';
  return texture;
}

function disposeBackendObject(resource) {
  if (!resource || typeof resource !== 'object' || typeof resource.dispose !== 'function') return false;
  resource.dispose();
  return true;
}

/** 将传统 Three 兼容命名空间包装为标准跨框架后端驱动（WeakMap 缓存，零重复分配）。 */
export function wrapLegacyThreeNamespaceAsDriver(legacyNamespace) {
  if (!legacyNamespace || typeof legacyNamespace !== 'object') return null;
  if (legacyNamespace.isFtWeb3dBackendDriver === true) return legacyNamespace;
  const cached = driverBridgeCache.get(legacyNamespace);
  if (cached) return cached;

  const ns = legacyNamespace;
  const constants = Object.freeze({
    DoubleSide: typeof ns.DoubleSide === 'number' ? ns.DoubleSide : DEFAULT_CONSTANTS.DoubleSide,
    RepeatWrapping: ns.RepeatWrapping !== undefined ? ns.RepeatWrapping : DEFAULT_CONSTANTS.RepeatWrapping,
    RGBAFormat: ns.RGBAFormat !== undefined ? ns.RGBAFormat : DEFAULT_CONSTANTS.RGBAFormat,
    LoopRepeat: ns.LoopRepeat !== undefined ? ns.LoopRepeat : DEFAULT_CONSTANTS.LoopRepeat,
    LoopOnce: ns.LoopOnce !== undefined ? ns.LoopOnce : DEFAULT_CONSTANTS.LoopOnce,
  });

  const driver = {
    isFtWeb3dBackendDriver: true,
    contractVersion: FT_SYSTEMS_BACKEND_CONTRACT_VERSION,
    backendName: 'three-compat-adapter',
    constants,
    capabilities() {
      return {
        hasGroup: typeof ns.Group === 'function', hasMesh: typeof ns.Mesh === 'function',
        hasInstancedMesh: typeof ns.InstancedMesh === 'function', hasLine: typeof ns.Line === 'function',
        hasBufferGeometry: typeof ns.BufferGeometry === 'function', hasDataTexture: typeof ns.DataTexture === 'function',
        hasDirectionalLight: typeof ns.DirectionalLight === 'function', hasHemisphereLight: typeof ns.HemisphereLight === 'function',
        hasPointLight: typeof ns.PointLight === 'function', hasAnimationMixer: typeof ns.AnimationMixer === 'function',
        hasSkeleton: typeof ns.Skeleton === 'function', hasBox3: typeof ns.Box3 === 'function',
        hasSRGBColorSpace: ns.SRGBColorSpace !== undefined,
      };
    },
    createGroup(name = '') {
      if (typeof ns.Group !== 'function') return null;
      const g = new ns.Group();
      if (name) g.name = name;
      return g;
    },
    createMesh(geometry, material, name = '') {
      if (typeof ns.Mesh !== 'function') return null;
      const m = new ns.Mesh(geometry, material);
      if (name) m.name = name;
      return m;
    },
    createInstancedMesh(geometry, material, count, name = '') {
      if (typeof ns.InstancedMesh !== 'function') return null;
      const im = new ns.InstancedMesh(geometry, material, count);
      if (name) im.name = name;
      return im;
    },
    createLine(geometry, material, name = '') {
      if (typeof ns.Line !== 'function') return null;
      const l = new ns.Line(geometry, material);
      if (name) l.name = name;
      return l;
    },
    createBufferGeometry(spec = {}) {
      if (typeof ns.BufferGeometry !== 'function') return null;
      const geo = new ns.BufferGeometry();
      const Attr = ns.BufferAttribute;
      if (typeof Attr === 'function') {
        if (spec.positions) geo.setAttribute('position', new Attr(spec.positions, spec.positionItemSize || 3));
        if (spec.normals) geo.setAttribute('normal', new Attr(spec.normals, 3));
        if (spec.uvs) geo.setAttribute('uv', new Attr(spec.uvs, 2));
        if (spec.indices) geo.setIndex(new Attr(spec.indices, 1));
      }
      if (spec.computeBoundingSphere !== false && typeof geo.computeBoundingSphere === 'function') geo.computeBoundingSphere();
      return geo;
    },
    createSphereGeometry: (r = 1, ws = 16, hs = 12) => (typeof ns.SphereGeometry === 'function' ? new ns.SphereGeometry(r, ws, hs) : null),
    createBoxGeometry: (w = 1, h = 1, d = 1) => (typeof ns.BoxGeometry === 'function' ? new ns.BoxGeometry(w, h, d) : null),
    createCylinderGeometry: (rt = 0.5, rb = 0.5, h = 1, segs = 12) => (typeof ns.CylinderGeometry === 'function' ? new ns.CylinderGeometry(rt, rb, h, segs) : null),
    createBasicMaterial: (params = {}) => (typeof ns.MeshBasicMaterial === 'function' ? new ns.MeshBasicMaterial(params) : { ...params }),
    createPbrMaterial: (params = {}) => (typeof ns.MeshStandardMaterial === 'function' ? new ns.MeshStandardMaterial(params) : { ...params }),
    createLineBasicMaterial: (params = {}) => (typeof ns.LineBasicMaterial === 'function' ? new ns.LineBasicMaterial(params) : { ...params }),
    createDataTexture({ data, width, height, colorSpace = 'linear', repeatX = 1, repeatY = 1, wrapRepeat = true } = {}) {
      if (typeof ns.DataTexture !== 'function') return null;
      const tex = new ns.DataTexture(data, width, height, ns.RGBAFormat);
      if (wrapRepeat && ns.RepeatWrapping !== undefined) { tex.wrapS = ns.RepeatWrapping; tex.wrapT = ns.RepeatWrapping; }
      if (tex.repeat && typeof tex.repeat.set === 'function') tex.repeat.set(repeatX, repeatY);
      applyColorSpaceToTexture(tex, colorSpace, ns);
      tex.needsUpdate = true;
      return tex;
    },
    setTextureColorSpace: (texture, space) => applyColorSpaceToTexture(texture, space, ns),
    createDirectionalLight: (c = 0xffffff, i = 1) => (typeof ns.DirectionalLight === 'function' ? new ns.DirectionalLight(c, i) : null),
    createHemisphereLight: (s = 0xffffff, g = 0x444444, i = 1) => (typeof ns.HemisphereLight === 'function' ? new ns.HemisphereLight(s, g, i) : null),
    createPointLight: (c = 0xffffff, i = 1, d = 0, dec = 2) => (typeof ns.PointLight === 'function' ? new ns.PointLight(c, i, d, dec) : null),
    createAnimationMixer: (root) => (typeof ns.AnimationMixer === 'function' ? new ns.AnimationMixer(root) : null),
    createSkeleton(bones, boneInverses, fallbackCtor = null) {
      const Ctor = typeof ns.Skeleton === 'function' ? ns.Skeleton : fallbackCtor;
      return typeof Ctor === 'function' ? new Ctor(bones, boneInverses) : null;
    },
    computeObjectWorldBox(object3D) {
      if (typeof ns.Box3 !== 'function' || !object3D) return null;
      const box = new ns.Box3().setFromObject(object3D);
      return { min: box.min, max: box.max, isEmpty: typeof box.isEmpty === 'function' ? box.isEmpty() : false };
    },
    math: {
      createVec3: (x = 0, y = 0, z = 0) => (typeof ns.Vector3 === 'function' ? new ns.Vector3(x, y, z) : { x, y, z }),
      createQuat: (x = 0, y = 0, z = 0, w = 1) => (typeof ns.Quaternion === 'function' ? new ns.Quaternion(x, y, z, w) : { x, y, z, w }),
      createMat4: () => (typeof ns.Matrix4 === 'function' ? new ns.Matrix4() : { elements: new Float32Array(16) }),
    },
    disposeResource: disposeBackendObject,
  };

  driverBridgeCache.set(legacyNamespace, driver);
  return driver;
}

function adaptExternalWeb3dDriver(driver) {
  const cached = driverBridgeCache.get(driver);
  if (cached) return cached;
  const rawCompat = typeof driver.getRawNamespace === 'function' ? wrapLegacyThreeNamespaceAsDriver(driver.getRawNamespace()) : null;
  const baseCaps = typeof driver.capabilities === 'function' ? driver.capabilities() : {};

  const adapted = {
    isFtWeb3dBackendDriver: true,
    contractVersion: baseCaps.contractVersion || FT_SYSTEMS_BACKEND_CONTRACT_VERSION,
    backendName: baseCaps.driverName || driver.backendName || 'web3d-backend-driver',
    constants: driver.constants || rawCompat?.constants || DEFAULT_CONSTANTS,
    capabilities() {
      const rc = rawCompat?.capabilities() || {};
      return {
        ...baseCaps, hasGroup: typeof driver.createGroup === 'function', hasMesh: typeof driver.createMesh === 'function',
        hasInstancedMesh: typeof driver.createInstancedMesh === 'function', hasLine: typeof driver.createLine === 'function' || Boolean(rc.hasLine),
        hasBufferGeometry: typeof driver.createBufferGeometry === 'function', hasDataTexture: typeof driver.createDataTexture === 'function',
        hasDirectionalLight: typeof driver.createDirectionalLight === 'function' || Boolean(rc.hasDirectionalLight),
        hasHemisphereLight: typeof driver.createHemisphereLight === 'function' || Boolean(rc.hasHemisphereLight),
        hasPointLight: typeof driver.createPointLight === 'function' || Boolean(rc.hasPointLight),
        hasAnimationMixer: typeof driver.createAnimationMixer === 'function' || Boolean(rc.hasAnimationMixer),
        hasSkeleton: typeof driver.createSkeleton === 'function' || Boolean(rc.hasSkeleton),
        hasBox3: typeof driver.math?.createBox3 === 'function' || Boolean(rc.hasBox3),
      };
    },
    createGroup: (name = '') => driver.createGroup(name),
    createMesh: (geo, mat, name = '') => driver.createMesh(geo, mat, name),
    createInstancedMesh: (geo, mat, count, name = '') => (typeof driver.createInstancedMesh === 'function' ? driver.createInstancedMesh(geo, mat, count, name) : null),
    createLine: (geo, mat, name = '') => (typeof driver.createLine === 'function' ? driver.createLine(geo, mat, name) : rawCompat?.createLine(geo, mat, name) ?? null),
    createBufferGeometry(spec = {}) {
      const attributes = spec.attributes ? { ...spec.attributes } : {};
      if (spec.positions) attributes.position = { array: spec.positions, itemSize: spec.positionItemSize || 3 };
      if (spec.normals) attributes.normal = { array: spec.normals, itemSize: 3 };
      if (spec.uvs) attributes.uv = { array: spec.uvs, itemSize: 2 };
      const geo = driver.createBufferGeometry({ attributes, index: spec.indices || spec.index || null });
      if (spec.computeBoundingSphere !== false && typeof geo?.computeBoundingSphere === 'function') geo.computeBoundingSphere();
      return geo;
    },
    createSphereGeometry: (r = 1, ws = 16, hs = 12) => (rawCompat ? rawCompat.createSphereGeometry(r, ws, hs) : driver.createBufferGeometry({ attributes: { position: { array: new Float32Array(3), itemSize: 3 } } })),
    createBoxGeometry: (w = 1, h = 1, d = 1) => (rawCompat ? rawCompat.createBoxGeometry(w, h, d) : driver.createBufferGeometry({ attributes: { position: { array: new Float32Array(24), itemSize: 3 } } })),
    createCylinderGeometry: (rt = 0.5, rb = 0.5, h = 1, s = 12) => (rawCompat ? rawCompat.createCylinderGeometry(rt, rb, h, s) : driver.createBufferGeometry({ attributes: { position: { array: new Float32Array(24), itemSize: 3 } } })),
    createBasicMaterial: (p = {}) => (rawCompat ? rawCompat.createBasicMaterial(p) : driver.createPbrMaterial(p)),
    createPbrMaterial: (p = {}) => driver.createPbrMaterial(p),
    createLineBasicMaterial: (p = {}) => (rawCompat ? rawCompat.createLineBasicMaterial(p) : driver.createPbrMaterial(p)),
    createDataTexture({ data, width, height, colorSpace = 'linear', repeatX = 1, repeatY = 1, wrapRepeat = true } = {}) {
      const tex = driver.createDataTexture({ data, width, height, colorSpace, wrapS: wrapRepeat ? 'repeat' : 'clamp_to_edge', wrapT: wrapRepeat ? 'repeat' : 'clamp_to_edge' });
      if (tex?.repeat && typeof tex.repeat.set === 'function') tex.repeat.set(repeatX, repeatY);
      return tex;
    },
    setTextureColorSpace: (tex, space) => (typeof driver.setTextureColorSpace === 'function' ? driver.setTextureColorSpace(tex, space) : tex),
    createDirectionalLight: (c, i) => (typeof driver.createDirectionalLight === 'function' ? driver.createDirectionalLight(c, i) : rawCompat?.createDirectionalLight(c, i) ?? null),
    createHemisphereLight: (s, g, i) => (typeof driver.createHemisphereLight === 'function' ? driver.createHemisphereLight(s, g, i) : rawCompat?.createHemisphereLight(s, g, i) ?? null),
    createPointLight: (c, i, d, dec) => (typeof driver.createPointLight === 'function' ? driver.createPointLight(c, i, d, dec) : rawCompat?.createPointLight(c, i, d, dec) ?? null),
    createAnimationMixer: (root) => (typeof driver.createAnimationMixer === 'function' ? driver.createAnimationMixer(root) : rawCompat?.createAnimationMixer(root) ?? null),
    createSkeleton: (b, inv, fb) => (typeof driver.createSkeleton === 'function' ? driver.createSkeleton(b, inv, fb) : rawCompat ? rawCompat.createSkeleton(b, inv, fb) : (typeof fb === 'function' ? new fb(b, inv) : null)),
    computeObjectWorldBox(obj) {
      if (rawCompat) return rawCompat.computeObjectWorldBox(obj);
      if (typeof driver.math?.createBox3 === 'function' && obj) {
        const box = driver.math.createBox3();
        if (typeof box.setFromObject === 'function') box.setFromObject(obj);
        return { min: box.min, max: box.max, isEmpty: typeof box.isEmpty === 'function' ? box.isEmpty() : true };
      }
      return null;
    },
    math: driver.math || rawCompat?.math || { createVec3: (x = 0, y = 0, z = 0) => ({ x, y, z }), createQuat: (x = 0, y = 0, z = 0, w = 1) => ({ x, y, z, w }), createMat4: () => ({ elements: new Float32Array(16) }) },
    disposeResource: (res) => (typeof driver.disposeResource === 'function' ? driver.disposeResource(res) : disposeBackendObject(res)),
  };

  driverBridgeCache.set(driver, adapted);
  return adapted;
}

/** 统一解析后端驱动：内部驱动直接透传，IFtWeb3dBackendDriver 自动零分配桥接，传统命名空间透明兼容包装。 */
export function resolveSystemsBackendAdapter(driverOrNamespace) {
  if (!driverOrNamespace || typeof driverOrNamespace !== 'object') return null;
  if (driverOrNamespace.isFtWeb3dBackendDriver === true) return driverOrNamespace;
  if (isSystemsBackendDriver(driverOrNamespace)) return adaptExternalWeb3dDriver(driverOrNamespace);
  return wrapLegacyThreeNamespaceAsDriver(driverOrNamespace);
}
