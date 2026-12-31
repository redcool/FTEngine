// FtShadowStaticDynamicCache.js — L0 WebGPU 阴影 Atlas 真正动静分离双缓存状态机与光锥相交判定（0 DOM / 0 Three · <=240L）。
// 架构原理：
//   1. 静态建筑/地形/静态雕像深度持久缓存于 staticShadowAtlasTex；
//   2. 纯静态稳态帧（光源/静态体未变且无动态体移动侵入光锥）→ 0 拷贝、0 DrawCall；
//   3. 仅动态物体移动侵入某瓦片光锥 → 严禁重绘静态建筑（staticRedraws === 0），由 GPU copyTextureToTexture 仅恢复该脏瓦片矩形，再以 depthLoadOp:'load' 增量叠加动态体深度！

function normCaster(raw, idx) {
  if (!raw || typeof raw !== 'object' || raw.active === false || raw.enabled === false) return null;
  let cx = 0, cy = 0, cz = 0, radius = 1;
  if (Array.isArray(raw.boundsMin) && Array.isArray(raw.boundsMax) && raw.boundsMin.length >= 3 && raw.boundsMax.length >= 3) {
    cx = (Number(raw.boundsMin[0]) + Number(raw.boundsMax[0])) * 0.5;
    cy = (Number(raw.boundsMin[1]) + Number(raw.boundsMax[1])) * 0.5;
    cz = (Number(raw.boundsMin[2]) + Number(raw.boundsMax[2])) * 0.5;
    const dx = Number(raw.boundsMax[0]) - cx, dy = Number(raw.boundsMax[1]) - cy, dz = Number(raw.boundsMax[2]) - cz;
    radius = Math.max(0.05, Math.hypot(dx, dy, dz));
  } else {
    const p = Array.isArray(raw.position) ? raw.position : [raw.x, raw.y, raw.z];
    cx = Number(p[0]) || 0; cy = Number(p[1]) || 0; cz = Number(p[2]) || 0;
    radius = Math.max(0.05, Number(raw.radius ?? raw.boundingRadius ?? 1.0));
  }
  const q = (v) => Math.round(v * 1000);
  return {
    id: String(raw.id ?? `dyn_${idx}`),
    x: cx, y: cy, z: cz, radius,
    sig: `${raw.id ?? idx}:${q(cx)},${q(cy)},${q(cz)},${q(radius)}`,
    raw,
  };
}

/** 零分配判定动态阴影投影体包围球是否侵入目标阴影瓦片光锥 / 半球 / 正交盒。 */
export function testCasterIntersectsShadowTile(caster, tile) {
  if (!caster || !tile) return false;
  const cx = caster.x, cy = caster.y, cz = caster.z, cr = caster.radius;

  if (tile.isDualParaboloid) {
    const px = tile.pos3?.[0] || 0, py = tile.pos3?.[1] || 0, pz = tile.pos3?.[2] || 0;
    const dx = cx - px, dy = cy - py, dz = cz - pz;
    const maxD = (tile.radius || 16) + cr;
    if (dx * dx + dy * dy + dz * dz > maxD * maxD) return false;
    if (Array.isArray(tile.dir3)) {
      const fwdDot = dx * tile.dir3[0] + dy * tile.dir3[1] + dz * tile.dir3[2];
      if (fwdDot < -((tile.radius || 16) * 0.28 + cr)) return false;
    }
    return true;
  }

  if (tile.planes24 && tile.planes24.length >= 24) {
    const pl = tile.planes24;
    for (let i = 0; i < 6; i += 1) {
      const o = i * 4;
      const d = pl[o] * cx + pl[o + 1] * cy + pl[o + 2] * cz + pl[o + 3];
      if (d < -cr) return false;
    }
    return true;
  }

  const px = tile.pos3?.[0] || 0, py = tile.pos3?.[1] || 0, pz = tile.pos3?.[2] || 0;
  const dx = cx - px, dy = cy - py, dz = cz - pz;
  const reach = (tile.isDirectional ? (tile.halfExt || 72) * 1.75 : (tile.far || tile.radius || 24)) + cr;
  return (dx * dx + dy * dy + dz * dz) <= reach * reach;
}

/** 创建 Shadow Atlas 动静分离双缓存控制器（追踪静态持久层版本、动态投影体侵入与单瓦片精确决策）。 */
export function createFtShadowStaticDynamicCache({ tileCapacity = 64, enabled = true } = {}) {
  const cap = Math.max(1, Math.trunc(Number(tileCapacity) || 64));
  const slots = Array.from({ length: cap }, () => ({
    staticPoseKey: '',
    staticVersion: -1,
    hasDynamicOverlay: false,
    lastDynamicSignature: '',
  }));

  let splitEnabled = Boolean(enabled);
  let staticVersion = 1;
  let dynamicCasters = [];
  let staticCacheHits = 0;
  let staticRedraws = 0;
  let dynamicOverlayDraws = 0;

  function setEnabled(flag) {
    const next = Boolean(flag);
    if (next !== splitEnabled) {
      splitEnabled = next;
      invalidateStatic();
    }
    return splitEnabled;
  }

  function invalidateStatic() {
    staticVersion += 1;
    for (let i = 0; i < cap; i += 1) {
      slots[i].staticPoseKey = '';
      slots[i].staticVersion = -1;
      slots[i].hasDynamicOverlay = false;
      slots[i].lastDynamicSignature = '';
    }
  }

  function resetAll() {
    invalidateStatic();
  }

  function setDynamicCasters(casters = []) {
    const list = Array.isArray(casters) ? casters : [];
    const next = [];
    for (let i = 0; i < list.length; i += 1) {
      const c = normCaster(list[i], i);
      if (c) next.push(c);
    }
    dynamicCasters = next;
    return dynamicCasters.length;
  }

  /**
   * 评估单个 Shadow Atlas 瓦片本帧操作：
   *   - 'cache_hit': 0 拷贝、0 DrawCall；
   *   - 'restore_static_and_draw_dynamic': 0 静态重绘，仅 GPU 拷贝单块静态深度 + 增量绘动态体；
   *   - 'redraw_static_and_dynamic': 光源或静态场景变动，重绘该静态块并按需叠加动态体。
   */
  function evaluateTileAction(tile, { forceAll = false, externalDynamicDirty = false } = {}) {
    const sIdx = tile.tileIndex;
    const slot = slots[sIdx];
    const overlapping = [];
    let dynSig = '';
    if (dynamicCasters.length > 0) {
      for (let i = 0; i < dynamicCasters.length; i += 1) {
        const c = dynamicCasters[i];
        if (testCasterIntersectsShadowTile(c, tile)) {
          overlapping.push(c);
          dynSig += (dynSig ? ';' : '') + c.sig;
        }
      }
    }
    const hasDynNow = overlapping.length > 0;
    const staticMatches = Boolean(
      tile.isStatic
      && !forceAll
      && slot.staticPoseKey === tile.poseKey
      && slot.staticVersion === staticVersion,
    );

    // 关闭动静分离时回退旧整体缓存模式：动态标记直接导致静态重绘
    if (!splitEnabled) {
      if (staticMatches && !externalDynamicDirty && !hasDynNow && !slot.hasDynamicOverlay) {
        staticCacheHits += 1;
        return { action: 'cache_hit', needsStaticRender: false, needsCopyFromStatic: false, needsDynamicOverlay: false, overlappingCasters: overlapping };
      }
      slot.staticPoseKey = tile.poseKey;
      slot.staticVersion = staticVersion;
      slot.hasDynamicOverlay = hasDynNow;
      slot.lastDynamicSignature = dynSig;
      staticRedraws += 1;
      if (hasDynNow) dynamicOverlayDraws += 1;
      return { action: 'redraw_static_and_dynamic', needsStaticRender: true, needsCopyFromStatic: false, needsDynamicOverlay: hasDynNow, overlappingCasters: overlapping };
    }

    // 动静分离模式：静态缓存有效时，严禁重绘静态建筑（staticRedraws 增量恒为 0）
    if (staticMatches) {
      if (!hasDynNow && !slot.hasDynamicOverlay && !externalDynamicDirty) {
        staticCacheHits += 1;
        return { action: 'cache_hit', needsStaticRender: false, needsCopyFromStatic: false, needsDynamicOverlay: false, overlappingCasters: overlapping };
      }
      if (hasDynNow && slot.hasDynamicOverlay && slot.lastDynamicSignature === dynSig && !externalDynamicDirty) {
        staticCacheHits += 1;
        return { action: 'cache_hit', needsStaticRender: false, needsCopyFromStatic: false, needsDynamicOverlay: false, overlappingCasters: overlapping };
      }
      slot.hasDynamicOverlay = hasDynNow;
      slot.lastDynamicSignature = dynSig;
      staticCacheHits += 1;
      if (hasDynNow || externalDynamicDirty) dynamicOverlayDraws += 1;
      return {
        action: 'restore_static_and_draw_dynamic',
        needsStaticRender: false,
        needsCopyFromStatic: true,
        needsDynamicOverlay: hasDynNow || externalDynamicDirty,
        overlappingCasters: overlapping,
      };
    }

    // 静态缓存失效（首次烘焙、光源移动或静态场景脏）：重绘静态层 → 拷贝至工作层 → 叠加动态体
    slot.staticPoseKey = tile.poseKey;
    slot.staticVersion = staticVersion;
    slot.hasDynamicOverlay = hasDynNow;
    slot.lastDynamicSignature = dynSig;
    staticRedraws += 1;
    if (hasDynNow) dynamicOverlayDraws += 1;
    return {
      action: 'redraw_static_and_dynamic',
      needsStaticRender: true,
      needsCopyFromStatic: true,
      needsDynamicOverlay: hasDynNow,
      overlappingCasters: overlapping,
    };
  }

  function clearUnusedSlots(usedCount) {
    for (let i = Math.max(0, usedCount); i < cap; i += 1) {
      slots[i].staticPoseKey = '';
      slots[i].staticVersion = -1;
      slots[i].hasDynamicOverlay = false;
      slots[i].lastDynamicSignature = '';
    }
  }

  return {
    get isEnabled() { return splitEnabled; },
    get staticVersion() { return staticVersion; },
    setEnabled,
    invalidateStatic,
    resetAll,
    setDynamicCasters,
    getDynamicCasters: () => dynamicCasters.slice(),
    evaluateTileAction,
    clearUnusedSlots,
    getStats: () => ({
      staticDynamicSplitEnabled: splitEnabled,
      staticVersion,
      staticCacheHits,
      staticRedraws,
      dynamicOverlayDraws,
      dynamicCasterCount: dynamicCasters.length,
    }),
  };
}
