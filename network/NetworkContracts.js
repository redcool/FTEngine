// NetworkContracts.js — L2 联机同步域契约（FTEngine v0.1.4.0 Stage R3C 完整落地）。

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

// 紧凑二进制实体状态帧布局：header(12B) + N * entity(28B)
// Header: magic(u16:2) + entityCount(u16:2) + seq(u32:4) + serverTimeMs(u32:4)
// Entity: netId(u32:4) + x(f32:4) + y(f32:4) + z(f32:4) + vx(i16:2) + vz(i16:2) + yaw(i16:2) + hp(u16:2) + flags(u32:4)
export const SNAPSHOT_HEADER_BYTES = 12;
export const SNAPSHOT_ENTITY_BYTES = 28;
export const SNAPSHOT_BINARY_MAGIC = 0x4654; // 'FT'
