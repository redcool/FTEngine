# `FTEngine` 技术设计文档库（`FTEngine/docs/` · 随码伴随单一真源）

> 本目录按照 **`FTEngine` 13+1 Domain 架构（L0 → L4 单向 DAG）严格 1:1 组织**，收录全部**已确认并落地实现**的技术设计案与编码规范（决策 #73 · 圆桌 `M-20261215-ANIM-INPUT-DOCS` 条款 #8）。
> 正式发包时由 `FTCommonTools` `WebBundlePackager --release` 与 `ReleaseDevAndDocsAuditor` 强制执行 **`docs/` & `*.md` `0 KB` 物理剥离**，不进入游戏发行包。
> 未实现待审提案、跨部门会诊纪要与总导航见 `../../SimpleFileBrain/EngineDev/Readme.md`；中层共享底座文档见 `../../FTCommonTools/docs/`。

---

## 已归仓 27 份核心文档导航（`FTEngine v0.6.4.0`）

| 域目录 | 文档清单 |
| :--- | :--- |
| **`architecture/`**（4 份） | • [FTEngine_v0.6.2_时间系统_双屏编辑器_不旋转相机与HybridSoA演进方案.md](./architecture/FTEngine_v0.6.2_时间系统_双屏编辑器_不旋转相机与HybridSoA演进方案.md)（`DESIGN-ENG-ARCH-3.1 v1.0`）<br>• [FTEngine三层零拷贝架构与Unity组件化及去妥协演进总案.md](./architecture/FTEngine三层零拷贝架构与Unity组件化及去妥协演进总案.md)（`DESIGN-ENG-ARCH-3.0 v1.0`）<br>• [FTEngine整体架构设计与Domain大重构总纲.md](./architecture/FTEngine整体架构设计与Domain大重构总纲.md)（`DESIGN-ENG-ARCH-2.0 v1.2`）<br>• [纯核心单元与流程调度器KISS编码规范.md](./architecture/纯核心单元与流程调度器KISS编码规范.md)（`SPEC-ENG-KISS-001 v1.0`） |
| **`core/`**（1 份） | • [大世界场景管理与渲染寻路架构总纲.md](./core/大世界场景管理与渲染寻路架构总纲.md) |
| **`rendering/`**（10 份） | • [VirtualMesh_38B_100B_极限审计与架构性能报告-v0.8.9.md](./rendering/VirtualMesh_38B_100B_极限审计与架构性能报告-v0.8.9.md)（`v0.8.9.0 [VERIFIED]` · 380亿~1000亿面全链路极限压测与录屏审计）<br>• [渲染核心模块接入前深度审计与项目接入指南-v0.8.1.md](./rendering/渲染核心模块接入前深度审计与项目接入指南-v0.8.1.md)<br>• [PBR全局SH16与SH9球谐环境探针及双份PMREM反射探针真上屏设计案.md](./rendering/PBR全局SH16与SH9球谐环境探针及双份PMREM反射探针真上屏设计案.md)（`DESIGN-ENG-GI-SH16-IBL-001 v1.0 [IMPLEMENTED]`）<br>• [FT_PBR贴图压缩滤波视差与三层极简4S材质族设计案.md](./rendering/FT_PBR贴图压缩滤波视差与三层极简4S材质族设计案.md)（`DESIGN-ENG-RENDER-PBR-001 v1.1`）<br>• [FTGraphics跨WebGL2与WebGPU统一图形抽象层设计案.md](./rendering/FTGraphics跨WebGL2与WebGPU统一图形抽象层设计案.md)（`DESIGN-ENG-GRAPHICS-001 v1.1`）<br>• [FTGraphics与WorkerJobs五行业务直连手册.md](./rendering/FTGraphics与WorkerJobs五行业务直连手册.md)<br>• [FT废土引擎渲染路线与地形水体交互雾技术设计案.md](./rendering/FT废土引擎渲染路线与地形水体交互雾技术设计案.md)<br>• [WebGPU_GPUDriven_Meshlet渲染管线技术设计案.md](./rendering/WebGPU_GPUDriven_Meshlet渲染管线技术设计案.md)<br>• [大世界渲染增强PhaseG_天空云与双算法BoxFog及IBL_SH探针技术设计案.md](./rendering/大世界渲染增强PhaseG_天空云与双算法BoxFog及IBL_SH探针技术设计案.md)<br>• [水体植被短毛Box家族与后效反射增强设计案.md](./rendering/水体植被短毛Box家族与后效反射增强设计案.md)（`DESIGN-ENG-RENDER-WORLD-001 v1.1`） |
| **`physics/`**（1 份） | • [大世界物理与交互体系PhaseH_统一粒子XPBD物理底盘与弹簧臂Dither及Gizmo技术设计案.md](./physics/大世界物理与交互体系PhaseH_统一粒子XPBD物理底盘与弹簧臂Dither及Gizmo技术设计案.md) |
| **`animation/`**（3 份） | • [UE5标杆第三人称相机与角色运动动画手感磨合技术设计案.md](./animation/UE5标杆第三人称相机与角色运动动画手感磨合技术设计案.md)（`DESIGN-ENG-FEEL-UE5-001 v1.2`）<br>• [魂系分层动作混合与BoneTexture压缩技术设计案.md](./animation/魂系分层动作混合与BoneTexture压缩技术设计案.md)（`DESIGN-ENG-ANIM-ACTION-001 v1.0`）<br>• [魂系第三人称摄影机与角色控制器技术设计案.md](./animation/魂系第三人称摄影机与角色控制器技术设计案.md) |
| **`ai/`**（1 份） | • [AI调试区域Gizmos与零GC快照契约设计案.md](./ai/AI调试区域Gizmos与零GC快照契约设计案.md)（`DESIGN-ENG-AI-GIZMOS-001 v1.0`） |
| **`world/`**（4 份） | • [Camera子域与SoulsCameraRig收敛设计案.md](./world/Camera子域与SoulsCameraRig收敛设计案.md)（`DESIGN-ENG-WORLD-CAMERA-001 v1.0`）<br>• [魂系第三人称摄影机细节需求与分阶段演进设计案.md](./world/魂系第三人称摄影机细节需求与分阶段演进设计案.md)（`DESIGN-ENG-WORLD-CAMERA-002 v2.1`）<br>• [FT通用Prefab预制体构件规范.md](./world/FT通用Prefab预制体构件规范.md)<br>• [FTStoryRuntime与FTEditor_Story标签页技术设计案.md](./world/FTStoryRuntime与FTEditor_Story标签页技术设计案.md) |
| **`camera/`**（1 份） | • [艾尔登法环锁怪相机深度研究与改造设计案.md](./camera/艾尔登法环锁怪相机深度研究与改造设计案.md)（`DESIGN-ENG-CAMERA-LOCKON-ER-001 v1.1`） |
| **`input/`**（1 份） | • [统一输入映射上下文与触发器系统设计案.md](./input/统一输入映射上下文与触发器系统设计案.md)（`DESIGN-ENG-INPUT-SYSTEM-001 v1.2`） |
| **`ui/`**（1 份） | • [2D_DOM与3D动态SDF恒定像素描边文字设计案.md](./ui/2D_DOM与3D动态SDF恒定像素描边文字设计案.md)（`DESIGN-ENG-UI-TEXT-001 v1.1`） |
| **`editor/`**（2 份） | • [FTEditor_Phase1技术设计案.md](./editor/FTEditor_Phase1技术设计案.md)<br>• [FTEditor产品级全功能架构规划方案.md](./editor/FTEditor产品级全功能架构规划方案.md) |
