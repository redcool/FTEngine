# FTEngine / `box-render`

移植自 Unity `PowerXXX/pbrTemplatePrj/Box/` 的轻 3A 屏幕空间渲染构件，面向 **WebGL2（GLSL 300 es 保底，兼顾 SteamDeck）+ WebGPU（WGSL 双轨预留）**。

## 核心能力

1. **公共底座（3D 盒局部 / 全屏双模式 + `Color + DepthTexture` RT 采集）**
   - 复刻 `FullscreenLib.hlsl` 的 `TransformObjectToNdcHClip`，通过 `fullScreenOn` 与 `screenRange` 在全屏/局部屏幕矩形与 3D 盒光栅化之间无缝切换。
   - 3D 局部模式采用背面剔除（`BackSide`）与关闭深度写入（`depthWrite: false`），确保相机走入光照盒或辐射后效盒内部时画面持续生效、绝不闪烁消失。
2. **`BoxLighting`（轻量化延迟体积光 + 3 档屏幕法线重建）**
   - 支持 `DIRECTIONAL(0)` / `POINT(1)` / `SPOT(2)` 三类光源、Lisyarus 平滑有限半径衰减（盒边界一阶导数归零无硬切）、可选 Light Cookie 贴图与盒内 3D 噪声体积烟雾散射（Beer-Lambert 消光）。
   - **三档屏幕法线模式**：
     - `0` (`DERIVATIVE_DFDX`)：基础 `cross(dFdx(worldPos), dFdy(worldPos))` 保底通道；
     - `1` (`IMPROVED_DEPTH_5TAP`，默认)：移植最新版 `ScreenTextures.hlsl`（参考 Yuwen Wu *Accurate Normal Reconstruction from a Depth Buffer* & Wicked Engine），基于原始硬件深度 `rawDepth` 做 5-tap 外推误差择优 `abs(2*H.xy - H.zw - rawDepth)` + `inverseViewProjection` 反解，无需额外 DepthNormals Pass 即可显著消除 2×2 块化与剪影伪影；
     - `2` (`MRT_NORMAL_TEXTURE`)：预留可选 MRT 法线贴图直读接入位。
3. **`BoxPostEffects`（单 Pass 五合一后效盒）**
   - 移植 `Box_PostEffects.shader`，单 Pass 融合：动态噪声 UV 扭曲、镜头畸变、双轴 Box Blur、径向色差、椭圆暗角与 3D 盒内柔边区域遮罩，避免重型多 Pass Composer 拖慢 SteamDeck。

## 模块划分

| 文件 | 职责 | 依赖 |
| --- | --- | --- |
| `BoxRenderContracts.js` | 纯数学与参数契约（NDC 映射、AABB 推导、衰减、Ray-Box、5-tap 深度法线重建 CPU 同源求解、预设） | 无（纯 JS） |
| `BoxRenderShaders.js` | WebGL2 GLSL 300 es 完整着色器与 WebGPU WGSL 双轨接口片段 | 无 |
| `ThreeBoxRenderAdapter.js` | Three.js 依赖注入适配层（`createSceneColorDepthCaptureTarget`、`createBoxLightMaterial`、`createBoxPostEffectsMaterial`、`createBoxRenderPassOrchestrator`） | 仅依赖同目录（Three.js 通过 `threeNamespace` 注入） |
| `BoxRender.test.mjs` | Node 全量单元测试（含深度阶跃边缘 5-tap 法线抗伪影定量对比） | 仅依赖同目录 |

## 验证

```powershell
# 1. Node 纯逻辑与契约单测
node --test .\box-render\BoxRender.test.mjs

# 2. 零构建 WebGL2 浏览器实机对比页（dFdx/dFdy vs 改良 5-tap 深度法线 + 体积光雾 + 局部辐射后效盒）
node .\examples\dev-server.mjs
# 访问 http://127.0.0.1:4181/examples/box-render-demo.html
```
