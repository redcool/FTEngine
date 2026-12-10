# FTEngine / `sky-environment`

大世界渲染增强 Phase G 独立运行期环境渲染构件（零 DOM、零开发态编辑器依赖、WebGL2 保底 + WebGPU WGSL 同源双轨）。

## Phase G1 能力清单（`v0.0.1.27`）
- **`ProceduralSkyAndClouds.js`**：顶点级双档 Rayleigh/Mie 散射 + 太阳/月亮 HG 光盘 + 实测 `max(y, 0.032) + 0.06` 严格 1-Tap 3D 远景云（`32³=128KB` / `64³=1MB` 程序化无缝噪声与防过曝混合）+ `DayTimeSystem` / `WeatherSystem` / `SphereFogSystem` 地平线联动。

## Phase G2 能力清单（`v0.0.1.28`）
- **`SphericalHarmonicsCore.js`**：
  - 精确双精度实球谐基函数常数 `Y0..Y15` 与 Cubemap 逐纹素精确立体角确定性积分（零随机色偏噪点）；
  - 双模式并存：`SH9_Irradiance`（9 系数 = 112B `7×vec4`，预乘 Lambert 核能量守恒零振铃）与 `SH16_Radiance`（16 系数 = 192B `12×vec4`，保留 L0~L3 高频方向细节 + Hanning 抗振铃窗函数）；
  - CPU 端零 GC 多探针线性预混（`blendShProbes`），片元着色器永远仅做 1 次 SH 求值、0 额外纹理槽。
- **`EnvironmentProbeSystem.js`**：
  - 统一 `EnvironmentProbeVolume`（单盒双控 IBL + SH）：场景默认全局探针 + 局部盒接入 `UnifiedSceneSpatialIndex`；
  - 严格 Top-2 局部 IBL 混合 + 剩余权重混回全局兜底（`w0 + w1 + wGlobal === 1.0`），统一标准 `.rgb` 顺序、RGBM/`RGBA16F` 解码与 Box Projection 视差校正；
  - `64²/128²` 分帧天空 PMREM 烘焙（仅昼夜锚点切换触发，太阳静止 0 开销，固定 6 面缓冲复用 4 轮显存 `+0/+0`）；
  - Phase E 室内可读底光保护（`interiorMinAmbientFloor`）与 `±100m` 三连漂移 `0.000000m` 误差。
