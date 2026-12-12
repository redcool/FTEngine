// NetworkContracts.js — L2 联机同步域冻结契约（FTEngine v0.1.11.0 Phase J-3B 冻结 28B 协议头与 FP64 权威隔离）。

export const NETWORK_DOMAIN_STAGE = 'R3C_COMPLETE';

export const NETWORK_SYNC_MODES = Object.freeze({
  AUTHORITATIVE_STATE_SYNC: 'authoritative_state_sync',
  OPTIONAL_LOCKSTEP_PLUGIN: 'optional_lockstep_plugin',
});

export const DEFAULT_AOI_BUDGET = Object.freeze({
  nearRadiusMeters: 35,
  midRadiusMeters: 100,
  snapshotRateHz: 20,
  interpolationDelayMs: 100,
  maxSquadSize: 4,
});

// 冻结 28B 二进制快照帧头 + 28B 紧凑实体布局（v0.1.11.0 权威服务端占位防呆冻结）：
// Header (28B):
//   [0..1]   magic           (u16: 0x4654 'FT')
//   [2..3]   protocolVersion (u16: 1，非法版本必须显式拒绝报错，严禁静默脏读)
//   [4..5]   entityCount     (u16)
//   [6..7]   headerFlags     (u16: bit0=DELTA_FRAME, bit1=AUTHORITATIVE_FP64_ISOLATED)
//   [8..11]  seq             (u32)
//   [12..15] serverTick      (u32: 权威服务端逻辑帧号)
//   [16..19] serverTimeMs    (u32)
//   [20..23] reserved0       (u32: 冻结保留位，默认 0)
//   [24..27] reserved1       (u32: 冻结保留位，默认 0)
// Entity (28B):
//   netId(u32:4) + x(f32:4) + y(f32:4) + z(f32:4) + vx(i16:2) + vz(i16:2) + yaw(i16:2) + hp(u16:2) + flags(u32:4)
export const SNAPSHOT_PROTOCOL_VERSION = 1;
export const SNAPSHOT_HEADER_BYTES = 28;
export const SNAPSHOT_ENTITY_BYTES = 28;
export const SNAPSHOT_BINARY_MAGIC = 0x4654; // 'FT'

export const SNAPSHOT_HEADER_FLAGS = Object.freeze({
  NONE: 0,
  DELTA_FRAME: 1 << 0,
  AUTHORITATIVE_FP64_ISOLATED: 1 << 1,
});
