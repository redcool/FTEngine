# FTEngine / `character-camera-rig`

跨项目复用的 **Switch《重装机兵 Xeno：重生》第三人称背后相机 + 零依赖 `SkinnedMesh` 安全深拷贝 + 71 骨双足机甲/50 骨人形程序化骨骼驱动** L3 引擎构件，直接支撑 `FeiTuGamePrj_rpg`（v0.2.0.0 Xeno 转型）与 `FeiTuGameWorld` 底层共用。

## 三大子模块

| 文件 | 职责 | 依赖 |
| --- | --- | --- |
| `ThirdPersonFollowCamera.js` | Xeno 第三人称背后相机：`exploration`（徒步 1.55m / 机甲 3.35m 平滑高度切换）↔ `tactical_orbit` ↔ `part_aim_closeup`、阻尼轨道/缩放、障碍防穿墙拉近（Wall Pullback）、零漂移创伤微震与可选 DOM 输入绑定 | 纯 JS（DOM 输入绑定独立隔离） |
| `SkinnedModelCloner.js` | 零外部依赖 `cloneSkinnedHierarchy(sourceRoot)`（先序拓扑节点映射 + 独立 `Skeleton` 重绑 + 强制自检）与 `diagnoseSkinnedRig(root)`，从引擎层**永久根治**“机身卡死在原点只动武器”的 P0 缺陷 | 无（自动推导 `Skeleton` 构造函数或注入 `threeNamespace`） |
| `BipedalMechAnimator.js` | 71 骨 Synty 机甲 + 50 骨 Synty 幸存者/村民 + 米制程序化骨架通用程序化驱动器：兼容 `SharedAssets/reports/synty-mech-71bone-rig-map.json`，严格基于 `restQuaternion` / `restPosition` 增量驱动 `idle` / `walk-run` / `torsoAim` / `recoil`，自动适配 `0.01` 厘米空间并支持外挂武器世界空间同步 | 无（纯 JS 四元数数学） |

## 5 行快速接入范例（`FeiTuGamePrj_rpg` / `FeiTuGameWorld` 通用）

```js
import {
  CAMERA_RIG_MODES,
  cloneSkinnedHierarchy,
  createBipedalMechAnimator,
  createThirdPersonFollowCamera,
} from '../../FTEngine/character-camera-rig/index.js';

// 1. 彻底替代 prototypeScene.clone(true)，永久根治 71 骨机甲冻结 Bug
const mechInstance = cloneSkinnedHierarchy(prototypeScene);
// 2. 绑定 71 骨机甲（或 50 骨人形）程序化步态/瞄准/炮臂后坐力驱动器
const mechAnimator = createBipedalMechAnimator(mechInstance, { rigMap: rigMap71Json });
// 3. 创建 Xeno 第三人称背后相机（支持徒步 <-> 3.35m 机甲高度平滑切换与防穿墙回调）
const followCamera = createThirdPersonFollowCamera({
  mountPreset: 'mech',
  wallCollisionResolver: (pivot, desired, dist) => raycastWalls(pivot, desired, dist),
});
// 4. 每帧驱动（在 RPG 战斗切入时调用 followCamera.setMode(CAMERA_RIG_MODES.TACTICAL_ORBIT)）
mechAnimator.update(dt, { moveSpeed, torsoAimYawRadians });
followCamera.update(dt, { position: mechInstance.position });
followCamera.applyToThreeCamera(camera);
```

## 验证

```powershell
# 1. 运行本构件 Node 单元测试
node --test .\character-camera-rig\tests\CharacterCameraRig.test.mjs

# 2. 启动零构建 WebGL2 浏览器实机验证页（默认端口 4181）
node .\examples\dev-server.mjs
# 访问 http://127.0.0.1:4181/examples/character-camera-rig-demo.html
```
