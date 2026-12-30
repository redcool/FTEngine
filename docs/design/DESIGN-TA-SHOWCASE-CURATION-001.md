# DESIGN-TA-SHOWCASE-CURATION-001 · 全景展示台（Showcase）精炼重构与入口收编总案

- **文档编号**：`DESIGN-TA-SHOWCASE-CURATION-001` | **版本**：`v1.0`（决策 #154 Wave 2 · 双轨交付先看图再重构）
- **实测基线**：Wave 1 真机体检 `FTEngine/docs/qa/SHOWCASE_ALL_PAGES_AUDIT_20261230.md`（`FTEngine v0.13.1.0` · **38/38 页 100% PASS / 0 黑屏 / 0 报错**）× 视觉规范 `DESIGN-TA-FTEDITOR-UX-001.md v1.1`（宋韵敦煌「玄墨天青」默认主题 + 3 套主题下拉选单 + 100% 16px SVG / 0 Emoji）
- **双轨视觉交付件**（仅存 `tmp/` 严禁入 Git，供人类主理人亲眼看图拍板）：
  - 单文件离线可交互预览页：`FTEngine/tmp/d154-showcase-curation-preview/showcase-curated-preview.html`
  - `1920×1080` 高清视觉展板：`FTEngine/tmp/d154-showcase-curation-preview/01_showcase_curated_5domains_overview.png`

---

## 一、[C1] 核心架构边界、现状诊断与 37 → 15 精炼对比

### 1.1 永久架构原则：「引擎统一测试入口 × 切片与项目各自独立入口」
1. **引擎测试统一唯一入口**：`FTEngine/examples/showcase.html`（由 `启动_FTEngine全景展示台.bat` 与解锁 60FPS 变体拉起）**纯粹聚焦引擎原子能力与子系统验证**，剔除重复旧试验页，让研发与主理人一眼直达最稳、最快、最能打的王牌旗舰台。
2. **垂直切片与业务项目独立入口**：完整玩法垂直切片（如 `v1110` 暗黑奇幻切片、`FeiTuGameWorld` 老头环切片及 5 大业务游戏仓）**各自维护独立 `.bat` 入口**，从引擎主目录中清晰剥离（展示台总览仅设轻量化「独立切片/项目入口指引卡」，绝不与引擎能力测试页混排）。
3. **历史技术演进零失联归档**：其余 21 个老版本/专项试验页 + 50 个早期历史 Demo **100% 保留物理 HTML 文件与 URL 深链（`?feature=<id>`）**，优雅折叠进左下角「历史技术演进归档 (DemoHub)」并支持搜索召回，确保零破坏回归。

### 1.2 重构前后核心指标对比
| 维度 | 重构前现状（`v0.13.1.0`） | 重构后目标（决策 #154） | 收益与量化改善 |
| :--- | :--- | :--- | :--- |
| **左侧主目录规模** | 8 大域 × **37 页**（长滚动条，新旧混杂） | **5 大引擎域 × 15 旗舰台**（`5×3` 对称） | 精简 **-59%**，`1080p/810p` **零滚动条**一眼扫全 |
| **垂直切片边界** | `v1110` 暗黑切片混排在「域 05 动画手感」 | **Tier 2 独立切片分流**（独立 `.bat`） | 引擎测试与玩法切片职责 100% 清晰隔离 |
| **历史页治理** | 21 个重叠/里程碑页挤占主菜单 | **Tier 3 归档 21 页** + DemoHub 50 页 | 0 删文件、0 死链、0 历史单测破坏 |
| **根目录 `.bat` 入口** | **8 个**散乱脚本（含 4 个过时单页脚本） | **4 个**纯净入口（2 展示台 + 1 切片 + 1 单测） | 消除多头入口与陈旧进程导致的 404 黑屏 |
| **窄画布编辑体验** | `v1100`/`v1140` 侧栏展开仅剩 `397~502px` | 域 `05` 声明 `autoCollapseSidebar: true` | 进编辑器页自动折叠左侧栏，释放 `1440px+` 净宽 |
| **重型页加载反馈** | `v1000/v0920/v1130` 约 `3.5s` 资产解析 | 统一接入 `FtLoadingFlowOverlay` 骨架进度 | 12/15 页 `<710ms` 秒开；3 重页有确定性进度 |

### 1.3 `FTEngine/*.bat` 根目录入口收编表（8 → 4）与业务仓独立入口对齐
| 文件名 | 现状定位 | 收编裁决 | 落地动作与规范说明 |
| :--- | :--- | :---: | :--- |
| `启动_FTEngine全景展示台.bat` | 引擎全景展示台（默认 60Hz 护温） | **保留（唯一主入口）** | 已接入 `__ft_health` 版本/时间戳校验与陈旧 `dev-server` 精准自愈重启 |
| `启动_FTEngine全景展示台_解除60FPS锁.bat` | 解除 60Hz 锁无上限跑分变体 | **保留（跑分变体）** | 保持 `?uncapped=1` 透传；默认指向 `showcase.html?uncapped=1`（兼容 `?feature=bench-100k-3mode&uncapped=1`） |
| `startDarkFantasySlice.bat` | `v1110` 暗黑奇幻 3 分钟垂直切片 | **保留（独立切片入口）** | 明确归入 Tier 2 独立切片体系，补齐 `__ft_health` 守护；对齐 `FeiTuGameWorld/startDarkSoulsSlice.bat` |
| `运行_全部单元测试_NodeTest.bat` | 工程 QA 一键全量回归脚本 | **保留（QA 入口）** | 统一转发至 `npm test`（`test:unit + test:e2e` 分层防挂死底座） |
| `启动_演示大厅_DemoHub.bat` | 直开 `examples/index.html` | **收编归档** | 移入 `tools/legacy-launchers/`；展示台左下角「历史归档 (DemoHub)」一键直达 |
| `打开_FTEditor编辑器与剧情Demo.bat` | 直开早期 `ft-editor/story-demo` | **收编归档** | 移入 `tools/legacy-launchers/`；已由域 `05` `v1100` 取代，旧页保留在 DemoHub |
| `打开_大世界架构PhaseA到D.bat` | 直开早期 Phase A~D 4 个散页 | **收编归档** | 移入 `tools/legacy-launchers/`；4 页均保留在 DemoHub 可检索 |
| `打开_魂系相机与角色Demo.bat` | 直开早期 `souls-controller-demo` | **收编归档** | 移入 `tools/legacy-launchers/`；旗舰已升级至域 `04` `v0610` 与 `UE5 练功房` |

> **同构独立项目入口（兄弟仓零越界登记）**：`FeiTuGameWorld`（`startDarkSoulsSlice.bat / startGame.bat / startEditor.bat`）、`FeiTuGamePrj_rpg`（`startGame.bat / startEditor.bat`）、`FeiTuTeamPrj` / `FeiTuFortress` / `FeiTuCart`（各自 `startGame.bat`）均独立自治，不入引擎展示台主目录。

---

## 二、[C2] 新版 5 大引擎能力域 × 15 个王牌旗舰台完整目录（Tier 1）

> 全部 15 个旗舰台均已在 Wave 1 实测 **100% PASS（0 黑屏 / 0 Console/Page/HTTP 错误）**；默认统一套用宋韵敦煌「玄墨天青」主题 + `vsync_60` 护温节流 + 右上角 3 主题下拉热切。

| # | 域 | Feature ID | 对应页面 | 核心看点与不可替代性 | 实测耗时 / 加载档 | 默认画质 / GI / 护温 | 升格等级 | 交互优化 |
|---:|:---:|---|---|---|---|---|---:|---|
| 01 | **01 渲染轨**<br>与极限规模 | `unified-4track-webgpu-hybrid` | `v1000-unified-4track-webgpu-hybrid-demo.html` | 四大渲染轨同享 RZ/HDR/PCSS + 5 万 GPU-Instance + 8×8 3D Impostor | `3510ms` / `LoadingFlow` | High / Low(SH16) / 60Hz | `inspect` | 四轨热力图+单靶基准 |
| 02 | **01 渲染轨**<br>与极限规模 | `real-nanite-scans-lucy-valley` | `v0920-real-nanite-scans-lucy-valley-benchmark.html` | 8 叉 BVH 真扫描大峡谷/Lucy/Jackie + 主光 Sky1/PCSS/三档 GI + 全对象大纲 | `3582ms` / `LoadingFlow` | High / Low(SH16) / 60Hz | `full` | 已接 `FtLoadingFlow`+锁定 |
| 03 | **01 渲染轨**<br>与极限规模 | `ft-srp-batcher-statues` | `v1130-ft-srp-batcher-statues-demo.html` | 2K 异构扫描雕像真逐物渲染 · 切管线 `<=6 (-99%)` + 持久化 UBO 静止 0 B | `3607ms` / `LoadingFlow` | High / Low(SH16) / 60Hz | `inspect` | SRP ON/OFF 实时 A/B |
| 04 | **02 材质**<br>水体与毛发 | `ftwater2-dual-track` | `v1120-ftwater2-crest-fft-and-baked-demo.html` | Crest 7 环 Clipmap + WebGPU FFT ∥ Blender 64 帧零热 + 翡翠 SSS + Sky1 | `157ms` 首帧 / `LoadingFlow` | High / Low(SH16) / 60Hz | `inspect` | Wave 1 极速异步热换 |
| 05 | **02 材质**<br>水体与毛发 | `ftpbr-pbr1-full` | `v0880-ftpbr-pbr1-showcase-demo.html` | 零宏 6 变体 FT_PBR 全能质感：3 层 4S 皮肤 / GGX Aniso / CharlieD / ThinFilm | `247ms` / 秒开 | High / Low(SH16) / 60Hz | `inspect` | 0 额外纹理槽单轨考场 |
| 06 | **02 材质**<br>水体与毛发 | `ftfur-wboit-dual` | `v0880-ftfur-alphatest-vs-wboit-demo.html` | 1-DC 4~16 层壳毛发：AlphaTest 硬裁 vs WBOIT 柔毛 vs CharlieD 退化 | `163ms` / 秒开 | High / Low(SH16) / 60Hz | `inspect` | h³ 重力与 FlowMap 实调 |
| 07 | **03 光照**<br>后效与大世界 | `webgl2-2dc-cdlod-vdm` | `v0910-webgl2-cdlod-terrain-vdm-demo.html` | 纯 WebGL2 2-DC 极限实景：1-DC 0 缝 CDLOD 峡谷 + 1-DC 8 类 VDM 生态 | `191ms` / 秒开 | Med / Low / 60Hz | `none` | 移动/SteamDeck 保底王牌 |
| 08 | **03 光照**<br>后效与大世界 | `sh16-ibl` | `v0640-pbr-sh16-ibl-gi-demo.html` | 0 额外纹理槽 SH16/SH9 全局光 + 双份昼夜 PMREM IBL 实时 A/B 对照 | `585ms` / 秒开 | High / SH16 / 60Hz | `inspect` | 0~24 时昼夜轴+室内混合 |
| 09 | **03 光照**<br>后效与大世界 | `postprocess-sspr` | `phase-i3-postprocess-sspr-drs-demo.html` | 0 RT 重建后效全家桶：真深度 GTAO / Bloom / ACES / Half-Pixel AA / SSPR / DRS | `701ms` / 秒开 | High / Low / 60Hz | `inspect` | 独立开关 LUT/DOF/4轮压测 |
| 10 | **04 手感**<br>相机与物理 | `ue5-feel-gym` | `ue5-locomotion-camera-gym-demo.html` | UE5 标杆运动手感练功房：Lyra/Souls 0ms 热切 · Foot IK / 弯道 Lean / TurnInPlace | `450ms` / 秒开 | High / Low / 60Hz | `inspect` | 6 大实测区 + JSON 导出 |
| 11 | **04 手感**<br>相机与物理 | `camera-sphere-lockon` | `v0610-camera-floor-lintel-roof-lockon-demo.html` | 0 自动旋转防 3D 眩晕 + 物理球体防门框/斜坡穿面 + 老头环 4m Boss 锁怪 | `337ms` / 秒开 | Med / Low / 60Hz | `none` | 碰撞球线框与遮挡透明 |
| 12 | **04 手感**<br>相机与物理 | `physics-ragdoll` | `physics-phase-h3-demo.html` | 零强依赖物理套件：120km/h 防隧穿 CCD + 关节约束 + 13 骨休眠 Ragdoll | `328ms` / 秒开 | Med / Low / 60Hz | `none` | 零 DOM 物理线框调试 |
| 13 | **05 编辑器**<br>发布与 AI | `gom-data-driven-editor` | `v1100-data-driven-gameobject-editor-demo.html` | `FtGameObject` × 8 大 ECS SoA + 零硬编码自动 UI + AI Agent 同源 JSON 事务闭环 | `334ms` / 秒开 | High / Low / 60Hz | `full` | **`autoCollapseSidebar`** |
| 14 | **05 编辑器**<br>发布与 AI | `build-deploy-remote-debugger` | `v1140-build-and-remote-debugger-demo.html` | Unity 6 风格 5 平台 Build Profiles（离线 QR）+ 零依赖 RFC 6455 5 标签真机调试台 | `291ms` / 秒开 | Med / Low / 60Hz | `full` | **`autoCollapseSidebar`** |
| 15 | **05 编辑器**<br>发布与 AI | `ftengine-mcp` | `v0710-ftengine-mcp-demo.html` | 纯 Node stdio 20 项标准 MCP 实时桥接台（AI 读写场景树/变换/调光/抓图/Undo） | `188ms` / 秒开 | Med / Low / 60Hz | `inspect` | 白名单指令实时回放 |

---

## 三、[C2] 独立切片剥离（Tier 2 · 1 页）与历史归档全量映射（Tier 3 · 21 页）

> **100% 全量清点校核**：Tier 1 旗舰 `15` + Tier 2 独立切片 `1` + Tier 3 历史/专项归档 `21` = **`37/37` 零遗漏**；所有物理 `.html` 与 `?feature=<id>` 深链 100% 保留不删。

### 3.1 Tier 2 · 独立垂直切片分流（1 页 · 剥离出引擎能力主列表）
| # | 原域 | Feature ID | 对应页面 | 独立启动入口与归属 | 展示台交互规范 |
|---:|:---:|---|---|---|---|
| 16 | 05 | `souls-dark-fantasy-slice` | `v1110-souls-dark-fantasy-slice-demo.html` | `FTEngine/startDarkFantasySlice.bat`（原型切片；项目级见 `FeiTuGameWorld/startDarkSoulsSlice.bat`） | 移出左侧 5 大引擎域；总览仅在「独立切片与归档边界卡」提供清晰分流指引，保留 URL 直达兼容 |

### 3.2 Tier 3 · 历史技术演进与专项归档映射表（21 页 · 折叠入左下角「历史归档 DemoHub」）
| # | 原域 | Feature ID | 对应页面 | 归档类型 | 归档理由与上位替代（100% 保留文件与 `?feature=` 深链） |
|---:|:---:|---|---|---|---|
| 17 | 01 | `ft-instance-all-in-one` | `v0960-ft-instance-all-in-one-demo.html` | 专项归档 | 实例化全家族专项验证台；常规展示由 `v1000` 四轨单靶代表 |
| 18 | 01 | `ft-staticbatch-singleobject` | `v0970-ft-staticbatch-singleobject-demo.html` | 合并归档 | StaticBatch/SingleObject 已被 `v1000` + `v1130` 完整覆盖 |
| 19 | 01 | `virtual-mesh-billion-csm-pbr` | `v0840-billion-tri-game-scene-csm-pbr-demo.html` | 历史里程碑 | 早期 100B 废土烤机；真实扫描与完整编辑器已升级至 `v0920` |
| 20 | 01 | `bench-100k-3mode` | `v0760-100k-spheres-3track-xray-benchmark-demo.html` | 专项压测 | 100K 球体三轨跑分专项；保留无锁 `.bat` / `?feature=bench-100k-3mode&uncapped=1` 直达 |
| 21 | 02 | `ftwater-powerwater` | `v0880-ftwater-powerwater-refraction-demo.html` | 历史归档 | 1 代水体实验页，已被 `v1120 FTWater 2.0` 双轨水体超集覆盖 |
| 22 | 02 | `ftpbr-6variant` | `v0730-ftpbr-6variant-earlyz-benchmark-demo.html` | 合并归档 | 6 变体 Early-Z 压测；材质全景由 `v0880 FT_PBR` 全能台代表 |
| 23 | 02 | `pso-warmup` | `v0720-zero-macro-ftpbr-pso-warmup-demo.html` | 历史里程碑 | 早期冷预热验证；PSO 进度现已底座化接入 `FtLoadingFlow` |
| 24 | 02 | `ktx2-mip` | `ft-pbr-ktx2-demo.html` | 专项归档 | KTX2 转码与显存 LRU 专项调试台，按标签 `纹理/KTX2` 随时召回 |
| 25 | 02 | `trail-hitstop` | `phase-l3a-trail-hitstop-asset-demo.html` | 历史里程碑 | 刀光/顿帧已下沉并入业务战斗切片，归档留作回归基准 |
| 26 | 03 | `csm-vram-audio` | `v0690-warmup-csm-vram-audio-demo.html` | 历史里程碑 | 3 级 CSM 阴影已全面集成至 `v0920` / `v1000` 主力台 |
| 27 | 03 | `sky-clouds-fog` | `sky-clouds-dual-fog-phase-g1-demo.html` | 合并归档 | 早期云雾试验；已由 `v0920` 主光联动 Sky1 + SphereFog/Froxel 替代 |
| 28 | 04 | `instanced-lod` | `v0700-lite-instanced-lod-culler-demo.html` | 专项归档 | `createFtEngineLite` 3 行接入专项基准，按 `Lite/LOD` 检索 |
| 29 | 04 | `terrain-rvt` | `terrain-phase-f1-demo.html` | 专项归档 | 实时弹坑与 8 层 RVT 地形专项，与域 `03` `v0910` 互补 |
| 30 | 04 | `water-foliage` | `interactive-water-phase-f2-demo.html` | 专项归档 | 一场三用踩草涟漪交互专项，按 `水草/生态` 检索 |
| 31 | 05 | `gpu-animtex` | `phase-m4-animtexture-physicsgpu-demo.html` | 专项归档 | FTAT v2 GPU 骨骼纹理与骨骼胶囊粒子专项压测台 |
| 32 | 05 | `action-combat` | `phase-m5-action-combat-input-demo.html` | 历史归档 | 魂系 4 层战斗原型，完整交互已被 `v1110` 独立切片吸收 |
| 33 | 06 | `fttime-soft-lockon` | `v0620-fttime-dual-editor-soft-lockon-demo.html` | 合并归档 | 暂停模糊与禁右键已全站底座化，锁怪主台保留 `v0610` |
| 34 | 07 | `worker-xpbd` | `phase-gc-jc-pipeline-xpbd-demo.html` | 专项归档 | 零拷贝 Worker XPBD 与薄 RHI 专项基准台 |
| 35 | 07 | `hff-spatial` | `scene-spatial-hff-demo.html` | 专项归档 | 2.5D 分级流场群怪寻路专项（含窄画布，归档打开自动折叠侧栏） |
| 36 | 07 | `sdf-save-i18n` | `phase-l3b-save-i18n-anim-fsm-demo.html` | 历史归档 | L3 存档自愈/多语言/动画状态机基础子系统验证台 |
| 37 | 08 | `fteditor-2` | `v0680-fteditor2-gizmo-console-seal-demo.html` | 历史归档 | FTEditor 2.0 历史里程碑，全面由域 `05` `v1100` + `v0920` 接棒 |

---

## 四、零回归数据架构与 1 波落地改造拆解（人类拍板后即时开工）

### 4.1 零破坏兼容架构（保护既有 `V0750 / D138 / D143` 全部单测）
1. **保留既有 `examples/showcase-catalog.js` 全量兼容导出**：`SHOWCASE_DOMAINS`（8 域 / 37 项）与 `flattenShowcaseFeatures()` 保持原语义与 `<= 340L` 预算，保证历史单测零修改直接全绿。
2. **新增精炼策划真源 `examples/showcase-curated-manifest.js`（`<= 180L`）**：以 ID 引用 `showcase-catalog.js` 条目，声明 `SHOWCASE_CURATED_DOMAINS`（5 域 × 3 = 15 项，含 `loadTier / editorCapability / autoCollapseSidebar / previewHint`）、`SHOWCASE_INDEPENDENT_SLICES`（`v1110` 与兄弟仓独立 `.bat` 映射）及 `SHOWCASE_LEGACY_ARCHIVE`（21 项分组标签）。
3. **搜索无缝召回 + 深链 100% 兼容**：`showcase.html` 默认仅渲染 5 域 15 旗舰；输入搜索词时自动匹配 15 旗舰 + 折叠提示「在 21 个历史归档中找到 N 项」；直接访问 `?feature=<legacyId>` 时正常加载并展示浅色「历史归档」角标。

### 4.2 单波落地任务单（`write_domain: code:ftengine` · 预计 1 波收官 `FTEngine v0.13.2.0`）
| 步骤 | 责任方 | 交付物与关键验收点 |
| :---: | :---: | :--- |
| **Step 1** | `TechArt` | 新增 `examples/showcase-curated-manifest.js`（`<=180L`），改造 `examples/showcase.html`（`<=360L`，对齐本次审定 1920×1080 视觉：5 域 15 旗舰左侧零滚动、3×2 Bento 总览卡、左下历史归档抽屉、域 05 自动折叠侧栏、0 `.innerHTML` / 0 Emoji）；给 `v1000` 与 `v1130` 接入 `FtLoadingFlowOverlay`；将 4 个旧 `.bat` 移至 `tools/legacy-launchers/` 并为 `startDarkFantasySlice.bat` 补齐 `__ft_health` 守护。 |
| **Step 2** | `FTEngineQA` | 新增 `tests/Decision154ShowcaseCurationE2E.test.mjs`（接入 `FtTestCdpHelper`），真机断言 5 域 15 旗舰左侧零滚动、`v1110` 已剥离、`v1100/v1140` 自动折叠侧栏、21 历史归档深链与搜索可达、`0 px²` 重叠，补拍新版实机截图并全量跑通 7 大门禁。 |
