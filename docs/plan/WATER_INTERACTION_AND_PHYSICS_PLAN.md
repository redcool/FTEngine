# `FTEngine` 水面交互与水体物理整合计划（`FTWater 2.2` · `v0.31.0.0`）

> **更新时间**：2027-01-01 ｜ **基线版本**：`FTEngine v0.30.0.0`（`FTWater 2.1`）｜ **状态**：`[APPROVED · 决策 #182 立即开工]`  
> **目标原则**：**水面要看起来不错，有简单有效的交互与物理力，开关独立可控，对游戏业务足够友好！**

---

## 一、现状盘点与整合痛点

目前引擎中与水相关的能力分散在 3 处，游戏项目接入时需要自己拼装：
1. **水体表面渲染（`FTEngine/rendering/water/`）**：`FTWater 2.1` 已具备单 Mesh 共享边界 Cube、Crest 级联 FFT + 持久化白沫、KTX2 压缩烘焙（`-75% VRAM`）、FlowMap 水流与 `uWaveTilingOffset`。
2. **水面交互（`FTEngine/rendering/terrain/WaterSplashSystem.js` + `LocalInteractiveField2D`）**：已有动态涟漪波纹场、飞溅水珠软粒子与 `FT_PBR` 湿润压暗，但未收编进 `FTWater` 统一入口与开关。
3. **水体物理力（`FTEngine/foundation/physics-core/ForceFieldMath.js`）**：仅有基础 `BuoyancyDrag` 点力公式，缺乏面向游戏开箱即用的 **多浮筒浮力（不翻船/稳态晃动）、水阻力/角阻尼与水流波浪推力**。

---

## 二、`FTWater 2.2` 统一整合设计（双开关可控 · 零开销关闭）

新建统一协调模块 `FTEngine/rendering/water/FtWaterInteractionAndPhysics.js`，并直接集成到 `FtWater2DualTrackController.js` 与 `v1120` 演练台，向游戏层只暴露极简配置与两个硬开关：

```js
const water = createFtWater2DualTrackController({
  enableInteraction: true,   // 开关 1：水面交互（涟漪/尾迹/飞溅/湿润）
  enableWaterPhysics: true,  // 开关 2：水面物理（浮力/阻力/水流推力）
});
// 运行期随时热开关（关闭时严格 0 计算开销、0 粒子生成、0 力注入）
water.setInteractionEnabled(false);
water.setWaterPhysicsEnabled(false);
```

### 1. 水面交互模块（`enableInteraction` 开关可控）
- **动态涟漪与尾迹**：角色涉水、小船/浮标移动、弹道落水自动向 `LocalInteractiveField2D('Wave')` 注入环形波纹与 V 字船尾迹；
- **立体水花飞溅**：复用零 GC 粒子池按入水速度与质量节流喷射水珠（慢走 0 粒子，冲刺/跳水/落弹触发水花）；
- **浸水湿润状态**：自动输出 `{ wading, submersionRatio, wetHeight }` 给角色材质实现浸水线压暗与平滑变干；
- **关闭态保证**：`enableInteraction === false` 时立即跳过波动场步进与飞溅生成，已有涟漪平滑归零（0 显存泄漏）。

### 2. 简单有效、游戏友好的水面物理（`enableWaterPhysics` 开关可控）
避免引入昂贵复杂的 CFD 流体模拟，采用 3A 游戏最成熟稳健的 **多浮筒解析流体力学模型（Multi-Pontoon Hydrodynamics）**：
- **浮力（Buoyancy）**：每个漂浮物体配置 1 组（球/木箱 1~4 点，小船 4~6 个浮筒采样点）局部采样点，实时调用 `water.sampleSurfaceHeightAndNormal(x, z)` 获取当前波面高度与法线，按浸没深度 `submersion = clamp((waterY - pointY) / radius, 0, 1)` 施加向上阿基米德浮力与法线倾斜力矩（船体随浪自然起伏、不鬼畜翻滚）；
- **阻力与角阻尼（Linear & Angular Hydrodynamic Drag）**：按浸没比例施加线性水阻力（速度平方项 + 线性项）与角速度阻尼，防止物体在波峰波谷间永动震荡或飞出水面；
- **水流与波浪推力（Current & Wave Thrust）**：自动采样 `FtWaterFlowMap` 流速矢量 + 波面坡度切向推力，让河道水流自然冲走漂浮箱体/角色，小船顺流加速、逆流受阻；
- **零 GC 极简业务 API**：
  - `water.registerFloatingBody(bodySpec)` / `water.unregisterFloatingBody(id)`
  - `water.stepWaterPhysics(dt)` → 直接返回每体 `{ force, torque, submersionRatio, isInWater, flowVelocity }` 并可选自动积分刚体位置/姿态！
  - `enableWaterPhysics === false` 时严格跳过所有采样与力求解（`0 ms` 开销）。

---

## 三、演示与验收标准（决策 #182 · `v0.31.0.0`）

- **`v1120` 实景接入**：在水面放置浮标、木箱与小船三类漂浮体，面板提供 **「水面交互开关」**、**「水面物理开关（浮力/阻力/推力）」**、**水流预设切换（静海 / 急流 / 漩涡）** 与 **一键抛物入水测试钮**；
- **QA 录屏实证**：实录 `1440×810` MP4 验证浮标/木箱/小船随浪起伏、在急流/漩涡下沿 FlowMap 漂移、入水激起涟漪水花，以及两个开关运行期热关/热开零报错、4 轮 `+0/+0`。
