// ViewportWebGl2Backend.js — FTEditor 3D 视口 WebGL2 GPU 资源执行单元（SPEC-ENG-KISS-001 铁律四：init/execute/resize/dispose）。

const VIEWPORT_VERT_SRC = `#version 300 es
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

const VIEWPORT_FRAG_SRC = `#version 300 es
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

/**
 * 创建内置零依赖 WebGL2 渲染后端资源执行单元（生命周期由 FtEditorViewportController 统一托管）。
 */
export function createViewportWebGl2Backend(canvas) {
  const gl = canvas ? canvas.getContext('webgl2', { antialias: true, preserveDrawingBuffer: true }) : null;
  if (!gl) {
    throw new Error('FtEditorViewportController 需要支持 WebGL2 的 canvas');
  }

  function compileShader(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(sh) || 'shader compile error');
    }
    return sh;
  }

  const vs = compileShader(gl.VERTEX_SHADER, VIEWPORT_VERT_SRC);
  const fs = compileShader(gl.FRAGMENT_SHADER, VIEWPORT_FRAG_SRC);
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) || 'program link error');
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);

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

  function resizeAndClear(width, height, isPrefabTab) {
    const w = Math.max(2, Math.floor(width));
    const h = Math.max(2, Math.floor(height));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    if (isPrefabTab) gl.clearColor(0.06, 0.08, 0.11, 1.0);
    else gl.clearColor(0.075, 0.09, 0.115, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  }

  function execute(viewProj, batchState) {
    gl.useProgram(program);
    gl.uniformMatrix4fv(uViewProjLoc, false, viewProj);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);

    if (batchState.solidVerts > 0) {
      gl.uniform1f(uUnlitLoc, 0.0);
      gl.depthMask(true);
      gl.bufferData(gl.ARRAY_BUFFER, batchState.solidBuf.subarray(0, batchState.solidVerts * 10), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, batchState.solidVerts);
    }

    if (batchState.alphaVerts > 0) {
      gl.uniform1f(uUnlitLoc, 1.0);
      gl.depthMask(false);
      gl.bufferData(gl.ARRAY_BUFFER, batchState.alphaBuf.subarray(0, batchState.alphaVerts * 10), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, batchState.alphaVerts);
      gl.depthMask(true);
    }

    if (batchState.lineVerts > 0) {
      gl.uniform1f(uUnlitLoc, 1.0);
      gl.bufferData(gl.ARRAY_BUFFER, batchState.lineBuf.subarray(0, batchState.lineVerts * 10), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.LINES, 0, batchState.lineVerts);
    }

    // 置顶 Gizmo Pass：清深度缓冲确保 3D 圆锥箭头/圆环/方块永不被建筑遮挡
    if (batchState.gizmoSolidVerts > 0 || batchState.gizmoAlphaVerts > 0 || batchState.gizmoLineVerts > 0) {
      gl.clear(gl.DEPTH_BUFFER_BIT);
      if (batchState.gizmoLineVerts > 0) {
        gl.uniform1f(uUnlitLoc, 1.0);
        gl.depthMask(true);
        gl.bufferData(gl.ARRAY_BUFFER, batchState.gizmoLineBuf.subarray(0, batchState.gizmoLineVerts * 10), gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.LINES, 0, batchState.gizmoLineVerts);
      }
      if (batchState.gizmoSolidVerts > 0) {
        gl.uniform1f(uUnlitLoc, 0.0);
        gl.depthMask(true);
        gl.bufferData(gl.ARRAY_BUFFER, batchState.gizmoSolidBuf.subarray(0, batchState.gizmoSolidVerts * 10), gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.TRIANGLES, 0, batchState.gizmoSolidVerts);
      }
      if (batchState.gizmoAlphaVerts > 0) {
        gl.uniform1f(uUnlitLoc, 1.0);
        gl.depthMask(false);
        gl.bufferData(gl.ARRAY_BUFFER, batchState.gizmoAlphaBuf.subarray(0, batchState.gizmoAlphaVerts * 10), gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.TRIANGLES, 0, batchState.gizmoAlphaVerts);
        gl.depthMask(true);
      }
    }

    gl.bindVertexArray(null);
  }

  function dispose() {
    gl.deleteBuffer(vbo);
    gl.deleteVertexArray(vao);
    gl.deleteProgram(program);
  }

  return {
    resizeAndClear,
    execute,
    dispose,
  };
}
