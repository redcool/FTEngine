// FtHierarchyNodeSnapshot.js — L0 多级父子层次大纲树纯数据快照与 activeInHierarchy 级联计算器（对齐 ft.editor.hierarchy-node/v1 · 0 DOM / 0 Three · <=240L）。

export const FT_HIERARCHY_NODE_SCHEMA = 'ft.editor.hierarchy-node/v1';

export const FT_HIERARCHY_NODE_KINDS = Object.freeze([
  'scene', 'folder', 'group', 'mesh',
  'directional_light', 'point_light', 'spot_light',
  'camera', 'audio', 'gi_volume', 'postprocess', 'object',
]);

const VALID_NODE_KINDS = new Set(FT_HIERARCHY_NODE_KINDS);
const clampLayer = (v) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) ? Math.max(0, Math.min(31, n)) : 0; };

function readSelfActive(node) {
  if (!node || typeof node !== 'object' || node.isDestroyed === true) return false;
  if (node.activeSelf !== undefined) return Boolean(node.activeSelf);
  if (node.enabled !== undefined) return Boolean(node.enabled);
  if (node.active !== undefined) return Boolean(node.active);
  return true;
}

function extractComponentTypes(node, isGameObject) {
  if (Array.isArray(node.componentTypes)) return node.componentTypes.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim());
  const out = isGameObject ? ['Transform'] : [];
  const comps = Array.isArray(node.components) ? node.components : [];
  for (let i = 0; i < comps.length; i += 1) {
    const c = comps[i];
    if (!c || c.isDestroyed) continue;
    const typeName = typeof c === 'string' ? c : (c.componentType || c.type || '');
    if (typeName && !out.includes(typeName)) out.push(String(typeName));
  }
  return out;
}

/** 根据节点显式 nodeKind 或挂载组件推断标准层次树节点图标分类。 */
export function inferFtHierarchyNodeKind(node, componentTypes = [], hasChildren = false) {
  const explicit = typeof node?.nodeKind === 'string' ? node.nodeKind.trim().toLowerCase() : '';
  if (VALID_NODE_KINDS.has(explicit)) return explicit;
  const comps = Array.isArray(node?.components) ? node.components : [];
  for (let i = 0; i < comps.length; i += 1) {
    const c = comps[i];
    if (!c || c.isDestroyed) continue;
    const t = String(c.componentType || c.type || '');
    if (t === 'FtLightComponent' || t === 'Light') {
      const lt = String(c.props?.lightType ?? c.lightType ?? 'point').toLowerCase();
      return lt === 'directional' ? 'directional_light' : (lt === 'spot' ? 'spot_light' : 'point_light');
    }
  }
  const ts = new Set(componentTypes);
  if (ts.has('DirectionalLight')) return 'directional_light';
  if (ts.has('SpotLight')) return 'spot_light';
  if (ts.has('PointLight')) return 'point_light';
  if (ts.has('FtCameraComponent') || ts.has('Camera')) return 'camera';
  if (ts.has('FtAudioSource') || ts.has('AudioSource')) return 'audio';
  if (ts.has('FtGiVolume') || ts.has('GiVolume')) return 'gi_volume';
  if (ts.has('PostProcessVolume') || ts.has('FtPostProcessVolume')) return 'postprocess';
  if (ts.has('FtMeshRenderer') || ts.has('FtVirtualMeshRenderer') || ts.has('MeshRenderer')) return 'mesh';
  return hasChildren ? 'folder' : 'object';
}

function collectPlainNodes(input) {
  const byId = new Map(), order = [], childrenOrder = new Map();
  const linkChild = (pId, cId) => {
    if (!pId || !cId || pId === cId) return;
    let list = childrenOrder.get(pId);
    if (!list) { list = []; childrenOrder.set(pId, list); }
    if (!list.includes(cId)) list.push(cId);
  };
  const visit = (raw, implicitParentId = null, seen = new Set()) => {
    if (!raw || typeof raw !== 'object' || seen.has(raw)) return;
    const id = raw.id != null ? String(raw.id) : '';
    if (!id) return;
    seen.add(raw);
    const parentId = raw.parentId != null && raw.parentId !== '' ? String(raw.parentId) : implicitParentId;
    if (!byId.has(id)) { byId.set(id, { raw, id, parentId }); order.push(id); }
    else if (parentId && !byId.get(id).parentId) byId.get(id).parentId = parentId;
    if (parentId) linkChild(parentId, id);
    if (Array.isArray(raw.children)) {
      for (let i = 0; i < raw.children.length; i += 1) {
        const ch = raw.children[i];
        if (typeof ch === 'string' && ch) linkChild(id, ch);
        else if (ch && typeof ch === 'object') visit(ch, id, seen);
      }
    }
  };
  const list = Array.isArray(input) ? input : (input ? [input] : []);
  for (let i = 0; i < list.length; i += 1) visit(list[i], null, new Set());
  return { byId, order, childrenOrder };
}

/** 计算节点集合每个 ID 的父子级联激活态 activeInHierarchy（支持扁平 parentId / 嵌套 children / SceneGraphWorld，防环引用死循环）。 */
export function computeActiveInHierarchyMap(nodesOrWorld) {
  const result = new Map();
  if (!nodesOrWorld) return result;
  if (typeof nodesOrWorld.listAllGameObjects === 'function') {
    const all = nodesOrWorld.listAllGameObjects();
    for (let i = 0; i < all.length; i += 1) {
      if (all[i] && !all[i].isDestroyed) result.set(all[i].id, Boolean(all[i].activeInHierarchy));
    }
    return result;
  }
  const { byId, order } = collectPlainNodes(nodesOrWorld);
  const memo = new Map();
  const resolveActive = (id, stack) => {
    if (memo.has(id)) return memo.get(id);
    const entry = byId.get(id);
    if (!entry) return true;
    if (stack.has(id)) return false; // 环引用保护：安全熔断防无限递归
    const selfOn = readSelfActive(entry.raw);
    if (!selfOn) { memo.set(id, false); return false; }
    if (!entry.parentId || !byId.has(entry.parentId)) { memo.set(id, true); return true; }
    stack.add(id);
    const pActive = resolveActive(entry.parentId, stack);
    stack.delete(id);
    const val = Boolean(selfOn && pActive);
    memo.set(id, val);
    return val;
  };
  for (let i = 0; i < order.length; i += 1) result.set(order[i], resolveActive(order[i], new Set()));
  return result;
}

/** 按 ft.editor.hierarchy-node/v1 契约构建多级父子嵌套大纲树快照（支持 SceneGraphWorld、GameObject 或任意场景描述列表）。 */
export function buildFtHierarchyTreeSnapshot(worldOrNodes, { includeSchema = true, sortChildren = false, maxDepth = 64 } = {}) {
  if (!worldOrNodes) return [];
  const depthCap = Math.max(1, Math.trunc(Number(maxDepth) || 64));
  const isWorld = typeof worldOrNodes.listAllGameObjects === 'function' && Array.isArray(worldOrNodes.rootObjects);
  const isGo = !isWorld && worldOrNodes?.transform && Array.isArray(worldOrNodes.transform.children) && typeof worldOrNodes.activeInHierarchy === 'boolean';

  if (isWorld || isGo) {
    const roots = isWorld ? worldOrNodes.rootObjects : [worldOrNodes];
    const buildGoNode = (go, parentActive, ancestors, depth) => {
      if (!go || go.isDestroyed || depth > depthCap || ancestors.has(go.id)) return null;
      const nextAnc = new Set(ancestors); nextAnc.add(go.id);
      const activeSelf = Boolean(go.activeSelf), activeInHierarchy = Boolean(activeSelf && parentActive);
      const childTfs = go.transform.children || [], children = [];
      for (let i = 0; i < childTfs.length; i += 1) {
        const cNode = buildGoNode(childTfs[i]?.gameObject, activeInHierarchy, nextAnc, depth + 1);
        if (cNode) children.push(cNode);
      }
      if (sortChildren && children.length > 1) children.sort((a, b) => a.name.localeCompare(b.name));
      const componentTypes = extractComponentTypes(go, true);
      return {
        ...(includeSchema ? { $schema: FT_HIERARCHY_NODE_SCHEMA } : {}),
        id: go.id, name: go.name, parentId: go.transform.parent?.gameObject?.id || null, children,
        activeSelf, activeInHierarchy, locked: Boolean(go.editorLocked), isStatic: Boolean(go.isStatic),
        isPrefab: Boolean(go.prefabLink), nodeKind: inferFtHierarchyNodeKind(go, componentTypes, children.length > 0),
        tag: go.tag || 'Untagged', layer: clampLayer(go.layer), componentTypes,
      };
    };
    const out = [];
    for (let i = 0; i < roots.length; i += 1) {
      const r = roots[i], pActive = r?.transform?.parent?.gameObject ? Boolean(r.transform.parent.gameObject.activeInHierarchy) : true;
      const built = buildGoNode(r, pActive, new Set(), 0);
      if (built) out.push(built);
    }
    return out;
  }

  const { byId, order, childrenOrder } = collectPlainNodes(worldOrNodes);
  const activeMap = computeActiveInHierarchyMap(worldOrNodes);
  const attachedIds = new Set();
  const rootIds = order.filter((id) => { const pId = byId.get(id)?.parentId; return !pId || !byId.has(pId); });

  const buildPlainNode = (id, ancestors, depth) => {
    const entry = byId.get(id);
    if (!entry || depth > depthCap || ancestors.has(id)) return null;
    attachedIds.add(id);
    const nextAnc = new Set(ancestors); nextAnc.add(id);
    const raw = entry.raw, childIds = childrenOrder.get(id) || [], children = [];
    for (let i = 0; i < childIds.length; i += 1) {
      const cNode = buildPlainNode(childIds[i], nextAnc, depth + 1);
      if (cNode) children.push(cNode);
    }
    if (sortChildren && children.length > 1) children.sort((a, b) => a.name.localeCompare(b.name));
    const componentTypes = extractComponentTypes(raw, false);
    const cleanTag = typeof raw.tag === 'string' && raw.tag.trim() ? raw.tag.trim() : 'Untagged';
    return {
      ...(includeSchema ? { $schema: FT_HIERARCHY_NODE_SCHEMA } : {}),
      id, name: String(raw.name ?? id), parentId: entry.parentId && byId.has(entry.parentId) ? entry.parentId : null, children,
      activeSelf: readSelfActive(raw), activeInHierarchy: Boolean(activeMap.get(id)),
      locked: Boolean(raw.locked ?? raw.editorLocked), isStatic: Boolean(raw.isStatic), isPrefab: Boolean(raw.isPrefab ?? raw.prefabLink),
      nodeKind: inferFtHierarchyNodeKind(raw, componentTypes, children.length > 0),
      tag: cleanTag, layer: clampLayer(raw.layer ?? 0), componentTypes,
    };
  };

  const out = [];
  for (let i = 0; i < rootIds.length; i += 1) { const n = buildPlainNode(rootIds[i], new Set(), 0); if (n) out.push(n); }
  for (let i = 0; i < order.length; i += 1) {
    if (!attachedIds.has(order[i])) { const cyc = buildPlainNode(order[i], new Set(), 0); if (cyc) out.push(cyc); }
  }
  return out;
}

/** 先序展平树快照为带 depth 列表，便于列表渲染与断言。 */
export function flattenFtHierarchySnapshot(roots = [], out = []) {
  const visit = (nodes, depth) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      if (!n) continue;
      out.push({ ...n, depth });
      if (Array.isArray(n.children) && n.children.length > 0) visit(n.children, depth + 1);
    }
  };
  visit(Array.isArray(roots) ? roots : [], 0);
  return out;
}
