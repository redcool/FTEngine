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

function createRgbaDataTexture(THREE, data, w, h, linear = true) {
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.minFilter = linear ? THREE.LinearFilter : THREE.NearestFilter;
  tex.magFilter = linear ? THREE.LinearFilter : THREE.NearestFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function createRgbaArrayTexture(THREE, data, size, layers) {
  const tex = new THREE.DataArrayTexture(data, size, size, layers);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** 创建纯 WebGL2 1-DC CDLOD 块实例化大世界地形系统。 */
export function createWebGl2CdlodTerrain({
  THREE,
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
  const hField = heightF32 || generateWastelandHeightfield(heightSize, seed);
  const hSize = Math.round(Math.sqrt(hField.length));
  const baked = encodeHeightfieldToRg8AndNormalRgba(hField, hSize, heightScale, worldSize);
  // 高度图强制 NearestFilter + VS 4-Tap texelFetch 手动双线性解码，零 RG8 回绕毛刺
  const heightTex = createRgbaDataTexture(THREE, baked.heightRgba8, hSize, hSize, false);
  const normalAoTex = createRgbaDataTexture(THREE, baked.normalAoRgba8, hSize, hSize, true);

  const selector = createCdlodTerrainSelector({
    worldSize, minPatchSize, maxLodLevels, heightF32: hField, heightSize: hSize,
    heightScale, lodRangeMultiplier, morphStartRatio, maxPatches,
  });
  const topPatchSize = minPatchSize * (1 << (selector.levels - 1));
  const patchAttr = new THREE.InstancedBufferAttribute(selector.patchData, 4);
  patchAttr.setUsage(THREE.DynamicDrawUsage);

  let patchGeoMeta = buildCdlodPatchGeometryData(patchGridN);
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(patchGeoMeta.positions, 3));
  geo.setIndex(new THREE.BufferAttribute(patchGeoMeta.indices, 1));
  geo.setAttribute('aPatch', patchAttr);
  geo.instanceCount = 0;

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
    uOriginShift: { value: new THREE.Vector2(0, 0) },
    uSunDir: { value: new THREE.Vector3(0.55, 0.62, 0.42).normalize() },
    uSunColor: { value: new THREE.Vector3(1.18, 1.04, 0.86) },
    uSkyColor: { value: new THREE.Vector3(0.46, 0.62, 0.88) },
    uGroundColor: { value: new THREE.Vector3(0.30, 0.24, 0.18) },
    uFogColor: { value: new THREE.Vector3(0.76, 0.68, 0.58) },
    uFogDensity: { value: 0.00052 },
    uViewMode: { value: 0 },
  };

  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: GLSL_CDLOD_TERRAIN_VERT,
    fragmentShader: GLSL_CDLOD_TERRAIN_FRAG,
    uniforms,
    side: THREE.FrontSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'FT_WebGL2_CDLOD_Terrain';
  mesh.frustumCulled = false;

  const vpMat = new THREE.Matrix4();
  let lastStats = { patchCount: 0, culledNodes: 0, triCount: 0, gridN: patchGeoMeta.gridN, lodCounts: selector.levels };

  function update(camera) {
    camera.updateMatrixWorld();
    vpMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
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
    geo.setAttribute('position', new THREE.BufferAttribute(patchGeoMeta.positions, 3));
    geo.setIndex(new THREE.BufferAttribute(patchGeoMeta.indices, 1));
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

  function dispose() { geo.dispose(); mat.dispose(); heightTex.dispose(); normalAoTex.dispose(); }

  return {
    mesh, uniforms, heightF32: hField, heightSize: hSize, worldSize, heightScale,
    update, setPatchGridN, applyOriginShift, sampleHeight,
    setViewMode(m) { uniforms.uViewMode.value = Number(m) || 0; },
    getStats() { return lastStats; },
    dispose,
  };
}

/** 创建纯 WebGL2 1-DC 单基础球 + VS 矢量置换(VDM) 8 类造型自然物实例化渲染器。 */
export function createWebGl2VdmNatureInstancer({
  THREE,
  maxInstances = 50000,
  instances = [],
  vdmData = null,
  segs = 12,
  rings = 8,
  maxDrawDistance = 1350,
} = {}) {
  const baked = vdmData || bakeProceduralVdmArray({ layers: 8, size: 64 });
  const vdmTex = createRgbaArrayTexture(THREE, baked.vdmRgba8, baked.size, baked.layers);
  const normalRoughTex = createRgbaArrayTexture(THREE, baked.normalRoughRgba8, baked.size, baked.layers);

  const sphere = buildBaseDisplacementSphere(segs, rings);
  const culler = createVdmInstanceCuller({ maxInstances, maxDrawDistance });
  if (instances.length > 0) culler.setInstances(instances);

  const posRotAttr = new THREE.InstancedBufferAttribute(culler.outPosRot, 4);
  const scaleDispAttr = new THREE.InstancedBufferAttribute(culler.outScaleDisp, 4);
  const metaTintAttr = new THREE.InstancedBufferAttribute(culler.outMetaTint, 4);
  posRotAttr.setUsage(THREE.DynamicDrawUsage);
  scaleDispAttr.setUsage(THREE.DynamicDrawUsage);
  metaTintAttr.setUsage(THREE.DynamicDrawUsage);

  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(sphere.positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(sphere.uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(sphere.indices, 1));
  geo.setAttribute('aInstPosRot', posRotAttr);
  geo.setAttribute('aInstScaleDisp', scaleDispAttr);
  geo.setAttribute('aInstMetaTint', metaTintAttr);
  geo.instanceCount = 0;

  const uniforms = {
    uVdmArray: { value: vdmTex },
    uNormalRoughArray: { value: normalRoughTex },
    uSunDir: { value: new THREE.Vector3(0.55, 0.62, 0.42).normalize() },
    uSunColor: { value: new THREE.Vector3(1.18, 1.04, 0.86) },
    uSkyColor: { value: new THREE.Vector3(0.46, 0.62, 0.88) },
    uGroundColor: { value: new THREE.Vector3(0.30, 0.24, 0.18) },
    uFogColor: { value: new THREE.Vector3(0.76, 0.68, 0.58) },
    uFogDensity: { value: 0.00052 },
    uViewMode: { value: 0 },
  };

  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: GLSL_VDM_INSTANCED_VERT,
    fragmentShader: GLSL_VDM_INSTANCED_FRAG,
    uniforms,
    side: THREE.FrontSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'FT_WebGL2_VDM_Nature_Instancer';
  mesh.frustumCulled = false;

  const vpMat = new THREE.Matrix4();
  let lastStats = { visibleCount: 0, totalCount: culler.count, triCount: 0, trisPerBaseMesh: sphere.triCount };

  function update(camera, maxDist = maxDrawDistance) {
    camera.updateMatrixWorld();
    vpMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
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

  function dispose() { geo.dispose(); mat.dispose(); vdmTex.dispose(); normalRoughTex.dispose(); }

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
