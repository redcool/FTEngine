// showcase-catalog.js — FTEngine v0.10.6.0 八大产品功能域与 30 个精选独立可测试模块单一真源（<=260L）。
// 全景规划逻辑：01 四大统一渲染轨(FT-VM/Instance/StaticBatch/SingleObject) → 02 材质水体毛发 → 03 光照阴影后效 → 04 地形与交互生态 → 05 动画手感 → 06 防晕相机 → 07 物理/多线程/AI → 08 编辑器与 MCP。

export const SHOWCASE_ENGINE_STATS = Object.freeze([
  { label: '四大统一渲染轨', value: 'VM / Inst / Batch / Single', sub: 'FtUnifiedSceneRenderer 一站式覆盖全规模' },
  { label: 'FT_PBR 确定性变体', value: '6 ≤ 10', sub: '0 Three.js 宏 · Opaque 严格 0 discard' },
  { label: '双轨图形后端', value: 'WebGPU + WebGL2', sub: '桌面 380亿~1000亿面 + 移动/SteamDeck 2-DC 保底' },
  { label: 'L0 基础核与发包剥离', value: '16 核 + 0 B 编辑器', sub: 'foundation/* 零耦合 · Editor/MCP 发包物理剔除' },
]);

export const SHOWCASE_DOMAINS = Object.freeze([
  {
    id: 'render-tracks',
    index: '01',
    name: '四大统一渲染轨（VM / Instance / Batch / Single）',
    tagline: 'FT-VM 虚拟微网格、FT-Instance 实例化、FT-StaticBatch 静态合批与 FT-SingleObject 英雄单物',
    accent: '#38bdf8',
    features: [
      {
        id: 'full-engine-capstone-v1170',
        title: 'v1.1.7 · 14 域商业全栈单关示范台（WebGPU ↔ WebGL2 严格同场景对比 · PIE 无损沙箱 · 5 轨 Timeline · 火焰图）',
        badge: 'v1.1.7·全栈示范',
        href: './v1170-full-engine-showcase.html',
        summary: '单关一站式串联 14 大引擎域：FtDualBackendParityScene 436 实体固定 3 机位 12 敦煌 PBR 材质 WebGPU ↔ WebGL2 同场景一键对比、KCC/BlendTree/AI 穿墙声学警戒、3D 血条与暴击飘字、真 PIE 沙箱试玩破坏→停止 100% 无损回滚、底部 5 轨 Timeline 与 Chrome Trace 火焰图一键导出！',
        paramsHint: '一键切换 WebGPU/WebGL2 与 3 固定机位、点击试玩→停止回滚、展开底部 Timeline（与背包互斥 0 重叠）、一键导出火焰图与切换 3 套宋韵主题。',
        metrics: ['14域全栈单关', '同场景双后端A/B', 'PIE回滚+火焰图'],
      },
      {
        id: 'unified-4track-webgpu-hybrid',
        title: 'v1.0.0 · 四轨统一 WebGPU 混合架构（FT-VM + 5万 GPU-Instance + 跨材质1-DC Batch + Single 共享单靶）',
        badge: 'v1.0.0·单靶4轨',
        href: './v1000-unified-4track-webgpu-hybrid-demo.html',
        summary: '四大渲染轨写入同一 32-bit Reversed-Z 深度、同一屏幕 PCSS 阴影与同一 Linear HDR 目标：含 8×8 八面体 64 视角 3D Impostor（90° 天顶不扁）、CSM 动静分离缓存、50K GPU-Driven Indirect 实例、跨材质 1-DC 静态合批与惰性压缩！',
        paramsHint: '点击 90° 天顶俯视验证 3D Impostor、实时炸毁静态建筑测惰性压缩、切换四轨热力图核查像素级互遮挡。',
        metrics: ['单靶共享RZ/HDR', '5万 GPU-Instance', '8×8 3D Impostor'],
      },
      {
        id: 'real-nanite-scans-lucy-valley',
        title: 'FT-VM · 真实高精度扫描烤机（大峡谷 / Lucy森林 / Jackie蒙皮 / 3D Gizmo / PCSS屏幕阴影）',
        badge: 'FT-VM·主力',
        href: './v0920-real-nanite-scans-lucy-valley-benchmark.html',
        summary: '8 套真实高精度扫描资产 + Mixamo Jackie 原厂 Skin4 骨骼动画，集成 8 叉 Cluster BVH、Min-Mip PCSS + 屏幕阴影图、60 盏/Tile 动态光源、软岸边折射水体与零掉帧 SVG 3D 变换 Gizmo（1/2/3/L/F 聚焦）。',
        paramsHint: '切换大峡谷/Lucy森林/Jackie角色台，点选物体或光源按 1/2/3 变换与 F 聚焦，切换 16 种排障视效与 PCSS 方案。',
        metrics: ['8叉BVH+PCSS', 'Skin4+60光/Tile', '3D Gizmo+F聚焦'],
      },
      {
        id: 'ft-instance-all-in-one',
        title: 'FT-Instance · 全能实战台（CDLOD 地表 + VDM 细节石木 + 4000 AT 角色 + 10K 特效）',
        badge: 'FT-Instance',
        href: './v0960-ft-instance-all-in-one-demo.html',
        summary: 'GPU 实例化全家族一站式验证：1-DC 地表高度图 Patch + 1-DC 8 类 VDM 石木 + 1-DC 4000 AnimTexture 奔跑群怪 + 1-DC 10K 3D 粒子特效 + 64m StaticBatch 哨站，全场景仅 6~12 DC。',
        paramsHint: '一键切换 标准/重压/极限规模，逐层开关 5 大实例化子系统，实测 DrawCall 与 PSO 0 重编译。',
        metrics: ['6~12 总 DC', '4000 AT 角色', '10K 3D 特效'],
      },
      {
        id: 'ft-srp-batcher-statues',
        title: 'v1.1.3 · FT-SRPBatcher 雕像逐物渲染台（5种真扫描雕像×6变体真逐物DrawCall + SRP ON/OFF实时A/B + 静止0B上传）',
        badge: 'v1.1.3·SRP逐物',
        href: './v1130-ft-srp-batcher-statues-demo.html',
        summary: '对标 Unity SRP Batcher 真逐个物体渲染（绝非假 Instancing/静态合批）：240/1,000/2,000 尊异构扫描雕像（Lucy/飞龙/佛像/犰狳/哥特石雕）独立 PBR 参数与 DrawCall，按 6 个 FT_PBR 变体分桶将状态切换锁死 <=6（降幅 >99%），持久化 WebGL2 UBO 静止帧 0 B 上传、局部旋转合并脏段上传！',
        paramsHint: '一键 A/B 切换 SRP ON (<=6 次切管线/静止 0 B) vs 传统直画 OFF、切换 240/1K/2K 规模、6 变体分桶热力色与 10% 动态局部脏上传。',
        metrics: ['真逐物 1K~2K DC', '切管线 ≤6 (-99%)', '持久化UBO 静止0B'],
      },
      {
        id: 'ft-staticbatch-singleobject',
        title: 'FT-StaticBatch & FT-SingleObject · 统一渲染轨对照台（64m 静默合批 360→6 DC + 英雄单物轨）',
        badge: 'Batch+Single',
        href: './v0970-ft-staticbatch-singleobject-demo.html',
        summary: '专场展示 360 个异构建筑按 64m 空间块 2ms/帧静默合批（对比未合批 360 DC），并与广场中央 6+ 个独立材质/动画的 FT-SingleObject 英雄实体同屏协作（互不触发合批重建、PSO Δ=0）。',
        paramsHint: '一键开关 StaticBatch 合并对比 DrawCall 暴降，动态增生 SingleObject 英雄并按 F 键平滑聚焦。',
        metrics: ['360→6 DC 合批', '2ms/帧零卡顿', '独立英雄单物轨'],
      },
      {
        id: 'virtual-mesh-billion-csm-pbr',
        title: 'FT-VM · 380 亿~1,000 亿面废土大陆（HW/SW 混合光栅 + FT-TSR + FrameGen ×2）',
        badge: '38B~100B·4K',
        href: './v0840-billion-tri-game-scene-csm-pbr-demo.html',
        summary: '三级 GPU 剔除 + 8 叉 BVH + 4B/px r32uint VisBuf + 3×256² FT_PBR 纹理数组 + 分帧 CSM + 原生 WebGPU FT-TSR 时域超分与 FrameGen ×2 极限烤机。',
        paramsHint: '一键切换 15M~100B 规模、分辨率 1080p/1440p/4K、FT-TSR 档位、FrameGen ×2 与 X-Ray 透视。',
        metrics: ['8叉BVH+Hi-Z', 'FT-TSR+FG×2', '100B 源面'],
      },
      {
        id: 'webgl2-2dc-cdlod-vdm',
        title: '纯 WebGL2 · 2-DC 极限实景（CDLOD 块实例化地形 + 8 类 VDM 矢量置换生态）',
        badge: 'WebGL2·2DC',
        href: './v0910-webgl2-cdlod-terrain-vdm-demo.html',
        summary: '移动端/WebGL2 保底王牌：1-DC RG8 16-bit 0 裂缝 CDLOD 2km 峡谷地形 + 1-DC 统一基础球经 8 层 VDM 变出悬挑岩/灌木/树冠，整景仅 2 DrawCalls。',
        paramsHint: '切换 8×8/16×16 地形块粒度、5K/20K/50K VDM 规模、CDLOD 接缝热力与 VDM 8 类着色。',
        metrics: ['总计仅 2 DC', '0 裂缝 CDLOD', '20K 破千帧'],
      },
      {
        id: 'bench-100k-3mode',
        title: '100K 球体三轨公平跑分（逐物体 / FT-Instance / Meshlet）+ X-Ray',
        badge: '100K三轨',
        href: './v0760-100k-spheres-3track-xray-benchmark-demo.html',
        summary: '100,000 球体真实负载下，同景下拉切换逐物体、FT-Instance 3 档 LOD 实例化与 Meshlet 64-Tri 分簇剔除，并支持一键三轨公平跑分表与 6 档 X-Ray。',
        paramsHint: '下拉切换 3 种渲染轨道、10K~100K 规模与 6 种 X-Ray 透视。',
        metrics: ['100,000 球体', '3 轨同屏对比', '6 档 X-Ray'],
      },
    ],
  },
  {
    id: 'materials-shaders',
    index: '02',
    name: '材质、着色与水体毛发',
    tagline: '6 变体零宏 FT_PBR、FTWater 2.0 双轨海面、PowerFur 壳毛发、PSO 预热与 KTX2 压缩',
    accent: '#0ea5e9',
    features: [
      { id: 'ftwater2-dual-track', title: 'v1.1.2 · FTWater 2.0 双轨海洋（Crest 7环 Clipmap + WebGPU 3级联 FFT ∥ Blender 64帧零发热 + 波峰翡翠SSS）', badge: 'v1.1.2·FTWater2', href: './v1120-ftwater2-crest-fft-and-baked-demo.html', summary: '高配轨 Crest 同心环零裂缝 Clipmap + WebGPU 3 级联 JONSWAP Stockham FFT ∥ 全设备保底轨 Blender 5.2 离线 64 帧零拷贝 .ftwater.bin（1.0×+0.37×@37° 去重），共享浪尖翡翠 SSS、色散焦散、防穿帮折射与粗 SSR。', paramsHint: '一键热切 WebGPU FFT / Blender 64帧零发热 (8MB/32MB) / Gerstner 保底，调节风速、浪高、波峰翡翠 SSS 与三机位特写。', metrics: ['Crest零缝Clipmap', '3级联FFT∥64帧0热', '翡翠SSS+色散焦散'] },
      { id: 'ftpbr-pbr1-full', title: 'FT_PBR 对标 pbr1 全能质感（3层 4S 皮肤 / GGX Aniso / CharlieD / ThinFilm / 视差）', badge: 'pbr1全能·6变体', href: './v0880-ftpbr-pbr1-showcase-demo.html', summary: '零新增变体（稳守 6/10 变体 + Opaque 0-discard）：纯 Uniform 合入 3 层 4S 皮肤、GGX Aniso 发丝/金属、CharlieD 布料、ThinFilm 虹彩与 0 额外槽 Simple Parallax。', paramsHint: '实时调节太阳方位、3层 4S、GGX Aniso 偏移、Charlie 绒光、ThinFilm 虹彩与视差深度。', metrics: ['变体 6/10', 'GGX Aniso+Charlie', 'ThinFilm+3层4S'] },
      { id: 'ftwater-powerwater', title: 'FT_Water 对标 PowerWater 真屏幕折射（SceneDepth 防前景穿帮 + 双层焦散）', badge: '真折射+焦散', href: './v0880-ftwater-powerwater-refraction-demo.html', summary: '独立 Water Pass（0 占 Forward 16 槽，无水体 0 显存）：64 帧 JONSWAP + 4 组 Gerstner + 真 SceneColor/Depth 折射、防前景穿帮守卫、双层错速焦散与岸边柔边白沫。', paramsHint: '一键开关真折射 AB 对比，调节折射强度、焦散亮度、水深吸收、岸边泡沫与涌浪高度。', metrics: ['0占Forward槽', '防前景穿帮', '双层焦散+柔边'] },
      { id: 'ftfur-wboit-dual', title: 'FT_Fur 对标 PowerFur 多层壳毛发（AlphaTest 硬裁 vs WBOIT 柔毛 vs CharlieD）', badge: 'WBOIT柔毛·1DC', href: './v0880-ftfur-alphatest-vs-wboit-demo.html', summary: '1 DC 实例化多层壳体（4~16 层可调），同屏对比 AlphaTest 硬裁、WBOIT 柔尖毛发（免排序）与 Low 档 CharlieD 0 壳退化，内置 h³ 重力、FlowMap 与 Rim 毛边。', paramsHint: '调节壳层数（4~16）、毛长、重力下垂、边缘形态（softEdge/bottom）与逆光 Rim。', metrics: ['AlphaTest+WBOIT', '4~16层 1 DC', 'h³重力+FlowMap'] },
      { id: 'ftpbr-6variant', title: '6 变体零宏 FT_PBR + Early-Z 防火墙 + 诚实上屏压测', badge: '6变体≤10', href: './v0730-ftpbr-6variant-earlyz-benchmark-demo.html', summary: '3 顶点驱动（Static / Instanced / GPU AnimTex）× 2 深度契约（Opaque 0-discard 保 Early-Z / Cutout+Dither）锁死 6 变体，运行期 Δprograms=0。', paramsHint: '一键开启 4 盏局部点光+雾+雨雪+全 3 驱动晚生实体，实测 0 运行期重编。', metrics: ['变体数 6/10', 'Opaque 0 discard', '0 运行期重编'] },
      { id: 'pso-warmup', title: '零宏 FT_PBR 与全链路 PSO 冷预热', badge: 'PSO预热', href: './v0720-zero-macro-ftpbr-pso-warmup-demo.html', summary: 'PsoPrewarmRegistry 原型清单 + 32×32 HalfFloat HDR 离屏真微绘制 + ProgramRecompileGuard 零重编守卫 + WebGPU 异步 Compute PSO 缓存。', paramsHint: '独立切换 4 槽点光、Uniform 雾、雨湿积雪与晚生新网格，实时核查 Program 增量 Δ=0。', metrics: ['32² HDR 微绘制', '重编守卫', 'WebGPU 异步 PSO'] },
      { id: 'ktx2-mip', title: 'KTX2 硬件压缩纹理与 Mip 流式预算池', badge: '显存-75%', href: './ft-pbr-ktx2-demo.html', summary: 'PC(BC7/BC5) / 移动(ASTC/ETC2) / RGBA8 三轨本地转码，2K 贴图显存直降 75%，叠加距离 Mip 流式与硬预算 LRU 淘汰。', paramsHint: '可切换硬件压缩轨道、拖动距离观察 Mip 切换与显存硬水位线。', metrics: ['2K 显存 -75%', '法线误差 <0.01', 'LRU 预算控制'] },
      { id: 'trail-hitstop', title: '丝带刀光、命中顿帧与资产引用计数池', badge: '0GC特效', href: './phase-l3a-trail-hitstop-asset-demo.html', summary: '固定缓冲 0 GC 刀光/弹道丝带、毫秒级顿帧 + 二阶弹簧屏震，以及带并发去重和按 Tag 批量回收的 AssetManager。', paramsHint: '实时触发刀光挥砍、命中顿帧/屏震与资产释放循环，核查显存 +0/+0。', metrics: ['0 GC 丝带', '二阶弹簧屏震', 'AssetManager'] },
    ],
  },
  {
    id: 'lighting-post',
    index: '03',
    name: '光照、阴影、天空与后效',
    tagline: 'SH16 全局 GI、Bounds-Based CSM 阴影、64³ 体积云雾与真深度后效全家桶',
    accent: '#f59e0b',
    features: [
      { id: 'sh16-ibl', title: 'SH16/SH9 环境探针（GI）+ 双份昼夜 PMREM IBL', badge: 'SH16+IBL', href: './v0640-pbr-sh16-ibl-gi-demo.html', summary: '彻底根治 PBR 阴影死黑：漫射走 0 纹理槽 SH16/SH9 球谐，镜面走双份昼夜 PMREM IBL，支持 4 昼夜锚点与室内外平滑混合。', paramsHint: '支持 SH16 / SH9 / Off 即时 AB 对比、拖动 0~24 时昼夜轴、调节 SH/IBL 强度。', metrics: ['0 额外纹理槽', 'SH16↔SH9 热切', '4昼夜+2室内'] },
      { id: 'csm-vram-audio', title: 'Bounds-Based 3级 CSM 阴影 + VRAM LRU + 音频限流', badge: '独占CSM·2048', href: './v0690-warmup-csm-vram-audio-demo.html', summary: '升级 Bounds-Based 独占 CSM 选层 + Power 5-Tap 柔影与 Texel Snapping（近/中/远全程 100% 满对比度零漏光），同步演示 VRAM LRU 与音频抢占。', paramsHint: '切换 PC 3级 / Mobile 2级 CSM、触发 VRAM LRU 淘汰与音频并发抢占。', metrics: ['独占CSM零漏光', 'Power 5-Tap', 'VRAM LRU+音频'] },
      { id: 'sky-clouds-fog', title: '程序化天空 + 64³ FBM 柔云 + 盒式体积雾', badge: '64³柔云', href: './sky-clouds-dual-fog-phase-g1-demo.html', summary: '大气散射天空穹顶 + 1-Tap 64³ 无缝 3D 远景柔云 + 双算法 BoxSceneFog（支持球形雾、爆炸劈开与顺风回笼）。', paramsHint: '切换 32³/64³ 云噪分辨率、调节太阳高度角、切换三档体积雾算法。', metrics: ['1-Tap 3D 柔云', '3 档体积雾', '0 商业HDR依赖'] },
      { id: 'postprocess-sspr', title: '后效全家桶（真深度 GTAO / Bloom / ACES / FXAA / SSPR）', badge: 'Half-Pixel AA', href: './phase-i3-postprocess-sspr-drs-demo.html', summary: '单实例 ThreePostProcessComposer 预分配 RT 0 重建，含对称防暗晕真深度 GTAO、Half-Pixel FXAA、LUT 调色、DRS 与水面 SSPR。', paramsHint: '独立开关清晨/黄昏 LUT、DRS 缩放、画质档位、DOF 与 4 轮零泄漏压测。', metrics: ['0 RT 重建', '真深度 GTAO', '关闭重型 MSAA'] },
    ],
  },
  {
    id: 'world-ecology',
    index: '04',
    name: '开放世界地形、交互生态与 Lite',
    tagline: '3 行快速接入 Lite 入口、实时弹坑 8 层 RVT 地形与一场三用交互水草',
    accent: '#10b981',
    features: [
      { id: 'instanced-lod', title: 'FTEngine Lite 3 行入口 + 2,400 实例 3 档 LOD 零 GC 批裁剪', badge: '2400实例', href: './v0700-lite-instanced-lod-culler-demo.html', summary: '面向轻/中型游戏项目的 3 行开箱入口 createFtEngineLite，搭配 SoA 零 GC 视锥/距离/滞回 3 档 InstancedMesh 批裁剪器。', paramsHint: '旋转缩放镜头实时观察 2,400 实例裁剪率、3 档色标 LOD 切换与 ±100m 原点漂移。', metrics: ['3 行快速接入', '裁剪率 ~74%', '±100m 零抖动'] },
      { id: 'terrain-rvt', title: 'CDLOD 开放世界地形 + 实时弹坑与 8 层地表混合', badge: '实时弹坑', href: './terrain-phase-f1-demo.html', summary: '动态高度场地形、实时炮击弹坑挖洞与 4-Splat/8 层 RVT 地表混合（将片元采样从 8 次压至 2 次）。', paramsHint: '点击地形实时轰出弹坑、切换材质混合视图与地形 LOD 网格。', metrics: ['采样直降 75%', '实时弹坑', '±100m 漂移'] },
      { id: 'water-foliage', title: '动态水波涟漪 + 64 帧海面 + 1-DC 万株踩草回弹', badge: '一场三用', href: './interactive-water-phase-f2-demo.html', summary: '256×256 局部滚动场同时驱动水面涟漪、3 层轻量化水花、角色湿润压暗与 1-DC Instanced 草浪倒伏回弹。', paramsHint: '移动角色涉水踩草，切换全血双层法线水体与省电移动水体。', metrics: ['<1MB 滚动场', '1-DC 草浪', '涉水湿润联动'] },
    ],
  },
  {
    id: 'animation-feel',
    index: '05',
    name: '角色动画与 UE5 级手感',
    tagline: 'FTAT v2 GPU 骨骼纹理蒙皮、魂系分层混合与主角 Two-Bone Foot IK',
    accent: '#a78bfa',
    features: [
      { id: 'souls-dark-fantasy-slice', title: 'v1.1.1 · 暗黑奇幻老头环 3 分钟垂直切片（宁姆格福构图 + ECS/SoA 四轨 + 2.3×重甲快慢刀Boss）', badge: 'v1.1.1·魂系切片', href: './v1110-souls-dark-fantasy-slice-demo.html', summary: '高台残拱俯瞰 76.5m 王城巨塔、FT-Instance 740+ 随风草海、2.3× 重甲 Boss 三招快慢刀与二阶段/韧性处决、90% 纯净魂系 UI 与 T 键双主题实时对照。', paramsHint: 'WASD移动、Space翻滚(0.32s无敌帧)、左右键轻重击/处决、Q锁敌、R喝血瓶、E赐福休整、T键切换双主题色盘。', metrics: ['ECS/SoA四轨', '2.3×快慢刀Boss', 'T键双主题热切'] },
      { id: 'ue5-feel-gym', title: 'UE5 标杆运动手感练功房（CMC / Foot IK / 弯道 Lean / TurnInPlace）', badge: 'UE5练功房', href: './ue5-locomotion-camera-gym-demo.html', summary: '内置 Tactical Lyra 与 Souls Weighty 双预设热切，含速率匹配消滑步、弯道倾身、单次平滑 Turn-In-Place、斜坡 Two-Bone Foot IK 与 6 大实测区。', paramsHint: 'WASD/空格实操跑跳攀爬斜坡，切换 4 大测试区，右侧调参面板可导出 JSON 预设。', metrics: ['双预设 0ms 热切', '斜坡 Foot IK', '实时调参导出'] },
      { id: 'gpu-animtex', title: 'GPU AnimTexture 默认化 + 骨骼胶囊零回读粒子物理', badge: 'GPU蒙皮', href: './phase-m4-animtexture-physicsgpu-demo.html', summary: '角色默认走共享池 GPU AnimTexture（71 骨机甲自动 float32 防微颤），并直接把骨骼纹理喂给独立 GPU 粒子碰撞体实现 0 CPU 回读。', paramsHint: '对比 GPU VAT vs CPU 蒙皮计数，切换粒子数量观察 FT Statistics 实采读数。', metrics: ['千体 GPU 蒙皮', '71 骨 float32', '0 CPU 回读'] },
      { id: 'action-combat', title: '魂系 4 层动作混合（0ms 起手转蓄力）+ 全平台输入', badge: '魂系战斗', href: './phase-m5-action-combat-input-demo.html', summary: '纯 JSON ActionGraph 驱动 5 相位战斗（轻击/连击/跳劈/防反/71 骨双肩炮叠加），4 层 ≤5 槽 0 额外纹理槽，叠加单向统一输入与废土科幻触屏 UI。', paramsHint: '支持键鼠、手柄与 ?touchSim=1 触屏单主钮预览，可测蓄力升级与自动防御/跳跃。', metrics: ['0ms 转蓄力', '4层≤5采样槽', 'PC/手柄/触屏'] },
    ],
  },
  {
    id: 'camera-input',
    index: '06',
    name: '多相机渲染栈、第三人称相机与防眩晕操控',
    tagline: 'Base+Overlay 防穿墙、30Hz PiP 与 1P~4P 分屏共享 CSM、物理球体防穿墙与软视野走廊锁怪',
    accent: '#f472b6',
    features: [
      { id: 'multi-camera-stack-pip-splitscreen', title: 'v1.1.6 · 多相机渲染栈综合演示台（Base+Overlay 武器防穿墙 / 30Hz PiP / 1P~4P 分屏共享 CSM）', badge: 'v1.1.6·多相机栈', href: './v1160-multi-camera-stack-pip-splitscreen-demo.html', summary: '对标 Unity URP Camera Stack：Base+Overlay 独立清深彻底防止 1P 武器穿墙、30Hz 镜像后视镜 + 20Hz 俯视小地图零回读 GPU 双 RT、1P~4P 分屏自适应 FOV 整帧共享 1 次主光 CSM 阴影与 32-bit CullingMask 实时过滤。', paramsHint: '按 1/2/3/4 一键热切四大模式，A/B 切换 Overlay 清深防穿墙与 PiP 降频，勾选 32-bit 图层掩码并核验 4P 单帧 csm=1。', metrics: ['Base+Overlay防穿墙', '30Hz/20Hz双PiP', '4P共享1次CSM'] },
      { id: 'camera-sphere-lockon', title: '物理球体相机 + 室内防插地钻顶 + 老头环锁怪', badge: '0自动旋防晕', href: './v0610-camera-floor-lintel-roof-lockon-demo.html', summary: '默认严守 0 自动旋转防 3D 眩晕，地面/斜坡/门顶横梁真物理球体扫掠防穿面，大型遮挡贴角色侧、小型物自动屏门透明化。', paramsHint: '切换室内低顶/门框/4m Boss 锁怪场景，开关碰撞球调试线框。', metrics: ['0 自动漂移', '门口零抽搐', '4m Boss 双人框'] },
      { id: 'fttime-soft-lockon', title: 'FtTime 暂停模糊 + PointerLock 禁右键 + 软走廊锁怪', badge: '±15°零旋', href: './v0620-fttime-dual-editor-soft-lockon-demo.html', summary: 'ESC 多源暂停栈 + BoxBlur 柔和模糊（Editor 暂停自动豁免），PC 鼠标直控禁浏览器右键菜单，锁怪 ±15° 内区严格 Δyaw=0°。', paramsHint: '按 ESC 体验暂停模糊、移动目标观察 ±15° 软安全走廊零旋转响应。', metrics: ['BoxBlur 暂停', '全局禁右键', '±15° 零旋转'] },
    ],
  },
  {
    id: 'physics-ai-systems',
    index: '07',
    name: '物理内核、多线程与 AI/基础系统',
    tagline: '异步流式加载器、CCD/布娃娃、零拷贝 Worker XPBD、2.5D 分级流场寻路与坏档自愈存档',
    accent: '#fb923c',
    features: [
      { id: 'async-streaming-loader', title: 'v1.1.5 · 异步流式加载多策略可视化压测台（Worker 零拷贝 + 相机/视锥/速度预测 + 1.5ms 防冻上传）', badge: 'v1.1.5·流式加载', href: './v1150-async-streaming-loader-demo.html', summary: '独立核心组件 FTEngine/async-loader/ 实战压测台（宋韵敦煌默认主题）：64 空间 VM 簇区块实时着色展示未加载→Worker 解码(泥金)→分帧上传(秋香赭)→驻留就绪(汝窑青)→LRU 回收(暗朱砂)，同屏 A/B 对比 相机周围+视锥 3×+速度预测 vs 纯距离 vs FIFO，演示 180° 急转自动取消过时预取与 1.5ms 帧预算零冻结。', paramsHint: '一键切换三大流式策略对比波纹差异、拉动 0.5~4ms / 50ms 上传预算对照主线程峰值帧、触发 180° 急转自动取消 P3 预取与 LRU 淘汰。', metrics: ['真Worker零拷贝', '5大可组合策略', '1.5ms防冻+LRU'] },
      { id: 'physics-ragdoll', title: '物理套件（CCD 防隧穿 / 关节约束 / 13 骨休眠 Ragdoll）', badge: 'CCD+Ragdoll', href: './physics-phase-h3-demo.html', summary: '胶囊/15 轴 SAT OBB/高速子步 CCD 防穿薄墙，13 骨 Ragdoll 休眠烘焙 0 求解开销，触发器体积与零 DOM 物理线框。', paramsHint: '触发高速撞击、切换 Ragdoll 倒地休眠与碰撞体线框叠加显示。', metrics: ['120km/h 0隧穿', '休眠 0 开销', '0 第三方强依赖'] },
      { id: 'worker-xpbd', title: 'FTGraphics 薄 RHI + 零拷贝 WorkerJobSystem XPBD 粒子', badge: '0拷贝Worker', href: './phase-gc-jc-pipeline-xpbd-demo.html', summary: '5 行直连 pipeline.graphics 统一封装 WebGL2/WebGPU，配合 16B SoA Ping-Pong ArrayBuffer 零拷贝 Worker 与 WebGPU Compute 双轨 XPBD。', paramsHint: '切换粒子数（512~1024）与主线程/Worker 模式，实时验证 copiedBytes === 0。', metrics: ['copiedBytes=0', '5 行直连 RHI', 'Compute/Worker 双轨'] },
      { id: 'hff-spatial', title: '统一空间底盘 + 2.5D 多层建筑分级流场寻路', badge: '240+群怪', href: './scene-spatial-hff-demo.html', summary: 'SAH 线性 BVH + 4m/16m/64m 三尺度空间网格 + 室内外门洞 Portal 图，支撑 240+ 群怪跨楼梯寻路与群体分离。', paramsHint: '点击放置目标点或障碍物，实时观察宏观 Portal 路径与局部流场重算。', metrics: ['240+ 群怪流场', '2.5D 多层楼梯', '六方复用索引'] },
      { id: 'sdf-save-i18n', title: 'SaveSystem 校验自愈 + I18n 多语言 + 动画状态机', badge: 'L3三件套', href: './phase-l3b-save-i18n-anim-fsm-demo.html', summary: 'FNV-1a 校验和 + 脏档隔离自愈多槽存档、中英实时切语广播 + SDF 字库预热、带优先级与帧事件的 0 GC 动画状态机。', paramsHint: '在线篡改存档字节测试自愈隔离、一键切换 zh-CN/en-US、触发状态机连招帧事件。', metrics: ['坏档自动隔离', '热切多语言', '0 GC 状态机'] },
    ],
  },
  {
    id: 'editor-mcp',
    index: '08',
    name: 'FTEditor 2.0、跨端发布与远程真机调试',
    tagline: 'Unity/UE 双模编辑器、5平台 Build Profiles、远程设备 Debugger 与 20 工具 MCP',
    accent: '#818cf8',
    features: [
      { id: 'build-deploy-remote-debugger', title: 'v1.1.4 · Unity风格跨端打包发布 (5平台 Build Profiles) + 远程真机 Debugger 5标签工作台', badge: 'v1.1.4·发布&真机调试', href: './v1140-build-and-remote-debugger-demo.html', summary: '两大完全解耦独立引擎组件同屏实战：Unity 6 Build Profiles 三栏界面（5平台切换/Scenes排序/包体构成条形图/离线SVG二维码与ADB部署，Release严格0B剥离）+ 零依赖 RFC 6455 WebSocket 远程真机 Debugger（Profiler多轨曲线/Console远程指令/Hierarchy/Live Tuning毫秒调参/Capture远程抓帧）！', paramsHint: '切换远程 Debugger 5大标签实时调控左侧 3D 真机视口、远程抓帧或拉取场景树；切换至 Build Profiles 一键打包并生成局域网扫码 SVG 二维码。', metrics: ['5平台Build+离线QR', '5标签远程真机调试', 'Release 0B物理剥离'] },
      { id: 'fteditor-2', title: 'FTEditor 2.0 完整工作台（3D Gizmo / 9 分类大纲 / Console）', badge: '0 B发包剥离', href: './v0680-fteditor2-gizmo-console-seal-demo.html', summary: '默认极简不挡屏、Pause 自动展全套面板：Unity/UE 双控模式、9 分类大纲、InstancedMesh 单实例拾取、Q/W/E/R 3D Gizmo、Ctrl+Z/Y/D 与 Console。', paramsHint: '点 Pause 暂停，点选任意物体或单栋合批建筑，用 W/E/R 拖拽 Gizmo、Ctrl+Z 撤销。', metrics: ['Unity/UE 双模', '单实例拾取', '发布包 0 B'] },
      { id: 'ftengine-mcp', title: 'FTEngine MCP Server & Live Runtime Bridge（20 实时工具）', badge: 'AI直连引擎', href: './v0710-ftengine-mcp-demo.html', summary: '零外部重依赖纯 Node stdio MCP Server，开箱对接 SimpleMcpServer，让 AI Agent 实时读写场景树、变换物体、调光、抓 HD 截图与执行 Undo。', paramsHint: '展示本地 20 工具桥接状态、实时场景变换同步与受控白名单指令台。', metrics: ['20 核心工具', '0 重型依赖', '原生接 SimpleMcp'] },
      { id: 'gom-data-driven-editor', title: 'v1.1.0 · FtGameObject 数据驱动核心 + 零硬编码自动 UI & AI Agent 共编台', badge: 'v1.1.0·GOM', href: './v1100-data-driven-gameobject-editor-demo.html', summary: '融合 Unity 生命周期 × UE UProperty 反射/CDO 嵌套 Prefab 覆写 × AI-First FtSceneTransactionBus，人类 UI 与 AI Agent 共编同一份 JSON 真源并支持一键热替换脚本与 Ctrl+Z 撤销。', paramsHint: '点击顶部「模拟 AI Agent 发送 JSON 事务」观察左侧大纲、右侧蓝条覆写与 3D 视口毫秒级联动，并体验一键 Ctrl+Z 撤销。', metrics: ['零硬编码自动UI', '5项GOM MCP', 'CDO覆写+热替换'] },
    ],
  },
]);

export function flattenShowcaseFeatures() {
  const out = [];
  for (const dom of SHOWCASE_DOMAINS) {
    for (const feat of dom.features) {
      out.push({ ...feat, domainId: dom.id, domainName: dom.name, domainIndex: dom.index, domainAccent: dom.accent });
    }
  }
  return out;
}
