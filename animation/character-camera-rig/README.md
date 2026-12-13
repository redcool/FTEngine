# FTEngine / `character-camera-rig`

跨项目复用的 **废土第三人称背后相机 + 零依赖 `SkinnedMesh` 安全深拷贝 + 71 骨双足机甲/50 骨人形程序化骨骼驱动** L2 动画与相机域构件，直接支撑 `FeiTuGamePrj_rpg` 与 `FeiTuGameWorld` 底层共用。

## 五大子模块

| 文件 | 职责 | 依赖 |
| --- | --- | --- |
| `ThirdPersonFollowCamera.js` | 标准零眩晕 3rd 背后相机：`exploration` 默认 `followDamping=0 / orbitDamping=0 / shoulderOffset=0` 零滞后盯紧主角中心、默认屏蔽浏览器原生右键菜单（仅显式 `allowContextMenu: true` 放行），完整保留过肩偏移、`tactical_orbit`、`part_aim_closeup` 与阻挡物主角侧即时停靠 | 纯 JS（DOM 输入绑定独立隔离） |
| `SkinnedModelCloner.js` | 零外部依赖 `cloneSkinnedHierarchy` / `diagnoseSkinnedRig`（永久根治机身卡原点 P0 缺陷）+ `applySharedMaterialPreservingDoubleSide`（按需缓存派生 `DoubleSide` 共享材质，零显存暴涨并彻底消除衣物/衣领背面破面） | 无（注入 `threeNamespace`） |
| `BipedalMechAnimator.js` | 71 骨 Synty 机甲 + 50 骨 Synty 人形 + 米制骨架程序化驱动器：基于 `modelRestQuaternion` 世界轴向投影根治 50 骨 A 姿势（待机 `≤ 12°`，行走手腕世界 Z 摆幅 `≥ 0.25m` 且 `|X| < 0.36m`）；`v0.2.0.1` 升级 `syncExternalWeaponMount` 原生支持 `coordinateSpace: 'parentLocal' | 'world'`、`compensateRestPose` 静息倾角抵消、`captureWeaponMountRestPose` 与稳态 0 GC 复用 | 无（纯 JS 四元数数学） |
| `HumanoidAnimationClipPlayer.js` | 真实骨骼 `AnimationClip` 播放器：对接 `SharedAssets/animations/synty-locomotion/`，自动骨名规范化与 `Root/Hips` 水平根位移剥离、Three.js `AnimationMixer` `crossFadeTo` 与速度自适应 `timeScale`，无商业动画包时无缝回退至 `BipedalMechAnimator` | 仅引用同包 `BipedalMechAnimator.js` |
| `WalkableSurfaceResolver.js` | 共用坡道 `y(x,z)`、楼顶平台、可进建筑门洞与高度感知实体家具障碍物（AABB / 旋转 OBB / 圆柱，`1 楼挡人、楼顶不误挡`），支持 `registerPrefabInstance` 一键接入、`raycastCameraObstacle` 与 `applyOriginShift` | 无（纯 JS 数学） |

## 5 行快速接入范例（`FeiTuGamePrj_rpg` / `FeiTuGameWorld` 通用）

```js
import {
  CAMERA_RIG_MODES,
  cloneSkinnedHierarchy,
  createBipedalMechAnimator,
  createThirdPersonFollowCamera,
} from '../../FTEngine/animation/character-camera-rig/index.js';

// 1. 彻底替代 prototypeScene.clone(true)，永久根治 71 骨机甲冻结 Bug
const mechInstance = cloneSkinnedHierarchy(prototypeScene);
// 2. 绑定 71 骨机甲（或 50 骨人形）程序化步态/瞄准/炮臂后坐力驱动器
const mechAnimator = createBipedalMechAnimator(mechInstance, { rigMap: rigMap71Json });
// 3. 创建标准第三人称背后相机（支持徒步 <-> 3.35m 机甲高度平滑切换与防穿墙回调）
const followCamera = createThirdPersonFollowCamera({
  mountPreset: 'mech',
  wallCollisionResolver: (pivot, desired, dist) => raycastWalls(pivot, desired, dist),
});
// 4. 每帧驱动（外挂肩炮原生支持父局部四元数折算 + 静息骨倾角抵消 + 稳态零 GC）
mechAnimator.update(dt, { moveSpeed, torsoAimYawRadians });
mechAnimator.syncExternalWeaponMount('chest', shoulderCannonMount, THREE, {
  coordinateSpace: 'parentLocal',
  compensateRestPose: true,
});
followCamera.update(dt, { position: mechInstance.position });
followCamera.applyToThreeCamera(camera);
```

## 外挂武器挂点同步（`v0.2.0.1`）

- `syncExternalWeaponMount(slotKey, externalMountObject, threeNamespace, options = {})` 完全向后兼容旧 3 参签名：
  - `coordinateSpace`：默认 `'parentLocal'`（自动计算 `parentWorldQuatInv * boneWorldQuat` 写入 `externalMountObject.quaternion`，彻底消除机甲根部转向时的武器双重旋转）；显式传入 `'world'` 时直接写入世界位置与世界四元数。
  - `compensateRestPose`：默认 `false` 保持旧行为；传 `true` 时自动捕获/复用 `slotKey` 在绑骨静息态下相对 `parent` 的局部逆四元数 `restBoneLocalQuatInv` 并执行 `localQuat.multiply(restBoneLocalQuatInv)`，消除 `Spine_03` 等骨骼的固有静息倾角。
  - `restBoneLocalQuatInv`：支持显式传入自定义逆四元数覆盖自动捕获值。
- `captureWeaponMountRestPose(slotKey, referenceParent, threeNamespace)`：显式捕获并缓存指定槽位相对参考父容器的静息逆四元数（返回 `Quaternion` 快照）。
- `clearWeaponMountRestPoseCache(slotKey?)`：挂点换父或重绑骨架时清理缓存。
- 临时 `Vector3` / `Quaternion` 在首次传入 `threeNamespace` 时懒初始化并跨帧复用，稳态调用 **0 堆对象分配**。

## 验证

```powershell
# 1. 运行本构件 Node 单元测试
node --test .\tests\CharacterCameraRig.test.mjs .\tests\BipedalMechWeaponMountV0201.test.mjs

# 2. 启动零构建 WebGL2 浏览器实机验证页（默认端口 4181）
node .\examples\dev-server.mjs
# 访问 http://127.0.0.1:4181/examples/character-camera-rig-demo.html
```
