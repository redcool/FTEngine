// FtEditorGizmoGeometryFactory.js — L4 编辑器 3D Gizmo 跨 Web 3D 后端图元与材质工厂（<=140L · 0 裸 THREE.* · 0 DOM · --release 0 B）。
// 统一服务 AiDebugGizmosOverlay 与 ThreeTransformGizmoOverlay，同时 100% 兼容 IFtWeb3dBackendDriver 与旧版 { THREE } 入参。

import { isEditorBackendDriver, resolveEditorBackendAdapter } from './FtEditorBackendBridge.js';

function ensureVecSetter(vec) {
  if (vec && typeof vec === 'object' && typeof vec.set !== 'function') {
    vec.set = function set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; };
  }
}

function ensureTransformSetters(node) {
  if (!node || typeof node !== 'object') return node;
  ensureVecSetter(node.position);
  ensureVecSetter(node.rotation);
  ensureVecSetter(node.scale);
  return node;
}

function createFallbackTransformNode(name = '') {
  const node = {
    name,
    visible: true,
    children: [],
    parent: null,
    userData: {},
    renderOrder: 0,
    position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } },
    rotation: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } },
    scale: { x: 1, y: 1, z: 1, set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } },
    add(child) {
      if (child && !this.children.includes(child)) {
        child.parent = this;
        this.children.push(child);
      }
      return this;
    },
    remove(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parent = null;
      }
      return this;
    },
  };
  return node;
}

/** 创建编辑器 3D Gizmo 跨后端图元工厂（支持 backendAdapter 驱动对象与旧版 raw namespace 双轨输入）。 */
export function createEditorGizmoGeometryFactory(input = null) {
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
  const bridge = resolveEditorBackendAdapter(driver ? { backendAdapter: driver } : (legacyNs ? { THREE: legacyNs } : null));
  const rawNs = (typeof driver?.getRawNamespace === 'function' ? driver.getRawNamespace() : null) || legacyNs;

  function canBuildTransformGizmo() {
    if (rawNs?.Group && rawNs?.Mesh && rawNs?.MeshBasicMaterial) return true;
    return Boolean(driver && typeof driver.createGroup === 'function' && typeof driver.createMesh === 'function');
  }

  function createGroup(name = '') {
    if (typeof driver?.createGroup === 'function') {
      const g = ensureTransformSetters(driver.createGroup(name));
      if (name && g) g.name = name;
      return g;
    }
    if (typeof rawNs?.Group === 'function') {
      const g = ensureTransformSetters(new rawNs.Group());
      if (name) g.name = name;
      return g;
    }
    return createFallbackTransformNode(name);
  }

  function createBasicMaterial({ color = 0xffffff, opacity = 0.94, transparent = true, depthTest = false, depthWrite = false, fog = false, doubleSide = true } = {}) {
    const sideVal = doubleSide ? (rawNs?.DoubleSide ?? 2) : (rawNs?.FrontSide ?? 0);
    if (typeof rawNs?.MeshBasicMaterial === 'function') {
      return new rawNs.MeshBasicMaterial({ color, depthTest, depthWrite, transparent, opacity, fog, side: sideVal });
    }
    if (typeof driver?.createMeshBasicMaterial === 'function') {
      return driver.createMeshBasicMaterial({ color, depthTest, depthWrite, transparent, opacity, fog, side: sideVal });
    }
    let hexVal = color;
    return {
      color: { getHex: () => hexVal, setHex(nextHex) { hexVal = nextHex; } },
      depthTest, depthWrite, transparent, opacity, fog, side: sideVal, userData: {}, dispose() {},
    };
  }

  function createPrimitiveGeometry(kind, params = []) {
    const ctorMap = {
      cylinder: rawNs?.CylinderGeometry,
      cone: rawNs?.ConeGeometry,
      plane: rawNs?.PlaneGeometry,
      torus: rawNs?.TorusGeometry,
      box: rawNs?.BoxGeometry,
    };
    const Ctor = ctorMap[kind];
    if (typeof Ctor === 'function') return new Ctor(...params);
    if (kind === 'torus' && rawNs && !rawNs.TorusGeometry) return null;
    if (typeof driver?.createBufferGeometry === 'function') return driver.createBufferGeometry({ primitiveKind: kind, params: [...params] });
    return { primitiveKind: kind, params: [...params], dispose() {} };
  }

  function createMesh(geometry, material) {
    if (typeof rawNs?.Mesh === 'function') return ensureTransformSetters(new rawNs.Mesh(geometry, material));
    if (typeof driver?.createMesh === 'function') return ensureTransformSetters(driver.createMesh(geometry, material));
    const node = createFallbackTransformNode();
    node.geometry = geometry;
    node.material = material;
    return node;
  }

  function createDebugLine(pointsXYZ, { color = '#72A6B9', dashed = false, dashSize = 0.35, gapSize = 0.2 } = {}) {
    if (rawNs?.BufferGeometry && rawNs?.Line && (rawNs?.LineBasicMaterial || rawNs?.LineDashedMaterial)) {
      const pts = pointsXYZ.map(([x, y, z]) => bridge.math.createVec3(x, y, z));
      const geo = new rawNs.BufferGeometry().setFromPoints(pts);
      const mat = dashed && typeof rawNs.LineDashedMaterial === 'function'
        ? new rawNs.LineDashedMaterial({ color, dashSize, gapSize })
        : new rawNs.LineBasicMaterial({ color });
      const line = new rawNs.Line(geo, mat);
      if (dashed && typeof line.computeLineDistances === 'function') line.computeLineDistances();
      return line;
    }
    if (driver && typeof driver.createBufferGeometry === 'function') {
      const flat = new Float32Array(pointsXYZ.length * 3);
      for (let i = 0; i < pointsXYZ.length; i += 1) {
        flat[i * 3] = pointsXYZ[i][0];
        flat[i * 3 + 1] = pointsXYZ[i][1];
        flat[i * 3 + 2] = pointsXYZ[i][2];
      }
      const geometry = driver.createBufferGeometry({ kind: 'ai_debug_line', positions: flat, pointCount: pointsXYZ.length });
      const material = typeof driver.createLineBasicMaterial === 'function'
        ? driver.createLineBasicMaterial({ color, dashed, dashSize, gapSize })
        : { color, dashed, dashSize, gapSize, dispose() {} };
      return typeof driver.createLineSegments === 'function'
        ? driver.createLineSegments(geometry, material)
        : createMesh(geometry, material);
    }
    return null;
  }

  return Object.freeze({
    bridge,
    hasBackend: Boolean(driver || rawNs),
    canBuildTransformGizmo,
    createGroup,
    createBasicMaterial,
    createPrimitiveGeometry,
    createMesh,
    createDebugLine,
    disposeResource: (res) => bridge.disposeResource(res),
  });
}
