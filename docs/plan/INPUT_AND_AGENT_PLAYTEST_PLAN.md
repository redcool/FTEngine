# `FTEngine` 跨端输入体系梳理与 AI Agent 试玩输入计划（`v0.32.0.0`）

> **更新时间**：2027-01-01 ｜ **基线版本**：`FTEngine v0.30.0.0` ｜ **状态**：`[APPROVED · 决策 #183 排期开工]`  
> **关联现役设计**：[统一输入映射上下文与触发器系统设计案](../input/统一输入映射上下文与触发器系统设计案.md) ｜ [计划中枢](./README.md)

---

## 一、现有输入能力全面体检（已覆盖 vs 遗漏补齐）

经过全量源码梳理，`FTEngine/input/` 与 `FTCommonTools/input-actions/` 已非常扎实，覆盖了 **键鼠、多手柄（含 SteamDeck）与移动端触屏** 三大物理输入端：

| 维度 | 当前已落地能力 | 梳理出的缺口 / 补充项 |
| :--- | :--- | :--- |
| **键盘 & 鼠标** | `InputManager` + `PointerLock` + 鼠标单帧尖峰钳制 `<=120px` + `blur/visibilitychange` 失焦防卡键 + 运行时自由改键持久化 | 补充 **统一无障碍/手感档案**（X/Y 轴反转、开镜 ADS 独立灵敏度倍率、冲刺/蹲伏/瞄准「按住 vs 切换」选项） |
| **多手柄 & 震动** | `FtGamepadAndHapticsAdapter`（4 手柄/Xbox/DualSense/SteamDeck/Switch 识别、径向死区+幂次曲线、双马达震动）+ 2D UI 空间焦点导航 | 补充 **键鼠+手柄混用防图标闪烁滞回（`250ms` Debounce）**，解决 SteamDeck/PC 同时轻碰摇杆与鼠标时底部提示图标高频乱闪 |
| **触屏操作** | `TouchSingleButtonOverlay`（废土极简单主钮 + 横屏双摇杆）+ `TouchGestureEngine` + `InputAssistProfile` | 已有完整方案，后续在真机项目持续调优触控死区与误触保护 |
| **上下文与触发器** | 6 层优先级上下文栈（`UI_MODAL > MECH_PILOT > ON_FOOT`）+ `Tap / Hold / Charge / Chord / UseItemOrCycle` + `0.18s` 动作缓冲 + `16B` 二进制 `InputCommand` | 已完备，需让 **AI Agent 试玩源** 走完全相同的语义通道 |
| **AI Agent 试玩输入** | ⚠️ **核心缺口**：目前 Agent/QA 试玩需靠 CDP 模拟 DOM 键盘鼠标，脆弱且难以做高层语义动作与确定性复现 | **新增一等公民 `FtAgentPlaytestInputProvider`（`INPUT_SOURCE_TYPES.AGENT_PLAYTEST`）+ 确定性录制回放 + MCP 试玩工具桥！** |

---

## 二、核心新增：AI Agent 试玩输入驱动（`FtAgentPlaytestInputProvider`）

遵循 `FTEngine`「单向数据流 + 单人即 1 人房间（`CharacterEntity ← IControlInput`）」架构，Agent 试玩**绝不侵入游戏业务代码**，而是作为第 4 类标准输入源直接插入 `InputManager` / `PlayerInputComponent`：

```text
[键鼠] / [手柄] / [触屏] / [AI Agent Playtest Provider]
                  │
                  ▼  (完全相同的 InputMappingContext + InputTrigger + 16B InputCommand)
         [只读 InputSnapshot]  ──▶  游戏玩法 / 角色 / 相机 / 网络
```

### 四大核心能力
1. **高层语义操控 API（对 LLM / 自动化 QA 极度友好）**：
   - `setMoveAxis(x, z)` / `moveToward(currentPos, targetPos, stopRadius)`（自动算方向并停在目标点）；
   - `lookAt(cameraPos, targetWorldPos)`（平滑输出标准 `Look` 轴向转向目标）；
   - `pressAction(actionId)`、`holdAction(actionId, durationMs)`、`releaseAction(actionId)`；
   - `enqueueScript(steps)`：支持声明式多步试玩脚本（如 `[{ type:'moveToward', to:[10,0,5] }, { type:'holdAction', action:'Sprint', ms:800 }, { type:'pressAction', action:'PrimaryAttack' }]`），纯 JSON 可由 Agent 直接下发！
2. **人类接管优先（`yieldOnHumanInput: true`）**：
   - 当人类随时按下键盘、移动鼠标或拨动手柄时，Agent 输入源立即优雅让权（不与人类抢镜头或卡按键），方便人机协同调试与半自动测试。
3. **确定性录制与帧级回放（`InputSessionRecorder`）**：
   - 将人类试玩或 Agent 试玩逐帧编码为紧凑 JSON / 16B 二进制流，支持 **100% 确定性复现 Bug 与回归测试**（彻底告别脆弱的 `sleep + mouseClick` 测试脚本）。
4. **直连 `FTEngine/mcp/` 试玩桥接**：
   - 暴露标准化只读观察 + 语义操控工具，使外部 AI Agent 可通过 MCP 对运行中的任何 FT 游戏执行「观察状态 → 决策行动 → 注入语义输入 → 录制回放」闭环试玩！

---

## 三、交付排期（决策 #183 · `FTEngine v0.32.0.0`）

1. **`FTEngine/input/FtAgentPlaytestInputProvider.js`**：实现语义操控、声明式脚本队列、人类让权与确定性录制回放（0 DOM 依赖、4 轮 `+0/+0`）；
2. **`FTEngine/input/InputManager.js` 温和升级**：补齐 `250ms` 混合设备提示防抖、无障碍/灵敏度配置档案与 `attachAgentPlaytestProvider()`；
3. **`FTEngine/mcp/` 试玩动作桥接 + `FTEngine/editor/FtInputAndAgentPlaytestPanel.js`**：编辑器内可实时查看四端输入状态、一键录制/回放与运行 Agent 试玩脚本，经 QA 双 MP4 实拍验真。
