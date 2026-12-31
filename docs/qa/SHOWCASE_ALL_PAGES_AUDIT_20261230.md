# FTEngine 全量 37 个 Showcase 展示页真机防黑屏与耗时体检报告（2026-12-30）

> **归档状态**：`[HISTORICAL REFERENCE · 决策 #154 Wave 1 真机体检基线]` — 展示台已按本报告数据完成 38→15 精炼落地，现役展示台规划请查阅 [DESIGN-TA-SHOWCASE-CURATION-001.md](../design/DESIGN-TA-SHOWCASE-CURATION-001.md) 与 [已完成里程碑](../plan/COMPLETED_MILESTONES.md)。  
> **关联决策**：决策 #154 Wave 1（`T-20261230-018`）· **目标版本**：`FTEngine v0.13.1.0`  
> **测试环境**：隔离无头 Chromium（`--disable-frame-rate-limit --disable-gpu-vsync --enable-webgl --enable-unsafe-webgpu --ignore-gpu-blocklist`，`1440×810`），经 `FtTestCdpHelper` 防挂死底座 + 新版 `examples/dev-server.mjs` 逐页实测。  
> **总评结论**：**38/38 页（总览 + 37 个功能展示页）100% PASS —— 0 黑屏、0 Console 报错、0 页面异常、0 HTTP 404/500！**

---

## 一、三大痛点根因与 Wave 1 治本修复摘要

| 痛点 | 实锤根因 | Wave 1 治本修复 | 实测验证结果 |
|---|---|---|---|
| **多页 ES Module 404 黑屏** | `dev-server.mjs` 仅启动时一次性 `readdirSync(foundation/)` 缓存 `/@ft-common/*` 映射；`.bat` 仅检测 TCP 端口不核版本，导致常驻老进程找不到新增 `foundation/loading/index.js` 返回 `404` 引发多页黑屏。 | `dev-server.mjs` 改为请求期动态解析 `/@ft-common/<subdir>/*`（保留路径穿越 `403` 防护）并新增 `GET /__ft_health`；双 `.bat` 启动器启动前校验 `engineVersion + devServerMtimeMs + dynamicCommonMount`，仅精准重启监听该端口的陈旧 `node.exe (dev-server.mjs)`。 | 38/38 页 `0` 404 / `0` 黑屏；运行期动态新建 `foundation/<tmp>` 零重启即时返回 `200`。 |
| **FTWater 首屏慢加载** | `v1120` 首帧前强行串行 `await loadFtPowerTextures`（5 张 PNG）+ `await waterCtrl.probeCapabilitiesAndLoadBaked`（默认 `fft_webgpu` 轨也强拉 `8.4 MB` `.ftwater.bin`）。 | 首帧改用轻量程序化噪声贴图 `<200ms` 瞬出画面并挂载 `FtLoadingFlowOverlay` 右下角微胶囊；后台并行异步热换 5 张 `powerTextures` 与 WebGPU 句柄；`fft_webgpu` 首屏 `0` 拉 `.ftwater.bin`，切 `blender_baked` 时按需懒加载。 | `v1120` 实测 `apiFirstFrameMs = 157 ms`、`firstFrameAt = 252 ms`、`readyAt = 398 ms`、首屏 `.ftwater.bin` 请求 `0` 次、显存 `3.00 MB`；`v0880` 实测 `349 ms`。 |
| **无锁 `.bat` 进子页仍锁 60Hz** | `showcase.html` 打开 `?feature=...&uncapped=1` 时未将 `uncapped=1` 透传给 `iframe#demo-frame`，致子页 `FtShowcaseHost` 保持默认 `60Hz 护温`。 | `showcase.html` 新增 `buildFrameHref()` 仅在显式携带 `?uncapped=1` 时透传给子 iframe，普通入口默认仍保持 `60Hz 护温`。 | 无锁 `.bat` 入口子页正确进入无上限模式，默认展示台维持 `<=68 FPS` 护温。 |

---

## 二、全量 38 页真机实测明细表与 Wave 2（TechArt）精简梳理建议

> 说明：`Load ms` 为导航至 `iframe` 完成首屏渲染就绪耗时（重型 WebGPU 扫描/380亿面页含资产解析）；`nonBlack` 为视口中心有效渲染区非纯黑像素占比；`lumaStd` 为亮度标准差；`Errs` 为 `console/page/http` 错误计数。

| # | 域 | Feature ID | 对应页面 | Load ms | Canvas | nonBlack | lumaStd | Errs | 状态 | Wave 2 策划建议 |
|---:|---|---|---|---:|---|---:|---:|---|---|---|
| 00 | 00 | `showcase-overview` | `showcase.html` | 323 | 1440×810 | 1.00 | 38.4 | 0/0/0 | PASS | **旗舰保留**（总览入口） |
| 01 | 01 | `unified-4track-webgpu-hybrid` | `v1000-...hybrid-demo.html` | 3510 | 1136×770 | 1.00 | 66.7 | 0/0/0 | PASS | **旗舰保留**（四轨单靶头牌） |
| 02 | 01 | `real-nanite-scans-lucy-valley` | `v0920-...lucy-valley...html` | 3582 | 1136×770 | 1.00 | 67.8 | 0/0/0 | PASS | **旗舰保留**（FT-VM+编辑器主力） |
| 03 | 01 | `ft-instance-all-in-one` | `v0960-ft-instance...html` | 366 | 1136×770 | 1.00 | 60.5 | 0/0/0 | PASS | **旗舰保留**（实例化全家族） |
| 04 | 01 | `ft-srp-batcher-statues` | `v1130-ft-srp-batcher...html` | 3607 | 1136×770 | 1.00 | 63.9 | 0/0/0 | PASS | **旗舰保留**（SRP 逐物 A/B） |
| 05 | 01 | `ft-staticbatch-singleobject` | `v0970-ft-staticbatch...html` | 350 | 1136×770 | 1.00 | 56.4 | 0/0/0 | PASS | **合并去重**（可并入 v1000/v1130 对照） |
| 06 | 01 | `virtual-mesh-billion-csm-pbr` | `v0840-billion-tri...html` | 3530 | 1136×770 | 1.00 | 68.9 | 0/0/0 | PASS | **旗舰保留**（380亿~1000亿面烤机） |
| 07 | 01 | `webgl2-2dc-cdlod-vdm` | `v0910-webgl2-cdlod...html` | 191 | 1136×770 | 1.00 | 46.5 | 0/0/0 | PASS | **旗舰保留**（移动端 2-DC 保底王牌） |
| 08 | 01 | `bench-100k-3mode` | `v0760-100k-spheres...html` | 651 | 1136×770 | 1.00 | 55.1 | 0/0/0 | PASS | **旗舰保留**（100K 三轨公平跑分） |
| 09 | 02 | `ftwater2-dual-track` | `v1120-ftwater2...html` | 531 | 1136×770 | 1.00 | 49.6 | 0/0/0 | PASS | **旗舰保留**（水体+Sky1 标杆） |
| 10 | 02 | `ftpbr-pbr1-full` | `v0880-ftpbr-pbr1...html` | 247 | 1136×770 | 1.00 | 49.7 | 0/0/0 | PASS | **旗舰保留**（FT_PBR 全能质感） |
| 11 | 02 | `ftwater-powerwater` | `v0880-ftwater-powerwater...html` | 349 | 1136×770 | 1.00 | 59.3 | 0/0/0 | PASS | **归入历史 DemoHub**（被 v1120 超集覆盖） |
| 12 | 02 | `ftfur-wboit-dual` | `v0880-ftfur-alphatest...html` | 163 | 1136×770 | 0.99 | 26.9 | 0/0/0 | PASS | **旗舰保留**（WBOIT 多层壳毛发） |
| 13 | 02 | `ftpbr-6variant` | `v0730-ftpbr-6variant...html` | 139 | 1136×770 | 1.00 | 33.1 | 0/0/0 | PASS | **合并去重**（与 v0720 合并为 PBR+PSO 页） |
| 14 | 02 | `pso-warmup` | `v0720-zero-macro-ftpbr...html` | 149 | 1136×770 | 1.00 | 36.0 | 0/0/0 | PASS | **归入历史 DemoHub**（里程碑验证页） |
| 15 | 02 | `ktx2-mip` | `ft-pbr-ktx2-demo.html` | 159 | 1136×770 | 1.00 | 58.1 | 0/0/0 | PASS | **旗舰保留**（KTX2 压缩与流式预算） |
| 16 | 02 | `trail-hitstop` | `phase-l3a-trail-hitstop...html` | 741 | 1136×770 | 1.00 | 32.1 | 0/0/0 | PASS | **归入历史 DemoHub**（能力已入魂系切片） |
| 17 | 03 | `sh16-ibl` | `v0640-pbr-sh16-ibl-gi...html` | 585 | 1136×770 | 0.94 | 64.8 | 0/0/0 | PASS | **旗舰保留**（SH16/SH9+IBL AB 对照） |
| 18 | 03 | `csm-vram-audio` | `v0690-warmup-csm-vram...html` | 148 | 1136×770 | 1.00 | 41.3 | 0/0/0 | PASS | **归入历史 DemoHub**（CSM 已集成 v0920/v1000） |
| 19 | 03 | `sky-clouds-fog` | `sky-clouds-dual-fog...html` | 262 | 1136×606 | 1.00 | 55.0 | 0/0/0 | PASS | **合并去重**（与 v0920 Sky1/SphereFog 联动） |
| 20 | 03 | `postprocess-sspr` | `phase-i3-postprocess...html` | 701 | 1136×770 | 1.00 | 50.2 | 0/0/0 | PASS | **旗舰保留**（后效全家桶独立调参） |
| 21 | 04 | `instanced-lod` | `v0700-lite-instanced-lod...html` | 595 | 1136×770 | 1.00 | 58.2 | 0/0/0 | PASS | **旗舰保留**（Lite 3行接入标杆） |
| 22 | 04 | `terrain-rvt` | `terrain-phase-f1-demo.html` | 164 | 1136×770 | 1.00 | 39.6 | 0/0/0 | PASS | **旗舰保留**（实时弹坑+8层 RVT 地形） |
| 23 | 04 | `water-foliage` | `interactive-water-phase-f2...html` | 166 | 1136×770 | 1.00 | 63.3 | 0/0/0 | PASS | **旗舰保留**（一场三用踩草涟漪） |
| 24 | 05 | `souls-dark-fantasy-slice` | `v1110-souls-dark-fantasy...html` | 3512 | 1136×770 | 0.67 | 37.3 | 0/0/0 | PASS | **旗舰保留**（3分钟老头环切片头牌） |
| 25 | 05 | `ue5-feel-gym` | `ue5-locomotion-camera-gym...html` | 450 | 1136×770 | 1.00 | 60.0 | 0/0/0 | PASS | **旗舰保留**（UE5 运动手感练功房） |
| 26 | 05 | `gpu-animtex` | `phase-m4-animtexture...html` | 621 | 1136×770 | 1.00 | 27.5 | 0/0/0 | PASS | **合并去重**（可与动作系统合并展示） |
| 27 | 05 | `action-combat` | `phase-m5-action-combat...html` | 385 | 1136×770 | 1.00 | 35.9 | 0/0/0 | PASS | **归入历史 DemoHub**（被 v1110 实战吸收） |
| 28 | 06 | `camera-sphere-lockon` | `v0610-camera-floor-lintel...html` | 337 | 1136×770 | 0.92 | 33.5 | 0/0/0 | PASS | **旗舰保留**（防晕物理球体+老头环锁怪） |
| 29 | 06 | `fttime-soft-lockon` | `v0620-fttime-dual-editor...html` | 443 | 1136×770 | 0.99 | 43.9 | 0/0/0 | PASS | **合并去重**（可并入相机域统一验证） |
| 30 | 07 | `physics-ragdoll` | `physics-phase-h3-demo.html` | 328 | 930×630 | 1.00 | 44.7 | 0/0/0 | PASS | **旗舰保留**（CCD/关节/13骨休眠 Ragdoll） |
| 31 | 07 | `worker-xpbd` | `phase-gc-jc-pipeline-xpbd...html` | 370 | 1136×770 | 1.00 | 67.4 | 0/0/0 | PASS | **旗舰保留**（零拷贝 Worker XPBD） |
| 32 | 07 | `hff-spatial` | `scene-spatial-hff-demo.html` | 214 | 362×650 | 1.00 | 35.4 | 0/0/0 | PASS | **旗舰保留**（2.5D 分级流场群怪寻路） |
| 33 | 07 | `sdf-save-i18n` | `phase-l3b-save-i18n...html` | 765 | 1136×770 | 1.00 | 79.6 | 0/0/0 | PASS | **归入历史 DemoHub**（基础 L3 子系统） |
| 34 | 08 | `build-deploy-remote-debugger` | `v1140-build-and-remote...html` | 291 | 397×724 | 0.89 | 26.1 | 0/0/0 | PASS | **旗舰保留**（5平台发布+远程 Debugger） |
| 35 | 08 | `fteditor-2` | `v0680-fteditor2-gizmo...html` | 632 | 1136×770 | 1.00 | 42.7 | 0/0/0 | PASS | **归入历史 DemoHub**（已由 v1100+v0920 升级） |
| 36 | 08 | `ftengine-mcp` | `v0710-ftengine-mcp-demo.html` | 188 | 1136×770 | 1.00 | 45.0 | 0/0/0 | PASS | **旗舰保留**（20 工具 MCP 实时桥接） |
| 37 | 08 | `gom-data-driven-editor` | `v1100-data-driven...html` | 334 | 502×602 | 1.00 | 36.4 | 0/0/0 | PASS | **旗舰保留**（GOM 数据驱动共编台） |

---

## 三、给 Wave 2（TechArt `T-20261230-019`）的精简梳理与交互建议

1. **Showcase 首页精简（37 → 24 旗舰模块）**：建议左侧目录仅保留上述 **24 个旗舰保留模块**（5 项合并去重 + 8 项早期里程碑移入底部 `全部历史页 (DemoHub)`），所有独立 HTML 物理文件与单测锚点 100% 保留不删，确保零破坏回归。
2. **加载体验分级**：
   - `24/37` 轻量与中量页首屏均 **`< 770 ms`**（含优化后的 `v1120 FTWater 2.0` 首帧 `157 ms` / 全贴图就绪 `398 ms`）；
   - `5` 个重型高精度资产页（`v1000 / v0920 / v1130 / v0840 / v1110`）耗时约 `3.5 s`，建议 Wave 2 统一挂载 `FtLoadingFlowOverlay` 暗色骨架 + 阶段进度条以消除等待焦虑。
3. **小画布三栏编辑页观感**：`hff-spatial (362×650)`、`v1140 (397×724)`、`v1100 (502×602)` 在侧栏展开态下视口较窄，建议点击进入域 `08` 编辑器/调试台时可自动提示或默认折叠左侧目录，给三栏编辑器留满 `1440px` 净宽。
