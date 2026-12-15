# 大世界渲染增强 Phase G 技术设计案：过程天空云、双算法 BoxSceneFog 与统一 IBL/SH 环境探针系统

> **文档编号**：`DESIGN-ENG-PHASE-G-001`  
> **起草角色**：`FTEngineMaster`（FT 引擎开发大师）  
> **前置基线**：`FTEngine v0.0.1.26`（大世界架构 Phase A~F 全 6 期 + `FTEditor v2.0` 全 3 阶段已收官，26 套单测 109/109 PASS）  
> **目标版本**：`FTEngine v0.0.1.27`（Phase G1）→ `v0.0.1.28`（Phase G2）  
> **核心原则**：WebGL2 保底 + WebGPU 增强双轨 · 零外部 CDN/盘符 · 零运行期 GPU 回读 · 运行期与 `ft-editor/` 严格 `0 KB` 物理隔离 · 4 轮显存 `+0/+0` · `±100m` 三连漂移 `0.000000m`

---

## 一、设计背景与核心目标

在完成大世界地形/水体/浓雾（Phase F1~F3）与 `FTEditor v2.0` 全链路工具（Stage 1~3）后，经与人类 `gamebox1` 深入研讨并对照离线参考底座（`Sky1`、`FarClouds`、`BoxSceneFog`、`PowerSH`、`URP_GI`），确认补齐以下 4 项**低开销、高画质跃升**的核心环境渲染底座，形成完整的轻 3A 开放世界光影闭环：

1. **过程天空 + 1-Tap 3D 远景云（`Sky1` + `FarClouds`）**：顶点级大气散射 + 太阳/月亮盘 + 1 次 3D 噪声纹理采样的天际线远景云（非昂贵体积云），与 `DayTimeSystem`、`WeatherSystem`、`SphereFogSystem` 自动联动。
2. **`BoxSceneFog` 双算法融合与实测对比**：纳入 Power 原版「2 层 Tiling 纹理域扭曲（`COUNT=1`）」极省开销路线，并与现有 Raymarch 路线融合为可一键对比/按画质分档的统一雾效内核。
3. **全局 + 局部盒式 IBL（HDR/RGBM Cubemap）反射探针**：每场景 1 套默认全局 IBL + 局部包围盒 IBL + 最多 2 个探针平滑混合 + Box Projection 视差校正，根治老头环模式室内外金属反射穿帮。
4. **全局 + 局部 SH（球谐环境光）与 `SH9 / SH16` 双模式**：与 IBL 共用统一 `EnvironmentProbeVolume` 盒体，提供严格物理能量守恒的 `SH9_Irradiance`（3 Bands）与源自 `PowerSH` 锐利环境重建的 `SH16_Radiance`（4 Bands，16 系数）双模式，支持实时同屏对比与多探针 CPU 预混（片元永远只算 1 次 SH）。

---

## 二、模块 1：过程天空与 1-Tap 3D 远景云（`FTEngine/sky-environment/`）

> **物理隔离**：独立运行期模块 `FTEngine/sky-environment/`，零 DOM、零 `ft-editor` 依赖，由 `FTEngine/index.js` 导出。

### 2.1 `ProceduralSkyAndClouds.js` 核心架构
1. **大气散射（源自 `Sky1` 精简清晰算法）**：
   - 将 Rayleigh + Mie 散射积分与 Horner 多项式光学深度 `scale(inCos)` 放在**顶点着色器**执行（高配 `kSamples=2` 手动展开 / 移动低配走单步简化核 `CalcSkyInOut2`），片元端开销近乎为零。
   - 片元着色器执行地平线混合 `lerp(groundColor, skyColor, saturate(ray.y / 0.02))`，并用 Henyey-Greenstein 相位函数绘制**太阳光晕盘（`+lightDir`）**与**夜间对向月亮盘（`-lightDir`）**。
   - 原生直连 `DayTimeSystem` 输出的太阳方向/光色/曝光；同时导出实时**地平线色（`horizonColor`）**回灌给 `SphereFogSystem`，彻底消除天际线与远景大气雾的色差断层。
2. **1-Tap 远景云（源自 `FarClouds` + 人类实测黄金穹顶投影参数）**：
   - 采用人类 `gamebox1` 实机调优验证的**穹顶透视投影公式**：
     ```glsl
     vec3 cloudPos = localPos / (max(localPos.y, 0.032) + 0.06); // 即 max(y, 0.008*4) + 0.015*4
     ```
     在仅保持 **1 次 3D 纹理采样**的前提下，云层可自然延展至近乎天际线，且大幅消除重复平铺感。
   - **纯程序化 3D 噪声纹理（零商业依赖）**：启动时由纯 JS/Compute 生成可平铺 `32³`（移动，128 KB）或 `64³`（PC，1 MB）`RGBA8` Perlin-Worley 3D 纹理，永久缓存复用。
   - **防过曝混合改进**：将原版纯加法 `col += Cloud(...)` 改为能量受控的 `lerp(skyCol, cloudLitCol, cloudAlpha)` + 柔和太阳前向银边，确保正午/阴天/沙尘/黄昏全天候不炸白。
   - **天气联动**：直接消费 `WeatherSystem` 的 `windDir/windStrength` 驱动云漂移，按 `clear / rain / snow / wind / thunder` 自动调节云量阈值 `_Distribution` 与云底暗色 `_CloudMinColor`。

---

## 三、`BoxSceneFog` 双算法融合与对比升级（`FTEngine/box-render/`）

通过实读原版 `BoxSceneFog.shader`（`#define COUNT 1`），其核心优势在于：**先对细节噪声图 `_FogDetailNoiseMap` 做双方向滚动采样并求平均，再以 `* 0.05` 扰动主噪声图 `_FogMainNoiseMap` 的 UV（Domain Warping）**，仅约 3 次 2D 纹理采样就能获得丝滑无噪点的翻涌雾感。

为兼顾**极致移动性能**与**局部浓雾 3D 立体纵深**，升级 `BoxSceneFog.js` 为**统一三档可切换内核**（全档共用同一套 `ProxyVolumeBase` 单次共享 `Color+Depth` 与 `LocalInteractiveField2D('AdvectDecay')` 劈雾场）：

| 档位模式 | 算法原理 | 单像素纹理采样 | 适用场景 |
| --- | --- | --- | --- |
| **`DualTiling`（默认高效/移动/大范围）** | 原版 2 层 Tiling 域扭曲（`COUNT=1`）+ 高度雾 + 指数距离雾 + `AdvectDecay` 实时劈雾/战场迷雾遮罩 | ~4 次 2D（0 循环） | 移动端、SteamDeck、大范围 `WarFog`、远景薄雾，比 8 步省 70%+ 片元开销 |
| **`HybridRaymarch`（默认 PC 局部浓雾）** | 3~4 步 Raymarch + BlueNoise 抖动，步内复用 2 层 Tiling 纹理采样 + 提灯局部散射 | ~10~14 次 2D | 峡谷浓雾、废楼洞口浓烟：步数减半却比纯程序 8 步更自然，且具备真 3D 视差 |
| **`ClassicRaymarch`（兼容基准）** | Phase F3 原有 6~8 步程序 Raymarch | 6~8 步循环 | 作为性能与画质基准线保留，供实机 Demo 同屏分屏对比 |

- **纯程序化 Tiling 雾纹理兜底**：内置确定性无缝可平铺 `128²` 主雾噪声图与 `128²` 细节扰动图，零商业贴图依赖。

---

## 四、统一环境探针系统：`EnvironmentProbeVolume`（IBL + SH 二合一）

### 4.1 为什么将 IBL 与 SH 统一为单一 `EnvironmentProbeVolume`？
- 美术/策划/Agent 在废楼室内、地下洞穴、室外广场只需放置**一个探针盒**，即可同时管理该区域的**镜面反射（IBL）**与**漫反射环境光（SH）**，彻底杜绝“漫反射已暗、金属高光还反射室外蓝天”的穿帮，同时减少一半场景配置负担。
- 所有局部探针盒统一注册进 Phase A 的 `UnifiedSceneSpatialIndex`，查询开销 `O(1)`，原生支持 `±100m` 原点漂移。

### 4.2 IBL（HDR/RGBM PMREM Cubemap）双探针混合规则
1. **场景默认全局 IBL**：每个场景必配 1 套默认全局 PMREM Cubemap（支持离线/启动静态加载，亦支持在 `DayTimeSystem` 6 大锚点切换时**分帧按需重烘 64²/128² 低分天空 IBL**，太阳静止期间严格 `0` 开销）。
2. **局部盒选拔与混合（最多 2 个探针 + 全局兜底）**：
   - 每个探针盒具备：`boxMin`, `boxMax`, `probePos`, `blendDistance`, `importance`, `boxProjection`。
   - 盒内柔边权重：`w = saturate(min(min(pos - boxMin, boxMax - pos)) / max(blendDistance, 0.001))`。
   - 优先级裁决：按 `importance` 高者优先、同级时**体积更小的盒优先**（保证室内小盒稳定压过室外大盒），选出 Top-2 探针 `Probe0` / `Probe1`；主控探针压制次级探针权重，若 `w0 + w1 < 1.0`，剩余权重 `1 - (w0 + w1)` **平滑混回场景默认全局 IBL**。
   - **通道顺序与编码**：统一使用标准 `.rgb` 顺序（规避外部参考中 `.rbg` 笔误），WebGL2 兼容 RGBM / `RGBA16F` 双编码解码，按 `mip = rough * (1.7 - 0.7 * rough) * maxMip` 采样。
   - **Box Projection 视差校正**：开启 `boxProjection` 时，用射线与探针盒 AABB 求交修正反射方向，使室内地面/墙面/机甲装甲反射贴合空间透视。

### 4.3 SH（球谐环境光）与 `PowerSH` 4 阶深度评估与双模式设计

#### 源码级真相剖析（实读 `PowerSH` `SHCore.hlsl` / `CalcSH 16.compute` / `ShowSH16.shader` 后确认）
1. **为何 4 阶 `PowerSH`（16 系数，L0~L3）目视比 3 阶（9 系数，L0~L2）更清晰？**
   - 数学上，对物理 Lambertian 余弦卷积核 $\max(0, \cos\theta)$ 做球谐展开，各阶系数为 $A_0=\pi, A_1=\frac{2\pi}{3}, A_2=\frac{\pi}{4}, \mathbf{A_3 \equiv 0}$。因此在**严格物理 Lambert 漫反射**下，L3 的 7 个系数被 $A_3=0$ 消去，9 系数已包含 `99.2%+` 能量。
   - 而实读 `CalcSH 16.compute` 发现：**`PowerSH` 直接投影的是原始环境 Cubemap 的辐射亮度（Radiance，未乘 Lambert 余弦卷积核）**，因此 L3 的 7 个三次基函数（`Y9..Y15`）全部保留，重建出的是**更高频、立体感与对比度更强的方向性环境光**——这就是实机对比时 4 阶明显更清晰的根本原因！
2. **顺手根治原版 `CalcSH 16.compute` 的 3 个工程隐患**：
   - **确定性立体角积分**：原版 16 线程各自用不同 `hash(i + id.x)` 重复跑 1000 次蒙特卡洛采样（既浪费 16 倍算力又引入各阶互不相关的色偏噪声）；`FTEngine` 统一改用 **Cubemap 逐纹素精确立体角加权积分**（离线/CPU/WGSL Compute 同源），100% 确定性、零噪点。
   - **精确双精度基函数常数**：修正 `Y0..Y15` 常数小数第 5 位截断误差，与精确 $\sqrt{\cdot/\pi}$ 对齐。
   - **可选 Hanning / Windowing 抗振铃滤波**：针对 `SH16_Radiance` 在极高对比度太阳 HDR 下的负值振铃（Ringing），提供可调 `windowingStrength`（默认轻度窗口化）并做 `max(col, 0.0)` 保护。

#### 引擎落地策略：`SH9_Irradiance` 与 `SH16_Radiance` 双模式并存 + 零额外片元开销混合
| 模式 | 系数与内存 | 打包格式 | 特点与推荐场景 |
| --- | --- | --- | --- |
| **`SH9_Irradiance`（默认物理 PBR 档）** | 9 系数 × RGB = 27 floats（**112 B/探针**） | `7 × vec4`（对齐 Unity `SHAr/g/b+SHBr/g/b+SHC`） | 预乘 Lambert 核（$1, 2/3, 1/4$），严格能量守恒、零振铃、最省带宽，适合真实 PBR 与 GPU-Driven 大群实例化 |
| **`SH16_Radiance`（高清晰 / `PowerSH` 增强档）** | 16 系数 × RGB = 48 floats（**192 B/探针**） | `12 × vec4`（或 `16 × vec4` 对齐 StorageBuffer） | 保留 L0~L3 全部高频环境方向细节 + 抗振铃窗函数，适合**追求更清晰漫射立体感、无 IBL 低配档替代环境光、以及浓雾/粒子/云定向散射** |

- **多 SH 探针混合零片元增量**：利用球谐函数的严格线性性，**在 CPU（或每物体 Instance Buffer）先按权重把最多 2~4 个局部 SH 探针与默认全局 SH 线性叠加为 1 组系数**，片元着色器永远只做 **1 次 SH 求值**（`0` 额外纹理采样）。

---

## 五、与 `FTEditor v2.0` 及声明式 JSON 的无缝衔接（KISS 零增目录原则）

为保证与既有 `FTCommonTools` `WebBundlePackager` / `ReleaseBundleAuditor` 9 目录白名单 **100% 零改码兼容**，不新增碎片化目录：
- **天空云预设**：挂载于既有 `content/data/daytime/*.daytime.json` 的可选 `skyAndClouds` 字段（含 `domeProjection: [0.032, 0.06]`、`cloudDistribution`、`atmosphereThickness`、`sunSizeRange`、`moonSizeRange`）。
- **环境探针（IBL + SH）**：挂载于既有 `content/data/scenes/*.scene.json` 的可选 `environmentProbes` 数组（含 `defaultGlobalProbe` + 局部盒列表）及 `shMode: "SH9_Irradiance" | "SH16_Radiance"`。
- **编辑器集成（`FTEngine/ft-editor/` 开发态扩展）**：
  - `DayTimeEditorPanel` 补充天空云实时滑块（含 `0.032 / 0.06` 穹顶参数）；
  - `WorldToolsAndPalettePanel` 新增 `EnvironmentProbeVolume` 盒体 Gizmo 放置/柔边可视化 + 一键烘焙当前场景 SH9/SH16 系数 + `SH9 vs SH16` / `DualTiling vs HybridRaymarch` 实时对比切换；
  - `window.__ftEditor` 扩展探针与对比调试指令，仍保证正式包 `ft-editor/` 严格 **`0 KB` 剥离**。

---

## 六、分期实施排期与硬性验收门禁

### Phase G1（`FTEngine v0.0.1.27`）：`Sky1`+1-Tap 远景云 & `BoxSceneFog` 双算法对比升级
- **交付模块**：
  1. 独立运行期 `FTEngine/sky-environment/`：`ProceduralSkyAndClouds.js`（顶点散射 + 太阳/月亮盘 + 程序化 3D 噪声 `32³`/`64³` + `max(y, 0.032)+0.06` 1-Tap 远景云 + GLSL 300 es & WGSL 双轨 + `DayTimeSystem`/`WeatherSystem`/`SphereFogSystem` 联动）；
  2. 零破坏升级 `FTEngine/box-render/BoxSceneFog.js`：新增 `DualTiling`（原版 2 层 Tiling 域扭曲 `COUNT=1`）、`HybridRaymarch`（3~4 步混合）与 `ClassicRaymarch` 三档切换及程序化无缝雾噪声纹理；
  3. 自动化单测 + 禁 WebGPU 真 WebGL2 对比 Demo（3 图实拍：① 正午/黄昏/月夜 `Sky1`+天际线 1-Tap 远景云；② `BoxSceneFog` `DualTiling` vs `HybridRaymarch` vs `ClassicRaymarch` 同屏对比与劈雾联动；③ `±100m` 漂移与 4 轮显存 `+0/+0`）。

### Phase G2（`FTEngine v0.0.1.28`）：统一 `EnvironmentProbeVolume`（IBL 双探针混合 + `SH9 / SH16` 双模式）与编辑器集成
- **交付模块**：
  1. 独立运行期 `FTEngine/sky-environment/` 新增 `SphericalHarmonicsCore.js`（精确立体角投影、`SH9_Irradiance` + `SH16_Radiance` + Hanning 抗振铃 + 多探针线性混合 + GLSL/WGSL 双轨）与 `EnvironmentProbeSystem.js`（全局默认 + 局部盒 + `UnifiedSceneSpatialIndex` 接入 + Top-2 IBL 混合 + Box Projection + 64²/128² 分帧天空 PMREM 烘焙）；
  2. 零破坏扩展 `FTEngine/ft-pbr/FtPbrShaderCore.js` 消费统一 `IBL + SH9/SH16` 环境输入；
  3. `FTEngine/ft-editor/` 增补探针盒 Gizmo、一键烘焙与对比切换（严守正式包 `0 KB` 剥离）；
  4. 自动化单测（含 `SH9` vs `SH16` 精度/能量/振铃量化基准、Top-2 探针权重守恒与室内外平滑过渡、Box Projection 数学验证）+ 禁 WebGPU 真 WebGL2 对比 Demo（3 图实拍：① 室外→室内废楼 2 探针 IBL+BoxProjection 平滑过渡；② 同场景多材质球 `SH9_Irradiance` vs `SH16_Radiance` 清晰度对比；③ `FTEditor` 探针盒 Gizmo 与天空云参数调节）。

---

## 七、风险与边界护栏

1. **WebGL2 纹理槽位保护**：局部 IBL 严格锁死最多 2 个探针 + 1 个全局兜底，绝不突破 WebGL2 16 纹理单元基线；SH 永远在 CPU 预混后以 Uniform 传递，0 纹理槽消耗。
2. **显存预算**：程序化 3D 云噪声移动档 `32³` 仅 128 KB、PC 档 `64³` 仅 1 MB；天空分帧重烘 PMREM 复用固定 6 面帧缓冲，4 轮切态显存净增严格 `+0 / +0`。
3. **跨仓纪律**：全部改动限定在 `FTEngine/`，不修改 `FTCommonTools/`；运行期源码严禁引用离线参考仓或任何绝对盘符与外网 CDN。
