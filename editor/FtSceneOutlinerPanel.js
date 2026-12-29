// FtSceneOutlinerPanel.js — FTEditor Hierarchy 场景大纲树浮动面板（4 分组折叠树 + 实时搜索 + 后效直达开关 + 双击聚焦，0 innerHTML · <=345L）。
// 严格位于 FTEngine/editor/ 内，--release 正式发包 0 B 物理剥离；接入 EditorPanelWindowManager（拖拽/缩放/折叠/布局持久化）。

import { POST_PROCESS_EFFECT_SPECS, ORDERED_POST_EFFECT_IDS } from './FtPostProcessInspectorView.js';

const STYLE_ID = 'ft-scene-outliner-panel-style-v1';

function injectOutlinerStyles(doc) {
  if (!doc || doc.getElementById(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `
    .ft-outl-win{position:fixed;top:142px;right:14px;width:328px;height:324px;max-height:calc(100vh - 160px);z-index:1645;
      display:none;flex-direction:column;background:rgba(10,16,28,.95);color:#e2e8f0;
      border:1px solid rgba(56,189,248,.42);border-radius:10px;box-shadow:0 12px 32px rgba(0,0,0,.55);
      backdrop-filter:blur(10px);font:11.8px/1.38 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;overflow:hidden;}
    .ft-outl-win.open{display:flex;}
    .ft-outl-hdr{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:7px 10px;
      background:rgba(15,23,42,.96);border-bottom:1px solid rgba(56,189,248,.24);user-select:none;}
    .ft-outl-title{font-weight:700;font-size:12.3px;color:#38bdf8;white-space:nowrap;}
    .ft-outl-body{display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden;}
    .ft-outl-search-wrap{padding:6px 8px;border-bottom:1px solid rgba(148,163,184,.16);display:flex;gap:5px;}
    .ft-outl-search{flex:1;padding:4px 8px;border-radius:6px;border:1px solid rgba(148,163,184,.32);
      background:#0f172a;color:#f8fafc;font-size:11.2px;outline:none;}
    .ft-outl-search:focus{border-color:#38bdf8;}
    .ft-outl-tree{flex:1;overflow-y:auto;padding:6px 7px;display:flex;flex-direction:column;gap:5px;}
    .ft-outl-grp{flex-shrink:0;border:1px solid rgba(148,163,184,.18);border-radius:7px;background:rgba(15,23,42,.66);}
    .ft-outl-grp-h{display:flex;align-items:center;justify-content:space-between;padding:5px 8px;cursor:pointer;
      background:rgba(30,41,59,.72);font-weight:700;font-size:11px;color:#fbbf24;user-select:none;}
    .ft-outl-grp-list{display:flex;flex-direction:column;padding:3px 4px;gap:2px;}
    .ft-outl-item{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:3.5px 7px;
      border-radius:5px;cursor:pointer;color:#cbd5e1;font-size:11.2px;border:1px solid transparent;}
    .ft-outl-item:hover{background:rgba(56,189,248,.14);color:#fff;}
    .ft-outl-item.selected{background:rgba(2,132,199,.32);border-color:rgba(56,189,248,.65);color:#fff;font-weight:600;}
    .ft-outl-pill{font:10px ui-monospace,Consolas,monospace;padding:1px 6px;border-radius:999px;
      border:1px solid rgba(148,163,184,.35);background:rgba(15,23,42,.85);color:#94a3b8;cursor:pointer;flex-shrink:0;}
    .ft-outl-pill.on{border-color:rgba(52,211,153,.55);background:rgba(16,185,129,.18);color:#34d399;}
    .ft-outl-mini-btn{padding:1px 6px;border-radius:4px;border:1px solid rgba(56,189,248,.4);
      background:rgba(14,165,233,.18);color:#e0f2fe;font-size:10.2px;cursor:pointer;}
  `;
  doc.head.appendChild(st);
}

function mk(doc, tag, cls = '', txt = null) {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (txt !== null && txt !== undefined) el.textContent = String(txt);
  return el;
}

function clearChildren(el) {
  while (el && el.firstChild) el.removeChild(el.firstChild);
}

/**
 * 创建 FTEditor Hierarchy 场景大纲浮动面板：
 * 1) 🎬 后效与环境 (PostProcessVolume + 10 项后效开关与直达 Inspector)
 * 2) 📷 相机 (SceneCamera / MainCamera 画中画预览)
 * 3) 💡 光源 (主太阳方向光 + 动态点光/聚光 + 快捷新建)
 * 4) 🧊 场景扫描对象 (按资产类型分组 + 单击选中 Gizmo/Inspector + 双击 F 聚焦)
 */
export function createFtSceneOutlinerPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  windowObj = typeof window !== 'undefined' ? window : null,
  windowManager = null,
  panelId = 'ft_scene_outliner',
  initiallyOpen = false,
  enableHotkeyO = true,
  isCameraFlying = () => false,
  getSceneSnapshot = () => ({ cameras: [], lights: [], objects: [], postEffects: {} }),
  onSelectNode = null,
  onFocusNode = null,
  onTogglePostEffect = null,
  onAddLight = null,
  onOpenStateChange = null,
} = {}) {
  const doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let isOpen = Boolean(initiallyOpen);
  let filterKeyword = '';
  let curSelection = null; // { kind, id }
  let root = null, hdrEl = null, bodyWrap = null, searchInp = null, treeEl = null;
  let unregWin = null;
  let disposed = false;
  const collapsedGroups = new Set();
  const collapsedAssetBuckets = new Set();

  function matchesFilter(label, sub = '') {
    if (!filterKeyword) return true;
    const q = filterKeyword.toLowerCase();
    return String(label || '').toLowerCase().includes(q) || String(sub || '').toLowerCase().includes(q);
  }

  function isSelected(kind, id) {
    return Boolean(curSelection && curSelection.kind === kind && String(curSelection.id) === String(id));
  }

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
      if (collapsedGroups.has(groupId)) collapsedGroups.delete(groupId);
      else collapsedGroups.add(groupId);
      renderTree();
    });
    grp.appendChild(gh);
    const list = mk(doc, 'div', 'ft-outl-grp-list');
    if (isCol) list.style.display = 'none';
    grp.appendChild(list);
    return { grp, list };
  }

  function appendTreeRow(listEl, { kind, id, label, pillText = '', pillOn = false, onPillClick = null }) {
    const row = mk(doc, 'div', `ft-outl-item${isSelected(kind, id) ? ' selected' : ''}`);
    row.dataset.outlinerKey = `${kind}:${id}`;
    const nameSpan = mk(doc, 'span', '', label);
    nameSpan.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    row.appendChild(nameSpan);
    if (pillText) {
      const pill = mk(doc, 'span', `ft-outl-pill${pillOn ? ' on' : ''}`, pillText);
      if (onPillClick) {
        pill.addEventListener('click', (ev) => { ev.stopPropagation?.(); onPillClick(); });
      }
      row.appendChild(pill);
    }
    row.addEventListener('click', () => selectItem({ kind, id, label }));
    row.addEventListener('dblclick', () => selectItem({ kind, id, label }, { focus: true }));
    listEl.appendChild(row);
    return row;
  }

  function renderTree() {
    if (!treeEl || !doc || disposed) return;
    clearChildren(treeEl);
    const snap = getSceneSnapshot() || {};

    // 1. 后效与环境组
    const postItems = ['postprocess_volume', ...ORDERED_POST_EFFECT_IDS]
      .map((id) => POST_PROCESS_EFFECT_SPECS[id])
      .filter((sp) => sp && matchesFilter(sp.label, sp.id));
    if (postItems.length > 0) {
      const activeCnt = ORDERED_POST_EFFECT_IDS.filter((id) => Boolean(snap.postEffects?.[id])).length;
      const { grp, list } = createGroupBox('post', '🎬 后效与环境', `${activeCnt}/${ORDERED_POST_EFFECT_IDS.length}`);
      for (const sp of postItems) {
        const isVol = Boolean(sp.isVolumeRoot);
        const on = isVol ? activeCnt > 0 : Boolean(snap.postEffects?.[sp.id]);
        appendTreeRow(list, {
          kind: 'postprocess',
          id: sp.id,
          label: sp.label,
          pillText: isVol ? '总表' : (on ? '开' : '关'),
          pillOn: on,
          onPillClick: isVol ? null : () => { onTogglePostEffect?.(sp.id, !on); renderTree(); },
        });
      }
      treeEl.appendChild(grp);
    }

    // 2. 相机组
    const cams = (snap.cameras || []).filter((c) => matchesFilter(c.label || c.name, c.id));
    if (cams.length > 0) {
      const { grp, list } = createGroupBox('cameras', '📷 相机 (Cameras)', `${cams.length}`);
      for (const c of cams) {
        appendTreeRow(list, {
          kind: 'camera', id: c.id, label: `📷 ${c.label || c.name || c.id}`,
          pillText: c.previewActive ? '预览中' : (c.role || 'Cam'), pillOn: Boolean(c.previewActive),
        });
      }
      treeEl.appendChild(grp);
    }

    // 3. 光源组（主太阳光 + 动态点光/聚光 + 快捷新建按钮）
    const dynLights = (snap.lights || []).filter((l) => matchesFilter(l.label, l.type));
    const showSun = matchesFilter('Directional Sun 主太阳方向光', 'sun');
    if (showSun || dynLights.length > 0 || !filterKeyword) {
      const { grp, list } = createGroupBox('lights', '💡 光源 (Lights)', `${1 + (snap.lights?.length || 0)}`, (rw) => {
        if (!onAddLight) return;
        const bPt = mk(doc, 'button', 'ft-outl-mini-btn', '+点光');
        bPt.addEventListener('click', (e) => { e.stopPropagation?.(); onAddLight('point'); renderTree(); });
        const bSp = mk(doc, 'button', 'ft-outl-mini-btn', '+聚光');
        bSp.addEventListener('click', (e) => { e.stopPropagation?.(); onAddLight('spot'); renderTree(); });
        rw.append(bPt, bSp);
      });
      if (showSun) {
        appendTreeRow(list, {
          kind: 'postprocess', id: 'atmosphere_sky', label: '☀ Directional Sun（主太阳方向光）',
          pillText: `${Math.round(Number(snap.sunElevationDeg ?? 26))}°`, pillOn: true,
        });
      }
      for (const l of dynLights) {
        appendTreeRow(list, {
          kind: 'light', id: l.id, label: `💡 ${l.label}`,
          pillText: l.type === 'spot' ? '聚光' : '点光', pillOn: Boolean(snap.lightsEnabled !== false),
        });
      }
      treeEl.appendChild(grp);
    }

    // 4. 场景扫描对象组（按资产类型折叠分桶，双击或按 F 自动聚焦）
    const objs = (snap.objects || []).filter((o) => matchesFilter(o.label, o.category));
    if (objs.length > 0 || !filterKeyword) {
      const { grp, list } = createGroupBox('objects', '🧊 场景扫描对象', `${snap.objects?.length || 0}`);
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
            if (collapsedAssetBuckets.has(cat)) collapsedAssetBuckets.delete(cat);
            else collapsedAssetBuckets.add(cat);
            renderTree();
          });
          list.appendChild(catHdr);
          if (catCol) continue;
        }
        for (const o of arr) {
          appendTreeRow(list, {
            kind: 'mesh', id: o.id, label: `🧊 ${o.label}`,
            pillText: o.materialName || `#${o.id}`, pillOn: false,
          });
        }
      }
      treeEl.appendChild(grp);
    }
  }

  function open() {
    if (disposed) return;
    isOpen = true;
    if (windowManager?.allPanelsHidden) windowManager.setAllPanelsHidden(false);
    root?.classList.add('open');
    windowManager?.bringToFront?.(panelId);
    renderTree();
    onOpenStateChange?.(true);
  }

  function close() {
    if (disposed) return;
    isOpen = false;
    root?.classList.remove('open');
    onOpenStateChange?.(false);
  }

  function toggle() {
    if (isOpen) close(); else open();
    return isOpen;
  }

  function onKeyDown(ev) {
    if (disposed || !enableHotkeyO) return;
    if (ev.code !== 'KeyO' || ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return;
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
    searchInp = Object.assign(mk(doc, 'input', 'ft-outl-search'), { type: 'search', placeholder: '🔍 搜索后效 / 雕像 / 地形 / 光源…' });
    searchInp.addEventListener('input', () => { filterKeyword = String(searchInp.value || '').trim(); renderTree(); });
    sWrap.appendChild(searchInp);

    treeEl = mk(doc, 'div', 'ft-outl-tree');
    bodyWrap.append(sWrap, treeEl);
    root.append(hdrEl, bodyWrap);
    container.appendChild(root);

    if (windowManager && typeof windowManager.registerPanel === 'function') {
      unregWin = windowManager.registerPanel(panelId, root, {
        dragHandleEl: hdrEl,
        bodyEl: bodyWrap,
        injectHeaderControls: true,
        minWidth: 250,
        minHeight: 190,
        maxWidth: 480,
      });
    }
    windowObj?.addEventListener?.('keydown', onKeyDown);
    if (isOpen) renderTree();
  }

  return {
    open,
    close,
    toggle,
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
