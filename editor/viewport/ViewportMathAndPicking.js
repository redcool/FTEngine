// ViewportMathAndPicking.js — FTEditor 3D 视口纯数学矩阵、包围盒与射线点选无耦合核心单元（SPEC-ENG-KISS-001，零 DOM/WebGL）。

const DEG_TO_RAD = Math.PI / 180;

export function hexToRgb01(hex, fallback = [0.55, 0.6, 0.68]) {
  if (typeof hex !== 'string') return fallback;
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length !== 6) return fallback;
  const num = Number.parseInt(clean, 16);
  if (!Number.isFinite(num)) return fallback;
  return [((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255];
}

export function mat4Identity(out = null) {
  const m = out || new Float32Array(16);
  m[0] = 1; m[1] = 0; m[2] = 0; m[3] = 0;
  m[4] = 0; m[5] = 1; m[6] = 0; m[7] = 0;
  m[8] = 0; m[9] = 0; m[10] = 1; m[11] = 0;
  m[12] = 0; m[13] = 0; m[14] = 0; m[15] = 1;
  return m;
}

export function mat4Mul(a, b, out = null) {
  const m = out || new Float32Array(16);
  for (let c = 0; c < 4; c += 1) {
    const b0 = b[c * 4];
    const b1 = b[c * 4 + 1];
    const b2 = b[c * 4 + 2];
    const b3 = b[c * 4 + 3];
    for (let r = 0; r < 4; r += 1) {
      m[c * 4 + r] = a[r] * b0 + a[4 + r] * b1 + a[8 + r] * b2 + a[12 + r] * b3;
    }
  }
  return m;
}

export function mat4Perspective(fovRad, aspect, near, far, out = null) {
  const f = 1.0 / Math.tan(fovRad * 0.5);
  const nf = 1.0 / (near - far);
  const m = out || new Float32Array(16);
  m.fill(0);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) * nf;
  m[11] = -1;
  m[14] = 2 * far * near * nf;
  return m;
}

export function mat4LookAt(eye, target, up = { x: 0, y: 1, z: 0 }, out = null) {
  const zx = eye.x - target.x;
  const zy = eye.y - target.y;
  const zz = eye.z - target.z;
  const zl = Math.hypot(zx, zy, zz) || 1;
  const fz0 = zx / zl;
  const fz1 = zy / zl;
  const fz2 = zz / zl;

  const rx = up.y * fz2 - up.z * fz1;
  const ry = up.z * fz0 - up.x * fz2;
  const rz = up.x * fz1 - up.y * fz0;
  const rl = Math.hypot(rx, ry, rz) || 1;
  const fx0 = rx / rl;
  const fx1 = ry / rl;
  const fx2 = rz / rl;

  const fy0 = fz1 * fx2 - fz2 * fx1;
  const fy1 = fz2 * fx0 - fz0 * fx2;
  const fy2 = fz0 * fx1 - fz1 * fx0;

  const m = out || new Float32Array(16);
  m[0] = fx0; m[1] = fy0; m[2] = fz0; m[3] = 0;
  m[4] = fx1; m[5] = fy1; m[6] = fz1; m[7] = 0;
  m[8] = fx2; m[9] = fy2; m[10] = fz2; m[11] = 0;
  m[12] = -(fx0 * eye.x + fx1 * eye.y + fx2 * eye.z);
  m[13] = -(fy0 * eye.x + fy1 * eye.y + fy2 * eye.z);
  m[14] = -(fz0 * eye.x + fz1 * eye.y + fz2 * eye.z);
  m[15] = 1;
  return m;
}

export function mat4FromTRS(pos = [0, 0, 0], rotDeg = [0, 0, 0], scale = [1, 1, 1], out = null) {
  const rx = (rotDeg[0] || 0) * DEG_TO_RAD;
  const ry = (rotDeg[1] || 0) * DEG_TO_RAD;
  const rz = (rotDeg[2] || 0) * DEG_TO_RAD;
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);

  // XYZ 欧拉角组合（Three.js 默认 Euler('XYZ') 顺序）
  const r00 = cy * cz;
  const r01 = -cy * sz;
  const r02 = sy;
  const r10 = cx * sz + sx * sy * cz;
  const r11 = cx * cz - sx * sy * sz;
  const r12 = -sx * cy;
  const r20 = sx * sz - cx * sy * cz;
  const r21 = sx * cz + cx * sy * sz;
  const r22 = cx * cy;

  const sxv = scale[0] ?? 1;
  const syv = scale[1] ?? 1;
  const szv = scale[2] ?? 1;

  const m = out || new Float32Array(16);
  m[0] = r00 * sxv; m[1] = r10 * sxv; m[2] = r20 * sxv; m[3] = 0;
  m[4] = r01 * syv; m[5] = r11 * syv; m[6] = r21 * syv; m[7] = 0;
  m[8] = r02 * szv; m[9] = r12 * szv; m[10] = r22 * szv; m[11] = 0;
  m[12] = pos[0] || 0; m[13] = pos[1] || 0; m[14] = pos[2] || 0; m[15] = 1;
  return m;
}

export function transformPoint(m, p, out = null) {
  const res = out || [0, 0, 0];
  res[0] = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
  res[1] = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
  res[2] = m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14];
  return res;
}

export function rayIntersectsAabb(origin, dir, min, max) {
  let tmin = -Infinity;
  let tmax = Infinity;
  const axes = ['x', 'y', 'z'];
  for (let i = 0; i < 3; i += 1) {
    const k = axes[i];
    const d = dir[k];
    if (Math.abs(d) < 1e-6) {
      if (origin[k] < min[k] || origin[k] > max[k]) return null;
    } else {
      let t1 = (min[k] - origin[k]) / d;
      let t2 = (max[k] - origin[k]) / d;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) return null;
    }
  }
  return tmax >= 0 ? Math.max(0, tmin) : null;
}

/**
 * 计算场景对象的世界包围盒（供 Raycast 点选、F 键聚焦与选中线框使用）。
 */
export function computeObjectWorldBounds(obj) {
  const pos = obj?.transform?.position || [0, 0, 0];
  const scale = obj?.transform?.scale || [1, 1, 1];
  const baseSize = obj?.size || [1, 1, 1];
  const hx = Math.max(0.15, Math.abs(baseSize[0] * scale[0]) * 0.5);
  const hy = Math.max(0.15, Math.abs(baseSize[1] * scale[1]) * 0.5);
  const hz = Math.max(0.15, Math.abs(baseSize[2] * scale[2]) * 0.5);
  const cy = pos[1] + (obj?.pivotBottom ? hy : 0);
  return {
    min: { x: pos[0] - hx, y: cy - hy, z: pos[2] - hz },
    max: { x: pos[0] + hx, y: cy + hy, z: pos[2] + hz },
  };
}

export function computeObjectGizmoCenter(selected, out = null) {
  const bounds = computeObjectWorldBounds(selected);
  const res = out || [0, 0, 0];
  res[0] = (bounds.min.x + bounds.max.x) * 0.5;
  res[1] = (bounds.min.y + bounds.max.y) * 0.5;
  res[2] = (bounds.min.z + bounds.max.z) * 0.5;
  return res;
}

export function computeViewportPickRay(localX, localY, viewportWidth, viewportHeight, cameraPose) {
  const safeW = Math.max(1, viewportWidth);
  const safeH = Math.max(1, viewportHeight);
  const ndcX = (localX / safeW) * 2 - 1;
  const ndcY = 1 - (localY / safeH) * 2;
  const aspect = safeW / safeH;
  const tanHalf = Math.tan(cameraPose.fovDegrees * 0.5 * DEG_TO_RAD);

  const dx = cameraPose.forward.x + cameraPose.right.x * (ndcX * aspect * tanHalf) + cameraPose.up.x * (ndcY * tanHalf);
  const dy = cameraPose.forward.y + cameraPose.right.y * (ndcX * aspect * tanHalf) + cameraPose.up.y * (ndcY * tanHalf);
  const dz = cameraPose.forward.z + cameraPose.right.z * (ndcX * aspect * tanHalf) + cameraPose.up.z * (ndcY * tanHalf);
  const len = Math.hypot(dx, dy, dz) || 1;
  return {
    origin: cameraPose.position,
    dir: { x: dx / len, y: dy / len, z: dz / len },
  };
}

export function pickSceneObjectsAlongRay(ray, sceneObjects) {
  const hits = [];
  for (let i = 0; i < sceneObjects.length; i += 1) {
    const obj = sceneObjects[i];
    if (!obj || obj.visible === false || obj.locked) continue;
    const bounds = computeObjectWorldBounds(obj);
    const t = rayIntersectsAabb(ray.origin, ray.dir, bounds.min, bounds.max);
    if (t !== null) hits.push({ id: obj.id, dist: t });
  }
  hits.sort((a, b) => a.dist - b.dist);
  return hits;
}
