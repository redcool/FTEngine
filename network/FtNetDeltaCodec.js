// FtNetDeltaCodec.js — UE 风格属性级脏位 Delta 与 16B InputCommand 二进制编解码纯工具（0 DOM/Three · <=160L）。

import { INPUT_COMMAND_BYTE_LENGTH, createInputCommand } from '../core/InputActionContract.js';

export const FT_NET_REPLICATION_MAGIC = 0x4644; // 'FD'
export const FT_NET_REPLICATION_VERSION = 1;
export const PACKET_HEADER_BYTES = 18; // magic(2)+ver(1)+flags(1)+tick(4)+seq(4)+ackInput(4)+actorCount(2)
export const ACTOR_ENTRY_HEADER_BYTES = 11; // netId(4)+classId(2)+meta(1)+dirtyMask(4)
export const ROLE_TO_CODE = Object.freeze({ None: 0, SimulatedProxy: 1, AutonomousProxy: 2, Authority: 3 });
export const CODE_TO_ROLE = Object.freeze(['None', 'SimulatedProxy', 'AutonomousProxy', 'Authority']);

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();
const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;
export const finiteOr = (value, fallback = 0) => { const n = Number(value); return Number.isFinite(n) ? n : fallback; };
const clampInt = (value, minVal, maxVal) => Math.max(minVal, Math.min(maxVal, Math.round(finiteOr(value, 0))));
const clampNum = (value, lo, hi) => Math.max(lo, Math.min(hi, finiteOr(value, 0)));

/** 将标准 InputCommand 编码为 16B 紧凑二进制帧（对齐 InputActionContract 布局）。 */
export function encodeInputCommand16B(command = {}) {
  const cmd = createInputCommand(command), buffer = new ArrayBuffer(INPUT_COMMAND_BYTE_LENGTH), view = new DataView(buffer);
  view.setUint32(0, cmd.seq >>> 0, true); view.setUint32(4, cmd.tick >>> 0, true);
  view.setInt8(8, Math.round(clampNum(cmd.moveX, -1, 1) * 127)); view.setInt8(9, Math.round(clampNum(cmd.moveZ, -1, 1) * 127));
  const yawNorm = ((cmd.aimYawRadians + Math.PI) % TWO_PI + TWO_PI) % TWO_PI;
  view.setUint16(10, Math.round((yawNorm / TWO_PI) * 65535) & 0xffff, true);
  view.setInt16(12, Math.round(clampNum(cmd.aimPitchRadians / HALF_PI, -1, 1) * 32767), true);
  view.setUint16(14, cmd.actionBits & 0xffff, true);
  return new Uint8Array(buffer);
}

/** 解码 16B 紧凑二进制 InputCommand。 */
export function decodeInputCommand16B(rawBytes) {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes || 0);
  if (bytes.byteLength < INPUT_COMMAND_BYTE_LENGTH) throw new Error(`16B InputCommand 截断: ${bytes.byteLength}B`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return createInputCommand({
    seq: view.getUint32(0, true), tick: view.getUint32(4, true),
    moveX: view.getInt8(8) / 127, moveZ: view.getInt8(9) / 127,
    aimYawRadians: (view.getUint16(10, true) / 65535) * TWO_PI - Math.PI,
    aimPitchRadians: (view.getInt16(12, true) / 32767) * HALF_PI,
    actionBits: view.getUint16(14, true),
  });
}

export function measurePropBytes(schema, value) {
  switch (schema.type) {
    case 'vec3': return 12;
    case 'f32': case 'u32': case 'i32': return 4;
    case 'u16': case 'i16': return 2;
    case 'u8': case 'bool': return 1;
    case 'string': return 2 + TEXT_ENCODER.encode(String(value ?? '')).byteLength;
    default: return 4;
  }
}

export function clonePropValue(schema, value) {
  if (schema.type === 'vec3') {
    const arr = Array.isArray(value) ? value : [value?.x, value?.y, value?.z];
    return [finiteOr(arr[0], 0), finiteOr(arr[1], 0), finiteOr(arr[2], 0)];
  }
  if (schema.type === 'bool') return Boolean(value);
  if (schema.type === 'string') return String(value ?? '');
  return finiteOr(value, 0);
}

export function isPropDirty(schema, prevValue, nextValue) {
  if (prevValue === undefined) return true;
  if (schema.type === 'vec3') {
    const eps = Math.max(1e-6, finiteOr(schema.epsilon, 0.01));
    return Math.hypot(nextValue[0] - prevValue[0], nextValue[1] - prevValue[1], nextValue[2] - prevValue[2]) >= eps;
  }
  if (schema.type === 'bool' || schema.type === 'string') return prevValue !== nextValue;
  const eps = schema.type === 'f32' || schema.scale ? Math.max(1e-6, finiteOr(schema.epsilon, 0.005)) : 0;
  return Math.abs(nextValue - prevValue) > eps;
}

function writeProp(view, bytes, offset, schema, value) {
  const scale = finiteOr(schema.scale, 1) || 1;
  switch (schema.type) {
    case 'vec3': view.setFloat32(offset, finiteOr(value?.[0], 0), true); view.setFloat32(offset + 4, finiteOr(value?.[1], 0), true); view.setFloat32(offset + 8, finiteOr(value?.[2], 0), true); return offset + 12;
    case 'f32': view.setFloat32(offset, finiteOr(value, 0), true); return offset + 4;
    case 'u32': view.setUint32(offset, Math.max(0, Math.trunc(finiteOr(value, 0))) >>> 0, true); return offset + 4;
    case 'i32': view.setInt32(offset, Math.trunc(finiteOr(value, 0)), true); return offset + 4;
    case 'u16': view.setUint16(offset, clampInt(finiteOr(value, 0) * scale, 0, 65535), true); return offset + 2;
    case 'i16': view.setInt16(offset, clampInt(finiteOr(value, 0) * scale, -32768, 32767), true); return offset + 2;
    case 'u8': view.setUint8(offset, clampInt(value, 0, 255)); return offset + 1;
    case 'bool': view.setUint8(offset, value ? 1 : 0); return offset + 1;
    case 'string': { const enc = TEXT_ENCODER.encode(String(value ?? '')); view.setUint16(offset, enc.byteLength, true); bytes.set(enc, offset + 2); return offset + 2 + enc.byteLength; }
    default: view.setFloat32(offset, finiteOr(value, 0), true); return offset + 4;
  }
}

function readProp(view, bytes, offset, schema) {
  const scale = finiteOr(schema.scale, 1) || 1;
  switch (schema.type) {
    case 'vec3': return { value: [Number(view.getFloat32(offset, true).toFixed(4)), Number(view.getFloat32(offset + 4, true).toFixed(4)), Number(view.getFloat32(offset + 8, true).toFixed(4))], nextOffset: offset + 12 };
    case 'f32': return { value: Number(view.getFloat32(offset, true).toFixed(4)), nextOffset: offset + 4 };
    case 'u32': return { value: view.getUint32(offset, true), nextOffset: offset + 4 };
    case 'i32': return { value: view.getInt32(offset, true), nextOffset: offset + 4 };
    case 'u16': return { value: scale !== 1 ? Number((view.getUint16(offset, true) / scale).toFixed(4)) : view.getUint16(offset, true), nextOffset: offset + 2 };
    case 'i16': return { value: scale !== 1 ? Number((view.getInt16(offset, true) / scale).toFixed(4)) : view.getInt16(offset, true), nextOffset: offset + 2 };
    case 'u8': return { value: view.getUint8(offset), nextOffset: offset + 1 };
    case 'bool': return { value: view.getUint8(offset) !== 0, nextOffset: offset + 1 };
    case 'string': { const len = view.getUint16(offset, true); return { value: TEXT_DECODER.decode(bytes.subarray(offset + 2, offset + 2 + len)), nextOffset: offset + 2 + len }; }
    default: return { value: Number(view.getFloat32(offset, true).toFixed(4)), nextOffset: offset + 4 };
  }
}

/** 将选中实体脏字段与剔除列表打包为紧凑二进制 Delta 帧。 */
export function encodeReplicationDeltaBinary({ byteLength, forceFull, serverTick, packetSeq, ackInputSeq, selected, culledActorIds }) {
  const buffer = new ArrayBuffer(byteLength), view = new DataView(buffer), binary = new Uint8Array(buffer);
  view.setUint16(0, FT_NET_REPLICATION_MAGIC, true); view.setUint8(2, FT_NET_REPLICATION_VERSION); view.setUint8(3, forceFull ? 1 : 0);
  view.setUint32(4, serverTick >>> 0, true); view.setUint32(8, packetSeq >>> 0, true);
  view.setUint32(12, Math.max(0, Math.trunc(finiteOr(ackInputSeq, 0))) >>> 0, true); view.setUint16(16, selected.length, true);
  let off = PACKET_HEADER_BYTES;
  for (const item of selected) {
    view.setUint32(off, item.actor.netId, true); view.setUint16(off + 4, item.actor.classId, true);
    view.setUint8(off + 6, ((ROLE_TO_CODE[item.role] ?? 0) << 1) | (item.isFull ? 1 : 0)); view.setUint32(off + 7, item.dirtyMask, true);
    off += ACTOR_ENTRY_HEADER_BYTES;
    for (const s of item.actor.schema.props) { if ((item.dirtyMask & s.bitMask) !== 0) off = writeProp(view, binary, off, s, item.changedProps[s.name]); }
  }
  view.setUint16(off, culledActorIds.length, true); off += 2;
  for (const cid of culledActorIds) { view.setUint32(off, cid, true); off += 4; }
  return binary;
}

/** 解码紧凑二进制 Delta 帧（依赖复制类注册表还原属性字段与角色）。 */
export function decodeReplicationDeltaBinary(rawBytes, classesById) {
  if (!rawBytes || rawBytes.byteLength === 0) return { serverTick: 0, packetSeq: 0, ackInputSeq: 0, isFullBaseline: false, actors: [], culledActorIds: [], byteLength: 0 };
  if (rawBytes.byteLength < PACKET_HEADER_BYTES + 2) throw new Error(`Delta 包截断: ${rawBytes.byteLength}B`);
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(0, true) !== FT_NET_REPLICATION_MAGIC) throw new Error('无效 Delta 魔数');
  const isFullBaseline = (view.getUint8(3) & 1) !== 0;
  const serverTick = view.getUint32(4, true), packetSeq = view.getUint32(8, true), ackInputSeq = view.getUint32(12, true);
  const actorCount = view.getUint16(16, true);
  let off = PACKET_HEADER_BYTES;
  const actors = [];
  for (let i = 0; i < actorCount; i += 1) {
    const netId = view.getUint32(off, true), classId = view.getUint16(off + 4, true), meta = view.getUint8(off + 6), dirtyMask = view.getUint32(off + 7, true);
    off += ACTOR_ENTRY_HEADER_BYTES;
    const schema = classesById.get(classId);
    if (!schema) throw new Error(`未知复制类 ID: ${classId}`);
    const props = {};
    for (const s of schema.props) {
      if ((dirtyMask & s.bitMask) === 0) continue;
      const parsed = readProp(view, bytes, off, s);
      props[s.name] = parsed.value; off = parsed.nextOffset;
    }
    actors.push({ netId, className: schema.className, role: CODE_TO_ROLE[(meta >> 1) & 3] || 'None', isFull: (meta & 1) !== 0, dirtyMask, props });
  }
  const culledLen = view.getUint16(off, true); off += 2;
  const culledActorIds = [];
  for (let i = 0; i < culledLen; i += 1) { culledActorIds.push(view.getUint32(off, true)); off += 4; }
  return { serverTick, packetSeq, ackInputSeq, isFullBaseline, actors, culledActorIds, byteLength: bytes.byteLength };
}
