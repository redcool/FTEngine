# FTEngine

**面向桌面与移动端轻 3A 项目的现代化 WebGPU / WebGL2 双轨组件化 3D 游戏引擎**

[![Backend](https://img.shields.io/badge/Backend-WebGPU%20%2B%20WebGL2-0ea5e9)](#核心渲染架构四大统一渲染轨)
[![Build](https://img.shields.io/badge/Build-Zero--Build%20Native%20ESM-10b981)](#快速体验与全景展示台)
[![Shader Budget](https://img.shields.io/badge/FT__PBR-6%20Variants%20%E2%89%A4%2010-f59e0b)](#材质光照与后效体系)
[![Release Strip](https://img.shields.io/badge/Editor%20%2F%20MCP-0%20B%20Release%20Strip-8b5cf6)](#工具链编辑态与-ai-mcp-生态)

> 以 **Unity 的组件化开发效率** 与 **Unreal Engine 5 的现代渲染管线** 为标杆，基于零构建原生 ESM 打造的轻量级商业标准 3D 引擎。桌面端以 **WebGPU VirtualMesh（Nanite 级微簇管线）** 支撑 **4K 原生 198+ FPS / 百亿级源面流式场景**，移动端与 WebGL2 平台以 **2-DC CDLOD 地形 + VDM 生态 + 6 变体零宏 FT_PBR** 保障高帧率与低发热。

---

## 实机渲染效果（FT-VM · 4K 原生实拍）

![FTEngine FT-VM 4K 原生实机渲染效果](./docs/FT_VM_Demo.jpg)

> **实拍配置与真机数据**：原生 **4K（`3840 × 2160`）** · **198.7 FPS（`5.03 ms/帧`，硬件 GPU 硅片仅 `2.38 ms`）** · WebGPU HW(`21,446`) / SW(`7,014`) 混合微簇光栅 · 893 页常驻流式页池（`溢: 0`）· Min-Mip PCSS 屏幕阴影图 + GTAO 接触阴影 + 8×8 Tile 延迟 FT_PBR + 2×2 Quad 解析高光抗锯齿 + 右上角可插拔 3D Gizmos 控件。

---

## 一、设计哲学与分层架构

FTEngine 坚持 **「先立架构、零件零耦合、工具接口串联数据流」** 的工程铁律：

- **单向无环分层（L0 → L4）**：16 个核心算法与 GPU 管线模块沉淀于零外部依赖的 `foundation/*`（L0，零静态 Three.js / DOM 导入）；业务渲染、物理、动画、AI 与相机按领域正交拆分，严禁平级循环耦合。
- **渲染数据流驱动**：场景数据沿 `宏观剔除 → 实例/簇级裁剪 → VisBuffer/实例化绘制 → 阴影与光照合流 → 线性 HDR → 感知抗锯齿/Gamma` 单向流过可插拔 RenderGraph，任一 Pass 可独立开关与耗时归因。
- **性能与内存红线**：热循环严格 **0 GC**，WebGPU 着色器严守 **`≤ 8` Storage Buffers**，FT_PBR 锁死 **6 变体（0 运行期重编、不透明 `0-discard` 保移动端 Early-Z）**，场景切换严格通过 **4 轮创建/销毁显存 `+0/+0`** 自动化门禁。
- **开发态 `0 B` 物理剥离**：完整 `FTEditor 2.0` 工作台、`3D Gizmos` 与 `MCP AI Bridge` 隔离在 `editor/` 与 `mcp/`，正式发包经构建审计器验证 **0 KB 残留**。

```mermaid
flowchart LR
  L0["L0 · foundation/* (16 零依赖核)<br/>VirtualMesh · FT-Instance/StaticBatch<br/>GPU Hi-Z · AnimTexture · Physics · Worker"]
  L1["L1 · 引擎底座<br/>core · profiler · quality (DRS)"]
  L2["L2 · 独立能力域<br/>rendering · physics · animation<br/>ai · audio · input · ui · network"]
  L3["L3 · 世界与统一管线门面<br/>FtUnifiedSceneRenderer · FtWorldRenderPipeline<br/>world/camera · weather · save"]
  L4["L4 · 编辑态与 AI 生态 (发包 0 B)<br/>FTEditor 2.0 · Gizmos · MCP Server"]

  L0 --> L1 --> L2 --> L3 --> L4
```

---

## 二、核心渲染架构：四大统一渲染轨

通过统一入口 `FtUnifiedSceneRenderer`，FTEngine 为不同几何特征提供四条正交渲染轨道，开发者按物体特性对号入座即可获得接近硬件极限的吞吐：

| 渲染轨 | 核心技术与工作原理 | 典型适用场景 | DrawCall 开销 | 专题手册 |
| :--- | :--- | :--- | :--- | :--- |
| **FT-VM** *(VirtualMesh)* | Rust 边界锁 QEM Cluster DAG + **8 叉 Cluster BVH** + Two-Phase 保守 Hi-Z + **HW/SW 混合光栅** + 4B/px `r32uint` VisBuffer + 8×8 Tile 延迟 FT_PBR + Skin4 GPU 骨骼蒙皮 + 1 像素 GPU 拾取 + O(1) 动态刷怪池 | 超高精度扫描资产、大型写实山岩建筑、百亿级源面开放大陆 | **2 ~ 5 DC** | [FT-VM 使用必读手册](./docs/FT_VirtualMesh_使用必读手册.md) |
| **FT-Instance** *(全场景实例化)* | 0-GC SoA 3 档 LOD 滞回批裁剪 + **1-DC CDLOD 16-bit 零裂缝地形** + **1-DC 8 类 VDM 3D 矢量置换自然物** + **1-DC 4,000+ AnimTexture 群怪** + **1-DC 10,000+ 3D 特效粒子** | 地表地形、森林草木石块、大规模活体群怪、海量化 3D 粒子特效 | **1 DC / 类** *(整景 6~12 DC)* | [FT-Instance 原理与手册](./docs/FTEngine_FT-Instance_工作原理与使用手册.md) |
| **FT-StaticBatch** *(64m 静默合批)* | 按 `64m` 空间块 × 材质多帧 `2ms/帧` 时间切片静默合批 + 块级视锥剔除 + **独创 O(1) 索引段遮罩开关**（单体隐显不拆 SubMesh、不增 DC、不重建 VB） | 互不相同的静止建筑、掩体、围墙、路障、废土哨站道具 | **1 DC / 64m 块** | [FT-StaticBatch 原理与手册](./docs/FTEngine_FT-StaticBatch_工作原理与使用手册.md) |
| **FT-SingleObject** *(英雄单物轨)* | 独立材质、独立骨骼/机械动画与自由显隐变换，与静态合批完全隔离、零合批重建与零 PSO 抖动 | 主角、大型 Boss、剧情特写资产、独立可交互机关 | **1 DC / 个** | [v0970 双轨实机页](./examples/v0970-ft-staticbatch-singleobject-demo.html) |

---

## 三、材质、光照与后效体系

- **FT_PBR 全能零宏着色器（6 变体 ≤ 10 预算）**：
  - 单一着色器通过 Uniform 无缝覆盖 **标准 PBR、3 层 4S 皮肤（次表面散射）、GGX Aniso（发丝/拉丝金属）、CharlieD（绒面布料）、ThinFilm（薄膜虹彩）与 Simple Parallax（0 额外纹理槽视差）**；
  - 严守不透明材质 **0 `discard`** 保护移动端 TBDR Early-Z；配合 **32×32 HDR PSO 冷预热** 与重编守卫实现运行期 `Δprograms = 0`；
  - WebGPU Tile Resolve 内置 **2×2 Quad 片上共享法线解析高光抗锯齿（Tokuyoshi/Kaplanyan Specular AA）**，兼顾 4K 镜面锐度与 1080p/1440p 高光金属零闪烁。
- **水体与毛发专题材质**：
  - **FT_Water**：独立 HDR Ping-Pong Water Pass（不占 Forward 纹理槽），支持 64 帧 JONSWAP + Gerstner 涌浪、基于 32-bit 合流深度的真屏幕折射（含前景防穿帮守卫）、Beer-Lambert 水深吸收、双层错速焦散与柔边岸沫。
  - **FT_Fur**：1-DC 实例化多层壳毛发（4~16 层），同屏支持 AlphaTest 硬裁、WBOIT 免排序柔尖毛发与低配 CharlieD 0 壳退化。
- **现代阴影、全局光与多光源**：
  - **Min-Mip PCSS + 独立屏幕阴影图**：PCSS 方案 A（3/4-Tap 对称稳定 + 连续双边滤波）融合半分辨率 GTAO 接触阴影输出单张全屏阴影图，着色阶段 1 次采样直出软硬自适应阴影，旋转镜头零边缘抖动与零屏幕边缘截断；
  - **Bounds-Based 独占 3 级 CSM**：WebGPU 与 WebGL2 双端统一按光空间包围盒独占选层 + 边缘平滑过渡，近/中/远全程 100% 满对比度无漏光；
  - **8×8 Tile 动态多光源**：256-bit 确定性位图零竞态剔除（支持 256 盏点光/聚光灯，单 8×8 Tile 容纳 60 盏，0 额外显存与 0 块化伪影）；
  - **SH16/SH9 全局光 + 双份昼夜 PMREM IBL** + 程序化大气天空与 64³ FBM 柔云。
- **后效、超分与帧生成**：
  - 三段式离屏链路：**Linear HDR (`rgba16float`) → 逐纹素 ACES + Karis 感知抗锯齿 / FT-TSR 时域超分 → Gamma/UI 靶 → Backbuffer**；
  - 原生 WebGPU **FT-TSR**（Halton 16 相亚像素抖动 + Reversed-Z 解析重投影 + 5-Tap Catmull-Rom + 静态相机收敛锁）与 **FT-FrameGen ×2**；
  - **KTX2 硬件压缩管线**：PC (`BC7/BC5`) / 移动 (`ASTC/ETC2`) / `RGBA8` 三轨转码，2K PBR 显存直降 **75%**。

---

## 四、全栈游戏引擎模块一览

| 引擎域 | 目录 | 核心商业级能力 |
| :--- | :--- | :--- |
| **角色动画与手感** | `animation/` | FTAT v2 GPU 骨骼纹理蒙皮（71 骨自动 float32 防微颤）、魂系 4 层动作混合（0ms 起手转蓄力）、UE5 标杆运动手感核（PlayRate/Stop 距离匹配、弯道 Lean、单次平滑 Turn-In-Place、主角 Two-Bone Foot IK） |
| **防眩晕动作相机** | `world/camera/` | 默认零自动旋转铁律、真物理球体扫掠防穿墙/插地/门顶抽搐、细柱屏门透明化、艾尔登法环级软视野走廊锁怪相机（`±15°` 内区零甩头）、通用第一人称 `FlyCameraController`（支持 `F` 聚焦 / `Alt+左键` 环绕 / 中键平移） |
| **物理与 GPU 粒子** | `physics/` `physics-gpu/` | CPU 权威碰撞（胶囊/15 轴 SAT OBB/高速子步 CCD 防隧穿/13 骨休眠 Ragdoll）+ 独立 WebGPU XPBD 粒子物理（直读共享 `BoneTexture` 0 CPU 回读）+ 按需 `Plugins/rapier3d/` 热插拔 |
| **AI 与大世界寻路** | `ai/` `foundation/spatial-index/` | 统一空间底盘（SAH 线性 BVH + 4/16/64m 空间哈希 + Portal 图）、2.5D 多层建筑分级流场（支撑 240+ 群怪跨楼梯寻路）、行为树与有限状态机 |
| **多线程与内存管理** | `foundation/worker-job-system/` `core/` | 16B 对齐 SoA Ping-Pong `ArrayBuffer` 零拷贝 Worker 任务池、带引用计数与 VRAM 硬水位线 LRU 自动淘汰的 `AssetManager`、`FtTime` 多源暂停栈 |
| **音频、UI、存档与联机** | `audio/` `ui/` `world/` `network/` | 空间音频引擎（手势解锁 + 分类限流抢占 + 混响/多普勒）、1-DC 动态按需 3D SDF 矢量字体、FNV-1a 坏档自愈多槽存档、多语言热切、28B 定长帧头联机快照插值与 AOI 路由 |
| **编辑器、Gizmos 与 MCP** | `editor/` `mcp/` | Unity/UE 双模 `FTEditor 2.0`（9 分类大纲、Inspector、Console、Undo/Redo）、**零掉帧矢量 SVG 3D Gizmos + 右上角单行通用工具条 `FtGizmoToolbarWidget`**、15 实时工具零依赖 stdio **MCP Server**（支持 AI Agent 直连引擎调参截图），发包严格 `0 B` 物理剥离 |

---

## 五、实机性能指标（真机实测）

> 实测环境：桌面独立 GPU（Chrome WebGPU / WebGL2，解除 60Hz VSync 锁，严格 1 秒真实累计帧数 + GPU Timestamp Query）。

| 测试场景 | 后端与分辨率 | 规模 / 负载 | 实测帧率 / GPU 耗时 | DrawCalls |
| :--- | :--- | :--- | :--- | :--- |
| **FT-VM 摄影测量红岩大峡谷（实拍图同景）** | WebGPU · **4K (`3840×2160`)** | 10.8M 源面（1.84M 独有高精度扫描）+ PCSS 屏幕阴影 + GTAO | **198.7 FPS** (`2.38 ms` GPU) | 2~5 DC |
| **FT-VM 380 亿源面大峡谷烤机** | WebGPU · **1080p (`1920×1080`)** | **38.1B** 源面 + 8 叉 BVH + HW/SW 混合光栅 + Specular AA | **259.5 FPS** (`2.24 ms` GPU) | 2~5 DC |
| **FT-VM 52 盏重叠动态点光/聚光灯** | WebGPU · **2K (`2384×1234`)** | 52 盏重叠动态光源（60 盏/Tile 确定性剔除，0 块化）+ SVG Gizmo | **454.4 FPS** (`0.80 ms` GPU) | 2~5 DC |
| **FT-VM Mixamo 65 骨实时蒙皮 + 3D Gizmo** | WebGPU · **2K (`2384×1234`)** | 14 具 Skin4 实时骨骼角色 + PCSS 屏幕阴影 + 旋转/光源 Gizmo 同屏 | **465.7 FPS** (`0.95 ms` GPU) | 2~5 DC |
| **FT-StaticBatch + FT-SingleObject 对照台** | WebGL2 · 1080p | 348 异构建筑（64m 静默合批，单物 O(1) 开关 0 增 DC）+ 6 独立英雄 | **3,500+ FPS** (`0.29 ms`) | **40 DC** *(未合批 214 DC)* |
| **纯 WebGL2 2-DC 地形与自然生态** | WebGL2 · 1080p | 2km 16-bit CDLOD 地形 + 20,000 棵 8 类 VDM 生态林 | **1,000+ FPS** | **仅 2 DC** |

---

## 六、快速体验与全景展示台

### 1. 一键启动全景展示台（含 8 大能力域 · 31 个独立交互调参台）

- **Windows 推荐（解除 60 FPS VSync 锁，直测真实极限帧率）**：直接双击仓库内 `启动_FTEngine全景展示台_解除60FPS锁.bat`。
- **命令行启动**：

```powershell
# 启动零构建本地开发服务（默认端口 4181）
node .\examples\dev-server.mjs
```

打开浏览器访问：
- **FTEngine 全景展示台（推荐入口）**：`http://127.0.0.1:4181/examples/showcase.html`
- **全部 81 页实机演示大厅（DemoHub）**：`http://127.0.0.1:4181/examples/index.html`

### 2. 三行接入与离线资产管线

```js
// 运行期：1 行接入统一渲染器 / 通用右上角 Gizmos 工具条
import { createFtUnifiedSceneRenderer } from './rendering/pipeline/FtUnifiedSceneRenderer.js';
import { createFtGizmoToolbarWidget } from './editor/FtGizmoToolbarWidget.js';
```

```powershell
# 离线管线：1 条命令完成 FBX/GLB → Blender 评估真值 .ftan + 贴图抽取 + Rust Cluster DAG .ftvm v2 + 自动体检
node .\foundation\virtual-mesh\fbx-to-ftvm-cli.mjs `
  --input ..\tmp\Jackie.fbx --out-dir ..\tmp\jackie_out --name jackie
```

### 3. 自动化质量门禁

```powershell
npm run test:foundation   # L0 16 个零依赖基础核单元测试
npm test                  # 全仓 472 项单测、架构 DAG 防腐、KISS 规模与显存 +0/+0 门禁
npm run audit:shaders     # 无头 Chromium 真实 WebGL2 GLSL + WebGPU Dawn/Tint WGSL 编译门禁
npm run audit:demos       # 全量 81 个 DemoHub 页面可达性与静态资源零断链巡检
```

---

## 七、核心文档导航

- **架构总览**：[FTEngine 渲染引擎完整分层架构图谱](./docs/FTEngine渲染引擎完整分层架构图谱.md)
- **四大渲染轨手册**：
  - [FT-VM（VirtualMesh）使用必读手册](./docs/FTEngine_FT-VM_使用必读手册.md)
  - [FT-Instance 工作原理与使用手册](./docs/FTEngine_FT-Instance_工作原理与使用手册.md)
  - [FT-StaticBatch 工作原理与使用手册](./docs/FTEngine_FT-StaticBatch_工作原理与使用手册.md)
- **全量技术设计归档**：[docs/README.md](./docs/README.md)
