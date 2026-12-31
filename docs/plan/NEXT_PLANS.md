# `FTEngine` 当前在建与下一阶段细节计划（决策 #171 ~ #180）

> **更新时间**：2027-01-01 ｜ **当前基线**：`FTEngine v0.26.0.0`（`39807cf`，决策 #171 ~ #177 全部已封版归档）  
> **阅读指引**：本文件记录当前在建（决策 #178 `v0.27.0.0`）与自主领队滚动补排波（#179 ~ #180）的细节计划；每波均采用 `--max-conc 3` 零冲突三路并行 + Wave 2 红军双支 `1440×810` H.264 MP4 录屏终验。  
> **关联文档**：[计划中枢导航](./README.md) ｜ [14 域全景路线图](./ROADMAP.md) ｜ [已完成里程碑归档](./COMPLETED_MILESTONES.md) ｜ [跨 3D 框架抽象层手册](../architecture/FtWeb3dBackendAdapter_跨Web3D框架抽象层设计手册.md)

---

## 一、决策 #171 ~ #177（`v0.20.1.0 → v0.26.0.0` · 全部已封版归档）

以下 7 个连续大版本均已全三路零冲突完工、通过红军双支 MP4 录屏实操终验并净推封版，完整代码符号与实机基线详见 [已完成里程碑归档](./COMPLETED_MILESTONES.md)：

| 决策与版本 | Commit | 封版交付摘要 |
| :--- | :---: | :--- |
| **决策 #171（`FTEngine v0.20.1.0` · 已封版归档）** | `ef42681` | 基础阴影方案封顶（WebGPU 4K/2K 自适应 + Scissored 动静分离双缓存 + WebGL2 1 级联 CSM/8 切片）+ KCC / 异步物理步进 + 4 手柄/输入缓冲 + `docs/plan/` 计划中枢 |
| **决策 #172（`FTEngine v0.21.0.0` · 已封版归档）** | `f9bf6f1` | UE5 风格 `16K²` 虚拟阴影图 **VSM**（稀疏物理页池 LRU + 动静页缓存 + `Atlas ↔ VSM` 热切换）+ 1D/2D `BlendTree` / `BoneMask` / `AnimNotify` / `RootMotion` + 零依赖离线帮助文档站点生成器 |
| **决策 #173（`FTEngine v0.22.0.0` · 已封版归档）** | `078af57` | `1,000+` 智能体 AI 群集 ORCA/Worker 批调度与声学遮挡听觉感知桥接 + WebSocket/WebRTC/Loopback 双模传输与 CSP 预测回滚联机 + 统一 `FtPanelFrame` AI/动画与网络诊断面板 |
| **决策 #174（`FTEngine v0.23.0.0` · 已封版归档）** | `a4af08d` | 大世界 **World Partition** 64 区块流式装卸（直连 `async-loader` + IndexedDB + 原点漂移）+ `FtZeroGcObjectPool` + 游戏内运行时轻量 UI 套件（500 血条 Canvas 批绘 + 手柄 2D 空间焦点导航）+ Chrome Trace 火焰图导出与 5 平台发包预算体检 |
| **决策 #175（`FTEngine v0.24.0.0` · 已封版归档）** | `9fb377f` | L1 跨 Web 3D 框架统一抽象层 `backend-adapter/`（`IFtWeb3dBackendDriver` + Three `r155~r185+` 兼容驱动 + 零依赖 Mock 驱动）+ `npm run audit:three` 只减不增守门 + 6 域首批去裸 `THREE.*` 解耦与双后端 MP4 终验 |
| **决策 #176（`FTEngine v0.25.0.0` · 已封版归档）** | `c6d4249` | Niagara 风格 16K GPU 粒子 (`FtGpuVfxGraph`) + 256 OBB 延迟贴花 (`FtDeferredDecalSystem`) + 32×32 物理碰撞矩阵/8 类物理材质声学联动与局部布娃娃融合 + 3 层嵌套 Prefab 隔离舞台 (`FtPrefabStageEditorPanel` / `FtPrefabOverrideDiffModel`) 与天青覆写对比 |
| **决策 #177（`FTEngine v0.26.0.0` · 已封版归档）** | `39807cf` | 屏幕空间透明折射 + WBOIT 受光 (`FtTranslucencyRefractionWgsl`) + 纹理流式 Mipmap 显存硬预算 (`FtTextureMipmapBudgeter`) + 5 轨过场技能编排引擎 (`world/sequencer/` · `FtSequencerPlayer`) + 真 PIE 事务沙箱无损回滚 (`FtPlayInEditorSandbox`) 与宋韵底部 Timeline 多轨面板 (`FtTimelineSequencerPanel`) |

---

## 二、决策 #178（`FTEngine v0.27.0.0` · 当前在建 · 三路并行）

**核心目标**：落地 **`rendering/` 残余裸 `THREE.*` 解耦收尾与同场景双后端对比基准描述器** ∥ **14 域全栈商业单关示范玩法内核（`R6 [BATTLE_TESTED]` 实战合流验证）** ∥ **`v1170` 全栈示范台宋韵外壳（双后端同场景切换 + PIE 无损回滚 + 底部 Timeline + Chrome Trace 火焰图导出）与 `docs/plan/` 全量同步至 `v0.27.0.0`**。

| 并行通道 | 负责域 | 核心交付物与技术指标 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **Wave 1A · 跨后端同场景基准与去 Three 收尾** | `rendering/*`<br>`rendering/parity/` | ① 清扫 `rendering/pbr / shadows / pipeline / common` 残余裸 `THREE.*` 压低 `audit:three` 基线；<br>② 新建 `FtDualBackendParityScene.js`（`ft.parity.dual-backend-scene/v1` 唯一同场景蓝图：3 机位 + 4 光源 + 400+ 实例柱阵、`validateParitySceneEquivalence` 防不同场景作弊） | 同场景强校验拦截差异、`audit:three` 只减不增、Mock/Three 双通 `+0/+0` |
| **Wave 1B · 14 域商业单关全栈示范玩法内核** | `examples/v1170-full-engine-showcase/` | `V1170FullEngineGameplayKernel.js`（`ft.showcase.v1170-state/v1` 无 DOM/Three 纯核，打通 KCC + BlendTree + 32×32 物理材质声学 + 千人 AI 穿墙警戒 + World Partition + 对象池 + Sequencer，提供 `captureStateSnapshot / restoreStateSnapshot` 供 PIE 100% 无损回滚） | Node 180 帧全栈压测全绿、PIE 破坏回滚逐字段一致、4 轮 `+0/+0` |
| **Wave 1C · `v1170` 宋韵外壳与文档同步** | `examples/v1170-full-engine-showcase.html`<br>`V1170ShowcaseUiShell.js` `docs/plan/` | ① `v1170-full-engine-showcase.html` + `V1170ShowcaseUiShell.js (<=320L)`：WebGPU↔WebGL2 同场景一键切换条、PIE 沙箱传输条、底部可折叠 Timeline、一键导出 Chrome Trace 火焰图 + Top-5 热点条、运行期轻量 HUD 三件套与宋韵三主题（`0 px²` 重叠）；<br>② 全量同步 `docs/plan/` 与 `docs-manifest.json` 至 `v0.27.0.0` | 0 `.innerHTML` / 0 Emoji / 0 旧深蓝、4 轮 `+0/+0`、`docs:check` 0 孤儿 0 死链 0 盘符 |
| **Wave 2 · 红军双 MP4 终验与封版** | `examples/showcase*` `index.js`<br>`three-usage-baseline.json` | 登记 `v1170` 登台、锁定 `audit:three` 新低水位、实录 **同场景 WebGPU vs WebGL2 A/B MP4** 与 **`v1170` 全栈 PIE+火焰图 MP4** → 封版 `FTEngine v0.27.0.0` | 10 项全仓门禁 + 双 MP4 亲审 100% PASS |

---

## 三、后续已排期波次（决策 #179 ~ #180）

| 波次与版本 | 三路并行核心目标 |
| :--- | :--- |
| **决策 #179（`v0.28.0.0`）** | 高度场四通道 Splat 地形运行期系统 (`FtTerrainClipmapAndSplatSystem`) + 移动端 60Hz 热控动态分辨率调度器 ∥ UE5 风格 GAS 技能/标签系统 (`FtGameplayAbilityAndTagSystem`) + 商业多槽存档与版本迁移 ∥ Content Drawer 缩略图缓存 (`FtAssetThumbnailBakeCache`) 与 GAS/存档调试面板 |
| **决策 #180（`v0.29.0.0`）** | 统一任务与对话 DAG 运行时 + 多语言热切换 (`zh-CN / en-US / ja-JP`) ∥ 渲染/运行时性能剖析器闭环 ∥ 统一 `FtPanelFrame` 任务对话与多语言调试面板 (`FtQuestAndLocalizationPanel`) |
