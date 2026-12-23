// v0840-wasteland-scene-builder.js — 12 类完整废土科幻游戏资产程序化建模 + 全烘焙 .ftvm v2 Cluster DAG + 15M~10亿面开放世界布景器（FTEngine v0.8.4.0 · <=320L）。
// 零二进制模型依赖，全部 12 类建筑/地形/岩石/工业设施统一经 buildVirtualMeshDagToFtvm 烘焙为边界锁定 QEM Cluster DAG Meshlets！

import { buildVirtualMeshDagToFtvm } from '@ft/common/virtual-mesh/index.js';

/** 轻量化网格合并器（把多个子部件焊入同一 Indexed Triangle List + 物理等比 UV，供 QEM Cluster DAG 烘焙）。 */
function createMeshBuilder() {
  const pos = [], uv = [], idx = [];
  const UV_SCALE = 0.22;
  function addBox(cx, cy, cz, sx, sy, sz, segX = 4, segY = 4, segZ = 4, taperTop = 1.0) {
    const faces = [
      { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0], sU: sx, sV: sy, d: sz * 0.5, su: segX, sv: segY },
      { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0], sU: sx, sV: sy, d: sz * 0.5, su: segX, sv: segY },
      { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0], sU: sz, sV: sy, d: sx * 0.5, su: segZ, sv: segY },
      { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0], sU: sz, sV: sy, d: sx * 0.5, su: segZ, sv: segY },
      { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1], sU: sx, sV: sz, d: sy * 0.5, su: segX, sv: segZ },
      { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1], sU: sx, sV: sz, d: sy * 0.5, su: segX, sv: segZ },
    ];
    for (const f of faces) {
      const base = pos.length / 3;
      for (let iy = 0; iy <= f.sv; iy += 1) {
        const tv = iy / f.sv - 0.5;
        for (let ix = 0; ix <= f.su; ix += 1) {
          const tu = ix / f.su - 0.5;
          let lx = f.n[0] * f.d + f.u[0] * tu * f.sU + f.v[0] * tv * f.sV;
          const ly = f.n[1] * f.d + f.u[1] * tu * f.sU + f.v[1] * tv * f.sV;
          let lz = f.n[2] * f.d + f.u[2] * tu * f.sU + f.v[2] * tv * f.sV;
          const hFrac = Math.max(0, Math.min(1, ly / Math.max(0.01, sy) + 0.5));
          const tap = 1 + (taperTop - 1) * hFrac;
          lx *= tap; lz *= tap;
          pos.push(cx + lx, cy + ly, cz + lz);
          uv.push((lx * f.u[0] + ly * f.u[1] + lz * f.u[2] + f.sU * 0.5) * UV_SCALE, (lx * f.v[0] + ly * f.v[1] + lz * f.v[2] + f.sV * 0.5) * UV_SCALE);
        }
      }
      const stride = f.su + 1;
      for (let iy = 0; iy < f.sv; iy += 1) {
        for (let ix = 0; ix < f.su; ix += 1) {
          const a = base + iy * stride + ix, b = a + 1, c = a + stride, d = c + 1;
          idx.push(a, b, d, a, d, c);
        }
      }
    }
  }
  function addCylinder(cx, cy, cz, rBot, rTop, h, radSegs = 16, hSegs = 6, ridgeAmp = 0) {
    const base = pos.length / 3;
    const circum = Math.PI * (rBot + rTop);
    for (let iy = 0; iy <= hSegs; iy += 1) {
      const t = iy / hSegs;
      const rBase = rBot + (rTop - rBot) * t;
      const y = cy + (t - 0.5) * h;
      const rib = ridgeAmp ? Math.sin(t * Math.PI * 6) * ridgeAmp : 0;
      for (let ix = 0; ix <= radSegs; ix += 1) {
        const ang = (ix / radSegs) * Math.PI * 2;
        const r = rBase + rib;
        pos.push(cx + Math.cos(ang) * r, y, cz + Math.sin(ang) * r);
        uv.push((ix / radSegs) * circum * UV_SCALE, t * h * UV_SCALE);
      }
    }
    const stride = radSegs + 1;
    for (let iy = 0; iy < hSegs; iy += 1) {
      for (let ix = 0; ix < radSegs; ix += 1) {
        const a = base + iy * stride + ix, b = a + 1, c = a + stride, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
    const topCenter = pos.length / 3; pos.push(cx, cy + h * 0.5, cz); uv.push(0.5 * rTop * UV_SCALE, 0.5 * rTop * UV_SCALE);
    const ringStart = pos.length / 3;
    for (let ix = 0; ix <= radSegs; ix += 1) { const ang = (ix / radSegs) * Math.PI * 2; pos.push(cx + Math.cos(ang) * rTop, cy + h * 0.5, cz + Math.sin(ang) * rTop); uv.push((0.5 + 0.5 * Math.cos(ang)) * rTop * 2 * UV_SCALE, (0.5 + 0.5 * Math.sin(ang)) * rTop * 2 * UV_SCALE); }
    for (let ix = 0; ix < radSegs; ix += 1) idx.push(topCenter, ringStart + ix + 1, ringStart + ix);
    const botCenter = pos.length / 3; pos.push(cx, cy - h * 0.5, cz); uv.push(0.5 * rBot * UV_SCALE, 0.5 * rBot * UV_SCALE);
    const botRing = pos.length / 3;
    for (let ix = 0; ix <= radSegs; ix += 1) { const ang = (ix / radSegs) * Math.PI * 2; pos.push(cx + Math.cos(ang) * rBot, cy - h * 0.5, cz + Math.sin(ang) * rBot); uv.push((0.5 + 0.5 * Math.cos(ang)) * rBot * 2 * UV_SCALE, (0.5 + 0.5 * Math.sin(ang)) * rBot * 2 * UV_SCALE); }
    for (let ix = 0; ix < radSegs; ix += 1) idx.push(botCenter, botRing + ix, botRing + ix + 1);
  }
  function addSculptedRock(cx, cy, cz, rx, ry, rz, segs = 20, rings = 14, seed = 1.0) {
    const base = pos.length / 3;
    for (let iy = 0; iy <= rings; iy += 1) {
      const phi = (iy / rings) * Math.PI;
      for (let ix = 0; ix <= segs; ix += 1) {
        const theta = (ix / segs) * Math.PI * 2;
        const nx = -Math.cos(theta) * Math.sin(phi), ny = Math.cos(phi), nz = Math.sin(theta) * Math.sin(phi);
        const strata = Math.sin(ny * 7.5 + seed) * 0.14 + Math.cos(nx * 4.2 + nz * 3.8 + seed * 2) * 0.16 + Math.sin((nx - nz) * 9.0) * 0.06;
        const flatTop = ny > 0.65 ? (1.0 - (ny - 0.65) * 0.8) : 1.0;
        const m = 1.0 + strata;
        pos.push(cx + nx * rx * m, cy + Math.max(-ry * 0.2, (ny * flatTop) * ry * m + ry * 0.5), cz + nz * rz * m);
        uv.push((ix / segs) * (rx + rz) * 1.4 * UV_SCALE, (iy / rings) * ry * 1.1 * UV_SCALE);
      }
    }
    const stride = segs + 1;
    for (let iy = 0; iy < rings; iy += 1) {
      for (let ix = 0; ix < segs; ix += 1) {
        const a = base + iy * stride + ix, b = a + 1, c = a + stride, d = c + 1;
        if (iy > 0) idx.push(a, c, b);
        if (iy < rings - 1) idx.push(b, c, d);
      }
    }
  }
  function addTerrainTile(size = 44, segs = 22) {
    const base = pos.length / 3;
    for (let iz = 0; iz <= segs; iz += 1) {
      const tz = iz / segs - 0.5;
      for (let ix = 0; ix <= segs; ix += 1) {
        const tx = ix / segs - 0.5;
        const x = tx * size, z = tz * size;
        const edge = Math.sin((tx + 0.5) * Math.PI) * Math.sin((tz + 0.5) * Math.PI);
        const h = edge * (Math.sin(x * 0.19) * Math.cos(z * 0.17) * 0.85 + Math.sin((x + z) * 0.41) * 0.22);
        pos.push(x, h, z);
        uv.push((ix / segs) * size * 0.14, (iz / segs) * size * 0.14);
      }
    }
    const stride = segs + 1;
    for (let iz = 0; iz < segs; iz += 1) {
      for (let ix = 0; ix < segs; ix += 1) {
        const a = base + iz * stride + ix, b = a + 1, c = a + stride, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
  }
  return {
    addBox, addCylinder, addSculptedRock, addTerrainTile,
    build() { return { positions: new Float32Array(pos), uvs: new Float32Array(uv), indices: new Uint32Array(idx) }; },
  };
}

/** 12 类废土游戏资产原型定义（名称、材质槽、建模函数）。 */
export const WASTELAND_ARCHETYPES = [
  {
    id: 'citadel_tower', name: '装甲要塞高塔', materialId: 0,
    make(hi) {
      const b = createMeshBuilder(), s = hi ? 14 : 7;
      b.addBox(0, 2.5, 0, 10.5, 5.0, 10.5, s, 6, s, 0.88);
      b.addBox(0, 9.5, 0, 7.6, 10.5, 7.6, s, s + 4, s, 0.82);
      b.addBox(0, 15.8, 0, 9.2, 2.8, 9.2, s, 4, s, 1.04);
      b.addBox(0, 19.2, 0, 4.8, 4.2, 4.8, 8, 6, 8, 0.72);
      b.addCylinder(-2.6, 20.5, -2.6, 0.45, 0.15, 6.5, 18, 8);
      b.addCylinder(2.6, 21.8, 2.6, 0.35, 0.10, 8.2, 18, 8);
      return b.build();
    },
  },
  {
    id: 'highway_arch', name: '断裂高架拱桥', materialId: 0,
    make(hi) {
      const b = createMeshBuilder(), s = hi ? 14 : 7;
      b.addBox(-7.2, 4.95, 0, 2.8, 9.9, 4.2, 6, s + 2, 6, 0.88);
      b.addBox(7.2, 4.95, 0, 2.8, 9.9, 4.2, 6, s + 2, 6, 0.88);
      b.addBox(0, 10.8, 0, 18.8, 1.8, 5.4, s + 10, 4, 8, 1.0);
      b.addBox(0, 12.22, -2.3, 18.4, 1.0, 0.55, s + 8, 3, 3, 1.0);
      b.addBox(0, 12.22, 2.3, 18.4, 1.0, 0.55, s + 8, 3, 3, 1.0);
      return b.build();
    },
  },
  {
    id: 'oil_silo_twin', name: '双联锈蚀油罐', materialId: 1,
    make(hi) {
      const b = createMeshBuilder(), r = hi ? 44 : 24, h = hi ? 24 : 10;
      b.addCylinder(-3.4, 5.5, 0, 2.9, 2.85, 11.0, r, h, 0);
      b.addCylinder(3.4, 4.8, 0, 2.9, 2.85, 9.6, r, h, 0);
      b.addBox(0, 8.6, 0, 6.4, 1.1, 1.6, 10, 4, 4);
      b.addBox(0, 0.6, 0, 12.4, 1.2, 6.8, 12, 4, 8);
      return b.build();
    },
  },
  {
    id: 'radar_array', name: '通信雷达阵列塔', materialId: 3,
    make(hi) {
      const b = createMeshBuilder(), s = hi ? 12 : 6;
      b.addBox(0, 1.8, 0, 6.4, 3.6, 6.4, s, 6, s, 0.82);
      b.addCylinder(0, 8.2, 0, 1.5, 0.85, 10.5, hi ? 40 : 20, hi ? 24 : 10, 0);
      b.addCylinder(0.8, 14.5, 0.4, 4.4, 0.9, 2.2, hi ? 48 : 24, 14);
      b.addBox(-1.8, 13.8, -0.5, 2.6, 2.0, 2.4, 8, 6, 8);
      return b.build();
    },
  },
  {
    id: 'bunker_fort', name: '斜甲军事碉堡', materialId: 3,
    make(hi) {
      const b = createMeshBuilder(), s = hi ? 16 : 8;
      b.addBox(0, 2.6, 0, 11.8, 5.2, 9.4, s + 4, s, s, 0.78);
      b.addBox(0, 5.7, 0.6, 7.2, 1.8, 5.6, s, 5, s, 0.86);
      b.addCylinder(-3.6, 6.4, -2.0, 0.85, 0.72, 2.6, 24, 10);
      b.addCylinder(3.6, 6.4, -2.0, 0.85, 0.72, 2.6, 24, 10);
      return b.build();
    },
  },
  {
    id: 'canyon_mesa', name: '层状红岩峡谷柱', materialId: 2,
    make(hi) {
      const b = createMeshBuilder();
      b.addSculptedRock(0, 0, 0, 6.8, 14.5, 6.2, hi ? 56 : 28, hi ? 36 : 18, 1.3);
      b.addSculptedRock(4.2, 0, 2.6, 4.0, 7.2, 3.8, hi ? 36 : 20, hi ? 24 : 14, 3.7);
      return b.build();
    },
  },
  {
    id: 'energy_obelisk', name: '发光能量信标塔', materialId: 4,
    make(hi) {
      const b = createMeshBuilder(), s = hi ? 14 : 7;
      b.addBox(0, 1.2, 0, 5.0, 2.4, 5.0, 10, 6, 10, 0.82);
      b.addBox(0, 9.4, 0, 2.5, 14.5, 2.5, 8, s + 16, 8, 0.35);
      b.addCylinder(0, 6.2, 0, 2.7, 2.4, 1.1, hi ? 44 : 22, 8);
      b.addCylinder(0, 10.6, 0, 2.1, 1.9, 1.0, hi ? 44 : 22, 8);
      return b.build();
    },
  },
  {
    id: 'smokestack', name: '重工业熔炉烟囱', materialId: 7,
    make(hi) {
      const b = createMeshBuilder(), r = hi ? 48 : 24;
      b.addBox(0, 2.4, 0, 7.6, 4.8, 7.6, 12, 8, 12, 0.86);
      b.addCylinder(0, 13.5, 0, 2.5, 1.35, 18.5, r, hi ? 32 : 14, 0);
      b.addCylinder(0, 22.8, 0, 1.65, 1.45, 1.4, r, 6);
      return b.build();
    },
  },
  {
    id: 'turbine_wreck', name: '氧化铜涡轮残骸', materialId: 6,
    make(hi) {
      const b = createMeshBuilder(), r = hi ? 44 : 22;
      b.addCylinder(0, 2.8, 0, 2.6, 2.1, 5.6, r, 18, 0);
      b.addBox(3.8, 4.2, 0, 8.8, 1.2, 2.2, hi ? 16 : 8, 6, 6, 0.65);
      b.addBox(-3.6, 3.0, 2.0, 7.4, 1.0, 1.8, hi ? 14 : 7, 5, 5, 0.7);
      b.addSculptedRock(0, 0, 0, 4.2, 2.2, 4.2, hi ? 36 : 18, hi ? 24 : 12, 5.1);
      return b.build();
    },
  },
  {
    id: 'barricade_wall', name: '装甲防线掩体墙', materialId: 1,
    make(hi) {
      const b = createMeshBuilder(), s = hi ? 18 : 8;
      b.addBox(0, 1.8, 0, 10.6, 3.6, 2.6, s + 6, 10, 6, 0.65);
      b.addBox(-4.4, 2.2, 0.3, 2.2, 4.4, 3.2, 10, 10, 8, 0.82);
      b.addBox(4.4, 2.2, 0.3, 2.2, 4.4, 3.2, 10, 10, 8, 0.82);
      return b.build();
    },
  },
  {
    id: 'desert_boulder', name: '荒漠风化岩簇', materialId: 2,
    make(hi) {
      const b = createMeshBuilder();
      b.addSculptedRock(0, 0, 0, 4.8, 4.2, 4.4, hi ? 56 : 28, hi ? 36 : 18, 2.4);
      b.addSculptedRock(-3.0, 0, 2.1, 2.8, 2.4, 2.6, hi ? 38 : 20, hi ? 24 : 12, 6.2);
      return b.build();
    },
  },
  {
    id: 'terrain_tile', name: '荒漠沙丘地形块', materialId: 5,
    make(hi) {
      const b = createMeshBuilder();
      b.addTerrainTile(48, hi ? 52 : 28);
      return b.build();
    },
  },
];

/** 一次性烘焙全部 12 类废土游戏资产为真 .ftvm v2 Cluster DAG Meshlet 资产包。 */
export function bakeAllWastelandArchetypes({ highDensity = false, pageBudgetBytes = 12288 } = {}) {
  const t0 = performance.now();
  const ftvmBuffers = [];
  const meta = [];
  let totalUniqueTris = 0;
  for (let i = 0; i < WASTELAND_ARCHETYPES.length; i += 1) {
    const arch = WASTELAND_ARCHETYPES[i];
    const raw = arch.make(highDensity);
    const tris = raw.indices.length / 3;
    const ftvm = buildVirtualMeshDagToFtvm({ positions: raw.positions, indices: raw.indices, uvs: raw.uvs, pageBudgetBytes });
    ftvmBuffers.push(ftvm);
    totalUniqueTris += tris;
    meta.push({ index: i, id: arch.id, name: arch.name, materialId: arch.materialId, lod0Tris: tris, ftvmBytes: ftvm.byteLength });
  }
  return { ftvmBuffers, meta, totalUniqueTris, bakeMs: performance.now() - t0 };
}

/** 确定性伪随机（保证每次测试同视角、同建筑布局、同三角面规模）。 */
function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 构建完整废土游戏世界实例列表：
 *   - 连续地面 terrain_tile（接住全部 3-Cascade CSM 软阴影）
 *   - 中央废土要塞大道 + 广场英雄地标（高塔、断桥、油罐、雷达、碉堡、能量信标、岩柱）
 *   - 外环工业城 + 峡谷群山，按 targetTris 精准扩展至 15M / 107M / 300M / 500M / 1.0B（10 亿）源三角面！
 */
export function buildWastelandCityInstances(archMeta, targetTris = 15_000_000, { maxRadius = 1120 } = {}) {
  const rng = mulberry32(20261222);
  const instances = [];
  let accTris = 0;
  const pushInst = (archIdx, x, y, z, scale = 1, rotY = 0, matOverride = null) => {
    const m = archMeta[archIdx];
    instances.push({ assetIndex: archIdx, x, y, z, scale, rotY, materialId: matOverride != null ? matOverride : m.materialId });
    accTris += m.lod0Tris;
  };

  // 1. 连续荒漠地面网格（覆盖中心 9×9 = 432m × 432m，承接全部 CSM 软阴影）
  const terrainIdx = 11;
  for (let gz = -4; gz <= 4; gz += 1) {
    for (let gx = -4; gx <= 4; gx += 1) {
      pushInst(terrainIdx, gx * 48, 0, gz * 48, 1.0, 0, 5);
    }
  }

  // 2. 中央英雄大道与废土要塞广场（固定构图：低机位一眼看到建筑层次、发光信标、高架断桥与锐利 PCF 软阴影！）
  const heroLandmarks = [
    [0, -24, 0, -26, 1.15, 0.25], [0, 26, 0, -32, 1.25, -0.4], [0, 0, 0, -58, 1.55, 0.1],
    [1, 0, 0, -14, 1.05, 0.0],    [1, -4, 0, -44, 1.1, 0.12],
    [2, -16, 0, -10, 0.92, 0.5],  [2, 20, 0, -12, 0.96, -0.35],
    [3, -34, 0, -14, 1.0, 0.6],   [3, 34, 0, -18, 1.05, -0.5],
    [4, -14, 0, 6, 0.95, 0.18],   [4, 16, 0, 8, 0.95, -0.22],
    [6, -9.5, 0, -4, 0.85, 0.0],  [6, 9.5, 0, -4, 0.85, 0.0],
    [6, -10.5, 0, -28, 0.9, 0.0], [6, 10.5, 0, -28, 0.9, 0.0],
    [7, -38, 0, -44, 1.15, 0.2],  [7, 40, 0, -48, 1.2, -0.3],
    [8, -5, 0, 14, 0.9, 0.8],     [8, 12, 0, -20, 0.85, -1.1],
    [9, -11, 0, 18, 0.95, 0.3],   [9, 11, 0, 18, 0.95, -0.3],
    [5, -52, 0, -20, 1.25, 0.4],  [5, 54, 0, -26, 1.35, -0.6], [5, -48, 0, -72, 1.6, 0.9], [5, 52, 0, -76, 1.5, -0.2],
    [10, -22, 0, 20, 1.1, 0.7],   [10, 24, 0, 16, 1.0, -0.9],
  ];
  const pbrShowcaseMats = [0, 1, 2, 3, 4, 6, 7]; // 金属/原木/粗石/高光塑料/发光陶瓷/古铜/锈铁
  const rockMats = [5];
  for (let i = 0; i < heroLandmarks.length; i += 1) {
    const [ai, x, y, z, sc, ry] = heroLandmarks[i];
    const mId = ai === 6 ? 4 : ((ai === 5 || ai === 10) ? rockMats[i % rockMats.length] : pbrShowcaseMats[i % pbrShowcaseMats.length]);
    pushInst(ai, x, y, z, sc, ry, mId);
  }

  // 3. 统一规整方形街区铺开（与 160m Chunk 边界无缝衔接，最小步距防穿插重叠）
  const cityArchetypes = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const estInsts = Math.max(64, Math.ceil((targetTris - accTris) / 5200));
  const halfBox = Math.max(160, Math.round(maxRadius / 160) * 160, maxRadius >= 1000 ? Math.ceil((Math.sqrt(estInsts * 1.18) * 18.5 * 0.5) / 160) * 160 : 0);
  const gridN = Math.max(8, Math.ceil(Math.sqrt(estInsts * 1.15))), step = (halfBox * 2) / gridN, cells = [];
  for (let gz = 0; gz < gridN; gz += 1) for (let gx = 0; gx < gridN; gx += 1) {
    const cx = -halfBox + (gx + 0.5) * step + (rng() - 0.5) * step * 0.28, cz = -halfBox + (gz + 0.5) * step + (rng() - 0.5) * step * 0.28;
    if (Math.abs(cx) < 42 && cz > -72 && cz < 28) continue;
    cells.push([cx, cz, Math.max(Math.abs(cx), Math.abs(cz))]);
  }
  cells.sort((a, b) => a[2] - b[2]);
  for (let i = 0; i < cells.length && accTris < targetTris; i += 1) {
    const [x, z, edgeD] = cells[i];
    const ai = edgeD > halfBox * 0.68 && rng() < 0.38
      ? (rng() < 0.6 ? 5 : 10)
      : cityArchetypes[Math.floor(rng() * cityArchetypes.length)];
    const scale = 0.88 + rng() * 0.30;
    const matId = (ai === 5 || ai === 10) ? rockMats[i % rockMats.length] : pbrShowcaseMats[Math.floor(rng() * pbrShowcaseMats.length)];
    pushInst(ai, x, 0, z, scale, rng() * Math.PI * 2, matId);
  }
  return { instances, sourceSceneLod0Tris: accTris };
}
