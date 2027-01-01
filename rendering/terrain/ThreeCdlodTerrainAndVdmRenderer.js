// ThreeCdlodTerrainAndVdmRenderer.js — L2 Three.js WebGL2 CDLOD 1-DC 块实例化地形 + 1-DC 单球体 VDM 自然物渲染器（FTEngine v0.9.1.0 · <=245L）。
// 直接复用 FTCommonTools/ft-instance 零 GC 四叉树与 VDM 烘焙数据：2 次总 DrawCall 即可在纯 WebGL2/移动端铺满 2km 写实峡谷 + 20,000 块造型各异的自然岩石/蘑菇岩/灌木/树冠！

import {
  buildCdlodPatchGeometryData,
  createCdlodTerrainSelector,
  encodeHeightfieldToRg8AndNormalRgba,
  generateWastelandHeightfield,
  sampleHeightfieldBilinear,
  buildBaseDisplacementSphere,
  bakeProceduralVdmArray,
  createVdmInstanceCuller,
} from '@ft/common/ft-instance/index.js';
import {
  GLSL_CDLOD_TERRAIN_VERT,
  GLSL_CDLOD_TERRAIN_FRAG,
  GLSL_VDM_INSTANCED_VERT,
  GLSL_VDM_INSTANCED_FRAG,
} from './WebGl2CdlodTerrainAndVdmShaders.js';
import {
  resolveRenderingBackend, makeBackendDataTexture, makeBackendRgbaArrayTexture,
  makeBackendInstancedBufferGeometry, makeBackendInstancedBufferAttribute,
  makeBackendBufferAttribute, makeBackendVec2, makeBackendVec3, makeBackendMat4,
  makeBackendShaderMaterial, makeBackendMesh,
} from '../../backend-adapter/index.js';

function createRgbaDataTexture(backendCtx, data, w, h, linear = true) {
  const filter = linear ? 'linear' : 'nearest';
  return makeBackendDataTexture(backendCtx, {
    data, width: w, height: h, format: 'rgba', type: 'unsigned_byte',
    wrapS: 'clamp', wrapT: 'clamp', minFilter: filter, magFilter: filter, generateMipmaps: false,
  });
}

function createRgbaArrayTexture(backendCtx, data, size, layers) {
  return makeBackendRgbaArrayTexture(backendCtx, data, size, size, layers, {
    wrapS: 'repeat', wrapT: 'clamp', linear: true, unpackAlignment: 1,
  });
}

/** 创建纯 WebGL2 1-DC CDLOD 块实例化大世界地形系统（支持 backendAdapter 与旧版 THREE）。 */
export function createWebGl2CdlodTerrain({
  THREE = null,
  backendAdapter = null,
  worldSize = 2048,
  heightSize = 512,
  heightScale = 135,
  heightF32 = null,
  seed = 2026,
  patchGridN = 8,
  minPatchSize = 16,
  maxLodLevels = 6,
  lodRangeMultiplier = 2.6,
  morphStartRatio = 0.62,
  maxPatches = 4096,
} = {}) {
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  const hField = heightF32 || generateWastelandHeightfield(heightSize, seed);
  const hSize = Math.round(Math.sqrt(hField.length));
  const baked = encodeHeightfieldToRg8AndNormalRgba(hField, hSize, heightScale, worldSize);
  // 高度图强制 NearestFilter + VS 4-Tap texelFetch 手动双线性解码，零 RG8 回绕毛刺
  const heightTex = createRgbaDataTexture(backendCtx, baked.heightRgba8, hSize, hSize, false);
  const normalAoTex = createRgbaDataTexture(backendCtx, baked.normalAoRgba8, hSize, hSize, true);

  const selector = createCdlodTerrainSelector({
    worldSize, minPatchSize, maxLodLevels, heightF32: hField, heightSize: hSize,
    heightScale, lodRangeMultiplier, morphStartRatio, maxPatches,
  });
  const topPatchSize = minPatchSize * (1 << (selector.levels - 1));
  const patchAttr = makeBackendInstancedBufferAttribute(backendCtx, selector.patchData, 4, { dynamicDraw: true });

  let patchGeoMeta = buildCdlodPatchGeometryData(patchGridN);
  const geo = makeBackendInstancedBufferGeometry(backendCtx);
  geo.setAttribute('position', makeBackendBufferAttribute(backendCtx, patchGeoMeta.positions, 3));
  geo.setIndex(makeBackendBufferAttribute(backendCtx, patchGeoMeta.indices, 1));
  geo.setAttribute('aPatch', patchAttr);
  geo.instanceCount = 0;

  const sunDirVec = makeBackendVec3(backendCtx, 0.55, 0.62, 0.42);
  sunDirVec.normalize?.();
  const uniforms = {
    uHeightMap: { value: heightTex },
    uNormalAoMap: { value: normalAoTex },
    uHeightTexSize: { value: hSize },
    uWorldSize: { value: worldSize },
    uHeightScale: { value: heightScale },
    uGridN: { value: patchGeoMeta.gridN },
    uLodRangeMult: { value: lodRangeMultiplier },
    uMorphStartRatio: { value: morphStartRatio },
    uTopPatchSize: { value: topPatchSize },
    uOriginShift: { value: makeBackendVec2(backendCtx, 0, 0) },
    uSunDir: { value: sunDirVec },
    uSunColor: { value: makeBackendVec3(backendCtx, 1.18, 1.04, 0.86) },
    uSkyColor: { value: makeBackendVec3(backendCtx, 0.46, 0.62, 0.88) },
    uGroundColor: { value: makeBackendVec3(backendCtx, 0.30, 0.24, 0.18) },
    uFogColor: { value: makeBackendVec3(backendCtx, 0.76, 0.68, 0.58) },
    uFogDensity: { value: 0.00052 },
    uViewMode: { value: 0 },
  };

  const mat = makeBackendShaderMaterial(backendCtx, {
    glsl3: true,
    vertexShader: GLSL_CDLOD_TERRAIN_VERT,
    fragmentShader: GLSL_CDLOD_TERRAIN_FRAG,
    uniforms,
    side: 'front',
  });
  const mesh = makeBackendMesh(backendCtx, geo, mat, 'FT_WebGL2_CDLOD_Terrain');
  if (mesh) mesh.frustumCulled = false;

  const vpMat = makeBackendMat4(backendCtx);
  let lastStats = { patchCount: 0, culledNodes: 0, triCount: 0, gridN: patchGeoMeta.gridN, lodCounts: selector.levels };

  function update(camera) {
    camera.updateMatrixWorld?.();
    if (typeof vpMat.multiplyMatrices === 'function' && camera.projectionMatrix && camera.matrixWorldInverse) {
      vpMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    }
    const res = selector.selectPatches(vpMat.elements, camera.position.x, camera.position.y, camera.position.z);
    geo.instanceCount = res.patchCount;
    patchAttr.needsUpdate = true;
    lastStats = {
      patchCount: res.patchCount,
      culledNodes: res.culledNodes,
      triCount: res.patchCount * patchGeoMeta.triCount,
      gridN: patchGeoMeta.gridN,
      vertsPerPatch: patchGeoMeta.vertexCount,
      lodCounts: Array.from(res.lodCounts),
    };
    return lastStats;
  }

  function setPatchGridN(nextN) {
    patchGeoMeta = buildCdlodPatchGeometryData(nextN);
    geo.setAttribute('position', makeBackendBufferAttribute(backendCtx, patchGeoMeta.positions, 3));
    geo.setIndex(makeBackendBufferAttribute(backendCtx, patchGeoMeta.indices, 1));
    uniforms.uGridN.value = patchGeoMeta.gridN;
  }

  function applyOriginShift(dx, dz) {
    selector.applyOriginShift(dx, dz);
    uniforms.uOriginShift.value.x += Number(dx) || 0;
    uniforms.uOriginShift.value.y += Number(dz) || 0;
  }

  function sampleHeight(x, z) {
    return sampleHeightfieldBilinear(
      hField, hSize, worldSize,
      x - uniforms.uOriginShift.value.x, z - uniforms.uOriginShift.value.y, heightScale,
    );
  }

  function dispose() { geo?.dispose?.(); mat?.dispose?.(); heightTex?.dispose?.(); normalAoTex?.dispose?.(); }

  return {
    mesh, uniforms, heightF32: hField, heightSize: hSize, worldSize, heightScale,
    update, setPatchGridN, applyOriginShift, sampleHeight,
    setViewMode(m) { uniforms.uViewMode.value = Number(m) || 0; },
    getStats() { return lastStats; },
    dispose,
  };
}

/** 创建纯 WebGL2 1-DC 单基础球 + VS 矢量置换(VDM) 8 类造型自然物实例化渲染器（支持 backendAdapter 与旧版 THREE）。 */
export function createWebGl2VdmNatureInstancer({
  THREE = null,
  backendAdapter = null,
  maxInstances = 50000,
  instances = [],
  vdmData = null,
  segs = 12,
  rings = 8,
  maxDrawDistance = 1350,
} = {}) {
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  const baked = vdmData || bakeProceduralVdmArray({ layers: 8, size: 64 });
  const vdmTex = createRgbaArrayTexture(backendCtx, baked.vdmRgba8, baked.size, baked.layers);
  const normalRoughTex = createRgbaArrayTexture(backendCtx, baked.normalRoughRgba8, baked.size, baked.layers);

  const sphere = buildBaseDisplacementSphere(segs, rings);
  const culler = createVdmInstanceCuller({ maxInstances, maxDrawDistance });
  if (instances.length > 0) culler.setInstances(instances);

  const posRotAttr = makeBackendInstancedBufferAttribute(backendCtx, culler.outPosRot, 4, { dynamicDraw: true });
  const scaleDispAttr = makeBackendInstancedBufferAttribute(backendCtx, culler.outScaleDisp, 4, { dynamicDraw: true });
  const metaTintAttr = makeBackendInstancedBufferAttribute(backendCtx, culler.outMetaTint, 4, { dynamicDraw: true });

  const geo = makeBackendInstancedBufferGeometry(backendCtx);
  geo.setAttribute('position', makeBackendBufferAttribute(backendCtx, sphere.positions, 3));
  geo.setAttribute('uv', makeBackendBufferAttribute(backendCtx, sphere.uvs, 2));
  geo.setIndex(makeBackendBufferAttribute(backendCtx, sphere.indices, 1));
  geo.setAttribute('aInstPosRot', posRotAttr);
  geo.setAttribute('aInstScaleDisp', scaleDispAttr);
  geo.setAttribute('aInstMetaTint', metaTintAttr);
  geo.instanceCount = 0;

  const sunDirVec = makeBackendVec3(backendCtx, 0.55, 0.62, 0.42);
  sunDirVec.normalize?.();
  const uniforms = {
    uVdmArray: { value: vdmTex },
    uNormalRoughArray: { value: normalRoughTex },
    uSunDir: { value: sunDirVec },
    uSunColor: { value: makeBackendVec3(backendCtx, 1.18, 1.04, 0.86) },
    uSkyColor: { value: makeBackendVec3(backendCtx, 0.46, 0.62, 0.88) },
    uGroundColor: { value: makeBackendVec3(backendCtx, 0.30, 0.24, 0.18) },
    uFogColor: { value: makeBackendVec3(backendCtx, 0.76, 0.68, 0.58) },
    uFogDensity: { value: 0.00052 },
    uViewMode: { value: 0 },
  };

  const mat = makeBackendShaderMaterial(backendCtx, {
    glsl3: true,
    vertexShader: GLSL_VDM_INSTANCED_VERT,
    fragmentShader: GLSL_VDM_INSTANCED_FRAG,
    uniforms,
    side: 'front',
  });
  const mesh = makeBackendMesh(backendCtx, geo, mat, 'FT_WebGL2_VDM_Nature_Instancer');
  if (mesh) mesh.frustumCulled = false;

  const vpMat = makeBackendMat4(backendCtx);
  let lastStats = { visibleCount: 0, totalCount: culler.count, triCount: 0, trisPerBaseMesh: sphere.triCount };

  function update(camera, maxDist = maxDrawDistance) {
    camera.updateMatrixWorld?.();
    if (typeof vpMat.multiplyMatrices === 'function' && camera.projectionMatrix && camera.matrixWorldInverse) {
      vpMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    }
    const res = culler.cull(vpMat.elements, camera.position.x, camera.position.y, camera.position.z, maxDist);
    geo.instanceCount = res.visibleCount;
    posRotAttr.needsUpdate = true;
    scaleDispAttr.needsUpdate = true;
    metaTintAttr.needsUpdate = true;
    lastStats = {
      visibleCount: res.visibleCount,
      totalCount: res.totalCount,
      triCount: res.visibleCount * sphere.triCount,
      trisPerBaseMesh: sphere.triCount,
    };
    return lastStats;
  }

  function dispose() { geo?.dispose?.(); mat?.dispose?.(); vdmTex?.dispose?.(); normalRoughTex?.dispose?.(); }

  return {
    mesh, uniforms, bakedVdm: baked,
    setInstances(list) { culler.setInstances(list); },
    applyOriginShift(dx, dy, dz) { culler.applyOriginShift(dx, dy, dz); },
    update,
    setViewMode(m) { uniforms.uViewMode.value = Number(m) || 0; },
    getStats() { return lastStats; },
    dispose,
  };
}
