// AoiAndParallelWorldRouter.js — L2 联机域空间 AOI 兴趣裁切 + 4 人小队与命名平行世界（worldName + QMRT 相位）路由契约（FTEngine v0.1.4.0 Stage R3C）。
// 严守 L0→L4 DAG：仅单向引用 L1 core/scene-spatial/MultiScaleSpatialGrid.js，零外部网络依赖、支持离线模拟双端回环。

import { createMultiScaleSpatialGrid } from '../core/scene-spatial/MultiScaleSpatialGrid.js';
import { DEFAULT_AOI_BUDGET } from './NetworkContracts.js';

function sanitizeFinite(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

/**
 * 创建 AOI 空间兴趣裁切与命名平行世界路由器（支持 ±100m 原点漂移对齐与 4 人小队隔离路由）。
 */
export function createAoiAndParallelWorldRouter({
  nearRadiusMeters = DEFAULT_AOI_BUDGET.nearRadiusMeters,
  midRadiusMeters = DEFAULT_AOI_BUDGET.midRadiusMeters,
  maxSquadSize = DEFAULT_AOI_BUDGET.maxSquadSize,
  qmrtPhaseTolerance = 0.25,
} = {}) {
  const nearR = Math.max(5, sanitizeFinite(nearRadiusMeters, 35));
  const midR = Math.max(nearR, sanitizeFinite(midRadiusMeters, 100));
  const squadCap = Math.max(1, Math.min(8, Math.trunc(sanitizeFinite(maxSquadSize, 4))));
  const phaseTol = Math.max(0.01, sanitizeFinite(qmrtPhaseTolerance, 0.25));

  const spatialGrid = createMultiScaleSpatialGrid();
  /** @type {Map<string, { peerId: string, worldName: string, qmrtPhase: number, squadId: string | null, x: number, y: number, z: number }>} */
  const peers = new Map();
  /** @type {Map<number, { netId: number, worldName: string, qmrtPhase: number, x: number, y: number, z: number, radius: number }>} */
  const entities = new Map();
  /** @type {Map<string, Set<string>>} */
  const squads = new Map();
  let originShift = [0, 0, 0];

  function joinWorld({ peerId, worldName = 'wasteland_prime', qmrtPhase = 0.0, squadId = null, x = 0, y = 0, z = 0 } = {}) {
    const pid = String(peerId || '');
    if (!pid) return { joined: false, reason: 'missing_peer_id' };

    const normalizedWorld = String(worldName || 'wasteland_prime').trim().toLowerCase();
    const phase = sanitizeFinite(qmrtPhase, 0);

    let assignedSquad = null;
    if (squadId) {
      const sid = String(squadId);
      if (!squads.has(sid)) squads.set(sid, new Set());
      const members = squads.get(sid);
      if (!members.has(pid) && members.size >= squadCap) {
        return { joined: false, reason: 'squad_full', maxSquadSize: squadCap };
      }
      members.add(pid);
      assignedSquad = sid;
    }

    peers.set(pid, {
      peerId: pid,
      worldName: normalizedWorld,
      qmrtPhase: phase,
      squadId: assignedSquad,
      x: sanitizeFinite(x, 0),
      y: sanitizeFinite(y, 0),
      z: sanitizeFinite(z, 0),
    });
    return { joined: true, worldName: normalizedWorld, qmrtPhase: phase, squadId: assignedSquad };
  }

  function leaveWorld(peerId) {
    const pid = String(peerId);
    const p = peers.get(pid);
    if (!p) return false;
    if (p.squadId && squads.has(p.squadId)) {
      squads.get(p.squadId).delete(pid);
      if (squads.get(p.squadId).size === 0) squads.delete(p.squadId);
    }
    return peers.delete(pid);
  }

  function updatePeerPosition(peerId, x, y, z) {
    const p = peers.get(String(peerId));
    if (!p) return false;
    p.x = sanitizeFinite(x, p.x);
    p.y = sanitizeFinite(y, p.y);
    p.z = sanitizeFinite(z, p.z);
    return true;
  }

  function upsertWorldEntity(entity) {
    if (!entity || entity.netId === undefined) return false;
    const netId = Math.max(0, Math.trunc(sanitizeFinite(entity.netId, 0))) >>> 0;
    const rec = {
      ...entity,
      netId,
      worldName: String(entity.worldName || 'wasteland_prime').trim().toLowerCase(),
      qmrtPhase: sanitizeFinite(entity.qmrtPhase, 0),
      x: sanitizeFinite(entity.x, 0),
      y: sanitizeFinite(entity.y, 0),
      z: sanitizeFinite(entity.z, 0),
      radius: Math.max(0.5, sanitizeFinite(entity.radius, 1.0)),
    };
    entities.set(netId, rec);
    spatialGrid.upsert({
      id: `net_${netId}`,
      x: rec.x,
      y: rec.y,
      z: rec.z,
      radius: rec.radius,
      userData: rec,
    });
    return true;
  }

  function removeWorldEntity(netId) {
    const id = Math.max(0, Math.trunc(sanitizeFinite(netId, 0))) >>> 0;
    spatialGrid.remove(`net_${id}`);
    return entities.delete(id);
  }

  function areInSameParallelWorld(a, b) {
    if (!a || !b) return false;
    return a.worldName === b.worldName && Math.abs(a.qmrtPhase - b.qmrtPhase) <= phaseTol;
  }

  /**
   * 仅向目标客户端返回同一命名平行世界且位于 AOI 兴趣半径内的实体（分 near 高频与 mid 低频两圈）。
   */
  function filterEntitiesForPeer(peerId, { radiusMeters = midR } = {}) {
    const peer = peers.get(String(peerId));
    if (!peer) return { visibleEntities: [], nearCount: 0, midCount: 0, culledCount: entities.size };

    const queryR = Math.max(1, sanitizeFinite(radiusMeters, midR));
    const hits = spatialGrid.querySphere({ x: peer.x, y: peer.y, z: peer.z }, queryR, { returnEntities: true });
    const visibleEntities = [];
    let nearCount = 0;
    let midCount = 0;

    for (let i = 0; i < hits.length; i += 1) {
      const rec = hits[i]?.userData;
      if (!rec || !areInSameParallelWorld(peer, rec)) continue;
      const dist = Math.hypot(rec.x - peer.x, rec.y - peer.y, rec.z - peer.z);
      if (dist > queryR) continue;
      const tier = dist <= nearR ? 'near' : 'mid';
      if (tier === 'near') nearCount += 1;
      else midCount += 1;
      visibleEntities.push({ ...rec, aoiTier: tier, distanceMeters: Number(dist.toFixed(3)) });
    }

    visibleEntities.sort((a, b) => a.distanceMeters - b.distanceMeters || a.netId - b.netId);
    return {
      visibleEntities,
      nearCount,
      midCount,
      culledCount: Math.max(0, entities.size - visibleEntities.length),
    };
  }

  /**
   * 平行世界汇合路由：同 worldName 且 QMRT 相位差 <= tolerance 的客户端（或同 4 人小队）互通。
   */
  function resolveRoutedPeers(senderPeerId, { squadOnly = false } = {}) {
    const sender = peers.get(String(senderPeerId));
    if (!sender) return [];
    const recipients = [];
    for (const other of peers.values()) {
      if (other.peerId === sender.peerId) continue;
      if (!areInSameParallelWorld(sender, other)) continue;
      if (squadOnly && (!sender.squadId || other.squadId !== sender.squadId)) continue;
      recipients.push(other.peerId);
    }
    recipients.sort();
    return recipients;
  }

  /**
   * ±100m 大世界原点漂移同步：Peer 与全部实体及空间网格同步平移，AOI 裁切结果严格不变。
   */
  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    originShift = [originShift[0] + sx, originShift[1] + sy, originShift[2] + sz];

    for (const p of peers.values()) {
      p.x += sx;
      p.y += sy;
      p.z += sz;
    }
    for (const rec of entities.values()) {
      rec.x += sx;
      rec.y += sy;
      rec.z += sz;
    }
    spatialGrid.applyOriginShift(sx, sy, sz);
  }

  function getDiagnostics() {
    return {
      peerCount: peers.size,
      entityCount: entities.size,
      squadCount: squads.size,
      nearRadiusMeters: nearR,
      midRadiusMeters: midR,
      qmrtPhaseTolerance: phaseTol,
      originShift: [...originShift],
    };
  }

  function dispose() {
    peers.clear();
    entities.clear();
    squads.clear();
  }

  return {
    joinWorld,
    leaveWorld,
    updatePeerPosition,
    upsertWorldEntity,
    removeWorldEntity,
    filterEntitiesForPeer,
    resolveRoutedPeers,
    applyOriginShift,
    getDiagnostics,
    dispose,
  };
}
