# FT VirtualMesh 使用必读手册（FTEngine 渲染架构与业务落地指南）

> **同步版本**：`FTEngine v0.20.x`（已演进升级 `32×18×24` 3D Clustered WebGPU 光照、4 平行光全阴影 + `4096²` 自适应 Shadow Atlas、`FTWater 2.1`、独立异步流式加载 `async-loader/` 与 `FTEditor 3.0`；全引擎演进见 [路线图](./plan/ROADMAP.md)）  
> **适用对象**：游戏业务程序、关卡策划、技术美术（TA）、AI Agent 自动化工具链开发  
> **核心理念**：`架构 + 独立零件 + 接口串联成流` —— 让 3A 级百亿面虚拟几何、GPU 骨骼蒙皮、零射线拾取、动态刷怪与跨端降级成为项目组开箱即用的标准底座。

---

## 1. 渲染轨道选型决策表（什么时候该用 FT-VM？）

FTEngine 提供四大几何提交轨道，**一套游戏场景允许四轨混跑并共享同一套 HDR A/B + 32-bit 合流深度 + CSM + GTAO + 8×8 动态光照**：

| 轨道 | 最适合的场景 | 不适合的场景 |
|---|---|---|
| **FT-VirtualMesh (`FT-VM`)** | 高精扫描岩石/建筑/遗迹、高精度主角与精英怪（`Skin4` 蒙皮）、百万~百亿面开放大世界、需要像素级精准拾取/部位受击的复杂实体 | 极简几十面小碎片、大量全透明多层叠加特效 |
| **FT-Instance** | 地表高度图 Patch、海量重复草木/碎石/模块化建筑件、千怪同屏 `AnimTexture` 尸潮、3D 弹幕/弹壳、批量 Box 贴花与局部灯、世界血条/远景 Impostor | 彼此几何完全不同的高精独有资产 |
| **FT-StaticBatch** | WebGL2 低端设备下大量异构静止小杂物（按 64m 空间块多帧分帧静默合批，零运行期 CPU 拷贝） | 会移动/旋转/频繁显隐的动态物体 |
| **FT-SingleObject** | 极少量独特动态交互物体（特殊自定义 Shader、实时布料/机关、第一人称手持武器） | 成百上千的重复物体（会导致 DrawCall 与状态切换暴涨） |

> **跨端零双份资产铁律**：美术只需烘焙 **1 份 `.ftvm`**！WebGPU 端直跑完整 `FT-VM`，无 WebGPU 的老旧移动端自动调用 `extractLodMeshFromFtvm(ftvmBytes, lod)` 抽出对应静态 LOD 网格交由 `FT-Instance` / WebGL2 渲染，业务代码零分支。

---

## 2. 六大高阶业务妙用（没有手册极易错过的实战技巧）

### 妙用 1：VisBuffer 1 像素 GPU 精确拾取（0 CPU 射线 / 0 物理请求）+ 部位受击判定
- **传统痛点**：十万物体或千万面 Boss 场景下，点击选中、射击准星瞄准或编辑器点选如果走 CPU Raycast / 物理引擎射线，既耗 CPU 又要手工摆几十个碰撞胶囊。
- **FT-VM 做法**：直接调用 `vmRenderer.pickAtPixel(px, py)` 或 `pickAtNormalizedUv(u, v)`：
  - GPU 仅对鼠标下 **1 个像素**派发单线程 Compute，读取 `hwVisTex` + `swVisBuf` + `mergedDepthTex`，回传 **48 字节**（`< 0.2ms`）即可拿到：
    ```js
    // 返回值示例（同时兼容硬件光栅大簇与 Compute 软光栅微簇！）
    {
      hit: true,
      instanceId: 42,
      userId: 9001,        // 业务层 entityId！
      meshId: 2,
      materialId: 10,      // 可直接映射部位（头盔/胸甲/弱点核心）！
      clusterId: 3838,
      triId: 3,
      isSw: false,
      worldPos: [0.275, 1.898, -5.719], // 毫米级精确 3D 世界命中坐标
    }
    ```
  - **部位受击技巧**：美术建模时把 Boss 的头部、护甲、弱点分别赋不同材质槽（Rust 烘焙器按 `sub_material_id` 严格分簇隔离），射击命中后直接看 `res.materialId` 即可零成本判定「爆头 / 护甲跳弹 / 弱点暴击」！

### 妙用 2：业务 `entityId` 与 GPU 动态池 `slotIdx` 严格解耦（联机 / 存档 / 回放 0 串号）
- GPU 动态实例池的 `slotIdx` 会随 `spawnInstance` / `despawnInstance` O(1) 复用，**严禁把 GPU `slotIdx` 当游戏实体 ID！**
- **正确姿势**：把业务唯一 `entityId` 写入实例的 `userId` 字段（存入 64B `VmInstanceTrs.idsAndFlags.w`），业务层维护一张 `Map<entityId, slotIdx>`：
  - 鼠标拾取 / 准星命中读回 `res.userId` 即为稳定的 `entityId`；
  - 无论 64m 区块流式卸载还是动态刷怪复用槽位，联机同步、伤害结算、存档读档与战局回放 100% 确定不串号。

### 妙用 3：O(1) 动态实例池实现「刷怪 / 移动载具 / 建筑破坏瞬切」（零管线重建）
- 渲染器默认预留 `dynamicPoolSlots`（默认 512 槽，可按需调大至数万），全部由 `VirtualMeshDynamicInstancePool` 管理：
  - **动态刷怪 / 掉落物**：`const slot = vmRenderer.spawnInstance({ assetIndex, x, y, z, rotation, scale, animRow, userId })`；
  - **移动载具 / 电梯 / 敌人位移**：`vmRenderer.updateInstanceTransform(slot, { x, y, z, quaternion })`（每帧自动合并脏区段 `[dirtyMin..dirtyMax]`，仅 1 次 `writeBuffer` 上传）；
  - **建筑受击破坏瞬切**：`vmRenderer.despawnInstance(slot)`（将 `boundScale` 置 `0`，GPU Cull 1 周期直接跳过，零重建、零残影），同帧在原坐标激活 VAT 预破碎碎片或 `spawnInstance(废墟.ftvm)`！

### 妙用 4：「AI 白盒 → Houdini/美术精模 → 64m 脏块增量重烘」资产无关关卡流
- 关卡配置文件（如 `vm-scene.json`）只存逻辑布局：`{ entityId, assetId, position, quaternion, scale, materialId, windSway, tags }`：
  1. 白盒验证期：`assetId` 指向简化白盒 `.ftvm`，快速跑通玩法、视角与 AI 寻路；
  2. 精模替换期：Houdini / 美术覆盖同名 `.ftvm` + `.collider.json` 并按 64m 脏块增量重烘；
  3. **关卡布局、刷怪点、动态灯、水体、触发器、导航网格零返工**。

### 妙用 5：Skin4 GPU 蒙皮 + 远景降频 LOD + WPO 风场（零 Storage Buffer 增量）
- 骨骼矩阵纹理 `boneTex`（`rgba32float`）不占用 WebGPU 8/8 Storage Buffer 配额，HW / SW / CSM 阴影 / Tile Resolve 四阶段同步变形，阴影永远严丝合缝贴合肢体动作：
  - **1.35× 保守包围盒**：对 `animRow >= 0`（蒙皮）或 `windSway: true`（WPO 风场）的实例自动扩张剔除球，杜绝肢体挥动到达屏幕边缘时被视锥或 Hi-Z 误剔；
  - **千人同屏远景降频**：用 `computeDistanceLodAnimRow(timeSec, distMeters, phaseOffset, frameCount)` 自动分级（`<25m` 30Hz / `25~65m` 15Hz / `>65m` 7.5Hz），显著提高 GPU `boneTex` 缓存命中率；
  - **真实动作库接入**：用 `encodeFtvmAnimClipBuffer` / `parseFtvmAnimClipBuffer`（`.ftan` 格式）搭配 `vmRenderer.uploadFromAnimTextureClip(...)` 直接驱动真实美术骨骼动画。

### 妙用 6：首屏秒进（Root 页预载 + Range 206 + IndexedDB 本地缓存 + CDN 规范）
- `.ftvm` 的 **Header + Root 粗页**通常仅几十 KB，随首屏预加载即可 1 秒呈现完整大世界；高精 LOD0/1 细页由 `WebGpuVirtualMeshPagePool` 按屏幕像素误差自动发起 **HTTP Range 206** 按需拉取，并可开启 `enablePageCache: true` 自动持久化到浏览器 **IndexedDB**（二次进入 0 网络延迟）。
- **上线 CDN 必配 2 项**：
  1. 响应头必须允许 `Accept-Ranges: bytes` 与 `Access-Control-Expose-Headers: Content-Range, Content-Length`；
  2. `.ftvm` / `.ktx2` 文件名携带内容哈希（如 `ruin.a3f9c2.ftvm`），防止版本更新后命中本地旧页缓存。

---

## 3. GPU 渲染靶核心铁律（零闪烁 / 零读写竞争）

FTEngine VirtualMesh 遵循现代 3A 引擎统一渲染靶规范：
- **HDR Color A/B Ping-Pong（`rgba16float`）**：任何需要**跨像素采样或折射当前画面**的后效/水体（`WebGpuVirtualMeshWaterPass` / Bloom / Blur / SSR / TSR），严格走「读 `hdrA`（只读纹理）→ 写 `hdrB`（Storage/Attachment）→ `swapHdrPingPong()`」，从硬件根源消灭 Read-Write Hazard 闪烁。
- **单 RT 硬件 ROP Blend**：凡是**只累加当前同 `(x, y)` 像素**的效果（Box 局部灯体积、Additive 粒子、WBOIT 透明、贴花），利用 GPU ROP 硬件 Pixel Scoreboard 顺序锁直接在单 RT 上混合，天然零闪烁且省掉 A/B 拷贝带宽。
- **统一 32-bit Reversed-Z 合流深度（`mergedDepthTex`: `r32float`）**：8×8 Tile Light Culler 单趟同时合流 `max(hwDepth, swDepth)`，供水体软岸边渐变、前景折射防穿帮、软粒子与 WBOIT 共享，彻底告别水面硬切！

---

## 4. 一键美术资产入库 CLI 与红线质检

使用 [fbx-to-ftvm-cli.mjs](../foundation/virtual-mesh/fbx-to-ftvm-cli.mjs)（`FTCommonTools` 提供全局 bin `ft-fbx-to-ftvm`）一条命令完成全部转换、拆图、碰撞生成与质检：

```bash
node FTEngine/foundation/virtual-mesh/fbx-to-ftvm-cli.mjs \
  --input path/to/Hero.fbx \
  --out-dir path/to/out \
  --name hero \
  --tex-size 1024 \
  --ktx2
```

**自动产出清单**：
- `hero.ftvm`：含完整 `UV0~3 / Color0~3 / Skin4 / MikkTSpace Tangent / subMatId` 的多级锁边 Cluster DAG；
- `hero.collider.json`：从同一 DAG 最粗层导出的低模物理碰撞网格 + 紧致 AABB（与渲染模型 100% 同源零偏移）；
- `hero_diff.png` / `hero_nor.png` / `hero_orm.png`（强制不透明 Alpha，杜绝 Canvas2D 预乘变黑）及 `ktx2/*.ktx2`（BC7/ASTC 4× 压缩）；
- `asset-manifest.json`：含 `audit` 体检报告（开放边、退化零面积三角、UV 跨岛拉伸、Skin4 权重归一化）。

**美术入库硬红线**：
1. 统一米制（`1 unit = 1m`），模型原点落脚底中心（`Y=0`）；
2. 单资产多材质槽控制在 `<= 8` 个；
3. CI 强制要求 `audit.passed === true` 且 `audit.warnings.length === 0`。

---

## 5. 最小业务接入代码示例

```js
import { createWebGpuVirtualMeshRenderer, computeDistanceLodAnimRow } from '@ft/common/virtual-mesh/index.js';
import { createWebGpuHiZPyramid } from '@ft/common/gpu-hiz/index.js';

const vm = await createWebGpuVirtualMeshRenderer({
  canvas,
  ftvmBuffers: [heroFtvm, rockFtvm],
  instances: staticSceneInstances,
  materials: projectMaterials,
  customPbrTextures: loadedPbrTextures,
  createHiZPyramid: createWebGpuHiZPyramid,
  dynamicPoolSlots: 1024,      // 预留 1024 动态实体槽（刷怪/移动物/可破坏物）
  enableGtao: true,            // 半分辨率 GTAO + 4-Step 接触阴影
  enablePageCache: true,       // 浏览器 IndexedDB 流式页缓存
  autoDrs: false,              // 移动端/低端核显可设为 true 开启 τ+DRS 闭环稳帧
  waterConfig: { enabled: true, waterLevel: 0.5, softEdgeMeters: 0.8 },
});

// 1. 设置 8×8 Tile 实时动态光源（最多 256 盏点光/聚光灯）
vm.setDynamicLights([
  { x: 0, y: 3.5, z: -8, radius: 20, color: [1, 0.55, 0.2], intensity: 6.5 },
  { x: 6, y: 5.0, z: -8, radius: 18, color: [0.2, 0.8, 1], intensity: 7.0, type: 'spot', direction: [0, -1, 0], coneAngle: 0.6 },
]);

// 2. 运行时动态刷怪 + 绑定业务 entityId
const entityToSlot = new Map();
const slot = vm.spawnInstance({ assetIndex: 0, x: 2, y: 0, z: -6, scale: 1.0, animRow: 1, userId: 10042 });
entityToSlot.set(10042, slot);

// 3. 鼠标点击 0 射线 1 像素 GPU 拾取
canvas.addEventListener('pointerdown', async (ev) => {
  const rect = canvas.getBoundingClientRect();
  const hit = await vm.pickAtNormalizedUv((ev.clientX - rect.left) / rect.width, (ev.clientY - rect.top) / rect.height);
  if (hit.hit) console.log('命中业务实体:', hit.userId, '部位材质:', hit.materialId, '坐标:', hit.worldPos);
});
```

---

## 6. 发版前 QA 自动化性能红线建议

每个正式大关卡建议固化一条 30 秒自动巡航测试轨，并在发版前校验：
1. **0 溢出**：`stats.overflowFlags === 0`（Chunk / Instance / TaskTile / HW / SW / Impostor 全部零溢出）；
2. **0 报错**：控制台 `0 error`、`0 WebGPU uncapturederror`、`0 HTTP 4xx/5xx`；
3. **显存与帧时达标**：PC 1080p/4K 与目标移动档位 `1% Low FPS` 达标，且 `vramPagePoolBytes` 在预算内稳定驻留、无每帧连续 LRU 抖动换页。
