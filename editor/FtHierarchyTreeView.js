// FtHierarchyTreeView.js — Unity/UE 风格多级父子层次树构建与渲染器（纯灰度禁用连带 · 0 行尾状态文字胶囊 · 14px SVG · <=270L）。
// 同时原生解析嵌套 children[] / parentId / hierarchy.roots 真树，并无缝兼容旧平铺 SceneSnapshot。

import { createFtIcon, resolveEntityIconName } from './ui-core/FtIconRegistry.js';
import { POST_PROCESS_EFFECT_SPECS, ORDERED_POST_EFFECT_IDS } from './FtPostProcessInspectorView.js';

const TREE_STYLE_ID = 'ft-hierarchy-tree-view-style-v1';

export function injectFtHierarchyTreeStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function' || doc.getElementById?.(TREE_STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = TREE_STYLE_ID;
  st.textContent = [
    '.ft-htree{flex:1;overflow-y:auto;overflow-x:hidden;padding:4px 4px 8px;display:flex;flex-direction:column;gap:1px;}',
    '.ft-htree-row{position:relative;display:flex;align-items:center;gap:4px;height:24px;min-height:24px;padding-right:6px;border-radius:4px;border:1px solid transparent;color:var(--ft-text-1,#DED9CE);font-size:11.4px;cursor:pointer;user-select:none;transition:background .1s ease;}',
    '.ft-htree-row:hover{background:var(--ft-bg-3,#24282D);}',
    '.ft-htree-row.selected{background:var(--ft-accent-bg,rgba(90,143,163,.22));border-color:var(--ft-border-focus,rgba(90,143,163,.62));box-shadow:inset 2px 0 0 var(--ft-accent-hi,#72A6B9);font-weight:600;}',
    '.ft-htree-row.is-disabled-gray{opacity:.44;filter:saturate(.15);}',
    '.ft-htree-row.is-folder .ft-htree-name{font-weight:600;color:var(--ft-text-2,#9A968D);}.ft-htree-row.selected .ft-htree-name{color:var(--ft-text-1,#DED9CE);}',
    '.ft-htree-guide{position:absolute;top:0;bottom:0;width:1px;background:var(--ft-border-subtle,rgba(222,217,206,.1));pointer-events:none;}',
    '.ft-htree-caret{width:14px;height:14px;padding:0;border:0;border-radius:3px;background:transparent;color:var(--ft-text-2,#9A968D);font-size:10px;line-height:1;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;cursor:pointer;}',
    '.ft-htree-caret:hover{background:var(--ft-bg-4,#2D3238);color:var(--ft-text-1,#DED9CE);}.ft-htree-caret.leaf{visibility:hidden;cursor:default;}',
    '.ft-htree-ico{color:var(--ft-accent-hi,#72A6B9);display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;}',
    '.ft-htree-row.is-folder .ft-htree-ico{color:var(--ft-text-2,#9A968D);}.ft-htree-row.is-sun .ft-htree-ico{color:var(--ft-gold,#C49B5C);}',
    '.ft-htree-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '.ft-htree-acts{display:inline-flex;align-items:center;gap:2px;flex-shrink:0;opacity:0;transition:opacity .12s ease;}',
    '.ft-htree-row:hover .ft-htree-acts,.ft-htree-row.selected .ft-htree-acts,.ft-htree-row.has-lock .ft-htree-acts{opacity:1;}',
    '.ft-htree-act{width:16px;height:16px;padding:0;border:0;border-radius:3px;background:transparent;color:var(--ft-text-2,#9A968D);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;}',
    '.ft-htree-act:hover{background:var(--ft-bg-4,#2D3238);color:var(--ft-text-1,#DED9CE);}.ft-htree-act.locked{color:var(--ft-gold,#C49B5C);}',
    '.ft-htree-empty{padding:16px 10px;text-align:center;color:var(--ft-text-2,#9A968D);font-size:11.2px;}',
  ].join('\n');
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

const mk = (doc, tag, cls = '', txt = null) => {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (txt !== null && txt !== undefined) el.textContent = String(txt);
  return el;
};

function resolveNodeIcon(kind, raw = null) {
  if (raw?.iconName) return raw.iconName;
  const nk = String(raw?.nodeKind || kind || '').toLowerCase();
  if (nk === 'folder' || nk === 'scene') return 'folder';
  if (nk === 'directional_light') return 'sun';
  if (nk === 'point_light') return 'point';
  if (nk === 'spot_light') return 'spot';
  if (kind === 'light') {
    const t = String(raw?.type || raw?.lightType || '').toLowerCase();
    return t === 'directional' ? 'sun' : (t === 'spot' ? 'spot' : 'point');
  }
  return resolveEntityIconName(kind, { isPrefab: Boolean(raw?.isPrefab || raw?.prefabLink?.prefabId) });
}

function normalizeExplicitNode(raw, parentActive) {
  const kind = String(raw.kind || raw.nodeKind || (raw.isFolder ? 'folder' : 'mesh'));
  const id = raw.refId !== undefined ? raw.refId : (raw.id ?? raw.name ?? raw.label ?? 'node');
  const nodeId = String(raw.id ?? id);
  const activeSelf = raw.activeSelf !== undefined ? Boolean(raw.activeSelf)
    : (raw.enabled !== undefined ? Boolean(raw.enabled)
      : (raw.visible !== undefined ? Boolean(raw.visible) : !raw.muted));
  const activeInHierarchy = Boolean(parentActive && activeSelf);
  const children = Array.isArray(raw.children) ? raw.children.map((ch) => normalizeExplicitNode(ch, activeInHierarchy)) : [];
  const isFolder = kind === 'folder' || kind === 'scene' || Boolean(raw.isFolder);
  return {
    id, nodeId, kind, outlinerKey: raw.outlinerKey || `${kind}:${id}`,
    label: String(raw.label ?? raw.name ?? id), iconName: resolveNodeIcon(kind, raw),
    activeSelf, activeInHierarchy, locked: Boolean(raw.locked || raw.editorLocked), isFolder,
    tags: Array.isArray(raw.tags) ? raw.tags : (raw.tag ? [raw.tag] : []),
    raw: { ...raw, kind, id, nodeId, label: String(raw.label ?? raw.name ?? id), activeSelf, activeInHierarchy },
    children,
  };
}

function buildForestFromFlatNodes(list) {
  const byId = new Map();
  const cloned = list.map((n, idx) => ({ ...n, id: n.id ?? `node_${idx}`, children: Array.isArray(n.children) ? [...n.children] : [] }));
  for (const n of cloned) byId.set(String(n.id), n);
  const roots = [];
  for (const n of cloned) {
    if (n.parentId != null && byId.has(String(n.parentId)) && String(n.parentId) !== String(n.id)) byId.get(String(n.parentId)).children.push(n);
    else roots.push(n);
  }
  return roots.map((r) => normalizeExplicitNode(r, true));
}

const mkFolder = (id, key, label, children) => ({
  id, nodeId: id, kind: 'folder', outlinerKey: key, label, iconName: 'folder',
  activeSelf: true, activeInHierarchy: true, locked: false, isFolder: true,
  raw: { kind: 'folder', id, nodeId: id, label }, children,
});

/** 将新式多级树快照或旧平铺 SceneSnapshot 统一规整为多级父子 Hierarchy 森林（带 activeInHierarchy 连带计算）。 */
export function buildHierarchyForest(snap = {}) {
  if (!snap || typeof snap !== 'object') return [];
  const explicit = Array.isArray(snap.hierarchy) ? snap.hierarchy
    : (Array.isArray(snap.hierarchy?.roots) ? snap.hierarchy.roots
      : (snap.hierarchy?.root ? [snap.hierarchy.root] : (Array.isArray(snap.nodes) ? snap.nodes : null)));
  if (explicit && explicit.length > 0) {
    return explicit.some((n) => n && n.parentId != null)
      ? buildForestFromFlatNodes(explicit)
      : explicit.map((n) => normalizeExplicitNode(n, true));
  }

  const roots = [];
  const dirLight = snap.directionalLight !== undefined
    ? snap.directionalLight
    : (snap.sunElevationDeg !== undefined ? { id: 'main_directional_light', label: 'DirectionalLight (Main Sun)', enabled: true, elevationDeg: snap.sunElevationDeg } : null);
  const lightKids = [];
  if (dirLight) {
    lightKids.push(normalizeExplicitNode({ ...dirLight, kind: 'directional_light', id: dirLight.id || 'main_directional_light', label: dirLight.label || 'DirectionalLight (Main Sun)', activeSelf: dirLight.enabled !== false }, true));
  }
  const lightsGlobalOn = snap.lightsEnabled !== false;
  for (const l of (snap.lights || [])) {
    lightKids.push(normalizeExplicitNode({ ...l, kind: 'light', id: l.id, label: l.label || `Light_${l.id}`, activeSelf: l.enabled !== false && lightsGlobalOn }, true));
  }
  if (lightKids.length > 0) roots.push(mkFolder('folder_lighting', 'folder:lighting', 'Environment_Lighting', lightKids));

  const audios = snap.audioSources || [];
  if (audios.length > 0) {
    roots.push(mkFolder('folder_audio', 'folder:audio', 'Audio', audios.map((a) => normalizeExplicitNode({ ...a, kind: 'audio', id: a.id, label: a.label || a.clipName || String(a.id), activeSelf: !a.muted }, true))));
  }

  const giVols = snap.giVolumes || [], hasPost = snap.postEffects && typeof snap.postEffects === 'object';
  if (giVols.length > 0 || hasPost) {
    const volKids = giVols.map((g) => normalizeExplicitNode({ ...g, kind: 'gi_volume', id: g.id, label: g.label || String(g.id), activeSelf: g.enabled !== false }, true));
    if (hasPost) {
      const ppSpec = POST_PROCESS_EFFECT_SPECS.postprocess_volume;
      const ppChildren = ORDERED_POST_EFFECT_IDS.map((id) => {
        const sp = POST_PROCESS_EFFECT_SPECS[id];
        return sp ? normalizeExplicitNode({ kind: 'postprocess', id: sp.id, label: sp.label, activeSelf: Boolean(snap.postEffects[sp.id]) }, true) : null;
      }).filter(Boolean);
      volKids.push({
        id: 'postprocess_volume', nodeId: 'postprocess_volume', kind: 'postprocess', outlinerKey: 'postprocess:postprocess_volume',
        label: ppSpec?.label || 'PostProcessVolume', iconName: 'post', activeSelf: true, activeInHierarchy: true, locked: false, isFolder: false,
        raw: { kind: 'postprocess', id: 'postprocess_volume', label: ppSpec?.label || 'PostProcessVolume' }, children: ppChildren,
      });
    }
    roots.push(mkFolder('folder_volumes', 'folder:volumes', 'Volumes_PostFX', volKids));
  }

  const cams = snap.cameras || [];
  if (cams.length > 0) {
    roots.push(mkFolder('folder_cameras', 'folder:cameras', 'Cameras', cams.map((c) => normalizeExplicitNode({ ...c, kind: 'camera', id: c.id, label: c.label || c.name || String(c.id), activeSelf: c.enabled !== false }, true))));
  }

  const objs = snap.objects || [];
  if (objs.length > 0) {
    const objKids = objs.some((o) => o && o.parentId != null)
      ? buildForestFromFlatNodes(objs.map((o) => ({ ...o, kind: o.kind || 'mesh' })))
      : objs.map((o) => normalizeExplicitNode({ ...o, kind: o.kind || 'mesh', id: o.id, label: o.label || o.name || String(o.id), activeSelf: o.activeSelf !== undefined ? o.activeSelf : (o.visible !== false && o.enabled !== false) }, true));
    roots.push(mkFolder('folder_objects', 'folder:objects', 'Scene_Objects', objKids));
  }
  return roots;
}

/** 递归搜索过滤森林，命中子节点时自动保留并展开完整祖先路径。 */
export function filterHierarchyForest(roots, keyword = '') {
  const q = String(keyword || '').trim().toLowerCase();
  if (!q) return roots;
  const filterNode = (n) => {
    const selfHit = String(n.label || '').toLowerCase().includes(q)
      || String(n.id || '').toLowerCase().includes(q)
      || String(n.kind || '').toLowerCase().includes(q)
      || (Array.isArray(n.tags) && n.tags.some((t) => String(t).toLowerCase().includes(q)));
    const kids = (n.children || []).map(filterNode).filter(Boolean);
    return (selfHit || kids.length > 0) ? { ...n, children: kids, _forceExpand: kids.length > 0 } : null;
  };
  return roots.map(filterNode).filter(Boolean);
}

/** 递归将 Hierarchy 森林渲染进容器（14px/级缩进 + 竖向引导线 + 纯灰度禁用 + 0 行尾状态文字 + 悬停幽灵眼/锁图标）。 */
export function renderHierarchyTreeNodes({
  doc, container, roots, collapsedKeys, selectedKeys,
  onToggleExpand, onSelect, onFocus, onToggleActive, onToggleLocked, onContextMenu,
} = {}) {
  const flatOrder = [];
  const visit = (node, depth) => {
    flatOrder.push(node);
    const hasKids = Array.isArray(node.children) && node.children.length > 0;
    const isCol = hasKids && !node._forceExpand && collapsedKeys.has(node.outlinerKey);
    const isDisabledGray = !node.activeInHierarchy;
    const cls = ['ft-htree-row', selectedKeys.has(node.outlinerKey) ? 'selected' : '', isDisabledGray ? 'is-disabled-gray' : '', node.isFolder ? 'is-folder' : '', node.kind === 'directional_light' ? 'is-sun' : '', node.locked ? 'has-lock' : ''].filter(Boolean).join(' ');

    const row = mk(doc, 'div', cls);
    row.style.paddingLeft = `${6 + depth * 14}px`;
    if (row.dataset) {
      row.dataset.outlinerKey = node.outlinerKey;
      row.dataset.nodeId = String(node.nodeId || node.id);
      row.dataset.nodeDepth = String(depth);
      row.dataset.disabledGray = isDisabledGray ? '1' : '0';
      row.dataset.activeSelf = node.activeSelf ? '1' : '0';
      row.dataset.activeInHierarchy = node.activeInHierarchy ? '1' : '0';
    }
    for (let g = 0; g < depth; g += 1) {
      const guide = mk(doc, 'span', 'ft-htree-guide');
      guide.style.left = `${12 + g * 14}px`;
      row.appendChild(guide);
    }
    const caret = mk(doc, 'button', hasKids ? 'ft-htree-caret' : 'ft-htree-caret leaf', hasKids ? (isCol ? '▸' : '▾') : '');
    caret.type = 'button';
    if (hasKids) {
      if (caret.dataset) caret.dataset.outlinerCaret = node.outlinerKey;
      caret.addEventListener?.('click', (ev) => { ev?.stopPropagation?.(); onToggleExpand?.(node.outlinerKey); });
    }
    row.appendChild(caret);

    const icoWrap = mk(doc, 'span', 'ft-htree-ico');
    const ico = createFtIcon(node.iconName, { doc, size: 14 });
    if (ico) icoWrap.appendChild(ico);
    row.appendChild(icoWrap);
    row.appendChild(mk(doc, 'span', 'ft-htree-name', node.label));

    const acts = mk(doc, 'span', 'ft-htree-acts');
    if (onToggleActive) {
      const eyeBtn = mk(doc, 'button', 'ft-htree-act');
      eyeBtn.type = 'button'; eyeBtn.title = node.activeSelf ? '禁用对象' : '启用对象';
      if (eyeBtn.dataset) eyeBtn.dataset.outlinerEye = node.outlinerKey;
      const eIco = createFtIcon(node.activeSelf ? 'eye' : 'eye-off', { doc, size: 13 });
      if (eIco) eyeBtn.appendChild(eIco);
      eyeBtn.addEventListener?.('click', (ev) => { ev?.stopPropagation?.(); onToggleActive(node, !node.activeSelf); });
      acts.appendChild(eyeBtn);
    }
    if (!node.isFolder && onToggleLocked) {
      const lockBtn = mk(doc, 'button', node.locked ? 'ft-htree-act locked' : 'ft-htree-act');
      lockBtn.type = 'button'; lockBtn.title = node.locked ? '解锁对象' : '锁定对象';
      if (lockBtn.dataset) lockBtn.dataset.outlinerLock = node.outlinerKey;
      const lIco = createFtIcon(node.locked ? 'lock' : 'unlock', { doc, size: 13 });
      if (lIco) lockBtn.appendChild(lIco);
      lockBtn.addEventListener?.('click', (ev) => { ev?.stopPropagation?.(); onToggleLocked(node, !node.locked); });
      acts.appendChild(lockBtn);
    }
    if (acts.children.length > 0) row.appendChild(acts);

    row.addEventListener?.('click', (ev) => { if (node.isFolder) onToggleExpand?.(node.outlinerKey); else onSelect?.(node, ev); });
    row.addEventListener?.('dblclick', () => { if (!node.isFolder) onFocus?.(node); });
    row.addEventListener?.('contextmenu', (ev) => { ev?.preventDefault?.(); ev?.stopPropagation?.(); if (!node.isFolder) onSelect?.(node, ev); onContextMenu?.(node, ev); });
    container.appendChild(row);
    if (hasKids && !isCol) for (const ch of node.children) visit(ch, depth + 1);
  };
  for (const r of roots) visit(r, 0);
  return flatOrder;
}
