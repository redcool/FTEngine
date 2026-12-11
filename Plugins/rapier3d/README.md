# FTEngine/Plugins/rapier3d（按需重型动力学插件 · Phase H3 · v0.0.1.31）

本目录为 **0 KB 按需加载插件**：
- **`FTEngine/index.js` 与 `FTEngine/physics/index.js` 严禁静态导入本目录任何文件**，未启用 Rapier 的游戏项目打包体积增量严格为 **`0 KB`**；
- 需要重度多刚体堆叠/高精度铰链（如载具底盘、大量碎砖塔）的项目，在启动时显式按需引入并挂载：

```js
import { createPhysicsWorld } from './FTEngine/physics/index.js';
import { createRapier3dPlugin } from './FTEngine/Plugins/rapier3d/index.js';

const world = createPhysicsWorld();
const plugin = createRapier3dPlugin();
await plugin.init(/* 可选传入 @dimforge/rapier3d-compat，缺省自动回退 native core */);
world.attachPlugin(plugin);
```

- 无 WASM 环境时自动报告 `mode: 'fallback_core'`，零异常回退至原生 `physics-core` + `XPBD` 统一粒子内核。
