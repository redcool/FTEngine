// FtEditorBackendBridge.js — L4 编辑器域跨 Web 3D 框架轻量适配桥（决策 #175 Wave 1C · <= 280L · --release 0 B · 0 DOM）。
// 职责：统一收口 editor/ 对底层 3D 框架（IFtWeb3dBackendDriver / 旧版 deps.THREE / 无头纯 JS）的数学、射线、包围盒与辅助线框调用，
// 原生兼容 backend-adapter 的 FtThreeBackendDriver 与 FtMockWeb3dDriver，同时 100% 向后兼容旧版 { THREE } 与位置参数。

function ensureVec3Ops(vec) {
  if (!vec || typeof vec !== 'object') return vec;
  if (typeof vec.lengthSq !== 'function') vec.lengthSq = () => vec.x * vec.x + vec.y * vec.y + vec.z * vec.z;
  if (typeof vec.length !== 'function') vec.length = () => Math.hypot(vec.x, vec.y, vec.z);
  if (typeof vec.multiplyScalar !== 'function') {
    vec.multiplyScalar = (s) => { vec.x *= s; vec.y *= s; vec.z *= s; return vec; };
  }
  return vec;
}

function ensureMat4Ops(mat) {
  if (!mat || typeof mat !== 'object') return mat;
  const els = mat.elements;
  if (typeof mat.decompose !== 'function') {
    mat.decompose = (pos, quat, scl) => {
      pos.x = els[12]; pos.y = els[13]; pos.z = els[14];
      scl.x = Math.hypot(els[0], els[1], els[2]) || 1;
      scl.y = Math.hypot(els[4], els[5], els[6]) || 1;
      scl.z = Math.hypot(els[8], els[9], els[10]) || 1;
      if (quat) { quat.x = 0; quat.y = 0; quat.z = 0; quat.w = 1; }
    };
  }
  if (typeof mat.compose !== 'function') {
    mat.compose = (pos, _quat, scl) => {
      els.fill(0);
      els[0] = scl.x; els[5] = scl.y; els[10] = scl.z; els[15] = 1;
      els[12] = pos.x; els[13] = pos.y; els[14] = pos.z;
      return mat;
    };
  }
  if (typeof mat.multiplyMatrices !== 'function') {
    mat.multiplyMatrices = (a, b) => {
      const ae = a.elements, be = b.elements;
      for (let i = 0; i < 16; i += 1) els[i] = be[i];
      els[12] = ae[12] + be[12]; els[13] = ae[13] + be[13]; els[14] = ae[14] + be[14];
      return mat;
    };
  }
  return mat;
}

function createPureVec2(x = 0, y = 0) {
  return { x: Number(x) || 0, y: Number(y) || 0, set(nx, ny) { this.x = nx; this.y = ny; return this; } };
}

function createPureVec3(x = 0, y = 0, z = 0) {
  return ensureVec3Ops({
    x: Number(x) || 0, y: Number(y) || 0, z: Number(z) || 0,
    set(nx, ny, nz) { this.x = nx; this.y = ny; this.z = nz; return this; },
    clone() { return createPureVec3(this.x, this.y, this.z); },
    copy(other) { this.x = other.x; this.y = other.y; this.z = other.z; return this; },
    add(other) { this.x += other.x; this.y += other.y; this.z += other.z; return this; },
    sub(other) { this.x -= other.x; this.y -= other.y; this.z -= other.z; return this; },
    normalize() { const l = Math.hypot(this.x, this.y, this.z) || 1; this.x /= l; this.y /= l; this.z /= l; return this; },
  });
}

function createPureQuat(x = 0, y = 0, z = 0, w = 1) {
  return { x, y, z, w, setFromEuler() { return this; } };
}

function createPureEuler(x = 0, y = 0, z = 0, order = 'XYZ') {
  return {
    x: Number(x) || 0, y: Number(y) || 0, z: Number(z) || 0, order: order || 'XYZ',
    set(nx, ny, nz) { this.x = nx; this.y = ny; this.z = nz; return this; },
  };
}

function createPureMat4() {
  return ensureMat4Ops({ elements: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) });
}

function wrapComputedBox(min, max) {
  const empty = !min || !max || min.x > max.x || min.y > max.y || min.z > max.z;
  return {
    min, max,
    isEmpty: () => empty,
    getCenter(out) {
      out.set((min.x + max.x) * 0.5, (min.y + max.y) * 0.5, (min.z + max.z) * 0.5);
      return out;
    },
    getSize(out) {
      out.set(max.x - min.x, max.y - min.y, max.z - min.z);
      return out;
    },
  };
}

/** 判定对象是否实现跨 Web 3D 驱动契约（IFtWeb3dBackendDriver）。 */
export function isEditorBackendDriver(candidate) {
  if (!candidate || typeof candidate !== 'object') return false;
  return (
    typeof candidate.capabilities === 'function'
    || typeof candidate.createBufferGeometry === 'function'
    || typeof candidate.createMesh === 'function'
    || typeof candidate.createGroup === 'function'
    || typeof candidate.createRaycaster === 'function'
    || typeof candidate.math?.createVec3 === 'function'
  );
}

/** 解析编辑器跨 Web 3D 后端适配器（支持 { backendAdapter, THREE } 选项对象及位置参数 driverOrThree）。 */
export function resolveEditorBackendAdapter(input = null) {
  let driver = null;
  let legacyNs = null;
  if (input && typeof input === 'object') {
    if ('backendAdapter' in input || 'THREE' in input) {
      driver = isEditorBackendDriver(input.backendAdapter) ? input.backendAdapter : null;
      legacyNs = !driver && input.THREE && typeof input.THREE === 'object' ? input.THREE : null;
    } else if (isEditorBackendDriver(input)) {
      driver = input;
    } else {
      legacyNs = input;
    }
  }
  const rawNs = (typeof driver?.getRawNamespace === 'function' ? driver.getRawNamespace() : null) || legacyNs;

  const math = Object.freeze({
    createVec2(x = 0, y = 0) {
      if (typeof driver?.math?.createVec2 === 'function') return driver.math.createVec2(x, y);
      if (typeof rawNs?.Vector2 === 'function') return new rawNs.Vector2(x, y);
      return createPureVec2(x, y);
    },
    createVec3(x = 0, y = 0, z = 0) {
      if (typeof driver?.math?.createVec3 === 'function') return ensureVec3Ops(driver.math.createVec3(x, y, z));
      if (typeof rawNs?.Vector3 === 'function') return ensureVec3Ops(new rawNs.Vector3(x, y, z));
      return createPureVec3(x, y, z);
    },
    createQuat(x = 0, y = 0, z = 0, w = 1) {
      const q = typeof driver?.math?.createQuat === 'function'
        ? driver.math.createQuat(x, y, z, w)
        : (typeof rawNs?.Quaternion === 'function' ? new rawNs.Quaternion(x, y, z, w) : createPureQuat(x, y, z, w));
      if (q && typeof q.setFromEuler !== 'function') q.setFromEuler = () => q;
      return q;
    },
    createEuler(x = 0, y = 0, z = 0, order = 'XYZ') {
      const e = typeof driver?.math?.createEuler === 'function'
        ? driver.math.createEuler(x, y, z, order)
        : (typeof rawNs?.Euler === 'function' ? new rawNs.Euler(x, y, z, order) : createPureEuler(x, y, z, order));
      if (e && typeof e.set !== 'function') e.set = (nx, ny, nz) => { e.x = nx; e.y = ny; e.z = nz; return e; };
      return e;
    },
    createMat4() {
      if (typeof driver?.math?.createMat4 === 'function') return ensureMat4Ops(driver.math.createMat4());
      if (typeof rawNs?.Matrix4 === 'function') return ensureMat4Ops(new rawNs.Matrix4());
      return createPureMat4();
    },
    createBox3() {
      if (typeof driver?.math?.createBox3 === 'function') return driver.math.createBox3();
      if (typeof rawNs?.Box3 === 'function') return new rawNs.Box3();
      return null;
    },
  });

  function computeObjectWorldBox(obj) {
    if (!obj) return null;
    if (typeof driver?.computeObjectWorldBox === 'function') return driver.computeObjectWorldBox(obj);
    const box = math.createBox3();
    if (box && typeof box.setFromObject === 'function') return box.setFromObject(obj);
    if (obj.geometry?.boundingBox?.min && obj.geometry?.boundingBox?.max) {
      const px = Number(obj.position?.x) || 0, py = Number(obj.position?.y) || 0, pz = Number(obj.position?.z) || 0;
      const sx = Math.abs(Number(obj.scale?.x) || 1), sy = Math.abs(Number(obj.scale?.y) || 1), sz = Math.abs(Number(obj.scale?.z) || 1);
      const bMin = obj.geometry.boundingBox.min, bMax = obj.geometry.boundingBox.max;
      return wrapComputedBox(
        math.createVec3(px + bMin.x * sx, py + bMin.y * sy, pz + bMin.z * sz),
        math.createVec3(px + bMax.x * sx, py + bMax.y * sy, pz + bMax.z * sz),
      );
    }
    if (obj.position) {
      const px = Number(obj.position.x) || 0, py = Number(obj.position.y) || 0, pz = Number(obj.position.z) || 0;
      return wrapComputedBox(math.createVec3(px - 0.5, py - 0.5, pz - 0.5), math.createVec3(px + 0.5, py + 0.5, pz + 0.5));
    }
    return null;
  }

  function createObject3D() {
    if (typeof driver?.createObject3D === 'function') return driver.createObject3D();
    if (typeof driver?.createGroup === 'function') return driver.createGroup();
    if (typeof rawNs?.Object3D === 'function') return new rawNs.Object3D();
    return { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } };
  }

  function createRaycaster() {
    if (typeof driver?.createRaycaster === 'function') return driver.createRaycaster();
    if (typeof rawNs?.Raycaster === 'function') return new rawNs.Raycaster();
    return null;
  }

  function createUnitBoxMesh() {
    if (typeof driver?.createUnitBoxMesh === 'function') return driver.createUnitBoxMesh();
    if (typeof rawNs?.Mesh === 'function' && typeof rawNs?.BoxGeometry === 'function') {
      return new rawNs.Mesh(new rawNs.BoxGeometry(1, 1, 1));
    }
    if (typeof driver?.createBufferGeometry === 'function' && typeof driver?.createMesh === 'function') {
      return driver.createMesh(driver.createBufferGeometry({ kind: 'unit-box' }), null);
    }
    return null;
  }

  function createBoxHelper(target, color) {
    if (typeof driver?.createBoxHelper === 'function') return driver.createBoxHelper(target, color);
    if (typeof rawNs?.BoxHelper === 'function') return new rawNs.BoxHelper(target, color);
    return null;
  }

  function createWireframeLineSegments(positions, colors, { opacity = 0.92 } = {}) {
    if (rawNs?.BufferGeometry && rawNs?.BufferAttribute && rawNs?.LineBasicMaterial && rawNs?.LineSegments) {
      const geometry = new rawNs.BufferGeometry();
      geometry.setAttribute('position', new rawNs.BufferAttribute(positions, 3));
      geometry.setAttribute('color', new rawNs.BufferAttribute(colors, 3));
      geometry.setDrawRange(0, 0);
      const material = new rawNs.LineBasicMaterial({ vertexColors: true, transparent: true, opacity, depthWrite: false });
      const lineSegments = new rawNs.LineSegments(geometry, material);
      return { geometry, material, lineSegments };
    }
    if (driver && typeof driver.createBufferGeometry === 'function') {
      const geometry = driver.createBufferGeometry({
        attributes: {
          position: { array: positions, itemSize: 3, needsUpdate: false },
          color: { array: colors, itemSize: 3, needsUpdate: false },
        },
      });
      if (typeof geometry.setDrawRange !== 'function') {
        geometry.drawRange = { start: 0, count: 0 };
        geometry.setDrawRange = (start, count) => { geometry.drawRange = { start, count }; };
      }
      geometry.setDrawRange(0, 0);
      const material = typeof driver.createLineBasicMaterial === 'function'
        ? driver.createLineBasicMaterial({ vertexColors: true, transparent: true, opacity, depthWrite: false })
        : (typeof driver.createShaderMaterial === 'function'
          ? driver.createShaderMaterial({ transparent: true, depthWrite: false })
          : { vertexColors: true, transparent: true, opacity, depthWrite: false, dispose() {} });
      const lineSegments = typeof driver.createLineSegments === 'function'
        ? driver.createLineSegments(geometry, material)
        : (typeof driver.createMesh === 'function' ? driver.createMesh(geometry, material, '__FtWireframe__') : null);
      return lineSegments ? { geometry, material, lineSegments } : null;
    }
    return null;
  }

  function disposeResource(resource) {
    if (!resource) return;
    if (typeof driver?.disposeResource === 'function') { driver.disposeResource(resource); return; }
    resource.dispose?.();
  }

  return Object.freeze({
    hasBackend: Boolean(driver || rawNs),
    hasQuaternionSupport: () => Boolean(driver?.math?.createQuat || rawNs?.Quaternion),
    capabilities: () => (driver?.capabilities?.() || Object.freeze({
      driverName: rawNs ? 'legacy-three-shim' : 'pure-js-fallback',
      driverVersion: String(rawNs?.REVISION || '0'),
      supportsWebGpu: false,
      isLegacyShim: Boolean(rawNs),
    })),
    math,
    computeObjectWorldBox,
    createObject3D,
    createRaycaster,
    createUnitBoxMesh,
    createBoxHelper,
    createWireframeLineSegments,
    disposeResource,
  });
}
