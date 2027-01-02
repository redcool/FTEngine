# FTEngine Undo / Redo 事务系统白盒审计与统一网关蓝图（2027）

- **审计日期**：`2027-01-02`（决策 #192 Wave 1B · 目标版本 `FTEngine v0.41.0.0`）
- **归口统筹**：`FTEngineSystems`（即日起全权长线负责引擎 Undo / Redo 与场景事务内核）
- **审计基线**：只读审查 `editor/`、`foundation/scene-graph/`、`examples/v0920-helper/` 及 `v0920` 主工作台全部撤销/重做与删除路径；遵循第 26 条「高帧频 120–240Hz + 低中发热第一性能宪法」与 `R1~R8` 大工程健壮度红线。

---

## 1. 现状白盒盘点（已审计核心文件）

| 模块路径 | 行数 | 当前职责 | 历史栈形态 |
| --- | ---: | --- | --- |
| `editor/EditorCommandStack.js` | 381L | 编辑器命令栈（`execute / undo / redo / jumpTo / mergeKey / setLocked`） | 命令闭包栈（单层事务） |
| `editor/SceneUndoCommandFactories.js` | 243L | 6 类场景命令工厂（Transform / 动态生成 / 软删 / 光源快照 / 配置 / 管线开关） | 仅覆盖局部光与 Mesh |
| `editor/FtSceneEditorController.js` | 348L | 场景编辑控制器、快捷键、历史面板与 PIE 锁定 | 仅转发 `getSelection()` |
| `editor/WorkspaceUndoCommands.js` | 236L | 工作台属性编辑、批量显隐、复制命令构造器 | 手写 `do / undo` 闭包 |
| `editor/AnimationTimelinePanel.js` | 312L | 动画时间轴关键帧增删改撤销 | 整段 `deepClone(clipData)` |
| `foundation/scene-graph/FtSceneTransactionBus.js` | 155L | AI Agent / GOM 纯 JSON 原子事务总线 | 独立栈，未与 `EditorCommandStack` 互通 |
| `examples/v0920-helper/V0920PrimitiveSpawner.js` | 135L | 6 种标准原语生成与 Empty 删改 | `spawn/deleteEmptyNode` 入栈，`updateEmptyNode` 裸改 |
| `examples/v0920-helper/V0920HierarchyTreeAdapter.js` | 212L | 多级父子树与组件元数据 | `add/removeComponent` 入栈，其余默认不入栈 |
| `examples/v0920-real-nanite-scans-lucy-valley-benchmark.html` | 5247L | 大峡谷主编辑器页 | 顶层散落大量直接改数组/Store 的裸写路径 |

---

## 2. 精确缺陷清单（绕过撤销栈 / 断链 / 未折叠 / 运行态污染）

### 2.1 P0 绕过撤销栈的直接删除与创建路径（删后无法 `Ctrl+Z` 复活）

| 编号 | 文件与精确行号 | 问题根因 | 用户体感后果 |
| --- | --- | --- | --- |
| **U-01** | `examples/v0920-real-nanite-scans-lucy-valley-benchmark.html:1821-1842` | `deleteDirectionalLightById()` 直接调用 `lightStore.removeLight(target.id)`，零入栈 | 删除平行光后历史面板无记录，`Ctrl+Z` 无法复活太阳 |
| **U-02** | `examples/v0920-real-nanite-scans-lucy-valley-benchmark.html:1844-1861` | `addDirectionalLightInScene()` 直接 `lightStore.addLight(...)`，零入栈 | 新建平行光无法撤销，且与删除不对称 |
| **U-03** | `examples/v0920-real-nanite-scans-lucy-valley-benchmark.html:1877-1895` | `clearAllSceneLights()` 直接 `lightStore.clearAllLights()`，未快照整表 | 清空全部光源后平行光永久丢失 |
| **U-04** | `examples/v0920-real-nanite-scans-lucy-valley-benchmark.html:3995-4012, 4055-4062` | `addSceneAudioSource()` 与 `deleteSceneEntity('audio')` 直接 `push / splice` | 3D 声源增删不可撤销 |
| **U-05** | `examples/v0920-real-nanite-scans-lucy-valley-benchmark.html:4025-4046, 4063-4071` | `addSceneGiVolume()` 与 `deleteSceneEntity('gi_volume')` 直接 `push / splice` | GI 体积增删不可撤销 |
| **U-06** | `examples/v0920-real-nanite-scans-lucy-valley-benchmark.html:4357-4362` | `#btn-despawn` 清空动态物体直接调用 `vmRenderer.clearDynamicInstances()` | 绕过历史栈，且令栈内已存在的动态槽位命令悬空失效 |

### 2.2 P0 传参断链与空 Transform 异常

| 编号 | 文件与精确行号 | 问题根因 | 用户体感后果 |
| --- | --- | --- | --- |
| **U-07** | `editor/FtSceneEditorController.js:160-200` + `v0920:4075-4076` | `executeDeleteSelected()` 无显式目标参数，强制读 `sceneAdapter.getSelection()`；右键删未选中 `mesh/light` 传参丢失 | 跨选区右键删除误删当前选中物体或静默失败 |
| **U-08** | `editor/FtSceneEditorController.js:177-181` | `mesh` 删除分支直接展开 `[...selection.position / rotationDeg / scale]`，无默认值兜底 | 若选区缺省任一向量字段直接抛出 `TypeError` |

### 2.3 P1 复合操作未折叠、元数据默认不入栈与嵌套限制

| 编号 | 文件与精确行号 | 问题根因 | 架构后果 |
| --- | --- | --- | --- |
| **U-09** | `editor/EditorCommandStack.js:138-146` | `beginTransaction()` 仅支持单层 `activeTransaction`，重入直接返回 `false` | 无法把“删父节点 + 级联删子节点 + 切换主太阳”嵌套折叠为 1 条原子记录 |
| **U-10** | `examples/v0920-helper/V0920HierarchyTreeAdapter.js:116-190` + `v0920:2456-2469` | `setNodeActive`、`updateNodeMetadata` 缺省 `recordUndo = false`，`reparentNode` 未接栈 | 大纲重命名、拖拽换父、切 `Static`/显隐易漏记撤销 |
| **U-11** | `examples/v0920-helper/V0920PrimitiveSpawner.js:117-125` + `v0920:4381-4391` | `updateEmptyNode` 与 `onToggleVisible` 直接改状态未走命令栈 | Empty 改属性与右键显隐切换无法回退 |

### 2.4 P1 双撤销栈割裂与高帧低热运行态风险

| 编号 | 文件与精确行号 | 问题根因 | 架构后果 |
| --- | --- | --- | --- |
| **U-12** | `editor/EditorCommandStack.js` vs `foundation/scene-graph/FtSceneTransactionBus.js` | 两套独立历史栈共存，缺乏 L3 纯运行期无关的统一事务内核与双向桥 | `v1100` 与 `v0920` 及未来业务游戏难以共享一套 Undo 架构 |
| **U-13** | `editor/EditorCommandStack.js:76-79` | `locked` 态仍由调用方先构造闭包/克隆快照再传入 `execute()` | 物理步进/AI/场景加载若共用写入口会产生无谓 GC，违背第 26 条 120–240Hz 低热宪法 |

---

## 3. 统一事务网关架构蓝图（`FTEngine/world/transaction/`）

核心设计原则：**一切场景写操作经由单一写入口（Gateway）+ 自动作用域事务（Service）+ 防遗忘守卫（AuditGuard）**，彻底消除「顶层按钮/右键忘记手动发消息给 `commandStack`」的结构性隐患。

1. **`FtTransactionService.js`（对标 UE5 `FScopedTransaction`）**：
   - 支持任意深度嵌套 `runTransaction(label, fn, opts)` / `beginTransaction` / `commitTransaction` / `abortTransaction`（内层自动折叠进最外层原子记录，异常自动回滚已执行步骤）；
   - `recordObjectBeforeMutation(key, beforeSnapshot, applyFn)`：同一事务内对同一实体仅在首次触碰时捕获 Before 快照，提交时自动过滤无变化空事务并支持 `mergeKey` 窗口合并；
   - **高帧低热短路（`setRuntimeBypass(true)`）**：物理/AI/回放/加载期直接零分配透传执行，历史栈增量严格 `0`（10,000 次更新 `< 5ms`）；
   - `setLocked(true)` 提供 PIE 运行态写保护；`attachToCommandStack(stack)` 实现与既有 `EditorCommandStack` 及 `FtUndoHistoryPanel` 双向无环同步。
2. **`FtSceneMutationGateway.js`（全 7 类实体单一场景写入口）**：
   - 统一覆盖 `mesh`、`empty`、`directional_light`、`point_light`、`spot_light`、`audio`、`gi_volume` 的 `createEntity / updateEntity / deleteEntity / reparentEntity`；
   - `deleteEntity` 自动按后序遍历收集整棵父子子树快照，在单条嵌套事务内完成级联删除与主太阳切换，`1` 次 `Ctrl+Z` 按根→子顺序原位复活整棵子树（保留 ID、Transform、父子链、组件与光源 `shadowColor`）。
3. **`FtTransactionAuditGuard.js`（架构级防遗忘守卫）**：
   - 提供 `createGuardedMutationHandlers(gateway, handlers)` 运行期拦截绕过事务栈的裸删/裸建操作，以及 `auditSourceForUntrackedDeletes()` 供单测与 CI 静态防回流。

---

## 4. 渐进迁移与长线治理路线

- **Phase 1（决策 #192 Wave 1B · 本次落地）**：建立 `world/transaction/` 核心三件套与全覆盖单测，零越界零回归。
- **Phase 2（决策 #192 Wave 1C + Wave 2）**：`TechArt` 补齐 `V0920DeleteUndoBridge.js` 全 7 类删除闭环与 `FtSceneEditorController` 显式目标传参；Wave 2 `FTEngineQA` 收口 `world/index.js`、`index.js`、`package.json` 并将 `v0920` 正式桥接至 `FtTransactionService` 单一真源。
- **Phase 3（v0.42+ 长期规范）**：新实体/新组件接入编辑器前必须向 `FtSceneMutationGateway` 注册 CRUD 适配器并通过 `assertGatewayCoversAllEntityKinds` 与 `FtTransactionAuditGuard` 回归检查，永久杜绝遗忘撤销。
