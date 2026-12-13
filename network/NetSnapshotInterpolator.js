// NetSnapshotInterpolator.js — L2 联机域增量二进制快照编解码、延迟缓冲插值与客户端预测回滚对账（FTEngine v0.1.4.0 Stage R3C）。
// 纯确定性算法、零 GC TypedArray 复写缓冲、零外部网络依赖（支持离线模拟双端回环测试）。

import {
  DEFAULT_AOI_BUDGET,
  SNAPSHOT_BINARY_MAGIC,
  SNAPSHOT_ENTITY_BYTES,
  SNAPSHOT_HEADER_BYTES,
  SNAPSHOT_HEADER_FLAGS,
  SNAPSHOT_PROTOCOL_VERSION,
} from './NetworkContracts.js';

function sanitizeFinite(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clamp(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

function lerpAngle(a, b, t) {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * clamp(t, 0, 1);
}

/**
 * 创建零 GC 复用的二进制状态快照编解码器（支持增量脏实体裁剪）。
 */
export function createBinarySnapshotCodec({ maxEntities = 256 } = {}) {
  const capacity = Math.max(8, Math.min(4096, Math.trunc(sanitizeFinite(maxEntities, 256))));
  const sharedBuffer = new ArrayBuffer(SNAPSHOT_HEADER_BYTES + capacity * SNAPSHOT_ENTITY_BYTES);
  const sharedView = new DataView(sharedBuffer);
  const sharedBytes = new Uint8Array(sharedBuffer);
  /** @type {Map<number, { x: number, y: number, z: number, yaw: number, hp: number, flags: number }>} */
  const lastSentState = new Map();
  // 预分配复用写槽池（Phase L2B 根治每帧 toWrite=[] 与 { ... } 隐性堆分配）
  const toWriteBuffer = new Array(capacity);
  for (let i = 0; i < capacity; i += 1) {
    toWriteBuffer[i] = { netId: 0, x: 0, y: 0, z: 0, vx: 0, vz: 0, yaw: 0, hp: 0, flags: 0 };
  }
  let encodeCalls = 0;
  let newEntitySlotAllocations = 0;

  function encodeSnapshot({
    seq = 1,
    serverTick = seq,
    serverTimeMs = 0,
    protocolVersion = SNAPSHOT_PROTOCOL_VERSION,
    headerFlags = undefined,
    reserved0 = 0,
    reserved1 = 0,
    entities = [],
    deltaOnly = false,
    epsilonMeters = 0.005,
  } = {}) {
    const protoVer = Math.trunc(sanitizeFinite(protocolVersion, -1));
    if (protoVer !== SNAPSHOT_PROTOCOL_VERSION) {
      throw new Error(`非法快照协议版本 protocolVersion=${protoVer}（当前冻结版本为 ${SNAPSHOT_PROTOCOL_VERSION}）`);
    }
    encodeCalls += 1;
    let writeCount = 0;
    for (let i = 0; i < entities.length && writeCount < capacity; i += 1) {
      const e = entities[i];
      if (!e) continue;
      const netId = Math.max(0, Math.trunc(sanitizeFinite(e.netId, 0))) >>> 0;
      const x = sanitizeFinite(e.x, 0);
      const y = sanitizeFinite(e.y, 0);
      const z = sanitizeFinite(e.z, 0);
      const yaw = sanitizeFinite(e.yaw, 0);
      const hp = clamp(Math.round(sanitizeFinite(e.hp, 100)), 0, 65535);
      const flags = Math.trunc(sanitizeFinite(e.flags, 0)) >>> 0;

      let prev = lastSentState.get(netId);
      if (deltaOnly && prev) {
        const moved = Math.hypot(x - prev.x, y - prev.y, z - prev.z);
        if (moved < epsilonMeters && Math.abs(yaw - prev.yaw) < 0.005 && hp === prev.hp && flags === prev.flags) {
          continue;
        }
      }
      if (!prev) {
        prev = { x, y, z, yaw, hp, flags };
        lastSentState.set(netId, prev);
        newEntitySlotAllocations += 1;
      } else {
        prev.x = x;
        prev.y = y;
        prev.z = z;
        prev.yaw = yaw;
        prev.hp = hp;
        prev.flags = flags;
      }

      const slot = toWriteBuffer[writeCount];
      slot.netId = netId;
      slot.x = x;
      slot.y = y;
      slot.z = z;
      slot.vx = sanitizeFinite(e.vx, 0);
      slot.vz = sanitizeFinite(e.vz, 0);
      slot.yaw = yaw;
      slot.hp = hp;
      slot.flags = flags;
      writeCount += 1;
    }

    const resolvedFlags =
      headerFlags !== undefined
        ? (Math.trunc(sanitizeFinite(headerFlags, 0)) & 0xffff)
        : ((deltaOnly ? SNAPSHOT_HEADER_FLAGS.DELTA_FRAME : 0) | SNAPSHOT_HEADER_FLAGS.AUTHORITATIVE_FP64_ISOLATED);

    // 冻结 28B 帧头布局
    sharedView.setUint16(0, SNAPSHOT_BINARY_MAGIC, true);
    sharedView.setUint16(2, protoVer, true);
    sharedView.setUint16(4, writeCount, true);
    sharedView.setUint16(6, resolvedFlags, true);
    sharedView.setUint32(8, Math.max(0, Math.trunc(sanitizeFinite(seq, 0))) >>> 0, true);
    sharedView.setUint32(12, Math.max(0, Math.trunc(sanitizeFinite(serverTick, seq))) >>> 0, true);
    sharedView.setUint32(16, Math.max(0, Math.trunc(sanitizeFinite(serverTimeMs, 0))) >>> 0, true);
    sharedView.setUint32(20, Math.max(0, Math.trunc(sanitizeFinite(reserved0, 0))) >>> 0, true);
    sharedView.setUint32(24, Math.max(0, Math.trunc(sanitizeFinite(reserved1, 0))) >>> 0, true);

    let offset = SNAPSHOT_HEADER_BYTES;
    for (let i = 0; i < writeCount; i += 1) {
      const e = toWriteBuffer[i];
      sharedView.setUint32(offset + 0, e.netId, true);
      sharedView.setFloat32(offset + 4, e.x, true);
      sharedView.setFloat32(offset + 8, e.y, true);
      sharedView.setFloat32(offset + 12, e.z, true);
      sharedView.setInt16(offset + 16, clamp(Math.round(e.vx * 100), -32768, 32767), true);
      sharedView.setInt16(offset + 18, clamp(Math.round(e.vz * 100), -32768, 32767), true);
      sharedView.setInt16(offset + 20, clamp(Math.round((e.yaw / Math.PI) * 32767), -32767, 32767), true);
      sharedView.setUint16(offset + 22, e.hp, true);
      sharedView.setUint32(offset + 24, e.flags, true);
      offset += SNAPSHOT_ENTITY_BYTES;
    }

    // 返回零拷贝共享子视图（用于同帧回环/Transferable 发送）
    return sharedBytes.subarray(0, offset);
  }

  function decodeSnapshot(byteView) {
    if (!byteView || byteView.byteLength < SNAPSHOT_HEADER_BYTES) {
      throw new Error(`二进制快照帧头长度不足：需要 >=${SNAPSHOT_HEADER_BYTES}B 实际 ${byteView ? byteView.byteLength : 0}B`);
    }
    const view = new DataView(byteView.buffer, byteView.byteOffset, byteView.byteLength);
    const magic = view.getUint16(0, true);
    if (magic !== SNAPSHOT_BINARY_MAGIC) {
      throw new Error(`无效二进制快照魔数: 0x${magic.toString(16)}`);
    }
    const protocolVersion = view.getUint16(2, true);
    if (protocolVersion !== SNAPSHOT_PROTOCOL_VERSION) {
      throw new Error(`不支持的二进制快照协议版本: protocolVersion=${protocolVersion}（期望 ${SNAPSHOT_PROTOCOL_VERSION}）`);
    }
    const entityCount = view.getUint16(4, true);
    const headerFlags = view.getUint16(6, true);
    const seq = view.getUint32(8, true);
    const serverTick = view.getUint32(12, true);
    const serverTimeMs = view.getUint32(16, true);
    const reserved0 = view.getUint32(20, true);
    const reserved1 = view.getUint32(24, true);

    const expectedBytes = SNAPSHOT_HEADER_BYTES + entityCount * SNAPSHOT_ENTITY_BYTES;
    if (byteView.byteLength < expectedBytes) {
      throw new Error(`二进制快照截断: 需要 ${expectedBytes}B 实际 ${byteView.byteLength}B`);
    }

    const entities = new Array(entityCount);
    let offset = SNAPSHOT_HEADER_BYTES;
    for (let i = 0; i < entityCount; i += 1) {
      entities[i] = {
        netId: view.getUint32(offset + 0, true),
        x: Number(view.getFloat32(offset + 4, true).toFixed(4)),
        y: Number(view.getFloat32(offset + 8, true).toFixed(4)),
        z: Number(view.getFloat32(offset + 12, true).toFixed(4)),
        vx: Number((view.getInt16(offset + 16, true) / 100).toFixed(3)),
        vz: Number((view.getInt16(offset + 18, true) / 100).toFixed(3)),
        yaw: Number(((view.getInt16(offset + 20, true) / 32767) * Math.PI).toFixed(4)),
        hp: view.getUint16(offset + 22, true),
        flags: view.getUint32(offset + 24, true),
      };
      offset += SNAPSHOT_ENTITY_BYTES;
    }

    return {
      protocolVersion,
      headerBytes: SNAPSHOT_HEADER_BYTES,
      headerFlags,
      seq,
      serverTick,
      serverTimeMs,
      reserved0,
      reserved1,
      entityCount,
      byteLength: expectedBytes,
      entities,
    };
  }

  function resetDeltaBaseline() {
    lastSentState.clear();
  }

  return {
    encodeSnapshot,
    decodeSnapshot,
    resetDeltaBaseline,
    getSharedBufferByteLength: () => sharedBuffer.byteLength,
    getCodecStats: () => ({
      capacity,
      trackedEntityCount: lastSentState.size,
      encodeCalls,
      newEntitySlotAllocations,
    }),
  };
}

/**
 * 创建延迟缓冲快照插值器与客户端预测回滚对账器。
 */
export function createNetSnapshotInterpolator({
  renderDelayMs = DEFAULT_AOI_BUDGET.interpolationDelayMs,
  maxBufferedSnapshots = 32,
  reconcileSnapThresholdMeters = 0.02,
} = {}) {
  const delayMs = Math.max(0, sanitizeFinite(renderDelayMs, 100));
  const maxBuf = Math.max(4, Math.trunc(sanitizeFinite(maxBufferedSnapshots, 32)));
  const snapThreshold = Math.max(0.001, sanitizeFinite(reconcileSnapThresholdMeters, 0.02));

  /** @type {Array<{ seq: number, serverTimeMs: number, entityMap: Map<number, object> }>} */
  const snapshots = [];
  /** @type {Array<{ seq: number, dt: number, moveX: number, moveZ: number, speed: number }>} */
  const pendingInputs = [];
  let localPredictedState = { x: 0, y: 0, z: 0, yaw: 0 };
  let totalReconciliations = 0;
  let totalCorrections = 0;
  let maxCorrectionErrorMeters = 0;
  let originShift = [0, 0, 0];

  function pushServerSnapshot(decodedSnapshot) {
    if (!decodedSnapshot || !Array.isArray(decodedSnapshot.entities)) return false;
    const entityMap = new Map();
    // 继承前一帧状态以支持增量快照
    const prev = snapshots.length > 0 ? snapshots[snapshots.length - 1] : null;
    if (prev) {
      for (const [k, v] of prev.entityMap.entries()) {
        entityMap.set(k, { ...v });
      }
    }
    for (const e of decodedSnapshot.entities) {
      entityMap.set(e.netId, { ...e });
    }

    snapshots.push({
      seq: decodedSnapshot.seq,
      serverTimeMs: sanitizeFinite(decodedSnapshot.serverTimeMs, 0),
      entityMap,
    });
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

    let s0 = snapshots[0];
    let s1 = snapshots[1];
    for (let i = 0; i < snapshots.length - 1; i += 1) {
      if (snapshots[i].serverTimeMs <= targetTime && snapshots[i + 1].serverTimeMs >= targetTime) {
        s0 = snapshots[i];
        s1 = snapshots[i + 1];
        break;
      }
    }

    const span = Math.max(1e-3, s1.serverTimeMs - s0.serverTimeMs);
    const alpha = clamp((targetTime - s0.serverTimeMs) / span, 0, 1);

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
          hp: e1.hp,
          flags: e1.flags,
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

  /**
   * 权威状态到达后：丢弃 <= lastAckedSeq 的历史输入，从权威坐标确定性重放未确认输入并检测误差回滚。
   */
  function reconcileAuthoritativeState({ lastAckedSeq = 0, x = 0, y = 0, z = 0, yaw = 0 } = {}) {
    totalReconciliations += 1;
    const ack = Math.max(0, Math.trunc(sanitizeFinite(lastAckedSeq, 0)));
    while (pendingInputs.length > 0 && pendingInputs[0].seq <= ack) {
      pendingInputs.shift();
    }

    let replayed = {
      x: sanitizeFinite(x, 0),
      y: sanitizeFinite(y, 0),
      z: sanitizeFinite(z, 0),
      yaw: sanitizeFinite(yaw, 0),
    };
    for (let i = 0; i < pendingInputs.length; i += 1) {
      replayed = applyLocalStep(replayed, pendingInputs[i]);
    }

    const errMeters = Math.hypot(replayed.x - localPredictedState.x, replayed.z - localPredictedState.z);
    const corrected = errMeters > snapThreshold;
    if (corrected) {
      totalCorrections += 1;
      maxCorrectionErrorMeters = Math.max(maxCorrectionErrorMeters, errMeters);
      localPredictedState = replayed;
    }

    return {
      corrected,
      errorMeters: Number(errMeters.toFixed(5)),
      pendingInputCount: pendingInputs.length,
      state: { ...localPredictedState },
    };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    originShift = [originShift[0] + sx, originShift[1] + sy, originShift[2] + sz];

    localPredictedState.x += sx;
    localPredictedState.y += sy;
    localPredictedState.z += sz;

    for (const snap of snapshots) {
      for (const e of snap.entityMap.values()) {
        e.x += sx;
        e.y += sy;
        e.z += sz;
      }
    }
  }

  function getDiagnostics() {
    return {
      bufferedSnapshots: snapshots.length,
      renderDelayMs: delayMs,
      pendingInputs: pendingInputs.length,
      totalReconciliations,
      totalCorrections,
      maxCorrectionErrorMeters: Number(maxCorrectionErrorMeters.toFixed(5)),
      originShift: [...originShift],
    };
  }

  return {
    pushServerSnapshot,
    sampleInterpolatedWorld,
    recordPredictedInput,
    reconcileAuthoritativeState,
    applyOriginShift,
    getLocalPredictedState: () => ({ ...localPredictedState }),
    setLocalPredictedState(s) {
      localPredictedState = {
        x: sanitizeFinite(s?.x, 0),
        y: sanitizeFinite(s?.y, 0),
        z: sanitizeFinite(s?.z, 0),
        yaw: sanitizeFinite(s?.yaw, 0),
      };
    },
    getDiagnostics,
  };
}
