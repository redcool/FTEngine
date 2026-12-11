// FtEditorViewportController.js — Unity 风格 3D 视口渲染与交互控制器（支持外部 Three.js 注入与内置零依赖 WebGL2 独立渲染双轨）。
// 特性：
//   1. 左键 Raycast 点选（同像素重叠物体循环选择）+ 选中亮黄外框 + Q/W/E/R 3D Gizmo（Local/World + Ctrl 网格/角度吸附）。
//   2. 绿色半透明 Collider 线框与蓝色半透明 WalkableSurface 可行走面实时叠画。
//   3. 独立 Prefab 舞台：1m 网格标尺 + Three.js 标准三轴导轨（+X 红 / +Y 绿 / -Z 蓝虚线）+ 主角右手实时试握预览（Idle/Attack/Roll）+ 商资/回退叠层对比。

import {
  GIZMO_MODES,
  GIZMO_SPACES,
  createEditorCameraController,
  snapTransformValues,
} from './EditorCameraMath.js';
import {
  GIZMO_HANDLES,
  applyGizmoAxisDragDelta,
  computeGizmoAxesWorld,
  computeGizmoScreenScale,
  computeSignedAngleDegreesOnPlane,
  pickGizmoHandle,
  projectRayOntoGizmoAxis,
  projectRayOntoGizmoPlane,
} from './GizmoAxisPicker.js';
import { computeRightHandPreviewPose } from './PrefabStageState.js';

const DEG_TO_RAD = Math.PI / 180;

function hexToRgb01(hex, fallback = [0.55, 0.6, 0.68]) {
  if (typeof hex !== 'string') return fallback;
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length !== 6) return fallback;
  const num = Number.parseInt(clean, 16);
  if (!Number.isFinite(num)) return fallback;
  return [((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255];
}

// =============================================================================
// 轻量右手系 4x4 列主序矩阵与射线相交工具（零外部依赖）
// =============================================================================

function mat4Identity() {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}

function mat4Mul(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c += 1) {
    for (let r = 0; r < 4; r += 1) {
      out[c * 4 + r] =
        a[r] * b[c * 4] +
        a[4 + r] * b[c * 4 + 1] +
        a[8 + r] * b[c * 4 + 2] +
        a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function mat4Perspective(fovRad, aspect, near, far) {
  const f = 1.0 / Math.tan(fovRad * 0.5);
  const nf = 1.0 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

function mat4LookAt(eye, target, up = { x: 0, y: 1, z: 0 }) {
  const zx = eye.x - target.x;
  const zy = eye.y - target.y;
  const zz = eye.z - target.z;
  const zl = Math.hypot(zx, zy, zz) || 1;
  const fz = [zx / zl, zy / zl, zz / zl];

  const rx = up.y * fz[2] - up.z * fz[1];
  const ry = up.z * fz[0] - up.x * fz[2];
  const rz = up.x * fz[1] - up.y * fz[0];
  const rl = Math.hypot(rx, ry, rz) || 1;
  const fx = [rx / rl, ry / rl, rz / rl];

  const fy = [
    fz[1] * fx[2] - fz[2] * fx[1],
    fz[2] * fx[0] - fz[0] * fx[2],
    fz[0] * fx[1] - fz[1] * fx[0],
  ];

  return new Float32Array([
    fx[0], fy[0], fz[0], 0,
    fx[1], fy[1], fz[1], 0,
    fx[2], fy[2], fz[2], 0,
    -(fx[0] * eye.x + fx[1] * eye.y + fx[2] * eye.z),
    -(fy[0] * eye.x + fy[1] * eye.y + fy[2] * eye.z),
    -(fz[0] * eye.x + fz[1] * eye.y + fz[2] * eye.z),
    1,
  ]);
}

function mat4FromTRS(pos = [0, 0, 0], rotDeg = [0, 0, 0], scale = [1, 1, 1]) {
  const rx = (rotDeg[0] || 0) * DEG_TO_RAD;
  const ry = (rotDeg[1] || 0) * DEG_TO_RAD;
  const rz = (rotDeg[2] || 0) * DEG_TO_RAD;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);

  // XYZ 欧拉角组合（Three.js 默认 Euler('XYZ') 顺序）
  const r00 = cy * cz;
  const r01 = -cy * sz;
  const r02 = sy;
  const r10 = cx * sz + sx * sy * cz;
  const r11 = cx * cz - sx * sy * sz;
  const r12 = -sx * cy;
  const r20 = sx * sz - cx * sy * cz;
  const r21 = sx * cz + cx * sy * sz;
  const r22 = cx * cy;

  const sxv = scale[0] ?? 1;
  const syv = scale[1] ?? 1;
  const szv = scale[2] ?? 1;

  return new Float32Array([
    r00 * sxv, r10 * sxv, r20 * sxv, 0,
    r01 * syv, r11 * syv, r21 * syv, 0,
    r02 * szv, r12 * szv, r22 * szv, 0,
    pos[0] || 0, pos[1] || 0, pos[2] || 0, 1,
  ]);
}

function transformPoint(m, p) {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}

function rayIntersectsAabb(origin, dir, min, max) {
  let tmin = -Infinity;
  let tmax = Infinity;
  const axes = ['x', 'y', 'z'];
  for (let i = 0; i < 3; i += 1) {
    const k = axes[i];
    const d = dir[k];
    if (Math.abs(d) < 1e-6) {
      if (origin[k] < min[k] || origin[k] > max[k]) return null;
    } else {
      let t1 = (min[k] - origin[k]) / d;
      let t2 = (max[k] - origin[k]) / d;
      if (t1 > t2) [t1, t2] = [t2, t1];
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) return null;
    }
  }
  return tmax >= 0 ? Math.max(0, tmin) : null;
}

/**
 * 计算场景对象的世界包围盒（供 Raycast 点选、F 键聚焦与选中线框使用）。
 */
export function computeObjectWorldBounds(obj) {
  const pos = obj.transform?.position || [0, 0, 0];
  const scale = obj.transform?.scale || [1, 1, 1];
  const baseSize = obj.size || [1, 1, 1];
  const hx = Math.max(0.15, Math.abs(baseSize[0] * scale[0]) * 0.5);
  const hy = Math.max(0.15, Math.abs(baseSize[1] * scale[1]) * 0.5);
  const hz = Math.max(0.15, Math.abs(baseSize[2] * scale[2]) * 0.5);
  const cy = pos[1] + (obj.pivotBottom ? hy : 0);
  return {
    min: { x: pos[0] - hx, y: cy - hy, z: pos[2] - hz },
    max: { x: pos[0] + hx, y: cy + hy, z: pos[2] + hz },
  };
}

/**
 * 创建 FTEditor 3D 视口控制器（内置零依赖 WebGL2 渲染器，亦支持外部 Three.js 场景对象同步）。
 */
export function createFtEditorViewportController({
  canvas,
  getActiveTab,
  getSceneObjects,
  getSelectedObject,
  getPrefabStageState,
  getStoryRenderContext,
  getEditorFlags,
  onSelectObject,
  onStoryGroundPicked,
  onBeginGizmoDrag,
  onUpdateGizmoTransform,
  onCommitGizmoDrag,
} = {}) {
  const gl = canvas ? canvas.getContext('webgl2', { antialias: true, preserveDrawingBuffer: true }) : null;
  if (!gl) {
    throw new Error('FtEditorViewportController 需要支持 WebGL2 的 canvas');
  }

  const vsSrc = `#version 300 es
    in vec3 aPos;
    in vec3 aNormal;
    in vec4 aColor;
    uniform mat4 uViewProj;
    out vec3 vNormal;
    out vec4 vColor;
    void main() {
      gl_Position = uViewProj * vec4(aPos, 1.0);
      vNormal = aNormal;
      vColor = aColor;
    }
  `;
  const fsSrc = `#version 300 es
    precision mediump float;
    in vec3 vNormal;
    in vec4 vColor;
    uniform float uUnlit;
    out vec4 fragColor;
    void main() {
      if (uUnlit > 0.5) {
        fragColor = vColor;
        return;
      }
      vec3 N = normalize(vNormal);
      vec3 L = normalize(vec3(0.45, 0.82, 0.35));
      float ndl = max(dot(N, L), 0.0);
      float rim = 0.22 + 0.78 * ndl;
      fragColor = vec4(vColor.rgb * rim, vColor.a);
    }
  `;

  function compileShader(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(sh) || 'shader compile error');
    }
    return sh;
  }

  const program = gl.createProgram();
  gl.attachShader(program, compileShader(gl.VERTEX_SHADER, vsSrc));
  gl.attachShader(program, compileShader(gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) || 'program link error');
  }

  const aPosLoc = gl.getAttribLocation(program, 'aPos');
  const aNormLoc = gl.getAttribLocation(program, 'aNormal');
  const aColLoc = gl.getAttribLocation(program, 'aColor');
  const uViewProjLoc = gl.getUniformLocation(program, 'uViewProj');
  const uUnlitLoc = gl.getUniformLocation(program, 'uUnlit');

  const vao = gl.createVertexArray();
  const vbo = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  const stride = 10 * 4;
  gl.enableVertexAttribArray(aPosLoc);
  gl.vertexAttribPointer(aPosLoc, 3, gl.FLOAT, false, stride, 0);
  gl.enableVertexAttribArray(aNormLoc);
  gl.vertexAttribPointer(aNormLoc, 3, gl.FLOAT, false, stride, 12);
  gl.enableVertexAttribArray(aColLoc);
  gl.vertexAttribPointer(aColLoc, 4, gl.FLOAT, false, stride, 24);
  gl.bindVertexArray(null);

  // 独立 Scene、Prefab 与 Story 舞台相机
  const sceneCamera = createEditorCameraController({
    target: { x: 0, y: 1.0, z: 0 },
    yawRadians: -0.62,
    pitchRadians: -0.42,
    distance: 13.5,
  });
  const prefabCamera = createEditorCameraController({
    target: { x: 0, y: 0.2, z: 0 },
    yawRadians: -0.68,
    pitchRadians: -0.32,
    distance: 2.35,
  });
  const storyCamera = createEditorCameraController({
    target: { x: -1.0, y: 0.5, z: -0.5 },
    yawRadians: 0.08,
    pitchRadians: -0.62,
    distance: 22.5,
  });

  function getActiveCamera() {
    const tab = getActiveTab?.();
    if (tab === 'prefab') return prefabCamera;
    if (tab === 'story') return storyCamera;
    return sceneCamera;
  }

  // 预分配顶点批处理数组（10 floats/vertex: pos3 + norm3 + col4）
  const solidBuf = new Float32Array(180000);
  const alphaBuf = new Float32Array(60000);
  const lineBuf = new Float32Array(120000);
  let solidVerts = 0;
  let alphaVerts = 0;
  let lineVerts = 0;

  // 专用置顶 Gizmo 批处理缓冲（主 Pass 之后 gl.clear(DEPTH_BUFFER_BIT) 置顶绘制，永不被建筑遮挡）
  const gizmoSolidBuf = new Float32Array(24000);
  const gizmoAlphaBuf = new Float32Array(12000);
  const gizmoLineBuf = new Float32Array(24000);
  let gizmoSolidVerts = 0;
  let gizmoAlphaVerts = 0;
  let gizmoLineVerts = 0;

  function pushVertex(buf, index, p, n, c) {
    const o = index * 10;
    buf[o] = p[0]; buf[o + 1] = p[1]; buf[o + 2] = p[2];
    buf[o + 3] = n[0]; buf[o + 4] = n[1]; buf[o + 5] = n[2];
    buf[o + 6] = c[0]; buf[o + 7] = c[1]; buf[o + 8] = c[2]; buf[o + 9] = c[3];
  }

  function pushLine(p0, p1, col) {
    if ((lineVerts + 2) * 10 >= lineBuf.length) return;
    pushVertex(lineBuf, lineVerts, p0, [0, 1, 0], col);
    pushVertex(lineBuf, lineVerts + 1, p1, [0, 1, 0], col);
    lineVerts += 2;
  }

  function pushGizmoLine(p0, p1, col) {
    if ((gizmoLineVerts + 2) * 10 >= gizmoLineBuf.length) return;
    pushVertex(gizmoLineBuf, gizmoLineVerts, p0, [0, 1, 0], col);
    pushVertex(gizmoLineBuf, gizmoLineVerts + 1, p1, [0, 1, 0], col);
    gizmoLineVerts += 2;
  }

  function pushGizmoTri(p0, p1, p2, n, col, isAlpha = false) {
    if (isAlpha) {
      if ((gizmoAlphaVerts + 3) * 10 >= gizmoAlphaBuf.length) return;
      pushVertex(gizmoAlphaBuf, gizmoAlphaVerts++, p0, n, col);
      pushVertex(gizmoAlphaBuf, gizmoAlphaVerts++, p1, n, col);
      pushVertex(gizmoAlphaBuf, gizmoAlphaVerts++, p2, n, col);
    } else {
      if ((gizmoSolidVerts + 3) * 10 >= gizmoSolidBuf.length) return;
      pushVertex(gizmoSolidBuf, gizmoSolidVerts++, p0, n, col);
      pushVertex(gizmoSolidBuf, gizmoSolidVerts++, p1, n, col);
      pushVertex(gizmoSolidBuf, gizmoSolidVerts++, p2, n, col);
    }
  }

  function pushGizmoQuad(p0, p1, p2, p3, n, col, isAlpha = true) {
    pushGizmoTri(p0, p1, p2, n, col, isAlpha);
    pushGizmoTri(p0, p2, p3, n, col, isAlpha);
  }

  function pushGizmoBox(centerArr, axes, halfSize, col) {
    const [cx, cy, cz] = centerArr;
    const ax = axes.x, ay = axes.y, az = axes.z;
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

  /**
   * 12 边 3D 实心圆锥箭头（Translate Gizmo 三轴箭头，带侧面与底盖法线光照）。
   */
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
    const faces = [
      [4, 5, 6, 7, [0, 0, 1]],
      [1, 0, 3, 2, [0, 0, -1]],
      [0, 4, 7, 3, [-1, 0, 0]],
      [5, 1, 2, 6, [1, 0, 0]],
      [3, 7, 6, 2, [0, 1, 0]],
      [0, 1, 5, 4, [0, -1, 0]],
    ];
    const buf = target === 'alpha' ? alphaBuf : solidBuf;
    for (let i = 0; i < faces.length; i += 1) {
      const [a, b, c, d, n] = faces[i];
      if (target === 'alpha') {
        if ((alphaVerts + 6) * 10 >= alphaBuf.length) return;
        pushVertex(buf, alphaVerts++, v[a], n, col);
        pushVertex(buf, alphaVerts++, v[b], n, col);
        pushVertex(buf, alphaVerts++, v[c], n, col);
        pushVertex(buf, alphaVerts++, v[a], n, col);
        pushVertex(buf, alphaVerts++, v[c], n, col);
        pushVertex(buf, alphaVerts++, v[d], n, col);
      } else {
        if ((solidVerts + 6) * 10 >= solidBuf.length) return;
        pushVertex(buf, solidVerts++, v[a], n, col);
        pushVertex(buf, solidVerts++, v[b], n, col);
        pushVertex(buf, solidVerts++, v[c], n, col);
        pushVertex(buf, solidVerts++, v[a], n, col);
        pushVertex(buf, solidVerts++, v[c], n, col);
        pushVertex(buf, solidVerts++, v[d], n, col);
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
    const edges = [
      [0, 1], [1, 2], [2, 3], [3, 0],
      [4, 5], [5, 6], [6, 7], [7, 4],
      [0, 4], [1, 5], [2, 6], [3, 7],
    ];
    for (let i = 0; i < edges.length; i += 1) {
      pushLine(v[edges[i][0]], v[edges[i][1]], col);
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
    // +X 右（红）
    pushLine([ox, oy, oz], [ox + length, oy, oz], [0.96, 0.26, 0.26, 1.0]);
    // +Y 上（绿）
    pushLine([ox, oy, oz], [ox, oy + length, oz], [0.24, 0.86, 0.45, 1.0]);
    // -Z 前向参考（蓝虚线）
    const dashes = 8;
    for (let i = 0; i < dashes; i += 1) {
      const t0 = (i / dashes) * length;
      const t1 = ((i + 0.55) / dashes) * length;
      pushLine([ox, oy, oz - t0], [ox, oy, oz - t1], [0.24, 0.68, 0.98, 1.0]);
    }
  }

  function drawGizmo(center, mode, rotDeg = [0, 0, 0], space = GIZMO_SPACES.WORLD, cameraPose = null) {
    if (mode === GIZMO_MODES.VIEW) return;
    const axes = computeGizmoAxesWorld(rotDeg, space);
    const gScale = cameraPose ? computeGizmoScreenScale(cameraPose.position, center) : 1.35;
    const highlightCol = [1.0, 0.94, 0.25, 1.0];
    const activeHandle = activeGizmoDrag ? activeGizmoDrag.handle : hoveredGizmoHandle;

    const colX = activeHandle === GIZMO_HANDLES.X ? highlightCol : [0.98, 0.25, 0.25, 1.0];
    const colY = activeHandle === GIZMO_HANDLES.Y ? highlightCol : [0.22, 0.94, 0.42, 1.0];
    const colZ = activeHandle === GIZMO_HANDLES.Z ? highlightCol : [0.24, 0.64, 1.0, 1.0];

    const addScaled = (axis, s) => [
      center[0] + axis.x * s,
      center[1] + axis.y * s,
      center[2] + axis.z * s,
    ];

    if (mode === GIZMO_MODES.TRANSLATE) {
      // Translate：三色细杆 + 12 边 3D 实心圆锥箭头 + XY/XZ/YZ 半透明双轴平移片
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
      // Rotate：三色 32 段正交 3D 圆环 + 激活扇形角度指示
      const segs = 32;
      const rad = 1.05 * gScale;
      const rings = [
        { handle: GIZMO_HANDLES.X, u: axes.y, v: axes.z, n: [axes.x.x, axes.x.y, axes.x.z], col: colX },
        { handle: GIZMO_HANDLES.Y, u: axes.x, v: axes.z, n: [axes.y.x, axes.y.y, axes.y.z], col: colY },
        { handle: GIZMO_HANDLES.Z, u: axes.x, v: axes.y, n: [axes.z.x, axes.z.y, axes.z.z], col: colZ },
      ];
      for (let r = 0; r < rings.length; r += 1) {
        const ring = rings[r];
        for (let i = 0; i < segs; i += 1) {
          const a0 = (i / segs) * Math.PI * 2;
          const a1 = ((i + 1) / segs) * Math.PI * 2;
          const pt = (a) => [
            center[0] + (ring.u.x * Math.cos(a) + ring.v.x * Math.sin(a)) * rad,
            center[1] + (ring.u.y * Math.cos(a) + ring.v.y * Math.sin(a)) * rad,
            center[2] + (ring.u.z * Math.cos(a) + ring.v.z * Math.sin(a)) * rad,
          ];
          pushGizmoLine(pt(a0), pt(a1), ring.col);
        }
        // 拖拽旋转时绘制半透明扇形角度指示
        if (activeGizmoDrag && activeGizmoDrag.handle === ring.handle && Math.abs(activeGizmoDrag.currentAngleDeg || 0) > 0.5) {
          const steps = Math.max(4, Math.min(24, Math.ceil(Math.abs(activeGizmoDrag.currentAngleDeg) / 8)));
          const totalRad = (activeGizmoDrag.currentAngleDeg * Math.PI) / 180;
          const startAng = activeGizmoDrag.startRingAngleRad || 0;
          for (let s = 0; s < steps; s += 1) {
            const a0 = startAng + (s / steps) * totalRad;
            const a1 = startAng + ((s + 1) / steps) * totalRad;
            const p0 = [
              center[0] + (ring.u.x * Math.cos(a0) + ring.v.x * Math.sin(a0)) * rad,
              center[1] + (ring.u.y * Math.cos(a0) + ring.v.y * Math.sin(a0)) * rad,
              center[2] + (ring.u.z * Math.cos(a0) + ring.v.z * Math.sin(a0)) * rad,
            ];
            const p1 = [
              center[0] + (ring.u.x * Math.cos(a1) + ring.v.x * Math.sin(a1)) * rad,
              center[1] + (ring.u.y * Math.cos(a1) + ring.v.y * Math.sin(a1)) * rad,
              center[2] + (ring.u.z * Math.cos(a1) + ring.v.z * Math.sin(a1)) * rad,
            ];
            pushGizmoTri(center, p0, p1, ring.n, [1.0, 0.94, 0.25, 0.38], true);
          }
        }
      }
      return;
    }

    // Scale：三色细杆 + 末端 3D 实心立方体 + 中心等比白盒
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
    const centerCol = activeHandle === GIZMO_HANDLES.UNIFORM ? highlightCol : [0.94, 0.96, 1.0, 1.0];
    pushGizmoBox(center, axes, 0.11 * gScale, centerCol);
  }

  /**
   * 渲染程序化废土武器/道具（支持砍刀、管钳、工作台与商业/回退双层叠画对比）。
   */
  function drawPrefabVisualGeometry(prefabDef, parentMat, isFallbackWire = false) {
    const v = prefabDef.visual || {};
    const localMat = mat4FromTRS(v.offset || [0, 0, 0], v.rotationDeg || [0, 0, 0], v.scale || [1, 1, 1]);
    const mat = mat4Mul(parentMat, localMat);
    const fbType = v.proceduralFallback?.shape || v.proceduralFallback?.type || 'box';
    const baseRgb = hexToRgb01(v.baseColorHex, [0.68, 0.72, 0.78]);
    const wireCol = [0.98, 0.72, 0.18, 0.92];

    if (fbType === 'scrap_machete') {
      // 握把（位于原点附近）+ 护手 + 锯齿厚钢板刀身（自然沿 +Y 伸出，用户可自由旋转至任意方向！）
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
    if (isFallbackWire) {
      pushWireBox(mat, sz, wireCol, [0, sz[1] * 0.5, 0]);
    } else {
      pushTransformedBox(mat, sz, [baseRgb[0], baseRgb[1], baseRgb[2], 1.0], 'solid', true);
    }
  }

  /**
   * 渲染程序化主角右手实时试握参考模型（前臂 + 手腕 + 手掌 + 握持手指，手心握持中心严格对齐 (0,0,0)）。
   */
  function drawRightHandGripReference(handPose) {
    const wristMat = mat4FromTRS(handPose.wristPosition, handPose.wristRotationDeg, [1, 1, 1]);
    const skinCol = [0.78, 0.62, 0.50, 0.96];
    const gloveCol = [0.24, 0.27, 0.31, 1.0];
    const sleeveCol = [0.36, 0.40, 0.34, 1.0];

    // 战术露指手套手掌（包绕原点握把）
    pushTransformedBox(mat4Mul(wristMat, mat4FromTRS([-0.03, 0.0, 0.05])), [0.095, 0.09, 0.085], gloveCol);
    // 弯曲握持的四指 + 拇指
    pushTransformedBox(mat4Mul(wristMat, mat4FromTRS([0.045, 0.0, 0.0])), [0.042, 0.085, 0.07], skinCol);
    pushTransformedBox(mat4Mul(wristMat, mat4FromTRS([0.025, 0.055, -0.02])), [0.07, 0.032, 0.038], skinCol);
    // 手腕与前臂（沿 +Z 后方延伸至角色右肘）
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
        pushTransformedBox(subMat, [size[0], Math.max(0.05, size[1] || 0.06), size[2] || size[1] || 2.0], [0.18, 0.62, 0.98, 0.35], 'alpha');
        pushWireBox(subMat, [size[0], Math.max(0.05, size[1] || 0.06), size[2] || size[1] || 2.0], [0.28, 0.78, 1.0, 0.95]);
      } else if (showCollider) {
        if (col.type === 'cylinder') {
          const r = col.radius || 0.5;
          const h = col.height || (col.maxY !== undefined && col.minY !== undefined ? col.maxY - col.minY : 1.5);
          const off = col.offset || [0, h * 0.5, 0];
          pushWireCylinder(mat, r, h, [0.22, 0.94, 0.52, 0.95], off);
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

  // =========================================================================
  // 交互输入状态（左键循环点选 + Gizmo 拖拽 + Alt轨道 / 中键平移 / 右键漫游）
  // =========================================================================
  const keysDown = new Set();
  let pointerMode = null; // 'orbit' | 'pan' | 'look' | 'gizmo'
  let lastPointerX = 0;
  let lastPointerY = 0;
  let lastPickPixel = { x: -999, y: -999 };
  let lastPickHits = [];
  let lastPickCycleIndex = 0;
  let gizmoStartTransform = null;
  let hoveredGizmoHandle = GIZMO_HANDLES.NONE;
  let activeGizmoDrag = null;
  let simTimeSeconds = 0;

  function getSelectedGizmoCenter(selected) {
    const bounds = computeObjectWorldBounds(selected);
    return [
      (bounds.min.x + bounds.max.x) * 0.5,
      (bounds.min.y + bounds.max.y) * 0.5,
      (bounds.min.z + bounds.max.z) * 0.5,
    ];
  }

  function pickCurrentGizmoAtClient(clientX, clientY) {
    const selected = getSelectedObject?.();
    const flags = getEditorFlags?.() || {};
    if (
      getActiveTab?.() !== 'scene' ||
      !selected ||
      selected.locked ||
      !flags.gizmoMode ||
      flags.gizmoMode === GIZMO_MODES.VIEW
    ) {
      return { hit: false, handle: GIZMO_HANDLES.NONE, label: '' };
    }
    const rect = canvas.getBoundingClientRect();
    const pose = getActiveCamera().getCameraPose();
    const center = getSelectedGizmoCenter(selected);
    return pickGizmoHandle({
      pointerPx: { x: clientX - rect.left, y: clientY - rect.top },
      viewportWidth: Math.max(1, rect.width),
      viewportHeight: Math.max(1, rect.height),
      cameraPose: pose,
      gizmoCenter: center,
      gizmoRotationDeg: selected.transform?.rotationDeg || [0, 0, 0],
      mode: flags.gizmoMode || GIZMO_MODES.TRANSLATE,
      space: flags.gizmoSpace || GIZMO_SPACES.WORLD,
      hitThresholdPx: 10,
    });
  }

  function computePickRay(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const ndcX = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const ndcY = 1 - ((clientY - rect.top) / Math.max(1, rect.height)) * 2;
    const pose = getActiveCamera().getCameraPose();
    const aspect = rect.width / Math.max(1, rect.height);
    const tanHalf = Math.tan((pose.fovDegrees * 0.5) * DEG_TO_RAD);

    const dx = pose.forward.x + pose.right.x * (ndcX * aspect * tanHalf) + pose.up.x * (ndcY * tanHalf);
    const dy = pose.forward.y + pose.right.y * (ndcX * aspect * tanHalf) + pose.up.y * (ndcY * tanHalf);
    const dz = pose.forward.z + pose.right.z * (ndcX * aspect * tanHalf) + pose.up.z * (ndcY * tanHalf);
    const len = Math.hypot(dx, dy, dz) || 1;
    return {
      origin: pose.position,
      dir: { x: dx / len, y: dy / len, z: dz / len },
    };
  }

  function handleLeftClickPick(clientX, clientY) {
    const tab = getActiveTab?.();
    if (tab === 'story') {
      const ctx = getStoryRenderContext?.();
      if (ctx?.pickModeActive) {
        const ray = computePickRay(clientX, clientY);
        if (Math.abs(ray.dir.y) > 1e-4) {
          const t = -ray.origin.y / ray.dir.y;
          if (t > 0 && t < 300) {
            const hitX = Number((ray.origin.x + ray.dir.x * t).toFixed(2));
            const hitZ = Number((ray.origin.z + ray.dir.z * t).toFixed(2));
            onStoryGroundPicked?.([hitX, 0, hitZ]);
          }
        }
      }
      return;
    }
    if (tab !== 'scene') return;
    const ray = computePickRay(clientX, clientY);
    const objects = (getSceneObjects?.() || []).filter((o) => o.visible !== false && !o.locked);
    const hits = [];
    for (let i = 0; i < objects.length; i += 1) {
      const obj = objects[i];
      const bounds = computeObjectWorldBounds(obj);
      const t = rayIntersectsAabb(ray.origin, ray.dir, bounds.min, bounds.max);
      if (t !== null) hits.push({ id: obj.id, dist: t });
    }
    hits.sort((a, b) => a.dist - b.dist);

    if (hits.length === 0) {
      onSelectObject?.(null);
      return;
    }

    // 同像素连续点击支持重叠物体循环切换选中
    const samePixel = Math.hypot(clientX - lastPickPixel.x, clientY - lastPickPixel.y) <= 4;
    const sameList =
      samePixel &&
      hits.length === lastPickHits.length &&
      hits.every((h, idx) => h.id === lastPickHits[idx]?.id);

    if (sameList) {
      lastPickCycleIndex = (lastPickCycleIndex + 1) % hits.length;
    } else {
      lastPickPixel = { x: clientX, y: clientY };
      lastPickHits = hits;
      lastPickCycleIndex = 0;
    }

    onSelectObject?.(hits[lastPickCycleIndex].id);
  }

  function onPointerDown(e) {
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    const flags = getEditorFlags?.() || {};

    if (e.button === 1 || (e.altKey && e.button === 1)) {
      pointerMode = 'pan';
      e.preventDefault();
      return;
    }
    if (e.button === 2) {
      pointerMode = 'look';
      e.preventDefault();
      return;
    }
    if (e.button === 0 && e.altKey) {
      pointerMode = 'orbit';
      e.preventDefault();
      return;
    }
    if (e.button === 0) {
      const selected = getSelectedObject?.();
      if (
        getActiveTab?.() === 'scene' &&
        selected &&
        !selected.locked &&
        flags.gizmoMode &&
        flags.gizmoMode !== GIZMO_MODES.VIEW
      ) {
        // Phase H1：左键直接命中 Gizmo 轴柄/双轴片/圆环即启动 1:1 真实 3D 拖拽（无需按住 Shift！）
        const pick = pickCurrentGizmoAtClient(e.clientX, e.clientY);
        if (pick.hit) {
          const mode = flags.gizmoMode || GIZMO_MODES.TRANSLATE;
          const space = flags.gizmoSpace || GIZMO_SPACES.WORLD;
          const gizmoOrigin = getSelectedGizmoCenter(selected);
          const pose = getActiveCamera().getCameraPose();
          const ray = computePickRay(e.clientX, e.clientY);
          const axes = computeGizmoAxesWorld(selected.transform?.rotationDeg || [0, 0, 0], space);

          pointerMode = 'gizmo';
          gizmoStartTransform = structuredClone(selected.transform);
          hoveredGizmoHandle = pick.handle;
          activeGizmoDrag = {
            handle: pick.handle,
            label: pick.label,
            mode,
            space,
            gizmoOrigin,
            axisVec: pick.axisVec,
            planeNormal: pick.planeNormal,
            startScalar: 0,
            startPlaneOffset: { x: 0, y: 0, z: 0 },
            startClientX: e.clientX,
            currentAngleDeg: 0,
            startRingAngleRad: 0,
          };

          if (mode === GIZMO_MODES.TRANSLATE || mode === GIZMO_MODES.SCALE) {
            if (pick.planeNormal && (pick.handle === GIZMO_HANDLES.XY || pick.handle === GIZMO_HANDLES.XZ || pick.handle === GIZMO_HANDLES.YZ)) {
              const pHit = projectRayOntoGizmoPlane({ ray, gizmoOrigin, planeNormal: pick.planeNormal });
              if (pHit.hit) activeGizmoDrag.startPlaneOffset = pHit.offset;
            } else if (pick.axisVec) {
              const aHit = projectRayOntoGizmoAxis({ ray, gizmoOrigin, axisDir: pick.axisVec, cameraForward: pose.forward });
              if (aHit.hit) activeGizmoDrag.startScalar = aHit.scalarDistance;
            }
          } else if (mode === GIZMO_MODES.ROTATE && pick.planeNormal) {
            const pHit = projectRayOntoGizmoPlane({ ray, gizmoOrigin, planeNormal: pick.planeNormal });
            if (pHit.hit) {
              activeGizmoDrag.startPlaneOffset = pHit.offset;
              const u = pick.handle === GIZMO_HANDLES.X ? axes.y : axes.x;
              const v = pick.handle === GIZMO_HANDLES.Z ? axes.y : axes.z;
              const pu = pHit.offset.x * u.x + pHit.offset.y * u.y + pHit.offset.z * u.z;
              const pv = pHit.offset.x * v.x + pHit.offset.y * v.y + pHit.offset.z * v.z;
              activeGizmoDrag.startRingAngleRad = Math.atan2(pv, pu);
            }
          }

          canvas.style.cursor = 'grabbing';
          onBeginGizmoDrag?.(selected.id, mode, pick.handle);
          e.preventDefault();
          return;
        }
      }
      handleLeftClickPick(e.clientX, e.clientY);
    }
  }

  function onPointerMove(e) {
    if (!pointerMode) {
      // 悬停轴柄自动亮黄高亮并切换指针样式
      const pick = pickCurrentGizmoAtClient(e.clientX, e.clientY);
      hoveredGizmoHandle = pick.hit ? pick.handle : GIZMO_HANDLES.NONE;
      canvas.style.cursor = pick.hit ? 'pointer' : '';
      return;
    }
    const dx = e.clientX - lastPointerX;
    const dy = e.clientY - lastPointerY;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;

    const cam = getActiveCamera();
    if (pointerMode === 'orbit') {
      cam.orbitByDelta(dx, dy);
    } else if (pointerMode === 'pan') {
      cam.panByDelta(dx, dy);
    } else if (pointerMode === 'look') {
      cam.lookAroundByDelta(dx, dy);
    } else if (pointerMode === 'gizmo' && gizmoStartTransform && activeGizmoDrag) {
      const flags = getEditorFlags?.() || {};
      const snap = Boolean(e.ctrlKey || flags.snapEnabled);
      const pose = cam.getCameraPose();
      const ray = computePickRay(e.clientX, e.clientY);
      const drag = activeGizmoDrag;

      let nextTransform = null;
      if (drag.mode === GIZMO_MODES.TRANSLATE) {
        if (drag.planeNormal && (drag.handle === GIZMO_HANDLES.XY || drag.handle === GIZMO_HANDLES.XZ || drag.handle === GIZMO_HANDLES.YZ)) {
          const pHit = projectRayOntoGizmoPlane({ ray, gizmoOrigin: drag.gizmoOrigin, planeNormal: drag.planeNormal });
          if (pHit.hit) {
            const planeOffset = {
              x: pHit.offset.x - drag.startPlaneOffset.x,
              y: pHit.offset.y - drag.startPlaneOffset.y,
              z: pHit.offset.z - drag.startPlaneOffset.z,
            };
            nextTransform = applyGizmoAxisDragDelta({
              startTransform: gizmoStartTransform,
              mode: GIZMO_MODES.TRANSLATE,
              handle: drag.handle,
              planeOffset,
              space: drag.space,
              snapEnabled: snap,
            });
          }
        } else if (drag.axisVec) {
          const aHit = projectRayOntoGizmoAxis({ ray, gizmoOrigin: drag.gizmoOrigin, axisDir: drag.axisVec, cameraForward: pose.forward });
          if (aHit.hit) {
            const deltaMeters = aHit.scalarDistance - drag.startScalar;
            nextTransform = applyGizmoAxisDragDelta({
              startTransform: gizmoStartTransform,
              mode: GIZMO_MODES.TRANSLATE,
              handle: drag.handle,
              delta: deltaMeters,
              space: drag.space,
              snapEnabled: snap,
            });
          }
        }
      } else if (drag.mode === GIZMO_MODES.ROTATE && drag.planeNormal) {
        const pHit = projectRayOntoGizmoPlane({ ray, gizmoOrigin: drag.gizmoOrigin, planeNormal: drag.planeNormal });
        if (pHit.hit) {
          const angleDeg = computeSignedAngleDegreesOnPlane(drag.startPlaneOffset, pHit.offset, drag.planeNormal);
          drag.currentAngleDeg = angleDeg;
          nextTransform = applyGizmoAxisDragDelta({
            startTransform: gizmoStartTransform,
            mode: GIZMO_MODES.ROTATE,
            handle: drag.handle,
            delta: angleDeg,
            space: drag.space,
            snapEnabled: snap,
          });
        }
      } else if (drag.mode === GIZMO_MODES.SCALE) {
        let deltaScale = (e.clientX - drag.startClientX) * 0.01;
        if (drag.axisVec) {
          const aHit = projectRayOntoGizmoAxis({ ray, gizmoOrigin: drag.gizmoOrigin, axisDir: drag.axisVec, cameraForward: pose.forward });
          if (aHit.hit) deltaScale = aHit.scalarDistance - drag.startScalar;
        }
        nextTransform = applyGizmoAxisDragDelta({
          startTransform: gizmoStartTransform,
          mode: GIZMO_MODES.SCALE,
          handle: drag.handle,
          delta: deltaScale,
          space: drag.space,
          snapEnabled: snap,
        });
      }

      if (nextTransform) {
        onUpdateGizmoTransform?.(nextTransform);
      }
    }
  }

  function onPointerUp() {
    if (pointerMode === 'gizmo') {
      onCommitGizmoDrag?.();
      gizmoStartTransform = null;
      activeGizmoDrag = null;
      canvas.style.cursor = hoveredGizmoHandle !== GIZMO_HANDLES.NONE ? 'pointer' : '';
    }
    pointerMode = null;
  }

  function onWheel(e) {
    e.preventDefault();
    getActiveCamera().zoomByWheel(e.deltaY);
  }

  function onContextMenu(e) {
    e.preventDefault();
  }

  function onKeyDown(e) {
    keysDown.add(e.code);
  }

  function onKeyUp(e) {
    keysDown.delete(e.code);
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);

  function focusSelected(immediate = false) {
    const tab = getActiveTab?.() || 'scene';
    const aspect = canvas.width / Math.max(1, canvas.height);
    if (tab === 'prefab') {
      return prefabCamera.focusOnBounds({ x: -0.42, y: -0.22, z: -0.42 }, { x: 0.42, y: 0.62, z: 0.42 }, {
        aspect,
        immediate,
      });
    }
    if (tab === 'story') {
      return storyCamera.focusOnBounds({ x: -10.5, y: 0, z: -4.5 }, { x: 8.5, y: 2.6, z: 4.5 }, {
        aspect,
        immediate,
      });
    }
    const sel = getSelectedObject?.();
    if (!sel) {
      return sceneCamera.focusOnBounds({ x: -5, y: 0, z: -4.5 }, { x: 4.5, y: 3.2, z: 4.5 }, { aspect, immediate });
    }
    const bounds = computeObjectWorldBounds(sel);
    return sceneCamera.focusOnBounds(bounds.min, bounds.max, { aspect, immediate });
  }

  function stepAndRender(deltaSeconds) {
    simTimeSeconds += deltaSeconds;
    const cam = getActiveCamera();
    if (pointerMode === 'look') {
      const forward = (keysDown.has('KeyW') ? 1 : 0) - (keysDown.has('KeyS') ? 1 : 0);
      const right = (keysDown.has('KeyD') ? 1 : 0) - (keysDown.has('KeyA') ? 1 : 0);
      const up = (keysDown.has('KeyE') ? 1 : 0) - (keysDown.has('KeyQ') ? 1 : 0);
      if (forward || right || up) {
        cam.flyMove({ forward, right, up, sprint: keysDown.has('ShiftLeft') || keysDown.has('ShiftRight') }, deltaSeconds);
      }
    }
    const pose = cam.step(deltaSeconds);

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(2, Math.floor(rect.width * dpr));
    const h = Math.max(2, Math.floor(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    const tab = getActiveTab?.() || 'scene';
    const flags = getEditorFlags?.() || {};
    if (tab === 'prefab') {
      gl.clearColor(0.06, 0.08, 0.11, 1.0);
    } else {
      gl.clearColor(0.075, 0.09, 0.115, 1.0);
    }
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    solidVerts = 0;
    alphaVerts = 0;
    lineVerts = 0;
    gizmoSolidVerts = 0;
    gizmoAlphaVerts = 0;
    gizmoLineVerts = 0;

    if (tab === 'prefab') {
      // Prefab 独立隔离网格舞台（1m 标尺 + Three.js 三轴导轨 + 主角右手试握 + 商资/回退叠层）
      drawGridFloor(4, 0.5, 2);
      const stage = getPrefabStageState?.();
      if (stage) {
        const preview = stage.getPreviewOptions();
        const def = stage.getDefinition();
        if (preview.showAxisGuide) {
          drawStandardThreeAxesGuide([0, 0.004, 0], 1.35);
        }
        let weaponParentMat = mat4Identity();
        if (preview.showRightHandPreview) {
          const handPose = computeRightHandPreviewPose(preview.rightHandPose, simTimeSeconds);
          weaponParentMat = drawRightHandGripReference(handPose);
        }
        drawPrefabVisualGeometry(def, weaponParentMat, false);
        if (preview.showFallbackOverlay) {
          drawPrefabVisualGeometry(def, weaponParentMat, true);
        }
        const prefabLocalMat = mat4FromTRS(
          def.visual?.offset || [0, 0, 0],
          def.visual?.rotationDeg || [0, 0, 0],
          def.visual?.scale || [1, 1, 1]
        );
        renderCollidersForObject(
          mat4Mul(weaponParentMat, prefabLocalMat),
          def.colliders,
          preview.showColliderWireframes,
          true
        );
      }
    } else if (tab === 'story') {
      // Story 3D 实时试演舞台：网格 + 东村口障碍墙 + B04 诊所 + 命名锚点 + 实时 A* 绿色轨迹 + 4 角色走位
      drawGridFloor(14, 1, 5);
      drawStandardThreeAxesGuide([0, 0.015, 0], 1.6);
      const storyCtx = getStoryRenderContext?.();
      if (storyCtx) {
        const obstacles = storyCtx.obstacles || [];
        for (let i = 0; i < obstacles.length; i += 1) {
          const obs = obstacles[i];
          const mat = mat4FromTRS(obs.center, [0, 0, 0], [1, 1, 1]);
          const rgb = hexToRgb01(obs.colorHex, [0.35, 0.4, 0.48]);
          pushTransformedBox(mat, obs.size, [rgb[0], rgb[1], rgb[2], 1.0]);
          pushWireBox(mat, obs.size, [0.22, 0.94, 0.52, 0.85]);
        }

        const anchors = storyCtx.anchors || {};
        for (const pos of Object.values(anchors)) {
          if (!Array.isArray(pos) || pos.length < 3) continue;
          const m = mat4FromTRS([pos[0], 0.06, pos[2]], [0, 0, 0], [1, 1, 1]);
          pushTransformedBox(m, [0.42, 0.12, 0.42], [0.22, 0.74, 0.97, 0.88]);
          pushLine([pos[0], 0.12, pos[2]], [pos[0], 1.15, pos[2]], [0.22, 0.82, 0.98, 0.95]);
        }

        if (Array.isArray(storyCtx.highlightedTargetPoint) && storyCtx.highlightedTargetPoint.length >= 3) {
          const tp = storyCtx.highlightedTargetPoint;
          pushWireCylinder(mat4Identity(), 0.55, 0.18, [0.98, 0.72, 0.16, 1.0], [tp[0], 0.12, tp[2]]);
          pushLine([tp[0], 0.05, tp[2]], [tp[0], 1.45, tp[2]], [0.98, 0.78, 0.18, 1.0]);
        }

        const paths = storyCtx.activePaths || [];
        for (let p = 0; p < paths.length; p += 1) {
          const pts = paths[p].points || [];
          const col = paths[p].isFollow ? [0.38, 0.82, 0.98, 0.95] : [0.20, 0.96, 0.56, 1.0];
          for (let k = 0; k < pts.length - 1; k += 1) {
            pushLine([pts[k].x, 0.18, pts[k].z], [pts[k + 1].x, 0.18, pts[k + 1].z], col);
          }
        }

        const actors = storyCtx.actors || {};
        const speakingActorIds = new Set(storyCtx.speakingActorIds || []);
        for (const actor of Object.values(actors)) {
          if (!actor?.position) continue;
          const pos = actor.position;
          const yawDeg = ((actor.yawRadians || 0) * 180) / Math.PI;
          const rgb = hexToRgb01(actor.colorHex, [0.85, 0.85, 0.85]);
          const mat = mat4FromTRS([pos.x, pos.y, pos.z], [0, yawDeg, 0], [1, 1, 1]);
          pushTransformedBox(mat, [0.58, 1.68, 0.44], [rgb[0], rgb[1], rgb[2], 1.0], 'solid', true);
          const fx = pos.x + Math.sin(actor.yawRadians || 0) * 0.95;
          const fz = pos.z + Math.cos(actor.yawRadians || 0) * 0.95;
          pushLine([pos.x, 1.1, pos.z], [fx, 1.1, fz], [1.0, 1.0, 1.0, 0.92]);
          if (speakingActorIds.has(actor.id)) {
            pushWireCylinder(mat4Identity(), 0.72, 0.12, [0.99, 0.86, 0.22, 1.0], [pos.x, 0.12, pos.z]);
          }
        }
      }
    } else {
      // Scene 场景编辑器视图
      drawGridFloor(14, 1, 5);
      drawStandardThreeAxesGuide([0, 0.01, 0], 1.8);

      const objects = getSceneObjects?.() || [];
      const selected = getSelectedObject?.();
      for (let i = 0; i < objects.length; i += 1) {
        const obj = objects[i];
        if (obj.visible === false) continue;
        const t = obj.transform || { position: [0, 0, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1] };
        const mat = mat4FromTRS(t.position, t.rotationDeg, t.scale);
        const rgb = hexToRgb01(obj.material?.baseColorHex, [0.5, 0.55, 0.62]);
        const sz = obj.size || [1, 1, 1];
        pushTransformedBox(mat, sz, [rgb[0], rgb[1], rgb[2], 1.0], 'solid', Boolean(obj.pivotBottom));

        if (selected && selected.id === obj.id) {
          const yOff = obj.pivotBottom ? sz[1] * 0.5 : 0;
          pushWireBox(mat, [sz[0] + 0.08, sz[1] + 0.08, sz[2] + 0.08], [0.99, 0.84, 0.2, 1.0], [0, yOff, 0]);
          const bounds = computeObjectWorldBounds(obj);
          const center = [
            (bounds.min.x + bounds.max.x) * 0.5,
            (bounds.min.y + bounds.max.y) * 0.5,
            (bounds.min.z + bounds.max.z) * 0.5,
          ];
          drawGizmo(center, flags.gizmoMode || GIZMO_MODES.TRANSLATE, t.rotationDeg, flags.gizmoSpace || GIZMO_SPACES.WORLD, pose);
        }

        renderCollidersForObject(mat, obj.colliders, flags.showColliderOverlay !== false, flags.showWalkableOverlay !== false);
      }
    }

    const proj = mat4Perspective(pose.fovDegrees * DEG_TO_RAD, canvas.width / Math.max(1, canvas.height), 0.05, 250);
    const view = mat4LookAt(pose.position, pose.target);
    const viewProj = mat4Mul(proj, view);

    gl.useProgram(program);
    gl.uniformMatrix4fv(uViewProjLoc, false, viewProj);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);

    // 1. 不透明实体网格
    if (solidVerts > 0) {
      gl.uniform1f(uUnlitLoc, 0.0);
      gl.depthMask(true);
      gl.bufferData(gl.ARRAY_BUFFER, solidBuf.subarray(0, solidVerts * 10), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, solidVerts);
    }

    // 2. 半透明绿框 Collider 与蓝面 WalkableSurface 填充
    if (alphaVerts > 0) {
      gl.uniform1f(uUnlitLoc, 1.0);
      gl.depthMask(false);
      gl.bufferData(gl.ARRAY_BUFFER, alphaBuf.subarray(0, alphaVerts * 10), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, alphaVerts);
      gl.depthMask(true);
    }

    // 3. 网格/三轴导轨/Collider 线框
    if (lineVerts > 0) {
      gl.uniform1f(uUnlitLoc, 1.0);
      gl.bufferData(gl.ARRAY_BUFFER, lineBuf.subarray(0, lineVerts * 10), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.LINES, 0, lineVerts);
    }

    // 4. Phase H1 置顶 Gizmo Pass：清深度缓冲确保 3D 圆锥箭头/圆环/方块永不被建筑遮挡
    if (gizmoSolidVerts > 0 || gizmoAlphaVerts > 0 || gizmoLineVerts > 0) {
      gl.clear(gl.DEPTH_BUFFER_BIT);
      if (gizmoLineVerts > 0) {
        gl.uniform1f(uUnlitLoc, 1.0);
        gl.depthMask(true);
        gl.bufferData(gl.ARRAY_BUFFER, gizmoLineBuf.subarray(0, gizmoLineVerts * 10), gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.LINES, 0, gizmoLineVerts);
      }
      if (gizmoSolidVerts > 0) {
        gl.uniform1f(uUnlitLoc, 0.0);
        gl.depthMask(true);
        gl.bufferData(gl.ARRAY_BUFFER, gizmoSolidBuf.subarray(0, gizmoSolidVerts * 10), gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.TRIANGLES, 0, gizmoSolidVerts);
      }
      if (gizmoAlphaVerts > 0) {
        gl.uniform1f(uUnlitLoc, 1.0);
        gl.depthMask(false);
        gl.bufferData(gl.ARRAY_BUFFER, gizmoAlphaBuf.subarray(0, gizmoAlphaVerts * 10), gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.TRIANGLES, 0, gizmoAlphaVerts);
        gl.depthMask(true);
      }
    }

    gl.bindVertexArray(null);
  }

  function dispose() {
    canvas.removeEventListener('pointerdown', onPointerDown);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('wheel', onWheel);
    canvas.removeEventListener('contextmenu', onContextMenu);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    gl.deleteBuffer(vbo);
    gl.deleteVertexArray(vao);
    gl.deleteProgram(program);
  }

  return {
    sceneCamera,
    prefabCamera,
    storyCamera,
    focusSelected,
    stepAndRender,
    getHoveredGizmoHandle: () => hoveredGizmoHandle,
    getActiveGizmoDrag: () => activeGizmoDrag,
    dispose,
  };
}
