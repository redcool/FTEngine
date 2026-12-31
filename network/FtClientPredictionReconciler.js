// FtClientPredictionReconciler.js — L2 商业级客户端预测 + 权威回滚重演（CSP + Visual Error Smoothing）与服务端延迟补偿回溯环形历史（0 DOM/Three · <=280L）。

function finiteOr(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function cloneMotionState(state) {
  return {
    x: finiteOr(state?.x, 0), y: finiteOr(state?.y, 0), z: finiteOr(state?.z, 0),
    vx: finiteOr(state?.vx, 0), vy: finiteOr(state?.vy, 0), vz: finiteOr(state?.vz, 0),
    yaw: finiteOr(state?.yaw, 0),
  };
}

/** 默认确定性 3D 运动学预测步进函数（客户端与权威服务端共享同源逻辑，支持速度归一与世界边界/自定义覆写）。 */
export function defaultFtPredictionStep(state, input, deltaSeconds) {
  const dt = Math.max(0, Math.min(0.25, finiteOr(deltaSeconds, 1 / 60)));
  const speed = Math.max(0, finiteOr(input?.speed, 6.0));
  const rawX = finiteOr(input?.moveX, 0), rawZ = finiteOr(input?.moveZ, 0), planarLen = Math.hypot(rawX, rawZ);
  const vx = (planarLen > 1 ? rawX / planarLen : rawX) * speed, vz = (planarLen > 1 ? rawZ / planarLen : rawZ) * speed, vy = finiteOr(input?.moveY, 0) * speed;
  return { x: state.x + vx * dt, y: state.y + vy * dt, z: state.z + vz * dt, vx, vy, vz, yaw: input?.yaw !== undefined ? finiteOr(input.yaw, state.yaw) : state.yaw };
}

/**
 * 创建客户端预测与权威回滚纠偏器（定长环形 pendingInputs 缓冲 + 阈值回滚重演 + 指数视觉平滑 + 100m 原点漂移对齐）。
 */
export function createFtClientPredictionReconciler({
  initialState = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0 },
  simulateStep = defaultFtPredictionStep,
  pendingCapacity = 128,
  reconcileThreshold = 0.05,
  hardSnapThreshold = 6.0,
  visualSmoothingRate = 16.0,
} = {}) {
  if (typeof simulateStep !== 'function') {
    throw new Error('createFtClientPredictionReconciler 需要有效的 simulateStep 函数');
  }
  const capacity = Math.max(8, Math.min(1024, Math.trunc(finiteOr(pendingCapacity, 128))));
  const recThreshold = Math.max(1e-5, finiteOr(reconcileThreshold, 0.05));
  const snapThreshold = Math.max(recThreshold, finiteOr(hardSnapThreshold, 6.0));
  const smoothRate = Math.max(0.5, finiteOr(visualSmoothingRate, 16.0));

  const ringSlots = Array.from({ length: capacity }, () => ({ seq: 0, dt: 0, timestampMs: 0, input: null, predictedState: null }));
  let ringHead = 0, ringCount = 0, logicalState = cloneMotionState(initialState);
  const visualErrorOffset = { x: 0, y: 0, z: 0 };
  let lastInputSeq = 0, lastAckSeq = 0, reconcileCount = 0, rollbackCount = 0, smoothCorrectionCount = 0, totalReplayedInputs = 0, lastErrorMeters = 0, maxErrorMeters = 0;

  function pushLocalInput(input = {}, deltaSeconds = 1 / 60, timestampMs = 0) {
    const dt = Math.max(0, Math.min(0.25, finiteOr(deltaSeconds, 1 / 60)));
    lastInputSeq += 1;
    const stampedInput = { ...input, seq: lastInputSeq };
    logicalState = cloneMotionState(simulateStep(logicalState, stampedInput, dt));
    if (ringCount === capacity) { ringHead = (ringHead + 1) % capacity; ringCount -= 1; }
    const slot = ringSlots[(ringHead + ringCount) % capacity];
    slot.seq = lastInputSeq; slot.dt = dt; slot.timestampMs = finiteOr(timestampMs, 0);
    slot.input = stampedInput; slot.predictedState = cloneMotionState(logicalState);
    ringCount += 1;
    return { seq: lastInputSeq, dt, timestampMs: slot.timestampMs, input: stampedInput, predictedState: cloneMotionState(logicalState) };
  }

  /**
   * 消费权威服务端确认 (ackSeq, serverState)：剔除 <= ackSeq 已确认输入，误差超阈值回滚并重演全部未确认输入，小误差走平滑收敛。
   */
  function reconcileServerState({ ackSeq = 0, serverState = null } = {}) {
    if (!serverState) return { ignored: true, rolledBack: false, smoothCorrected: false, errorMeters: 0, replayedCount: 0, state: cloneMotionState(logicalState) };
    const cleanAck = Math.max(0, Math.trunc(finiteOr(ackSeq, 0)));
    if (cleanAck < lastAckSeq) {
      return { ignored: true, rolledBack: false, smoothCorrected: false, errorMeters: 0, replayedCount: 0, state: cloneMotionState(logicalState) };
    }
    lastAckSeq = cleanAck;
    reconcileCount += 1;

    let ackedPrediction = null;
    while (ringCount > 0 && ringSlots[ringHead].seq <= cleanAck) {
      if (ringSlots[ringHead].seq === cleanAck) ackedPrediction = ringSlots[ringHead].predictedState;
      ringHead = (ringHead + 1) % capacity;
      ringCount -= 1;
    }

    const authState = cloneMotionState(serverState);
    const comparePose = ackedPrediction || logicalState;
    const errorMeters = Math.hypot(comparePose.x - authState.x, comparePose.y - authState.y, comparePose.z - authState.z);
    lastErrorMeters = errorMeters;
    if (errorMeters > maxErrorMeters) maxErrorMeters = errorMeters;

    if (ackedPrediction && errorMeters <= 1e-6) {
      return { ignored: false, rolledBack: false, smoothCorrected: false, errorMeters: 0, replayedCount: 0, state: cloneMotionState(logicalState) };
    }

    const prevRenderX = logicalState.x + visualErrorOffset.x;
    const prevRenderY = logicalState.y + visualErrorOffset.y;
    const prevRenderZ = logicalState.z + visualErrorOffset.z;

    let replayed = authState;
    for (let i = 0; i < ringCount; i += 1) {
      const slot = ringSlots[(ringHead + i) % capacity];
      replayed = cloneMotionState(simulateStep(replayed, slot.input, slot.dt));
      slot.predictedState = cloneMotionState(replayed);
    }

    const logicalDelta = Math.hypot(replayed.x - logicalState.x, replayed.y - logicalState.y, replayed.z - logicalState.z);
    logicalState = replayed;
    totalReplayedInputs += ringCount;

    const rolledBack = errorMeters > recThreshold;
    const smoothCorrected = !rolledBack && errorMeters > 1e-6;
    if (rolledBack) rollbackCount += 1;
    else if (smoothCorrected) smoothCorrectionCount += 1;

    if (logicalDelta >= snapThreshold) {
      visualErrorOffset.x = 0; visualErrorOffset.y = 0; visualErrorOffset.z = 0;
    } else {
      visualErrorOffset.x = prevRenderX - logicalState.x;
      visualErrorOffset.y = prevRenderY - logicalState.y;
      visualErrorOffset.z = prevRenderZ - logicalState.z;
    }

    return {
      ignored: false, rolledBack, smoothCorrected,
      errorMeters: Number(errorMeters.toFixed(6)),
      replayedCount: ringCount,
      state: cloneMotionState(logicalState),
    };
  }

  function stepVisualSmoothing(deltaSeconds = 1 / 60) {
    const decay = Math.exp(-smoothRate * Math.max(0, finiteOr(deltaSeconds, 1 / 60)));
    visualErrorOffset.x *= decay; visualErrorOffset.y *= decay; visualErrorOffset.z *= decay;
    if (Math.hypot(visualErrorOffset.x, visualErrorOffset.y, visualErrorOffset.z) < 1e-4) { visualErrorOffset.x = 0; visualErrorOffset.y = 0; visualErrorOffset.z = 0; }
    return { ...visualErrorOffset };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = finiteOr(dx, 0), sy = finiteOr(dy, 0), sz = finiteOr(dz, 0);
    logicalState.x += sx; logicalState.y += sy; logicalState.z += sz;
    for (let i = 0; i < ringCount; i += 1) { const p = ringSlots[(ringHead + i) % capacity].predictedState; if (p) { p.x += sx; p.y += sy; p.z += sz; } }
  }

  const getRenderState = () => ({ ...logicalState, x: logicalState.x + visualErrorOffset.x, y: logicalState.y + visualErrorOffset.y, z: logicalState.z + visualErrorOffset.z });
  function reset(nextState = initialState) { logicalState = cloneMotionState(nextState); visualErrorOffset.x = 0; visualErrorOffset.y = 0; visualErrorOffset.z = 0; ringHead = 0; ringCount = 0; lastInputSeq = 0; lastAckSeq = 0; }

  return {
    pushLocalInput, reconcileServerState, stepVisualSmoothing, applyOriginShift, reset,
    getState: () => cloneMotionState(logicalState),
    getRenderState,
    getVisualErrorOffset: () => ({ ...visualErrorOffset }),
    getPendingInputCount: () => ringCount,
    getReconcilerStats: () => ({
      lastInputSeq, lastAckSeq, pendingInputCount: ringCount, reconcileCount, rollbackCount, smoothCorrectionCount,
      totalReplayedInputs, lastErrorMeters: Number(lastErrorMeters.toFixed(6)), maxErrorMeters: Number(maxErrorMeters.toFixed(6)),
      visualOffsetLength: Number(Math.hypot(visualErrorOffset.x, visualErrorOffset.y, visualErrorOffset.z).toFixed(6)),
    }),
  };
}

/**
 * 创建服务端延迟补偿历史状态环形表（Lag Compensation）：按客户端开火时刻精确插值回溯目标位置并做射线球命中判定。
 */
export function createFtLagCompensationHistory({ maxSnapshots = 64, maxRewindMs = 250 } = {}) {
  const capacity = Math.max(4, Math.min(256, Math.trunc(finiteOr(maxSnapshots, 64))));
  const rewindCapMs = Math.max(20, finiteOr(maxRewindMs, 250));
  const snapshots = [];

  function recordSnapshot(serverTimeMs, entities = []) {
    const timeMs = finiteOr(serverTimeMs, 0);
    const entityMap = new Map();
    for (let i = 0; i < entities.length; i += 1) {
      const entity = entities[i];
      if (!entity || entity.entityId === undefined) continue;
      entityMap.set(String(entity.entityId), {
        entityId: String(entity.entityId),
        x: finiteOr(entity.x, 0), y: finiteOr(entity.y, 0), z: finiteOr(entity.z, 0),
        radius: Math.max(0.05, finiteOr(entity.radius, 0.5)),
      });
    }
    snapshots.push({ serverTimeMs: timeMs, entityMap });
    if (snapshots.length > 1 && snapshots[snapshots.length - 1].serverTimeMs < snapshots[snapshots.length - 2].serverTimeMs) {
      snapshots.sort((a, b) => a.serverTimeMs - b.serverTimeMs);
    }
    while (snapshots.length > capacity) snapshots.shift();
  }

  function rewindEntityPose(entityId, targetServerTimeMs) {
    if (snapshots.length === 0) return null;
    const key = String(entityId);
    const latest = snapshots[snapshots.length - 1];
    const minAllowedTime = latest.serverTimeMs - rewindCapMs;
    const clamped = targetServerTimeMs < minAllowedTime;
    const queryTime = Math.max(minAllowedTime, Math.min(latest.serverTimeMs, finiteOr(targetServerTimeMs, latest.serverTimeMs)));

    let older = snapshots[0], newer = latest;
    for (let i = 0; i < snapshots.length - 1; i += 1) {
      if (snapshots[i].serverTimeMs <= queryTime && snapshots[i + 1].serverTimeMs >= queryTime) {
        older = snapshots[i]; newer = snapshots[i + 1]; break;
      }
    }
    const poseA = older.entityMap.get(key), poseB = newer.entityMap.get(key);
    if (!poseA && !poseB) return null;
    if (!poseA) return { ...poseB, queryTimeMs: queryTime, clamped };
    if (!poseB || older === newer) return { ...poseA, queryTimeMs: queryTime, clamped };

    const span = Math.max(1e-4, newer.serverTimeMs - older.serverTimeMs);
    const alpha = Math.max(0, Math.min(1, (queryTime - older.serverTimeMs) / span));
    return {
      entityId: key,
      x: poseA.x + (poseB.x - poseA.x) * alpha,
      y: poseA.y + (poseB.y - poseA.y) * alpha,
      z: poseA.z + (poseB.z - poseA.z) * alpha,
      radius: poseA.radius + (poseB.radius - poseA.radius) * alpha,
      queryTimeMs: queryTime, clamped,
    };
  }

  /** 在回溯后的历史坐标上执行精确射线-球体命中判定（消除高 RTT 下的“打中却判空”体感）。 */
  function evaluateRewoundRayHit({ rayOrigin, rayDirection, maxDistance = 120, targetEntityId, targetServerTimeMs, radiusPadding = 0 } = {}) {
    const pose = rewindEntityPose(targetEntityId, targetServerTimeMs);
    if (!pose) return { hit: false, reason: 'entity_not_found', rewoundPose: null };
    const ox = finiteOr(rayOrigin?.[0] ?? rayOrigin?.x, 0), oy = finiteOr(rayOrigin?.[1] ?? rayOrigin?.y, 0), oz = finiteOr(rayOrigin?.[2] ?? rayOrigin?.z, 0);
    const rawDx = finiteOr(rayDirection?.[0] ?? rayDirection?.x, 0), rawDy = finiteOr(rayDirection?.[1] ?? rayDirection?.y, 0), rawDz = finiteOr(rayDirection?.[2] ?? rayDirection?.z, -1);
    const dirLen = Math.hypot(rawDx, rawDy, rawDz) || 1;
    const dx = rawDx / dirLen, dy = rawDy / dirLen, dz = rawDz / dirLen;

    const toCenterX = pose.x - ox, toCenterY = pose.y - oy, toCenterZ = pose.z - oz;
    const proj = toCenterX * dx + toCenterY * dy + toCenterZ * dz;
    const effectiveRadius = pose.radius + Math.max(0, finiteOr(radiusPadding, 0));
    if (proj < -effectiveRadius || proj > finiteOr(maxDistance, 120) + effectiveRadius) {
      return { hit: false, hitDistance: null, rewoundPose: pose, clamped: pose.clamped };
    }
    const distSq = (toCenterX * toCenterX + toCenterY * toCenterY + toCenterZ * toCenterZ) - proj * proj;
    if (distSq > effectiveRadius * effectiveRadius) {
      return { hit: false, hitDistance: null, rewoundPose: pose, clamped: pose.clamped };
    }
    const hitDist = Math.max(0, proj - Math.sqrt(Math.max(0, effectiveRadius * effectiveRadius - distSq)));
    return {
      hit: hitDist <= finiteOr(maxDistance, 120),
      hitDistance: Number(hitDist.toFixed(5)),
      hitPoint: [ox + dx * hitDist, oy + dy * hitDist, oz + dz * hitDist],
      rewoundPose: pose,
      clamped: pose.clamped,
    };
  }

  return {
    recordSnapshot, rewindEntityPose, evaluateRewoundRayHit,
    clear() { snapshots.length = 0; },
    getSnapshotCount: () => snapshots.length,
  };
}
