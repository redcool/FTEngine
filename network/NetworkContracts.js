// NetworkContracts.js — L2 联机同步域 Stage R1 契约骨架（Stage R3C 补全权威状态同步、客户端预测回滚、远端插值与空间 AOI 裁切）。

export const NETWORK_DOMAIN_STAGE = 'R1_CONTRACT_SKELETON';

export const NETWORK_SYNC_MODES = Object.freeze({
  AUTHORITATIVE_STATE_SYNC: 'authoritative_state_sync',
  OPTIONAL_LOCKSTEP_PLUGIN: 'optional_lockstep_plugin',
});

export const DEFAULT_AOI_BUDGET = Object.freeze({
  nearRadiusMeters: 35,
  midRadiusMeters: 100,
  snapshotRateHz: 20,
  interpolationDelayMs: 100,
});
