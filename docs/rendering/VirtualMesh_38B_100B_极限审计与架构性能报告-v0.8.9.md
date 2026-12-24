# FTEngine v0.8.9.0 VirtualMesh（380 亿 ~ 1000 亿源面）极限动态审计与架构性能报告

> **审计日期**：2026-12-23 ｜ **验收状态**：**✅ 全绿通过（`ENGINE_READY`）**  
> **硬件测试平台**：NVIDIA RTX 5090 · Windows 11 · 真机有头 Chrome（WebGPU Dawn D3D12，绝非无头模式）  
> **实机入口**：`FTEngine/examples/v0840-billion-tri-game-scene-csm-pbr-demo.html`（默认 `107M`，支持 `15M / 107M / 300M / 500M / 1B / 2B / 10B / 38B / 50B / 100B` + HTTP 206 流加载）

---

## 一、全链路技术架构总览（全 Reversed-Z `depth32float`）

1. **离线 / 程序化真 Cluster DAG 烘焙（`.ftvm v2` · Rust 1.95 与纯 JS 100% 同构）**：
   - `VirtualMeshQemSimplifier.js`：强制锁死开放边（`edgeCnt === 1`）与外部组共享边界（无解锁开关），内置严格 **2-流形 Link Condition** 护栏（`commonNeighbors === sharedTris`），杜绝 LOD1/LOD2 折叠产生重面被删打洞；
   - `VirtualMeshDagBuilder.js`：128-Tri 邻接图分簇 + 紧凑 2×2 共享边界评分成组 + Ritter 紧致最小外接球（严格保证 `parentLodSphere ⊇ union(child.selfLodSphere)` 零裂缝不变量），7 级 3km 误差曲线平滑过渡。
2. **三级 GPU-Driven 剔除与混合光栅化**：
   - **Pass -1 (Chunk 级)**：128m~160m 空间块视锥 + Prev-Hi-Z（包围球 `chunkSize * 0.98` 保守包裹四角高塔），95%+ 视野外大陆块 `<0.02ms` 砍掉；
   - **Pass 0 (Instance 级)**：视锥 + Prev-Hi-Z + 独立零碰撞专槽（`nearDyn 65k` / `midDyn 393k` / `Far Impostor 589k`）；保守粗簇快路径仅在 `>900m`（保底 48 簇覆盖全部 LOD4+）与 `>1650m`（保底 24 簇覆盖全部 LOD5+）启用，高空俯视 450m/1100m 彻底零突现；
   - **Pass 1 (Cluster DAG + HW/SW 分流)**：逐簇 `0.75px` 屏幕误差切割 + 视锥 + 法线背锥 + Prev-Hi-Z；保守屏幕直径 `worldRadius * 2 * projScale / max(nearP, dist - worldRadius) <= 18px` 自动分流至 **32-bit Reversed-Z 确定性 Compute 软光栅**（16 簇/WG = **1,048,560 槽**，Top-Left 严格填充 + `atomicMax` 深度 + `atomicMin` 确定性 VisID，满溢自动回落 HW 零丢簇）；
   - **Two-Phase Hi-Z 遮挡恢复**：SW Pass A 先写深度 → 合流 HW+SW 建完整 Reversed-Z 保守 Min-Depth Hi-Z → Phase 2 单簇/整栋恢复（含 `drawParams.y` 越界槽硬门禁）→ SW Pass B 复验最新 `hwDepth` 写 Vis；
   - **CSM & 8×8 Tile PBR Resolve**：3 级联 Texel-Snapped CSM（Power 3/5/9-Tap + 分帧刷新 + 快速转向 `>16°` 全级联即时刷新）→ 8×8 Tile Compute 材质分拣延迟 `FT_PBR`（齐次解析重心 + `safeWSum` 防 NaN + 解析 `ddx/ddy` + 8×256² `Texture2DArray` 全 Mip 链）→ 极远距 Impostor（万向锁安全 `camRight`）→ Linear HDR → ACES/Gamma → Backbuffer Blit。
3. **高刷屏真无锁跑分调度**：
   - 废除高 CPU 空转的 `MessageChannel` 死循环，改为 `onGpuFrameDone` 事件驱动单次宏任务续帧 + **4 帧在途深度**；
   - 在 `VSync OFF` 模式下将 `presentLastFrameToBackbuffer()` 节流至 60Hz，彻底解除 160Hz/240Hz 高刷屏频繁 `ctx.getCurrentTexture()` 触发的 DXGI VBlank 队列枷锁。

---

## 二、本轮偏激动态压测与全链路代码审计根治清单（共 10 项真实缺陷）

| # | 发现来源 | 缺陷描述 | 根治措施 | 复验结果 |
| :---: | --- | --- | --- | :---: |
| 1 | 极限压测 `100B+0.25px+5000m` | SW 软光栅在 524,280 槽处触发 `overflowFlags = 64` 丢簇 | SW 扩容至 **16 簇/WG = 1,048,560 槽** + 满溢自动回落 HW 渲染 | `sw=955,430` / **`overflowFlags=0`** |
| 2 | 代码静态审计 (`SwRaster`) | 近景大簇偶发漏入 SW 或细长 LOD5 三角超 48px 被静默裁掉 | 分流改用保守 `dist - worldRadius`；SW 保护阈值放宽 `48 → 96px` | 0 丢面 |
| 3 | 代码静态审计 (`Impostor`) | 垂直仰俯 `±89°` 万向锁时 `camRight=(0,0,0)` 导致远牌宽缩零 | `camRight` 退化时自动回落 `vp16` 右向量 / `[1,0,0]`；补齐 `lod` 模式远牌热力色 | 88.2° 垂直俯视稳如磐石 |
| 4 | 代码静态审计 (`CSM`) | 仅按相机平移 `>10m` 触发全级联刷新，原地快甩 180° 时 C1/C2 延迟 1~3 帧 | 新增 `dot(camFwd, lastFwd) < 0.96`（`>16°`）即时全级联强制刷新 | 360° 暴力甩头 0 缺阴影 |
| 5 | 代码静态审计 (`VisBuffer`) | Phase 2 溢出可能越界读取 SW 槽；`vPass1/2` 每帧新建 `visTex.createView()` | `visVert` 增加 `drawParams.y = maxVisDraws` 槽位硬门禁；复用缓存 `visView` | 0 越界、0 逐帧 View 分配 |
| 6 | 动态录屏 Video 2 (`1100m`) | 外圈程序化岩石未赋予砂岩材质 `matId=5` + 内圈边缘 38% 人工岩石框，高空见方框色差 | 外圈岩石统一赋值 `matId=5` 砂岩，移除内圈人为砂岩框 | 1100m 俯视 0~10km 色调一体 |
| 7 | 暴力穿地底 & 100B 实测 | QEM 塌陷缺少 2-流形 Link Condition 致平底面/LOD1 打穿小洞；圆柱无底盖 | `VirtualMeshQemSimplifier` 加入严格 Link Condition；`addCylinder` 补全封闭底盖 | 地底/100B 0 破洞、0 闪烁 |
| 8 | 高空俯视实测 | `>450m` 硬截断 32 簇砍掉 LOD2/3 后半簇 + 块球 `0.85×` 略小致高空建筑突现 | 粗簇保守移至 `>900m(48簇)/1650m(24簇)`、块球扩至 `0.98×`、抽稀移至 `>impDist+600m` | 跨 450m 环带 0 突现 |
| 9 | 160Hz 真机实测 | `MessageChannel` 忙等 + HUD `backdrop-filter` + 160Hz `present` 锁死队列在 `114~152 FPS` | 事件驱动泵帧 + 去毛玻璃 + 无锁 60Hz Blit 节流 + 4 帧在途 | 同视角从 `114` 飙升至 **`295~344 FPS`** |
| 10 | LOD 热力图实测 | 随机缩放 `0.72~1.87`（2.6× 错位 177m）+ 球合并膨胀导致 LOD 色带锯齿 | 紧致 2×2 成组 + Ritter 最小球 + 缩放收敛至 `0.88~1.18` | `绿→黄→粉→青→橙→紫` 平顺色带 |
| 11 | 红队 4K 分辨率风暴 (`T1`) | `WGSL_SW_RASTER_CLEAR_COMPUTE` 1D 派发在 `3840×2160` 触发 `129600 > 65535` 整帧 CommandBuffer 报错拒收 | 改为 2D `@workgroup_size(8,8,1)` 派发（原生支持至 16K） | **原生 4K `3840×2160` 38B `9.60ms (~104 FPS)` · `0` 报错** |
| 12 | 红队 7 视图静态抖动 (`T4`) | `meshlet` 模式哈希每帧 `atomicAdd` 动态分配的 `draw.instanceId`，致程序化建筑每帧闪色 (`392 B`) | 改为哈希确定性世界坐标 `(pos.x, pos.z)` + `clusterId` | **全部 7 视图 + 5 阴影模式 `12/12` 严格 `0 B` 零抖动** |
| 13 | 红队大世界漂移审计 | `applyOriginShift` 未同步偏移 `chunks` GPU 缓冲且未重置 `hasPrevVp`，漂移首帧块错位/Hi-Z 误剔 | 补齐 `chunkCull.applyOriginShift(sx,sy,sz)` 并重置 `hasPrevVp=false` | 漂移零误剔、零错位 |

---

## 三、RTX 5090 同口径真机实测与 3 条动态录屏验真

### 1. 同口径多分辨率实测（`380 亿源面 · 广告牌 3000m · HUD 展开 · 0 溢出 · P2 补 0`）

| 窗口分辨率 & 机位 | 实测真实完成 FPS | GPU 硅片耗时 (`≈理论FPS`) | 实际渲染面数 (`HW+SW`) | 连续帧抖动 |
| --- | :---: | :---: | :---: | :---: |
| **`1280×720`（地平线广场）** | **`404.2 – 407.9 FPS`** | `1.83 – 2.59 ms` (`≈398–413 FPS`) | `10.74M` (`HW 25.6k / SW 137.1k`) | `0 B` (`eq=true`) |
| **`1920×1080`（1080P 地平线）** | **`298.0 FPS`** | `3.24 ms` (`≈308 FPS`) | `16.05M` (`HW 56.6k / SW 175.0k`) | `0 B` |
| **`2165×1130`（20° 平视角 / 地底 / 高空）** | **`297 – 344 – 678 FPS`** | `1.50 – 2.99 ms` (`≈335–666 FPS`) | `5.89M – 18.93M` | `0 B` |
| **`2542×1266`（2.5K 大窗）** | **`242.2 – 244.8 FPS`** | `3.36 – 4.09 ms` (`≈244–298 FPS`) | `19.92M` (`HW 81.8k / SW 196.8k`) | `0 B` |

### 2. 偏激动态压测录屏（`FTEngine/tmp/v0900-audit-videos/`，100% 真机 Chrome 录制 + 逐帧目检）

| 录屏 / 压测项 | 压测工况 | `overflowFlags` | `avg / max GPU ms` | 关键验证结果 |
| --- | --- | :---: | :---: | --- |
| `01-whippan-interior-dive.mp4` | `38B` 360° 暴力甩头 + 穿墙钻入建筑内部再穿出 | `0` | `2.54 / 5.46 ms` | 0 黑洞、0 穿帮、0 报错 |
| `02-underground-to-zenith-gimbal.mp4` | `38B` `-22m` 地底仰视 → 破土 → `1100m` `88.2°` 万向锁直俯 → 俯冲 | `0` | `3.23 / 6.40 ms` | 全封底 0 破洞、万向锁稳定、内外圈色调一致 |
| `03-100b-lowsun-lod-csm.mp4` | **`100B`** `10°→38°` 极低太阳角平移 + 切 `lit / lod / csm` | `0` | `5.49 / 7.67 ms` | 阴影稳固、LOD/CSM 色带平顺、0 闪烁 |
| 极限参数 6 项角点 | `100B + err=0.25px + imp=5000m` / `imp=500m` / `Hi-Z 关开` / `PCF9` / `Fog` / `1.8MB 极紧流式池` / 4 轮重载 | **全部 `0`** | `2.42 – 11.97 ms` | `955,430` SW 簇 0 溢出、`48/148` 页 2 次 LRU 零抖动、`deviceLost=false` |

---

## 四、原生 4K (`3840×2160`) 瘦身 + `FT-TSR` 时域超分 + `FT-FrameGen ×2` 实测战报（`380 亿面 · 广告牌 3000m`）

| 4K 渲染方案 | 内部渲染 → 4K 输出 | 真实渲染 FPS | **最终输出 FPS** | GPU 硅片耗时 (`resolveMs`) | `overflowFlags` |
| --- | :---: | :---: | :---: | :---: | :---: |
| 原生 4K（Hi-Z 瘦身前） | `3840×2160 → 3840×2160` | `97.8 FPS` | `97.8 FPS` | `9.64 ms` (`0.29ms`) | `0` |
| **原生 4K（Hi-Z 1024×512 + 跳冗余二遍）** | `3840×2160 → 3840×2160` | **`105.3 – 108.3 FPS`** | **`108.3 FPS`** | `8.62 – 8.90 ms` (`0.25ms`) | `0` |
| **`FT-TSR Quality (67%)`** | `2573×1447 → 3840×2160` | **`114.1 FPS`** | **`114.1 FPS`** | `7.32 ms` (`0.24ms`) | `0` |
| **`FT-TSR Balanced (58%)`** | `2227×1253 → 3840×2160` | **`123.0 – 128.5 FPS`** | **`128.5 FPS`** | **`5.53 ms`** (`0.20ms`) | `0` |
| **`FT-TSR Performance (50% · 1080p→4K)`** | `1920×1080 → 3840×2160` | **`150.5 FPS`** | **`150.5 FPS`** | `6.06 ms` (`0.17ms`) | `0` |
| **`FT-TSR Quality + FT-FrameGen (×2)`** | `2573×1447 → 3840×2160` | `113.3 FPS` | **`226.7 FPS (×2)`** | `7.84 ms` | `0` |
| **`FT-TSR Performance + FT-FrameGen (×2)`** | `1920×1080 → 3840×2160` | `131.5 – 136.3 FPS` | **`263.0 – 272.6 FPS (×2)`** | **`5.00 ms`** (`≈200 FPS` 真实算力) | `0` |

- 动态平移验真录屏（`FT-TSR Quality + FrameGen ×2`，零拖影零重影、UI 独立在 Gamma 空间零伪影）：`FTEngine/tmp/v0900-4k-tsr/04-tsr-quality-framegen-pan.mp4`。

---

## 五、自动化门禁结果
- **FTCommonTools**：`269/269` 单测全绿（含 `VirtualMesh.test.mjs` 13/13 + `ModuleSizeGuard.test.mjs` 全量行数门禁 PASS）。
- **FTEngine**：`npm run audit:shaders`（GLSL `130/130` + link `39/39` + WGSL `94/94` 原生编译 PASS）+ `tests/V0800FtNaniteRustDagVisBuffer.test.mjs` `4/4 PASS`。

---

## 六、真实外部高精度扫描烤机报告（`v0.9.2.0` · `threejs-nanites` Lucy 森林 & UE5 风格摄影测量大峡谷）

为验证 FT VirtualMesh 在**非合成、真实复杂激光扫描与摄影测量资产**上的极限抗压能力，引入 7 套外部公开高精度模型（总计 **1,717,928 独有源三角面**，全部经 Rust 1.95 原生 18 级 Cluster DAG 离线烘焙至 `.ftvm`，0 合成几何体）：
- **Stanford 真实激光扫描（`threejs-nanites` 同款）**：`stanford_lucy`（99,970 面 · 14 级 DAG → 1 根簇 43 面）、`stanford_dragon`（249,882 面）、`stanford_armadillo`（99,976 面 → 1 根簇 45 面）、`stanford_buddha`（98,601 面 → 1 根簇 30 面）。
- **Poly Haven CC0 摄影测量扫描（UE5 *Valley of the Ancient* 级）**：`ph_coast_rocks`（679,936 面 · 17 级 DAG → 1 根簇 52 面）、`ph_coastal_cliff`（461,824 面 · 17 级 DAG → 1 根簇 32 面）、`ph_gothic_statue`（27,739 面 → 1 根簇 47 面）。

### 6.1 真实扫描烤机暴露并即刻根治的 4 项引擎级隐患
1. **Rust Baker `lod_level < 10` 硬上限导致 68 万面摄影测量岩壁无法收敛至 1 根簇** → 升级 `baker-rs/src/dag.rs` 至 **18 级 DAG**，68 万面岩壁彻底收敛至 `1` 根簇（52 面），可支撑千万面单模型。
2. **4K 满溢时 `drawArgs.instanceCount` 未钳制导致越界发射 470 万次空 Indirect Draw** → `VirtualMeshWgslShaders.js` 补齐 Phase1 / Phase2 / SW 队列的无锁 `atomicLoad` 预判 + `atomicMin` 硬钳制，4K 38B 原生帧率由 `14.8 FPS` 飙升至 **`32.5 FPS`（+120%）** 且 `overflow: 0`。
3. **程序化大陆 Chunk 忽略资产包围球尺寸，将 38m 摄影测量绝壁每 8m 重叠穿插产生 10× 过绘** → `WebGpuVirtualMeshChunkCull.js` 新增基于 `cellS / rootSphere.w` 的自适应比例归一化 + 同时兼容 `{ x,y,z,rotY }` 与 `{ position,rotationY }` 实例输入格式。
4. **远距高模平扫前 60%~75% 细簇 + 旧 900m 截断误读 Rust 升序 DAG 的 LOD0** → 利用 `VmMeshMeta.clusterRange.w` 零显存预编码保守 `LOD0..2` 前缀快跳表 `(skipCnt<<16 | maxErrRatioU16)`，数学保证 0 视觉偏差下跳过无效细簇。

### 6.2 真实有头 Chrome（WebGPU）压测实测数据（8 叉 Cluster-Group BVH 上线前后对比 · 全项 `errors = 0`、`overflow = 0`、40 步混沌烤机 100% 通过）
演示入口：`FTEngine/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html`（已置顶接入全景展示台 `showcase.html`，双击 `启动_FTEngine全景展示台_解除60FPS锁.bat` 一键直达）

| 真实扫描烤机场景 | 渲染 → 输出分辨率 | 源三角面 | 可见实例 / HW / SW / 广告牌 | 上屏三角面 | 优化前 FPS | **8叉 BVH 实测 FPS** | 提速 / 帧生成输出 |
|---|---|---:|---|---:|---:|---:|---|
| **UE5 摄影测量大峡谷（7套真扫描 · 眼平）** | `1584×764` 原生 | **38B** | `27,950` / `75.1K` / `397.0K` / `15.8K` | `24.55M` | `69.9 FPS` | **112.3 FPS** (`8.90ms`) | **+60.7%**（逐簇 100% 一致） |
| **UE5 摄影测量大峡谷 · 4K 原生** | `3840×2160` 原生 | **38B** | `25,762` / `1.01M` / `1.05M` / `14.4K` | `115.4M` | `31.8 FPS` | **36.6 FPS** (`27.32ms`) | **+15.1%** |
| **UE5 摄影测量大峡谷 · 4K TSR Quality + FG ×2** | `2573×1447 → 3840×2160` | **38B** | `27,038` / `177.2K` / `854.3K` / `15.5K` | `54.55M` | `34.9→69.8` | **37.6 FPS** | **输出 75.2 FPS** |
| **Lucy 森林（眼平 · 对标 `threejs-nanites`）** | `1584×764` 原生 | **38B** | `74,777` / `12.7K` / `193.8K` / `70.0K` | `10.67M` | `202.0 FPS` | **258.6 FPS** (`3.87ms`) | **+28.0%**（逐簇 100% 一致） |
| **Lucy 森林（450m 俯瞰 · 对标 `threejs-nanites`）** | `1584×764` 原生 | **38B** | `21,377` / `1.3K` / `198.4K` / `17.7K` | `10.09M` | `307.7 FPS` | **395.0 FPS** (`2.53ms`) | **+28.4%**（逐簇 100% 一致） |
| **Lucy 森林 100B · 4K TSR Perf + FG ×2** | `1920×1080 → 3840×2160` | **100B** | `157,714` / `48.8K` / `339.3K` / `151.6K` | `18.81M` | `87.8→175.6` | **109.8 FPS** (`9.11ms`) | **输出 219.7 FPS (+25.1%)** |
