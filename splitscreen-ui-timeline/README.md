# FTEngine / `splitscreen-ui-timeline`（W6）

零依赖、纯逻辑可单测的本地 2P 同屏双视口管理器、分层 UI 焦点栈与确定性动作帧时间轴构件（直供 `FeiTuGameWorld v0.3` 本地 2P 同屏、魂系斩击/翻滚判定窗与序章分镜）。

## 模块清单

- `SplitScreenViewportManager.js`：支持单屏（`SINGLE`）、左右 50% 分屏（`HORIZONTAL`）、上下 50% 分屏（`VERTICAL`）与 `AUTO` 自适应切屏；输出严格不越界、像素整数对齐且零缝隙的 `{ x, y, width, height, aspect }`、DOM 安全区及归一化 `viewportBounds`（直接对接 `OpticsSpotterRig.setViewportBounds`），内置 Three.js `setViewport/setScissor` 双相机安全渲染包装器。
- `LayeredUiFocusStack.js`：五级优先级焦点栈（`hud < dialogue < modal < pause < cutscene`），推入自动记忆下层聚焦项、弹出无损复焦、模态严格防输入穿透，原生支持 `p1 / p2` 独立面板槽位互不抢焦与 `global` 全局暂停覆盖。
- `ActionTimeline.js`：确定性动作判定窗与过场时间轴（`startup` / `activeHitbox` / `recovery` / `cancelWindow` / `iFrame` / `vfxEvent` / `sfxEvent` / `cameraCue`），支持倍速、精准顿帧 `hitstop`（冻结并在结束后接续残余 `dt`）、精确回溯 `seek` 及基于 `cancelWindow` 的连招/翻滚取消播放器 `createActionTimelinePlayer`。

## 验收与示例

```powershell
# 运行单测
node --test .\splitscreen-ui-timeline\tests\SplitScreenUiTimeline.test.mjs

# 启动零构建 WebGL2 双视口实机验证页
node .\examples\dev-server.mjs
# 访问：http://127.0.0.1:4181/examples/splitscreen-ui-timeline-demo.html
```
