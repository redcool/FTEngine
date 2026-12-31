// FtSceneOutlinerPanel.js — FTEditor Hierarchy 全对象场景大纲树（光源含一等主光 / 音频 / 体积与后效 / 相机 / 场景对象 · 双击精确定位 · 右键菜单 · <=355L）。
// 严格位于 FTEngine/editor/ 内，0 innerHTML、0 空 catch、0 盘符，--release 正式发包 0 B 物理剥离；接入 EditorPanelWindowManager。

import { injectFtEditorTheme } from './FtEditorTheme.js';
import { POST_PROCESS_EFFECT_SPECS, ORDERED_POST_EFFECT_IDS } from './FtPostProcessInspectorView.js';

const STYLE_ID = 'ft-scene-outliner-panel-style-v1';

function injectOutlinerStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtEditorTheme(doc);
  if (typeof doc.getElementById === 'function' && doc.getElementById(STYLE_ID)) return;
  const mount = doc.head || doc.documentElement || null;
  if (!mount || typeof mount.appendChild !== 'function') return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `.ft-outl-win{position:fixed;top:142px;right:14px;width:332px;height:344px;max-height:calc(100vh - 160px);z-index:1645;display:none;flex-direction:column;background:rgba(13,19,32,.96);color:#e2e8f0;border:1px solid rgba(148,163,184,.24);border-radius:9px;box-shadow:0 14px 36px rgba(0,0,0,.62);backdrop-filter:blur(10px);font:11.8px/1.38 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;overflow:hidden;}
.ft-outl-win.open{display:flex;} .ft-outl-hdr{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:7px 10px;background:#111829;border-bottom:1px solid rgba(148,163,184,.18);user-select:none;}
.ft-outl-title{font-weight:700;font-size:12.3px;color:#7dd3fc;white-space:nowrap;} .ft-outl-body{display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden;}
.ft-outl-search-wrap{padding:6px 8px;border-bottom:1px solid rgba(148,163,184,.14);display:flex;gap:5px;}
.ft-outl-search{flex:1;padding:4px 8px;border-radius:6px;border:1px solid rgba(148,163,184,.28);background:#0b111e;color:#f8fafc;font-size:11.2px;outline:none;} .ft-outl-search:focus{border-color:#4b77f5;}
.ft-outl-tree{flex:1;overflow-y:auto;padding:6px 7px;display:flex;flex-direction:column;gap:5px;}
.ft-outl-grp{flex-shrink:0;border:1px solid rgba(148,163,184,.16);border-radius:7px;background:rgba(18,26,43,.84);}
.ft-outl-grp-h{display:flex;align-items:center;justify-content:space-between;padding:5px 8px;cursor:pointer;background:rgba(24,34,54,.85);font-weight:700;font-size:11px;color:#cbd5e1;user-select:none;}
.ft-outl-grp-list{display:flex;flex-direction:column;padding:3px 4px;gap:2px;}
.ft-outl-item{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:3.5px 7px;border-radius:5px;cursor:pointer;color:#cbd5e1;font-size:11.2px;border:1px solid transparent;}
.ft-outl-item:hover{background:rgba(75,119,245,.16);color:#fff;} .ft-outl-item.selected{background:rgba(75,119,245,.28);border-color:rgba(75,119,245,.68);color:#fff;font-weight:600;}
.ft-outl-pill{font:10px ui-monospace,Consolas,monospace;padding:1px 6px;border-radius:999px;border:1px solid rgba(148,163,184,.32);background:rgba(11,17,30,.85);color:#94a3b8;cursor:pointer;flex-shrink:0;}
.ft-outl-pill.on{border-color:rgba(52,211,153,.55);background:rgba(16,185,129,.18);color:#34d399;}
.ft-outl-mini-btn{padding:1px 6px;border-radius:4px;border:1px solid rgba(75,119,245,.45);background:rgba(75,119,245,.18);color:#e0f2fe;font-size:10.2px;cursor:pointer;}`;
  mount.appendChild(st);
}

const mk = (doc, tag, cls = '', txt = null) => {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (txt !== null && txt !== undefined) el.textContent = String(txt);
  return el;
};
const clearChildren = (el) => { while (el && el.firstChild) el.removeChild(el.firstChild); };

/** 创建 FTEditor Hierarchy 全对象场景大纲树（全部 7 类实体支持单击检视、双击平滑聚焦定位、右键上下文菜单）。 */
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
  let root = null, hdrEl = null, bodyWrap = null, searchInp = null, treeEl = null, unregWin = null, disposed = false;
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

  function createGroupBox(groupId, titleText, countText, extraRightBuild = null) {
    const grp = mk(doc, 'div', 'ft-outl-grp');
    const gh = mk(doc, 'div', 'ft-outl-grp-h');
    const isCol = !filterKeyword && collapsedGroups.has(groupId);
    const left = mk(doc, 'span', '', `${isCol ? '▸' : '▾'} ${titleText}`);
    const rightWrap = mk(doc, 'span', '');
    rightWrap.style.cssText = 'display:flex;align-items:center;gap:4px;';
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
    const { kind, id, label, pillText = '', pillOn = false, onPillClick = null } = nodeSpec;
    const row = mk(doc, 'div', `ft-outl-item${isSelected(kind, id) ? ' selected' : ''}`);
    row.dataset.outlinerKey = `${kind}:${id}`;
    const nameSpan = mk(doc, 'span', '', label);
    nameSpan.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    row.appendChild(nameSpan);
    if (pillText) {
      const pill = mk(doc, `span`, `ft-outl-pill${pillOn ? ' on' : ''}`, pillText);
      if (onPillClick) pill.addEventListener('click', (ev) => { ev.stopPropagation?.(); onPillClick(); });
      row.appendChild(pill);
    }
    row.addEventListener('click', () => selectItem(nodeSpec));
    row.addEventListener('dblclick', () => selectItem(nodeSpec, { focus: true }));
    row.addEventListener('contextmenu', (ev) => {
      ev.preventDefault?.();
      ev.stopPropagation?.();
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

    // 1. 光源组（一等实体 DirectionalLight 主光 + 动态 Point/Spot，主光删除后诚实消失并显示 +主光 按钮！）
    const dirLight = snap.directionalLight !== undefined
      ? snap.directionalLight
      : (snap.sunElevationDeg !== undefined ? { id: 'main_directional_light', label: 'DirectionalLight (Main Sun)', enabled: true, elevationDeg: snap.sunElevationDeg } : null);
    const dynLights = (snap.lights || []).filter((l) => matchesFilter(l.label, l.type));
    const showDir = Boolean(dirLight && matchesFilter(dirLight.label || 'DirectionalLight', 'directional sun'));
    const totalLights = (dirLight ? 1 : 0) + (snap.lights?.length || 0);
    if (showDir || dynLights.length > 0 || !filterKeyword) {
      const { grp, list } = createGroupBox('lights', '💡 光源 (Lights)', `${totalLights}`, (rw) => {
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
          ...dirLight, kind: 'directional_light', id: dirLight.id || 'main_directional_light',
          label: `☀ ${dirLight.label || 'DirectionalLight (Main Sun)'}`,
          pillText: sunOn ? `${Math.round(Number(dirLight.elevationDeg ?? 26))}°` : '已禁用',
          pillOn: sunOn,
          onPillClick: onToggleNodeEnabled ? () => { onToggleNodeEnabled('directional_light', dirLight.id || 'main_directional_light', !sunOn); renderTree(); } : null,
        });
      } else if (!dirLight && !filterKeyword) {
        const hint = mk(doc, 'div', 'ft-outl-item', '⚪ 当前无主方向光 (平行光 = 0 · 右键或点 +主光 放置)');
        hint.style.color = '#94a3b8';
        hint.addEventListener('click', () => selectItem({ kind: 'directional_light_missing', id: 'no_main_light', label: '场景无主方向光' }));
        list.appendChild(hint);
      }
      for (const l of dynLights) {
        const lOn = l.enabled !== false && snap.lightsEnabled !== false;
        const isDir = l.type === 'directional';
        appendTreeRow(list, {
          ...l, kind: 'light', id: l.id, label: `${isDir ? '☀' : '💡'} ${l.label}`,
          pillText: isDir ? '平行光' : (l.type === 'spot' ? '聚光' : '点光'), pillOn: lOn,
        });
      }
      treeEl.appendChild(grp);
    }

    // 2. 音频组（AudioSource 3D 空间声源）
    const rawAudios = snap.audioSources || [];
    const audios = rawAudios.filter((a) => matchesFilter(a.label || a.clipName, 'audio'));
    if (audios.length > 0 || (rawAudios.length > 0 && !filterKeyword) || (onAddEntity && !filterKeyword)) {
      const { grp, list } = createGroupBox('audio', '🔊 音频 (Audio)', `${rawAudios.length}`, (rw) => {
        if (!onAddEntity) return;
        const bAud = mk(doc, 'button', 'ft-outl-mini-btn', '+声源');
        bAud.addEventListener('click', (e) => { e.stopPropagation?.(); onAddEntity('audio'); renderTree(); });
        rw.appendChild(bAud);
      });
      for (const a of audios) {
        appendTreeRow(list, {
          ...a, kind: 'audio', id: a.id, label: `🔊 ${a.label || a.clipName || a.id}`,
          pillText: a.muted ? '静音' : `${Math.round(Number(a.maxDistance ?? 40))}m`,
          pillOn: !a.muted,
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
      const { grp, list } = createGroupBox('post', '📦 体积与后效 (Volumes)', `${giVols.length + activeCnt}/${giVols.length + ORDERED_POST_EFFECT_IDS.length}`, (rw) => {
        if (!onAddEntity) return;
        const bGv = mk(doc, 'button', 'ft-outl-mini-btn', '+GIVol');
        bGv.addEventListener('click', (e) => { e.stopPropagation?.(); onAddEntity('gi_volume'); renderTree(); });
        rw.appendChild(bGv);
      });
      for (const gv of giVols) {
        const gvOn = gv.enabled !== false;
        appendTreeRow(list, {
          ...gv, kind: 'gi_volume', id: gv.id, label: `📦 ${gv.label || gv.id}`,
          pillText: gvOn ? `P${gv.priority ?? 10}` : '关', pillOn: gvOn,
          onPillClick: onToggleNodeEnabled ? () => { onToggleNodeEnabled('gi_volume', gv.id, !gvOn); renderTree(); } : null,
        });
      }
      for (const sp of postItems) {
        const isVol = Boolean(sp.isVolumeRoot);
        const on = isVol ? activeCnt > 0 : Boolean(snap.postEffects?.[sp.id]);
        appendTreeRow(list, {
          kind: 'postprocess', id: sp.id, label: sp.label,
          pillText: isVol ? '总表' : (on ? '开' : '关'), pillOn: on,
          onPillClick: isVol ? null : () => { onTogglePostEffect?.(sp.id, !on); renderTree(); },
        });
      }
      treeEl.appendChild(grp);
    }

    // 4. 相机组
    const cams = (snap.cameras || []).filter((c) => matchesFilter(c.label || c.name, c.id));
    if (cams.length > 0) {
      const { grp, list } = createGroupBox('cameras', '📷 相机 (Cameras)', `${cams.length}`);
      for (const c of cams) {
        appendTreeRow(list, {
          ...c, kind: 'camera', id: c.id, label: `📷 ${c.label || c.name || c.id}`,
          pillText: c.previewActive ? '预览中' : (c.role || 'Cam'), pillOn: Boolean(c.previewActive),
        });
      }
      treeEl.appendChild(grp);
    }

    // 5. 场景对象组（按资产类型折叠分桶，双击精确定位）
    const objs = (snap.objects || []).filter((o) => matchesFilter(o.label, o.category));
    if (objs.length > 0 || !filterKeyword) {
      const { grp, list } = createGroupBox('objects', '🧊 场景对象 (Objects)', `${snap.objects?.length || 0}`);
      const byCat = new Map();
      for (const o of objs) {
        const cat = o.category || 'SceneMesh';
        if (!byCat.has(cat)) byCat.set(cat, []);
        byCat.get(cat).push(o);
      }
      for (const [cat, arr] of byCat.entries()) {
        if (byCat.size > 1 && arr.length > 2 && !filterKeyword) {
          const catCol = collapsedAssetBuckets.has(cat);
          const catHdr = mk(doc, 'div', 'ft-outl-item', `${catCol ? '▸' : '▾'} 📁 ${cat} (${arr.length})`);
          catHdr.style.color = '#93c5fd';
          catHdr.addEventListener('click', () => {
            if (collapsedAssetBuckets.has(cat)) collapsedAssetBuckets.delete(cat); else collapsedAssetBuckets.add(cat);
            renderTree();
          });
          list.appendChild(catHdr);
          if (catCol) continue;
        }
        for (const o of arr) {
          appendTreeRow(list, { ...o, kind: 'mesh', id: o.id, label: `🧊 ${o.label}`, pillText: o.materialName || `#${o.id}`, pillOn: false });
        }
      }
      treeEl.appendChild(grp);
    }
  }

  function open() { if (!disposed) { isOpen = true; if (windowManager?.allPanelsHidden) windowManager.setAllPanelsHidden(false); root?.classList.add('open'); windowManager?.bringToFront?.(panelId); renderTree(); onOpenStateChange?.(true); } }
  function close() { if (!disposed) { isOpen = false; root?.classList.remove('open'); onOpenStateChange?.(false); } }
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
    root = mk(doc, 'div', `ft-outl-win${isOpen ? ' open' : ''}`);
    root.dataset.ftPanelId = panelId;
    hdrEl = mk(doc, 'div', 'ft-outl-hdr');
    hdrEl.appendChild(mk(doc, 'span', 'ft-outl-title', '📋 场景大纲 · Hierarchy (O)'));
    const btnClose = mk(doc, 'button', 'ft-outl-mini-btn', '✕');
    btnClose.title = '收起大纲面板 (O)';
    btnClose.addEventListener('click', () => close());
    hdrEl.appendChild(btnClose);

    bodyWrap = mk(doc, 'div', 'ft-outl-body');
    const sWrap = mk(doc, 'div', 'ft-outl-search-wrap');
    searchInp = Object.assign(mk(doc, 'input', 'ft-outl-search'), { type: 'search', placeholder: '🔍 搜索主光 / 声源 / 体积 / 相机 / 雕像…' });
    searchInp.addEventListener('input', () => { filterKeyword = String(searchInp.value || '').trim(); renderTree(); });
    sWrap.appendChild(searchInp);

    treeEl = mk(doc, 'div', 'ft-outl-tree');
    treeEl.addEventListener('contextmenu', (ev) => {
      if (ev.target === treeEl) { ev.preventDefault?.(); onBlankContextMenu?.(ev); }
    });
    bodyWrap.append(sWrap, treeEl);
    root.append(hdrEl, bodyWrap);
    container.appendChild(root);

    if (windowManager && typeof windowManager.registerPanel === 'function') {
      unregWin = windowManager.registerPanel(panelId, root, {
        dragHandleEl: hdrEl, bodyEl: bodyWrap, injectHeaderControls: true, minWidth: 250, minHeight: 190, maxWidth: 480,
      });
    }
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
      unregWin?.();
      windowManager?.unregisterPanel?.(panelId);
      windowObj?.removeEventListener?.('keydown', onKeyDown);
      root?.remove?.();
      root = null; treeEl = null;
    },
  };
}
