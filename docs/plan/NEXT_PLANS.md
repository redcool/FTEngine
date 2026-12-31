# `FTEngine` 当前在建与下一阶段细节计划（决策 #171 ~ #181）

> **更新时间**：2027-01-01 ｜ **当前基线**：`FTEngine v0.29.0.0`（`bfd420f`，决策 #171 ~ #180 全部已封版归档）  
> **阅读指引**：本文件记录 **2027 元旦大收敛收官波（决策 #181 `FTEngine v0.30.0.0` · 当前在建）** 及 2027 商业化演进路线；每波均采用 `--max-conc 3` 零冲突三路并行 + Wave 2 红军双支 `1440×810` H.264 MP4 录屏终验。  
> **关联文档**：[计划中枢导航](./README.md) ｜ [14 域全景路线图](./ROADMAP.md) ｜ [已完成里程碑归档](./COMPLETED_MILESTONES.md) ｜ [跨 3D 框架抽象层手册](../architecture/FtWeb3dBackendAdapter_跨Web3D框架抽象层设计手册.md)

---

## 一、决策 #171 ~ #180（`v0.20.1.0 → v0.29.0.0` · 全部已封版归档）

以下 10 个连续大版本均已全三路零冲突完工、通过红军双支 MP4 录屏实操终验并净推封版，完整代码符号与实机基线详见 [已完成里程碑归档](./COMPLETED_MILESTONES.md)：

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
| **决策 #180（`FTEngine v0.29.0.0` · 已封版归档）** | `bfd420f` | 100K+ GPU 实例化植被风场与角色拨草 (`FtInstancedFoliageAndWindSystem` · WGSL/GLSL 同源) + 分支对话与 DAG 任务流引擎 (`FtQuestAndDialogueGraph`) + 零依赖三语多语言表 (`FtLocalizationTable`) + 任务对话与多语言调试面板 (`FtQuestAndLocalizationPanel`) |

---

## 二、决策 #181（`FTEngine v0.30.0.0` · 2027 元旦大收敛 · 当前在建 · 三路并行）

**核心目标**：消灭孤岛模块与历史技术债，完成 **图形渲染五域合流桥 + `rendering/` 去 Three 持续清扫** ∥ **`v1170` 全 14 域玩法闭环（GAS/容灾存档/对话任务/三语热切）** ∥ **`v1100` `FTEditor 3.0` 旗舰工作台全量挂接（`FtEditorV030WorkbenchKit` + Timeline Clip 边缘拖拽修剪 + `docs/plan/` 同步至 `v0.30.0.0`）**。

| 并行通道 | 负责域 | 核心交付物与技术指标 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **Wave 1A · 渲染与环境 FX 五域合流桥** | `rendering/parity/` `rendering/` | ① `FtEnvironmentAndFxRenderBridge.js`：统一调度 GPU 粒子 / 延迟贴花 / 透明折射 / 4-Splat 地形 / 100K 植被风场与 60Hz 热控 DRS，WebGPU & WebGL2 同口径步进；<br>② 依托 `npm run audit:three` 持续清扫 `rendering/` 剩余高频裸 `THREE.*` | `<=8` StorageBuffer、稳态 `0 BindGroup/帧`、`audit:three` 锁定新低、4 轮 `+0/+0` |
| **Wave 1B · `v1170` 全 14 域玩法大合流** | `examples/v1170-full-engine-showcase/` | 将 `FtGameplayAbilityAndTagSystem`、`FtSaveGameSlotManager`、`FtQuestAndDialogueGraph`、`FtLocalizationTable` 全面串联入 `V1170FullEngineGameplayKernel`，补齐 `captureStateSnapshot / restoreStateSnapshot` 保 PIE `Stop` 100% 无损回滚 | 14 域闭环（对话→技能→声学警戒→坏档影子修复→三语热切→PIE 回滚）+ 4 轮 `+0/+0` |
| **Wave 1C · `v1100` 旗舰工作台全量挂接与计划中枢同步** | `editor/` `examples/v1100*` `docs/plan/` | ① `FtTimelineSequencerPanel.js` 补齐 Clip 左右边缘拖拽修剪（`[0, duration]` 边界与 `>= 0.2s` 最小保护 + 锁轨防护）；<br>② 新建 `FtEditorV030WorkbenchKit.js (<=260L)` 将 PIE 顶栏胶囊 / Timeline / Prefab 舞台 / GAS 存档 / 任务多语言挂入 `v1100` 与固定 6 组 37 项 FT 菜单；<br>③ 同步 `docs/plan/` 与 `docs-manifest.json` 至 `v0.30.0.0` | `v0920 === v1000 === v1100` 菜单一致、0 `.innerHTML` / 0 旧深蓝 / 0 Emoji、`docs:check` 0 死链 0 孤儿、4 轮 `+0/+0` |
| **Wave 2 · 红军双 MP4 终验与 `v0.30.0.0` 封版** | `package.json` `index.js`<br>双 MP4 实机终验 | 根导出收口，实录 **`v1100` 旗舰工作台全链路 MP4** 与 **`v1170` 14 域双后端大合流 MP4** → 全 10 项门禁全绿封版 **`FTEngine v0.30.0.0`** | 全套门禁 + 双 MP4 亲审 100% PASS |

---

## 三、2027 商业化演进展望（`v0.31.0.0+` 备选池）

| 演进方向 | 核心能力设想 |
| :--- | :--- |
| **引擎真机资产管线与 DCC 互通** | `glTF 2.0 / KTX2 / .ftvm` 一键拖拽导入向导、离线光照探针批烘焙与缩略图缓存持久化 |
| **AI 协同关卡编辑器 2.0** | `MCP` 工具直连 Prefab 舞台、Timeline 序列轨、GAS 技能表与任务对话图的自然语言端到端编排 |
| **跨项目商业实装验证** | 以 `FTEngine v0.30.0.0` 为基座反哺全工作室 WebGPU / 移动端项目，持续沉淀真实战场性能指标 |
