// CameraComponent.js — Unity 风格摄影机核心组件（FTEngine v0.5.1.0 · Phase M2 · <= 260L）。
// 职责：
//   1. 继承 @ft/common/scene-graph Component，唯一承接 FOV / near / far / aspect 与只读零 GC CameraPoseSnapshot；
//   2. 维护零 GC 遥测槽 cameraTelemetry（供 FT Statistics / QA / 双游实时观测，杜绝空壳占位）；
//   3. 提供零 GC 3D 世界点 → NDC [-1, +1] 屏幕安全框投影（支持横竖屏安全框验证与锁怪双人同屏判定）。

import { Component } from '@ft/common/scene-graph/index.js';
import { sanitizeFinite, clampScalar } from '../../core/NumericGuards.js';
import { createCameraPoseSnapshot } from './CameraPoseSnapshot.js';

/**
 * 在预分配 out 对象中原地将世界坐标点投影至 OpenGL/WebGL2 NDC [-1, 1] 空间（零 GC）。
 */
export function projectWorldPointToNdcInto(viewMatrix, projectionMatrix, wx, wy, wz, out) {
  const vx = viewMatrix[0] * wx + viewMatrix[4] * wy + viewMatrix[8] * wz + viewMatrix[12];
  const vy = viewMatrix[1] * wx + viewMatrix[5] * wy + viewMatrix[9] * wz + viewMatrix[13];
  const vz = viewMatrix[2] * wx + viewMatrix[6] * wy + viewMatrix[10] * wz + viewMatrix[14];

  const cx = projectionMatrix[0] * vx + projectionMatrix[4] * vy + projectionMatrix[8] * vz + projectionMatrix[12];
  const cy = projectionMatrix[1] * vx + projectionMatrix[5] * vy + projectionMatrix[9] * vz + projectionMatrix[13];
  const cz = projectionMatrix[2] * vx + projectionMatrix[6] * vy + projectionMatrix[10] * vz + projectionMatrix[14];
  const cw = projectionMatrix[3] * vx + projectionMatrix[7] * vy + projectionMatrix[11] * vz + projectionMatrix[15];

  const inFront = cw > 1e-5;
  const invW = inFront ? 1 / cw : 0;
  out.x = inFront ? cx * invW : 2;
  out.y = inFront ? cy * invW : 2;
  out.z = inFront ? cz * invW : 2;
  out.clipW = cw;
  out.inFront = inFront;
  out.inSafeBox = inFront && Math.abs(out.x) <= 0.78 && Math.abs(out.y) <= 0.78;
  return out;
}

/**
 * Unity 风格 CameraComponent：挂载于 CameraRigRoot GameObject，提供唯一零 GC 位姿快照与实时遥测。
 */
export class CameraComponent extends Component {
  constructor(options = {}) {
    super({ componentType: 'CameraComponent', enabled: options.enabled !== false });
    this.fovDegrees = clampScalar(sanitizeFinite(options.fovDegrees, 54), 20, 110);
    this.near = Math.max(0.01, sanitizeFinite(options.near, 0.08));
    this.far = Math.max(this.near + 1, sanitizeFinite(options.far, 1500));
    this.aspect = clampScalar(sanitizeFinite(options.aspect, 16 / 10), 0.35, 3.5);

    this._poseSnapshot = createCameraPoseSnapshot({
      fovDegrees: this.fovDegrees,
      near: this.near,
      far: this.far,
      aspect: this.aspect,
      mode: options.mode || 'exploration',
      mountPreset: options.mountPreset || 'on_foot',
      currentDistance: sanitizeFinite(options.initialDistance, 5.2),
      desiredDistance: sanitizeFinite(options.initialDistance, 5.2),
    });

    // 预分配零 GC 遥测槽（严禁每帧重建对象）
    this._telemetry = {
      frameCount: 0,
      lastSolveMs: 0,
      fovDegrees: this.fovDegrees,
      near: this.near,
      far: this.far,
      aspect: this.aspect,
      currentDistance: sanitizeFinite(options.initialDistance, 5.2),
      desiredDistance: sanitizeFinite(options.initialDistance, 5.2),
      probeRadiusMeters: 0.25,
      isWallBlocked: false,
      chatterLocked: false,
      glideVelocityMps: 0,
      penetrationCount: 0,
      occludedDitherCount: 0,
      playerFadeOpacity: 1.0,
      lockOnActive: false,
      lockOnTargetId: null,
      lockOnSingularityFrozen: false,
      lockOnOcclusionGraceSeconds: 0,
      lockOnPlayerNdcX: 0,
      lockOnPlayerNdcY: 0,
      lockOnTargetNdcX: 0,
      lockOnTargetNdcY: 0,
      lockOnBothInSafeBox: false,
    };

    this._scratchTargetPos = { x: 0, y: 0, z: 0 };
  }

  get poseSnapshot() {
    return this._poseSnapshot.view;
  }

  get cameraTelemetry() {
    return this._telemetry;
  }

  setProjection({ fovDegrees = this.fovDegrees, near = this.near, far = this.far, aspect = this.aspect } = {}) {
    this.fovDegrees = clampScalar(sanitizeFinite(fovDegrees, this.fovDegrees), 20, 110);
    this.near = Math.max(0.01, sanitizeFinite(near, this.near));
    this.far = Math.max(this.near + 1, sanitizeFinite(far, this.far));
    this.aspect = clampScalar(sanitizeFinite(aspect, this.aspect), 0.35, 3.5);
    this._telemetry.fovDegrees = this.fovDegrees;
    this._telemetry.near = this.near;
    this._telemetry.far = this.far;
    this._telemetry.aspect = this.aspect;
    return this;
  }

  commitPose(poseInput, threeCamera = null) {
    const view = this._poseSnapshot.writePose({
      ...poseInput,
      fovDegrees: poseInput.fovDegrees ?? this.fovDegrees,
      near: poseInput.near ?? this.near,
      far: poseInput.far ?? this.far,
      aspect: poseInput.aspect ?? this.aspect,
    });
    this.fovDegrees = view.fovDegrees;
    this.near = view.near;
    this.far = view.far;
    this.aspect = view.aspect;

    // 同步唯一权威 Transform（R4 单一主权）
    if (this.transform) {
      this.transform.setWorldPosition(view.position.x, view.position.y, view.position.z);
      this._scratchTargetPos.x = view.target.x;
      this._scratchTargetPos.y = view.target.y;
      this._scratchTargetPos.z = view.target.z;
      this.transform.lookAt(this._scratchTargetPos);
    }

    const t = this._telemetry;
    t.frameCount += 1;
    t.fovDegrees = view.fovDegrees;
    t.near = view.near;
    t.far = view.far;
    t.aspect = view.aspect;
    t.currentDistance = view.currentDistance;
    t.desiredDistance = view.desiredDistance;
    t.isWallBlocked = view.isWallBlocked;
    t.occludedDitherCount = view.occludedDitherCount;
    t.playerFadeOpacity = view.playerFadeOpacity;

    if (threeCamera) {
      this._poseSnapshot.syncToThreeCamera(threeCamera);
    }
    return view;
  }

  projectWorldPointToNdc(wx, wy, wz, out) {
    const view = this._poseSnapshot.view;
    return projectWorldPointToNdcInto(view.viewMatrix, view.projectionMatrix, wx, wy, wz, out);
  }

  applyOriginShift(dx, dy, dz) {
    this._poseSnapshot.applyOriginShift(dx, dy, dz);
  }

  syncToThreeCamera(threeCamera) {
    return this._poseSnapshot.syncToThreeCamera(threeCamera);
  }

  onDestroy() {
    this._telemetry.lockOnActive = false;
    this._telemetry.lockOnTargetId = null;
  }
}

export function createCameraComponent(options = {}) {
  return new CameraComponent(options);
}
