# FT 引擎渲染增强 Phase I-B：烘焙海面水体、植被树风与短毛、Box 家族（Scan/CloudShadow/Decal）、精简 VFX 及后效反射（Bloom/DOF/GTAO/任意平面 SSPR）技术设计案

- **文档编号**：`DESIGN-ENG-RENDER-WORLD-001`（**v1.1** · 2026-12-12 · 已通过跨角色圆桌 `M-20261212-001` 6/6 全票表决并全量回写 §4.2 强制修订条款，决策 #55 正式立项）
- **归属引擎域**：`FTEngine/rendering/{terrain,foliage,box-render,vfx,post-process,sky,pipeline}/`
- **设计基线**：`FTEngine v0.1.5.0`（WebGL2 保底 + WebGPU 增强 · 严格遵守 L0→L4 DAG 与 0 商业二进制入仓红线）

---

## 一、渲染提交路径总账（明确分工，绝不误用 Meshlet）

| 渲染对象 | WebGPU 增强轨 | WebGL2 保底轨 | 核心考量 |
| :--- | :--- | :--- | :--- |
| **场景物体 / 角色 / 地形** | **GPU-Driven Meshlet**（64-Tri + 二级 Compute + Indirect） | **GPU 实例化**（`InstancedMesh`） | 高面数物体簇级剔除收益最大 |
| **粒子特效（四边形/丝带）** | **WGSL Compute 粒子仿真 + GPU 实例化 `drawIndirect`（1 DC）** | **CPU 池化更新（`SharedVfxPool`）+ GPU 实例化（1 DC）** | 粒子片仅 2 个三角形，不走 64-Tri Meshlet；规避 WebGL2 Transform Feedback 移动驱动坑 |
| **短毛壳体（`PowerFur`）** | **GPU 实例化多层壳体（1 DC）** | **GPU 实例化多层壳体（1 DC）** | 共享同一套骨架蒙皮/顶点，按画质严格控层数 |
| **UI 与 3D 文字** | 2D 走 **DOM/CSS**；3D 动态 SDF 文字走 **GPU 实例化（1 DC）** | 同左 | 零 16MB 中文大字库负担，3D 文字融入深度与后效 |

---

## 二、水体与海面渲染：Blender 烘焙 `8×8`（64 帧）序列帧 + Gerstner + 局部交互场

### 2.1 为什么用「离线烘焙 64 帧序列帧 + Gerstner」替代全分辨率实时 FFT
- 实时 `256²/512²` GPU FFT 在 WebGL2 手机/SteamDeck 上每帧需 16+ 趟浮点 RT 蝶形变换，发热与带宽开销过高；
- 在 Blender（Ocean Modifier / JONSWAP 频谱）中离线烘焙 **`8×8 = 64` 帧无缝循环序列图**（由 `AssetDev` 产线输出，不复制入 `FTEngine/` 代码仓），**全设备（含低端 WebGL2）都能以 1~2 次采样跑出真 FFT 海浪质感**：
  - **移动 / SteamDeck 档**：单帧 `128×128` → 总图 `1024×1024`（`ASTC 6×6` 仅 **`0.59 MB`**，`ASTC 8×8` 仅 **`0.33 MB`**）；
  - **PC 高配档**：单帧 `256×256` → 总图 `2048×2048`（`ASTC 6×6` **`2.37 MB`**，`BC7` 含完整 12 级 Mip 链 **`5.33 MB`**，勘误自 `4.0 MB`）。

### 2.2 通道打包、防渗色与防重复策略（圆桌 `M-20261212-001` 修订）
1. **单张 RGBA 四合一（0 额外槽位）**：`RG = 波浪法线 XY`、`B = 相对波高（驱动顶点位移 + 浪尖高光）`、`A = 折浪白沫遮罩（Jacobian Foam）`。
2. **原生 `KTX2 layerCount = 64` 逐层独立 Mip 根治跨帧渗色**：离线 `OceanSequenceBaker` 采用 **Blender 5.2 Ocean Modifier 主轨 + 纯 JS 周期 JONSWAP 频谱回退**，优先输出 **`KTX2 layerCount = 64`（逐层独立 Mip）** 经 `Texture2DArray(128/256, 128/256, 64)` 上传，彻底杜绝 `8×8` 整图 Mip 跨帧串色；产出仅落本地 `SharedAssets/textures-ktx2/ocean/`，`FTEngine/` 严格 `0` 二进制，`--no-commercial` 走 4 组解析 Gerstner 严格 `0` 条 404；无大海域场景 Water Pass 按需关闭（`0` 显存）。
3. **彻底消除 5km 海面重复感**：同一 `Texture2DArray` 做 **2 组非整数倍率叠加**（`1.0×` 主浪 + `0.37×` 旋转 `37°` 交叉副浪），顶点层叠 **4 组解析 Gerstner 大涌浪**，近处再叠加既有 `LocalInteractiveField2D` 脚印/机甲水波与 `PowerWater` 深度折射、焦散、岸边白沫。

---

## 三、植被（草浪 + GPU Gems 2 树风）、短毛与眼球

1. **草体渲染（融合 `PowerGrass` + `LocalInteractiveField2D`）**：
   - 保留 `ProceduralFoliageScatterer` `0~60m` 万棵实例化与外圈沉地淡隐；
   - 接入 `PowerGrass` 的 `worldPos.xz + windDir * time` 连续梯度草浪，并将交互压弯源由单人 `_PlayerPos` 升级为直读 `LocalInteractiveField2D`（`SpringDecay` 核），实现**主角 + 3 队友 + 71 骨机甲 + 怪群全员同步踩草倒伏回弹**。
2. **树木风动（摘自 `NatureLib.hlsl` · GPU Gems 2）**：
   - 纯顶点色驱动（`R = 树枝相位`、`G = 叶片边缘抖动`、`B = 主干大弯`、`A = 次级枝干弯`），4 频无贴图 `SmoothTriangleWave(1.975, 0.793, 0.375, 0.193)`，联动全局 `WeatherSystem` 风向与风力，开销极低、观感自然。
3. **短毛渲染（`PowerFur` 实例化多层壳体）**：
   - 通过 `InstancedMesh` 1 DrawCall 绘制沿法线逐层外推的壳体（根部暗 AO 渐变 + 重力下垂 + 风吹微动）；
   - **严格分档控发热（圆桌校准）**：**`High / Medium` 封顶 `4` 层壳体**（`Ultra` 可按需放宽至 8 层），**`Low` 档自动退化为 0 壳体 `FT_PBR` `CharlieD` 绒毛**。
4. **眼球渲染（列选配 P2）**：
   - 高光透明角膜（极低粗糙度 GGX 高光 + IBL 清晰眼神光）+ **1 层 Simple Parallax 虹膜凹陷偏移**，零额外 Pass 获得逼真深邃感。

---

## 四、Box 家族扩展（`rendering/box-render/` · 共享 `ProxyVolumeBase` 单次 Color+Depth）

在现有 `BoxLight`、`BoxSceneFog`（DualTiling / HybridRaymarch）、`BoxDecal` 基础上，正式收编 3 项实战刚需：
1. **`BoxDecal` 增强（采纳 `_BoxUpClip` 法线朝向裁剪与通道掩码）**：
   - 复用半分辨率 RG8 法线或 `ddx/ddy` 重建法线执行 `saturate(dot(n, boxWorldUp) + 0.2)` 裁剪，根治地面弹坑/血迹/油污在垂直墙面上拉丝；支持只写 Albedo 或 Roughness（如战场焦痕、潮湿水渍）。
2. **`BoxScan`（3D 场景脉冲扫描波）**：
   - 复用 `ProxyVolumeBase` 球体/盒体代理，通过深度重建 `worldPos` 计算距扫描中心半径 `dist = length(worldPos - scanOrigin)`，输出高亮扫描环 + 网格线（网格透明度 `<= 0.28`，严守 WarFog 边界不透视泄密）+ 边缘轮廓高亮（适配废土侦察雷达、机甲热成像扫描、隐藏交互点探测）。
3. **`BoxCloudShadow`（云影双轨 + `isInterior` 室内遮蔽）**：
   - 大世界全局云影直接并入主平行光阴影系数（仅 1 次 `worldPos.xz * scale + windOffset` 噪声采样，**0 额外 Overdraw**），**强制乘以 `(1.0 - isInterior)` 室内掩码杜绝云影穿透实心屋顶**；局部雷暴/浓云团可按需放置 `BoxCloudShadow` 局部投射盒。

---

## 五、精简粒子特效（`PowerVFX` 20% 高频核心摘取）

严守**拒绝 500 参巨型 Uber-Shader 变体爆炸**红线，在现有 5 段式 `DeclarativeGpuVfxSystem` 上仅增补覆盖 90% 实战特效的 **6 项声明式核心特性**：
1. 序列帧 **Flipbook**（支持帧间线性混合防跳帧）；
2. **双层滚动 Mask + 边缘自发光溶解（Dissolve Edge Glow）**；
3. **UV 扰动扭曲（Distortion）**；
4. **Fresnel 菲涅尔边缘发光**（护盾/能量场/热浪）；
5. **深度软粒子（Soft Particle Depth Fade）**，消除地面/墙面硬插片穿帮；
6. **CustomData 通道驱动**（粒子生命周期曲线直接控制溶解度、UV 偏移与自发光强度）；
7. **视觉防回归红线**：**`0 伤冷铁跳弹`** 粒子严守 `NormalBlending` 禁强发光，避免误触发 Bloom 造成伤害误判。

---

## 六、后效体系与全局反射（`rendering/post-process/` · `PowerPost` + `PowerSSPR` 精简收敛）

### 6.1 统一后效链（严守 `DRS 0.75×` 零 RT 重建、奇数视口 UV Clamp 防黑边与显存 `+0/+0`）
1. **半分辨率 `GTAO-lite`（环境光遮蔽）**：
   - 融合 `PowerUtilities` `SFCFramework/HBAO`（`CalcHBAO` 地平线角积分）与 `GTAO-lite` 多反弹近似，复用 `HybridForwardNormalPass` 现成半分辨率 RG8 法线 + 深度 + `BlueNoise64`/IGN 旋转，将原 40 次采样压缩至 **`2~3 方向 × 2 步 = 4~6 次采样`**，1-Pass 深度保边滤波；
   - 分档：`Low`/`Medium` 默认关闭（走 Baked/ORM AO），仅 `High`/`Ultra` 开启半分辨率 `GTAO-lite`。
2. **`SimpleBloom`（4 级 Dual-Kawase 辉光 · 位于 ToneMapping 之前 · 严禁 `AdditiveBlending`）**：
   - 采纳 `PowerPost/SimpleBloom.shader` 的 4-tap `SampleBox` 降采样/上采样结构，且采用片元内显式 `col + bloom`（彻底规避 iOS `Blend One One` / `AdditiveBlending` 兼容坑）；
   - **`DRS 0.75×` 奇数视口防黑边硬红线**：在 `390×844 × 0.75 = 292×633` 等奇数尺寸下，每级强制 `gl.viewport >= 1px` 且采样 UV 严格执行 **`clamp(uv, halfTexel, drsUvMax - halfTexel)`**，并以画面右/底 4px 边缘亮源实拍验收零黑边零溢光；
   - **双项目分场景高阈值标定**：清晨探索 `threshold = 1.18~1.20, intensity = 0.24~0.28`，黄昏战斗 `threshold = 1.05, intensity = 0.42`，全场景 `bloomClamp = 3.5` + `prefers-reduced-motion ×0.5`，严禁烧白清晨天空/外墙与 `90m` 剪影。
3. **`SimpleDOF`（可选单 Pass 景深）**：
   - 采纳 `PowerPost/SimpleDOF.shader` 深度焦段插值，**战斗态强制关闭（0 开销）**，仅剧情特写、Boss 登场与望远镜狙击按需开启。
4. **`ColorGrading`（零额外 Pass 并入 `ToneMapping`）**：
   - 将 Lift/Gamma/Gain、饱和度/对比度/色温与 `256×16` 2D Strip LUT 直接合入既有 `ToneMapping`（`GTTone / ACES / Lottes`）片元尾部，**0 额外 RT、0 额外 Pass**，死守 `interiorMinAmbientFloor >= 0.26` 进屋不压暗，同时增强 `LightweightDepthTAA` YCbCr Clamp 与锐化。

### 6.2 全局反射：WebGPU 任意平面 `SSPR` + WebGL2 Box-Projected IBL（**坚决不上重型 SSR**）
- **WebGPU 轨（`High / Ultra`）**：完整移植并升级 `PowerScreenSpacePlanarReflection/SSPR.compute` 为 **WGSL 任意平面 `SSPR`**（支持任意法线 `_Plane = (nx, ny, nz, d)`——**地面、积水、天花板、左右玻璃镜墙全通用**）：
  - 直接复用你已验证的 Metal/Vulkan 1D 原子哈希路径 → WGSL `array<atomic<u32>>` + `atomicMin`（`CSHashClear → CSHash → CSResolve`，半分辨率 `< 0.35ms`）；
  - 仅对极少数未命中空洞像素执行 **2~3 步轻量屏幕偏移补洞**（避免全屏 32~64 步重型 SSR 的帧率雪崩）。
- **WebGL2 轨（`Low / Medium` / WebGL2 保底）**：因 WebGL2 无 Compute Shader 与 `atomicMin`，90% 表面默认走已落地的 **`EnvironmentProbeSystem` 局部 Box-Projected IBL 双探针混合**（零额外 Pass）；仅英雄级大镜面/平静展示湖泊可选开启按需视锥裁剪的**半分辨率平面反射相机 Pass**。

---

## 七、建议分期施工（供 PM 评审与跨角色分工）

- **Phase I-2（水体/植被/短毛/Box 扩展/精简 VFX）**：`FTEngineMaster` 负责运行期 Shader/系统落地；`AssetDev` 协同在 Blender 烘焙并产出 1 套 `1024²`（`ASTC 6×6`）+ `2048²` 64 帧测试海面序列图至 `SharedAssets/`（0 二进制进 `FTEngine` 仓）。
- **Phase I-3（后效与反射闭环）**：落地 `SimpleBloom` + `SimpleDOF` + `ColorGrading`（并入 ToneMapping）+ 半分辨率 `GTAO-lite` + WebGPU 任意平面 `SSPR`（含 WebGL2 IBL 无缝降级）+ 全栈 4 轮显存 `+0/+0` 与 `<= 16` 纹理槽压测。
