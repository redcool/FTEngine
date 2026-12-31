// FtHeadlessMockBackendDriver.js — 零 Web3D 依赖的无头轻量 Mock 后端驱动（FTEngine 决策 #175 Wave 1B · <= 220L）。
// 职责：
//   1. 实现与 FtBackendAdapterBridge 完全一致的跨框架驱动契约，不依赖 Three.js 或浏览器 DOM；
//   2. 供 core / physics / animation / world 四大子域在无头 Node 与跨框架切换验证中独立运行；
//   3. 内置几何体/材质/纹理/光源创建与销毁总账，严格验证 4 轮创建/销毁显存净增 +0/+0。

import { FT_SYSTEMS_BACKEND_CONTRACT_VERSION } from './FtBackendAdapterBridge.js';

function createVec3Like(x = 0, y = 0, z = 0) {
  return {
    x, y, z,
    set(nx, ny, nz) { this.x = nx; this.y = ny; this.z = nz; return this; },
    setScalar(s) { this.x = s; this.y = s; this.z = s; return this; },
  };
}

function createQuatLike(x = 0, y = 0, z = 0, w = 1) {
  return {
    x, y, z, w,
    set(nx, ny, nz, nw) { this.x = nx; this.y = ny; this.z = nz; this.w = nw; return this; },
  };
}

function createColorLike(hex = 0xffffff) {
  return {
    r: ((hex >> 16) & 255) / 255,
    g: ((hex >> 8) & 255) / 255,
    b: (hex & 255) / 255,
    setRGB(r, g, b) { this.r = r; this.g = g; this.b = b; return this; },
    setHex(h) {
      this.r = ((h >> 16) & 255) / 255;
      this.g = ((h >> 8) & 255) / 255;
      this.b = (h & 255) / 255;
      return this;
    },
  };
}

function createNodeBase(kind, name = '') {
  return {
    kind, name, visible: true, children: [],
    position: createVec3Like(0, 0, 0),
    rotation: createVec3Like(0, 0, 0),
    scale: createVec3Like(1, 1, 1),
    quaternion: createQuatLike(0, 0, 0, 1),
    add(child) {
      if (child && !this.children.includes(child)) { child.parent = this; this.children.push(child); }
      return this;
    },
    remove(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) { this.children.splice(idx, 1); if (child) child.parent = null; }
      return this;
    },
    updateMatrixWorld() {},
  };
}

export function createHeadlessMockBackendDriver() {
  const counters = {
    groupsCreated: 0, meshesCreated: 0, instancedMeshesCreated: 0, linesCreated: 0,
    geometriesCreated: 0, geometriesDisposed: 0, materialsCreated: 0, materialsDisposed: 0,
    texturesCreated: 0, texturesDisposed: 0, lightsCreated: 0, lightsDisposed: 0, mixersCreated: 0,
  };
  const constants = Object.freeze({
    DoubleSide: 2, RepeatWrapping: 1000, RGBAFormat: 1023, LoopRepeat: 2201, LoopOnce: 2200,
  });

  function makeGeometry(shape, extra = {}) {
    counters.geometriesCreated += 1;
    let disposed = false;
    return {
      isBufferGeometry: true, shape, attributes: {}, index: null, boundingSphereComputed: false, ...extra,
      computeBoundingSphere() { this.boundingSphereComputed = true; },
      dispose() { if (disposed) return; disposed = true; counters.geometriesDisposed += 1; },
      get isDisposed() { return disposed; },
    };
  }

  function makeMaterial(kind, params = {}) {
    counters.materialsCreated += 1;
    let disposed = false;
    return {
      isMaterial: true, kind, ...params,
      emissive: createColorLike(0x000000), emissiveIntensity: 0, needsUpdate: false,
      clone() { return makeMaterial(kind, { ...params, side: this.side }); },
      dispose() { if (disposed) return; disposed = true; counters.materialsDisposed += 1; },
      get isDisposed() { return disposed; },
    };
  }

  function makeLight(kind, color, intensity, extra = {}) {
    counters.lightsCreated += 1;
    let disposed = false;
    return {
      ...createNodeBase(kind, ''), isLight: true, color: createColorLike(color), intensity, ...extra,
      dispose() { if (disposed) return; disposed = true; counters.lightsDisposed += 1; },
      get isDisposed() { return disposed; },
    };
  }

  return {
    isFtWeb3dBackendDriver: true,
    contractVersion: FT_SYSTEMS_BACKEND_CONTRACT_VERSION,
    backendName: 'headless-mock-driver',
    constants,
    capabilities() {
      return {
        hasGroup: true, hasMesh: true, hasInstancedMesh: true, hasLine: true,
        hasBufferGeometry: true, hasDataTexture: true, hasDirectionalLight: true,
        hasHemisphereLight: true, hasPointLight: true, hasAnimationMixer: true,
        hasSkeleton: true, hasBox3: true, hasSRGBColorSpace: true,
      };
    },
    createGroup(name = '') { counters.groupsCreated += 1; return createNodeBase('Group', name); },
    createMesh(geometry, material, name = '') {
      counters.meshesCreated += 1;
      return { ...createNodeBase('Mesh', name), isMesh: true, geometry, material };
    },
    createInstancedMesh(geometry, material, count, name = '') {
      counters.instancedMeshesCreated += 1;
      const matrices = new Array(count);
      return {
        ...createNodeBase('InstancedMesh', name), isMesh: true, isInstancedMesh: true,
        geometry, material, count, matrices, instanceMatrix: { needsUpdate: false },
        setMatrixAt(i, mat4) { matrices[i] = mat4?.elements ? Float32Array.from(mat4.elements) : null; },
      };
    },
    createLine(geometry, material, name = '') {
      counters.linesCreated += 1;
      return { ...createNodeBase('Line', name), isLine: true, geometry, material };
    },
    createBufferGeometry(spec = {}) {
      const geo = makeGeometry('buffer');
      if (spec.positions) geo.attributes.position = { array: spec.positions, itemSize: spec.positionItemSize || 3, needsUpdate: false };
      if (spec.normals) geo.attributes.normal = { array: spec.normals, itemSize: 3, needsUpdate: false };
      if (spec.uvs) geo.attributes.uv = { array: spec.uvs, itemSize: 2, needsUpdate: false };
      if (spec.indices) geo.index = { array: spec.indices, itemSize: 1 };
      if (spec.computeBoundingSphere !== false) geo.computeBoundingSphere();
      return geo;
    },
    createSphereGeometry(r = 1, ws = 16, hs = 12) { return makeGeometry('sphere', { r, ws, hs }); },
    createBoxGeometry(w = 1, h = 1, d = 1) { return makeGeometry('box', { w, h, d }); },
    createCylinderGeometry(rt = 0.5, rb = 0.5, h = 1, segs = 12) { return makeGeometry('cylinder', { rt, rb, h, segs }); },
    createBasicMaterial(params = {}) { return makeMaterial('basic', params); },
    createPbrMaterial(params = {}) { return makeMaterial('pbr', params); },
    createLineBasicMaterial(params = {}) { return makeMaterial('lineBasic', params); },
    createDataTexture({ data, width, height, colorSpace = 'linear', repeatX = 1, repeatY = 1, wrapRepeat = true } = {}) {
      counters.texturesCreated += 1;
      let disposed = false;
      return {
        isTexture: true, image: { data, width, height }, format: constants.RGBAFormat,
        wrapS: wrapRepeat ? constants.RepeatWrapping : 0, wrapT: wrapRepeat ? constants.RepeatWrapping : 0,
        repeat: { x: repeatX, y: repeatY, set(rx, ry) { this.x = rx; this.y = ry; } },
        colorSpace: String(colorSpace || 'linear').toLowerCase() === 'srgb' ? 'srgb' : 'linear',
        needsUpdate: true,
        dispose() { if (disposed) return; disposed = true; counters.texturesDisposed += 1; },
        get isDisposed() { return disposed; },
      };
    },
    setTextureColorSpace(tex, space) {
      if (tex) tex.colorSpace = String(space || 'linear').toLowerCase() === 'srgb' ? 'srgb' : 'linear';
      return tex;
    },
    createDirectionalLight(color = 0xffffff, intensity = 1) {
      return makeLight('DirectionalLight', color, intensity, { castShadow: false, target: createNodeBase('LightTarget', 'target') });
    },
    createHemisphereLight(skyColor = 0xffffff, groundColor = 0x444444, intensity = 1) {
      return makeLight('HemisphereLight', skyColor, intensity, { groundColor: createColorLike(groundColor) });
    },
    createPointLight(color = 0xffffff, intensity = 1, distance = 0, decay = 2) {
      return makeLight('PointLight', color, intensity, { distance, decay });
    },
    createAnimationMixer(rootObject) {
      counters.mixersCreated += 1;
      const actions = [];
      return {
        rootObject, updatedSeconds: 0,
        clipAction(clip) {
          const action = {
            clip, loopMode: constants.LoopRepeat, repetitions: Infinity, clampWhenFinished: false, timeScale: 1, playing: false,
            setLoop(m, r) { this.loopMode = m; this.repetitions = r; return this; },
            reset() { return this; }, fadeIn() { return this; },
            crossFadeTo(next) { if (next) next.playing = true; return this; },
            play() { this.playing = true; return this; }, stop() { this.playing = false; return this; },
            setEffectiveWeight() { return this; }, setEffectiveTimeScale(s) { this.timeScale = s; return this; },
          };
          actions.push(action);
          return action;
        },
        update(dt) { this.updatedSeconds += Number(dt) || 0; },
        stopAllAction() { actions.forEach((a) => a.stop()); },
      };
    },
    createSkeleton(bones, boneInverses = []) { return { bones, boneInverses, isMockSkeleton: true }; },
    computeObjectWorldBox(object3D) {
      if (!object3D?.mockWorldBounds) return null;
      return { min: { ...object3D.mockWorldBounds.min }, max: { ...object3D.mockWorldBounds.max }, isEmpty: false };
    },
    math: {
      createVec3: createVec3Like,
      createQuat: createQuatLike,
      createMat4() {
        const elements = new Float32Array(16);
        elements[0] = 1; elements[5] = 1; elements[10] = 1; elements[15] = 1;
        return {
          elements,
          fromArray(arr, off = 0) { for (let i = 0; i < 16; i += 1) elements[i] = arr[off + i] ?? 0; return this; },
        };
      },
    },
    disposeResource(resource) {
      if (!resource || typeof resource.dispose !== 'function') return false;
      resource.dispose();
      return true;
    },
    getStats() {
      return {
        ...counters,
        activeGeometries: counters.geometriesCreated - counters.geometriesDisposed,
        activeMaterials: counters.materialsCreated - counters.materialsDisposed,
        activeTextures: counters.texturesCreated - counters.texturesDisposed,
        activeLights: counters.lightsCreated - counters.lightsDisposed,
      };
    },
  };
}
