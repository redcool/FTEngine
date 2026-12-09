# FTEngine / `ft-editor`（`FTEditor` Phase 1 · 决策 #37）

Unity 风格开发态通用场景编辑器、`FTInspector` 与 Prefab 独立舞台（支持 Three.js 标准右手 Y-up 坐标系、任意自由朝向放置、主角右手实时试握预览与绿框 Collider 可视化编辑），正式发包物理剥离 0 KB 残留。

## 核心模块

- `EditorCommandStack.js`：撤销/重做（`Ctrl+Z` / `Ctrl+Y`）与连续拖拽事务合并（Transaction Merge）。
- `EditorCameraMath.js`：Three.js 标准右手 Y-up 坐标系相机算法（`F` 键包围盒聚焦、`Alt+左键` 轨道、中键平移、滚轮缩放、右键 + `WASD/QE` 飞行漫游、`Q/W/E/R` + `Ctrl` 网格/角度吸附）。
- `PrefabStageState.js`：Prefab 独立编辑态内核（100% 兼容 `prefab-assembly/PrefabValidator.js`、**绝不硬锁武器/构件朝向**、Collider 与 Socket 增删改查、右手 `Idle/Attack/Roll` 试握姿态与无损 JSON 序列化）。
- `EditorSaveBridge.js`：白名单安全写回 `POST /__ft-editor/save` + 离线复制/导出 JSON 兜底。
- `mountFtEditorIfDev.js`：极简开发态动态加载入口（非开发态短路零加载；开发态按 `?editor=1` 或 `F1` 按需动态 `import`）。
- `FtEditorViewportController.js` & `FtEditorWorkbench.js`：暗色三栏工作台、射线循环点选、绿框 Collider / 蓝面 Walkable 叠画、独立 Prefab 试握舞台与 `window.__ftEditor` QA 探针。

## 验收与示范

```powershell
# 运行 FTEditor 纯逻辑单元测试
node --test .\tests\FtEditor.test.mjs

# 启动零构建 WebGL2 编辑器实机示范页
node .\examples\dev-server.mjs
# 访问：http://127.0.0.1:4181/examples/ft-editor-demo.html?editor=1
```
