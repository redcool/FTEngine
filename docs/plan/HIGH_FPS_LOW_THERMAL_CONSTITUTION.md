# `FTEngine` 高帧频（120–240Hz 含分屏）+ 低中发热第一性能宪法

> **生效版本**：`FTEngine v0.40.0.0`（决策 #191 · 2027-01-02 人类主理人拍板 · 永久工程宪法）  
> **上位依据**：工作室《Agent 工作纪律》第 26 条、《Agent 代码工程纪律》第 7 条、参考 [Power 包的引用说明](../Power包的引用说明.md) 低带宽渲染哲学  
> **关联文档**：[引擎计划中枢](./README.md) ｜ [14 域成熟度路线图](./ROADMAP.md) ｜ [当前细节计划](./NEXT_PLANS.md) ｜ [物理透镜相机计划](./PHYSICAL_LENS_CAMERA_PLAN.md)

---

## 一、第一性原理：高帧低热高于盲目堆画质

`FTEngine` 面向跨桌面/轻薄本/掌机/移动端的商业游戏开发，**坚决拒绝“默认全开重型后效换 40 FPS + 显卡满载高温啸叫”的反面 3A 路线**：

1. **默认出厂目标（含 2P/4P 本地分屏）**：稳跑 **120–240 FPS（`8.33 ms` / `4.16 ms` 帧预算）**，同时强制预留 **25%–35% GPU 功耗与热余量**（长期运行处于 `COOL / WARM` 低中发热区）。
2. **在预算内把美术做到极致**：画质竞争力来源于精准 PBR 材质响应、干净的风格化光影层次、锐利清晰的构图与流动云影/局部氛围，而非靠多趟全屏体积、厚重多 MRT G-Buffer 或高采样全屏散景烧毁帧率与续航。
3. **重型特效严格“默认关闭、按需启用”**：`Froxel 3D` 体积雾、`SkyLUT` 物理大气、全屏 `Hi-Z SSR`、`16K² VSM`、`16 帧光圈累积` 与电影高采样散景，**严禁**在出厂默认游戏档打开，仅用于过场动画、拍照模式或独立旗舰高配档。

---

## 二、全引擎 5 档高帧低热画质预算矩阵（单一真源 `FtHighFpsQualityPresets`）

| 档位 ID | 定位 | 目标帧率 / 帧预算 | GPU 热余量目标 | 默认开启核心管线 | 重型特效策略 |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **`esports_240hz`** | 竞技极速低热 | `240 FPS` (`4.16 ms`) | `>= 35%` (`COOL`) | 单靶四轨 + 6 变体 `FT_PBR` + `SH16` + 动静分离 CSM + `SphereFog` | 重型特效 100% 关闭 |
| **`high_fps_cool`** *（出厂默认）* | **120–240Hz 丝滑低热** | `120–240 FPS` (`6.5–8.33 ms`) | `>= 30%` (`COOL`) | `FT-VM / FT-Instance + FT-SRPBatcher` + `SH16` + 动静分离 CSM（休眠 0 DC）+ `SphereFog (0.03ms)` + 轻量 Bloom + 可选 `BoxCloudShadow` | `froxel3d / skyLut / ssr / vsm16k / apertureAccum / heavyBokeh` **严格默认 `false`** |
| **`split_screen_120hz`** | 2P/3P/4P 本地分屏 | `120+ FPS` (`8.33 ms`) | `>= 25%` (`COOL`) | **强制共享单份主光 CSM（4P 省 3 次全场景阴影）** + 次级后效 `0.5×` 半分辨 + 动静分离 | 重型特效 100% 关闭，严控单视口预算 |
| **`balanced_quality`** | 60–120 均衡高质 | `60–120 FPS` (`8.33–16.67 ms`) | `>= 20%` (`WARM`) | 2-Tier 漫射 GI + `SphereFog` + 轻量 Bloom + 按需轻量 DoF / 物理透镜 | 按需单开，超预算由治理器自动卸载 |
| **`photo_ultra`** | 过场 / 拍照旗舰 | `60 FPS` (`16.67 ms`) | 按需释放 | `SkyLUT` + `Froxel 3D` + `16K² VSM` + `Hi-Z SSR` + 16 帧光圈累积变形宽银幕散景 | 仅限过场、拍照模式或旗舰展示手动开启 |

---

## 三、四大低带宽架构铁律（对齐 `Power` 包设计哲学）

1. **零厚重多 MRT G-Buffer**：
   - WebGL2 轨统一走 `FT-Instance + FT-SRPBatcher` 与 6 变体零宏 `FT_PBR`（不透明 `0-discard` 保 Early-Z）；
   - WebGPU 轨统一走 `4B/px r32uint` 单 VisBuffer + Tile Material Resolve，拒绝臃肿 4~6 MRT G-Buffer 带宽爆炸。
2. **Depth-Only Box 局部后效与局部光范式**：
   - 优先使用 `FtDepthOnlyBoxLightOverlay`、`FtBoxPostEffectsPass`（单 Pass 局部雾/径向色散/眨眼暗角/畸变，无活跃盒体 `0 ms` 跳过）与 `FtCloudShadowProjection`（深度/XZ 反投影双层滚动云影，`< 0.08 ms` 零额外光源），用局部几何掩码替代全屏重绘。
3. **主太阳与局部阴影强制动静分离 + 休眠零开销**：
   - `VM_INSTANCE_FLAG_DYNAMIC (bit 3)` + `WebGpuVirtualMeshCsm` 真双层深度缓存：静态地形/建筑 0 重绘；仅动态体移动时复制静态层并局部叠加动态体；全场景静止或物理休眠（`FtShadowMobilityTracker`）达成 **`0 Shadow DrawCall`**。
4. **2P/4P 本地分屏共享单份主光 CSM + 无抖动 4 级热控减负**：
   - `FtSplitScreenBudgetPolicy` 强制多视口共享主光 CSM（`savedCsmPasses = playerCount - 1`）；
   - `FtHighFpsThermalBudgetGovernor` 监控 60 帧环形缓冲 P95 帧时与 GPU 余量，按 `Tier 0 → Tier 3` 滞回顺序卸载重型特效 → 次级后效降半分辨 → 无 RT 重建动态分辨率平滑缩放（`1.0 → 0.85 → 0.75`），**绝不以牺牲流畅帧率换取冗余画质**。

---

## 四、统一遥测契约与 `FT Statistics` 红绿灯规范

- **JSON Schema**：`ft.perf.high-fps-thermal-budget/v1`（由 `world/performance/FtHighFpsThermalBudgetGovernor.js` 与 `v0920/v1160` 统一输出，`editor/panels/FtQuickStatisticsPanel.js` 与 `V0920StatisticsPanel.js` 零耦合消费）：
  - `targetHz` (`240 | 120 | 60`)、`frameBudgetMs` (`4.16 | 8.33 | 16.67`)、`p95FrameMs`
  - `budgetStatus`：`GREEN_240`（`<=4.16ms` 天青翠绿）/ `GREEN_120`（`<=8.33ms` 天青翠绿）/ `AMBER_60`（`<=16.67ms` 敦煌琥珀）/ `RED_OVER_BUDGET`（朱砂红告警）
  - `thermalState`：`COOL`（余量 `>=25%`）/ `WARM`（`10~24%`）/ `HOT`（`<10%` 或热控降载）、`headroomPct (0..100)`、`mitigationTier (0..3)`
  - `activeViewports`、`sharedPrimaryCsm`、`savedCsmPasses`（分屏省阴影次数）

---

## 五、QA 与验收一票否决红线

1. 凡新增渲染 Pass、默认场景配置或玩法特性，若未经论证导致默认档位（`high_fps_cool` / 4P 分屏）破坏 120–240Hz 帧预算、无故引入全屏带宽 Pass 或默认开启重型特效者，**QA 与 `PM_Ops` 一律打回降本增效**。
2. 任何 WebGPU 与 WebGL2 效果/性能对比测试，必须遵循**完全相同场景**基准（WebGL2：`FT-Instance + FT-SRPBatcher`；WebGPU：`FT-VM + FT-Instance + FT-SRPBatcher`），并在 `FT Statistics` 同步展示 120/240Hz 帧预算红绿灯与热余量。
