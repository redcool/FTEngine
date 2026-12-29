# FtGameObject / Component / ScriptBehavior 100% 数据驱动与 Agent 可控核心对象模型架构设计案

- **文档编号**：`DESIGN-ENG-GOM-001 v1.2`（决策 #129~#130 & #139 · 核心对象模型 × 底层类 ECS 扁平 SoA × 8 大生产级标准组件与轻量关卡组装台架构总案；演进历史：`v1.0` → `DESIGN-ENG-GOM-001 v1.1` → `DESIGN-ENG-GOM-001 v1.2`）
- **归属层域**：`FTEngine`（L0 `foundation/scene-graph/` 纯运行期核心 + L3 `rendering/pipeline/` SoA 渲染直桥 + L4 `editor/` & `mcp/` 开发期顶层，`--release 0 B` 物理剥离）
- **状态标签**：`[ENGINE_READY · 待真实游戏项目实战接入]`（Wave 1~3、决策 #130 底层类 ECS 扁平 SoA 与决策 #139 Phase 3 生产级 8 大组件 + 关卡组装台已全链贯通）
- **关联规范**：`SPEC-ENG-ROBUSTNESS-001 (R1~R8)`、`SPEC-ENG-KISS-001`（单模块 `<=420L`、0 空 `catch`、0 盘符、L0 零导入副作用）

---

## 1. 架构愿景与零重写演进铁律

**核心目标**：构建一套融合 **Unity 组合直观性** 与 **UE 反射/原型/分层治理** 的下一代对象模型，坚持 **「数据即唯一真源（Agent 100% 可控）→ 统一事务总线 → 零硬编码人类 UI 顶层」** 的自底向上分层，确保人类设计师与 AI Agent 操作同一份纯 JSON 场景且互为实时镜像。

### 1.1 零重写、零双轨分裂演进原则
1. **唯一真源底座**：严格基于现有 `FTEngine/foundation/scene-graph/`（`DenseSoAStore` / `TransformSoAStore` / `Transform` / `GameObject` / `Component` / `SceneGraphWorld`）原位演进升级，导出 `FtGameObject` / `FtComponent` / `FtScriptBehavior` 与既有导出 100% 向后兼容；**严禁另起炉灶制造第二套对象树**。
2. **安全与校验基因同源**：全面复用 `foundation/config-system`（决策 #127）已验证的数值安全铁律——拒绝 `null / '' / '   ' / boolean` 经 `Number()` 误判为 `0/1`、严格拦截 `__proto__ / constructor / prototype` 防原型污染、非法数值自动钳制并输出结构化诊断。
3. **绝对物理分层**：L0 `foundation/scene-graph/` 严格 **零 Three.js、零 DOM、零导入副作用（Import Pure）**，100% 支持 Node 无头运行与 AI Agent 毫秒级仿真；L4 `editor/` 与 `mcp/` 严禁被任何运行期入口反向导入，确保 `ReleaseBundleAuditor --release` **严格 `0 B` 物理剥离**。

### 1.2 底层类 ECS 扁平 SoA 数组 × 上层 `FtGameObject` 薄门面铁律（v1.1 核心定型）
**核心架构原则：「底层是类 ECS 扁平数组（SoA 连续内存），上层是 `FtGameObject` 面向对象薄门面」**——绝不为迎合上层 OOP 手感牺牲缓存局部性与零拷贝 GPU 通道：
1. **统一整型 `entityId`（零双号分裂）**：`FtGameObject.entityId` 直接共享 `this.transform.soaEntityId`（随 `SceneGraphWorld` 绑定/迁移保持唯一），世界内通过 `world.findByEntityId(entityId)` 实现 O(1) 双向互查。
2. **数据组件默认扁平化（`FtEcsComponentPool` / `FtEcsStorage` · 8 大生产级标准组件）**：
   - `defineComponentSchema` 声明 `storage: 'soa' | 'object'`；全部 **8 大内置高频生产级数据组件**（`FtMeshRenderer` / `FtRenderTrackBridgeComponent` / `FtLightComponent` / `FtCameraComponent` / `FtAudioSource` + v1.2 新增 `FtCollider` / `FtAnimator` / `FtParticleEmitter`）默认启用 `storage: 'soa'`；
   - **`FtCollider`**（`Physics`）：`shape`（`box/sphere/capsule/mesh`→`u16`）、`center`（`f32[3]`）、`size`（`f32[3]`）、`radius`（`f32`）、`height`（`f32`）、`isTrigger`（`u8`）、`layerMask`（`u32`）、`enabled`（`u8`，与 `Component.enabled` 双向原子同步），直连零 OOP 散射 `raycastFtCollidersSoa` 物理空间查询；
   - **`FtAnimator`**（`Animation`）：`clipName`（紧凑引用列）、`speed`（`f32`）、`normalizedTime`（`f32`）、`loop`（`u8`）、`useGpuVat`（`u8`，默认 `true` 直连 GPU AnimTexture）、`blendDuration`（`f32`）、`rootMotionEnabled`（`u8`）、`playing`（`u8`），支持 `stepFtAnimatorsSoa` 零 GC 批量推进；
   - **`FtParticleEmitter`**（`VFX`）：`presetId`（`assetRef` 紧凑引用列）、`emitRate`（`f32`）、`maxParticles`（`f32`）、`lifetime`（`f32`）、`startSize`（`f32`）、`startColor`（`f32[3]` RGB01）、`worldSpace`（`u8`）、`autoPlay`（`u8`），直连 GPU / Instanced 粒子特效池；
   - 基于 `DenseSoAStore`（16B 对齐连续 TypedArray + SparseSet + O(1) swap-remove）自动编译列池：`number→f32`（32-bit 掩码如 `cullingMask` 自动 `u32`）、`boolean→u8`、`enum→u16`、`vec2/vec3→f32[2/3]`、`color→f32[3]`（0~1 RGB 与 `#rrggbb` 无损互转）；`string / assetRef / objectRef / tags` 驻留并行紧凑引用数组并借 `onSwapMove` 严格 1:1 同步压缩；
   - `world.ecs` 维护每实体 64-bit 组件存在位掩码（`maskLo/maskHi: Uint32Array`）与最小池驱动的零 GC 线性联合查询 `world.ecs.query(['Transform', 'FtMeshRenderer'], cb)`，并通过 `getFieldArray` / `getBackingBuffer` 向 WebGPU `StorageBuffer`、`WorkerJobSystem` 与四轨渲染管线暴露 16B 对齐连续内存。
3. **上层薄门面透明双向同步**：`storage: 'soa'` 组件挂载至 `FtGameObject` 时自动分配 `entityId` 槽位，上层 `comp.props` / `setProp` / `FtSceneTransactionBus` 与底层 TypedArray 严格双向同步（直写 TypedArray 立即反映到 `comp.props`；组件移除或 `go.destroy()` 立即 `O(1)` 释放归零）；行为脚本（`FtScriptBehavior`）继续保持轻量 OOP 生命周期与状态隔离。

```mermaid
flowchart LR
  subgraph L4["L4 开发与协同顶层 (--release 0 B 剥离)"]
    UI["FtHierarchyTreePanel + FtSchemaInspectorPanel (零硬编码自动 UI)"]
    MCP["mcp/FtSceneAgentTools.js (5 项 GOM MCP 工具)"]
  end
  subgraph L0["L0 foundation/scene-graph (零 DOM / 零 Three / Import Pure)"]
    BUS["FtSceneTransactionBus (12 类 JSON 原子命令 + Undo/Redo + Agent 快照)"]
    REG["FtComponentSchema + FtComponentRegistry (UProperty 反射注册表)"]
    SER["FtSceneSerializer + FtPrefabAsset (纯 JSON 往返 + CDO 覆写链)"]
    WORLD["SceneGraphWorld + FtGameObject + FtScriptBehavior (上层薄门面)"]
    ECS["FtEcsStorage + FtEcsComponentPool + TransformSoAStore (底层 16B 扁平 SoA + 64-bit 位掩码)"]
  end
  subgraph RENDER["L2/L3 四轨高性能渲染底座"]
    BRIDGE["FtSceneGraphRenderBridge -> FT-VM / FT-Instance / FT-StaticBatch / Single"]
  end
  UI --> BUS
  MCP --> BUS
  BUS --> REG
  BUS --> SER
  BUS --> WORLD
  WORLD <--> ECS
  ECS --> BRIDGE
```

---

## 2. Unity × UE 精华融合对象模型

### 2.1 Unity 精华：薄容器与确定性脚本生命周期
- **薄容器 `FtGameObject`（`GameObject` 原位增强别名）**：
  - 构造自带唯一必选 SoA `Transform`（`TransformSoAStore` 连续 16B 对齐内存，支持 FP64 根节点原点漂移 `<=1e-6m`）；
  - 维护 `id`（稳定 UUID）、`name`、`tag`、`tags`（分层 `GameplayTags`）、`layer`（对接 `FtLayerRegistry` 32-bit 位掩码）、`editorFolderPath`、`activeSelf / activeInHierarchy` 级联传播；
  - 保持 `addComponent / getComponent / getComponents / getComponentsInChildren / removeComponent` 全套零拷贝查询语义。
- **行为脚本基类 `FtScriptBehavior`（继承 `Component`）**：
  - **标准生命周期**：`awake() → onEnable() → start() → fixedUpdate(fixedDt) → update(dt) → lateUpdate(dt) → onDisable() → onDestroy()`；
  - **确定性执行序 `executionOrder`**：数值越小越先执行（同序按挂载顺序），由 `SceneGraphWorld` 在缓存重建时排定并写入预分配 `_activeComponentsBuffer`，确保帧步进严格 **0 堆分配**；
  - **编辑器可控标志**：支持 `runInEditMode`（编辑态下按需驱动相机预览/灯光辅助等逻辑，默认 `false` 保 Edit/Play 严格隔离）与 `requireComponents`（自动补挂或强校验前置依赖组件，如 `FtScriptBehavior` 声明依赖 `FtAudioSource`）；
  - **托管定时器防泄漏**：内置 `scheduleTimer(delaySec, cb, { repeat })` / `cancelTimer(id)` / `cancelAllTimers()`，在 `onDisable()` 与 `onDestroy()` 自动清空所有挂起计时器，杜绝对象销毁后幽灵回调；
  - **单脚本异常安全隔离**：`SceneGraphWorld` 调度每个生命周期钩子时采用独立受控异常边界——任一脚本抛错绝不崩毁整帧循环，自动记录 `{ scriptId, gameObjectId, hook, message, timestamp }` 至世界诊断缓冲，并支持配置 `maxErrorsBeforeDisable`（默认 `3` 次连续错误自动熔断该脚本组件并触发 `onScriptError` 通知）；
  - **逻辑热替换保态（Hot-Swap keeping state）**：脚本类以 `componentType` 注册进 `FtComponentRegistry`；调用 `hotSwapScriptClass(type, NextClass)` 时，遍历世界中所有该类实例，按 Schema 提取当前序列化字段快照 → 安全卸载旧实例逻辑（清空旧定时器）→ 实例化新类并无损灌回数据状态 → 仅在对象活跃时重连 `onEnable()`，实现游戏逻辑毫秒级迭代而不丢失关卡进度。

### 2.2 UE 精华：UProperty 反射、CDO 嵌套 Prefab、GameplayTags 与 WorldSubsystem
1. **UProperty 风格自描述 Schema 反射（`FtComponentSchema` & `FtComponentRegistry`）**：
   - 每个组件与 `FtScriptBehavior` 通过纯声明式 `schema` 注册元数据：`{ type, label, category, description, runInEditMode, requireComponents, executionOrder, fields }`；
   - **10 种标准字段类型**：`number`、`boolean`、`string`、`enum`、`vec2`、`vec3`、`color`（`#rrggbb` 或 RGB01）、`assetRef`（资产路径/ID）、`objectRef`（目标 `FtGameObject` 稳定 UUID，绝不用易碎数组下标）、`tags`（分层标签数组）；
   - **统一字段元属性**：`default`、`min`、`max`、`step`、`options`（枚举白名单）、`desc`、`category`（分组折叠）、`readonly`、`nullable`；校验器自动执行类型守卫、范围钳制与原型污染拦截，同时向人类 UI 与 AI Agent 输出同一份 JSON Schema。
2. **CDO + 嵌套 Prefab 差异覆写链（`FtPrefabAsset`）**：
   - Prefab 以纯 JSON 蓝图（Class Default Object, CDO）存储，支持多层子物体与嵌套子 Prefab 引用；
   - **实例化与内部引用重映射**：`instantiatePrefab(prefabId, options)` 为整棵子树生成新稳定 UUID，并建立 `localNodeId → newInstanceUuid` 映射表，自动重写子树内部所有 `objectRef` 指向新实例（外部引用保持原样）；
   - **差异稀疏存储**：实例仅持久化 `{ prefabId, prefabVersion, overrides: { "compType.field": val }, addedComponents: [...], removedComponents: [...] }`，避免复制海量冗余默认值；
   - **双向继承与回滚**：修改 Prefab CDO 时，通过 `propagatePrefabChange(prefabId)` 自动同步至场景中所有未覆写对应字段的实例；单实例支持 `revertOverride(goId, path)` 回退至 CDO 默认值，以及 `applyOverrideToPrefab(goId, path)` 将调优结果写回原型并广播全场。
3. **分层 `GameplayTags`**：
   - 支持点分语义层级（如 `Unit.Enemy.Boss`、`Interactable.Door.Locked`、`Volume.Hazard.Acid`），挂载于 `FtGameObject.tags`（去重有序集合）；
   - `hasTag('Unit.Enemy')` 遵循 UE 层次语义——精确匹配自身或任意子前缀（`Unit.Enemy.Boss` 命中 `Unit.Enemy`，不误中 `Unit.EnemySpitter`）；支持 `world.findGameObjectsByTag(prefix)` O(N) 零分配遍历与索引扩展。
4. **虚拟大纲目录 & `WorldSubsystem`**：
   - 沿用既有 `editorFolderPath`（如 `"Level01/Enemies/BossRoom"`），纯字符串分组零运行时矩阵乘法开销；
   - `SceneGraphWorld` 新增轻量 `WorldSubsystem` 单例服务容器（`registerSubsystem(key, service)` / `getSubsystem(key)` / `hasSubsystem(key)`），供脚本通过 `this.world.getSubsystem('audio')` 解耦访问渲染、物理、音效、AI 导航等服务，销毁世界时按注册逆序自动调用 `dispose()`。

---

## 3. 100% 数据驱动协议与 AI Agent 一等可控设计

### 3.1 `FtSceneDocument v1` 纯 JSON 场景文档与无损往返
所有场景状态 100% 落为可读、可 Diff、可 Git 审查的纯 JSON，支持 `schemaVersion` 与 `registerMigration(fromVer, fn)` 平滑演进：

```json
{
  "schemaVersion": 1,
  "worldName": "CanyonOutpost",
  "prefabs": {
    "prefab_turret_mk1": { "version": 1, "root": { "localId": "r", "name": "Turret_Mk1", "components": [] } }
  },
  "objects": [
    {
      "id": "go_9f3c2a10",
      "name": "NorthGate_Turret",
      "parentId": null,
      "activeSelf": true,
      "tag": "Turret",
      "tags": ["Unit.Defense.Turret", "Interactable.Hackable"],
      "layer": 0,
      "editorFolderPath": "Outpost/Defenses",
      "transform": { "position": [12, 0, -8], "rotation": [0, 0.3827, 0, 0.9239], "scale": [1, 1, 1] },
      "prefabLink": { "prefabId": "prefab_turret_mk1", "overrides": { "TurretBehavior.fireRate": 4.5 }, "addedComponents": [], "removedComponents": [] },
      "components": [
        { "type": "TurretBehavior", "enabled": true, "props": { "fireRate": 4.5, "targetRef": "go_hero_01" } }
      ]
    }
  ]
}
```

- **双向无损往返铁律**：`deserializeWorld(serializeWorld(world))` 两阶段重建——Phase A 先建齐全部 `FtGameObject`、父子关系、SoA `Transform` 与 UUID 索引表；Phase B 恢复 Prefab 链接与全部组件属性，确保任意顺序的跨对象 `objectRef` 100% 无损解析不悬空。

### 3.2 `FtSceneTransactionBus` 统一事务总线（人类 UI ≡ AI Agent）
人类编辑器每一次拖拽/输入与 AI Agent 每一次 MCP 调用，**强制通过同一套纯 JSON 事务命令进入世界**，彻底消灭“UI 改一套、代码改一套、撤回丢状态”的顽疾：

| 命令 `op` | 核心载荷 | 校验与可逆逆操作（Undo Inverse） |
|---|---|---|
| `spawn` | `{ id?, name, parentId?, transform?, tags?, editorFolderPath?, components? }` | 生成稳定 UUID，逆操作为 `destroy(id)` |
| `destroy` | `{ id }` | 完整快照整棵子树 JSON，逆操作为无损恢复子树与原父索引 |
| `reparent` | `{ id, newParentId, worldPositionStays? }` | 环路检测防自循环，逆操作还原原父与变换 |
| `setActive` / `setTags` | `{ id, activeSelf }` / `{ id, tags }` | 边沿触发 `onEnable/onDisable`，逆操作还原旧值 |
| `addComponent` / `removeComponent` | `{ id, type, props? }` | 查 `FtComponentRegistry` 校验并补 `requireComponents`，逆操作互逆 |
| `setProperty` | `{ id, componentType, field, value }` | 按 `FtComponentSchema` 强类型校验+钳制；若属 Prefab 自动记入 `overrides` |
| `instantiatePrefab` | `{ prefabId, parentId?, transform?, overrides? }` | 实例化并重映射内部 `objectRef`，逆操作原子销毁整棵实例子树 |
| `revertOverride` / `applyOverride` | `{ id, componentType, field }` | 还原 CDO 默认或回写 Prefab 并广播全场；逆操作记录全部受影响旧值 |
| `batch` | `{ label, commands: [...] }` | 原子事务组：任一子命令校验失败整批回滚（0 脏态），Undo/Redo 一步起落 |

- **防幻觉结构化报错**：未知 `componentType`、未知字段名、枚举越界或非法 `objectRef` 时，返回 `{ ok: false, code, message, allowedValues? }`，引导 AI Agent 自我纠偏而非静默吞错。
- **Token 紧凑语义快照 `getAgentWorldSnapshot(opts)`**：按 `{ maxObjects, filterTag, includeProperties }` 输出极简树形 JSON（省略默认未改属性、折叠 Transform 至 3 位小数、附带 `prefabId` 与活跃错误数），避免百对象场景撑爆 LLM 上下文窗口。

---

## 4. 人类 UI 顶层、MCP 桥接与四轨性能红线

### 4.1 L4 零硬编码自动 UI 顶层（`FTEngine/editor/`）
1. **`FtHierarchyTreePanel.js`**：按 `editorFolderPath` 虚拟目录 + 父子层级渲染树，支持关键字与 `GameplayTag` 前缀过滤、一键新建物体/Prefab 实例化/删除/显隐切换，订阅 `bus.onTransaction()` 实现 AI 修改后毫秒级 UI 自动同步。
2. **`FtSchemaInspectorPanel.js`**：100% 读取 `FtComponentRegistry.getSchema(type)` 自动生成属性控件（`number`→范围滑块+数值框、`boolean`→开关、`enum`→下拉、`vec2/vec3`→多轴输入、`color`→取色器、`tags`→徽章编辑器、`objectRef`→对象选择器），内置 `+ 添加/移除组件`、Prefab 覆写字段蓝色左边框高亮 + 一键 `Revert / Apply`、Edit/Play 态快照回滚（`Stop` 自动清退 Play 期临时事务与动态生成物并无损复原 Edit 快照）及 `Ctrl+Z / Ctrl+Y`。
3. **`FtAssetPalettePanel.js`（v1.2 轻量级关卡组装台，`<=280L`）**：提供内置预制体/8 组件复合构件调色板与 `AssetVault` 清单 JSON（如 `souls-dark-slice/manifest.json`）零拷贝挂载（`--no-commercial` 模式下严格 `0` 次 `/shared-assets/*` 请求、`0` 404），支持点击或 HTML5 拖拽至 3D 视口落点射线求交，经 `FtSceneTransactionBus` 一键原子生成带 `Transform + FtMeshRenderer + FtCollider (+ FtAnimator / FtParticleEmitter)` 的实体或 Prefab 实例。
4. **安全铁律**：全部 DOM 文本一律经 `textContent` 构建（绝不拼接动态 `innerHTML`），杜绝 `<LOD0>` 等资产名破坏 DOM 或触发 XSS；随 `editor/` 在 `--release` 构建中 **0 B 物理剥离**。

### 4.2 AI Agent MCP 工具扩展（`FTEngine/mcp/FtSceneAgentTools.js`）
在 100% 保留既有 15 项 MCP 工具的前提下，新增 5 项 GOM 一等工具并统一接入 `FtEngineMcpToolsSpec.js` & `FtEngineMcpServer.js`：
- `ftengine.gom.snapshot`：获取 Token 紧凑场景语义树与组件摘要；
- `ftengine.gom.schema_list`：查询已注册组件/脚本完整 UProperty Schema（写前必查，根除字段幻觉）；
- `ftengine.gom.transact`：执行单条或 `batch` 事务指令，自动压入与人类共享的 Undo/Redo 栈；
- `ftengine.gom.prefab_instantiate`：按 `prefabId` + `overrides` + 目标位姿一键装配复合实体；
- `ftengine.gom.script_hotswap`：热替换脚本逻辑并无损保留运行期字段状态。

### 4.3 四轨性能红线（不可逾越的架构边界）
| 实体规模与类别 | 承载模型 | 内存与性能铁律 |
|---|---|---|
| **几十 ~ 几百个富逻辑实体**（Hero、NPC、载具、机关、相机、动态光源、触发器） | `FtGameObject` + `FtScriptBehavior` + `TransformSoAStore` | 稳态 1,000 帧步进 **0 新数组/对象堆分配**；4 轮世界重建/销毁显存与对象数 **+0/+0**；根节点 FP64 漂移误差 `<= 1e-6m` |
| **数千 ~ 数十万级大场景**（群怪、树木草丛、废土建筑群、山体巨构） | `FtRenderTrackBridgeComponent` 桥接至 **FT-VM / FT-Instance / FT-StaticBatch** | 数据驻留 SoA/GPU Megabuffer（1~6 DC）；**严禁将 10 万棵树实例化成 10 万个 `FtGameObject` JS 对象** |

---

## 5. 分期落地蓝图与验收契约（Wave 2 & Wave 3）

### 5.1 Wave 2（`T-20261228-003` · Phase 1 L0 纯核心落地）
| 目标文件（全部 `<= 420L`） | 职责与核心交付 | 验收门禁 |
|---|---|---|
| `foundation/scene-graph/FtComponentSchema.js` | 10 类 UProperty 字段校验/钳制、防空串/bool 误判与防原型污染 | 单元测试全覆盖非法输入 |
| `foundation/scene-graph/FtComponentRegistry.js` | 组件/脚本注册表、`requireComponents` 解析、Schema 元数据查询 | 零 DOM / 零 Three / 0 空 `catch` |
| `foundation/scene-graph/FtScriptBehavior.js` | 生命周期、`executionOrder`、`runInEditMode`、托管定时器、异常隔离、热替换保态 | 定时器销毁归零 + 异常不炸帧 |
| `foundation/scene-graph/FtPrefabAsset.js` | CDO 原型库、UUID 重映射实例化、稀疏覆写跟踪、修改传播与 Revert/Apply | 嵌套 Prefab 覆写继承全绿 |
| `foundation/scene-graph/FtSceneSerializer.js` | `FtSceneDocument v1` 两阶段无损往返序列化 + `SchemaMigration` | 复杂跨对象 `objectRef` 100% 无损 |
| `foundation/scene-graph/FtSceneTransactionBus.js` | 12 类纯 JSON 原子命令、batch 回滚、Undo/Redo 栈、事件订阅、`getAgentWorldSnapshot` | 全部 12 指令 + Undo/Redo 精确回退 |
| `GameObject.js` / `SceneGraphWorld.js` / `index.js` / `FTEngine/index.js` | 无损演进 `FtGameObject`、`GameplayTags`、`WorldSubsystem`、`executionOrder` 零 GC 步进与统一导出 | 既有 `scene-graph` 单测 100% 零回归 |
| `tests/Decision129FtGameObjectCoreModel.test.mjs` | 全链路核验 + 1,000 帧稳态零 GC + 4 轮重建/销毁归零 | 全套 5 门禁 + 5 游仓只读 `gate 5/5` |

### 5.2 Wave 3（`T-20261228-004` · Phase 2 人类自动 UI + Agent MCP + 实机 Demo）
| 目标文件（全部 `<= 420L`） | 职责与核心交付 | 验收门禁 |
|---|---|---|
| `editor/FtHierarchyTreePanel.js` | 虚拟目录+父子树、Tag 过滤、Prefab 实例化、订阅事务总线实时同步 | 0 非转义动态 `innerHTML` |
| `editor/FtSchemaInspectorPanel.js` | 100% Schema 自动表单、Prefab 覆写蓝条 + Revert/Apply、Edit/Play、Ctrl+Z/Y | `--release` 严格 `0 B` 物理剥离 |
| `mcp/FtSceneAgentTools.js` + `FtEngineMcp*.js` | 接入 5 项 `ftengine.gom.*` MCP 工具，100% 兼容原 15 工具 | 协议校验 + `ReleaseBundleAuditor` PASS |
| `examples/v1100-data-driven-gameobject-editor-demo.html` | 3D 场景 + 左右自动面板 + 一键模拟 AI JSON 事务共编与 `Ctrl+Z` 演示 | 登记 `index.html` & `showcase-catalog.js`，`audit:demos` 100% PASS |
| `tests/Decision129AutoUiAndAgentMcpE2E.test.mjs` | 纯 Node 双向共编断言 + 隔离无头 Chromium 实拍 2 张高清图落盘 `tmp/v1100-verify/` | 亲眼 `read_file(high)` 双图目检 PASS + 全套 5 门禁全绿 |
