// FtAiDebugSnapshot.js — 零 DOM 只读 AI 调试快照契约 ft.ai.debug-snapshot/v1（供 TechArt AI 调试面板消费 · <=160L · 决策 #173）。

import { sanitizeFinite } from '../core/NumericGuards.js';

export const FT_AI_DEBUG_SNAPSHOT_SCHEMA = 'ft.ai.debug-snapshot/v1';

const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

function normalizeBehaviorNodes(rawNodes) {
  if (!Array.isArray(rawNodes)) return [];
  const counts = new Map();
  for (let index = 0; index < rawNodes.length; index += 1) {
    const entry = rawNodes[index];
    if (!entry) continue;
    if (typeof entry === 'string') {
      const prev = counts.get(entry) || { nodeId: entry, state: 'running', count: 0 };
      prev.count += 1;
      counts.set(entry, prev);
    } else if (typeof entry === 'object' && entry.nodeId) {
      const key = String(entry.nodeId);
      const addCount = Math.max(1, Math.trunc(sanitizeFinite(entry.count, 1)));
      const prev = counts.get(key) || { nodeId: key, state: String(entry.state || 'running'), count: 0 };
      prev.count += addCount;
      counts.set(key, prev);
    }
  }
  return Array.from(counts.values()).sort((left, right) => right.count - left.count);
}

function normalizeUtilityTopScores(rawScores, maxItems = 6) {
  if (!Array.isArray(rawScores)) return [];
  return rawScores
    .filter((entry) => entry && (entry.actionId || entry.id || entry.name))
    .map((entry) => ({
      actionId: String(entry.actionId || entry.id || entry.name),
      score: Number(sanitizeFinite(entry.score, 0).toFixed(4)),
      weight: Number(sanitizeFinite(entry.weight, 1).toFixed(3)),
    }))
    .sort((left, right) => right.score - left.score)
    .slice(0, Math.max(1, Math.trunc(maxItems)));
}

function sampleCrowdRadarAgents(crowdScheduler, maxRadarSamples = 128) {
  if (!crowdScheduler || typeof crowdScheduler.getSoaBuffers !== 'function') return [];
  const soa = crowdScheduler.getSoaBuffers();
  if (!soa || !soa.posX || !soa.active || soa.activeCount <= 0) return [];
  const cap = Math.max(0, Math.trunc(sanitizeFinite(maxRadarSamples, 128)));
  if (cap === 0) return [];
  const stride = Math.max(1, Math.ceil(soa.activeCount / cap));
  const sampled = [];
  let seen = 0;
  for (let idx = 0; idx < soa.highWaterMark && sampled.length < cap; idx += 1) {
    if (soa.active[idx] === 0) continue;
    if (seen % stride === 0) {
      sampled.push({
        id: idx,
        x: Number(soa.posX[idx].toFixed(2)),
        z: Number(soa.posZ[idx].toFixed(2)),
        vx: Number(soa.velX[idx].toFixed(2)),
        vz: Number(soa.velZ[idx].toFixed(2)),
        priority: soa.priority ? soa.priority[idx] : 1,
      });
    }
    seen += 1;
  }
  return sampled;
}

/**
 * 构建只读 AI 调试快照（schema: 'ft.ai.debug-snapshot/v1'），汇聚群集步进性能、警戒分布、行为树节点、效用 Top 打分与活跃听觉脉冲。
 */
export function buildFtAiDebugSnapshot({
  crowdScheduler = null,
  audioBridge = null,
  perceptionSystem = null,
  behaviorTreeNodes = [],
  utilityScores = [],
  frameIndex = 0,
  timestampMs = nowMs(),
  maxRadarSamples = 128,
  maxAudioPulses = 16,
} = {}) {
  const crowdStats = crowdScheduler?.getStats?.() || null;
  const bridgeDist = audioBridge?.getAlertDistribution?.() || null;
  const percDiag = perceptionSystem?.getDiagnostics?.() || null;

  const alertDistribution = bridgeDist
    ? {
      unaware: bridgeDist.unaware,
      suspicious: bridgeDist.suspicious,
      alerted: bridgeDist.alerted,
      searching: percDiag?.searchingCount || bridgeDist.searching || 0,
      total: bridgeDist.total,
    }
    : (percDiag
      ? {
        unaware: Math.max(0, percDiag.agentCount - percDiag.alertCount - percDiag.suspiciousCount - percDiag.searchingCount),
        suspicious: percDiag.suspiciousCount,
        alerted: percDiag.alertCount,
        searching: percDiag.searchingCount,
        total: percDiag.agentCount,
      }
      : { unaware: 0, suspicious: 0, alerted: 0, searching: 0, total: 0 });

  const activeAudioPulses = (audioBridge?.getRecentAudioPulses?.(maxAudioPulses) || []).map((p) => ({
    ...p, source: p.sourceId || p.category, occlusionFactor: p.avgOcclusion ?? 0, radius: p.radiusMeters ?? 10,
  }));
  const nodeDistribution = normalizeBehaviorNodes(behaviorTreeNodes);
  const utilityTopScores = normalizeUtilityTopScores(utilityScores, 6);
  const radarAgents = sampleCrowdRadarAgents(crowdScheduler, maxRadarSamples);
  const agentCount = crowdStats?.activeCount || 0;
  const frameMs = crowdStats?.lastFrameMs || 0;
  const usingWorker = (crowdStats?.workerDispatches || 0) > 0;

  return Object.freeze({
    schema: FT_AI_DEBUG_SNAPSHOT_SCHEMA,
    frameIndex: Math.max(0, Math.trunc(sanitizeFinite(frameIndex, 0))),
    timestampMs: Math.round(sanitizeFinite(timestampMs, 0)),
    agentCount,
    stepMs: frameMs,
    usingWorker,
    workerMode: usingWorker ? 'Worker 批调度' : '主线程同步',
    crowd: Object.freeze({
      agentCount, capacity: crowdStats?.capacity || 0, frameMs, avgFrameMs: crowdStats?.avgFrameMs || 0,
      maxFrameMs: crowdStats?.maxFrameMs || 0, overlapResolvedCount: crowdStats?.overlapResolvedCount || 0,
      workerDispatches: crowdStats?.workerDispatches || 0, nanGuardTrips: crowdStats?.nanGuardTrips || 0,
    }),
    alertness: Object.freeze(alertDistribution),
    alertDistribution: Object.freeze(alertDistribution),
    behaviorTree: Object.freeze({
      activeNodeCount: nodeDistribution.reduce((sum, entry) => sum + entry.count, 0),
      nodeDistribution,
    }),
    utilityTopScores,
    soundPulses: activeAudioPulses,
    activeAudioPulses,
    agents: radarAgents,
    radarAgents,
  });
}

/** 校验对象是否严格满足 ft.ai.debug-snapshot/v1 只读快照契约。 */
export function validateFtAiDebugSnapshot(snapshot) {
  const errors = [];
  if (!snapshot || typeof snapshot !== 'object') return { valid: false, errors: ['snapshot_not_object'] };
  if (snapshot.schema !== FT_AI_DEBUG_SNAPSHOT_SCHEMA) errors.push(`invalid_schema:${snapshot.schema}`);
  if (!snapshot.crowd || !Number.isFinite(snapshot.crowd.agentCount) || !Number.isFinite(snapshot.crowd.frameMs)) {
    errors.push('invalid_crowd_metrics');
  }
  const ad = snapshot.alertDistribution;
  if (!ad || !Number.isFinite(ad.unaware) || !Number.isFinite(ad.suspicious) || !Number.isFinite(ad.alerted)) {
    errors.push('invalid_alert_distribution');
  }
  if (!snapshot.behaviorTree || !Array.isArray(snapshot.behaviorTree.nodeDistribution)) errors.push('invalid_behavior_tree');
  if (!Array.isArray(snapshot.utilityTopScores)) errors.push('invalid_utility_top_scores');
  if (!Array.isArray(snapshot.activeAudioPulses)) errors.push('invalid_active_audio_pulses');
  if (!Array.isArray(snapshot.radarAgents)) errors.push('invalid_radar_agents');
  return { valid: errors.length === 0, errors };
}
