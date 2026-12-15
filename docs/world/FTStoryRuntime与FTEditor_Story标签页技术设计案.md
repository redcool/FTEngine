# `FTStoryRuntime` 与 `FTEditor` `Story` 标签页技术设计案（`FTEngine v0.0.1.14`）

> **关联工单**：`T-20261209-011`（P0 · 决策 #38）  
> **总规划基准**：`SimpleFileBrain/EngineDev/editor/FTStoryEditor轻量剧情编辑器与配置化剧情系统规划方案.md`  
> **主责角色**：`FTEngineMaster`（验收：`PM_Ops`；协同写回白名单：`ToolsDev` `T-20261209-010`）  
> **设计铁律**：纯 JSON 配置为唯一真源；零 DOM / 零外网 CDN；剧情移动真 A* 寻路不穿墙；编辑器继续严守非开发态 0 加载与正式发包 0 KB 物理剥离。

---

## 1. `.story.json` Schema v1.0 精确契约

文件落盘路径：`<Project>/content/data/stories/<storyId>.story.json`

| 顶层字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `schemaVersion` | `1` | 是 | 协议版本号（当前固定 `1`） |
| `id` | `string` | 是 | 唯一剧本 ID（如 `ch0_zhangyuan_arrival`） |
| `title` | `string` | 是 | 剧本可读标题 |
| `trigger` | `object` | 是 | `{ type, npcId?, zoneId?, targetId?, flag?, once?, requireFlags?, forbidFlags? }`；`type` 支持 `after_dialogue` / `enter_zone` / `binoculars_spot` / `flag_changed` / `manual` |
| `actors` | `string[]` | 否 | 声明参演角色 ID 列表（未声明但出现在指令中时由校验器给出 `undeclared_actor` 告警） |
| `steps` | `Step[]` | 是 | 顺序执行的指令数组（支持 6 类原子指令 + `parallel` 并行容器） |

### 6 类原子指令 + `parallel` 容器语义

1. **`dialogue`**：`{ id?, type: "dialogue", mode: "bark" | "modal", speaker, actor?, portrait?, text, durationSec? }`
   - `bark`：非阻塞气泡/底部字幕（适合 `FeiTuGameWorld` 边走边演）；
   - `modal`：模态对话框（适合 `FeiTuGamePrj_rpg` 或关键节点，支持按时长自动结束或玩家确认推进）。
2. **`actor_move`**：`{ id?, type: "actor_move", actor, from?, to?, follow?, offset?, speed?, faceTarget?, stopDistance?, despawnOnArrive? }`
   - `from` / `to` 支持命名锚点（如 `"B04_door"`）或 Three.js 世界坐标 `[x, y, z]`；
   - `speed` 支持 `"walk"` (`1.9 m/s`) / `"jog"` (`3.6 m/s`) / `"run"` (`5.4 m/s`) 或正数 `m/s`。
3. **`choice`**：`{ id?, type: "choice", prompt?, options: [{ id, label, goto?, setFlags?, requireFlags? }] }`
   - 暂停进入 `WAITING_CHOICE`，待 `selectChoice(optionId)` 后写入 `setFlags` 并跳至 `goto`（省略则顺延下一步）。
4. **`cue`**：`{ id?, type: "cue", actor?, anim?, lookAt?, cameraFocus?, sfx?, durationSec? }`
5. **`state`**：`{ id?, type: "state", setFlags?, questAdvance?, unlockDoor?, grantItems? }`
   - 原子状态提交，0 帧耗时；写入 `storyFlags` 并通知宿主推进任务/解锁机关。
6. **`wait`**：`{ id?, type: "wait", durationSec?, untilFlag? }`
7. **`parallel`**：`{ id?, type: "parallel", waitMode?: "all" | "lead", tracks: Step[] }`
   - `waitMode: "lead"`：主轨 `tracks[0]` 完成即结束整个并行块；
   - `waitMode: "all"`（默认）：等待全部非跟随子轨完成，且当所有主/定点 `actor_move` 子轨抵达后，自动向同块 `follow` 轨发出收敛信号，**杜绝跟随者卡住剧情**。

---

## 2. `StoryRunner` 确定性状态机与 `skip()` 保底提交规则

```text
IDLE ──(dispatchTrigger / startStory / playFromStep)──▶ RUNNING
  ▲                                                        │  ▲
  │                                            (choice)    ▼  │ (selectChoice)
  │                                                   WAITING_CHOICE
  │                                                        │
  └──────────(stop / 全部步骤完结 / skip() 保底提交)────────┘
```

- **`playFromStep(storyOrId, stepIndex)`**：将执行指针直接定位到合法区间 `[0, steps.length - 1]` 立即开演，供编辑器「▶ 从当前节点试演」毫秒级复现任意段落。
- **`skip()` 防卡死铁律**：玩家/测试跳过当前演出时，立即中止活跃移动/字幕/计时，随后从当前 `stepIndex` 扫描至剧本末尾（含尚未执行的 `parallel.tracks`），**按原顺序同步执行全部剩余 `state` 指令**（写入 `storyFlags`、触发 `onStateChange` 推进任务与开门），最后记录 `completedStories` 并回归 `COMPLETED`，确保绝不出现“跳过剧情导致任务永远卡死”的 P0 缺陷。
- **`serializeState()` / `restoreState()`**：纯 JSON 导出/恢复 `{ storyFlags, completedStories }`，零副作用兼容双项目存档系统。

---

## 3. `StoryWorldAdapter` × `ai-kit` A* 真寻路与 `follow` 防卡死机制

- **默认对接 `FTEngine/ai-kit/GridAStarAndFlowField.js`**：
  - 当宿主提供 `navGrid` 时，`actor_move` 每次规划路径直接调用 `findGridAStarPath(navGrid, startWorld, goalWorld, { smoothPath: true })`，NPC 严格沿可行走网格绕开障碍实墙与高代价区域，绝不穿墙瞬移；
  - 若目标临时不可达或无 `navGrid`，安全降级为局部直线步进并带超时保底，绝不抛异常。
- **`follow` 跟随防堆叠与自动收敛**：
  - 每帧基于领队最新世界坐标与 `offset: [ox, oy, oz]` 动态刷新目标点（超过 `0.6m` 偏移才重算 A* 避免高频抖动）；
  - 当并行块中全部非跟随领队到达目的地后，adapter 收到 `leadFinished = true` 信号：跟随者在到达 `stopDistance` 或经过 `1.8s` 收敛宽限窗后强制平滑收束完成，从机制上消灭永久死等。

---

## 4. `FTEditor` 第 4 标签页 `Story` 交互架构（严禁重型连线节点图）

继续挂载于 `FTEngine/ft-editor/`（沿用 `mountFtEditorIfDev` 非开发态 0 加载与 `FTCommonTools` 发包 `ft-editor/**` 0 KB 物理剥离门禁）：

1. **左栏（剧本列表）**：管理多份 `.story.json`，展示 `trigger` 摘要，支持新建与复制剧本。
2. **中栏（上 3D 视口 + 下竖向指令卡片流）**：
   - 上半区保持 3D 视口常亮，试演时实时绘制 A* 绿色路径折线、4 角色移动轨迹及底部/气泡字幕预览；
   - 下半区为清爽**竖向指令卡片流（Event List）**，按指令类型着色徽标，一键上移/下移/复制/删除/插入 6 类指令与 `parallel` 块（全部接入 `EditorCommandStack` 支持 `Ctrl+Z` / `Ctrl+Y`）。
   - **📍 场景拾点**：选中 `actor_move`（或 `parallel` 内 `actor_move` 子轨）点击「📍 场景拾点」，在 3D 视口点击地面与 `y=0` 平面求交，自动将 `[x, 0, z]` 写入目标坐标并入撤销栈。
3. **右栏（选中指令属性表单 + 实时校验）**：顶部实时呈现 `StorySchemaValidator` 绿/红徽标与报错定位；支持 `Ctrl+S` 经 `EditorSaveBridge` 原子保存至 `content/data/stories/<id>.story.json`（离线自动兜底复制/导出 JSON）。
4. **`window.__ftEditor` 探针扩展**：新增 `selectStory` / `selectStoryStep` / `insertStoryStep` / `simulateStoryGroundPick` / `playStoryFromCurrentStep` / `stopStoryRehearsal` / `getStoryRunnerSnapshot` / `exportStoryJson`，直供 QA 自动化回归。
