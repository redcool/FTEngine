# FT 引擎渲染增强 Phase I-A：贴图压缩（ASTC 6×6/8×8）、滤波与各向异性、双轨视差、4 通道双法线 Detail、三层极简 4S 与 6+1 材质族技术设计案

- **文档编号**：`DESIGN-ENG-RENDER-PBR-001`（**v1.1** · 2026-12-12 · 已通过跨角色圆桌 `M-20261212-001` 6/6 全票表决并全量回写 §4.2 强制修订条款，决策 #55 正式立项）
- **归属引擎域**：`FTEngine/rendering/pbr/`、`FTEngine/quality/`、`FTEngine/rendering/device/`（离线 KTX2 ASTC 6×6/8×8 预设由 `AssetDev` 协同 `FTCommonTools/ktx2-pipeline/` 落地）
- **设计基线**：`FTEngine v0.1.5.0`（13-Domain + L0→L4 DAG 零违规 · WebGL2 保底 + WebGPU 增强 · 严守 WebGL2 `<= 16` 纹理槽与移动端/SteamDeck 低发热红线）

---

## 一、核心原则（KISS + 发热/帧率优先 + 零变体爆炸）

1. **绝不堆砌单一万行巨型 Uber-Shader**，将全引擎渲染材质收束为清晰的 **6+1 核心材质族**；
2. **所有高阶效果必须带「四档画质开关 + 距离淡出跳过采样 + 0 额外纹理槽复用」三重护栏**，确保百元低端机、移动端与 SteamDeck 稳帧低发热；
3. **离线参考边界**：本案参考工作区只读离线参考库 `refs/PowerXXX`（`pbr1`、`PowerPBS`、`PowerLit`、`PowerCartoon`、`PowerMatCap`、`ParallaxMapping.hlsl`）的成熟算法思想，运行期源码**严禁**出现 `PowerXXX` 引用或盘符路径。

---

## 二、贴图压缩、滤波与各向异性统一规范

### 2.1 ASTC 分档压缩规范（采纳实战经验：`6×6` 主力 80% + `8×8` 移动/SD 默认）

| 压缩规格 | 码率 | 2K 含 Mip 显存 | 适用贴图与平台档位 |
| :--- | :---: | :---: | :--- |
| **`ASTC 4×4`**（PC 对等 `BC7`/`BC5`；**勘误：`2048² BC7` 含完整 12 级 Mip 链实为 `5.33 MB`**） | `8.0 bpp` | `5.33 MB` | **极少数特写关键图**（全村限 `<= 2` 张）：主角面部/近景英雄物件的 **4 通道双法线（`RG+BA`）**，**仅允许 `ASTC 4×4` / `BC7`，严禁 `BC5` / `ASTC 8×8`** |
| **`ASTC 6×6`（主力 · 约 80%）** | `3.56 bpp` | **`2.37 MB`**（较 4×4 省 **55.5%**） | **主力材质贴图**：Albedo、ORM、地形 4-Splat、常规场景法线、中近景角色与建筑 |
| **`ASTC 8×8`（移动 / SteamDeck 默认）** | `2.0 bpp` | **`1.33 MB`**（仅 4×4 的 **1/4**） | **移动端 / SteamDeck 默认与远景**：地形 BaseMap、9 区块 HLOD 共享图集、远景道具、64 帧烘焙海面图集、噪声图（**严禁用于 `RG+BA` 双法线**） |

> 注：离线 `FTCommonTools/ktx2-pipeline/` 输出双变体契约（CI 有原生 CLI 出移动原生 `ASTC 6×6/8×8` + PC `UASTC→BC7/BC5`；无原生 CLI 自动走确定性纯 JS ZLIB KTX2 容器 + 跨仓 `Ktx2RuntimeTranscoder` 无损解回 `RGBA8`），确保全设备零黑屏。

### 2.2 贴图滤波体系（三基础 + 2 项高性价比专用滤波）

| 滤波模式 | 适用对象 | 说明 |
| :--- | :--- | :--- |
| **`Nearest`** | RVT 页表（PageTable）、整型 ID/Mask、BlueNoise64 | 严禁对页表开启线性滤波，防止跨页采错瓦片 |
| **`Bilinear`（无 Mip）** | 后处理 RT、阴影图、LUT、`256×256` 局部交互滚动场 | 低开销平滑读取 |
| **`Trilinear`（`LinearMipmapLinear`）** | 全部 3D 世界表面贴图（PBR / Terrain / Road / Prop） | 默认主力，消除地面与墙面 Mip 接缝硬跳 |
| **硬件 2×2 PCF 比较滤波** | CSM / Spot / Dual-Paraboloid 阴影采样 | WebGL2 `sampler2DShadow` / WebGPU `sampler_comparison`，硬件免费软阴影 |
| **5-Tap 轻量 Bicubic（着色器工具）** | **仅限低分辨率数据场**（地形 `HeightDelta` 弹坑、`256×256` 水波/交互雾场） | 仅 5 次硬件双线性采样消除低分网格“菱形/锯齿感”，**严禁用于普通 PBR 表面** |

### 2.3 各向异性过滤（AF）四档矩阵（接入 `QualityPresetMatrix` + `GraphicsCapabilityProbe`）

- 由 `GraphicsCapabilityProbe` 侦测 WebGL2 `EXT_texture_filter_anisotropic` / WebGPU `maxAnisotropy` 硬件上限并安全钳制：
  - **`Low`**：`anisotropy = 1`（地形/主路可选 `2`）
  - **`Medium`（SteamDeck / 中端移动）**：`anisotropy = 4`（清晰度与带宽黄金甜点）
  - **`High`**：`anisotropy = 8`
  - **`Ultra`**：`anisotropy = 16`
- **铁律**：AF **仅启用在 3D 表面贴图**（PBR、Terrain、Road、Decal）；UI、后处理 RT、RVT 页表、阴影图、Cubemap、3D 云噪声一律锁死 `anisotropy = 1`。

---

## 三、双轨视差映射（Simple Parallax + 修正版 POM · 0 额外纹理槽）

高度数据优先复用不透明材质 **`Albedo.a` 空闲通道**（或 `ORMH` 打包），**严格新增 `0` 个纹理单元**，不触碰 WebGL2 `16` 槽上限。

| 视差模式 | 生效档位 | 适用场景 | 距离淡出与实现要点 |
| :--- | :---: | :--- | :--- |
| **`OFF`** | `Low` | 全场景普通物体 | 0 采样开销 |
| **`SIMPLE`（1~2 层迭代简单视差）** | `Medium / High / Ultra` | **Sky1 云图、BoxSceneFog 雾面、近景 Terrain Splat、眼球虹膜凹陷深度**、一般砖墙 | Offset-Limiting 防掠射角撕裂：`uv += (height - 0.5) * scale * (viewTS.xy / (viewTS.z + 0.42)) / iters`；地表/墙面 `15~28m` 线性淡出跳过采样（云/雾/眼球常驻） |
| **`POM`（遮挡视差 · 4~12 步 + 割线插值）** | 仅 `High / Ultra` | **英雄级特写表面**（废楼深砖缝、弹孔墙、车辙、金属格栅） | 采用已修正版 `ParallaxOcclusionOffset`：显式 `ddx/ddy` + `textureGrad` 防 Mip 错乱、`curLayerDepth < 1.0` 防死循环、`denom` 除零保护、`10~18m` 淡出至 0 步无缝退回普通法线 |

---

## 四、4 通道双法线 Detail（`RG` 主法线 + `BA` 细节法线）

- **通道布局**：单张 `RGBA` 贴图存两套切线空间法线（`RG = Main Normal XY`，`BA = Detail Normal XY`，各自在片元内 `sqrt(max(0, 1 - dot(xy, xy)))` 重建 `Z`）——**直接省出 1 个 WebGL2 纹理槽**！离线生成 Mip 时强制执行 **独立 3D 向量重归一**，压缩格式锁死 **`ASTC 4×4` / `BC7`（严禁 `BC5` 丢弃 BA 通道或 `ASTC 8×8` 块伪影）**。
- **最多仅支持 1 层 Detail**（采纳实战收敛经验，拒绝多层 Detail 导致的带宽与发热飙升）。
- **混合与热功耗双护栏（按圆桌 `M-20261212-001` 收紧）**：
  1. `Low` 档彻底关闭（0 额外采样）；
  2. **`High / Ultra` 默认 `8m ~ 16m`、`Medium` 默认 `6m ~ 13m`** 按相机距离平滑淡出，`dist > fadeEnd` 时直接跳过第 2 次高频 UV（`uv * detailTiling`）采样，保证中远景 **0 额外带宽、0 发热**；
  3. 近景使用 Whiteout 混合 `normalize(vec3(nMain.xy + nDetail.xy * weight, nMain.z * nDetail.z))`。

---

## 五、三层极简 4S 皮肤 / 次表面散射模型（单 Pass Forward · 0 额外 RT）

采纳人类主理人全局极简思路，彻底摒弃移动端发烫的多趟全屏 Separable 4S 模糊 Pass，在 **单次 Forward Pass** 内实现皮肤/生物/玉石/叶片次表面质感：

1. **上层（Detail）**：1 层高频毛孔/细纹法线（`BA` 双法线通道，近距开启、远距关断，仅影响表皮高光）。
2. **中层（表皮 PBR）**：标准 `FT_PBR`（Minimalist/GGX 锐利油脂高光 + 直接/间接光照），使用 `N_detail`。
3. **下层（皮下散射层 · 零额外贴图、零额外 Pass）**：
   - **模糊 Albedo 白嫖硬件 Mipmap**：直接以正 Mip 偏移采样同一张 Albedo（`texture(albedoMap, uv, +2.5)`），无需存第二张模糊贴图；
   - **无高光 + 顶点法线 Wrapped Lambert（按 GW 写实废土美术校准防蜡像感）**：下层漫反射使用未扰动平滑 **顶点法线 `N_vertex`**，以 Wrapped Lambert `(dot(N_vertex, L) + wrap) / (1 + wrap)`（写实默认 **`wrap = 0.28~0.35`**，暖散射基色 **`#B85A42`**）柔化 90° 明暗交界线，乘以 `thicknessMask` 调制的暖红/琥珀散射色；
   - **薄处逆光透射（3 ALU）**：`pow(clamp(dot(V, -L + N_vertex * 0.3), 0.0, 1.0), 3.0) * thicknessMask * sssTint`，实现耳廓/鼻翼/指缝逆光透红；
   - **低配退化**：`Low` 档退化为 0 额外采样的 `N_vertex` Wrapped Lambert + 厚度着色（或可选 1-Tap `Pre-Integrated SSS LUT` 兼容卡通赛道）。

---

## 六、全引擎 6+1 材质族统一规划

| 编号 | 材质族 | 核心能力与定位 | 对应参考来源 |
| :---: | :--- | :--- | :--- |
| 1 | **`FT_PBR`** | 轻 3A 场景与角色主力：Minimalist/GGX + Aniso（长发/拉丝金属）+ 修正 `CharlieD`（布料/绒面）+ 能量守恒 ThinFilm + 天气湿润/积雪 + 1 层双法线 Detail + 3 层极简 4S + **`MatCap` 64×64 极速档（仅在 Low/预览态替换原 IBL 槽，严禁并存挤占 16 槽）** | `pbr1` / `PowerLit` / `PowerPBS`(精简) / `PowerMatCap` |
| 2 | **`FT_Stylized`** | 可选风格化/卡通族：分阶 `smoothstep` 漫反射 + **1-Tap 预积分 SSS LUT（替换原高光/IBL 槽严禁并存）** + 脸部 NV 柔光散射 + 可选外描边 | `PowerCartoon` |
| 3 | **`FT_BakedUnlit`** | **超低端 60fps / 远景 HLOD 专用**：纯 Unlit 1 次采样离线烘焙光照贴图，零高光零阴影计算，护航百元级手机 60fps 低发热 | `BakedPbrLit` |
| 4 | **`FT_Terrain & Water`** | CDLOD 地形（4-Splat+BaseMap ORM / RVT）+ 3 阶水体（Gerstner + Blender 64 帧烘焙波图 + 局部滚动场水花） | `terrain-system` / `PowerWater` |
| 5 | **`FT_Foliage & Fur`** | 植被草浪（接入 `LocalInteractiveField2D` 全员踩踏）+ GPU Gems 2 四频树风 + 实例化多层短毛壳体（Low 档自动退化 `CharlieD`）+ 眼球角膜视差 | `PowerGrass` / `NatureLib` / `PowerFur` |
| 6 | **`FT_VFX & SdfText`** | WebGPU Compute / WebGL2 CPU Instanced 粒子（摘取 `PowerVFX` 6 大核心）+ 3D 动态按需 SDF 恒定像素描边文字 | `PowerVFX`(精简) / TMP SDF |
| +1 | **`FT_BoxFamily`** | `ProxyVolumeBase` 共享单次 Color+Depth：`BoxLight`、`BoxSceneFog`、`BoxDecal`（含 `_BoxUpClip`）、`BoxScan`、`BoxCloudShadow`、`BoxPost` | `Box` 系列 |

---

## 七、分 Pass 纹理槽三本账与分期验收门禁（圆桌 `M-20261212-001` §4.2 强制条款）

### 7.1 分 Pass 纹理槽总账（严格 `max(passTextureUnits) <= 16`）
| Pass 账本 | 槽位占用 | 硬约束与替换原则 |
| :--- | :---: | :--- |
| **`forward`（主 Forward PBR Pass）** | `<= 15 / 16` | 视差（复用 `Albedo.a`）`+0`、双法线 `RG+BA` `-1`、三层 4S（Mip-Bias）`+0`、`BoxCloudShadow` `+0`；`MatCap 64×64` 与 `SSS LUT` **仅允许替换原 IBL/高光槽，严禁并存** |
| **`water`（独立水体/海面 Pass）** | `<= 6 / 16` | 独立重绑定槽位，不挤占 Forward 16 槽；无大海域场景按需关闭（`0` 显存） |
| **`box` & `post`（Box 家族 / 后处理 Pass）** | `<= 6 / 16` | `ColorGrading 256×16` 并入 `ToneMapping`（`+0` Pass）；`FtProfiler` 输出 `passTextureUnits: { forward, water, box, post }` 并硬断言 `max <= 16` |

### 7.2 分期落地（Phase I-1 · `FTEngine v0.1.6.0`）
- **Phase I-1（贴图/材质底座）**：`QualityPresetMatrix` 接入 AF 四档与 ASTC `6×6/8×8` 配置、`GraphicsCapabilityProbe` 侦测 `maxAnisotropy` 与 ASTC 扩展、`Ktx2RuntimeTranscoder` 支持 ASTC `6×6/8×8/4×4` + `layerCount` + RGBA8 兜底、`rendering/pbr/` 交付 5-Tap Bicubic / Simple+POM 双轨视差 / `RG+BA` 单层双法线 Detail（`8~16m` 关断）/ 三层极简 4S / 6+1 材质族（`MatCap`/`FT_Stylized`/`FT_BakedUnlit`），`FtProfiler` 补齐 `passTextureUnits` 硬守 `max <= 16` 与 4 轮切档显存 `+0/+0`。
- **协同分工**：`AssetDev` 与 `ToolsDev` 已于 `FTCommonTools v0.0.1.32` + `SharedAssets/` 交付 `ASTC 6×6/8×8` 容器、商业 `.ktx2` + `PowerXXX` 门禁及 64 帧海面/4 LUT/3 MatCap/`RG+BA` 样图。
