// SoftBodyMetaballSystem.js — 死亡粘结细胞柔体（断裂/自愈）+ ProxyVolumeBase SDF Metaball 1 DC 融球 + PBF 局部液滴 + Shape-Matched 轻型碎块（Phase H2 · v0.0.1.30）。
// 严守零 DOM、零 ft-editor 依赖、0 额外纹理槽、4 轮复位显存 +0/+0、±100m 三连漂移 0 误差。

import {
  PROXY_CULL_MODES,
  PROXY_VOLUME_SHAPES,
  buildProxyBoxGeometry,
} from '../core/ProxyVolumeContract.js';
import {
  XPBD_PARTICLE_FLAGS,
  createXpbdParticleSolver,
} from '@ft/common/physics-core/XpbdParticleSolver.js';

export const MAX_METABALL_SPHERES = 32;

export const METABALL_RENDER_CONTRACT = Object.freeze({
  proxyShape: PROXY_VOLUME_SHAPES.BOX,
  cullMode: PROXY_CULL_MODES.BACK,
  drawCallCount: 1,
  maxSpheresPerUbo: MAX_METABALL_SPHERES,
  uboByteLength: MAX_METABALL_SPHERES * 16,
  extraTextureSlots: 0,
});

/**
 * WebGL2 GLSL 300 es 1 DrawCall Smooth-Min SDF Metaball 融球片段（挂接 ProxyVolumeBase 盒体，0 额外纹理槽）。
 */
export const GLSL300_METABALL_SDF_SNIPPET = /* glsl */ `
uniform vec4 uMetaballSpheres[32]; // xyz=worldCenter, w=radius
uniform int uMetaballCount;
uniform float uMetaballSmoothK;

float sminPoly(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / max(k, 1e-4), 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

float evalMetaballSdf(vec3 p) {
  float d = 1e5;
  for (int i = 0; i < 32; i++) {
    if (i >= uMetaballCount) break;
    vec4 s = uMetaballSpheres[i];
    float sd = length(p - s.xyz) - s.w;
    d = (i == 0) ? sd : sminPoly(d, sd, uMetaballSmoothK);
  }
  return d;
}

vec3 evalMetaballNormal(vec3 p) {
  const float e = 0.015;
  return normalize(vec3(
    evalMetaballSdf(p + vec3(e, 0.0, 0.0)) - evalMetaballSdf(p - vec3(e, 0.0, 0.0)),
    evalMetaballSdf(p + vec3(0.0, e, 0.0)) - evalMetaballSdf(p - vec3(0.0, e, 0.0)),
    evalMetaballSdf(p + vec3(0.0, 0.0, e)) - evalMetaballSdf(p - vec3(0.0, 0.0, e))
  ));
}
`;

/**
 * WebGPU WGSL 同源 Smooth-Min SDF Metaball 融球片段。
 */
export const WGSL_METABALL_SDF_SNIPPET = /* wgsl */ `
struct MetaballUbo {
  spheres: array<vec4<f32>, 32>,
  metaParams: vec4<f32>, // x=count, y=smoothK, z=cellGlow, w=unused
};

fn sminPoly(a: f32, b: f32, k: f32) -> f32 {
  let h = clamp(0.5 + 0.5 * (b - a) / max(k, 1e-4), 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}
`;

function sminPolyCpu(a, b, k) {
  const kk = Math.max(1e-4, k);
  const h = Math.max(0, Math.min(1, 0.5 + (0.5 * (b - a)) / kk));
  return b * (1 - h) + a * h - kk * h * (1 - h);
}

/**
 * 创建统一柔体融球 + PBF 局部液滴 + Shape-Matched 轻型碎块系统（共享单 XPBD 求解器天然双向耦合）。
 */
export function createSoftBodyMetaballSystem({
  maxParticles = 512,
  groundY = 0,
  smoothK = 0.24,
  forceFieldSystem = null,
} = {}) {
  const solver = createXpbdParticleSolver({
    maxParticles,
    substeps: 3,
    gravity: [0, -9.81, 0],
    groundY,
    enableParticleCollisions: true,
    cellSize: 0.42,
  });

  if (forceFieldSystem) {
    forceFieldSystem.bindParticleSolver(solver);
  }

  // 预分配 ProxyVolumeBase 盒体与 Metaball 32 球 UBO 缓冲（4 轮复位显存严格 +0/+0）
  const proxyBoxGeometry = buildProxyBoxGeometry();
  const metaballUbo = new Float32Array(MAX_METABALL_SPHERES * 4);
  const stickyCellIndices = [];
  const fluidIndices = [];
  const debrisClusters = [];
  let nextPhaseId = 200;

  solver.configureFluidGroup(10, {
    restDensity: 12.0,
    smoothingRadius: 0.42,
    compliance: 0.002,
    surfaceTension: 0.0015,
  });

  /**
   * 生成死亡粘结细胞柔体簇（带可断裂与近距自愈粘结键）。
   */
  function spawnStickyCellCluster({
    center = [0, 1.2, 0],
    count = 14,
    cellRadius = 0.22,
    clusterRadius = 0.55,
    breakStrain = 1.65,
    healRadius = 0.62,
    compliance = 0.0015,
  } = {}) {
    const startIdx = solver.particleCount;
    const created = [];
    const safeCount = Math.max(4, Math.min(MAX_METABALL_SPHERES - stickyCellIndices.length, Math.floor(count)));
    const phaseId = nextPhaseId++;

    // 黄金螺旋球面分布生成有机细胞团
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < safeCount; i += 1) {
      const yNorm = 1 - (i / Math.max(1, safeCount - 1)) * 2;
      const rRing = Math.sqrt(Math.max(0, 1 - yNorm * yNorm));
      const theta = golden * i;
      const shell = i === 0 ? 0.0 : clusterRadius * (0.65 + 0.35 * ((i % 3) / 2));
      const idx = solver.addParticle({
        x: center[0] + Math.cos(theta) * rRing * shell,
        y: center[1] + yNorm * shell * 0.85,
        z: center[2] + Math.sin(theta) * rRing * shell,
        mass: 1.0,
        radius: cellRadius,
        damping: 0.22,
        phaseId,
        groupId: 20,
        flags: XPBD_PARTICLE_FLAGS.STICKY_CELL,
      });
      stickyCellIndices.push(idx);
      created.push(idx);
    }

    // 近邻全连通可断裂自愈粘结键
    for (let a = 0; a < created.length; a += 1) {
      for (let b = a + 1; b < created.length; b += 1) {
        const pA = solver.getParticlePosition(created[a]);
        const pB = solver.getParticlePosition(created[b]);
        const dist = Math.hypot(pA[0] - pB[0], pA[1] - pB[1], pA[2] - pB[2]);
        if (dist <= clusterRadius * 1.35) {
          solver.addAdhesionBond(created[a], created[b], dist, {
            compliance,
            breakStrain,
            healRadius: Math.max(healRadius, dist * 1.15),
          });
        }
      }
    }

    return { startIdx, indices: created, phaseId };
  }

  /**
   * 对粘结细胞施加受击/死亡撕裂冲量（拉断粘结键飞散，随后靠近可自动自愈聚合）。
   */
  function applyCellImpactTear({
    center = [0, 1.0, 0],
    radius = 2.0,
    impulseStrength = 9.0,
  } = {}) {
    let affected = 0;
    for (let i = 0; i < stickyCellIndices.length; i += 1) {
      const idx = stickyCellIndices[i];
      const p = solver.getParticlePosition(idx);
      const dx = p[0] - center[0];
      const dy = p[1] - center[1];
      const dz = p[2] - center[2];
      const d = Math.hypot(dx, dy, dz);
      if (d <= radius) {
        const falloff = 1 - d / Math.max(0.1, radius);
        const inv = d > 1e-5 ? 1 / d : 0;
        const v = solver.getParticleVelocity(idx);
        const mag = impulseStrength * falloff;
        solver.setParticleVelocity(
          idx,
          v[0] + (d > 1e-5 ? dx * inv : (i % 2 === 0 ? 1 : -1)) * mag,
          v[1] + (Math.abs(dy * inv) + 0.45) * mag,
          v[2] + (d > 1e-5 ? dz * inv : 0.4) * mag
        );
        affected += 1;
      }
    }
    return affected;
  }

  /**
   * 生成 PBF 局部液滴（水团/血浆/酸液）。
   */
  function spawnFluidDroplets({
    center = [0, 1.0, 0],
    count = 24,
    spacing = 0.22,
    radius = 0.12,
  } = {}) {
    const created = [];
    const side = Math.max(2, Math.ceil(Math.cbrt(count)));
    for (let i = 0; i < count; i += 1) {
      const ix = i % side;
      const iy = Math.floor(i / (side * side));
      const iz = Math.floor((i / side) % side);
      const idx = solver.addParticle({
        x: center[0] + (ix - (side - 1) * 0.5) * spacing,
        y: center[1] + iy * spacing,
        z: center[2] + (iz - (side - 1) * 0.5) * spacing,
        mass: 0.85,
        radius,
        damping: 0.1,
        phaseId: 0,
        groupId: 10,
        flags: XPBD_PARTICLE_FLAGS.FLUID,
      });
      fluidIndices.push(idx);
      created.push(idx);
    }
    return created;
  }

  /**
   * 生成 Shape-Matched 轻型刚体碎块（4~8 粒子聚类，与力场/布料/细胞/液滴 100% 双向耦合）。
   */
  function spawnShapeMatchedDebris({
    id = `debris_${debrisClusters.length}`,
    center = [0, 1.4, 0],
    halfSize = 0.28,
    particleRadius = 0.14,
    stiffness = 0.92,
  } = {}) {
    const phaseId = nextPhaseId++;
    const h = Math.max(0.08, halfSize);
    const offsets = [
      [-h, -h, -h], [h, -h, -h], [-h, h, -h], [h, h, -h],
      [-h, -h,  h], [h, -h,  h], [-h, h,  h], [h, h,  h],
    ];
    const indices = [];
    for (let k = 0; k < offsets.length; k += 1) {
      const idx = solver.addParticle({
        x: center[0] + offsets[k][0],
        y: center[1] + offsets[k][1],
        z: center[2] + offsets[k][2],
        mass: 1.5,
        radius: particleRadius,
        damping: 0.08,
        phaseId,
        groupId: 30,
        flags: XPBD_PARTICLE_FLAGS.SHAPE_MATCHED,
      });
      indices.push(idx);
    }
    const cluster = solver.addShapeMatchingCluster(indices, { id, stiffness });
    debrisClusters.push({ id, cluster, indices, phaseId });
    return { id, indices, cluster };
  }

  /**
   * 将当前粘结细胞粒子打包进 32 球 UBO 并计算紧致 ProxyVolumeBase 盒体包围框（WebGL2 1 DrawCall）。
   */
  function packMetaballUbo() {
    const count = Math.min(MAX_METABALL_SPHERES, stickyCellIndices.length);
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const pr = solver.buffers.prevPosRadius;

    for (let i = 0; i < count; i += 1) {
      const idx = stickyCellIndices[i];
      const p = solver.getParticlePosition(idx);
      const r = pr[idx * 4 + 3];
      metaballUbo[i * 4] = p[0];
      metaballUbo[i * 4 + 1] = p[1];
      metaballUbo[i * 4 + 2] = p[2];
      metaballUbo[i * 4 + 3] = r;

      const pad = r + smoothK;
      if (p[0] - pad < minX) minX = p[0] - pad;
      if (p[1] - pad < minY) minY = p[1] - pad;
      if (p[2] - pad < minZ) minZ = p[2] - pad;
      if (p[0] + pad > maxX) maxX = p[0] + pad;
      if (p[1] + pad > maxY) maxY = p[1] + pad;
      if (p[2] + pad > maxZ) maxZ = p[2] + pad;
    }

    if (count === 0) {
      minX = minY = minZ = 0;
      maxX = maxY = maxZ = 0;
    }

    return {
      count,
      smoothK,
      ubo: metaballUbo,
      proxyBoxBounds: {
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
        center: [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5],
        size: [Math.max(0.1, maxX - minX), Math.max(0.1, maxY - minY), Math.max(0.1, maxZ - minZ)],
      },
      proxyBoxGeometry,
      contract: METABALL_RENDER_CONTRACT,
    };
  }

  /**
   * CPU 同源 Smooth-Min SDF Metaball 求值（用于单测验证两细胞融合颈部小于单球距离）。
   */
  function evaluateMetaballSdfCpu(px, py, pz) {
    const count = Math.min(MAX_METABALL_SPHERES, stickyCellIndices.length);
    if (count === 0) return Infinity;
    let d = Infinity;
    for (let i = 0; i < count; i += 1) {
      const sx = metaballUbo[i * 4];
      const sy = metaballUbo[i * 4 + 1];
      const sz = metaballUbo[i * 4 + 2];
      const sr = metaballUbo[i * 4 + 3];
      const sd = Math.hypot(px - sx, py - sy, pz - sz) - sr;
      d = i === 0 ? sd : sminPolyCpu(d, sd, smoothK);
    }
    return d;
  }

  function step(deltaSeconds = 1 / 60) {
    const stepMs = solver.step(deltaSeconds, 3);
    const uboPack = packMetaballUbo();
    return { stepMs, metaballCount: uboPack.count, activeBonds: solver.getActiveAdhesionBondCount() };
  }

  function applyOriginShift(dx, dy, dz) {
    solver.applyOriginShift(dx, dy, dz);
    packMetaballUbo();
  }

  /**
   * 从 8 粒子 Shape-Matched 碎块直接导出世界质心与标准单位四元数 quaternion: [x,y,z,w]（清偿 H2 W2）。
   */
  function getDebrisTransform(clusterIndex = 0) {
    const rec = debrisClusters[clusterIndex];
    if (!rec || rec.indices.length < 8) return null;
    const pts = rec.indices.map((idx) => solver.getParticlePosition(idx));
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < 8; i += 1) { cx += pts[i][0]; cy += pts[i][1]; cz += pts[i][2]; }
    cx *= 0.125; cy *= 0.125; cz *= 0.125;

    // 0:(-,-,-) 1:(+,-,-) 2:(-,+,-) 4:(-,-,+)
    let rx = pts[1][0] - pts[0][0], ry = pts[1][1] - pts[0][1], rz = pts[1][2] - pts[0][2];
    const rl = Math.hypot(rx, ry, rz) || 1; rx /= rl; ry /= rl; rz /= rl;
    let ux = pts[2][0] - pts[0][0], uy = pts[2][1] - pts[0][1], uz = pts[2][2] - pts[0][2];
    // Gram-Schmidt 正交化
    const ru = rx * ux + ry * uy + rz * uz;
    ux -= rx * ru; uy -= ry * ru; uz -= rz * ru;
    const ul = Math.hypot(ux, uy, uz) || 1; ux /= ul; uy /= ul; uz /= ul;
    const fx = ry * uz - rz * uy;
    const fy = rz * ux - rx * uz;
    const fz = rx * uy - ry * ux;

    // 3×3 旋转矩阵 [R, U, F] 转单位四元数 [x, y, z, w]
    const trace = rx + uy + fz;
    let qx = 0, qy = 0, qz = 0, qw = 1;
    if (trace > 0) {
      const s = Math.sqrt(trace + 1.0) * 2;
      qw = 0.25 * s;
      qx = (uz - fy) / s;
      qy = (fx - rz) / s;
      qz = (ry - ux) / s;
    } else if (rx > uy && rx > fz) {
      const s = Math.sqrt(1.0 + rx - uy - fz) * 2;
      qw = (uz - fy) / s;
      qx = 0.25 * s;
      qy = (ux + ry) / s;
      qz = (fx + rz) / s;
    } else if (uy > fz) {
      const s = Math.sqrt(1.0 + uy - rx - fz) * 2;
      qw = (fx - rz) / s;
      qx = (ux + ry) / s;
      qy = 0.25 * s;
      qz = (fy + uz) / s;
    } else {
      const s = Math.sqrt(1.0 + fz - rx - uy) * 2;
      qw = (ry - ux) / s;
      qx = (fx + rz) / s;
      qy = (fy + uz) / s;
      qz = 0.25 * s;
    }
    const ql = Math.hypot(qx, qy, qz, qw) || 1;
    return {
      id: rec.id,
      position: [cx, cy, cz],
      quaternion: [qx / ql, qy / ql, qz / ql, qw / ql],
    };
  }

  function reset() {
    solver.clearParticles();
    stickyCellIndices.length = 0;
    fluidIndices.length = 0;
    debrisClusters.length = 0;
    metaballUbo.fill(0);
  }

  function getMemoryBytes() {
    return solver.getGpuBufferBytes() + metaballUbo.byteLength + proxyBoxGeometry.byteLength;
  }

  function dispose() {
    if (forceFieldSystem) forceFieldSystem.unbindParticleSolver(solver);
  }

  return {
    solver,
    proxyBoxGeometry,
    metaballUbo,
    stickyCellIndices,
    fluidIndices,
    debrisClusters,
    spawnStickyCellCluster,
    applyCellImpactTear,
    spawnFluidDroplets,
    spawnShapeMatchedDebris,
    getDebrisTransform,
    packMetaballUbo,
    evaluateMetaballSdfCpu,
    step,
    applyOriginShift,
    reset,
    getMemoryBytes,
    getDiagnostics() {
      return {
        stickyCellCount: stickyCellIndices.length,
        fluidDropletCount: fluidIndices.length,
        debrisClusterCount: debrisClusters.length,
        memoryBytes: getMemoryBytes(),
        renderContract: METABALL_RENDER_CONTRACT,
        solver: solver.getDiagnostics(),
      };
    },
    dispose,
  };
}
