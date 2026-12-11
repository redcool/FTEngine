# FTEngine/ft-pbr — FT_PBR 双轨材质核心与本地 KTX2 运行期解码 / Mip 流式（Phase B）

100% 专注运行期引擎内核（零外网 CDN、零盘符硬编码、WebGL2 + WebGPU 双轨同源），与离线 `FTCommonTools/ktx2-pipeline/` 正交解耦协同。

## 模块组成

| 文件 | 职责 | 核心规格 |
| :--- | :--- | :--- |
| `FtPbrShaderCore.js` | 双轨（GLSL 300 es + WGSL）统一着色核心与 CPU 数学参考 | 锁死 6 套 Uber-Shader 族防变体爆炸；`MinimalistCookTorrance` ↔ `GGX+Smith` 双档高光；3 态 PBR（标准 / `D_GGXAnisoNoPI` / 修正参数顺序 `CharlieD(roughness, ndoth)`）；能量守恒改良 `ThinFilm`；线性法线 XY 重建 Z；桥接四参废土做旧、`AnimTexture` 与 `BoxRender`/WBOIT |
| `MaterialTableBuffer.js` | 零 GC 全局材质数据表 | 固定 **64B/材质**（16B 对齐 `4×vec4`），适配 WebGPU `StorageBuffer` 与 WebGL2 `RGBA32F` DataTexture/UBO，支持增量脏区上传与 `dispose()` 回收 |
| `Ktx2RuntimeTranscoder.js` | 本地 KTX2 容器解析与三轨运行期转码 | 校验标准 12B KTX2 魔数、Header、Level Index、DFD 与 KVD（读取 `ft_profile` / `ft_channel_layout`）；三轨目标格式：PC/SteamDeck **BC7/BC5**、移动/Mac **ASTC 4×4/ETC2**、无扩展 **RGBA8 纯 JS 无损兜底**；支持本地 Worker Transferable 零拷贝转码 |
| `TextureArrayAndMipStreamer.js` | 三档 `Texture2DArray` + 独立 2K 槽位 + Mip 流式 | 公共材质按 `512 / 1024 / 2048` 分档入数组不打断合批；主角/Boss 独立 2K 直绑；距离驱动 Mip 升降级 + `softBudgetBytes` / `hardBudgetBytes` 显存硬预算 LRU 回收，2K PBR 压缩显存降幅 **`75.0%`（`>= 70%`）** |
