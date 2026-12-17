// ViewportPickFilterAndColliderRay.js — 3D 视口拾取环境过滤与物理碰撞体精准射线求交纯核（FTEngine v0.6.3.0 · 决策 #87 B3 · <= 175L）。
// 严格零 DOM，位于 FTEngine/editor/ 内，正式发包 0 B 物理剥离；
// 职责：
//   1. 自动过滤天空盒/程序云/体积雾盒/透明辅助片/超大地界盒，杜绝点选建筑时误选中天空或整村大包围盒；
//   2. 精准向上归属最近语义业务节点（ftPickTarget / gameObject / physicsColliderId），绝不误选根大组；
//   3. Col 模式下直接对 PhysicsWorld 静态/动态碰撞体执行解析射线求交（0 额外 GPU 网格、0 显存泄漏），直接点中碰撞体并检视！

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
  const sx = Math.abs(Number(obj.scale?.x) || 1);
  const sy = Math.abs(Number(obj.scale?.y) || 1);
  const sz = Math.abs(Number(obj.scale?.z) || 1);
  return Math.max(
    Math.abs(bb.max.x - bb.min.x) * sx,
    Math.abs(bb.max.y - bb.min.y) * sy,
    Math.abs(bb.max.z - bb.min.z) * sz,
  );
}

/**
 * 判断 3D 节点是否为不可选的辅助线/隐藏物/天空盒/雾盒/超透明片/巨型无标边界盒。
 */
export function isNonSelectableEnvironmentNode(obj) {
  if (!obj || typeof obj !== 'object') return true;
  if (obj.userData?.ftPickable === true) return false;

  // 检查自身材质是否近乎完全透明辅助片
  const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
  if (mat && (mat.visible === false || (mat.transparent === true && Number.isFinite(Number(mat.opacity)) && Number(mat.opacity) < 0.05))) {
    return true;
  }

  let cur = obj;
  let depth = 0;
  while (cur && depth < 32) {
    const ud = cur.userData;
    if (cur.visible === false) return true;
    if (ud && (ud.ftEditorHelper === true || ud.ftNonPickable === true || ud.ftEditorIgnorePick === true || ud.isSkybox === true || ud.isFogVolume === true || ud.isCloudVolume === true)) {
      return true;
    }
    if (cur.name && !ud?.ftPickable && ENV_IGNORE_NAME_RE.test(String(cur.name))) {
      return true;
    }
    cur = cur.parent || null;
    depth += 1;
  }

  // 无业务标识的超巨型大平面/边界盒（如 >120m 地面/雾盒/界限盒）自动跳过，避免挡住建筑点选
  if (!hasExplicitPickSemantic(obj) && estimateGeometryMaxExtent(obj) > GIANT_UNMARKED_EXTENT_M) {
    return true;
  }
  return false;
}

/**
 * 向上解析最近语义业务目标（优先最近 ftPickTarget / gameObject / physicsColliderId，绝不盲攀整村巨型 Group）。
 */
export function resolveSemanticPickTarget(hitObj) {
  let cur = hitObj;
  let depth = 0;
  while (cur && depth < 16) {
    const ud = cur.userData;
    if (ud?.ftPickTarget && typeof ud.ftPickTarget === 'object') return ud.ftPickTarget;
    if (ud?.gameObject || ud?.physicsColliderId || ud?.isBuilding === true) return cur;
    if (cur.isScene) break;
    cur = cur.parent || null;
    depth += 1;
  }
  return hitObj;
}

function resolveColliderAabb(rec) {
  const s = rec?.shape || null;
  if (s?.type === 'aabb' && s.min && s.max) return { min: s.min, max: s.max };
  if (s?.type === 'sphere' && s.center) {
    const r = Math.max(0.05, Number(s.radius) || 0.35);
    return {
      min: { x: s.center.x - r, y: s.center.y - r, z: s.center.z - r },
      max: { x: s.center.x + r, y: s.center.y + r, z: s.center.z + r },
    };
  }
  if (s?.type === 'capsule') {
    const a = s.a || s.start || { x: 0, y: 0.4, z: 0 };
    const b = s.b || s.end || { x: 0, y: 1.4, z: 0 };
    const r = Math.max(0.05, Number(s.radius) || 0.32);
    return {
      min: { x: Math.min(a.x, b.x) - r, y: Math.min(a.y, b.y) - r, z: Math.min(a.z, b.z) - r },
      max: { x: Math.max(a.x, b.x) + r, y: Math.max(a.y, b.y) + r, z: Math.max(a.z, b.z) + r },
    };
  }
  if (s?.type === 'obb' && s.center && s.halfExtents) {
    const rad = Math.hypot(s.halfExtents.x, s.halfExtents.y, s.halfExtents.z);
    return {
      min: { x: s.center.x - rad, y: s.center.y - rad, z: s.center.z - rad },
      max: { x: s.center.x + rad, y: s.center.y + rad, z: s.center.z + rad },
    };
  }
  if (rec?.aabb?.min && rec?.aabb?.max) return rec.aabb;
  return null;
}

export function intersectRayAabb(origin, dir, min, max) {
  let tMin = 0.05;
  let tMax = 1e6;
  const axes = ['x', 'y', 'z'];
  for (let i = 0; i < 3; i += 1) {
    const a = axes[i];
    const o = Number(origin[a]) || 0;
    const d = Number(dir[a]) || 0;
    const lo = Number(min[a]) || 0;
    const hi = Number(max[a]) || 0;
    if (Math.abs(d) < 1e-8) {
      if (o < lo || o > hi) return null;
    } else {
      let t1 = (lo - o) / d;
      let t2 = (hi - o) / d;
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

/**
 * Col 模式下对 PhysicsWorld 碰撞体执行解析射线拾取（跳过超大地坪，精准点中建筑/门顶/角色碰撞体）。
 */
export function pickPhysicsColliderAlongRay(origin, dir, { physicsWorld = null, extraColliders = null, scene = null } = {}) {
  const candidates = [];
  if (physicsWorld && typeof physicsWorld.listStaticColliders === 'function') {
    for (const r of physicsWorld.listStaticColliders()) candidates.push({ rec: r, isDynamic: false });
  }
  if (physicsWorld && typeof physicsWorld.listDynamicBodies === 'function') {
    for (const r of physicsWorld.listDynamicBodies()) candidates.push({ rec: r, isDynamic: true });
  }
  const extras = typeof extraColliders === 'function' ? extraColliders() : extraColliders;
  if (Array.isArray(extras)) {
    for (const r of extras) candidates.push({ rec: r, isDynamic: Boolean(r?.isDynamic) });
  }

  let best = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const { rec, isDynamic } = candidates[i];
    if (!rec || rec.userData?.colliderDisabled === true) continue;
    const aabb = resolveColliderAabb(rec);
    if (!aabb) continue;
    const ex = Math.abs(aabb.max.x - aabb.min.x), ey = Math.abs(aabb.max.y - aabb.min.y), ez = Math.abs(aabb.max.z - aabb.min.z);
    if (!isDynamic && Math.max(ex, ey, ez) > 80 && ey < 1.0) continue; // 跳过整图地坪，优先建筑/墙体/胶囊碰撞体
    const dist = intersectRayAabb(origin, dir, aabb.min, aabb.max);
    if (dist !== null && (!best || dist < best.distance)) {
      best = { rec, isDynamic, aabb, distance: dist };
    }
  }
  if (!best) return null;

  const linked = findSceneObjectByColliderId(scene, best.rec.id);
  const cx = (best.aabb.min.x + best.aabb.max.x) * 0.5;
  const cy = (best.aabb.min.y + best.aabb.max.y) * 0.5;
  const cz = (best.aabb.min.z + best.aabb.max.z) * 0.5;
  const proxy = linked || {
    uuid: `ft_col_${best.rec.id}`,
    name: `Col · ${best.rec.id}`,
    type: best.isDynamic ? 'DynamicCollider' : 'StaticCollider',
    visible: true,
    position: { x: cx, y: cy, z: cz },
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: Math.max(0.05, best.aabb.max.x - best.aabb.min.x), y: Math.max(0.05, best.aabb.max.y - best.aabb.min.y), z: Math.max(0.05, best.aabb.max.z - best.aabb.min.z) },
    userData: { physicsColliderId: best.rec.id, physicsCollider: { ...best.rec, isDynamic: best.isDynamic }, ftIsColliderProxy: true, ftColliderAabb: best.aabb },
  };
  return { object: proxy, hitObject: proxy, distance: best.distance, isColliderPick: true, colliderRecord: best.rec, colliderAabb: best.aabb };
}
