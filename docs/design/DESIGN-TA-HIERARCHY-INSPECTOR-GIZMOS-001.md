# DESIGN-TA-HIERARCHY-INSPECTOR-GIZMOS-001 · Unity/UE 标准层次大纲、GameObject+Components 纯净检视器、视角小组件收缩与 Gizmos 设置面板总案

- **文档编号**：`DESIGN-TA-HIERARCHY-INSPECTOR-GIZMOS-001` | **版本**：`v1.0`（决策 #168 · 先看图再重构 · 纯设计零改业务源码）
- **延续基线**：严格继承 `DESIGN-TA-PANEL-UNIFICATION-001`（`FtPanelFrame` `32px` 窗头 `[▾][↺][×]`、`FtUiControls` 5 大原语、宋韵敦煌「玄墨天青」默认三主题令牌、0 Emoji、0 旧深蓝、0 动态 HTML 拼接、`--release 0 B`）
- **双轨交付审定件**（仅存 git-ignored `FTEngine/tmp/d168-hierarchy-inspector-gizmos-preview/`，0 二进制入 Git）：
  - 离线可点原型页：`fteditor-hierarchy-inspector-gizmos-preview.html`（零外链，支持父子大纲勾选/禁用连带灰度、GameObject Active 联动、Transform/组件折叠与 `+ Add Component`、视角球右上角一键收缩/展开、Gizmos 设置实时驱动 3D 视口线框透明度与原色/主题色/自定义色）；
  - 高清展板 01（`1920×1080`）：`01_hierarchy_inspector_unity_ue_alignment.png`（旧扁平大纲/杂糅检视器 vs 新 Unity/UE 多级父子纯灰度大纲 + 纯净 `GameObject + Components` Inspector）；
  - 高清展板 02（`1920×1080`）：`02_viewcube_collapse_and_gizmos_settings.png`（右上角相机视角球展开态 vs `28×28px` 收缩态 + `Gizmos` 设置面板实景与视口线框实时透明度/配色对照）。

---

## 一、第 1 篇 · 相机透视小组件收缩规范（`FtSceneOrientationGizmo`）

### 1.1 现役痛点诊断
现役 `editor/FtSceneOrientationGizmo.js` 固定常驻于 `top:52px; right:12px`（`width:86px`, `z-index:19300`），且仍残留旧深蓝配色（`rgba(9,15,28,0.82)` / `#38bdf8`），无法收起，高频遮挡右上角 `Statistics` / `Outliner` / `Config` 窗头按钮。

### 1.2 双态形态与交互契约（100% 接入 `FtUiTokens`）
| 状态 | 尺寸与视觉解剖 | 交互与持久化契约 |
| :--- | :--- | :--- |
| **展开态 (`expanded`)** | `88×104px` 圆角浮卡（`--ft-surface` + `1px solid var(--ft-border)`），内含 `74×74px` 3D 六向坐标轴球（`X/Y/Z` 正负轴点击对齐六向标准视角）+ 底部 `透视 Persp / 正交 Iso` 切换胶囊；**右上角内嵌 `18×18px` 极简收缩小图标按钮**（`12px` 单色 SVG `minimize-2`，悬停 `--ft-bg-3` + `--ft-accent-hi`，带 `aria-label="收缩相机视角小组件"`） | 点击右上角收缩小图标 150ms 丝滑切入收缩态；点击中心块或底部胶囊切 `Persp ↔ Iso`；静止零 DOM 写入 |
| **收缩态 (`collapsed`)** | 极简 **`28×28px`** 半透明圆角小胶囊（`--ft-surface`，默认 `opacity:0.78`，悬停 `1.0` + `--ft-border-focus`），中央绘 `14px` 3D 轴线框 SVG，右下角 `6px` 柔点色标示投影态（天青=透视 / 泥金=正交） | 单击即刻展开回 `88×104px`；`title` 提示当前视角与投影模式 |

- **持久化与防重叠协同**：收缩状态写入 `localStorage['ft.editor.orientationGizmoCollapsed']`；当右上角有 `Outliner / Statistics / Config` 浮窗打开且坐标贴近 `right <= 108px && top <= 164px` 时，支持自动建议避让或由用户一键收缩至 `28×28px` 释放全部右上角空间。

---

## 二、第 2 篇 · `Gizmos` 设置面板规范（`FtGizmoSettingsPanel` + 数据契约）

### 2.1 双入口与窗口规范
1. **视口工具栏主入口（对齐 Unity SceneView）**：在 `FtGizmoToolbarWidget` 右侧（同时将工具条整体迁入宋韵敦煌 `FtUiTokens` 清零旧 `#090f1c/#38bdf8`）新增 **`Gizmos | ▾`** 分体按钮——左半点击一键全局开关全部 Gizmos，右半 `▾` 弹出/收起 `FtGizmoSettingsPanel`；
2. **菜单与快捷键入口**：`FT → 视图 → Gizmos 设置...`（快捷键 `Shift+G`），面板严格采用 **`FtPanelFrame` `32px` 窗头 `[▾][↺][×]`**（宽度 `308px`，支持悬停拖拽/贴边/收起）。

### 2.2 控件结构（100% 复用 `FtUiControls`）
- **全局渲染分组（Global Display）**：
  1. `显示场景 Gizmos`（`FtToggleRow` 总开关，关态隐藏全部辅助线与图标，保留 Transform 操控手柄可选）；
  2. `线条透明度 Alpha`（`FtSliderRow`：`0.05 ~ 1.00`，默认 `0.78`，无截断自由数值 + 金亮 `↺`）；
  3. `配色模式`（`FtSegmentedGroup` 严格 3 项单行零折行：`对象原色` / `主题统一` / `自定义`）；选择 `自定义` 时展开单行色块与 HEX 输入；
  4. `线宽 (px)`（`FtSliderRow`：`0.5 ~ 4.0`，默认 `1.5` + `↺`）与 `图标缩放`（`FtSliderRow`：`0.5 ~ 2.0`，默认 `1.0` + `↺`）；
  5. `穿透几何遮挡 (X-Ray)` 与 `显示 3D 名称标签`（`FtToggleRow`）。
- **类别显隐与独立配色分组（Categories · 8 大标准项）**：
  每行采用紧致 4 列网格 `[14px 勾选框] [14px SVG + 类别名] [16×16 原色/自定义色块] [20px ↺]`：
  `平行光 (DirectionalLight)` / `点光源 (PointLight)` / `聚光灯 (SpotLight)` / `相机视锥 (Camera)` / `3D 声源范围 (AudioSource)` / `GI 探针体积 (GiVolume)` / `选中包围盒 (SelectionBounds)` / `世界参考网格 (WorldGrid)`。

### 2.3 `FtGizmoSettingsSpec` JSON Schema 数据交集契约
```json
{
  "$schema": "ft.editor.gizmo-settings/v1",
  "enabled": true,
  "lineOpacity": 0.78,
  "colorMode": "original",
  "customColor": "#72A6B9",
  "lineWidthPx": 1.5,
  "iconScale": 1.0,
  "xrayThroughGeometry": true,
  "showLabels": true,
  "categories": {
    "directionalLight": { "visible": true, "colorOverride": null },
    "pointLight":       { "visible": true, "colorOverride": null },
    "spotLight":        { "visible": true, "colorOverride": null },
    "camera":           { "visible": true, "colorOverride": "#72A6B9" },
    "audio":            { "visible": true, "colorOverride": "#5A9478" },
    "giVolume":         { "visible": true, "colorOverride": "#C49B5C" },
    "selectionBounds":  { "visible": true, "colorOverride": null },
    "worldGrid":        { "visible": true, "colorOverride": null }
  }
}
```
> 架构边界：`FtGizmoSettingsStore` 负责持久化（`localStorage['ft.editor.gizmoSettings.v1']`）与发布快照；`WebGpuGizmo2dOverlay / WebGpuGizmo2dSvgRenderer / ThreeTransformGizmoOverlay / FtSceneCameraFrustumOverlay` 仅只读消费此 JSON 快照计算颜色、透明度、线宽与图标缩放，零反向 DOM 依赖。

---

## 三、第 3 篇 · Unity/UE 标准多级层次大纲（`Hierarchy`）规范

### 3.1 现役痛点诊断
现役 `FtSceneOutlinerPanel` 将场景强拆为硬编码扁平分类卡片（`光源·Lights / 音频·Audio / 体积与后效·Volumes`），不体现真实父子层级；同时在每行右侧堆砌 `已禁用 / 关 / 静音 / 点光 / 聚光 / 21° / 65m` 等冗杂文字胶囊，破坏扫描韵律。

### 3.2 树形层级架构与「禁用纯灰度 · 零状态词」视觉铁律
```text
[▾] [scene-svg]  Canyon_Valley_Main                        (Root Scene)
 ├──[▾] [folder] Lighting
 │   ├── [sun]   Directional Light                         (activeInHierarchy=true -> --ft-text-1)
 │   ├── [bulb]  Shrine_WarmPoint_01                       (activeSelf=false -> 整行纯灰度 opacity:0.44)
 │   └── [cone]  Alcove_Spot_Key
 ├──[▾] [folder] Environment                               (activeSelf=true)
 │   ├── [mesh]  Canyon_Terrain_VM
 │   └──[▾] [group] Statues_Group                          (activeSelf=false -> 父关连带全部子级纯灰度!)
 │       ├── [mesh] Lucy_Marble_Hero                       (activeInHierarchy=false -> 自动继承灰度)
 │       └── [mesh] Guardian_Pillar_01                     (activeInHierarchy=false -> 自动继承灰度)
 ├──[▾] [folder] Cameras & Audio
 │   ├── [cam]   MainCamera
 │   └── [audio] Canyon_Wind_Ambience
 └──[▾] [folder] Volumes
     ├── [cube]  Canyon_Alcove_GiVolume
     └── [fx]    PostProcessVolume                         (行尾彻底零「已禁用/关/点光」文字胶囊!)
```

- **5 条硬性视觉与交互规则**：
  1. **真多级父子嵌套与缩进引导线**：每深 1 级左缩进 `14px`，沿每级祖先绘 `1px solid var(--ft-border-subtle)` 竖向树线，父节点左置 `14×14px` 折叠三角 `▸/▾`（无子节点留 14px 对齐空位）。
  2. **左侧 `14px` 单色 SVG 传达类型**：对象类型完全由 `FtIconRegistry` `14px` 单色线框 SVG 图标表达（太阳/灯泡/聚光锥/相机/声波/网格立方体/后效棱镜/文件夹/Prefab 蓝青徽标），**绝不用文字重复标注「点光/聚光/音频」**。
  3. **禁用物体纯灰度表达（红线）**：当 `!activeInHierarchy`（自身 `activeSelf===false` 或任意祖先禁用）时，整行施加 `opacity: 0.44; filter: saturate(0.15)` 呈纯净低对比灰阶；父节点启用时子节点独立灰显，父节点禁用时整棵子树连带灰显——与 Unity Hierarchy 视觉语义 100% 等价。
  4. **彻底清零行尾冗余状态文字胶囊（红线）**：**永久删除行尾「已禁用 / 关 / 开 / 静音 / 点光 / 聚光 / 总表 / 21° / 65m」等状态胶囊**！行尾静息态保持 100% 干净留白；仅在行悬停（`hover`）或锁定态显现极简 `16px` 幽灵图标按钮（`Eye` 切 `activeSelf` / `Lock` 切 `editorLocked`），不喧宾夺主。
  5. **完整编辑交互**：顶栏保留 `[+ 新建实体菜单]` + 搜索框（实时匹配高亮路径并自动展开祖先）；支持单击联动 Inspector、双击 `F` 飞镜聚焦、多选（`Ctrl / Shift`）、拖拽改父子（Reparent，发 `FT_TRANSACTION_OPS.REPARENT`）与统一右键菜单。

### 3.3 `FtHierarchyNode` 数据交集契约
```json
{
  "$schema": "ft.editor.hierarchy-node/v1",
  "id": "go_lucy_hero",
  "name": "Lucy_Marble_Hero",
  "parentId": "go_statues_group",
  "children": [],
  "activeSelf": true,
  "activeInHierarchy": false,
  "locked": false,
  "isStatic": true,
  "isPrefab": false,
  "nodeKind": "mesh | directional_light | point_light | spot_light | camera | audio | gi_volume | postprocess | folder",
  "tag": "HeroAsset",
  "layer": 0,
  "componentTypes": ["Transform", "FtVirtualMeshRenderer", "FtPbrMaterial"]
}
```

---

## 四、第 4 篇 · Unity/UE 标准 `Inspector`（`GameObject` + `Components`）规范

### 4.1 单一职责红线：彻底移除「场景对象快速选择」下拉框
- **为什么必须删除**：对象选择职责唯一归属 **Hierarchy（大纲）** 与 **3D Scene Viewport（点选/框选）**；在 Inspector 顶部塞入「场景对象快速选择 65 项」下拉框既破坏单一职责，又占用宝贵首屏高度，还造成用户混淆「当前到底以大纲还是下拉框为准」。
- **空态规范**：当场景未选中任何对象时，Inspector 主体仅居中展示极简空态卡片（`24px` 线框图标 +「未选中场景对象 · 在世界大纲或 3D 视口中点击任意物体」），零多余控件。

### 4.2 严格两段式架构（外挂 `FtPanelFrame` `32px` `[▾][↺][×]` + 搜索 & `仅看已改`）

```mermaid
flowchart TB
  HDR["FtPanelFrame 32px 窗头: [icon] 细节检视器 · Inspector [I]   [▾][↺][×]"]
  FLT["工具条: [过滤属性 / 组件...]  [仅看已改]"]
  GO["段 1 · GameObject 固定头部卡\n首行: [✓ Active] [16px SVG] [可编辑对象名输入框] [☐ Static]\n次行: Tag [MainLight ▾]   Layer [1: Lighting ▾]"]
  C1["段 2 · Component 1: Transform (必有·不可删)\nPosition / Rotation° / Scale (无截断 FtVec3Row + X/Y/Z 色条 + ↺)"]
  C2["Component 2: Directional Light (FtLightComponent)\n[▾][✓][sun] Directional Light   [↺][⋮]\nColor / Intensity / Kelvin / Shadow Softness / CSM (无截断 + 金亮 ↺)"]
  C3["Component 3..N: MeshRenderer / Material / Camera / Audio / GiVolume / PostProcess"]
  ADD["底部通栏主钮: [ + Add Component ] -> 可搜索组件选择浮层 (BUILTIN_COMPONENT_SCHEMAS)"]
  HDR --> FLT --> GO --> C1 --> C2 --> C3 --> ADD
```

1. **段 1 · `GameObject` 头部卡（固定置顶于滚动区上方，不随组件滚动消失）**：
   - **首行**：`[Active 复选框]`（直连 `SET_ACTIVE`，取消勾选立即 0ms 同步将大纲对应行与所有子级切为纯灰度！）+ `16px` 节点类型 SVG + **可编辑名称文本框**（回车/失焦提交重命名事务）+ `[Static 静态标记复选]`；
   - **次行**：2 列等宽 `Tag` 选择器（`Untagged / MainCamera / MainLight / Environment / HeroAsset / AudioZone`）+ `Layer` 选择器（直连 `FtLayerRegistry` 32-bit 图层掩码，如 `0: Default / 1: Lighting / 2: Props / 3: Volumes / 4: VFX`）。
2. **段 2 · `Components` 组件折叠栈（100% 消费 `FtUiControls`）**：
   - **固定首组件 `Transform`**：恒排首位且不可删除，展示 `位置 Position`、`旋转 Rotation°`、`缩放 Scale` 三行 `FtVec3Row`（无截断自由输入、X 朱砂 / Y 石绿 / Z 天青轴色条、标签左右拖拽微调、偏离默认金亮 `↺`）。
   - **真实挂载组件列表**：根据对象的 `components[]` 动态渲染标准折叠卡（`28px` 头部：`[▾ 折叠] [✓ 独立启用] [13px SVG] [组件名称] [↺ 复原整组默认] [⋮ 复制/重置/移除组件]`），涵盖：
     - `Light`（`Directional / Point / Spot`）：色温/颜色/强度/衰减/半径/内外锥角/阴影柔度；
     - `Mesh Renderer` & `Material (FT_PBR)`：网格源/阴影投射接收/Canvas 2D LookDev 预览色球/Roughness/Metallic/BaseColor；
     - `Camera` / `Audio Source` / `GI Volume` / `Post Process Volume`：统一 `FtSliderRow / FtToggleRow / FtSegmentedGroup`，0 硬截断、0 Emoji。
   - **底部 `+ Add Component` 扩展入口**：通栏主按钮，点击弹出可搜索组件面板（读取 `BUILTIN_COMPONENT_SCHEMAS` 按 `Rendering / Lighting / Audio / Physics / Volumes / Scripts` 分组），支持事务化增删与 `Ctrl+Z/Y` 撤销重做。

---

## 五、第 5 篇 · 分阶段零冲突并行落地排期（人类审图拍板后一键立项）

| 波次 | 负责席位与写域 | 核心交付内容（单文件 `<=340L` · 0 `.innerHTML` · 0 Emoji · `--release 0 B`） | 验收与 MP4 录屏重点 |
| :--- | :--- | :--- | :--- |
| **Wave 1A**<br>底座与契约 | `FTEngineMaster`<br>`code:ftengine:core` | ① `GameObject` 补齐 `tag / layer / isStatic` 序列化与 `FtHierarchyNode` 快照适配助手；<br>② 导出 `FtGizmoSettingsSpec` 默认配置与校验器（L0 零 DOM） | 树快照父子禁用连带 `activeInHierarchy` 100% 精确；序列化往返 0 丢字段 |
| **Wave 1B**<br>4 大 UI 落地 | `TechArt`<br>`code:ftengine:editor` | ① `FtSceneOrientationGizmo.js` 升级宋韵敦煌令牌 + 右上角 `18×18` 收缩钮与 `28×28` 收缩态；<br>② 新建 `FtGizmoSettingsPanel.js` + `FtGizmoToolbarWidget` 宋韵化并接入 `Gizmos \| ▾` + `WebGpuGizmo2dSvgRenderer` 消费 `lineOpacity / colorMode / categories`；<br>③ 升级 `FtSceneOutlinerPanel` / `FtUnifiedHierarchyPanel` 为真父子层次树（禁用纯灰度 + 0 行尾状态词胶囊）；<br>④ 升级 `FtInspectorPanel` 删「快速选择」改为 `GameObject 头部 + Components 折叠栈 + Add Component` | 单测 4 轮 `+0/+0`；静态扫描 `0` 处 `快速选择` / `0` 处行尾禁用文字胶囊 / `0` 旧深蓝 |
| **Wave 1C**<br>v0920 实装 | `FTEngineSystems`<br>`code:ftengine:v0920` | 将 `v0920` 场景对象适配为多级父子 `Hierarchy` 树节点（`Lighting / Environment / Statues / Cameras / Volumes`）并把 `GizmoSettings` 实时灌入视口光源与相机 Gizmo 渲染 | `v0920` 真机点击 Active 0ms 连带灰显大纲；Gizmos 透明度/原色切换即时生效 |
| **Wave 2**<br>红军录屏终验 | `FTEngineQA`<br>`code:ftengine` | 全站回归 + 录制 2 支 `1440×810` H.264 MP4 实操录屏：① 大纲父子折叠/禁用纯灰度连带 + Inspector `GameObject + Components` 无快速选择；② 视角球右上角一键收缩展开 + Gizmos 面板实时调透明度/类别显隐/原色切换 | 全部 8 门禁 100% PASS + `PM_Ops` 亲眼审片封版 |
