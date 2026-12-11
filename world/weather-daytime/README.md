# `FTEngine/weather-daytime/`

独立运行期昼夜与雨雪风雷天气内核（决策 #46 · `FTEngine v0.0.1.25`）。

- **严格运行期/开发期物理分离**：置于 `FTEngine/` 顶层，零 DOM、零编辑器依赖；正式发包 `0 KB` 物理剥离 `ft-editor/**` 后，昼夜循环与雨雪风雷天气 100% 照常运行。
- **核心模块**：
  - `DayTimeSystem.js`：多 `*.daytime.json` 预设管理（运行期严格单套激活 + 平滑切换），直接复用 `FTEngine/ft-animation/` 驱动 24h 光影与 `SphereFog`/Mie 参数，内置 6 大时段锚点与 Phase C 静动分离 CSM 太阳角度阈值（未达 `3°` 静态阴影严格 `0 DrawCall`）。
  - `WeatherSystem.js`：雨/雪/风/雷/晴 5 态与确定性转移表，直接联动 `FT_PBR` 湿润压暗降糙、`dot(N, up)` 积雪、全局风场、`LocalInteractiveField2D('Wave')` 雨涟漪、`ft-animation` 雷电曝光曲线，以及纯数据 `gameplayModifiers` 事件总线（绝不硬编码业务战斗公式）。
  - `WeatherDaytimePresets.js`：废土默认昼夜、赤红毒尘昼夜、雷电曝光曲线与废土天气内置纯 JSON 预设及校验器。
