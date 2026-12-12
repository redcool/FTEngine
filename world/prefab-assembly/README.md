# FTEngine / `prefab-assembly`

全工作室通用的 **Unity 风格 Prefab（预制体构件）注册、强校验门禁与一体化实例化系统**（对齐 `SimpleFileBrain/EngineDev/world/FT通用Prefab预制体构件规范.md`，版本 `FTEngine v0.0.1.6`），彻底消除“有 Mesh 无 Collider”、“家具跨楼层误挡”与“缺商业素材报错”。

## 核心模块

| 文件 | 职责 | 依赖 |
| --- | --- | --- |
| `PrefabValidator.js` | `validatePrefabDefinition` / `assertValidPrefabDefinition`：强制校验 `id`、`category`、`visual.proceduralFallback` 与 `colliders`；凡实体类别（`furniture` / `prop` / `building`）未声明 `isPassThrough: true` 且 `colliders` 为空直接拦截报错 | 无（纯 JS） |
| `PrefabRegistry.js` | `createPrefabRegistry`：支持 `register` / `registerMany` / `instantiate`（同步输出 `object3D` + 世界空间旋转 `worldColliders` + `worldWalkableSurfaces` + `sockets` + `interactPoint`，支持异步热升级 GLB 并保留 `doubleSided`）与 1 行 `attachToSurfaceResolver` 挂载 | 仅引用同包 `PrefabValidator.js` |

## 5 行快速接入范例（`FeiTuGamePrj_rpg` / `FeiTuGameWorld` 通用）

```js
import { createPrefabRegistry, PREFAB_CATEGORIES, COLLIDER_TYPES } from '../../FTEngine/prefab-assembly/index.js';
import { createWalkableSurfaceResolver } from '../../FTEngine/character-camera-rig/index.js';

const prefabs = createPrefabRegistry();
prefabs.register({
  id: 'steelbone_bed', category: PREFAB_CATEGORIES.FURNITURE,
  visual: { glbUrl: '/shared-assets/glb/props/SM_Prop_Bed_01.glb', preserveDoubleSide: true, proceduralFallback: { shape: 'box', size: [1.1, 0.7, 2.0] } },
  colliders: [{ type: COLLIDER_TYPES.BOX, size: [1.1, 0.7, 2.0], minY: 0, maxY: 0.7 }],
});
const bed = prefabs.instantiate('steelbone_bed', { position: { x: 2, y: 0, z: -1 }, rotationY: Math.PI / 4 }, { threeNamespace: THREE });
bed.attachToSurfaceResolver(walkableSurfaceResolver); // 1 楼精准挡人，2 楼/楼顶绝不误挡！
```

## 验证

```powershell
node --test .\prefab-assembly\PrefabAssembly.test.mjs
```
