// index.js — FTEngine L0 foundation/scene-graph 统一聚合导出入口（Unity 组件化 × UE 反射/CDO Prefab × AI-First 事务总线 + Hybrid SoA 底座）。

export {
  DenseSoAStore,
  SOA_ALIGNMENT_BYTES,
  alignByteLength16,
  createDenseSoAStore,
} from './DenseSoAStore.js';
export { TransformSoAStore, createTransformSoAStore } from './TransformSoAStore.js';
export {
  FtEcsComponentPool,
  FtEcsStorage,
  createFtEcsComponentPool,
  createFtEcsStorage,
  parseColorToRgb01,
  rgb01ToHex,
} from './FtEcsComponentPool.js';
export { Transform, createTransform } from './Transform.js';
export { Component, createComponent } from './Component.js';
export { GameObject, FtGameObject, createGameObject, createFtGameObject } from './GameObject.js';
export { SceneGraphWorld, FtSceneGraphWorld, createSceneGraphWorld, createFtSceneGraphWorld } from './SceneGraphWorld.js';
export {
  FT_FIELD_TYPES,
  isForbiddenPropertyKey,
  parseStrictFiniteNumber,
  normalizeGameplayTags,
  matchGameplayTag,
  cloneFieldValue,
  areFieldValuesEqual,
  normalizeFieldSpec,
  defineComponentSchema,
  validateFieldValue,
  validateComponentProps,
} from './FtComponentSchema.js';
export {
  FtComponent,
  FtScriptBehavior,
  hotSwapScriptClass,
} from './FtScriptBehavior.js';
export {
  BUILTIN_COMPONENT_SCHEMAS,
  FtDataComponent,
  createFtComponentRegistry,
} from './FtComponentRegistry.js';
export {
  FT_SCENE_DOCUMENT_VERSION,
  createFtSceneMigrationRegistry,
  serializeGameObjectSubtree,
  restoreSubtreeIntoWorld,
  serializeWorld,
  deserializeWorld,
} from './FtSceneSerializer.js';
export { createFtPrefabLibrary } from './FtPrefabAsset.js';
export {
  FT_TRANSACTION_OPS,
  createFtSceneTransactionBus,
} from './FtSceneTransactionBus.js';
