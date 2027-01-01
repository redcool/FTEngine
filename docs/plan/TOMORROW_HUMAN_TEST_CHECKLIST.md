# 人类主理人明日（2027-01-02）公司实机测试核对清单（`FTEngine v0.30.0.0 → v0.37.0.0`）

> **生成时间**：2027-01-01 ｜ **适用版本**：`FTEngine v0.34.0.0` / `v0.35.0.0` / `v0.36.0.0` 已封版 → **`v0.37.0.0`**（决策 #188：**历史性达成全仓 `audit:three === 0/0` 100% 跨框架解耦 [`12→6→0`]** + 全仓 `0` 空 `catch` + 15 轴刚体完整 SAT + Batch A/B/C 胖文件瘦身收官 + `FtEditorV034SystemsDockKit <= 230L`）  
> **适用对象**：人类主理人 `gamebox1` 明日到公司集中烤机与体验验收  
> **推荐一键入口**：
> - 引擎全景展示台（推荐先用此入口）：`FTEngine/启动_FTEngine全景展示台.bat`（或解除 60FPS 锁版烤机）
> - 离线官方帮助文档（无需启动服务，双击直开）：`FTEngine/tmp/help-docs/index.html`（或运行 `npm --prefix FTEngine run docs:build` 刷新至 `v0.37.0.0`）
> - `FeiTuCart` 独立试玩入口（Wave 14 沙海狂风峡谷）：`FeiTuCart/startGame.bat`

---

## 一、核心必测清单（按优先级排序，预计全套体验 25~35 分钟）

| 序号 | 所属模块 | 入口路径 / 展示台定位 | 建议重点测试动作 | 预期通过表现（可随时批注打回） |
| :-: | :--- | :--- | :--- | :--- |
| **01** | **全景展示台极简界面与主题** | 全景展示台首页（`showcase.html`） | ① 点左侧悬浮 `<< / >>` 收起列表；<br>② 切换底部 3 套主题（`玄墨天青` 默认 / `青岚素墨` / `经典暗蓝`）；<br>③ 确认游戏区顶部**无 40px 黑带**，右下角点 `？ 帮助` | 列表收起即近 100% 满屏游戏场景；三主题 0ms 跨 iframe 同步且刷新不丢；顶部 0 黑带、按钮 0 重叠 |
| **02** | **`v0920` 光照 / 阴影 / 天空 / 雾效** | 域 01 · `FT-VM 扫描峡谷`（`v0920`） | ① 检查顶部 `FT` 菜单（点 `FT → 场景 → 新建物体 ▸` 试建 Cube/Sphere 等，且菜单不被侧栏遮挡）；<br>② 开右侧 **层次大纲**，尝试折叠父节点、禁用父节点观察整行纯灰度与灯光熄灭；<br>③ 选中物体看 **纯净 Inspector**（无「场景对象快速选择」，支持无上限数值与 `↺` 复原默认）；<br>④ 切 **4 平行光全阴影 / 指定主太阳**、切 **`Adaptive Atlas ↔ UE5 VSM 16K²`** 与 **VSM 页表可视化**、切 **雾效 `Off / SphereFog / Froxel 3D`**、看日落地平线亮度；<br>⑤ 点右上 **视角小组件收缩图标** 与 **`Gizmos \| ▾` 设置面板** | ① 禁用平行光/删完后诚实暗夜；② 点光平移阴影丝滑不突变；③ 雾效 `Off` 真正无雾、`Froxel` 真可见；④ 地平线无刺眼纯白激光线；⑤ 视角球可收成 `28×28` 小胶囊，Gizmos 透明度/显隐/原色实时生效 |
| **03** | **`v1100` `FTEditor 3.0` 旗舰工作台 + 四浮窗零遮挡与拉宽重排** *(#185~#188 全迁 `backend-adapter`)* | 域 05 · `FTEditor 3.0 旗舰工作台`（`v1100`） | ① 点顶栏 **`试玩 (Play)` → 拖动/删改物体 → 点 `停止 (Stop)`** 验 PIE 无损回滚（`V1100WorkbenchRuntime` 已迁 `backend-adapter` 0 裸 Three）；<br>② 打开 **`Timeline`** 拖朱砂播放头、试拖 Clip 左右边缘修剪；打开 **`Prefab` 隔离舞台** 改值看天青覆写条并点 Apply/Revert；<br>③ **重点测 #185~#188 四大系统面板（`FtEditorV034SystemsDockKit <= 230L`）**：点顶栏 **`系统`** 抽屉，**依次同时展开全部 4 个浮窗**（水体物理与步进器 / 粒子物理 4 态调试 / 四端输入与 Agent 试玩 / UE 房间服网络诊断），确认与中央视口顶部 `Mode: Edit / W 平移` 胶囊、顶栏 `FT` 菜单、底部事务日志严格 **`0 px²` 零遮挡**；拖拽右下角拉宽面板并调用重排验证 `reflowStaggeredWindows` 动态换列不重叠；点击任一面板验自动置顶聚焦；点窗头 `[↺]` 验复原安全区；<br>④ 按 `Ctrl+Space` 看 **`Content Drawer` 6 类缩略图**，点 `FT → 文件 → 发布` 验点空白不误关；切换 3 套主题验证全部浮窗 `0ms` 同步 | 所有面板统一 `32px` 宋韵窗头 `[▾][↺][×]`（0 旧深蓝、0 Emoji）；`1440×810` 四大系统浮窗四列错位展开、拉宽动态重排仍严格 `0 px²` 重叠；顶栏 `0px` 溢出；PIE 停止 100% 原样还原；全操作 0 控制台报错 |
| **04** | **`v1170` 14 域全栈示范台 & 双后端像素级 SSIM 校准** *(#185/#186 升级)* | 域 01 首推 · `v1170 全栈示范台` | ① 点顶栏 **`WebGPU \| WebGL2`** 切换同场景对照，切 3 组预设机位，重点目测 **Gamma 2.2 反照率校准（`GFX-06`）** 后双端明暗与饱和度是否一致；<br>② 点 **`试玩`** 观察 KCC/AI 警戒/3D 血条与暴击飘字，点 **`停止回滚`**；<br>③ 点 **`火焰图`** 导出 Chrome Trace JSON；<br>④ 展开 `Timeline` 确认与底部控制条 `0` 重叠 | 双后端明暗色彩自然对齐（无偏灰/偏暗差），一致性标记 `EQUIV` + `FtParityImageDiff` 像素级 SSIM 达标；500 血条批绘流畅；PIE 回滚完整 |
| **05** | **`v1120` `FTWater 2.2` 水面交互与水体物理** *(#182/#187 跨后端迁移)* | 域 02 · `FTWater 2.2`（`v1120`） | ① 观察单 Mesh Cube 切块水体与 Crest 级联 FFT / 持久白沫 / FlowMap 水流（`静海 / 急流 / 漩涡`）；<br>② 切换 **KTX2 压缩烘焙轨** 并调节 **`TilingOffset`** 平铺密度观察小图锐度；<br>③ 观察浮标/木箱/小船的 **浮力、阻力与水流推力** 以及入水涟漪水花，分别切换 **「水面交互开关」** 与 **「水面物理开关」**（#187 已迁至 `backend-adapter` 零回归） | 水体接缝 `0` 缝；浮标/小船随浪自然起伏且顺水流漂移、不翻滚发散；交互/物理两开关关闭后立即静默生效、打开立刻恢复 |
| **06** | **`v1130` `FT-SRPBatcher` / `v1140` 远端调试 / `v1150` 流式加载** *(#187 全迁 `backend-adapter`)* | 域 03 `v1130` / `v1150` + 域 05 `v1140` | ① 在 `v1130` 对比传统渲染 vs `FT-SRPBatcher` 帧率与 BindGroup 计数；<br>② 打开 `v1140` 验证 3D 目标设备视口旋转、远程调试探针在线与点击物体高亮（`FtShowcaseObjectPicker`）；<br>③ 打开 `v1150` 点选 `高速前飞 + 180° 急转` 与 `IDB 二次冷启动` 验证 64 VM 簇 1.5ms 分帧流畅无卡顿 | 三大旗舰示例全迁 `backend-adapter` 零渲染/交互回归；`SRPBatcher` 稳态 `0` 逐物 BindGroup；`v1150` 64 簇流畅不冻屏 |
| **07** | **物理 5/5 + 15 轴刚体 SAT（双端粒子/导弹/绳索/预破碎/10 层堆叠）+ UE 房间服 WS 分片** *(#182~#188 全齐)* | `v1100` `系统` 抽屉对应面板 + `FTEngine/tmp/d182~d188-verify/` 录屏 + `npm run test:unit` | ① 在 `水体物理与步进器` / `粒子物理 4 态调试` 面板热切 **`WebGPU Compute (默认) ↔ CPU WorkerJobSystem`**；<br>② 复核 **5/5 物理全谱系 + #188 15 轴 SAT**：`FtBallisticsAndMissilePhysics`（3D PN 制导导弹 + 200m/s CCD）、`JointConstraints` 关节-粒子桥、`FtRopeAndCableSystem`（XPBD 绳索绞盘）、`FtDestructibleFracturePhysics`（预破碎碎片休眠烘焙）、`FtRigidBodyStackingSolver`（10 层刚体高塔 180 帧稳叠休眠 + 撞击坍塌 + `attachRapierBackend` 热插拔桥）与 **#188 `FtRigidContactManifold` 完整 15 轴 SAT（6 面 + 9 棱边 45° 精确碰撞）**；<br>③ 在 `四端输入与 Agent 试玩` 点脚本试玩并按键验人类接管；在 `UE 房间服网络诊断` 复核 NetRole / Delta 省流 / RPC 及 RFC 6455 WS 多帧分片重组 | 物理 5/5 + 15 轴 SAT 全部闭环 0 NaN；10 层高塔 180 帧稳叠不抖动、45° 棱边精确反弹；计算后端热切误差 `< 1e-4`；WS 大包分片重组 0 丢字节；Agent 按键即接管 |
| **08** | **全仓 `audit:three = 0/0` 清零 + 全仓 `0` 空 `catch` + Batch A/B/C 瘦身收官 + 离线帮助文档** *(#185~#188 大收敛)* | `FTEngine/tmp/help-docs/index.html` + `v1160` 多相机栈 + `v1110` 暗黑切片 + `FTEngine/docs/plan/` | ① 双击 `file://` 直开离线帮助文档站，测试左导航、`Ctrl+K` 全文搜索与宋韵三主题；<br>② 体验刚迁入 `backend-adapter` 的最后三座示范台 **`v1100` / `v1160`（1~4 键切 4 相机模式） / `v1110` 暗黑切片**，确认 0 画面/交互回归；<br>③ 审阅 [AUDIT_2027_GRAPHICS_OPTIMIZATION.md](./AUDIT_2027_GRAPHICS_OPTIMIZATION.md) 与 [AUDIT_2027_SYSTEMS_OPTIMIZATION.md](./AUDIT_2027_SYSTEMS_OPTIMIZATION.md) 全部 Batch A/B/C 瘦身清单；可选执行 `npm --prefix FTEngine run audit:three` 与 `docs:check` 核验全仓裸 `THREE.*` 已从 **`12→6→0` 历史性清零（`0 files / 0 bareImports / 0 globalRefs`）** 且全仓 `0` 空 `catch` | 离线文档零服务秒开、搜索精准、0 断链；`audit:three === 0/0`、`docs:check` 0 死链 0 孤儿；`v1100/v1160/v1110` 真机流畅无报错；全仓 Batch A/B/C 胖文件全部收官 |
| **09** | **（可选）`FeiTuCart` Wave 14 新赛道** | `FeiTuCart/startGame.bat` → Track #11《沙海狂风峡谷》 | 试跑 1 圈体验 Houdini 4 通道地形、三层隐性引导（箭头牌/胎痕/远闪光）、4 轮悬架飞坡扬沙与导弹特效（顺便检视是否需要进一步优化斜坡条纹与老模型策略） | 稳定 60FPS、飞坡落地悬架回弹自然、老 10 条赛道 100% 零回归 |

---

## 二、测试时如发现问题，快捷反馈格式建议

您只需发截图 + 简短条目（例如：`v1120：浮力偏大木箱弹太高` 或 `v1100：某面板宽度想再窄 20px`），中台将第一时间按 **Wave 1 根治 + Wave 2 QA 录屏实证** 快速闭环！
