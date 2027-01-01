// FtShowcaseObjectPicker.js — 全景展示台双栈通用物体拾取与零侵入 3D 投影包围盒高亮器（backend-adapter + WebGPU · <=320L）。
// 同时支持 Three.js 驱动 (普通 Mesh / InstancedMesh 精确单实例) 与 WebGPU/自定义管线 (pickProvider / getPickables 射线-球/AABB 求解)。

import { makeBackendMat4, makeBackendVec2, resolveRenderingBackend } from '../../backend-adapter/index.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const BOX_EDGES = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
/** 射线与球体相交求解，返回最近正距离 t（未命中返回 -1）。 */
export function intersectRaySphere(ro, rd, center, radius) {
  const r = Math.max(0.05, Number(radius) || 1);
  const ox = ro[0] - center[0], oy = ro[1] - center[1], oz = ro[2] - center[2];
  const b = ox * rd[0] + oy * rd[1] + oz * rd[2];
  const c = ox * ox + oy * oy + oz * oz - r * r;
  if (c > 0 && b > 0) return -1;
  const disc = b * b - c;
  if (disc < 0) return -1;
  const s = Math.sqrt(disc);
  return (-b - s) >= 0 ? (-b - s) : ((-b + s) >= 0 ? 0 : -1);
}
/** 射线与轴对齐包围盒 (AABB) 相交求解，返回最近正距离 t（未命中返回 -1）。 */
export function intersectRayAabb(ro, rd, min3, max3) {
  let tMin = 0, tMax = 1e9;
  for (let i = 0; i < 3; i += 1) {
    if (Math.abs(rd[i]) < 1e-8) {
      if (ro[i] < min3[i] || ro[i] > max3[i]) return -1;
    } else {
      let t1 = (min3[i] - ro[i]) / rd[i], t2 = (max3[i] - ro[i]) / rd[i];
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return -1;
    }
  }
  return tMax >= 0 ? Math.max(0, tMin) : -1;
}

const norm3 = (x, y, z) => { const l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; };
const boxFromSphere = (p, r) => ({ min: [p[0] - r, p[1] - r, p[2] - r], max: [p[0] + r, p[1] + r, p[2] + r] });

function resolveThreeMeta(obj) {
  let cur = obj, fallbackName = '';
  while (cur) {
    if (cur.userData?.ftShowcaseMeta) return { meta: cur.userData.ftShowcaseMeta, namedObj: cur, fallbackName };
    if (!fallbackName && cur.name && cur.type !== 'Scene') fallbackName = cur.name;
    cur = cur.parent || null;
  }
  return { meta: null, namedObj: obj, fallbackName };
}
/** 创建跨 Web 3D 后端 + WebGPU 双栈通用物体拾取与 SVG 3D 线框包围盒高亮器。 */
export function createFtShowcaseObjectPicker({
  canvas = null, doc = typeof document !== 'undefined' ? document : null, overlayParent = null, mountOverlay = true,
  THREE = null, backendAdapter = null, scene = null, camera = null, getScene = null, getCamera = null, pickTargets = null,
  ignorePredicate = null, enableThreeBoxHelper = false, getCameraBasis = null, getViewportRect = null,
  fovDeg = 55, pickProvider = null, getPickables = null, onSelectionChange = null,
} = {}) {
  let selected = null, disposed = false, boxHelper = null, svgRoot = null, lastPickX = 0, lastPickY = 0;
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  const rawNs = backendCtx.rawThree;
  const raycaster = typeof rawNs?.Raycaster === 'function' ? new rawNs.Raycaster() : null;
  const tmpNdc = backendCtx.hasBackend ? makeBackendVec2(backendCtx, 0, 0) : { x: 0, y: 0 };
  const hasMat4 = Boolean(backendCtx.driver && (!rawNs || typeof rawNs.Matrix4 === 'function'));
  const hasBox3 = Boolean(backendCtx.driver?.math?.createBox3 && (!rawNs || typeof rawNs.Box3 === 'function'));
  const tmpInstMat = hasMat4 ? makeBackendMat4(backendCtx) : null;
  const tmpWorldMat = hasMat4 ? makeBackendMat4(backendCtx) : null;
  const tmpBox = hasBox3 ? backendCtx.driver.math.createBox3() : null;
  const edgeLines = [], cornerPaths = [];
  const projCorners = Array.from({ length: 8 }, () => [0, 0, false]);

  const hostEl = overlayParent || doc?.body || null;
  if (mountOverlay && doc && typeof doc.createElementNS === 'function' && hostEl) {
    svgRoot = doc.createElementNS(SVG_NS, 'svg');
    svgRoot.dataset.ftShowcasePickOverlay = '1'; svgRoot.setAttribute('aria-hidden', 'true');
    svgRoot.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:1180;display:none;overflow:hidden;';
    for (let i = 0; i < 12; i += 1) {
      const ln = doc.createElementNS(SVG_NS, 'line');
      ln.setAttribute('stroke', i < 4 ? '#fbbf24' : '#38bdf8'); ln.setAttribute('stroke-width', '1.6'); ln.setAttribute('stroke-opacity', '0.88');
      svgRoot.appendChild(ln); edgeLines.push(ln);
    }
    for (let i = 0; i < 4; i += 1) {
      const p = doc.createElementNS(SVG_NS, 'path');
      p.setAttribute('fill', 'none'); p.setAttribute('stroke', '#fde047'); p.setAttribute('stroke-width', '2.2'); p.setAttribute('stroke-linecap', 'round');
      svgRoot.appendChild(p); cornerPaths.push(p);
    }
    hostEl.appendChild(svgRoot);
  }

  function resolveCanvasRect(clientX = 0, clientY = 0) {
    const raw = canvas?.getBoundingClientRect?.() || {
      left: 0, top: 0, width: Number(canvas?.clientWidth || canvas?.width) || 1280, height: Number(canvas?.clientHeight || canvas?.height) || 720,
    };
    const sub = typeof getViewportRect === 'function' ? getViewportRect({ clientX, clientY, rect: raw }) : null;
    return sub || { left: Number(raw.left) || 0, top: Number(raw.top) || 0, width: Math.max(1, Number(raw.width) || 1280), height: Math.max(1, Number(raw.height) || 720) };
  }

  function resolveBasis(rect) {
    const aspect = Math.max(0.1, rect.width / Math.max(1, rect.height));
    if (typeof getCameraBasis === 'function') {
      const b = getCameraBasis(aspect);
      if (b && Array.isArray(b.position) && Array.isArray(b.forward)) {
        const tanH = Math.tan(0.5 * (Number(b.fovRad) || ((Number(b.fovDeg || fovDeg) || 55) * Math.PI) / 180));
        return { position: b.position, forward: b.forward, right: b.right, up: b.up, scaleX: 1 / Math.max(1e-4, (Number(b.aspect) || aspect) * tanH), scaleY: 1 / Math.max(1e-4, tanH), isOrtho: false };
      }
    }
    const cam = typeof getCamera === 'function' ? getCamera() : camera;
    if (!cam) return null;
    cam.updateMatrixWorld?.(true);
    const me = cam.matrixWorld?.elements, pe = cam.projectionMatrix?.elements;
    if (!me || !pe || me.length < 16 || pe.length < 16) return null;
    const tanH = Math.tan((fovDeg * Math.PI) / 360);
    return {
      position: [me[12], me[13], me[14]], right: norm3(me[0], me[1], me[2]), up: norm3(me[4], me[5], me[6]), forward: norm3(-me[8], -me[9], -me[10]),
      scaleX: Math.abs(pe[0]) > 1e-5 ? pe[0] : (1 / (aspect * tanH)), scaleY: Math.abs(pe[5]) > 1e-5 ? pe[5] : (1 / tanH), isOrtho: Boolean(cam.isOrthographicCamera),
    };
  }

  function computeRayAtClientPoint(clientX, clientY) {
    lastPickX = Number(clientX) || 0; lastPickY = Number(clientY) || 0;
    const rect = resolveCanvasRect(clientX, clientY);
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -(((clientY - rect.top) / rect.height) * 2 - 1);
    const cam = typeof getCamera === 'function' ? getCamera() : camera;
    if (raycaster && cam) {
      cam.updateMatrixWorld?.(true);
      tmpNdc.x = ndcX; tmpNdc.y = ndcY;
      raycaster.setFromCamera(tmpNdc, cam);
      const o = raycaster.ray.origin, d = raycaster.ray.direction;
      return { ndcX, ndcY, clientX, clientY, rect, rayOrigin: [o.x, o.y, o.z], rayDir: [d.x, d.y, d.z] };
    }
    const b = resolveBasis(rect);
    if (!b) return { ndcX, ndcY, clientX, clientY, rect, rayOrigin: [0, 0, 0], rayDir: [0, 0, -1] };
    const sx = ndcX / b.scaleX, sy = ndcY / b.scaleY;
    if (b.isOrtho) {
      return { ndcX, ndcY, clientX, clientY, rect, rayOrigin: [b.position[0] + b.right[0] * sx + b.up[0] * sy, b.position[1] + b.right[1] * sx + b.up[1] * sy, b.position[2] + b.right[2] * sx + b.up[2] * sy], rayDir: [...b.forward] };
    }
    return { ndcX, ndcY, clientX, clientY, rect, rayOrigin: [...b.position], rayDir: norm3(b.forward[0] + b.right[0] * sx + b.up[0] * sy, b.forward[1] + b.right[1] * sx + b.up[1] * sy, b.forward[2] + b.right[2] * sx + b.up[2] * sy) };
  }

  function normalizeItem(raw, fallbackDist = 0) {
    if (!raw || typeof raw !== 'object') return null;
    const pos = Array.isArray(raw.position) && raw.position.length >= 3 ? [Number(raw.position[0]) || 0, Number(raw.position[1]) || 0, Number(raw.position[2]) || 0] : [0, 0, 0];
    const b = raw.bounds && Array.isArray(raw.bounds.min) && Array.isArray(raw.bounds.max) ? raw.bounds : null;
    const radius = Math.max(0.15, Number(raw.radius) || (b ? 0.5 * Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) : 1.5));
    return {
      id: String(raw.id ?? raw.name ?? 'obj'), name: String(raw.name || raw.id || '未命名物体'), kind: String(raw.kind || 'Mesh'), track: String(raw.track || 'Scene'),
      position: pos, radius, bounds: b || boxFromSphere(pos, radius),
      instanceId: raw.instanceId !== undefined && raw.instanceId !== null ? Number(raw.instanceId) : null,
      material: raw.material ? String(raw.material) : '', extra: raw.extra && typeof raw.extra === 'object' ? raw.extra : null,
      distance: Number.isFinite(raw.distance) ? Number(raw.distance) : fallbackDist,
      getLiveBounds: typeof raw.getLiveBounds === 'function' ? raw.getLiveBounds : null,
    };
  }

  function pickFromThree(ndcX, ndcY) {
    const scn = typeof getScene === 'function' ? getScene() : scene;
    const cam = typeof getCamera === 'function' ? getCamera() : camera;
    if (!raycaster || !scn || !cam) return null;
    cam.updateMatrixWorld?.(true); scn.updateMatrixWorld?.(true);
    tmpNdc.x = ndcX; tmpNdc.y = ndcY;
    raycaster.setFromCamera(tmpNdc, cam);
    const roots = typeof pickTargets === 'function' ? pickTargets() : (Array.isArray(pickTargets) ? pickTargets : (scn.children || []));
    for (const h of raycaster.intersectObjects(roots, true)) {
      const obj = h.object;
      if (!obj || !obj.visible || obj.userData?.ftEditorHelper || obj.userData?.ftNonPickable) continue;
      if ((obj.isLine || obj.isPoints || obj.isSprite) && !obj.userData?.ftPickable) continue;
      if (typeof ignorePredicate === 'function' && ignorePredicate(obj, h)) continue;
      const { meta, namedObj, fallbackName } = resolveThreeMeta(obj);
      if (meta?.nonPickable) continue;
      if (obj.isInstancedMesh && h.instanceId !== undefined && tmpInstMat && tmpWorldMat && tmpBox) {
        obj.getMatrixAt(h.instanceId, tmpInstMat);
        tmpWorldMat.multiplyMatrices(obj.matrixWorld, tmpInstMat);
        if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox?.();
        if (obj.geometry.boundingBox) tmpBox.copy(obj.geometry.boundingBox).applyMatrix4(tmpWorldMat);
        else { const p = h.point; tmpBox.min.set(p.x - 1, p.y - 1, p.z - 1); tmpBox.max.set(p.x + 1, p.y + 1, p.z + 1); }
        const instMeta = typeof obj.userData?.ftShowcaseInstanceMeta === 'function' ? obj.userData.ftShowcaseInstanceMeta(h.instanceId) : null;
        const m = { ...(meta || {}), ...(instMeta || {}) };
        return normalizeItem({
          id: m.id || `${obj.uuid}#${h.instanceId}`, name: m.name || `${fallbackName || 'InstancedMesh'} #${h.instanceId}`,
          kind: m.kind || 'InstancedMesh', track: m.track || 'FT-Instance', instanceId: h.instanceId,
          position: [0.5 * (tmpBox.min.x + tmpBox.max.x), 0.5 * (tmpBox.min.y + tmpBox.max.y), 0.5 * (tmpBox.min.z + tmpBox.max.z)],
          bounds: { min: [tmpBox.min.x, tmpBox.min.y, tmpBox.min.z], max: [tmpBox.max.x, tmpBox.max.y, tmpBox.max.z] },
          material: m.material || obj.material?.name || obj.material?.type || '', extra: m.extra || null, distance: h.distance,
        });
      }
      let bounds = null, pos = h.point ? [h.point.x, h.point.y, h.point.z] : [0, 0, 0];
      if (tmpBox) {
        if (obj.geometry) {
          if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox?.();
          if (obj.geometry.boundingBox) tmpBox.copy(obj.geometry.boundingBox).applyMatrix4(obj.matrixWorld);
        } else tmpBox.setFromObject(namedObj || obj);
        if (!tmpBox.isEmpty()) {
          bounds = { min: [tmpBox.min.x, tmpBox.min.y, tmpBox.min.z], max: [tmpBox.max.x, tmpBox.max.y, tmpBox.max.z] };
          pos = [0.5 * (bounds.min[0] + bounds.max[0]), 0.5 * (bounds.min[1] + bounds.max[1]), 0.5 * (bounds.min[2] + bounds.max[2])];
        }
      }
      const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      return normalizeItem({
        id: meta?.id || obj.uuid || fallbackName || 'mesh', name: meta?.name || fallbackName || obj.type || 'Mesh',
        kind: meta?.kind || obj.type || 'Mesh', track: meta?.track || 'Three.js', position: meta?.position || pos,
        radius: meta?.radius, bounds: meta?.bounds || bounds, material: meta?.material || mat?.name || mat?.type || '',
        extra: meta?.extra || null, distance: h.distance,
        getLiveBounds: () => {
          if (!tmpBox || !obj.geometry?.boundingBox || !obj.parent) return null;
          obj.updateMatrixWorld?.(); tmpBox.copy(obj.geometry.boundingBox).applyMatrix4(obj.matrixWorld);
          return { min: [tmpBox.min.x, tmpBox.min.y, tmpBox.min.z], max: [tmpBox.max.x, tmpBox.max.y, tmpBox.max.z] };
        },
      });
    }
    return null;
  }

  function pickFromList(list, ro, rd) {
    if (!Array.isArray(list) || list.length === 0) return null;
    let best = null, bestDist = Infinity;
    for (let i = 0; i < list.length; i += 1) {
      const it = list[i];
      if (!it || it.visible === false) continue;
      const t = (it.bounds && Array.isArray(it.bounds.min) && Array.isArray(it.bounds.max))
        ? intersectRayAabb(ro, rd, it.bounds.min, it.bounds.max)
        : (Array.isArray(it.position) ? intersectRaySphere(ro, rd, it.position, it.radius || 1.2) : -1);
      if (t >= 0 && t < bestDist) { bestDist = t; best = it; }
    }
    return best ? normalizeItem(best, bestDist) : null;
  }

  function syncThreeHelper(item) {
    const scn = typeof getScene === 'function' ? getScene() : scene;
    if (!enableThreeBoxHelper || typeof rawNs?.Box3Helper !== 'function' || !tmpBox || !scn) return;
    if (!item) { if (boxHelper) boxHelper.visible = false; return; }
    if (!boxHelper) {
      boxHelper = new rawNs.Box3Helper(backendCtx.driver.math.createBox3(), 0x38bdf8);
      boxHelper.userData.ftEditorHelper = true; boxHelper.userData.ftNonPickable = true;
      scn.add(boxHelper);
    }
    boxHelper.box.min.set(item.bounds.min[0], item.bounds.min[1], item.bounds.min[2]);
    boxHelper.box.max.set(item.bounds.max[0], item.bounds.max[1], item.bounds.max[2]);
    boxHelper.visible = true;
  }

  function updateOverlay() {
    if (disposed || !svgRoot) return;
    if (!selected) { svgRoot.style.display = 'none'; return; }
    const liveB = selected.getLiveBounds?.();
    if (liveB) {
      selected.bounds = liveB;
      selected.position = [0.5 * (liveB.min[0] + liveB.max[0]), 0.5 * (liveB.min[1] + liveB.max[1]), 0.5 * (liveB.min[2] + liveB.max[2])];
    }
    const fullRect = resolveCanvasRect(lastPickX, lastPickY);
    const basis = resolveBasis(fullRect);
    if (!basis) { svgRoot.style.display = 'none'; return; }
    const mn = selected.bounds.min, mx = selected.bounds.max;
    let minSx = Infinity, minSy = Infinity, maxSx = -Infinity, maxSy = -Infinity, visCount = 0;
    for (let i = 0; i < 8; i += 1) {
      const px = (i === 1 || i === 2 || i === 5 || i === 6) ? mx[0] : mn[0], py = i >= 4 ? mx[1] : mn[1], pz = (i === 2 || i === 3 || i === 6 || i === 7) ? mx[2] : mn[2];
      const dx = px - basis.position[0], dy = py - basis.position[1], dz = pz - basis.position[2];
      const vz = dx * basis.forward[0] + dy * basis.forward[1] + dz * basis.forward[2];
      if (!basis.isOrtho && vz <= 0.08) { projCorners[i][2] = false; continue; }
      const invZ = basis.isOrtho ? 1 : (1 / vz);
      const nx = (dx * basis.right[0] + dy * basis.right[1] + dz * basis.right[2]) * invZ * basis.scaleX;
      const ny = (dx * basis.up[0] + dy * basis.up[1] + dz * basis.up[2]) * invZ * basis.scaleY;
      const sx = fullRect.left + (nx * 0.5 + 0.5) * fullRect.width, sy = fullRect.top + (-ny * 0.5 + 0.5) * fullRect.height;
      projCorners[i][0] = sx; projCorners[i][1] = sy; projCorners[i][2] = true; visCount += 1;
      if (sx < minSx) minSx = sx; if (sx > maxSx) maxSx = sx; if (sy < minSy) minSy = sy; if (sy > maxSy) maxSy = sy;
    }
    if (visCount < 2) { svgRoot.style.display = 'none'; return; }
    svgRoot.style.display = 'block';
    for (let e = 0; e < 12; e += 1) {
      const [a, b] = BOX_EDGES[e], ca = projCorners[a], cb = projCorners[b], ln = edgeLines[e];
      if (ca[2] && cb[2]) {
        ln.setAttribute('x1', ca[0].toFixed(1)); ln.setAttribute('y1', ca[1].toFixed(1));
        ln.setAttribute('x2', cb[0].toFixed(1)); ln.setAttribute('y2', cb[1].toFixed(1));
        ln.style.display = '';
      } else ln.style.display = 'none';
    }
    const x0 = minSx - 6, y0 = minSy - 6, x1 = maxSx + 6, y1 = maxSy + 6;
    const arm = Math.max(8, Math.min(20, 0.22 * Math.min(x1 - x0, y1 - y0)));
    cornerPaths[0].setAttribute('d', `M${x0.toFixed(1)},${(y0 + arm).toFixed(1)} L${x0.toFixed(1)},${y0.toFixed(1)} L${(x0 + arm).toFixed(1)},${y0.toFixed(1)}`);
    cornerPaths[1].setAttribute('d', `M${(x1 - arm).toFixed(1)},${y0.toFixed(1)} L${x1.toFixed(1)},${y0.toFixed(1)} L${x1.toFixed(1)},${(y0 + arm).toFixed(1)}`);
    cornerPaths[2].setAttribute('d', `M${x0.toFixed(1)},${(y1 - arm).toFixed(1)} L${x0.toFixed(1)},${y1.toFixed(1)} L${(x0 + arm).toFixed(1)},${y1.toFixed(1)}`);
    cornerPaths[3].setAttribute('d', `M${(x1 - arm).toFixed(1)},${y1.toFixed(1)} L${x1.toFixed(1)},${y1.toFixed(1)} L${x1.toFixed(1)},${(y1 - arm).toFixed(1)}`);
  }

  function applySelection(next) { selected = next; syncThreeHelper(selected); updateOverlay(); onSelectionChange?.(selected); return selected; }

  function pickByRay(rayOrigin, rayDir, extraCtx = {}) {
    if (disposed) return null;
    const candidates = [];
    if (typeof pickProvider === 'function') {
      const hit = pickProvider({ ...extraCtx, rayOrigin, rayDir, intersectRaySphere, intersectRayAabb });
      const norm = normalizeItem(hit, hit?.distance ?? 0);
      if (norm) candidates.push(norm);
    }
    if (typeof getPickables === 'function') {
      const hit = pickFromList(getPickables(), rayOrigin, rayDir);
      if (hit) candidates.push(hit);
    }
    if (extraCtx.ndcX !== undefined && extraCtx.ndcY !== undefined) {
      const hit = pickFromThree(extraCtx.ndcX, extraCtx.ndcY);
      if (hit) candidates.push(hit);
    }
    candidates.sort((a, b) => a.distance - b.distance);
    return applySelection(candidates[0] || null);
  }

  return {
    computeRayAtClientPoint,
    pickAtClientPoint(clientX, clientY) { const ctx = computeRayAtClientPoint(clientX, clientY); return pickByRay(ctx.rayOrigin, ctx.rayDir, ctx); },
    pickByRay, getSelected: () => selected, setSelected: (item) => applySelection(normalizeItem(item, 0)),
    clearSelection: () => applySelection(null), updateOverlay,
    dispose() {
      if (disposed) return;
      disposed = true; selected = null;
      svgRoot?.remove?.(); svgRoot = null;
      if (boxHelper) { boxHelper.parent?.remove?.(boxHelper); boxHelper.dispose?.(); boxHelper = null; }
    },
  };
}
