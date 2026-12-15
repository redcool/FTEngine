# 魂系分层动作混合与 `BoneTexture` 双层压缩技术设计案

- **文档编号**：`DESIGN-ENG-ANIM-ACTION-001`
- **版本**：`v1.0`（待 PM 审定与跨项目圆桌评审）
- **归属域**：`SimpleFileBrain/EngineDev/animation/`（已实现后按治理规范随码伴随 `FTEngine/docs/animation/` 与 `FTCommonTools/docs/anim-texture/`）
- **上位依据**：
  - `SimpleFileBrain/3 废土宇宙工程目录架构.txt`（`FTEngine → FTCommonTools(@ft/common/*) → Three.js` 三层零拷贝架构）
  - `SimpleFileBrain/EngineDev/architecture/FTEngine三层零拷贝架构与Unity组件化及去妥协演进总案.md`（`DESIGN-ENG-ARCH-3.0 v1.0`）
  - `SimpleFileBrain/docsRules/大工程健壮度专项审计规范.md`（`SPEC-ENG-ROBUSTNESS-001 v1.0` · `R1~R8` 一票否决）
  - `SimpleFileBrain/EngineDev/architecture/纯核心单元与流程调度器KISS编码规范.md`（`SPEC-ENG-KISS-001 v1.0`）
- **状态**：`[PROPOSAL · 待圆桌评审]`（人类主理人 `gamebox1` 2026-12-15 方向拍板确认）

---

## 一、核心设计哲学与范围

1. **规则与剪辑彻底解耦**：老头环（Elden Ring）式动作系统的本质不是为每把武器写分支状态机，而是**「一套统一的动作混合与派生规则 + 可热插拔的纯 JSON `ActionGraph` / `MoveSetProfile` 剪辑映射表」**。换武器、切单/双手、切换近战/远程、登乘机甲，均只切换配置，代码零特判。
2. **纯 JSON 声明式配置（AI Agent 极度友好）**：不复刻 Unity `.controller` / UE 蓝图的可视化连线格式；将状态、转换条件、5 段相位窗、骨骼遮罩层与派生表固化为纯 JSON 资产，Agent 可直接读/写/Diff/做静态 Schema 校验（拦截死锁状态与缺剪辑），人类在 `FTEditor` 实时可视化预览调参。
3. **零妥协 GPU `AnimTexture` 主力 + 极简高性价比 Web 压缩**：主力走 GPU 骨骼贴图多采样混合（常规 `<= 5` 活跃槽、硬顶 `<= 10` 槽）；摒弃重型 C++ ACL WASM，采用 Web 端独有高性价比 **`FTAT v2`（`2-Texel Pos+Quat` 显存结构压缩 + 常量轨剔除/帧间差分/Deflate 传输压缩）**，一份格式同时服务 GPU 采样与极少数白名单 CPU 保底。
4. **单向输入消费**：动作系统只单向读取 `InputSystem` 加工输出的只读 `InputSnapshot`（见 `DESIGN-ENG-INPUT-SYSTEM-001`），绝不监听底层硬件事件。

---

## 二、全量角色动作与派生规则矩阵

### 2.1 普通基础动作（L0 Base）
- **移动与姿态**：待机（`Idle`）、8 向走/跑（`Walk / Run`）、冲刺（`Sprint`，移动中长按翻滚键）、蹲走/匍匐（`CrouchIdle / CrouchMove`）、跳跃/滞空/落地（`Jump / Fall / Land`）、爬梯（复用已有 `LadderClimbAndRollController`）。
- **闪避与生存**：翻滚（`Roll`，单击翻滚键触发无敌帧与归一化速度曲线，零起身滑步）、死亡/倒地（`Death`，支持短瞬切换 13 骨布娃娃并休眠烘焙回 GPU）。

### 2.2 攻击派生全集（统一派生路由表，零硬编码）
| 派生类型 | 触发条件（消费 `InputSnapshot` 语义动作） | 行为与手感约束 |
| :--- | :--- | :--- |
| **单击轻攻** | 地面常态单击主攻击 | 播放当前 `MoveSet` 第 1 段轻攻 |
| **连续连击** | 主攻击连续点按（吃 `0.18s` 缓冲）或按住不放 | 在每段 `CancelWindow` 自动衔接 `Combo_1 → Combo_2 → ... → Combo_N`；末段带明显恢复硬直（允许翻滚取消后半段） |
| **重击 1（跳劈）** | 跳跃滞空期间按主攻击 | 强制派生空中下劈重击，高削韧与落地震荡 |
| **重击 2（蓄力重击）** | 主攻击长按 `>= 0.28s` 进入蓄力循环，松手（或满蓄）释放 | 模拟蓄力过程，按蓄力比例增益伤害、削韧与 `Hitstop` |
| **冲刺攻击** | `Sprint` 态按主攻击 | 派生突进追击招式，衔接速度惯性衰减曲线 |
| **翻滚 / 后撤攻击** | 翻滚末尾取消窗内按主攻击 | 快速低姿反打，保持魂系攻防节奏 |
| **蹲伏 / 潜行偷袭** | `Crouch` 态按主攻击（背后近距自动判定背刺） | 补齐蹲走闭环 |
| **防御后反击（Guard Counter）** | 成功格挡命中后 `0.35~0.50s` 防反窗内按主攻击 | 播放高削韧防反动作 + 清晰音效/闪光提示 |
| **受击后反击** | `T2 中/重受击` 硬直恢复窗（末尾 `0.25s` 缓冲）按主攻击 | **所有武器通用直接打出**，附带短暂前段霸体防无限连 |
| **处决 / 致命一击** | 面对破防/削韧倒地目标近距按主攻击 | 短暂无敌帧 + 触发 `CameraTrack` 特写轨 |

### 2.3 装备持握姿态（Stance）与防御/瞄准自适应
- **3 种持握姿态**：单手（一手武器 + 一手防具/盾或空手）、双手持（双手握同一武器，换用 `2H` `MoveSet`）、双持武器（左右手各持一武器；同类武器支持双持同步连段，异类武器各自独立动作槽）。切换姿态走 **L1 上半身遮罩**，允许边跑边切手不罚站。
- **次攻击键上下文自适应**：
  - **全近战武器**：按住次攻击键进入统一 `Guard` 状态——**双手盾、单手盾、无盾武器格挡共用一套防御状态机**，靠装备属性（减伤率、精力消耗倍率、弹刀等级）与盾砸派生拉开体验；精力归零触发 **破防大硬直（Guard Break）**；
  - **含射击武器（枪/弓）**：按住次攻击键自动进入 `Aim` 瞄准态（L1 上半身举枪/拉弓 + L0 下半身 8 向 Strafe 平移 + 主攻击击发 + 换弹可被翻滚打断）。

### 2.4 乘机甲 TPS 混合模式（双肩炮独立并发通道）
- 登乘机甲后切换至机甲 `MoveSetProfile`（71 骨 `float32` 防微颤），下半身继续走常规移动/翻滚/冲刺；
- **左肩炮 / 右肩炮**作为两条**完全独立的叠加槽（L2 Additive + `SocketRegistry` GPU 挂点）**并发运行：独立冷却、独立后坐力叠加、独立枪口 VFX，开炮不打断行走与主武器攻击。

### 2.5 受击分级与韧性（Poise）
- **T0 霸体受击**：仅受击闪白 + L2 轻微震颤叠加，不打断动作；
- **T1 轻受击**：L1 上半身受击叠加，打断轻攻前摇但不断移动；
- **T2 中/重硬直**：L0 全身打断，开启 `0.25s` **受击后反击缓冲窗**；
- **T3 击飞 / 倒地**：短暂倒地保护帧，输入方向+翻滚可提前受身起身。

---

## 三、动作 5 段相位窗与 4 层 GPU 混合架构

### 3.1 统一 5 段相位模型（复用 `ActionTimeline`）
每个战斗动作节点在 JSON 中显式标注归一化区间 `[0, 1]`：
1. `windup`（前摇 + 锁怪转向追踪窗）；
2. `active`（命中判定激活窗 + 朝向锁死）；
3. `cancelWindow`（连招 / 翻滚 / 防御提前取消窗，消费 `0.15~0.22s` 输入缓冲）；
4. `recovery`（硬直恢复，可慢速混回 `Idle`）；
5. `hyperArmor`（霸体防打断窗，可选）+ `velocityCurve`（归一化位移速度曲线，交由 `SoulsCharacterController` + `PhysicsWorld` 推进，杜绝滑步与穿墙）。

### 3.2 四层固定优先级混合 + GPU 采样硬预算
基于 `FTCommonTools/anim-texture/MultiClipBlendTree.js` 扩展支持 4 层混合，严格控制着色器采样成本：
- **L0 全身基础层（Base，1~2 槽）**：待机 / 8 向移动 / 蹲 / 跳 / 翻滚 / 全身攻击跨淡；
- **L1 上半身遮罩层（UpperBody Mask，0~2 槽）**：举盾防御 / 举枪瞄准 / 边走喝药 / 边走切手 / 换弹；
- **L2 局部叠加层（Additive，0~2 槽）**：左/右肩炮后坐力、格挡震颤、轻受击微颤；
- **L3 物理/IK 覆盖层（CPU 白名单）**：仅在斜坡脚部 IK、布娃娃瞬间切入，休眠自动回切 GPU。
- **采样硬预算**：常态活跃混合槽严格 **`<= 5` 槽**，极端双肩炮+喝药+受击跨淡硬上限 **`<= 10` 槽**；超出时按优先级裁剪最低权重 Additive 槽并记录统计。

---

## 四、`FTAT v2` 动画双层压缩设计（Web 端高性价比方案）

### 4.1 为什么 GPU 动画图【严禁】使用 ASTC / BC7 / ETC2 块压缩
- 常规纹理块压缩按 `4×4 / 6×6` 像素块执行有损色域插值；骨骼图相邻纹素存放的是不同矩阵分量或不同骨骼，块混色会破坏旋转正交性导致角色拉丝炸裂，且 8-bit 精度会造成厘米级位移抖动。

### 4.2 高性价比双层压缩设计（零 C++ ACL WASM 包体负担）
1. **显存结构压缩（`3-Texel Matrix3x4` → `2-Texel Pos+Quat`）**：
   - `Texel 0` = `vec4(qx, qy, qz, qw)`（单位四元数旋转，强制半球对齐防 NLerp 绕远路）
   - `Texel 1` = `vec4(px, py, pz, uniformScale)`（平移 + 统一缩放）
   - **硬收益**：
     - 显存立降 **33%**（50 骨人形 `Float16`：`24B → 16B/骨/帧`，比 Float32 矩阵省 **66.7%**；71 骨 6.8m 机甲 `Float32`：`48B → 32B/骨/帧` 同样零微颤）；
     - 顶点着色器每骨采样从 **3 次降为 2 次**（4 骨蒙皮 `12 → 8` 次纹理采样）；
     - 四元数 NLerp 插值彻底消除大角度挥刀时的手腕缩扁畸变；
     - 文件头保留 `layout = 1 (matrix3x4) | 2 (pos_quat_2texel)`，100% 向下兼容 `FTAT v1` 与极少数非均匀缩放骨架。
2. **磁盘 / 网络传输压缩（Web 原生零依赖流式解码）**：
   - `FTAT v2` 载荷采用：**静止/常量骨骼轨道剔除**（恒定帧仅存 1 份，71 骨机甲大量固定骨近乎 0 字节）+ **帧间差分（Delta）** + **标准 Deflate/Zlib**（浏览器走原生 `DecompressionStream('deflate')`，Node 走 `node:zlib` 零三方依赖）；
   - 相比未压缩 `Float32` 矩阵，传输体积直降 **80%~88%**；首次加载一次性解码写入 `SharedBoneTexturePool`，**运行期 0 CPU 解压开销**，且同一份解码数据直接供 CPU 挂点与白名单保底复用（单一真源）。

---

## 五、三层模块切块与接口契约（严守 `<= 350L` / DAG 0 违规）

| 层级 | 文件路径 | 核心职责（纯核心单元 + 调度器） | 预估行数 |
| :--- | :--- | :--- | :---: |
| **L0 `FTCommonTools`** | `anim-texture/AnimTextureV2Codec.js` | `FTAT v2` `2-Texel Pos+Quat` 编解码、常量轨道剔除、帧间 Delta + Deflate 压缩/解压、与 `matrix3x4` 互转及 GLSL/WGSL 双纹素蒙皮片段 | `<= 340L` |
| **L0 `FTCommonTools`** | `anim-texture/MultiClipBlendTree.js`（增量扩展） | 新增 `additive` 层模式、活跃槽硬限 `<= 10`（常态 `<= 5`）裁剪与统计 | 增量 `+45L` |
| **L2 `FTEngine`** | `animation/action-combat/ActionGraphSchema.js` | 纯 JSON `ActionGraph` / `MoveSetProfile` 强校验器（拦截死锁状态/越界相位窗/超槽预算）与默认魂系+机甲预设模板 | `<= 260L` |
| **L2 `FTEngine`** | `animation/action-combat/ActionPhaseAndComboEvaluator.js` | 5 段相位窗推进、连击/蓄力/跳劈/冲刺攻/防反/受击快反派生纯逻辑求值（预分配 `out` 槽 0 GC） | `<= 320L` |
| **L2 `FTEngine`** | `animation/action-combat/LayeredActionCombatComponent.js` | 挂载于 `@ft/common/scene-graph` `GameObject` 的流程调度器，单向消费 `InputSnapshot`，驱动 `CharacterAnimationComponent` 4 层混合与机甲双肩炮叠加，直连 `FT Statistics` | `<= 340L` |

---

## 六、验收标准与测试用例矩阵（`TC-ACT-01 ~ TC-ACT-08`）

1. **`TC-ACT-01`（`FTAT v2` 双层压缩往返）**：50 骨人形（`float16`）与 71 骨机甲（`float32`）编码为 `FTAT v2`（`2-Texel Pos+Quat` + 常量剔除 + Deflate），体积较未压缩 `Float32` 矩阵缩减 **`>= 75%`**，解码旋转误差 `< 1e-3 rad`、71 骨平移误差 `< 1e-5 m`，100% 兼容 `FTAT v1` 读取；
2. **`TC-ACT-02`（纯 JSON `ActionGraph` 校验）**：合法魂系+机甲配置 0 错，非法缺失目标状态/越界相位窗/`> 10` 槽配置抛出明确中文错误；
3. **`TC-ACT-03`（连击 + 两种重击 + 冲刺攻）**：验证单击、按住连击末段硬直、空中跳劈（重击 1）、长按蓄力松手（重击 2）、冲刺攻击与翻滚攻击精确触发；
4. **`TC-ACT-04`（防御与瞄准自适应 + 破防/防反）**：纯近战次键进 `Guard`（单/双手盾共用状态仅属性不同），格挡后 `0.35s` 窗内按主攻进防反，精力归零进 `GuardBreak`；切射击武器次键自动进 `Aim`；
5. **`TC-ACT-05`（受击 T0~T3 + 受击后直出快反）**：T0 霸体不断招；T2 硬直恢复窗内按主攻直接打出快反且带短暂霸体；
6. **`TC-ACT-06`（机甲双肩炮并发叠加）**：行走/冲刺/主攻中独立发射左/右肩炮，L2 Additive 叠加不打断 L0 基础层，活跃采样槽严格 `<= 5`（极端 `<= 10`）；
7. **`TC-ACT-07`（真机着色器编译 + 4 轮 `+0/+0` + 1,000 帧 0 GC）**：`2-Texel Pos+Quat` GLSL 300 es + WGSL 纳入 `npm run audit:shaders` 全绿通过，1,000 帧热路径 0 GC 分配，4 轮销毁显存 `+0/+0`；
8. **`TC-ACT-08`（实机交互 Demo + 2 图目检）**：交付 `phase-m5-action-combat-input-demo.html` 与 2 张禁 WebGPU 实拍图（魂系近战/蓄力/防反/跳劈 + 机甲双肩炮/远程瞄准），`FT Statistics` 零 `--` 占位符，封版标注 `[ENGINE_READY · 待 GW/RPG 实战磨练]`。
