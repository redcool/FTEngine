# FT 废土引擎完整渲染路线与地形 / 水体 / 交互雾 / Box 代理体技术设计案

> **版本**：v1.1（圆桌 `M-20261210-001` 5/5 全票通过 `[RESOLVED]` · 已吸收 `ORM` 锁死、正典外骨骼 `2.2~3.35m` 尺度、`RGBA8` 形变兜底与 `sampleFogDensity` 4 项校准，正式立项开工 Phase F1 → F3）  
> **日期**：2026-12-10  
> **起草角色**：`FTEngineMaster`（FT 引擎开发大师）  
> **前置基线**：`FTEngine v0.0.1.20`（`9967260`，80/80 单测全绿 · 决策 #41 Phase A~D + 决策 #42 Phase E 全部 99 分验收推仓）  
> **上层总纲**：[大世界场景管理与渲染寻路架构总纲.md](../core/大世界场景管理与渲染寻路架构总纲.md)  
> **目标平台**：WebGL2（SteamDeck / 移动端 / 集显保底 60 FPS 低发热） + WebGPU（高配 Compute / Indirect 增强）双轨同源

---

## 0. 核心记忆锚点与工程红线（防止架构漂移）

在展开 Phase F 地形、水体、雾效与 Box 代理体之前，先把已经对齐并验证通过的 **3 条底层铁律** 钉死：

1. **大世界场景管理严格采用「`StaticFlatBvh` + 3 粒度 3D 均匀空间网格 + `Zone/Portal`」（绝不用通用四叉树/八叉树替代）**：
   - **静态大世界（90% 面数）**：离线 SAH 线性 **`StaticFlatBvh`**（32B/节点，已落地 `FTEngine/scene-spatial/StaticFlatBvh.js`），零运行时维护，直接喂给 WebGPU Compute 剔除与 WebGL2 `128×64` 软光栅 Hi-Z；
   - **动态实体（角色 / 机甲 / 载具 / 怪群 / 局部光 / 投射物）**：**3 粒度 3D 均匀空间哈希网格（`4m` 小 / `16m` 中 / `64m` 大**，`MultiScaleSpatialGrid.js`），每尺度管理同类体量对象，$O(1)$ 更新且彻底免疫大物体跨格退化，3D 立体空间与多层废楼表现显著优于 2D 四叉树；
   - **室内 / 洞穴 / 多层废楼**：`ZonePortalGraph` + 老头环模式保留实体屋顶 + `(sx, floorId, sz)` 2.5D 分层寻路（Phase E 已落地）；
   - **地形块归属**：地形块仅在自身高度场内部按距离连续细分出 Terrain Meshlet，其静态块包围盒同样并入 `StaticFlatBvh` 参与统一场景视锥/Hi-Z/射线管理。
2. **明确非目标（拒绝过度内卷 UE5 尾部 30% 细节）**：
   - **不追** UE5 Nanite 的 64-bit 亚像素 Compute 软光栅 + Visibility Buffer 与千万面电影级扫描资产（WebGPU 尚无普适 64-bit 纹理原子操作，WebGL2 不支持，且硬件光栅化在单三角形 `>= 8~16px` 时更快更省电）；
   - **不追** 全地形 3× 采样 Triplanar（移动/SteamDeck 带宽与发热极差），统一采用 **`BaseMap + 4-Splat` 双档画质 + 陡崖模块化岩石 Prefab 覆盖**；
   - **不追** 全图体素（Voxel/Marching Cubes）实时挖掘，采用 **双高度图 `baseHeight + heightDelta` + `1-bit Hole Mask` 洞穴挖洞 + 模块化洞穴 Mesh**。
3. **跨仓与平台纪律**：运行期代码严格归属 `FTEngine/`，离线烘焙工具（如地形导出/HLOD/KTX2）归属 `FTCommonTools/`（`AssetDev`）；严禁任何个人盘符与外网 CDN；严守 `applyOriginShift(100m)` 零误差与 4 轮跨区块显存净增 `+0/+0`。

---

## 1. FT 废土引擎全链路渲染路径总览（Phase A~E 基线 + Phase F 演进）

整套引擎已经收敛为一条**高内聚、低 DrawCall、双轨同源、一套交互场多端复用**的现代轻 3A 渲染路径：

```mermaid
flowchart TD
    A["1. 统一场景管理底盘 (Phase A 已落地)<br/>StaticFlatBvh(32B) + 4m/16m/64m 3D均匀网格 + Zone/Portal"] --> B["2. 流式与可见性剔除 (Phase C/D 已落地 + Phase F 地形接入)<br/>三环流式(近全精/中HLOD/远5km地标)<br/>WebGPU: 二级Compute(BVH→Meshlet)+TwoPhase Hi-Z<br/>WebGL2: 20~50大墙体 128×64 软光栅 Hi-Z"]
    B --> C["3. 事件驱动阴影通道 (Phase C 已落地)<br/>静态2~3级CSM(太阳静止 0 DrawCall)<br/>近景0~35m动态阴影图 min(static,dynamic)"]
    B --> D["4. 主场景几何绘制 (全场景统一 GPU-Driven + FT_PBR)<br/>① 静态建筑/道具 Meshlet (1~N Indirect DC)<br/>② 千人群怪 SkinnedMeshlet (anim-texture)<br/>③ CDLOD Terrain Meshlet (1 Indirect/Instanced DC)<br/>④ 0~60m 万棵植被碎石 (共享风场+踩草交互)<br/>→ 末尾叠加 SphereFog 全局球形高度/深度大气雾"]
    C --> D
    D --> E["5. 单次共享 RT 捕获 + 动态局部交互场 (Phase F 新增)<br/>共享 Color + DepthTexture (只抓1次)<br/>LocalInteractiveField2D (256×256 Ping-Pong, <1MB)<br/>一场三用: 水波纹/V字尾迹 + 浓雾劈路回笼 + 踩草倒伏"]
    E --> F["6. Box 代理体统一渲染家族 (box-render 升级)<br/>统一 ProxyVolumeBase: Quad(不剔除) / Box(BackSide) / Sphere(BackSide)<br/>• BoxLight (局部延迟光/体积光)<br/>• BoxSceneFog (3D大立方体浓雾盒 / 战场迷雾 WarFog)<br/>• BoxWater (深度吸收/岸边白沫/水波折射)<br/>• BoxDecal (延迟弹孔/血迹/油污)<br/>• BoxPostEffects (全屏或局部辐射/毒区后效)"]
    F --> G["7. 透明与 UI 合成 (已落地)<br/>默认 WBOIT (预留 Sorted AlphaBlend) + SharedVfxPool 软粒子水花/弹效<br/>+ WorldOverheadUI + 2P分屏/FTEditor"]
```

---

## 2. 开放世界地形系统（`FTEngine/terrain-system/` · 语义编辑 + 双档材质 + 实时形变 + Terrain Meshlet）

### 2.1 面向人类与 AI Agent 的「4 层语义堆栈」地形编辑器
为同时满足 **AI Agent 根据参考视频/草图快速塑造基础起伏** 与 **人类在 `FTEditor` 中直观微调**，地形源数据不以脆弱的原始像素高度图为唯一源，而是采用**非破坏性 4 层语义堆栈（JSON 配方）→ 确定性合成 16-bit 共享高度场**：

| 堆栈层 | 驱动方式 | 编辑对象与典型能力 | 谁来编辑 |
| :--- | :--- | :--- | :--- |
| **Layer 0 · 宏观基础起伏** | 语义原语 + 噪声种子 | `ridge`（山脊）、`basin`（盆地）、`plateau`（台地）、`slope`（坡面）+ FBM/Voronoi 参数 | **AI Agent 读参考视频直出 JSON** / 关卡策划定大形 |
| **Layer 1 · Stamp 印章层** | 位置/半径/高度/混合模式 | 陨石坑、战壕、丘陵台基（`add/max/min/lerp`，支持随时挪动与 Undo/Redo） | Agent 批量布景 / 人类拖拽 |
| **Layer 2 · Spline 样条层** | Catmull-Rom / 贝塞尔样条 | **道路样条**（自动压平路基、切坡填方）与 **河道样条**（自动下切 U/V 型河槽） | 人类在 `FTEditor` 拖控制点 / Agent 连线布路网 |
| **Layer 3 · 精修与战损层** | 局部高度增量 `Delta` | 编辑器笔刷精修 + 运行期实时炮击弹坑/车辙，不破坏下层语义配方 | 人类笔刷 / 运行期战斗系统 |

### 2.2 `BaseMap + 4-Splat` 双档地表材质梯队（掌机与移动端低温 60 FPS）
放弃高消耗全地形 Triplanar，统一采用 **1 张 `BaseMap`（整块宏观卫星色图）+ 4 层细节贴图（1 张 `RGBA8` 权重图精准装满 4 通道）**，陡峭悬崖由模块化岩石 Prefab 覆盖：

- **性能省电档（移动端 / SteamDeck 默认）**：`BaseMap` + 4 层 **Albedo（仅 1 套纹理）** + 高度场几何法线 + 每层常量 `{ roughness, metallic }`，走 `FT_PBR` 的 **Minimalist Cook-Torrance** 简化高光。带宽与机身发热直降 **60%+**，画面依托 `BaseMap` 宏观色调与近景肌理依然干净耐看；
- **完整 PBR 档（PC / 高配）**：在性能档基础上挂载 **4 层 Normal_XY（`.ktx2` BC5/ASTC）+ 4 层 `ORM`（`R=AO / G=Roughness / B=Metallic / A=255`，严格对齐 glTF 2.0、`ktx2-pipeline` 与 `ft-pbr`，废弃旧 `ROM` 写法）**，经现有 `FTEngine/terrain-rvt/RuntimeVirtualTextureTerrain.js` 烘焙进固定槽位物理瓦片后，运行期片元采样依旧恒定 **2~3 次** 跑满全血 `FT_PBR`（`splat_weight` 强制走 `uastc` 严禁 `etc1s` 且离线校验 4 通道归一化 `R+G+B+A=255`）；
- **远景去重复与草地无缝融合**：`150~200m` 外按距离平滑淡出高频 4 层、过渡到 `BaseMap`；Phase C 的 `0~60m` 植被根部直接读取地表色，淡出零接缝。

### 2.3 日式地表局部纹理风浪微动（微型草浪 / 流沙风纹）
针对草皮、沙地等通道加入极低成本的动态生命力（片元仅增 1 次 `128×128` Tileable 风浪噪声采样、0 额外 DrawCall）：
- **严禁直接滚动整张 Albedo UV**（否则地面会像传送带滑行）；
- **正确做法（世界空间风浪叠加 + 零破坏 RVT）**：底层静态材质不动（RVT 缓存无需每帧重绘），仅在最终地形着色阶段按 `2-bit` 地表类型掩码（草/沙/湿滑）用 `worldPos.xz * freq + windDir * time` 实时叠加：
  - **草皮区**：掠过柔和的浅黄绿/银亮明暗草浪 + 粗糙度微调 + 法线顺风微倾，并与 Phase C `0~60m` 3D 实体草丛**共享同一套 `windDir + windTime` 风场参数**，实现近处 3D 草弯腰、远处 60~500m 地表草浪同步涌向远山；
  - **沙地区**：低频风纹法线缓慢流动 + 顺光细微沙粒闪烁（Micro-Glint）。

### 2.4 双高度图实时可变地形（`finalHeight = baseHeight + heightDelta`）
- **双图解耦**：`baseHeight`（16-bit 只读流式共享）+ `heightDelta`（有符号浮点 `R16F`，负值=弹坑凹陷，正值=边缘土堆隆起；未形变区块绑定 `1×1` 全 `0` 哑纹理零显存占用）；
- **WebGPU / WebGL2 双轨实时形变**：WebGPU 走 Compute Shader 局部写 `heightDelta` + 重算法线 + 标脏 RVT 焦黑弹坑；WebGL2 走局部 RTT FBO 径向笔刷加性混合，100% 等价；
- **零 GPU 回读同步（24 字节 `DeformStamp` 双向同源驱动 + WebGL2 扩展兜底 + 安全区保护）**：
  - 严禁每帧 `readPixels / mapAsync` 回读高度图；
  - 爆点落地仅发射 24B `DeformStamp { x, z, radius, depth, rimHeight, profile }` → GPU 改写 `heightDelta` & RVT，**CPU 同帧用同一公式仅更新弹坑覆盖的 `~5×5` 格共享高度场（`< 0.02ms`）**并标脏 `HierarchicalFlowField` 局部扇区；联机亦仅需同步 24B 事件包；
  - **圆桌 v1.1 必采加固**：提供 `resetHeightDelta()`（回合战斗舞台清场复原）与安全区禁炸掩码 `noDeformZones`（保护钢骨村 `B01~B05` 门洞/斜坡与 `y=0` 基准面）；若运行环境不支持 WebGL2 `R16F` 写扩展（`EXT_color_buffer_half_float`/`float`），自动降级为 `RGBA8` 双字节打包编码高度差（或 CPU/GPU 同步禁形变），杜绝“隐形弹坑”。

### 2.5 CDLOD 地形 GPU-Driven Meshlet 化（全场景统一 GPU-Driven）
将 CDLOD 地形最小补丁（`8×8` 格 = `128` 三角面，或 `4×8` 格 = `64` 三角面）作为**程序化 Terrain Meshlet** 直接接入 `FTEngine/gpu-driven-render/`：
- **近乎 0 顶点显存**：整片数平方公里地形共用同一份 `< 2KB` 单位网格模板，每个 Terrain Meshlet 仅占 **32 字节描述符**（`offsetXZ / cellScale / lodLevel / minH / maxH / morph / holeFlags`），顶点着色器实时采样 `baseHeight + heightDelta` 并做 `morph` 连续插值消除接缝与跳变；
- **统一两级剔除与单次提交**：
  - 静态地形块 AABB 并入 `StaticFlatBvh`；WebGPU Compute 按屏幕误差展开 Terrain Meshlet，叠加视锥 + `Hi-Z` 遮挡 + `1-bit Hole Mask`（洞穴挖洞整块 0 绘制）+ 背面锥 → 原子写入 **`1` 次 `drawIndexedIndirect`**；
  - WebGL2 保底轨共享同一套描述符缓冲，走 **`1` 次 `drawElementsInstanced`**；
- 至此，**静态建筑 + 千人群怪 + 开放世界地形**全部统一为 GPU-Driven Meshlet 体系（不盲目追逐 64-bit 亚像素软光栅，以最小工程复杂度达成约 70~80% 准 Nanite 级实战效率）。

---

## 3. 道路/河道样条、全角色统一涉水减速与 3 层轻量化水花

### 3.1 道路与河道统一样条联动
- **道路样条（`RoadSpline`）一键 4 联动**：① 路基压平/切坡填方（两侧平滑 S 曲线衰减）；② 自动拉高 4 层权重中的“土路/破损沥青”通道；③ 自动写入 Phase C `ProceduralFoliageScatterer` 防长草遮罩（路面 0 杂草）；④ 自动降低 `HierarchicalFlowField` 通行代价（AI 与车队天然走公路）。
- **河道样条（`RiverSpline`）**：自动下切河床断面、河岸刷湿润泥沙/鹅卵石层，沿样条挤出带水流方向 `UV` 与流速属性的河面带状网格；读取共享 `DepthTexture` 实现 **岸边柔边消锯齿 + Beer-Lambert 深浅吸收 + 礁石白沫 + 双层错向滚动法线 + 菲涅尔反射**。

### 3.2 全角色统一涉水减速契约（主角 / 队友 / 群怪 / 机甲一视同仁）
地形系统对外提供统一 $O(1)$ 查询接口 `sampleTerrainSurface(x, z)` → `{ groundY, waterY, waterDepth, surfaceType, navCostMultiplier }`，按 **`depthRatio = waterDepth / unitHeight` 归一化计算涉水速度倍率**：
- `depthRatio <= 0.08`（漫过脚面/水洼）：`speedScale = 1.0`（无减速，触发水花与水步声）；
- `0.08 ~ 0.35`（脚踝→小腿）：平滑减速 `1.0 → 0.72`；
- `0.35 ~ 0.68`（齐膝→齐腰深涉水）：支持可配预设（RPG 战术档 `0.72 → 0.48` / GW 动作灵动档 `0.80 → 0.58`，正典穿戴外骨骼 `2.2~3.35m` 按参数化 `unitHeight` 归一化后在同水深下减速更温和，徒步 `1.75m` / 钢牙猎犬 `0.95m` / 敌方重型机械 `3.4~4.0m` 物理直觉极佳，废除旧 `7m` 示例口径）；
- `> 0.72`：支持 `deepWaterMode: 'block' | 'swim'` 开关（默认 `'block'` 浅岸柔和阻挡回推，避免过早引入游泳资产负担）。
- **AI 同步吃进**：浅水自动抬高 `HierarchicalFlowField` 通行代价（`cost = 3~6`），深水标阻挡，杜绝“玩家涉水慢、怪物水上漂”。

### 3.3 3 层轻量化水花组合拳（告别廉价死板圆圈贴片）
1. **第 1 层（动态交互水面核心）**：复用 `LocalInteractiveField2D`（`256×256` 2D 波动方程 Ping-Pong RT，WebGL2 `< 0.1ms`）：
   - 角色迈步/疾跑/载具/落弹自动生成真实涟漪、**V 字船尾迹（Wake）**与岸边反射波；
   - **高配轨**：梯度驱动水面法线扰动（折射+高光碎波）+ 浪尖白沫；
   - **省电/关法线降级轨**：梯度直接驱动**动态白色浪沫（Foam Mask）与柔和亮边**，绝不退化成廉价圆圈贴片！
2. **第 2 层（立体飞溅体积感）**：直接复用 `FTEngine/vfx-runtime/SharedVfxPool`（显存 `+0/+0`），慢走 0 粒子，疾跑/翻滚/机甲踏水/炮弹落水按速度节流喷射 `4~12` 颗带重力抛物线的**深度柔边水珠软粒子**；
3. **第 3 层（0 开销 3A 细节）**：记录浸水高度 `wetHeight`，角色/外骨骼上岸后支持按材质可配时长（默认 `8~10s`，徒步 `6s` / 金属外骨骼 `10s`，水中翻滚直接抬至 `1.0`）在 `FT_PBR` 中用 3 行代码对浸水线以下做 **Albedo 轻微压暗 + Roughness 降至 `0.2` 湿润反光** 并平滑变干。

---

## 4. 双轨雾体系与「`Box` 代理体统一渲染家族」

### 4.1 全局大气雾 `SphereFog`（移植改良自 `PowerXXX` `SphereFogLib / FogLib`）
挂载在 `FT_PBR` 与地形片元末尾（零额外 Pass），负责全大世界 5km 纵深氛围：
- **真球形欧氏距离** `distance(worldPos, camPos)` 彻底消除传统平面 Z 雾转头时屏幕边角跳变；
- **高度雾 + 深度雾双梯度** + **多区域槽位表**（移动 4 档 / 桌面 16 档 `SPHERE_FOG_ID`），室外/毒谷/洞穴无缝切换；
- **移植期 2 项源码优化**：① 将原库 `(fog.x > _FogNoiseStartRate)` 硬跳变改为 `smoothstep` 消除起雾环硬接缝；② 在远雾色中补 2 行太阳前向 Mie 散射（面阳暖金、背阳冷蓝）。

### 4.2 统一「`Box` 代理体渲染家族」（升级 `FTEngine/box-render/` 为统一中后期路径）
将 `PowerXXX` 的 **Box 系列** 正式抽象为 `FTEngine` 的一等公民渲染管线 **`ProxyVolumeBase`**——所有中后期屏幕深度效果共享每帧仅抓 1 次的 `Color + DepthTexture` 与同一套空间剔除（接入 Phase A `MultiScaleSpatialGrid` / `ZonePortalGraph`）：

| 代理几何体形态 | 裁剪与防消失铁律 | 核心承载效果 |
| :--- | :--- | :--- |
| **`Quad`（全屏代理）** | **强制 `frustumCulled = false`**（绝不被视锥剔除）；底层用 3 顶点全屏大三角消除对角线 2×2 Helper-Lane 重绘 | 全屏 `BoxExpFog`、全局后效、全屏色偏/暗角 |
| **`Box`（3D 体积盒 / OBB）** | **`BackSide` + 关深度写**，片元按场景 `Depth` 截断，**相机走进盒内绝不消失**；局部 `[-0.5..+0.5]` 算盒状 SDF 柔边过渡 | **大区域 `BoxSceneFog` 3D 浓雾盒（高度受限如水面）**、**战场迷雾（WarFog）**、室内房间氛围光与辐射/毒区后效、矩形水体、延迟贴花（`BoxDecal`） |
| **`Sphere`（低面球体代理）** | 同样 **`BackSide` 防入球消失**，12~42 面低模二十面体；球形径向 SDF 衰减，比立方体省 **35%~48%** 无效边角像素 | 点光源 `BoxLight`、局部爆炸冲击波/热浪扭曲、毒气团/篝火烟雾球 |

### 4.3 「一场三用」局部动态滚动场 `LocalInteractiveField2D`（总显存 `< 1MB`）
在底层统一封装一套跟随主角整像素滚动的 **`256×256` Ping-Pong RT（WebGL2 RTT / WebGPU Compute 双轨）**，同一套代码通过切换极简更新核，一次性驱动 3 大顶级环境交互：
1. **`Wave` 核（水面交互）**：驱动河流/水潭动态波纹、V 字尾迹、岸边反射波与动态白沫；
2. **`AdvectDecay` 核（可劈开并缓慢回笼的交互浓雾）**：
   - 角色/机甲/战车/技能冲入 **`BoxSceneFog` 3D 浓雾盒** 时，在 `FogClearanceRT` 中沿轨迹劈开低密度通路并向两侧推挤；
   - 每帧按邻域扩散 + 顺风平流 + 缓慢恢复速率（4~8 秒），两侧浓雾带着卷云噪声缓缓涌回填平通路；
   - `BoxSceneFog` 以半分辨率 **6~8 步 Raymarch + 64×64 BlueNoise 抖动** 采样 `高度衰减 × 卷云噪声 × FogClearanceRT`，并顺手叠加主角 `ExplorerLanternLightRig` 随身暖光散射（极低配移动降级为 `2~3` 层软深度雾片，核心劈路玩法零损失）；
   - 当输入图切换为视野探索图（`_SceneFogMap`）时，同一 `BoxSceneFog` 体积盒零代码改动即可化身 **3D 战场迷雾（WarFog）**；同步提供零 GPU 回读的 CPU 侧标量密度查询 **`sampleFogDensity(x, z)`（`<0.01ms`）**，供潜行隐蔽、毒雾区与隐藏高密雾/未探索 `WarFog` 内敌怪 `world-overhead-ui` 名牌（杜绝血条穿帮），并严守室内不压暗红线（`B01~B05`）与 `B05` 5× 望远镜 `90m` 剪影清晰度！
3. **`SpringDecay` 核（踩草倒伏回弹）**：角色/战车碾过 Phase C `0~60m` 草丛时写入倒伏矢量，离开后数秒平滑弹性立起。

---

## 5. 分期落地规划（建议 `Phase F` 拆 3 棒推进）

| 阶段 | 目标模块 | 核心交付内容 | 量化验收硬指标 |
| :--- | :--- | :--- | :--- |
| **Phase F1（地形底座与 Meshlet）** | `FTEngine/terrain-system/` + `gpu-driven-render/` 扩展 | ① 4 层语义堆栈 JSON 地形生成器（含 Agent 友好原语 + `RoadSpline` / `RiverSpline`）；<br>② `BaseMap + 4-Splat` 双档材质（省电 Albedo 档 vs 全血 `FT_PBR`/RVT 档）+ 日式草浪/沙浪风纹；<br>③ `baseHeight + heightDelta` 双轨实时形变（24B `DeformStamp` 零回读同步）+ `sampleTerrainSurface` 统一涉水减速；<br>④ **CDLOD Terrain Meshlet** 接入两级剔除（1 Indirect / Instanced DC + 1-bit 挖洞） | 全大世界地形 DrawCall = **`1`**；单次 `DeformStamp` CPU 高度同步 **`< 0.05ms`**；省电档片元采样 **`<= 6`** 次；100m 漂移误差 `0.000000m`；4 轮跨区块显存 **`+0/+0`** |
| **Phase F2（一场三用与水体）** | `FTEngine/interactive-field/` + `terrain-system/Water` | ① **`LocalInteractiveField2D`**（`256×256` 滚动场：`Wave` / `AdvectDecay` / `SpringDecay` 三核，WebGL2 RTT + WebGPU Compute）；<br>② 样条河道深度感知水体 + **3 层轻量化水花**（涟漪白沫 + `SharedVfxPool` 节流水珠 + 上岸 `wetHeight` 湿润衰减）；<br>③ Phase C 草丛接入 `SpringDecay` 踩草倒伏回弹 | 256×256 单步更新 **`< 0.15ms`**，总显存 **`< 1MB`**；关法线省电轨水花保留动态 V 字白沫无死板圆圈；涉水减速对主角/AI/机甲全生效 |
| **Phase F3（全局雾与 Box 家族升级）** | `FTEngine/ft-pbr/` + `FTEngine/box-render/` 升级 | ① 移植改良 **`SphereFog`** 接入 `FT_PBR`（修噪声硬接缝 + 太阳 Mie 散射 + 多 Zone 槽位）；<br>② `box-render/` 升级统一 **`ProxyVolumeBase`（`Quad` 不剔除 / `Box` / `Sphere`）**，全家族共享单次 `Color+Depth` 捕获；<br>③ 落地 **`BoxSceneFog` 3D 浓雾盒（可劈开并顺风回笼 + 提灯散射）与战场迷雾（WarFog）模式** + `BoxDecal` | 浓雾盒 6~8 步半分辨率步进稳定 60 FPS；跑过 1 帧劈开通路并在 4~8s 顺风自然合拢；进出 `Box`/`Sphere` 体积 0 消失闪烁；`Quad` 360° 转视角 0 误剔 |

---

## 6. 提请跨角色圆桌评审议题清单（交由 `PM` 统筹召集）

建议 `PM` 召集 `FTEngineMaster`、`AssetDev`、`GameDesigner`、`FeiTuGameWorld`、`FeiTuGamePrj_rpg` 与 `QA` 做一轮轻量评审，重点确认 4 个对齐点后即可正式立项开工：

1. **请 `GameDesigner` & 两款游戏负责人确认**：
   - 语义地形 4 层堆栈（特别是 `RoadSpline` / `RiverSpline` 与 `BoxSceneFog` 战场迷雾/交互浓雾）在 `FeiTuGameWorld`（大世界动作探索）与 `FeiTuGamePrj_rpg`（废土战术小队）中各自的优先落地场景与玩法需求（如是否需要毒雾扣血/潜行隐蔽状态与 `FogClearanceRT` 联动）；
   - 涉水减速比例表（人类 vs 7m 机甲）与上岸湿润时长是否符合战斗手感预期。
2. **请 `AssetDev` 确认**：
   - 离线资产侧如何配套产出 `BaseMap + 4-Splat` 的 `.ktx2` 套图规范（省电档仅打 Albedo + BaseMap，高配档补 Normal_XY + ROM），以及 `FTEditor` 导出的语义地形 JSON 配方与既有 `SharedAssets` / `hlod-bake-pipeline` 的目录衔接。
3. **请 `QA` 确认**：
   - Phase F1~F3 的实机验收基准（特别是 SteamDeck/WebGL2 省电档与全血档对比截图、实时炮击弹坑 CPU/GPU 高度一致性校验、浓雾劈开与回笼时序验证、全库既有 80 条单测零回归）。
4. **请 `PM` 统筹**：
   - 拍板 Phase F1 → F3 的排期优先级（是否与两款游戏接入 Phase E 老头环真室内并行推进）。

---

## 7. 关联参考文档与离线对照库

- 上层总纲：[大世界场景管理与渲染寻路架构总纲.md](../core/大世界场景管理与渲染寻路架构总纲.md)
- GPU-Driven 管线设计：[WebGPU_GPUDriven_Meshlet渲染管线技术设计案.md](./WebGPU_GPUDriven_Meshlet渲染管线技术设计案.md)
- 现有 `FTEngine` 基线源码：`FTEngine/scene-spatial/`、`FTEngine/ft-pbr/`、`FTEngine/world-scale-render/`、`FTEngine/gpu-driven-render/`、`FTEngine/terrain-rvt/`、`FTEngine/box-render/`、`FTEngine/vfx-runtime/`
- Unity `PowerXXX` 离线只读参考库（纯相对路径，严禁运行期引用）：`../../refs/PowerXXX/PowerShaderLib/Lib/SphereFogLib.hlsl`、`../../refs/PowerXXX/PowerShaderLib/Lib/FogLib.hlsl`、`../../refs/PowerXXX/pbrTemplatePrj/Box/BoxSceneFog/BoxSceneFog.shader`、`../../refs/PowerXXX/pbrTemplatePrj/Box/BoxFog/BoxExpFog.shader`
