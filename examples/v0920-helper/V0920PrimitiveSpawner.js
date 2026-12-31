// V0920PrimitiveSpawner.js — v0920 标准 6 种 3D 原语实时生成与 .ftvm 网格银行（直连 L0 FtPrimitiveMeshBuilder 唯一真源 · <=150L · 决策 #169）。
// 纯几何生成（0 商业资产依赖、0 .innerHTML、0 Emoji、0 空 catch），与 EditorCommandStack 双向撤销/重做闭环。

import { buildPrimitiveMesh } from '../../foundation/virtual-mesh/FtPrimitiveMeshBuilder.js';

export const FT_STANDARD_PRIMITIVES = Object.freeze(['empty', 'cube', 'sphere', 'capsule', 'cylinder', 'plane']);
export const FT_MESH_PRIMITIVES = Object.freeze(['cube', 'sphere', 'capsule', 'cylinder', 'plane']);
export const FT_PRIMITIVE_SPECS = Object.freeze({
  empty:    Object.freeze({ prefix: 'Empty',    label: '空物体 (Empty)',  defaultMatId: -1, defaultScale: 1.0 }),
  cube:     Object.freeze({ prefix: 'Cube',     label: '立方体 (Cube)',   defaultMatId: 0,  defaultScale: 2.2 }),
  sphere:   Object.freeze({ prefix: 'Sphere',   label: '球体 (Sphere)',   defaultMatId: 3,  defaultScale: 2.2 }),
  capsule:  Object.freeze({ prefix: 'Capsule',  label: '胶囊 (Capsule)',  defaultMatId: 2,  defaultScale: 1.8 }),
  cylinder: Object.freeze({ prefix: 'Cylinder', label: '圆柱 (Cylinder)', defaultMatId: 7,  defaultScale: 2.0 }),
  plane:    Object.freeze({ prefix: 'Plane',    label: '平面 (Plane)',    defaultMatId: 2,  defaultScale: 3.0 }),
});

const L0_PRIMITIVE_OPTS = Object.freeze({
  cube: Object.freeze({ width: 1.0, height: 1.0, depth: 1.0 }),
  sphere: Object.freeze({ radius: 0.5, widthSegments: 20, heightSegments: 14 }),
  capsule: Object.freeze({ radius: 0.35, length: 0.9, radialSegments: 20, capSegments: 6 }),
  cylinder: Object.freeze({ radiusTop: 0.5, radiusBottom: 0.5, height: 1.0, radialSegments: 20 }),
  plane: Object.freeze({ width: 2.0, depth: 2.0, widthSegments: 4, depthSegments: 4 }),
});

/** 直连 L0 FtPrimitiveMeshBuilder 生成 5 种标准 3D 原语几何数据（统一平底落地 minY = 0，保留精确解析法线与 UV）。 */
export function buildPrimitiveGeometry(type) {
  const k = String(type || '').toLowerCase();
  if (!FT_MESH_PRIMITIVES.includes(k)) throw new Error(`Unsupported 3D primitive geometry type: ${type}`);
  const mesh = buildPrimitiveMesh(k, L0_PRIMITIVE_OPTS[k]);
  const positions = new Float32Array(mesh.positions);
  const yLift = Number.isFinite(mesh.bounds?.min?.[1]) ? -mesh.bounds.min[1] : 0;
  if (Math.abs(yLift) > 1e-6) {
    for (let i = 1; i < positions.length; i += 3) positions[i] += yLift;
  }
  return { positions, normals: mesh.normals, uvs: mesh.uvs, indices: mesh.indices };
}

/** 将 5 种标准 3D 原语一次性烘焙为标准 .ftvm 二进制缓存（<5ms，零网络/零商业资产依赖）。 */
export function buildPrimitiveFtvmBank(encodeMultiLodFn) {
  if (typeof encodeMultiLodFn !== 'function') throw new TypeError('buildPrimitiveFtvmBank requires encodeMultiLodMeshesToFtvm');
  const buffers = FT_MESH_PRIMITIVES.map((key) => {
    const geo = buildPrimitiveGeometry(key);
    return encodeMultiLodFn({ lodMeshes: [{ positions: geo.positions, normals: geo.normals, uvs: geo.uvs, indices: geo.indices }] });
  });
  return { keys: [...FT_MESH_PRIMITIVES], buffers };
}

/** 创建 v0920 标准 6 种原语生成器（相机前方安全落地 + 真实 .ftvm 渲染 + 空 Transform 节点 + Undo/Redo）。 */
export function createV0920PrimitiveSpawner({
  getCameraPose = () => ({ position: [0, 8, -40], forward: [0, 0, -1], sceneKey: 'ue5_canyon_original' }),
  getPrimitiveAssetIndex = () => -1, getDefaultLayer = () => 0, spawnDynamicInstanceWithUndo = null,
  commandStack = null, onSelectEmpty = null, onClearEmptySelection = null, onRefreshUi = null, onBanner = null,
} = {}) {
  const counts = { empty: 0, cube: 0, sphere: 0, capsule: 0, cylinder: 0, plane: 0 };
  let emptyNodes = [], userIdSeq = 12000;

  function computeSpawnPosition(type, opts = {}) {
    if (Array.isArray(opts.position) && opts.position.length >= 3) return opts.position.slice(0, 3).map((v) => Number(v) || 0);
    const pose = getCameraPose() || {}, pos = pose.position || [0, 8, -40], fwd = pose.forward || [0, 0, -1];
    const isClose = pose.sceneKey === 'jackie_showcase';
    const dist = Number.isFinite(Number(opts.distance)) ? Number(opts.distance) : (isClose ? 5.2 : 14.0);
    const lat = ((Object.values(counts).reduce((a, b) => a + b, 0) % 5) - 2) * (isClose ? 1.1 : 2.6);
    const rx = -fwd[2], rz = fwd[0], rLen = Math.hypot(rx, rz) || 1;
    const x = Number((pos[0] + fwd[0] * dist + (rx / rLen) * lat).toFixed(2));
    const z = Number((pos[2] + fwd[2] * dist + (rz / rLen) * lat).toFixed(2));
    const rayY = pos[1] + fwd[1] * dist - (type === 'empty' ? 0 : (isClose ? 0.4 : 1.0));
    const y = Math.max(type === 'empty' ? 1.0 : (isClose ? 0.12 : 0.35), Number(rayY.toFixed(2)));
    return [x, y, z];
  }

  function spawn(rawType, opts = {}) {
    const type = String(rawType || 'cube').toLowerCase(), meta = FT_PRIMITIVE_SPECS[type];
    if (!meta) return null;
    counts[type] += 1;
    const name = String(opts.label || `${meta.prefix}_${String(counts[type]).padStart(2, '0')}`);
    const position = computeSpawnPosition(type, opts);

    if (type === 'empty') {
      const node = {
        id: String(opts.id || `empty_${String(counts.empty).padStart(2, '0')}`), kind: 'empty', primitiveType: 'empty',
        label: name, position: [...position], rotationDeg: [0, 0, 0], scale: [1, 1, 1], children: [], visible: true,
      };
      const cmd = {
        label: `新建 ${name}`,
        do() { if (!emptyNodes.some((n) => n.id === node.id)) emptyNodes.push(node); onRefreshUi?.(); onSelectEmpty?.(node.id); onBanner?.(`已新建空物体 ${name} · 支持 Gizmo / Ctrl+Z`); },
        undo() { emptyNodes = emptyNodes.filter((n) => n.id !== node.id); onClearEmptySelection?.(node.id); onRefreshUi?.(); },
      };
      if (commandStack?.execute) commandStack.execute(cmd); else cmd.do();
      return { kind: 'empty', primitiveType: 'empty', id: node.id, label: name, node };
    }

    const assetIndex = getPrimitiveAssetIndex(type);
    if (assetIndex < 0 || typeof spawnDynamicInstanceWithUndo !== 'function') return null;
    const isClose = getCameraPose()?.sceneKey === 'jackie_showcase';
    const baseSc = Number.isFinite(Number(opts.scale)) ? Number(opts.scale) : meta.defaultScale * (isClose ? 0.45 : 1.0);
    const scale = Array.isArray(opts.scale) ? opts.scale.slice(0, 3) : [baseSc, baseSc, baseSc];
    const spec = {
      assetIndex, materialId: Number.isInteger(opts.materialId) ? opts.materialId : meta.defaultMatId,
      layer: getDefaultLayer(), name, assetId: `primitive_${type}`, primitiveType: type,
      x: position[0], y: position[1], z: position[2], rotation: [0, 0, 0], scale, animRow: -1, userId: ++userIdSeq,
    };
    const slot = spawnDynamicInstanceWithUndo(spec, `新建 ${name}`);
    if (slot < 0) return null;
    onRefreshUi?.(); onBanner?.(`已新建 ${meta.label} ${name} (#${slot}) · 支持 Gizmo / Inspector / Ctrl+Z`);
    return { kind: 'mesh', primitiveType: type, id: slot, slot, label: name, spec };
  }

  function deleteEmptyNode(id) {
    const idx = emptyNodes.findIndex((n) => n.id === id);
    if (idx < 0) return false;
    const snap = { ...emptyNodes[idx], position: [...emptyNodes[idx].position], rotationDeg: [...emptyNodes[idx].rotationDeg], scale: [...emptyNodes[idx].scale] };
    const cmd = {
      label: `删除 ${snap.label}`,
      do() { emptyNodes = emptyNodes.filter((n) => n.id !== snap.id); onClearEmptySelection?.(snap.id); onRefreshUi?.(); },
      undo() { if (!emptyNodes.some((n) => n.id === snap.id)) emptyNodes.push(snap); onRefreshUi?.(); onSelectEmpty?.(snap.id); },
    };
    if (commandStack?.execute) commandStack.execute(cmd); else cmd.do();
    return true;
  }
  function updateEmptyNode(id, patch = {}) {
    const n = emptyNodes.find((x) => x.id === id);
    if (!n || !patch) return null;
    if (Array.isArray(patch.position) && patch.position.length >= 3) n.position = patch.position.slice(0, 3).map((v) => Number(v) || 0);
    if (Array.isArray(patch.rotationDeg) && patch.rotationDeg.length >= 3) n.rotationDeg = patch.rotationDeg.slice(0, 3).map((v) => Number(v) || 0);
    if (Array.isArray(patch.scale) && patch.scale.length >= 3) n.scale = patch.scale.slice(0, 3).map((v) => Number(v) || 1);
    if (patch.label !== undefined) n.label = String(patch.label);
    return n;
  }
  return {
    spawn, deleteEmptyNode, updateEmptyNode,
    getEmptyNode: (id) => emptyNodes.find((n) => n.id === id) || null,
    listEmptyNodes: () => emptyNodes.map((n) => ({ ...n, position: [...n.position], rotationDeg: [...n.rotationDeg], scale: [...n.scale] })),
    resetSession() { emptyNodes = []; for (const k of FT_STANDARD_PRIMITIVES) counts[k] = 0; },
  };
}
