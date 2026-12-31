# `FTEngine` 当前在建与下一阶段细节计划（决策 #171 ~ #174）

> **更新时间**：2026-12-31 ｜ **当前基线**：`FTEngine v0.20.0.0`  
> **阅读指引**：本文件记录当前在建与已拍板排队的全部近期波次细节，涵盖图形阴影、非图形核心子系统（物理/输入/动画/AI/网络/大世界/运行时 UI）与文档工具链；每波均采用 `--max-conc 3` 零冲突三路并行 + Wave 2 红军双支 `1440×810` H.264 MP4 录屏终验。  
> **关联文档**：[计划中枢导航](./README.md) ｜ [14 域全景路线图](./ROADMAP.md) ｜ [已完成里程碑归档](./COMPLETED_MILESTONES.md)

---

## 一、决策 #171（`FTEngine v0.20.1.0` · 当前在建 · 三路并行）

**核心目标**：基础阴影方案全面封顶（WebGPU + WebGL2 双端定型）∥ 非图形 KCC 角色物理与多手柄输入落地 ∥ 引擎计划中枢与文档系统全面同步。

| 并行通道 | 负责域 | 核心交付物与技术指标 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **Wave 1A · 阴影封顶** | `foundation/virtual-mesh/`<br>`rendering/shadows/` | ① **WebGPU**：默认支持 **4 平行光全阴影** + 主太阳手动/自动指定 + `4K / 2K` 可配置且 `2K` 硬件自动自适应 Shadow Atlas + **真正动静分离双缓存**（静态场景零重绘、动态物体增量叠加）；<br>② **WebGL2**：定型 **1 平行光 + 阴影（CSM 支持实时退化 1 级联保低端帧率）+ 8 局部阴影切片（4 点光或 8 聚光）** | 稳态 `0 BindGroup/帧`、`<= 8` Storage Buffers、静态阴影缓存高命中率与无闪烁实测 |
| **Wave 1B · KCC 与多手柄** | `physics/` `input/`<br>`examples/v0920*` | ① **商业级 KCC 角色运动控制器**：斜坡限角攀爬、台阶自动迈步、移动平台随行、蹲伏/防顶头胶囊缩放 + `WorkerJobSystem` 异步物理批步进；<br>② **跨端多手柄 & 输入缓冲**：4 手柄 / SteamDeck 自动识别、摇杆死区曲线、动作输入缓冲队列（防吞指令）与运行时改键持久化；<br>③ `v0920` 接入动静分离双缓存阴影开关与 Atlas 4K/2K 档位联动 | 零穿墙/零卡台阶、4 轮 `+0/+0`、输入缓冲与改键单测全绿 |
| **Wave 1C · 计划与文档体系** | `docs/**` | ① 新建 `docs/plan/{README,ROADMAP,NEXT_PLANS,COMPLETED_MILESTONES}.md`；<br>② 全仓防断链审计后清理过时一次性临时文档，同步保留手册与 `v0.20.x` 代码真源；<br>③ 重建 `docs/README.md` 与 `docs/docs-manifest.json`（0 孤儿 / 0 死链 / 0 盘符） | `Decision171DocsPlanAndSync.test.mjs` + `test:unit` + `audit:demos` 全绿 |
| **Wave 2 · 红军终验** | 全仓集成与录屏 | 根导出收口 + 2 支 `1440×810` H.264 MP4 录屏 + 3 张高清图 + 全 8 项引擎门禁 PASS → 封版 `v0.20.1.0` | 人类/PM_Ops 亲审 MP4 与全 8 门禁 100% PASS |

---

## 二、决策 #172（`FTEngine v0.21.0.0` · 排队下一波 · 三路并行）

**核心目标**：冲刺 **UE5 风格虚拟阴影图（VSM）** 旗舰图形大版本 ∥ 商业级动画混合树系统 ∥ 官方零依赖离线帮助文档站点生成器。

| 并行通道 | 负责域 | 核心交付物与技术指标 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **Wave 1A · UE5 风格 VSM** | `foundation/virtual-mesh/` | ① **`16K × 16K` 虚拟页表** + 屏幕深度反馈按需标记可见页（Page Feedback）；<br>② `4K / 2K` 自适应稀疏物理页池（LRU 复用）+ **动静页级缓存**（静止区域页缓存命中率 `> 80%`）；<br>③ 支持运行期 **`Adaptive Shadow Atlas ↔ UE5 VSM`** 零重启实时切换对比 | 严守 `<= 8` Storage Buffers & `0 BindGroup/帧`；近景阴影锐度较 Atlas 跃升且动态页缓存命中率 `> 80%` |
| **Wave 1B · 商业动画混合树** | `animation/`<br>`examples/v0920*` | ① **1D / 2D BlendTree**（走/跑/冲刺、8 向移动自由插值）；<br>② **上下半身分层蒙版（Bone Mask）**（边跑边挥砍/举盾/换弹互不打架）；<br>③ 精准 **`AnimNotify` 事件帧**（脚步声/刀光/受击窗口回调）与 **`RootMotion` 根位移提取**；<br>④ `v0920` 接入 `Atlas ↔ VSM` 热切换与 VSM 页池命中率遥测 | 蒙版隔离 0 串扰、事件帧零漏触发、RootMotion 往返 0 漂移 |
| **Wave 1C · 离线帮助文档站点** | `tools/build-help-docs.mjs`<br>`tools/help-docs-template/`<br>`docs/**` | ① 零外部依赖静态站点生成器（`node tools/build-help-docs.mjs [--out tmp/help-docs] [--check]`）；<br>② 消费 `docs/docs-manifest.json`，内置完整 Markdown 解析（TOC 锚点/表格/代码复制/Mermaid 容器/相对链接重写）；<br>③ 宋韵敦煌三主题、`Ctrl+K` 全文检索、`file://` 双击离线免服务直开 | `--check` 0 死链 0 孤儿；生成的离线站点 0 报错、全文搜索命中率 100% |
| **Wave 2 · 红军终验** | 全仓集成与录屏 | 挂入 `package.json` `docs:build / docs:check`、确认 `--release 0 B` 剥离 `docs/`、2 支 MP4（实锤 VSM 16K² 近景锐度 + 页缓存命中率 `> 80%` + BlendTree 分层动作）→ 封版 `v0.21.0.0` | 全 8 门禁 + 双 MP4 亲审 100% PASS |

---

## 三、决策 #173（`FTEngine v0.22.0.0` · 非图形 AI 与网络联机大版本）

**核心目标**：打通大规模群体智能 + 声学感知 + 生产级客户端预测回滚多人联机 + 编辑器全链路诊断面板。

1. **千人 AI 群集与听觉感知（`ai/`）**：
   - `1,000+` 智能体 ORCA 局部避障与 2.5D 流场接入 `WorkerJobSystem` 多线程批调度（主线程耗时 `< 1.5ms`）；
   - 打通 `audio/FtAudioOcclusionSolver` 声学遮挡曲线，实现脚步/枪声穿墙衰减触发的 AI 听觉感知事件系统。
2. **双模传输与客户端预测回滚联机（`network/`）**：
   - 统一抽象 `WebSocket / WebRTC DataChannel / 本地 Loopback` 传输接口；
   - 实现客户端输入预测与服务器权威回滚纠偏（CSP: Client-Side Prediction & Reconciliation）+ 房间大厅与断线重连协议。
3. **编辑器 AI / 动画与网络诊断面板（`editor/`）**：
   - 严格基于 `FtPanelFrame` + `FtUiControls`（宋韵敦煌三主题、0 旧深蓝、0 Emoji、0 `.innerHTML`），落地 AI 行为树/感知热图调试器、动画 BlendTree 实时权重监视器与网络 RTT/丢包/回滚统计面板。

---

## 四、决策 #174（`FTEngine v0.23.0.0` · 大世界流式、运行时 UI 与性能预算收官）

**核心目标**：完成开放大世界分区流式、游戏内全端轻量运行时 UI 套件及工业级性能剖析/发包体检闭环。

1. **大世界 `World Partition / SubScene` 与零 GC 对象池（`world/`）**：
   - 按空间网格自动流式装卸子场景（直连 `async-loader` + `IndexedDB` 持久化缓存 + `±100m` 原点漂移协同）；
   - 通用高频实体/组件/特效零 GC 对象池与内存水位监控。
2. **游戏内运行时轻量 UI 套件（`ui/`）**：
   - 跨端手柄 2D 空间方向焦点导航（上下左右自动寻找最近可聚焦控件 + 焦点环动效）；
   - `500+` 同屏实体零 DOM 抖动 Canvas 2D 批渲染 3D 投射血条 / 伤害飘字 / 交互标记；
   - 开箱即用的极简小地图、网格背包与任务追踪数据绑定模板（0 外部框架依赖）。
3. **Chrome Trace 火焰图导出与 5 平台发包预算体检（`profiler/` `build-deploy/`）**：
   - 一键导出标准 `chrome://tracing` / Perfetto JSON 火焰图（融合 CPU 阶段与 WebGPU Timestamp Query）；
   - Web / Desktop / Android / iOS / 小游戏 5 平台包体体积、纹理压缩率与显存预算自动化体检器。

---

## 五、远期演进池（`v0.24+` 候选）

| 演进方向 | 核心价值与前置条件 |
| :--- | :--- |
| **完整单关示范游戏全栈验证** | 用真实可玩单关（含地形、建筑、主角动作、群怪 AI、3D 音频、运行时 UI、发包）反向压测全 14 域联调体验 |
| **WebGPU Mesh Shader / Bindless 全量推广** | 待主流浏览器稳定开放 `mesh_shader` 与非统一贴图数组后，进一步简化 VirtualMesh 软光栅路径并突破单帧几何上限 |
| **移动端中低端真机 60Hz 功耗基线** | 基于 Android Adreno / Mali 与 iOS Metal WebGPU/WebGL2 真机实测，固化中低端 60Hz 热节流、半分辨后效与显存上限档位表 |
| **离线资产管线自动化与预览缩略图烘焙** | 打通 Blender / Houdini → `.ftvm` + `.ktx2` + `.collider.json` + 编辑器 `Content Drawer` 缩略图一键批处理流水线 |
