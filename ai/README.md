# FTEngine / ai-kit

引擎路线 `W5` 交付构件：零依赖纯逻辑 FSM / 行为树（BT）、四主角切换 3 队友协战 AI 模板（兼容 `InputSourceAdapter` 标准 `IControlInput`）以及网格 A* + 多目标群体 FlowField 流场寻路（支持 `100m` 整格原点漂移零误差）。

## 模块组成

- **`BehaviorTreeAndFsm.js`**：确定性有限状态机（守卫/冷却/优先级转换）与行为树节点库（`Selector` / `Sequence` / `Parallel` / `Condition` / `Action` / `CooldownDecorator` / `InverterDecorator` / `Blackboard`）。
- **`SquadCompanionAi.js`**：内置林川 / 奥森 / 沈沅 / 王猛 4 角色协战档案，支持楔形编队跟随、侧翼掩护、集火标定目标、低血避险翻滚与局部障碍/队友防扎堆避让，直接输出 `INPUT_SOURCE_TYPES.SQUAD_AI` 标准 `InputCommand`。
- **`GridAStarAndFlowField.js`**：`Uint8Array` 代价场导航网格（支持火区/泥沼高代价与 `applyOriginShift` `O(1)` 100m 原点漂移）、8 方向防穿角 A* + 视线拐点平滑、预分配 `Uint32Array/Float32Array` 多目标群体 FlowField（200+ 群怪 O(1) 查表零泄漏）。

## 快速验证

```powershell
node --test .\ai-kit\tests\AiKit.test.mjs
node .\examples\dev-server.mjs
# 访问：http://127.0.0.1:4181/examples/ai-kit-demo.html
```
