# FTEngine / `traversal-optics-kit`

跨项目复用的 **攀爬/速降/矮台翻越/精准翻滚无敌帧状态机 + 哨塔望远镜多档光学变焦测距（兼容 `MIL-05` 超视距巨炮）+ 角色输入源统一解耦层** L3 引擎构件（目标版本 `FTEngine v0.0.1.3`），直接支撑 `FeiTuGameWorld v0.2.0.0` 钢骨村 7 动作学习关并同步服务 `FeiTuGamePrj_rpg` 与后续 `v0.3` 四主角/本地 2P 同屏、`v0.4` 联机演进。

## 三大子模块

| 文件 | 职责 | 依赖 |
| --- | --- | --- |
| `LadderClimbAndRollController.js` | 纯逻辑梯子攀爬/速降（`climbByte: 0..255`）、矮台翻越（`Mantle` 先抬升后前推防穿模）与翻滚无敌帧/精准闪避回调（精力返还 + 去重），原生支持 `applyOriginShift` 抗 100m 整格漂移 | 仅引用同包 `ACTION_BITS` |
| `OpticsSpotterRig.js` | `1× / 2.5× / 5×` 多档光学变焦（阻尼 FOV + 灵敏度衰减 + 分屏 `viewportBounds` 裁剪）、罗盘方位/距离/高差/高抛弹道落弹时间估算（`MIL-05`）与抗 100m 漂移 `(worldChunk, localPos)` 标准化标定数据包 | 无（纯 JS 数学） |
| `InputSourceAdapter.js` | 统一 `IControlInput` 抽象（本地键鼠 / 多槽位手柄 / 协战 AI / 远端网络）、16 字节对齐二进制 `InputCommand` 编解码与 `EntityControlRouter`（`0.35s` 切角冷却、1P/2P 防抢控、自动回落协战 AI） | 无（DOM 键盘绑定独立隔离） |

## 5 行快速接入范例（`FeiTuGameWorld v0.2.0.0` / `FeiTuGamePrj_rpg` 通用）

```js
import {
  createEntityControlRouter,
  createLadderClimbAndRollController,
  createManualInputSource,
  createOpticsSpotterRig,
} from '../../FTEngine/traversal-optics-kit/index.js';

const router = createEntityControlRouter();
const manual = createManualInputSource({ slotId: 'player_0' });
const traversal = createLadderClimbAndRollController({ onPerfectDodge: () => refundStamina(10) });
const optics = createOpticsSpotterRig({ zoomLevels: [1, 2.5, 5], chunkSizeMeters: 100 });
// 跨 100m 流式整格原点漂移时同步调用：traversal.applyOriginShift(dx, dz); optics.applyOriginShift(dx, dz);
```

## 验证

```powershell
# 1. 运行本构件 Node 单元测试
node --test .\traversal-optics-kit\tests\TraversalOpticsKit.test.mjs

# 2. 启动零构建 WebGL2 浏览器实机验证页（默认端口 4181）
node .\examples\dev-server.mjs
# 访问 http://127.0.0.1:4181/examples/traversal-optics-demo.html
```
