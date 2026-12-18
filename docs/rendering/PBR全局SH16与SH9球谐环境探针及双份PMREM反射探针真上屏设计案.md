# PBR 全局 SH16/SH9 球谐环境探针（Ambient Probe）与双份 PMREM 反射探针（Reflection Probe IBL）真上屏设计案

- **文档编号**：`DESIGN-ENG-GI-SH16-IBL-001`
- **版本与状态**：`v1.0 [IMPLEMENTED · 决策 #89 Wave 1 · FTEngine v0.6.4.0 已落地并纳入 5 条 PM-SH16 防雷护栏]`
- **归属仓**：`FTEngine/`（实现封版后随码迁入 `FTEngine/docs/rendering/`，本原档软归档至 `.trash/`）
- **提出与拍板**：人类主理人 `gamebox1`（2026-12-18）× `FTEngineMaster`
- **关联规范**：`SPEC-ENG-KISS-001`（单文件 `<= 450L`）、`SPEC-ENG-ROBUSTNESS-001`（`R1~R8` 一票否决）

---

## 1. 5Why 根因与人类拍板目标

### 1.1 现状根因
1. `FTEngine/rendering/sky/SphericalHarmonicsCore.js` 与 `EnvironmentProbeSystem.js` 虽已落地纯数学 `SH9_Irradiance`（`112B`）、`SH16_Radiance`（`192B`）、`GLSL300_SH_EVAL_SNIPPET`、`WGSL_SH_EVAL_SNIPPET` 及局部探针盒混合，但 `ThreeSkyAndProbeAdapter.js` **仅在 CPU 计算探针结果，未将 SH 系数喂给 `FT_PBR` 着色器，也未生成并挂载 `scene.environment`（PMREM Reflection Probe）**；
2. 现役场景（如 `FeiTuGameWorld`）实际仅有 `DirectionalLight + HemisphereLight`，无 Ambient Probe（SH）且 `scene.environment = null`：
   - 阴影区直光归零后缺少方向性天空/地面冷暖间接漫射，建筑背光面与屋檐下发黑发平；
   - 金属/半金属（机甲、武器、玻璃、潮湿地面）漫射为 `0`，缺失 Specular IBL 后在阴影里**直接死黑**。

### 1.2 人类主理人拍板硬指标
1. **补齐 Ambient Probe（SH 球谐光照）**：消除所有 PBR 材质在阴影区全黑问题，**同时支持 `SH9` 与 `SH16`，默认启用 `SH16`**（支持运行期热切 `SH16 ↔ SH9`）；
2. **补齐 Reflection Probe（Specular IBL / PMREM）**：为所有反射类材质（金属、装甲、水面、玻璃、粗糙高光）提供**更明亮通透的真实环境反射**；
3. **昼夜与室内外无跳变**：兼顾 24 小时昼夜冷暖层次与局部室内暗部可读性，0 额外 SH 纹理槽、零每帧 GC、4 轮显存 `+0/+0`。

---

## 2. 核心架构方案

### 2.1 分层探针策略（Diffuse SH 与 Specular IBL 正交解耦）

| 通道 | 对应概念 | 份数策略 | 显存 / 内存开销 | 设计理由 |
| :--- | :--- | :--- | :--- | :--- |
| **室外全局 Ambient Probe** | Unity Ambient Probe（漫射 GI） | **4 昼夜关键锚点**（黎明 `06:00` / 正午 `12:00` / 黄昏 `18:00` / 深夜 `00:00`）循环线性预混 + 支持天空解析实时投影 | 4 份 SH16 仅 **`768 B`**；解析重投 `< 0.02 ms`（太阳角变 `>2°` 才重算） | 若室外仅 2 份（昼+夜），晨昏会色相塌陷成灰蓝并丢失 L1 太阳间接方向；4 锚点/解析投影在几乎 0 成本下完整保留黄金时刻「冷蓝天顶 + 暖橙地平线」阴影层次。 |
| **局部探针盒 Ambient Probe** | `EnvironmentProbeVolume`（室内/洞窟/巷道） | **保持 2 份（`daySh` + `nightSh`）** | **`384 B/盒`**（100 个房间仅 `38 KB`） | 室内不受太阳精确方位角支配，核心是「窗外白天冷亮渗透 ↔ 夜晚暗蓝/室内暖灯」，2 份线性混合既省烘焙工作量又精准。 |
| **Reflection Probe（Specular IBL）** | Unity Reflection Probe → Three.js `scene.environment` | **双份常驻 PMREM（`dayEnvMap` + `nightEnvMap`）** + `scene.environmentIntensity` 昼夜/室内外平滑驱动 | `64²`（移动）/ `128²`（PC）约 `0.3~1.0 MB`，静止 0 开销 | 真正占显存与烘焙耗时的是 PMREM 贴图；双份常驻 + 强度联动即可让金属、装甲、玻璃在明暗面均具备更亮通透的反射。 |

### 2.2 `FT_PBR` 真上屏双模式 SH（默认 `SH16` + 兼容 `SH9`，0 额外纹理槽）
> **为什么不单靠 Three.js `THREE.LightProbe`？** Three.js 原生 `THREE.LightProbe` 仅支持 L2 `SH9`（9 系数），不支持 L3 `SH16`（16 系数）。

1. **单入口注入与全局共享 Uniform（0 GC、O(1) 刷新）**：
   - 在 `FTEngine/rendering/pbr/FtPbrRuntimeShaders.js`（及独立 GLSL3/WGSL 双轨源码）的线性光照阶段 `#include <lights_fragment_end>` 接入 `SphericalHarmonicsCore.js` 已通过编译门禁的 `GLSL300_SH_EVAL_SNIPPET`（WebGPU 对等接入 `WGSL_SH_EVAL_SNIPPET`）；
   - `FtPbrMaterialAdapter.js` 持有并向所有受管 `FT_PBR` 材质共享**同一份** `sharedAmbientShUniforms` 引用：
     ```js
     {
       uFtShCoeffs: { value: Array.from({ length: 16 }, () => new THREE.Vector3()) }, // 16×vec3 (192B)
       uFtShMode: { value: 1 },      // 1 = SH16_Radiance（默认）, 0 = SH9_Irradiance, -1 = 仅对比关闭
       uFtShIntensity: { value: 1.0 },
     }
     ```
   - 每帧仅当太阳角度/昼夜权重或玩家所在局部探针盒权重发生变化时，CPU 端零 GC 预混「全局 SH + Top-2 局部盒（昼/夜 2 份）」并原地写入这 16 个 `Vector3`，全场景成百上千 `FT_PBR` 材质瞬时同步，片元永远仅做 **1 次 SH 求值、0 额外纹理单元**。
2. **SH16 ↔ SH9 物理能量守恒校准（防切档爆亮 / 振铃）**：
   - `SH9_Irradiance` 预乘 Lambert 核 `(1, 2/3, 1/4)`；`SH16_Radiance` 保留 L3 方向锐度并施加温和 Hanning 抗振铃窗（`windowingStrength = 0.08`）+ `max(sh, 0.0)` 非负截断及漫射能量对齐系数（确保切 `SH16 ↔ SH9` 平均照度一致、无突闪，且 `SH16` 呈现更立体的墙面冷暖明暗层次）；
   - 仅作用于非金属漫射分量 `diffuseColor.rgb * (1.0 - metalnessFactor)` 并乘 `ambientOcclusion`（若有 `aoMap`），金属保持 `0` 漫射由 Specular IBL 主导，严格能量守恒。
3. **兼容未转换标准材质 + 严防与 `HemisphereLight` 双重叠加发白**：
   - 提供纯函数 `convertFtSh9ToThreeSphericalHarmonics3(sh9Coeffs27, outThreeSh3)`（精确处理基函数顺序 `[1,z,y,x,xz,zy,2y²-x²-z²,xy,x²-z²]` → Three.js `[1,y,z,x,xy,yz,3z²-1,xz,x²-y²]` 与 `π` 归一换算，单测锁定 6 轴向误差 `< 1e-4`），可按需同步给 `THREE.LightProbe` 兜底场景中 `ftSkipPbrConvert` 材质；
   - `FT_PBR` 启用 SH 后，同步将旧 `HemisphereLight` 建议降权至 `0`（或极微弱辅助），避免与 SH9/SH16 双重累加把阴影抬灰、破坏 90° 墙角对比度。

### 2.3 双份昼夜 PMREM Reflection Probe（`PmremReflectionProbeBaker.js <= 240L`）
1. 新增纯执行子单元 `FTEngine/rendering/sky/PmremReflectionProbeBaker.js`（`<= 240L`，0 DOM、0 编辑器依赖）：
   - 利用 `THREE.PMREMGenerator` 从轻量离屏解析 HDR 天空球场景（含天顶、地平线散射、太阳高光圆盘与地面反弹，不依赖外部商业 HDR 文件、`--no-commercial` 100% 原生可用）启动即烘焙 **Day（清朗白天 11:00）+ Night（月夜 00:00）双份常驻 PMREM `WebGLRenderTarget`**（PC `128²` / 移动 `64²`）；
   - 自动挂载至 `scene.environment`，默认室外白天 **`environmentIntensity = 1.20`**（确保金属、装甲、武器、玻璃、潮湿表面等反射类材质明亮锐利、阴影里零死黑），夜间平滑过渡至 `nightEnvMap`（`environmentIntensity = 0.65`），室内探针盒平滑下调至 `0.45~0.55`；
   - 完整接管 `webglcontextrestored` 重建与 `dispose()` 回收，4 轮重建/销毁严格 `+0/+0` GPU 显存零泄漏。
2. 同步升级 `DaylightLightingPreset.js` 与 `ThreeSkyAndProbeAdapter.js`（`<= 360L`），使游戏只需调用 `skyProbeAdapter.bindToScene({ renderer, scene, pbrAdapter, hemisphereLight })` 即可 3 行代码全自动打通 **SH16（默认）/SH9 + 双份 PMREM IBL**。

### 2.4 控制台与 `FTEditor` 实时调试联动（`--release 0 B` 剥离）
- `FtConsoleCommandRouter` 新增 UE 风格快捷指令：
  - `r.ShMode 16 | 9 | off`（默认 `16`，实时热切 `SH16 / SH9 / 关闭对比`）
  - `r.ShIntensity <0..2>`（调节 Ambient Probe 漫射 GI 强度）
  - `r.IblIntensity <0..2.5>`（调节 Reflection Probe PMREM 反射亮度）
- `RenderDebugInspectorPanel`（`FTEditor` 内）增加对应实时下拉与 `input` 滑块，方便人类主理人与 QA 在实机画面中即时 AB 验真。

---

## 3. 模块切块与 `SPEC-ENG-KISS-001` 规模预算

| 文件 | 变更类型 | 职责与规模红线 |
| :--- | :---: | :--- |
| `FTEngine/rendering/sky/SphericalHarmonicsCore.js` | 扩充 | 补齐 `convertFtSh9ToThreeSphericalHarmonics3` 与 4 锚点/2 份昼夜预烘辅助（控制在 `<= 450L` 或拆薄桥接子单元 `ShThreeBridgeAndPresets.js <= 200L`） |
| `FTEngine/rendering/sky/PmremReflectionProbeBaker.js` | **新增** | 双份（昼/夜）程序 HDR 天空 PMREM 反射探针烘焙、强度联动与 0 泄漏回收（`<= 240L`） |
| `FTEngine/rendering/sky/ThreeSkyAndProbeAdapter.js` | 升级 | 真上屏挂接 `FT_PBR` 共享 `uFtShCoeffs[16]`（默认 `SH16`）+ `scene.environment` PMREM + 可选 `THREE.LightProbe` 兜底（`<= 360L`） |
| `FTEngine/rendering/pbr/FtPbrRuntimeShaders.js` | 升级 | `FT_PBR` 统一线性阶段注入 `GLSL300_SH_EVAL_SNIPPET`（`SH16` 默认 / `SH9`）与 WebGPU `WGSL_SH_EVAL_SNIPPET` 同源升级（`<= 390L`） |
| `FTEngine/rendering/pbr/FtPbrMaterialAdapter.js` | 升级 | 管理全场景共享零 GC `sharedAmbientShUniforms`（`setAmbientSh()` / `setShMode()` / `setShIntensity()`），保纹理槽 `<= 16`（`<= 440L`） |
| `FTEngine/rendering/sky/DaylightLightingPreset.js` | 升级 | 同步补齐 `shMode: 'SH16_Radiance'`、`shIntensity: 1.0`、`iblIntensity: 1.2`（`<= 100L`） |
| `FTEngine/editor/RenderDebugInspectorPanel.js` & `FtConsoleCommandRouter.js` | 升级 | 实时 `SH16/SH9/Off`、`SH 强度`、`IBL 反射亮度` 调试入口（`--release 0 B` 剥离） |
| `FTEngine/examples/v0640-pbr-sh16-ibl-gi-demo.html` + `tests/Decision88PbrSh16AndPmremIbl.test.mjs` | **新增** | 真机 AB 对比页 + 全套硬单测 |

---

## 4. 硬验收标准（提请纳入排期门禁）

1. **视觉实拍 2 图目检（禁 WebGPU，真 WebGL2 渲染 + `gl.readPixels` 量化断言）**：
   - 图 1（`01-v0640-pbr-sh-off-vs-sh9-vs-sh16-ibl-ab.png`）：同场景展示「无 SH 无 IBL（旧死黑阴影）vs `SH9 + IBL` vs **`SH16（默认）+ 提亮 IBL`**」，包含漫射建筑 90° 墙角阴影 + 粗糙度梯度金属球（`metalness=1.0, roughness=0.1/0.4/0.8`）；硬断言阴影区非金属与金属像素均绝非死黑且 90° 墙角明暗比保持立体层次；
   - 图 2（`02-v0640-day-night-4anchor-and-indoor-2sh-probe.png`）：展示室外 4 时段昼夜（06/12/18/00）SH16 冷暖渐变 + 局部室内探针盒 2 份（昼/夜）柔边过渡与 `FTEditor` 实时 SH/IBL 滑块面板。
2. **数学与架构单测全绿**：
   - 6 轴向（`±X/±Y/±Z`）`SH9`/`SH16` CPU↔GLSL/Three.js 误差 `< 1e-4`；默认模式为 `SH16_Radiance`，可无报错热切 `SH9_Irradiance`；
   - 室外 4 锚点昼夜 + 室内 2 份（`daySh`/`nightSh`）局部盒混合 1,000 帧严格 `0 GC`；
   - 双份 PMREM 4 轮重建/销毁显存净增严格 `+0/+0`，全仓纹理槽 `<= 16`；
   - 全量 5 门禁 PASS（`npm test`、`audit:shaders` GLSL3+linkProgram+WGSL、Chromium `audit-demos --all`、`SourceCopyGuard 0/0`、5 仓 `gate 5/5 PASS`），成熟度按 `R6` 先标 `[ENGINE_READY · 待 GW/RPG 实战磨练]`，待 Wave 2 双游接入实测后升 `[BATTLE_TESTED]`。
