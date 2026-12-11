# FTEngine / `world-overhead-ui`（决策 #39 通用世界空间头顶标牌与迷你三槽条）

零 GC 池化、零外网 CDN、供 `FeiTuGameWorld` 与 `FeiTuGamePrj_rpg` 双项目共用的世界空间头顶 UI 构件。

## 模块清单

- `WorldOverheadAnchorProjector.js`（零 DOM 纯数学模块）：3D 世界坐标 + `headHeightMeters` 投影至 2D 屏幕像素坐标、相机背面剔除、边缘近距夹持、距离淡隐（`fadeStart/fadeEnd`）、防重叠垂直微偏移、`?`/`!` 任务图标映射与迷你 `HP/EN/HT` 三槽条（含 `HT >= 80%` 过热状态判定）。
- `WorldOverheadHudOverlay.js`（零每帧分配 DOM 池化覆层）：预分配固定节点池，支持 **NPC 名牌模式**（名字框 + 黄色 `?` / 绿色 `!`）与 **战斗单位模式**（行动箭头 `▼` + 紧凑 `HP`/`EN`/`HT` 三槽条与过热脉动闪烁）。

## 验证

```powershell
node --test .\tests\CombatActionsAndOverheadUi.test.mjs
```
