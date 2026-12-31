// SceneXRayViewModeController.js — L2 全局 X-Ray 透视渲染模式控制器（FTEngine v0.7.6.0 · <=240L）。
// 对标 UE Nanite & webgpu-virtual-mesh X-Ray 调试透视镜，支持任意 Three.js 场景一键无损切换：
//   - lit      : 正常 PBR 渲染
//   - meshlet  : Nanite 风格按簇 ID / gl_InstanceID / 网格 ID 马赛克分色
//   - lod      : 按 LOD 档位染色（LOD0 绿 / LOD1 黄 / LOD2 红）
//   - earlyz   : 硬件 Early-Z 覆盖审计（绿 = 0 discard 纯不透明；红 = 含 discard 裁剪/Dither 变体）
//   - normals  : 世界法线 RGB 视图
//   - wireframe: 几何线框密度视图

import {
  resolveRenderingBackend,
  makeBackendShaderMaterial,
  makeBackendVec3,
} from '../../backend-adapter/index.js';

export const XRAY_VIEW_MODES = Object.freeze({
  LIT: 'lit',
  MESHLET: 'meshlet',
  LOD: 'lod',
  EARLY_Z: 'earlyz',
  NORMALS: 'normals',
  WIREFRAME: 'wireframe',
});

export const XRAY_VIEW_MODE_LIST = Object.freeze(Object.values(XRAY_VIEW_MODES));

export const THREE_GLSL3_XRAY_DEBUG_VERT = /* glsl */ `
precision highp float;
precision highp int;
uniform int uXRayObjectId;
out vec3 vWorldNormal;
flat out int vClusterId;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  vClusterId = uXRayObjectId + (gl_VertexID / 96);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const THREE_GLSL3_XRAY_INSTANCED_VERT = /* glsl */ `
precision highp float;
precision highp int;
#ifndef USE_INSTANCING
in mat4 instanceMatrix;
#endif
uniform int uXRayObjectId;
out vec3 vWorldNormal;
flat out int vClusterId;
void main() {
  mat4 wm = modelMatrix * instanceMatrix;
  vec4 wp = wm * vec4(position, 1.0);
  vWorldNormal = normalize(mat3(wm) * normal);
  // 视锥裁剪每帧会重排压缩实例槽位，采用世界原点毫米级量化坐标 + uXRayObjectId 无符号哈希，保证零闪烁。
  uvec3 qPos = uvec3(ivec3(round(wm[3].xyz * 100.0)));
  uint stableKey = (uint(uXRayObjectId) * 2654435761u)
    ^ (qPos.x * 73856093u)
    ^ (qPos.y * 19349663u)
    ^ (qPos.z * 83492791u);
  vClusterId = int(stableKey);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const THREE_GLSL3_XRAY_NANITE_VERT = /* glsl */ `
precision highp float;
precision highp int;
#ifndef USE_INSTANCING
in mat4 instanceMatrix;
#endif
in float aClusterId;
uniform int uXRayObjectId;
out vec3 vWorldNormal;
flat out int vClusterId;
void main() {
  mat4 wm = modelMatrix * instanceMatrix;
  vec4 wp = wm * vec4(position, 1.0);
  vWorldNormal = normalize(mat3(wm) * normal);
  uvec3 qPos = uvec3(ivec3(round(wm[3].xyz * 100.0)));
  uint cid = uint(max(aClusterId, 1.0));
  uint stableKey = (cid * 2654435761u) ^ (uint(uXRayObjectId) * 97u)
    ^ (qPos.x * 73856093u) ^ (qPos.y * 19349663u) ^ (qPos.z * 83492791u);
  vClusterId = int(stableKey);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const THREE_GLSL3_XRAY_DEBUG_FRAG = /* glsl */ `
precision highp float;
precision highp int;
uniform int uXRayMode;     // 1=meshlet, 2=lod, 3=earlyz, 4=normals
uniform vec3 uXRayTint;    // lod/earlyz 语义基准色
in vec3 vWorldNormal;
flat in int vClusterId;
out vec4 fragColor;

vec3 ftHashClusterRgb(int id) {
  uint h = uint(id) * 747796405u + 2891336453u;
  h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
  h = (h >> 22u) ^ h;
  return mix(vec3(0.22), vec3(0.96), vec3(float((h >> 16u) & 255u), float((h >> 8u) & 255u), float(h & 255u)) / 255.0);
}

void main() {
  vec3 n = normalize(vWorldNormal);
  if (!gl_FrontFacing) n = -n;
  float ndl = 0.35 + 0.65 * max(dot(n, normalize(vec3(0.55, 0.85, 0.42))), 0.0);
  if (uXRayMode == 4) {
    fragColor = vec4(n * 0.5 + 0.5, 1.0);
    return;
  }
  vec3 baseCol = uXRayMode == 1 ? ftHashClusterRgb(vClusterId) : uXRayTint;
  fragColor = vec4(baseCol * ndl, 1.0);
}
`;

export const THREE_GLSL3_XRAY_INSTANCED_FRAG = THREE_GLSL3_XRAY_DEBUG_FRAG;
export const THREE_GLSL3_XRAY_NANITE_FRAG = THREE_GLSL3_XRAY_DEBUG_FRAG;

export function normalizeXRayViewMode(mode) {
  const m = String(mode || 'lit').trim().toLowerCase();
  if (m === 'cluster' || m === 'clusters' || m === 'nanite') return XRAY_VIEW_MODES.MESHLET;
  if (m === 'early_z' || m === 'discard') return XRAY_VIEW_MODES.EARLY_Z;
  if (m === 'normal') return XRAY_VIEW_MODES.NORMALS;
  if (m === 'wire') return XRAY_VIEW_MODES.WIREFRAME;
  return XRAY_VIEW_MODE_LIST.includes(m) ? m : XRAY_VIEW_MODES.LIT;
}

function inferLodTint(obj) {
  const lod = Number(obj?.userData?.ftLodTier);
  const name = String(obj?.name || '');
  const tier = Number.isFinite(lod) ? lod : /LOD2/i.test(name) ? 2 : /LOD1/i.test(name) ? 1 : 0;
  if (tier <= 0) return [0.22, 0.88, 0.48]; // LOD0 绿
  if (tier === 1) return [0.96, 0.78, 0.16]; // LOD1 黄（兼容 FT-Instance 3 档直观黄）
  if (tier === 2) return [0.96, 0.30, 0.32]; // LOD2 红（兼容 FT-Instance 3 档直观红）
  if (tier === 3) return [0.20, 0.83, 0.92]; // LOD3 青（FT-Nanite 连续微 LOD）
  if (tier === 4) return [0.98, 0.45, 0.09]; // LOD4 橙
  return [0.66, 0.33, 0.97];                 // LOD5+ 紫（最远根簇）
}

function inferEarlyZTint(origMat) {
  const hasDiscard = Boolean(
    origMat?.userData?.ftPbrHasDiscard ||
    origMat?.userData?.ftPbrAlphaMode === 'alpha_cutout_dither' ||
    (origMat?.alphaTest && origMat.alphaTest > 0) ||
    origMat?.transparent
  );
  return hasDiscard ? [0.96, 0.25, 0.32] : [0.18, 0.86, 0.48]; // 红=含discard/透明, 绿=0-discard纯Early-Z
}

/** 创建全局 X-Ray 透视控制器（无损记录/还原场景材质，4 轮 +0/+0，可直连 r.ViewMode 与 FTEditor）。 */
export function createSceneXRayViewModeController({ THREE = null, backendAdapter = null, scene = null, onModeChange = null } = {}) {
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  let activeMode = XRAY_VIEW_MODES.LIT;
  let boundScene = scene;
  const savedOriginals = new WeakMap();
  const trackedObjects = new Set();
  const createdDebugMats = [];
  let disposed = false;

  function makeDebugMat(isInstanced, hasClusterAttr, modeInt, tintRgb, objectId) {
    const vShader = isInstanced
      ? (hasClusterAttr ? THREE_GLSL3_XRAY_NANITE_VERT : THREE_GLSL3_XRAY_INSTANCED_VERT)
      : THREE_GLSL3_XRAY_DEBUG_VERT;
    const mat = makeBackendShaderMaterial(backendCtx, {
      glsl3: true,
      vertexShader: vShader,
      fragmentShader: THREE_GLSL3_XRAY_DEBUG_FRAG,
      uniforms: {
        uXRayMode: { value: modeInt },
        uXRayObjectId: { value: objectId },
        uXRayTint: { value: makeBackendVec3(backendCtx, tintRgb[0], tintRgb[1], tintRgb[2]) },
      },
      side: 'double',
    });
    if (!mat) {
      return { isXRayDebugMat: true, isInstanced, hasClusterAttr, modeInt, tintRgb, objectId, dispose() {} };
    }
    mat.userData = { ftXRayDebugMaterial: true };
    createdDebugMats.push(mat);
    return mat;
  }

  function clearDebugMaterials() {
    for (let i = 0; i < createdDebugMats.length; i += 1) createdDebugMats[i]?.dispose?.();
    createdDebugMats.length = 0;
  }

  function restoreScene() {
    for (const obj of trackedObjects) {
      const saved = savedOriginals.get(obj);
      if (!saved) continue;
      if (saved.material !== undefined) obj.material = saved.material;
      if (saved.wireframe !== undefined && obj.material && 'wireframe' in obj.material) {
        obj.material.wireframe = saved.wireframe;
      }
      savedOriginals.delete(obj);
    }
    trackedObjects.clear();
    clearDebugMaterials();
  }

  function applyToScene(targetScene = boundScene) {
    if (disposed || !targetScene || typeof targetScene.traverse !== 'function') return { mode: activeMode, affectedCount: 0 };
    boundScene = targetScene;
    restoreScene();
    if (activeMode === XRAY_VIEW_MODES.LIT) return { mode: activeMode, affectedCount: 0 };

    let affectedCount = 0;
    let objSeq = 1;
    const modeInt =
      activeMode === XRAY_VIEW_MODES.MESHLET ? 1
        : activeMode === XRAY_VIEW_MODES.LOD ? 2
          : activeMode === XRAY_VIEW_MODES.EARLY_Z ? 3
            : activeMode === XRAY_VIEW_MODES.NORMALS ? 4 : 0;

    targetScene.traverse((obj) => {
      if (!obj || (!obj.isMesh && !obj.isInstancedMesh && !obj.material) || obj.userData?.ftEditorHelper || obj.userData?.ftPsoWarmupGroup) return;
      const origMat = obj.material;
      if (!origMat || Array.isArray(origMat)) return;

      if (activeMode === XRAY_VIEW_MODES.WIREFRAME) {
        savedOriginals.set(obj, { wireframe: Boolean(origMat.wireframe) });
        trackedObjects.add(obj);
        if ('wireframe' in origMat) origMat.wireframe = true;
        affectedCount += 1;
        return;
      }

      const tint = activeMode === XRAY_VIEW_MODES.LOD ? inferLodTint(obj)
        : activeMode === XRAY_VIEW_MODES.EARLY_Z ? inferEarlyZTint(origMat) : [1, 1, 1];
      savedOriginals.set(obj, { material: origMat });
      trackedObjects.add(obj);
      // 同一对象的 LOD0/LOD1/LOD2 桶共享同一 objectId（跨 LOD 滞回切换也不变色），而独立 Meshlet 簇保留各自 clusterId 分色
      const clusterTag = Number(obj.userData?.ftMeshletClusterId);
      const stableObjId = Number.isFinite(clusterTag)
        ? (clusterTag + 1) * 97
        : (obj.isInstancedMesh && obj.userData?.ftLodTier !== undefined ? 7 : objSeq * 97);
      const hasClusterAttr = Boolean(obj.geometry?.attributes?.aClusterId);
      obj.material = makeDebugMat(Boolean(obj.isInstancedMesh), hasClusterAttr, modeInt, tint, stableObjId);
      objSeq += 1;
      affectedCount += 1;
    });

    return { mode: activeMode, affectedCount };
  }

  function setMode(nextMode, targetScene = boundScene) {
    activeMode = normalizeXRayViewMode(nextMode);
    const res = applyToScene(targetScene);
    onModeChange?.(activeMode, res);
    return { mode: activeMode, ...res };
  }

  function dispose() {
    if (disposed) return;
    restoreScene();
    disposed = true;
    boundScene = null;
  }

  return {
    get mode() { return activeMode; },
    setMode,
    applyToScene,
    restoreScene,
    dispose,
  };
}
