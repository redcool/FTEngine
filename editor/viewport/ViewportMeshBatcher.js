// ViewportMeshBatcher.js — FTEditor 预分配顶点批处理、Gizmo 3D 几何与线框图元构建单元（SPEC-ENG-KISS-001，零 WebGL/DOM）。

import { GIZMO_MODES, GIZMO_SPACES } from '../EditorCameraMath.js';
import {
  GIZMO_HANDLES,
  computeGizmoAxesWorld,
  computeGizmoScreenScale,
} from '../GizmoAxisPicker.js';
import {
  hexToRgb01,
  mat4FromTRS,
  mat4Mul,
  transformPoint,
} from './ViewportMathAndPicking.js';

const UP_NORMAL = Object.freeze([0, 1, 0]);
const BOX_FACES = Object.freeze([
  [4, 5, 6, 7, [0, 0, 1]],
  [1, 0, 3, 2, [0, 0, -1]],
  [0, 4, 7, 3, [-1, 0, 0]],
  [5, 1, 2, 6, [1, 0, 0]],
  [3, 7, 6, 2, [0, 1, 0]],
  [0, 1, 5, 4, [0, -1, 0]],
]);
const BOX_EDGES = Object.freeze([
  [0, 1], [1, 2], [2, 3], [3, 0],
  [4, 5], [5, 6], [6, 7], [7, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
]);

function pushVertex(buf, index, p, n, c) {
  const o = index * 10;
  buf[o] = p[0]; buf[o + 1] = p[1]; buf[o + 2] = p[2];
  buf[o + 3] = n[0]; buf[o + 4] = n[1]; buf[o + 5] = n[2];
  buf[o + 6] = c[0]; buf[o + 7] = c[1]; buf[o + 8] = c[2]; buf[o + 9] = c[3];
}

/**
 * 创建预分配 6 通道顶点批处理缓冲（10 floats/vertex: pos3 + norm3 + col4），每帧 resetFrame() 零堆分配。
 */
export function createViewportMeshBatcher() {
  const state = {
    solidBuf: new Float32Array(180000),
    alphaBuf: new Float32Array(60000),
    lineBuf: new Float32Array(120000),
    solidVerts: 0,
    alphaVerts: 0,
    lineVerts: 0,
    gizmoSolidBuf: new Float32Array(24000),
    gizmoAlphaBuf: new Float32Array(12000),
    gizmoLineBuf: new Float32Array(24000),
    gizmoSolidVerts: 0,
    gizmoAlphaVerts: 0,
    gizmoLineVerts: 0,
  };

  function resetFrame() {
    state.solidVerts = 0;
    state.alphaVerts = 0;
    state.lineVerts = 0;
    state.gizmoSolidVerts = 0;
    state.gizmoAlphaVerts = 0;
    state.gizmoLineVerts = 0;
  }

  function pushLine(p0, p1, col) {
    if ((state.lineVerts + 2) * 10 >= state.lineBuf.length) return;
    pushVertex(state.lineBuf, state.lineVerts, p0, UP_NORMAL, col);
    pushVertex(state.lineBuf, state.lineVerts + 1, p1, UP_NORMAL, col);
    state.lineVerts += 2;
  }

  function pushGizmoLine(p0, p1, col) {
    if ((state.gizmoLineVerts + 2) * 10 >= state.gizmoLineBuf.length) return;
    pushVertex(state.gizmoLineBuf, state.gizmoLineVerts, p0, UP_NORMAL, col);
    pushVertex(state.gizmoLineBuf, state.gizmoLineVerts + 1, p1, UP_NORMAL, col);
    state.gizmoLineVerts += 2;
  }

  function pushGizmoTri(p0, p1, p2, n, col, isAlpha = false) {
    if (isAlpha) {
      if ((state.gizmoAlphaVerts + 3) * 10 >= state.gizmoAlphaBuf.length) return;
      pushVertex(state.gizmoAlphaBuf, state.gizmoAlphaVerts++, p0, n, col);
      pushVertex(state.gizmoAlphaBuf, state.gizmoAlphaVerts++, p1, n, col);
      pushVertex(state.gizmoAlphaBuf, state.gizmoAlphaVerts++, p2, n, col);
    } else {
      if ((state.gizmoSolidVerts + 3) * 10 >= state.gizmoSolidBuf.length) return;
      pushVertex(state.gizmoSolidBuf, state.gizmoSolidVerts++, p0, n, col);
      pushVertex(state.gizmoSolidBuf, state.gizmoSolidVerts++, p1, n, col);
      pushVertex(state.gizmoSolidBuf, state.gizmoSolidVerts++, p2, n, col);
    }
  }

  function pushGizmoQuad(p0, p1, p2, p3, n, col, isAlpha = true) {
    pushGizmoTri(p0, p1, p2, n, col, isAlpha);
    pushGizmoTri(p0, p2, p3, n, col, isAlpha);
  }

  function pushGizmoBox(centerArr, axes, halfSize, col) {
    const [cx, cy, cz] = centerArr;
    const ax = axes.x;
    const ay = axes.y;
    const az = axes.z;
    const h = halfSize;
    const pt = (sx, sy, sz) => [
      cx + ax.x * sx * h + ay.x * sy * h + az.x * sz * h,
      cy + ax.y * sx * h + ay.y * sy * h + az.y * sz * h,
      cz + ax.z * sx * h + ay.z * sy * h + az.z * sz * h,
    ];
    const v = [
      pt(-1, -1, -1), pt(1, -1, -1), pt(1, 1, -1), pt(-1, 1, -1),
      pt(-1, -1, 1), pt(1, -1, 1), pt(1, 1, 1), pt(-1, 1, 1),
    ];
    const faces = [
      [4, 5, 6, 7, [az.x, az.y, az.z]],
      [1, 0, 3, 2, [-az.x, -az.y, -az.z]],
      [0, 4, 7, 3, [-ax.x, -ax.y, -ax.z]],
      [5, 1, 2, 6, [ax.x, ax.y, ax.z]],
      [3, 7, 6, 2, [ay.x, ay.y, ay.z]],
      [0, 1, 5, 4, [-ay.x, -ay.y, -ay.z]],
    ];
    for (let i = 0; i < faces.length; i += 1) {
      const [a, b, c, d, n] = faces[i];
      pushGizmoQuad(v[a], v[b], v[c], v[d], n, col, false);
    }
  }

  function pushGizmoSolidCone(baseCenterArr, axisDir, orthoU, orthoV, radius, height, segs, col) {
    const [bx, by, bz] = baseCenterArr;
    const tip = [bx + axisDir.x * height, by + axisDir.y * height, bz + axisDir.z * height];
    const ring = [];
    for (let i = 0; i < segs; i += 1) {
      const a = (i / segs) * Math.PI * 2;
      const ca = Math.cos(a) * radius;
      const sa = Math.sin(a) * radius;
      ring.push([
        bx + orthoU.x * ca + orthoV.x * sa,
        by + orthoU.y * ca + orthoV.y * sa,
        bz + orthoU.z * ca + orthoV.z * sa,
      ]);
    }
    const baseNegNormal = [-axisDir.x, -axisDir.y, -axisDir.z];
    for (let i = 0; i < segs; i += 1) {
      const next = (i + 1) % segs;
      const a = ((i + 0.5) / segs) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const sideN = [
        orthoU.x * ca + orthoV.x * sa + axisDir.x * 0.35,
        orthoU.y * ca + orthoV.y * sa + axisDir.y * 0.35,
        orthoU.z * ca + orthoV.z * sa + axisDir.z * 0.35,
      ];
      const nLen = Math.hypot(sideN[0], sideN[1], sideN[2]) || 1;
      sideN[0] /= nLen; sideN[1] /= nLen; sideN[2] /= nLen;
      pushGizmoTri(ring[i], ring[next], tip, sideN, col, false);
      pushGizmoTri(baseCenterArr, ring[next], ring[i], baseNegNormal, col, false);
    }
  }

  function pushTransformedBox(mat, size, col, target = 'solid', pivotBottom = false) {
    const hx = size[0] * 0.5;
    const hy = size[1] * 0.5;
    const hz = size[2] * 0.5;
    const yOff = pivotBottom ? hy : 0;
    const rawCorners = [
      [-hx, -hy + yOff, -hz], [hx, -hy + yOff, -hz], [hx, hy + yOff, -hz], [-hx, hy + yOff, -hz],
      [-hx, -hy + yOff, hz], [hx, -hy + yOff, hz], [hx, hy + yOff, hz], [-hx, hy + yOff, hz],
    ];
    const v = rawCorners.map((p) => transformPoint(mat, p));
    const buf = target === 'alpha' ? state.alphaBuf : state.solidBuf;
    for (let i = 0; i < BOX_FACES.length; i += 1) {
      const [a, b, c, d, n] = BOX_FACES[i];
      if (target === 'alpha') {
        if ((state.alphaVerts + 6) * 10 >= state.alphaBuf.length) return;
        pushVertex(buf, state.alphaVerts++, v[a], n, col);
        pushVertex(buf, state.alphaVerts++, v[b], n, col);
        pushVertex(buf, state.alphaVerts++, v[c], n, col);
        pushVertex(buf, state.alphaVerts++, v[a], n, col);
        pushVertex(buf, state.alphaVerts++, v[c], n, col);
        pushVertex(buf, state.alphaVerts++, v[d], n, col);
      } else {
        if ((state.solidVerts + 6) * 10 >= state.solidBuf.length) return;
        pushVertex(buf, state.solidVerts++, v[a], n, col);
        pushVertex(buf, state.solidVerts++, v[b], n, col);
        pushVertex(buf, state.solidVerts++, v[c], n, col);
        pushVertex(buf, state.solidVerts++, v[a], n, col);
        pushVertex(buf, state.solidVerts++, v[c], n, col);
        pushVertex(buf, state.solidVerts++, v[d], n, col);
      }
    }
  }

  function pushWireBox(mat, size, col, offset = [0, 0, 0]) {
    const hx = size[0] * 0.5;
    const hy = size[1] * 0.5;
    const hz = size[2] * 0.5;
    const ox = offset[0] || 0;
    const oy = offset[1] || 0;
    const oz = offset[2] || 0;
    const raw = [
      [ox - hx, oy - hy, oz - hz], [ox + hx, oy - hy, oz - hz],
      [ox + hx, oy + hy, oz - hz], [ox - hx, oy + hy, oz - hz],
      [ox - hx, oy - hy, oz + hz], [ox + hx, oy - hy, oz + hz],
      [ox + hx, oy + hy, oz + hz], [ox - hx, oy + hy, oz + hz],
    ];
    const v = raw.map((p) => transformPoint(mat, p));
    for (let i = 0; i < BOX_EDGES.length; i += 1) {
      pushLine(v[BOX_EDGES[i][0]], v[BOX_EDGES[i][1]], col);
    }
  }

  function pushWireCylinder(mat, radius, height, col, offset = [0, 0, 0]) {
    const segs = 16;
    const hy = height * 0.5;
    const ox = offset[0] || 0;
    const oy = offset[1] || 0;
    const oz = offset[2] || 0;
    const topPts = [];
    const botPts = [];
    for (let i = 0; i < segs; i += 1) {
      const a = (i / segs) * Math.PI * 2;
      const px = ox + Math.cos(a) * radius;
      const pz = oz + Math.sin(a) * radius;
      topPts.push(transformPoint(mat, [px, oy + hy, pz]));
      botPts.push(transformPoint(mat, [px, oy - hy, pz]));
    }
    for (let i = 0; i < segs; i += 1) {
      const next = (i + 1) % segs;
      pushLine(topPts[i], topPts[next], col);
      pushLine(botPts[i], botPts[next], col);
      if (i % 4 === 0) pushLine(botPts[i], topPts[i], col);
    }
  }

  function drawGridFloor(halfExtent, step, majorEvery = 5) {
    for (let i = -halfExtent; i <= halfExtent; i += step) {
      const isAxis = Math.abs(i) < 1e-4;
      const isMajor = Math.abs(i % majorEvery) < 1e-4;
      const col = isAxis
        ? [0.35, 0.42, 0.52, 0.85]
        : isMajor
          ? [0.22, 0.27, 0.34, 0.7]
          : [0.14, 0.17, 0.22, 0.55];
      pushLine([i, 0, -halfExtent], [i, 0, halfExtent], col);
      pushLine([-halfExtent, 0, i], [halfExtent, 0, i], col);
    }
  }

  function drawStandardThreeAxesGuide(origin = [0, 0, 0], length = 1.4) {
    const [ox, oy, oz] = origin;
    pushLine([ox, oy, oz], [ox + length, oy, oz], [0.96, 0.26, 0.26, 1.0]);
    pushLine([ox, oy, oz], [ox, oy + length, oz], [0.24, 0.86, 0.45, 1.0]);
    const dashes = 8;
    for (let i = 0; i < dashes; i += 1) {
      const t0 = (i / dashes) * length;
      const t1 = ((i + 0.55) / dashes) * length;
      pushLine([ox, oy, oz - t0], [ox, oy, oz - t1], [0.24, 0.68, 0.98, 1.0]);
    }
  }

  function drawGizmo(center, mode, rotDeg = [0, 0, 0], space = GIZMO_SPACES.WORLD, cameraPose = null, activeGizmoDrag = null, hoveredGizmoHandle = GIZMO_HANDLES.NONE) {
    if (mode === GIZMO_MODES.VIEW) return;
    const axes = computeGizmoAxesWorld(rotDeg, space);
    const gScale = cameraPose ? computeGizmoScreenScale(cameraPose.position, center) : 1.35;
    const highlightCol = [1.0, 0.94, 0.25, 1.0];
    const activeHandle = activeGizmoDrag ? activeGizmoDrag.handle : hoveredGizmoHandle;
    const colX = activeHandle === GIZMO_HANDLES.X ? highlightCol : [0.98, 0.25, 0.25, 1.0];
    const colY = activeHandle === GIZMO_HANDLES.Y ? highlightCol : [0.22, 0.94, 0.42, 1.0];
    const colZ = activeHandle === GIZMO_HANDLES.Z ? highlightCol : [0.24, 0.64, 1.0, 1.0];
    const addScaled = (axis, s) => [center[0] + axis.x * s, center[1] + axis.y * s, center[2] + axis.z * s];

    if (mode === GIZMO_MODES.TRANSLATE) {
      const shaftLen = 1.02 * gScale;
      const coneHeight = 0.32 * gScale;
      const coneRadius = 0.095 * gScale;
      const xBase = addScaled(axes.x, shaftLen);
      const yBase = addScaled(axes.y, shaftLen);
      const zBase = addScaled(axes.z, shaftLen);
      pushGizmoLine(center, xBase, colX);
      pushGizmoLine(center, yBase, colY);
      pushGizmoLine(center, zBase, colZ);
      pushGizmoSolidCone(xBase, axes.x, axes.y, axes.z, coneRadius, coneHeight, 12, colX);
      pushGizmoSolidCone(yBase, axes.y, axes.z, axes.x, coneRadius, coneHeight, 12, colY);
      pushGizmoSolidCone(zBase, axes.z, axes.x, axes.y, coneRadius, coneHeight, 12, colZ);

      const p0 = 0.24 * gScale;
      const p1 = 0.54 * gScale;
      const planes = [
        { handle: GIZMO_HANDLES.XY, u: axes.x, v: axes.y, n: [axes.z.x, axes.z.y, axes.z.z], col: [0.28, 0.68, 1.0, 0.34] },
        { handle: GIZMO_HANDLES.XZ, u: axes.x, v: axes.z, n: [axes.y.x, axes.y.y, axes.y.z], col: [0.24, 0.94, 0.45, 0.34] },
        { handle: GIZMO_HANDLES.YZ, u: axes.y, v: axes.z, n: [axes.x.x, axes.x.y, axes.x.z], col: [0.98, 0.28, 0.28, 0.34] },
      ];
      for (let i = 0; i < planes.length; i += 1) {
        const pl = planes[i];
        const isHi = activeHandle === pl.handle;
        const fillCol = isHi ? [1.0, 0.94, 0.25, 0.56] : pl.col;
        const edgeCol = isHi ? highlightCol : [pl.col[0], pl.col[1], pl.col[2], 0.95];
        const q = (su, sv) => [
          center[0] + pl.u.x * su + pl.v.x * sv,
          center[1] + pl.u.y * su + pl.v.y * sv,
          center[2] + pl.u.z * su + pl.v.z * sv,
        ];
        const q0 = q(p0, p0), q1 = q(p1, p0), q2 = q(p1, p1), q3 = q(p0, p1);
        pushGizmoQuad(q0, q1, q2, q3, pl.n, fillCol, true);
        pushGizmoLine(q0, q1, edgeCol);
        pushGizmoLine(q1, q2, edgeCol);
        pushGizmoLine(q2, q3, edgeCol);
        pushGizmoLine(q3, q0, edgeCol);
      }
      return;
    }

    if (mode === GIZMO_MODES.ROTATE) {
      const segs = 32;
      const rad = 1.05 * gScale;
      const rings = [
        { handle: GIZMO_HANDLES.X, u: axes.y, v: axes.z, n: [axes.x.x, axes.x.y, axes.x.z], col: colX },
        { handle: GIZMO_HANDLES.Y, u: axes.x, v: axes.z, n: [axes.y.x, axes.y.y, axes.y.z], col: colY },
        { handle: GIZMO_HANDLES.Z, u: axes.x, v: axes.y, n: [axes.z.x, axes.z.y, axes.z.z], col: colZ },
      ];
      for (let r = 0; r < rings.length; r += 1) {
        const ring = rings[r];
        const pt = (a) => [
          center[0] + (ring.u.x * Math.cos(a) + ring.v.x * Math.sin(a)) * rad,
          center[1] + (ring.u.y * Math.cos(a) + ring.v.y * Math.sin(a)) * rad,
          center[2] + (ring.u.z * Math.cos(a) + ring.v.z * Math.sin(a)) * rad,
        ];
        for (let i = 0; i < segs; i += 1) {
          pushGizmoLine(pt((i / segs) * Math.PI * 2), pt(((i + 1) / segs) * Math.PI * 2), ring.col);
        }
        if (activeGizmoDrag && activeGizmoDrag.handle === ring.handle && Math.abs(activeGizmoDrag.currentAngleDeg || 0) > 0.5) {
          const steps = Math.max(4, Math.min(24, Math.ceil(Math.abs(activeGizmoDrag.currentAngleDeg) / 8)));
          const totalRad = (activeGizmoDrag.currentAngleDeg * Math.PI) / 180;
          const startAng = activeGizmoDrag.startRingAngleRad || 0;
          for (let s = 0; s < steps; s += 1) {
            pushGizmoTri(center, pt(startAng + (s / steps) * totalRad), pt(startAng + ((s + 1) / steps) * totalRad), ring.n, [1.0, 0.94, 0.25, 0.38], true);
          }
        }
      }
      return;
    }

    const len = 1.08 * gScale;
    const tipHalf = 0.085 * gScale;
    const xEnd = addScaled(axes.x, len);
    const yEnd = addScaled(axes.y, len);
    const zEnd = addScaled(axes.z, len);
    pushGizmoLine(center, xEnd, colX);
    pushGizmoLine(center, yEnd, colY);
    pushGizmoLine(center, zEnd, colZ);
    pushGizmoBox(xEnd, axes, tipHalf, colX);
    pushGizmoBox(yEnd, axes, tipHalf, colY);
    pushGizmoBox(zEnd, axes, tipHalf, colZ);
    pushGizmoBox(center, axes, 0.11 * gScale, activeHandle === GIZMO_HANDLES.UNIFORM ? highlightCol : [0.94, 0.96, 1.0, 1.0]);
  }

  function drawPrefabVisualGeometry(prefabDef, parentMat, isFallbackWire = false) {
    const v = prefabDef.visual || {};
    const mat = mat4Mul(parentMat, mat4FromTRS(v.offset || [0, 0, 0], v.rotationDeg || [0, 0, 0], v.scale || [1, 1, 1]));
    const fbType = v.proceduralFallback?.shape || v.proceduralFallback?.type || 'box';
    const baseRgb = hexToRgb01(v.baseColorHex, [0.68, 0.72, 0.78]);
    const wireCol = [0.98, 0.72, 0.18, 0.92];

    if (fbType === 'scrap_machete') {
      if (isFallbackWire) {
        pushWireBox(mat, [0.06, 0.19, 0.06], wireCol, [0, 0.0, 0]);
        pushWireBox(mat, [0.14, 0.64, 0.045], wireCol, [0, 0.42, 0]);
        return;
      }
      pushTransformedBox(mat4Mul(mat, mat4FromTRS([0, 0.0, 0])), [0.045, 0.18, 0.045], [0.36, 0.24, 0.16, 1.0]);
      pushTransformedBox(mat4Mul(mat, mat4FromTRS([0, 0.10, 0])), [0.15, 0.03, 0.06], [0.28, 0.30, 0.34, 1.0]);
      pushTransformedBox(mat4Mul(mat, mat4FromTRS([0.01, 0.41, 0])), [0.10, 0.58, 0.024], [baseRgb[0], baseRgb[1], baseRgb[2], 1.0]);
      pushTransformedBox(mat4Mul(mat, mat4FromTRS([0.045, 0.42, 0])), [0.03, 0.54, 0.012], [0.88, 0.90, 0.94, 1.0]);
      return;
    }

    if (fbType === 'pipe_wrench') {
      if (isFallbackWire) {
        pushWireBox(mat, [0.06, 0.52, 0.06], wireCol, [0, 0.2, 0]);
        pushWireBox(mat, [0.20, 0.16, 0.07], wireCol, [0.05, 0.45, 0]);
        return;
      }
      pushTransformedBox(mat4Mul(mat, mat4FromTRS([0, 0.18, 0])), [0.05, 0.48, 0.04], [0.74, 0.24, 0.18, 1.0]);
      pushTransformedBox(mat4Mul(mat, mat4FromTRS([0.05, 0.45, 0])), [0.18, 0.12, 0.055], [0.58, 0.62, 0.68, 1.0]);
      pushTransformedBox(mat4Mul(mat, mat4FromTRS([0.08, 0.37, 0])), [0.12, 0.05, 0.045], [0.42, 0.45, 0.50, 1.0]);
      return;
    }

    const sz = v.proceduralFallback?.size || [1.2, 0.85, 0.75];
    if (isFallbackWire) pushWireBox(mat, sz, wireCol, [0, sz[1] * 0.5, 0]);
    else pushTransformedBox(mat, sz, [baseRgb[0], baseRgb[1], baseRgb[2], 1.0], 'solid', true);
  }

  function drawRightHandGripReference(handPose) {
    const wristMat = mat4FromTRS(handPose.wristPosition, handPose.wristRotationDeg, [1, 1, 1]);
    const skinCol = [0.78, 0.62, 0.50, 0.96];
    const gloveCol = [0.24, 0.27, 0.31, 1.0];
    const sleeveCol = [0.36, 0.40, 0.34, 1.0];
    pushTransformedBox(mat4Mul(wristMat, mat4FromTRS([-0.03, 0.0, 0.05])), [0.095, 0.09, 0.085], gloveCol);
    pushTransformedBox(mat4Mul(wristMat, mat4FromTRS([0.045, 0.0, 0.0])), [0.042, 0.085, 0.07], skinCol);
    pushTransformedBox(mat4Mul(wristMat, mat4FromTRS([0.025, 0.055, -0.02])), [0.07, 0.032, 0.038], skinCol);
    pushTransformedBox(mat4Mul(wristMat, mat4FromTRS([-0.03, 0.0, 0.14])), [0.075, 0.075, 0.11], gloveCol);
    pushTransformedBox(mat4Mul(wristMat, mat4FromTRS([-0.03, 0.0, 0.36])), [0.105, 0.105, 0.35], sleeveCol);
    return wristMat;
  }

  function renderCollidersForObject(mat, colliders, showCollider, showWalkable) {
    if (!Array.isArray(colliders)) return;
    for (let i = 0; i < colliders.length; i += 1) {
      const col = colliders[i];
      if (col.type === 'walkablePlatform' || col.type === 'ramp') {
        if (!showWalkable) continue;
        const size = col.size || [2.4, 0.08, 2.4];
        const off = col.offset || [0, col.y ?? 0.05, 0];
        const subMat = mat4Mul(mat, mat4FromTRS(off, col.rotationDeg || [0, 0, 0], [1, 1, 1]));
        const boxSz = [size[0], Math.max(0.05, size[1] || 0.06), size[2] || size[1] || 2.0];
        pushTransformedBox(subMat, boxSz, [0.18, 0.62, 0.98, 0.35], 'alpha');
        pushWireBox(subMat, boxSz, [0.28, 0.78, 1.0, 0.95]);
      } else if (showCollider) {
        if (col.type === 'cylinder') {
          const r = col.radius || 0.5;
          const h = col.height || (col.maxY !== undefined && col.minY !== undefined ? col.maxY - col.minY : 1.5);
          pushWireCylinder(mat, r, h, [0.22, 0.94, 0.52, 0.95], col.offset || [0, h * 0.5, 0]);
        } else {
          const size = col.size || [1, 1, 1];
          const off = col.offset || [0, size[1] * 0.5, 0];
          const subMat = mat4Mul(mat, mat4FromTRS(off, [0, 0, 0], [1, 1, 1]));
          pushTransformedBox(subMat, size, [0.18, 0.88, 0.45, 0.16], 'alpha');
          pushWireBox(mat, size, [0.22, 0.96, 0.52, 0.98], off);
        }
      }
    }
  }

  return {
    state,
    resetFrame,
    pushLine,
    pushTransformedBox,
    pushWireBox,
    pushWireCylinder,
    drawGridFloor,
    drawStandardThreeAxesGuide,
    drawGizmo,
    drawPrefabVisualGeometry,
    drawRightHandGripReference,
    renderCollidersForObject,
  };
}
