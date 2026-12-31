# DESIGN-TA-PANEL-UNIFICATION-001 · UE5 一致性全引擎面板设计系统与 7 大面板职责规划总案

- **文档编号**：`DESIGN-TA-PANEL-UNIFICATION-001` | **版本**：`v1.0`（决策 #166 · 先看图再重构 · 纯设计零改业务码）
- **美学与交互标杆**：**Unreal Engine 5 Slate / Details 全局一致性** × **宋韵敦煌「玄墨天青」默认三主题令牌体系**（同步兼容 `studio_slate` 极夜蓝 / `celadon_mist` 青岚素墨）
- **双轨交付审定件**（仅存 git-ignored `FTEngine/tmp/d166-panel-unification-preview/`，0 二进制入 Git）：
  - 离线可点原型页：`fteditor-panel-unification-preview.html`（单文件零外链，支持 3 主题一键同步换肤、4 面板折叠/重置、无截断自由输入与 `↺` 复原默认、两张展板自由切换）；
  - 高清展板 01（`1920×1080`）：`01_before_vs_after_3panels_ue_consistency.png`（旧 3 面板割裂病灶 vs 统一后 4 面板同屏实景）；
  - 高清展板 02（`1920×1080`）：`02_panel_function_architecture_and_controls_kit.png`（7 大核心面板职责边界矩阵 + UE5 控件原语四态规范 + 三主题同步换肤对照）。

---

## 一、现役面板割裂根因诊断与 10 大面板摸底清单

基于 `2026-12-31` 实测三面板对比图与源码白盒审计，当前界面违背 UE5 一致性的 4 大结构病灶：
1. **标题栏与操作三分裂**：`#hud` 无窗口头与折叠/关闭钮；`FtInspectorPanel` / `FtSceneOutlinerPanel` 把 `×` 塞在标题旁，而 `EditorPanelWindowHelpers` 又在最右另插 `[▾][↺]`；`V0920StatisticsPanel` 另起炉灶放中文「收起」按钮且关掉 `injectHeaderControls`。
2. **视觉令牌孤岛残留**：4 个主力浮窗仍硬编码旧深蓝/电光蓝/亮紫（`#111829 / #090e1a / #0f172a / #4b77f5 / #38bdf8 / #a78bfa`），与宋韵敦煌 `#17191C / #5A8FA3 / #C49B5C` 强烈割裂，切换主题时不同步变色。
3. **Emoji 与折行怪按钮泛滥**：`#hud` 及旧面板堆砌彩色 Emoji；长标签按钮无单行网格约束，出现 2~3 行折行怪按钮（如 `ColorMip 1-Bounce GI: OFF`、`叠加SkyLUT细节: 关`）；`Statistics` 卡片窄列出现中文断字折行（`耗\n时`）。
4. **面板职责重叠与双份轮子**：`#hud` 同时混入场景切换、GI 滑块、后效开关、逐对象光源创建按钮；`V0920StatisticsPanel` 与 `FtQuickStatisticsPanel` 维护两套同类统计浮窗；`FtInspectorPanel` 与 `FtDetailsInspector` 尚待共享同一套 `FtPanelFrame` + `FtUiControls`。

| 现役面板模块 | 现役样式/操作病灶（实盘） | 目标归属（7 大核心面板） | 改造策略 |
| :--- | :--- | :--- | :--- |
| `v0920` `#hud` 主控台 | 无窗头、含 Emoji、3 行折行钮、混杂后效/光源细参 | **1. 场景与渲染控制面板** | 迁入 `FtPanelFrame`，清出逐对象与后效细参，全改单行分段/开关 |
| `FtSceneOutlinerPanel` / `FtUnifiedHierarchyPanel` | 旧深蓝 `#111829` + `#4b77f5` + `×` 与 `▾↺` 分裂 | **2. 世界大纲 (`O`)** | 统一 `FtPanelFrame` + 宋韵敦煌令牌 + `14px SVG` 类型图标与眼/锁列 |
| `FtInspectorPanel` / `FtDetailsInspector` | 前者缺搜索/仅看已改、两套样式与控件行未完全同源 | **3. 细节检视器 (`I`)** | 唯一属性编辑真源，共用 `FtPanelFrame` + `FtUiControls` 无截断与 `↺` |
| `V0920StatisticsPanel` / `FtQuickStatisticsPanel` | 两套轮子；前者用「收起」文字钮且窄列断字 | **4. 实时性能统计 (`F11`)** | 合并收口为唯一 `FtQuickStatisticsPanel`，挂 `FtPanelFrame` 与防断字排版 |
| `FtPassProfilerOverlay` (`F9`) | 旧深蓝 + 亮紫 `#a78bfa` 硬编码 + 独立样式 | **5. 管线剖析 (`F9`)** | 接入 `FtPanelFrame` + 宋韵敦煌令牌，去亮紫孤岛与魔法色 |
| `FtFrameDebuggerPanel` (`F10`) | 旧深蓝 + 硬编码琥珀黄 + `z-index: 38` | **5. 帧调试器 (`F10`)** | 接入 `FtPanelFrame` + 统一 `--z-floating` 与宋韵敦煌泥金高亮 |
| `FtConfigEditorPanel` (`F8`) | 旧深蓝 `#090e1a` + 亮青 `#38bdf8` + 独立悬浮按钮 | **3. 细节检视器 (设置视图)** | 归并进 Details 的「引擎配置/JSON 域」视图，或挂统一 `FtPanelFrame` |
| `FtContentDrawer` / `FtCommandPalette` | 已用宋韵敦煌令牌，缺与 `FtPanelFrame` 图标/间距对齐 | **6. 内容抽屉 & 命令面板** | 保留 `Ctrl+Space` / `Ctrl+K` 行为，对齐 `32px` 标题栏高度与 `6px` 滚动条 |
| `FtEditorPublishAndDebugLauncher` | 已用宋韵敦煌令牌且禁点外部误关，标题栏 `40px` | **7. 打包发布与远程调试** | 保留独立模态工作流（`z: 22500`，仅认 `×` / `Esc`），对齐图标风格 |

---

## 二、第 1 篇 · UE5 一致性面板「操作与样式」统一铁律（`FtPanelFrame`）

> 铁律：**全引擎一切浮动/停靠面板必须由唯一公共底座 `editor/ui-core/FtPanelFrame.js` 创建壳体，并由 `editor/ui-core/FtUiControls.js` 渲染控件；严禁任何页面或子模块私写窗口标题栏、私写滚动条、硬编码色值或使用 Emoji 图标。**

### 2.1 统一 `32px` 标题栏解剖规范（绝对红线）
```text
|<--10px-->[14px SVG] 6px [Panel Title 12px/600] 6px [Key/Badge] <-- flex:1 --> [▾ 22px] 3px [↺ 22px] 3px [× 22px]<--8px-->|
|<------------------------------------------------ height: 32px, bg: --ft-bg-2 ------------------------------------------------>|
```
- **左侧区**：统一 `14px × 14px`（`stroke-width: 1.5`）单色线框 SVG 图标（取自 `FtIconRegistry`，着色 `--ft-accent-hi`）+ `12px / font-weight: 600` 标题文字（`--ft-text-1`）+ 可选快捷键弱标（如 `O` / `I` / `F11`）或状态胶囊（`18px` 高，`9.6px` 等宽）。
- **右侧操作组（全球唯一固定顺序，绝不可拆散或改文字）**：
  1. **`▾` 折叠/展开按钮**（`data-ft-frame-collapse`，收起态旋转为 `▸`，仅留 `32px` 标题条）；
  2. **`↺` 位置/尺寸重置按钮**（`data-ft-frame-reset`，一键还原默认停靠坐标与默认宽高，未拖拽/未缩放时低调半透）；
  3. **`×` 关闭按钮**（`data-ft-frame-close`，统一 `14px` SVG `x`，悬停浅朱砂提示 `--ft-danger`）。
- **三禁令**：① 彻底废除「收起」「关闭」等中文文字按钮；② 彻底废除把 `×` 放在标题旁、把 `▾ ↺` 放在最右的分裂结构；③ 彻底禁止 `EditorPanelWindowHelpers` 在窗头外部二次追加按钮（由 `FtPanelFrame` 原生承载并回调 `EditorPanelWindowManager`）。

### 2.2 统一 7 项操作手势与 6px 暗色滚动条
1. **标题栏拖拽与双击折叠**：左键按住标题栏空白处拖拽移动（`cursor: grab / grabbing`），双击标题栏等价点击 `▾` 折叠/展开。
2. **统一缩放手柄**：浮窗统一支持右下角 `14×14px` 隐形热区缩放（与可选左/右边缩放），严格钳制 `minWidth >= 260px`、`minHeight >= 160px` 与视口边界。
3. **贴边吸附与防出屏**：拖拽距视口边缘或相邻面板 `<= 8px` 自动轻吸附；顶边硬钳制 `top >= 44px`（绝不遮挡左上角 `FT` 菜单 `z: 21000`），且任意窗体至少保留 `96px` 标题栏在视口内可拖回。
4. **聚焦置顶与边界反馈**：点击面板任意处立即置顶（由唯一 `EditorPanelWindowManager` 在 `z: 600..9999` 区间分配，严低于 `--z-top-menubar: 21000` 与发包模态 `22500`），活动窗体自动高亮 `1px solid var(--ft-border-focus)`。
5. **右键标题栏统一菜单**：所有 `FtPanelFrame` 标题栏右键统一弹出 `FtContextMenu`：`折叠 / 展开`、`重置位置与尺寸`、`贴靠左侧 / 贴靠右侧 / 自由浮动`、`隐藏面板`。
6. **统一 6px 极简暗色滚动条**：所有面板内容区统一采用 `6px` 细圆角 WebAG 暗色滚动条（槽 `--ft-sb-track`，拇指 `--ft-sb-thumb`，悬停 `--ft-sb-hover`，激活 `--ft-sb-active`），零横向滚动条（`overflow-x: hidden`）。
7. **统一微动效与无障碍**：折叠、悬停、聚焦边框过渡统一 `150ms ease-out`，所有纯图标按钮必须带 `aria-label` 与快捷键 `title`，并尊重 `@media (prefers-reduced-motion: reduce)`。

### 2.3 100% 宋韵敦煌令牌零异色孤岛（三主题一键全站同步）
- 强制 100% 消费 `FtUiTokens.js` CSS 变量，**静态审计清零清单（零容忍硬编码色值）**：`#111829`、`#090e1a`、`#0b111e`、`#0f172a`、`#4b77f5`、`#38bdf8`、`#7dd3fc`、`#a78bfa`、`#c4b5fd`、`#0284c7`。
- 三套内置主题语义映射（切换 `data-ft-theme` 后全引擎全部面板 0ms 同步变色，对比度均满足 WCAG AA `>= 4.5:1`）：

| 语义令牌 | `song_dunhuang`（玄墨天青·默认） | `studio_slate`（极夜蓝） | `celadon_mist`（青岚素墨） | 面板使用位置 |
| :--- | :---: | :---: | :---: | :--- |
| `--ft-surface` / `--ft-bg-2` | `rgba(23,25,28,.95)` / `#1D2024` | `rgba(13,19,32,.96)` / `#11192B` | `rgba(34,39,44,.96)` / `#2A3036` | 面板正文底 / `32px` 标题栏与卡片底 |
| `--ft-bg-0` / `--ft-bg-3` | `#111214` / `#24282D` | `#080D18` / `#162238` | `#1B1F23` / `#333A42` | 输入框凹槽 / 按钮默认底 |
| `--ft-text-1` / `--ft-text-2` | `#DED9CE` / `#9A968D` | `#E2E8F0` / `#94A3B8` | `#E8E5DC` / `#ADAAA0` | 正文与数值 / 辅助标签与键位提示 |
| `--ft-accent` / `--ft-accent-hi` | `#5A8FA3` / `#72A6B9` | `#4B77F5` / `#6C93FF` | `#649EB3` / `#7DB5C9` | 滑块、选中态、聚焦环、标题图标 |
| `--ft-gold` / `--ft-play` | `#C49B5C` / `#5A9478` | `#38BDF8` / `#34D399` | `#CFA868` / `#63A384` | **UE `↺` 修改高亮** / 正常遥测与运行态 |
| `--ft-warn` / `--ft-danger` | `#C68B4E` / `#B65B52` | `#FBBF24` / `#F87171` | `#D49759` / `#C76B62` | 降级告警 / 删除与关闭悬停 |

### 2.4 UE5 Details 风格 5 大统一控件原语库（`editor/ui-core/FtUiControls.js`）
| 控件原语 | 标准布局与交互契约 | 根治痛点 |
| :--- | :--- | :--- |
| **`FtSliderRow`** | 4 列对齐网格 `80px label \| 1fr range \| 58px number \| 20px ↺`；滑块控常用推荐范围，数字框 **0 `min/max` 硬截断** 自由输入任意值；偏离默认值时 `↺` 高亮 `--ft-gold` 一键复原 | 彻底根治数值死锁与无法一键还原 |
| **`FtSpinNumber` / `FtVec3Row`** | 等宽 `tabular-nums` 无截断数字框 + 鼠标水平拖拽标签微调（`Alt` 0.1× / `Shift` 10×）+ 行尾 `20px ↺`；`Vec3` 带 X/Y/Z 柔和低饱和色条 | 对齐 UE5 Transform 自由旋转与精确微调 |
| **`FtToggleRow`** | 统一 `label \| 30×16px pill switch \| 20px ↺`（开态 `--ft-accent`、关态 `--ft-bg-0`），禁止用普通长方按钮充当布尔开关 | 消灭 `#hud` 中五花八门的开关按钮 |
| **`FtSegmentedGroup`** | `display:grid; grid-auto-flow:column; grid-auto-columns:1fr`，单行 `height:24px; white-space:nowrap`；**硬上限 `<=4` 项，超 `4` 项强制改用 `FtSelectRow` 下拉** | **100% 根治 2~3 行折行怪按钮** |
| **`FtCollapsibleSection`** | 统一 `28px` 分组折叠头（`▸/▾ + 13px SVG + 11px/700 组名 + 右侧精简徽章与可选整组 ↺`），内边距 `7px 8px`，间距 `6px` | 统一全站所有面板的视觉韵律与密度 |

### 2.5 `FtPanelSpec` JSON Schema 数据交集契约（`TechArt × Engine` 纯 JSON 解耦）
```json
{
  "$schema": "ft.editor.panel-spec/v1",
  "panelId": "ft_details_inspector",
  "role": "controls | outliner | details | statistics | profiler | drawer | modal",
  "title": "细节检视器",
  "shortcut": "I",
  "icon": "sliders",
  "badge": "DirectionalLight",
  "chrome": { "headerHeightPx": 32, "controls": ["collapse", "reset", "close"], "scrollbarWidthPx": 6 },
  "dock": { "slot": "right_bottom", "defaultRect": [1564, 480, 342, 540], "minSize": [280, 220], "defaultOpen": false },
  "capabilities": { "draggable": true, "resizable": true, "collapsible": true, "searchable": true, "modifiedFilter": true },
  "sections": [{
    "id": "dir_light", "title": "DirectionalLight · 主方向光", "icon": "sun", "collapsible": true, "defaultOpen": true,
    "controls": [
      { "kind": "toggle", "field": "dirLight.enabled", "label": "启用平行光", "defaultValue": true },
      { "kind": "slider", "field": "dirLight.elevationDeg", "label": "高度角°", "softRange": [-180, 180], "step": 1, "unclamped": true, "defaultValue": 26 },
      { "kind": "segmented", "field": "gi.tier", "label": "漫射 GI 档位", "maxItems": 4, "options": ["low", "medium", "high"], "defaultValue": "low" }
    ]
  }]
}
```

---

## 三、第 2 篇 · 全引擎「7 大核心面板功能与职责边界」总规划表

> 单一职责原则：**每个参数在全引擎只有 1 个编辑入口（Details Inspector 为唯一对象与管线属性编辑真源；Statistics / Profiler 严格只读或仅管管线调试；Scene Controls 只管场景级与全局大类切换）。**

```mermaid
flowchart LR
  SC["1. Scene & Render Controls\n场景/分辨率/护温/全局大类开关"] --> ENG["Engine Runtime\nSceneGraph + FtConfigRegistry"]
  WO["2. World Outliner (O)\n层级树/搜索/眼锁/增删/聚焦"] -->|"选中实体/配置域"| DET["3. Details Inspector (I)\n唯一属性编辑真源\n搜索·ModifiedOnly·无截断·↺"]
  CD["6. Content Drawer / Ctrl+K\n资产拖放与全局命令"] -->|"实例化/切预设"| ENG
  DET -->|"TransactionBus / setParam"| ENG
  ENG -->|"只读遥测快照"| ST["4. Statistics (F11)\nFPS/GPU%/面数/剔除/Pass条"]
  ENG -->|"SFC 时序与断点"| PR["5. Pass Profiler (F9) & FrameDbg (F10)\n阶段瀑布与单步断点"]
  ENG -->|"离线打包 / WS 探针"| BD["7. Build & Remote Debugger\n独立模态 (z:22500 · 仅认×/Esc)"]
```

| # | 面板名称与快捷键 | 唯一核心职责（**应该放什么**） | 严禁放入清单（**必须迁出**） | 默认态与推荐槽位 |
| :-: | :--- | :--- | :--- | :--- |
| **1** | **场景与渲染控制**<br>`Scene & Render Controls`<br>（`H` / 顶栏钮） | ① 场景/测试预设切换与模型规模选择；<br>② 观察视效模式、分辨率与帧率护温档位（`60Hz/120Hz/无上限` 单行分段）+ 常驻 1 行 `GPU %` 状态；<br>③ 渲染大类总开关（阴影/GI 档位/后效总开/蒙皮/水体）与快速跳转 Details 入口 | 严禁放逐对象光源滑块/创建钮（迁至 Outliner + Details）；严禁放各后效细参滑块与行内齿轮杂钮（迁至 Details）；严禁放完整 FPS/面数/Pass 性能表（迁至 Statistics）；严禁超过 1 行的折行按钮 | 演示页默认展开；编辑器页默认收起；**左浮/左停靠 `300px`** |
| **2** | **世界大纲**<br>`World Outliner`<br>（`O`） | ① 全场景 7 类实体层级树（平行光/点光/聚光/音频/GIVolume/后效体积/相机/网格）；<br>② 搜索过滤、`+ 新建实体`、行内显隐 Eye 与锁定 Lock；<br>③ 单击联动 Details、双击 `F` 飞镜定位、右键统一 `FtContextMenu` | 严禁塞入任何数值滑块或材质属性编辑（迁至 Details）；严禁放性能统计或渲染管线档位 | 编辑器默认展开，演示页默认关闭；**右上/左停靠 `278px`** |
| **3** | **细节检视器**<br>`Details Inspector`<br>（`I`） | **全引擎唯一属性编辑真源**：① 选中任意实体（含全部光源、后效体积、材质、相机、声源、GiVolume）均在此编辑；② 顶部搜索 + `Modified Only` + LookDev 预览球 + 多选混合态原子 Undo；③ 全量 `FtSliderRow / FtSpinNumber` 无截断自由输入 + UE 风格 `↺` 复原默认；④ 承接 `FtConfigEditorPanel` 6 域 JSON 配置视图 | 严禁放场景切换、全局帧率护温、性能遥测或资产库浏览 | 选中对象或按 `I` 打开；**右下/右停靠 `342px`** |
| **4** | **实时性能统计**<br>`Statistics`<br>（`F11`） | 纯只读紧凑遥测（合并 `V0920StatisticsPanel` 与 `FtQuickStatisticsPanel` 为唯一实现）：FPS/帧耗、CPU/GPU 硅片耗时与 `GPU 使用率 %`、分辨率与半分辨标、DrawCalls/源面与独有面/HW·SW·Impostor、三级剔除/页池、Per-Pass GPU 横向微条（防中文断字） | 严禁放任何可编辑参数滑块、开关或重排版按钮；严禁使用「收起」中文标题钮 | 烤机页默认展开，普通页按 `F11` 开；**右上浮窗 `292px`**（与大纲自动避让） |
| **5** | **管线剖析与帧调试**<br>`Pass Profiler (F9)` & `Frame Debugger (F10)` | ① `F9`：SFC 14 阶段耗时瀑布、Queue 区间徽章、单 Pass 启用/顺序重排与管线 JSON 保存；<br>② `F10`：逐 Pass 断点步进回放、黑板 RT 列表与中间通道（法线/阴影/Cluster/LOD/材质 ID）实时画布预览 | 严禁重复展示基础实体 Transform/材质属性；严禁保留旧亮紫/深蓝独立孤岛色系 | 默认关闭，调试时按 `F9 / F10` 开启；**中下/右下浮窗** |
| **6** | **内容抽屉 & 命令面板**<br>`Content Drawer (Ctrl+Space)` & `Command Palette (Ctrl+K)` | ① `Ctrl+Space`：底部 `240px` 滑出式资产浏览（模型/材质/脚本/LookDev 预设），支持 Pin 钉选与一键实例化；<br>② `Ctrl+K`：全局模糊命令检索（切换主题、切布局预设、开关全部 7 大面板、执行场景操作） | 严禁替代大纲做层级管理，严禁替代 Details 做细粒度参数调优 | 默认收起，热键即呼即隐（`z: 600 / 900`） |
| **7** | **打包发布与远程调试**<br>`Build Profiles (Ctrl+Shift+B)` & `Remote Debugger` | 独立模态工作流（5 平台打包配置、Scenes In Build、包体分析、二维码/ADB 部署；远程真机 5 标签调试台） | 严禁点击外部遮罩误关（仅认右上角 `×` 与 `Esc`）；严禁被 `FT` 菜单或其他浮窗覆盖 | 默认关闭，由 `FT` 菜单或热键触发；**居中大模态 (`z: 22500`)** |

---

## 四、第 3 篇 · 分阶段零冲突并行落地排期（审图拍板后一键立项）

| 阶段 | 负责席位与写域 | 核心交付物（单文件 `<=320L` · 0 `.innerHTML` · 0 Emoji · `--release 0 B`） | 验收标准 |
| :--- | :--- | :--- | :--- |
| **Phase A**<br>统一底座 | `TechArt`<br>`code:ftengine:ui` | ① 新建 `editor/ui-core/FtPanelFrame.js`（32px 窗头 + 固定 `▾ ↺ ×` + 右键菜单 + 6px 滚动条）与 `editor/ui-core/FtUiControls.js`（5 大 UE 控件原语）；<br>② 升级 `EditorPanelWindowManager.js` / `EditorPanelWindowHelpers.js` 停用外部按钮拼装，改对接 `FtPanelFrame` 原生句柄 | `FtPanelFrame` 4 轮 `+0/+0`；全部控件无截断 + `↺` 复原默认；3 主题实时同步 |
| **Phase B**<br>三路并行迁移 | `TechArt` (`code:ftengine:editor`)<br>∥ `FTEngineSystems` (`code:ftengine:v0920`) | ① **TA**：将 `FtSceneOutlinerPanel`、`FtInspectorPanel`、`FtDetailsInspector`、`FtQuickStatisticsPanel`、`FtPassProfilerOverlay`、`FtFrameDebuggerPanel`、`FtConfigEditorPanel` 全部迁入 `FtPanelFrame` + `FtUiTokens`，清零全部旧深蓝/电光蓝/亮紫与 Emoji；<br>② **SYS**：重构 `v0920` `#hud` 为纯净 `Scene & Render Controls`（清出光源创建/后效细参，全改单行分段/开关），将 `V0920StatisticsPanel` 收口至唯一 `FtQuickStatisticsPanel` | 全仓零硬编码 `#111829 / #4b77f5 / #a78bfa`；`v0920` 左栏 0 折行怪按钮、0 Emoji；全站 7 大面板标题栏 100% 像素级一致 |
| **Phase C**<br>红军录屏终验 | `FTEngineQA`<br>`code:ftengine` | ① 静态审计门禁：全库 `0 .innerHTML`、`0 Emoji`、`0` 旧孤岛色值、`0` 中文「收起」标题钮；<br>② 真机 E2E + H.264 MP4 实操录屏：验证 4 面板同屏拖拽/折叠/重置/换肤/无截断输入+`↺` 复原 + 全 8 门禁 100% PASS | MP4 录屏 + `1920×1080` 对比图经 `PM_Ops` 与人类主理人亲眼终审封版 |
