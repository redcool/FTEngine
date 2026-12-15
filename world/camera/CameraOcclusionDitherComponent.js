// CameraOcclusionDitherComponent.js — 4.2 小型物与极近距角色屏门透明组件（FTEngine v0.5.1.0 · Phase M2 · <= 240L）。
// 核心职责：
//   1. 继承 @ft/common/scene-graph Component，扫描相机球心 → 2 号角色间全部 4.2 小型物（CAMERA_DITHER + 细栏杆/细柱 <=0.30m）；
//   2. 当 4.1 实墙把相机挤至距角色 < 1.1m 时，自动对 2 号角色执行平滑屏门淡出（minOpacity = 0.12）；
//   3. 严守透明纪律：写入材质 uDitherOpacity 时始终保持 depthWrite = true 与 transparent = false，绝不破坏 Early-Z 与排序；
//   4. 稳态热路径复用 Set / 数组与 Map 槽位，严格 0 GC。

import { Component } from '@ft/common/scene-graph/index.js';
import { COLLISION_LAYERS } from '@ft/common/physics-core/PhysicsCoreContracts.js';
import { sanitizeFinite, clampScalar } from '../../core/NumericGuards.js';
import { classifyCameraColliderRole } from './CameraSphereColliderComponent.js';

export class CameraOcclusionDitherComponent extends Component {
  constructor(options = {}) {
    super({ componentType: 'CameraOcclusionDitherComponent', enabled: options.enabled !== false });
    this.physicsWorld = options.physicsWorld || null;
    this.ditherLayerMask = (options.ditherLayerMask ?? (COLLISION_LAYERS.CAMERA_DITHER | COLLISION_LAYERS.CAMERA_COLLISION)) >>> 0;
    this.sweepRadiusMeters = Math.max(0.05, sanitizeFinite(options.sweepRadiusMeters, 0.22));
    this.fadeDurationSeconds = Math.max(0.02, sanitizeFinite(options.fadeDurationSeconds, 0.15));
    this.occluderTargetOpacity = clampScalar(sanitizeFinite(options.occluderTargetOpacity, 0.22), 0.05, 0.9);
    this.playerFadeStartDistanceMeters = Math.max(0.4, sanitizeFinite(options.playerFadeStartDistanceMeters, 1.1));
    this.playerFadeMinDistanceMeters = Math.max(0.15, sanitizeFinite(options.playerFadeMinDistanceMeters, 0.35));
    this.playerMinOpacity = clampScalar(sanitizeFinite(options.playerMinOpacity, 0.12), 0.05, 0.9);

    this._entityStates = new Map();
    this._occludedIdSet = new Set();
    this._activeEntities = [];
    this._playerCurrentOpacity = 1.0;
    this._playerTargetOpacity = 1.0;

    this._scratchDir = { x: 0, y: 0, z: -1 };
    this._result = {
      cameraToPivotDistance: 5.2,
      playerOpacity: 1.0,
      playerEarlyZSafe: true,
      activeDitherEntities: this._activeEntities,
      occludedCount: 0,
    };
  }

  _stepOpacity(current, target, dt) {
    if (dt <= 0) return target;
    const maxStep = dt / this.fadeDurationSeconds;
    const diff = target - current;
    const next = clampScalar(Math.abs(diff) <= maxStep ? target : current + Math.sign(diff) * maxStep, 0, 1);
    return next >= 0.999 ? 1.0 : next;
  }

  updateOcclusion({
    cameraPosition,
    pivotPosition,
    deltaSeconds = 1 / 60,
    excludeIds = null,
    extraDitherIds = null,
  }) {
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, 0.1);
    const cx = sanitizeFinite(cameraPosition?.x, 0);
    const cy = sanitizeFinite(cameraPosition?.y, 0);
    const cz = sanitizeFinite(cameraPosition?.z, 0);
    const px = sanitizeFinite(pivotPosition?.x, 0);
    const py = sanitizeFinite(pivotPosition?.y, 0);
    const pz = sanitizeFinite(pivotPosition?.z, 0);

    const dx = px - cx;
    const dy = py - cy;
    const dz = pz - cz;
    const dist = Math.hypot(dx, dy, dz);

    // 1. 极近距 (<1.1m) 2 号角色自身屏门淡出
    if (dist < this.playerFadeStartDistanceMeters) {
      const span = Math.max(0.05, this.playerFadeStartDistanceMeters - this.playerFadeMinDistanceMeters);
      const t = clampScalar((dist - this.playerFadeMinDistanceMeters) / span, 0, 1);
      this._playerTargetOpacity = this.playerMinOpacity + (1.0 - this.playerMinOpacity) * t;
    } else {
      this._playerTargetOpacity = 1.0;
    }
    this._playerCurrentOpacity = this._stepOpacity(this._playerCurrentOpacity, this._playerTargetOpacity, dt);

    // 2. 扫描 4.2 小型物（CAMERA_DITHER 层 + 细栏杆/细柱）
    this._occludedIdSet.clear();
    if (extraDitherIds && extraDitherIds.length > 0) {
      for (let i = 0; i < extraDitherIds.length; i += 1) {
        const id = extraDitherIds[i];
        if (!excludeIds || !excludeIds.has(id)) this._occludedIdSet.add(id);
      }
    }

    if (this.physicsWorld && dist > 0.15 && typeof this.physicsWorld.sphereCastAll === 'function') {
      this._scratchDir.x = dx / dist;
      this._scratchDir.y = dy / dist;
      this._scratchDir.z = dz / dist;
      const hits = this.physicsWorld.sphereCastAll(cameraPosition, this._scratchDir, this.sweepRadiusMeters, Math.max(0.05, dist - 0.15), {
        layerMask: this.ditherLayerMask,
        includeDynamic: true,
      });
      const getRec = typeof this.physicsWorld.getStaticCollider === 'function' ? (id) => this.physicsWorld.getStaticCollider(id) : null;
      for (let i = 0; i < hits.length; i += 1) {
        const h = hits[i];
        const id = h.colliderId;
        if (excludeIds && excludeIds.has(id)) continue;
        const rec = getRec ? getRec(id) : null;
        if (classifyCameraColliderRole(rec, h) === 'dither') {
          this._occludedIdSet.add(id);
        }
      }
    }

    // 3. 原地更新每实体平滑不透明度（恢复 1.0 后自动回收条目）
    for (const id of this._occludedIdSet) {
      let st = this._entityStates.get(id);
      if (!st) {
        st = { id, opacity: 1.0, targetOpacity: this.occluderTargetOpacity, occluded: true, earlyZSafe: true };
        this._entityStates.set(id, st);
      }
      st.targetOpacity = this.occluderTargetOpacity;
      st.occluded = true;
    }

    this._activeEntities.length = 0;
    for (const [id, st] of this._entityStates.entries()) {
      if (!this._occludedIdSet.has(id)) {
        st.targetOpacity = 1.0;
        st.occluded = false;
      }
      st.opacity = this._stepOpacity(st.opacity, st.targetOpacity, dt);
      st.earlyZSafe = st.opacity >= 0.999;
      if (!st.occluded && st.earlyZSafe) {
        this._entityStates.delete(id);
      } else {
        this._activeEntities.push(st);
      }
    }

    this._result.cameraToPivotDistance = dist;
    this._result.playerOpacity = this._playerCurrentOpacity;
    this._result.playerEarlyZSafe = this._playerCurrentOpacity >= 0.999;
    this._result.occludedCount = this._occludedIdSet.size;
    return this._result;
  }

  applyDitherOpacityToMaterial(material, opacity) {
    if (!material || typeof material !== 'object') return false;
    const clamped = opacity >= 0.999 ? 1.0 : clampScalar(sanitizeFinite(opacity, 1.0), 0, 1);
    if (!material.userData || typeof material.userData !== 'object') {
      material.userData = {};
    }
    material.userData.ditherOpacity = clamped;
    if (material.uniforms && material.uniforms.uDitherOpacity) {
      material.uniforms.uDitherOpacity.value = clamped;
    }
    // 铁律：屏门 AlphaTest 永不关闭 depthWrite，禁止切 transparent=true 造成排序鬼影
    if ('depthWrite' in material) material.depthWrite = true;
    if ('transparent' in material && material.userData.ditherScreenDoor === true) material.transparent = false;
    return true;
  }

  getEntityOpacity(entityId) {
    const st = this._entityStates.get(entityId);
    return st ? st.opacity : 1.0;
  }

  reset() {
    this._entityStates.clear();
    this._occludedIdSet.clear();
    this._activeEntities.length = 0;
    this._playerCurrentOpacity = 1.0;
    this._playerTargetOpacity = 1.0;
  }

  onDestroy() {
    this.reset();
  }

  getDiagnostics() {
    return {
      ditherLayerMask: this.ditherLayerMask,
      fadeDurationSeconds: this.fadeDurationSeconds,
      playerOpacity: this._playerCurrentOpacity,
      trackedOccluderCount: this._entityStates.size,
      depthWritePreserved: true,
    };
  }
}

export function createCameraOcclusionDitherComponent(options = {}) {
  return new CameraOcclusionDitherComponent(options);
}
