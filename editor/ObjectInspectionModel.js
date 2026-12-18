// ObjectInspectionModel.js — 选中 3D 对象纯数据属性快照提取与实时写回核（FTEngine v0.6.0.0 · 决策 #84 B1 · <= 200L）。
// 严格零 DOM，位于 FTEngine/editor/ 内，正式发包 0 B 物理剥离；供 ObjectInspectorPanel 与无头单测共享单一真源。

import { extractGameObjectComponents, applyGameObjectComponentEdit } from './ComponentInspectionHelper.js';

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

export function toHexColor(colorObj, fallback = '#9ca3af') {
  if (!colorObj) return fallback;
  if (typeof colorObj.getHexString === 'function') return `#${colorObj.getHexString()}`;
  if (typeof colorObj === 'number') return `#${(colorObj >>> 0).toString(16).padStart(6, '0').slice(-6)}`;
  if (typeof colorObj === 'string' && colorObj.startsWith('#')) return colorObj.slice(0, 7);
  return fallback;
}

function setThreeColor(colorObj, hexStr) {
  if (!colorObj || !hexStr) return;
  if (typeof colorObj.set === 'function') colorObj.set(hexStr);
  else if (typeof colorObj.setStyle === 'function') colorObj.setStyle(hexStr);
}

export function findLinkedCollider(obj, physicsWorld) {
  if (!obj) return null;
  const colId = obj.userData?.physicsColliderId || obj.userData?.colliderId || null;
  if (physicsWorld && colId && typeof physicsWorld.getStaticCollider === 'function') {
    const s = physicsWorld.getStaticCollider(colId);
    if (s) return { record: s, kind: 'static' };
  }
  if (physicsWorld && colId && typeof physicsWorld.listDynamicBodies === 'function') {
    const dyn = physicsWorld.listDynamicBodies().find((d) => d.id === colId);
    if (dyn) return { record: dyn, kind: 'dynamic' };
  }
  if (obj.userData?.physicsCollider && typeof obj.userData.physicsCollider === 'object') {
    return { record: obj.userData.physicsCollider, kind: obj.userData.physicsCollider.isDynamic ? 'dynamic' : 'static' };
  }
  return null;
}

function summarizeCollider(found) {
  if (!found?.record) return null;
  const r = found.record;
  const s = r.shape || null;
  let sizeText = 'n/a';
  if (s?.type === 'aabb' && s.min && s.max) {
    sizeText = `${(s.max.x - s.min.x).toFixed(2)}×${(s.max.y - s.min.y).toFixed(2)}×${(s.max.z - s.min.z).toFixed(2)}m`;
  } else if (s?.type === 'capsule') {
    const h = s.a && s.b ? Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y, s.b.z - s.a.z) + (s.radius || 0) * 2 : 1.8;
    sizeText = `R=${Number(s.radius || 0.32).toFixed(2)}m H=${h.toFixed(2)}m`;
  } else if (s?.type === 'sphere') {
    sizeText = `R=${Number(s.radius || 0.5).toFixed(2)}m`;
  } else if (r.aabb?.min && r.aabb?.max) {
    sizeText = `${(r.aabb.max.x - r.aabb.min.x).toFixed(2)}×${(r.aabb.max.y - r.aabb.min.y).toFixed(2)}×${(r.aabb.max.z - r.aabb.min.z).toFixed(2)}m`;
  }
  return {
    id: String(r.id || 'collider'),
    kind: found.kind,
    shapeType: String(s?.type || r.kind || 'aabb'),
    layerMask: Number(r.layerMask ?? r.layer ?? 0),
    enabled: r.userData?.colliderDisabled !== true,
    sizeText,
    record: r,
  };
}

/**
 * 纯函数提取选中 3D 物体完整 Inspector 快照（Identity/Transform/Mesh/Material+FT_PBR/Animation/Collider）。
 */
export function extractObjectInspectionSnapshot(obj, physicsWorld = null) {
  if (!obj || typeof obj !== 'object') return null;
  const pos = obj.position || obj.transform?.localPosition || { x: 0, y: 0, z: 0 };
  const rot = obj.rotation || { x: 0, y: 0, z: 0 };
  const scl = obj.scale || obj.transform?.localScale || { x: 1, y: 1, z: 1 };
  const px = Number(pos.x ?? pos[0] ?? 0), py = Number(pos.y ?? pos[1] ?? 0), pz = Number(pos.z ?? pos[2] ?? 0);
  const sx = Number(scl.x ?? scl[0] ?? 1), sy = Number(scl.y ?? scl[1] ?? 1), sz = Number(scl.z ?? scl[2] ?? 1);

  const geo = obj.geometry || null;
  const vertices = Number(geo?.attributes?.position?.count ?? 0) || 0;
  const indexCount = Number(geo?.index?.count ?? 0) || 0;
  const triangles = indexCount > 0 ? Math.floor(indexCount / 3) : Math.floor(vertices / 3);
  const mat = Array.isArray(obj.material) ? obj.material[0] : (obj.material || null);
  const pbrU = mat?.userData?.ftPbrUniforms || null;
  const animComp = obj.userData?.ftAnimComponent || null;
  const skeleton = obj.skeleton || null;

  return {
    identity: {
      name: String(obj.name || obj.id || 'Unnamed'),
      uuid: String(obj.uuid || obj.id || 'n/a'),
      type: String(obj.type || (obj.isSkinnedMesh ? 'SkinnedMesh' : obj.isMesh ? 'Mesh' : 'Object3D')),
      visible: 'visible' in obj ? obj.visible !== false : obj.active !== false,
      layerMask: Number(obj.layers?.mask ?? obj.layerMask ?? 1),
    },
    transform: {
      position: [px, py, pz],
      rotationDeg: [(Number(rot.x) || 0) * RAD_TO_DEG, (Number(rot.y) || 0) * RAD_TO_DEG, (Number(rot.z) || 0) * RAD_TO_DEG],
      scale: [sx, sy, sz],
    },
    mesh: geo ? {
      geometryType: String(geo.type || 'BufferGeometry'),
      vertices,
      triangles,
      castShadow: Boolean(obj.castShadow),
      receiveShadow: Boolean(obj.receiveShadow),
    } : null,
    material: mat ? {
      name: String(mat.name || mat.type || 'Material'),
      type: String(mat.type || 'Standard'),
      isFtPbr: Boolean(mat.userData?.ftPbrManaged),
      colorHex: toHexColor(mat.color),
      emissiveHex: toHexColor(mat.emissive, '#000000'),
      emissiveIntensity: Number.isFinite(Number(mat.emissiveIntensity)) ? Number(mat.emissiveIntensity) : 1,
      roughness: Number.isFinite(Number(mat.roughness)) ? Number(mat.roughness) : 0.5,
      metalness: Number.isFinite(Number(mat.metalness)) ? Number(mat.metalness) : 0,
      side: Number(mat.side ?? 0),
      transparent: Boolean(mat.transparent),
      opacity: Number.isFinite(Number(mat.opacity)) ? Number(mat.opacity) : 1,
      pbrUniforms: pbrU ? {
        rainWetness: Number(pbrU.uFtRainWetness?.value ?? 0),
        snowAmount: Number(pbrU.uFtSnowAmount?.value ?? 0),
        detailNormalStrength: Number(pbrU.uFtDetailNormalStrength?.value ?? 0),
        sssStrength: Number(pbrU.uFtSssStrength?.value ?? 0),
        ditherOpacity: Number(pbrU.uFtDitherOpacity?.value ?? 1),
        interiorFloor: Number(pbrU.uFtInteriorFloor?.value ?? 0),
      } : null,
    } : null,
    animation: (skeleton || animComp || obj.isSkinnedMesh) ? {
      boneCount: Number(skeleton?.bones?.length ?? animComp?.atlas?.boneCount ?? 0),
      mode: String(animComp?.activeMode || (mat?.userData?.ftAnimTexture ? 'gpu_anim_texture' : 'cpu_skinned')),
      activeClip: String(animComp?.playbackState?.activeClipName || obj.userData?.activeClipName || 'Idle'),
    } : null,
    collider: summarizeCollider(findLinkedCollider(obj, physicsWorld)),
    components: extractGameObjectComponents(obj),
  };
}

/**
 * 纯函数实时写回单个 Inspector 属性编辑（Transform / Mesh / Material / FT_PBR / Collider）。
 */
export function applyObjectInspectorEdit(obj, field, value, { physicsWorld = null } = {}) {
  if (!obj || typeof obj !== 'object') return false;
  const mat = Array.isArray(obj.material) ? obj.material[0] : (obj.material || null);
  const num = Number(value);

  if (field === 'name') obj.name = String(value ?? '');
  else if (field === 'visible') {
    if ('visible' in obj) obj.visible = Boolean(value);
    else if ('active' in obj) obj.active = Boolean(value);
  } else if (field === 'layerMask' && obj.layers && Number.isFinite(num)) {
    obj.layers.mask = Math.max(0, Math.trunc(num));
  } else if (field.startsWith('pos.') && obj.position && Number.isFinite(num)) {
    obj.position[field.slice(4)] = num;
    obj.syncProxyToInstanceMatrix?.();
    obj.updateMatrixWorld?.(true);
  } else if (field.startsWith('rotDeg.') && obj.rotation && Number.isFinite(num)) {
    obj.rotation[field.slice(7)] = num * DEG_TO_RAD;
    obj.syncProxyToInstanceMatrix?.();
    obj.updateMatrixWorld?.(true);
  } else if (field.startsWith('scale.') && obj.scale && Number.isFinite(num)) {
    obj.scale[field.slice(6)] = Math.max(0.01, num);
    obj.syncProxyToInstanceMatrix?.();
    obj.updateMatrixWorld?.(true);
  } else if (field === 'castShadow') obj.castShadow = Boolean(value);
  else if (field === 'receiveShadow') obj.receiveShadow = Boolean(value);
  else if (field === 'mat.color' && mat?.color) setThreeColor(mat.color, String(value));
  else if (field === 'mat.emissive' && mat?.emissive) setThreeColor(mat.emissive, String(value));
  else if (field === 'mat.emissiveIntensity' && mat && Number.isFinite(num)) mat.emissiveIntensity = Math.max(0, num);
  else if (field === 'mat.roughness' && mat && Number.isFinite(num)) mat.roughness = Math.min(1, Math.max(0, num));
  else if (field === 'mat.metalness' && mat && Number.isFinite(num)) mat.metalness = Math.min(1, Math.max(0, num));
  else if (field === 'mat.side' && mat && Number.isFinite(num)) { mat.side = Math.trunc(num); mat.needsUpdate = true; }
  else if (field === 'mat.transparent' && mat) { mat.transparent = Boolean(value); mat.needsUpdate = true; }
  else if (field === 'mat.opacity' && mat && Number.isFinite(num)) { mat.opacity = Math.min(1, Math.max(0, num)); mat.needsUpdate = true; }
  else if (field.startsWith('pbr.') && mat?.userData?.ftPbrUniforms && Number.isFinite(num)) {
    const uMap = {
      rainWetness: 'uFtRainWetness', snowAmount: 'uFtSnowAmount', detailNormalStrength: 'uFtDetailNormalStrength',
      sssStrength: 'uFtSssStrength', ditherOpacity: 'uFtDitherOpacity', interiorFloor: 'uFtInteriorFloor',
    };
    const uName = uMap[field.slice(4)];
    if (uName && mat.userData.ftPbrUniforms[uName]) mat.userData.ftPbrUniforms[uName].value = num;
  } else if (field === 'collider.enabled') {
    const found = findLinkedCollider(obj, physicsWorld);
    if (found?.record) {
      found.record.userData = found.record.userData || {};
      found.record.userData.colliderDisabled = !Boolean(value);
    }
  } else if (field.startsWith('comp.')) {
    const rest = field.slice(5);
    const dot = rest.indexOf('.');
    if (dot <= 0) return false;
    return applyGameObjectComponentEdit(obj, Number(rest.slice(0, dot)), rest.slice(dot + 1), value);
  } else {
    return false;
  }
  return true;
}
