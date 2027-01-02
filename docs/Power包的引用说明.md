# Power 包（`refs/PowerXXX/`）引用与借鉴说明

> **文档定位**：全工作室研发、引擎架构、TechArt 与 QA 共享的 `refs/PowerXXX/` 只读参考索引手册。  
> **路径约定**：本文全部采用工作区相对路径（`refs/PowerXXX/...` 与 `FTEngine/...`），严格零本地盘符硬编码；`refs/PowerXXX/` 为纯只读参考资料仓，**严禁在任何运行期代码、打包产物或构建脚本中直接导入或复制其源码**。

---

## 一、`refs/PowerXXX/` 完整子包目录地图与核心定位

工作区 `refs/PowerXXX/` 共收录 **20 个子包**（由 `refs/PowerXXX/.gitmodules` 管理），覆盖着色器基础库、PBR/卡通/毛发/草地/水体、局部 Box 体积后效、后处理管线、天空大气、地形、骨骼贴图动画、行为树与轻型远端 HTTP 调试工具：

| 序号 | 子包相对路径 | 核心定位 | 关键参考文件（相对 `refs/PowerXXX/`） |
| --- | --- | --- | --- |
| 1 | `refs/PowerXXX/PowerShaderLib` | 通用 HLSL/URP 着色器数学底座（衰减、阴影、雾、大气、模糊、颜色空间、噪声、BoxVolume、BSDF、ToneMapper） | `PowerShaderLib/Lib/{AOLib,BigShadows,BoxVolumeLib,BSDF,DepthLib,FogLib,GILib,ShadowsLib,SkyLib,SphereFogLib,ToneMappers}.hlsl`、`PowerShaderLib/URPLib/{LightingAtten,URP_AdditionalLightShadows,URP_MainLightShadows}.hlsl` |
| 2 | `refs/PowerXXX/pbrTemplatePrj` | URP/PBR 模板工程与核心 **`Box/` 局部体积渲染全家桶**（无 G-Buffer / Depth-Only 局部后效与局部光） | `pbrTemplatePrj/Box/{BoxLight,BoxAO,BoxBlur,BoxClouds,BoxCloudShadow,BoxDecal,BoxFog,BoxKernel,BoxRadialBlur,BoxScan,BoxSceneFog,BoxVignetting,BoxTemplate}/` |
| 3 | `refs/PowerXXX/PowerLit` | 面向移动端的轻量 PBR1 / FastLit / Baked / Terrain / 延迟与前向着色及 `Sky1` 大气天空 | `PowerLit/FastLit/`、`PowerLit/pbr1_DeferedLighting/`、`PowerLit/pbr1_Terrain/`、`PowerLit/PowerLit/Lib/{GI,DeferedPass,DepthNormalsPass}.hlsl` |
| 4 | `refs/PowerXXX/PowerPBS` | 扩展物理材质（皮肤 SSSS 散射、头发丝高光 `StrandSpecLib`、球谐主光提取、SRP Batcher 性能分析） | `PowerPBS/PowerPBS/Lib/{PowerPBSCore,Tools/StrandSpecLib,Tools/ExtractLightFromSH}.hlsl`、`Scripts/DiffuseProfile/SSSSKernel.cs` |
| 5 | `refs/PowerXXX/PowerPost` | 轻量模块化后处理套件（14 类独立后效 Pass + URP Post 扩展） | `PowerPost/PowerPostPrj/PowerPost/Effects/{SimpleBloom,SimpleDOF,SSAO,SSSS,SunShaft,ToneMapping,Vignette,RadialBlur,Glitch,Outline,OutlineExtend,Sketch,WhiteBalance,Volume}/` |
| 6 | `refs/PowerXXX/PowerWater` | 移动端/桌面端高性价比水体与流动河流（波浪法线、折射、泡沫、烘焙海面图集切分） | `PowerWater/PowerWater/{PowerWater.shader,PowerWaterCore.hlsl,PowerWaterForwardPass.hlsl}`、`PowerWater/FlowRiver/FlowRiver.shader` |
| 7 | `refs/PowerXXX/PowerScreenSpacePlanarReflection` | Compute 原子哈希屏幕空间平面反射（SSPR HashResolve + Blur） | `PowerScreenSpacePlanarReflection/SSPRFeature/{SSPRPass.cs,Shaders/HashResolve.shader,Shaders/Blur.shader}` |
| 8 | `refs/PowerXXX/SceneFog` | 场景雾与屏幕空间雾效参考实现 | `SceneFog/SceneFog/{SceneFog.cs,SceneFogLib.cginc,TestSceneFog.shader,TestScreenFog/testScreenFog.shader}` |
| 9 | `refs/PowerXXX/DaytimeAnimtion` | 昼夜循环与天气参数动画驱动（环境光、雾、材质与 PowerLit 天气联动） | `DaytimeAnimtion/DayTimeAnimation/{DayTimeAnimationDriver.cs,Components/Weather/DayTimePowerLitWeatherUpdate.cs}` |
| 10 | `refs/PowerXXX/AnimTexture` | 骨骼动画烘焙至纹理（VAT / BoneTexture）与 GPU 蒙皮播放 | `AnimTexture/Scripts/Anim_Texture/{BakeAnimTexture.cs,EditorScripts/AnimTextureEditor_BakeBone.cs,Animation/TextureAnimation.cs}` |
| 11 | `refs/PowerXXX/PowerFur` | 多层 Shell 毛发（Instanced / Multi-Pass）与毛发 BSDF | `PowerFur/PowerFur/{PowerFurInstanced.shader,Lib/PowerFurCore.hlsl,Lib/BSDF.cginc}` |
| 12 | `refs/PowerXXX/PowerGrassPrj` | GPU 实例化草地、风场与阴影投射 | `PowerGrassPrj/PowerGrass/{Grass.shader,Lib/GrassCore.hlsl,Lib/GrassPass.hlsl}` |
| 13 | `refs/PowerXXX/PowerTerrainGenerator` | 地形高度图/权重图生成、分块切分与 Houdini 导出工具 | `PowerTerrainGenerator/PowerTerrainGenerator/{PowerTerrainGenerator.cs,PowerTerrainGeneratorSplitGameObjects.cs}` |
| 14 | `refs/PowerXXX/PowerVFX` | 轻量通用特效着色器、背景模糊抓取与自定义目标相机 | `PowerVFX/PowerVFX/Lib/{PowerVFXCore,PowerVFXPass}.hlsl`、`Scripts/RenderToTexture/` |
| 15 | `refs/PowerXXX/PowerCartoonPrj` | 卡通渲染（赛璐珞明暗、法线外扩描边、遮蔽调试） | `PowerCartoonPrj/PowerCartoon/Shader/{PowerCartoon.shader,OutlineOnly.shader,Lib/ForwardPass.hlsl}` |
| 16 | `refs/PowerXXX/PowerMatCap` | 极低开销 MatCap 球面反射材质 | `PowerMatCap/PowerMatCap/{PowerMatCap.shader,Lib/PowerMatCapForwardPass.hlsl}` |
| 17 | `refs/PowerXXX/BehaviourTreePrj` | 节点式 AI 行为树运行期与图形编辑器 | `BehaviourTreePrj/BehaviourTree/Core/{BehaviourTree,CompositeNode,DecoratorNode,SequencerNode}.cs` |
| 18 | `refs/PowerXXX/MiniHttpServer` | 局域网轻量 HTTP 客户端/服务端与热收包调试中继 | `MiniHttpServer/Core/{MiniHttpServer,MiniHttpClient,NetTools}.cs` |
| 19 | `refs/PowerXXX/PowerUtilities` | 通用工具集（含 CSV 二进制表序列化与校验） | `PowerUtilities/AICode/CsvBinaryTable/` |
| 20 | `refs/PowerXXX/CSharpScript` | 运行期脚本组件实验容器 | `CSharpScript/Core/{CScriptComponent,CScriptUtils}.cs` |

### `refs/PowerXXX/pbrTemplatePrj/Box/` 全套 13 项 Box 渲染专题清单

| 目录名 | 核心着色器 | 技术原理与典型用途 |
| --- | --- | --- |
| `BoxLight` | `BoxLighting.shader` | 基于屏幕深度重建世界位置 + 5-Tap 改良法线，在 3D 包围盒内执行无 G-Buffer 局部点/聚光光照 |
| `BoxDecal` | `BoxDecal.shader` | 盒内深度反投影至局部 UV 的延迟贴花，支持朝向裁剪（`_BoxUpClip`）与噪声蚀刻防拉丝 |
| `BoxFog` / `BoxSceneFog` | `BoxExpFog.shader` / `BoxSceneFog.shader` | 射线与局部盒求交计算视线穿过厚度，实现无 3D 纹理的高性价比局部雾团与场景大雾 |
| `BoxClouds` | `BoxCloud3.shader` + `CloudLib.hlsl` | 局部盒 Raymarch 3D 体积云，配套蓝噪声（`BlueNoise`）去条带与低步数近似 |
| `BoxCloudShadow` | `BoxCloudShadow.shader` | 从深度反投影至世界 XZ 采样滚动云噪声，零额外投影仪实现地表流动云影 |
| `BoxAO` | `BoxAO.shader` | 局部盒或全屏区间（`_ScreenRange`）内的 HBAO 屏幕深度环境光遮蔽 |
| `BoxBlur` | `Box_PostEffects.shader` | **局部盒多合一后效**：在一个 Pass 内按需组合模糊、色散、暗角（含眨眼椭圆 `_Oval`）与镜头畸变 |
| `BoxKernel` | `BoxKernel.shader` | `2×2` / `3×3` 卷积核滤镜（锐化、边缘检测、浮雕等局部/全屏画面处理） |
| `BoxRadialBlur` | `BoxRadialBlur.shader` | 冲刺/受击/技能释放时的中心放射状动态模糊 |
| `BoxScan` | `BoxScan.shader` | 战术雷达/地标扫描波纹（世界距离环 + 边缘高亮纹理） |
| `BoxVignetting` | `BoxVignetting.shader` | 局部或全屏可控暗角（圆角/椭圆与双色渐变） |
| `BoxTemplate` | `BoxTemplate.shader` | 新增任意自定义 Box 局部后效的最小标准模板（含深度、裁剪范围、混合模式与模板测试配置） |

---

## 二、Power 系列的核心渲染哲学

1. **低带宽与移动端极致性价比**：优先控制 RenderTarget 数量、显存占用与采样子节；能用单张深度图 + 单次全屏/盒体 Pass 解决的效果，绝不强行铺开厚重多 MRT G-Buffer。
2. **Depth-Only Box 局部渲染范式**：将局部光源（`BoxLight`）、贴花（`BoxDecal`）、局部雾（`BoxFog`）、扫屏特效（`BoxScan`）和局部镜头后效（`Box_PostEffects`）全部统一为「渲染一个低面数 3D 盒体 → 仅在盒体覆盖的屏幕像素上读深度重建世界坐标 → 执行局部计算」，天然具备硬件深度剔除与极低 Fill-Rate 消耗。
3. **零变体膨胀与 SRP Batcher 友好**：避免笛卡尔积式 Shader 关键词爆炸，偏向固定常量布局 + 轻量分支（例如 3-Tap / 5-Tap 固定权重的阴影过滤），同时保持所有材质参数布局一致，最大化合批效率。
4. **物理近似优于盲目堆采样**：用 Lisyarus 光滑有界衰减、改良 5-Tap 深度法线重建、双线性两头对称 SimpleDOF、单级/少量级联近似换取 60FPS 稳态体验与无发热表现。

---

## 三、已完整吸纳进 `FTEngine` 的模块对照表

| Power 参考来源（`refs/PowerXXX/...`） | `FTEngine` 对应原生实现路径 | 架构升级与双端落地要点 |
| --- | --- | --- |
| `pbrTemplatePrj/Box/{BoxLight,BoxDecal,BoxFog,BoxSceneFog,BoxScan,BoxVignetting}` | `FTEngine/rendering/box-render/`、`FTEngine/foundation/decals/`、`FTEngine/foundation/pbr-core/FtDepthOnlyBoxLightOverlay.js` | 升级为 WebGPU WGSL + WebGL2 GLSL 300 es 同源核，集成 5-Tap 改良法线重建、Lisyarus 光照衰减与 OBB 256 槽延迟贴花 |
| `PowerShaderLib/URPLib/{LightingAtten,URP_AdditionalLightShadows}.hlsl` | `FTEngine/foundation/pbr-core/FtUnifiedLightMath.js`、`FTEngine/foundation/virtual-mesh/WebGpuAdditionalLightShadowPass.js` | CPU/WGSL/GLSL 三端 1:1 衰减，并扩展至 `4096²/2048²` 自适应 Shadow Atlas + 360° 双抛物面点光影 + 真动静双层缓存 |
| `PowerShaderLib/Lib/ShadowsLib.hlsl` & `PowerLit` CSM 过滤 | `FTEngine/foundation/virtual-mesh/{WebGpuVirtualMeshCsm.js,WebGpuVirtualMeshCsmStaticLayer.js,WebGpuCsmMinMipPass.js}`、`FTEngine/rendering/shadows/` | 融合 3-Tap/5-Tap/9-Tap/PCSS 与 UE5 风格 VSM，并落地主太阳 CSM 真动静双层分离缓存与休眠 0 Shadow DC |
| `PowerPost/.../{SimpleBloom,SimpleDOF,SSAO,ToneMapping,Vignette}` | `FTEngine/foundation/post-process/`、`FTEngine/rendering/post-process/` | SimpleBloom 升级为 4 级 Jimenez 13-Tap + Tent 上采金字塔；SimpleDOF 对齐线性深度两头平滑模糊；新增 `WebGpuPhysicalLensPass` |
| `PowerLit`（`Sky1` / `PBR1`）+ `PowerShaderLib/Lib/{SkyLib,SphereFogLib}.hlsl` + `SceneFog` | `FTEngine/foundation/atmosphere/{FtSky1ProceduralWgsl.js,FtSphereFogMath.js,FtSky1CloudDome.js}`、`FTEngine/foundation/virtual-mesh/VirtualMeshPbrResolveWgsl.js` | `Sky1` 强制绑定场景主光并分层叠加 `SkyLUT` 细节（中低端默认关）；三态雾效（Off / SphereFog / Froxel 3D）可热切 |
| `PowerWater` | `FTEngine/foundation/water/`、`FTEngine/rendering/water/` | 双轨 `FTWater 2.x`（WebGPU 3 级联 FFT + Blender 64 帧零发热烘焙 + 同步侧面断面 + 4 频碎波与蕾丝泡沫） |
| `PowerScreenSpacePlanarReflection` | `FTEngine/rendering/reflections/SsprPlanarReflectionPass.js` | WebGPU 任意平面原子哈希 SSPR（单 Pass 合批 + DRS 同步）+ WebGL2 Box-Projected IBL 静默降级 |
| `AnimTexture` | `FTEngine/foundation/anim-texture/` | FTAT v1/v2 双层压缩、`MultiClipBlendTree` 10 轨混合、`SocketRegistry` 双轨挂点与 `BoneSpringPhysics` |
| `PowerFur` / `PowerGrassPrj` | `FTEngine/rendering/fur/`、`FTEngine/foundation/foliage/FtInstancedFoliageAndWindSystem.js` | 100K+ 株扁平 SoA 植被风场、阵风波阵面与 8 角色压弯球回弹 |
| `PowerTerrainGenerator` | `FTEngine/foundation/terrain/FtTerrainClipmapAndSplatSystem.js`、`FTEngine/rendering/terrain/SemanticTerrainGenerator.js` | 4 层语义堆栈生成、4 通道归一化 Splat、陡坡 Triplanar 与 5 环 CDLOD |
| `DaytimeAnimtion` / `PowerVFX` | `FTEngine/world/weather-daytime/`、`FTEngine/foundation/vfx/`、`FTEngine/rendering/vfx/` | 昼夜天气系统 + 16K 并发 `FT-GPU-Particle` 粒子核与双端 Compute/WorkerJob 物理步进 |
| `BehaviourTreePrj` / `MiniHttpServer` | `FTEngine/ai/`、`FTEngine/remote-debugger/` | 行为树/FSM/层次流场寻路 + 零依赖 RFC 6455 WebSocket 远程调试台 |

---

## 四、尚未吸纳的高价值清单与借鉴建议

| 优先级 | Power 参考项 | 核心价值 | 建议在 `FTEngine` 中的借鉴落点 |
| --- | --- | --- | --- |
| **P1** | `pbrTemplatePrj/Box/BoxBlur/Box_PostEffects.shader` | 单 Pass 局部体积多合一后效（水下/毒雾/传送门/狙击区域内触发模糊 + 色散 + 椭圆眨眼暗角 + 畸变） | 接入 `FTEngine/rendering/box-render/`，与 `WebGpuPhysicalLensPass` 共享光学参数，服务局部环境氛围区 |
| **P1** | `pbrTemplatePrj/Box/BoxCloudShadow/BoxCloudShadow.shader` | 零额外光源、仅用深度反投影即可为大片地形投射流动云影，显著提升大世界立体感 | 作为轻量可选层接入 `FTEngine/foundation/atmosphere/` 与地形/CSM 合成阶段 |
| **P1** | `PowerPost/.../SunShaft` & `pbrTemplatePrj/Box/BoxRadialBlur` | 廉价屏幕空间丁达尔光束（体积光柱）与冲刺/受击径向动态模糊 | 纳入 `FTEngine/rendering/post-process/` 作为事件触发型电影/战斗后效 |
| **P1** | `PowerPost/.../SSSS` & `PowerPBS/.../SSSSKernel.cs` | 屏幕空间次表面散射（写实人物皮肤、玉石、蜡烛通透感），移动端可控核采样 | 作为角色高配材质特征接入 `FTEngine/foundation/pbr-core/` 延迟 Resolve 可选阶段 |
| **P2** | 自动曝光（直方图 / 对数平均亮度平滑适应）+ `PowerPost/.../WhiteBalance` | 室内外穿行自动压暗/提亮避免过曝死黑，色温/色调白平衡服务艺术定调 | 接入 `FTEngine/rendering/post-process/ToneMapping.js` 曝光管线，配合 `FtGiVolume` 室内外过渡 |
| **P2** | `PowerPost/.../{Outline,OutlineExtend,Sketch,Glitch}` & `PowerCartoonPrj` | 深度/法线边缘描边、素描风格化、赛博故障抖动与卡通着色 | 供风格化/二次元/废土全息 UI 项目按需装配，不污染写实默认管线 |
| **P2** | `pbrTemplatePrj/Box/BoxKernel` & `BoxAO` | 局部盒 2×2/3×3 卷积滤镜（夜视/热成像锐化）与局部强化的盒体 AO | 扩展至 `FTEngine/rendering/box-render/` 战术视觉滤镜族 |
| **P2** | `PowerPBS/Lib/Tools/StrandSpecLib.hlsl` & `PowerMatCap` | Kajiya-Kay / Marschner 近似双层头发各向异性高光 + 极低开销 MatCap 角色保底档 | 服务写实主角毛发与低端移动机降级材质档位 |

---

## 五、全工作室合规查阅与重写守则

1. **只学算法思路，严禁照搬源码**：允许只读研读 `refs/PowerXXX/` 内的数学公式、采样权重与管线思路，但**严禁直接复制 HLSL/CGINC/C# 文件或 Unity `.mat`/`.prefab`/`.meta` 资产到 `FTEngine` 或游戏项目仓**。
2. **原生双端重铸**：所有吸纳能力必须使用纯 ESM + 原生 WebGPU WGSL / WebGL2 GLSL 300 es 从零编写，遵守 `FTEngine` L0~L4 分层、`<= 8` StorageBuffer、稳态 `0 createBindGroup/帧`、`audit:three === 0/0`、`EMPTY_CATCH === 0` 与 `audit:shaders` 真编译门禁。
3. **运行期零引用隔离**：严禁在任何代码、单测断言之外的运行期配置或发包产物中引用 `refs/PowerXXX` 目录，确保项目独立构建与 `--no-commercial` 发包 100% 干净。
4. **文档先行同步**：后续每当将第四节清单中的新项吸纳进 `FTEngine` 后，须同步更新本文第三节与第四节对照表，保持全团队单一真源（SSOT）。
