# `FTEngine/terrain-system/`

决策 #44 大世界架构 **Phase F1（`FTEngine v0.0.1.21`）** 开放世界地形底座（WebGL2 / WebGPU 双轨同源、严禁运行期 GPU 回读、100% 离线/运行期边界解耦）。

## 模块组成

1. **`SemanticTerrainGenerator.js`**：4 层非破坏性语义堆栈（Layer 0 宏观原语 `ridge/basin/plateau/slope` + FBM、Layer 1 Stamp 印章、Layer 2 `RoadSpline` 一键 4 联动与 `RiverSpline` 河槽/湿润河岸/带状河面网格/寻路代价、Layer 3 局部精修）确定性合成 16-bit 共享高度场、严格归一化 4 通道权重图（`R+G+B+A === 255`）与 `1-bit` 洞穴挖洞掩码。
2. **`TerrainMaterialSystem.js`**：锁死 glTF 2.0 **`ORM` 通道顺序（`R=AO, G=Roughness, B=Metallic, A=255`）**；提供性能省电档（WebGL2/SteamDeck 默认，`<= 6` 次片元采样、0 Normal/ORM 暗绑）与完整 PBR 档（对接 `terrain-rvt/` 烘焙后片元恒定 `2~3` 次采样）、`--no-commercial` 64²/128² 纯内存程序化兜底、以及不滚基础 Albedo UV 的日式地表草浪/沙浪风纹。
3. **`DeformableHeightField.js`**：双高度图 `finalHeight = baseHeight + heightDelta`（未形变区绑定 `1×1` 全 0 哑纹理零显存）；严格 24 字节 `DeformStamp` 零回读双轨同步（CPU 同帧 `< 0.05ms`，CPU/GPU 误差 `<= 0.005m`）；内建 `resetHeightDelta()`、`registerNoDeformZone()` 安全区禁炸掩码与 WebGL2 无 `R16F` 扩展时的 `RGBA8` 双字节打包兜底；提供全角色参数化涉水减速 `sampleTerrainSurface(x, z)`（覆盖徒步 `1.75m` / 正典外骨骼 `2.2~3.35m` / 钢牙猎犬 `0.95m` / 重型机械 `3.4~4.0m`、`gw_action`/`rpg_tactical` 预设与默认 `deepWaterMode: 'block'`）。
4. **`TerrainMeshletBuilder.js`**（并导出至 `gpu-driven-render/TerrainMeshletPass.js`）：全大世界共享 `< 2KB` 单位补丁模板 + 32 字节实例描述符；静态地形块 AABB 并入 Phase A `StaticFlatBvh`，支持视锥 + `Hi-Z` + `1-bit` 洞穴整块 0 绘制 + 距离连续 `morph` 无接缝；WebGPU `1` 次 `drawIndexedIndirect` / WebGL2 `1` 次 `drawElementsInstanced`（`terrainDrawCalls === 1`），支持 `±100m` 三连漂移 `0.000000m` 与 4 轮显存 `+0/+0`，内置 `.getDiagnostics()` 供 `window.__FT_QA_PROBE__` 挂载。
5. **`WebGl2CdlodTerrainAndVdmShaders.js` & `ThreeCdlodTerrainAndVdmRenderer.js`**（`v0.9.1.0` 纯 WebGL2 / 移动端 2-DC 大世界渲染器）：直连 `@ft/common/ft-instance` 的 `CdlodTerrainQuadtree` 与 `VdmDisplacementCatalog`，以 **总计 2 次 DrawCall（地形 1 DC + 8 类 VDM 自然物 1 DC）** 在纯 WebGL2 上渲染 2km 峡谷地形与上万块岩石/悬挑蘑菇岩/灌木/树冠：
   - 地形 VS 采用 4-Tap `texelFetch` 手动 RG8 16-bit 双线性高度解码（彻底规避移动端硬件线性插值 G 通道回绕毛刺）+ Strugar 逐顶点连续 CDLOD Morph（数学级 0 T-Junction 裂缝）；
   - VDM VS 采样 8 层 `sampler2DArray` 3D 矢量置换单基础球，PS 采样配对对象空间法线图杜绝置换法线穿帮；
   - 真实 Chrome WebGL2（`1583×833`）实测：5K VDM+8×8 达 `1,537.5 FPS (0.65ms, 2 DC)`，20K VDM+8×8 达 `1,024.7 FPS (0.98ms, 2 DC, 1.14M tris)`，50K VDM+16×16 达 `580.5 FPS (1.72ms, 2 DC, 2.93M tris)`，静态帧差分 `0 B`。演示入口：`examples/v0910-webgl2-cdlod-terrain-vdm-demo.html`。
