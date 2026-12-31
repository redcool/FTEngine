// showcase-curated-manifest.js — FTEngine 全景展示台 5 大引擎域 × 15 旗舰策划真源（决策 #154/#156 · <=200L · 0 Emoji · 0 盘符）。
// 零回归架构：仅以 ID 引用 showcase-catalog.js（保持其 8 域 38 项兼容导出原样不动），将全量 38 项清晰分流为：
//   Tier 1: 5 大引擎能力域 × 3 = 15 王牌旗舰台（含 v1150 异步流式加载台入域 03）
//   Tier 2: 1 项独立垂直切片（v1110，走独立 .bat 入口，不混入引擎主菜单）
//   Tier 3: 22 项历史技术演进与专项归档（100% 保留物理文件、搜索召回与 ?feature= 深链直达）

const SVG_NS = 'http://www.w3.org/2000/svg';
const ICON_SPECS = Object.freeze({
  layers: [['polygon', { points: '12 2 2 7 12 12 22 7 12 2' }], ['polyline', { points: '2 12 12 17 22 12' }], ['polyline', { points: '2 17 12 22 22 17' }]],
  droplet: [['path', { d: 'M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z' }]],
  sun: [['circle', { cx: '12', cy: '12', r: '4' }], ['path', { d: 'M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41' }]],
  cpu: [['rect', { x: '4', y: '4', width: '16', height: '16', rx: '2' }], ['rect', { x: '9', y: '9', width: '6', height: '6' }], ['path', { d: 'M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3' }]],
  sliders: [['line', { x1: '4', y1: '21', x2: '4', y2: '14' }], ['line', { x1: '4', y1: '10', x2: '4', y2: '3' }], ['line', { x1: '12', y1: '21', x2: '12', y2: '12' }], ['line', { x1: '12', y1: '8', x2: '12', y2: '3' }], ['line', { x1: '20', y1: '21', x2: '20', y2: '16' }], ['line', { x1: '20', y1: '12', x2: '20', y2: '3' }], ['line', { x1: '1', y1: '14', x2: '7', y2: '14' }], ['line', { x1: '9', y1: '8', x2: '15', y2: '8' }], ['line', { x1: '17', y1: '16', x2: '23', y2: '16' }]],
  grid: [['rect', { x: '3', y: '3', width: '7', height: '7', rx: '1' }], ['rect', { x: '14', y: '3', width: '7', height: '7', rx: '1' }], ['rect', { x: '14', y: '14', width: '7', height: '7', rx: '1' }], ['rect', { x: '3', y: '14', width: '7', height: '7', rx: '1' }]],
  archive: [['polyline', { points: '21 8 21 21 3 21 3 8' }], ['rect', { x: '1', y: '3', width: '22', height: '5', rx: '1' }], ['line', { x1: '10', y1: '12', x2: '14', y2: '12' }]],
  external: [['path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' }], ['polyline', { points: '15 3 21 3 21 9' }], ['line', { x1: '10', y1: '14', x2: '21', y2: '3' }]],
  play: [['polygon', { points: '6 4 20 12 6 20 6 4' }]],
  compass: [['circle', { cx: '12', cy: '12', r: '9' }], ['polygon', { points: '16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76' }]],
});

export function createShowcaseSvgIcon(name, doc = document, size = 14, color = 'currentColor') {
  if (!doc || typeof doc.createElementNS !== 'function') return null;
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', color);
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.flexShrink = '0';
  for (const [tag, attrs] of (ICON_SPECS[name] || ICON_SPECS.grid)) {
    const node = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    svg.appendChild(node);
  }
  return svg;
}

export const SHOWCASE_CURATED_DOMAINS = Object.freeze([
  Object.freeze({
    id: 'render-tracks', index: '01', name: '四大渲染轨与极限规模', icon: 'layers',
    accent: 'var(--ft-accent,#5A8FA3)', tint: 'rgba(90,143,163,0.16)', meta: 'WebGPU + WebGL2',
    tagline: 'FT-VM 虚拟微网格、5万 GPU-Instance、跨材质 StaticBatch 与 SRP 逐物单靶基准',
    items: Object.freeze([
      Object.freeze({ id: 'full-engine-capstone-v1170', shortTitle: 'v1.1.7 14 域全栈示范台 (A/B+PIE)', tag: '14域全栈', sub: '同场景 WebGPU↔WebGL2 + PIE 回滚 + Timeline + 火焰图', loadLabel: '320ms', heavy: false, editorCapability: 'full', autoCollapseSidebar: true }),
      Object.freeze({ id: 'unified-4track-webgpu-hybrid', shortTitle: 'v1.0.0 四轨统一 WebGPU 单靶', tag: '4轨单靶', sub: 'VM + 5万 Instance + 1-DC Batch + 3D Impostor', loadLabel: '3.5s', heavy: true, editorCapability: 'inspect', autoCollapseSidebar: false }),
      Object.freeze({ id: 'real-nanite-scans-lucy-valley', shortTitle: 'FT-VM 真扫描与光照总台', tag: 'FT-VM', sub: '8叉BVH 峡谷/Lucy/Jackie + Sky1/PCSS/三档GI', loadLabel: '3.6s', heavy: true, editorCapability: 'full', autoCollapseSidebar: false }),
    ]),
  }),
  Object.freeze({
    id: 'materials-water-fur', index: '02', name: '材质、水体与毛发', icon: 'droplet',
    accent: '#68A49B', tint: 'rgba(104,164,155,0.16)', meta: '首帧 ≤247ms',
    tagline: 'FTWater 2.0 双轨海洋、6 变体零宏 FT_PBR 全能质感与 1-DC WBOIT 壳毛发',
    items: Object.freeze([
      Object.freeze({ id: 'ftwater2-dual-track', shortTitle: 'FTWater 2.0 双轨海洋 + Sky1', tag: 'FFT∥64帧', sub: 'Crest 7环 Clipmap + 翡翠 SSS + 异步贴图热换', loadLabel: '157ms', heavy: false, editorCapability: 'inspect', autoCollapseSidebar: false }),
      Object.freeze({ id: 'ftpbr-pbr1-full', shortTitle: 'FT_PBR 6 变体全能质感', tag: '6变体', sub: '3层 4S 皮肤 / GGX Aniso / CharlieD / ThinFilm', loadLabel: '247ms', heavy: false, editorCapability: 'inspect', autoCollapseSidebar: false }),
      Object.freeze({ id: 'ftfur-wboit-dual', shortTitle: 'FT_Fur WBOIT 多层壳毛发', tag: 'WBOIT', sub: '1-DC 4~16 层壳毛发 · AlphaTest vs 柔毛对照', loadLabel: '163ms', heavy: false, editorCapability: 'inspect', autoCollapseSidebar: false }),
    ]),
  }),
  Object.freeze({
    id: 'lighting-post-world', index: '03', name: '光照、后效与大世界流式', icon: 'sun',
    accent: 'var(--ft-gold,#C49B5C)', tint: 'rgba(196,155,92,0.15)', meta: '全员 <710ms',
    tagline: 'v1150 异步流式加载多策略台、WebGL2 2-DC 移动地形生态与真深度后效全家桶',
    items: Object.freeze([
      Object.freeze({ id: 'async-streaming-loader', shortTitle: 'v1.1.5 异步流式加载多策略台', tag: '流式加载', sub: 'Worker 零拷贝 + 相机/视锥/速度预测 + 1.5ms 防冻', loadLabel: '280ms', heavy: false, editorCapability: 'inspect', autoCollapseSidebar: false }),
      Object.freeze({ id: 'webgl2-2dc-cdlod-vdm', shortTitle: 'WebGL2 2-DC 峡谷与 VDM 生态', tag: '2-DC', sub: '1-DC 0缝 CDLOD 地形 + 1-DC 8类 VDM 移动保底', loadLabel: '191ms', heavy: false, editorCapability: 'none', autoCollapseSidebar: false }),
      Object.freeze({ id: 'postprocess-sspr', shortTitle: '后效全家桶 (GTAO/Bloom/SSPR)', tag: 'PostFX', sub: '真深度 GTAO / ACES / Half-Pixel AA / LUT / DRS', loadLabel: '701ms', heavy: false, editorCapability: 'inspect', autoCollapseSidebar: false }),
    ]),
  }),
  Object.freeze({
    id: 'feel-camera-physics', index: '04', name: '手感、相机与物理内核', icon: 'cpu',
    accent: '#8E96B8', tint: 'rgba(142,150,184,0.16)', meta: '全员 <450ms',
    tagline: 'UE5 标杆运动手感练功房、0 自动旋转防晕球体相机与 CCD/13 骨休眠 Ragdoll',
    items: Object.freeze([
      Object.freeze({ id: 'ue5-feel-gym', shortTitle: 'UE5 标杆运动手感练功房', tag: 'UE5手感', sub: 'Lyra/Souls 0ms 热切 · Foot IK / Lean / TurnInPlace', loadLabel: '450ms', heavy: false, editorCapability: 'inspect', autoCollapseSidebar: false }),
      Object.freeze({ id: 'multi-camera-stack-pip-splitscreen', shortTitle: 'v1.1.6 多相机栈 · PiP / 4P 分屏', tag: '多相机栈', sub: 'Base+Overlay 防穿墙 · 30Hz 双 PiP · 4P 共享单次 CSM', loadLabel: '240ms', heavy: false, editorCapability: 'inspect', autoCollapseSidebar: false }),
      Object.freeze({ id: 'physics-ragdoll', shortTitle: '物理套件 (CCD / 13 骨 Ragdoll)', tag: 'CCD', sub: '120km/h 零隧穿子步 + 休眠 0 开销 + 关节约束', loadLabel: '328ms', heavy: false, editorCapability: 'none', autoCollapseSidebar: false }),
    ]),
  }),
  Object.freeze({
    id: 'editor-build-mcp', index: '05', name: 'FTEditor 3.0、发布与 AI', icon: 'sliders',
    accent: 'var(--ft-play,#5A9478)', tint: 'rgba(90,148,120,0.16)', meta: '发包 0 B 剥离',
    tagline: '数据驱动 GOM 共编台、5 平台 Build Profiles + 远程真机调试与 20 工具 MCP',
    items: Object.freeze([
      Object.freeze({ id: 'gom-data-driven-editor', shortTitle: 'v1.1.0 GOM 对象模型 & AI 共编台', tag: 'GOM', sub: '8 大 ECS SoA + 零硬编码 UI + 事务 Undo/Redo', loadLabel: '334ms', heavy: false, editorCapability: 'full', autoCollapseSidebar: true }),
      Object.freeze({ id: 'build-deploy-remote-debugger', shortTitle: 'v1.1.4 5 平台发布 & 远程调试台', tag: '5平台', sub: '离线 SVG 二维码部署 + RFC 6455 5 标签真机调试', loadLabel: '291ms', heavy: false, editorCapability: 'full', autoCollapseSidebar: true }),
      Object.freeze({ id: 'ftengine-mcp', shortTitle: 'FTEngine MCP 20 工具实时桥接', tag: 'MCP·20', sub: '零重依赖 stdio 服务 · AI 实时操纵场景与抓图', loadLabel: '188ms', heavy: false, editorCapability: 'inspect', autoCollapseSidebar: false }),
    ]),
  }),
]);

export const SHOWCASE_INDEPENDENT_SLICES = Object.freeze([
  Object.freeze({ id: 'souls-dark-fantasy-slice', label: 'v1110 暗黑奇幻原型切片', launcher: 'startDarkFantasySlice.bat', kind: 'prototype_slice' }),
]);

export const SHOWCASE_PROJECT_ENTRIES = Object.freeze([
  Object.freeze({ label: 'FeiTuGameWorld 垂直切片', launcher: 'startDarkSoulsSlice.bat' }),
  Object.freeze({ label: '5 大业务游戏仓独立入口', launcher: '<GameRepo>/startGame.bat' }),
]);

export const SHOWCASE_LEGACY_ARCHIVE = Object.freeze([
  Object.freeze({ id: 'ft-srp-batcher-statues', ver: 'v1130', group: '渲染与规模', reason: '2K 异构扫描雕像 FT-SRPBatcher 专项压测台（域 01 旗舰位升级纳入 v1170 全栈示范台）' }),
  Object.freeze({ id: 'ft-instance-all-in-one', ver: 'v0960', group: '渲染与规模', reason: 'FT-Instance 全家族专项验证台（常规展示由 v1000 代表）' }),
  Object.freeze({ id: 'ft-staticbatch-singleobject', ver: 'v0970', group: '渲染与规模', reason: 'StaticBatch / SingleObject 合并归档（由 v1000/v1130 覆盖）' }),
  Object.freeze({ id: 'virtual-mesh-billion-csm-pbr', ver: 'v0840', group: '渲染与规模', reason: '38B~100B 废土烤机里程碑（主力升级至 v0920）' }),
  Object.freeze({ id: 'bench-100k-3mode', ver: 'v0760', group: '渲染与规模', reason: '100K 球体三轨跑分专项（保留无锁 .bat 与深链直达）' }),
  Object.freeze({ id: 'ftwater-powerwater', ver: 'v0880', group: '材质与着色', reason: '1 代水体实验页（已被 v1120 FTWater 2.0 超集覆盖）' }),
  Object.freeze({ id: 'ftpbr-6variant', ver: 'v0730', group: '材质与着色', reason: '6 变体 Early-Z 压测（材质全景由 v0880 全能台代表）' }),
  Object.freeze({ id: 'pso-warmup', ver: 'v0720', group: '材质与着色', reason: 'PSO 冷预热里程碑（已底座化接入 FtLoadingFlow）' }),
  Object.freeze({ id: 'ktx2-mip', ver: 'KTX2', group: '材质与着色', reason: 'KTX2 硬件压缩纹理与显存 LRU 专项调试台' }),
  Object.freeze({ id: 'trail-hitstop', ver: 'L3A', group: '材质与着色', reason: '丝带刀光与顿帧里程碑（已下沉并入项目战斗切片）' }),
  Object.freeze({ id: 'sh16-ibl', ver: 'v0640', group: '光照与世界', reason: 'SH16/SH9 + IBL 昼夜对照（域 03 旗舰位纳入 v1150，能力已入 v0920）' }),
  Object.freeze({ id: 'csm-vram-audio', ver: 'v0690', group: '光照与世界', reason: '3 级 CSM + VRAM LRU（已全面集成至 v0920/v1000）' }),
  Object.freeze({ id: 'sky-clouds-fog', ver: 'G1', group: '光照与世界', reason: '早期云雾双算法（已由 v0920 Sky1 + SphereFog 替代）' }),
  Object.freeze({ id: 'instanced-lod', ver: 'v0700', group: '光照与世界', reason: 'FTEngine Lite 3 行接入专项基准台' }),
  Object.freeze({ id: 'terrain-rvt', ver: 'F1', group: '光照与世界', reason: '实时弹坑与 8 层 RVT 地形专项台' }),
  Object.freeze({ id: 'water-foliage', ver: 'F2', group: '光照与世界', reason: '一场三用踩草涟漪交互生态专项台' }),
  Object.freeze({ id: 'gpu-animtex', ver: 'M4', group: '动画与内核', reason: 'FTAT v2 GPU 骨骼纹理与骨骼胶囊粒子专项台' }),
  Object.freeze({ id: 'action-combat', ver: 'M5', group: '动画与内核', reason: '魂系 4 层战斗原型（已被 v1110 独立切片吸收）' }),
  Object.freeze({ id: 'camera-sphere-lockon', ver: 'v0610', group: '动画与内核', reason: '物理球体防晕相机与锁怪（域 04 旗舰位升级纳入 v1160 多相机栈）' }),
  Object.freeze({ id: 'fttime-soft-lockon', ver: 'v0620', group: '动画与内核', reason: 'FtTime 暂停模糊与禁右键（已全站底座化）' }),
  Object.freeze({ id: 'worker-xpbd', ver: 'GC/JC', group: '动画与内核', reason: '零拷贝 Worker XPBD 与薄 RHI 专项台' }),
  Object.freeze({ id: 'hff-spatial', ver: 'HFF', group: '动画与内核', reason: '2.5D 分级流场 240+ 群怪寻路专项台', autoCollapseSidebar: true }),
  Object.freeze({ id: 'sdf-save-i18n', ver: 'L3B', group: '动画与内核', reason: 'L3 坏档自愈存档 / I18n / 动画状态机基础验证台' }),
  Object.freeze({ id: 'fteditor-2', ver: 'v0680', group: '编辑器历史', reason: 'FTEditor 2.0 历史工作台（已升级至 v1100/v0920）' }),
]);

export const SHOWCASE_CURATION_KPIS = Object.freeze([
  Object.freeze({ k: '旗舰目录精炼', badge: '-61%', v: '5 域 · 15 台', s: '原 8 域 38 页 → 零滚动条直达', tone: 'accent' }),
  Object.freeze({ k: '全页真机体检', badge: '100%', v: '38/38 PASS', s: '0 黑屏 · 12/15 旗舰 <710ms 秒开', tone: 'play' }),
  Object.freeze({ k: '根目录 .bat 收编', badge: '-50%', v: '8 → 4 脚本', s: '唯一展示台 + 跑分 + 独立切片 + QA', tone: 'gold' }),
  Object.freeze({ k: '历史归档零失联', badge: 'DemoHub', v: '22 + 50 页', s: '全量保留文件 · ?feature= 深链直达', tone: 'accent' }),
]);

export function resolveCuratedShowcaseModel(allCatalogFeatures = []) {
  const byId = new Map(allCatalogFeatures.map((f) => [f.id, f]));
  const domains = SHOWCASE_CURATED_DOMAINS.map((dom) => ({
    ...dom,
    features: dom.items.map((it) => {
      const base = byId.get(it.id);
      if (!base) return null;
      return { ...base, ...it, tier: 'flagship', curatedDomainId: dom.id, curatedDomainIndex: dom.index, curatedDomainName: dom.name, domainIndex: dom.index, domainName: dom.name };
    }).filter(Boolean),
  }));
  const slices = SHOWCASE_INDEPENDENT_SLICES.map((sl) => {
    const base = byId.get(sl.id);
    return base ? { ...base, ...sl, tier: 'slice', domainIndex: '切片', domainName: '独立垂直切片', autoCollapseSidebar: false } : null;
  }).filter(Boolean);
  const archives = SHOWCASE_LEGACY_ARCHIVE.map((ar) => {
    const base = byId.get(ar.id);
    return base ? { ...base, ...ar, tier: 'archive', domainIndex: '归档', domainName: `历史归档 · ${ar.group}`, autoCollapseSidebar: Boolean(ar.autoCollapseSidebar) } : null;
  }).filter(Boolean);
  const featureById = new Map();
  for (const d of domains) for (const f of d.features) featureById.set(f.id, f);
  for (const s of slices) featureById.set(s.id, s);
  for (const a of archives) featureById.set(a.id, a);
  for (const raw of allCatalogFeatures) if (!featureById.has(raw.id)) featureById.set(raw.id, { ...raw, tier: 'archive', domainIndex: '归档', domainName: '历史归档' });
  return { domains, slices, archives, featureById, flagshipCount: domains.reduce((n, d) => n + d.features.length, 0) };
}
