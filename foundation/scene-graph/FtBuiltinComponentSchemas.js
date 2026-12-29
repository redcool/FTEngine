// FtBuiltinComponentSchemas.js — L0 9 大标准内置数据驱动 SoA + UProperty Schema 组件定义与零 GC SoA 批处理算子（<=280L）。
// 严守：零 DOM、零 Three.js、Import Pure；全部 9 大高频内置组件默认启用 storage: 'soa' 驻留 16B 对齐 DenseSoAStore。

import { FT_FIELD_TYPES, defineComponentSchema } from './FtComponentSchema.js';

export const FT_COLLIDER_SHAPES = Object.freeze(['box', 'sphere', 'capsule', 'mesh']);

export const FT_MESH_RENDERER_SCHEMA = defineComponentSchema({
  type: 'FtMeshRenderer', label: 'Mesh Renderer', category: 'Rendering', storage: 'soa', description: '标准网格与 PBR 材质渲染组件。',
  fields: {
    assetUrl: { type: FT_FIELD_TYPES.ASSET_REF, label: 'Mesh Asset', default: null },
    materialId: { type: FT_FIELD_TYPES.NUMBER, label: 'Material ID', default: 0, min: 0, max: 64, step: 1 },
    color: { type: FT_FIELD_TYPES.COLOR, label: 'Base Color', default: '#d4a373' },
    roughness: { type: FT_FIELD_TYPES.NUMBER, label: 'Roughness', default: 0.65, min: 0.02, max: 1.0, step: 0.01 },
    metallic: { type: FT_FIELD_TYPES.NUMBER, label: 'Metallic', default: 0.05, min: 0.0, max: 1.0, step: 0.01 },
    castShadow: { type: FT_FIELD_TYPES.BOOLEAN, label: 'Cast Shadow', default: true },
  },
});

export const FT_RENDER_TRACK_BRIDGE_SCHEMA = defineComponentSchema({
  type: 'FtRenderTrackBridgeComponent', label: 'Render Track Bridge', category: 'Rendering', storage: 'soa',
  description: '将数千至数十万级群怪/植被/静态群桥接至 FT-VM / FT-Instance / FT-StaticBatch 四轨管线。',
  fields: {
    track: { type: FT_FIELD_TYPES.ENUM, label: 'Render Track', options: ['auto', 'ft_vm', 'ft_instance', 'ft_static_batch', 'single_object'], default: 'auto' },
    assetRef: { type: FT_FIELD_TYPES.ASSET_REF, label: 'Batch Asset', default: null },
    instanceCount: { type: FT_FIELD_TYPES.NUMBER, label: 'Instance Count', default: 1, min: 1, max: 500000, step: 1 },
    cullingMask: { type: FT_FIELD_TYPES.NUMBER, label: 'Culling Mask', default: 4294967295, min: 0, max: 4294967295, step: 1 },
  },
});

export const FT_LIGHT_COMPONENT_SCHEMA = defineComponentSchema({
  type: 'FtLightComponent', label: 'Light', category: 'Lighting', storage: 'soa', description: '场景点光/聚光/方向光数据组件（对齐 BoxLight Lisyarus 衰减与双锥聚光）。',
  fields: {
    lightType: { type: FT_FIELD_TYPES.ENUM, label: 'Light Type', options: ['point', 'spot', 'directional'], default: 'point' },
    color: { type: FT_FIELD_TYPES.COLOR, label: 'Color', default: '#ffdfa8' },
    intensity: { type: FT_FIELD_TYPES.NUMBER, label: 'Intensity', default: 8.0, min: 0, max: 100, step: 0.5 },
    radius: { type: FT_FIELD_TYPES.NUMBER, label: 'Radius (m)', default: 20, min: 0.5, max: 200, step: 0.5 },
    falloff: { type: FT_FIELD_TYPES.NUMBER, label: 'Falloff (Lisyarus)', default: 4.0, min: 0.0, max: 32.0, step: 0.25 },
    outerAngleDeg: { type: FT_FIELD_TYPES.NUMBER, label: 'Spot Outer (°)', default: 60, min: 2, max: 175, step: 1 },
    innerAngleDeg: { type: FT_FIELD_TYPES.NUMBER, label: 'Spot Inner (°)', default: 38, min: 0, max: 175, step: 1 },
    direction: { type: FT_FIELD_TYPES.VEC3, label: 'Direction', default: [0, -1, 0], step: 0.05 },
    castShadow: { type: FT_FIELD_TYPES.BOOLEAN, label: 'Cast Shadow', default: false },
    shadowStrength: { type: FT_FIELD_TYPES.NUMBER, label: 'Shadow Strength', default: 1.0, min: 0.0, max: 1.0, step: 0.05 },
  },
});

export const FT_CAMERA_COMPONENT_SCHEMA = defineComponentSchema({
  type: 'FtCameraComponent', label: 'Camera', category: 'Camera', storage: 'soa', description: '多相机栈节点数据组件。',
  fields: {
    projection: { type: FT_FIELD_TYPES.ENUM, label: 'Projection', options: ['perspective', 'orthographic'], default: 'perspective' },
    fovDeg: { type: FT_FIELD_TYPES.NUMBER, label: 'FOV (°)', default: 56, min: 15, max: 120, step: 1 },
    near: { type: FT_FIELD_TYPES.NUMBER, label: 'Near', default: 0.1, min: 0.01, max: 100, step: 0.05 },
    far: { type: FT_FIELD_TYPES.NUMBER, label: 'Far', default: 2000, min: 1, max: 50000, step: 10 },
    depth: { type: FT_FIELD_TYPES.NUMBER, label: 'Stack Depth', default: 0, min: -100, max: 100, step: 1 },
  },
});

export const FT_AUDIO_SOURCE_SCHEMA = defineComponentSchema({
  type: 'FtAudioSource', label: 'Audio Source', category: 'Audio', storage: 'soa', description: '3D 空间音效源组件。',
  fields: {
    clipRef: { type: FT_FIELD_TYPES.ASSET_REF, label: 'Audio Clip', default: null },
    volume: { type: FT_FIELD_TYPES.NUMBER, label: 'Volume', default: 0.8, min: 0, max: 1, step: 0.05 },
    loop: { type: FT_FIELD_TYPES.BOOLEAN, label: 'Loop', default: false },
    spatialRange: { type: FT_FIELD_TYPES.NUMBER, label: 'Range (m)', default: 30, min: 1, max: 300, step: 1 },
  },
});

export const FT_COLLIDER_SCHEMA = defineComponentSchema({
  type: 'FtCollider',
  label: 'Collider',
  category: 'Physics',
  storage: 'soa',
  description: '3D 碰撞体与触发器组件（盒/球/胶囊/网格，直连 SoA 物理空间查询）。',
  fields: {
    shape: { type: FT_FIELD_TYPES.ENUM, label: 'Shape', options: FT_COLLIDER_SHAPES, default: 'box' },
    center: { type: FT_FIELD_TYPES.VEC3, label: 'Center (m)', default: [0, 0, 0], step: 0.05 },
    size: { type: FT_FIELD_TYPES.VEC3, label: 'Size (m)', default: [1, 1, 1], min: 0.01, max: 10000, step: 0.05 },
    radius: { type: FT_FIELD_TYPES.NUMBER, label: 'Radius (m)', default: 0.5, min: 0.01, max: 5000, step: 0.05 },
    height: { type: FT_FIELD_TYPES.NUMBER, label: 'Height (m)', default: 2.0, min: 0.01, max: 10000, step: 0.05 },
    isTrigger: { type: FT_FIELD_TYPES.BOOLEAN, label: 'Is Trigger', default: false },
    layerMask: { type: FT_FIELD_TYPES.NUMBER, label: 'Layer Mask', default: 4294967295, min: 0, max: 4294967295, step: 1 },
    enabled: { type: FT_FIELD_TYPES.BOOLEAN, label: 'Enabled', default: true },
  },
});

export const FT_ANIMATOR_SCHEMA = defineComponentSchema({
  type: 'FtAnimator',
  label: 'Animator',
  category: 'Animation',
  storage: 'soa',
  description: 'GPU AnimTexture (VAT) 与骨骼动作状态驱动组件。',
  fields: {
    clipName: { type: FT_FIELD_TYPES.STRING, label: 'Clip Name', default: 'Idle' },
    speed: { type: FT_FIELD_TYPES.NUMBER, label: 'Speed', default: 1.0, min: -10, max: 10, step: 0.05 },
    normalizedTime: { type: FT_FIELD_TYPES.NUMBER, label: 'Normalized Time', default: 0.0, min: 0.0, max: 1.0, step: 0.01 },
    loop: { type: FT_FIELD_TYPES.BOOLEAN, label: 'Loop', default: true },
    useGpuVat: { type: FT_FIELD_TYPES.BOOLEAN, label: 'Use GPU VAT', default: true },
    blendDuration: { type: FT_FIELD_TYPES.NUMBER, label: 'Blend (s)', default: 0.2, min: 0.0, max: 5.0, step: 0.05 },
    rootMotionEnabled: { type: FT_FIELD_TYPES.BOOLEAN, label: 'Root Motion', default: false },
    playing: { type: FT_FIELD_TYPES.BOOLEAN, label: 'Playing', default: true },
  },
});

export const FT_PARTICLE_EMITTER_SCHEMA = defineComponentSchema({
  type: 'FtParticleEmitter',
  label: 'Particle Emitter',
  category: 'VFX',
  storage: 'soa',
  description: 'GPU / Instanced 粒子特效发射器数据组件。',
  fields: {
    presetId: { type: FT_FIELD_TYPES.ASSET_REF, label: 'Preset ID', default: 'vfx_ember_sparks' },
    emitRate: { type: FT_FIELD_TYPES.NUMBER, label: 'Emit Rate (/s)', default: 24, min: 0, max: 10000, step: 1 },
    maxParticles: { type: FT_FIELD_TYPES.NUMBER, label: 'Max Particles', default: 256, min: 1, max: 100000, step: 1 },
    lifetime: { type: FT_FIELD_TYPES.NUMBER, label: 'Lifetime (s)', default: 1.6, min: 0.05, max: 60, step: 0.05 },
    startSize: { type: FT_FIELD_TYPES.NUMBER, label: 'Start Size (m)', default: 0.24, min: 0.01, max: 50, step: 0.02 },
    startColor: { type: FT_FIELD_TYPES.COLOR, label: 'Start Color', default: '#ff922b' },
    worldSpace: { type: FT_FIELD_TYPES.BOOLEAN, label: 'World Space', default: true },
    autoPlay: { type: FT_FIELD_TYPES.BOOLEAN, label: 'Auto Play', default: true },
  },
});

export const FT_GI_VOLUME_SCHEMA = defineComponentSchema({
  type: 'FtGiVolume',
  label: 'GI Volume (SH16 + IBL)',
  category: 'Lighting',
  storage: 'soa',
  description: '空间全局光与反射探针体积组件（同时托管室内外 SH16 球谐、skyVisibility 天光遮蔽与 PMREM IBL Cubemap 权重混合）。',
  fields: {
    center: { type: FT_FIELD_TYPES.VEC3, label: 'Center (m)', default: [0, 0, 0], step: 0.1 },
    boundsSize: { type: FT_FIELD_TYPES.VEC3, label: 'Bounds Size (m)', default: [12, 6, 12], min: 0.1, max: 10000, step: 0.25 },
    blendDistance: { type: FT_FIELD_TYPES.NUMBER, label: 'Blend Distance (m)', default: 2.5, min: 0, max: 500, step: 0.1 },
    priority: { type: FT_FIELD_TYPES.NUMBER, label: 'Priority', default: 0, min: -1000, max: 1000, step: 1 },
    enabled: { type: FT_FIELD_TYPES.BOOLEAN, label: 'Enabled', default: true },
    sh16PresetId: { type: FT_FIELD_TYPES.STRING, label: 'SH16 Preset ID', default: 'indoor_dark_room' },
    sh16Tint: { type: FT_FIELD_TYPES.COLOR, label: 'SH16 Tint', default: '#ffffff' },
    sh16Intensity: { type: FT_FIELD_TYPES.NUMBER, label: 'SH16 Intensity', default: 1.0, min: 0, max: 10, step: 0.05 },
    skyVisibility: { type: FT_FIELD_TYPES.NUMBER, label: 'Sky Visibility', default: 0.15, min: 0, max: 1, step: 0.02 },
    iblCubemapId: { type: FT_FIELD_TYPES.ASSET_REF, label: 'IBL Cubemap ID', default: 'ibl_indoor_dark_room' },
    iblIntensity: { type: FT_FIELD_TYPES.NUMBER, label: 'IBL Intensity', default: 1.0, min: 0, max: 10, step: 0.05 },
    iblRoughnessBias: { type: FT_FIELD_TYPES.NUMBER, label: 'IBL Roughness Bias', default: 0.0, min: -0.5, max: 0.8, step: 0.02 },
  },
});

/** 9 大标准内置 SoA + UProperty Schema 组件清单。 */
export const BUILTIN_COMPONENT_SCHEMAS = Object.freeze([
  FT_MESH_RENDERER_SCHEMA,
  FT_RENDER_TRACK_BRIDGE_SCHEMA,
  FT_LIGHT_COMPONENT_SCHEMA,
  FT_CAMERA_COMPONENT_SCHEMA,
  FT_AUDIO_SOURCE_SCHEMA,
  FT_COLLIDER_SCHEMA,
  FT_ANIMATOR_SCHEMA,
  FT_PARTICLE_EMITTER_SCHEMA,
  FT_GI_VOLUME_SCHEMA,
]);

/** 零 GC 批量推进全世界活跃 FtAnimator 的 normalizedTime（直扫连续 TypedArray）。 */
export function stepFtAnimatorsSoa(world, dt) {
  const stepDt = Number(dt) || 0;
  const pool = world?.ecs?.getPool?.('FtAnimator');
  if (!pool || pool.count === 0 || stepDt === 0) return 0;
  const denseToEntity = pool.getDenseToEntityArray();
  const playingArr = pool.getFieldArray('playing');
  const speedArr = pool.getFieldArray('speed');
  const normArr = pool.getFieldArray('normalizedTime');
  const loopArr = pool.getFieldArray('loop');
  let stepped = 0;
  for (let d = 0, n = pool.count; d < n; d += 1) {
    if (playingArr[d] === 0) continue;
    const go = world.findByEntityId?.(denseToEntity[d]);
    if (go && (!go.activeInHierarchy || go.getComponent?.('FtAnimator')?.enabled === false)) continue;
    let next = normArr[d] + speedArr[d] * stepDt;
    if (loopArr[d] !== 0) {
      next -= Math.floor(next);
    } else if (next >= 1.0) {
      next = 1.0;
      playingArr[d] = 0;
    } else if (next <= 0.0) {
      next = 0.0;
      playingArr[d] = 0;
    }
    normArr[d] = next;
    stepped += 1;
  }
  return stepped;
}

/** 零 OOP 散射 SoA 碰撞体射线空间查询（支持 box / sphere / capsule / mesh 包围盒，按最近命中返回）。 */
export function raycastFtCollidersSoa(world, origin3, dir3, { maxDistance = 1000, layerMask = 0xffffffff, includeTriggers = true } = {}) {
  const colPool = world?.ecs?.getPool?.('FtCollider');
  if (!colPool || colPool.count === 0 || !world?.transformStore) return null;
  world.flushTransforms();
  const dLen = Math.hypot(dir3[0], dir3[1], dir3[2]) || 1;
  const dx = dir3[0] / dLen, dy = dir3[1] / dLen, dz = dir3[2] / dLen;
  const ox = Number(origin3[0]) || 0, oy = Number(origin3[1]) || 0, oz = Number(origin3[2]) || 0;
  const qMask = (Number(layerMask) >>> 0);

  const wPos = world.transformStore.getFieldArray('worldPosition');
  const wScl = world.transformStore.getFieldArray('worldScale');
  const shapeArr = colPool.getFieldArray('shape');
  const centerArr = colPool.getFieldArray('center');
  const sizeArr = colPool.getFieldArray('size');
  const radArr = colPool.getFieldArray('radius');
  const hgtArr = colPool.getFieldArray('height');
  const trigArr = colPool.getFieldArray('isTrigger');
  const maskArr = colPool.getFieldArray('layerMask');
  const enArr = colPool.getFieldArray('enabled');

  let bestT = Number(maxDistance) > 0 ? Number(maxDistance) : 1000;
  let bestEntityId = -1;
  let bestIsTrigger = false;

  world.ecs.query(['Transform', 'FtCollider'], (eid, denseIdx) => {
    const td = denseIdx[0], cd = denseIdx[1];
    if (enArr[cd] === 0) return;
    if (!includeTriggers && trigArr[cd] !== 0) return;
    if (((maskArr[cd] & qMask) >>> 0) === 0) return;
    const go = world.findByEntityId?.(eid);
    if (go && !go.activeInHierarchy) return;

    const sx = Math.abs(wScl[td * 3]) || 1, sy = Math.abs(wScl[td * 3 + 1]) || 1, sz = Math.abs(wScl[td * 3 + 2]) || 1;
    const cx = wPos[td * 3] + centerArr[cd * 3] * sx;
    const cy = wPos[td * 3 + 1] + centerArr[cd * 3 + 1] * sy;
    const cz = wPos[td * 3 + 2] + centerArr[cd * 3 + 2] * sz;
    const shapeIdx = shapeArr[cd];

    let hitT = -1;
    if (shapeIdx === 1) {
      // sphere
      const r = radArr[cd] * Math.max(sx, sy, sz);
      const lx = cx - ox, ly = cy - oy, lz = cz - oz;
      const tca = lx * dx + ly * dy + lz * dz;
      const d2 = lx * lx + ly * ly + lz * lz - tca * tca;
      if (d2 <= r * r) {
        const thc = Math.sqrt(Math.max(0, r * r - d2));
        const t0 = tca - thc, t1 = tca + thc;
        hitT = t0 >= 0 ? t0 : (t1 >= 0 ? t1 : -1);
      }
    } else {
      // box (0), capsule (2) AABB proxy, mesh (3) AABB proxy — 纯标量零 GC 3 轴 slab 求交
      const hx = shapeIdx === 2 ? radArr[cd] * Math.max(sx, sz) : sizeArr[cd * 3] * sx * 0.5;
      const hy = shapeIdx === 2 ? Math.max(radArr[cd], hgtArr[cd] * 0.5) * sy : sizeArr[cd * 3 + 1] * sy * 0.5;
      const hz = shapeIdx === 2 ? radArr[cd] * Math.max(sx, sz) : sizeArr[cd * 3 + 2] * sz * 0.5;
      let tmin = 0, tmax = bestT, ok = true;
      if (Math.abs(dx) < 1e-8) { if (ox < cx - hx || ox > cx + hx) ok = false; }
      else { const inv = 1 / dx, t1 = (cx - hx - ox) * inv, t2 = (cx + hx - ox) * inv; tmin = Math.max(tmin, Math.min(t1, t2)); tmax = Math.min(tmax, Math.max(t1, t2)); if (tmin > tmax) ok = false; }
      if (ok) {
        if (Math.abs(dy) < 1e-8) { if (oy < cy - hy || oy > cy + hy) ok = false; }
        else { const inv = 1 / dy, t1 = (cy - hy - oy) * inv, t2 = (cy + hy - oy) * inv; tmin = Math.max(tmin, Math.min(t1, t2)); tmax = Math.min(tmax, Math.max(t1, t2)); if (tmin > tmax) ok = false; }
      }
      if (ok) {
        if (Math.abs(dz) < 1e-8) { if (oz < cz - hz || oz > cz + hz) ok = false; }
        else { const inv = 1 / dz, t1 = (cz - hz - oz) * inv, t2 = (cz + hz - oz) * inv; tmin = Math.max(tmin, Math.min(t1, t2)); tmax = Math.min(tmax, Math.max(t1, t2)); if (tmin > tmax) ok = false; }
      }
      if (ok) hitT = tmin;
    }

    if (hitT >= 0 && hitT < bestT) {
      bestT = hitT;
      bestEntityId = eid;
      bestIsTrigger = trigArr[cd] !== 0;
    }
  });

  if (bestEntityId < 0) return null;
  return {
    entityId: bestEntityId,
    distance: bestT,
    point: [ox + dx * bestT, oy + dy * bestT, oz + dz * bestT],
    isTrigger: bestIsTrigger,
    gameObject: world.findByEntityId(bestEntityId),
  };
}
