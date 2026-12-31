// ViewportPickFilterAndColliderRay.js — 3D 视口拾取环境过滤、InstancedMesh 单实例解析与物理碰撞体射线求交纯核（FTEngine v0.6.5.0 · 决策 #91 · <= 195L）。
// 严格零 DOM，位于 FTEngine/editor/ 内，正式发包 0 B 物理剥离；
// 职责：过滤天空/雾盒/透明片/巨型无标平面（绝不误过滤 InstancedMesh 建筑），解析 instanceId 代理，Col 模式解析物理碰撞体射线求交。

import { prepareInstancedMeshesForRaycast, createInstancedElementPickProxy } from './InstancedPickProxyHelper.js';
export { prepareInstancedMeshesForRaycast, createInstancedElementPickProxy };

const ENV_IGNORE_NAME_RE = /(?:^|[_.\-\s])(?:sky|skybox|skydome|cloud|clouds|fog|fogbox|fogvolume|backdrop|envvolume|horizon|worldbounds|boundsbox|boundsvolume|atmospher|dome)(?:$|[_.\-\s\d])|FtProceduralSky|FtBoxSceneFog/i;
const GIANT_UNMARKED_EXTENT_M = 120;

function hasExplicitPickSemantic(obj) {
  const ud = obj?.userData;
  return Boolean(ud && (ud.ftPickable === true || ud.ftPickTarget || ud.gameObject || ud.physicsColliderId || ud.isBuilding));
}

function estimateGeometryMaxExtent(obj) {
  const geo = obj?.geometry;
  if (!geo) return 0;
  if (!geo.boundingBox && typeof geo.computeBoundingBox === 'function') geo.computeBoundingBox();
  const bb = geo.boundingBox;
  if (!bb?.min || !bb?.max) return 0;
  const sx = Math.abs(Number(obj.scale?.x) || 1), sy = Math.abs(Number(obj.scale?.y) || 1), sz = Math.abs(Number(obj.scale?.z) || 1);
  return Math.max(Math.abs(bb.max.x - bb.min.x) * sx, Math.abs(bb.max.y - bb.min.y) * sy, Math.abs(bb.max.z - bb.min.z) * sz);
}

/** 判断 3D 节点是否为不可选辅助线/隐藏物/天空盒/雾盒/超透明片/巨型无标平面（绝不误滤 InstancedMesh 建筑）。 */
export function isNonSelectableEnvironmentNode(obj) {
  if (!obj || typeof obj !== 'object') return true;
  if (obj.userData?.ftPickable === true) return false;
  const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
  if (mat && (mat.visible === false || (mat.transparent === true && Number.isFinite(Number(mat.opacity)) && Number(mat.opacity) < 0.05))) return true;

  let cur = obj;
  for (let depth = 0; cur && depth < 32; depth += 1) {
    const ud = cur.userData;
    if (cur.visible === false) return true;
    if (ud && (ud.ftEditorHelper === true || ud.ftNonPickable === true || ud.ftEditorIgnorePick === true || ud.ftEditorLocked === true || ud.isSkybox === true || ud.isFogVolume === true || ud.isCloudVolume === true)) return true;
    if (cur.name && !ud?.ftPickable && ENV_IGNORE_NAME_RE.test(String(cur.name))) return true;
    cur = cur.parent || null;
  }
  if (!obj.isInstancedMesh && !hasExplicitPickSemantic(obj) && estimateGeometryMaxExtent(obj) > GIANT_UNMARKED_EXTENT_M) return true;
  return false;
}

/** 向上解析最近语义业务目标（优先 ftPickTarget / gameObject / physicsColliderId，绝不盲攀整村巨型 Group）。 */
export function resolveSemanticPickTarget(hitObj) {
  let cur = hitObj;
  for (let depth = 0; cur && depth < 16; depth += 1) {
    const ud = cur.userData;
    if (ud?.ftPickTarget && typeof ud.ftPickTarget === 'object') return ud.ftPickTarget;
    if (ud?.gameObject || ud?.physicsColliderId || ud?.isBuilding === true) return cur;
    if (cur.isScene) break;
    cur = cur.parent || null;
  }
  return hitObj;
}

/** 解析单条 Raycaster 命中结果（InstancedMesh 精准解析 instanceId 独立代理或自定义语义目标）。 */
export function resolveInstancedOrSemanticPickTarget(hit, { backendAdapter = null, THREE = null } = {}) {
  const hitObj = hit?.object || null;
  if (!hitObj) return null;
  if (hitObj.isInstancedMesh && Number.isInteger(hit.instanceId)) {
    const resolver = hitObj.userData?.resolveInstancePickTarget;
    if (typeof resolver === 'function') {
      const resolved = resolver(hit.instanceId, hit);
      if (resolved && typeof resolved === 'object') return resolved;
    }
    return createInstancedElementPickProxy(hitObj, hit.instanceId, { backendAdapter, THREE });
  }
  return resolveSemanticPickTarget(hitObj);
}

function resolveColliderAabb(rec) {
  const s = rec?.shape || null;
  if (s?.type === 'aabb' && s.min && s.max) return { min: s.min, max: s.max };
  if (s?.type === 'sphere' && s.center) {
    const r = Math.max(0.05, Number(s.radius) || 0.35);
    return { min: { x: s.center.x - r, y: s.center.y - r, z: s.center.z - r }, max: { x: s.center.x + r, y: s.center.y + r, z: s.center.z + r } };
  }
  if (s?.type === 'capsule') {
    const a = s.a || s.start || { x: 0, y: 0.4, z: 0 }, b = s.b || s.end || { x: 0, y: 1.4, z: 0 };
    const r = Math.max(0.05, Number(s.radius) || 0.32);
    return {
      min: { x: Math.min(a.x, b.x) - r, y: Math.min(a.y, b.y) - r, z: Math.min(a.z, b.z) - r },
      max: { x: Math.max(a.x, b.x) + r, y: Math.max(a.y, b.y) + r, z: Math.max(a.z, b.z) + r },
    };
  }
  if (s?.type === 'obb' && s.center && s.halfExtents) {
    const rad = Math.hypot(s.halfExtents.x, s.halfExtents.y, s.halfExtents.z);
    return { min: { x: s.center.x - rad, y: s.center.y - rad, z: s.center.z - rad }, max: { x: s.center.x + rad, y: s.center.y + rad, z: s.center.z + rad } };
  }
  return rec?.aabb?.min && rec?.aabb?.max ? rec.aabb : null;
}

export function intersectRayAabb(origin, dir, min, max) {
  let tMin = 0.05, tMax = 1e6;
  const axes = ['x', 'y', 'z'];
  for (let i = 0; i < 3; i += 1) {
    const a = axes[i], o = Number(origin[a]) || 0, d = Number(dir[a]) || 0, lo = Number(min[a]) || 0, hi = Number(max[a]) || 0;
    if (Math.abs(d) < 1e-8) { if (o < lo || o > hi) return null; }
    else {
      let t1 = (lo - o) / d, t2 = (hi - o) / d;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return null;
    }
  }
  return tMin;
}

function findSceneObjectByColliderId(scene, colliderId) {
  if (!scene || !colliderId) return null;
  const stack = [...(scene.children || [])];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || cur.userData?.ftEditorHelper === true) continue;
    if (cur.userData?.physicsColliderId === colliderId || cur.userData?.colliderId === colliderId) return cur;
    if (Array.isArray(cur.children)) for (let i = 0; i < cur.children.length; i += 1) stack.push(cur.children[i]);
  }
  return null;
}

/** Col 模式下对 PhysicsWorld 碰撞体执行解析射线拾取（跳过超大地坪，精准点中建筑/门顶/角色碰撞体）。 */
export function pickPhysicsColliderAlongRay(origin, dir, { physicsWorld = null, extraColliders = null, scene = null } = {}) {
  const candidates = [];
  if (physicsWorld?.listStaticColliders) for (const r of physicsWorld.listStaticColliders()) candidates.push({ rec: r, isDynamic: false });
  if (physicsWorld?.listDynamicBodies) for (const r of physicsWorld.listDynamicBodies()) candidates.push({ rec: r, isDynamic: true });
  const extras = typeof extraColliders === 'function' ? extraColliders() : extraColliders;
  if (Array.isArray(extras)) for (const r of extras) candidates.push({ rec: r, isDynamic: Boolean(r?.isDynamic) });

  let best = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const { rec, isDynamic } = candidates[i];
    if (!rec || rec.userData?.colliderDisabled === true) continue;
    const aabb = resolveColliderAabb(rec);
    if (!aabb) continue;
    const ex = Math.abs(aabb.max.x - aabb.min.x), ey = Math.abs(aabb.max.y - aabb.min.y), ez = Math.abs(aabb.max.z - aabb.min.z);
    if (!isDynamic && Math.max(ex, ey, ez) > 80 && ey < 1.0) continue;
    const dist = intersectRayAabb(origin, dir, aabb.min, aabb.max);
    if (dist !== null && (!best || dist < best.distance)) best = { rec, isDynamic, aabb, distance: dist };
  }
  if (!best) return null;

  const linked = findSceneObjectByColliderId(scene, best.rec.id);
  const cx = (best.aabb.min.x + best.aabb.max.x) * 0.5, cy = (best.aabb.min.y + best.aabb.max.y) * 0.5, cz = (best.aabb.min.z + best.aabb.max.z) * 0.5;
  const proxy = linked || {
    uuid: `ft_col_${best.rec.id}`, name: `Col · ${best.rec.id}`, type: best.isDynamic ? 'DynamicCollider' : 'StaticCollider', visible: true,
    position: { x: cx, y: cy, z: cz }, rotation: { x: 0, y: 0, z: 0 },
    scale: { x: Math.max(0.05, best.aabb.max.x - best.aabb.min.x), y: Math.max(0.05, best.aabb.max.y - best.aabb.min.y), z: Math.max(0.05, best.aabb.max.z - best.aabb.min.z) },
    userData: { physicsColliderId: best.rec.id, physicsCollider: { ...best.rec, isDynamic: best.isDynamic }, ftIsColliderProxy: true, ftColliderAabb: best.aabb },
  };
  return { object: proxy, hitObject: proxy, distance: best.distance, isColliderPick: true, colliderRecord: best.rec, colliderAabb: best.aabb };
}
