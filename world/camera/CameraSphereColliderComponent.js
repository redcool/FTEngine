// CameraSphereColliderComponent.js — 相机物理外球体碰撞与切面滑移组件（FTEngine v0.5.1.0 · Phase M2 · <= 350L）。
// 第一性原理（DESIGN-ENG-WORLD-CAMERA-002 v2.1）：
//   1. 相机直接套半径 R∈[0.24, 0.28]m 物理球体，仅撞 4.1 大型实体层，4.2 细小物（<=0.30m）自动透传屏门透明；
//   2. Step 1 视线锚定求角色侧安全点 P_safe（防隔墙跟丢）；Step 2 MoveAndSlide 门框/斜墙/贴顶/地面切面滑移；
//   3. 门口零抽搐：遇阻 0 帧贴安全点，离障 0.24s 迟滞 + <=5.0m/s 温和限速滑回；0.8s 内 >=2 次翻转触发 Chatter Lock。

import { Component } from '@ft/common/scene-graph/index.js';
import { COLLISION_LAYERS } from '@ft/common/physics-core/PhysicsCoreContracts.js';
import { sanitizeFinite, clampScalar } from '../../core/NumericGuards.js';
import { computeCameraNearPlaneSphereRadius } from '../../physics/CameraSpringArm.js';
import {
  THIN_PROP_MAX_THICKNESS_METERS,
  classifyCameraColliderRole,
  castSolidCameraSphereHit,
  depenetrateCameraSphereInPlace,
} from './CameraColliderClassificationMath.js';

export { THIN_PROP_MAX_THICKNESS_METERS, classifyCameraColliderRole };

export const DEFAULT_RECOVERY_HYSTERESIS_SECONDS = 0.24;
export const DEFAULT_MAX_RECOVERY_SPEED_MPS = 5.0;
export const DEFAULT_CHATTER_WINDOW_SECONDS = 0.80;
export const DEFAULT_CHATTER_RELEASE_WALK_METERS = 0.75;
export const DEFAULT_CHATTER_RELEASE_YAW_RAD = (18 * Math.PI) / 180;

export class CameraSphereColliderComponent extends Component {
  constructor(options = {}) {
    super({ componentType: 'CameraSphereColliderComponent', enabled: options.enabled !== false });
    this.physicsWorld = options.physicsWorld || null;
    this.collisionMask = (options.collisionMask ?? COLLISION_LAYERS.CAMERA_COLLISION) >>> 0;
    this.wallMarginMeters = Math.max(0.005, sanitizeFinite(options.wallMarginMeters, 0.02));
    this.minArmLengthMeters = Math.max(0.18, sanitizeFinite(options.minArmLengthMeters, 0.35));
    this.recoveryHysteresisSeconds = Math.max(0, sanitizeFinite(options.recoveryHysteresisSeconds, DEFAULT_RECOVERY_HYSTERESIS_SECONDS));
    this.maxRecoverySpeedMps = Math.max(0.5, sanitizeFinite(options.maxRecoverySpeedMps, DEFAULT_MAX_RECOVERY_SPEED_MPS));
    this.penetrationInSec = clampScalar(sanitizeFinite(options.penetrationInSec, 0.025), 0, 0.03);
    this.penetrationOutSec = clampScalar(sanitizeFinite(options.penetrationOutSec, 0.28), 0.08, 0.80);
    this.chatterWindowSeconds = Math.max(0.2, sanitizeFinite(options.chatterWindowSeconds, DEFAULT_CHATTER_WINDOW_SECONDS));
    this.chatterReleaseWalkMeters = Math.max(0.2, sanitizeFinite(options.chatterReleaseWalkMeters, DEFAULT_CHATTER_RELEASE_WALK_METERS));
    this.chatterReleaseYawRad = Math.max(0.05, sanitizeFinite(options.chatterReleaseYawRad, DEFAULT_CHATTER_RELEASE_YAW_RAD));
    this.minGroundClearanceMeters = Math.max(0.05, sanitizeFinite(options.minGroundClearanceMeters, 0.32));

    this.radiusMeters = Number.isFinite(Number(options.radiusMeters))
      ? clampScalar(Number(options.radiusMeters), 0.24, 0.28)
      : clampScalar(computeCameraNearPlaneSphereRadius(options), 0.24, 0.28);

    this._currentDistance = Math.max(this.minArmLengthMeters, sanitizeFinite(options.initialDistanceMeters, 5.2));
    this._clearHoldSeconds = 0;
    this._clockSeconds = 0;
    this._lastTrend = 0;
    this._flipTimestamps = new Float64Array(4);
    this._flipHead = 0;
    this._flipCount = 0;
    this._chatterLocked = false;
    this._chatterAnchorX = 0;
    this._chatterAnchorZ = 0;
    this._chatterAnchorYaw = 0;
    this._chatterLockDistance = this._currentDistance;
    this._lastGlideVelocityMps = 0;
    this._lastDepenetrationCount = 0;
    this._lastQueryMs = 0;

    this._scratchOrigin = { x: 0, y: 0, z: 0 };
    this._scratchDir = { x: 0, y: 0, z: 1 };
    this._scratchPos = { x: 0, y: 0, z: 0 };
    this._scratchCandidate = { x: 0, y: 0, z: 0 };
    this._result = {
      cameraPosition: { x: 0, y: 1.6, z: 5.2 },
      safePoint: { x: 0, y: 1.6, z: 5.2 },
      idealPoint: { x: 0, y: 1.6, z: 5.2 },
      safePivot: { x: 0, y: 1.28, z: 0 },
      armDirection: { x: 0, y: 0.25, z: 1 },
      currentDistance: this._currentDistance,
      allowedDistance: this._currentDistance,
      blocked: false,
      ceilingGlided: false,
      doorwaySlid: false,
      chatterLocked: false,
      glideVelocityMps: 0,
      depenetrationCount: 0,
      effectiveCeilingY: null,
      hitColliderId: null,
      hitNormal: null,
      radiusMeters: this.radiusMeters,
      skippedThinPropIds: [],
      queryDurationMs: 0,
    };
  }

  updateProjectionMetrics({ nearMeters, fovDegrees, aspect, safetyMarginMeters } = {}) {
    this.radiusMeters = clampScalar(
      computeCameraNearPlaneSphereRadius({ nearMeters, fovDegrees, aspect, safetyMarginMeters, minRadiusMeters: 0.24, maxRadiusMeters: 0.28 }),
      0.24,
      0.28,
    );
    this._result.radiusMeters = this.radiusMeters;
    return this.radiusMeters;
  }

  /**
   * 同步 UE5 预设的非对称避障回弹参数（缩臂保 <=0.03s 0穿面，伸臂按 penetrationOutSec 柔和回弹）。
   */
  setPenetrationResponse({ penetrationInSec, penetrationOutSec } = {}) {
    if (penetrationInSec !== undefined) this.penetrationInSec = clampScalar(sanitizeFinite(penetrationInSec, 0.025), 0, 0.03);
    if (penetrationOutSec !== undefined) {
      this.penetrationOutSec = clampScalar(sanitizeFinite(penetrationOutSec, 0.28), 0.08, 0.80);
      this.recoveryHysteresisSeconds = clampScalar(this.penetrationOutSec * 0.65, 0.10, 0.36);
      this.maxRecoverySpeedMps = clampScalar(1.45 / this.penetrationOutSec, 2.5, 6.5);
    }
  }

  applyOriginShift(dx, dy, dz) {
    this._chatterAnchorX += dx;
    this._chatterAnchorZ += dz;
    this._result.cameraPosition.x += dx; this._result.cameraPosition.y += dy; this._result.cameraPosition.z += dz;
    this._result.safePoint.x += dx; this._result.safePoint.y += dy; this._result.safePoint.z += dz;
    this._result.idealPoint.x += dx; this._result.idealPoint.y += dy; this._result.idealPoint.z += dz;
    this._result.safePivot.x += dx; this._result.safePivot.y += dy; this._result.safePivot.z += dz;
  }

  _recordFlipAndEvaluateChatter(trend, pivotX, pivotZ, yawRad) {
    if (trend === 0 || trend === this._lastTrend) return;
    if (this._lastTrend !== 0) {
      this._flipTimestamps[this._flipHead] = this._clockSeconds;
      this._flipHead = (this._flipHead + 1) & 3;
      if (this._flipCount < 4) this._flipCount += 1;
      let recentFlips = 0;
      for (let i = 0; i < this._flipCount; i += 1) {
        if (this._clockSeconds - this._flipTimestamps[i] <= this.chatterWindowSeconds) recentFlips += 1;
      }
      if (recentFlips >= 2 && !this._chatterLocked) {
        this._chatterLocked = true;
        this._chatterAnchorX = pivotX;
        this._chatterAnchorZ = pivotZ;
        this._chatterAnchorYaw = yawRad;
        this._chatterLockDistance = this._currentDistance;
      }
    }
    this._lastTrend = trend;
  }

  _updateChatterLockRelease(pivotX, pivotZ, yawRad, desiredDistance) {
    if (!this._chatterLocked) return;
    const walked = Math.hypot(pivotX - this._chatterAnchorX, pivotZ - this._chatterAnchorZ);
    let dyaw = Math.abs(yawRad - this._chatterAnchorYaw);
    while (dyaw > Math.PI) dyaw = Math.abs(dyaw - Math.PI * 2);
    if (walked >= this.chatterReleaseWalkMeters || dyaw >= this.chatterReleaseYawRad || desiredDistance < this._chatterLockDistance - 0.25) {
      this._chatterLocked = false;
      this._flipCount = 0;
      this._lastTrend = 0;
    }
  }

  solve({
    torsoAnchor = null,
    pivotPosition,
    armDirection,
    desiredDistance = 5.2,
    deltaSeconds = 1 / 60,
    instant = false,
    ceilingHeightMeters = null,
    groundHeight = null,
    groundHeightSampler = null,
    orbitYawRad = 0,
  }) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, 0.1);
    this._clockSeconds += dt;

    const res = this._result;
    res.skippedThinPropIds.length = 0;

    const sp = res.safePivot;
    sp.x = sanitizeFinite(pivotPosition?.x, 0);
    sp.y = sanitizeFinite(pivotPosition?.y, 1.28);
    sp.z = sanitizeFinite(pivotPosition?.z, 0);

    // 防嵌墙安全 Pivot 预扫
    if (torsoAnchor && this.physicsWorld) {
      const tx = sanitizeFinite(torsoAnchor.x, sp.x);
      const ty = sanitizeFinite(torsoAnchor.y, sp.y);
      const tz = sanitizeFinite(torsoAnchor.z, sp.z);
      const ox = sp.x - tx; const oy = sp.y - ty; const oz = sp.z - tz;
      const oLen = Math.hypot(ox, oy, oz);
      if (oLen > 1e-4) {
        this._scratchOrigin.x = tx; this._scratchOrigin.y = ty; this._scratchOrigin.z = tz;
        this._scratchDir.x = ox / oLen; this._scratchDir.y = oy / oLen; this._scratchDir.z = oz / oLen;
        const pHit = castSolidCameraSphereHit(
          this.physicsWorld, this.collisionMask, this._scratchOrigin, this._scratchDir,
          Math.max(0.16, this.radiusMeters * 0.72), oLen, res.skippedThinPropIds,
        );
        if (pHit) {
          const safeOff = Math.max(0, pHit.distance - this.wallMarginMeters);
          sp.x = tx + this._scratchDir.x * safeOff;
          sp.y = ty + this._scratchDir.y * safeOff;
          sp.z = tz + this._scratchDir.z * safeOff;
        }
      }
    }

    let dx = sanitizeFinite(armDirection?.x, 0);
    let dy = sanitizeFinite(armDirection?.y, 0.25);
    let dz = sanitizeFinite(armDirection?.z, 1);
    const dLen = Math.hypot(dx, dy, dz);
    if (dLen > 1e-5) { dx /= dLen; dy /= dLen; dz /= dLen; } else { dx = 0; dy = 0.25; dz = 0.968246; }

    const desiredDist = Math.max(this.minArmLengthMeters, sanitizeFinite(desiredDistance, 5.2));
    res.idealPoint.x = sp.x + dx * desiredDist;
    res.idealPoint.y = sp.y + dy * desiredDist;
    res.idealPoint.z = sp.z + dz * desiredDist;

    let effectiveCeilingY = ceilingHeightMeters !== null && ceilingHeightMeters !== undefined && Number.isFinite(Number(ceilingHeightMeters))
      ? Number(ceilingHeightMeters) - this.radiusMeters - this.wallMarginMeters
      : null;

    this._scratchDir.x = dx; this._scratchDir.y = dy; this._scratchDir.z = dz;
    let hit = castSolidCameraSphereHit(this.physicsWorld, this.collisionMask, sp, this._scratchDir, this.radiusMeters, desiredDist, res.skippedThinPropIds);
    let ceilingGlided = false;
    let doorwaySlid = false;
    let allowedDist = desiredDist;

    // 贴顶滑移：命中天花板下表面压平向上分量，禁止推上屋顶
    if (hit && hit.normal && hit.normal.y < -0.5 && dy > 0.02) {
      const contactY = (Number.isFinite(hit.point?.y) ? hit.point.y : sp.y + dy * hit.distance + this.radiusMeters) - this.radiusMeters - this.wallMarginMeters;
      effectiveCeilingY = effectiveCeilingY !== null ? Math.min(effectiveCeilingY, contactY) : contactY;
      const maxDy = Math.max(-0.2, effectiveCeilingY - sp.y);
      if (Math.hypot(dx, dz) > 1e-4 && maxDy >= 0) {
        const gx = dx * desiredDist; const gy = Math.min(dy * desiredDist, maxDy); const gz = dz * desiredDist;
        const gLen = Math.max(this.minArmLengthMeters, Math.min(desiredDist, Math.hypot(gx, gy, gz)));
        dx = gx / gLen; dy = gy / gLen; dz = gz / gLen;
        this._scratchDir.x = dx; this._scratchDir.y = dy; this._scratchDir.z = dz;
        hit = castSolidCameraSphereHit(this.physicsWorld, this.collisionMask, sp, this._scratchDir, this.radiusMeters, gLen, res.skippedThinPropIds);
        ceilingGlided = true;
        if (!hit) allowedDist = gLen;
      }
    }

    // 门框侧边球体切向让道
    if (hit && hit.normal && Math.abs(hit.normal.y) < 0.4 && hit.distance > 0.45 && hit.distance < desiredDist * 0.92) {
      const slideOff = this.radiusMeters + 0.08;
      const sx = dx * desiredDist + hit.normal.x * slideOff;
      const sy = dy * desiredDist;
      const sz = dz * desiredDist + hit.normal.z * slideOff;
      const sLen = Math.hypot(sx, sy, sz);
      if (sLen > 1e-4) {
        this._scratchDir.x = sx / sLen; this._scratchDir.y = sy / sLen; this._scratchDir.z = sz / sLen;
        const slidHit = castSolidCameraSphereHit(this.physicsWorld, this.collisionMask, sp, this._scratchDir, this.radiusMeters, Math.min(desiredDist, sLen), null);
        if (!slidHit || slidHit.distance > hit.distance + 0.65) {
          dx = this._scratchDir.x; dy = this._scratchDir.y; dz = this._scratchDir.z;
          hit = slidHit;
          doorwaySlid = true;
        }
      }
    }

    const blocked = Boolean(hit);
    if (hit) allowedDist = clampScalar(hit.distance - this.wallMarginMeters, this.minArmLengthMeters, desiredDist);

    if (effectiveCeilingY !== null && sp.y + dy * allowedDist > effectiveCeilingY && dy > 1e-4) {
      const clampedY = Math.max(sp.y, effectiveCeilingY) - sp.y;
      const gx = dx * allowedDist; const gz = dz * allowedDist;
      const gLen = Math.hypot(gx, clampedY, gz);
      if (gLen > 1e-4) {
        dx = gx / gLen; dy = clampedY / gLen; dz = gz / gLen;
        allowedDist = clampScalar(gLen, this.minArmLengthMeters, desiredDist);
        ceilingGlided = true;
      }
    }

    res.safePoint.x = sp.x + dx * allowedDist;
    res.safePoint.y = sp.y + dy * allowedDist;
    res.safePoint.z = sp.z + dz * allowedDist;

    this._updateChatterLockRelease(sp.x, sp.z, orbitYawRad, desiredDist);
    const prevDist = this._currentDistance;
    let glideVel = 0;

    if (instant) {
      this._currentDistance = allowedDist;
      this._clearHoldSeconds = 0; this._chatterLocked = false; this._flipCount = 0; this._lastTrend = 0;
    } else if (allowedDist < this._currentDistance - 1e-4) {
      this._recordFlipAndEvaluateChatter(-1, sp.x, sp.z, orbitYawRad);
      this._currentDistance = allowedDist;
      this._clearHoldSeconds = 0;
      if (this._chatterLocked && allowedDist < this._chatterLockDistance) this._chatterLockDistance = allowedDist;
    } else if (allowedDist > this._currentDistance + 1e-4) {
      const targetCap = this._chatterLocked ? Math.min(allowedDist, this._chatterLockDistance) : allowedDist;
      if (targetCap > this._currentDistance + 1e-4) {
        this._clearHoldSeconds += dt;
        if (this._clearHoldSeconds >= this.recoveryHysteresisSeconds) {
          this._recordFlipAndEvaluateChatter(1, sp.x, sp.z, orbitYawRad);
          if (!this._chatterLocked) {
            const delta = Math.min(this.maxRecoverySpeedMps * dt, targetCap - this._currentDistance);
            this._currentDistance = clampScalar(this._currentDistance + delta, this.minArmLengthMeters, targetCap);
            glideVel = dt > 1e-5 ? (this._currentDistance - prevDist) / dt : 0;
          }
        }
      }
    } else {
      this._clearHoldSeconds = 0;
    }

    const pos = this._scratchPos;
    pos.x = sp.x + dx * this._currentDistance;
    pos.y = sp.y + dy * this._currentDistance;
    pos.z = sp.z + dz * this._currentDistance;
    if (effectiveCeilingY !== null && pos.y > effectiveCeilingY) pos.y = effectiveCeilingY;

    const explicitGround = groundHeight !== null && groundHeight !== undefined && Number.isFinite(Number(groundHeight));
    const sampledGroundY = explicitGround ? Number(groundHeight) : typeof groundHeightSampler === 'function' ? Number(groundHeightSampler(pos.x, pos.z)) : NaN;
    if (Number.isFinite(sampledGroundY)) {
      const minY = sampledGroundY + this.minGroundClearanceMeters;
      if (pos.y < minY) pos.y = effectiveCeilingY !== null ? Math.min(effectiveCeilingY, minY) : minY;
    }

    const depenCount = depenetrateCameraSphereInPlace({
      physicsWorld: this.physicsWorld, collisionMask: this.collisionMask, radiusMeters: this.radiusMeters,
      camPos: pos, safePivot: sp, ceilingLimitY: effectiveCeilingY,
      scratchCandidate: this._scratchCandidate, scratchDir: this._scratchDir,
    });
    if (depenCount > 0) {
      this._currentDistance = clampScalar(Math.hypot(pos.x - sp.x, pos.y - sp.y, pos.z - sp.z), this.minArmLengthMeters, desiredDist);
    }

    this._lastGlideVelocityMps = glideVel;
    this._lastDepenetrationCount = depenCount;
    this._lastQueryMs = typeof performance !== 'undefined' ? performance.now() - t0 : 0;

    res.cameraPosition.x = pos.x; res.cameraPosition.y = pos.y; res.cameraPosition.z = pos.z;
    res.armDirection.x = dx; res.armDirection.y = dy; res.armDirection.z = dz;
    res.currentDistance = this._currentDistance;
    res.allowedDistance = allowedDist;
    res.blocked = blocked;
    res.ceilingGlided = ceilingGlided;
    res.doorwaySlid = doorwaySlid;
    res.chatterLocked = this._chatterLocked;
    res.glideVelocityMps = glideVel;
    res.depenetrationCount = depenCount;
    res.effectiveCeilingY = effectiveCeilingY;
    res.hitColliderId = hit ? hit.colliderId : null;
    res.hitNormal = hit ? hit.normal : null;
    res.queryDurationMs = this._lastQueryMs;
    return res;
  }

  getDiagnostics() {
    return {
      radiusMeters: this.radiusMeters,
      currentDistance: this._currentDistance,
      chatterLocked: this._chatterLocked,
      lastGlideVelocityMps: this._lastGlideVelocityMps,
      lastDepenetrationCount: this._lastDepenetrationCount,
      lastQueryDurationMs: this._lastQueryMs,
    };
  }
}

export function createCameraSphereColliderComponent(options = {}) {
  return new CameraSphereColliderComponent(options);
}
