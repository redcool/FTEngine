// index.js — FTEngine L2 独立 GPU 粒子物理域导出入口（FTEngine/physics-gpu/ · v0.5.3.0 Phase M4）。
// 与 CPU 权威物理包 FTEngine/physics/ 彻底物理分包，零拷贝直引 @ft/common/{compute-shader,worker-job-system}。

export * from './BoneTextureCapsuleBridge.js';
export * from './GpuParticlePhysicsWorld.js';
export {
  FT_PARTICLE_STEPPER_BACKENDS,
  FT_PARTICLE_STEPPER_STATS_SCHEMA,
  createFtParticlePhysicsStepper,
} from '../foundation/physics-core/index.js';
