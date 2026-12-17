// CameraEnvironmentColliderHelper.js — 地面/斜坡/地下室地板/门顶横梁/屋顶物理碰撞体一键注册与连续地面球体扫掠核（FTEngine v0.6.1.0 · 决策 #84 B4 · <= 165L）。
// 严守 SPEC-ENG-KISS-001：零 DOM、零 Three.js、零每帧 GC；供 FeiTuGameWorld / FeiTuGamePrj_rpg 一键注入真实物理地面与门楣碰撞体。

import { COLLISION_LAYERS } from '@ft/common/physics-core/PhysicsCoreContracts.js';
import { createAabbShape, createObbShape } from '@ft/common/physics-core/CollisionShapes.js';
import { sanitizeFinite } from '../../core/NumericGuards.js';

const CAMERA_SOLID_MASK = (COLLISION_LAYERS.STATIC_WORLD | COLLISION_LAYERS.CAMERA_COLLISION) >>> 0;

/**
 * 一键将地面、斜坡、地下室地板、门顶横梁与屋顶注册为 PhysicsWorld 真实静态物理碰撞体（严格 cameraRole='collision' 永不归入 dither）。
 */
export function registerFloorAndDoorHeaderColliders(physicsWorld, {
  floors = [],
  slopes = [],
  basements = [],
  doorHeaders = [],
  roofs = [],
} = {}) {
  if (!physicsWorld || typeof physicsWorld.addStaticCollider !== 'function') {
    throw new Error('[CameraEnvironmentColliderHelper] 需要有效的 PhysicsWorld 实例');
  }
  const registeredIds = [];
  const registerBox = (id, min, max, extraUserData) => {
    physicsWorld.addStaticCollider({
      id,
      shape: createAabbShape(min, max),
      layer: CAMERA_SOLID_MASK,
      userData: { isStructuralWall: true, cameraRole: 'collision', ...extraUserData },
    });
    registeredIds.push(id);
  };

  for (let i = 0; i < floors.length; i += 1) {
    const f = floors[i];
    const id = String(f.id || `cam_floor_${i}`);
    const thickness = Math.max(0.25, sanitizeFinite(f.thickness, 0.5));
    const y = sanitizeFinite(f.y, 0);
    const min = f.min || { x: sanitizeFinite(f.minX, -50), y: y - thickness, z: sanitizeFinite(f.minZ, -50) };
    const max = f.max || { x: sanitizeFinite(f.maxX, 50), y, z: sanitizeFinite(f.maxZ, 50) };
    registerBox(id, min, max, { isFloor: true, ...(f.userData || {}) });
  }

  for (let i = 0; i < basements.length; i += 1) {
    const b = basements[i];
    const id = String(b.id || `cam_basement_floor_${i}`);
    const thickness = Math.max(0.25, sanitizeFinite(b.thickness, 0.5));
    const y = sanitizeFinite(b.y, -4);
    const min = b.min || { x: sanitizeFinite(b.minX, -20), y: y - thickness, z: sanitizeFinite(b.minZ, -20) };
    const max = b.max || { x: sanitizeFinite(b.maxX, 20), y, z: sanitizeFinite(b.maxZ, 20) };
    registerBox(id, min, max, { isFloor: true, isBasementFloor: true, ...(b.userData || {}) });
  }

  for (let i = 0; i < slopes.length; i += 1) {
    const s = slopes[i];
    const id = String(s.id || `cam_slope_${i}`);
    const pitch = sanitizeFinite(s.pitchRad, 0.25);
    const yaw = sanitizeFinite(s.yawRad, 0);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const axisX = { x: cy, y: 0, z: -sy };
    const axisY = { x: -sy * sp, y: cp, z: -cy * sp };
    const axisZ = { x: sy * cp, y: sp, z: cy * cp };
    const center = s.center || { x: 0, y: 0, z: 0 };
    const halfExtents = s.halfExtents || { x: 2.5, y: 0.25, z: 4.0 };
    physicsWorld.addStaticCollider({
      id,
      shape: createObbShape({ center, halfExtents, axes: [axisX, axisY, axisZ] }),
      layer: CAMERA_SOLID_MASK,
      userData: { isStructuralWall: true, isFloor: true, isSlope: true, cameraRole: 'collision', ...(s.userData || {}) },
    });
    registeredIds.push(id);
  }

  for (let i = 0; i < doorHeaders.length; i += 1) {
    const d = doorHeaders[i];
    const id = String(d.id || `cam_door_header_${i}`);
    registerBox(id, d.min, d.max, { isDoorHeader: true, isDoorLintel: true, isCeiling: true, ...(d.userData || {}) });
  }

  for (let i = 0; i < roofs.length; i += 1) {
    const r = roofs[i];
    const id = String(r.id || `cam_roof_${i}`);
    registerBox(id, r.min, r.max, { isRoof: true, isCeiling: true, ...(r.userData || {}) });
  }

  return {
    registeredIds,
    count: registeredIds.length,
    dispose() {
      if (typeof physicsWorld.removeStaticCollider !== 'function') return;
      for (let i = 0; i < registeredIds.length; i += 1) physicsWorld.removeStaticCollider(registeredIds[i]);
      registeredIds.length = 0;
    },
  };
}

/**
 * 连续地面/斜坡高度场球体扫掠求交（零 GC）：
 * 在射线 origin + dir * t（t ∈ [0, maxDist]）上求解首个侵入 groundY(x, z) + clearanceY 的精确交点距离 t，未侵入返回 Infinity。
 */
export function intersectContinuousGroundHeightfield(origin, dir, maxDist, clearanceY, groundHeight = null, groundHeightSampler = null) {
  const explicitGround = groundHeight !== null && groundHeight !== undefined && Number.isFinite(Number(groundHeight));
  const hasSampler = typeof groundHeightSampler === 'function';
  if (!explicitGround && !hasSampler) return Infinity;
  if (!(maxDist > 1e-4)) return Infinity;

  // 常数地平面：解析求交
  if (explicitGround && !hasSampler) {
    const planeY = Number(groundHeight) + clearanceY;
    if (origin.y <= planeY) return 0;
    if (dir.y >= -1e-5) return Infinity;
    const t = (planeY - origin.y) / dir.y;
    return t >= 0 && t <= maxDist ? t : Infinity;
  }

  // 连续斜坡/地形高度场：8 段粗扫 + 5 次二分精修（完全零堆分配）
  const sampleSurfaceY = (x, z) => {
    const g = explicitGround ? Number(groundHeight) : Number(groundHeightSampler(x, z));
    return Number.isFinite(g) ? g + clearanceY : -Infinity;
  };
  if (origin.y <= sampleSurfaceY(origin.x, origin.z)) return 0;

  const steps = 8;
  let prevT = 0;
  for (let i = 1; i <= steps; i += 1) {
    const t = (maxDist * i) / steps;
    const px = origin.x + dir.x * t;
    const py = origin.y + dir.y * t;
    const pz = origin.z + dir.z * t;
    if (py <= sampleSurfaceY(px, pz)) {
      let lo = prevT, hi = t;
      for (let b = 0; b < 5; b += 1) {
        const mid = (lo + hi) * 0.5;
        const mx = origin.x + dir.x * mid;
        const my = origin.y + dir.y * mid;
        const mz = origin.z + dir.z * mid;
        if (my <= sampleSurfaceY(mx, mz)) hi = mid;
        else lo = mid;
      }
      return lo;
    }
    prevT = t;
  }
  return Infinity;
}
