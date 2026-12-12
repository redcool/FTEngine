// CombatTokenCoordinator.js — L2 AI 域魂系站圈围攻与近战/远程双池攻击令牌协调器（FTEngine v0.1.3.0 Stage R3B）。
// 核心架构：
//   1. 近战（melee）与远程（ranged）独立令牌池（默认 maxMeleeTokens=2, maxRangedTokens=2），杜绝 8 怪同时合击瞬秒；
//   2. 内环主攻槽（持令牌者切入出招）+ 外环威慑徘徊槽（未持令牌者均匀分布横移威慑，绝不挤成一团）；
//   3. 圆桌硬防呆：内置 postHitCooldownSeconds（玩家受击/翻滚结束后的令牌冷却窗），杜绝外圈怪 1 帧零间隔补刀！

import { AI_DEBUG_COMBAT_ROLE_CODES } from '../core/AiDebugSnapshotContract.js';

export const COMBAT_TOKEN_POOLS = Object.freeze({
  MELEE: 'melee',
  RANGED: 'ranged',
});

export const COMBAT_RING_ROLES = Object.freeze({
  INNER_ATTACK: 'inner_attack',
  OUTER_STRAFE: 'outer_strafe',
  RANGED_COVER: 'ranged_cover',
});

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 创建魂系/电影级围攻双池令牌与双环站位协调器（零裸 Math.random、支持原点漂移）。
 */
export function createCombatTokenCoordinator({
  maxMeleeTokens = 2,
  maxRangedTokens = 2,
  postHitCooldownSeconds = 0.65,
  maxTokenHoldSeconds = 2.4,
  innerRingRadiusMeters = 2.4,
  outerRingRadiusMeters = 5.4,
  rangedRingRadiusMeters = 11.5,
} = {}) {
  const maxMelee = Math.max(1, Math.trunc(Number(maxMeleeTokens) || 2));
  const maxRanged = Math.max(0, Math.trunc(Number(maxRangedTokens) || 2));
  const defaultPostHitCooldown = Math.max(0, sanitizeFinite(postHitCooldownSeconds, 0.65));
  const maxHoldSec = Math.max(0.4, sanitizeFinite(maxTokenHoldSeconds, 2.4));

  /** @type {Map<string, { agentId: string, pool: string, acquiredAt: number, expiresAt: number }>} */
  const meleeHolders = new Map();
  /** @type {Map<string, { agentId: string, pool: string, acquiredAt: number, expiresAt: number }>} */
  const rangedHolders = new Map();

  let elapsedSec = 0;
  let postHitCooldownRemaining = 0;
  let totalGranted = 0;
  let totalBlockedByCooldown = 0;
  let maxConcurrentMeleeObserved = 0;
  let originShift = [0, 0, 0];
  let disposed = false;

  function getPoolMap(pool) {
    return pool === COMBAT_TOKEN_POOLS.RANGED ? rangedHolders : meleeHolders;
  }

  function getPoolLimit(pool) {
    return pool === COMBAT_TOKEN_POOLS.RANGED ? maxRanged : maxMelee;
  }

  /**
   * 玩家受击或翻滚结束瞬间调用：激活全局令牌冷却窗，杜绝外圈怪零间隔补刀秒杀。
   */
  function notifyPlayerHitOrRollEnd(overrideCooldownSeconds = null) {
    const cd = overrideCooldownSeconds !== null && overrideCooldownSeconds !== undefined
      ? Math.max(0, sanitizeFinite(overrideCooldownSeconds, defaultPostHitCooldown))
      : defaultPostHitCooldown;
    postHitCooldownRemaining = Math.max(postHitCooldownRemaining, cd);
    return postHitCooldownRemaining;
  }

  /**
   * 步进令牌过期回收与受击后冷却倒计时。
   */
  function update(deltaSeconds = 1 / 60) {
    if (disposed) return;
    const dt = Math.max(0, Math.min(0.25, sanitizeFinite(deltaSeconds, 1 / 60)));
    elapsedSec += dt;
    if (postHitCooldownRemaining > 0) {
      postHitCooldownRemaining = Math.max(0, postHitCooldownRemaining - dt);
    }
    for (const [id, rec] of meleeHolders.entries()) {
      if (elapsedSec >= rec.expiresAt) meleeHolders.delete(id);
    }
    for (const [id, rec] of rangedHolders.entries()) {
      if (elapsedSec >= rec.expiresAt) rangedHolders.delete(id);
    }
  }

  /**
   * 申请近战或远程攻击令牌。
   */
  function requestToken(agentId, pool = COMBAT_TOKEN_POOLS.MELEE, { holdSeconds = maxHoldSec } = {}) {
    if (disposed) return { granted: false, reason: 'disposed' };
    const id = String(agentId);
    const map = getPoolMap(pool);
    const limit = getPoolLimit(pool);

    if (map.has(id)) {
      return { granted: true, alreadyHeld: true, pool, activeHolders: map.size, limit };
    }
    if (postHitCooldownRemaining > 1e-4) {
      totalBlockedByCooldown += 1;
      return {
        granted: false,
        reason: 'post_hit_cooldown_active',
        cooldownRemaining: Number(postHitCooldownRemaining.toFixed(4)),
        activeHolders: map.size,
        limit,
      };
    }
    if (map.size >= limit) {
      return { granted: false, reason: 'pool_full', activeHolders: map.size, limit };
    }

    const duration = Math.max(0.2, sanitizeFinite(holdSeconds, maxHoldSec));
    map.set(id, {
      agentId: id,
      pool,
      acquiredAt: elapsedSec,
      expiresAt: elapsedSec + duration,
    });
    totalGranted += 1;
    if (meleeHolders.size > maxConcurrentMeleeObserved) {
      maxConcurrentMeleeObserved = meleeHolders.size;
    }
    return { granted: true, alreadyHeld: false, pool, activeHolders: map.size, limit };
  }

  function releaseToken(agentId, pool = null) {
    const id = String(agentId);
    let released = false;
    if (!pool || pool === COMBAT_TOKEN_POOLS.MELEE) {
      if (meleeHolders.delete(id)) released = true;
    }
    if (!pool || pool === COMBAT_TOKEN_POOLS.RANGED) {
      if (rangedHolders.delete(id)) released = true;
    }
    return released;
  }

  function hasToken(agentId, pool = null) {
    const id = String(agentId);
    if (pool === COMBAT_TOKEN_POOLS.MELEE) return meleeHolders.has(id);
    if (pool === COMBAT_TOKEN_POOLS.RANGED) return rangedHolders.has(id);
    return meleeHolders.has(id) || rangedHolders.has(id);
  }

  /**
   * 为围攻敌群分配确定性内环主攻槽 / 外环威慑横移槽 / 远程掩体槽（不挤成一团）。
   */
  function assignRingSlots(targetPos, combatants = [], { strafePhaseRad = elapsedSec * 0.45 } = {}) {
    const tx = sanitizeFinite(targetPos?.x ?? targetPos?.[0], 0);
    const tz = sanitizeFinite(targetPos?.z ?? targetPos?.[2], 0);

    const innerList = [];
    const outerList = [];
    const rangedList = [];

    for (let i = 0; i < combatants.length; i += 1) {
      const c = combatants[i];
      if (!c) continue;
      const id = String(c.id);
      const pool = c.pool === COMBAT_TOKEN_POOLS.RANGED ? COMBAT_TOKEN_POOLS.RANGED : COMBAT_TOKEN_POOLS.MELEE;
      if (pool === COMBAT_TOKEN_POOLS.RANGED) {
        rangedList.push(c);
      } else if (meleeHolders.has(id)) {
        innerList.push(c);
      } else {
        outerList.push(c);
      }
    }

    const slots = new Map();
    const placeRing = (list, radius, role, angleOffset) => {
      const n = list.length;
      for (let i = 0; i < n; i += 1) {
        const ang = angleOffset + (i / Math.max(1, n)) * Math.PI * 2;
        slots.set(String(list[i].id), {
          agentId: String(list[i].id),
          role,
          hasToken: hasToken(list[i].id, list[i].pool),
          slotX: Number((tx + Math.cos(ang) * radius).toFixed(4)),
          slotZ: Number((tz + Math.sin(ang) * radius).toFixed(4)),
          angleRad: Number(ang.toFixed(4)),
          radiusMeters: radius,
        });
      }
    };

    placeRing(innerList, innerRingRadiusMeters, COMBAT_RING_ROLES.INNER_ATTACK, 0);
    placeRing(outerList, outerRingRadiusMeters, COMBAT_RING_ROLES.OUTER_STRAFE, strafePhaseRad);
    placeRing(rangedList, rangedRingRadiusMeters, COMBAT_RING_ROLES.RANGED_COVER, Math.PI * 0.25);

    return slots;
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    originShift[0] += sanitizeFinite(dx, 0);
    originShift[1] += sanitizeFinite(dy, 0);
    originShift[2] += sanitizeFinite(dz, 0);
  }

  function getDiagnostics() {
    return {
      activeTokenHolders: meleeHolders.size + rangedHolders.size,
      activeMeleeHolders: meleeHolders.size,
      activeRangedHolders: rangedHolders.size,
      maxTokens: maxMelee + maxRanged,
      maxMeleeTokens: maxMelee,
      maxRangedTokens: maxRanged,
      maxConcurrentMeleeObserved,
      postHitCooldownRemaining: Number(postHitCooldownRemaining.toFixed(4)),
      totalGranted,
      totalBlockedByCooldown,
      originShift: [...originShift],
      disposed,
    };
  }

  function exportDebugSnapshot(snapshotBuffer, assignedSlots = [], targetPos = [0, 0, 0], agentPositionsById = null) {
    if (!snapshotBuffer || !snapshotBuffer.debugEnabled || disposed || !assignedSlots) return 0;
    const slotList = assignedSlots instanceof Map ? Array.from(assignedSlots.values()) : assignedSlots;
    if (!Array.isArray(slotList)) return 0;
    const tx = sanitizeFinite(targetPos?.x ?? targetPos?.[0], 0);
    const tz = sanitizeFinite(targetPos?.z ?? targetPos?.[2], 0);
    let written = 0;
    for (let i = 0; i < slotList.length; i += 1) {
      const s = slotList[i];
      if (!s) continue;
      const aPos = agentPositionsById && typeof agentPositionsById.get === 'function' ? agentPositionsById.get(s.agentId) : null;
      const ax = sanitizeFinite(aPos?.x ?? s.slotX, s.slotX);
      const az = sanitizeFinite(aPos?.z ?? s.slotZ, s.slotZ);
      const roleCode = AI_DEBUG_COMBAT_ROLE_CODES[s.role] ?? 1;
      const isMelee = meleeHolders.has(s.agentId);
      const isRanged = rangedHolders.has(s.agentId);
      const poolCode = isRanged ? 1 : 0;
      if (snapshotBuffer.pushCombatSlot(
        ax, az,
        sanitizeFinite(s.slotX, ax), sanitizeFinite(s.slotZ, az),
        tx, tz,
        roleCode,
        isMelee || isRanged,
        poolCode,
        postHitCooldownRemaining
      )) {
        written += 1;
      }
    }
    return written;
  }

  function dispose() {
    disposed = true;
    meleeHolders.clear();
    rangedHolders.clear();
  }

  return {
    notifyPlayerHitOrRollEnd,
    update,
    requestToken,
    releaseToken,
    hasToken,
    assignRingSlots,
    applyOriginShift,
    exportDebugSnapshot,
    getDiagnostics,
    dispose,
  };
}
