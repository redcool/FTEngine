# `FTEngine` 引擎计划中枢（`docs/plan/`）

> **定位**：人机共享的 `FTEngine` 引擎规划、细节排期与已完成里程碑单一真源（Single Source of Truth）。  
> **当前基线版本**：`FTEngine v0.29.0.0`（`bfd420f`，向 **2027 元旦里程碑 `v0.30.0.0` 全域大收敛** 演进 · 13+1 纯净 Domain + L1 跨 Web 3D 框架抽象层 + L3 `gameplay/` 玩法域，WebGPU 增强 + WebGL2 保底双轨，编辑态与文档发布包 `0 B` 物理剥离）。  
> **返回总入口**：[FTEngine 文档总目录](../README.md) ｜ [帮助文档清单 (`docs-manifest.json`)](../docs-manifest.json)

---

## 一、计划中枢 4 大核心文档

| 文档 | 核心职责 | 读者与典型用途 |
| :--- | :--- | :--- |
| **[ROADMAP.md](./ROADMAP.md)** | **14 大引擎域成熟度全景表 & 中长期演进总纲** | 快速核查任意模块（渲染/阴影/GI/水体/异步流式/物理/动画/AI/联机/UI/编辑器）的真实落地状态、代码入口、现役文档与下一阶段目标 |
| **[NEXT_PLANS.md](./NEXT_PLANS.md)** | **在建与下一阶段细节计划（决策 #181 `v0.30.0.0` 2027 元旦大收敛在建 + 2027 商业化演进路线）** | 研发、TA、QA 与 AI Agent 查阅近期波次拆解、关键技术指标、验收门禁与并行域边界 |
| **[COMPLETED_MILESTONES.md](./COMPLETED_MILESTONES.md)** | **已完成重大里程碑分类归档（`v0.1.0.0 → v0.29.0.0` + `v0.21~v0.30.0.0` 商业级能力全景矩阵）** | 按 6 大引擎能力支柱速查已封版能力、历史真机指标基线与对应现役专题手册 |
| **[README.md](./README.md)**（本文） | **计划中枢导航与维护约定** | 约束版本更新、文档防漂移与帮助文档同步纪律 |

---

## 二、版本推进与文档维护铁律

1. **随版本封版同步更新**：每完成一次决策封版（如 `v0.20.1.0` / `v0.21.0.0`），必须在收尾阶段同步执行三件事：
   - 将当期已验收能力从 [NEXT_PLANS.md](./NEXT_PLANS.md) 迁入 [COMPLETED_MILESTONES.md](./COMPLETED_MILESTONES.md)；
   - 刷新 [ROADMAP.md](./ROADMAP.md) 中对应域的成熟度标签与实装模块清单；
   - 核对并同步更新 [docs/README.md](../README.md) 与 [docs/docs-manifest.json](../docs-manifest.json)。
2. **零孤儿、零死链、零本机盘符**：
   - `FTEngine/docs/` 下每一份 `.md` 文档必须在 `docs/docs-manifest.json` 登记（标注 `status: "active" | "reference"`）；
   - 严禁出现硬编码本地盘符或悬空相对路径，由自动化单测持续守门。
3. **一次性临时验收表不滞留文档库**：
   - 过程性排障纪要与一次性验收表在决策封版后应提炼核心数据归档进 [COMPLETED_MILESTONES.md](./COMPLETED_MILESTONES.md)，并及时清理原始临时文件，保持帮助文档库常青整洁。
4. **发包 `0 B` 物理剥离**：
   - `FTEngine/docs/**` 与所有 `*.md` 仅服务于研发、AI 协作与离线帮助文档站点生成，正式游戏发包由 `WebBundlePackager --release` 与 `ReleaseBundleAuditor` 强制执行 `0 B` 物理剥离。
