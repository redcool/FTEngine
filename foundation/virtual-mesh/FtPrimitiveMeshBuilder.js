// FtPrimitiveMeshBuilder.js — L0 纯数学标准 3D 原语几何工厂（Cube / Sphere / Capsule / Cylinder / Plane · 0 DOM / 0 Three · <=220L）。
// 输出带单位法线与 UV 的标准索引三角网格，可直接喂入 VirtualMesh 烘焙器、StaticBatch 或 SingleObject 进行真实 PBR 着色与阴影投射。

export const FT_PRIMITIVE_TYPES = Object.freeze(['cube', 'sphere', 'capsule', 'cylinder', 'plane']);

function finalizePrimitive(type, posArr, normArr, uvArr, idxArr) {
  const positions = new Float32Array(posArr);
  const normals = new Float32Array(normArr);
  const uvs = new Float32Array(uvArr);
  const indices = new Uint32Array(idxArr);
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity, maxR2 = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
    const r2 = x * x + y * y + z * z;
    if (r2 > maxR2) maxR2 = r2;
  }
  return {
    type, positions, normals, uvs, indices,
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
    bounds: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ], radius: Math.sqrt(maxR2) },
  };
}

/** 1. 标准立方体（24 顶点硬法线 + 6 面完整 [0,1] UV，12 三角形）。 */
export function buildCubeMesh({ width = 1, height = 1, depth = 1 } = {}) {
  const hx = Math.max(0.01, Number(width) || 1) * 0.5;
  const hy = Math.max(0.01, Number(height) || 1) * 0.5;
  const hz = Math.max(0.01, Number(depth) || 1) * 0.5;
  const pos = [], nrm = [], uv = [], idx = [];
  const faces = [
    [[0, 0, 1], [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]]],
    [[0, 0, -1], [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]]],
    [[1, 0, 0], [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]]],
    [[-1, 0, 0], [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]]],
    [[0, 1, 0], [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]]],
    [[0, -1, 0], [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]]],
  ];
  const fuv = [[0, 0], [1, 0], [1, 1], [0, 1]];
  for (let f = 0; f < faces.length; f += 1) {
    const [n, verts] = faces[f], base = f * 4;
    for (let k = 0; k < 4; k += 1) {
      pos.push(verts[k][0], verts[k][1], verts[k][2]);
      nrm.push(n[0], n[1], n[2]);
      uv.push(fuv[k][0], fuv[k][1]);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return finalizePrimitive('cube', pos, nrm, uv, idx);
}

/** 2. 标准 UV 球体（极点单三角扇无退化面，精确解析单位法线）。 */
export function buildSphereMesh({ radius = 0.5, widthSegments = 24, heightSegments = 16 } = {}) {
  const r = Math.max(0.01, Number(radius) || 0.5);
  const ws = Math.max(6, Math.trunc(widthSegments)), hs = Math.max(4, Math.trunc(heightSegments));
  const pos = [], nrm = [], uv = [], idx = [], stride = ws + 1;
  for (let iy = 0; iy <= hs; iy += 1) {
    const v = iy / hs, phi = v * Math.PI, sp = Math.sin(phi), cp = Math.cos(phi);
    for (let ix = 0; ix <= ws; ix += 1) {
      const u = ix / ws, theta = u * Math.PI * 2;
      const nx = Math.cos(theta) * sp, ny = cp, nz = Math.sin(theta) * sp;
      pos.push(nx * r, ny * r, nz * r);
      nrm.push(nx, ny, nz);
      uv.push(u, 1 - v);
    }
  }
  for (let iy = 0; iy < hs; iy += 1) {
    for (let ix = 0; ix < ws; ix += 1) {
      const a = iy * stride + ix, b = a + 1, c = a + stride, d = c + 1;
      if (iy > 0) idx.push(a, b, c);
      if (iy < hs - 1) idx.push(b, d, c);
    }
  }
  return finalizePrimitive('sphere', pos, nrm, uv, idx);
}

/** 3. 标准胶囊体（上下半球 + 柱体连续拼接，极点无退化面，平滑单位法线）。 */
export function buildCapsuleMesh({ radius = 0.35, length = 1.0, radialSegments = 20, capSegments = 8 } = {}) {
  const r = Math.max(0.01, Number(radius) || 0.35), halfL = Math.max(0.02, Number(length) || 1.0) * 0.5;
  const rs = Math.max(6, Math.trunc(radialSegments)), cs = Math.max(2, Math.trunc(capSegments));
  const rings = [];
  for (let i = 0; i <= cs; i += 1) {
    const a = (i / cs) * (Math.PI * 0.5);
    rings.push({ y: halfL + r * Math.cos(a), rr: r * Math.sin(a), ny: Math.cos(a), nr: Math.sin(a) });
  }
  for (let i = 0; i <= cs; i += 1) {
    const a = (i / cs) * (Math.PI * 0.5);
    rings.push({ y: -halfL - r * Math.sin(a), rr: r * Math.cos(a), ny: -Math.sin(a), nr: Math.cos(a) });
  }
  const pos = [], nrm = [], uv = [], idx = [], stride = rs + 1, totalH = 2 * (halfL + r);
  for (let iy = 0; iy < rings.length; iy += 1) {
    const rg = rings[iy], v = (rg.y + halfL + r) / totalH;
    for (let ix = 0; ix <= rs; ix += 1) {
      const u = ix / rs, th = u * Math.PI * 2, ct = Math.cos(th), st = Math.sin(th);
      pos.push(ct * rg.rr, rg.y, st * rg.rr);
      nrm.push(ct * rg.nr, rg.ny, st * rg.nr);
      uv.push(u, v);
    }
  }
  for (let iy = 0; iy < rings.length - 1; iy += 1) {
    for (let ix = 0; ix < rs; ix += 1) {
      const a = iy * stride + ix, b = a + 1, c = a + stride, d = c + 1;
      if (iy > 0) idx.push(a, b, c);
      if (iy < rings.length - 2) idx.push(b, d, c);
    }
  }
  return finalizePrimitive('capsule', pos, nrm, uv, idx);
}

/** 4. 标准圆柱体（侧面精确斜率法线 + 可选上下顶盖硬法线与圆盘 UV）。 */
export function buildCylinderMesh({ radiusTop = 0.5, radiusBottom = 0.5, height = 1.0, radialSegments = 24, openEnded = false } = {}) {
  const rt = Math.max(0.01, Number(radiusTop) || 0.5), rb = Math.max(0.01, Number(radiusBottom) || 0.5);
  const h = Math.max(0.02, Number(height) || 1.0), hh = h * 0.5, rs = Math.max(6, Math.trunc(radialSegments));
  const pos = [], nrm = [], uv = [], idx = [], slope = (rb - rt) / h, stride = rs + 1;
  for (let iy = 0; iy <= 1; iy += 1) {
    const y = iy === 0 ? hh : -hh, rad = iy === 0 ? rt : rb, v = 1 - iy;
    for (let ix = 0; ix <= rs; ix += 1) {
      const u = ix / rs, th = u * Math.PI * 2, ct = Math.cos(th), st = Math.sin(th);
      const nl = Math.hypot(ct, slope, st) || 1;
      pos.push(ct * rad, y, st * rad);
      nrm.push(ct / nl, slope / nl, st / nl);
      uv.push(u, v);
    }
  }
  for (let ix = 0; ix < rs; ix += 1) {
    const a = ix, b = ix + 1, c = ix + stride, d = c + 1;
    idx.push(a, b, c, b, d, c);
  }
  if (!openEnded) {
    const addCap = (y, rad, ny) => {
      const center = pos.length / 3;
      pos.push(0, y, 0); nrm.push(0, ny, 0); uv.push(0.5, 0.5);
      const ringStart = pos.length / 3;
      for (let ix = 0; ix <= rs; ix += 1) {
        const th = (ix / rs) * Math.PI * 2, ct = Math.cos(th), st = Math.sin(th);
        pos.push(ct * rad, y, st * rad); nrm.push(0, ny, 0); uv.push(ct * 0.5 + 0.5, st * 0.5 + 0.5);
      }
      for (let ix = 0; ix < rs; ix += 1) {
        if (ny > 0) idx.push(center, ringStart + ix + 1, ringStart + ix);
        else idx.push(center, ringStart + ix, ringStart + ix + 1);
      }
    };
    addCap(hh, rt, 1); addCap(-hh, rb, -1);
  }
  return finalizePrimitive('cylinder', pos, nrm, uv, idx);
}

/** 5. 标准水平面（XZ 平面，朝上 +Y 单位法线，可细分网格）。 */
export function buildPlaneMesh({ width = 2, depth = 2, widthSegments = 1, depthSegments = 1 } = {}) {
  const w = Math.max(0.02, Number(width) || 2), d = Math.max(0.02, Number(depth) || 2);
  const ws = Math.max(1, Math.trunc(widthSegments)), ds = Math.max(1, Math.trunc(depthSegments));
  const pos = [], nrm = [], uv = [], idx = [], stride = ws + 1;
  for (let iz = 0; iz <= ds; iz += 1) {
    const v = iz / ds, z = (v - 0.5) * d;
    for (let ix = 0; ix <= ws; ix += 1) {
      const u = ix / ws, x = (u - 0.5) * w;
      pos.push(x, 0, z); nrm.push(0, 1, 0); uv.push(u, v);
    }
  }
  for (let iz = 0; iz < ds; iz += 1) {
    for (let ix = 0; ix < ws; ix += 1) {
      const a = iz * stride + ix, b = a + 1, c = a + stride, d0 = c + 1;
      idx.push(a, c, b, b, c, d0);
    }
  }
  return finalizePrimitive('plane', pos, nrm, uv, idx);
}

/** 统一原语工厂入口：支持 cube / sphere / capsule / cylinder / plane。 */
export function buildPrimitiveMesh(type = 'cube', options = {}) {
  const key = String(type || 'cube').toLowerCase();
  if (key === 'sphere') return buildSphereMesh(options);
  if (key === 'capsule') return buildCapsuleMesh(options);
  if (key === 'cylinder') return buildCylinderMesh(options);
  if (key === 'plane') return buildPlaneMesh(options);
  return buildCubeMesh(options);
}
