# DESIGN-ENG-SHOWCASE-HOST-001：全站统一 Demo 场景托管底座（FtShowcaseHost）架构规范

- **文档编号**：`DESIGN-ENG-SHOWCASE-HOST-001`
- **版本**：`v1.1`（决策 #143 Wave 1 & Wave 2 全站 36/36 全量统一收口）
- **位置边界**：`examples/common/*`（严格仅服务于演示页与联调台，绝不侵入引擎 `L0~L3` 运行时与 `--release` 发包产物）

---

## 1. 设计目标与解决的核心痛点

1. **终结高刷与无锁浏览器空烧 GPU**：
   - `foundation/render-pipeline/FtUncappedFrameLoop.js` 新增带 `1.6ms` 抖动容差的真时间戳节流闸门（`targetInterval = 1000 / curFpsCap`）与 `document.hidden` 零渲染挂起。
   - 原生 60Hz 显示器（`16.0~16.7ms` VBlank 抖动）100% 满拍不掉 30Hz；144Hz/240Hz 显示器或 `--disable-frame-rate-limit --disable-gpu-vsync` 无锁 Chrome 下严格限流在真实 `~60 FPS`（或 `~120 FPS`），保留 `?uncapped=1` 一键满血跑分。
   - `FtShowcaseHost` 统一将展示页默认像素比夹紧至 `maxDpr = 1.5`，在 4K 显示器下直接削减 44% 像素填充率负载。
2. **终结物体拾取孤岛（WebGL2 Three.js + WebGPU 原生双栈开箱点选）**：
   - **裸左键点击（拖拽位移 `<= 5px` 且未按 `Alt`/中键/右键）** 统一触发拾取；环绕/飞行/平移相机 0 误触。
   - **Three.js 栈**：自动支持普通 `Mesh`、**`InstancedMesh` 精确单实例（`instanceId + getMatrixAt` 局部包围盒变换）** 与 `userData.ftShowcaseMeta` 语义元数据。
   - **WebGPU / 自定义管线栈**：支持传入 `getPickables()` 或 `pickProvider({ rayOrigin, rayDir, ndcX, ndcY })`，内置零分配射线-球（`intersectRaySphere`）与射线-AABB（`intersectRayAabb`）求解器。
   - **零 PSO / 零 DrawCall 高亮覆盖层**：使用预分配 SVG 12 边 3D 透视投影包围盒 + 4 角准星高亮，对 WebGL2/WebGPU 渲染管线 `0` 状态侵入（`ΔProg = 0`、`ΔDrawCall = 0`）。
3. **终结“一页一套胶水代码”**：
   - 统一封装 **FT-VM 相机控制器（`Alt+左键` 环绕 · `Alt+右键` 缩放 · `中键` 平移 · `右键+WASD/QE` 飞行 · `滚轮` 推进 · `F` 聚焦选中物体或默认锚点 · `Esc` 取消选中）**、窗口 Resize 防抖、`ft_demo_fps` 向 `showcase.html` 汇报、右侧选中浮卡与底部三档护温操控条。

---

## 2. 模块职责矩阵（单文件严格 `<= 320L`）

| 模块路径 | 行数预算 | 核心职责 |
| :--- | :---: | :--- |
| `examples/common/FtShowcaseHost.js` | `<= 320L` | 统一入口 `createFtShowcaseHost`：生命周期、DPR 夹紧、Resize、指针 `<=5px` 防抖、帧循环与 `ft_demo_fps` 上报 |
| `examples/common/FtShowcaseObjectPicker.js` | `<= 320L` | Three.js `Raycaster`（含 `InstancedMesh` 单实例）+ WebGPU 射线-球/AABB 拾取 + SVG 3D 透视包围盒高亮 |
| `examples/common/FtShowcaseSelectionHud.js` | `<= 220L` | 纯 `createElement + textContent` 右侧选中物体属性浮卡（名称、轨道、世界坐标、半径、材质/实例与 `F`/`Esc` 动作） |
| `examples/common/FtShowcaseControlBar.js` | `<= 240L` | 底部悬浮条：FT-VM 快捷键提示（兼容 `data-ft-showcase-cam-hud="1"`）、`60护温/120Hz/无上限` 切换与实时 FPS 徽章 |

---

## 3. 新 Demo 5 行标准接入范式

### 3.1 Three.js / WebGL2 观察型展示页（5 行接入）
```js
import { createFtShowcaseHost } from './common/FtShowcaseHost.js';

const host = createFtShowcaseHost({
  THREE, renderer, scene, camera,
  cameraOptions: { target: [0, 1.2, 0], moveSpeed: 18 },
  onFrame: (dt, now) => { updateScene(dt, now); renderer.render(scene, camera); },
});
```

### 3.2 WebGPU / 自定义管线展示页（传入 `getPickables` 或 `pickProvider`）
```js
import { createFtShowcaseHost, FT_LOOP_MODES } from './common/FtShowcaseHost.js';

const host = createFtShowcaseHost({
  canvas,
  loopMode: FT_LOOP_MODES.OFFSCREEN_PUMP,
  cameraOptions: { eye: [0, 24, 68], target: [0, 6, 0], fovDeg: 55, moveSpeed: 48 },
  getPickables: () => landmarkPickables, // [{ id, name, kind, track, position:[x,y,z], radius, material, extra }]
  onFrame: (dt, now, { camState }) => renderWebGpuFrame(dt, now, camState),
});
```

### 3.3 角色动作实战玩法页（保留原生 WASD/左键攻击，仍享真 60Hz 护温与底栏）
```js
const host = createFtShowcaseHost({
  canvas, renderer, camera,
  cameraMode: 'native',
  pickingMode: 'disabled',
  onFrame: (dt, now) => stepGameplayAndRender(dt, now),
});
```

---

## 4. 全站全量覆盖与业务点击共存契约（Wave 2 收口）

- **100% 目录覆盖（`showcase-catalog.js` 全量 36/36 模块）**：
  - **观察与系统展示页**：全量统一 `createFtShowcaseHost`（默认 `VSYNC_60` 真 60Hz 护温、`maxDpr = 1.5`、FT-VM 相机、裸左键拾取高亮/属性浮卡/`F` 聚焦）。支持 `canPick: () => boolean` 谓词，使 `terrain-phase-f1`（点击地形轰弹坑开关）与 `v0680`/`v0710`（Pause 编辑态让位给 `FTEditor 2.0` 3D Gizmo）零冲突共存；支持 `getViewportRect` 分屏子视口包围盒精确对齐。
  - **专职编辑器页（`v1100` / `v0920`）**：完整保留各自原生 3D Gizmo 事务闭环与 SoA 内存透视器，统一接入真 60Hz 护温节流、`maxDpr = 1.5` 与 `document.hidden` 后台零渲染挂起。
  - **5 大动作/相机实战玩法页（`v1110` / `ue5-locomotion` / `phase-m5` / `v0610` / `v0620`）**：统一以 `cameraMode: 'native', pickingMode: 'disabled'` 接入真 60Hz 护温帧循环、`dpr <= 1.5` 与 `ft_demo_fps` 上报，100% 保全原生玩法手感。
