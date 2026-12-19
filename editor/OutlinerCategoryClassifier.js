// OutlinerCategoryClassifier.js — FTEditor Outliner 9 大标准分类与 3D 点选祖先/单实例展开纯核（FTEngine v0.6.6.0 · 决策 #100 · <= 240L）。
// 严格零 DOM，位于 FTEngine/editor/ 内，正式发包 0 B 物理剥离；供 SceneGraphOutlinerPanel 与无头单测共享单一真源。

export const OUTLINER_CATEGORIES = Object.freeze([
  Object.freeze({ key: 'characters', label: '角色与生物', color: '#f472b6', icon: '👤' }),
  Object.freeze({ key: 'buildings_terrain', label: '场景建筑与地形', color: '#38bdf8', icon: '🏛' }),
  Object.freeze({ key: 'props', label: '场景道具与交互物', color: '#a78bfa', icon: '📦' }),
  Object.freeze({ key: 'lighting', label: '光照与氛围', color: '#fbbf24', icon: '☀' }),
  Object.freeze({ key: 'cameras', label: '相机与视口', color: '#34d399', icon: '🎥' }),
  Object.freeze({ key: 'vfx', label: '特效与粒子', color: '#fb923c', icon: '✦' }),
  Object.freeze({ key: 'ui_labels', label: '界面与空间标牌', color: '#60a5fa', icon: '🏷' }),
  Object.freeze({ key: 'colliders_ai', label: '碰撞触发器与 AI', color: '#22d3ee', icon: '⊞' }),
  Object.freeze({ key: 'other', label: '其他', color: '#94a3b8', icon: '◌' }),
]);

const VALID_CATEGORY_KEYS = new Set(OUTLINER_CATEGORIES.map((c) => c.key));

export function getOutlinerNodeId(node, fallbackIdx = 0) {
  return String(node?.uuid || node?.id || `node_${fallbackIdx}`);
}

export function classifySceneNodeBadge(node) {
  if (!node || typeof node !== 'object') return { tag: 'OBJ', color: '#94a3b8' };
  if (node.isInstancedElementProxy || node.userData?.ftIsInstanceProxy || node.userData?.ftIsInstancedElementProxy) return { tag: 'INS#', color: '#f59e0b' };
  if (node.isSkinnedMesh) return { tag: 'SKN', color: '#f472b6' };
  if (node.isInstancedMesh) return { tag: 'INS', color: '#c084fc' };
  if (node.isMesh) return { tag: 'MSH', color: '#38bdf8' };
  if (node.isLight) return { tag: 'LGT', color: '#fbbf24' };
  if (node.isCamera) return { tag: 'CAM', color: '#34d399' };
  if (node.isPoints) return { tag: 'VFX', color: '#fb923c' };
  if (node.userData?.physicsColliderId || node.userData?.physicsCollider) return { tag: 'COL', color: '#22d3ee' };
  if (node.transform && node.components) return { tag: 'GO', color: '#60a5fa' };
  return { tag: 'GRP', color: '#94a3b8' };
}

export function getOutlinerNodeChildren(node) {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node.children)) return node.children;
  if (Array.isArray(node.transform?.children)) return node.transform.children.map((t) => t.gameObject).filter(Boolean);
  return [];
}

export function isOutlinerNodeVisible(node) {
  if (!node) return false;
  return 'visible' in node ? node.visible !== false : node.active !== false;
}

export function setOutlinerNodeVisible(node, next) {
  if (!node) return;
  if ('visible' in node) node.visible = Boolean(next);
  else if ('active' in node) node.active = Boolean(next);
}

function hasToken(hay, regex) { return regex.test(hay); }

function classifySingleNodeIntrinsic(node) {
  if (!node || typeof node !== 'object') return 'other';
  const ud = node.userData || {};
  const explicit = String(ud.ftOutlinerCategory || '').trim().toLowerCase();
  if (VALID_CATEGORY_KEYS.has(explicit)) return explicit;

  const rawName = String(node.name || node.id || '');
  const compTypes = Array.isArray(ud.gameObject?.components)
    ? ud.gameObject.components.map((c) => String(c?.componentType || c?.name || '')).join(' ')
    : '';
  // 将驼峰/下划线/连字符拆分为独立词元，防止 SupplyCrate 误命中 rat 等子串碰撞！
  const hay = `${rawName} ${compTypes}`.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-.]+/g, ' ').toLowerCase();

  if (node.isCamera || hasToken(hay, /\b(camera|camrig|viewport)\b/)) return 'cameras';
  if (node.isLight || ud.isSkyDome || ud.isCloudVolume || ud.isFogVolume || hasToken(hay, /\b(light|sun|hemi|hemisphere|sky|skydome|cloud|fog|probe|lantern|lampcone)\b/)) return 'lighting';
  if (ud.isSdfText || hasToken(hay, /\b(sdf|sdftext|sign|label|nameplate|overhead|hud)\b/)) return 'ui_labels';
  if (ud.physicsColliderId || ud.physicsCollider || ud.isTriggerVolume || hasToken(hay, /\b(collider|trigger|navmesh|flowfield|waypoint|spawnpoint|gizmo)\b/)) return 'colliders_ai';
  if (node.isPoints || hasToken(hay, /\b(vfx|particle|particles|trail|spark|sparks|smoke|dust|splash|scan|flame|fire|shockwave|ripple)\b/)) return 'vfx';
  if (node.isSkinnedMesh || ud.ftAnimTexture || ud.ftAnimComponent || hasToken(hay, /\b(hero|player|npc|villager|enemy|boss|rat|mech|vehicle|character|gpuvat|creature|humanoid|drone|cockroach)\b/)) return 'characters';
  if (ud.isBuilding || ud.isGroundPlane || ud.isTerrain || hasToken(hay, /\b(building|house|houses|wall|walls|roof|floor|ground|terrain|cliff|cliffs|tower|bunker|clinic|workshop|bridge|cave|basement|road|village|b0[1-5]|h[01]\d)\b/)) return 'buildings_terrain';
  if (hasToken(hay, /\b(prop|props|crate|crates|box|barrel|door|ladder|rock|stone|rubble|tree|grass|foliage|lamp|bench|desk|bed|shelf|loot|pickup|well|stove|grave|fence|gate|dummy|furniture)\b/)) return 'props';
  return null;
}

/**
 * 智能将任意 Three.js 节点或 FT GameObject 归入 9 大标准分类（显式 userData.ftOutlinerCategory 优先）。
 */
export function classifyOutlinerCategory(node, depth = 0) {
  const direct = classifySingleNodeIntrinsic(node);
  if (direct) return direct;
  if (depth < 2) {
    const children = getOutlinerNodeChildren(node);
    for (let i = 0; i < children.length; i += 1) {
      if (!children[i] || children[i].userData?.ftEditorHelper === true) continue;
      const childCat = classifyOutlinerCategory(children[i], depth + 1);
      if (childCat && childCat !== 'other') return childCat;
    }
  }
  return 'other';
}

function getParentNode(node) {
  if (!node || typeof node !== 'object') return null;
  return node.parent || node.transform?.parent?.gameObject || null;
}

/**
 * 解析 3D 点选目标（兼容普通节点与 InstancedElementPickProxy）对应的分类与必展祖先 ID 链。
 */
export function resolveOutlinerSelectionChain(selectedObject) {
  if (!selectedObject || typeof selectedObject !== 'object') {
    return { targetNode: null, hostNode: null, categoryKey: null, ancestorIds: [], isInstanceProxy: false, instanceId: -1 };
  }
  const ud = selectedObject.userData || {};
  const isInstanceProxy = Boolean((selectedObject.isInstancedElementProxy || ud.ftIsInstanceProxy || ud.ftIsInstancedElementProxy) && ud.ftInstancedMesh);
  const hostNode = isInstanceProxy ? ud.ftInstancedMesh : selectedObject;
  const ancestorIds = [];
  if (isInstanceProxy) ancestorIds.push(getOutlinerNodeId(hostNode));
  let cur = getParentNode(hostNode);
  let topRoot = hostNode;
  for (let guard = 0; cur && guard < 32; guard += 1) {
    if (!cur.isScene) {
      ancestorIds.push(getOutlinerNodeId(cur));
      topRoot = cur;
    }
    cur = getParentNode(cur);
  }
  const categoryKey = classifyOutlinerCategory(hostNode) !== 'other'
    ? classifyOutlinerCategory(hostNode)
    : classifyOutlinerCategory(topRoot);
  return {
    targetNode: selectedObject,
    hostNode,
    categoryKey,
    ancestorIds,
    isInstanceProxy,
    instanceId: isInstanceProxy ? Number(ud.ftInstanceId ?? -1) : -1,
  };
}

function collectDisplayEntries(roots) {
  const entries = [];
  for (let i = 0; i < roots.length; i += 1) {
    const r = roots[i];
    if (!r || typeof r !== 'object' || r.isDestroyed || r.userData?.ftEditorHelper === true) continue;
    const isFlattenContainer = Boolean(r.userData?.ftOutlinerFlatten || /^(chunk_|world_?root|scene_?root)/i.test(String(r.name || '')));
    if (isFlattenContainer) {
      const ch = getOutlinerNodeChildren(r);
      for (let j = 0; j < ch.length; j += 1) {
        if (ch[j] && !ch[j].isDestroyed && ch[j].userData?.ftEditorHelper !== true) entries.push(ch[j]);
      }
    } else {
      entries.push(r);
    }
  }
  return entries;
}

/**
 * 纯函数构建扁平树形展示模型（支持 InstancedElementPickProxy 动态高亮子行）。
 */
export function buildOutlinerTreeModel(roots = [], { filterText = '', expandedIds = new Set(), selectedObject = null } = {}) {
  const query = String(filterText || '').trim().toLowerCase();
  const selChain = resolveOutlinerSelectionChain(selectedObject);
  const flatRows = [];
  let seq = 0;

  function visit(node, depth, categoryKey) {
    if (!node || typeof node !== 'object' || node.isDestroyed || node.userData?.ftEditorHelper === true) return false;
    seq += 1;
    const id = getOutlinerNodeId(node, seq);
    const badge = classifySceneNodeBadge(node);
    const label = String(node.name || node.id || `${badge.tag}_${seq}`);
    const rawChildren = getOutlinerNodeChildren(node).filter((c) => c && !c.isDestroyed && c.userData?.ftEditorHelper !== true);
    const hasProxyChild = Boolean(selChain.isInstanceProxy && selChain.hostNode === node);
    const selfMatch = !query || label.toLowerCase().includes(query) || badge.tag.toLowerCase().includes(query);

    const startIdx = flatRows.length;
    const isExpanded = Boolean(query) || expandedIds.has(id) || hasProxyChild;
    flatRows.push({
      id, node, depth, label, badge, categoryKey,
      hasChildren: rawChildren.length > 0 || hasProxyChild, expanded: isExpanded,
      visible: isOutlinerNodeVisible(node), selected: !selChain.isInstanceProxy && node === selectedObject,
      isInstanceProxy: false,
    });

    let anyChildMatched = false;
    if (hasProxyChild) {
      const proxyLabel = `#${selChain.instanceId} · ${String(selectedObject.name || `Instance_${selChain.instanceId}`)}`;
      if (!query || proxyLabel.toLowerCase().includes(query) || 'ins#'.includes(query)) {
        flatRows.push({
          id: getOutlinerNodeId(selectedObject, seq + 1),
          node: selectedObject, depth: depth + 1, label: proxyLabel,
          badge: { tag: 'INS#', color: '#f59e0b' }, categoryKey,
          hasChildren: false, expanded: false, visible: isOutlinerNodeVisible(selectedObject),
          selected: true, isInstanceProxy: true, instanceId: selChain.instanceId, hostNode: node,
        });
        anyChildMatched = true;
      }
    }
    if (rawChildren.length > 0 && (isExpanded || query)) {
      for (let i = 0; i < rawChildren.length; i += 1) {
        if (visit(rawChildren[i], depth + 1, categoryKey)) anyChildMatched = true;
      }
    }
    if (!selfMatch && !anyChildMatched) { flatRows.length = startIdx; return false; }
    return true;
  }

  for (let i = 0; i < roots.length; i += 1) visit(roots[i], 0, classifyOutlinerCategory(roots[i]));
  return flatRows;
}

/**
 * 纯函数构建 9 大标准可折叠分类视图模型（每类含计数、显隐状态与子节点行）。
 */
export function buildCategorizedOutlinerModel(roots = [], {
  filterText = '', expandedIds = new Set(), collapsedCategories = new Set(),
  selectedObject = null, showEmptyCategories = false,
} = {}) {
  const query = String(filterText || '').trim().toLowerCase();
  const entries = collectDisplayEntries(roots);
  const buckets = new Map(OUTLINER_CATEGORIES.map((c) => [c.key, []]));
  for (let i = 0; i < entries.length; i += 1) {
    const key = classifyOutlinerCategory(entries[i]);
    (buckets.get(key) || buckets.get('other')).push(entries[i]);
  }

  const categories = [];
  const allRows = [];
  for (let i = 0; i < OUTLINER_CATEGORIES.length; i += 1) {
    const def = OUTLINER_CATEGORIES[i];
    const nodes = buckets.get(def.key) || [];
    const rows = buildOutlinerTreeModel(nodes, { filterText, expandedIds, selectedObject });
    if (rows.length === 0 && (!showEmptyCategories || Boolean(query))) continue;
    const collapsed = !query && collapsedCategories.has(def.key);
    const allVisible = nodes.length > 0 && nodes.every((n) => isOutlinerNodeVisible(n));
    categories.push({ ...def, nodes, count: rows.length, collapsed, allVisible, rows: collapsed ? [] : rows });
    if (!collapsed) for (let j = 0; j < rows.length; j += 1) allRows.push(rows[j]);
  }
  return { categories, rows: allRows };
}
