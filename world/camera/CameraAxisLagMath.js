// CameraAxisLagMath.js — FTEngine v0.5.8.0 L3 UE5 分轴相机滞后与瞬移防飞屏纯核心单元（<= 180L，0 DOM，0 Three.js，0 GC，0 空 catch）。
// 落实 DESIGN-ENG-FEEL-UE5-001 v1.1 + PM-FEEL #2：
//   1. 严格仅对跟踪枢轴位置施加水平(XZ)/垂直(Y)分轴指数阻尼，相机旋转永远 0ms 直通绝不眩晕；
//   2. 水平滞后施加 maxLagDistM 硬限幅，高速冲刺/翻滚永不甩丢主角；
//   3. 内置 resetLagToTarget(x,y,z)、applyOriginShift(dx,dy,dz) 及单帧位移 > teleportSnapDistM(默认4m) 自动瞬移防飞屏。

import { sanitizeFinite, clampScalar } from '../../core/NumericGuards.js';

export const DEFAULT_TELEPORT_SNAP_DIST_M = 4.0;
export const MAX_LAG_STEP_DT = 0.05;

export class CameraAxisLagSolver {
  constructor(options = {}) {
    this.horizLagSpeed = Math.max(0, sanitizeFinite(options.camHorizLagSpeed ?? options.horizLagSpeed, 14.0));
    this.vertLagSpeed = Math.max(0, sanitizeFinite(options.camVertLagSpeed ?? options.vertLagSpeed, 11.0));
    this.maxLagDistM = Math.max(0, sanitizeFinite(options.maxLagDistM, 0.35));
    this.teleportSnapDistM = Math.max(1.0, sanitizeFinite(options.teleportSnapDistM, DEFAULT_TELEPORT_SNAP_DIST_M));
    this.enabled = options.enabled !== false;

    this._initialized = false;
    this._lagX = 0;
    this._lagY = 0;
    this._lagZ = 0;
    this._lastTargetX = 0;
    this._lastTargetY = 0;
    this._lastTargetZ = 0;

    // 预分配零 GC 输出槽
    this.out = {
      x: 0,
      y: 0,
      z: 0,
      horizLagOffsetMeters: 0,
      vertLagOffsetMeters: 0,
      lagClamped: false,
      snappedByTeleport: false,
      rotationLagApplied: false,
    };
  }

  /**
   * 0ms 热切预设参数：绝不重置已建立的滞后坐标，防止切预设产生画面瞬跳。
   */
  applyPresetParams(preset = {}) {
    if (!preset || typeof preset !== 'object') return;
    if (preset.camHorizLagSpeed !== undefined) this.horizLagSpeed = Math.max(0, sanitizeFinite(preset.camHorizLagSpeed, this.horizLagSpeed));
    if (preset.camVertLagSpeed !== undefined) this.vertLagSpeed = Math.max(0, sanitizeFinite(preset.camVertLagSpeed, this.vertLagSpeed));
    if (preset.maxLagDistM !== undefined) this.maxLagDistM = Math.max(0, sanitizeFinite(preset.maxLagDistM, this.maxLagDistM));
    if (preset.teleportSnapDistM !== undefined) this.teleportSnapDistM = Math.max(1.0, sanitizeFinite(preset.teleportSnapDistM, this.teleportSnapDistM));
  }

  /**
   * 显式重置滞后点至目标坐标（传送 / 重生 / 过场切镜调用）。
   */
  resetLagToTarget(x, y, z) {
    const tx = sanitizeFinite(x, 0);
    const ty = sanitizeFinite(y, 0);
    const tz = sanitizeFinite(z, 0);
    this._lagX = tx;
    this._lagY = ty;
    this._lagZ = tz;
    this._lastTargetX = tx;
    this._lastTargetY = ty;
    this._lastTargetZ = tz;
    this._initialized = true;
    this.out.x = tx;
    this.out.y = ty;
    this.out.z = tz;
    this.out.horizLagOffsetMeters = 0;
    this.out.vertLagOffsetMeters = 0;
    this.out.lagClamped = false;
    this.out.snappedByTeleport = true;
    return this.out;
  }

  /**
   * 大世界 ±100m 原点漂移同步平移内部坐标，严格避免触发误判传送或镜头抖动。
   */
  applyOriginShift(dx, dy, dz) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    if (!this._initialized) return;
    this._lagX += sx;
    this._lagY += sy;
    this._lagZ += sz;
    this._lastTargetX += sx;
    this._lastTargetY += sy;
    this._lastTargetZ += sz;
    this.out.x += sx;
    this.out.y += sy;
    this.out.z += sz;
  }

  /**
   * 推进单帧分轴位置滞后求解（旋转永远 0ms 直通不经本求解器）。
   */
  step(targetX, targetY, targetZ, deltaSeconds = 1 / 60, instant = false) {
    const tx = sanitizeFinite(targetX, 0);
    const ty = sanitizeFinite(targetY, 0);
    const tz = sanitizeFinite(targetZ, 0);
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, MAX_LAG_STEP_DT);
    const out = this.out;
    out.lagClamped = false;
    out.snappedByTeleport = false;
    out.rotationLagApplied = false;

    if (!this.enabled || instant || !this._initialized) {
      return this.resetLagToTarget(tx, ty, tz);
    }

    // PM-FEEL #2：检测单帧目标位移 > teleportSnapDistM（默认 4.0m）自动瞬时重置防飞屏
    const jumpDist = Math.hypot(tx - this._lastTargetX, ty - this._lastTargetY, tz - this._lastTargetZ);
    if (jumpDist > this.teleportSnapDistM) {
      return this.resetLagToTarget(tx, ty, tz);
    }

    this._lastTargetX = tx;
    this._lastTargetY = ty;
    this._lastTargetZ = tz;

    // 水平 XZ 轴独立指数阻尼
    if (this.horizLagSpeed <= 0 || dt <= 0) {
      this._lagX = tx;
      this._lagZ = tz;
    } else {
      const alphaXZ = 1 - Math.exp(-this.horizLagSpeed * dt);
      this._lagX += (tx - this._lagX) * alphaXZ;
      this._lagZ += (tz - this._lagZ) * alphaXZ;
    }

    // 垂直 Y 轴独立软阻尼（显著吸收上下台阶与小跳颠簸）
    if (this.vertLagSpeed <= 0 || dt <= 0) {
      this._lagY = ty;
    } else {
      const alphaY = 1 - Math.exp(-this.vertLagSpeed * dt);
      this._lagY += (ty - this._lagY) * alphaY;
    }

    // 水平滞后硬限幅 maxLagDistM
    let offX = this._lagX - tx;
    let offZ = this._lagZ - tz;
    let horizDist = Math.hypot(offX, offZ);
    if (this.maxLagDistM > 0 && horizDist > this.maxLagDistM) {
      const scale = this.maxLagDistM / horizDist;
      offX *= scale;
      offZ *= scale;
      this._lagX = tx + offX;
      this._lagZ = tz + offZ;
      horizDist = this.maxLagDistM;
      out.lagClamped = true;
    } else if (this.maxLagDistM <= 0) {
      this._lagX = tx;
      this._lagZ = tz;
      horizDist = 0;
    }

    out.x = this._lagX;
    out.y = this._lagY;
    out.z = this._lagZ;
    out.horizLagOffsetMeters = horizDist;
    out.vertLagOffsetMeters = Math.abs(this._lagY - ty);
    return out;
  }
}

export function createCameraAxisLagSolver(options = {}) {
  return new CameraAxisLagSolver(options);
}
