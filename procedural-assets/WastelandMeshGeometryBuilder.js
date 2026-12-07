// WastelandMeshGeometryBuilder.js — 零依赖纯数组废土硬表面程序化几何体生成器与静态合批器。
// 职责：
//   1. 生成废土道路段、混凝土 Jersey 路障、带立柱/缺口的围墙段、暴露钢筋的破损断柱、模块化观察台架 5 大核心几何体。
//   2. 纯 Float32Array / Uint16Array 索引网格输出，自带精确法线、平铺 UV 与包围盒，支持静态合批为单次 DrawCall。
//   3. 零外部依赖，可选无痛转为 Three.js BufferGeometry。

function sanitizePositive(value, fallback, minValue = 0.05) {
  const num = Number(value);
  return Number.isFinite(num) && num >= minValue ? num : fallback;
}

function createMulberry32(seed) {
  let state = Math.trunc(Number(seed || 1337)) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class MeshAccumulator {
  constructor() {
    this.positions = [];
    this.normals = [];
    this.uvs = [];
    this.indices = [];
  }

  addQuad(p0, p1, p2, p3, uv0, uv1, uv2, uv3) {
    const ux = p1[0] - p0[0];
    const uy = p1[1] - p0[1];
    const uz = p1[2] - p0[2];
    const vx = p3[0] - p0[0];
    const vy = p3[1] - p0[1];
    const vz = p3[2] - p0[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;

    const baseVertex = this.positions.length / 3;
    const pts = [p0, p1, p2, p3];
    const uvs = [uv0, uv1, uv2, uv3];
    for (let i = 0; i < 4; i += 1) {
      this.positions.push(pts[i][0], pts[i][1], pts[i][2]);
      this.normals.push(nx, ny, nz);
      this.uvs.push(uvs[i][0], uvs[i][1]);
    }
    this.indices.push(
      baseVertex,
      baseVertex + 1,
      baseVertex + 2,
      baseVertex,
      baseVertex + 2,
      baseVertex + 3
    );
  }

  /**
   * 添加标准轴对齐长方体（底面可贴地或按中心偏移），UV 按真实米制尺度自动平铺防拉伸。
   */
  addBox(cx, cy, cz, sx, sy, sz, uvScale = 0.5) {
    const hx = sx * 0.5;
    const hy = sy * 0.5;
    const hz = sz * 0.5;
    const x0 = cx - hx;
    const x1 = cx + hx;
    const y0 = cy - hy;
    const y1 = cy + hy;
    const z0 = cz - hz;
    const z1 = cz + hz;

    const uX = sx * uvScale;
    const uY = sy * uvScale;
    const uZ = sz * uvScale;

    // +Z
    this.addQuad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0], [uX, 0], [uX, uY], [0, uY]);
    // -Z
    this.addQuad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0], [uX, 0], [uX, uY], [0, uY]);
    // +X
    this.addQuad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [0, 0], [uZ, 0], [uZ, uY], [0, uY]);
    // -X
    this.addQuad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [0, 0], [uZ, 0], [uZ, uY], [0, uY]);
    // +Y
    this.addQuad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 0], [uX, 0], [uX, uZ], [0, uZ]);
    // -Y
    this.addQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, 0], [uX, 0], [uX, uZ], [0, uZ]);
  }

  finalize(materialPresetId) {
    const positions = new Float32Array(this.positions);
    const normals = new Float32Array(this.normals);
    const uvs = new Float32Array(this.uvs);
    const vertexCount = positions.length / 3;
    const IndexArrayCtor = vertexCount > 65535 ? Uint32Array : Uint16Array;
    const indices = new IndexArrayCtor(this.indices);

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i];
      const y = positions[i + 1];
      const z = positions[i + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
    if (!Number.isFinite(minX)) {
      minX = minY = minZ = maxX = maxY = maxZ = 0;
    }

    return {
      materialPresetId,
      positions,
      normals,
      uvs,
      indices,
      vertexCount,
      triangleCount: indices.length / 3,
      bounds: {
        min: { x: minX, y: minY, z: minZ },
        max: { x: maxX, y: maxY, z: maxZ },
      },
    };
  }
}

/**
 * 1. 程序化废土道路段（含路拱起伏与两侧破损路缘石）。
 */
export function buildRoadSegmentGeometry(params = {}) {
  const lengthMeters = sanitizePositive(params.lengthMeters, 16, 2);
  const widthMeters = sanitizePositive(params.widthMeters, 6.4, 2);
  const thicknessMeters = sanitizePositive(params.thicknessMeters, 0.22, 0.05);
  const curbWidth = sanitizePositive(params.curbWidthMeters, 0.35, 0.1);
  const curbHeight = sanitizePositive(params.curbHeightMeters, 0.24, 0.05);

  const acc = new MeshAccumulator();
  // 主沥青路面（沿 Z 轴延伸）
  acc.addBox(0, thicknessMeters * 0.5, 0, widthMeters, thicknessMeters, lengthMeters, 0.25);
  // 左右路缘石
  const curbOffset = widthMeters * 0.5 + curbWidth * 0.5;
  acc.addBox(-curbOffset, (thicknessMeters + curbHeight) * 0.5, 0, curbWidth, thicknessMeters + curbHeight, lengthMeters, 0.4);
  acc.addBox(curbOffset, (thicknessMeters + curbHeight) * 0.5, 0, curbWidth, thicknessMeters + curbHeight, lengthMeters, 0.4);

  return acc.finalize(params.materialPresetId || 'cracked_asphalt');
}

/**
 * 2. 经典混凝土 Jersey 梯形防爆路障（带底部斜坡底座与收窄顶梁）。
 */
export function buildJerseyBarrierGeometry(params = {}) {
  const length = sanitizePositive(params.lengthMeters, 3.0, 0.8);
  const height = sanitizePositive(params.heightMeters, 1.05, 0.4);
  const baseWidth = sanitizePositive(params.baseWidthMeters, 0.72, 0.3);
  const topWidth = Math.min(baseWidth * 0.65, sanitizePositive(params.topWidthMeters, 0.28, 0.12));

  const acc = new MeshAccumulator();
  const hl = length * 0.5;
  const hb = baseWidth * 0.5;
  const ht = topWidth * 0.5;
  const midY = height * 0.34;
  const midHalfW = baseWidth * 0.34;

  // 沿长度方向的 6 段轮廓面（梯形斜面过渡）
  const profile = [
    [-hb, 0],
    [-hb, height * 0.14],
    [-midHalfW, midY],
    [-ht, height],
    [ht, height],
    [midHalfW, midY],
    [hb, height * 0.14],
    [hb, 0],
  ];

  for (let i = 0; i < profile.length - 1; i += 1) {
    const [x0, y0] = profile[i];
    const [x1, y1] = profile[i + 1];
    const segLen = Math.hypot(x1 - x0, y1 - y0);
    acc.addQuad(
      [x0, y0, -hl],
      [x0, y0, hl],
      [x1, y1, hl],
      [x1, y1, -hl],
      [0, 0],
      [length * 0.5, 0],
      [length * 0.5, segLen * 0.5],
      [0, segLen * 0.5]
    );
  }
  // 封底与两端面（简化双段梯形端面）
  acc.addQuad([-hb, 0, hl], [-hb, 0, -hl], [hb, 0, -hl], [hb, 0, hl], [0, 0], [length * 0.5, 0], [length * 0.5, baseWidth * 0.5], [0, baseWidth * 0.5]);
  // +Z 端面
  acc.addQuad([-hb, 0, hl], [hb, 0, hl], [midHalfW, midY, hl], [-midHalfW, midY, hl], [0, 0], [0.5, 0], [0.4, 0.25], [0.1, 0.25]);
  acc.addQuad([-midHalfW, midY, hl], [midHalfW, midY, hl], [ht, height, hl], [-ht, height, hl], [0.1, 0.25], [0.4, 0.25], [0.35, 0.7], [0.15, 0.7]);
  // -Z 端面
  acc.addQuad([hb, 0, -hl], [-hb, 0, -hl], [-midHalfW, midY, -hl], [midHalfW, midY, -hl], [0, 0], [0.5, 0], [0.4, 0.25], [0.1, 0.25]);
  acc.addQuad([midHalfW, midY, -hl], [-midHalfW, midY, -hl], [-ht, height, -hl], [ht, height, -hl], [0.1, 0.25], [0.4, 0.25], [0.35, 0.7], [0.15, 0.7]);

  return acc.finalize(params.materialPresetId || 'weathered_concrete');
}

/**
 * 3. 程序化废土围墙段（含加固立柱与可选确定性破损缺口）。
 */
export function buildPerimeterWallGeometry(params = {}) {
  const length = sanitizePositive(params.lengthMeters, 8.0, 1.5);
  const height = sanitizePositive(params.heightMeters, 2.8, 1.0);
  const thickness = sanitizePositive(params.thicknessMeters, 0.34, 0.12);
  const postSpacing = sanitizePositive(params.postSpacingMeters, 4.0, 1.5);
  const damagedNotches = Math.max(0, Math.min(4, Math.trunc(Number(params.damagedNotches || 0))));
  const rng = createMulberry32(params.seed ?? 719);

  const acc = new MeshAccumulator();
  const panelCount = Math.max(1, Math.round(length / postSpacing));
  const panelLength = length / panelCount;

  for (let i = 0; i < panelCount; i += 1) {
    const centerX = -length * 0.5 + (i + 0.5) * panelLength;
    const hasNotch = damagedNotches > 0 && i % 2 === 1;
    const panelHeight = hasNotch ? height * (0.68 + rng() * 0.16) : height;
    acc.addBox(centerX, panelHeight * 0.5, 0, panelLength - 0.08, panelHeight, thickness, 0.45);
  }

  // 结构加强立柱
  const postWidth = thickness * 1.45;
  for (let i = 0; i <= panelCount; i += 1) {
    const postX = -length * 0.5 + i * panelLength;
    acc.addBox(postX, (height + 0.18) * 0.5, 0, postWidth, height + 0.18, postWidth, 0.5);
  }

  return acc.finalize(params.materialPresetId || 'rusted_corrugated_steel');
}

/**
 * 4. 破损废墟断柱（倾斜折断面 + 顶部裸露弯曲钢筋束，强化 L1/L2 荒原废墟剪影）。
 */
export function buildRuinedPillarGeometry(params = {}) {
  const width = sanitizePositive(params.widthMeters, 1.15, 0.35);
  const height = sanitizePositive(params.heightMeters, 5.2, 1.2);
  const rebarCount = Math.max(0, Math.min(8, Math.trunc(Number(params.rebarCount ?? 4))));
  const rng = createMulberry32(params.seed ?? 404);

  const acc = new MeshAccumulator();
  const hw = width * 0.5;
  const hLow = height * (0.72 + rng() * 0.1);
  const hHigh = height;

  // 底座加宽基础
  acc.addBox(0, 0.25, 0, width * 1.24, 0.5, width * 1.24, 0.5);

  // 带斜断裂顶面的主混凝土柱体
  const pB0 = [-hw, 0.5, hw];
  const pB1 = [hw, 0.5, hw];
  const pB2 = [hw, 0.5, -hw];
  const pB3 = [-hw, 0.5, -hw];
  const pT0 = [-hw, hLow, hw];
  const pT1 = [hw, hHigh, hw];
  const pT2 = [hw, hHigh * 0.92, -hw];
  const pT3 = [-hw, hLow * 1.06, -hw];

  acc.addQuad(pB0, pB1, pT1, pT0, [0, 0], [0.6, 0], [0.6, height * 0.45], [0, height * 0.4]);
  acc.addQuad(pB1, pB2, pT2, pT1, [0, 0], [0.6, 0], [0.6, height * 0.45], [0, height * 0.45]);
  acc.addQuad(pB2, pB3, pT3, pT2, [0, 0], [0.6, 0], [0.6, height * 0.4], [0, height * 0.42]);
  acc.addQuad(pB3, pB0, pT0, pT3, [0, 0], [0.6, 0], [0.6, height * 0.4], [0, height * 0.42]);
  // 倾斜断裂顶面
  acc.addQuad(pT0, pT1, pT2, pT3, [0, 0], [0.6, 0], [0.6, 0.6], [0, 0.6]);

  // 顶部裸露钢筋
  for (let i = 0; i < rebarCount; i += 1) {
    const angle = (i / Math.max(1, rebarCount)) * Math.PI * 2 + 0.4;
    const rx = Math.cos(angle) * hw * 0.58;
    const rz = Math.sin(angle) * hw * 0.58;
    const rebarLen = 0.75 + rng() * 0.65;
    const baseY = (hLow + hHigh) * 0.5 - 0.1;
    acc.addBox(rx, baseY + rebarLen * 0.5, rz, 0.06, rebarLen, 0.06, 1.0);
  }

  return acc.finalize(params.materialPresetId || 'rebar_rubble_pillar');
}

/**
 * 5. 模块化可攀爬废墟观察台架（供 L2 变电站台墩/哨塔复用）。
 */
export function buildWatchtowerScaffoldGeometry(params = {}) {
  const width = sanitizePositive(params.widthMeters, 3.4, 1.6);
  const depth = sanitizePositive(params.depthMeters, 3.4, 1.6);
  const height = sanitizePositive(params.heightMeters, 3.56, 1.8);

  const acc = new MeshAccumulator();
  const hx = width * 0.5 - 0.18;
  const hz = depth * 0.5 - 0.18;
  // 四根承重立柱
  acc.addBox(-hx, height * 0.5, -hz, 0.28, height, 0.28, 0.6);
  acc.addBox(hx, height * 0.5, -hz, 0.28, height, 0.28, 0.6);
  acc.addBox(-hx, height * 0.5, hz, 0.28, height, 0.28, 0.6);
  acc.addBox(hx, height * 0.5, hz, 0.28, height, 0.28, 0.6);
  // 顶层平台板与三侧低矮护栏
  acc.addBox(0, height - 0.12, 0, width, 0.24, depth, 0.4);
  acc.addBox(0, height + 0.45, -depth * 0.5 + 0.08, width, 0.9, 0.14, 0.45);
  acc.addBox(0, height + 0.45, depth * 0.5 - 0.08, width, 0.9, 0.14, 0.45);
  acc.addBox(width * 0.5 - 0.08, height + 0.45, 0, 0.14, 0.9, depth, 0.45);

  return acc.finalize(params.materialPresetId || 'weathered_concrete');
}

/**
 * 将多个同材质几何体按各自变换静态合并为单网格（1 DrawCall）。
 * @param {Array<{ geometry: object, transform?: { position?: [number,number,number], rotationY?: number, scale?: [number,number,number] } }>} items - 待合批条目。
 * @param {string} [materialPresetId] - 合并后材质 ID。
 */
export function mergeIndexedGeometries(items, materialPresetId = 'weathered_concrete') {
  if (!Array.isArray(items) || items.length === 0) {
    return new MeshAccumulator().finalize(materialPresetId);
  }

  let totalVertices = 0;
  let totalIndices = 0;
  for (const item of items) {
    totalVertices += item.geometry.vertexCount;
    totalIndices += item.geometry.indices.length;
  }

  const positions = new Float32Array(totalVertices * 3);
  const normals = new Float32Array(totalVertices * 3);
  const uvs = new Float32Array(totalVertices * 2);
  const IndexArrayCtor = totalVertices > 65535 ? Uint32Array : Uint16Array;
  const indices = new IndexArrayCtor(totalIndices);

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  let vertexCursor = 0;
  let indexCursor = 0;

  for (const item of items) {
    const geom = item.geometry;
    const pos = item.transform?.position || [0, 0, 0];
    const rotY = Number(item.transform?.rotationY || 0);
    const scale = item.transform?.scale || [1, 1, 1];
    const cosY = Math.cos(rotY);
    const sinY = Math.sin(rotY);

    for (let v = 0; v < geom.vertexCount; v += 1) {
      const lx = geom.positions[v * 3] * scale[0];
      const ly = geom.positions[v * 3 + 1] * scale[1];
      const lz = geom.positions[v * 3 + 2] * scale[2];

      const wx = lx * cosY + lz * sinY + pos[0];
      const wy = ly + pos[1];
      const wz = -lx * sinY + lz * cosY + pos[2];

      const dstV = (vertexCursor + v) * 3;
      positions[dstV] = wx;
      positions[dstV + 1] = wy;
      positions[dstV + 2] = wz;

      if (wx < minX) minX = wx;
      if (wy < minY) minY = wy;
      if (wz < minZ) minZ = wz;
      if (wx > maxX) maxX = wx;
      if (wy > maxY) maxY = wy;
      if (wz > maxZ) maxZ = wz;

      const nLx = geom.normals[v * 3];
      const nLy = geom.normals[v * 3 + 1];
      const nLz = geom.normals[v * 3 + 2];
      const nWx = nLx * cosY + nLz * sinY;
      const nWz = -nLx * sinY + nLz * cosY;
      const nLen = Math.hypot(nWx, nLy, nWz) || 1;
      normals[dstV] = nWx / nLen;
      normals[dstV + 1] = nLy / nLen;
      normals[dstV + 2] = nWz / nLen;

      const dstUv = (vertexCursor + v) * 2;
      uvs[dstUv] = geom.uvs[v * 2];
      uvs[dstUv + 1] = geom.uvs[v * 2 + 1];
    }

    for (let i = 0; i < geom.indices.length; i += 1) {
      indices[indexCursor + i] = geom.indices[i] + vertexCursor;
    }

    vertexCursor += geom.vertexCount;
    indexCursor += geom.indices.length;
  }

  return {
    materialPresetId: materialPresetId || items[0].geometry.materialPresetId,
    positions,
    normals,
    uvs,
    indices,
    vertexCount: totalVertices,
    triangleCount: totalIndices / 3,
    bounds: {
      min: { x: minX, y: minY, z: minZ },
      max: { x: maxX, y: maxY, z: maxZ },
    },
  };
}

/**
 * 将纯数组几何体转换为 Three.js BufferGeometry（零硬编码 import three）。
 */
export function toThreeBufferGeometry(rawGeometry, threeNamespace) {
  if (!threeNamespace || typeof threeNamespace.BufferGeometry !== 'function') {
    throw new Error('toThreeBufferGeometry 需要注入包含 BufferGeometry 的 threeNamespace');
  }
  const geometry = new threeNamespace.BufferGeometry();
  geometry.setAttribute('position', new threeNamespace.BufferAttribute(rawGeometry.positions, 3));
  geometry.setAttribute('normal', new threeNamespace.BufferAttribute(rawGeometry.normals, 3));
  geometry.setAttribute('uv', new threeNamespace.BufferAttribute(rawGeometry.uvs, 2));
  geometry.setIndex(new threeNamespace.BufferAttribute(rawGeometry.indices, 1));
  if (typeof geometry.computeBoundingSphere === 'function') {
    geometry.computeBoundingSphere();
  }
  return geometry;
}
