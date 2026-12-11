// PhysicsWorldAdapter.js — 向后兼容薄重导出层（已合流至 FTEngine/physics/PhysicsWorld.js，彻底废除重复 8m 网格）。

export {
  validateRapierPluginAdapter,
  createPhysicsWorld,
  createPhysicsWorldAdapter,
} from '../physics/PhysicsWorld.js';
