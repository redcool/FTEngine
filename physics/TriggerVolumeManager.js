// TriggerVolumeManager.js — 零反弹触发器区域管理器（Phase H3 · FTEngine v0.0.1.31）。
// 支持盒体/球体/胶囊纯穿透探测（归属 COLLISION_LAYERS.TRIGGER），通过上一帧与当前帧集合差分精确派发
// onEnter / onStay / onExit（直连 story-runtime 剧情点、室内 Zone、陷阱与拾取），支持 ±100m 原点漂移 0 误差。

import { COLLISION_LAYERS } from '@ft/common/physics-core/PhysicsCoreContracts.js';

export const TRIGGER_SHAPES = Object.freeze({
  BOX: 'box',
  SPHERE: 'sphere',
  CAPSULE: 'capsule',
});

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function pointInsideTrigger(trigger, px, py, pz, entityRadius = 0) {
  const r = Math.max(0, sanitizeFinite(entityRadius, 0));
  if (trigger.shape === TRIGGER_SHAPES.SPHERE) {
    const dx = px - trigger.position[0];
    const dy = py - trigger.position[1];
    const dz = pz - trigger.position[2];
    const sumR = trigger.radius + r;
    return dx * dx + dy * dy + dz * dz <= sumR * sumR;
  }
  if (trigger.shape === TRIGGER_SHAPES.CAPSULE) {
    const ax = trigger.start[0], ay = trigger.start[1], az = trigger.start[2];
    const bx = trigger.end[0], by = trigger.end[1], bz = trigger.end[2];
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const lenSq = abx * abx + aby * aby + abz * abz;
    let t = 0;
    if (lenSq > 1e-8) {
      t = ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / lenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
    }
    const cx = ax + abx * t, cy = ay + aby * t, cz = az + abz * t;
    const dx = px - cx, dy = py - cy, dz = pz - cz;
    const sumR = trigger.radius + r;
    return dx * dx + dy * dy + dz * dz <= sumR * sumR;
  }
  // 默认 BOX（AABB 轴对齐盒体）
  const hx = trigger.halfExtents[0] + r;
  const hy = trigger.halfExtents[1] + r;
  const hz = trigger.halfExtents[2] + r;
  return (
    Math.abs(px - trigger.position[0]) <= hx &&
    Math.abs(py - trigger.position[1]) <= hy &&
    Math.abs(pz - trigger.position[2]) <= hz
  );
}

/**
 * 创建触发器区域管理器（零 DOM、零 Three.js、零反弹纯探测）。
 */
export function createTriggerVolumeManager() {
  const volumes = new Map();
  const actors = new Map(); // actorId -> { id, position: [x,y,z], radius, layerMask, userData }
  let totalEnterEvents = 0;
  let totalStayEvents = 0;
  let totalExitEvents = 0;

  function addVolume({
    id,
    shape = TRIGGER_SHAPES.BOX,
    position = [0, 1, 0],
    halfExtents = [1.5, 1.5, 1.5],
    radius = 1.5,
    start = null,
    end = null,
    layer = COLLISION_LAYERS.TRIGGER,
    filterMask = COLLISION_LAYERS.ALL,
    onEnter = null,
    onStay = null,
    onExit = null,
    userData = null,
  } = {}) {
    if (typeof id !== 'string' || !id.trim()) {
      throw new Error('TriggerVolumeManager.addVolume 需要非空字符串 id');
    }
    const cleanId = id.trim();
    const pos = [sanitizeFinite(position[0], 0), sanitizeFinite(position[1], 0), sanitizeFinite(position[2], 0)];
    const vol = {
      id: cleanId,
      shape: Object.values(TRIGGER_SHAPES).includes(shape) ? shape : TRIGGER_SHAPES.BOX,
      position: pos,
      halfExtents: [
        Math.max(0.05, sanitizeFinite(halfExtents[0], 1)),
        Math.max(0.05, sanitizeFinite(halfExtents[1], 1)),
        Math.max(0.05, sanitizeFinite(halfExtents[2], 1)),
      ],
      radius: Math.max(0.05, sanitizeFinite(radius, 1.5)),
      start: start ? [sanitizeFinite(start[0], 0), sanitizeFinite(start[1], 0), sanitizeFinite(start[2], 0)] : [pos[0], pos[1] - 0.8, pos[2]],
      end: end ? [sanitizeFinite(end[0], 0), sanitizeFinite(end[1], 1), sanitizeFinite(end[2], 0)] : [pos[0], pos[1] + 0.8, pos[2]],
      layer: layer >>> 0,
      filterMask: filterMask >>> 0,
      onEnter,
      onStay,
      onExit,
      userData,
      activeActors: new Set(),
      nextActors: new Set(),
      enabled: true,
    };
    volumes.set(cleanId, vol);
    return vol;
  }

  function removeVolume(id) {
    return volumes.delete(id);
  }

  function getVolume(id) {
    return volumes.get(id) || null;
  }

  function listVolumes() {
    return Array.from(volumes.values());
  }

  function upsertActor({
    id,
    position = [0, 0, 0],
    radius = 0.35,
    layer = COLLISION_LAYERS.CHARACTER,
    userData = null,
  } = {}) {
    const key = String(id);
    let rec = actors.get(key);
    if (!rec) {
      rec = { id: key, position: [0, 0, 0], radius: 0.35, layer: layer >>> 0, userData };
      actors.set(key, rec);
    }
    rec.position[0] = sanitizeFinite(position[0], 0);
    rec.position[1] = sanitizeFinite(position[1], 0);
    rec.position[2] = sanitizeFinite(position[2], 0);
    rec.radius = Math.max(0, sanitizeFinite(radius, 0.35));
    rec.layer = layer >>> 0;
    if (userData !== undefined) rec.userData = userData;
    return rec;
  }

  function removeActor(id) {
    return actors.delete(String(id));
  }

  /**
   * 步进集合差分检测：精确派发 onEnter / onStay / onExit，不产生任何物理反弹。
   */
  function step(deltaSeconds = 1 / 60, { actorsOverride = null } = {}) {
    if (Array.isArray(actorsOverride)) {
      for (let i = 0; i < actorsOverride.length; i += 1) {
        upsertActor(actorsOverride[i]);
      }
    }

    const events = [];
    for (const vol of volumes.values()) {
      vol.nextActors.clear();
      if (vol.enabled) {
        for (const actor of actors.values()) {
          if (((actor.layer & vol.filterMask) >>> 0) === 0) continue;
          if (pointInsideTrigger(vol, actor.position[0], actor.position[1], actor.position[2], actor.radius)) {
            vol.nextActors.add(actor.id);
          }
        }
      }

      // 1. onEnter & onStay
      for (const actorId of vol.nextActors) {
        const actor = actors.get(actorId);
        if (!vol.activeActors.has(actorId)) {
          totalEnterEvents += 1;
          const ev = { type: 'enter', volumeId: vol.id, actorId, actor, volume: vol };
          events.push(ev);
          if (typeof vol.onEnter === 'function') vol.onEnter(ev);
        } else {
          totalStayEvents += 1;
          const ev = { type: 'stay', volumeId: vol.id, actorId, actor, volume: vol, deltaSeconds };
          events.push(ev);
          if (typeof vol.onStay === 'function') vol.onStay(ev);
        }
      }

      // 2. onExit
      for (const prevActorId of vol.activeActors) {
        if (!vol.nextActors.has(prevActorId)) {
          totalExitEvents += 1;
          const ev = { type: 'exit', volumeId: vol.id, actorId: prevActorId, actor: actors.get(prevActorId) || null, volume: vol };
          events.push(ev);
          if (typeof vol.onExit === 'function') vol.onExit(ev);
        }
      }

      // 交换双缓冲 Set（零每帧 Set 分配）
      const tmp = vol.activeActors;
      vol.activeActors = vol.nextActors;
      vol.nextActors = tmp;
    }

    return {
      volumeCount: volumes.size,
      actorCount: actors.size,
      events,
    };
  }

  function applyOriginShift(dx, dy, dz) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    for (const vol of volumes.values()) {
      vol.position[0] += sx; vol.position[1] += sy; vol.position[2] += sz;
      vol.start[0] += sx; vol.start[1] += sy; vol.start[2] += sz;
      vol.end[0] += sx; vol.end[1] += sy; vol.end[2] += sz;
    }
    for (const actor of actors.values()) {
      actor.position[0] += sx; actor.position[1] += sy; actor.position[2] += sz;
    }
  }

  function getDiagnostics() {
    let activeOverlapCount = 0;
    for (const v of volumes.values()) activeOverlapCount += v.activeActors.size;
    return {
      volumeCount: volumes.size,
      actorCount: actors.size,
      activeOverlapCount,
      totalEnterEvents,
      totalStayEvents,
      totalExitEvents,
    };
  }

  function dispose() {
    volumes.clear();
    actors.clear();
    totalEnterEvents = 0;
    totalStayEvents = 0;
    totalExitEvents = 0;
  }

  return {
    addVolume,
    removeVolume,
    getVolume,
    listVolumes,
    upsertActor,
    removeActor,
    step,
    applyOriginShift,
    getDiagnostics,
    dispose,
  };
}
