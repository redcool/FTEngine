// FtMaterialLookDevPreview.js — 多选属性混合态聚合 + Canvas 2D 物理感材质 LookDev 实时预览色球（<=165L · 0 WebGL 开销 · 0 Emoji · --release 0 B）。

import { createFtIcon } from '../ui-core/FtIconRegistry.js';
import { createDomEl } from '../ui-core/FtSafeDom.js';

export const FT_MIXED_VALUE_LABEL = '— (多值混合)';

const clamp01 = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : fb; };

function parseRgb(val) {
  if (typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim())) {
    const h = val.trim().slice(1);
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  if (Array.isArray(val) && val.length >= 3) {
    return [0, 1, 2].map((i) => Math.round(clamp01(val[i], 0.5) * 255));
  }
  return [140, 158, 170];
}

function rgbToHex([r, g, b]) {
  return `#${[r, g, b].map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('')}`;
}

/** 聚合多选对象的同一字段值：全部一致返回真实值，任一不同则返回 mixed=true 与「— (多值混合)」。 */
export function computeMultiSelectFieldState(values, isModifiedFn) {
  if (!Array.isArray(values) || values.length === 0) return { mixed: false, value: undefined, displayLabel: '' };
  const first = values[0];
  for (let i = 1; i < values.length; i += 1) {
    if (isModifiedFn(values[i], first)) return { mixed: true, value: first, displayLabel: FT_MIXED_VALUE_LABEL };
  }
  return { mixed: false, value: first, displayLabel: '' };
}

/** 从选中对象列表探测 PBR 材质参数（兼容 FtMeshRenderer 或任意含 color/baseColor + roughness/metallic 组件）。 */
export function extractMaterialLookDevParams(targets, isModifiedFn) {
  const list = Array.isArray(targets) ? targets.filter((g) => g && !g.isDestroyed) : [];
  if (!list.length) return { found: false };
  const samples = [];
  for (const go of list) {
    const comp = (go.components || []).find((c) => c && !c.isDestroyed && (
      c.componentType === 'FtMeshRenderer'
      || (c.props && (c.props.baseColor !== undefined || c.props.color !== undefined) && (c.props.roughness !== undefined || c.props.metallic !== undefined))
    ));
    if (!comp) return { found: false };
    const p = comp.props || {};
    samples.push({
      componentType: comp.componentType,
      color: p.baseColor ?? p.color ?? '#5A8FA3',
      roughness: clamp01(p.roughness, 0.5),
      metallic: clamp01(p.metallic, 0.1),
    });
  }
  const colorState = computeMultiSelectFieldState(samples.map((s) => s.color), isModifiedFn);
  const roughState = computeMultiSelectFieldState(samples.map((s) => s.roughness), isModifiedFn);
  const metalState = computeMultiSelectFieldState(samples.map((s) => s.metallic), isModifiedFn);
  const avgRgb = [0, 1, 2].map((ch) => samples.reduce((acc, s) => acc + parseRgb(s.color)[ch], 0) / samples.length);
  const avgRough = samples.reduce((acc, s) => acc + s.roughness, 0) / samples.length;
  const avgMetal = samples.reduce((acc, s) => acc + s.metallic, 0) / samples.length;
  return {
    found: true,
    componentType: samples[0].componentType,
    targetCount: list.length,
    baseColor: colorState.mixed ? rgbToHex(avgRgb) : rgbToHex(parseRgb(colorState.value)),
    roughness: Number(avgRough.toFixed(2)),
    metallic: Number(avgMetal.toFixed(2)),
    mixedColor: colorState.mixed,
    mixedRoughness: roughState.mixed,
    mixedMetallic: metalState.mixed,
    anyMixed: colorState.mixed || roughState.mixed || metalState.mixed,
  };
}

/** 使用纯 Canvas 2D 绘制轻量级物理感 PBR LookDev 色球（响应 BaseColor / Roughness / Metallic，零额外 WebGL 上下文）。 */
export function renderLookDevSphere2D(canvas, params = {}) {
  const rgb = parseRgb(params.baseColor || '#5A8FA3');
  const rough = clamp01(params.roughness, 0.5);
  const metal = clamp01(params.metallic, 0.1);
  const specSharp = 0.08 + (1 - rough) * 0.42;
  const specAlpha = Math.min(0.95, 0.14 + (1 - rough) * 0.62 + metal * 0.22);
  const result = { baseColor: rgbToHex(rgb), roughness: rough, metallic: metal, specSharp: Number(specSharp.toFixed(3)), specAlpha: Number(specAlpha.toFixed(3)), rendered: false };
  if (!canvas || typeof canvas.getContext !== 'function') return result;
  const ctx = canvas.getContext('2d');
  if (!ctx) return result;

  const w = Number(canvas.width) || 112, h = Number(canvas.height) || 112;
  const cx = w * 0.5, cy = h * 0.5, r = Math.min(w, h) * 0.41;
  ctx.clearRect(0, 0, w, h);

  // 棚拍暗色渐变与柔和地面反光
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#16191e'); bg.addColorStop(0.56, '#101318'); bg.addColorStop(1, '#20262e');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);

  // 球底接触阴影
  const sh = ctx.createRadialGradient(cx, cy + r * 0.92, r * 0.08, cx, cy + r * 0.92, r * 0.95);
  sh.addColorStop(0, 'rgba(0,0,0,0.58)'); sh.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = sh; ctx.beginPath(); ctx.ellipse(cx, cy + r * 0.92, r * 0.85, r * 0.22, 0, 0, Math.PI * 2); ctx.fill();

  // 主体漫反射与金属吸收分层
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.clip();
  const lx = cx - r * 0.34, ly = cy - r * 0.36;
  const diffScale = 1 - metal * 0.58;
  const hiCol = `rgb(${Math.min(255, Math.round(rgb[0] * (0.95 + metal * 0.25) + (1 - metal) * 26))},${Math.min(255, Math.round(rgb[1] * (0.95 + metal * 0.25) + (1 - metal) * 26))},${Math.min(255, Math.round(rgb[2] * (0.95 + metal * 0.25) + (1 - metal) * 26))})`;
  const midCol = `rgb(${Math.round(rgb[0] * (0.68 * diffScale + metal * 0.55))},${Math.round(rgb[1] * (0.68 * diffScale + metal * 0.55))},${Math.round(rgb[2] * (0.68 * diffScale + metal * 0.55))})`;
  const darkCol = `rgb(${Math.round(rgb[0] * (0.14 + metal * 0.08))},${Math.round(rgb[1] * (0.14 + metal * 0.08))},${Math.round(rgb[2] * (0.14 + metal * 0.08))})`;
  const bodyGrad = ctx.createRadialGradient(lx, ly, r * 0.06, cx, cy, r * 1.15);
  bodyGrad.addColorStop(0, hiCol); bodyGrad.addColorStop(0.58, midCol); bodyGrad.addColorStop(1, darkCol);
  ctx.fillStyle = bodyGrad; ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

  // 高光反射瓣（金属按 BaseColor 着色，非金属偏纯白，Roughness 控光斑收窄度）
  const spR = r * (0.16 + rough * 0.72);
  const sCol = [Math.round(255 * (1 - metal * 0.65) + rgb[0] * metal * 0.65), Math.round(255 * (1 - metal * 0.65) + rgb[1] * metal * 0.65), Math.round(255 * (1 - metal * 0.65) + rgb[2] * metal * 0.65)];
  const specGrad = ctx.createRadialGradient(lx, ly, 0, lx, ly, spR);
  specGrad.addColorStop(0, `rgba(${sCol[0]},${sCol[1]},${sCol[2]},${specAlpha.toFixed(2)})`);
  specGrad.addColorStop(Math.max(0.25, 0.55 - rough * 0.28), `rgba(${sCol[0]},${sCol[1]},${sCol[2]},${(specAlpha * 0.28).toFixed(2)})`);
  specGrad.addColorStop(1, `rgba(${sCol[0]},${sCol[1]},${sCol[2]},0)`);
  ctx.fillStyle = specGrad; ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

  // 菲涅尔边缘环境冷青轮廓光
  const rim = ctx.createRadialGradient(cx, cy, r * 0.68, cx, cy, r);
  rim.addColorStop(0, 'rgba(114,166,185,0)');
  rim.addColorStop(1, `rgba(148,196,214,${(0.16 + (1 - rough) * 0.22 + metal * 0.14).toFixed(2)})`);
  ctx.fillStyle = rim; ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  ctx.restore();

  result.rendered = true;
  return result;
}

/** 构造紧凑材质 LookDev 实时预览卡片（嵌于 Details Inspector 顶部）。 */
export function createMaterialLookDevCard({ doc, params }) {
  if (!doc || !params?.found) return null;
  const el = (tag, attrs, ...ch) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...ch);
  const canvas = el('canvas', {
    width: 112, height: 112, dataset: { ftLookdevCanvas: '1' },
    style: 'width:56px;height:56px;border-radius:8px;border:1px solid var(--ft-border,rgba(222,217,206,.16));flex-shrink:0;display:block;',
  });
  const metrics = renderLookDevSphere2D(canvas, params);
  const swatch = el('span', { style: `display:inline-block;width:10px;height:10px;border-radius:3px;background:${params.baseColor};border:1px solid rgba(255,255,255,.25);vertical-align:middle;margin-right:4px;` });
  const card = el('div', { className: 'ft-det-sec', dataset: { ftLookdevCard: '1', lookdevColor: metrics.baseColor, lookdevRoughness: String(metrics.roughness), lookdevMetallic: String(metrics.metallic) } },
    el('div', { className: 'ft-det-sec-t' },
      el('span', { className: 'ft-det-sec-l' }, createFtIcon('sphere', { doc, size: 13 }), 'Material LookDev 预览'),
      el('span', { className: 'ft-det-chip' }, params.anyMixed ? '混合均值' : 'Canvas 2D PBR'),
    ),
    el('div', { style: 'display:flex;align-items:center;gap:10px;' },
      canvas,
      el('div', { style: 'display:flex;flex-direction:column;gap:3px;min-width:0;flex:1;font:10.8px/1.35 ui-monospace,Consolas,monospace;color:var(--ft-text-2,#9A968D);' },
        el('div', { style: 'color:var(--ft-text-1,#DED9CE);font-weight:600;' }, swatch, params.mixedColor ? FT_MIXED_VALUE_LABEL : params.baseColor),
        el('div', null, `Roughness: ${params.mixedRoughness ? FT_MIXED_VALUE_LABEL : params.roughness.toFixed(2)}`),
        el('div', null, `Metallic:  ${params.mixedMetallic ? FT_MIXED_VALUE_LABEL : params.metallic.toFixed(2)}`),
      ),
    ),
  );
  return { element: card, canvas, metrics };
}
