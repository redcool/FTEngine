# `FTEngine` 当前在建与下一阶段细节计划（决策 #171 ~ #175 与远期池）

> **更新时间**：2026-12-31 ｜ **当前基线**：`FTEngine v0.23.0.0`（`a4af08d`，决策 #171 ~ #174 全部封版归档）  
> **阅读指引**：本文件记录当前在建（决策 #175 跨 Web 3D 框架抽象层）与已拍板排队的演进计划；每波均采用 `--max-conc 3` 零冲突三路并行 + Wave 2 红军双支 `1440×810` H.264 MP4 录屏终验。  
> **关联文档**：[计划中枢导航](./README.md) ｜ [14 域全景路线图](./ROADMAP.md) ｜ [已完成里程碑归档](./COMPLETED_MILESTONES.md) ｜ [跨 3D 框架抽象层手册](../architecture/FtWeb3dBackendAdapter_跨Web3D框架抽象层设计手册.md)

---

## 一、决策 #171 ~ #174（`v0.20.1.0 → v0.23.0.0` · 全部已封版归档）

以下 4 个连续大版本均已全三路零冲突完工、通过红军双支 MP4 录屏实操终验并净推封版，完整代码符号与实机基线详见 [已完成里程碑归档](./COMPLETED_MILESTONES.md)：

| 决策与版本 | Commit | 封版交付摘要 |
| :--- | :---: | :--- |
| **决策 #171（`FTEngine v0.20.1.0` · 已封版归档）** | `ef42681` | 基础阴影方案封顶（WebGPU 4K/2K 自适应 + Scissored 动静分离双缓存 + WebGL2 1 级联 CSM/8 切片）+ KCC / 异步物理步进 + 4 手柄/输入缓冲 + `docs/plan/` 计划中枢 |
| **决策 #172（`FTEngine v0.21.0.0` · 已封版归档）** | `f9bf6f1` | UE5 风格 `16K²` 虚拟阴影图 **VSM**（稀疏物理页池 LRU + 动静页缓存 + `Atlas ↔ VSM` 热切换）+ 1D/2D `BlendTree` / `BoneMask` / `AnimNotify` / `RootMotion` + 零依赖离线帮助文档站点生成器 |
| **决策 #173（`FTEngine v0.22.0.0` · 已封版归档）** | `078af57` | `1,000+` 智能体 AI 群集 ORCA/Worker 批调度与声学遮挡听觉感知桥接 + WebSocket/WebRTC/Loopback 双模传输与 CSP 预测回滚联机 + 统一 `FtPanelFrame` AI/动画与网络诊断面板 |
| **决策 #174（`FTEngine v0.23.0.0` · 已封版归档）** | `a4af08d` | 大世界 **World Partition** 64 区块流式装卸（直连 `async-loader` + IndexedDB + 原点漂移）+ `FtZeroGcObjectPool` + 游戏内运行时轻量 UI 套件（500 血条 Canvas 批绘 + 手柄 2D 空间焦点导航）+ Chrome Trace 火焰图导出与 5 平台发包预算体检 |

---

## 二、决策 #175（`FTEngine v0.24.0.0` · 当前在建 · 三路并行）

**核心目标**：建设 L1 跨 Web 3D 框架抽象层 `FTEngine/backend-adapter/`，彻底隔离 `Three.js` 跨版本升级风险（`r155 ~ r185+`）并保留未来可插拔替换 `Babylon.js / PlayCanvas / 自研 WebGPU` 的能力，同时首批清零上层业务域高频裸 `THREE.*` 直调并建立只减不增零泄漏守门。

| 并行通道 | 负责域 | 核心交付物与技术指标 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **Wave 1A · 跨 3D 驱动底座与守门** | `backend-adapter/**`<br>`tools/audit-three-usage.mjs` | ① `FtWeb3dBackendContract.js`（`ft.web3d.backend/v1` 21 方法 + 12 数学构造器 + `capabilities()` 校验）；<br>② `FtWeb3dBackendRegistry.js`（零全局污染注册表 + `createBackendAdapter`）；<br>③ Driver #1 `three-driver/`（`FtThreeCompatShim` 覆盖 `r155~r185+` + `FtThreeBackendDriver`）与 Driver #2 `FtMockWeb3dDriver`（纯 JS + `getResourceLedger` `+0/+0`）；<br>④ 只减不增零泄漏守门 `audit-three-usage.mjs` + `three-usage-baseline.json` | 零静态 `import 'three'`；Mock 驱动 4 轮创建/销毁 `active === 0`；守门脚本阻断任何新增泄漏 |
| **Wave 1B · 核心/物理/动画/大世界首批解耦** | `core/*` `physics/*`<br>`animation/*` `world/*` | 将 `core / physics / animation / world` 首批高频裸 `THREE.*` 收口至 `IFtWeb3dBackendDriver`（100% 兼容旧 `deps.THREE`），并通过 Mock 驱动验证脱离 Three.js 独立运行 | 裸 `THREE.*` 严格净减；零破坏既有全部单测 |
| **Wave 1C · `editor / ui` 首批解耦与架构手册** | `editor/*` `ui/*`<br>`docs/**` | ① `ui/FtUiBackendBridge.js` 解耦 `SdfTextRenderer` / `SplitScreenViewportManager` / `FtUiCompressedTextureLoader`（0 依赖 `editor/`）；<br>② `editor/FtEditorBackendBridge.js` 解耦 7 个高频编辑器模块（相机/拾取/Gizmo 桥/MCP/撤销聚焦/碰撞线框，保 0 `.innerHTML` / 0 旧深蓝 / `--release 0 B`）；<br>③ 沉淀《[跨 Web 3D 框架抽象层设计手册](../architecture/FtWeb3dBackendAdapter_跨Web3D框架抽象层设计手册.md)》并同步 `docs-manifest.json`（49/49）与 `docs/plan/` | `audit-three-usage` 清零 8 份迁移文件；`build-help-docs.mjs --check` 0 死链 0 孤儿 0 盘符 |
| **Wave 2 · 红军集成与终验** | `package.json` `index.js`<br>全仓门禁与录屏 | 挂入 `npm run audit:three` 与根桶导出、收紧 `three-usage-baseline.json`、`--release` 核验保留 `backend-adapter/` & `ui/` 且 `0 B` 剥离 `editor/` & `docs/`、双支 `1440×810` MP4 录屏终验 → 封版 `v0.24.0.0` | 全量单测 + 渲染/着色器/Demo/Three 审计 + 双 MP4 100% PASS |

---

## 三、下一阶段与远期演进池（`v0.25+` 候选）

| 演进方向 | 核心价值与前置条件 |
| :--- | :--- |
| **跨 3D 框架二期全量收敛（`editor/` 残余 + `rendering/`）** | 收敛 `editor/AiDebugGizmosOverlay.js` / `ThreeTransformGizmoOverlay.js` 至 `0` 裸 `THREE.*`，并按管线节点推进 `rendering/` 适配与备选 Web3D 驱动 PoC |
| **完整单关示范游戏全栈验证** | 用真实可玩单关（含地形、建筑、主角动作、群怪 AI、3D 音频、运行时 UI、发包）反向压测全 14 域联调体验 |
| **WebGPU Mesh Shader / Bindless 全量推广** | 待主流浏览器稳定开放 `mesh_shader` 与非统一贴图数组后，进一步简化 VirtualMesh 软光栅路径并突破单帧几何上限 |
| **移动端中低端真机 60Hz 功耗基线** | 基于 Android Adreno / Mali 与 iOS Metal WebGPU/WebGL2 真机实测，固化中低端 60Hz 热节流、半分辨后效与显存上限档位表 |
| **离线资产管线自动化与预览缩略图烘焙** | 打通 Blender / Houdini → `.ftvm` + `.ktx2` + `.collider.json` + 编辑器 `Content Drawer` 缩略图一键批处理流水线 |
