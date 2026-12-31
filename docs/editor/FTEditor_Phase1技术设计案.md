# `FTEditor` Phase 1 技术设计案（`FTEngine v0.0.1.13`）

> **归档状态**：`[HISTORICAL REFERENCE · 历史首版归档]` — 原 `FTEngine/ft-editor/` 已统一迁入 `FTEngine/editor/` 并升级为宋韵敦煌 `FTEditor 3.0`。现役编辑器架构、统一面板规范与层次大纲/检视器/Gizmos 契约请直接查阅：  
> [DESIGN-TA-FTEDITOR-UX-001.md](../design/DESIGN-TA-FTEDITOR-UX-001.md) ｜ [DESIGN-TA-PANEL-UNIFICATION-001.md](../design/DESIGN-TA-PANEL-UNIFICATION-001.md) ｜ [DESIGN-TA-HIERARCHY-INSPECTOR-GIZMOS-001.md](../design/DESIGN-TA-HIERARCHY-INSPECTOR-GIZMOS-001.md)

> **关联工单**：`T-20261209-007`（决策 #37 · P0）  
> **主责角色**：`FTEngineMaster`（验收：`PM_Ops`；协同写回与发包门禁：`ToolsDev` `T-20261209-008`）  
> **设计原则**：先文档、后代码；1:1 复刻 Unity 肌肉记忆；WebGL2 保底零外网 CDN；**开发态动态加载，正式发包 0 KB 物理剥离**。

---

## 1. 三层解耦架构（与游戏主逻辑 0 耦合）

`FTEditor` 位于 `FTEngine/ft-editor/`，严格拆分为**纯逻辑编辑内核 → 视口/Gizmo 渲染适配层 → 暗色轻量 DOM 工作台**三层，保证全部核心算法 100% 可在 Node.js 离线单测且绝不反向污染任何游戏玩法模块：

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ Layer 3: 暗色紧凑 DOM 工作台 (FtEditorWorkbench.js)                          │
│   TopToolbar(Scene/Prefab · Q/W/E/R · Local/World · Ctrl+S)                │
│   Left Hierarchy(分类/搜索/眼标/锁定) | Right FTInspector(Transform/PBR/    │
│   Light/绿框Collider/蓝面Walkable/右手试握) | window.__ftEditor QA 探针     │
├────────────────────────────────────────────────────────────────────────────┤
│ Layer 2: 视口与 Gizmo 渲染层 (FtEditorViewportController.js)                │
│   - 游戏内注入模式：直连外部 Three.js (THREE, scene, camera, renderer)       │
│   - 零构建独立模式：内置原生 WebGL2 3D 视口（零 npm / 零 CDN，直供 Demo）    │
│   - 射线循环点选、Q/W/E/R 3D Gizmo、绿框 Collider、蓝面 Walkable、独立舞台   │
├────────────────────────────────────────────────────────────────────────────┤
│ Layer 1: 零依赖纯逻辑编辑内核 (100% Node 可单测，零 DOM / 零 Three.js 硬绑定) │
│   EditorCommandStack.js  (Undo/Redo + 连续拖拽事务合并 Transaction Merge)   │
│   EditorCameraMath.js    (F 键包围盒聚焦 + Alt轨道/中键平移/右键WASD漫游)    │
│   PrefabStageState.js    (PrefabDefinition 编辑 + 自由朝向 + PrefabValidator)│
│   EditorSaveBridge.js    (POST /__ft-editor/save + 离线复制/导出 JSON 兜底)  │
├────────────────────────────────────────────────────────────────────────────┤
│ Dev-Only 零侵入挂载门 (mountFtEditorIfDev.js · <2KB)                        │
│   生产环境短路返回 { mounted:false }；开发态仅 ?editor=1 或按 F1 动态 import │
└────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Three.js 标准坐标系与「绝不硬锁朝向」铁律

1. **统一采用 Three.js 标准右手 Y 轴朝上坐标系**：
   - **`+X`（红）**：右侧（Right）
   - **`+Y`（绿）**：上方（Up）
   - **`-Z`（蓝虚线）**：默认前向参考（Forward）
   - 欧拉角在 `FTInspector` 中以**角度制（Degrees，XYZ 顺序）**展示与编辑，序列化 JSON 同时保留可读角度 `rotationDeg: [rx, ry, rz]`（并在运行时无损换算弧度）。
2. **严禁硬锁武器或任何构件朝向**：
   - 独立 Prefab 舞台提供 `1m` 网格标尺、标准三轴导轨及 `(0,0,0)` 手柄原点参考提示，但 **`PrefabStageState` 与 Inspector 绝不对任何轴向做强制钳制、自动归正或朝向硬锁**；
   - 人类美术/策划与 AI Agent 可按实际模型导出姿态自由输入或拖拽任意位置、任意 360° 欧拉角旋转与任意非零缩放，所调即所得、所存即所载。
3. **主角右手实时试握预览**：
   - 独立 Prefab 舞台内置「右手实时试握预览」开关，在世界原点 `(0,0,0)` 挂载标准右手参考节点（有商业资产时可挂 Synty 手/角色网格，无商业资产时自动渲染程序化前臂 + 手腕 + 握持手掌），并支持一键切换 `Idle`（待机持握）、`Attack`（挥砍弧线）、`Roll`（翻滚收臂）三态实时观察武器与手心贴合度。

---

## 3. Prefab / Scene JSON 单一真源与写回协议

1. **100% 兼容 `FTEngine/prefab-assembly/`**：
   - 编辑态对象直接映射到 `PrefabDefinition` 契约，每次修改 `colliders`、`sockets`、`visual` 均实时调用 `validatePrefabDefinition()` 输出绿/红校验徽章，防止产生“有 Mesh 无 Collider”或非法尺寸的脏数据。
   - Prefab JSON 规范示例（完全允许任意自定义 `rotationDeg`）：
     ```json
     {
       "schemaVersion": 1,
       "id": "weapon_scrap_machete",
       "name": "废土钢板砍刀",
       "category": "prop",
       "isPassThrough": true,
       "visual": {
         "glbUrl": "/shared-assets/weapons/SM_Wep_Machete_01.glb",
         "proceduralFallback": { "type": "scrap_machete", "lengthMeters": 0.72 },
         "offset": [0.015, -0.02, 0.01],
         "rotationDeg": [-82.5, 14.0, 175.0],
         "scale": [1, 1, 1],
         "doubleSided": false,
         "roughness": 0.62,
         "metalness": 0.78
       },
       "colliders": [
         { "type": "box", "offset": [0, 0.32, 0], "size": [0.08, 0.72, 0.04] }
       ],
       "sockets": {
         "grip_origin": { "position": [0, 0, 0], "rotationDeg": [0, 0, 0] },
         "blade_tip": { "position": [0, 0.72, 0], "rotationDeg": [0, 0, 0] }
       }
     }
     ```
2. **双轨安全保存协议（`EditorSaveBridge.js`）**：
   - **主轨（开发服原子落盘）**：`Ctrl+S` 向 `ToolsDev` 提供的本地 `127.0.0.1` 写回接口发起 `POST /__ft-editor/save`，请求体 `{ path: "content/data/prefabs/<id>.prefab.json", content, kind: "prefab" | "scene" }`；客户端先做白名单相对路径校验（仅放行 `content/data/prefabs/*.prefab.json` 与 `content/data/scenes/*.scene.json`，严禁 `..` 与绝对盘符）。
   - **兜底轨（零服务离线可用）**：若当前运行于纯静态预览服务器（返回 `404` 或无网络写回端点），自动优雅降级并提供一键「复制规范 JSON」与「导出 `.json` 文件下载」，绝不卡死或丢改动。

---

## 4. 开发态动态加载与正式发包 0 KB 物理剥离边界

1. **运行期游戏 1 行接入（`mountFtEditorIfDev.js`）**：
   ```js
   import { mountFtEditorIfDev } from '../vendor/FTEngine/ft-editor/mountFtEditorIfDev.js';

   mountFtEditorIfDev({
     isDev: import.meta.env?.DEV ?? (location.hostname === '127.0.0.1' || location.hostname === 'localhost'),
     getContext: () => ({ THREE, scene, camera, renderer, editableObjects, prefabs }),
   });
   ```
   - 当 `isDev === false` 时立即返回 `{ mounted: false, reason: 'production_disabled' }`，**绝不触发 `import('./FtEditorWorkbench.js')`**；
   - 当 `isDev === true` 且未带 `?editor=1` 时，仅挂 1 个极轻 `F1` 键盘监听器，不创建任何 DOM/WebGL 对象，游戏运行开销严格为 **0**；按下 `F1` 或 URL 带 `?editor=1` 时再按需异步 `import('./FtEditorWorkbench.js')`。
2. **正式发包 0 KB 物理剥离**：
   - `FTCommonTools` 打包器 `WebBundlePackager` 与审计器 `ReleaseBundleAuditor`（`T-20261209-008`）按路径规则物理排除 `**/ft-editor/**`；
   - 游戏侧采用动态 `import` + `try/catch` 静默降级，确保正式包删除整个 `ft-editor/` 目录后 **0 报错、0 字节残留**。

---

## 5. `window.__ftEditor` 调试探针契约（赋能 QA 与自动化诊断）

工作台挂载后在 `window.__ftEditor` 暴露只读与受控操作 API，供 QA 脚本自动开启绿框 Collider 截屏、切换 Prefab 舞台及验证姿态：
- `getObjects()` / `getSelected()` / `selectById(id)` / `focusSelected()`
- `setTab('scene' | 'prefab')` / `setGizmoMode('view' | 'translate' | 'rotate' | 'scale')`
- `setColliderOverlay(visible)` / `setWalkableOverlay(visible)`
- `selectPrefab(prefabId)` / `setRightHandPreview(enabled, pose)` / `setFallbackOverlay(enabled)`
- `setPrefabVisualTransform(patch)` / `undo()` / `redo()` / `exportPrefabJson()` / `getDiagnostics()`
