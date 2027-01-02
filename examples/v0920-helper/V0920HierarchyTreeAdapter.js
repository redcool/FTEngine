// V0920HierarchyTreeAdapter.js — v0920 多级父子层次大纲树 + GameObject/Components 元数据适配器（<=240L · 0 DOM / 0 Emoji / 0 空 catch · 决策 #170）。
// 对齐 DESIGN-TA-HIERARCHY-INSPECTOR-GIZMOS-001 §3.3 (ft.editor.hierarchy-node/v1)，支持父子禁用真实级联与 + Add Component 撤销闭环。

export const FT_HIERARCHY_SCHEMA = 'ft.editor.hierarchy-node/v1';
export const FT_HIERARCHY_IDS = Object.freeze({
  ROOT: 'scene_canyon_valley_main', LIGHTING: 'folder_lighting', ENVIRONMENT: 'folder_environment',
  STATUES: 'group_statues', CAMERAS_AUDIO: 'folder_cameras_audio', VOLUMES: 'folder_volumes',
});
export const FT_STANDARD_TAGS = Object.freeze(['Untagged', 'MainCamera', 'MainLight', 'Environment', 'HeroAsset', 'AudioZone', 'Volume']);
export const FT_ADDABLE_COMPONENTS = Object.freeze({
  AudioSource:      Object.freeze({ label: 'Audio Source',       props: { clipName: 'sfx_ambient_loop.ftaud', volume: 0.8, minDistance: 3, maxDistance: 40, loop: true } }),
  GiVolume:         Object.freeze({ label: 'GI Volume',          props: { boundsSize: [24, 14, 24], blendDistance: 6, priority: 10, skyVisibility: 0.25 } }),
  BoxCollider:      Object.freeze({ label: 'Box Collider',       props: { size: [1, 1, 1], center: [0, 0.5, 0], isTrigger: false } }),
  LightProbeAnchor: Object.freeze({ label: 'Light Probe Anchor', props: { radius: 8.0, intensity: 1.0 } }),
  RotatorScript:    Object.freeze({ label: 'Rotator Script',     props: { speedDegPerSec: 18, axis: [0, 1, 0] } }),
});
const clampLayer = (v, fb = 0) => (Number.isFinite(Number(v)) ? Math.max(0, Math.min(31, Math.trunc(Number(v)))) : fb);
const ENV_ASSET_RE = /terrain|plaza|floor|cliff|rock|boulder/i;

function buildCoreComponents(kind, r = {}) {
  const list = [{ id: 'comp_transform', type: 'Transform', label: 'Transform', enabled: true, removable: false, props: { position: r.position || [0, 0, 0], rotationDeg: r.rotationDeg || [0, 0, 0], scale: r.scale || [1, 1, 1] } }];
  if (kind === 'directional_light') list.push({ id: 'comp_dir_light', type: 'DirectionalLight', label: 'Directional Light', enabled: r.enabled !== false, removable: false, props: { isPrimarySun: Boolean(r.isPrimarySun), intensity: r.intensity ?? 3.5, castShadow: r.castShadow !== false, color: r.color || [1, 0.9, 0.75] } });
  else if (kind === 'point_light') list.push({ id: 'comp_pt_light', type: 'PointLight', label: 'Point Light', enabled: r.enabled !== false, removable: false, props: { intensity: r.intensity ?? 11.5, radius: r.radius ?? 28, castShadow: Boolean(r.castShadow) } });
  else if (kind === 'spot_light') list.push({ id: 'comp_sp_light', type: 'SpotLight', label: 'Spot Light', enabled: r.enabled !== false, removable: false, props: { intensity: r.intensity ?? 14, radius: r.radius ?? 36, outerAngleDeg: r.outerAngleDeg ?? 58, innerAngleDeg: r.innerAngleDeg ?? 34, castShadow: Boolean(r.castShadow) } });
  else if (kind === 'mesh') list.push({ id: 'comp_mesh', type: 'FtVirtualMeshRenderer', label: 'Mesh Renderer', enabled: true, removable: false, props: { assetId: r.assetId || '', materialId: r.materialId ?? 0 } }, { id: 'comp_mat', type: 'FtPbrMaterial', label: 'Material (FT_PBR)', enabled: true, removable: false, props: { materialId: r.materialId ?? 0, materialName: r.materialName || '' } });
  else if (kind === 'camera') list.push({ id: 'comp_cam', type: 'Camera', label: 'Camera', enabled: true, removable: false, props: { fovDeg: r.fovDeg ?? 54, projection: r.projection || 'perspective' } });
  else if (kind === 'audio') list.push({ id: 'comp_audio', type: 'AudioSource', label: 'Audio Source', enabled: !r.muted, removable: false, props: { clipName: r.clipName || '', volume: r.volume ?? 0.8, maxDistance: r.maxDistance ?? 45 } });
  else if (kind === 'gi_volume') list.push({ id: 'comp_givol', type: 'GiVolume', label: 'GI Volume', enabled: r.enabled !== false, removable: false, props: { priority: r.priority ?? 10, skyVisibility: r.skyVisibility ?? 0.2 } });
  else if (kind === 'postprocess') list.push({ id: 'comp_ppv', type: 'PostProcessVolume', label: 'Post Process Volume', enabled: true, removable: false, props: { effects: r.postEffects || {} } });
  return list;
}

/** 创建 v0920 场景多级父子层次树与 GameObject/Components 元数据适配器。 */
export function createV0920HierarchyTreeAdapter({ sceneName = 'Canyon_Valley_Main', commandStack = null, onChange = null } = {}) {
  const overrides = new Map();
  let lastById = new Map(), lastRoot = null, compSeq = 1;
  const ensureOv = (id) => { const k = String(id); if (!overrides.has(k)) overrides.set(k, { extraComponents: [] }); return overrides.get(k); };

  function makeNode(id, defName, parentId, nodeKind, { tag = 'Untagged', layer = 0, isStatic = false, activeSelf = true, locked = false, refId = id, refKind = nodeKind, ref = null } = {}) {
    const ov = overrides.get(String(id)), name = ov?.name || defName;
    const effActive = ov?.activeSelf !== undefined ? Boolean(ov.activeSelf) : Boolean(activeSelf);
    const components = [...buildCoreComponents(nodeKind, ref || {}), ...(Array.isArray(ov?.extraComponents) ? ov.extraComponents.map((c) => ({ ...c, props: { ...(c.props || {}) } })) : [])];
    return {
      $schema: FT_HIERARCHY_SCHEMA, id: String(id), name, label: name, parentId: ov?.parentId ?? parentId, children: [],
      activeSelf: effActive, activeInHierarchy: effActive, locked: ov?.locked !== undefined ? Boolean(ov.locked) : Boolean(locked),
      isStatic: ov?.isStatic !== undefined ? Boolean(ov.isStatic) : Boolean(isStatic), isPrefab: false,
      nodeKind, kind: refKind, refId, tag: ov?.tag !== undefined ? String(ov.tag) : tag,
      layer: ov?.layer !== undefined ? clampLayer(ov.layer, layer) : clampLayer(layer, 0),
      components, componentTypes: components.map((c) => c.type),
    };
  }

  function recomputeCascade(rootNode, byIdMap) {
    const visited = new Set();
    const walk = (node, pActive) => {
      if (!node || visited.has(node.id)) return;
      visited.add(node.id);
      node.activeInHierarchy = Boolean(pActive && node.activeSelf !== false);
      byIdMap.set(node.id, node);
      for (const ch of node.children) walk(ch, node.activeInHierarchy);
    };
    walk(rootNode, true);
  }

  function buildHierarchyTree({ sceneName: customName = sceneName, lights = [], meshes = [], emptyNodes = [], cameras = [], audioSources = [], giVolumes = [], postEffects = {} } = {}) {
    const byId = new Map();
    const root = makeNode(FT_HIERARCHY_IDS.ROOT, customName, null, 'scene', { tag: 'Untagged', layer: 0, isStatic: true, refKind: 'scene' });
    const fLight = makeNode(FT_HIERARCHY_IDS.LIGHTING, 'Lighting', root.id, 'folder', { tag: 'MainLight', layer: 1, refKind: 'folder' });
    const fEnv = makeNode(FT_HIERARCHY_IDS.ENVIRONMENT, 'Environment', root.id, 'folder', { tag: 'Environment', layer: 0, isStatic: true, refKind: 'folder' });
    const gStatues = makeNode(FT_HIERARCHY_IDS.STATUES, 'Statues_Group', fEnv.id, 'folder', { tag: 'HeroAsset', layer: 2, refKind: 'folder' });
    const fCamAud = makeNode(FT_HIERARCHY_IDS.CAMERAS_AUDIO, 'Cameras & Audio', root.id, 'folder', { tag: 'MainCamera', layer: 0, refKind: 'folder' });
    const fVols = makeNode(FT_HIERARCHY_IDS.VOLUMES, 'Volumes', root.id, 'folder', { tag: 'Volume', layer: 3, refKind: 'folder' });
    const allNodes = [root, fLight, fEnv, gStatues, fCamAud, fVols];

    for (let i = 0; i < lights.length; i += 1) {
      const L = lights[i]; if (!L) continue;
      const isDir = L.type === 'directional', nk = isDir ? 'directional_light' : (L.type === 'spot' ? 'spot_light' : 'point_light');
      allNodes.push(makeNode(L.id, L.label || L.name || nk, fLight.id, nk, { tag: 'MainLight', layer: 1, activeSelf: L.enabled !== false, refId: isDir ? L.id : (Number.isInteger(L.localIdx) ? L.localIdx : i), refKind: isDir ? 'directional_light' : 'light', ref: L }));
    }
    let terrainNamed = false;
    for (const m of meshes) {
      if (!m) continue;
      const isSpawnedPrimitive = Boolean(m.isDynamic || String(m.assetId || '').startsWith('primitive_'));
      const isEnv = !isSpawnedPrimitive && (ENV_ASSET_RE.test(m.assetId || '') || ENV_ASSET_RE.test(m.label || ''));
      const defLabel = (isEnv && !terrainNamed && /terrain/i.test(m.label || m.assetId || '')) ? ((terrainNamed = true), 'Canyon_Terrain_VM') : (m.label || `Mesh_${m.id}`);
      const defaultParentId = (isEnv || isSpawnedPrimitive) ? fEnv.id : gStatues.id;
      const defaultTag = isEnv ? 'Environment' : (isSpawnedPrimitive ? 'Untagged' : 'HeroAsset');
      const defaultLayer = (isEnv || isSpawnedPrimitive) ? 0 : 2;
      const defaultStatic = m.isStatic !== undefined ? Boolean(m.isStatic) : isEnv;
      allNodes.push(makeNode(m.nodeId || `mesh_${m.id}`, defLabel, defaultParentId, 'mesh', { tag: defaultTag, layer: defaultLayer, isStatic: defaultStatic, activeSelf: m.activeSelf !== false, refId: m.id, refKind: 'mesh', ref: m }));
    }
    for (const e of emptyNodes) if (e) allNodes.push(makeNode(e.id, e.label || e.id, fEnv.id, 'empty', { tag: 'Untagged', layer: 0, activeSelf: e.visible !== false, refId: e.id, refKind: 'empty', ref: e }));
    for (const c of cameras) if (c) allNodes.push(makeNode(c.id, c.label || c.name || c.id, fCamAud.id, 'camera', { tag: 'MainCamera', layer: 0, activeSelf: true, refId: c.id, refKind: 'camera', ref: c }));
    for (const a of audioSources) if (a) allNodes.push(makeNode(a.id, a.label || a.clipName || a.id, fCamAud.id, 'audio', { tag: 'AudioZone', layer: 0, activeSelf: !a.muted, refId: a.id, refKind: 'audio', ref: a }));
    for (const g of giVolumes) if (g) allNodes.push(makeNode(g.id, g.label || g.id, fVols.id, 'gi_volume', { tag: 'Volume', layer: 3, activeSelf: g.enabled !== false, refId: g.id, refKind: 'gi_volume', ref: g }));
    allNodes.push(makeNode('postprocess_volume', 'PostProcessVolume', fVols.id, 'postprocess', { tag: 'Volume', layer: 3, activeSelf: true, refId: 'postprocess_volume', refKind: 'postprocess', ref: { postEffects } }));

    for (const n of allNodes) byId.set(n.id, n);
    for (const n of allNodes) {
      if (n.id === root.id) continue;
      const parent = byId.get(n.parentId) || root;
      (parent.id === n.id ? root : parent).children.push(n);
    }
    recomputeCascade(root, byId);
    lastById = byId; lastRoot = root;
    return { $schema: FT_HIERARCHY_SCHEMA, root, roots: [root], flatNodes: allNodes, byId };
  }

  function isNodeActiveInHierarchy(nodeId) {
    const k = String(nodeId), n = lastById.get(k);
    if (n) return Boolean(n.activeInHierarchy);
    const ov = overrides.get(k);
    return ov?.activeSelf !== undefined ? Boolean(ov.activeSelf) : true;
  }
  const collectSubtreeIds = (node, out = []) => { if (!node) return out; out.push(node.id); for (const ch of (node.children || [])) collectSubtreeIds(ch, out); return out; };

  function setNodeActive(nodeId, activeSelf, { recordUndo = false } = {}) {
    const k = String(nodeId), nextVal = Boolean(activeSelf), ov = ensureOv(k);
    const prevVal = ov.activeSelf !== undefined ? Boolean(ov.activeSelf) : (lastById.get(k)?.activeSelf ?? true);
    const apply = (val) => {
      ov.activeSelf = Boolean(val);
      const n = lastById.get(k); if (n) n.activeSelf = Boolean(val);
      if (lastRoot) recomputeCascade(lastRoot, lastById);
      const affectedIds = n ? collectSubtreeIds(n) : [k];
      onChange?.({ reason: 'set_active', nodeId: k, activeSelf: Boolean(val), affectedIds });
      return { nodeId: k, activeSelf: Boolean(val), affectedIds };
    };
    if (recordUndo && commandStack?.execute) {
      commandStack.execute({ label: `${nextVal ? '启用' : '禁用'} ${lastById.get(k)?.name || k}`, do: () => apply(nextVal), undo: () => apply(prevVal) });
      return { nodeId: k, activeSelf: nextVal, affectedIds: collectSubtreeIds(lastById.get(k)) };
    }
    return apply(nextVal);
  }

  function resolveActiveLights(allLights = []) {
    if (!isNodeActiveInHierarchy(FT_HIERARCHY_IDS.ROOT) || !isNodeActiveInHierarchy(FT_HIERARCHY_IDS.LIGHTING)) return [];
    return (Array.isArray(allLights) ? allLights : []).filter((L) => {
      if (!L || L.enabled === false) return false;
      if (overrides.get(String(L.id))?.activeSelf === false) return false;
      const node = lastById.get(String(L.id));
      return node ? Boolean(node.activeInHierarchy) : true;
    });
  }

  function updateNodeMetadata(nodeId, patch = {}, { recordUndo = false } = {}) {
    const k = String(nodeId), ov = ensureOv(k), cur = lastById.get(k);
    const prev = { name: ov.name, tag: ov.tag, layer: ov.layer, isStatic: ov.isStatic, activeSelf: ov.activeSelf, locked: ov.locked };
    const applyPatch = (p) => {
      if (p.name !== undefined && String(p.name).trim()) { ov.name = String(p.name).trim(); if (cur) { cur.name = ov.name; cur.label = ov.name; } }
      if (p.tag !== undefined) { ov.tag = String(p.tag || 'Untagged'); if (cur) cur.tag = ov.tag; }
      if (p.layer !== undefined) { ov.layer = clampLayer(p.layer, 0); if (cur) cur.layer = ov.layer; }
      if (p.isStatic !== undefined) { ov.isStatic = Boolean(p.isStatic); if (cur) cur.isStatic = ov.isStatic; }
      if (p.locked !== undefined) { ov.locked = Boolean(p.locked); if (cur) cur.locked = ov.locked; }
      if (p.activeSelf !== undefined) { ov.activeSelf = Boolean(p.activeSelf); if (cur) cur.activeSelf = ov.activeSelf; if (lastRoot) recomputeCascade(lastRoot, lastById); }
      onChange?.({ reason: 'update_meta', nodeId: k, patch: p });
      return lastById.get(k) || { id: k, ...ov };
    };
    if (recordUndo && commandStack?.execute) { commandStack.execute({ label: `修改属性 ${cur?.name || k}`, do: () => applyPatch(patch), undo: () => applyPatch(prev) }); return lastById.get(k) || { id: k, ...ov }; }
    return applyPatch(patch);
  }

  function syncExtraToLiveNode(k, ov) {
    const n = lastById.get(k);
    if (!n) return;
    n.components = [...n.components.filter((c) => !c.removable), ...ov.extraComponents.map((c) => ({ ...c, props: { ...(c.props || {}) } }))];
    n.componentTypes = n.components.map((c) => c.type);
  }

  function addComponent(nodeId, componentType, customProps = {}, { recordUndo = true } = {}) {
    const k = String(nodeId), spec = FT_ADDABLE_COMPONENTS[componentType], type = String(componentType || 'BoxCollider');
    const comp = { id: `comp_ext_${compSeq++}`, type, label: spec?.label || type, enabled: true, removable: true, props: { ...(spec?.props || {}), ...(customProps || {}) } };
    const ov = ensureOv(k);
    const doAdd = () => { if (!ov.extraComponents.some((c) => c.id === comp.id)) ov.extraComponents.push(comp); syncExtraToLiveNode(k, ov); onChange?.({ reason: 'add_component', nodeId: k, component: comp }); };
    const undoAdd = () => { ov.extraComponents = ov.extraComponents.filter((c) => c.id !== comp.id); syncExtraToLiveNode(k, ov); onChange?.({ reason: 'remove_component', nodeId: k, componentId: comp.id }); };
    if (recordUndo && commandStack?.execute) commandStack.execute({ label: `添加组件 ${comp.label}`, do: doAdd, undo: undoAdd }); else doAdd();
    return comp;
  }

  function removeComponent(nodeId, componentId, { recordUndo = true } = {}) {
    const k = String(nodeId), ov = ensureOv(k), existing = ov.extraComponents.find((c) => c.id === componentId);
    if (!existing) return false;
    const doRem = () => { ov.extraComponents = ov.extraComponents.filter((c) => c.id !== componentId); syncExtraToLiveNode(k, ov); onChange?.({ reason: 'remove_component', nodeId: k, componentId }); };
    const undoRem = () => { if (!ov.extraComponents.some((c) => c.id === existing.id)) ov.extraComponents.push(existing); syncExtraToLiveNode(k, ov); onChange?.({ reason: 'add_component', nodeId: k, component: existing }); };
    if (recordUndo && commandStack?.execute) commandStack.execute({ label: `移除组件 ${existing.label}`, do: doRem, undo: undoRem }); else doRem();
    return true;
  }

  function reparentNode(nodeId, newParentId) {
    const k = String(nodeId), p = String(newParentId);
    if (!k || !p || k === p || k === FT_HIERARCHY_IDS.ROOT || collectSubtreeIds(lastById.get(k)).includes(p)) return false;
    ensureOv(k).parentId = p; onChange?.({ reason: 'reparent', nodeId: k, parentId: p }); return true;
  }

  function getNodeIdForSelection(sel) {
    if (!sel) return null;
    if (sel.nodeId) return String(sel.nodeId);
    if (sel.kind === 'mesh') return `mesh_${sel.id}`;
    return String(sel.kind === 'light' && sel.lightId ? sel.lightId : sel.id);
  }

  function enrichSelection(sel) {
    const nid = getNodeIdForSelection(sel), node = nid ? lastById.get(nid) : null;
    if (!sel || !node) return sel;
    return { ...sel, nodeId: node.id, name: node.name, label: node.name, tag: node.tag, layer: node.layer, isStatic: node.isStatic, activeSelf: node.activeSelf, activeInHierarchy: node.activeInHierarchy, locked: node.locked, components: node.components, componentTypes: node.componentTypes };
  }

  return {
    buildHierarchyTree, setNodeActive, resolveActiveLights, updateNodeMetadata, addComponent, removeComponent, reparentNode,
    isNodeActiveInHierarchy, getNodeById: (id) => lastById.get(String(id)) || null, getNodeIdForSelection, enrichSelection,
    getRoot: () => lastRoot, resetSession() { overrides.clear(); lastById = new Map(); lastRoot = null; },
  };
}
