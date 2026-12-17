// PhysicsColliderWireframeOverlay.js — 3D 物理碰撞体实时线框可视化器（FTEngine v0.6.0.0 · 决策 #84 B1 · <= 240L）。
// 严格位于 FTEngine/editor/ 内，正式发包经 WebBundlePackager --release 物理剥离至 0 B；
// 零每帧堆分配（预分配固定 Float32Array 线段缓冲），自动读取 PhysicsWorld 全部静态碰撞体（地面/墙体/门顶/斜坡/BLAS）与动态体（角色胶囊）。

import { COLLISION_LAYERS } from '@ft/common/physics-core/PhysicsCoreContracts.js';

const COLOR_STATIC_WALL = [0.22, 0.74, 0.97];   // 静态墙体/地面：电青
const COLOR_DOOR_CEIL = [0.96, 0.62, 0.04];     // 门顶/顶梁/斜坡：琥珀橙
const COLOR_TRIGGER = [0.13, 0.77, 0.37];       // 触发区：翠绿
const COLOR_DYNAMIC_CAP = [0.98, 0.80, 0.08];   // 动态角色胶囊/刚体：亮黄

function pickColliderColor(record, isDynamic) {
  if (isDynamic) return COLOR_DYNAMIC_CAP;
  const ud = record?.userData || {};
  const idStr = String(record?.id || '').toLowerCase();
  if (((record?.layerMask ?? 0) & COLLISION_LAYERS.TRIGGER) !== 0) return COLOR_TRIGGER;
  if (ud.isDoorLintel || ud.isCeiling || ud.isRoof || idStr.includes('lintel') || idStr.includes('roof') || idStr.includes('ceiling')) {
    return COLOR_DOOR_CEIL;
  }
  return COLOR_STATIC_WALL;
}

/**
 * 创建 3D 物理碰撞体线框叠加层（直连 PhysicsWorld，支持 AABB/OBB/Sphere/Capsule/BLAS）。
 */
export function createPhysicsColliderWireframeOverlay({
  THREE = null,
  scene = null,
  physicsWorld = null,
  extraColliders = null,
  maxSegments = 4096,
  initialEnabled = false,
} = {}) {
  const capSegments = Math.max(256, Math.trunc(maxSegments));
  const positions = new Float32Array(capSegments * 6);
  const colors = new Float32Array(capSegments * 6);
  let segmentCount = 0;
  let colliderCount = 0;
  let enabled = Boolean(initialEnabled);
  let disposed = false;

  let geometry = null;
  let material = null;
  let lineSegments = null;

  function pushSeg(ax, ay, az, bx, by, bz, rgb) {
    if (segmentCount >= capSegments) return;
    const o = segmentCount * 6;
    positions[o] = ax; positions[o + 1] = ay; positions[o + 2] = az;
    positions[o + 3] = bx; positions[o + 4] = by; positions[o + 5] = bz;
    colors[o] = rgb[0]; colors[o + 1] = rgb[1]; colors[o + 2] = rgb[2];
    colors[o + 3] = rgb[0]; colors[o + 4] = rgb[1]; colors[o + 5] = rgb[2];
    segmentCount += 1;
  }

  function emitAabb(min, max, rgb, inflate = 0.016) {
    const x0 = Number(min.x ?? min[0] ?? 0) - inflate, y0 = Number(min.y ?? min[1] ?? 0) - inflate, z0 = Number(min.z ?? min[2] ?? 0) - inflate;
    const x1 = Number(max.x ?? max[0] ?? 0) + inflate, y1 = Number(max.y ?? max[1] ?? 0) + inflate, z1 = Number(max.z ?? max[2] ?? 0) + inflate;
    pushSeg(x0, y0, z0, x1, y0, z0, rgb); pushSeg(x1, y0, z0, x1, y0, z1, rgb);
    pushSeg(x1, y0, z1, x0, y0, z1, rgb); pushSeg(x0, y0, z1, x0, y0, z0, rgb);
    pushSeg(x0, y1, z0, x1, y1, z0, rgb); pushSeg(x1, y1, z0, x1, y1, z1, rgb);
    pushSeg(x1, y1, z1, x0, y1, z1, rgb); pushSeg(x0, y1, z1, x0, y1, z0, rgb);
    pushSeg(x0, y0, z0, x0, y1, z0, rgb); pushSeg(x1, y0, z0, x1, y1, z0, rgb);
    pushSeg(x1, y0, z1, x1, y1, z1, rgb); pushSeg(x0, y0, z1, x0, y1, z1, rgb);
  }

  function emitRingXZ(cx, cy, cz, radius, rgb, steps = 16) {
    const r = Math.max(0.02, radius);
    for (let i = 0; i < steps; i += 1) {
      const a0 = (i / steps) * Math.PI * 2;
      const a1 = ((i + 1) / steps) * Math.PI * 2;
      pushSeg(cx + Math.cos(a0) * r, cy, cz + Math.sin(a0) * r, cx + Math.cos(a1) * r, cy, cz + Math.sin(a1) * r, rgb);
    }
  }

  function emitSphere(c, radius, rgb, steps = 14) {
    const cx = Number(c.x ?? c[0] ?? 0), cy = Number(c.y ?? c[1] ?? 0), cz = Number(c.z ?? c[2] ?? 0);
    const r = Math.max(0.02, radius);
    for (let i = 0; i < steps; i += 1) {
      const a0 = (i / steps) * Math.PI * 2;
      const a1 = ((i + 1) / steps) * Math.PI * 2;
      const c0 = Math.cos(a0) * r, s0 = Math.sin(a0) * r;
      const c1 = Math.cos(a1) * r, s1 = Math.sin(a1) * r;
      pushSeg(cx + c0, cy, cz + s0, cx + c1, cy, cz + s1, rgb);
      pushSeg(cx + c0, cy + s0, cz, cx + c1, cy + s1, cz, rgb);
      pushSeg(cx, cy + c0, cz + s0, cx, cy + c1, cz + s1, rgb);
    }
  }

  function emitCapsule(shape, rgb) {
    const a = shape.a || shape.start || { x: 0, y: 0.4, z: 0 };
    const b = shape.b || shape.end || { x: 0, y: 1.4, z: 0 };
    const r = Math.max(0.04, Number(shape.radius ?? 0.32));
    const ax = Number(a.x ?? a[0] ?? 0), ay = Number(a.y ?? a[1] ?? 0), az = Number(a.z ?? a[2] ?? 0);
    const bx = Number(b.x ?? b[0] ?? 0), by = Number(b.y ?? b[1] ?? 1), bz = Number(b.z ?? b[2] ?? 0);
    emitRingXZ(ax, ay, az, r, rgb, 16);
    emitRingXZ(bx, by, bz, r, rgb, 16);
    emitRingXZ((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5, r, rgb, 16);
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (let i = 0; i < dirs.length; i += 1) {
      const dx = dirs[i][0] * r, dz = dirs[i][1] * r;
      pushSeg(ax + dx, ay, az + dz, bx + dx, by, bz + dz, rgb);
    }
    const lowY = Math.min(ay, by) - r;
    const highY = Math.max(ay, by) + r;
    pushSeg(ax - r, ay, az, ax, lowY, az, rgb); pushSeg(ax + r, ay, az, ax, lowY, az, rgb);
    pushSeg(bx - r, by, bz, bx, highY, bz, rgb); pushSeg(bx + r, by, bz, bx, highY, bz, rgb);
  }

  function emitObb(shape, rgb) {
    const c = shape.center || { x: 0, y: 0, z: 0 };
    const h = shape.halfExtents || { x: 0.5, y: 0.5, z: 0.5 };
    const ux = shape.axes?.[0] || { x: 1, y: 0, z: 0 };
    const uy = shape.axes?.[1] || { x: 0, y: 1, z: 0 };
    const uz = shape.axes?.[2] || { x: 0, y: 0, z: 1 };
    const corners = [];
    for (let ix = -1; ix <= 1; ix += 2) {
      for (let iy = -1; iy <= 1; iy += 2) {
        for (let iz = -1; iz <= 1; iz += 2) {
          corners.push([
            c.x + ux.x * h.x * ix + uy.x * h.y * iy + uz.x * h.z * iz,
            c.y + ux.y * h.x * ix + uy.y * h.y * iy + uz.y * h.z * iz,
            c.z + ux.z * h.x * ix + uy.z * h.y * iy + uz.z * h.z * iz,
          ]);
        }
      }
    }
    const edges = [[0, 1], [0, 2], [0, 4], [1, 3], [1, 5], [2, 3], [2, 6], [3, 7], [4, 5], [4, 6], [5, 7], [6, 7]];
    for (let i = 0; i < edges.length; i += 1) {
      const p0 = corners[edges[i][0]], p1 = corners[edges[i][1]];
      pushSeg(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], rgb);
    }
  }

  function emitRecord(rec, isDynamic) {
    if (!rec || rec.userData?.colliderDisabled === true) return;
    const rgb = pickColliderColor(rec, isDynamic);
    const shape = rec.shape || null;
    if (shape?.type === 'capsule') emitCapsule(shape, rgb);
    else if (shape?.type === 'sphere') emitSphere(shape.center || { x: 0, y: 0, z: 0 }, shape.radius || 0.35, rgb);
    else if (shape?.type === 'obb') emitObb(shape, rgb);
    else if (shape?.type === 'aabb' && shape.min && shape.max) emitAabb(shape.min, shape.max, rgb);
    else if (rec.aabb?.min && rec.aabb?.max) emitAabb(rec.aabb.min, rec.aabb.max, rgb);
    else return;
    colliderCount += 1;
  }

  function ensureMesh() {
    if (lineSegments || !THREE || !scene || disposed) return;
    geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.setDrawRange(0, 0);
    material = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    material.userData = { ftSkipPbrConvert: true, ftEditorHelper: true };
    lineSegments = new THREE.LineSegments(geometry, material);
    lineSegments.name = '__FtEditorPhysicsColliderWireframe__';
    lineSegments.frustumCulled = false;
    lineSegments.renderOrder = 995;
    lineSegments.visible = enabled;
    lineSegments.userData = { ftEditorHelper: true, ftSkipPbrConvert: true };
    scene.add(lineSegments);
  }

  function refresh() {
    if (disposed) return getStats();
    segmentCount = 0;
    colliderCount = 0;
    if (enabled) {
      if (physicsWorld && typeof physicsWorld.listStaticColliders === 'function') {
        const statics = physicsWorld.listStaticColliders();
        for (let i = 0; i < statics.length; i += 1) emitRecord(statics[i], false);
      }
      if (physicsWorld && typeof physicsWorld.listDynamicBodies === 'function') {
        const dynamics = physicsWorld.listDynamicBodies();
        for (let i = 0; i < dynamics.length; i += 1) emitRecord(dynamics[i], true);
      }
      const extras = typeof extraColliders === 'function' ? extraColliders() : extraColliders;
      if (Array.isArray(extras)) {
        for (let i = 0; i < extras.length; i += 1) emitRecord(extras[i], Boolean(extras[i]?.isDynamic));
      }
    }
    if (THREE && scene) {
      if (enabled) ensureMesh();
      if (geometry && lineSegments) {
        geometry.attributes.position.needsUpdate = true;
        geometry.attributes.color.needsUpdate = true;
        geometry.setDrawRange(0, segmentCount * 2);
        lineSegments.visible = enabled;
      }
    }
    return getStats();
  }

  function setEnabled(nextEnabled) {
    enabled = Boolean(nextEnabled);
    return refresh();
  }

  function toggle() {
    return setEnabled(!enabled);
  }

  function getStats() {
    return {
      enabled,
      colliderCount,
      segmentCount,
      vertexCount: segmentCount * 2,
      hasThreeMesh: Boolean(lineSegments),
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    enabled = false;
    if (lineSegments && scene && typeof scene.remove === 'function') scene.remove(lineSegments);
    if (geometry && typeof geometry.dispose === 'function') geometry.dispose();
    if (material && typeof material.dispose === 'function') material.dispose();
    lineSegments = null; geometry = null; material = null;
    segmentCount = 0; colliderCount = 0;
  }

  if (enabled) refresh();

  return {
    get enabled() { return enabled; },
    get lineSegments() { return lineSegments; },
    isEnabled: () => enabled,
    setEnabled,
    toggle,
    refresh,
    getStats,
    dispose,
  };
}
