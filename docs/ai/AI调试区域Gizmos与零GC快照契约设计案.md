# AI 调试区域 Gizmos 与零 GC 快照契约技术设计案（`DESIGN-ENG-AI-GIZMOS-001 v1.0`）

> 归属域：L1 `FTEngine/core/AiDebugSnapshotContract.js`（零 GC 数据契约，运行期可保留）+ L4 `FTEngine/editor/AiDebugGizmosOverlay.js`（开发态可视化叠加层，正式包严格 **`0 KB` 物理剥离**）  
> 对应版本：`FTEngine v0.1.11.0`（决策 #58 Phase J-3B 收官 · 落实圆桌 `M-20261212-002` §3.1 #3 全部共识）

---

## 1. 架构分层与 DAG 零违例设计

为兼顾开发期高效调试 AI 感知/围攻/避障/LOD 与正式发包 `0 KB` 零调试代码残留，采用 **L1 契约解耦 + L2 只读写入 + L4 独立叠加** 三段单向架构：

```text
L1 FTEngine/core/AiDebugSnapshotContract.js   (纯数据扁平 Float32Array 契约；debugEnabled 默认 false → 0 分配 0 开销)
        ▲                                     ▲
        │ (L2 → L1 合法单向)                   │ (L4 → L1 合法单向)
L2 FTEngine/ai/*                              L4 FTEngine/editor/AiDebugGizmosOverlay.js
(仅 debugEnabled===true 时原地写入快照槽，      (消费 L1 快照绘制 4 层色盲友好 Gizmos，
 零 DOM、零反向 import editor/)                 经 FTCommonTools v0.0.1.35 门禁 0 KB 剥离)
```

---

## 2. 6 类扁平 `Float32Array` 零 GC 字段布局

当 `debugEnabled === false`（默认关闭）时，**不分配任何快照缓冲（`memoryBytes === 0`）**，AI 子模块首行即早退返回 `0`。当 `setDebugEnabled(true)` 激活后一次性预分配 6 组固定步长 `Float32Array`（稳态每帧 `0` 堆分配）：

| 通道 | 步长 (`Floats`) | 字段排布（索引 `0..stride-1`） | 数据来源 |
| :--- | :---: | :--- | :--- |
| `perceptionCones` | `12` | `[x, y, z, facingX, facingZ, effectiveRange, fovCosHalf, stateCode(0..3), awareness, hasLkp(0/1), lkpX, lkpZ]` | `ai/AiPerceptionSystem.js` |
| `soundRipples` | `8` | `[x, y, z, radius, loudness, categoryCode(0..3), ageSec, activeFlag]` | `ai/AiPerceptionSystem.js` |
| `safeZones` | `6` | `[centerX, centerZ, radius, minY, maxY, blockedCount]` | `ai/AiPerceptionSystem.js` |
| `combatSlots` | `10` | `[agentX, agentZ, slotX, slotZ, targetX, targetZ, roleCode(0..2), hasToken(0/1), poolCode(0/1), cooldownRem]` | `ai/CombatTokenCoordinator.js` |
| `rvoVectors` | `10` | `[x, z, prefVx, prefVz, actualVx, actualVz, radius, passagePriority(0..3), yielded(0/1), wallClipped(0/1)]` | `ai/LocalAvoidanceRvoLite.js` |
| `lodStates` | `6` | `[x, z, bucketCode(0=near/1=mid/2=far), dormant(0/1), tickRateHz, distMeters]` | `ai/AiLodScheduler.js` |

- 全 6 组通道均原生支持 `applyOriginShift(dx, dy, dz)`（`±100m` 三连漂移 `0.000000m` 误差）。

---

## 3. L4 `editor/AiDebugGizmosOverlay.js` 4 层色盲友好编码规范

为避免多图层叠加糊屏以及红绿色盲辨识困难，并严守**绝不与 NPC 头顶黄色 `?` 撞色撞形**红线（全 4 层禁选黄色 `#eab308`/`#facc15` 与问号 `?` 几何）：

| 层级 ID | 默认开关 | 渲染高度抬升 | 线型与色盲友好色板（Okabe-Ito 派系） | 可视化内容 |
| :--- | :---: | :---: | :--- | :--- |
| `L1_PERCEPTION_AND_SAFEZONE` | **开 (`true`)** | `+0.08m` | 实线天蓝 `#38BDF8`（视野锥）+ 虚线朱红 `#EA580C`（LOS / LKP 菱形标）+ 双圈青绿 `#14B8A6`（安全区边界） | 感知视觉锥 + 有效雾距/LOS + 听觉波纹 + LKP + `safeZoneGuard` |
| `L2_COMBAT_RINGS_AND_TOKENS` | **开 (`true`)** | `+0.22m` | 实线青 `#06B6D4`（内攻环）+ 虚线灰蓝 `#94A3B8`（外徘徊环）+ 粗实线品红 `#EC4899`（Attack Token 令牌连线） | 攻防双环站位槽 + 近/远程令牌持有者连线 |
| `L3_RVO_AND_NARROW_DOOR` | **关 (`false`)** | `+0.36m` | 实线翠绿 `#10B981`（实际避障速度）+ 虚线紫 `#A855F7`（期望速度）+ 优先级三角箭标 | RVO-lite 速度矢量 + `1.8m` 窄门 `passagePriority` |
| `L4_AI_LOD_BUCKETS` | **关 (`false`)** | `+0.50m` | 三环色码：Near 亮绿 `#22C55E`（实心圈）/ Mid 靛蓝 `#3B82F6`（短虚圈）/ Far 岩灰 `#64748B`（点划线） | AI LOD 三环分桶色码与刷新率 |

- **默认同屏严格 `<= 2` 层**（仅开 `L1 + L2`），支持按层独立开关与一键预设切换。

---

## 4. `FTCommonTools v0.0.1.35` 正式发包 `0 KB` 剥离契约

- 正式构建产物必须保留 L1 `core/AiDebugSnapshotContract.js`（供运行期 `ai/` 零成本引入），同时经 `WebBundlePackager` 自动剥离 `editor/`、`ft-editor/`、`editor/AiDebugGizmosOverlay.js`、`_debug_ai/`；
- 由 `ReleaseBundleAuditor`（`v0.0.1.35` 新增 `ai-debug-gizmos-leftover` 与 `FORBIDDEN_DEV_ENTRY_REFERENCE_PATTERN` 规则）完成双向验证：
  - **正向**：标准正式包 `passed === true, errorCount === 0`；
  - **负向**：若产物意外残留 `AiDebugGizmosOverlay.js` 或运行期代码非法引用 `AiDebugGizmosOverlay`，门禁必须立即拦截 `passed === false`。
