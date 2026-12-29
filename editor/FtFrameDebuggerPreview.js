// FtFrameDebuggerPreview.js — Frame Debugger 帧缓存实时预览画布、Pass 目标 RT 元数据与材质 ID 色卡辅助（FTEngine v1.0.7.0 · <=125L）。
// 零 Three.js 依赖、兼容 Node 无头单测；供 FtFrameDebuggerPanel 组合使用。

export const PASS_FRAMEBUFFER_DESCRIPTORS = Object.freeze({
  l3_chunk_bvh_dag_cull: { rtName: 'VmCullFeedback + TaskTiles (DAG/LOD 裁剪态)', defaultChannel: 'lod' },
  l4_hw_sw_hiz_raster: { rtName: '_CameraVisibilityBufferTexture (r32uint) + _CameraDepthAttachment', defaultChannel: 'meshlet' },
  l4_csm_shadow: { rtName: '_MainLightShadowmapTexture (depth32float × 3 Cascade)', defaultChannel: 'ss_shadow' },
  l4_csm_min_mip: { rtName: '_MainLightShadowMinMipTexture (rg32float Mip 金字塔)', defaultChannel: 'ss_shadow' },
  l5_tile_depth_lights: { rtName: '_CameraDepthTexture (r32float 合流深度) + 8×8 Tile 光列表', defaultChannel: 'normals' },
  l5_ss_gtao_contact: { rtName: '_ScreenSpaceOcclusionTexture (rgba8unorm · RGB=BentNormal A=AO)', defaultChannel: 'contact_shadow' },
  l5_ss_shadow_mask: { rtName: '_ScreenSpaceShadowmapTexture (rgba8unorm · PCSS+接触影)', defaultChannel: 'ss_shadow' },
  l5_tile_pbr_resolve: { rtName: '_CameraColorAttachmentA (rgba16float Linear HDR · PBR着色)', defaultChannel: 'lit' },
  l5_far_impostor: { rtName: '_CameraColorAttachmentA (含四轨混合着色与八面体 Impostor)', defaultChannel: 'lit' },
  l5_water_transparent: { rtName: '_CameraColorAttachmentB (含折射水体与透明叠层)', defaultChannel: 'lit' },
  atmosphere_sky: { rtName: '_AtmosphereSkyViewLut + _VolumetricFogFroxel → _CameraColorTexture', defaultChannel: 'lit' },
  box_decals: { rtName: '_CameraColorTexture (叠加 Box-Volume 实例化贴花)', defaultChannel: 'lit' },
  soft_particles: { rtName: '_CameraColorTexture (叠加深度软淡出粒子)', defaultChannel: 'lit' },
  dynamic_gi: { rtName: '_CameraColorTexture (叠加动态 GI 漫反射)', defaultChannel: 'lit' },
  hiz_ssr: { rtName: '_CameraColorTexture (叠加 Hi-Z 屏幕空间反射)', defaultChannel: 'lit' },
  simple_bloom: { rtName: '_CameraColorTexture (叠加 Simple Bloom 泛光)', defaultChannel: 'lit' },
  simple_dof: { rtName: '_CameraColorTexture (叠加 Simple DOF 景深)', defaultChannel: 'lit' },
  l6_tsr_framegen_blit: { rtName: 'Swapchain Backbuffer (FT-TSR / FrameGen / ACES Gamma 终帧)', defaultChannel: 'lit' },
});

export const DEFAULT_MATERIAL_ID_LEGEND = Object.freeze([
  { id: 0, color: '#3b82f6', name: '白大理石' },
  { id: 1, color: '#f97316', name: '红褐岩崖' },
  { id: 2, color: '#10b981', name: '风化灰石' },
  { id: 3, color: '#ef4444', name: '铸造古铜' },
  { id: 4, color: '#a855f7', name: '秋叶林地' },
  { id: 5, color: '#ea580c', name: '红砂岩壁' },
  { id: 6, color: '#06b6d4', name: '苔藓乱石' },
  { id: 7, color: '#ec4899', name: '鹅卵石路' },
  { id: 8, color: '#84cc16', name: '哥特石雕' },
  { id: 9, color: '#facc15', name: '海岸乱石' },
  { id: 10, color: '#60a5fa', name: 'Jackie贴图' },
]);

export function resolvePassFramebufferInfo(featureId, channelMode) {
  const desc = PASS_FRAMEBUFFER_DESCRIPTORS[featureId] || {
    rtName: '_CameraColorTexture (rgba16float 中间帧缓存)',
    defaultChannel: 'lit',
  };
  const modeSuffix = channelMode && channelMode !== 'lit' ? ` · 通道覆写: ${channelMode}` : '';
  return {
    rtLabel: `${desc.rtName}${modeSuffix}`,
    defaultChannel: desc.defaultChannel,
  };
}

/** 创建帧缓存实时预览视图组件（含 Canvas 抓取与材质 ID 色卡）。 */
export function createFrameDebuggerPreviewWidget(documentObject, { materialLegend = DEFAULT_MATERIAL_ID_LEGEND } = {}) {
  const wrapper = documentObject.createElement('div');
  wrapper.className = 'ft-fd-preview-wrap';

  const caption = documentObject.createElement('div');
  caption.className = 'ft-fd-preview-cap';
  caption.textContent = '帧缓存预览：等待捕获…';

  const canvas = documentObject.createElement('canvas');
  canvas.className = 'ft-fd-preview-canvas';
  canvas.width = 360;
  canvas.height = 192;

  const legendElement = documentObject.createElement('div');
  legendElement.className = 'ft-fd-mat-legend';
  legendElement.style.display = 'none';
  for (const item of materialLegend) {
    const chip = documentObject.createElement('span');
    chip.className = 'ft-fd-mat-chip';
    const dot = documentObject.createElement('i');
    dot.style.background = item.color;
    chip.append(dot, documentObject.createTextNode(`${item.id}:${item.name}`));
    legendElement.appendChild(chip);
  }

  wrapper.append(caption, legendElement, canvas);

  const ctx2d = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
  let lastCaptureMs = 0;

  function updateMeta({ selectedFeature, isCapturing, channelMode }) {
    if (selectedFeature) {
      const info = resolvePassFramebufferInfo(selectedFeature.id, channelMode);
      caption.textContent = `帧缓存: ${info.rtLabel}`;
    } else {
      caption.textContent = isCapturing ? '帧缓存预览：实时同步中' : '帧缓存预览（点击左侧任意 Pass 冻结查看该步帧缓存）';
    }
    legendElement.style.display = channelMode === 'material' ? 'flex' : 'none';
  }

  function captureFromSourceCanvas(sourceCanvas, { force = false } = {}) {
    if (!ctx2d || !sourceCanvas) return false;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!force && now - lastCaptureMs < 110) return false;
    const srcW = Number(sourceCanvas.width) || 0;
    const srcH = Number(sourceCanvas.height) || 0;
    if (srcW <= 0 || srcH <= 0) return false;
    const targetW = 360;
    const targetH = Math.max(120, Math.min(220, Math.round((targetW * srcH) / srcW)));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    try {
      ctx2d.drawImage(sourceCanvas, 0, 0, targetW, targetH);
      lastCaptureMs = now;
      return true;
    } catch (error) {
      console.debug?.('[FrameDebugger] 帧缓存预览抓取跳过:', error?.message || error);
      return false;
    }
  }

  return {
    element: wrapper,
    canvas,
    updateMeta,
    captureFromSourceCanvas,
  };
}
