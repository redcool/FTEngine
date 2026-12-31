# `FTEngine` 当前在建与下一阶段细节计划（决策 #171 ~ #179）

> **更新时间**：2026-12-31 ｜ **当前基线**：`FTEngine v0.25.0.0`（`c6d4249`，决策 #171 ~ #176 全部封版归档）  
> **阅读指引**：本文件记录当前在建（决策 #177）与自主领队滚动补排波（#178 ~ #179）的细节计划；每波均采用 `--max-conc 3` 零冲突三路并行 + Wave 2 红军双支 `1440×810` H.264 MP4 录屏终验。  
> **关联文档**：[计划中枢导航](./README.md) ｜ [14 域全景路线图](./ROADMAP.md) ｜ [已完成里程碑归档](./COMPLETED_MILESTONES.md) ｜ [跨 3D 框架抽象层手册](../architecture/FtWeb3dBackendAdapter_跨Web3D框架抽象层设计手册.md)

---

## 一、决策 #171 ~ #176（`v0.20.1.0 → v0.25.0.0` · 全部已封版归档）

以下 6 个连续大版本均已全三路零冲突完工、通过红军双支 MP4 录屏实操终验并净推封版，完整代码符号与实机基线详见 [已完成里程碑归档](./COMPLETED_MILESTONES.md)：

| 决策与版本 | Commit | 封版交付摘要 |
| :--- | :---: | :--- |
| **决策 #171（`FTEngine v0.20.1.0` · 已封版归档）** | `ef42681` | 基础阴影方案封顶（WebGPU 4K/2K 自适应 + Scissored 动静分离双缓存 + WebGL2 1 级联 CSM/8 切片）+ KCC / 异步物理步进 + 4 手柄/输入缓冲 + `docs/plan/` 计划中枢 |
| **决策 #172（`FTEngine v0.21.0.0` · 已封版归档）** | `f9bf6f1` | UE5 风格 `16K²` 虚拟阴影图 **VSM**（稀疏物理页池 LRU + 动静页缓存 + `Atlas ↔ VSM` 热切换）+ 1D/2D `BlendTree` / `BoneMask` / `AnimNotify` / `RootMotion` + 零依赖离线帮助文档站点生成器 |
| **决策 #173（`FTEngine v0.22.0.0` · 已封版归档）** | `078af57` | `1,000+` 智能体 AI 群集 ORCA/Worker 批调度与声学遮挡听觉感知桥接 + WebSocket/WebRTC/Loopback 双模传输与 CSP 预测回滚联机 + 统一 `FtPanelFrame` AI/动画与网络诊断面板 |
| **决策 #174（`FTEngine v0.23.0.0` · 已封版归档）** | `a4af08d` | 大世界 **World Partition** 64 区块流式装卸（直连 `async-loader` + IndexedDB + 原点漂移）+ `FtZeroGcObjectPool` + 游戏内运行时轻量 UI 套件（500 血条 Canvas 批绘 + 手柄 2D 空间焦点导航）+ Chrome Trace 火焰图导出与 5 平台发包预算体检 |
| **决策 #175（`FTEngine v0.24.0.0` · 已封版归档）** | `9fb377f` | L1 跨 Web 3D 框架统一抽象层 `backend-adapter/`（`IFtWeb3dBackendDriver` + Three `r155~r185+` 兼容驱动 + 零依赖 Mock 驱动）+ `npm run audit:three` 只减不增守门 + 6 域首批去裸 `THREE.*` 解耦与双后端 MP4 终验 |
| **决策 #176（`FTEngine v0.25.0.0` · 已封版归档）** | `c6d4249` | Niagara 风格 16K GPU 粒子 (`FtGpuVfxGraph`) + 256 OBB 延迟贴花 (`FtDeferredDecalSystem`) + 32×32 物理碰撞矩阵/8 类物理材质声学联动与局部布娃娃融合 + 3 层嵌套 Prefab 隔离舞台 (`FtPrefabStageEditorPanel` / `FtPrefabOverrideDiffModel`) 与天青覆写对比 |

---

## 二、决策 #177（`FTEngine v0.26.0.0` · 当前在建 · 三路并行）

**核心目标**：落地 **屏幕空间透明折射与纹理流式 Mipmap 显存硬预算** ∥ **Unity Timeline / UE Sequencer 5 轨导演编排引擎** ∥ **真 Play-In-Editor (PIE) 无损回滚沙箱与宋韵敦煌底部 Timeline 多轨编辑器面板**。

| 并行通道 | 负责域 | 核心交付物与技术指标 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **Wave 1A · 透明折射与 Mipmap 显存预算** | `foundation/pbr-core/`<br>`foundation/streaming/` | ① `FtTranslucencyRefractionWgsl.js`（IOR 折射 + 色散 + 深度防前景穿帮 + WBOIT 与 3D Clustered 光表融合，WGSL/GLSL 同源）；<br>② `FtTextureMipmapBudgeter.js`（显存硬预算永不 OOM，近景 Hero 保 Mip 0，远景平滑降级） | 着色器真编译 PASS、显存预算严格封顶零 OOM |
| **Wave 1B · 5 轨过场与技能编排引擎** | `world/sequencer/` | ① `FtSequencerSchema.js`（`ft.sequencer.sequence/v1` 5 轨：`camera / animation / audio / property / event` JSON 往返）；<br>② `FtSequencerPlayer.js`（任意反拖 Scrubbing 精确幂等求值 + 区间事件 0 漏发 + `getSequencerDebugSnapshot()` 只读调试快照） | 5 轨协同播放、反复 Scrubbing 逐比特幂等、循环回绕 0 漏发事件 |
| **Wave 1C · 真 PIE 沙箱与底部 Timeline 面板** | `editor/` `docs/plan/` | ① `FtPlayInEditorSandbox.js (<=240L)`：`EDITING → PLAYING ↔ PAUSED → EDITING` 原子深快照与 Stop 100% 逐字段无损回滚 + 单帧 `stepFrame()` + 4 轮 `+0/+0`；<br>② `FtTimelineSequencerPanel.js (<=300L)`：`FtPanelFrame` 32px 窗头 + 传输栏 (`0.5×/1×/2×` + 时间码) + 5 轨头 (静音/锁定) + 可拖拽朱砂播放头 Scrubbing + Clip/关键帧 + 直连 `FtSequencerPlayer` + 4 轮 `+0/+0` | 4 轮 `Play→破坏→Stop` 100% 逐字段还原、0 `.innerHTML` / 0 旧深蓝 / 0 Emoji、`docs:check` 全绿 |
| **Wave 2 · 红军集成与终验** | `package.json` `index.js`<br>双 MP4 实机终验 | 根桶导出收口、双支 `1440×810` MP4 录屏终验（透明折射+Mipmap 预算 & PIE 破坏回滚+Timeline 5 轨拖拽 Scrubbing）→ 封版 `v0.26.0.0` | 全量门禁 + 双 MP4 亲审 100% PASS |

---

## 三、后续已排期波次（决策 #178 ~ #179）

| 波次与版本 | 三路并行核心目标 |
| :--- | :--- |
| **决策 #178（`v0.27.0.0`）** | `rendering/` 残余 `THREE.*` 收尾与 WebGPU vs WebGL2 同场景双轨基准描述器 ∥ `v1170` 商业单关全栈示范引擎内核（14 域实战合流验证 `R6 [BATTLE_TESTED]`）∥ `v1170` 全栈示范台宋韵外壳（双后端一键切换 + PIE + Timeline + 火焰图导出） |
| **决策 #179（`v0.28.0.0`）** | 高度场四通道 Splat 地形运行期系统 (`FtTerrainClipmapAndSplatSystem`) + 移动端 60Hz 热控动态分辨率调度器 ∥ UE5 风格 GAS 技能/标签系统 (`FtGameplayAbilityAndTagSystem`) + 商业多槽存档与版本迁移 ∥ Content Drawer 缩略图缓存 (`FtAssetThumbnailBakeCache`) 与 GAS/存档调试面板 |
