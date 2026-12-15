# FT 通用 Prefab（预制体构件）资产制作与装配规范（v1.0）

> **生效日期**：2026-12-08 · **决策编号**：人类 `gamebox1` 决策 #28  
> **适用范围**：全工作室全部 5 个游戏项目（`FeiTuGamePrj_rpg` / `FeiTuGameWorld` / `FeiTuTeamPrj` / `FeiTuFortress` / `FeiTuCart`）与 `FTEngine/prefab-assembly/`。

---

## 1. 核心铁律（对标 Unity Prefab 最佳实践）

1. **禁止游戏内直接裸放原始 Mesh**：游戏场景中所有可交互物体、家具、道具、建筑、载具、角色、机甲，**一律必须先定义为 Prefab（预制体构件）再实例化**；严禁只往 Three.js 场景 `add(mesh)` 却遗漏碰撞体、交互点、回退模型或双面材质！
2. **单一真源（Visual + Collider + Fallback + Sockets 一体化）**：
   每份 `PrefabDefinition` 必须在一个声明式定义中同时包含：
   - `id` & `category`（`furniture` / `prop` / `building` / `character` / `mech` / `interactable`）；
   - `visual`：商业资产引用（`glbUrl`, `textureUrl`, `preserveDoubleSide`, `targetHeight` / `scale`, `offset`）**以及必填的 `proceduralFallback`**（确保 `--no-commercial` 无商业素材时 100% 优雅回退且物理尺寸一致）；
   - `colliders`：本地坐标系下的碰撞体数组（支持 `box`、`cylinder`、`ramp`、`walkablePlatform`、`doorwayCutout`），含 `minY..maxY` 高度区间（室内 1 层家具不误挡楼顶行走！）；
   - **强校验门禁（`validatePrefab`）**：凡 `category` 为 `furniture` / `prop` / `building` 且未显式声明 `isPassThrough: true`（如地面落叶、光晕、地毯）的 Prefab，**若 `colliders` 为空必须在注册期直接抛错/告警**，从架构上杜绝“有模型没碰撞体”！
   - `sockets` / `interact` / `audioTag`：可选挂点、交互半径与提示文案、受击/脚步材质音效标签（`wood` / `metal` / `concrete`）。
3. **一次实例化 = 视觉 + 物理同步注册**：
   调用 `prefabRegistry.instantiate(prefabId, { position, rotationY, scale })` 一次性返回 `{ object3D, worldColliders, worldWalkableSurfaces, sockets, interactPoint }`，并支持一键 `registerIntoResolver(walkableSurfaceResolver)`，保证视觉摆放与物理碰撞 **1:1 坐标锁死、永不脱节**。
4. **角色 / 近景模型材质与 LOD 铁律**：
   - 主角与近景 NPC（面数本就 ≤ 4,000 tris 的 LowPoly Synty 角色）**默认使用 LOD0 原模**，严禁对分面硬边蒙皮主角强套粗糙减面 LOD1 导致表面破洞（LOD1/LOD2 仅用于中远景群演/建筑）；
   - 替换图集材质时**必须保留源网格的 `doubleSided: true`（`THREE.DoubleSide`）**，严禁默改 `FrontSide` 导致披风/衣领/薄片背面镂空破面！
