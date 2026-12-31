// FtSceneOutlinerPanel.js — FTEditor 世界大纲树（接入 FtPanelFrame 32px 窗头 [▾][↺][×] + 100% FtUiTokens + 14px SVG 零 Emoji · <=360L）。
// 严格位于 FTEngine/editor/ 内，0 innerHTML、0 Emoji、0 旧深蓝硬编码、0 空 catch、0 盘符，--release 0 B 物理剥离。

import { injectFtUiTokens } from './ui-core/FtUiTokens.js';
import { createFtIcon, resolveEntityIconName } from './ui-core/FtIconRegistry.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';
import { POST_PROCESS_EFFECT_SPECS, ORDERED_POST_EFFECT_IDS } from './FtPostProcessInspectorView.js';

const STYLE_ID = 'ft-scene-outliner-panel-style-v2';

function injectOutlinerStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (typeof doc.getElementById === 'function' && doc.getElementById(STYLE_ID)) return;
  const mount = doc.head || doc.documentElement || null;
  if (!mount || typeof mount.appendChild !== 'function') return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `.ft-pframe.ft-outl-win{top:142px;right:14px;width:320px;height:348px;max-height:calc(100vh - 160px);z-index:1645;display:none;}
.ft-pframe.ft-outl-win.open{display:flex;}
.ft-outl-search-wrap{padding:6px 8px;border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));display:flex;gap:5px;flex-shrink:0;}
.ft-outl-search{flex:1;min-width:0;height:25px;padding:0 8px;border-radius:5px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font-size:11.2px;outline:none;}
.ft-outl-search:focus{border-color:var(--ft-accent-hi,#72A6B9);}
.ft-outl-tree{flex:1;overflow-y:auto;overflow-x:hidden;padding:6px 7px;display:flex;flex-direction:column;gap:5px;}
.ft-outl-grp{flex-shrink:0;border:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));border-radius:6px;background:var(--ft-bg-1,#17191C);overflow:hidden;}
.ft-outl-grp-h{height:28px;display:flex;align-items:center;justify-content:space-between;padding:0 8px;cursor:pointer;background:var(--ft-bg-2,#1D2024);border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));font-weight:700;font-size:11px;color:var(--ft-text-1,#DED9CE);user-select:none;}
.ft-outl-grp-hl{display:inline-flex;align-items:center;gap:5px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.ft-outl-grp-list{display:flex;flex-direction:column;padding:3px 4px;gap:2px;}
.ft-outl-item{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:3.5px 6px;border-radius:5px;cursor:pointer;color:var(--ft-text-1,#DED9CE);font-size:11.2px;border:1px solid transparent;}
.ft-outl-item:hover{background:var(--ft-bg-3,#24282D);}
.ft-outl-item.selected{background:var(--ft-accent-bg,rgba(90,143,163,.22));border-color:var(--ft-border-focus,rgba(90,143,163,.62));color:var(--ft-text-1,#DED9CE);font-weight:600;}
.ft-outl-item-l{display:inline-flex;align-items:center;gap:5px;min-width:0;flex:1;}
.ft-outl-item-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.ft-outl-pill{font:600 9.8px ui-monospace,Consolas,monospace;padding:1px 6px;border-radius:999px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-0,#111214);color:var(--ft-text-2,#9A968D);cursor:pointer;flex-shrink:0;white-space:nowrap;}
.ft-outl-pill.on{border-color:rgba(90,148,120,.52);background:var(--ft-play-bg,rgba(90,148,120,.18));color:var(--ft-play-hi,#70AE90);}
.ft-outl-mini-btn{padding:1px 6px;border-radius:4px;border:1px solid var(--ft-border-focus,rgba(90,143,163,.5));background:var(--ft-accent-bg,rgba(90,143,163,.2));color:var(--ft-text-1,#DED9CE);font-size:10px;font-weight:600;cursor:pointer;white-space:nowrap;}
.ft-outl-mini-btn:hover{filter:brightness(1.14);}`;
  mount.appendChild(st);
}

const mk = (doc, tag, cls = '', txt = null) => {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (txt !== null && txt !== undefined) el.textContent = String(txt);
  return el;
};
const clearChildren = (el) => { while (el && el.firstChild) el.removeChild(el.firstChild); };

/** 创建 FTEditor 世界大纲浮动面板（统一 FtPanelFrame 32px 窗头 + 14px SVG 图标，支持 7 类实体单击检视、双击聚焦、右键菜单）。 */
export function createFtSceneOutlinerPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  windowObj = typeof window !== 'undefined' ? window : null,
  windowManager = null,
  panelId = 'ft_scene_outliner',
  initiallyOpen = false,
  enableHotkeyO = true,
  isCameraFlying = () => false,
  getSceneSnapshot = () => ({ directionalLight: null, lights: [], audioSources: [], giVolumes: [], cameras: [], objects: [], postEffects: {} }),
  onSelectNode = null,
  onFocusNode = null,
  onTogglePostEffect = null,
  onToggleNodeEnabled = null,
  onAddLight = null,
  onAddEntity = null,
  onNodeContextMenu = null,
  onBlankContextMenu = null,
  onOpenStateChange = null,
} = {}) {
  const doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let isOpen = Boolean(initiallyOpen), filterKeyword = '', curSelection = null;
  let frame = null, root = null, searchInp = null, treeEl = null, disposed = false;
  const collapsedGroups = new Set(), collapsedAssetBuckets = new Set();

  const matchesFilter = (label, sub = '') => {
    if (!filterKeyword) return true;
    const q = filterKeyword.toLowerCase();
    return String(label || '').toLowerCase().includes(q) || String(sub || '').toLowerCase().includes(q);
  };
  const isSelected = (kind, id) => Boolean(curSelection && curSelection.kind === kind && String(curSelection.id) === String(id));

  function selectItem(node, { focus = false } = {}) {
    curSelection = node ? { kind: node.kind, id: node.id } : null;
    onSelectNode?.(node);
    if (focus) onFocusNode?.(node);
    renderTree();
  }

  function createGroupBox(groupId, iconName, titleText, countText, extraRightBuild = null) {
    const grp = mk(doc, 'div', 'ft-outl-grp');
    const gh = mk(doc, 'div', 'ft-outl-grp-h');
    const isCol = !filterKeyword && collapsedGroups.has(groupId);
    const left = mk(doc, 'span', 'ft-outl-grp-hl');
    left.appendChild(mk(doc, 'span', '', isCol ? '▸' : '▾'));
    const ico = createFtIcon(iconName, { doc, size: 13, color: 'var(--ft-accent-hi,#72A6B9)' });
    if (ico) left.appendChild(ico);
    left.appendChild(mk(doc, 'span', '', titleText));
    const rightWrap = mk(doc, 'span', '');
    rightWrap.style.cssText = 'display:flex;align-items:center;gap:4px;flex-shrink:0;';
    if (extraRightBuild) extraRightBuild(rightWrap);
    rightWrap.appendChild(mk(doc, 'span', 'ft-outl-pill', countText));
    gh.append(left, rightWrap);
    gh.addEventListener('click', (ev) => {
      if (ev.target?.tagName === 'BUTTON') return;
      if (collapsedGroups.has(groupId)) collapsedGroups.delete(groupId); else collapsedGroups.add(groupId);
      renderTree();
    });
    grp.appendChild(gh);
    const list = mk(doc, 'div', 'ft-outl-grp-list');
    if (isCol) list.style.display = 'none';
    grp.appendChild(list);
    return { grp, list };
  }

  function appendTreeRow(listEl, nodeSpec) {
    const { kind, id, label, iconName = null, pillText = '', pillOn = false, onPillClick = null } = nodeSpec;
    const row = mk(doc, 'div', `ft-outl-item${isSelected(kind, id) ? ' selected' : ''}`);
    row.dataset.outlinerKey = `${kind}:${id}`;
    const leftWrap = mk(doc, 'span', 'ft-outl-item-l');
    const icoKey = iconName || resolveEntityIconName(kind);
    const ico = createFtIcon(icoKey, { doc, size: 13, color: kind === 'directional_light' ? 'var(--ft-gold,#C49B5C)' : 'var(--ft-accent-hi,#72A6B9)' });
    if (ico) leftWrap.appendChild(ico);
    leftWrap.appendChild(mk(doc, 'span', 'ft-outl-item-name', label));
    row.appendChild(leftWrap);
    if (pillText) {
      const pill = mk(doc, 'span', `ft-outl-pill${pillOn ? ' on' : ''}`, pillText);
      if (onPillClick) pill.addEventListener('click', (ev) => { ev.stopPropagation?.(); onPillClick(); });
      row.appendChild(pill);
    }
    row.addEventListener('click', () => selectItem(nodeSpec));
    row.addEventListener('dblclick', () => selectItem(nodeSpec, { focus: true }));
    row.addEventListener('contextmenu', (ev) => {
      ev.preventDefault?.(); ev.stopPropagation?.();
      selectItem(nodeSpec);
      onNodeContextMenu?.(nodeSpec, ev);
    });
    listEl.appendChild(row);
    return row;
  }

  function renderTree() {
    if (!treeEl || !doc || disposed) return;
    clearChildren(treeEl);
    const snap = getSceneSnapshot() || {};

    // 1. 光源组（一等实体 DirectionalLight + 动态 Point/Spot/Directional）
    const dirLight = snap.directionalLight !== undefined
      ? snap.directionalLight
      : (snap.sunElevationDeg !== undefined ? { id: 'main_directional_light', label: 'DirectionalLight (Main Sun)', enabled: true, elevationDeg: snap.sunElevationDeg } : null);
    const dynLights = (snap.lights || []).filter((l) => matchesFilter(l.label, l.type));
    const showDir = Boolean(dirLight && matchesFilter(dirLight.label || 'DirectionalLight', 'directional sun'));
    const totalLights = (dirLight ? 1 : 0) + (snap.lights?.length || 0);
    if (showDir || dynLights.length > 0 || !filterKeyword) {
      const { grp, list } = createGroupBox('lights', 'sun', '光源 · Lights', `${totalLights}`, (rw) => {
        const emitAdd = (t) => { if (onAddEntity) onAddEntity(t); else onAddLight?.(t); renderTree(); };
        if (!dirLight && (onAddEntity || onAddLight)) {
          const bSun = mk(doc, 'button', 'ft-outl-mini-btn', '+主光');
          bSun.dataset.outlinerAdd = 'directional_light';
          bSun.addEventListener('click', (e) => { e.stopPropagation?.(); emitAdd('directional_light'); });
          rw.appendChild(bSun);
        }
        if (onAddLight || onAddEntity) {
          const bPt = mk(doc, 'button', 'ft-outl-mini-btn', '+点光');
          bPt.addEventListener('click', (e) => { e.stopPropagation?.(); emitAdd('point'); });
          const bSp = mk(doc, 'button', 'ft-outl-mini-btn', '+聚光');
          bSp.addEventListener('click', (e) => { e.stopPropagation?.(); emitAdd('spot'); });
          rw.append(bPt, bSp);
        }
      });
      if (showDir) {
        const sunOn = dirLight.enabled !== false;
        appendTreeRow(list, {
          ...dirLight, kind: 'directional_light', id: dirLight.id || 'main_directional_light', iconName: 'sun',
          label: dirLight.label || 'DirectionalLight (Main Sun)',
          pillText: sunOn ? `${Math.round(Number(dirLight.elevationDeg ?? 26))}°` : '已禁用', pillOn: sunOn,
          onPillClick: onToggleNodeEnabled ? () => { onToggleNodeEnabled('directional_light', dirLight.id || 'main_directional_light', !sunOn); renderTree(); } : null,
        });
      } else if (!dirLight && !filterKeyword) {
        const hint = mk(doc, 'div', 'ft-outl-item', '当前无主方向光 (平行光 = 0 · 点 +主光 放置)');
        hint.style.color = 'var(--ft-text-2,#9A968D)';
        hint.addEventListener('click', () => selectItem({ kind: 'directional_light_missing', id: 'no_main_light', label: '场景无主方向光' }));
        list.appendChild(hint);
      }
      for (const l of dynLights) {
        const lOn = l.enabled !== false && snap.lightsEnabled !== false;
        const isDir = l.type === 'directional';
        appendTreeRow(list, {
          ...l, kind: 'light', id: l.id, iconName: isDir ? 'sun' : (l.type === 'spot' ? 'spot' : 'point'),
          label: l.label, pillText: isDir ? '平行光' : (l.type === 'spot' ? '聚光' : '点光'), pillOn: lOn,
        });
      }
      treeEl.appendChild(grp);
    }

    // 2. 音频组（AudioSource 3D 空间声源）
    const rawAudios = snap.audioSources || [];
    const audios = rawAudios.filter((a) => matchesFilter(a.label || a.clipName, 'audio'));
    if (audios.length > 0 || (rawAudios.length > 0 && !filterKeyword) || (onAddEntity && !filterKeyword)) {
      const { grp, list } = createGroupBox('audio', 'audio', '音频 · Audio', `${rawAudios.length}`, (rw) => {
        if (!onAddEntity) return;
        const bAud = mk(doc, 'button', 'ft-outl-mini-btn', '+声源');
        bAud.addEventListener('click', (e) => { e.stopPropagation?.(); onAddEntity('audio'); renderTree(); });
        rw.appendChild(bAud);
      });
      for (const a of audios) {
        appendTreeRow(list, {
          ...a, kind: 'audio', id: a.id, iconName: 'audio', label: a.label || a.clipName || a.id,
          pillText: a.muted ? '静音' : `${Math.round(Number(a.maxDistance ?? 40))}m`, pillOn: !a.muted,
          onPillClick: onToggleNodeEnabled ? () => { onToggleNodeEnabled('audio', a.id, Boolean(a.muted)); renderTree(); } : null,
        });
      }
      treeEl.appendChild(grp);
    }

    // 3. 体积与后效组（GiVolume + PostProcessVolume 10 大后效）
    const giVols = (snap.giVolumes || []).filter((g) => matchesFilter(g.label || g.id, 'givolv volume'));
    const postItems = ['postprocess_volume', ...ORDERED_POST_EFFECT_IDS]
      .map((id) => POST_PROCESS_EFFECT_SPECS[id]).filter((sp) => sp && matchesFilter(sp.label, sp.id));
    if (giVols.length > 0 || postItems.length > 0) {
      const activeCnt = ORDERED_POST_EFFECT_IDS.filter((id) => Boolean(snap.postEffects?.[id])).length;
      const { grp, list } = createGroupBox('post', 'volume', '体积与后效 · Volumes', `${giVols.length + activeCnt}/${giVols.length + ORDERED_POST_EFFECT_IDS.length}`, (rw) => {
        if (!onAddEntity) return;
        const bGv = mk(doc, 'button', 'ft-outl-mini-btn', '+GIVol');
        bGv.addEventListener('click', (e) => { e.stopPropagation?.(); onAddEntity('gi_volume'); renderTree(); });
        rw.appendChild(bGv);
      });
      for (const gv of giVols) {
        const gvOn = gv.enabled !== false;
        appendTreeRow(list, {
          ...gv, kind: 'gi_volume', id: gv.id, iconName: 'volume', label: gv.label || gv.id,
          pillText: gvOn ? `P${gv.priority ?? 10}` : '关', pillOn: gvOn,
          onPillClick: onToggleNodeEnabled ? () => { onToggleNodeEnabled('gi_volume', gv.id, !gvOn); renderTree(); } : null,
        });
      }
      for (const sp of postItems) {
        const isVol = Boolean(sp.isVolumeRoot);
        const on = isVol ? activeCnt > 0 : Boolean(snap.postEffects?.[sp.id]);
        appendTreeRow(list, {
          kind: 'postprocess', id: sp.id, iconName: 'post', label: sp.label,
          pillText: isVol ? '总表' : (on ? '开' : '关'), pillOn: on,
          onPillClick: isVol ? null : () => { onTogglePostEffect?.(sp.id, !on); renderTree(); },
        });
      }
      treeEl.appendChild(grp);
    }

    // 4. 相机组
    const cams = (snap.cameras || []).filter((c) => matchesFilter(c.label || c.name, c.id));
    if (cams.length > 0) {
      const { grp, list } = createGroupBox('cameras', 'camera', '相机 · Cameras', `${cams.length}`);
      for (const c of cams) {
        appendTreeRow(list, {
          ...c, kind: 'camera', id: c.id, iconName: 'camera', label: c.label || c.name || c.id,
          pillText: c.previewActive ? '预览中' : (c.role || 'Cam'), pillOn: Boolean(c.previewActive),
        });
      }
      treeEl.appendChild(grp);
    }

    // 5. 场景对象组（按资产类型折叠分桶，双击精确定位）
    const objs = (snap.objects || []).filter((o) => matchesFilter(o.label, o.category));
    if (objs.length > 0 || !filterKeyword) {
      const { grp, list } = createGroupBox('objects', 'cube', '场景对象 · Objects', `${snap.objects?.length || 0}`);
      const byCat = new Map();
      for (const o of objs) {
        const cat = o.category || 'SceneMesh';
        if (!byCat.has(cat)) byCat.set(cat, []);
        byCat.get(cat).push(o);
      }
      for (const [cat, arr] of byCat.entries()) {
        if (byCat.size > 1 && arr.length > 2 && !filterKeyword) {
          const catCol = collapsedAssetBuckets.has(cat);
          const catHdr = mk(doc, 'div', 'ft-outl-item', `${catCol ? '▸' : '▾'} ${cat} (${arr.length})`);
          catHdr.style.color = 'var(--ft-accent-hi,#72A6B9)';
          catHdr.addEventListener('click', () => {
            if (collapsedAssetBuckets.has(cat)) collapsedAssetBuckets.delete(cat); else collapsedAssetBuckets.add(cat);
            renderTree();
          });
          list.appendChild(catHdr);
          if (catCol) continue;
        }
        for (const o of arr) {
          appendTreeRow(list, { ...o, kind: 'mesh', id: o.id, iconName: 'cube', label: o.label, pillText: o.materialName || `#${o.id}`, pillOn: false });
        }
      }
      treeEl.appendChild(grp);
    }
  }

  function open() { if (!disposed) { isOpen = true; if (windowManager?.allPanelsHidden) windowManager.setAllPanelsHidden(false); root?.classList?.add('open'); windowManager?.bringToFront?.(panelId); renderTree(); onOpenStateChange?.(true); } }
  function close() { if (!disposed) { isOpen = false; root?.classList?.remove('open'); onOpenStateChange?.(false); } }
  const toggle = () => (isOpen ? (close(), false) : (open(), true));

  function onKeyDown(ev) {
    if (disposed || !enableHotkeyO || ev.code !== 'KeyO' || ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return;
    const tag = String(ev.target?.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || isCameraFlying()) return;
    ev.preventDefault?.();
    toggle();
  }

  if (doc && container) {
    injectOutlinerStyles(doc);
    frame = createFtPanelFrame({
      container, doc, windowObj, panelId, title: '世界大纲 · Outliner', icon: 'folder', shortcut: 'O',
      className: `ft-outl-win${isOpen ? ' open' : ''}`, windowManager, minWidth: 250, minHeight: 190, maxWidth: 480,
      onClose: () => close(),
    });
    root = frame.root;
    const sWrap = mk(doc, 'div', 'ft-outl-search-wrap');
    searchInp = Object.assign(mk(doc, 'input', 'ft-outl-search'), { type: 'search', placeholder: '搜索光源 / 声源 / 体积 / 相机 / 对象...' });
    searchInp.addEventListener('input', () => { filterKeyword = String(searchInp.value || '').trim(); renderTree(); });
    sWrap.appendChild(searchInp);

    treeEl = mk(doc, 'div', 'ft-outl-tree');
    treeEl.addEventListener('contextmenu', (ev) => {
      if (ev.target === treeEl) { ev.preventDefault?.(); onBlankContextMenu?.(ev); }
    });
    frame.body.append(sWrap, treeEl);
    windowObj?.addEventListener?.('keydown', onKeyDown);
    if (isOpen) renderTree();
  }

  return {
    open, close, toggle,
    refresh: () => { if (isOpen) renderTree(); },
    setFilter: (q) => { filterKeyword = String(q || '').trim(); if (searchInp) searchInp.value = filterKeyword; if (isOpen) renderTree(); },
    setSelection: (sel, { silent = true } = {}) => {
      curSelection = sel ? { kind: sel.kind, id: sel.id } : null;
      if (!silent && sel) onSelectNode?.(sel);
      if (isOpen) renderTree();
    },
    selectNode: (kind, id, { focus = false } = {}) => selectItem({ kind, id, label: POST_PROCESS_EFFECT_SPECS[id]?.label || String(id) }, { focus }),
    getSelection: () => (curSelection ? { ...curSelection } : null),
    get isOpen() { return isOpen; },
    get rootElement() { return root; },
    dispose() {
      if (disposed) return;
      disposed = true;
      windowObj?.removeEventListener?.('keydown', onKeyDown);
      frame?.dispose?.();
      frame = null; root = null; treeEl = null;
    },
  };
}
