// NetSnapshotInterpolator.js — L2 联机域延迟缓冲快照插值与客户端预测回滚对账（<=215L，并重导出 createBinarySnapshotCodec）。

import { DEFAULT_AOI_BUDGET } from './NetworkContracts.js';
import { createBinarySnapshotCodec } from './NetBinarySnapshotCodec.js';

export { createBinarySnapshotCodec };

function sanitizeFinite(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clamp(value, minValue, maxValue) {
  return value < minValue ? minValue : value > maxValue ? maxValue : value;
}

function lerpAngle(a, b, t) {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * clamp(t, 0, 1);
}

/** 创建延迟缓冲快照插值器与客户端预测回滚对账器。 */
export function createNetSnapshotInterpolator({
  renderDelayMs = DEFAULT_AOI_BUDGET.interpolationDelayMs,
  maxBufferedSnapshots = 32,
  reconcileSnapThresholdMeters = 0.02,
} = {}) {
  const delayMs = Math.max(0, sanitizeFinite(renderDelayMs, 100));
  const maxBuf = Math.max(4, Math.trunc(sanitizeFinite(maxBufferedSnapshots, 32)));
  const snapThreshold = Math.max(0.001, sanitizeFinite(reconcileSnapThresholdMeters, 0.02));

  const snapshots = [];
  const pendingInputs = [];
  let localPredictedState = { x: 0, y: 0, z: 0, yaw: 0 };
  let totalReconciliations = 0;
  let totalCorrections = 0;
  let maxCorrectionErrorMeters = 0;
  let originShift = [0, 0, 0];

  function pushServerSnapshot(decodedSnapshot) {
    if (!decodedSnapshot || !Array.isArray(decodedSnapshot.entities)) return false;
    const entityMap = new Map();
    const prev = snapshots.length > 0 ? snapshots[snapshots.length - 1] : null;
    if (prev) for (const [k, v] of prev.entityMap.entries()) entityMap.set(k, { ...v });
    for (const e of decodedSnapshot.entities) entityMap.set(e.netId, { ...e });

    snapshots.push({ seq: decodedSnapshot.seq, serverTimeMs: sanitizeFinite(decodedSnapshot.serverTimeMs, 0), entityMap });
    snapshots.sort((a, b) => a.serverTimeMs - b.serverTimeMs);
    while (snapshots.length > maxBuf) snapshots.shift();
    return true;
  }

  function sampleInterpolatedWorld(clientNowMs) {
    if (snapshots.length === 0) return [];
    const targetTime = sanitizeFinite(clientNowMs, 0) - delayMs;
    if (snapshots.length === 1 || targetTime <= snapshots[0].serverTimeMs) {
      return Array.from(snapshots[0].entityMap.values()).map((e) => ({ ...e }));
    }
    const last = snapshots[snapshots.length - 1];
    if (targetTime >= last.serverTimeMs) {
      return Array.from(last.entityMap.values()).map((e) => ({ ...e }));
    }

    let s0 = snapshots[0], s1 = snapshots[1];
    for (let i = 0; i < snapshots.length - 1; i += 1) {
      if (snapshots[i].serverTimeMs <= targetTime && snapshots[i + 1].serverTimeMs >= targetTime) {
        s0 = snapshots[i]; s1 = snapshots[i + 1]; break;
      }
    }
    const alpha = clamp((targetTime - s0.serverTimeMs) / Math.max(1e-3, s1.serverTimeMs - s0.serverTimeMs), 0, 1);

    const out = [];
    for (const [netId, e1] of s1.entityMap.entries()) {
      const e0 = s0.entityMap.get(netId);
      if (!e0) {
        out.push({ ...e1 });
      } else {
        out.push({
          netId,
          x: Number((e0.x + (e1.x - e0.x) * alpha).toFixed(4)),
          y: Number((e0.y + (e1.y - e0.y) * alpha).toFixed(4)),
          z: Number((e0.z + (e1.z - e0.z) * alpha).toFixed(4)),
          vx: Number((e0.vx + (e1.vx - e0.vx) * alpha).toFixed(3)),
          vz: Number((e0.vz + (e1.vz - e0.vz) * alpha).toFixed(3)),
          yaw: Number(lerpAngle(e0.yaw, e1.yaw, alpha).toFixed(4)),
          hp: e1.hp, flags: e1.flags,
        });
      }
    }
    return out;
  }

  function applyLocalStep(state, input) {
    const dt = Math.max(0, Math.min(0.2, sanitizeFinite(input.dt, 1 / 60)));
    const speed = Math.max(0, sanitizeFinite(input.speed, 6.0));
    return {
      x: Number((state.x + sanitizeFinite(input.moveX, 0) * speed * dt).toFixed(5)),
      y: state.y,
      z: Number((state.z + sanitizeFinite(input.moveZ, 0) * speed * dt).toFixed(5)),
      yaw: input.yaw !== undefined ? sanitizeFinite(input.yaw, state.yaw) : state.yaw,
    };
  }

  function recordPredictedInput(input) {
    const item = {
      seq: Math.max(0, Math.trunc(sanitizeFinite(input?.seq, pendingInputs.length + 1))),
      dt: Math.max(0, Math.min(0.2, sanitizeFinite(input?.dt, 1 / 60))),
      moveX: clamp(sanitizeFinite(input?.moveX, 0), -1, 1),
      moveZ: clamp(sanitizeFinite(input?.moveZ, 0), -1, 1),
      speed: Math.max(0, sanitizeFinite(input?.speed, 6.0)),
      yaw: input?.yaw,
    };
    pendingInputs.push(item);
    localPredictedState = applyLocalStep(localPredictedState, item);
    return { ...localPredictedState };
  }

  /** 权威状态到达后：丢弃 <= lastAckedSeq 的历史输入，从权威坐标确定性重放未确认输入并检测误差回滚。 */
  function reconcileAuthoritativeState({ lastAckedSeq = 0, x = 0, y = 0, z = 0, yaw = 0 } = {}) {
    totalReconciliations += 1;
    const ack = Math.max(0, Math.trunc(sanitizeFinite(lastAckedSeq, 0)));
    while (pendingInputs.length > 0 && pendingInputs[0].seq <= ack) pendingInputs.shift();

    let replayed = {
      x: sanitizeFinite(x, 0), y: sanitizeFinite(y, 0), z: sanitizeFinite(z, 0), yaw: sanitizeFinite(yaw, 0),
    };
    for (let i = 0; i < pendingInputs.length; i += 1) replayed = applyLocalStep(replayed, pendingInputs[i]);

    const errMeters = Math.hypot(replayed.x - localPredictedState.x, replayed.z - localPredictedState.z);
    const corrected = errMeters > snapThreshold;
    if (corrected) {
      totalCorrections += 1;
      maxCorrectionErrorMeters = Math.max(maxCorrectionErrorMeters, errMeters);
      localPredictedState = replayed;
    }
    return { corrected, errorMeters: Number(errMeters.toFixed(5)), pendingInputCount: pendingInputs.length, state: { ...localPredictedState } };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = sanitizeFinite(dx, 0), sy = sanitizeFinite(dy, 0), sz = sanitizeFinite(dz, 0);
    originShift = [originShift[0] + sx, originShift[1] + sy, originShift[2] + sz];
    localPredictedState.x += sx; localPredictedState.y += sy; localPredictedState.z += sz;
    for (const snap of snapshots) {
      for (const e of snap.entityMap.values()) { e.x += sx; e.y += sy; e.z += sz; }
    }
  }

  return {
    pushServerSnapshot, sampleInterpolatedWorld, recordPredictedInput, reconcileAuthoritativeState, applyOriginShift,
    getLocalPredictedState: () => ({ ...localPredictedState }),
    setLocalPredictedState(s) {
      localPredictedState = {
        x: sanitizeFinite(s?.x, 0), y: sanitizeFinite(s?.y, 0), z: sanitizeFinite(s?.z, 0), yaw: sanitizeFinite(s?.yaw, 0),
      };
    },
    getDiagnostics: () => ({
      bufferedSnapshots: snapshots.length, renderDelayMs: delayMs, pendingInputs: pendingInputs.length,
      totalReconciliations, totalCorrections,
      maxCorrectionErrorMeters: Number(maxCorrectionErrorMeters.toFixed(5)),
      originShift: [...originShift],
    }),
  };
}
