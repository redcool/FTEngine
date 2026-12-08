# FTEngine / vfx-runtime

引擎路线 `W3` 交付构件（同时承接 `REQ-ENG-01`），服务 `FeiTuGamePrj_rpg`、`FeiTuGameWorld` 及全工作室废土项目，严守零运行期 GC / 显存 `+0/+0` 与 WebGL2/WebGPU 双轨契约。

## 模块组成

- **`SharedVfxPool.js`**：
  - 5 大预分配共享对象池：`additiveSparkPool (160)`、`deflectDebrisPool (48, NormalBlending 专供 0 伤冷铁跳弹)`、`smokePuffPool (48, 每部位黑烟限流 <=10)`、`beamMeshPool (8)`、`ringAndPillarPool (12)`；
  - 开箱即用废土高辨识配方：`emitAmmoHit (STD/AP/HE/EMP/HEAT)`、`emitDeflectZeroDamage`、`emitMechDeployPillar`、`emitPartBreakBurst`、`emitDamageSmoke`、`emitOverworldPreemptiveShot`、`emitSlashArc`；
  - 单 `update(dt)` 驱动、`applyOriginShift(dx, dy, dz)` 100m 原点漂移免疫、`prefersReducedMotion` 减动效限幅；
  - `mountSharedVfxPoolToThree(threeNamespace, pool, parentGroup)`：运行期 `geometries/materials/textures` 净增严格 `+0/+0/+0`。
- **`WastelandMechWeathering.js`**：
  - 4-Uniform 轻量化去赛博色偏与废土做旧注入（`uDesatStrength`、`uGrimeHeight`/`uGrimeColor`、`uRimColor`/`uRimIntensity`/`uRimPower`、`uHitFlash`）；
  - `createIsolatedUnitWeatheringMaterial(sharedAtlasMaterial)`：共享底层贴图（`textures +0`）且共享 `customProgramCacheKey`，单单位独立持有 Uniform 彻底杜绝同图集串闪；
  - 双轨兼容 WebGL2 `onBeforeCompile` 与 WebGPU TSL `createWastelandWeatheringTslUniforms` / `WGSL_WASTELAND_WEATHERING_SNIPPET`。

## 快速验证

```powershell
node --test .\vfx-runtime\VfxRuntime.test.mjs
node .\examples\dev-server.mjs
# 访问：http://127.0.0.1:4181/examples/vfx-runtime-demo.html
```
