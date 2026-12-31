// V1170CapstoneLevelData.js — v1170 全栈示范单关地形碰撞、表面材质分区、混凝土隔墙声学射线与 3s 开场 Sequencer 数据（<= 190L）。

import {
  FT_SEQUENCER_INTERPOLATIONS,
  FT_SEQUENCER_TRACK_TYPES,
  createFtSequenceAsset,
} from '../../world/sequencer/FtSequencerSchema.js';

// 混凝土隔墙 AABB：置于 X ∈ [4.2, 5.0], Y ∈ [0, 3.2], Z ∈ [-3.0, 3.0]，用于真实验证声波穿墙遮挡衰减
export const V1170_COVER_WALL_AABB = Object.freeze({
  min: Object.freeze([4.2, 0.0, -3.0]),
  max: Object.freeze([5.0, 3.2, 3.0]),
});

/** 构造单关 KCC 碰撞体集合：主地面 + 18 度可行走石坡 + 0.32m 石台阶 + 混凝土隔墙。 */
export function createV1170LevelColliders() {
  const slopeAngle = (18 * Math.PI) / 180;
  const sinA = Math.sin(slopeAngle);
  const cosA = Math.cos(slopeAngle);
  return [
    { kind: 'plane', normal: [0, 1, 0], point: [0, 0, 0] },
    // 18° 上行石坡（Z ∈ [-8, -2], X ∈ [-3, 3]）：主角向 -Z 奔跑自动平稳攀爬
    { kind: 'slope', normal: [0, cosA, sinA], point: [0, 0, -2.0], bounds: { minX: -3.0, maxX: 3.0, minZ: -8.0, maxZ: -2.0 } },
    // 0.32m 矮台阶（Z ∈ [3.0, 5.5], X ∈ [-2.5, 2.5]）：验证 KCC 0.42m 自动上台阶
    { kind: 'step', min: [-2.5, 0.0, 3.0], max: [2.5, 0.32, 5.5] },
    // 混凝土实体隔墙：既做物理阻挡滑墙，也作为声学射线穿墙遮挡体
    { kind: 'aabb', min: [...V1170_COVER_WALL_AABB.min], max: [...V1170_COVER_WALL_AABB.max] },
  ];
}

/** 根据主角世界坐标返回脚下物理材质 ID（覆盖 concrete / metal / sand / mud / water）。 */
export function resolveV1170SurfaceMaterial(x, z) {
  if (z >= 3.0 && z <= 5.5 && Math.abs(x) <= 2.5) return 'metal';
  if (z <= -2.0 && z >= -8.0 && Math.abs(x) <= 3.0) return 'concrete';
  if (x <= -6.0) return 'mud';
  if (z >= 10.0) return 'water';
  return 'sand';
}

/** 精确射线-AABB 相交检测，用于 FtAudioOcclusionSolver 判定声源与守卫之间是否被混凝土隔墙遮挡。 */
export function raycastV1170AcousticWall(origin, target) {
  const ox = origin?.[0] ?? origin?.x ?? 0;
  const oy = origin?.[1] ?? origin?.y ?? 0;
  const oz = origin?.[2] ?? origin?.z ?? 0;
  const tx = target?.[0] ?? target?.x ?? 0;
  const ty = target?.[1] ?? target?.y ?? 0;
  const tz = target?.[2] ?? target?.z ?? 0;
  const dx = tx - ox, dy = ty - oy, dz = tz - oz;
  const dist = Math.hypot(dx, dy, dz);
  if (dist <= 1e-6) return { hit: false, occlusion: 0 };

  const boxMin = V1170_COVER_WALL_AABB.min;
  const boxMax = V1170_COVER_WALL_AABB.max;
  let tmin = 0, tmax = 1;
  const pairs = [[ox, dx, boxMin[0], boxMax[0]], [oy, dy, boxMin[1], boxMax[1]], [oz, dz, boxMin[2], boxMax[2]]];
  for (let a = 0; a < 3; a += 1) {
    const [o, d, lo, hi] = pairs[a];
    if (Math.abs(d) < 1e-8) {
      if (o < lo || o > hi) return { hit: false, occlusion: 0 };
    } else {
      let t1 = (lo - o) / d, t2 = (hi - o) / d;
      if (t1 > t2) { const swap = t1; t1 = t2; t2 = swap; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return { hit: false, occlusion: 0 };
    }
  }
  return tmin >= 0 && tmin <= 1 ? { hit: true, distance: dist * tmin, material: 'concrete', occlusion: 1.0 } : { hit: false, occlusion: 0 };
}

/** 单关初始守卫编组：guard_open 处于无遮挡前哨，guard_walled 位于混凝土墙后用于穿墙听觉衰减验证。 */
export function createV1170InitialGuardSpecs() {
  return [
    { id: 'guard_open', x: 0.0, y: 0.9, z: -9.5, goalX: 0.35, goalZ: -9.5, hp: 140, maxHp: 140, hearingRangeMeters: 36 },
    { id: 'guard_walled', x: 10.5, y: 0.9, z: 0.0, goalX: 10.5, goalZ: 3.5, hp: 120, maxHp: 120, hearingRangeMeters: 36 },
    { id: 'guard_flank', x: -8.0, y: 0.9, z: -4.0, goalX: -8.0, goalZ: 2.0, hp: 100, maxHp: 100, hearingRangeMeters: 32 },
  ];
}

/** 构造 3.0 秒开场导演过场序列（覆盖 Camera/Animation/Audio/Property/Event 全部 5 轨与 Skip Marker）。 */
export function createV1170IntroSequence() {
  return createFtSequenceAsset({
    id: 'v1170_canyon_outpost_intro',
    name: 'v1170 峡谷哨站开场运镜',
    durationSec: 3.0,
    frameRate: 60,
    loop: false,
    tracks: [
      {
        id: 'trk_cam', type: FT_SEQUENCER_TRACK_TYPES.CAMERA, name: '开场导演机位',
        clips: [
          {
            id: 'intro_crane', startSec: 0.0, endSec: 2.2, blendInSec: 0, blendOutSec: 0.4,
            payload: {
              cameraId: 'cam_crane',
              keyframes: [
                { timeSec: 0.0, position: [0, 7.5, 14], target: [0, 1.5, -4], fov: 58, interpolation: FT_SEQUENCER_INTERPOLATIONS.CATMULL_ROM },
                { timeSec: 1.1, position: [4.5, 4.2, 8.5], target: [0, 1.4, -2], fov: 50, interpolation: FT_SEQUENCER_INTERPOLATIONS.CATMULL_ROM },
                { timeSec: 2.2, position: [0.8, 2.4, 4.8], target: [0, 1.4, -1], fov: 46, interpolation: FT_SEQUENCER_INTERPOLATIONS.CATMULL_ROM },
              ],
            },
          },
          {
            id: 'intro_hero_follow', startSec: 1.8, endSec: 3.0, blendInSec: 0.4, blendOutSec: 0,
            payload: { cameraId: 'cam_hero', position: [0, 2.2, 4.2], target: [0, 1.3, 0], fov: 52 },
          },
        ],
      },
      {
        id: 'trk_anim', type: FT_SEQUENCER_TRACK_TYPES.ANIMATION, name: '主角亮相动作', targetId: 'hero',
        clips: [
          { id: 'anim_survey', startSec: 0.0, endSec: 2.4, blendInSec: 0.15, blendOutSec: 0.35, payload: { clipName: 'OutpostSurvey', weight: 1.0 } },
          { id: 'anim_ready', startSec: 2.05, endSec: 3.0, blendInSec: 0.35, blendOutSec: 0, payload: { clipName: 'CombatReady', weight: 1.0 } },
        ],
      },
      {
        id: 'trk_audio', type: FT_SEQUENCER_TRACK_TYPES.AUDIO, name: '峡谷风声与战鼓',
        clips: [
          {
            id: 'aud_wind', startSec: 0.0, endSec: 3.0, blendInSec: 0.3, blendOutSec: 0.3,
            payload: { cueId: 'amb_canyon_wind', bus: 'music', volume: 0.75, envelope: [{ timeSec: 0, value: 0.4 }, { timeSec: 1.5, value: 1.0 }, { timeSec: 3.0, value: 0.8 }] },
          },
        ],
      },
      {
        id: 'trk_sun', type: FT_SEQUENCER_TRACK_TYPES.PROPERTY, name: '日光强度渐变', targetId: 'sun', propertyPath: 'intensity',
        keyframes: [
          { timeSec: 0.0, value: 1.8, interpolation: FT_SEQUENCER_INTERPOLATIONS.HERMITE, outTangent: 0 },
          { timeSec: 3.0, value: 3.4, interpolation: FT_SEQUENCER_INTERPOLATIONS.HERMITE, inTangent: 0 },
        ],
      },
      {
        id: 'trk_events', type: FT_SEQUENCER_TRACK_TYPES.EVENT, name: '过场字幕与跳过点',
        events: [
          { id: 'intro_sub', timeSec: 0.1, endSec: 2.5, kind: 'subtitle', name: '进入峡谷哨站', payload: { text: 'FTEngine 全栈单关示范 · 峡谷哨站' } },
          { id: 'intro_skip', timeSec: 3.0, kind: 'skip_point', name: 'skip_intro', payload: { phase: 'gameplay' } },
        ],
      },
    ],
  });
}

export const V1170_BLEND_1D_SAMPLES = Object.freeze([
  { clip: 'idle', threshold: 0.0, duration: 1.6 },
  { clip: 'walk', threshold: 1.8, duration: 1.0 },
  { clip: 'run', threshold: 4.6, duration: 0.72 },
  { clip: 'sprint', threshold: 7.2, duration: 0.56 },
]);

export const V1170_BLEND_2D_SAMPLES = Object.freeze([
  { clip: 'idle', x: 0, y: 0, duration: 1.6 },
  { clip: 'run_fwd', x: 0, y: 1, duration: 0.72 },
  { clip: 'run_back', x: 0, y: -1, duration: 0.78 },
  { clip: 'strafe_l', x: -1, y: 0, duration: 0.76 },
  { clip: 'strafe_r', x: 1, y: 0, duration: 0.76 },
]);
