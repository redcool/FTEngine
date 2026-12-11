# FTEngine / `procedural-assets`

跨项目复用的 **纯程序化废土硬表面几何体 + 无缝可平铺 PBR 磨损噪声贴图 + JSON 参数化低 DrawCall 蓝图拼装器** L3 引擎构件（目标版本 `FTEngine v0.0.1.4`），专用于 `FeiTuGameWorld` 村外大世界快速去单一化、零商业资产回退增强与显存 `dispose()` 全回收。

## 三大子模块

| 文件 | 职责 | 依赖 |
| --- | --- | --- |
| `ProceduralPbrTextureGenerator.js` | 确定性无缝可平铺 fBm/裂纹/锈蚀噪声，生成 5 套低饱和废土材质（龟裂沥青、风化混凝土、锈蚀波纹钢、钢筋混凝土断柱、荒原砾石）的 `Albedo + ORM + Sobel Normal` 像素包与引用计数 `ManagedProceduralTextureCache` | 无（纯 JS） |
| `WastelandMeshGeometryBuilder.js` | 生成道路段、混凝土 Jersey 梯形路障、带立柱/缺口围墙、带裸露钢筋断柱、模块化观察台架 5 类索引几何体与静态合批器 `mergeIndexedGeometries` | 无（纯 JS） |
| `ProceduralBlueprintAssembler.js` | 读取纯 JSON 蓝图自动按材质合并为 `merged`（最低 DrawCall）或 `instanced`（`InstancedMesh`），同步产出世界空间 AABB 碰撞盒、`applyOriginShift` 100m 整格漂移与 `mountAssembledBlueprintToThree` 零泄漏 `dispose()` | 仅引用同包两模块 |

## 5 行快速接入范例

```js
import {
  assembleProceduralBlueprint,
  createHighwayCheckpointBlueprint,
  createManagedProceduralTextureCache,
  mountAssembledBlueprintToThree,
} from '../../FTEngine/procedural-assets/index.js';

const texCache = createManagedProceduralTextureCache({ defaultSize: 128 });
const assembled = assembleProceduralBlueprint(createHighwayCheckpointBlueprint(2026), { batchMode: 'merged' });
const mounted = mountAssembledBlueprintToThree(assembled, THREE, { textureCache: texCache });
scene.add(mounted.group);
// 区块卸载时调用 mounted.dispose() 即可 100% 回收全部 Geometry / Material / Texture 显存
```

## 验证

```powershell
# 1. 运行本构件 Node 单元测试
node --test .\procedural-assets\tests\ProceduralAssets.test.mjs

# 2. 启动零构建 WebGL2 浏览器实机验证页（默认端口 4181）
node .\examples\dev-server.mjs
# 访问 http://127.0.0.1:4181/examples/procedural-assets-demo.html
```
