// NetBinarySnapshotCodec.js — L2 联机域零 GC 复用二进制状态快照编解码器（<=195L，零 DOM/Three）。

import {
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
  return value < minValue ? minValue : value > maxValue ? maxValue : value;
}

/** 创建零 GC 复用的二进制状态快照编解码器（支持增量脏实体裁剪）。 */
export function createBinarySnapshotCodec({ maxEntities = 256 } = {}) {
  const capacity = Math.max(8, Math.min(4096, Math.trunc(sanitizeFinite(maxEntities, 256))));
  const sharedBuffer = new ArrayBuffer(SNAPSHOT_HEADER_BYTES + capacity * SNAPSHOT_ENTITY_BYTES);
  const sharedView = new DataView(sharedBuffer);
  const sharedBytes = new Uint8Array(sharedBuffer);
  const lastSentState = new Map();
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
      const x = sanitizeFinite(e.x, 0), y = sanitizeFinite(e.y, 0), z = sanitizeFinite(e.z, 0);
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
        prev.x = x; prev.y = y; prev.z = z; prev.yaw = yaw; prev.hp = hp; prev.flags = flags;
      }

      const slot = toWriteBuffer[writeCount];
      slot.netId = netId; slot.x = x; slot.y = y; slot.z = z;
      slot.vx = sanitizeFinite(e.vx, 0); slot.vz = sanitizeFinite(e.vz, 0);
      slot.yaw = yaw; slot.hp = hp; slot.flags = flags;
      writeCount += 1;
    }

    const resolvedFlags = headerFlags !== undefined
      ? (Math.trunc(sanitizeFinite(headerFlags, 0)) & 0xffff)
      : ((deltaOnly ? SNAPSHOT_HEADER_FLAGS.DELTA_FRAME : 0) | SNAPSHOT_HEADER_FLAGS.AUTHORITATIVE_FP64_ISOLATED);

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
    return sharedBytes.subarray(0, offset);
  }

  function decodeSnapshot(byteView) {
    if (!byteView || byteView.byteLength < SNAPSHOT_HEADER_BYTES) {
      throw new Error(`二进制快照帧头长度不足：需要 >=${SNAPSHOT_HEADER_BYTES}B 实际 ${byteView ? byteView.byteLength : 0}B`);
    }
    const view = new DataView(byteView.buffer, byteView.byteOffset, byteView.byteLength);
    const magic = view.getUint16(0, true);
    if (magic !== SNAPSHOT_BINARY_MAGIC) throw new Error(`无效二进制快照魔数: 0x${magic.toString(16)}`);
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
      protocolVersion, headerBytes: SNAPSHOT_HEADER_BYTES, headerFlags,
      seq, serverTick, serverTimeMs, reserved0, reserved1,
      entityCount, byteLength: expectedBytes, entities,
    };
  }

  return {
    encodeSnapshot, decodeSnapshot,
    resetDeltaBaseline: () => lastSentState.clear(),
    getSharedBufferByteLength: () => sharedBuffer.byteLength,
    getCodecStats: () => ({ capacity, trackedEntityCount: lastSentState.size, encodeCalls, newEntitySlotAllocations }),
  };
}
