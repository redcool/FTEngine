// AoiAndParallelWorldRouter.js — L2 联机域空间 AOI 兴趣裁切 + 4 人小队与命名平行世界（worldName + QMRT 相位）路由契约（FTEngine v0.1.4.0 Stage R3C）。
// 严守 L0→L4 DAG：仅单向引用 L1 core/scene-spatial/MultiScaleSpatialGrid.js，零外部网络依赖、支持离线模拟双端回环。

import { createMultiScaleSpatialGrid } from '../core/scene-spatial/MultiScaleSpatialGrid.js';
import { DEFAULT_AOI_BUDGET, SNAPSHOT_PROTOCOL_VERSION } from './NetworkContracts.js';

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

  function toLocalRenderCoords(authPos) {
    return {
      x: sanitizeFinite(authPos?.x ?? authPos?.[0], 0) + originShift[0],
      y: sanitizeFinite(authPos?.y ?? authPos?.[1], 0) + originShift[1],
      z: sanitizeFinite(authPos?.z ?? authPos?.[2], 0) + originShift[2],
    };
  }

  function toAuthoritativeCoords(localPos) {
    return {
      x: sanitizeFinite(localPos?.x ?? localPos?.[0], 0) - originShift[0],
      y: sanitizeFinite(localPos?.y ?? localPos?.[1], 0) - originShift[1],
      z: sanitizeFinite(localPos?.z ?? localPos?.[2], 0) - originShift[2],
    };
  }

  function joinWorld({
    peerId,
    worldName = 'wasteland_prime',
    qmrtPhase = 0.0,
    squadId = null,
    x = 0,
    y = 0,
    z = 0,
    coordSpace = 'authoritative',
  } = {}) {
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

    const inX = sanitizeFinite(x, 0);
    const inY = sanitizeFinite(y, 0);
    const inZ = sanitizeFinite(z, 0);
    const authX = coordSpace === 'local' ? inX - originShift[0] : inX;
    const authY = coordSpace === 'local' ? inY - originShift[1] : inY;
    const authZ = coordSpace === 'local' ? inZ - originShift[2] : inZ;

    peers.set(pid, {
      peerId: pid,
      worldName: normalizedWorld,
      qmrtPhase: phase,
      squadId: assignedSquad,
      // 权威绝对 FP64 坐标（严禁被本地 applyOriginShift 污染）
      authX,
      authY,
      authZ,
      // 本地渲染偏移坐标（随 applyOriginShift 平移）
      x: authX + originShift[0],
      y: authY + originShift[1],
      z: authZ + originShift[2],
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

  function updatePeerPosition(peerId, x, y, z, { coordSpace = 'authoritative' } = {}) {
    const p = peers.get(String(peerId));
    if (!p) return false;
    const inX = sanitizeFinite(x, p.authX);
    const inY = sanitizeFinite(y, p.authY);
    const inZ = sanitizeFinite(z, p.authZ);
    if (coordSpace === 'local') {
      p.authX = inX - originShift[0];
      p.authY = inY - originShift[1];
      p.authZ = inZ - originShift[2];
    } else {
      p.authX = inX;
      p.authY = inY;
      p.authZ = inZ;
    }
    p.x = p.authX + originShift[0];
    p.y = p.authY + originShift[1];
    p.z = p.authZ + originShift[2];
    return true;
  }

  function upsertWorldEntity(entity, { coordSpace = 'authoritative' } = {}) {
    if (!entity || entity.netId === undefined) return false;
    const netId = Math.max(0, Math.trunc(sanitizeFinite(entity.netId, 0))) >>> 0;
    const inX = sanitizeFinite(entity.x, 0);
    const inY = sanitizeFinite(entity.y, 0);
    const inZ = sanitizeFinite(entity.z, 0);
    const authX = coordSpace === 'local' ? inX - originShift[0] : inX;
    const authY = coordSpace === 'local' ? inY - originShift[1] : inY;
    const authZ = coordSpace === 'local' ? inZ - originShift[2] : inZ;
    const localX = authX + originShift[0];
    const localY = authY + originShift[1];
    const localZ = authZ + originShift[2];

    const rec = {
      ...entity,
      netId,
      worldName: String(entity.worldName || 'wasteland_prime').trim().toLowerCase(),
      qmrtPhase: sanitizeFinite(entity.qmrtPhase, 0),
      authX,
      authY,
      authZ,
      x: localX,
      y: localY,
      z: localZ,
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
   * ±100m 大世界原点漂移同步：仅平移本地渲染偏移坐标与空间网格，权威 FP64 坐标（authX/authY/authZ）严格 0 污染！
   */
  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    originShift = [originShift[0] + sx, originShift[1] + sy, originShift[2] + sz];

    for (const p of peers.values()) {
      p.x = p.authX + originShift[0];
      p.y = p.authY + originShift[1];
      p.z = p.authZ + originShift[2];
    }
    for (const rec of entities.values()) {
      rec.x = rec.authX + originShift[0];
      rec.y = rec.authY + originShift[1];
      rec.z = rec.authZ + originShift[2];
    }
    spatialGrid.applyOriginShift(sx, sy, sz);
  }

  function getAuthoritativePeerPosition(peerId) {
    const p = peers.get(String(peerId));
    if (!p) return null;
    return { x: p.authX, y: p.authY, z: p.authZ };
  }

  function getAuthoritativeEntityPosition(netId) {
    const rec = entities.get(Math.max(0, Math.trunc(sanitizeFinite(netId, 0))) >>> 0);
    if (!rec) return null;
    return { x: rec.authX, y: rec.authY, z: rec.authZ };
  }

  /**
   * 构造上行同步包：严格只读权威绝对 FP64 坐标，免疫任意次数 ±100m applyOriginShift 漂移。
   */
  function buildUplinkSyncPacket(peerId, { serverTick = 0 } = {}) {
    const p = peers.get(String(peerId));
    if (!p) return null;
    return {
      protocolVersion: SNAPSHOT_PROTOCOL_VERSION,
      serverTick: Math.max(0, Math.trunc(sanitizeFinite(serverTick, 0))) >>> 0,
      peerId: p.peerId,
      worldName: p.worldName,
      qmrtPhase: p.qmrtPhase,
      squadId: p.squadId,
      coordSpace: 'authoritative_fp64',
      originShiftContaminated: false,
      authoritativePosition: { x: p.authX, y: p.authY, z: p.authZ },
      localRenderPosition: { x: p.x, y: p.y, z: p.z },
    };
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
      authoritativeFp64Isolated: true,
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
    toLocalRenderCoords,
    toAuthoritativeCoords,
    getAuthoritativePeerPosition,
    getAuthoritativeEntityPosition,
    buildUplinkSyncPacket,
    getDiagnostics,
    dispose,
  };
}
