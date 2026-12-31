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
  FT_COLLIDER_SHAPES,
  FT_MESH_RENDERER_SCHEMA,
  FT_RENDER_TRACK_BRIDGE_SCHEMA,
  FT_LIGHT_COMPONENT_SCHEMA,
  FT_CAMERA_COMPONENT_SCHEMA,
  FT_AUDIO_SOURCE_SCHEMA,
  FT_COLLIDER_SCHEMA,
  FT_ANIMATOR_SCHEMA,
  FT_PARTICLE_EMITTER_SCHEMA,
  FT_GI_VOLUME_SCHEMA,
  BUILTIN_COMPONENT_SCHEMAS,
  stepFtAnimatorsSoa,
  raycastFtCollidersSoa,
} from './FtBuiltinComponentSchemas.js';
export {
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
export {
  FT_HIERARCHY_NODE_SCHEMA,
  FT_HIERARCHY_NODE_KINDS,
  inferFtHierarchyNodeKind,
  computeActiveInHierarchyMap,
  buildFtHierarchyTreeSnapshot,
  flattenFtHierarchySnapshot,
} from './FtHierarchyNodeSnapshot.js';
export {
  FT_GIZMO_SETTINGS_SCHEMA,
  FT_GIZMO_CATEGORY_KEYS,
  FT_GIZMO_COLOR_MODES,
  FT_GIZMO_SETTINGS_LIMITS,
  createDefaultFtGizmoSettings,
  normalizeFtGizmoSettings,
  resolveFtGizmoCategoryStyle,
} from './FtGizmoSettingsSpec.js';
