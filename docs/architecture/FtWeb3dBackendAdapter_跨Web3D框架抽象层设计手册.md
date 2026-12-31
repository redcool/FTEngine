# `FtWeb3dBackendAdapter` 跨 Web 3D 框架抽象层设计与迁移手册

> **契约版本**：`ft.web3d.backend/v1` ｜ **所在架构层**：`L1 backend-adapter/`（零 DOM、零强绑 Three.js）  
> **配套守门**：`node tools/audit-three-usage.mjs`（Wave 2 挂入 `npm run audit:three`，只减不增零泄漏基线）  
> **关联文档**：[引擎架构大重构总纲](./FTEngine整体架构设计与Domain大重构总纲.md) ｜ [FTGraphics 统一图形抽象案](../rendering/FTGraphics跨WebGL2与WebGPU统一图形抽象层设计案.md) ｜ [14 域成熟度路线图](../plan/ROADMAP.md)

---

## 一、为什么建设跨 Web 3D 框架抽象层

`FTEngine` 已具备 WebGPU 增强 + WebGL2 保底双轨渲染与 `13+1` 纯净 Domain 分层架构，但早期场景、工具与部分运行时模块通过外部注入的 `deps.THREE` 直接构造 `THREE.Vector3 / Box3 / ShaderMaterial / DataTexture / WebGLRenderTarget` 等对象，带来两类长期工程风险：

1. **隔离 `Three.js` 跨版本破坏性升级风险（`r155 ~ r185+`）**：
   - `Three.js` 几乎每数个 minor 版本便变更核心 API（如 `outputEncoding → outputColorSpace`、`useLegacyLights` 移除、`AgX / Neutral` 色调映射新增、`WebGLRenderTarget` MRT `count`、`ShaderChunk` 锚点 `encodings_fragment → colorspace_fragment` / `output_fragment → opaque_fragment` 重命名与销毁语义差异）；
   - 将版本兼容垫片唯一收口于 `backend-adapter/three-driver/FtThreeCompatShim.js`，业务与引擎上层只需写一次语义化契约枚举（如 `'srgb'`、`'aces_filmic'`、`'pcf_soft'`），升级 Three.js 只需验证单点垫片，杜绝全仓散弹式修补。
2. **保留底层 3D 框架可插拔替换能力（防厂商锁定）**：
   - 上层子系统（`core / physics / animation / world / ui / editor`）面向契约 `IFtWeb3dBackendDriver` 编程，未来可无缝插拔 `Babylon.js`、`PlayCanvas` 或自研纯 WebGPU 场景底座，且可在 Node 无头环境直接切换至零依赖 `FtMockWeb3dDriver` 验证业务正确性与 `+0/+0` 显存台账；
   - 与 `rendering/` 的 `FTGraphics`（面向底层 WebGPU/WebGL2 设备能力探测与管线状态）正交互补：`FTGraphics` 管 GPU 图形后端，`backend-adapter/` 管 3D 场景/材质/数学框架抽象。

---

## 二、分层目录与 `IFtWeb3dBackendDriver` 核心契约

```text
FTEngine/backend-adapter/                  ← L1 纯净抽象层（严禁被除 three-driver 外的代码感知 Three.js）
├── index.js                               ← 统一聚合出口
├── FtWeb3dBackendContract.js              ← ft.web3d.backend/v1 契约枚举、校验器与断言
├── FtWeb3dBackendRegistry.js              ← 独立可实例化驱动注册表与 createBackendAdapter 入口
├── FtMockMathPrimitives.js                ← 零依赖纯 JS 数学原语（Vec2/3/4, Mat3/4, Quat, Color...）
├── FtMockWeb3dDriver.js                   ← Driver #2：纯 JS Mock 驱动 + 资源台账 getResourceLedger()
└── three-driver/                          ← 全仓唯一允许感知 Three.js 版本差异的隔离仓
    ├── FtThreeCompatShim.js               ← r155~r185+ 色彩空间/灯光/RT/ShaderChunk/安全销毁垫片
    └── FtThreeBackendDriver.js            ← Driver #1：基于垫片的 Three.js 驱动（外部注入命名空间）
```

### 2.1 `IFtWeb3dBackendDriver` 必选能力矩阵（21 方法 + 12 数学构造器 + 能力探针）

| 能力分组 | 核心接口方法 | 语义与隔离职责 |
| :--- | :--- | :--- |
| **渲染器与色彩** | `createRenderer`, `setOutputColorSpace`, `setToneMapping`, `configureShadowMap`, `disposeRenderer` | 归一化 `'srgb' / 'linear' / 'none'`、`'aces_filmic' / 'agx' / 'neutral'`、`'pcf_soft' / 'vsm'`，屏蔽 `r155~r185+` 字段变迁 |
| **纹理与渲染目标** | `createDataTexture`, `createDataArrayTexture`, `createCompressedTexture`, `createRenderTarget`, `setTextureColorSpace` | 统一 R8/RG/RGBA/Depth 格式与 `clamp_to_edge / linear` 采样配置；屏蔽 MRT `count` 与 `DepthTexture` 差异 |
| **材质与着色器补丁** | `createShaderMaterial`, `createPbrMaterial`, `patchMaterialShader(mat, hookSpec)` | 统一 `glsl3: true` 与链式 `onBeforeCompile` 注入，自动按候选表解析被重命名的 `#include` 锚点 |
| **几何、节点与相机** | `createBufferGeometry`, `createMesh`, `createInstancedMesh`, `createGroup`, `createPerspectiveCamera`, `createOrthographicCamera`, `disposeResource` | 统一场景图节点创建与安全释放（含材质数组、`depthTexture` 与幂等防二次释放） |
| **数学原语工厂 (`math`)** | `createVec2/3/4`, `createMat3/4`, `createQuat`, `createEuler`, `createBox3`, `createSphere`, `createRay`, `createFrustum`, `createColor` | 全引擎统一通过 `driver.math.*` 构造数学对象，彻底消除 `new THREE.Vector3()` 等裸构造 |
| **能力探针** | `capabilities()` | 返回 `{ contractVersion, driverName, driverVersion, supportsWebGpu, maxTextureDimension2D }` |

### 2.2 双驱动与零全局变量注册表

- **Driver #1（`FtThreeBackendDriver`）**：通过外部参数 `createFtThreeBackendDriver(threeNamespace)` 注入任意 `r155~r185+` 版本，内部由 `FtThreeCompatShim` 吸收 `SRGBColorSpace/sRGBEncoding`、`useLegacyLights`、`AgX` 降级与 `ShaderChunk` 重命名，**绝不静态 `import 'three'`**。
- **Driver #2（`FtMockWeb3dDriver`）**：100% 零外部依赖纯 JS 实现，内置 `getResourceLedger()` 追踪 `{ created, disposed, active }`，专用于在无浏览器/无 Three.js 环境下证明上层引擎可独立运行且释放后严格 `active === 0`（`+0/+0` 零泄漏）。
- **注册与自适应解析（`FtWeb3dBackendRegistry`）**：`createBackendAdapter(driverOrThree)` 同时支持合规驱动实例、已注册驱动名或旧版 `THREE` 命名空间，确保既有业务 `deps.THREE` 调用零破坏平滑过渡。

---

## 三、`ui/` 与 `editor/` 零破坏解耦实践

为确保 `ui/`（L2 运行时）严格 `0` 依赖 `editor/`（L4 工具链，正式发包 `--release 0 B` 物理剥离），两域分别提供轻量适配桥：

- **L2 运行时 UI 桥**：`ui/FtUiBackendBridge.js`（`resolveUiBackendAdapter` + `resolveUiViewportRenderer`）
  - `ui/SdfTextRenderer.js`：通过 `backendAdapter`（或兼容旧 `THREE`）统一构建实例化文字四边几何、R8 动态 SDF 图集纹理、`ShaderMaterial` 与 `Mesh`，释放时走 `disposeResource`；
  - `ui/splitscreen-ui-timeline/SplitScreenViewportManager.js`：新增后端无关入口 `renderWithBackendRenderer(rendererOrAdapter, ...)`，保留 `renderWithThreeRenderer` 兼容别名；
  - `ui/FtUiCompressedTextureLoader.js`：支持注入 `backendAdapter`，未显式传入 `createGpuTexture / disposeGpuTexture` 时自动复用 `createCompressedTexture` 与 `disposeResource`。
- **L4 编辑器桥**：`editor/FtEditorBackendBridge.js`（`resolveEditorBackendAdapter`）
  - 首批完成 7 个高频核心模块解耦：`EditorSceneCamera.js`、`FtEngineMcpSceneAndObjectHandlers.js`、`FtSceneGraphGizmoBridge.js`、`InstancedPickProxyHelper.js`、`ViewportObjectPicker.js`（及 `ViewportPickFilterAndColliderRay.js`）、`WorkspaceUndoCommands.js`、`PhysicsColliderWireframeOverlay.js`；
  - 全部模块保持 `TOTAL_EDITOR_INNERHTML === 0`、`LEGACY_BLUE_HITS === 0`、`0` Emoji 与 `--release 0 B` 剥离无损。

```js
// 推荐接入方式（零 Three.js 依赖，支持 FtThreeBackendDriver / FtMockWeb3dDriver / 兼容旧 THREE）
import { createFtMockWeb3dDriver } from '../backend-adapter/index.js';
import { createSdfTextRenderer } from '../ui/index.js';

const backendAdapter = createFtMockWeb3dDriver();
const sdfText = createSdfTextRenderer({ backendAdapter, prewarmChars: 'FT' });
```

---

## 四、零泄漏守门 `npm run audit:three` 与增量收敛路线

### 4.1 「只减不增」防反弹守门机制

- **守门脚本**：`FTEngine/tools/audit-three-usage.mjs` + 白名单基线 `FTEngine/tools/three-usage-baseline.json`（Wave 2 接入 `package.json` `npm run audit:three`）；
- **扫描范围**：遍历引擎全部 `.js/.mjs/.cjs` 业务代码，剥离注释后统计裸 `from 'three'`（`bareImports`）与裸 `THREE.*`（`globalRefs`）；
- **隔离白名单**：仅豁免 `backend-adapter/three-driver/`、`vendor/`、`docs/`、`tests/`、`tmp/`、`.trash/` 与守门脚本自身；
- **执行策略（`monotonically_non_increasing`）**：任何未在基线登记的新文件出现裸 Three.js 引用（`[NEW_THREE_LEAK]`），或既有文件引用次数较基线增加（`[THREE_USAGE_INCREASED]`），脚本立即以非零退出码阻断合并；模块清零或减量后可通过 `--update-baseline` 永久收紧上限。

### 4.2 分阶段增量收敛路线图

| 阶段 | 覆盖范围 | 核心产出与目标 | 当前状态 |
| :--- | :--- | :--- | :---: |
| **Phase 1（决策 #175 Wave 1）** | `backend-adapter/**` + `tools/audit-three-usage.mjs`<br>`core / physics / animation / world` 核心模块<br>`ui/`（3 模块）+ `editor/`（7 高频模块）+ `docs/` | 建立 `ft.web3d.backend/v1` 契约、双驱动与只减不增守门；首批清零业务域高频 `THREE.*` 直调，零破坏兼容 `deps.THREE` | `IN_PROGRESS` |
| **Phase 2（决策 #175 Wave 2）** | `package.json` + `index.js` + `three-usage-baseline.json` + 双支 MP4 实机回归 | 挂入 `npm run audit:three` 正式门禁、收紧基线白名单、验证 `v0920/v1100` 实机零退化并封版 `v0.24.0.0` | `PLANNED` |
| **Phase 3（编辑器残余收敛）** | `editor/AiDebugGizmosOverlay.js`、`editor/ThreeTransformGizmoOverlay.js` | 将剩余 3D 辅助线/变换手柄几何构造迁移至 `FtEditorBackendBridge`，实现 `editor/` 全域 `0` 裸 `THREE.*` | `PLANNED` |
| **Phase 4（渲染适配收口）** | `rendering/` WebGL2 适配层与后效节点 | 按管线模块逐批迁入 `IFtWeb3dBackendDriver`，并评估 `Babylon.js` / 纯 WebGPU 场景驱动 PoC | `PLANNED` |

---

## 五、新模块接入与存量迁移 5 步检查清单

1. **禁止裸导入**：除 `backend-adapter/three-driver/` 外，任何新文件严禁写 `import ... from 'three'` 或直接引用 `THREE.*`；
2. **优先接收 `backendAdapter`**：模块构造参数统一声明 `{ backendAdapter = null, THREE = null }`，通过 `createBackendAdapter` / `resolveUiBackendAdapter` / `resolveEditorBackendAdapter` 解析；
3. **资源生命周期成对释放**：所有通过驱动创建的几何、纹理、材质与 RT 必须通过 `backendAdapter.disposeResource(...)` 成对销毁，并通过 `FtMockWeb3dDriver.getResourceLedger()` 验证 4 轮创建/销毁 `active === 0`；
4. **验证双模单测**：至少补充一组零 Three.js（`FtMockWeb3dDriver`）与一组旧版兼容（`{ THREE }`）单测，确保零回归；
5. **通过双守门**：提交前执行 `node tools/audit-three-usage.mjs`（0 新增泄漏）与 `node tools/build-help-docs.mjs --check`（0 孤儿/0 死链/0 盘符）。
