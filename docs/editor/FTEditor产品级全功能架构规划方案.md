# `FTEditor` 产品级全功能架构规划方案（v2.0 历史归档参考）

> **归档状态**：`[HISTORICAL REFERENCE · 已被 FTEditor 3.0 现役总案取代]` — 现役编辑器设计体系与 `v0.20.x` 实装规范请直接查阅：  
> [DESIGN-TA-FTEDITOR-UX-001.md](../design/DESIGN-TA-FTEDITOR-UX-001.md) ｜ [DESIGN-TA-PANEL-UNIFICATION-001.md](../design/DESIGN-TA-PANEL-UNIFICATION-001.md) ｜ [DESIGN-TA-HIERARCHY-INSPECTOR-GIZMOS-001.md](../design/DESIGN-TA-HIERARCHY-INSPECTOR-GIZMOS-001.md) ｜ [已完成里程碑](../plan/COMPLETED_MILESTONES.md)

> **定稿日期**：2026-12-10（经人类 `gamebox1` 审阅确认全部 4 项关键决策与三阶段排期）  
> **起草角色**：`FTEngineMaster`  
> **状态**：`[HISTORICAL REFERENCE · 已收编并升级至 FTEditor 3.0]`  
> **设计原则**：**产品级 KISS（Keep It Simple, Solid & Scriptable）**  
> **核心定位**：**Agent-First（让 Agent 看得见、调得准、彻底告别盲猜）+ Human-Friendly（人类可顺手微调与审核，非重度手工主力）**  
> **承接基线**：全面兼容并收编已落地的 [FTEditor_Phase1技术设计案.md](./FTEditor_Phase1技术设计案.md)（`v0.0.1.13`）、[FTStoryRuntime与FTEditor_Story标签页技术设计案.md](../world/FTStoryRuntime与FTEditor_Story标签页技术设计案.md)（`v0.0.1.14`）及 [FT废土引擎渲染路线与地形水体交互雾技术设计案.md](../rendering/FT废土引擎渲染路线与地形水体交互雾技术设计案.md)（`v0.0.1.21~23`）。

---

## 1. 设计总纲与核心差异化定位

传统 Unity / Unreal 编辑器面向「人类美术/策划纯手工点击」，界面层级深、状态隐式、Agent 极难稳定操控；而纯代码/手写 JSON 流程又让 Agent 陷入「闭眼盲猜坐标、光影、特效、动画时序」的困境。

`FTEditor` 的核心解法是：**「声明式 JSON 单一真源 + 统一命令总线 + 双套布局（Agent / Human）+ 上下文小编辑器」**：

1. **开发态即插即用，正式包 0 KB 物理剥离**：仅开发态动态加载，正式构建由 `WebBundlePackager` / `ReleaseBundleAuditor` 强制物理剔除。
2. **所有编辑操作皆可脚本化（Command-Driven）**：人类在界面上的每一次点击、拖拽、改值，与 Agent 通过 `window.__ftEditor.dispatch(cmd)` 发出的指令，走**完全同一套 `EditorCommandStack`**（天然支持 Undo/Redo、快照回滚与确定性复现）。
3. **所见即所得，预览优先**：每个模块（场景、动画、音频、特效、天气、昼夜、AI、地形）都必须提供**确定性时间定位 `seek(t)` + 多机位预设**，让 Agent 与人类能立即“看到结果”再落盘。
4. **严格数据/玩法解耦**：编辑器只产出跨项目通用的纯声明式 JSON（如 `*.scene.json`、`*.prefab.json`、`*.anim.json`、`*.vfx.json`、`*.weather.json`、`*.daytime.json`、`*.story.json`），游戏玩法侧通过事件与配置订阅，严禁把某单一游戏的业务逻辑硬编码进编辑器内核。

---

## 2. 自定义布局系统（双预设：`Agent` 模式 & `Human` 模式）

支持面板停靠（Docking）、折叠、宽度拖拽，并将布局持久化为 JSON（`localStorage` + 可导出 `.layout.json`），默认内置 **2 套官方布局配置**，一键切换（快捷键或 URL 参数 `?layout=agent|human`）：

| 布局模式 | 适用对象 | 布局形态与核心特性 |
| --- | --- | --- |
| **`Human` 布局** | 人类开发者微调与审视 | 经典 Unity/UE 四区可自定义停靠：左 `Hierarchy` 大纲 + 中 `Scene/Stage` 视口 + 右 `Inspector + Preview` + 下 `Asset / Timeline / Console` 可折叠抽屉；1:1 沿用 Unity 操控热键（`F` / `QWER` / 右键 `WASD` / `Ctrl+Z/Y/S`）。 |
| **`Agent` 布局** | Agent 自动化搭建、调参与截图自检 | **高信噪比大视口（视口占比 `>= 80%`）**：侧栏默认收起为极简顶栏 + 角落标准化 HUD 诊断卡（坐标尺、当前帧/时间、Gizmo 开关、FPS/DrawCall/显存预算），避免界面遮挡 3D 画面；内置一键四视图/多机位快切供截图验收，全部编辑优先走 `window.__ftEditor` 结构化指令总线。 |

---

## 3. 核心功能模块设计（1 ~ 8 + 补充闭环模块）

### 模块 1：Scene 场景视图 & UE 风格 Hierarchy 大纲（多场景 + 任意世界尺寸）

- **Scene 视口**：
  - 实时 3D 渲染预览，自由放置、复制、对齐、贴地（复用 `groundObjectToFloorY`）、旋转与缩放各类实体。
  - **可切换 Gizmos 图层**：Transform（`Q/W/E/R`）、物理碰撞盒（绿框 Collider / 蓝网可行走面 / 射线检测）、光源与音频 3D 衰减圈、相机视锥、`BoxSceneFog`/`SphereFog`/`noDeformZones` 体积盒边框、AI 导航与流场。
- **UE 风格 Hierarchy（大纲视图）**：
  - **纯逻辑文件夹容器（Folder）**：借鉴 Unreal Outliner，文件夹**不参与 3D Transform 矩阵继承**，零运行时性能开销，专用于按类别/区域分组管理（如 `01_Terrain`、`02_Buildings`、`03_Lights`、`04_Triggers`），支持一键显隐、锁定、按类型搜索筛选。
  - **真实父子空间挂接**：实体拖拽到另一实体下才建立父子 Transform 嵌套（如炮塔挂在车体上），把“逻辑归类”与“空间父子”彻底解耦。
- **多场景编辑与任意大世界尺度**：
  - 支持主世界清单（`world.manifest.json`）+ **多子场景联合加载与编辑（Multi-Scene / Sub-Scene Additive）**，可单独打开某块子场景（如室内建筑、新手村），也可同时挂载相邻多块联合编辑跨界道路、河道与光照。
  - **关于 `100m` 的正确边界**：`±100m` 整格原点漂移与区块粒度**纯粹是运行期 FP32 精度防抖与流式加载的性能机制，绝不限制场景总尺寸！** 编辑器内部全程采用 JS 原生 FP64 双精度坐标，天然支持任意尺寸（从 `30m` 室内密室到 `5km × 5km` 开放大世界），保存时按需导出单场景或按区块（如 `100m`/`200m` 可配）分块落盘。

---

### 模块 2：Inspector 属性编辑器（含小编辑器 Preview & 深度编辑器直达）

- **基础属性编辑与原子保存**：选中任意物体后，按组件区块（Transform、Mesh/Prefab、Material、Physics、Light、Audio、VFX、AI 等）展示并实时修改属性，支持批量多选同改、`Ctrl+Z/Y` 撤销重做、`Ctrl+S` 原子写回磁盘。
- **底部嵌入式「小编辑器 / Preview」（借鉴 Unity Inspector Preview）**：
  - 轻量高频调整就地完成，无需切屏打断心流（如音频试听与衰减微调、材质球 PBR/做旧实时预览、Prefab 3D 旋转缩略图、简单曲线微调）。
- **关键问题解答 Q1 — 运行期（Play）修改是否保存？**
  - **默认策略：严守 Unity 规范，Play 运行期改动默认不落盘！** 防止运行期物理撞飞、AI 乱跑、角色受伤等临时态污染正式关卡数据；进入 Play 时视口顶部呈现醒目状态条（如琥珀色 `PLAY MODE · 运行态变更不会自动保存`）。
  - **KISS 增强（借鉴 UE `Keep Simulation Changes`）**：允许在 Play 暂停或运行中，选中某个刚调出满意效果的物体/组件，点击 **「📸 保留此项回编辑态（Apply to Edit）」**——退出 Play 后仅把该项差异写入 Edit 态 Undo 栈，再由人类或 Agent 决定是否 `Ctrl+S` 落盘，兼顾绝对安全与调试爽感。
- **关键问题解答 Q2 — 按物体类型接入相关编辑器入口（点击直达）？**
  - **强烈赞同！采用「上下文驱动（Context-Driven）」架构**：主界面不常驻十几个吓人的复杂面板，而是在 Inspector 中按所选对象类型自动呈现直达入口按钮（`Open in XXX Editor ↗`）：
    - 选中 `PrefabInstance` → 底部显示预览，按钮一键进入 `Prefab 独立舞台`；
    - 选中挂有 `FTAnimation` 的实体 → 一键展开底部 `Timeline` 时间轴；
    - 选中 `VFXEmitter` → 一键打开 `VFX 配方堆栈编辑器`；
    - 选中 `StoryTrigger` → 直达既有 `Story` 标签页；
    - 选中 `RoadSpline / RiverSpline / Terrain` → 直接激活样条与地形编辑工具。

---

### 模块 3：Prefab 独立编辑器

- 承接 Phase 1 已落地的 `PrefabStageState` 独立舞台：标准 Three.js 右手三轴标尺、主角右手实时试握、商业/无商资叠加对比、任意朝向自由调校、碰撞绿框与可行走面编辑。
- 规划演进：**Prefab Variant（变体覆写）**——允许基于父级 Prefab 仅记录差异属性 JSON（如换材质/换挂载武器/调做旧参数），杜绝重复复制整份结构。

---

### 模块 4：`FTAnimation` 通用时间线动画编辑器（与角色动画的职责边界）

- **通用属性时间线（`*.anim.json`）**：
  - 极简声明式 JSON 轨道格式，可驱动任意目标的数值/向量/颜色/布尔属性：Transform（位置/旋转/缩放）、灯光强度/色温、材质 Uniform、相机运镜/FOV、UI 透明度，以及**直接作为 `DayTimeAnimation` 昼夜与雷电曲线的底层引擎**。
  - 插值模式：`step`、`linear`、`cubicBezier`、`hermite`；支持循环/单次/乒乓、速度缩放与 **确定性 `seek(timeSec)`**（Agent 可直接跳到任意关键帧截图验效）。
  - 运行期逐帧轻量采样器（零 GC、纯数学无 DOM 依赖，可独立归口运行期模块供所有游戏直接调用）。
- **关键问题解答 3.3 — 角色动画是否应设计为单独的编辑器？**
  - **结论：不造重型 3D 骨骼 K 帧制作器（那是 Blender/Maya/商业动画库的职责，自研严重违背 KISS）；而是提供一个轻量的「角色动画装配与事件预览器（Character Anim Inspector）」**（可作为 Inspector 扩展或独立轻舞台），聚焦引擎真正高频刚需的 4 件事：
    1. 浏览/切换 GLB 商业动作与 71 骨机甲程序化通道（`Idle / Walk / Run / Roll / Combat`）；
    2. 可视化微调已落地的 **`trimStart / trimEnd / loopWindow`**（一眼根治跑步循环顿挫）；
    3. 在时间轴上打 **动作事件帧（Action Events）**：判定窗 `hitWindow`、脚步声/水花触发帧 `footstep`、特效挂点帧 `vfxEmit`（直接导出供 `ActionTimeline` 消费）；
    4. 实时预览武器 `HandSocket` 手心贴合与披风/天线骨骼弹簧（`BoneSpringPhysics`）防穿模。

---

### 模块 5：音频编辑（Inspector 内嵌小编辑器）

- 遵循 KISS，不单独铺开重型音频工作台，直接以 **Inspector 小编辑器（Inline Audio Editor）** 呈现：
  - 波形简图与播放/停止/循环试听；
  - 音量、音高随机范围（`pitchJitter` 防机械重复）、淡入淡出、随机变体池（如 4 段脚步声打包为 1 个 `AudioCue` JSON）；
  - 3D 空间参数（`refDistance` / `maxDistance` / 衰减模型），选中时自动在 Scene 视口绘制半透明球形听觉范围 Gizmo；
  - 混音通道归属（`Master / BGM / SFX / Ambient / Voice`，直连 `FTCommonTools/audio-mixer`）。

---

### 模块 6：GPU 特效编辑器（`VFX` 配方堆栈 + 实时舞台）

- **关键问题解答 5-Q1 — 特效以 GPU 粒子为主，编辑器怎么设计才简单有效？**
  - **明确拒绝全自由连线节点图（Node Graph）**：传统重型自由连线 VFX 节点图虽然强大，但连线拓扑 JSON 极其冗长晦涩，Agent 极易连错类型或制造孤岛节点，维护成本极高，违背产品级 KISS；`FT-GPU-Particle`（`ft-gpu-particle`）坚持 5 段固定模块化配方堆栈。
  - **推荐最优解：「5 段固定模块化配方堆栈（Modular Stack JSON）+ 独立实时预览舞台」**：
    - **双轨运行期内核**：WebGPU 环境下走 **Compute Shader 纯 GPU 粒子**（万级粒子 0 CPU 回写）；WebGL2 环境下走 **GPU 顶点运动积分 + 复用既有的 `SharedVfxPool` 固定实例化池（显存 `+0/+0`）**，保证 SteamDeck 与 WebGL2 基线无缝一致。
    - **5 段清晰声明式 JSON 配方**（人类像调表单一样直观，Agent 读写 100% 确定无语法雷区）：
      1. `spawn`（发射）：`burst` / `rate`、发射形状（点/球/锥/盒/环形）；
      2. `init`（初态）：寿命区间、速度区间、尺寸区间、颜色与序列帧贴图（Flipbook）；
      3. `forces`（力学与场联动）：重力、阻力、简化 Curl 湍流、**直接开关接入全局风向与 `LocalInteractiveField2D` 交互场**；
      4. `overLifetime`（生命周期曲线）：尺寸曲线、颜色与透明度 Gradient、旋转角速度；
      5. `render`（渲染与硬预算）：Billboard / 拉伸射线 / Mesh 粒子、Additive 或 WBOIT 混合、深度柔边开关、**单发射器硬上限与显存预算告警**。
    - **预览舞台**：一键切换背景（纯黑 / 中灰 / 当前场景昼夜）、`1× / 0.25×` 慢放、单帧 `seek(t)`、一键触发 Burst、实时粒子数监控条。

---

### 模块 7：天气编辑器（雨 / 雪 / 风 / 雷 + 玩法机制联动）

- **基态约定**：晴天作为默认无叠加基态，无需单独编辑；聚焦配置 **雨（Rain）/ 雪（Snow）/ 风（Wind）/ 雷电（Thunder）** 4 类天气及组合预设（`*.weather.json`）。
- **每套天气预设统一包含 5 层声明式配置**：
  1. **状态转移概率表（Weather Scheduler）**：配置各天气持续时长区间、出现概率权重及平滑过渡时间（如 晴 → 风/阴 → 雨 → 雷雨 → 晴），支持按大世界区域（沼泽/沙原/高地）覆写概率。
  2. **地面与物体渲染支持（直连 Phase F1~F3 已有引擎底座，零重造）**：
     - **雨**：直接驱动 `FT_PBR` 湿润覆写（Albedo 压暗 + Roughness 压低至 `0.20`）+ 地面水洼积水权重 + 分档雨涟漪（高配法线微扰 / 移动省电轨自动关法线仅保留水洼反光与落雨粒子，规避高耗计算）；
     - **雪**：基于片元 `worldNormal.y` 顶面积雪覆白阈值 + 粗糙度调整（极低 GPU 开销，手机无压力）；
     - **风**：统一驱动全局 `windDir + windStrength`，同步联动地表日式草浪、0~60m 草丛倒伏摇摆、树木顶点风摆、浓雾 `AdvectDecay` 顺风回笼方向与风沙粒子；
     - **雷电**：挂接模块 4 `FTAnimation` 强度曲线，驱动太阳/曝光瞬时暴涨闪白 + 闪电特效束 + 按距离延迟触发雷声音效（极省性能）。
  3. **空中特效绑定**：引用模块 6 的 GPU 粒子配方（雨丝/落雪/沙尘）。
  4. **环境音效绑定**：引用模块 5 的环境音循环与远雷随机池。
  5. **玩法机制钩子字典（Gameplay Modifiers）**：纯数据参数表（如 `enemyPatrolRateScale: 0.6`、`playerExploreSenseScale: 1.25`、`stealthMaskBonus: 0.2`、`electricDamageBonus: 0.15`），天气切换时通过统一事件广播给具体游戏项目按需响应。

---

### 模块 8：昼夜编辑器（多套预设 + 运行期单套驱动）

- **多套预设、单套运行**：支持制作多套昼夜方案（`*.daytime.json`，如《废土常态24h》《赤红沙暴昼夜》《辐射阴霾日》），运行期同一时刻仅激活 1 套，跨区域或剧情切场时支持平滑插值过渡。
- **直接复用 `FTAnimation` 轨道底层（呼应 `DayTimeAnimation` 理念）**：
  - 统一 `00:00 ~ 24:00` 时间轴，内置 **6 个常用时段锚点（黎明 / 上午 / 正午 / 下午 / 傍晚 / 夜晚换月亮）**；
  - 驱动轨道：主光源（日/月）仰角与方位角、主光颜色与强度、半球环境光、`SphereFog` 远近雾色与太阳 Mie 散射色、天空渐变、后期曝光。
  - **与 Phase C 静动分离 CSM 阴影原生协同**：配置太阳静态阴影重绘阈值（如太阳角度变化 `>= 3°` 或跨时段节点才触发静态 CSM 切片刷新），平时太阳静止/微动保持 **0 DrawCall** 静态阴影开销。
  - 编辑器提供 **24h 实时拖动时间条 + 一键三时辰快切（正午/黄昏/深夜）**，极大便利 Agent 截屏验收全天光影。

---

### 模块 9：AI 导航与群落可视化编辑器

- **直连已验收的 `ai-kit`（`HierarchicalFlowField` 2.5D 多层寻路 + `GridAStar`）与 `scene-spatial`**：
  - **多层导航可视化**：在 Scene 中按 `floorId` 分层高亮可行走网格、不可通行红障、道路低代价绿格、浅水高代价黄格与跨楼层楼梯/跃落 `VerticalPortal` 箭头。
  - **群体流场与寻路实时验证**：叠加绘制群体 `FlowField` 向量箭头（直观排查怪群卡门/卡墙死角），支持点选 A→B 实时画出 A* 折线并随障碍物拖拽即时刷新。
  - **群落与巡逻编排**：可视化编辑巡逻路线（Patrol Spline）、领地/刷新区（Spawn Volume）、警戒半径与小队编组标签，直接导出至场景 JSON。

---

### 模块 10：补充的 5 项关键闭环拼图（防遗漏）

对照目前已落地的 `FTEngine v0.0.1.1 ~ v0.0.1.23` 全部能力，建议将以下 5 项纳入同一工作台框架，补齐最后短板：

1. **地形 / 道路河道样条 / 雾盒画笔工具（World & Spline Tools）**：
   - 直接服务 Phase F1~F3：拖拽编辑 `RoadSpline` / `RiverSpline` 控制点实时查看 4 联动（压平/贴图/去草/寻路代价）、框选 `noDeformZones` 安全区禁炸范围、放置调整 `BoxSceneFog` / `WarFog` / `SphereFog` 区域盒。
2. **资产与 Prefab 浏览器（Asset Palette，直连 `SharedAssets/catalog.json`）**：
   - 底栏分类检索（建筑、载具、角色、道具、特效配方、音效、天气/昼夜预设），支持点击或拖入 Scene，内置 **商资 / `--no-commercial` 兜底** 一键切换检视。
3. **材质与 PBR 预设微调（Material Inspector 小编辑器）**：
   - 直连 `FT_PBR`（6 套 Uber-Shader 族、废土做旧四参、`ORM` 双档、湿润测试滑块），在 Inspector 底部实时球体预览并保存材质 JSON。
4. **剧情编辑器（已有 `Story` 标签页）统一收编**：
   - 将 `v0.0.1.14` 已落地的 `Story` 竖向指令卡片流整合为标准工作区标签页，与场景拾点、动画播放、天气/昼夜切换指令打通。
5. **`Agent Automation Bridge`（`window.__ftEditor` 统一指令桥与确定性视觉自检协议）**：
   - 提供精简正交的脚本 API：`loadScenes` / `setLayout('agent'|'human')` / `dispatch(cmd)` / `seek(t)` / `setCameraPreset` / `setGizmos` / `getDiagnostics` / `save`；
   - 让 Agent 能以确定性闭环完成 **「生成/修改 JSON → 实时渲染多角度/多时段预览 → 截图目检 → 精准微调 → 原子落盘」**，彻底消灭“盲猜”成本。

---

## 4. 统一声明式 JSON 数据契约草案（供跨席评审与实现对齐）

所有编辑产物均为纯文本、无引擎对象强耦合、可 Git Diff 审阅的声明式 JSON（通过既有 `127.0.0.1` 白名单 `POST /__ft-editor/save` 原子落盘）：

| 资产类型 | 建议路径规范 | 顶层核心字段 |
| --- | --- | --- |
| **编辑器布局** | `*.layout.json` / `localStorage` | `{ schemaVersion, preset: 'agent'\|'human', viewportMinRatio, docks: { left, right, bottom }, gizmoToggles }` |
| **世界清单与多子场景** | `content/data/worlds/*.world.json` + `content/data/scenes/*.scene.json` | World: `{ worldId, chunkSizeMeters, subScenes: [{ id, path, kind: 'semantic'\|'chunk', bounds, activeByDefault }] }`；Scene: `{ sceneId, folders: [{ id, name, parentFolderId, visible, locked }], entities: [{ id, prefabId, folderId, parentEntityId, transform, overrides, components }] }` |
| **通用属性动画** | `content/data/animations/*.anim.json` | `{ animId, durationSec, loopMode: 'once'\|'loop'\|'pingpong', tracks: [{ targetPath, property, interp: 'step'\|'linear'\|'cubic', keys: [{ t, v, inTan?, outTan? }] }], events: [{ t, name, payload }] }` |
| **5 段式 GPU 特效配方** | `content/data/vfx/*.vfx.json` | `{ vfxId, maxParticles, backendHint: 'auto', spawn, init, forces: { gravity, drag, curlStrength, useGlobalWind, useInteractiveField }, overLifetime: { sizeCurve, colorGradient }, render: { mode, blend, softDepth } }` |
| **天气预设与转移表** | `content/data/weather/*.weather.json` | `{ weatherSetId, transitionSec, states: { clear, rain, snow, wind, thunder }, transitions: { from: { to: weight } }, visuals: { wetness, snowNormalY, windDir, windStrength, thunderAnimId, vfxId, audioCueId }, gameplayModifiers: { enemyPatrolRateScale, playerExploreSenseScale, ... } }` |
| **昼夜曲线预设** | `content/data/daytime/*.daytime.json` | `{ daytimeId, cycleDurationSec, csmStaticUpdateAngleDeg, animTrackRefOrInline, anchors: ['dawn','morning','noon','afternoon','dusk','night'] }` |
| **音频提示池** | `content/data/audio/*.audio.json` | `{ cueId, bus: 'BGM'\|'SFX'\|'Ambient'\|'Voice', clips: [...], volume, pitchJitter: [min, max], spatial3d: { enabled, refDist, maxDist } }` |

---

## 5. 审定三阶段落地路线图与量化验收门禁

| 阶段 | 聚焦主题 | 核心交付范围（遵循产品级 KISS） | 关键量化验收门禁 |
| --- | --- | --- | --- |
| **Stage 1：工作台底座升级与 `FTAnimation`** | 架构定型 + 通用时间线底座 | ① 自定义布局与 `Agent`/`Human` 双套配置（`Agent` 视口 `>= 80%` + `window.__ftEditor` 指令桥）；<br>② UE 风格纯逻辑 Folder 大纲 + 多子场景混合加载（语义区 + 分块）+ FP64 任意尺寸支持；<br>③ Inspector 上下文直达入口 + Play 模式默认不保存与「单物体 Apply 回编辑态」；<br>④ **`FTAnimation` 通用属性时间线运行期内核与编辑器时间轴**（含确定性 `seek(t)` 与事件帧）。 | ① 零破坏兼容既有 `FTEditor` 与 `Story` 全部单测；<br>② `Agent`/`Human` 布局切换与多场景加载 0 报错、`Ctrl+Z/Y` 全链路回退；<br>③ Play 修改退出后 100% 还原，手动 Apply 项精确写入 Edit 态；<br>④ `FTAnimation` 逐帧采样与 `seek(t)` 误差 `< 1e-5`、0 运行期 GC。 |
| **Stage 2：昼夜 + 天气 + 音频小编辑器** | 大世界氛围与玩法钩子联调 | ① **昼夜编辑器**（多套 `*.daytime.json` / 运行期单套驱动 / 复用 `FTAnimation` + 6 时段锚点 + 联动 Phase C 静动分离 CSM 太阳角度阈值）；<br>② **天气编辑器**（雨雪风雷 4 态 + 转移概率表 + 湿润/法线积雪/全局风/雷电曲线 + `gameplayModifiers` 纯数据事件广播）；<br>③ **音频 Inspector 小编辑器**（波形试听/音高抖动/3D 衰减圈 Gizmo）。 | ① 昼夜 24h 拖动与正午/黄昏/深夜三时辰一键切图 0 报错，太阳未达阈值时静态 CSM `0 DrawCall`；<br>② 雨/雪/风/雷平滑切换，雨天自动驱动 `FT_PBR` 湿润与移动省电关法线，风向同步驱动草浪/草丛/雾回笼；<br>③ 音频小编辑器直连 `audio-mixer` 且 0 额外独立窗口。 |
| **Stage 3：GPU 特效堆栈 + AI 可视化 + 世界样条与角色预览** | 视觉特效与大世界量产闭环 | ① **5 段式 GPU VFX 配方堆栈编辑器与实时预览舞台**（WebGPU Compute + WebGL2 复用 `SharedVfxPool` 显存 `+0/+0`）；<br>② **AI 导航与群落 FlowField 叠层编辑器**（直连 2.5D `HierarchicalFlowField` + A→B 实时测路 + 巡逻折线）；<br>③ 角色动画裁剪/事件预览器 + 地形/道路河道样条/雾盒交互工具 + 资产浏览器与材质小编辑器。 | ① VFX 配方 4 轮高频爆发显存 `+0/+0`，禁 WebGPU WebGL2 保底轨与高配轨表现一致；<br>② AI 多层导航格、`VerticalPortal`、FlowField 向量与实时 A* 路径实机可见；<br>③ 正式发包 `ReleaseBundleAuditor` 审计 `ft-editor/**` 严格 `0 KB` 残留。 |

---

## 6. 人类 `gamebox1` 已拍板定案的 4 项核心决策（2026-12-10）

1. **多场景切分方式**：**已定案采用「语义子场景 + 固定区块混合」模式**——核心玩法区按语义命名（如 `steelbone_village.scene.json`），超大开放荒野按可配固定网格（如 `200m`）分文件，编辑器内部全程 FP64 无尺寸上限。
2. **Play 运行期保存策略**：**已定案采用「默认不保存 + 单物体手动 Apply 回编辑态」混合模式**——兼顾绝对防污染与实操微调效率。
3. **VFX 编辑器形态**：**已定案采用「5 段固定配方堆栈 JSON（无连线节点图）+ 实时 3D 预览舞台」**——兼顾 WebGPU Compute / WebGL2 池化双轨与 Agent 100% 确定性读写。
4. **三阶段实施排期**：**已定案按 `Stage 1 → Stage 2 → Stage 3` 顺次推进**——优先打通双布局、UE 大纲/多场景与 `FTAnimation` 底座，直接为 Stage 2 昼夜/雷电与后续全线能力提供统一内核。

> **归档注记**：本 v2.0 规划已完成历史使命，后续全部演进由 `FTEditor 3.0` 现役总案 [DESIGN-TA-FTEDITOR-UX-001.md](../design/DESIGN-TA-FTEDITOR-UX-001.md) 与 [docs/plan/ROADMAP.md](../plan/ROADMAP.md) 统一承接。
