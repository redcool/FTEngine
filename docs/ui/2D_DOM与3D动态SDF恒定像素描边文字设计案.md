# FT 引擎 UI 文字渲染架构：2D 原生 DOM 池化 + 3D 动态按需 SDF 恒定像素描边文字技术设计案

- **文档编号**：`DESIGN-ENG-UI-TEXT-001`（**v1.1** · 2026-12-12 · 已通过跨角色圆桌 `M-20261212-001` 6/6 全票表决并全量回写 §4.2 第 7 条 6 项硬契约，决策 #55 Phase I-4 立项）
- **归属引擎域**：`FTEngine/ui/`（与既有 `ui/world-overhead-ui/`、`ui/SafeAreaLayoutAdapter.js` 平级解耦，严守 L0→L4 DAG，零静态跨 L2 耦合）
- **设计基线**：`FTEngine v0.1.5.0`（WebGL2 保底 + WebGPU 增强 · 0 商业字体入仓 · 零每帧 GC / 显存 `+0/+0`）

---

## 一、背景与双轨定位（为什么不“一刀切”）

中文游戏（3500~7000 常用字）与纯英文游戏在文字渲染上存在根本差异：
- 若全盘用静态预烘焙中文 SDF 大图替代 2D UI，单套中文字库图集就高达 **16~32 MB 显存** 且首屏加载慢；
- 反之，若 3D 世界内路牌、机甲座舱仪表、满屏 3D 伤害飘字全部靠 DOM 节点或普通 Canvas2D 位图贴图，要么无法融入 3D 深度遮挡/雾效/Bloom，要么拉近镜头直接糊边锯齿。

因此 `FTEngine` 确立清晰的 **「2D DOM + 3D 动态按需 SDF」双轨文字架构**：

| 场景类别 | 渲染路线 | 优势与红线 |
| :--- | :--- | :--- |
| **2D HUD / 对话框 / 背包菜单 / 头顶 NPC 与血条标牌** | **浏览器原生 DOM/CSS 池化**（已有 `WorldOverheadHudOverlay` + `SafeAreaLayoutAdapter`） | 天然支持全量中文字体与任意 DPI 锐利渲染、无障碍可读、独立于 DRS `0.75x` 锁定 `1.0×` CSS、`runtimeDomAllocations === 0` |
| **3D 世界路牌 / 机甲座舱屏幕 / 满屏 3D 伤害飘字 / 扫描标注** | **`ui/SdfTextRenderer.js`（动态按需 SDF 图集 + `InstancedMesh` 1 DrawCall）** | `< 1 MB` 显存通吃中英文、支持 3D 深度遮挡/雾效/HDR Bloom、借鉴 `PowerXXX` `UI-Default`/`TMP` 实现**任意视距恒定屏幕像素描边与刀锋边缘** |

---

## 二、核心技术方案（`ui/SdfTextRenderer.js`）

### 2.1 动态按需字形图集（On-Demand Runtime SDF Atlas · `< 1 MB` 显存 · 圆桌 6 条硬契约）
1. **单张固定上限 `512×512`（`R8` 单通道，仅 `256 KB` VRAM！）动态货架打包图集（Shelf / Grid Atlas）**，增量 `texSubImage2D` 上传前**强制设 `gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)`（或槽宽 4px 对齐）根治 WebGL2 非 4 倍数宽字形斜切撕裂**，永不重建 GPU 纹理（`rtRebuildCount === 0`、4 轮显存 `+0/+0`）；
2. **活跃帧保护 LRU（`frameStamp`）**：仅允许淘汰 `glyph.lastUsedFrame < currentFrame` 的历史字形，严禁同帧淘汰正在渲染的字形导致闪字/错字，满槽时自动走背压降级；
3. 遇到新字符（如 `"暴击"`、`"999"`、`"钢骨村"`）时，离屏 Canvas2D 光栅化单字并执行轻量 **2D 线性时间距离变换（EDT / Felzenszwalb-Huttenlocher `O(W×H)`，单字 `< 0.15ms`，抽离为零 DOM 纯算法子模块供 Node 确定性单测）** 生成归一化 `[0..1]` 距离场（边缘 `0.5`），仅增量 `texSubImage2D` 上传该单字小矩形至图集；
4. 支持项目传入高频中文预热表（默认预热 ASCII `0~9,+,-,%,A~Z` + RPG 40 个高频战斗汉字），并支持全角中文/半角 ASCII 变宽测量与多行居中排版。

### 2.2 借鉴 `PowerXXX` `UI-Default` & `TMP` 的屏幕恒定像素描边着色器（GLSL 300 es + WGSL）
核心片元逻辑（无论 3D 文字距离镜头 `1m` 还是 `50m`、或 `70°` 大掠射角斜看路牌，描边宽度均保持恒定屏幕像素且绝不糊黑）：

```glsl
// 读取动态 SDF 图集（边缘 = 0.5，字内 > 0.5，字外 < 0.5）
float dist = texture(uSdfAtlas, vAtlasUv).r;

// 强制上限钳制 [0.001, 0.25]，防止 70° 大掠射角或 50m 远距下整字糊成黑块
float pxWidth = clamp(fwidth(dist), 0.001, 0.25);

// 1) 主字形平滑抗锯齿（对应 PowerXXX UI-Default 的 smoothstep 锐利边缘改进）
float faceAlpha = smoothstep(0.5 - pxWidth, 0.5 + pxWidth, dist);

// 2) 恒定屏幕像素宽度描边（outlineThreshold 强制下限保底 >= 0.12，防止描边膨胀糊成实心黑框）
float outlineThreshold = max(0.12, 0.5 - uOutlinePixels * pxWidth);
float outlineAlpha = smoothstep(outlineThreshold - pxWidth, outlineThreshold + pxWidth, dist);

// 3) 实例亮度控制（常规白字/路牌默认 emissiveBoost <= 1.0，防误触发 Bloom 糊字）
vec3 finalRgb = mix(uOutlineColor.rgb, vColor.rgb * min(uEmissiveBoost, 1.0), faceAlpha);
float finalAlpha = outlineAlpha * vColor.a;
if (finalAlpha < 0.01) discard;
```

### 2.3 合批提交与大世界联动
- **1 DrawCall 渲染满屏 3D 飘字与路牌**：所有活跃字形片打包进固定上限 `InstancedBufferGeometry`（如 `maxGlyphs = 1024`，单字仅 2 三角形），支持 **Billboard 朝向相机模式**（伤害飘字，`part_aim_closeup` 自动上移 `+0.35m` 不压 `HP/EN/HT`）与 **世界矩阵贴面模式**（废土路牌、机甲座舱屏）；
- **原点漂移、浓雾防泄密 & 失上下文重建**：完整实现 `applyOriginShift(dx, dy, dz)`（`0.000000m` 误差）、接入 `WarFog` 雾内隐藏敌方 3D 标识，并监听 `core/EngineEventBus` `graphics:context_restored` 自动重建动态图集（显存 `+0/+0`）。

---

## 三、验收硬门禁（供 PM 立项评审）

1. **零商业字体依赖**：默认系统无衬线字体离屏生成 SDF，Node 无头环境走纯数学 EDT 可 100% 单测；
2. **显存与合批**：`512×512 R8` 图集仅 `256 KB`，4 轮 1000+ 字符高频刷新 + LRU 复用显存净增严格 **`+0 / +0`**，全屏 300 飘字严格 **`1 DrawCall`**；
3. **恒定像素描边实拍验证**：同一 3D 路牌/飘字在 `2m` 近景与 `30m` 远景下对比截图，文字边缘锐利无锯齿、描边保持恒定屏幕像素宽度且不断裂。
