# `FTEngine` 联机网络计划：房间服务器 + UE 风格权威状态同步（`v0.33.0.0`）

> **更新时间**：2027-01-01 ｜ **基线版本**：`FTEngine v0.30.0.0` ｜ **状态**：`[APPROVED · 决策 #184 排期开工]`  
> **架构定调**：**房间服务器（Room Server）+ 权威状态同步（Authoritative State Sync），全面参考 Unreal Engine 成熟稳健的复制模型（NetRole / Property Replication / Replication Graph / Typed RPC）。**

---

## 一、为什么坚持「房间服务器 + UE 风格状态同步」

- **防作弊与弱网稳健**：所有核心判定（伤害、位置、道具、胜负）运行在权威房间服务器；客户端绝不直接修改他人状态，仅上传 16B 紧凑 `InputCommand` 与受控 `Server RPC`。
- **断线重连与中途加入零痛点**：相比帧同步（Lockstep）断线需从头快进重演数千帧，状态同步在客户端重连或中途加入时，房间服务器仅需下发 1 份完整基线快照即可瞬间同步！
- **天然契合「单人即 1 人房间」**：离线单人模式直接挂载内存 `Loopback` 房间服务器，多人联机零代码切换为 Node.js 独立 WebSocket / WebRTC 房间服务器。

---

## 二、现有网络底座盘点 vs UE 标杆补齐项

| 模块 | 当前已落地（`v0.22.0.0` 封版） | 决策 #184（`v0.33.0.0`）对标 UE 补齐项 |
| :--- | :--- | :--- |
| **二进制帧协议** | 冻结 28B 快照头 + 28B 实体布局（`NetworkContracts.js`）+ 16B `InputCommand` | 100% 向下兼容保留，扩展 Delta 属性位图帧与 RPC 包封 |
| **传输层** | `FtNetTransportChannel`（WebSocket / WebRTC DataChannel / Loopback 弱网仿真） | 复用既有双模传输，对接独立房间服务器会话管理 |
| **预测与插值** | `FtClientPredictionReconciler`（CSP 预测回滚 + 服务端延迟补偿）+ `NetSnapshotInterpolator` | 与 UE `NetRole` 正式绑定（`AutonomousProxy` 走预测，`SimulatedProxy` 走插值） |
| **房间大厅** | `FtLobbyMatchmaker`（1~8 人房间、房主顺位迁移、断线宽限令牌） | 升级对接真实可运行的权威房间循环 |
| **UE 风格复制图与属性同步** | ⚠️ 缺失（目前全量发 28B 实体，缺字段级脏位增量压缩与带宽调度） | **新增 `FtNetReplicationGraph.js`**：`NetRole` + 字段级脏位 Delta 压缩（省带宽 65%~85%）+ `NetCullDistance` 空间相关性 + `NetPriority` 带宽预算调度 |
| **UE 风格类型化 RPC** | ⚠️ 缺失 | **新增 `FtNetRpcRouter.js`**：`Server / Client / NetMulticast` 三类 RPC（`reliable / unreliable`）+ 所有权鉴权 + 防刷屏限流 |
| **独立房间服务器运行时** | ⚠️ 缺失（仅有大厅状态机） | **新增 `FtAuthoritativeRoomServer.js`**：零依赖纯 JS 房间服务器（支持 Node.js 真 WebSocket 多人房 + 内存 Loopback 单人房），固定 `20~60Hz` 权威 Tick、中途加入全量快照与断线重连恢复 |

---

## 三、UE 风格核心复制机制设计

### 1. 四档标准 `FT_NET_ROLES`（1:1 对齐 UE `ENetRole`）
- **`AUTHORITY`**：房间服务器权威实例，唯一可修改可复制属性与触发 `Multicast / Client RPC`；
- **`AUTONOMOUS_PROXY`**：本地玩家所控主角，立即执行本地预测（`FtClientPredictionReconciler`）并发送 16B `InputCommand` 至服务器校验纠偏；
- **`SIMULATED_PROXY`**：远端玩家、怪物与同步道具，由 `NetSnapshotInterpolator` 缓冲平滑插值，绝不主动上报输入；
- **`NONE`**：纯本地表现对象（粒子、本地镜头、装饰物），不进入网络复制。

### 2. 属性级脏位 Delta 压缩 + 相关性调度（`FtNetReplicationGraph`）
- 每个同步类声明 `replicatedProps`（如 `pos, yaw, hp, animState, gasTagsMask`）；
- 为每个已连接客户端维护 `lastAckedPropValues` 账本：每帧仅打包相对该客户端上次确认值发生变化的属性位掩码（`dirtyMask`），静止实体近 `0 B/帧`；
- 结合 `NetCullDistance`（空间相关性剔除，复用 `AoiAndParallelWorldRouter`）与 `NetPriority × timeSinceLastUpdate` 排序，在每客户端带宽预算上限（如 `16 KB/s`）内优先保障近身战斗实体丝滑同步，绝不撑爆弱网通道！

### 3. 三类类型化 RPC（`FtNetRpcRouter`）
- **`Server` RPC**：仅允许拥有该 Actor 的 `AutonomousProxy` 客户端调用，房间服务器严格校验 `ownerClientId === senderId` 后执行；
- **`Client` RPC**：服务器定向下发给拥有者客户端（如拾取确认、私人任务提示）；
- **`NetMulticast` RPC**：服务器向该 Actor 当前空间相关性（AOI）内的全部客户端广播（如技能特效、爆炸音效、受击反馈），支持 `unreliable` 防弱网积压。

---

## 四、验收与实机压测目标（决策 #184 · `FTEngine v0.33.0.0`）

- 真实 Node.js WebSocket 启动 `FtAuthoritativeRoomServer` + 2 个客户端（`AutonomousProxy` + `SimulatedProxy`）+ `100ms RTT / 5% 丢包` 弱网压测：
  - 验证字段级 Delta 压缩较全量快照省流量 **`>= 60%`**；
  - 验证超出 `NetCullDistance` 实体自动停止同步、进入范围即时补全量；
  - 验证 `Server / Client / NetMulticast` RPC 所有权越权拦截；
  - 验证客户端中途断线 3 秒后持令牌重连 1 帧恢复房间一致状态；
- 升级 `FtNetworkInspectorPanel` 展示房间 Tick、NetRole 徽标、Delta 省流率、空间剔除数与 RPC 实时日志，并由 QA 实录双支 `1440×810` MP4 封版 **`FTEngine v0.33.0.0`**。
