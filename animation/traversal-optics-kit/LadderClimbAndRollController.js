// LadderClimbAndRollController.js — 纯逻辑梯子攀爬/速降、矮台翻越（Mantle）与精准翻滚无敌帧状态机。
// 职责：
//   1. 统一服务 FeiTuGameWorld（v0.2.0.0 钢骨村 7 动作学习关 + B05 哨塔铁梯攀爬 + 残犬精准翻滚）与 FeiTuGamePrj_rpg。
//   2. 零 DOM / Three.js / WebGL 依赖，可在 Node 下毫秒级执行完整状态机单测。
//   3. 原生支持 world-streaming 100m 整格原点漂移（applyOriginShift），杜绝跨区块攀爬脱手或瞬移。

import { ACTION_BITS, hasActionBit } from '../../core/InputActionContract.js';

export const TRAVERSAL_STATES = Object.freeze({
  GROUNDED: 'grounded',
  CLIMBING_LADDER: 'climbing_ladder',
  FAST_SLIDE: 'fast_slide',
  MANTLING: 'mantling',
  ROLLING: 'rolling',
});

export const DEFAULT_TRAVERSAL_CONFIG = Object.freeze({
  defaultClimbSpeedMetersPerSec: 2.35,
  defaultFastSlideSpeedMetersPerSec: 6.2,
  defaultEntryRadiusMeters: 1.25,
  defaultMantleDurationSeconds: 0.42,
  defaultRollDurationSeconds: 0.52,
  defaultRollSpeedMetersPerSec: 7.4,
  defaultRollStaminaCost: 22,
  defaultRollCooldownSeconds: 0.18,
  defaultInvulnerabilityStartSeconds: 0.04,
  defaultInvulnerabilityEndSeconds: 0.34,
  defaultPerfectDodgeWindowSeconds: 0.22,
  defaultPerfectDodgeStaminaRefund: 10,
});

function sanitizeFinite(value, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function clampScalar(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

function cloneVec3(vec, fallback = { x: 0, y: 0, z: 0 }) {
  return {
    x: sanitizeFinite(vec?.x, fallback.x),
    y: sanitizeFinite(vec?.y, fallback.y),
    z: sanitizeFinite(vec?.z, fallback.z),
  };
}

function lerpScalar(a, b, t) {
  return a + (b - a) * t;
}

function easeOutCubic(t) {
  const u = 1 - clampScalar(t, 0, 1);
  return 1 - u * u * u;
}

function smoothstep(edge0, edge1, x) {
  const t = clampScalar((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function distance3D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function normalizeDirectionXZ(dir) {
  const x = sanitizeFinite(dir?.x, 0);
  const z = sanitizeFinite(dir?.z, 0);
  const len = Math.hypot(x, z);
  if (len < 1e-5) {
    return { x: 0, z: 1 };
  }
  return { x: x / len, z: z / len };
}

/**
 * 标准化梯子锚点定义，确保顶/底安全落脚点齐备且支持整格原点漂移平移。
 * @param {object} spec - 梯子规格。
 * @param {object} config - 默认配置。
 * @returns {object} 规范化梯子对象。
 */
function normalizeLadderAnchor(spec, config) {
  if (!spec || typeof spec.id !== 'string' || !spec.id.trim()) {
    throw new Error('registerLadder 需要提供非空字符串 id');
  }

  const basePos = cloneVec3(spec.basePos);
  const topPos = cloneVec3(spec.topPos, { x: basePos.x, y: basePos.y + 3.56, z: basePos.z });
  const heightMeters = Math.max(0.5, topPos.y - basePos.y);
  const facingYawRadians = sanitizeFinite(spec.facingYawRadians, 0);
  const forwardX = Math.sin(facingYawRadians);
  const forwardZ = Math.cos(facingYawRadians);

  const topExitPos = spec.topExitPos
    ? cloneVec3(spec.topExitPos)
    : {
        x: topPos.x + forwardX * 0.78,
        y: topPos.y,
        z: topPos.z + forwardZ * 0.78,
      };
  const bottomExitPos = spec.bottomExitPos
    ? cloneVec3(spec.bottomExitPos)
    : {
        x: basePos.x - forwardX * 0.65,
        y: basePos.y,
        z: basePos.z - forwardZ * 0.65,
      };

  return {
    id: spec.id.trim(),
    basePos,
    topPos,
    topExitPos,
    bottomExitPos,
    heightMeters,
    facingYawRadians,
    entryRadiusMeters: Math.max(
      0.3,
      sanitizeFinite(spec.entryRadiusMeters, config.defaultEntryRadiusMeters)
    ),
    climbSpeedMetersPerSec: Math.max(
      0.4,
      sanitizeFinite(spec.climbSpeedMetersPerSec, config.defaultClimbSpeedMetersPerSec)
    ),
    fastSlideSpeedMetersPerSec: Math.max(
      1.0,
      sanitizeFinite(spec.fastSlideSpeedMetersPerSec, config.defaultFastSlideSpeedMetersPerSec)
    ),
  };
}

/**
 * 创建攀爬、矮台翻越与翻滚无敌帧统一控制器。
 * @param {object} [options] - 控制器参数与回调。
 * @returns {object} LadderClimbAndRollController 实例。
 */
export function createLadderClimbAndRollController(options = {}) {
  const config = Object.freeze({
    defaultClimbSpeedMetersPerSec: Math.max(
      0.4,
      sanitizeFinite(
        options.defaultClimbSpeedMetersPerSec,
        DEFAULT_TRAVERSAL_CONFIG.defaultClimbSpeedMetersPerSec
      )
    ),
    defaultFastSlideSpeedMetersPerSec: Math.max(
      1.0,
      sanitizeFinite(
        options.defaultFastSlideSpeedMetersPerSec,
        DEFAULT_TRAVERSAL_CONFIG.defaultFastSlideSpeedMetersPerSec
      )
    ),
    defaultEntryRadiusMeters: Math.max(
      0.3,
      sanitizeFinite(options.defaultEntryRadiusMeters, DEFAULT_TRAVERSAL_CONFIG.defaultEntryRadiusMeters)
    ),
    defaultMantleDurationSeconds: Math.max(
      0.15,
      sanitizeFinite(
        options.defaultMantleDurationSeconds,
        DEFAULT_TRAVERSAL_CONFIG.defaultMantleDurationSeconds
      )
    ),
    defaultRollDurationSeconds: Math.max(
      0.2,
      sanitizeFinite(
        options.defaultRollDurationSeconds,
        DEFAULT_TRAVERSAL_CONFIG.defaultRollDurationSeconds
      )
    ),
    defaultRollSpeedMetersPerSec: Math.max(
      1.5,
      sanitizeFinite(
        options.defaultRollSpeedMetersPerSec,
        DEFAULT_TRAVERSAL_CONFIG.defaultRollSpeedMetersPerSec
      )
    ),
    defaultRollStaminaCost: Math.max(
      0,
      sanitizeFinite(options.defaultRollStaminaCost, DEFAULT_TRAVERSAL_CONFIG.defaultRollStaminaCost)
    ),
    defaultRollCooldownSeconds: Math.max(
      0,
      sanitizeFinite(
        options.defaultRollCooldownSeconds,
        DEFAULT_TRAVERSAL_CONFIG.defaultRollCooldownSeconds
      )
    ),
    defaultInvulnerabilityStartSeconds: Math.max(
      0,
      sanitizeFinite(
        options.defaultInvulnerabilityStartSeconds,
        DEFAULT_TRAVERSAL_CONFIG.defaultInvulnerabilityStartSeconds
      )
    ),
    defaultInvulnerabilityEndSeconds: Math.max(
      0.05,
      sanitizeFinite(
        options.defaultInvulnerabilityEndSeconds,
        DEFAULT_TRAVERSAL_CONFIG.defaultInvulnerabilityEndSeconds
      )
    ),
    defaultPerfectDodgeWindowSeconds: Math.max(
      0.05,
      sanitizeFinite(
        options.defaultPerfectDodgeWindowSeconds,
        DEFAULT_TRAVERSAL_CONFIG.defaultPerfectDodgeWindowSeconds
      )
    ),
    defaultPerfectDodgeStaminaRefund: Math.max(
      0,
      sanitizeFinite(
        options.defaultPerfectDodgeStaminaRefund,
        DEFAULT_TRAVERSAL_CONFIG.defaultPerfectDodgeStaminaRefund
      )
    ),
  });

  const onPerfectDodge = typeof options.onPerfectDodge === 'function' ? options.onPerfectDodge : null;
  const onStateChanged = typeof options.onStateChanged === 'function' ? options.onStateChanged : null;

  const laddersById = new Map();

  let currentState = TRAVERSAL_STATES.GROUNDED;
  let currentPosition = { x: 0, y: 0, z: 0 };
  let currentYawRadians = 0;

  // 梯子状态
  let activeLadderId = null;
  let climbProgress = 0;

  // 矮台翻越状态
  let mantleStartPos = { x: 0, y: 0, z: 0 };
  let mantleTargetPos = { x: 0, y: 0, z: 0 };
  let mantleElapsedSeconds = 0;
  let mantleDurationSeconds = config.defaultMantleDurationSeconds;

  // 翻滚与无敌帧状态
  let rollDirectionXZ = { x: 0, z: 1 };
  let rollElapsedSeconds = 0;
  let rollDurationSeconds = config.defaultRollDurationSeconds;
  let rollSpeedMetersPerSec = config.defaultRollSpeedMetersPerSec;
  let rollCooldownRemaining = 0;
  const evadedAttackIdsInCurrentRoll = new Set();

  function transitionState(nextState, reason = '') {
    if (currentState === nextState) return;
    const previousState = currentState;
    currentState = nextState;
    if (onStateChanged) {
      onStateChanged({ previousState, nextState, reason });
    }
  }

  function registerLadder(ladderSpec) {
    const normalized = normalizeLadderAnchor(ladderSpec, config);
    laddersById.set(normalized.id, normalized);
    return normalized;
  }

  function unregisterLadder(ladderId) {
    if (activeLadderId === ladderId) {
      activeLadderId = null;
      transitionState(TRAVERSAL_STATES.GROUNDED, 'ladder_unregistered');
    }
    return laddersById.delete(ladderId);
  }

  function getLadders() {
    return Array.from(laddersById.values()).map((ladder) => ({
      ...ladder,
      basePos: { ...ladder.basePos },
      topPos: { ...ladder.topPos },
      topExitPos: { ...ladder.topExitPos },
      bottomExitPos: { ...ladder.bottomExitPos },
    }));
  }

  /**
   * 查找当前位置可抓附的最近梯子端点（底部入口或顶部入口）。
   * @param {{ x: number, y: number, z: number }} actorPosition - 角色当前位置。
   * @returns {{ ladder: object, end: 'bottom' | 'top', distanceMeters: number } | null} 最近梯子信息。
   */
  function findInteractableLadder(actorPosition) {
    const pos = cloneVec3(actorPosition, currentPosition);
    let bestMatch = null;

    for (const ladder of laddersById.values()) {
      const distBottom = distance3D(pos, ladder.basePos);
      if (distBottom <= ladder.entryRadiusMeters) {
        if (!bestMatch || distBottom < bestMatch.distanceMeters) {
          bestMatch = { ladder, end: 'bottom', distanceMeters: distBottom };
        }
      }
      const distTop = distance3D(pos, ladder.topExitPos);
      const distTopRail = distance3D(pos, ladder.topPos);
      const effectiveTopDist = Math.min(distTop, distTopRail);
      if (effectiveTopDist <= ladder.entryRadiusMeters) {
        if (!bestMatch || effectiveTopDist < bestMatch.distanceMeters) {
          bestMatch = { ladder, end: 'top', distanceMeters: effectiveTopDist };
        }
      }
    }

    return bestMatch;
  }

  function computeLadderPosition(ladder, progressT) {
    const t = clampScalar(progressT, 0, 1);
    return {
      x: lerpScalar(ladder.basePos.x, ladder.topPos.x, t),
      y: lerpScalar(ladder.basePos.y, ladder.topPos.y, t),
      z: lerpScalar(ladder.basePos.z, ladder.topPos.z, t),
    };
  }

  /**
   * 尝试抓附梯子进入攀爬态。
   * @param {{ x: number, y: number, z: number }} actorPosition - 角色当前位置。
   * @param {string} [preferredLadderId] - 可选指定梯子 ID。
   * @returns {{ entered: boolean, ladderId: string | null, end: 'bottom' | 'top' | null, position: { x: number, y: number, z: number } }} 结果。
   */
  function tryEnterLadder(actorPosition, preferredLadderId = null) {
    if (currentState !== TRAVERSAL_STATES.GROUNDED) {
      return { entered: false, ladderId: activeLadderId, end: null, position: { ...currentPosition } };
    }

    const pos = cloneVec3(actorPosition, currentPosition);
    let match = null;
    if (preferredLadderId && laddersById.has(preferredLadderId)) {
      const ladder = laddersById.get(preferredLadderId);
      const distBottom = distance3D(pos, ladder.basePos);
      const distTop = Math.min(distance3D(pos, ladder.topPos), distance3D(pos, ladder.topExitPos));
      const end = distTop < distBottom ? 'top' : 'bottom';
      const dist = Math.min(distBottom, distTop);
      if (dist <= ladder.entryRadiusMeters) {
        match = { ladder, end, distanceMeters: dist };
      }
    } else {
      match = findInteractableLadder(pos);
    }

    if (!match) {
      return { entered: false, ladderId: null, end: null, position: pos };
    }

    activeLadderId = match.ladder.id;
    climbProgress = match.end === 'top' ? 0.96 : 0.04;
    currentPosition = computeLadderPosition(match.ladder, climbProgress);
    currentYawRadians = match.ladder.facingYawRadians;
    transitionState(TRAVERSAL_STATES.CLIMBING_LADDER, `enter_ladder_${match.end}`);

    return {
      entered: true,
      ladderId: activeLadderId,
      end: match.end,
      position: { ...currentPosition },
    };
  }

  /**
   * 尝试启动矮台翻越（Mantle）。仅允许在地面态触发，避免攀爬/翻滚中重入穿模。
   */
  function tryStartMantle({ startPos, targetPos, durationSeconds } = {}) {
    if (currentState !== TRAVERSAL_STATES.GROUNDED) {
      return { started: false, reason: `busy_in_${currentState}` };
    }
    const start = cloneVec3(startPos, currentPosition);
    const target = cloneVec3(targetPos, { x: start.x, y: start.y + 1.2, z: start.z + 0.8 });
    if (target.y - start.y < 0.25) {
      return { started: false, reason: 'ledge_too_low' };
    }

    mantleStartPos = start;
    mantleTargetPos = target;
    mantleElapsedSeconds = 0;
    mantleDurationSeconds = Math.max(
      0.15,
      sanitizeFinite(durationSeconds, config.defaultMantleDurationSeconds)
    );
    currentPosition = { ...start };
    const dx = target.x - start.x;
    const dz = target.z - start.z;
    if (Math.hypot(dx, dz) > 1e-4) {
      currentYawRadians = Math.atan2(dx, dz);
    }
    transitionState(TRAVERSAL_STATES.MANTLING, 'start_mantle');
    return { started: true, reason: '' };
  }

  /**
   * 尝试启动翻滚闪避，校验冷却与精力消耗，并在无敌帧窗口内启用闪避与精准闪避判定。
   */
  function tryStartRoll({
    directionXZ,
    staminaBalance = Infinity,
    rollDurationSeconds: customDuration,
    rollSpeedMetersPerSec: customSpeed,
    staminaCost: customCost,
  } = {}) {
    if (currentState !== TRAVERSAL_STATES.GROUNDED) {
      return { started: false, staminaConsumed: 0, reason: `busy_in_${currentState}` };
    }
    if (rollCooldownRemaining > 0) {
      return { started: false, staminaConsumed: 0, reason: 'cooldown' };
    }
    const cost = Math.max(0, sanitizeFinite(customCost, config.defaultRollStaminaCost));
    const availableStamina = sanitizeFinite(staminaBalance, Infinity);
    if (availableStamina < cost) {
      return { started: false, staminaConsumed: 0, reason: 'insufficient_stamina' };
    }

    rollDirectionXZ = normalizeDirectionXZ(directionXZ);
    rollElapsedSeconds = 0;
    rollDurationSeconds = Math.max(
      0.2,
      sanitizeFinite(customDuration, config.defaultRollDurationSeconds)
    );
    rollSpeedMetersPerSec = Math.max(
      1.5,
      sanitizeFinite(customSpeed, config.defaultRollSpeedMetersPerSec)
    );
    currentYawRadians = Math.atan2(rollDirectionXZ.x, rollDirectionXZ.z);
    evadedAttackIdsInCurrentRoll.clear();
    transitionState(TRAVERSAL_STATES.ROLLING, 'start_roll');

    return { started: true, staminaConsumed: cost, reason: '' };
  }

  function isCurrentlyInvulnerable() {
    return (
      currentState === TRAVERSAL_STATES.ROLLING &&
      rollElapsedSeconds >= config.defaultInvulnerabilityStartSeconds &&
      rollElapsedSeconds <= config.defaultInvulnerabilityEndSeconds
    );
  }

  /**
   * 判定来袭攻击是否被当前翻滚无敌帧闪避，并在精准闪避窗内触发回调与精力返还（同一次 attackId 严格去重）。
   */
  function evaluateIncomingAttack({ attackId = '', damage = 0 } = {}) {
    if (!isCurrentlyInvulnerable()) {
      return {
        evaded: false,
        isPerfectDodge: false,
        staminaRefund: 0,
        slowedTimeScaleHint: 1.0,
        damageTaken: Math.max(0, sanitizeFinite(damage, 0)),
      };
    }

    const dedupeKey = String(attackId || `anon_${Math.round(rollElapsedSeconds * 1000)}`);
    const alreadyEvaluated = evadedAttackIdsInCurrentRoll.has(dedupeKey);
    evadedAttackIdsInCurrentRoll.add(dedupeKey);

    const isPerfectDodge =
      !alreadyEvaluated && rollElapsedSeconds <= config.defaultPerfectDodgeWindowSeconds;
    const staminaRefund = isPerfectDodge ? config.defaultPerfectDodgeStaminaRefund : 0;

    if (isPerfectDodge && onPerfectDodge) {
      onPerfectDodge({
        attackId: dedupeKey,
        staminaRefund,
        rollElapsedSeconds,
        position: { ...currentPosition },
      });
    }

    return {
      evaded: true,
      isPerfectDodge,
      staminaRefund,
      slowedTimeScaleHint: isPerfectDodge ? 0.35 : 1.0,
      damageTaken: 0,
    };
  }

  /**
   * 同步 world-streaming 100m 整格原点漂移：平移全部梯子锚点、翻越起终点与当前角色坐标，杜绝攀爬中途瞬移或脱手。
   * @param {number} deltaX - X 轴平移量（通常为 ±100m）。
   * @param {number} deltaZ - Z 轴平移量（通常为 ±100m）。
   */
  function applyOriginShift(deltaX, deltaZ) {
    const dx = sanitizeFinite(deltaX, 0);
    const dz = sanitizeFinite(deltaZ, 0);
    if (dx === 0 && dz === 0) return;

    for (const ladder of laddersById.values()) {
      ladder.basePos.x += dx;
      ladder.basePos.z += dz;
      ladder.topPos.x += dx;
      ladder.topPos.z += dz;
      ladder.topExitPos.x += dx;
      ladder.topExitPos.z += dz;
      ladder.bottomExitPos.x += dx;
      ladder.bottomExitPos.z += dz;
    }

    mantleStartPos.x += dx;
    mantleStartPos.z += dz;
    mantleTargetPos.x += dx;
    mantleTargetPos.z += dz;

    currentPosition.x += dx;
    currentPosition.z += dz;
  }

  /**
   * 每帧推进状态机（兼容直接传字段或直接传入 InputSourceAdapter 的标准 InputCommand）。
   */
  function update(deltaSeconds, actorState = {}, input = {}) {
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 0), 0, 0.05);
    if (actorState.position && currentState === TRAVERSAL_STATES.GROUNDED) {
      currentPosition = cloneVec3(actorState.position, currentPosition);
    }
    if (Number.isFinite(actorState.yawRadians) && currentState === TRAVERSAL_STATES.GROUNDED) {
      currentYawRadians = actorState.yawRadians;
    }

    if (rollCooldownRemaining > 0) {
      rollCooldownRemaining = Math.max(0, rollCooldownRemaining - dt);
    }

    const actionBits = sanitizeFinite(input.actionBits, 0);
    const interactPressed =
      Boolean(input.interactPressed) || hasActionBit({ actionBits }, ACTION_BITS.INTERACT_CLIMB);
    const rollPressed = Boolean(input.rollPressed) || hasActionBit({ actionBits }, ACTION_BITS.ROLL);
    const fastSlideHeld =
      Boolean(input.fastSlide) || hasActionBit({ actionBits }, ACTION_BITS.FAST_SLIDE);

    // 攀爬输入优先使用显式 climbAxis，否则取标准 InputCommand.moveZ（向上=+1，向下=-1）
    const climbAxis = clampScalar(
      sanitizeFinite(input.climbAxis, sanitizeFinite(input.moveZ, 0)),
      -1,
      1
    );

    let staminaConsumed = 0;
    let dismountedEnd = null;
    let velocityXZ = { x: 0, z: 0 };

    if (currentState === TRAVERSAL_STATES.GROUNDED) {
      if (interactPressed) {
        tryEnterLadder(currentPosition);
      } else if (rollPressed) {
        const moveX = sanitizeFinite(input.moveDirXZ?.x, sanitizeFinite(input.moveX, 0));
        const moveZ = sanitizeFinite(input.moveDirXZ?.z, sanitizeFinite(input.moveZ, 0));
        const fallbackDir =
          Math.hypot(moveX, moveZ) > 0.05
            ? { x: moveX, z: moveZ }
            : { x: Math.sin(currentYawRadians), z: Math.cos(currentYawRadians) };
        const rollResult = tryStartRoll({
          directionXZ: fallbackDir,
          staminaBalance: actorState.staminaBalance,
        });
        staminaConsumed = rollResult.staminaConsumed;
      }
    }

    if (
      currentState === TRAVERSAL_STATES.CLIMBING_LADDER ||
      currentState === TRAVERSAL_STATES.FAST_SLIDE
    ) {
      const ladder = laddersById.get(activeLadderId);
      if (!ladder) {
        activeLadderId = null;
        transitionState(TRAVERSAL_STATES.GROUNDED, 'ladder_missing');
      } else if (rollPressed) {
        // 攀爬中按翻滚/取消键可快速脱离梯子（落回当前水平偏移或底端）
        activeLadderId = null;
        dismountedEnd = 'cancel';
        transitionState(TRAVERSAL_STATES.GROUNDED, 'ladder_cancel');
      } else {
        const wantsFastSlide = fastSlideHeld && climbAxis <= 0;
        if (wantsFastSlide) {
          transitionState(TRAVERSAL_STATES.FAST_SLIDE, 'fast_slide');
          const slideDelta = (ladder.fastSlideSpeedMetersPerSec * dt) / ladder.heightMeters;
          climbProgress -= slideDelta;
        } else {
          transitionState(TRAVERSAL_STATES.CLIMBING_LADDER, 'climb_normal');
          const climbDelta = (climbAxis * ladder.climbSpeedMetersPerSec * dt) / ladder.heightMeters;
          climbProgress += climbDelta;
        }

        if (climbProgress >= 1.0) {
          climbProgress = 1.0;
          currentPosition = { ...ladder.topExitPos };
          activeLadderId = null;
          dismountedEnd = 'top';
          transitionState(TRAVERSAL_STATES.GROUNDED, 'dismount_top');
        } else if (climbProgress <= 0.0) {
          climbProgress = 0.0;
          currentPosition = { ...ladder.bottomExitPos };
          activeLadderId = null;
          dismountedEnd = 'bottom';
          transitionState(TRAVERSAL_STATES.GROUNDED, 'dismount_bottom');
        } else {
          currentPosition = computeLadderPosition(ladder, climbProgress);
          currentYawRadians = ladder.facingYawRadians;
        }
      }
    } else if (currentState === TRAVERSAL_STATES.MANTLING) {
      mantleElapsedSeconds += dt;
      const t = clampScalar(mantleElapsedSeconds / mantleDurationSeconds, 0, 1);
      // 先抬升垂直高度再前推水平位移，确保翻越过程绝不穿透矮台立面
      const verticalT = easeOutCubic(Math.min(1, t / 0.62));
      const horizontalT = smoothstep(0.28, 1.0, t);
      currentPosition = {
        x: lerpScalar(mantleStartPos.x, mantleTargetPos.x, horizontalT),
        y: lerpScalar(mantleStartPos.y, mantleTargetPos.y, verticalT),
        z: lerpScalar(mantleStartPos.z, mantleTargetPos.z, horizontalT),
      };
      if (t >= 1.0) {
        currentPosition = { ...mantleTargetPos };
        transitionState(TRAVERSAL_STATES.GROUNDED, 'mantle_complete');
      }
    } else if (currentState === TRAVERSAL_STATES.ROLLING) {
      rollElapsedSeconds += dt;
      const progress = clampScalar(rollElapsedSeconds / rollDurationSeconds, 0, 1);
      // 前 70% 高速突进，后 30% 收招减速（轻魂手感）
      const speedCurve = progress < 0.7 ? 1.0 : lerpScalar(1.0, 0.25, (progress - 0.7) / 0.3);
      const speed = rollSpeedMetersPerSec * speedCurve;
      velocityXZ = {
        x: rollDirectionXZ.x * speed,
        z: rollDirectionXZ.z * speed,
      };
      currentPosition = {
        x: currentPosition.x + velocityXZ.x * dt,
        y: currentPosition.y,
        z: currentPosition.z + velocityXZ.z * dt,
      };
      if (rollElapsedSeconds >= rollDurationSeconds) {
        rollCooldownRemaining = config.defaultRollCooldownSeconds;
        evadedAttackIdsInCurrentRoll.clear();
        transitionState(TRAVERSAL_STATES.GROUNDED, 'roll_complete');
      }
    }

    return getSnapshot({ velocityXZ, staminaConsumed, dismountedEnd });
  }

  function getSnapshot(extras = {}) {
    const isClimbing =
      currentState === TRAVERSAL_STATES.CLIMBING_LADDER ||
      currentState === TRAVERSAL_STATES.FAST_SLIDE;
    return {
      state: currentState,
      position: { ...currentPosition },
      velocityXZ: extras.velocityXZ ? { ...extras.velocityXZ } : { x: 0, z: 0 },
      yawRadians: currentYawRadians,
      activeLadderId,
      climbProgress: isClimbing ? clampScalar(climbProgress, 0, 1) : 0,
      climbByte: isClimbing ? Math.round(clampScalar(climbProgress, 0, 1) * 255) : 0,
      isClimbing,
      isMantling: currentState === TRAVERSAL_STATES.MANTLING,
      isRolling: currentState === TRAVERSAL_STATES.ROLLING,
      isInvulnerable: isCurrentlyInvulnerable(),
      rollCooldownRemaining,
      staminaConsumed: extras.staminaConsumed || 0,
      dismountedEnd: extras.dismountedEnd || null,
    };
  }

  return {
    config,
    registerLadder,
    unregisterLadder,
    getLadders,
    findInteractableLadder,
    tryEnterLadder,
    tryStartMantle,
    tryStartRoll,
    evaluateIncomingAttack,
    applyOriginShift,
    update,
    getSnapshot,
  };
}
