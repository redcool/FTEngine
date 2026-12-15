// PhysicsDebugDrawer.js — 零 DOM 物理调试线框缓冲生成器（Phase H3 · FTEngine v0.0.1.31）。
// 按 CollisionLayerMatrix 碰撞层输出标准着色线段缓冲（positions + colors，预分配固定 TypedArray，4 轮显存 +0/+0），
// 覆盖静态碰撞、动态体、触发器绿框、力场橙球、13 骨布娃娃（活跃蓝/休眠灰）与弹簧臂 SphereCast 轨迹。

import { COLLISION_LAYERS } from '@ft/common/physics-core/PhysicsCoreContracts.js';
import { RAGDOLL_STATES, STANDARD_13_BONE_TOPOLOGY } from './RagdollController.js';

export const PHYSICS_DEBUG_LAYER_COLORS = Object.freeze({
  STATIC_WORLD: Object.freeze([0.32, 0.72, 0.96]),     // 静态碰撞：青蓝
  DYNAMIC_BODY: Object.freeze([0.96, 0.82, 0.24]),     // 动态体：亮黄
  SLEEPING_BODY: Object.freeze([0.52, 0.58, 0.66]),    // 休眠体：中性灰
  TRIGGER: Object.freeze([0.18, 0.92, 0.48]),          // 触发器：翠绿
  FORCE_FIELD: Object.freeze([1.00, 0.52, 0.16]),      // 力场：琥珀橙
  RAGDOLL_ACTIVE: Object.freeze([0.98, 0.34, 0.52]),   // 活跃布娃娃：品红
  RAGDOLL_SLEEPING: Object.freeze([0.54, 0.60, 0.68]), // 休眠烘焙布娃娃：冷静灰
  SPRING_ARM: Object.freeze([0.22, 0.98, 0.92]),       // 弹簧臂轨迹：电青
  JOINT: Object.freeze([0.82, 0.48, 1.00]),            // 关节约束：紫罗兰
});

const BONE_INDEX_BY_ID = new Map(STANDARD_13_BONE_TOPOLOGY.map((b, i) => [b.id, i]));

/**
 * 创建零 DOM、零每帧堆分配的物理调试线框导出器。
 */
export function createPhysicsDebugDrawer({ maxSegments = 4096 } = {}) {
  const capSegments = Math.max(256, Math.floor(maxSegments));
  const positions = new Float32Array(capSegments * 6); // 每线段 2 顶点 × 3 floats
  const colors = new Float32Array(capSegments * 6);    // 每线段 2 顶点 × 3 floats
  let segmentCount = 0;

  const categoryCounts = {
    staticColliders: 0,
    dynamicBodies: 0,
    triggers: 0,
    forceFields: 0,
    ragdolls: 0,
    springArms: 0,
    joints: 0,
  };

  function clear() {
    segmentCount = 0;
    for (const k of Object.keys(categoryCounts)) categoryCounts[k] = 0;
  }

  function pushSegment(ax, ay, az, bx, by, bz, rgb) {
    if (segmentCount >= capSegments) return false;
    const o = segmentCount * 6;
    positions[o] = ax; positions[o + 1] = ay; positions[o + 2] = az;
    positions[o + 3] = bx; positions[o + 4] = by; positions[o + 5] = bz;
    colors[o] = rgb[0]; colors[o + 1] = rgb[1]; colors[o + 2] = rgb[2];
    colors[o + 3] = rgb[0]; colors[o + 4] = rgb[1]; colors[o + 5] = rgb[2];
    segmentCount += 1;
    return true;
  }

  function drawAabb(min, max, rgb) {
    const x0 = min[0], y0 = min[1], z0 = min[2];
    const x1 = max[0], y1 = max[1], z1 = max[2];
    pushSegment(x0, y0, z0, x1, y0, z0, rgb);
    pushSegment(x1, y0, z0, x1, y0, z1, rgb);
    pushSegment(x1, y0, z1, x0, y0, z1, rgb);
    pushSegment(x0, y0, z1, x0, y0, z0, rgb);
    pushSegment(x0, y1, z0, x1, y1, z0, rgb);
    pushSegment(x1, y1, z0, x1, y1, z1, rgb);
    pushSegment(x1, y1, z1, x0, y1, z1, rgb);
    pushSegment(x0, y1, z1, x0, y1, z0, rgb);
    pushSegment(x0, y0, z0, x0, y1, z0, rgb);
    pushSegment(x1, y0, z0, x1, y1, z0, rgb);
    pushSegment(x1, y0, z1, x1, y1, z1, rgb);
    pushSegment(x0, y0, z1, x0, y1, z1, rgb);
  }

  function drawWireSphere(center, radius, rgb, ringSteps = 16) {
    const cx = center[0], cy = center[1], cz = center[2];
    const r = Math.max(0.02, radius);
    const n = Math.max(8, ringSteps);
    for (let i = 0; i < n; i += 1) {
      const a0 = (i / n) * Math.PI * 2;
      const a1 = ((i + 1) / n) * Math.PI * 2;
      const c0 = Math.cos(a0) * r, s0 = Math.sin(a0) * r;
      const c1 = Math.cos(a1) * r, s1 = Math.sin(a1) * r;
      pushSegment(cx + c0, cy, cz + s0, cx + c1, cy, cz + s1, rgb); // XZ
      pushSegment(cx + c0, cy + s0, cz, cx + c1, cy + s1, cz, rgb); // XY
      pushSegment(cx, cy + c0, cz + s0, cx, cy + c1, cz + s1, rgb); // YZ
    }
  }

  function colorForLayerMask(mask = COLLISION_LAYERS.STATIC_WORLD) {
    if ((mask & COLLISION_LAYERS.TRIGGER) !== 0) return PHYSICS_DEBUG_LAYER_COLORS.TRIGGER;
    if ((mask & COLLISION_LAYERS.RAGDOLL) !== 0) return PHYSICS_DEBUG_LAYER_COLORS.RAGDOLL_ACTIVE;
    if ((mask & (COLLISION_LAYERS.CHARACTER | COLLISION_LAYERS.DYNAMIC_PROP)) !== 0) {
      return PHYSICS_DEBUG_LAYER_COLORS.DYNAMIC_BODY;
    }
    return PHYSICS_DEBUG_LAYER_COLORS.STATIC_WORLD;
  }

  /**
   * 一次采集多个物理模块线框，输出共享预分配视图（零堆分配）。
   */
  function collect({
    staticAabbs = [],
    dynamicBodies = [],
    triggerManager = null,
    forceFieldSystem = null,
    ragdollController = null,
    jointSystem = null,
    springArmSamples = [],
    toggles = {},
  } = {}) {
    clear();
    const showStatic = toggles.staticColliders !== false;
    const showDynamic = toggles.dynamicBodies !== false;
    const showTriggers = toggles.triggers !== false;
    const showFields = toggles.forceFields !== false;
    const showRagdolls = toggles.ragdolls !== false;
    const showSpringArms = toggles.springArms !== false;
    const showJoints = toggles.joints !== false;

    if (showStatic) {
      for (let i = 0; i < staticAabbs.length; i += 1) {
        const item = staticAabbs[i];
        drawAabb(item.min, item.max, colorForLayerMask(item.layerMask ?? COLLISION_LAYERS.STATIC_WORLD));
        categoryCounts.staticColliders += 1;
      }
    }

    if (showDynamic) {
      for (let i = 0; i < dynamicBodies.length; i += 1) {
        const b = dynamicBodies[i];
        const col = b.sleeping ? PHYSICS_DEBUG_LAYER_COLORS.SLEEPING_BODY : PHYSICS_DEBUG_LAYER_COLORS.DYNAMIC_BODY;
        drawWireSphere(b.position, b.radius || 0.35, col, 12);
        categoryCounts.dynamicBodies += 1;
      }
    }

    if (showTriggers && triggerManager) {
      const vols = triggerManager.listVolumes();
      for (let i = 0; i < vols.length; i += 1) {
        const v = vols[i];
        const col = PHYSICS_DEBUG_LAYER_COLORS.TRIGGER;
        if (v.shape === 'sphere') {
          drawWireSphere(v.position, v.radius, col, 16);
        } else {
          drawAabb(
            [v.position[0] - v.halfExtents[0], v.position[1] - v.halfExtents[1], v.position[2] - v.halfExtents[2]],
            [v.position[0] + v.halfExtents[0], v.position[1] + v.halfExtents[1], v.position[2] + v.halfExtents[2]],
            col
          );
        }
        categoryCounts.triggers += 1;
      }
    }

    if (showFields && forceFieldSystem) {
      const fields = forceFieldSystem.listFields();
      for (let i = 0; i < fields.length; i += 1) {
        const f = fields[i];
        if (f.shape !== 'global') {
          drawWireSphere(f.position, Math.min(8.0, f.radius || 2.0), PHYSICS_DEBUG_LAYER_COLORS.FORCE_FIELD, 16);
          categoryCounts.forceFields += 1;
        }
      }
    }

    if (showRagdolls && ragdollController) {
      const rds = ragdollController.listRagdolls();
      for (let r = 0; r < rds.length; r += 1) {
        const rd = rds[r];
        const col = rd.state === RAGDOLL_STATES.SLEEPING_BAKED
          ? PHYSICS_DEBUG_LAYER_COLORS.RAGDOLL_SLEEPING
          : PHYSICS_DEBUG_LAYER_COLORS.RAGDOLL_ACTIVE;
        const cap = rd.packedCapsules;
        for (let b = 0; b < STANDARD_13_BONE_TOPOLOGY.length; b += 1) {
          const spec = STANDARD_13_BONE_TOPOLOGY[b];
          const pIdx = spec.parent ? BONE_INDEX_BY_ID.get(spec.parent) : -1;
          if (pIdx >= 0) {
            pushSegment(
              cap[pIdx * 4], cap[pIdx * 4 + 1], cap[pIdx * 4 + 2],
              cap[b * 4], cap[b * 4 + 1], cap[b * 4 + 2],
              col
            );
          }
        }
        categoryCounts.ragdolls += 1;
      }
    }

    if (showJoints && jointSystem) {
      const js = jointSystem.listJoints();
      for (let i = 0; i < js.length; i += 1) {
        const j = js[i];
        if (j.broken) continue;
        const a = jointSystem.getBody(j.bodyA);
        const b = jointSystem.getBody(j.bodyB);
        if (a && b) {
          pushSegment(a.position[0], a.position[1], a.position[2], b.position[0], b.position[1], b.position[2], PHYSICS_DEBUG_LAYER_COLORS.JOINT);
          categoryCounts.joints += 1;
        }
      }
    }

    if (showSpringArms) {
      for (let i = 0; i < springArmSamples.length; i += 1) {
        const s = springArmSamples[i];
        pushSegment(s.pivot[0], s.pivot[1], s.pivot[2], s.camera[0], s.camera[1], s.camera[2], PHYSICS_DEBUG_LAYER_COLORS.SPRING_ARM);
        drawWireSphere(s.camera, s.probeRadius || 0.25, PHYSICS_DEBUG_LAYER_COLORS.SPRING_ARM, 10);
        categoryCounts.springArms += 1;
      }
    }

    return {
      segmentCount,
      vertexCount: segmentCount * 2,
      positionsSubarray: positions.subarray(0, segmentCount * 6),
      colorsSubarray: colors.subarray(0, segmentCount * 6),
      categoryCounts: { ...categoryCounts },
    };
  }

  function getMemoryBytes() {
    return positions.byteLength + colors.byteLength;
  }

  function getDiagnostics() {
    return {
      capSegments,
      segmentCount,
      memoryBytes: getMemoryBytes(),
      categoryCounts: { ...categoryCounts },
    };
  }

  return {
    positions,
    colors,
    clear,
    pushSegment,
    drawAabb,
    drawWireSphere,
    colorForLayerMask,
    collect,
    getMemoryBytes,
    getDiagnostics,
  };
}
