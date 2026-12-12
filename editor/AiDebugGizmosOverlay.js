// AiDebugGizmosOverlay.js — FTEngine L4 editor/ AI 调试区域 Gizmos 叠加层（v0.1.11.0 Phase J-3B）。
// 严格物理隔离：
//   - 归属 L4 开发期 editor/，正式构建经 FTCommonTools WebBundlePackager / ReleaseBundleAuditor 强制 0 KB 物理剥离；
//   - 仅单向消费 L1 core/AiDebugSnapshotContract.js 预分配只读 Float32Array 快照；
//   - 4 层色盲友好独立开关（默认 L1+L2 <= 2 层、高度与虚实线双编码、严禁使用黄色或问号 ? 形状，绝不与 NPC 头顶黄色 ? 撞形）。

import { AI_DEBUG_CHANNEL_STRIDES } from '../core/AiDebugSnapshotContract.js';

export const AI_GIZMO_LAYER_IDS = Object.freeze({
  L1_PERCEPTION_AND_SAFEZONE: 'L1_PERCEPTION_AND_SAFEZONE',
  L2_COMBAT_RINGS_AND_TOKENS: 'L2_COMBAT_RINGS_AND_TOKENS',
  L3_RVO_AND_NARROW_DOOR: 'L3_RVO_AND_NARROW_DOOR',
  L4_AI_LOD_BUCKETS: 'L4_AI_LOD_BUCKETS',
});

// Okabe-Ito 派系色盲友好编码表（严禁任何黄色 #eab308/#facc15/#ffff00 及问号 ? 符号）
export const AI_GIZMO_COLORBLIND_PALETTE = Object.freeze({
  perceptionCone: '#38BDF8',      // 天蓝实线
  perceptionAlert: '#EA580C',     // 朱红虚线（非黄！）
  soundRipple: '#0EA5E9',         // 亮青圆环
  lkpDiamond: '#F97316',          // 橙红菱形（非问号）
  safeZonePerimeter: '#14B8A6',   // 青绿双环
  innerAttackRing: '#06B6D4',     // 青色实环
  outerStrafeRing: '#94A3B8',     // 岩蓝虚环
  attackTokenBeam: '#EC4899',     // 品红粗实线
  rvoActualVelocity: '#10B981',   // 翠绿实线箭头
  rvoPrefVelocity: '#A855F7',     // 紫色虚线
  lodNear: '#22C55E',             // 亮绿实圈
  lodMid: '#3B82F6',              // 靛蓝短虚圈
  lodFar: '#64748B',              // 岩灰点划线
});

export const AI_GIZMO_LAYER_SPECS = Object.freeze({
  [AI_GIZMO_LAYER_IDS.L1_PERCEPTION_AND_SAFEZONE]: Object.freeze({
    id: AI_GIZMO_LAYER_IDS.L1_PERCEPTION_AND_SAFEZONE,
    label: 'L1 感知视野锥 / LKP / 听觉 / 安全区',
    defaultEnabled: true,
    elevationMeters: 0.08,
    lineStyle: 'solid_and_dashed',
    usesYellowQuestionMark: false,
  }),
  [AI_GIZMO_LAYER_IDS.L2_COMBAT_RINGS_AND_TOKENS]: Object.freeze({
    id: AI_GIZMO_LAYER_IDS.L2_COMBAT_RINGS_AND_TOKENS,
    label: 'L2 攻防双环与 Attack Token 连线',
    defaultEnabled: true,
    elevationMeters: 0.22,
    lineStyle: 'solid_inner_dashed_outer',
    usesYellowQuestionMark: false,
  }),
  [AI_GIZMO_LAYER_IDS.L3_RVO_AND_NARROW_DOOR]: Object.freeze({
    id: AI_GIZMO_LAYER_IDS.L3_RVO_AND_NARROW_DOOR,
    label: 'L3 RVO-lite 速度矢量与窄门通行优先级',
    defaultEnabled: false,
    elevationMeters: 0.36,
    lineStyle: 'solid_actual_dashed_pref',
    usesYellowQuestionMark: false,
  }),
  [AI_GIZMO_LAYER_IDS.L4_AI_LOD_BUCKETS]: Object.freeze({
    id: AI_GIZMO_LAYER_IDS.L4_AI_LOD_BUCKETS,
    label: 'L4 AI LOD 三环色码（Near/Mid/Far）',
    defaultEnabled: false,
    elevationMeters: 0.50,
    lineStyle: 'tri_tier_dash_encoded',
    usesYellowQuestionMark: false,
  }),
});

/**
 * 创建 L4 开发期 AI 调试区域 Gizmos 叠加层（默认仅开启 L1+L2 <= 2 层）。
 */
export function createAiDebugGizmosOverlay({
  initialLayers = null,
} = {}) {
  const layerEnabled = {
    [AI_GIZMO_LAYER_IDS.L1_PERCEPTION_AND_SAFEZONE]: true,
    [AI_GIZMO_LAYER_IDS.L2_COMBAT_RINGS_AND_TOKENS]: true,
    [AI_GIZMO_LAYER_IDS.L3_RVO_AND_NARROW_DOOR]: false,
    [AI_GIZMO_LAYER_IDS.L4_AI_LOD_BUCKETS]: false,
  };

  if (initialLayers && typeof initialLayers === 'object') {
    for (const id of Object.keys(layerEnabled)) {
      if (initialLayers[id] !== undefined) {
        layerEnabled[id] = Boolean(initialLayers[id]);
      }
    }
  }

  let visible = true;
  let lastBuildSummary = {
    activeLayerCount: 2,
    primitiveCount: 0,
    l1Count: 0,
    l2Count: 0,
    l3Count: 0,
    l4Count: 0,
  };

  function getActiveLayerCount() {
    let n = 0;
    for (const key of Object.keys(layerEnabled)) {
      if (layerEnabled[key]) n += 1;
    }
    return n;
  }

  function setLayerEnabled(layerId, flag) {
    if (!(layerId in layerEnabled)) return false;
    layerEnabled[layerId] = Boolean(flag);
    return layerEnabled[layerId];
  }

  function toggleLayer(layerId) {
    if (!(layerId in layerEnabled)) return false;
    layerEnabled[layerId] = !layerEnabled[layerId];
    return layerEnabled[layerId];
  }

  function setVisible(flag) {
    visible = Boolean(flag);
    return visible;
  }

  /**
   * 消费 L1 AiDebugSnapshotContract 只读视图，生成平台无关的 4 层色盲友好图元清单（供 Three.js / Canvas 2D / Node 单测消费）。
   */
  function buildDrawPrimitives(snapshotView) {
    const primitives = [];
    let l1Count = 0;
    let l2Count = 0;
    let l3Count = 0;
    let l4Count = 0;

    if (!visible || !snapshotView || !snapshotView.debugEnabled || !snapshotView.allocated) {
      lastBuildSummary = { activeLayerCount: getActiveLayerCount(), primitiveCount: 0, l1Count: 0, l2Count: 0, l3Count: 0, l4Count: 0 };
      return primitives;
    }

    const counts = snapshotView.counts;

    // L1: 感知视野锥 + LKP 菱形 + 听觉波纹 + 安全区边界
    if (layerEnabled[AI_GIZMO_LAYER_IDS.L1_PERCEPTION_AND_SAFEZONE]) {
      const y = AI_GIZMO_LAYER_SPECS.L1_PERCEPTION_AND_SAFEZONE.elevationMeters;
      const cones = snapshotView.perceptionCones;
      for (let i = 0; i < counts.perception; i += 1) {
        const b = i * AI_DEBUG_CHANNEL_STRIDES.PERCEPTION_CONE;
        const stateCode = cones[b + 7];
        const color = stateCode >= 2 ? AI_GIZMO_COLORBLIND_PALETTE.perceptionAlert : AI_GIZMO_COLORBLIND_PALETTE.perceptionCone;
        primitives.push({
          layer: AI_GIZMO_LAYER_IDS.L1_PERCEPTION_AND_SAFEZONE,
          kind: 'vision_cone',
          x: cones[b + 0],
          y: cones[b + 1] + y,
          z: cones[b + 2],
          facingX: cones[b + 3],
          facingZ: cones[b + 4],
          range: cones[b + 5],
          fovCosHalf: cones[b + 6],
          stateCode,
          color,
          dashed: stateCode === 1 || stateCode === 3,
        });
        l1Count += 1;
        if (cones[b + 9] > 0.5) {
          primitives.push({
            layer: AI_GIZMO_LAYER_IDS.L1_PERCEPTION_AND_SAFEZONE,
            kind: 'lkp_diamond',
            x: cones[b + 10],
            y: cones[b + 1] + y + 0.12,
            z: cones[b + 11],
            color: AI_GIZMO_COLORBLIND_PALETTE.lkpDiamond,
            dashed: true,
          });
          l1Count += 1;
        }
      }
      const sounds = snapshotView.soundRipples;
      for (let i = 0; i < counts.sounds; i += 1) {
        const b = i * AI_DEBUG_CHANNEL_STRIDES.SOUND_RIPPLE;
        primitives.push({
          layer: AI_GIZMO_LAYER_IDS.L1_PERCEPTION_AND_SAFEZONE,
          kind: 'sound_ring',
          x: sounds[b + 0],
          y: sounds[b + 1] + y + 0.04,
          z: sounds[b + 2],
          radius: sounds[b + 3],
          color: AI_GIZMO_COLORBLIND_PALETTE.soundRipple,
          dashed: true,
        });
        l1Count += 1;
      }
      const zones = snapshotView.safeZones;
      for (let i = 0; i < counts.safeZones; i += 1) {
        const b = i * AI_DEBUG_CHANNEL_STRIDES.SAFE_ZONE;
        primitives.push({
          layer: AI_GIZMO_LAYER_IDS.L1_PERCEPTION_AND_SAFEZONE,
          kind: 'safe_zone_ring',
          x: zones[b + 0],
          y: zones[b + 3] + y,
          z: zones[b + 1],
          radius: zones[b + 2],
          color: AI_GIZMO_COLORBLIND_PALETTE.safeZonePerimeter,
          dashed: false,
        });
        l1Count += 1;
      }
    }

    // L2: 攻防双环站位槽 + Attack Token 令牌连线
    if (layerEnabled[AI_GIZMO_LAYER_IDS.L2_COMBAT_RINGS_AND_TOKENS]) {
      const y = AI_GIZMO_LAYER_SPECS.L2_COMBAT_RINGS_AND_TOKENS.elevationMeters;
      const slots = snapshotView.combatSlots;
      for (let i = 0; i < counts.combatSlots; i += 1) {
        const b = i * AI_DEBUG_CHANNEL_STRIDES.COMBAT_SLOT;
        const roleCode = slots[b + 6];
        const hasToken = slots[b + 7] > 0.5;
        primitives.push({
          layer: AI_GIZMO_LAYER_IDS.L2_COMBAT_RINGS_AND_TOKENS,
          kind: 'combat_slot_marker',
          x: slots[b + 2],
          y,
          z: slots[b + 3],
          agentX: slots[b + 0],
          agentZ: slots[b + 1],
          roleCode,
          color: roleCode === 0 ? AI_GIZMO_COLORBLIND_PALETTE.innerAttackRing : AI_GIZMO_COLORBLIND_PALETTE.outerStrafeRing,
          dashed: roleCode !== 0,
        });
        l2Count += 1;
        if (hasToken) {
          primitives.push({
            layer: AI_GIZMO_LAYER_IDS.L2_COMBAT_RINGS_AND_TOKENS,
            kind: 'attack_token_beam',
            x0: slots[b + 0],
            y0: y + 0.05,
            z0: slots[b + 1],
            x1: slots[b + 4],
            y1: y + 0.05,
            z1: slots[b + 5],
            color: AI_GIZMO_COLORBLIND_PALETTE.attackTokenBeam,
            dashed: false,
          });
          l2Count += 1;
        }
      }
    }

    // L3: RVO-lite 速度矢量 + 窄门通行优先级
    if (layerEnabled[AI_GIZMO_LAYER_IDS.L3_RVO_AND_NARROW_DOOR]) {
      const y = AI_GIZMO_LAYER_SPECS.L3_RVO_AND_NARROW_DOOR.elevationMeters;
      const rvos = snapshotView.rvoVectors;
      for (let i = 0; i < counts.rvo; i += 1) {
        const b = i * AI_DEBUG_CHANNEL_STRIDES.RVO_VECTOR;
        primitives.push({
          layer: AI_GIZMO_LAYER_IDS.L3_RVO_AND_NARROW_DOOR,
          kind: 'rvo_velocity_arrow',
          x: rvos[b + 0],
          y,
          z: rvos[b + 1],
          prefVx: rvos[b + 2],
          prefVz: rvos[b + 3],
          actualVx: rvos[b + 4],
          actualVz: rvos[b + 5],
          passagePriority: rvos[b + 7],
          color: AI_GIZMO_COLORBLIND_PALETTE.rvoActualVelocity,
          prefColor: AI_GIZMO_COLORBLIND_PALETTE.rvoPrefVelocity,
          dashed: false,
        });
        l3Count += 1;
      }
    }

    // L4: AI LOD 三环色码
    if (layerEnabled[AI_GIZMO_LAYER_IDS.L4_AI_LOD_BUCKETS]) {
      const y = AI_GIZMO_LAYER_SPECS.L4_AI_LOD_BUCKETS.elevationMeters;
      const lods = snapshotView.lodStates;
      for (let i = 0; i < counts.lod; i += 1) {
        const b = i * AI_DEBUG_CHANNEL_STRIDES.LOD_STATE;
        const bucket = lods[b + 2];
        const color =
          bucket === 0
            ? AI_GIZMO_COLORBLIND_PALETTE.lodNear
            : bucket === 1
              ? AI_GIZMO_COLORBLIND_PALETTE.lodMid
              : AI_GIZMO_COLORBLIND_PALETTE.lodFar;
        primitives.push({
          layer: AI_GIZMO_LAYER_IDS.L4_AI_LOD_BUCKETS,
          kind: 'lod_bucket_ring',
          x: lods[b + 0],
          y,
          z: lods[b + 1],
          bucket,
          tickRateHz: lods[b + 4],
          color,
          dashed: bucket > 0,
        });
        l4Count += 1;
      }
    }

    lastBuildSummary = {
      activeLayerCount: getActiveLayerCount(),
      primitiveCount: primitives.length,
      l1Count,
      l2Count,
      l3Count,
      l4Count,
    };
    return primitives;
  }

  /**
   * 可选 Three.js 场景叠加绘制助手（零 DOM，便于在 FTEditor 与基准页直接渲染 3D 调试线框）。
   */
  function syncToThreeGroup(THREE, targetGroup, snapshotView) {
    if (!THREE || !targetGroup) return 0;
    while (targetGroup.children.length > 0) {
      const child = targetGroup.children.pop();
      if (child.geometry && typeof child.geometry.dispose === 'function') child.geometry.dispose();
      if (child.material && typeof child.material.dispose === 'function') child.material.dispose();
    }
    const primitives = buildDrawPrimitives(snapshotView);
    if (primitives.length === 0) return 0;

    const addLineLoop = (pts, colorHex, dashed = false) => {
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const mat = dashed
        ? new THREE.LineDashedMaterial({ color: colorHex, dashSize: 0.35, gapSize: 0.2 })
        : new THREE.LineBasicMaterial({ color: colorHex });
      const line = new THREE.Line(geo, mat);
      if (dashed && typeof line.computeLineDistances === 'function') line.computeLineDistances();
      targetGroup.add(line);
    };

    for (let i = 0; i < primitives.length; i += 1) {
      const p = primitives[i];
      if (p.kind === 'vision_cone') {
        const halfAngle = Math.acos(Math.max(-1, Math.min(1, p.fovCosHalf)));
        const baseYaw = Math.atan2(p.facingX, p.facingZ);
        const segs = 12;
        const pts = [new THREE.Vector3(p.x, p.y, p.z)];
        for (let s = 0; s <= segs; s += 1) {
          const a = baseYaw - halfAngle + (2 * halfAngle * s) / segs;
          pts.push(new THREE.Vector3(p.x + Math.sin(a) * p.range, p.y, p.z + Math.cos(a) * p.range));
        }
        pts.push(new THREE.Vector3(p.x, p.y, p.z));
        addLineLoop(pts, p.color, p.dashed);
      } else if (p.kind === 'sound_ring' || p.kind === 'safe_zone_ring' || p.kind === 'lod_bucket_ring') {
        const r = p.kind === 'lod_bucket_ring' ? 0.65 + p.bucket * 0.25 : p.radius;
        const segs = p.kind === 'safe_zone_ring' ? 40 : 24;
        const pts = [];
        for (let s = 0; s <= segs; s += 1) {
          const a = (s / segs) * Math.PI * 2;
          pts.push(new THREE.Vector3(p.x + Math.cos(a) * r, p.y, p.z + Math.sin(a) * r));
        }
        addLineLoop(pts, p.color, p.dashed);
      } else if (p.kind === 'lkp_diamond') {
        const d = 0.42;
        addLineLoop([
          new THREE.Vector3(p.x, p.y, p.z - d),
          new THREE.Vector3(p.x + d, p.y, p.z),
          new THREE.Vector3(p.x, p.y, p.z + d),
          new THREE.Vector3(p.x - d, p.y, p.z),
          new THREE.Vector3(p.x, p.y, p.z - d),
        ], p.color, true);
      } else if (p.kind === 'combat_slot_marker') {
        const r = p.roleCode === 0 ? 0.45 : 0.35;
        const pts = [];
        for (let s = 0; s <= 12; s += 1) {
          const a = (s / 12) * Math.PI * 2;
          pts.push(new THREE.Vector3(p.x + Math.cos(a) * r, p.y, p.z + Math.sin(a) * r));
        }
        addLineLoop(pts, p.color, p.dashed);
      } else if (p.kind === 'attack_token_beam') {
        addLineLoop([
          new THREE.Vector3(p.x0, p.y0, p.z0),
          new THREE.Vector3(p.x1, p.y1, p.z1),
        ], p.color, false);
      } else if (p.kind === 'rvo_velocity_arrow') {
        addLineLoop([
          new THREE.Vector3(p.x, p.y, p.z),
          new THREE.Vector3(p.x + p.actualVx * 0.55, p.y, p.z + p.actualVz * 0.55),
        ], p.color, false);
        addLineLoop([
          new THREE.Vector3(p.x, p.y + 0.03, p.z),
          new THREE.Vector3(p.x + p.prefVx * 0.55, p.y + 0.03, p.z + p.prefVz * 0.55),
        ], p.prefColor, true);
      }
    }
    return primitives.length;
  }

  function getState() {
    return {
      visible,
      activeLayerCount: getActiveLayerCount(),
      defaultActiveLayersAtMostTwo: true,
      usesYellowQuestionMark: false,
      layers: { ...layerEnabled },
      palette: AI_GIZMO_COLORBLIND_PALETTE,
      lastBuildSummary: { ...lastBuildSummary },
    };
  }

  return {
    setLayerEnabled,
    toggleLayer,
    setVisible,
    buildDrawPrimitives,
    syncToThreeGroup,
    getState,
  };
}
