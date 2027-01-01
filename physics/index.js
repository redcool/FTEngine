// index.js — FTEngine/physics 正式统一运行期物理目录聚合导出（独立于 ft-editor/ 外，零 DOM、零 Three.js、严禁静态导入 Plugins/）。

export * from '@ft/common/physics-core/PhysicsCoreContracts.js';
export * from '@ft/common/physics-core/CollisionShapes.js';
export * from '@ft/common/physics-core/TriangleFlatBvh.js';
export * from '@ft/common/physics-core/ContinuousCollisionSweeper.js';
export * from '@ft/common/physics-core/ForceFieldMath.js';
export * from '@ft/common/physics-core/XpbdParticleSolver.js';
export * from './PhysicsWorld.js';
export * from './CameraSpringArm.js';
export * from './CameraOcclusionDitherController.js';
export * from './ForceFieldVolume.js';
export * from './ClothSimulator.js';
export * from './SoftBodyMetaballSystem.js';
export * from './PhysicalAnimationBlender.js';
export * from './RagdollController.js';
export * from './TriggerVolumeManager.js';
export * from './JointConstraints.js';
export * from './SleepingBodyManager.js';
export * from './PhysicsDebugDrawer.js';
export * from './ThreePhysicsAdapter.js';
export * from './FtVehicleSuspensionPhysics.js';
export * from './FtKinematicCharacterController.js';
export * from './FtPhysicsJobStepper.js';
export * from './FtCollisionLayerMatrix.js';
export * from './FtPhysicsMaterialLibrary.js';
export * from './FtBallisticsAndMissilePhysics.js';
