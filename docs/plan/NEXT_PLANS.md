# `FTEngine` 当前在建与下一阶段细节计划（决策 #171 ~ #181）

> **更新时间**：2027-01-01 ｜ **当前基线**：`FTEngine v0.28.0.0`（`d266b83`，决策 #171 ~ #179 全部已封版归档）  
> **阅读指引**：本文件记录当前在建（决策 #180 `v0.29.0.0`）与 2027 元旦大收敛收官波（决策 #181 `v0.30.0.0`）的细节计划；每波均采用 `--max-conc 3` 零冲突三路并行 + Wave 2 红军双支 `1440×810` H.264 MP4 录屏终验。  
> **关联文档**：[计划中枢导航](./README.md) ｜ [14 域全景路线图](./ROADMAP.md) ｜ [已完成里程碑归档](./COMPLETED_MILESTONES.md) ｜ [跨 3D 框架抽象层手册](../architecture/FtWeb3dBackendAdapter_跨Web3D框架抽象层设计手册.md)

---

## 一、决策 #171 ~ #179（`v0.20.1.0 → v0.28.0.0` · 全部已封版归档）

以下 9 个连续大版本均已全三路零冲突完工、通过红军双支 MP4 录屏实操终验并净推封版，完整代码符号与实机基线详见 [已完成里程碑归档](./COMPLETED_MILESTONES.md)：

| 决策与版本 | Commit | 封版交付摘要 |
| :--- | :---: | :--- |
| **决策 #171（`FTEngine v0.20.1.0` · 已封版归档）** | `ef42681` | 基础阴影方案封顶（WebGPU 4K/2K 自适应 + Scissored 动静分离双缓存 + WebGL2 1 级联 CSM/8 切片）+ KCC / 异步物理步进 + 4 手柄/输入缓冲 + `docs/plan/` 计划中枢 |
| **决策 #172（`FTEngine v0.21.0.0` · 已封版归档）** | `f9bf6f1` | UE5 风格 `16K²` 虚拟阴影图 **VSM**（稀疏物理页池 LRU + 动静页缓存 + `Atlas ↔ VSM` 热切换）+ 1D/2D `BlendTree` / `BoneMask` / `AnimNotify` / `RootMotion` + 零依赖离线帮助文档站点生成器 |
| **决策 #173（`FTEngine v0.22.0.0` · 已封版归档）** | `078af57` | `1,000+` 智能体 AI 群集 ORCA/Worker 批调度与声学遮挡听觉感知桥接 + WebSocket/WebRTC/Loopback 双模传输与 CSP 预测回滚联机 + 统一 `FtPanelFrame` AI/动画与网络诊断面板 |
| **决策 #174（`FTEngine v0.23.0.0` · 已封版归档）** | `a4af08d` | 大世界 **World Partition** 64 区块流式装卸（直连 `async-loader` + IndexedDB + 原点漂移）+ `FtZeroGcObjectPool` + 游戏内运行时轻量 UI 套件（500 血条 Canvas 批绘 + 手柄 2D 空间焦点导航）+ Chrome Trace 火焰图导出与 5 平台发包预算体检 |
| **决策 #175（`FTEngine v0.24.0.0` · 已封版归档）** | `9fb377f` | L1 跨 Web 3D 框架统一抽象层 `backend-adapter/`（`IFtWeb3dBackendDriver` + Three `r155~r185+` 兼容驱动 + 零依赖 Mock 驱动）+ `npm run audit:three` 只减不增守门 + 6 域首批去裸 `THREE.*` 解耦与双后端 MP4 终验 |
| **决策 #176（`FTEngine v0.25.0.0` · 已封版归档）** | `c6d4249` | Niagara 风格 16K GPU 粒子 (`FtGpuVfxGraph`) + 256 OBB 延迟贴花 (`FtDeferredDecalSystem`) + 32×32 物理碰撞矩阵/8 类物理材质声学联动与局部布娃娃融合 + 3 层嵌套 Prefab 隔离舞台 (`FtPrefabStageEditorPanel` / `FtPrefabOverrideDiffModel`) 与天青覆写对比 |
| **决策 #177（`FTEngine v0.26.0.0` · 已封版归档）** | `39807cf` | 屏幕空间透明折射 + WBOIT 受光 (`FtTranslucencyRefractionWgsl`) + 纹理流式 Mipmap 显存硬预算 (`FtTextureMipmapBudgeter`) + 5 轨过场技能编排引擎 (`world/sequencer/` · `FtSequencerPlayer`) + 真 PIE 事务沙箱无损回滚 (`FtPlayInEditorSandbox`) 与宋韵底部 Timeline 多轨面板 (`FtTimelineSequencerPanel`) |
| **决策 #178（`FTEngine v0.27.0.0` · 已封版归档）** | `e2a5c12` | `rendering/` 去 Three 解耦收尾（`48→33` 锁定新低水位）+ `FtDualBackendParityScene` 同场景双后端基准 + `v1170` 14 域商业单关全栈示范台（`V1170FullEngineGameplayKernel` + `V1170ShowcaseUiShell` 双后端切换/PIE/Timeline/火焰图） |
| **决策 #179（`FTEngine v0.28.0.0` · 已封版归档）** | `d266b83` | 高度场 4 通道 Splat/Triplanar 地形 (`FtTerrainClipmapAndSplatSystem`) + 移动端 60Hz 热控 DRS (`FtMobileThermalResolutionScaler`) + UE5 风格 GAS 技能标签 (`FtGameplayAbilityAndTagSystem`) + 商业多槽 CRC32/.bak 影子回滚与迁移 (`FtSaveGameSlotManager`) + Content Drawer 6 类缩略图缓存 (`FtAssetThumbnailBakeCache`) 与 GAS/存档调试面板 (`FtGasAndSaveInspectorPanel`) |

---

## 二、决策 #180（`FTEngine v0.29.0.0` · 当前在建 · 三路并行）

**核心目标**：落地 **100K+ GPU 实例化植被风场与角色拨草交互系统** ∥ **分支对话与 DAG 任务流引擎 + 零依赖多语言本地化表 (`i18n`)** ∥ **统一 `FtPanelFrame` 任务对话与多语言实时调试面板 (`FtQuestAndLocalizationPanel`) 与 `docs/plan/` 同步至 `v0.29.0.0`**。

| 并行通道 | 负责域 | 核心交付物与技术指标 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **Wave 1A · 实例化植被风场与角色拨草** | `foundation/foliage/` | `FtInstancedFoliageAndWindSystem.js` + `FtFoliageWindShaders.js`（100K+ 株扁平 SoA、视锥+距离密度渐变防 pop-in、阵风波阵面 `gustWave` + 8 动态角色拨草压弯球体，WGSL/GLSL 同源误差 `< 1e-4`） | `audit:shaders` 双栈编译 PASS、`<=8` StorageBuffer、4 轮 `+0/+0` |
| **Wave 1B · 分支对话 DAG 任务流与 i18n 表** | `gameplay/` `core/` | ① `FtQuestAndDialogueGraph.js`（`ft.gameplay.quest-dialogue-snapshot/v1` DAG 前置条件、子目标推进、条件对话分支、`captureState/restoreState`）；<br>② `FtLocalizationTable.js`（`ft.core.localization-snapshot/v1` `zh-CN/en-US/ja-JP` 热切广播、回退链与缺失键审计） | DAG 推进与存档往返精确、三语热切与缺失键回退全通、4 轮 `+0/+0` |
| **Wave 1C · 任务对话与多语言调试面板及文档同步** | `editor/` `docs/plan/` | ① `FtQuestAndLocalizationPanel.js (<=320L)`：`FtPanelFrame` 双签（DAG 任务节点+子目标推进+分支对话演练 & `zh-CN/en-US/ja-JP` 热切+缺失键高亮+搜索）；<br>② 同步 `docs/plan/` 与 `docs-manifest.json` 至 `v0.29.0.0` | 0 `.innerHTML` / 0 旧深蓝 / 0 Emoji、4 轮 `+0/+0`、`docs:check` 0 孤儿 0 死链 0 盘符 |
| **Wave 2 · 红军双 MP4 终验与封版** | `package.json` `index.js`<br>双 MP4 实机终验 | 根导出收口、实录 **100K 植被风场+角色拨草 MP4** 与 **DAG 任务对话+三语热切 MP4** → 封版 `FTEngine v0.29.0.0` | 全量门禁 + 双 MP4 亲审 100% PASS |

---

## 三、后续已排期波次（决策 #181 · 2027 `v0.30.0.0` 大收敛）

| 波次与版本 | 三路并行核心目标 |
| :--- | :--- |
| **决策 #181（`v0.30.0.0`）** | 渲染/环境与特效统一桥接收敛 ∥ 玩法/存档/任务/GAS 完整闭环收敛 ∥ `v1100` `FTEditor 3.0` 旗舰工作台全量挂接（PIE / Timeline Clip 边缘修剪 / Prefab 舞台 / GAS 存档 / 任务多语言面板）+ `docs/plan/` 同步至 `v0.30.0.0` |
