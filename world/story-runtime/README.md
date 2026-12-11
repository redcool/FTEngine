# FTEngine / `story-runtime`（决策 #38 通用配置化剧情引擎）

零 DOM、零外网 CDN、100% Node 可单测的纯 JSON 驱动剧情运行时底座，同时原生兼容 `FeiTuGameWorld`（`bark` 非阻塞边走边演）与 `FeiTuGamePrj_rpg`（`modal` 对话框与分支抉择）。

## 模块清单

- `StorySchemaValidator.js`：`.story.json` Schema v1.0 静态校验器（6 类原子指令 `dialogue`/`actor_move`/`choice`/`cue`/`state`/`wait` + `parallel` 并行轨、`goto` 目标存在性、环路/非法坐标/未声明角色告警）。
- `StoryRunner.js`：纯 JS 确定性状态机解释器（支持 5 类 `trigger`、`parallel` `all`/`lead`、`choice` 分支、`playFromStep(stepIndex)` 任意节点试演、`skip()` 保底提交剩余 `state` 防任务卡死与 `serializeState`/`restoreState` 存档持久化）。
- `StoryWorldAdapter.js`：世界桥接适配器，默认对接 `FTEngine/ai-kit/GridAStarAndFlowField.js` 绕墙寻路，`follow` 跟随在领队抵达后自动收敛防卡死。

## 验证

```powershell
node --test .\tests\StoryRuntimeAndEditor.test.mjs
```
