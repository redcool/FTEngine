# FTEngine / `sky-environment`

大世界渲染增强 Phase G 独立运行期环境渲染构件（零 DOM、零开发态编辑器依赖、WebGL2 保底 + WebGPU WGSL 同源双轨）。

## Phase G1 能力清单（`v0.0.1.27`）

- **`ProceduralSkyAndClouds.js`**：
  - 顶点级 Rayleigh + Mie 大气散射（PC 双步手动展开 `high_dual_sample` 与移动端极省算力 `mobile_single_step` 双档切换）；
  - 片元级地平线平滑混合 + HG 相位太阳光晕盘（`+lightDir`）与夜间对向月亮盘（`-lightDir`）；
  - **1-Tap 3D 远景云**：采纳实测天际线黄金穹顶投影参数 `localPos / (max(localPos.y, 0.032) + 0.06)`，仅 1 次 3D 纹理采样即可直达天际线且弱重复，采用能量受控 `lerp` + 柔和前向银边防过曝；
  - 纯 JS 确定性生成可无缝平铺 3D Perlin-Worley 云噪声（移动 `32³ = 128 KB` / PC `64³ = 1 MB`，`RGBA8`），缓存复用且 `dispose()` 归零；
  - 原生三系统联动：`DayTimeSystem`（兼容 `*.daytime.json` 可选 `skyAndClouds` 字段）、`WeatherSystem`（风向漂移 + 云量/云底暗色切换）与 `SphereFogSystem`（实时回灌 `horizonColor` 消除天际线色差断层）。
