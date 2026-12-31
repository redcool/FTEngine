# FTEngine v0.6.2 + FTCommonTools v0.1.6 演进设计案：时间系统、双屏编辑器、极简不旋转相机与 Hybrid OOP/DOD 底座

> **归档状态**：`[HISTORICAL REFERENCE · v0.6.2.0 已落地归档]` — 本阶段全部能力已汇入现役主线，最新全景与演进请直接查阅 [FTEngine 路线图](../plan/ROADMAP.md)、[已完成里程碑](../plan/COMPLETED_MILESTONES.md) 与 [FTEditor 3.0 总案](../design/DESIGN-TA-FTEDITOR-UX-001.md)。

- **文档编号**：`DESIGN-ENG-ARCH-3.1`
- **状态**：`[v1.0 IMPLEMENTED]`（决策 #86 Wave 1A `FTEngine v0.6.2.0` 已落地，成熟度 `[ENGINE_READY · 待 GW/RPG 实战磨练]`）
- **适用模块**：`FTEngine/core/TimeManager.js`、`FTEngine/rendering/post-process/{PauseBoxBlurPass,PostProcessShaderSources,ThreePostProcessComposer}.js`、`FTEngine/world/camera/{CameraInputFeelComponent,CameraLockOnMath,CameraTargetPipelineComponent}.js`、`FTEngine/editor/{EditorSceneCamera,EditorContextMenu,DualWindowEditorBridge,ComponentInspectionHelper,ObjectInspectionModel,ObjectInspectorPanel,createUnityEditorWorkspace,mountFtDevToolsDefault}.js`

---

## 一、五项核心能力落地总览

### 1. Unity 风格统一时间管理（`FtTime`）与全平台 `ESC` 游戏暂停
- **L1 `FTEngine/core/TimeManager.js`（`createTimeManager` / `createFtTime`）**：
  - 提供 `timeScale`（`0` 暂停 / `1` 正常 / 顿帧慢放）、`deltaTime`（`unscaledDeltaTime * timeScale`，硬上限 `<= 0.05s`）、`unscaledDeltaTime`（驱动暂停菜单、BoxBlur 淡入淡出与 `EditorSceneCamera` 永不冻结）、`fixedDeltaTime = 1/60`、`frameCount`、`simFrameCount` 与 `stepOneFrame()`；
  - 采用 **多源暂停原因栈**（`pushPause('esc_menu' | 'editor_pause' | 'tab_blur' | 'modal')` / `popPause(reason)`），彻底杜绝 `ESC` 暂停与 `FTEditor` 暂停互相踩状态；
  - `attachPauseTriggers(...)` 统一托管 `ESC` / 手柄 `Start` / 触屏暂停钮与 `pointerlockchange` 退出指针锁自动暂停，无头浏览器与触屏环境优雅降级零报错。

### 2. 极速单 Pass 十字双轴 `BoxBlur + Vignette` 暂停/未锁指针后效
- **`FTEngine/rendering/post-process/PauseBoxBlurPass.js`** + **`PostProcessShaderSources.js` / `ThreePostProcessComposer.js`**：
  - 复刻 `Box_PostEffects` 十字双轴单 Pass `BoxBlur + CalcVignette`，同时输出 WebGL2 GLSL 300 es 与 WebGPU WGSL 并纳入 `audit:shaders` 真编译/linkProgram 门禁，接入 `ThreePostProcessComposer` 0 额外 RT、0 额外 DrawCall；
  - 在 **游玩未锁指针 / `ESC` 暂停态** 以 `unscaledDeltaTime` 平滑淡入轻度模糊与暗角；**`FTEditor` 暂停排障态严格豁免（`blurSize === 0, vignetteIntensity === 0`）**，保持 100% 原始清晰像素。

### 3. PC 默认 `PointerLock` 鼠标直控旋转 + 全局禁浏览器右键 + `FTEditor` 自定义右键菜单
- **`CameraInputFeelComponent.js`**：PC 默认切为 `CAMERA_INPUT_MODES.POINTER_LOCK`（点击画布锁定指针后直接移动鼠标旋转视角，彻底解放左键攻击与右键防御）；在 `window` capture 阶段统一 `preventDefault()` 屏蔽浏览器原生 `contextmenu`（仅放行 `<input>`/`<textarea>`/`contentEditable`）；
- **`EditorContextMenu.js`**（`--release 0 B`）：分态右键路由——游玩态右键归战斗；`FTEditor` 暂停态右键原地单击（`< 5px`）弹出自定义右键菜单（聚焦 `F` / 显隐 / 开关碰撞体线框 / 复制 Transform JSON / 切换 `FT_PBR ⇄ Standard`），右键拖拽（`> 5px`）交由 `EditorSceneCamera` 环绕观察。

### 4. 单画布 `EditorSceneCamera` + 双屏双窗实时同步桥 + Inspector 全 `GameObject.components` 检视
- **`EditorSceneCamera.js`**（`--release 0 B`）：触发 `FTEditor` 暂停后无缝接管单画布（右键拖拽环绕 / `WASD+QE` 自由飞行由 `unscaledDeltaTime` 驱动 / 滚轮缩放 / `F` 聚焦），点 `Play` 精确还原游戏相机位姿；
- **`DualWindowEditorBridge.js`**（`--release 0 B`）：通过同源 `BroadcastChannel` + 可选本地开发服 SSE/POST 中继实现 Game 窗与独立 Editor 窗毫秒级双向同步（选物体/改属性/Play/Pause/Step）；**严格仅 `role === 'editor'` 开放 `saveSceneJson`（`POST /api/editor/save-json`）写回磁盘，Game 窗硬拒绝防竞态脏写**；
- **`ComponentInspectionHelper.js` + `ObjectInspectionModel.js` + `ObjectInspectorPanel.js`**（`--release 0 B`）：自动遍历 `obj.userData.gameObject?.components`，以 Unity 折叠卡展示并实时双向编辑每个组件的 `enabled` 与全部基础/向量属性。

### 5. 相机最高防眩晕铁律：**「尽量不动旋转」+ 双目标软视野安全走廊（`Soft Screen-Corridor`）**
- 自由探索态维持严格 `0°` 自动旋转（`enableAutoFollowYaw = false` / `enableAutoRecenter = false`）；
- 升级 `CameraLockOnMath.js` 与 `CameraTargetPipelineComponent.js`：废除死板钢杆连线，落地 **双目标软视野安全走廊**——只要锁定目标与主角位于屏幕内侧舒适区（水平 `±15°`、垂直 `±8°`），**相机严格零旋转（`Δyaw === 0, Δpitch === 0`）**；仅当目标逼近/越出走廊边界时，对越界余量施加受限软追踪（`<= 3.2 rad/s`，近身 `<= 2.2m` 衰减至 `0.25×`），兼顾双人同屏安全框与 0 眩晕；脱锁 0 跳变、0 自动回正。

---

## 二、跨仓协同与接入波次

| 波次 | 归属仓 | 状态 |
| :--- | :--- | :--- |
| **Wave 1A** | `FTEngine v0.6.2.0` | 已落地 `[ENGINE_READY]` |
| **Wave 1B** | `FTCommonTools v0.1.6.0`（`DenseSoAStore` + `TransformSoAStore` + 开发服双窗同步/写回） | 并发推进 |
| **Wave 2（高优）** | `FeiTuGameWorld` 全量接入 `FTEditor` + `startEditor.bat` 双屏双开 + `FtTime` + 新版相机 | 待 Wave 1 验推解锁 |
| **Wave 3** | `FeiTuGamePrj_rpg` 同套接入 | 待 Wave 1 验推解锁 |
