// FtPostProcessInspectorView.js — FTEditor 后效与环境 (PostProcessVolume) 检视器子视图（双向直连 FtConfigRegistry · 0 innerHTML · <=240L）。
// 严格位于 FTEngine/editor/ 内，--release 正式发包 0 B 物理剥离；支持总控概览与 10 大后效/环境模块全参数实时滑块调节与一键恢复默认。

import { ENGINE_DEFAULT_CONFIG_SCHEMAS } from '../foundation/config-system/index.js';

export const POST_PROCESS_EFFECT_SPECS = Object.freeze({
  postprocess_volume: Object.freeze({ id: 'postprocess_volume', label: '🎬 PostProcessVolume（总控）', domain: 'atmosphere-post', isVolumeRoot: true, params: Object.freeze([]) }),
  simple_bloom: Object.freeze({ id: 'simple_bloom', label: '✨ SimpleBloom 辉光', domain: 'atmosphere-post', enablePath: 'simpleBloom.enabled', params: Object.freeze(['simpleBloom.autoHalfRes4k', 'simpleBloom.intensity', 'simpleBloom.threshold', 'simpleBloom.softKnee', 'simpleBloom.bloomClamp']) }),
  simple_dof: Object.freeze({ id: 'simple_dof', label: '📷 SimpleDOF 景深 (Power双头+Debug)', domain: 'atmosphere-post', enablePath: 'simpleDof.enabled', params: Object.freeze(['simpleDof.debugMode', 'simpleDof.focusDistance', 'simpleDof.depthRange', 'simpleDof.transitionMeters', 'simpleDof.blurSize', 'simpleDof.autoHalfRes4k', 'simpleDof.tapCount', 'simpleDof.mode']) }),
  hiz_ssr: Object.freeze({ id: 'hiz_ssr', label: '🪞 Hi-Z SSR 屏幕空间反射', domain: 'reflections', enablePath: 'hizSsr.enabled', params: Object.freeze(['hizSsr.autoHalfRes4k', 'hizSsr.intensity', 'hizSsr.maxRoughnessCutoff', 'hizSsr.maxSteps', 'hizSsr.maxDistanceMeters', 'hizSsr.thicknessMeters']) }),
  froxel_fog: Object.freeze({ id: 'froxel_fog', label: '🌫 雾效 (Off / SphereFog / Froxel 3D)', domain: 'atmosphere-post', adapterToggle: 'froxel_fog', params: Object.freeze(['atmosphere.fogMode', 'sphereFog.globalIntensity', 'sphereFog.fogNear', 'sphereFog.fogFar', 'sphereFog.heightFogEnabled', 'sphereFog.heightFogMin', 'sphereFog.heightFogMax', 'sphereFog.noiseEnabled', 'sphereFog.noiseIntensity', 'sphereFog.noiseStartRate', 'atmosphere.maxFogDistMeters', 'atmosphere.baseFogDensity', 'atmosphere.mieG']) }),
  atmosphere_sky: Object.freeze({ id: 'atmosphere_sky', label: '🌅 天空分层 (Sky1 基础云天 + SkyLUT 细节)', domain: 'atmosphere-post', adapterToggle: 'atmosphere_sky', params: Object.freeze(['atmosphere.skyMode', 'atmosphere.enableSkyLutDetail', 'atmosphere.skyLutDetailStrength', 'sky1.atmosphereThickness', 'sky1.exposure', 'sky1.sunSizeMin', 'sky1.moonSizeMin', 'sky1.cloudEnabled', 'sky1.cloudScale', 'sky1.cloudSpeed', 'sky1.cloudDistMin', 'sky1.cloudDistMax', 'sky1.cloudIntensity', 'sky1.cloudDisappearHeight', 'atmosphere.turbidity', 'atmosphere.mieG']) }),
  color_mipmap_gi: Object.freeze({ id: 'color_mipmap_gi', label: '🌐 漫射全局光 GI（高/中/低三档）', domain: 'lighting-gi', adapterToggle: 'dynamic_gi', params: Object.freeze(['diffuseGiTier', 'defaultMode', 'colorMipmap.autoHalfRes4k', 'colorMipmap.gain', 'colorMipmap.maxBounceLum', 'colorMipmap.aoModulation']) }),
  gtao_contact: Object.freeze({ id: 'gtao_contact', label: '🕳 GTAO 与屏幕接触阴影', domain: 'lighting-gi', adapterToggle: 'gtao_contact', params: Object.freeze(['gtao.aoRadiusMeters', 'gtao.contactShadowMaxDist']) }),
  csm_pcss: Object.freeze({ id: 'csm_pcss', label: '🌑 CSM / PCSS 阴影与半分辨', domain: 'virtual-mesh', adapterToggle: 'csm_pcss', params: Object.freeze(['rendering.pcssSoftness', 'rendering.pcssMaxPenumbraTexels']) }),
  box_decals: Object.freeze({ id: 'box_decals', label: '🎯 BoxDecal 贴花与接缝融合', domain: 'decals', adapterToggle: 'box_decals', params: Object.freeze(['boxDecal.defaultOpacity', 'boxDecal.upClipThreshold', 'boxDecal.verticalFadeStart', 'terrainSeamBlend.blendHeightMeters']) }),
  soft_particles: Object.freeze({ id: 'soft_particles', label: '🌪 GPU 软粒子风沙/火星', domain: 'atmosphere-post', enablePath: 'softParticles.enabled', params: Object.freeze(['softParticles.intensity', 'softParticles.particleCount', 'softParticles.softRangeMeters', 'softParticles.particleSizeMeters', 'softParticles.windSpeed', 'softParticles.spawnRadiusMeters']) }),
});

export const ORDERED_POST_EFFECT_IDS = Object.freeze([
  'simple_bloom', 'simple_dof', 'hiz_ssr', 'froxel_fog', 'atmosphere_sky',
  'color_mipmap_gi', 'gtao_contact', 'csm_pcss', 'box_decals', 'soft_particles',
]);

function mk(doc, tag, cls = '', txt = null) {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (txt !== null && txt !== undefined) el.textContent = String(txt);
  return el;
}

function lookupDefaultValue(domain, dotPath) {
  const segs = String(dotPath || '').split('.');
  let cur = ENGINE_DEFAULT_CONFIG_SCHEMAS[domain];
  for (const s of segs) cur = cur?.[s];
  return cur && typeof cur === 'object' && 'value' in cur ? cur.value : undefined;
}

function isEffectEnabled(spec, configRegistry, adapter) {
  if (!spec || spec.isVolumeRoot) return true;
  if (adapter?.getEffectEnabled) {
    const v = adapter.getEffectEnabled(spec.id);
    if (typeof v === 'boolean') return v;
  }
  if (spec.enablePath && configRegistry) return Boolean(configRegistry.getParam(spec.domain, spec.enablePath));
  return false;
}

function setEffectEnabled(spec, flag, configRegistry, adapter, runGuarded) {
  const on = Boolean(flag);
  runGuarded(() => {
    if (spec.enablePath && configRegistry) configRegistry.setParam(spec.domain, spec.enablePath, on);
    adapter?.setEffectEnabled?.(spec.id, on);
  });
}

/** 在 FtInspectorPanel 内渲染 PostProcessVolume 总控或单项后效参数控件（纯 textContent 零 innerHTML）。 */
export function renderPostProcessInspectorSection({
  doc, bodyEl, selection, configRegistry, adapter = null, onOpenJsonConfig = null, onRefresh = null, runGuarded = (fn) => fn(),
}) {
  const spec = POST_PROCESS_EFFECT_SPECS[selection?.id] || POST_PROCESS_EFFECT_SPECS.postprocess_volume;
  if (spec.isVolumeRoot) {
    const volSec = mk(doc, 'div', 'ft-insp-sec');
    const hdr = mk(doc, 'div', 'ft-insp-sec-t');
    hdr.append(mk(doc, 'span', '', '后效与环境总览 (点击直达调参)'), mk(doc, 'span', 'ft-insp-chip', `${ORDERED_POST_EFFECT_IDS.length} 项`));
    volSec.appendChild(hdr);
    for (const id of ORDERED_POST_EFFECT_IDS) {
      const itemSpec = POST_PROCESS_EFFECT_SPECS[id];
      const row = mk(doc, 'div', '');
      row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 6px;margin-bottom:4px;border-radius:5px;background:rgba(30,41,59,.65);';
      const chk = Object.assign(mk(doc, 'input'), { type: 'checkbox', checked: isEffectEnabled(itemSpec, configRegistry, adapter) });
      chk.addEventListener('change', () => { setEffectEnabled(itemSpec, chk.checked, configRegistry, adapter, runGuarded); onRefresh?.(); });
      const nameBtn = mk(doc, 'button', 'ft-insp-btn', itemSpec.label);
      nameBtn.style.cssText = 'flex:1;text-align:left;padding:3px 7px;';
      nameBtn.addEventListener('click', () => adapter?.onSelectEffect?.(id));
      row.append(chk, nameBtn);
      volSec.appendChild(row);
    }
    if (onOpenJsonConfig) {
      const btnJson = mk(doc, 'button', 'ft-insp-btn', '⚙ 打开完整引擎 JSON 配置面板 (F8)');
      btnJson.style.width = '100%';
      btnJson.addEventListener('click', () => onOpenJsonConfig(spec.domain));
      volSec.appendChild(btnJson);
    }
    bodyEl.appendChild(volSec);
    return;
  }

  const sec = mk(doc, 'div', 'ft-insp-sec');
  const topHdr = mk(doc, 'div', 'ft-insp-sec-t');
  topHdr.append(mk(doc, 'span', '', spec.label), mk(doc, 'span', 'ft-insp-chip', spec.domain));
  sec.appendChild(topHdr);

  // 启用总开关行
  const enRow = mk(doc, 'div', '');
  enRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:4px 6px;margin-bottom:7px;border-radius:5px;background:rgba(14,165,233,.14);border:1px solid rgba(56,189,248,.3);';
  const curOn = isEffectEnabled(spec, configRegistry, adapter);
  const enChk = Object.assign(mk(doc, 'input'), { type: 'checkbox', checked: curOn });
  enChk.dataset.ftPostEnable = spec.id;
  const enTxt = mk(doc, 'span', '', curOn ? '状态：已启用 (实时生效)' : '状态：已关闭');
  enChk.addEventListener('change', () => {
    setEffectEnabled(spec, enChk.checked, configRegistry, adapter, runGuarded);
    enTxt.textContent = enChk.checked ? '状态：已启用 (实时生效)' : '状态：已关闭';
  });
  enRow.append(enTxt, enChk);
  sec.appendChild(enRow);

  // GI 专属一键高/中/低三档快捷栏
  if (spec.id === 'color_mipmap_gi' && adapter?.setGiTier) {
    const tierRow = mk(doc, 'div', 'ft-insp-btns');
    tierRow.style.marginBottom = '7px';
    const curTier = configRegistry?.getParam?.('lighting-gi', 'diffuseGiTier') || 'low';
    for (const [tKey, tLbl] of [['low', '低: 纯SH16'], ['medium', '中: +Mip色带'], ['high', '高: +1次弹射']]) {
      const b = mk(doc, 'button', 'ft-insp-btn', tLbl);
      if (curTier === tKey) b.style.background = '#0284c7';
      b.addEventListener('click', () => { adapter.setGiTier(tKey); onRefresh?.(); });
      tierRow.appendChild(b);
    }
    sec.appendChild(tierRow);
  }

  // CSM/PCSS 专属屏幕阴影半分辨快捷开关
  if (spec.id === 'csm_pcss' && adapter?.getShadowHalfRes) {
    const halfRow = mk(doc, 'div', '');
    halfRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;font-size:11px;color:#cbd5e1;';
    const hChk = Object.assign(mk(doc, 'input'), { type: 'checkbox', checked: Boolean(adapter.getShadowHalfRes()) });
    hChk.addEventListener('change', () => adapter.setShadowHalfRes?.(hChk.checked));
    halfRow.append(mk(doc, 'span', '', '屏幕阴影图半分辨 (4K 省电推荐)'), hChk);
    sec.appendChild(halfRow);
  }

  // 自动按 FtConfigRegistry Schema 元数据生成双向绑定控件
  if (configRegistry) {
    const domainEntries = configRegistry.getSchemaEntries(spec.domain) || [];
    for (const pathKey of spec.params) {
      const entry = domainEntries.find((e) => e.path === pathKey);
      if (!entry) continue;
      const shortLabel = pathKey.includes('.') ? pathKey.split('.').pop() : pathKey;
      if (entry.type === 'number') {
        const row = mk(doc, 'div', 'ft-insp-row');
        const rng = Object.assign(mk(doc, 'input'), {
          type: 'range', min: String(entry.min ?? 0), max: String(entry.max ?? 1), step: String(entry.step ?? 0.01), value: String(entry.value),
        });
        rng.dataset.ftConfigPath = `${spec.domain}.${pathKey}`;
        const digits = Number(entry.step) < 0.01 ? 4 : 2;
        const valEl = mk(doc, 'span', 'val', Number(entry.value).toFixed(digits));
        rng.addEventListener('input', () => {
          runGuarded(() => {
            const res = configRegistry.setParam(spec.domain, pathKey, Number(rng.value));
            valEl.textContent = Number(res.value).toFixed(digits);
            adapter?.onConfigParamChanged?.(spec.domain, pathKey, res.value);
          });
        });
        const lbl = mk(doc, 'label', '', shortLabel);
        lbl.title = entry.desc || pathKey;
        row.append(lbl, rng, valEl);
        sec.appendChild(row);
      } else if (entry.type === 'boolean') {
        const row = mk(doc, 'div', '');
        row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:5px;font-size:11px;color:#cbd5e1;';
        const chk = Object.assign(mk(doc, 'input'), { type: 'checkbox', checked: Boolean(entry.value) });
        chk.dataset.ftConfigPath = `${spec.domain}.${pathKey}`;
        chk.addEventListener('change', () => {
          runGuarded(() => {
            const res = configRegistry.setParam(spec.domain, pathKey, chk.checked);
            adapter?.onConfigParamChanged?.(spec.domain, pathKey, res.value);
          });
        });
        const lbl = mk(doc, 'span', '', shortLabel);
        lbl.title = entry.desc || pathKey;
        row.append(lbl, chk);
        sec.appendChild(row);
      } else if (entry.type === 'enum' && Array.isArray(entry.options)) {
        const row = mk(doc, 'div', '');
        row.style.cssText = 'display:grid;grid-template-columns:92px minmax(0,1fr);align-items:center;gap:6px;margin-bottom:5px;';
        const sel = mk(doc, 'select', 'ft-insp-sel');
        sel.dataset.ftConfigPath = `${spec.domain}.${pathKey}`;
        for (const opt of entry.options) {
          const o = Object.assign(mk(doc, 'option', '', String(opt)), { value: String(opt), selected: opt === entry.value });
          sel.appendChild(o);
        }
        sel.addEventListener('change', () => {
          const matched = entry.options.find((x) => String(x) === sel.value);
          runGuarded(() => {
            const res = configRegistry.setParam(spec.domain, pathKey, matched !== undefined ? matched : sel.value);
            adapter?.onConfigParamChanged?.(spec.domain, pathKey, res.value);
          });
        });
        row.append(mk(doc, 'label', '', shortLabel), sel);
        sec.appendChild(row);
      }
    }
  }

  const footBtns = mk(doc, 'div', 'ft-insp-btns');
  const btnBack = mk(doc, 'button', 'ft-insp-btn', '← 后效总表');
  btnBack.addEventListener('click', () => adapter?.onSelectEffect?.('postprocess_volume'));
  const btnReset = mk(doc, 'button', 'ft-insp-btn warn', '↺ 恢复默认');
  btnReset.addEventListener('click', () => {
    runGuarded(() => {
      for (const p of spec.params) {
        const dv = lookupDefaultValue(spec.domain, p);
        if (dv !== undefined && configRegistry) {
          configRegistry.setParam(spec.domain, p, dv);
          adapter?.onConfigParamChanged?.(spec.domain, p, dv);
        }
      }
    });
    onRefresh?.();
  });
  footBtns.append(btnBack, btnReset);
  if (onOpenJsonConfig) {
    const btnJson = mk(doc, 'button', 'ft-insp-btn', '⚙ JSON (F8)');
    btnJson.addEventListener('click', () => onOpenJsonConfig(spec.domain));
    footBtns.appendChild(btnJson);
  }
  sec.appendChild(footBtns);
  bodyEl.appendChild(sec);
}
