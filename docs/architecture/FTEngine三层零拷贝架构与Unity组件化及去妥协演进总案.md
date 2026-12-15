# FTEngine 三层零拷贝架构、Unity 风格组件化与「去妥协·真上屏」演进总案（`DESIGN-ENG-ARCH-3.0 v1.0`）

> **文档编号**：`DESIGN-ENG-ARCH-3.0 v1.0`  
> **适用范围**：全工作室中台底座（`FTCommonTools` + `FTEngine`）及全部 5 个游戏项目（优先落地 `FeiTuGameWorld` 与 `FeiTuGamePrj_rpg`）  
> **定调来源**：2026-12-14 ~ 2026-12-15 人类主理人 `gamebox1` 与 `FTEngineMaster` 深度架构共识（践行 `SimpleFileBrain/8 制作经验分享.txt`）  
> **状态**：`[DRAFT · 已提请 PM 审计并组织跨部门评审立项]` · **日期**：`2026-12-15`

---

## 一、六大顶层工程定案（人类拍板红线）

本次架构升级是对 `FTEngine v0.4.3.0` 的**系统性升维与彻底去债**，确立 6 条长期不可动摇的工程铁律：

1. **三层零拷贝架构（严禁拷贝代码）**：
   - **顶层 `FTEngine`**（真实游戏引擎域：渲染/物理/相机/动画/世界/AI/音频/UI/网络/输入/`FT Statistics`/画质/`FTEditor`），将 `FTCommonTools` 视为基础插件库直接调用；
   - **中层 `FTCommonTools`**（通用算法、数据结构、Three.js 封装与工具类、Power 思想转化插件、第三方能力封装，如 `physics-core`、`compute-shader`、`anim-texture`、`worker-job-system`、`scene-graph`）；
   - **底层 `Three.js`**（专职承担 GPU 上下文、几何/纹理/骨骼提交、GLTF 解析与浏览器驱动兼容等底层脏活）。
   - **铁律：「代码只能引用，彻底禁止拷贝」**（拷贝一时爽，是工程的火葬场）。彻底清除历史拷贝债（`FTEngine/physics/core/` 6 份镜像拷贝 + 各游戏仓 `vendor/FTEngine/` 与 `vendor/FTCommonTools/` 拷贝机制）。
2. **以 Unity 为默认参考的组件化 + `Transform` 父子链**：
   - 降低人类与所有 Agent 的学习成本；遵循 OOP 组合优于继承（一个组件只做一件事）；
   - 通过唯一必选的 `Transform` 组件构建父子链（脏标记延迟求值世界矩阵 + 根节点一键 FP64 原点漂移）；底层大批量热点（粒子/物理/草群/怪群）依然走 SoA 扁平数组批处理。
3. **物理引擎显式拆分为 2 个独立包（CPU 权威包 vs GPU 粒子物理包）**：
   - 两者技术路线截然不同，物理分包保持极净边界：
     - **CPU 权威物理包**：核心算法沉入 `FTCommonTools/physics-core/`，管玩法移动/相机物理球体/LOS 射线/刚体/关节/布娃娃 + 按需 `0 KB` Rapier3D 插件，**保障全图形 API 100% 稳定运行**；
     - **GPU 粒子物理包**：WGSL/Compute 算子沉入 `FTCommonTools/compute-shader/`（ComputeShader 模块），管海量 XPBD 布料/披风/柔体融球/碎块/PBF 粒子，并在 WebGPU 下与 `AnimTexture` 共享同一张 BoneTexture 完成 **0 回读 GPU 骨骼碰撞闭环**（WebGL2 自动降级 `WorkerJobSystem`）。
4. **全面禁止「能跑就妥协」：`FT_PBR` 与 GPU `AnimTexture` 真上屏**：
   - **渲染主力**：正式游戏场景与角色**必须由 `FT_PBR`（源于 `pbr1` / `PowerLit` / `FastLit` 并整合天气湿润/积雪/双法线/3 层 4S/屏门 Dither）直接渲染**；遇到阴影、色偏、法线、合批等问题必须用 5Why 深挖并修透 `FT_PBR`，**严禁妥协退回裸 `MeshStandardMaterial`**；
   - **动画主力**：默认优先使用 **GPU `AnimTexture`（VAT）**（多剪辑 GPU 混合 + GPU 挂点 + 实例化批处理，WebGPU 下威力拉满），CPU 骨骼动画明确退居**保底与 IK / 布娃娃瞬态轨**。
5. **第三人称摄影机重构（物理球体碰撞体 + 4 目标 + 锁怪/不锁怪统一管线）**：
   - 详见配套专项设计案 [`../world/魂系第三人称摄影机细节需求与分阶段演进设计案.md`](../world/%E9%AD%82%E7%B3%BB%E7%AC%AC%E4%B8%89%E4%BA%BA%E7%A7%B0%E6%91%84%E5%BD%B1%E6%9C%BA%E7%BB%86%E8%8A%82%E9%9C%80%E6%B1%82%E4%B8%8E%E5%88%86%E9%98%B6%E6%AE%B5%E6%BC%94%E8%BF%9B%E8%AE%BE%E8%AE%A1%E6%A1%88.md)（`DESIGN-ENG-WORLD-CAMERA-002 v2.0`）。
6. **`FT Statistics`（Unity + UE 常用指令）与 `FTEditor` 非发布态默认常驻**：
   - 性能面板正式定名 **`FT Statistics`**，参考 Unity Statistics + UE `stat` 视图，并集成 **UE 风格常用快捷指令行**（`stat` / `r.` / `cam.` / `anim.` / `phys.`）；
   - **`FTEditor`（含 `FT Statistics` 与渲染/物理/场景快捷工具）在除正式发包外的一切开发/试玩时刻默认常驻**（支持轻量折叠不挡视口），正式发布构建时由打包器物理剥离 `0 KB`。

---

## 二、三层零拷贝架构详细边界与「消灭代码拷贝」方案

### 2.1 三层依赖拓扑（严格单向，0 逆向依赖）

```mermaid
flowchart TB
  subgraph Games["游戏项目层（GW / RPG / Team / Fortress / Cart）"]
    G["业务玩法 + 场景配置 + 资产槽位（0 vendor 源码拷贝）"]
  end

  subgraph LTop["顶层 · FTEngine（完整游戏引擎域）"]
    E1["渲染管线（FtWorldRenderPipeline / FT_PBR 默认接管 / 后效 / 天空雾水草）"]
    E2["CPU 物理与相机（PhysicsWorld / 相机球体组件 / 锁怪与自由管线）"]
    E3["GPU 粒子物理域（physics-gpu：XPBD 布料/融球/碎块 + AnimTexture GPU 闭环）"]
    E4["动画域（GPU AnimTexture 默认主轨 + CPU IK/Ragdoll 保底）"]
    E5["世界/AI/音频/输入/UI/网络/画质/FT Statistics/FTEditor（默认常驻，发包0KB）"]
  end

  subgraph LMid["中层 · FTCommonTools（基础库 / 通用插件 / Three.js 抽象 / Power 转化插件）"]
    C1["纯算法零Three子包：core-math / physics-core / worker-job-system / scene-graph(Transform) / world-streaming / data-memory / csv-binary-table / input-actions"]
    C2["GPU & Compute 子包：compute-shader（ComputeShaderTools + WGSL XPBD/粒子/剔除/ShaderLib）"]
    C3["Three.js 适配 & Power 转化插件：anim-texture / ft-graphics(RHI封装) / ktx2-codec / box-render / power-sh"]
  end

  subgraph LBot["底层 · Three.js（r170+ WebGL2 / WebGPU）"]
    T["WebGLRenderer/WebGPURenderer · BufferGeometry · SkinnedMesh · InstancedMesh · GLTFLoader · Textures"]
  end

  G --> E1 & E2 & E3 & E4 & E5
  E1 & E2 & E3 & E4 & E5 --> C1 & C2 & C3
  C2 & C3 --> T
```

### 2.2 彻底消除代码拷贝的工程落地方案（零拷贝三件套）

| 历史拷贝债 | 旧方式痛点 | 新零拷贝真引用方案 | 归属清理 |
| :--- | :--- | :--- | :--- |
| **`FTEngine/physics/core/` 6 文件镜像拷贝** | 改 `FTCommonTools/physics-core/` 必须手抄同步并维护 SHA-256，双份源码割裂 | `FTEngine/package.json` 通过本地包映射（`"@ft/common-tools": "file:../FTCommonTools"` 或标准化 ESM 相对工作区映射 + 浏览器 `/@ft-common/*`）**直接 `import` `FTCommonTools/physics-core/`**；旧 6 份拷贝软归档 `.trash/` | **Phase M1**（`FTEngineMaster` + `ToolsDev`） |
| **5 个游戏仓 `vendor/FTEngine/` 与 `vendor/FTCommonTools/` 拷贝** | 中台每升一小版，游戏就要全量复制 300+ 文件，衍生版本漂移与临时垫片 | **开发/测试态**：`dev-server` 零拷贝挂载 `/@ft-engine/*` → `../FTEngine/` 与 `/@ft-common/*` → `../FTCommonTools/`，HTML 通过 `<script type="importmap">` 直接解析裸包名 `@ft/engine/*`、`@ft/common/*`；Node 单测通过 workspace / `package.json` 映射零拷贝解析；<br>**发布态**：`WebBundlePackager` 直接从工作区唯一真源打包出 `dist-web/` 并自动 `0 KB` 剥离 `editor/`；旧 `vendor/FTEngine` 与 `vendor/FTCommonTools` 软归档 `.trash/` | **Phase M1（基建）→ 各游戏逐个切零拷贝**（`ToolsDev` + 游戏线） |
| **重复的 `WorkerJobSystem` / `ComputeShaderTools` / `ShaderLib` 工具** | 部分通用工具类停留在 `FTEngine/` 内部，兄弟工具仓无法作为独立插件直接复用 | 按“中层通用插件”定位，将 `worker-job-system`、`compute-shader`（含 `ComputeShaderTools` + `ShaderLibTools` + GPU 粒子物理 WGSL 核）平滑沉淀至 `FTCommonTools/`，由 `FTEngine` 直接零拷贝引用（`FTEngine` 旧路径仅保留 1 个迭代周期的纯薄 re-export，严禁复制代码） | **Phase M1~M2** |

> **零拷贝自动化守门（新增至 `FTCommonTools/qa-automation-toolkit`）**：新增静态门禁检测跨仓源码文件哈希重复，**一旦发现将 `FTCommonTools` 或 `FTEngine` 源码整文件拷贝进游戏仓或彼此仓库，门禁直接红灯拦截！**

---

## 三、Unity 风格组件化对象层（`FTCommonTools/scene-graph/`）

### 3.1 核心类与极简 API（零学习成本）

1. **`Transform`（唯一父子链组件，零 Three.js 硬依赖）**：
   - 状态：`localPosition (Float64/Float32)`、`localRotation (Quaternion)`、`localScale`、`parent`、`children[]`、`dirtyFlags`；
   - 方法：`setParent(parent, worldPositionStays = true)`、`getWorldPosition(out)`、`getWorldRotation(out)`、`getWorldMatrix(out)`、`translate()`、`lookAt()`；
   - **大世界原点漂移原生合一**：`Scene.applyOriginShift(dx, dy, dz)` 仅遍历 `rootObjects`（`parent === null`）平移一次，所有子节点世界坐标自动零误差同步；
   - **骨骼挂点桥接**：可选 `boneSocketBinding: { skeletonId, socketName }`，使武器/披风/特效节点能像 Unity 一样自然挂在角色手骨下（同时兼容 GPU `AnimTexture` 挂点）。
2. **`GameObject`（薄组件容器）**：
   - `id`、`name`、`tag`、`layer`（直接对应 `COLLISION_LAYERS`）、`activeSelf`、`activeInHierarchy`、`transform`（构造自带）；
   - `addComponent(ComponentClass, config)`、`getComponent(Type)`、`getComponentsInChildren(Type)`、`removeComponent(instance)`；
   - **编辑器分组不污染父子链**：`editorFolderPath` 纯字符串元信息，供 `FTEditor` UE 风格大纲虚拟文件夹展示，**0 运行时矩阵乘法开销**。
3. **`Component`（统一生命周期）**：
   - 标准 Unity 钩子：`awake()` → `onEnable()` → `start()` → `fixedUpdate(fixedDt)`（物理/相机球体）→ `update(dt)`（玩法/输入/动画）→ `lateUpdate(dt)`（相机跟随/Dither/UI 投影）→ `onDisable()` → `onDestroy()`；
   - **性能底线（上层组件装配 + 底层 SoA 批处理）**：`MeshRenderer`、`AnimTextureRenderer`、`GpuParticleCloth`、`CpuCollider` 等组件在 `onEnable()` 时向对应 System 的 SoA 缓冲注册句柄（`handleId`），逐帧计算仍由底层批量 System / `WorkerJobSystem` / WebGPU Compute 执行，杜绝 OOP 虚调用与缓存失效；
   - **Three.js 薄视图同步**：`ThreeSceneSyncSystem` 仅对 `dirty` 的渲染组件把 `Transform.worldMatrix` 同步到 `THREE.Object3D`，完全保留 Node 无头可测性。

---

## 四、物理双包彻底分路：CPU 权威物理包 vs GPU 粒子物理包

| 维度 | 包 1：CPU 权威物理包 | 包 2：GPU 粒子物理包 |
| :--- | :--- | :--- |
| **底层沉降位置** | `FTCommonTools/physics-core/`（纯数学零 DOM 零 Three） | `FTCommonTools/compute-shader/`（ComputeShader 模块：统一分发 + WGSL 粒子/布料/碰撞核） |
| **顶层引擎域** | `FTEngine/physics/`（`PhysicsWorld`、`CameraSphereBody`、角色胶囊、触发器、关节、布娃娃 + 按需 `0 KB` Rapier3D 插件） | `FTEngine/physics-gpu/`（`GpuParticlePhysicsWorld`、XPBD 布料/披风、柔体融球、爆炸碎块、轻量 PBF 液滴 + `AnimTexture` GPU 骨骼胶囊桥接） |
| **图形 API 保障** | **WebGL2 / WebGPU / Node 全平台 100% 一致运行**（基线权威真源） | **WebGPU**：原生 `@compute` 全程留在 GPU `StorageBuffer` 直连渲染（**0 CPU 回读**）；<br>**WebGL2**：自动经 `WorkerJobSystem` 零拷贝降级运行（按画质档分级粒子上限） |
| **核心适用场景** | 主角移动/爬梯/门洞、**相机球体碰撞**、锁敌 LOS、攻击判定、联机确定性校验、精密刚体/关节/布娃娃 | 角色披风/衣摆、旗帜、死亡粘结细胞融球、成百上千爆炸碎块、与 GPU `AnimTexture` 联动的草踩踏/水面波纹/群怪简易推挤 |
| **与 `AnimTexture` 协同** | 仅同步极少数关键角色逻辑胶囊（零回读） | **王牌协同**：GPU Compute 直接采样角色的 Float16 `BoneTexture` 计算骨骼胶囊，在 GPU 内闭环完成披风防穿模与碎块碰撞，CPU 零开销！ |

---

## 五、「禁止妥协·真上屏」硬迁移：`FT_PBR` + GPU `AnimTexture`

### 5.1 `FT_PBR` 成为正式默认主力材质（严禁退回 `MeshStandardMaterial`）
1. **提供一键材质升级器 `FtPbrMaterialAdapter`（`FTEngine/rendering/pbr/`）**：
   - GLB / 程序化模型加载入场后，统一经 `convertSceneToFtPbr(root, { pipeline, family })` 将基础贴图（Albedo/ORM/Normal/Emissive/VertexColor）无损映射为真正的 **`FT_PBR` 着色材质**；
   - 原生打通 7 项核心能力：**双档 BRDF（`MinimalistCookTorrance` / `GGX+Smith`）+ Three.js 实时阴影采样 + 双探针 IBL & `SH16` 球谐 + `WeatherSystem` 雨天湿润/雪天积雪 + `RG+BA` 双法线 Detail + 单 Pass 三层 4S 皮肤 + 0 槽 IGN 屏门 Dither（`depthWrite=true`）+ GPU `AnimTexture` 蒙皮顶点入口**；
   - 严格守住 `max(passTextureUnits) <= 16` 硬预算。
2. **禁止妥协纪律（5Why 闭环）**：
   - 从本阶段起，禁止任何新场景/主力游戏以“原生 `MeshStandardMaterial` 省事/先跑通”为由绕过 `FT_PBR`；
   - 在真实游戏（GW 钢骨村 / RPG 战场）接入后若出现任何视觉偏差（发灰、法线反相、暗部过死、阴影失真、Instanced 矩阵偏移），**必须在 `FT_PBR` 内用 5Why 定位根因彻底修透**，并通过 `FTEditor` 实时调参与前后对比截图实证验收。

### 5.2 GPU `AnimTexture` 成为默认动画主力（CPU 退居保底与 IK/布娃娃）
1. **统一动画调度入口 `CharacterAnimationComponent`（`FTEngine/animation/`）**：
   - **默认模式（`'gpu_anim_texture'`）**：消费 `FTCommonTools/anim-texture/`，支持离线预烘焙 `.ftat` 或首次加载自动将角色 GLB 动作集烘焙为共享 Float16 `BoneTexture`，驱动 **`MultiClipBlendTree` GPU 多动作平滑融合 + GPU 武器挂点（`SocketRegistry`）+ `InstancedMesh` 同模合批**；
   - **按需保底模式（`'cpu_fallback'`）**：仅在以下 3 种明确场景自动/显式使用 CPU 骨骼：
     1. 角色触发脚部 IK / 受击物理融合 / 布娃娃（Ragdoll）需要 CPU 实时覆写骨骼（布娃娃休眠烘焙后即刻退出 CPU 求解）；
     2. 无商业资产 `--no-commercial` 极简程序化占位体；
     3. 极少数未完成烘焙的临时开发资产（在 `FT Statistics` 面板显著标黄提醒，防止长期忘记切回 GPU）。

---

## 六、`FT Statistics`（Unity + UE 常用指令）与 `FTEditor` 非发布态默认常驻

### 6.1 `FT Statistics` 升级规格（原 `PerfOverlayHud` 正式正名升级）
- 保留零每帧 DOM 分配（`runtimeDomAllocations === 0`）与 `GpuTimerQueryRing` 异步 WebGL2/WebGPU GPU 计时；
- **Unity Statistics + UE `stat` 双视图**：
  - `stat fps`（极简 FPS + 帧耗时）、`stat unit`（Game / Render / GPU / Physics / Anim 分域 ms）、`stat rhi`（DC / Batches / Tris / Verts / TextureSlots `x/16` / VRAM MB）、`stat anim`（GPU VAT 实例数 vs CPU 骨骼数）、`stat phys`（CPU 射线/球扫耗时 + GPU 粒子数）；
- **内置 UE 风格快捷指令台（按 `` ` `` 或点 `FT Statistics` 底部输入框直出，零阻塞）**：
  - 支持常用高频指令与自动补全，方便人类和 Agent 一键核查/切换：
    - `stat fps` / `stat unit` / `stat rhi` / `stat anim` / `stat phys` / `stat none`
    - `r.PbrMode ft_pbr|standard`（仅用于 AB 诊断对比，默认锁 `ft_pbr`）
    - `r.Bloom 0|1`、`r.Gtao 0|1`、`r.Dof 0|1`、`r.Fog 0|1`、`r.Drs 0.75..1.0`、`r.CloudRes 32|64`、`r.Msaa 0|4`
    - `anim.Mode gpu|cpu`、`anim.Stats`
    - `cam.DebugSphere 0|1`、`cam.LockOnDebug 0|1`、`cam.DitherDebug 0|1`
    - `phys.DebugColliders 0|1`、`phys.GpuParticles 0|1`
    - `editor.Toggle`（`F1`）

### 6.2 `FTEditor` 非发布态默认常驻原则
- 除正式发布打包（`WebBundlePackager --release` 物理剥离 `editor/` 为 **`0 KB`**）外，开发服务器与本地试玩**默认全部挂载 `FTEditor` + `FT Statistics`**（以极简顶角胶囊/折叠抽屉呈现，不挡 3D 视口，支持一键展开检视任意 `GameObject` 的 `Transform` / `FT_PBR` 材质 / 动画轨 / 物理碰撞层 / 相机球体）；
- 兼容 `window.__ftEditor` 与 `window.__ftConsole.exec("...")` 统一入口，让 Agent 与人类共享同一套透明诊断视角。

---

## 七、分阶段落地路线图与跨角色协同规划（供 PM 审校立项）

严守 **先文档评审 → 小步高频可玩验证 → 每阶段 5 门禁 + 真机实拍** 节奏，建议拆分为 **5 个解耦阶段（Phase M1 ~ M5）**：

| 阶段 | 里程碑目标 | 主责与协同角色 | 核心交付与硬验收标准 |
| :--- | :--- | :--- | :--- |
| **Phase M1** | **三层零拷贝基建 + `FTCommonTools` 物理/Compute/SceneGraph 底座落地** | `ToolsDev`（零拷贝挂载与防拷贝门禁）∥ `FTEngineMaster`（`scene-graph` / `compute-shader` / `worker-job-system` 沉淀与清理 `physics/core` 6 镜像） | 1. 清除 `FTEngine/physics/core/` 6 份拷贝，改为零拷贝直引 `FTCommonTools/physics-core/`；<br>2. 落地 `FTCommonTools/scene-graph/`（`GameObject + Transform + Component`，`<=450L` 子单元）与 `FTCommonTools/compute-shader/`；<br>3. `dev-server` 支持 `/@ft-engine/*` & `/@ft-common/*` 零拷贝挂载 + `importmap` 模板 + 跨仓防源码拷贝自动化门禁；<br>4. 全量既有单测 0 回归 |
| **Phase M2** | **相机物理球体化 + 4 目标统一管线（根治门口/栏杆抽搐 + 锁怪敌我双人同屏）** | `FTEngineMaster` 主导 + `GW / RPG / Designer / QA` 评审输入 | 按 `DESIGN-ENG-WORLD-CAMERA-002 v2.0` 落地组件化相机物理球体（4.1 角色侧 + 球体滑动 + 4.2 屏门透明 + 锁怪双人同屏 + 零多余自动化）+ 2 个可交互手感 Demo（门口栏杆走廊 + 锁怪竞技场） |
| **Phase M3** | **「去妥协·真上屏」：`FT_PBR` 默认渲染管线全面接管 + `FT Statistics`（UE 指令台）+ `FTEditor` 默认常驻** | `FTEngineMaster`（引擎内核）→ `GW / RPG` 实战接入并 5Why 排雷 | 1. `FtPbrMaterialAdapter` 全面接管 GLB/场景材质（阴影/IBL/SH16/天气湿润积雪/双法线/3层4S/Dither 全通）；<br>2. 升级 `FT Statistics` + UE 风格指令台；<br>3. 在 GW 钢骨村实景跑通 `FT_PBR` 并解决所有真机视觉问题（0 妥协退回） |
| **Phase M4** | **GPU `AnimTexture` 默认化 + GPU 粒子物理包与 `AnimTexture` 闭环** | `FTEngineMaster` + `AssetDev`（角色/怪群 BoneTexture 管线协同） | 1. `CharacterAnimationComponent` 默认切 GPU `AnimTexture`（含运行时/离线烘焙、多动作混合、GPU 挂点），CPU 退居 IK/布娃娃保底；<br>2. `FTEngine/physics-gpu/` 接入 `FTCommonTools/compute-shader/`，实现 WebGPU `AnimTexture` 骨骼胶囊驱动布料/碎块 0 回读闭环（WebGL2 Worker 自动降级） |
| **Phase M5** | **主力游戏全面切换零拷贝 + `v1.0` 级架构封版** | `GW` & `RPG` + `QA` | 退役游戏仓 `vendor/FTEngine` & `vendor/FTCommonTools` 拷贝（软归档 `.trash/`），全仓零拷贝真引用 + 非发布态默认带 `FTEditor` + 发布包严格 `0 KB` 剥离实证 |

---

## 八、待 PM 统筹审计与跨部门确认事项

1. 请 `PM` 审校本总案（`DESIGN-ENG-ARCH-3.0 v1.0`）与升级后的摄影机设计案（`DESIGN-ENG-WORLD-CAMERA-002 v2.0`）；
2. 请 `PM` 统筹 `ToolsDev`、`AssetDev`、`GW`、`RPG`、`GameDesigner`、`QA` 召开一次简短圆桌评审，重点对齐：
   - **零拷贝开发期挂载 & 发包器打包方案**（`ToolsDev` 侧的 `importmap` / `WebBundlePackager` / 防拷贝门禁接口）；
   - **`FTCommonTools` 子包分工边界**（`physics-core` / `compute-shader` / `worker-job-system` / `scene-graph` 写域与验收标准）；
   - **摄影机 `v2.0` 与 `FT_PBR` / `AnimTexture` 在 GW & RPG 一线接入的实测痛点清单**；
3. 评审收敛后按 **Phase M1 → M2 → M3 → M4 → M5** 依次派单落地。
