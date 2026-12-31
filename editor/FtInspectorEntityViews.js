// FtInspectorEntityViews.js — FTEditor 全对象属性检视子视图（DirectionalLight 任意角自由旋转 / Point&Spot / Camera / AudioSource / GiVolume / FT_PBR Mesh · 0 Emoji · <=320L）。
// 工程铁律：0 innerHTML（全 createElement + textContent）、0 Emoji、0 空 catch、0 盘符，随 editor/ 在 --release 中严格 0 B 物理剥离。

export function rgb01ToHex(rgb) {
  const c = (v) => Math.max(0, Math.min(255, Math.round((Number(v) || 0) * 255))).toString(16).padStart(2, '0');
  return `#${c(rgb?.[0])}${c(rgb?.[1])}${c(rgb?.[2])}`;
}

export function hexToRgb01(hex) {
  const s = String(hex || '#ffffff').replace('#', '');
  if (s.length !== 6) return [1, 1, 1];
  return [parseInt(s.slice(0, 2), 16) / 255, parseInt(s.slice(2, 4), 16) / 255, parseInt(s.slice(4, 6), 16) / 255];
}

/** Tanner Helland 近似黑体色温 (2000K~12000K) 转归一化线性感 RGB [0..1]。 */
export function kelvinToRgb01(kelvin = 5800) {
  const t = Math.max(20, Math.min(120, (Number(kelvin) || 5800) / 100));
  const r = t <= 66 ? 1.0 : Math.max(0, Math.min(1, (329.6987 * Math.pow(t - 60, -0.1332)) / 255));
  const g = t <= 66
    ? Math.max(0, Math.min(1, (99.4708 * Math.log(t) - 161.1196) / 255))
    : Math.max(0, Math.min(1, (288.1222 * Math.pow(t - 60, -0.0755)) / 255));
  const b = t >= 66 ? 1.0 : (t <= 19 ? 0.0 : Math.max(0, Math.min(1, (138.5177 * Math.log(t - 10) - 305.0448) / 255)));
  return [Number(r.toFixed(3)), Number(g.toFixed(3)), Number(b.toFixed(3))];
}

function appendCheckRow(el, sec, labelText, checked, datasetKey, onChange) {
  const row = el('div', '');
  row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:5px;font-size:11px;color:var(--ft-text-1,#DED9CE);';
  if (row.dataset) { row.dataset.ftCtrlRow = 'check'; row.dataset.ftSearchText = String(labelText || datasetKey).toLowerCase(); row.dataset.ftModified = '1'; }
  const chk = Object.assign(el('input'), { type: 'checkbox', checked: Boolean(checked) });
  if (datasetKey) chk.dataset.ftInspField = datasetKey;
  chk.addEventListener('change', () => onChange?.(Boolean(chk.checked)));
  row.append(el('span', '', labelText), chk);
  sec.appendChild(row);
  return chk;
}

function appendColorRow(el, sec, labelText, rgb3, datasetKey, onChange, defaultRgb3 = [1, 1, 1]) {
  const row = el('div', 'ft-insp-row');
  if (row.dataset) { row.dataset.ftCtrlRow = 'color'; row.dataset.ftSearchText = String(labelText || datasetKey).toLowerCase(); }
  const hex = rgb01ToHex(rgb3 || [1, 1, 1]);
  const defHex = rgb01ToHex(defaultRgb3 || [1, 1, 1]);
  const inp = Object.assign(el('input'), { type: 'color', value: hex });
  if (datasetKey) inp.dataset.ftInspField = datasetKey;
  inp.style.cssText = 'width:100%;height:22px;border:none;background:transparent;cursor:pointer;';
  const valLbl = el('span', 'val', hex);
  const resetBtn = Object.assign(el('button', 'ft-insp-rst', '↺'), { type: 'button', title: `恢复默认颜色 (${defHex})` });
  if (datasetKey) resetBtn.dataset.ftInspReset = datasetKey;
  const syncReset = () => {
    const mod = String(inp.value).toLowerCase() !== defHex.toLowerCase();
    if (row.dataset) row.dataset.ftModified = mod ? '1' : '0';
    if (resetBtn?.classList?.toggle) resetBtn.classList.toggle('is-modified', mod);
    else if (resetBtn?.classList) { if (mod) resetBtn.classList.add?.('is-modified'); else resetBtn.classList.remove?.('is-modified'); }
  };
  syncReset();
  inp.addEventListener('input', () => { valLbl.textContent = inp.value; syncReset(); onChange?.(hexToRgb01(inp.value), inp.value); });
  resetBtn.addEventListener('click', () => { inp.value = defHex; valLbl.textContent = defHex; syncReset(); onChange?.(hexToRgb01(defHex), defHex); });
  row.append(el('label', '', labelText), inp, valLbl, resetBtn);
  sec.appendChild(row);
  return { inp, valLbl, resetBtn, syncReset };
}

function appendEntityActionFoot(el, sec, entity, { onFocusEntity, onDeleteEntity, extraButtons = [] }) {
  const row = el('div', 'ft-insp-btns');
  for (const b of extraButtons) if (b) row.appendChild(b);
  if (onFocusEntity) {
    const btnF = el('button', 'ft-insp-btn', '聚焦定位 (F)');
    btnF.dataset.ftInspAction = 'focus';
    btnF.addEventListener('click', () => onFocusEntity(entity));
    row.appendChild(btnF);
  }
  if (onDeleteEntity && entity.deletable !== false) {
    const btnDel = el('button', 'ft-insp-btn warn', '删除');
    btnDel.dataset.ftInspAction = 'delete';
    btnDel.addEventListener('click', () => onDeleteEntity(entity));
    row.appendChild(btnDel);
  }
  if (row.children.length > 0) sec.appendChild(row);
}

/** 渲染 6 大非后效实体类型（DirectionalLight / Light / Camera / AudioSource / GiVolume / FT_PBR Mesh）完整属性面板。 */
export function renderInspectorEntitySections({
  el, bodyEl, selection, updateSelection, createSecHeader, appendSlider, appendVec3Row, refresh,
  callbacks = {},
}) {
  const {
    getMaterial, onMaterialChange, onResetMaterial, onEnableSsr,
    onDirectionalLightChange, onLightChange, onCameraChange, onAudioChange, onGiVolumeChange,
    onFocusEntity, onDeleteEntity, onCreateDirectionalLight,
  } = callbacks;

  if (selection.kind === 'directional_light_missing') {
    const sec = el('div', 'ft-insp-sec');
    sec.appendChild(createSecHeader('场景无主方向光', '0 平行光', true));
    sec.appendChild(el('div', 'ft-insp-meta', '当前场景已移除主方向光，主平行光强度严格归零（sunIntensity = 0），天空处于诚实无主光暗夜态。'));
    if (onCreateDirectionalLight) {
      const btns = el('div', 'ft-insp-btns');
      const bAdd = el('button', 'ft-insp-btn', '+ 放置 DirectionalLight 主方向光');
      bAdd.dataset.ftInspAction = 'create_directional_light';
      bAdd.addEventListener('click', () => onCreateDirectionalLight());
      btns.appendChild(bAdd);
      sec.appendChild(btns);
    }
    bodyEl.appendChild(sec);
    return;
  }

  // 1. DirectionalLight（解除 Elevation [-10, 85] 死锁：允许任意角度自由输入 + ↺ 复原默认 + 手动「设为太阳」开关）
  if (selection.kind === 'directional_light') {
    const dSec = el('div', 'ft-insp-sec');
    const isOn = selection.enabled !== false;
    const isSun = Boolean(selection.isPrimarySun);
    dSec.appendChild(createSecHeader('DirectionalLight · 主方向光', isOn ? (isSun ? '主太阳·自由旋转+CSM' : '自由旋转+CSM') : '已禁用(零平行光)'));
    const emitDir = (patch) => { const next = updateSelection(patch); onDirectionalLightChange?.(next.id, patch, next); };
    appendCheckRow(el, dSec, 'Enabled 启用主平行光 (关则归零)', isOn, 'dirLight.enabled', (v) => { emitDir({ enabled: v }); refresh(); });
    const sunLabel = isSun ? '设为太阳 (驱动天空+CSM · 手动指定)' : '设为太阳 (驱动天空+CSM · 自动最亮)';
    appendCheckRow(el, dSec, sunLabel, isSun, 'dirLight.isPrimarySun', (v) => { emitDir({ isPrimarySun: v }); refresh(); });
    appendSlider(dSec, 'Elevation 高度°', selection.elevationDeg ?? 26, -180, 180, 1, (v) => emitDir({ elevationDeg: v }), 'dirLight.elevationDeg', selection.defaultElevationDeg ?? 26);
    appendSlider(dSec, 'Azimuth 方位°', selection.azimuthDeg ?? 35, -180, 180, 1, (v) => emitDir({ azimuthDeg: v }), 'dirLight.azimuthDeg', selection.defaultAzimuthDeg ?? 35);
    const colCtl = appendColorRow(el, dSec, 'Color 主光颜色', selection.color || [1, 0.93, 0.82], 'dirLight.color', (rgb) => emitDir({ color: rgb }), [1, 0.93, 0.82]);
    appendSlider(dSec, 'Kelvin 色温(K)', selection.temperatureK ?? 5600, 2200, 10000, 100, (k) => {
      const rgb = kelvinToRgb01(k);
      colCtl.inp.value = rgb01ToHex(rgb); colCtl.valLbl.textContent = colCtl.inp.value; colCtl.syncReset();
      emitDir({ temperatureK: k, color: rgb });
    }, 'dirLight.temperatureK', selection.defaultTemperatureK ?? 5600);
    appendSlider(dSec, 'Intensity 强度', selection.intensity ?? 3.1, 0.0, 10.0, 0.05, (v) => emitDir({ intensity: v }), 'dirLight.intensity', selection.defaultIntensity ?? 3.1);
    appendCheckRow(el, dSec, 'Cast Shadow 主光 CSM 阴影', selection.castShadow !== false, 'dirLight.castShadow', (v) => emitDir({ castShadow: v }));
    appendSlider(dSec, 'Shadow Soft 柔度', selection.shadowSoftness ?? 1.2, 0.1, 4.0, 0.1, (v) => emitDir({ shadowSoftness: v }), 'dirLight.shadowSoftness', selection.defaultShadowSoftness ?? 1.2);
    appendEntityActionFoot(el, dSec, selection, { onFocusEntity, onDeleteEntity });
    bodyEl.appendChild(dSec);
    return;
  }

  // 2. PointLight / SpotLight（BoxLight Lisyarus 衰减 + 双锥角 + 局部实时阴影，无硬截断自由输入）
  if (selection.kind === 'light') {
    const lSec = el('div', 'ft-insp-sec');
    const isSpot = selection.lightType === 'spot' || selection.type === 'spot';
    lSec.appendChild(createSecHeader('Light · BoxLight 局部光源', isSpot ? 'Spot (双锥+1层影)' : 'Point (双聚光2层影)'));
    const emitL = (patch) => { const next = updateSelection(patch); onLightChange?.(next.id, patch, next); };
    appendCheckRow(el, lSec, 'Enabled 启用光源', selection.enabled !== false, 'light.enabled', (v) => emitL({ enabled: v }));
    appendColorRow(el, lSec, 'Color 光源颜色', selection.color || [1, 0.85, 0.6], 'light.color', (rgb) => emitL({ color: rgb }), [1, 0.85, 0.6]);
    appendSlider(lSec, 'Intensity 强度', selection.intensity ?? 8.5, 0.0, 60.0, 0.5, (v) => emitL({ intensity: v }), 'light.intensity', selection.defaultIntensity ?? 8.5);
    appendSlider(lSec, 'Radius 半径m', selection.baseRadius ?? selection.radius ?? 20, 1.5, 140.0, 0.5, (v) => emitL({ baseRadius: v, radius: v }), 'light.radius', selection.defaultRadius ?? 20);
    appendSlider(lSec, 'Falloff 斜率', selection.falloff ?? 4.0, 0.0, 24.0, 0.25, (v) => emitL({ falloff: v }), 'light.falloff', selection.defaultFalloff ?? 4.0);
    if (isSpot) {
      appendSlider(lSec, 'Outer 外锥°', selection.outerAngleDeg ?? 60, 10, 155, 1, (v) => emitL({ outerAngleDeg: v }), 'light.outerAngleDeg', selection.defaultOuterAngleDeg ?? 60);
      appendSlider(lSec, 'Inner 内锥°', selection.innerAngleDeg ?? 38, 2, 150, 1, (v) => emitL({ innerAngleDeg: v }), 'light.innerAngleDeg', selection.defaultInnerAngleDeg ?? 38);
    }
    appendCheckRow(el, lSec, isSpot ? 'Cast Shadow 聚光实时阴影' : 'Cast Shadow 点光双聚光阴影', Boolean(selection.castShadow), 'light.castShadow', (v) => emitL({ castShadow: v }));
    appendEntityActionFoot(el, lSec, selection, { onFocusEntity, onDeleteEntity });
    bodyEl.appendChild(lSec);
    return;
  }

  // 3. Camera（透视/正交、FOV、近远裁面、画中画预览）
  if (selection.kind === 'camera') {
    const cSec = el('div', 'ft-insp-sec');
    cSec.appendChild(createSecHeader('Camera · 相机组件', selection.projection || 'perspective'));
    const emitC = (patch) => { const next = updateSelection(patch); onCameraChange?.(next.id, patch, next); };
    const projRow = el('div', '');
    projRow.style.cssText = 'display:grid;grid-template-columns:80px minmax(0,1fr);align-items:center;gap:6px;margin-bottom:5px;';
    const projSel = el('select', 'ft-insp-sel');
    projSel.dataset.ftInspField = 'camera.projection';
    for (const [val, txt] of [['perspective', 'Perspective 透视'], ['orthographic', 'Orthographic 正交']]) {
      projSel.appendChild(Object.assign(el('option', '', txt), { value: val, selected: (selection.projection || 'perspective') === val }));
    }
    projSel.addEventListener('change', () => { emitC({ projection: projSel.value }); refresh(); });
    projRow.append(el('label', '', 'Projection'), projSel);
    cSec.appendChild(projRow);
    appendSlider(cSec, 'FOV 视场角°', selection.fovDeg ?? 54, 18, 115, 1, (v) => emitC({ fovDeg: v }), 'camera.fovDeg', selection.defaultFovDeg ?? 54);
    appendSlider(cSec, 'Near 近裁面m', selection.near ?? 0.25, 0.05, 10.0, 0.05, (v) => emitC({ near: v }), 'camera.near', selection.defaultNear ?? 0.25);
    appendSlider(cSec, 'Far 远裁面m', selection.far ?? 6000, 100, 16000, 100, (v) => emitC({ far: v }), 'camera.far', selection.defaultFar ?? 6000);
    appendCheckRow(el, cSec, 'PiP 右下角画中画预览', selection.previewActive !== false, 'camera.previewActive', (v) => emitC({ previewActive: v }));
    appendEntityActionFoot(el, cSec, { ...selection, deletable: false }, { onFocusEntity });
    bodyEl.appendChild(cSec);
    return;
  }

  // 4. AudioSource（3D 空间声源：Clip 名称、音量、最小/最大衰减半径、循环、静音、试听）
  if (selection.kind === 'audio') {
    const aSec = el('div', 'ft-insp-sec');
    aSec.appendChild(createSecHeader('AudioSource · 3D 空间声源', selection.spatial !== false ? '3D Spatial' : '2D Ambience'));
    const emitA = (patch) => { const next = updateSelection(patch); onAudioChange?.(next.id, patch, next); };
    const clipRow = el('div', '');
    clipRow.style.cssText = 'display:grid;grid-template-columns:80px minmax(0,1fr);align-items:center;gap:6px;margin-bottom:5px;';
    const clipInp = Object.assign(el('input', 'ft-insp-sel'), { type: 'text', value: String(selection.clipName || 'canyon_wind_loop.ftaud') });
    clipInp.dataset.ftInspField = 'audio.clipName';
    clipInp.addEventListener('change', () => emitA({ clipName: clipInp.value }));
    clipRow.append(el('label', '', 'AudioClip 音源'), clipInp);
    aSec.appendChild(clipRow);
    appendSlider(aSec, 'Volume 音量', selection.volume ?? 0.8, 0.0, 1.5, 0.02, (v) => emitA({ volume: v }), 'audio.volume', selection.defaultVolume ?? 0.8);
    appendSlider(aSec, 'MinDist 近距m', selection.minDistance ?? 3.0, 0.5, 50.0, 0.5, (v) => emitA({ minDistance: v }), 'audio.minDistance', selection.defaultMinDistance ?? 3.0);
    appendSlider(aSec, 'MaxDist 远距m', selection.maxDistance ?? 45.0, 2.0, 300.0, 1.0, (v) => emitA({ maxDistance: v }), 'audio.maxDistance', selection.defaultMaxDistance ?? 45.0);
    appendCheckRow(el, aSec, 'Loop 循环播放', selection.loop !== false, 'audio.loop', (v) => emitA({ loop: v }));
    appendCheckRow(el, aSec, 'Mute 静音', Boolean(selection.muted), 'audio.muted', (v) => emitA({ muted: v }));
    const btnPlay = el('button', 'ft-insp-btn', '试听 3D 声源');
    btnPlay.dataset.ftInspAction = 'preview_audio';
    btnPlay.addEventListener('click', () => onAudioChange?.(selection.id, { triggerPreview: true }, selection));
    appendEntityActionFoot(el, aSec, selection, { onFocusEntity, onDeleteEntity, extraButtons: [btnPlay] });
    bodyEl.appendChild(aSec);
    return;
  }

  // 5. GiVolume（盒体尺寸、羽化距离、优先级、天光透过率、SH16 与 IBL 强度）
  if (selection.kind === 'gi_volume') {
    const gSec = el('div', 'ft-insp-sec');
    gSec.appendChild(createSecHeader('FtGiVolume · 全局光体积', `P${selection.priority ?? 10}`));
    const emitG = (patch) => { const next = updateSelection(patch); onGiVolumeChange?.(next.id, patch, next); };
    appendCheckRow(el, gSec, 'Enabled 启用体积覆盖', selection.enabled !== false, 'giVolume.enabled', (v) => emitG({ enabled: v }));
    appendVec3Row(gSec, '盒尺寸', selection.boundsSize || [24, 14, 24], 0.5, (sz) => emitG({ boundsSize: sz }), 'giVolume.boundsSize', selection.defaultBoundsSize || [24, 14, 24]);
    appendSlider(gSec, 'Blend 羽化m', selection.blendDistance ?? 6.0, 0.5, 30.0, 0.5, (v) => emitG({ blendDistance: v }), 'giVolume.blendDistance', selection.defaultBlendDistance ?? 6.0);
    appendSlider(gSec, 'Priority 权重', selection.priority ?? 10, -10, 50, 1, (v) => emitG({ priority: Math.round(v) }), 'giVolume.priority', selection.defaultPriority ?? 10);
    appendSlider(gSec, 'SkyVis 天光率', selection.skyVisibility ?? 0.2, 0.0, 1.0, 0.02, (v) => emitG({ skyVisibility: v }), 'giVolume.skyVisibility', selection.defaultSkyVisibility ?? 0.2);
    appendSlider(gSec, 'SH16 漫射强度', selection.sh16Intensity ?? 1.0, 0.0, 3.0, 0.05, (v) => emitG({ sh16Intensity: v }), 'giVolume.sh16Intensity', selection.defaultSh16Intensity ?? 1.0);
    appendSlider(gSec, 'IBL 镜面强度', selection.iblIntensity ?? 0.65, 0.0, 3.0, 0.05, (v) => emitG({ iblIntensity: v }), 'giVolume.iblIntensity', selection.defaultIblIntensity ?? 0.65);
    appendEntityActionFoot(el, gSec, selection, { onFocusEntity, onDeleteEntity });
    bodyEl.appendChild(gSec);
    return;
  }

  // 6. Mesh · FT_PBR 材质组件
  if (selection.kind === 'mesh' && selection.materialId != null && typeof getMaterial === 'function') {
    const mat = getMaterial(selection.materialId);
    if (!mat) return;
    const mSec = el('div', 'ft-insp-sec');
    mSec.appendChild(createSecHeader('Material · FT_PBR', `#${mat.id} ${mat.name || ''}`));
    const roughCtl = appendSlider(mSec, 'Roughness 粗糙', mat.roughness ?? 0.75, 0.02, 1.0, 0.01, (v) => onMaterialChange?.(mat.id, { roughness: v }), 'mesh.roughness', mat.defaultRoughness ?? 0.75);
    const metalCtl = appendSlider(mSec, 'Metallic 金属', mat.metallic ?? 0.0, 0.0, 1.0, 0.01, (v) => onMaterialChange?.(mat.id, { metallic: v }), 'mesh.metallic', mat.defaultMetallic ?? 0.0);
    appendSlider(mSec, 'AO 遮蔽强度', mat.ao ?? 0.9, 0.0, 1.0, 0.02, (v) => onMaterialChange?.(mat.id, { ao: v }), 'mesh.ao', mat.defaultAo ?? 0.9);
    const dustCtl = appendSlider(mSec, 'Dust 顶部落灰', mat.dust ?? 0.0, 0.0, 0.6, 0.01, (v) => onMaterialChange?.(mat.id, { dust: v }), 'mesh.dust', mat.defaultDust ?? 0.0);
    appendSlider(mSec, 'Emissive 发光', mat.emissiveStr ?? 0.0, 0.0, 4.0, 0.05, (v) => onMaterialChange?.(mat.id, { emissiveStr: v, emissive: mat.emissiveStr > 0 ? mat.emissive : [1.0, 0.72, 0.35] }), 'mesh.emissiveStr', mat.defaultEmissiveStr ?? 0.0);
    appendColorRow(el, mSec, 'BaseColor 底色', mat.albedo, 'mesh.albedo', (rgb) => onMaterialChange?.(mat.id, { albedo: rgb }), mat.defaultAlbedo || [0.85, 0.85, 0.85]);
    const btnMirror = el('button', 'ft-insp-btn', '湿滑镜面 (R=0.06 · 开SSR)');
    btnMirror.addEventListener('click', () => {
      onMaterialChange?.(mat.id, { roughness: 0.06, metallic: 0.12, dust: 0.0 });
      onEnableSsr?.();
      roughCtl.setValue(0.06);
      metalCtl.setValue(0.12);
      dustCtl.setValue(0.0);
    });
    const btnReset = el('button', 'ft-insp-btn warn', '↺ 恢复默认');
    btnReset.addEventListener('click', () => { onResetMaterial?.(mat.id); refresh(); });
    appendEntityActionFoot(el, mSec, selection, { onFocusEntity, onDeleteEntity, extraButtons: [btnMirror, btnReset] });
    bodyEl.appendChild(mSec);
  }
}
