// Rapier3dPluginAdapter.js — FTEngine 可选重型动力学插件（FTEngine/Plugins/rapier3d · Phase H3 · v0.0.1.31）。
// 绝对红线：
//   1. 本目录严禁被 FTEngine/index.js 或 FTEngine/physics/index.js 静态导入！未启用项目正式包增加严格 0 KB；
//   2. 支持注入真实 @dimforge/rapier3d-compat 模块或自定义 Mock，用于重度多刚体堆叠与高精度铰链；
//   3. 无 WASM 依赖时零崩溃优雅回退至 mode: 'fallback_core'，无缝交回原生 physics-core + XPBD 求解器。

export const RAPIER3D_PLUGIN_MODES = Object.freeze({
  UNINITIALIZED: 'uninitialized',
  RAPIER_WASM: 'rapier_wasm',
  FALLBACK_CORE: 'fallback_core',
});

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 创建按需加载的 Rapier3D 插件适配器（通过 physicsWorld.attachPlugin(plugin) 热插拔）。
 */
export function createRapier3dPlugin({
  gravity = [0, -9.81, 0],
  rapierModule = null,
} = {}) {
  let mode = RAPIER3D_PLUGIN_MODES.UNINITIALIZED;
  let rapier = null;
  let rapierWorld = null;
  let disposed = false;
  let stepCount = 0;
  let totalOriginShift = [0, 0, 0];
  const syncedBodies = new Map(); // id -> { id, position:[x,y,z], velocity:[x,y,z], rapierHandle }

  async function init(injectedModule = rapierModule) {
    if (disposed) throw new Error('Rapier3dPlugin 已销毁，不可重新初始化');

    if (injectedModule && typeof injectedModule === 'object') {
      if (typeof injectedModule.init === 'function') {
        await injectedModule.init();
      }
      if (typeof injectedModule.World === 'function') {
        rapier = injectedModule;
        rapierWorld = new rapier.World({
          x: sanitizeFinite(gravity[0], 0),
          y: sanitizeFinite(gravity[1], -9.81),
          z: sanitizeFinite(gravity[2], 0),
        });
        mode = RAPIER3D_PLUGIN_MODES.RAPIER_WASM;
        return { ready: true, wasmLoaded: true, mode };
      }
    }

    // 未安装/未注入 Rapier WASM：零异常优雅回退至原生 physics-core + XPBD 内核
    rapier = null;
    rapierWorld = null;
    mode = RAPIER3D_PLUGIN_MODES.FALLBACK_CORE;
    return {
      ready: true,
      wasmLoaded: false,
      mode,
      reason: 'rapier3d_wasm_not_provided_using_native_physics_core',
    };
  }

  /**
   * 双向同步重型刚体堆叠列表（在 RAPIER_WASM 模式下推入 Rapier 世界，回退模式下做状态透传）。
   */
  function syncRigidBodies(bodyDescriptors = []) {
    if (disposed) return { syncedCount: 0, mode };
    let count = 0;
    for (let i = 0; i < bodyDescriptors.length; i += 1) {
      const b = bodyDescriptors[i];
      if (!b || !b.id) continue;
      const key = String(b.id);
      const pos = Array.isArray(b.position)
        ? [sanitizeFinite(b.position[0], 0), sanitizeFinite(b.position[1], 0), sanitizeFinite(b.position[2], 0)]
        : [sanitizeFinite(b.position?.x, 0), sanitizeFinite(b.position?.y, 0), sanitizeFinite(b.position?.z, 0)];
      const vel = Array.isArray(b.velocity)
        ? [sanitizeFinite(b.velocity[0], 0), sanitizeFinite(b.velocity[1], 0), sanitizeFinite(b.velocity[2], 0)]
        : [sanitizeFinite(b.velocity?.x, 0), sanitizeFinite(b.velocity?.y, 0), sanitizeFinite(b.velocity?.z, 0)];

      let rec = syncedBodies.get(key);
      if (!rec) {
        let handle = null;
        if (mode === RAPIER3D_PLUGIN_MODES.RAPIER_WASM && rapierWorld && typeof rapierWorld.createRigidBody === 'function') {
          handle = rapierWorld.createRigidBody({ id: key, position: pos, velocity: vel, mass: b.mass ?? 1 });
        }
        rec = { id: key, position: pos, velocity: vel, rapierHandle: handle };
        syncedBodies.set(key, rec);
      } else {
        rec.position[0] = pos[0]; rec.position[1] = pos[1]; rec.position[2] = pos[2];
        rec.velocity[0] = vel[0]; rec.velocity[1] = vel[1]; rec.velocity[2] = vel[2];
        if (rec.rapierHandle && typeof rec.rapierHandle.setTranslation === 'function') {
          rec.rapierHandle.setTranslation({ x: pos[0], y: pos[1], z: pos[2] }, true);
        }
      }
      count += 1;
    }
    return { syncedCount: count, mode };
  }

  function step(deltaSeconds = 1 / 60) {
    if (disposed) return { stepped: false, mode };
    stepCount += 1;
    if (mode === RAPIER3D_PLUGIN_MODES.RAPIER_WASM && rapierWorld && typeof rapierWorld.step === 'function') {
      rapierWorld.step(deltaSeconds);
      for (const rec of syncedBodies.values()) {
        if (rec.rapierHandle && typeof rec.rapierHandle.translation === 'function') {
          const t = rec.rapierHandle.translation();
          rec.position[0] = sanitizeFinite(t.x, rec.position[0]);
          rec.position[1] = sanitizeFinite(t.y, rec.position[1]);
          rec.position[2] = sanitizeFinite(t.z, rec.position[2]);
        }
      }
      return { stepped: true, mode, bodyCount: syncedBodies.size };
    }
    return { stepped: false, mode, fallbackToNativeCore: true, bodyCount: syncedBodies.size };
  }

  function raycast(origin, direction, maxDistance = 500, options = {}) {
    if (disposed || mode !== RAPIER3D_PLUGIN_MODES.RAPIER_WASM || !rapierWorld) {
      return null; // 返回 null 自动落回 PhysicsWorld 原生 32B Flat BVH
    }
    if (typeof rapierWorld.castRay === 'function') {
      return rapierWorld.castRay(origin, direction, maxDistance, options) || null;
    }
    return null;
  }

  function applyOriginShift(dx, dy, dz) {
    if (disposed) return;
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    totalOriginShift[0] += sx;
    totalOriginShift[1] += sy;
    totalOriginShift[2] += sz;
    for (const rec of syncedBodies.values()) {
      rec.position[0] += sx;
      rec.position[1] += sy;
      rec.position[2] += sz;
      if (rec.rapierHandle && typeof rec.rapierHandle.setTranslation === 'function') {
        rec.rapierHandle.setTranslation({ x: rec.position[0], y: rec.position[1], z: rec.position[2] }, true);
      }
    }
  }

  function getSyncedBodies() {
    return Array.from(syncedBodies.values());
  }

  function getDiagnostics() {
    return {
      name: 'rapier3d',
      mode,
      wasmLoaded: mode === RAPIER3D_PLUGIN_MODES.RAPIER_WASM,
      bodyCount: syncedBodies.size,
      stepCount,
      totalOriginShift: [...totalOriginShift],
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    if (rapierWorld && typeof rapierWorld.free === 'function') {
      rapierWorld.free();
    }
    rapierWorld = null;
    rapier = null;
    syncedBodies.clear();
    disposed = true;
  }

  return {
    name: 'rapier3d',
    get mode() { return mode; },
    init,
    syncRigidBodies,
    step,
    raycast,
    applyOriginShift,
    getSyncedBodies,
    getDiagnostics,
    dispose,
  };
}
