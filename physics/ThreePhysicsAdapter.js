// ThreePhysicsAdapter.js — Phase H1~H3 完整运行期物理 Three.js 适配层（FTEngine v0.0.1.32）。
// 绝对红线：
//   1. 严禁反向依赖开发期编辑器；
//   2. 严禁静态导入 Plugins/rapier3d/（通过 attachOptionalPlugin 动态挂载，未启用严格 0 KB）；
//   3. 一键串联 PhysicsWorld + CameraSpringArm(0 穿面) + CameraOcclusionDitherController(depthWrite=true)
//      + ForceFieldVolume + 按需布料/融球/13 骨布娃娃（接入 PhysicsWorld.sphereCast 斜坡贴合回调，清偿 H3 W2）
//      + TriggerVolume + Joint + SleepingBody，统一走 ±100m 零误差漂移与 dispose() 归零。

import { COLLISION_LAYERS } from '@ft/common/physics-core/PhysicsCoreContracts.js';
import { resolveSystemsBackendAdapter } from '../core/FtBackendAdapterBridge.js';
import { createPhysicsWorld } from './PhysicsWorld.js';
import { createCameraSpringArm } from './CameraSpringArm.js';
import { createCameraOcclusionDitherController } from './CameraOcclusionDitherController.js';
import { createForceFieldSystem } from './ForceFieldVolume.js';
import { createRagdollController } from './RagdollController.js';
import { createTriggerVolumeManager } from './TriggerVolumeManager.js';
import { createJointConstraintSystem } from './JointConstraints.js';
import { createSleepingBodyManager } from './SleepingBodyManager.js';

export const PHYSICS_ADAPTER_TEXTURE_UNITS = Object.freeze({
  SCREEN_DOOR_DITHER: 0, // IGN 0 槽 / BlueNoise64 复用 BoxRender 共享图 0 额外槽
  TOTAL: 0,
});

/**
 * 创建开箱即用的 Three.js 物理适配层（5 行代码接入弹簧臂 0 穿面、屏门 Dither、力场、触发器、关节、休眠与 13 骨布娃娃）。
 */
export function createThreePhysicsAdapter({
  backendAdapter = null,
  spatialIndex = null,
  physicsWorld = null,
  springArmOptions = {},
  ditherOptions = {},
  enableRagdolls = true,
  enableTriggers = true,
  enableJoints = true,
  enableSleepers = true,
} = {}) {
  const resolvedBackend = resolveSystemsBackendAdapter(backendAdapter);
  const world = physicsWorld || createPhysicsWorld({ spatialIndex });
  const springArm = createCameraSpringArm({ physicsWorld: world, ...springArmOptions });
  const ditherController = createCameraOcclusionDitherController({ physicsWorld: world, ...ditherOptions });
  const forceFieldSystem = createForceFieldSystem({ physicsWorld: world });
  const ragdollController = enableRagdolls ? createRagdollController({ forceFieldSystem }) : null;
  const triggerManager = enableTriggers ? createTriggerVolumeManager() : null;
  const jointSystem = enableJoints ? createJointConstraintSystem() : null;
  const sleepingManager = enableSleepers ? createSleepingBodyManager() : null;

  world.registerSubsystem('forceFields', forceFieldSystem, { order: 1 });
  if (ragdollController) world.registerSubsystem('ragdolls', ragdollController, { order: 2 });
  if (triggerManager) world.registerSubsystem('triggers', triggerManager, { order: 3 });
  if (jointSystem) world.registerSubsystem('joints', jointSystem, { order: 4 });
  if (sleepingManager) world.registerSubsystem('sleepers', sleepingManager, { order: 5 });

  let disposed = false;
  let lastSpringArmState = null;
  let lastDitherState = null;

  /**
   * 为 13 骨布娃娃提供基于 PhysicsWorld.sphereCast 的斜坡贴合回调（清偿 Phase H3 W2）。
   */
  function createSlopeGroundSampler(fallbackGroundY = 0) {
    return (x, y, z, radius) => {
      const hit = world.sphereCast(
        { x, y: y + 0.6, z },
        { x: 0, y: -1, z: 0 },
        Math.max(0.05, radius),
        2.5,
        { layerMask: COLLISION_LAYERS.STATIC_WORLD | COLLISION_LAYERS.TERRAIN, includeDynamic: false }
      );
      return hit ? hit.point.y : fallbackGroundY;
    };
  }

  function spawnRagdollWithWorldGround(spec = {}) {
    if (!ragdollController) return null;
    return ragdollController.createRagdoll({
      groundHeightSampler: createSlopeGroundSampler(spec.groundY ?? 0),
      ...spec,
    });
  }

  /**
   * 按需热插拔外部可选动力学插件（例如调用方动态加载的 Plugins/rapier3d，Adapter 自身零静态依赖）。
   */
  function attachOptionalPlugin(plugin) {
    return world.attachPlugin(plugin);
  }

  function detachOptionalPlugin() {
    return world.detachPlugin();
  }

  function update(deltaSeconds = 1 / 60, {
    pivotPosition = null,
    desiredCameraPosition = null,
    camera = null,
    playerMaterial = null,
    occluderMaterialsById = null,
    externalForceTargets = {},
  } = {}) {
    if (disposed) return null;

    const stepSummary = world.stepAll(deltaSeconds, externalForceTargets);

    if (pivotPosition && desiredCameraPosition) {
      const pv = Array.isArray(pivotPosition)
        ? { x: pivotPosition[0], y: pivotPosition[1], z: pivotPosition[2] }
        : pivotPosition;
      const dc = Array.isArray(desiredCameraPosition)
        ? { x: desiredCameraPosition[0], y: desiredCameraPosition[1], z: desiredCameraPosition[2] }
        : desiredCameraPosition;
      const dx = dc.x - pv.x;
      const dy = dc.y - pv.y;
      const dz = dc.z - pv.z;
      const desiredDistance = Math.hypot(dx, dy, dz) || 0.01;
      const armDirection = { x: dx / desiredDistance, y: dy / desiredDistance, z: dz / desiredDistance };

      lastSpringArmState = springArm.solve({
        pivotPosition: pv,
        armDirection,
        desiredDistance,
        deltaSeconds,
      });

      const resolvedCam = lastSpringArmState?.cameraPosition || dc;
      if (resolvedBackend && typeof resolvedBackend.syncNodePosition === 'function' && camera) {
        resolvedBackend.syncNodePosition(camera, resolvedCam);
      } else if (camera?.position) {
        camera.position.x = resolvedCam.x;
        camera.position.y = resolvedCam.y;
        camera.position.z = resolvedCam.z;
      }

      lastDitherState = ditherController.update({
        cameraPosition: resolvedCam,
        pivotPosition: pv,
        deltaSeconds,
      });

      if (playerMaterial) {
        ditherController.applyDitherOpacityToMaterial(playerMaterial, lastDitherState.playerOpacity);
      }
      if (occluderMaterialsById) {
        for (const [id, mat] of Object.entries(occluderMaterialsById)) {
          ditherController.applyDitherOpacityToMaterial(mat, ditherController.getEntityOpacity(id));
        }
      }
    }

    return {
      stepSummary,
      springArm: lastSpringArmState,
      dither: lastDitherState,
      textureUnitsUsed: PHYSICS_ADAPTER_TEXTURE_UNITS.TOTAL,
    };
  }

  function applyOriginShift(dx, dy, dz) {
    if (disposed) return;
    world.applyOriginShift(dx, dy, dz);
    springArm.applyOriginShift(dx, dy, dz);
  }

  function getMemoryBytes() {
    return ragdollController ? ragdollController.getMemoryBytes() : 0;
  }

  function getDiagnostics() {
    return {
      adapterName: 'ThreePhysicsAdapter',
      backendName: resolvedBackend?.backendName || 'duck-typed-runtime',
      textureUnitsUsed: PHYSICS_ADAPTER_TEXTURE_UNITS.TOTAL,
      world: world.getStats(),
      ragdolls: ragdollController ? ragdollController.getDiagnostics() : null,
      triggers: triggerManager ? triggerManager.getDiagnostics() : null,
      joints: jointSystem ? jointSystem.getDiagnostics() : null,
      sleepers: sleepingManager ? sleepingManager.getDiagnostics() : null,
      lastSpringArmCollision: Boolean(lastSpringArmState?.collided),
      memoryBytes: getMemoryBytes(),
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    forceFieldSystem.dispose();
    if (ragdollController) ragdollController.dispose();
    if (triggerManager) triggerManager.dispose();
    if (jointSystem) jointSystem.dispose();
    if (sleepingManager) sleepingManager.dispose();
    if (!physicsWorld) world.dispose();
    disposed = true;
  }

  return {
    world,
    springArm,
    ditherController,
    forceFieldSystem,
    ragdollController,
    triggerManager,
    jointSystem,
    sleepingManager,
    getTextureUnitCount: () => PHYSICS_ADAPTER_TEXTURE_UNITS.TOTAL,
    createSlopeGroundSampler,
    spawnRagdollWithWorldGround,
    attachOptionalPlugin,
    detachOptionalPlugin,
    update,
    applyOriginShift,
    getMemoryBytes,
    getDiagnostics,
    dispose,
  };
}

// 跨框架语义别名：供新业务代码通过框架无关名称接入物理运行期适配器
export const createPhysicsBackendAdapter = createThreePhysicsAdapter;
