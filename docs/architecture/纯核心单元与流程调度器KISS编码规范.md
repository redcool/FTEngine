# 纯核心单元与流程调度器 KISS 编码规范（`SPEC-ENG-KISS-001 v1.0`）

> 归属域：`SimpleFileBrain/EngineDev/architecture/`  
> 适用范围：**`FTEngine`、`FTCommonTools` 及全工作室 5 个游戏项目（`FeiTuGameWorld` / `FeiTuGamePrj_rpg` / `FeiTuTeamPrj` / `FeiTuFortress` / `FeiTuCart`）全部运行期与离线工具代码**  
> 思想源头：人类主理人 `gamebox1`《`8 制作经验分享.txt`》核心工程哲学 + 2026-12-13 决策 #62/#63 架构实践沉淀  
> 生效日期：2026-12-13

---

## 1. 核心目标：为什么要立这条规范

随着引擎和游戏项目持续演进，大型模块（尤其是 `rendering/`、`physics/`、`animation/`、`editor/`、`ai/` 与离线烘焙管线）天然容易长成 `1,200~1,700+` 行的“巨石文件”。巨石文件带来三类致命内耗：
1. **耦合蔓延**：一个改动牵动几十个隐藏成员变量，修一个 Bug 引入两个新 Bug；
2. **测试困难**：想测一个数学/状态小逻辑，不得不 mock 整个场景、WebGL 上下文和 20 个依赖对象；
3. **AI 与人类协作成本激增**：单文件过长导致理解成本、Review 难度和上下文消耗同步放大。

本规范将人类主理人确立的 **「纯核心单元（Stateless Core Units）+ 流程调度器（Orchestrator）」** 固化为工作室长期工程红线：**用切块单元控制文件长大节奏，用显式传参锁死耦合边界，用流程调度器清晰串接业务。**

---

## 2. 六大铁律

### 铁律一：规模红线与子模块切块机制（杜绝巨石文件）
1. **推荐单文件规模**：`200 ~ 450` 行（高内聚、一屏心智可完整掌控）；
2. **硬警戒红线**：**`600` 行**（单测/架构门禁监测阈值）。新建业务源码文件严禁突破 `600` 行；历史存量文件一旦因需求扩展逼近或超过 `600` 行，**必须先按核心单元切块至所属大模块的子模块文件，再写新功能**；
3. **大模块目录组织**（以 `rendering/`、`editor/`、`animation/`、`ktx2-pipeline/` 为范式）：
   ```text
   <domain>/<module>/
   ├── <ModuleOrchestrator>.js      # 对外门面与主流程调度器（<= 600 行，推荐 250~480 行）
   ├── <SubUnitA>Math.js            # 无耦合纯计算单元（<= 450 行）
   ├── <SubUnitB>Builder.js         # 无耦合数据组装/解析单元（<= 450 行）
   ├── <SubUnitC>GpuPass.js         # GPU 资源执行单元（<= 450 行）
   └── index.js                     # 薄聚合出口（仅 re-export，严禁写业务逻辑）
   ```
4. **公开 API 零破坏**：大文件拆块时，原主类/主文件保留为**轻量门面与流程调度器**，既有对外导出签名保持 100% 向后兼容。

---

### 铁律二：类型单一大事 + 类内小方法单职责 + 调度器像“总谱目录”
1. **一个类型只做一件大事**（如 `BipedalMechAnimator` 只统筹机甲动画帧更新，不把骨骼表、武器挂点四元数数学、攻击叠加细节全塞在同一个文件里）；
2. **每个内部方法 / 拆出函数只做一件小事**：函数体建议控制在 `15 ~ 50` 行，见名知意，输入输出清晰；
3. **流程调度器方法像目录一样干净**：主入口方法（如 `update()`、`executeFrame()`、`packTexture()`、`buildEditor()`）建议控制在 **`30 ~ 60` 行以内**，只负责按明确顺序把参数喂给各个小单元/小方法，绝不在调度器方法内堆砌大段底层数学、循环或字符串拼接模板。

```js
// ✅ 推荐：调度器只串流程，单元靠传参，一眼看懂全链路
update(deltaSeconds, inputState, outPose) {
  const dt = clampDeltaSeconds(deltaSeconds);
  resolveLocomotionWeights(this._rigProfile, inputState, this._scratchWeights);
  evaluateBaseSkeletonPose(this._rigProfile, this._scratchWeights, dt, outPose);
  applyCombatActionOverlay(this._overlayState, dt, outPose);
  syncWeaponMountFromPose(this._weaponConfig, outPose, this._scratchWeaponTransform);
  return outPose;
}
```

---

### 铁律三：单元无耦合 + 显式传参 + 预分配 `out` 槽位（兼得解耦与 0 GC）
1. **禁止隐式耦合**：核心子单元**严禁**反向 `import` 上层调度器，**严禁**偷偷读写模块级可变全局单例或 `window.*`，所有运行所需数据必须通过函数参数显式传入；
2. **高频热路径零 GC 传递规范**（面向 `Three.js / WebGL2 / WebGPU` 60fps 主循环）：
   - 离线工具 / 初始化 / 低频路径：纯函数直接返回不可变值对象即可；
   - **每帧热路径（`update` / `render` / `step` / `interpolate`）**：禁止小单元每帧 `return { x, y, z }` 或 `[...]` 制造垃圾对象！统一采用 **「只读输入参数 + 预分配 `out` 写入目标 / TypedArray」**：
     - 由**上层流程调度器**在构造期一次性预分配 `_scratch*` / `frameContext` 槽位；
     - 每个子单元只读输入、写入 `out` 槽位，不产生任何堆分配；
     - 高频核心单元须配 **1,000 帧稳态零分配回归测试**。

---

### 铁律四：显式状态所有权双分类（纯计算单元 vs 资源执行单元）
为了防止“拆分后显存或事件监听不知归谁释放”，所有子单元严格划归两类之一：
1. **纯计算 / 规则 / 规划单元（Stateless Core Unit）**
   - **特征**：零 DOM、零 `THREE.WebGLRenderTarget`、零 `GPUDevice`、零文件/网络 I/O；
   - **收益**：在纯 Node.js `node --test` 中毫秒级全覆盖测试，跨端（WebGPU / WebGL2 / Worker / Node）100% 复用。
2. **GPU / DOM / I/O 资源执行单元（Resource Execution Unit）**
   - **特征**：真实持有 GPU RenderTarget、ShaderMaterial、Buffer、AudioNode 或 DOM 节点；
   - **强制四件套契约**：统一暴露 `init(...)` / `execute(params)` / `resize(w, h)` / `dispose()`（GPU 单元额外支持 `onContextRestored()` 原地重建）；
   - **所有权红线**：生命周期**100% 由上层流程调度器统一托管**，严禁单个子单元私自 `new` 游离显存对象且漏掉 `dispose()`。

---

### 铁律五：原生单元测试友好（测透小单元 → 调度器自然稳健）
1. **独立可导出**：拆出的核心小单元全部作为具名纯函数或轻量无耦合模块导出，单测直接 `import` 验证边界输入、NaN/异常兜底、数学不变量，**无需 mock 整个庞大引擎类**；
2. **双层验证闭环**：
   - **单元层**：每个核心单元覆盖正常输入 + 边界极值（0 / 负值 / 奇数视口 / 空配置 / 缺设备降级）；
   - **调度层**：流程调度器做集成测试（串联调用顺序、状态流转、`dispose` 4 轮显存 `+0/+0`）；
   - **实战层（拒绝纸面假跑）**：凡涉及渲染、物理、UI、相机的模块，必须配真实 Three.js / 无头 Chromium 验证 Demo 与 `audit-shaders.mjs` 真着色器编译门禁，确保产出的是**真实像素而非纸面公式**。

---

### 铁律六：防过度碎片化平衡线（拒绝“洋葱地狱”）
拆块的目的是**把复杂度和变更影响锁在单元边界内**，不是盲目追求文件数量：
1. **不碎拆**：3~20 行且紧耦合的几个辅助数学函数归在同一个领域子单元文件中，不搞“每函数一文件”；
2. **调度器最多两层**：**域级总调度器**（如 `FtWorldRenderPipeline`）→ **模块内流程调度器**（如 `ThreePostProcessComposer` / `BipedalMechAnimator`）→ **核心子单元**。禁止出现三四层只做参数透传的空壳转发类；
3. **跨设备统一入口配合本规范**：结合 `DESIGN-ENG-TOOLS-001`（`ComputeShaderTools` / `ShaderLibTools` / `GpuTextureAndBufferTools` / `DeviceDispatchTools` / `NumericGuards`），不同后端/设备的分支判断统一收口到工具类单元，业务调度器保持完全干净。

---

## 3. 标杆示范（决策 #62 Phase L2B 实盘成果）

以下 3 组重构已实盘验证本规范的有效性（100% 向后兼容、单测全绿、主调度器大幅瘦身）：

| 原巨石文件 | 重构前 | 重构后主调度器 | 拆出的无耦合核心子单元 |
| :--- | :---: | :---: | :--- |
| `FTEngine/editor/FtEditorWorkbench.js` | `1,702` 行 | **`489` 行** | `editor/workbench/FtEditorWorkbenchStylesAndDefaults.js` · `PanelsRenderer.js` · `QaProbe.js` |
| `FTEngine/animation/character-camera-rig/BipedalMechAnimator.js` | `1,555` 行 | **`375` 行** | `MechRigProfilesAndMath.js` · `MechCombatActionOverlay.js` · `MechWeaponMountSync.js` |
| `FTCommonTools/ktx2-pipeline/Ktx2TexturePacker.js` | `1,521` 行 | **`632` 行** | `Ktx2PresetPlanner.js` · `PngPixelCodec.js` · `NativeCliToolDiscovery.js` |

---

## 4. 验收与代码审查 Checklist（供 `PM_Ops` 与全员自检）

每次提交新模块或重构存量模块，须逐条核对：
- [ ] 新增业务源码文件是否全部 `<= 600` 行？（超大功能是否已切块为子单元存放于子模块目录？）
- [ ] 主调度器入口方法是否像“总谱目录”一样简洁（`30~60` 行内），未堆砌底层计算细节？
- [ ] 每个拆出的纯计算子单元是否做到 0 反向依赖、0 全局隐式状态，且热路径采用 `out` 复用槽零 GC？
- [ ] GPU/DOM/IO 资源子单元是否统一由调度器托管 `init/execute/resize/dispose` 生命周期？
- [ ] 每个核心子单元是否有对应的独立单元测试，且渲染类模块已通过真 Chromium / `audit-shaders` 实战验证？
- [ ] 是否恪守了“零物理删除（旧文件进 `.trash/`）、严守 L0→L4 DAG、0 商业二进制/0 `refs/PowerXXX`”工作室底线？
