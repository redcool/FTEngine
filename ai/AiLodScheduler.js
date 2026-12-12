// AiLodScheduler.js — L2 AI 域三环距离算力分层降频调度器与 FtProfiler 零 GC 直连（FTEngine v0.1.3.0 Stage R3B）。
// 核心架构：
//   1. 按距离将群体 AI 自动分桶：near（0~35m 每帧 60Hz）、mid（35~100m 4Hz）、far（>100m 1Hz/休眠）；
//   2. 确定性错峰相位分配（避免同帧集中触发中远环更新导致帧峰抖动）；
//   3. 零 GC 直连 L1 profiler/（window.__ftProfiler.getSnapshot().ai），汇总 activeCount、lodBuckets、activeTokenHolders、maxTokens、stuckRecoveries、flowFieldRebuildMs。

import { AI_DEBUG_LOD_BUCKET_CODES } from '../core/AiDebugSnapshotContract.js';

export const AI_LOD_BUCKETS = Object.freeze({
  NEAR: 'near',
  MID: 'mid',
  FAR: 'far',
});

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 创建三环 AI 分级调度器（零裸 Math.random、直连 L1 profiler/）。
 */
export function createAiLodScheduler({
  nearRadiusMeters = 35,
  midRadiusMeters = 100,
  midIntervalSeconds = 0.25, // 4Hz
  farIntervalSeconds = 1.0,  // 1Hz
  profiler = null,
  tokenCoordinator = null,
  rvoAvoidance = null,
  squadCoordinator = null,
} = {}) {
  const nearR = Math.max(5, sanitizeFinite(nearRadiusMeters, 35));
  const midR = Math.max(nearR + 5, sanitizeFinite(midRadiusMeters, 100));
  const midInt = Math.max(0.05, sanitizeFinite(midIntervalSeconds, 0.25));
  const farInt = Math.max(midInt, sanitizeFinite(farIntervalSeconds, 1.0));

  /** @type {Map<string, { id: string, x: number, z: number, bucket: string, accumSec: number, tickCount: number, dormant: boolean, onTick: Function | null }>} */
  const agents = new Map();
  let phaseSeq = 0;
  let totalFrames = 0;
  let totalAgentTicksExecuted = 0;
  let disposed = false;

  // 预分配复用计数对象（零 GC）
  const bucketCounts = { near: 0, mid: 0, far: 0 };
  const bucketArray = [0, 0, 0];

  function registerAgent({ id, x = 0, z = 0, onTick = null } = {}) {
    if (disposed) return null;
    const key = String(id || `lod_ai_${agents.size + 1}`);
    const phaseIdx = phaseSeq++;
    const rec = {
      id: key,
      x: sanitizeFinite(x, 0),
      z: sanitizeFinite(z, 0),
      bucket: AI_LOD_BUCKETS.NEAR,
      // 确定性初始相位错峰，防止 100 怪在同一帧扎堆触发 4Hz/1Hz 更新
      accumSec: (phaseIdx % 8) * (midInt / 8),
      tickCount: 0,
      dormant: false,
      onTick: typeof onTick === 'function' ? onTick : null,
    };
    agents.set(key, rec);
    return rec;
  }

  function unregisterAgent(id) {
    return agents.delete(String(id));
  }

  function setAgentPosition(id, x, z) {
    const rec = agents.get(String(id));
    if (!rec) return false;
    rec.x = sanitizeFinite(x, rec.x);
    rec.z = sanitizeFinite(z, rec.z);
    return true;
  }

  /**
   * 步进一帧：按与玩家距离动态分桶并按各自频率触发 onTick，随后零 GC 同步写入 FtProfiler。
   */
  function update(deltaSeconds = 1 / 60, playerPos = [0, 0, 0], { farDormant = false } = {}) {
    if (disposed) return getDiagnostics();
    const dt = Math.max(0.001, Math.min(0.2, sanitizeFinite(deltaSeconds, 1 / 60)));
    const px = sanitizeFinite(playerPos?.x ?? playerPos?.[0], 0);
    const pz = sanitizeFinite(playerPos?.z ?? playerPos?.[2], 0);

    totalFrames += 1;
    bucketCounts.near = 0;
    bucketCounts.mid = 0;
    bucketCounts.far = 0;
    let executedThisFrame = 0;

    for (const rec of agents.values()) {
      const dist = Math.hypot(rec.x - px, rec.z - pz);
      if (dist <= nearR) {
        rec.bucket = AI_LOD_BUCKETS.NEAR;
        rec.dormant = false;
        bucketCounts.near += 1;
        rec.accumSec = 0;
        rec.tickCount += 1;
        executedThisFrame += 1;
        if (rec.onTick) rec.onTick(dt, rec.bucket, dist);
      } else if (dist <= midR) {
        rec.bucket = AI_LOD_BUCKETS.MID;
        rec.dormant = false;
        bucketCounts.mid += 1;
        rec.accumSec += dt;
        if (rec.accumSec >= midInt) {
          const stepDt = rec.accumSec;
          rec.accumSec -= midInt;
          rec.tickCount += 1;
          executedThisFrame += 1;
          if (rec.onTick) rec.onTick(stepDt, rec.bucket, dist);
        }
      } else {
        rec.bucket = AI_LOD_BUCKETS.FAR;
        bucketCounts.far += 1;
        if (farDormant) {
          rec.dormant = true;
        } else {
          rec.dormant = false;
          rec.accumSec += dt;
          if (rec.accumSec >= farInt) {
            const stepDt = rec.accumSec;
            rec.accumSec -= farInt;
            rec.tickCount += 1;
            executedThisFrame += 1;
            if (rec.onTick) rec.onTick(stepDt, rec.bucket, dist);
          }
        }
      }
    }

    totalAgentTicksExecuted += executedThisFrame;
    bucketArray[0] = bucketCounts.near;
    bucketArray[1] = bucketCounts.mid;
    bucketArray[2] = bucketCounts.far;

    // 直连 L1 profiler/ 输出零 GC AI 遥测
    if (profiler && typeof profiler.recordAi === 'function') {
      const tokDiag = tokenCoordinator && typeof tokenCoordinator.getDiagnostics === 'function'
        ? tokenCoordinator.getDiagnostics()
        : null;
      const rvoDiag = rvoAvoidance && typeof rvoAvoidance.getDiagnostics === 'function'
        ? rvoAvoidance.getDiagnostics()
        : null;
      const sqDiag = squadCoordinator && typeof squadCoordinator.getDiagnostics === 'function'
        ? squadCoordinator.getDiagnostics()
        : null;

      profiler.recordAi({
        activeCount: agents.size,
        lodBuckets: bucketCounts,
        activeTokenHolders: tokDiag ? tokDiag.activeTokenHolders : 0,
        maxTokens: tokDiag ? tokDiag.maxTokens : 0,
        stuckRecoveries: rvoDiag ? rvoDiag.stuckRecoveries : 0,
        flowFieldRebuildMs: sqDiag ? sqDiag.flowFieldRebuildMs : 0,
      });
    }

    return {
      activeCount: agents.size,
      executedThisFrame,
      lodBuckets: { ...bucketCounts },
      lodBucketsArray: [...bucketArray],
    };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = sanitizeFinite(dx, 0);
    const sz = sanitizeFinite(dz, 0);
    for (const rec of agents.values()) {
      rec.x += sx;
      rec.z += sz;
    }
  }

  function getDiagnostics() {
    return {
      activeCount: agents.size,
      lodBuckets: { ...bucketCounts },
      lodBucketsArray: [...bucketArray],
      totalFrames,
      totalAgentTicksExecuted,
      nearRadiusMeters: nearR,
      midRadiusMeters: midR,
      disposed,
    };
  }

  function exportDebugSnapshot(snapshotBuffer, playerPos = [0, 0, 0]) {
    if (!snapshotBuffer || !snapshotBuffer.debugEnabled || disposed) return 0;
    const px = sanitizeFinite(playerPos?.x ?? playerPos?.[0], 0);
    const pz = sanitizeFinite(playerPos?.z ?? playerPos?.[2], 0);
    let written = 0;
    for (const rec of agents.values()) {
      const bucketCode = AI_DEBUG_LOD_BUCKET_CODES[rec.bucket] ?? 2;
      const tickRateHz = bucketCode === 0 ? 60 : bucketCode === 1 ? 1 / midInt : 1 / farInt;
      const dist = Math.hypot(rec.x - px, rec.z - pz);
      if (snapshotBuffer.pushLodState(rec.x, rec.z, bucketCode, rec.dormant, tickRateHz, dist)) {
        written += 1;
      }
    }
    return written;
  }

  function dispose() {
    disposed = true;
    agents.clear();
  }

  return {
    registerAgent,
    unregisterAgent,
    setAgentPosition,
    update,
    applyOriginShift,
    exportDebugSnapshot,
    getDiagnostics,
    dispose,
  };
}
