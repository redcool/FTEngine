# FTEngine v1.0.0 渲染引擎全景演进 — 下周一逐项实测验收表

> **启动方式**：双击项目根目录 [`启动_FTEngine全景展示台_解除60FPS锁.bat`](../../启动_FTEngine全景展示台_解除60FPS锁.bat)，在全景展示台左侧 **「01 四大统一渲染轨」** 首项进入 **`v1.0.0 · 四轨统一 WebGPU 混合架构`**（直达地址：`http://127.0.0.1:4181/examples/v1000-unified-4track-webgpu-hybrid-demo.html`）。

---

## 一、核心架构与四轨单靶合流验收（v1000 主战台）

| 序号 | 验收项 | 操作步骤 | 预期现象与达标标准 | 实测结论（待填） |
| :---: | :--- | :--- | :--- | :---: |
| **T1** | **四轨单靶合流（共享 RZ 深度 / 屏幕阴影 / Linear HDR）** | 打开 `v1000` 默认「枢纽全景」，再点 **「广场四轨同框」** 与 **「四轨分布热力图」** | ① 广场中心玫红色 `SingleObject` 旋转核心、橙色 `StaticBatch` 建筑、绿色 `FT-Instance` 石柱与青蓝色 `FT-VM` 巨岩/地面之间**像素级严密互遮挡，无前后穿帮**；② 切回 `FT_PBR 实景` 后四轨共用同一太阳方向、同一 ACES 色调与软岸边水体 | [ ] 通过 |
| **T2** | **共享屏幕阴影图（Screen-Space PCSS + GTAO）** | 点击 **「共享屏幕阴影图」** 视效模式，再切回 **「FT_PBR 实景」** 绕广场旋转 | `FT-VM`、`FT-Instance`、`FT-StaticBatch`、`FT-SingleObject` 全部写入同一 32-bit Reversed-Z 深度，屏幕阴影图上**四轨轮廓清晰完整、无缝接收柔和软影与接触阴影** | [ ] 通过 |
| **T3** | **FT-Instance 50,000 实例 GPU-Driven Indirect** | 勾选/取消 `FT-Instance (50K)` 并用 WASD 环绕盆地飞行 | ① 50,000 根 3D 岩柱/晶体由 WebGPU Compute 1 次 Dispatch 完成 Frustum + Hi-Z + 3 级 LOD 剔除，仅 **3 次 `drawIndexedIndirect`**，0 CPU 矩阵回传；② FPS 保持高帧顺畅无主线程卡顿 | [ ] 通过 |
| **T4** | **FT-StaticBatch 跨材质 1-DC + 动态隐藏 + 惰性压缩** | 观察 HUD 中 `FT-StaticBatch (跨材质)` 数值，连续点击 3~5 次 **「💥 随机炸毁 18 栋静态建筑」**，再点 **「↺ 恢复全部建筑」** | ① 320 栋含 6 种不同材质（钢/木/砂岩/工程漆/黄金/晶体）的建筑按 64m 分块合并，每块仅 **1 DC**（无需按材质拆 6 DC）；② 炸毁瞬间建筑立刻消失且 0 重建卡顿；③ 当隐藏比例超过 30% 时自动触发**惰性索引压缩**（HUD 显示 `压缩 N 次`），`drawRange` 缩减省 GPU 顶点着色；④ 点击恢复后全部无缝重现 | [ ] 通过 |
| **T5** | **8×8 半球八面体 64 视角 3D Impostor（90° 高空不拍扁）** | 点击 **「90° 天顶俯视 (验3D Impostor)」**，把 `Impostor 切换距离` 滑块拉到 `120m~180m` 并略微左右平移/偏航 | 远处外环要塞塔从 90° 正上方看**呈现完整的同心屋顶三维剪影与顶面法线光照**，彻底告别旧版单面垂直广告牌“高空压成扁纸片”的穿帮现象；平移视角时八面体邻格平滑插值无突跳 | [ ] 通过 |
| **T6** | **CSM 动静分离缓存（Stationary CSM Cache）** | 保持相机静止 2 秒观察 HUD `CSM 动静缓存命中率`；再关闭/开启 `CSM 动静分离缓存` 对比 GPU 耗时 | ① 相机与太阳静止时，未跨越 4×Texel 对齐格的级联跳过重复光栅化，命中率快速升至 **60%~95%+**；② 移动相机跨越对齐格时无缝重绘阴影，无阴影卡死或滞后 | [ ] 通过 |
| **T7** | **四轨独立开关与 F 键聚焦 + 右上角单行 Gizmo** | 逐个勾选/取消 4 个轨道开关；按 `F` 键或点右上角单行 Gizmo 控件的 `聚焦 (F)` | 任意单轨可独立开关排障；按 `F` 丝滑聚焦广场中心；右上角单行 Gizmo 不遮挡视口且 0 掉帧 | [ ] 通过 |

---

## 二、L0 底层工业级内核与既有主力页面回归验收

| 序号 | 验收项 | 验证入口 / 模块路径 | 预期现象与达标标准 | 实测结论（待填） |
| :---: | :--- | :--- | :--- | :---: |
| **T8** | **Single-Source `FT_PBR`（WGSL / GLSL / CPU 数学零分叉）** | [`foundation/pbr-core/FtPbrCoreMath.js`](../foundation/pbr-core/FtPbrCoreMath.js) & [`FtMaterialSchema.js`](../foundation/pbr-core/FtMaterialSchema.js) | 单测实证 WebGPU (`WGSL`) 与 WebGL2 (`GLSL300`) 共用同一份 `FT_PBR_CONSTANTS` / GGX / Smith / Schlick / CharlieD / ThinFilm / 3-Layer 4S / Tokuyoshi Specular AA 方程与 64B 材质表 | [ ] 通过 |
| **T9** | **ECS / SoA 量化顶点编码（4× 显存与带宽压缩）** | [`foundation/virtual-mesh/VmVertexSoaCodec.js`](../foundation/virtual-mesh/VmVertexSoaCodec.js) & `v1000` HUD | HUD 显示 `12B/顶 (4.0× 省存)`；16-bit Cluster AABB 定点位置误差 `< 0.2mm`，8×8 八面体法线误差 `< 0.8°`，f16 UV 无损往返 | [ ] 通过 |
| **T10** | **8×8 Tile 多材质分类分桶（Material Binning）** | [`foundation/virtual-mesh/WebGpuTileMaterialBinner.js`](../foundation/virtual-mesh/WebGpuTileMaterialBinner.js) | Compute 着色器将 8×8 Tile 按 `FT_PBR` 5 类着色模型分桶并生成 `dispatchWorkgroupsIndirect` 队列，严格 uniform `workgroupBarrier` + `<= 8` Storage Buffer | [ ] 通过 |
| **T11** | **KTX2 硬件压缩直传容器解析（省 75% 贴图显存）** | [`foundation/virtual-mesh/VirtualMeshPbrTextureArrayBuilder.js`](../foundation/virtual-mesh/VirtualMeshPbrTextureArrayBuilder.js) & `ft-pbr-ktx2-demo.html` | 支持 `BC7` / `ASTC 4×4` 硬件块直传 `texture_2d_array`，2K×8 层三套贴图显存直降 **4.0× (-75%)**，无扩展自动回退 RGBA8 | [ ] 通过 |
| **T12** | **FT-VM 真实高精度扫描台回归（大峡谷 / Lucy / Jackie）** | 全景展示台 `01` → `v0920-real-nanite-scans-lucy-valley-benchmark.html` | ① 大峡谷/Lucy/Jackie 画面正常、0 WebGPU 报错、1080p/1440p 黄金材质无亮块闪烁；② 切到高空视角远景 Impostor 自动升级为 8×8 八面体 3D 版；③ 点击物体显示右上角 3D Gizmo 零掉帧 | [ ] 通过 |
| **T13** | **WebGL2 双轨保底页回归（Instance / StaticBatch / 2-DC）** | `v0960` / `v0970` / `v0910` | 全部页面正常加载、无控制台报错、DrawCall 与 FPS 保持 v0.9.7 基线水准 | [ ] 通过 |

---

## 三、测试问题速记区（下周一实测若发现任何问题请填此处）

1. 现象描述（场景 / 视角 / 分辨率）：
2. 复现步骤 / 截图路径：
3. 期望效果：
