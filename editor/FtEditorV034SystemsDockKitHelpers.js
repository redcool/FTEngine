// FtEditorV034SystemsDockKitHelpers.js — FtEditorV034SystemsDockKit 样式注入与默认四子系统工厂（<=90L · 0 innerHTML · 0 旧深蓝 · 0 Emoji · --release 0 B）。
import { injectFtUiTokens } from './ui-core/FtUiTokens.js';
import { createFtParticlePhysicsStepper } from '../foundation/physics-core/FtParticlePhysicsStepper.js';
import { createFtAgentPlaytestInputProvider } from '../input/FtAgentPlaytestInputProvider.js';
import { createFtAuthoritativeRoomServer } from '../network/FtAuthoritativeRoomServer.js';
import { FT_NET_RPC_TYPES } from '../network/FtNetRpcRouter.js';

const STYLE_ID = 'ft-v034-systems-dock-kit-style';

export function injectV034DockKitStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = [
    '.ft-v034-btn{height:24px;padding:0 7px;border-radius:5px;border:1px solid var(--ft-border-focus,rgba(90,143,163,.55));background:var(--ft-accent-bg,rgba(90,143,163,.18));color:var(--ft-text-1,#DED9CE);font:600 10.6px/1 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;cursor:pointer;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;flex-shrink:0;}.ft-v034-btn:hover,.ft-v034-btn.open{background:var(--ft-bg-3,#24282D);border-color:var(--ft-accent-hi,#72A6B9);color:var(--ft-accent-hi,#72A6B9);}',
    '.ft-v034-cnt{padding:1px 5px;border-radius:99px;font:700 9.4px ui-monospace,Consolas,monospace;background:var(--ft-gold-bg,rgba(196,155,92,.22));color:var(--ft-gold,#C49B5C);}',
    '.ft-v034-pop{position:fixed;top:50px;right:12px;width:276px;padding:8px;border-radius:8px;background:var(--ft-surface,rgba(23,25,28,.96));border:1px solid var(--ft-border-focus,rgba(90,143,163,.52));box-shadow:0 12px 32px rgba(0,0,0,.45);z-index:var(--z-popover,700);display:none;flex-direction:column;gap:5px;backdrop-filter:blur(8px);user-select:none;}.ft-v034-pop.open{display:flex;}',
    '.ft-v034-ph{display:flex;align-items:center;justify-content:space-between;padding:0 2px 5px;border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));font-size:10.8px;font-weight:700;color:var(--ft-gold,#C49B5C);}',
    '.ft-v034-close-all{height:20px;padding:0 7px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-2,#1D2024);color:var(--ft-text-2,#9A968D);font-size:10px;cursor:pointer;}.ft-v034-close-all:hover{color:var(--ft-text-1,#DED9CE);border-color:var(--ft-accent-hi,#72A6B9);}',
    '.ft-v034-item{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:6px;border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));background:var(--ft-bg-1,#17191C);color:var(--ft-text-1,#DED9CE);cursor:pointer;text-align:left;}.ft-v034-item:hover{background:var(--ft-bg-2,#1D2024);border-color:var(--ft-accent-hi,#72A6B9);}.ft-v034-item.active{background:var(--ft-accent-bg,rgba(90,143,163,.2));border-color:var(--ft-accent,#4E889A);}',
    '.ft-v034-im{display:flex;align-items:center;gap:7px;min-width:0;flex:1;}.ft-v034-it{display:flex;flex-direction:column;gap:1px;min-width:0;}.ft-v034-il{font-size:11px;font-weight:600;color:var(--ft-text-1,#DED9CE);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}.ft-v034-id{font-size:9.6px;color:var(--ft-text-2,#9A968D);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.ft-v034-dot{width:7px;height:7px;border-radius:99px;background:var(--ft-text-3,#6D6A63);flex-shrink:0;}.ft-v034-dot.on{background:var(--ft-play-hi,#70AE90);}',
  ].join('\n');
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

export function createDefaultV034WaterAdapter(stepper) {
  let inter = true, phys = true, params = { buoyancyScale: 1.0, linearDrag: 1.2, angularDrag: 0.85, flowThrustScale: 1.0 };
  const sync = () => stepper?.setWaterCoupling?.({ enabled: phys, surfaceY: 0.25, buoyancyGain: params.buoyancyScale * 1.8, linearDrag: params.linearDrag });
  return {
    isInteractionEnabled: () => inter, setInteractionEnabled: (v) => { inter = Boolean(v); },
    isWaterPhysicsEnabled: () => phys, setWaterPhysicsEnabled: (v) => { phys = Boolean(v); sync(); },
    setWaterPhysicsParams: (next) => { params = { ...params, ...(next || {}) }; sync(); },
    getWaterPhysicsStats: () => ({ floatingBodyCount: 3, activeRippleCount: inter ? 5 : 0, splashCount: inter ? 2 : 0, physicsStepMs: phys ? 0.32 : 0 }),
  };
}

export function buildDefaultV034Subsystems() {
  const stepper = createFtParticlePhysicsStepper({ capacity: 256, maxConstraints: 1024, substeps: 4, water: { enabled: true, surfaceY: 0.25, buoyancyGain: 1.8, linearDrag: 1.2 } });
  stepper.addRigidBoxCluster({ center: [-1.5, 1.4, 0], halfExtents: [0.4, 0.4, 0.4], stiffness: 0.85 });
  stepper.addSoftBodyCluster({ center: [1.5, 1.5, 0], halfExtents: [0.4, 0.4, 0.4], compliance: 0.002 });
  stepper.addClothGrid({ origin: [0, 2.2, -1.2], cols: 4, rows: 4, spacing: 0.22, pinTopRow: true });
  stepper.step(1 / 60);

  const playtestProvider = createFtAgentPlaytestInputProvider({ seed: 18501 });
  const roomServer = createFtAuthoritativeRoomServer({ roomId: 'V1100_ROOM_01', tickRateHz: 30, defaultNetCullDistance: 45 });
  roomServer.rpcRouter.registerRpc('ServerCastSkill', { type: FT_NET_RPC_TYPES.SERVER, reliable: true });
  roomServer.rpcRouter.registerRpc('ClientLootAck', { type: FT_NET_RPC_TYPES.CLIENT, reliable: true });
  roomServer.rpcRouter.registerRpc('MulticastImpactFx', { type: FT_NET_RPC_TYPES.NET_MULTICAST, reliable: false });
  const p1 = roomServer.joinClient({ clientId: 'P1_Host', spawnPos: [0, 0, 0] });
  roomServer.joinClient({ clientId: 'P2_Scout', spawnPos: [6, 0, -2] });
  roomServer.spawnActor({ props: { pos: [95, 0, 0], hp: 600 } });
  for (let i = 0; i < 6; i += 1) {
    if (i < 2) roomServer.submitInputCommand('P1_Host', { seq: i + 1, tick: i + 1, moveX: 0.5, moveZ: 0 });
    roomServer.stepTick(null, { autoAck: true });
  }
  const id = p1.actorNetId;
  roomServer.rpcRouter.invokeServerRpc({ rpcName: 'ServerCastSkill', actorNetId: id, senderClientId: 'P1_Host', nowMs: 1000 });
  roomServer.rpcRouter.invokeServerRpc({ rpcName: 'ServerCastSkill', actorNetId: id, senderClientId: 'P2_Scout', nowMs: 1010 });
  roomServer.rpcRouter.invokeClientRpc({ rpcName: 'ClientLootAck', actorNetId: id, nowMs: 1020 });
  roomServer.rpcRouter.invokeMulticastRpc({ rpcName: 'MulticastImpactFx', actorNetId: id, nowMs: 1030 });
  return { stepper, waterController: createDefaultV034WaterAdapter(stepper), playtestProvider, roomServer };
}
