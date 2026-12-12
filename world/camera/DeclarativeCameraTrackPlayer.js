// DeclarativeCameraTrackPlayer.js — FTEngine L3 world/camera 4 档声明式运镜轨播放器（v0.1.10.0 Phase J-3A）。
// 直接复用 L2 animation/ft-animation（零重复造时间轴轮子、零 DOM、零每帧 GC）。
// 4 档内置声明式运镜轨：
//   - t1_explore_transition : 室内/室外柔和焦距与视野过渡；
//   - t2_tactical_sweep     : 回合战术俯瞰环绕巡视；
//   - t3_part_aim_focus     : 部位瞄准特写推镜（含 +0.35m UI 抬升防底栏遮挡）；
//   - t4_cinematic_cutscene : 处决/击破演出运镜轨（含关键帧事件触发）。

import {
  FT_ANIMATION_INTERPOLATIONS,
  FT_ANIMATION_LOOP_MODES,
  FT_ANIMATION_VALUE_TYPES,
  createFtAnimationPlayer,
  createFtAnimationTargetBinder,
} from '../../animation/ft-animation/index.js';

export const CAMERA_TRACK_TIERS = Object.freeze({
  T1_EXPLORE_TRANSITION: 't1_explore_transition',
  T2_TACTICAL_SWEEP: 't2_tactical_sweep',
  T3_PART_AIM_FOCUS: 't3_part_aim_focus',
  T4_CINEMATIC_CUTSCENE: 't4_cinematic_cutscene',
});

export const DEFAULT_PART_AIM_UI_LIFT_METERS = 0.35;

/**
 * 构建 4 档标准声明式运镜轨预设（标准 *.anim.json 结构，可由业务或 FTEditor 直接覆写）。
 */
export function createBuiltinCameraTrackClips() {
  return {
    [CAMERA_TRACK_TIERS.T1_EXPLORE_TRANSITION]: {
      id: CAMERA_TRACK_TIERS.T1_EXPLORE_TRANSITION,
      name: 'T1 Explore Interior Transition',
      duration: 0.65,
      loopMode: FT_ANIMATION_LOOP_MODES.ONCE,
      tracks: [
        {
          targetPath: 'camera.distanceDelta',
          valueType: FT_ANIMATION_VALUE_TYPES.NUMBER,
          keyframes: [
            { time: 0.0, value: 0.0, interpolation: FT_ANIMATION_INTERPOLATIONS.CUBIC_BEZIER, bezier: [0.22, 0.61, 0.36, 1] },
            { time: 0.65, value: -0.65, interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR },
          ],
        },
        {
          targetPath: 'camera.fovDelta',
          valueType: FT_ANIMATION_VALUE_TYPES.NUMBER,
          keyframes: [
            { time: 0.0, value: 0.0, interpolation: FT_ANIMATION_INTERPOLATIONS.CUBIC_BEZIER, bezier: [0.22, 0.61, 0.36, 1] },
            { time: 0.65, value: 3.5, interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR },
          ],
        },
      ],
      events: [{ time: 0.65, name: 'camera:track_complete', payload: { tier: CAMERA_TRACK_TIERS.T1_EXPLORE_TRANSITION } }],
    },
    [CAMERA_TRACK_TIERS.T2_TACTICAL_SWEEP]: {
      id: CAMERA_TRACK_TIERS.T2_TACTICAL_SWEEP,
      name: 'T2 Tactical Orbit Sweep',
      duration: 1.2,
      loopMode: FT_ANIMATION_LOOP_MODES.ONCE,
      tracks: [
        {
          targetPath: 'camera.yawOffset',
          valueType: FT_ANIMATION_VALUE_TYPES.NUMBER,
          keyframes: [
            { time: 0.0, value: 0.0, interpolation: FT_ANIMATION_INTERPOLATIONS.CUBIC_BEZIER, bezier: [0.25, 0.1, 0.25, 1] },
            { time: 0.6, value: 0.24, interpolation: FT_ANIMATION_INTERPOLATIONS.CUBIC_BEZIER, bezier: [0.25, 0.1, 0.25, 1] },
            { time: 1.2, value: 0.36, interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR },
          ],
        },
        {
          targetPath: 'camera.pitchOffset',
          valueType: FT_ANIMATION_VALUE_TYPES.NUMBER,
          keyframes: [
            { time: 0.0, value: 0.0, interpolation: FT_ANIMATION_INTERPOLATIONS.CUBIC_BEZIER, bezier: [0.25, 0.1, 0.25, 1] },
            { time: 1.2, value: 0.18, interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR },
          ],
        },
        {
          targetPath: 'camera.distanceDelta',
          valueType: FT_ANIMATION_VALUE_TYPES.NUMBER,
          keyframes: [
            { time: 0.0, value: 0.0, interpolation: FT_ANIMATION_INTERPOLATIONS.CUBIC_BEZIER, bezier: [0.25, 0.1, 0.25, 1] },
            { time: 1.2, value: 1.6, interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR },
          ],
        },
      ],
      events: [{ time: 1.2, name: 'camera:track_complete', payload: { tier: CAMERA_TRACK_TIERS.T2_TACTICAL_SWEEP } }],
    },
    [CAMERA_TRACK_TIERS.T3_PART_AIM_FOCUS]: {
      id: CAMERA_TRACK_TIERS.T3_PART_AIM_FOCUS,
      name: 'T3 Part Aim Closeup Focus (+0.35m UI Lift)',
      duration: 0.45,
      loopMode: FT_ANIMATION_LOOP_MODES.ONCE,
      tracks: [
        {
          targetPath: 'camera.distanceDelta',
          valueType: FT_ANIMATION_VALUE_TYPES.NUMBER,
          keyframes: [
            { time: 0.0, value: 0.0, interpolation: FT_ANIMATION_INTERPOLATIONS.CUBIC_BEZIER, bezier: [0.16, 1, 0.3, 1] },
            { time: 0.45, value: -1.1, interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR },
          ],
        },
        {
          targetPath: 'camera.fovDelta',
          valueType: FT_ANIMATION_VALUE_TYPES.NUMBER,
          keyframes: [
            { time: 0.0, value: 0.0, interpolation: FT_ANIMATION_INTERPOLATIONS.CUBIC_BEZIER, bezier: [0.16, 1, 0.3, 1] },
            { time: 0.45, value: -6.0, interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR },
          ],
        },
        {
          targetPath: 'camera.uiLiftMeters',
          valueType: FT_ANIMATION_VALUE_TYPES.NUMBER,
          keyframes: [
            { time: 0.0, value: 0.0, interpolation: FT_ANIMATION_INTERPOLATIONS.CUBIC_BEZIER, bezier: [0.16, 1, 0.3, 1] },
            { time: 0.45, value: DEFAULT_PART_AIM_UI_LIFT_METERS, interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR },
          ],
        },
      ],
      events: [{ time: 0.45, name: 'camera:part_aim_locked', payload: { uiLiftMeters: DEFAULT_PART_AIM_UI_LIFT_METERS } }],
    },
    [CAMERA_TRACK_TIERS.T4_CINEMATIC_CUTSCENE]: {
      id: CAMERA_TRACK_TIERS.T4_CINEMATIC_CUTSCENE,
      name: 'T4 Cinematic Break/Execution Cutscene',
      duration: 1.8,
      loopMode: FT_ANIMATION_LOOP_MODES.ONCE,
      tracks: [
        {
          targetPath: 'camera.yawOffset',
          valueType: FT_ANIMATION_VALUE_TYPES.NUMBER,
          keyframes: [
            { time: 0.0, value: 0.0, interpolation: FT_ANIMATION_INTERPOLATIONS.CUBIC_BEZIER, bezier: [0.4, 0, 0.2, 1] },
            { time: 0.9, value: 0.65, interpolation: FT_ANIMATION_INTERPOLATIONS.CUBIC_BEZIER, bezier: [0.4, 0, 0.2, 1] },
            { time: 1.8, value: 0.0, interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR },
          ],
        },
        {
          targetPath: 'camera.pitchOffset',
          valueType: FT_ANIMATION_VALUE_TYPES.NUMBER,
          keyframes: [
            { time: 0.0, value: 0.0, interpolation: FT_ANIMATION_INTERPOLATIONS.CUBIC_BEZIER, bezier: [0.4, 0, 0.2, 1] },
            { time: 0.9, value: -0.1, interpolation: FT_ANIMATION_INTERPOLATIONS.CUBIC_BEZIER, bezier: [0.4, 0, 0.2, 1] },
            { time: 1.8, value: 0.0, interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR },
          ],
        },
        {
          targetPath: 'camera.distanceDelta',
          valueType: FT_ANIMATION_VALUE_TYPES.NUMBER,
          keyframes: [
            { time: 0.0, value: 0.0, interpolation: FT_ANIMATION_INTERPOLATIONS.CUBIC_BEZIER, bezier: [0.4, 0, 0.2, 1] },
            { time: 0.75, value: -1.4, interpolation: FT_ANIMATION_INTERPOLATIONS.CUBIC_BEZIER, bezier: [0.4, 0, 0.2, 1] },
            { time: 1.8, value: 0.0, interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR },
          ],
        },
        {
          targetPath: 'camera.fovDelta',
          valueType: FT_ANIMATION_VALUE_TYPES.NUMBER,
          keyframes: [
            { time: 0.0, value: 0.0, interpolation: FT_ANIMATION_INTERPOLATIONS.CUBIC_BEZIER, bezier: [0.4, 0, 0.2, 1] },
            { time: 0.75, value: -10.0, interpolation: FT_ANIMATION_INTERPOLATIONS.CUBIC_BEZIER, bezier: [0.4, 0, 0.2, 1] },
            { time: 1.8, value: 0.0, interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR },
          ],
        },
      ],
      events: [
        { time: 0.75, name: 'camera:cutscene_apex', payload: { tier: CAMERA_TRACK_TIERS.T4_CINEMATIC_CUTSCENE } },
        { time: 1.8, name: 'camera:track_complete', payload: { tier: CAMERA_TRACK_TIERS.T4_CINEMATIC_CUTSCENE } },
      ],
    },
  };
}

/**
 * 创建 4 档声明式运镜轨播放器（直接委托 ft-animation 求值与事件派发）。
 */
export function createDeclarativeCameraTrackPlayer({
  customTracks = null,
  onTrackEvent = null,
} = {}) {
  const trackRegistry = new Map();
  const builtins = createBuiltinCameraTrackClips();
  for (const [id, clip] of Object.entries(builtins)) {
    trackRegistry.set(id, clip);
  }
  if (customTracks && typeof customTracks === 'object') {
    for (const [id, clip] of Object.entries(customTracks)) {
      if (clip && typeof clip === 'object') {
        trackRegistry.set(id, clip);
      }
    }
  }

  // 预分配复用偏移槽（零每帧分配）
  const offsetState = {
    camera: {
      yawOffset: 0,
      pitchOffset: 0,
      distanceDelta: 0,
      fovDelta: 0,
      pivotOffsetY: 0,
      uiLiftMeters: 0,
    },
  };
  const binder = createFtAnimationTargetBinder(offsetState);

  let activeTrackId = null;
  let activePlayer = null;
  let activeWeight = 0;
  let disposed = false;

  function resetOffsets() {
    offsetState.camera.yawOffset = 0;
    offsetState.camera.pitchOffset = 0;
    offsetState.camera.distanceDelta = 0;
    offsetState.camera.fovDelta = 0;
    offsetState.camera.pivotOffsetY = 0;
    offsetState.camera.uiLiftMeters = 0;
  }

  function registerTrack(trackId, clip) {
    if (!trackId || !clip || typeof clip !== 'object') return false;
    trackRegistry.set(String(trackId), clip);
    return true;
  }

  function playTrack(trackId, { speed = 1.0, weight = 1.0, loopMode = null } = {}) {
    if (disposed) return false;
    const clip = trackRegistry.get(String(trackId));
    if (!clip) return false;
    if (activePlayer && typeof activePlayer.dispose === 'function') {
      activePlayer.dispose();
    }
    resetOffsets();
    activeTrackId = String(trackId);
    activeWeight = Math.max(0, Math.min(1, Number.isFinite(Number(weight)) ? Number(weight) : 1.0));
    activePlayer = createFtAnimationPlayer({
      clip,
      binder,
      loopMode: loopMode || clip.loopMode,
      speed,
      onEvent: typeof onTrackEvent === 'function' ? onTrackEvent : null,
    });
    activePlayer.play();
    activePlayer.seek(0);
    return true;
  }

  function stopTrack() {
    if (activePlayer && typeof activePlayer.dispose === 'function') {
      activePlayer.dispose();
    }
    activePlayer = null;
    activeTrackId = null;
    activeWeight = 0;
    resetOffsets();
  }

  function update(deltaSeconds = 1 / 60) {
    if (disposed || !activePlayer) {
      return offsetState.camera;
    }
    activePlayer.update(deltaSeconds);
    return offsetState.camera;
  }

  function getState() {
    const playerState = activePlayer && typeof activePlayer.getState === 'function'
      ? activePlayer.getState()
      : null;
    return {
      activeTrackId,
      activeWeight,
      playing: Boolean(playerState?.playing),
      currentTime: playerState?.currentTime ?? 0,
      duration: playerState?.duration ?? 0,
      registeredTrackIds: Array.from(trackRegistry.keys()),
      offsets: offsetState.camera,
    };
  }

  function dispose() {
    stopTrack();
    trackRegistry.clear();
    disposed = true;
  }

  return {
    registerTrack,
    playTrack,
    stopTrack,
    update,
    getState,
    dispose,
    get offsets() {
      return offsetState.camera;
    },
    get activeTrackId() {
      return activeTrackId;
    },
    get activeWeight() {
      return activeWeight;
    },
  };
}
