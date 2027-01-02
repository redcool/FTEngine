# `FTEngine` 官方帮助文档总入口（`v0.42.0.0` · 随码伴随单一真源）

> **当前引擎版本**：`FTEngine v0.41.0.0 → v0.42.0.0`（2027-01-02 决策 #193 · 第 51 连里程碑：全引擎 UI 双向防穿透与 3D 选框永久降底 `z:20` + 彻底修活 `v1170` 背包真消耗/Timeline 播完自动归零与 3D 联动/可视化内嵌火焰图面板 + `v1120` 64² 异步 Worker FFT 高帧与近远双色 Fresnel + 正交天空盒零闪烁与 `Sky1` 写实层云；永久死守全仓 `audit:three === 0/0/0` 与全仓 0 空 catch）  
> **机器可读清单**：[docs-manifest.json](./docs-manifest.json)（供零依赖离线帮助文档生成器与健康守门单测直接消费，全量 `60` 份文档零孤儿、零死链、零本机盘符）  
> **离线帮助文档一键生成**：
> - 严苛死链/孤儿/盘符守门：`node tools/build-help-docs.mjs --check`
> - 生成宋韵敦煌三主题离线帮助站点：`node tools/build-help-docs.mjs`（默认输出至 gitignored `tmp/help-docs/`，支持 `file://` 直接双击 `index.html` 离线浏览、3 主题切换、`Ctrl+K` 全文搜索与右侧 TOC 联动）
> **发包隔离铁律**：正式发包时由 `FTCommonTools` `WebBundlePackager --release` 与 `ReleaseBundleAuditor` 强制执行 **`docs/` & `*.md` `0 B` 物理剥离**，绝不进入游戏发行包。  
> **配套资源**：[4K 实机渲染参考图 (`FT_VM_Demo.jpg`)](./FT_VM_Demo.jpg)

---

## 01 引擎规划与路线图（`plan/` · 人机共享计划中枢）

| 文档 | 状态 | 摘要 |
| :--- | :---: | :--- |
| [plan/README.md](./plan/README.md) | `active` | 引擎计划中枢总导航与版本同步维护约定 |
| [plan/ROADMAP.md](./plan/ROADMAP.md) | `active` | 14 大引擎域成熟度全景表与中长期战略节奏 |
| [plan/NEXT_PLANS.md](./plan/NEXT_PLANS.md) | `active` | 决策 #192 (`v0.41.0.0`) 已封版、决策 #193 (`v0.42.0.0` 第 51 连) 全引擎 UI 防穿透与 3D 选框降底、`v1170` 背包/Timeline/可视火焰图与 `v1120` 异步高帧双色水体及天空盒云层升级 |
| [plan/COMPLETED_MILESTONES.md](./plan/COMPLETED_MILESTONES.md) | `active` | `v0.1.0.0 → v0.42.0.0` 按 6 大引擎支柱分类归档与能力全景矩阵 |
| [plan/TOMORROW_HUMAN_TEST_CHECKLIST.md](./plan/TOMORROW_HUMAN_TEST_CHECKLIST.md) | `active` | 人类主理人公司实机测试核对清单（`v0.30→v0.42`） |
| [plan/AUDIT_2027_UNDO_REDO_SYSTEM.md](./plan/AUDIT_2027_UNDO_REDO_SYSTEM.md) | `active` | 2027 引擎撤销与重做（Undo/Redo）系统白盒审计报告与 `FtTransactionService` 统一事务网关蓝图 |
| [plan/HIGH_FPS_LOW_THERMAL_CONSTITUTION.md](./plan/HIGH_FPS_LOW_THERMAL_CONSTITUTION.md) | `active` | 高帧频（120–240Hz 含分屏）+ 低中发热第一性能宪法、5 档画质预算矩阵与 QA 一票否决红线 |
| [plan/PHYSICAL_LENS_CAMERA_PLAN.md](./plan/PHYSICAL_LENS_CAMERA_PLAN.md) | `active` | `FTPhysicalLensCamera` 物理透镜相机架构计划（保留小孔 `FTCamera` + 原生曲面投影/光圈抖动累积/电影光学/局部透镜） |
| [plan/WATER_INTERACTION_AND_PHYSICS_PLAN.md](./plan/WATER_INTERACTION_AND_PHYSICS_PLAN.md) | `active` | `FTWater 2.2` 水面交互（涟漪/飞溅/湿润）与水体物理（浮力/阻力/推力）开关整合计划 |
| [plan/PHYSICS_PARTICLE_ENGINE_PLAN.md](./plan/PHYSICS_PARTICLE_ENGINE_PLAN.md) | `active` | 统一粒子物理（XPBD 刚体/柔体/布料）与独立双端步进器（WebGPU Compute ↔ CPU WorkerJob）计划 |
| [plan/INPUT_AND_AGENT_PLAYTEST_PLAN.md](./plan/INPUT_AND_AGENT_PLAYTEST_PLAN.md) | `active` | 跨端输入体系梳理与 AI Agent 语义试玩输入驱动（录制回放 + 人类让权 + MCP 桥）计划 |
| [plan/NETWORK_UE_STATE_SYNC_PLAN.md](./plan/NETWORK_UE_STATE_SYNC_PLAN.md) | `active` | UE 风格房间服务器与权威状态同步（NetRole / Delta 复制图 / 类型化 RPC）计划 |
| [plan/AUDIT_2027_GRAPHICS_OPTIMIZATION.md](./plan/AUDIT_2027_GRAPHICS_OPTIMIZATION.md) | `active` | 2027 图形与渲染域深度白盒审计优化报告（胖文件瘦身、双后端校准与万级粒子 Compute 压测） |
| [plan/AUDIT_2027_SYSTEMS_OPTIMIZATION.md](./plan/AUDIT_2027_SYSTEMS_OPTIMIZATION.md) | `active` | 2027 非图形系统全盘审计优化报告（`PhysicsWorld`/`InputManager` 瘦身、弹道制导导弹与关节-粒子桥） |

---

## 02 核心架构与规范（`architecture/` & `core/`）

| 文档 | 状态 | 摘要 |
| :--- | :---: | :--- |
| [FTEngine整体架构设计与Domain大重构总纲.md](./architecture/FTEngine整体架构设计与Domain大重构总纲.md) | `active` | 13+1 Domain 单向分层 DAG 与跨模块零耦合边界总纲 |
| [FTEngine三层零拷贝架构与Unity组件化及去妥协演进总案.md](./architecture/FTEngine三层零拷贝架构与Unity组件化及去妥协演进总案.md) | `active` | L0 零拷贝底座、SoA 内存布局与组件化架构演进总案 |
| [FTEngine渲染引擎完整分层架构图谱.md](./architecture/FTEngine渲染引擎完整分层架构图谱.md) | `active` | `L0 → L4` 渲染与引擎全栈分层依赖图谱 |
| [FtGameObject_Component_ScriptBehavior_数据驱动与Agent可控架构设计案.md](./architecture/FtGameObject_Component_ScriptBehavior_数据驱动与Agent可控架构设计案.md) | `active` | 数据驱动场景对象、JSON Schema 组件与事务总线设计案 |
| [纯核心单元与流程调度器KISS编码规范.md](./architecture/纯核心单元与流程调度器KISS编码规范.md) | `active` | `SPEC-ENG-KISS-001` 单文件职责边界、零空 catch 与热循环 0 GC 规范 |
| [渲染管线架构复盘与防耦合设计铁律.md](./architecture/渲染管线架构复盘与防耦合设计铁律.md) | `active` | 管线节点零耦合与 RenderGraph 数据流防回流铁律 |
| [大世界场景管理与渲染寻路架构总纲.md](./core/大世界场景管理与渲染寻路架构总纲.md) | `active` | 统一空间索引、原点漂移、大世界流式管理与寻路架构 |
| [FTEngine_调试体系与远端真机调试蓝图.md](./FTEngine_调试体系与远端真机调试蓝图.md) | `active` | 动态录屏回归、帧调试器、Shader 热编与远端真机调试四大支柱 |
| [FtWeb3dBackendAdapter_跨Web3D框架抽象层设计手册.md](./architecture/FtWeb3dBackendAdapter_跨Web3D框架抽象层设计手册.md) | `active` | 跨 Web 3D 框架 `IFtWeb3dBackendDriver` 契约、双驱动、`audit:three` 守门与解耦路线 |
| [FTEngine_v0.6.2_时间系统_双屏编辑器_不旋转相机与HybridSoA演进方案.md](./architecture/FTEngine_v0.6.2_时间系统_双屏编辑器_不旋转相机与HybridSoA演进方案.md) | `reference` | 历史归档参考：`FtTime` 多源暂停栈、双屏同步与软走廊相机基线 |

---

## 03 图形渲染与相机（`rendering/` & `camera/`）

| 文档 | 状态 | 摘要 |
| :--- | :---: | :--- |
| [FT_VirtualMesh_使用必读手册.md](./FT_VirtualMesh_使用必读手册.md) | `active` | `FT-VM` 百亿面微簇管线、GPU 拾取、动态刷怪池与选轨必读手册 |
| [FTEngine_整体渲染流程与排障定位手册.md](./FTEngine_整体渲染流程与排障定位手册.md) | `active` | WebGPU 四轨单靶合流与 WebGL2 双轨保底全流程及 10 秒排障手册 |
| [FTEngine_FT-Instance_工作原理与使用手册.md](./FTEngine_FT-Instance_工作原理与使用手册.md) | `active` | `FT-Instance` 0-GC 3 档 LOD 实例化、1-DC CDLOD 地形与 VDM 生态手册 |
| [FTEngine_FT-StaticBatch_工作原理与使用手册.md](./FTEngine_FT-StaticBatch_工作原理与使用手册.md) | `active` | `FT-StaticBatch` 64m 时间切片静默合批与 O(1) 索引段遮罩手册 |
| [Power包的引用说明.md](./Power包的引用说明.md) | `active` | `refs/PowerXXX`（含 `Box` 家族）低带宽渲染参考地图、已吸纳对照与合规借鉴守则 |
| [FT_PBR贴图压缩滤波视差与三层极简4S材质族设计案.md](./rendering/FT_PBR贴图压缩滤波视差与三层极简4S材质族设计案.md) | `active` | 6 变体零宏 `FT_PBR`、不透明 0-discard 与 KTX2 压缩材质规范 |
| [PBR全局SH16与SH9球谐环境探针及双份PMREM反射探针真上屏设计案.md](./rendering/PBR全局SH16与SH9球谐环境探针及双份PMREM反射探针真上屏设计案.md) | `active` | 三档漫射 GI（SH16/ColorMipmap/DDGI）与双份 PMREM IBL 设计案 |
| [FTGraphics跨WebGL2与WebGPU统一图形抽象层设计案.md](./rendering/FTGraphics跨WebGL2与WebGPU统一图形抽象层设计案.md) | `active` | `FTGraphics` WebGL2/WebGPU 统一图形抽象与设备能力探测 |
| [FTGraphics与WorkerJobs五行业务直连手册.md](./rendering/FTGraphics与WorkerJobs五行业务直连手册.md) | `active` | 五行代码直连图形抽象与零拷贝 `WorkerJobSystem` 实战指南 |
| [WebGPU_GPUDriven_Meshlet渲染管线技术设计案.md](./rendering/WebGPU_GPUDriven_Meshlet渲染管线技术设计案.md) | `active` | WebGPU GPU-Driven Meshlet / Compute 剔除与 VisBuffer 管线设计 |
| [水体植被短毛Box家族与后效反射增强设计案.md](./rendering/水体植被短毛Box家族与后效反射增强设计案.md) | `active` | `FTWater` 水体、壳层毛发、Box 家族与屏幕空间反射后效设计案 |
| [大世界渲染增强PhaseG_天空云与双算法BoxFog及IBL_SH探针技术设计案.md](./rendering/大世界渲染增强PhaseG_天空云与双算法BoxFog及IBL_SH探针技术设计案.md) | `active` | `Sky1` 程序化大气云、三模雾与环境探针渲染增强方案 |
| [FT废土引擎渲染路线与地形水体交互雾技术设计案.md](./rendering/FT废土引擎渲染路线与地形水体交互雾技术设计案.md) | `active` | 地形/水体/交互场与写实光照渲染路线技术设计 |
| [艾尔登法环锁怪相机深度研究与改造设计案.md](./camera/艾尔登法环锁怪相机深度研究与改造设计案.md) | `active` | 软视野安全走廊（`±15°` 零甩头）与零自动旋转锁怪相机设计案 |
| [VirtualMesh_38B_100B_极限审计与架构性能报告-v0.8.9.md](./rendering/VirtualMesh_38B_100B_极限审计与架构性能报告-v0.8.9.md) | `reference` | 历史基准参考：380 亿~1000 亿源面全链路真机压测与录屏审计 |

---

## 04 物理、动画、输入与 AI（`physics/` `animation/` `input/` `ai/`）

| 文档 | 状态 | 摘要 |
| :--- | :---: | :--- |
| [大世界物理与交互体系PhaseH_统一粒子XPBD物理底盘与弹簧臂Dither及Gizmo技术设计案.md](./physics/大世界物理与交互体系PhaseH_统一粒子XPBD物理底盘与弹簧臂Dither及Gizmo技术设计案.md) | `active` | CPU 权威碰撞、XPBD 统一粒子、弹簧臂防穿面与屏门 Dither 设计 |
| [UE5标杆第三人称相机与角色运动动画手感磨合技术设计案.md](./animation/UE5标杆第三人称相机与角色运动动画手感磨合技术设计案.md) | `active` | UE5 距离匹配、Lean、Turn-In-Place 与 Two-Bone Foot IK 手感核 |
| [魂系分层动作混合与BoneTexture压缩技术设计案.md](./animation/魂系分层动作混合与BoneTexture压缩技术设计案.md) | `active` | FTAT v2 骨骼纹理压缩与魂系 4 层动作状态混合架构 |
| [魂系第三人称摄影机与角色控制器技术设计案.md](./animation/魂系第三人称摄影机与角色控制器技术设计案.md) | `active` | 魂系翻滚速度曲线、输入缓冲窗口与角色运动状态机设计 |
| [统一输入映射上下文与触发器系统设计案.md](./input/统一输入映射上下文与触发器系统设计案.md) | `active` | 键鼠 / 手柄 / 触屏统一输入映射上下文、组合键与触发器系统 |
| [AI调试区域Gizmos与零GC快照契约设计案.md](./ai/AI调试区域Gizmos与零GC快照契约设计案.md) | `active` | 感知锥、流场箭头与 AI 状态零 GC 调试快照契约 |

---

## 05 大世界、网络与运行时 UI（`world/` `network/` `ui/`）

| 文档 | 状态 | 摘要 |
| :--- | :---: | :--- |
| [Camera子域与SoulsCameraRig收敛设计案.md](./world/Camera子域与SoulsCameraRig收敛设计案.md) | `active` | `world/camera` 域边界收敛与 `SoulsCameraRig` 零穿面规范 |
| [魂系第三人称摄影机细节需求与分阶段演进设计案.md](./world/魂系第三人称摄影机细节需求与分阶段演进设计案.md) | `active` | 防眩晕三态摄影机演进细节与实机调优规范 |
| [FT通用Prefab预制体构件规范.md](./world/FT通用Prefab预制体构件规范.md) | `active` | 跨项目声明式 Prefab 预制体数据结构与校验规范 |
| [FTStoryRuntime与FTEditor_Story标签页技术设计案.md](./world/FTStoryRuntime与FTEditor_Story标签页技术设计案.md) | `active` | 声明式剧情触发运行时与编辑器 Story 面板联动规范 |
| [2D_DOM与3D动态SDF恒定像素描边文字设计案.md](./ui/2D_DOM与3D动态SDF恒定像素描边文字设计案.md) | `active` | 1-DC 动态按需 3D SDF 矢量字体与恒定像素描边方案 |

---

## 06 编辑器、工具链与设计体系（`design/` `editor/` `qa/`）

| 文档 | 状态 | 摘要 |
| :--- | :---: | :--- |
| [DESIGN-TA-FTEDITOR-UX-001.md](./design/DESIGN-TA-FTEDITOR-UX-001.md) | `active` | `FTEditor 3.0` 整体体验、宋韵敦煌色盘、加载流与数据交集总案 |
| [DESIGN-TA-PANEL-UNIFICATION-001.md](./design/DESIGN-TA-PANEL-UNIFICATION-001.md) | `active` | UE5 一致性面板系统（`FtPanelFrame` 32px 窗头 + `FtUiControls`）总案 |
| [DESIGN-TA-HIERARCHY-INSPECTOR-GIZMOS-001.md](./design/DESIGN-TA-HIERARCHY-INSPECTOR-GIZMOS-001.md) | `active` | Unity/UE 多级纯灰度大纲、`GameObject/Components` 检视器与 `Gizmos` 设置总案 |
| [DESIGN-TA-SHOWCASE-CURATION-001.md](./design/DESIGN-TA-SHOWCASE-CURATION-001.md) | `active` | 全景展示台 5 域 15 王牌旗舰台精炼与独立切片入口边界规范 |
| [DESIGN-ENG-BUILD-DEPLOY-DEBUGGER-001.md](./design/DESIGN-ENG-BUILD-DEPLOY-DEBUGGER-001.md) | `active` | 跨平台发布配置面板（`--release 0 B`）与局域网远端真机调试器总案 |
| [DESIGN-ENG-SHOWCASE-HOST-001.md](./design/DESIGN-ENG-SHOWCASE-HOST-001.md) | `active` | 演示台公共宿主壳、护温 60Hz 与全量自动化巡检规范 |
| [FTEditor_Phase1技术设计案.md](./editor/FTEditor_Phase1技术设计案.md) | `reference` | 历史归档参考：`FTEditor` 早期首版三层解耦内核规范（已演进至 `FTEditor 3.0`） |
| [FTEditor产品级全功能架构规划方案.md](./editor/FTEditor产品级全功能架构规划方案.md) | `reference` | 历史归档参考：`FTEditor v2.0` 规划蓝图（已由 `DESIGN-TA-FTEDITOR-UX-001` 承接） |
| [SHOWCASE_ALL_PAGES_AUDIT_20261230.md](./qa/SHOWCASE_ALL_PAGES_AUDIT_20261230.md) | `reference` | 历史基线参考：决策 #154 全量 38/38 页真机防黑屏体检基线报告 |
