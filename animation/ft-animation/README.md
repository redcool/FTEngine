# `FTEngine/ft-animation/`

独立运行期通用属性时间轴内核（决策 #46 · `FTEngine v0.0.1.24`）。

- **严格运行期/开发期分离**：置于 `FTEngine/` 顶层，零 DOM、零 `ft-editor/` 依赖；正式构建物理剥离 `ft-editor/**` 后仍 100% 正常播放 `*.anim.json`、未来 Stage 2 `DayTimeAnimation` 昼夜与雷电曲线。
- **模块清单**：
  - `FtAnimationClip.js`：声明式 `*.anim.json` 校验、归一化（`number | vec3 | color | bool` + `step | linear | cubicBezier | hermite` + `events[]`）与 JSON 序列化。
  - `FtAnimationEvaluator.js`：零 GC 确定性采样器（`seek(t)` 误差 `< 1e-5`，播放循环 0 堆对象分配）。
  - `FtAnimationPlayer.js`：播放控制器（`play / pause / stop / seek / setSpeed / setLoopMode` + 跨时间戳事件派发）与通用点号路径绑定器 `createFtAnimationTargetBinder`。
