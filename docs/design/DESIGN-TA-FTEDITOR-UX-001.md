# DESIGN-TA-FTEDITOR-UX-001 · FTEditor 与演示页面体系整体重构设计、加载流程与「数据交集」契约总案

- **文档编号**：`DESIGN-TA-FTEDITOR-UX-001` | **版本**：`v1.1`（决策 #150 + 决策 #151 宋韵敦煌色盘定调与双轨交付规范）
- **核心标杆**：**Unity 6**（组件/场景/运行态/Build Profiles 高效心智）× **Unreal Engine 5**（极简暗色 Slate / 视口内嵌栏 / `Content Drawer` / 强过滤 `Details`）× **宋韵敦煌「玄墨天青」中低饱和护眼暗色体系**（辅以 `Studio Slate` 经典暗蓝备选切换，保留 WebAG 同款 10px 圆角滚动条）
- **协作铁律（以数据为交集 · 双轨交付）**：
  1. `TechArt` 负责顶层视觉、交互体验、加载流与编辑器/展示壳前端；`FTEngineMaster` 负责 `foundation/*` 底层架构、渲染管线与核心数据真源；二者唯一交集为标准 JSON Schema / State Snapshot / Transaction Bus。严守 **0 动态 `.innerHTML`**、**`0 px²` 重叠** 与 **`--release 0 B` 物理剥离**。
  2. **双轨交付永久铁律（给 Agent 看 JSON 契约，给人类看高清视觉演示图）**：凡涉及视觉/界面/交互重构立项前，须同步交付 `1920×1080` 高清视觉展板与单文件离线可点原型（仅存 `tmp/` 严禁入 Git）并经人类主理人看图拍板后再动业务代码。本案视觉审定件位于 `FTEngine/tmp/d151-song-dunhuang-ux-preview/`：
     - 可交互离线原型页：`fteditor-song-dunhuang-preview.html`（嵌入真实 `v0920` 3D 峡谷背景，支持双主题一键切换、`Play` 态、`Ctrl+Space` 抽屉、`Ctrl+K` 命令、`Modified Only` 与 5 阶段加载流模拟）；
     - 3 张 `1920×1080` 高清演示展板：`01_fteditor_song_dunhuang_workbench.png`、`02_showcase_loadingflow_and_drawer.png`、`03_palette_tokens_and_ab_compare.png`。

---

## 一、[C1] 现状双面诊断与历史债收敛清单

### 1.1 真实源码摸底基线（2026-12-30）
- **体系 A（`FTEditor`）**：`FTEngine/editor/` 已膨胀至 **94 个文件 / 23,450 行**（含 `viewport/` 4 文件、`workbench/` 3 文件），另有独立目录 `build-deploy/`（4 文件/706L）与 `remote-debugger/`（5 文件/1,028L）。
- **体系 B（`Showcase`）**：`FTEngine/examples/` 共 **88 个 `.html`**，其中 `showcase-catalog.js` 收录 8 大域 **36 个**主力模块（注释仍停留在旧版 `v0.10.6.0 / 30 个`），`examples/common/` 7 文件组成 `FtShowcaseHost` 底座；主力页 `v0920` 达 **4,104L**、`v1000` 达 **1,207L**。

### 1.2 Top 6 架构与体验痛点
1. **编辑器四重轮子并存**：3 套大纲（`SceneGraphOutlinerPanel` / `FtSceneOutlinerPanel` / `FtHierarchyTreePanel`）、4+ 套 Inspector（`ObjectInspectorPanel` / `FtInspectorPanel` / `FtSchemaInspectorPanel` / `FtConfigEditorPanel` + 11 个散落专有面板）、2 套右键菜单（`EditorContextMenu` vs `FtContextMenu`，`v0920` 甚至双引）、4 套工作台壳（`FtEditorWorkbench` / `createUnityEditorWorkspace` / `v0920` 手工拼装 / `v1100` 三栏壳）。
2. **视觉 Tokens 割裂、Z-Index 失控与安全历史债**：色彩在青色 `#38bdf8` 与 WebAG 蓝 `#4b77f5` 间混用；`z-index` 无分层契约（`30 / 36 / 1180~1220 / 1645 / 9980~9999 / 13500 / 19200 / 20000 / 22000 / 23000` 各自叠加）；菜单/按钮大量用 Emoji 充当结构图标（违反 `ui-ux-pro-max` `no-emoji-icons` 规范）；10 个早期老面板（`Story/DayTime/Weather/Audio/Vfx/AiNav/AnimTimeline/WorldTools` 等）仍残留模板 `.innerHTML`。
3. **快捷键肌肉记忆冲突**：`v0920` 用 `1/2/3/L` 控 Gizmo、`O/I/F8/F10` 开浮窗，而 `v1100` / `createUnityEditorWorkspace` 用 `Q/W/E/R/X`，缺乏统一命令路由与 `Ctrl+K` 发现入口。
4. **全站缺失统一加载体验流**：冷启动与场景切换普遍黑闪或简陋文字遮罩（`v0920` 以 `.innerHTML` 写 `#loading`），无 `<100ms` 骨架屏、无 WebGPU→WebGL2 温和降级提示、无 PSO 预热真实进度与 GPU Lost / 404 自助恢复。
5. **Showcase 目录贫血与错误反向耦合**：`showcase.html` 为复用 2 个工具函数整桶导入 `editor/index.js`（75+ 导出）拖累冷启动，且存在版本硬编码与死跳链（总览按钮 `data-jump="build-deploy-and-remote-debugger"` 与目录 `id="build-deploy-remote-debugger"` 不匹配）；目录仅含 7 个文案字段，缺画质/相机/参数绑定/编辑器兼容声明。
6. **数据交集尚未收口**：`FtComponentSchema`（缺 UI 控件提示与条件显隐）、`FtConfigRegistry`（6 域扁平配置）、`FtSceneOutlinerPanel`（7 类手工回调快照）格式分裂，UI 层耦合渲染器回调而非纯消费契约。

### 1.3 模块去重收敛与共享边界表（94 文件 → 目标 ~48 文件，收敛 49%）

| 能力域 | 现状冗余模块（实盘） | 收敛目标（单一真源） | 处置策略（保留 / 降级兼容 / 清理） |
| :--- | :--- | :--- | :--- |
| **共享 UI 底座** | 分散于 `FtEditorTheme`、`examples/common/*` 与各页 `<style>` | `editor/ui-core/`（`FtUiTokens.js` + `FtIconRegistry.js` + `FtLoadingFlowOverlay.js`） | **新建抽取**：`Showcase` 仅单文件直引（禁引 `editor/index.js` 桶）；`examples/common/` 仅留托管逻辑，完整保 `--release 0 B` |
| **工作台主壳** | `FtEditorWorkbench`(+`workbench/` 3 文件 1,852L) / `createUnityEditorWorkspace` / `EditorLayoutManager` / `FtFloatingWindowsToggleButton` | `editor/shell/FtEditorDockShell.js` + 唯一 `EditorPanelWindowManager` | **4 → 1 收口**：`createUnityEditorWorkspace` 降级薄代理 1 版后删；`FtEditorWorkbench`、`workbench/*` 与独立浮窗切换钮归档清理 |
| **场景大纲** | `SceneGraphOutlinerPanel` / `FtSceneOutlinerPanel` / `FtHierarchyTreePanel` | `editor/panels/FtUnifiedHierarchyPanel.js`（消费 `SceneGraphWorld` + `ISceneOutlineAdapter`） | **3 → 1**：保留 `OutlinerCategoryClassifier` 逻辑合入；旧 2 套大纲降级代理 1 版后移除 |
| **属性检视器** | `ObjectInspectorPanel` / `FtInspectorPanel` / `FtSchemaInspectorPanel` / `FtConfigEditorPanel` + 11 专有面板（`DayTime/Weather/Audio/Vfx/FeelTuning/RenderDebug/Story/AiNav/Anim/WorldTools/PhysicsDebug`） | `editor/panels/FtDetailsInspectorPanel.js`（100% `InspectorWidgetMeta` 驱动）+ 轻量自定义视图槽 | **4+11 → 1**：`FtConfigRegistry` 6 域映射为虚拟 Setting 节点统一渲染；逐步替换清理 10 个残留 `.innerHTML` 老面板 |
| **菜单与命令** | `EditorContextMenu` / `FtContextMenu` / `FtEditorMenuRegistry` / `FtEditorTopMenuBar` | `editor/commands/FtCommandRegistry.js` + 唯一 `FtContextMenu` + `FtCommandPalette` (`Ctrl+K`) | **2 → 1**：彻底废弃 `EditorContextMenu`；顶栏 / 右键 / `Ctrl+K` / 快捷键四端同源 |
| **资产与专业工具** | `FtAssetPalettePanel` / `FtFrameDebuggerPanel` / `FtEcsSoaMemoryInspectorPanel` / `FtEngineMcpBridge` / `build-deploy/` / `remote-debugger/` | 保留独立专业组件并接入 `FtEditorDockShell` 停靠/浮窗槽与 `FtUiTokens` | **保留升级**：`FtAssetPalettePanel` 升级为 `Ctrl+Space` 滑出式 `Content Drawer`；`build-deploy/` 与 `remote-debugger/` 保持独立导出 |

---

## 二、[C2] 对标 Unity 6 × UE5 空间架构、快捷键与 Design System

### 2.1 空间网格拓扑与 `0 px²` 无重叠约束
融合 **Unity 6 五区高效心智**（TopBar 居中 `Play/Pause/Step` + Hierarchy + Viewport + Inspector + Console/StatusBar）与 **UE5 极简 Slate**（视口内嵌浮空单行 Toolbar + `Ctrl+Space` 底部滑出 `Content Drawer` + Details 强搜索过滤）：

```mermaid
flowchart TB
  TOP["TopBar 40px: [FT菜单 | 场景名*]  ---  [▶Play ⏸Pause ⏭Step]  ---  [布局预设 | 远程调试 | 发布]"]
  subgraph MID["WorkArea calc(100vh - 64px) · CSS Grid 零重叠"]
    direction LR
    L["Left Dock 260px (200~420)\nUnified Hierarchy\n搜索/标签/眼锁图标"]
    C["Center Viewport minmax(480px,1fr)\n内嵌 32px ViewportToolbar + 右上角 3D Orientation\nScene / Game 双视口标签 + Play态蓝绿边晕"]
    R["Right Dock 320px (260~460)\nDetails / Inspector\n搜索 + 分类 + 仅看已改 + 组件齿轮Reset"]
  end
  DRAWER["Bottom Drawer (默认收起 · Ctrl+Space 滑出 220px 可钉选): Content Drawer | Console | Transaction Log"]
  STAT["StatusBar 24px: 后端(WebGPU/WebGL2) · FPS/GPU ms · 选中计数 · 后台加载微进度胶囊 · 快捷键提示"]
  TOP --> MID --> DRAWER --> STAT
```

- **Unity 6 × UE5 核心交互细则**：
  - **运行态视觉反馈（Unity 6）**：进入 `Play` 态时顶栏居中播控钮高亮 `--state-play` 且 3D 视口四周浮现 `2px` 蓝绿微光描边 + `PLAYING` 角标，防止误将运行态临时修改当成编辑态持久化；
  - **Unified Hierarchy 行列规范（UE5 Outliner）**：每行固定 `[展开箭头 | 16px SVG 类型图标 | 名称 + Prefab 蓝标 | 显隐 Eye | 锁定 Lock]`，支持虚拟目录、按名称/`GameplayTag` 实时过滤与双击 `F` 飞镜定位；
  - **Details / Inspector 顶栏与组件操作（Unity 6 × UE5）**：顶部常驻 `[搜索框 | 分类胶囊 | 仅看已改 (Modified Only) 开关]`；每个组件卡片配折叠头 + 右侧**齿轮菜单**（`Reset to Default / Copy Component / Paste Values / Remove`），Prefab 覆写字段左缘高亮 `3px` 敦煌泥金（`#C49B5C`，Studio Slate 主题为 `#38BDF8`）竖条并支持单项回退。

### 2.2 确定性 7 层 Z-Index 分层契约（禁止组件硬编码任意值）
| Token | Z-Index | 归属层与行为约束 |
| :--- | :---: | :--- |
| `--z-canvas` | `0` | 3D WebGPU / WebGL2 主画布 |
| `--z-viewport-hud` | `100` | SVG 3D Gizmo、框选 Marquee、OrientationGizmo、视口内嵌 `ViewportToolbar`、`SelectionHud` |
| `--z-dock-pane` | `200` | TopBar、Left/Right/Bottom Dock、StatusBar（CSS Grid 物理隔离，严格 `0 px²` 互叠） |
| `--z-drawer` | `400` | `Ctrl+Space` 滑出式 `Content Drawer`（未钉选时点视口自动回落） |
| `--z-floating` | `600~699` | 唯一 `EditorPanelWindowManager` 托管的 `FrameDebugger` / `SoAInspector` / `ShaderHotReload` |
| `--z-menu-ctx` | `800` | `FT` 顶栏下拉菜单、组件齿轮菜单、`FtContextMenu`（四边视口防溢出钳制） |
| `--z-modal-cmd` | `900` | `Ctrl+K` 全局命令面板、`Build Profiles` 弹窗、`Remote Debugger` 弹窗、`HelpModal` |
| `--z-loading-toast` | `1000` | `FtLoadingFlow` 首屏遮罩、恢复卡与非抢焦点 Toast（`aria-live="polite"`） |

### 2.3 统一肌肉记忆快捷键矩阵（文本输入聚焦自动豁免）
| 分类 | 快捷键 | 行为定义与冲突防护 |
| :--- | :--- | :--- |
| **视口变换** | `Q / W / E / R` · `X` · `V` | 观察 / 平移 / 旋转 / 缩放 · 切换世界/局部坐标 · 顶点/网格吸附（废弃 `v0920` `1/2/3` 冲突键） |
| **相机导航** | `Alt+LMB/RMB` · `MMB` · `RMB拖拽+WASD/QE` · `F` | 环绕/缩放 · 平移 · UE5 自由漫游（`Shift` 加速）· 平滑聚焦选中对象 |
| **右键分流** | `RMB 短按 (<=5px)` vs `RMB 拖拽 (>5px)` | 短按触发上下文 `FtContextMenu`；拖拽 100% 移交漫游相机；全局禁用浏览器原生右键（豁免输入框） |
| **编辑与运行** | `Ctrl+Z / Y` · `Ctrl+D` · `Del` · `Ctrl+S` · `Ctrl+P` | 事务撤销/重做 · 复制 · 删除 · 保存 JSON（清除标题 `*` 脏标记）· Play/Stop（无损回滚） |
| **全局效率** | `Ctrl+Space` · `Ctrl+K` · `Ctrl+Shift+B` · `F8 / F10` · `Esc` | 滑出 `Content Drawer` · 全局命令面板 · 打包发布 · Config / FrameDebugger · 逐级关闭浮层 |

### 2.4 宋韵敦煌「玄墨天青」默认 Design Tokens 与工程 UI 红线
> 骨子里 100% Unity 6 × UE5 现代极简工业工具（**0 古风花边 / 0 毛笔字体 / 0 宣纸噪点 / 0 Emoji 图标**）；气韵上取宋代五色墨阶 + 宣纸月白柔字 + 敦煌千年风化矿彩中低饱和语义色，长时间盯屏零蓝光刺眼；同时内置 `Studio Slate（极夜蓝）` 备选主题一键切换。

| 语义层级 | 美学意象（默认：`song_dunhuang`） | 默认色值 | 备选对照（`studio_slate`） | 用途与人因对比度 |
| :--- | :--- | :---: | :---: | :--- |
| **五级底色阶梯** | 玄墨 / 砚台灰 / 素墨 / 浅墨 / 烟墨 | `#111214 / #17191C / #1D2024 / #24282D / #2D3238` | `#080D18 ~ #1E2D4A` | 极低纯度微暖墨灰，靠细腻明度分层 |
| **文字层级** | 宣纸月白 / 烟青灰 / 淡墨灰 | `#DED9CE / #9A968D / #6D6A63` | `#E2E8F0 / #94A3B8` | 在 `#17191C` 上 `12.6:1 AAA` / `6.1:1 AA`，去纯白眩光 |
| **细边与聚焦** | 淡墨细线 / 天青聚焦 | `rgba(222,217,206,0.10)` / `rgba(90,143,163,0.62)` | `rgba(148,163,184,0.16)` / `#4B77F5` | 克制留白，可见 `2px` Focus Ring |
| **主强调 / 选中** | 汝窑天青 · 淡石青 | `#5A8FA3`（亮 `#72A6B9`） | `#4B77F5` | 沉静清雅选中与主按钮，替代荧光蓝 |
| **Play 运行 / 正常** | 敦煌石绿 · 苍翠 | `#5A9478`（亮 `#70AE90`） | `#34D399` | 温润护眼，Play 态 `2px` 视口微边晕 |
| **覆写 / 告警 / 危险** | 敦煌泥金 / 秋香暖赭 / 暗朱砂 | `#C49B5C` / `#C68B4E` / `#B65B52` | `#38BDF8 / #FBBF24 / #F87171` | Prefab 3px 覆写条 / 脏标 `*` / 删除告警 |
| **WebAG 10px 滚动条** | 玄墨槽 + 素青拇指 | 槽 `#121417` · 常 `#313B42` · 悬 `#455863` · 拽 `#5A8FA3` | `#0F1219 / #2A3754 / #4B77F5` | 保持 `10px` 纤细圆角 WebAG 形态 |

- **字体、图标与安全底线**：UI 正文 `12px/1.4`、数值/坐标/FPS 强制 `tabular-nums` 等宽防抖动；**100% 内联 `16px / 1.5px stroke` 单色 SVG 符号表**（`FtIconRegistry`）；微动效 `150~240ms ease-out`（尊重 `prefers-reduced-motion`）、Toast（3~5s `aria-live="polite"`）与 Modal 严格分级；全量 `createElement + textContent`（**0 动态 `.innerHTML`**），物理位于 `editor/`、`build-deploy/`、`remote-debugger/`，保证 **`--release 0 B` 物理剥离**。

---

## 三、[C3] 演示页面体系（Showcase）产品化与「一键升格编辑器」

### 3.1 Showcase 壳层与 36+ 模块信息架构重构
- **解耦冷启动**：`showcase.html` 立即移除对 `editor/index.js` 全量桶的导入，仅单文件直引 `editor/ui-core/FtUiTokens.js`（与全局右键拦截器）；修复总览页 `build-deploy-and-remote-debugger` 死跳链，版本徽章与模块数 100% 从 `ShowcaseManifest` 派生。
- **4 区极简恒定壳（严格 `0 px²` 重叠）**：
  1. `40px` 纤细单行顶栏：左 `[◧ 折叠目录]` + `[域胶囊]` + `[标题]`；右 `[GPU/后端/FPS 单胶囊]` + `[↻ 重载]` + **`[✎ 编辑器模式]`（按 `editorCapability` 自动显示）**；
  2. `288px` 左侧目录树：支持搜索 + 能力标签筛选（`WebGPU / WebGL2 / EditorReady / Gameplay`），折叠即原地近全屏并持久化；
  3. 底部统一悬浮条（`FtShowcaseControlBar`）：FT-VM 操控速记 + `60护温/120Hz/无上限` 节流切换 + 选中胶囊；
  4. 右下角纯粹「帮助」按钮与居中磨砂弹窗（`FtShowcaseHelpModal`）：由 `ShowcaseManifest.helpDoc` 驱动，逐步淘汰各 `v*` 页内联百行 `<style>` 与冗余左侧长文 HUD。
- **88 页分级治理**：36+ 主力模块迁移为 `ShowcaseManifest` 声明式接入；52 个历史实验页保留于 `DemoHub (Legacy)` 并纳入 `audit:demos` 自动死链巡检。

### 3.2 「共享数据一键升格编辑器」无缝切换机制
`Showcase`（轻量展示壳）与 `FTEditor`（完整工作台）共享同一份 `SceneGraphWorld`、`FtConfigRegistry` 与 `FtShowcaseHost` 场景适配器，按 `editorCapability` 分 3 档零刷屏升格：
1. **`none`**（纯玩法/压测页，如 `v0760`）：隐藏升格钮，保持 100% 纯净视野与原生键位。
2. **`inspect`**（如 `v1000` / `v1130`）：点击顶栏「✎ 调参检视」动态 `import()` 挂载右侧 `FtDetailsInspector`（只读大纲 + `FtConfigRegistry` 实时调参 + LookDev 预设切换），不打断当前帧循环。
3. **`full`**（如 `v0920` / `v1100` / `v1110`）：一键动态 `import()` 展开完整 `FtEditorDockShell`（Hierarchy + 3D Gizmo + Schema Inspector + `Content Drawer` + `Build/Debugger`），支持深度链接 `?feature=<id>&editor=1&layout=lookdev`；关闭编辑态立即 `dispose()`，严守 4 轮挂载/销毁 `+0 DOM / +0 监听`。
- **零冲突 UI 接管契约**：升格进入编辑器态时自动隐藏 `FtShowcaseControlBar` 与 `FtShowcaseSelectionHud`，将其 FPS / 护温节流 / 选中态无缝移交至 Editor `StatusBar` 与 `Details`；退出编辑态即时复原展示壳，杜绝双条、双选框叠加。

---

## 四、[C4] 全链路加载流程体验架构（`FtLoadingFlow`）

### 4.1 5 阶段渐进体验状态机（覆盖编辑器冷启动 / 场景切换 / 演示页加载）

| 阶段 | 时延/触发目标 | 引擎侧行为（`FTEngineMaster`） | 前端体验呈现（`TechArt`） |
| :--- | :--- | :--- | :--- |
| **Stage 0 · Instant Skeleton** | `<100ms` 零白屏黑闪 | HTML 首屏挂载，开始模块解析 | 几何对齐目标布局的暗色骨架屏（CLS `<0.05`）+ 顶部 2px 品牌微光轨 |
| **Stage 1 · Capability Probe** | `100~250ms` | 探测 WebGPU/WebGL2/KTX2/Worker，决定渲染后端与降级策略 | 显示探测徽章；WebGPU 缺失时展示非阻断温和降级条（自动切 WebGL2） |
| **Stage 2 · Shader/PSO Warmup** | 真实计数驱动 | `PsoPrewarmRegistry` 与 WGSL 异步编译逐项回调 `done/total` | 真实百分比进度条 + 当前阶段名（禁假 99% 卡死），可折叠查看子任务 |
| **Stage 3 · Streaming Visible** | 首帧可交互后 | 低模/占位可见，`.ftvm`/KTX2 Mip 分批流式异步到位 | **立即撤除全屏遮罩**，无缝坍缩至 StatusBar/右下角**静默微进度胶囊** |
| **Stage 4 · Ready & Recovery** | 100% 就绪或异常 | 首帧稳定呈现，或抛出结构化错误（断网/404/DeviceLost） | `220ms ease-out` 淡出就绪；异常态渲染恢复卡（重试 / 切 `no-commercial` 降级 / 切 WebGL2） |

### 4.2 三场景适配与异常恢复规则
- **冷启动（Editor / 独立 Demo）**：全屏暗色骨架（`Stage 0~2`）→ 首帧可交互即坍缩为右下角静默微进度胶囊（`Stage 3`）→ `220ms ease-out` 淡出（`Stage 4`）。
- **场景切换**：绝不清空 TopBar / 侧栏，仅在 `Center Viewport` 局部叠加半透磨砂切换层，允许随时中断切换另一场景。
- **展示台 `iframe` 切换**：父壳 `showcase.html` 立即在视口区点亮顶部 `2px` 进度轨与内联骨架，收到子页 `ft_loading_state` 报文后接力推进，杜绝白屏闪动。
- **断网 / 404 / GPU Device Lost / `--no-commercial`**：`FtLoadingFlow` 拦截异常并渲染结构化恢复卡（错误码 + 人类可读根因 + 3 枚确定性按钮：`重试加载` / `切至程序化降级 (no-commercial)` / `切至 WebGL2 兼容轨`）。

---

## 五、[C5] `TechArt × FTEngineMaster`「数据交集」5 大标准 JSON 契约

> 所有契约均为纯 JSON（0 DOM / 0 函数引用 / 严格过滤 `__proto__` 等原型污染键 / 未知字段前向忽略），统一标注 `Producer → Consumer` 数据交集方向。

### 5.1 `EditorWorkspaceLayout`（停靠区 / 抽屉 / 4 套预设持久化 · `TechArt` 主产，引擎/MCP 可读切）
```json
{
  "$schema": "ft.editor.layout/v1",
  "theme": "song_dunhuang | studio_slate",
  "preset": "default | compact | lookdev | play_focus | agent",
  "docks": {
    "left":   { "widthPx": 260, "collapsed": false, "activeTab": "hierarchy", "tabs": ["hierarchy"] },
    "right":  { "widthPx": 320, "collapsed": false, "activeTab": "details",   "tabs": ["details", "lookdev"] },
    "bottom": { "heightPx": 210, "collapsed": true,  "activeTab": "console",  "tabs": ["console", "tx_log"] }
  },
  "contentDrawer": { "open": false, "pinned": false, "heightPx": 240, "category": "all" },
  "floatingWindows": [{ "id": "ft_frame_debugger", "rect": [120, 80, 820, 420], "collapsed": false, "zOrder": 602 }],
  "viewportOverlay": { "gizmoMode": "translate", "gizmoSpace": "world", "shadingMode": "lit", "showColliders": false }
}
```

### 5.2 `InspectorWidgetMeta`（扩展 `FtComponentSchema` 与 `FtConfigRegistry` · 引擎声明真源，`TechArt` 零硬编码渲染）
```json
{
  "$schema": "ft.inspector.widget-meta/v1",
  "ownerType": "FtLightComponent | config:atmosphere-post",
  "fields": {
    "intensity": {
      "widget": "slider | number | color | vec3 | angle | enum | toggle | assetRef | curve",
      "group": "Light/Photometric", "order": 10, "unit": "lux", "precision": 2, "dragSpeed": 0.1,
      "tooltip": "主光源照度，实时驱动 Sky1 太阳能量", "searchTags": ["sun", "exposure", "亮度"],
      "modifiedDefault": 1.0, "visibleWhen": { "field": "enabled", "op": "eq", "value": true }
    }
  }
}
```

### 5.3 `EditorCommand & MenuSchema`（顶栏 / 右键 / `Ctrl+K` / 快捷键 / MCP 四端唯一真源）
```json
{
  "$schema": "ft.editor.commands/v1",
  "commands": [
    { "id": "file.publish", "title": "打包与发布到设备...", "category": "文件", "icon": "package",
      "shortcut": "Ctrl+Shift+B", "when": "!inputFocused", "mcpTool": null },
    { "id": "entity.focus", "title": "聚焦选中对象", "category": "视口", "icon": "crosshair",
      "shortcut": "F", "when": "hasSelection && !inputFocused", "mcpTool": "ftengine.camera.focus" }
  ],
  "menus": {
    "topBar": [{ "group": "file", "label": "文件", "items": ["file.save", "---", "file.publish"] }],
    "context": { "mesh": ["entity.focus", "gizmo.translate", "---", "entity.delete"], "blank": ["create.dir_light", "view.reset_cam"] }
  }
}
```

### 5.4 `FtLoadingFlowState` & `LookDevPresetSchema`（加载态事件流 + TA 独立画质预设包）
```json
{
  "$schema": "ft.loading.state/v1",
  "flowId": "boot_v0920_01", "mode": "cold_boot | scene_switch | showcase",
  "stage": 2, "presentation": "fullscreen | corner_pill | error_card | hidden",
  "progress": 0.64, "message": "预热 FT_PBR 6 变体管线与 VisBuffer PSO",
  "capability": { "backend": "webgpu | webgl2", "degraded": false, "reason": "" },
  "subTasks": [{ "id": "pso", "label": "Shader/PSO", "done": 18, "total": 28, "status": "running" }],
  "error": null
}
```
```json
{
  "$schema": "ft.lookdev.preset/v1",
  "presetId": "wasteland_golden_hour", "label": "废土黄金时刻", "tags": ["outdoor", "warm"],
  "mainLight": { "elevationDeg": 18.5, "azimuthDeg": 58.0, "color": "#ffd7a8", "intensity": 3.4 },
  "configPatches": {
    "atmosphere-post": { "atmosphere.skyMode": "sky1", "atmosphere.fogMode": "sphere_fog",
      "sky1.atmosphereThickness": 1.25, "sphereFog.fogFar": 420, "simpleBloom.enabled": true, "simpleBloom.intensity": 0.24 },
    "lighting-gi": { "diffuseGiTier": "medium" }
  }
}
```

### 5.5 `ShowcaseManifestSchema`（重构 `showcase-catalog.js` · 100% 数据驱动新增展示页）
```json
{
  "$schema": "ft.showcase.manifest/v1",
  "engineVersion": "0.12.2.0",
  "domains": [{ "id": "render-tracks", "index": "01", "name": "四大统一渲染轨", "accent": "#38bdf8" }],
  "features": [{
    "id": "build-deploy-remote-debugger", "domainId": "editor-mcp", "status": "featured | active | legacy",
    "title": "跨端打包发布 + 远程真机 Debugger", "badge": "v1.1.4", "href": "./v1140-build-and-remote-debugger-demo.html",
    "runtime": { "backend": "webgl2 | webgpu | dual", "defaultQuality": "high", "defaultGiTier": "low", "thermalPacing": "vsync_60", "noCommercialSafe": true },
    "cameraPreset": { "mode": "ft_vm | native", "eye": [0, 5.5, 13.5], "target": [0, 1.8, 0], "fovDeg": 52 },
    "helpDoc": { "summary": "...", "metrics": ["5平台Build", "5标签远程调试"], "paramsHint": "...", "shortcuts": [["F", "聚焦"]] },
    "bindings": [{ "label": "雾效模式", "configPath": "atmosphere-post.atmosphere.fogMode", "widget": "enum" }],
    "editorCapability": "none | inspect | full", "sceneManifestUrl": null
  }]
}
```

---

## 六、[C6] 4 期重构排期、三方责任切分与底层接口诉求

### 6.1 4 期分阶段重构路线图
| 期次 | 核心重构目标 | 量化收敛指标 | 三方责任边界（`TechArt` / `FTEngineMaster` / `FTEngineQA`） |
| :--- | :--- | :--- | :--- |
| **Phase 1**<br>底座与加载流 | 落地 `editor/ui-core/`（WebAG Tokens + SVG 图标 + 7 层 Z-Index）、`FtEditorDockShell`、3 大纲→1、2 右键→1、5 阶段 `FtLoadingFlow` | `editor/` `94 → <=72` 文件；`0` 新增 `.innerHTML`；首屏骨架 `<100ms`；`0 px²` 重叠 | **TA**：实现 `ui-core/`、`FtEditorDockShell`、`UnifiedHierarchy`、`FtLoadingFlowOverlay`<br>**Eng**：在 `PsoPrewarmRegistry` 与流式加载器输出 `FtLoadingFlowState` 进度回调<br>**QA**：4 轮 `+0/+0`、无障碍对比度/0 重叠实机截图、`--release 0 B` 门禁 |
| **Phase 2**<br>Details 与命令流 | 统一 `FtDetailsInspector`（4+11 套收口，含搜索/分类/`Modified Only`/`visibleWhen`/Reset 齿轮）、`Ctrl+Space Content Drawer`、`Ctrl+K` 命令面板与统一快捷键矩阵 | `editor/` `72 → <=55` 文件；清零 10 个老面板 `.innerHTML`；全站快捷键 100% 统一 | **TA**：实现 `FtDetailsInspector`、`Content Drawer`、`FtCommandPalette` 并清理旧 `.innerHTML` 面板<br>**Eng**：`FtComponentSchema` 透传可选 `ui` 元数据；`SceneGraphWorld` 增 `editorLocked` 标记<br>**QA**：全快捷键冲突矩阵 E2E、`FtSceneTransactionBus` Undo/Redo 零漂移审计 |
| **Phase 3**<br>Showcase 与 LookDev | `showcase-catalog.js` 升级为 `ShowcaseManifestSchema`，修死链与全量桶依赖；主力页接入 `inspect/full` 一键升格编辑器；落盘 6 套 `LookDevPreset` | `showcase.html` 冷启零导入 `editor/index.js`；36+ 主力页 100% Manifest 驱动；`v0920` UI 胶水剥离 `>=40%` | **TA**：改造 `showcase.html` + `examples/common/*` + 一键升格加载器 + 6 套 LookDev 预设 JSON<br>**Eng**：`FtConfigRegistry` 支持原子应用 `LookDevPreset` 批量补丁（单次合并通知）<br>**QA**：全站 36/36 巡检 `0` 死链、`0` 404（含 `--no-commercial`）、一键升格/退出 `+0/+0` |
| **Phase 4**<br>多标签工作区与工作流 | 完整多标签拖拽停靠与 4 套布局持久化、双屏 Scene/Game 同步体验升级、材质/动画时间轴节点工作流可视化收口 | `editor/` 稳态 `~48` 文件（单文件 `<=360L`）；布局导入导出 100% 幂等 | **TA**：多标签 Tab Docking、布局预设管理器、LookDev/材质/动画精修界面<br>**Eng**：双窗状态快照协议与 `FtShaderHotReload`/动画状态机只读图谱数据导出<br>**QA**：跨分辨率（1280/1440/4K）+ 双屏联调 + 全 7 项引擎门禁封版终验 |

### 6.2 需 `FTEngineMaster` 协同补齐的 4 项底层数据接口（零越界声明）
1. `foundation/scene-graph/FtComponentSchema.js`：在 `normalizeFieldSpec` 无损透传可选 `ui` 字典（`widget/unit/tooltip/searchTags/visibleWhen`），L0 保持零 DOM。
2. `foundation/scene-graph/GameObject.js`：新增可选布尔字段 `editorLocked`（默认 `false`），供 Outliner 锁定列防误选误删，序列化向后兼容。
3. `foundation/config-system/FtConfigRegistry.js`：新增 `applyPresetPatch(presetSchema)` 原子批量写入并合并单次 `onChange`，支撑 TA 零闪烁一键切换 LookDev 预设。
4. `foundation/render-pipeline` 与 `core/AssetStreamingScheduler.js`：暴露标准 `onProgress(FtLoadingFlowState)` 事件源，供前端 `FtLoadingFlow` 真实呈现 Stage 1~4。

### 6.3 门禁验收与写域互斥红线
- **写域并发/串行纪律**：纯设计/契约阶段使用 `write_domain: design:ux`（与引擎研发并发零冲突）；进入 Phase 1~4 修改 `FTEngine/editor/*` 与 `examples/*` 编码阶段须切换 `write_domain: code:ftengine`，与 `FTEngineMaster` / `FTEngineQA` 严守串行互斥。
- **全量必过门禁**：每期交付须同时通过 `FTEngine npm test`、`npm run test:foundation`、`npm run audit:shaders`、`npm run audit:demos`、`ReleaseBundleAuditor --release 0 B` 物理剥离、`SourceCopyGuard 0/0`、全站 0 动态 `.innerHTML`、全视口 `0 px²` 重叠断言与 4 轮挂载/销毁 `+0/+0`。
