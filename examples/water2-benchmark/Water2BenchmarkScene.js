// Water2BenchmarkScene.js — 决策 #140 PowerWater 顶/侧双面水体与 Sky1 云幕标杆对照试验场景构建器（backend-adapter · <=260L）。
// 复刻标杆实图 2 & 3 的水下地形光学层次：左下陡峭海岸断崖 -> 左侧深海蓝宝石碎波海槽 -> 右中斜向浅海孔雀青透底岩脊 -> 右上深海回归 + 前断面水下透视灰岩脊。

import {
  FT_COLOR_SPACES, FT_TEXTURE_FILTERS, FT_TEXTURE_WRAPS,
  attachBackendBufferAttribute, makeBackendBoxGeometry, makeBackendDataTexture, makeBackendDirectionalLight,
  makeBackendGroup, makeBackendMesh, makeBackendPlaneGeometry, makeBackendSphereGeometry,
  makeBackendTerrainSurfaceMaterial, resolveRenderingBackend,
} from '../../backend-adapter/index.js';

export const BENCHMARK_CUTAWAY_BOX = Object.freeze({
  enabled: true, minX: -24.5, maxX: 56.0, minZ: -68.6, maxZ: 11.2, bottomY: -6.6, stepMeters: 0.35,
});

export const WATER2_CAMERA_PRESETS = Object.freeze({
  sky1_clouds: { pos: [20.0, 14.5, 8.0], look: [20.0, 32.8, -42.0], cutaway: false },
  powerwater_top: { pos: [-5.6, 13.6, 19.6], look: [0.8, -0.85, -1.6], cutaway: true },
  powerwater_side: { pos: [-5.9, 3.62, 22.8], look: [0.55, -1.18, 1.8], cutaway: true },
  vista: { pos: [0.6, 3.35, 13.8], look: [-0.8, 0.35, -24.0], cutaway: false },
  baked_cove: { pos: [5.4, 4.15, 15.2], look: [-1.6, 0.10, -20.0], cutaway: false },
  shoreline_closeup: { pos: [-2.8, 2.05, 9.2], look: [0.9, -0.35, 0.8], cutaway: false },
});

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / Math.max(1e-6, e1 - e0)));
  return t * t * (3 - 2 * t);
}

function pHash(ix, iy, p, seed) {
  const x = ((ix % p) + p) % p, y = ((iy % p) + p) % p;
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function pNoise(u, v, freq, seed) {
  const x = u * freq, y = v * freq, ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = pHash(ix, iy, freq, seed), b = pHash(ix + 1, iy, freq, seed);
  const c = pHash(ix, iy + 1, freq, seed), d = pHash(ix + 1, iy + 1, freq, seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

/** 评估标杆海床与断崖高程：左下灰岩断崖实心自然入水 (+2.25m) -> 左侧深海蓝宝石槽 (-6.1m) -> 右侧宽幅浅海孔雀青礁滩 (-1.15m~-2.6m)。 */
export function evalBenchmarkBathymetry(x, z) {
  const cliffDiag = -0.80 * x + 0.32 * z;
  const cliffRise = smoothstep(8.0, 14.2, cliffDiag) * 8.35;
  const frontDeepTrench = smoothstep(4.8, 9.6, z) * smoothstep(-4.8, 2.4, x);
  const diagCoord = x + z * 0.30;
  const reefShelf = smoothstep(-0.8, 7.5, diagCoord) * (1.0 - 0.58 * smoothstep(16.0, 32.0, diagCoord)) * (1.0 - frontDeepTrench);
  const ridgeUndul = (Math.sin(x * 0.22 - z * 0.30) * 0.26 + Math.cos(x * 0.14 + z * 0.19) * 0.16) * reefShelf;
  const baseBed = Math.min(-1.12, -6.10 + reefShelf * 4.72 + ridgeUndul) - frontDeepTrench * 0.55;
  const rockDetail = Math.sin(x * 0.52 + z * 0.41) * 0.08 + Math.cos(x * 0.94 - z * 0.78) * 0.05;
  const insideY = baseBed + cliffRise + rockDetail;
  const frontMask = smoothstep(11.22, 13.0, z) * smoothstep(-7.6, -4.6, x);
  return insideY * (1.0 - frontMask) + (-6.68) * frontMask;
}

/** 各向同性多频花岗岩细节贴图（高对比自然冷灰岩斑纹）。 */
function buildIsotropicGraniteTexture(ctx, size = 256) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const coarse = pNoise(u, v, 4, 19) * 0.44 + pNoise(u, v, 9, 59) * 0.28;
      const fine = pNoise(u, v, 20, 103) * 0.18 + pNoise(u, v, 42, 157) * 0.10;
      const crack = Math.abs(pNoise(u, v, 7, 211) - 0.5) * 2.0;
      const k = 0.56 + (coarse + fine) * 0.54 + Math.min(0.16, crack * 0.22);
      const o = (y * size + x) * 4;
      data[o] = Math.min(255, Math.round(156 * k));
      data[o + 1] = Math.min(255, Math.round(160 * k));
      data[o + 2] = Math.min(255, Math.round(166 * k));
      data[o + 3] = 255;
    }
  }
  return makeBackendDataTexture(ctx, {
    data, width: size, height: size,
    wrapS: FT_TEXTURE_WRAPS.REPEAT, wrapT: FT_TEXTURE_WRAPS.REPEAT,
    colorSpace: FT_COLOR_SPACES.SRGB, generateMipmaps: true,
    minFilter: FT_TEXTURE_FILTERS.LINEAR_MIPMAP_LINEAR,
  });
}

/** 注入世界坐标三平面无缝岩石纹理与断面盒外海床裁剪（彻底根除陡崖 UV 竖条纹与远景裸露海床边）。 */
function attachWorldTriplanarRockShader(material, { scale = 0.26, clipUniform = null } = {}) {
  if (!material) return material;
  material.onBeforeCompile = (shader) => {
    if (clipUniform) {
      shader.uniforms.uCutawayClipOn = clipUniform;
      shader.uniforms.uCutawayRect = {
        value: { x: BENCHMARK_CUTAWAY_BOX.minX, y: BENCHMARK_CUTAWAY_BOX.minZ, z: BENCHMARK_CUTAWAY_BOX.maxX, w: BENCHMARK_CUTAWAY_BOX.maxZ },
      };
    }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTriWorldPos;\nvarying vec3 vTriWorldNrm;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvTriWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvTriWorldNrm = normalize(mat3(modelMatrix) * objectNormal);');
    const clipSnippet = clipUniform
      ? `if (uCutawayClipOn > 0.5) {
           if (vTriWorldPos.x > uCutawayRect.z + 0.02 || vTriWorldPos.z < uCutawayRect.y - 0.02 || vTriWorldPos.x < uCutawayRect.x - 8.0) discard;
         }`
      : '';
    const sLit = scale.toFixed(4);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vTriWorldPos;\nvarying vec3 vTriWorldNrm;${clipUniform ? '\nuniform float uCutawayClipOn;\nuniform vec4 uCutawayRect;' : ''}`)
      .replace('#include <map_fragment>', `${clipSnippet}
        #ifdef USE_MAP
          vec3 triW = pow(abs(normalize(vTriWorldNrm)), vec3(4.0));
          triW /= max(triW.x + triW.y + triW.z, 1e-5);
          vec4 cXZ = texture2D(map, vTriWorldPos.xz * ${sLit});
          vec4 cXY = texture2D(map, vTriWorldPos.xy * ${sLit});
          vec4 cYZ = texture2D(map, vTriWorldPos.zy * ${sLit});
          vec4 triSample = (cYZ * triW.x + cXZ * triW.y + cXY * triW.z);
          vec4 triFine = texture2D(map, (vTriWorldPos.xz + vTriWorldPos.xy * 0.5) * (${sLit} * 2.7));
          diffuseColor *= mix(triSample, triFine, 0.28);
        #endif`);
  };
  material.customProgramCacheKey = () => `triplanar_rock_${scale}_${Boolean(clipUniform)}`;
  return material;
}

function makeHemisphereLight(ctx, skyColor, groundColor, intensity) {
  if (typeof ctx?.rawThree?.HemisphereLight === 'function') return new ctx.rawThree.HemisphereLight(skyColor, groundColor, intensity);
  const g = makeBackendGroup(ctx, 'HemisphereLight');
  if (g) { g.intensity = intensity; g.skyColor = skyColor; g.groundColor = groundColor; }
  return g;
}

function makeIcosahedronGeometry(ctx, radius, detail) {
  if (typeof ctx?.rawThree?.IcosahedronGeometry === 'function') return new ctx.rawThree.IcosahedronGeometry(radius, detail);
  return makeBackendSphereGeometry(ctx, radius, 12, 8);
}

export function buildWater2BenchmarkEnvironment(backendOrThree, scene, sunDir) {
  const ctx = resolveRenderingBackend(backendOrThree, backendOrThree);
  const dirLight = makeBackendDirectionalLight(ctx, 0xfff6ea, 2.75);
  dirLight.position.set(sunDir[0] * 120, sunDir[1] * 120, sunDir[2] * 120);
  const fillLight = makeBackendDirectionalLight(ctx, 0xdbeafe, 1.12);
  fillLight.position.set(-36, 48, 84);
  const hemi = makeHemisphereLight(ctx, 0xa8cbf8, 0x6b7280, 1.10);
  scene.add(dirLight); scene.add(fillLight); scene.add(hemi);

  const stoneTex = buildIsotropicGraniteTexture(ctx, 256);
  const cutawayClipUniform = { value: 1.0 };

  const bedGeo = makeBackendPlaneGeometry(ctx, 320, 300, 220, 210);
  bedGeo.rotateX?.(-Math.PI / 2);
  bedGeo.translate?.(0, 0, -55);
  const pos = bedGeo.attributes?.position;
  if (pos && typeof pos.getX === 'function') {
    const vCols = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i), z = pos.getZ(i);
      const y = evalBenchmarkBathymetry(x, z);
      pos.setY(i, y);
      const bright = y > 0.05 ? 0.94 : (0.76 + smoothstep(-5.2, -0.7, y) * 0.34);
      vCols[i * 3] = bright * 0.97; vCols[i * 3 + 1] = bright * 0.99; vCols[i * 3 + 2] = bright * 1.02;
    }
    attachBackendBufferAttribute(ctx, bedGeo, 'color', vCols, 3);
    bedGeo.computeVertexNormals?.();
  }
  const seabedMat = attachWorldTriplanarRockShader(
    makeBackendTerrainSurfaceMaterial(ctx, { map: stoneTex, vertexColors: true, roughness: 0.85, metalness: 0.03 }),
    { scale: 0.20, clipUniform: cutawayClipUniform },
  );
  const seabedMesh = makeBackendMesh(ctx, bedGeo, seabedMat, '孔雀青浅海床与斜坡岩壁');
  seabedMesh.userData.ftShowcaseMeta = { name: '孔雀青浅海床与斜坡岩壁', track: 'FTWater 2.0', kind: '三平面海床地形', material: 'Triplanar Granite' };
  scene.add(seabedMesh);

  const rockMat = attachWorldTriplanarRockShader(
    makeBackendTerrainSurfaceMaterial(ctx, { map: stoneTex, color: 0xbfc5cd, roughness: 0.78, metalness: 0.04 }),
    { scale: 0.36 },
  );
  const slabMat = attachWorldTriplanarRockShader(
    makeBackendTerrainSurfaceMaterial(ctx, { map: stoneTex, color: 0xa6adb7, roughness: 0.76, metalness: 0.05 }),
    { scale: 0.32 },
  );

  function addSculptedRock(x, y, z, sx, sy, sz, seed, mat = rockMat) {
    const g = makeIcosahedronGeometry(ctx, 1.0, 4);
    const p = g.attributes?.position;
    if (p && typeof p.getX === 'function') {
      for (let i = 0; i < p.count; i += 1) {
        const vx = p.getX(i), vy = p.getY(i), vz = p.getZ(i);
        const d = 1.0
          + 0.14 * Math.sin(vx * 3.2 + seed) * Math.cos(vz * 2.9 - seed)
          + 0.08 * Math.cos(vy * 4.4 + seed * 1.3)
          + 0.05 * Math.sin((vx + vy - vz) * 6.1 + seed);
        p.setXYZ(i, vx * sx * d, vy * sy * d, vz * sz * d);
      }
      g.computeVertexNormals?.();
    }
    const m = makeBackendMesh(ctx, g, mat);
    m.position.set(x, y, z);
    scene.add(m);
    return m;
  }

  // 紧贴前断面 (z = +11.2m) 内侧约 1.15m 的水下斜向灰岩脊（1:1 对标标杆图 3 清晰水下透视灰岩脊）
  const cutawayRockGroup = makeBackendGroup(ctx);
  for (const [rx, ry, rz, sx, sy, sz, sd] of [
    [-8.2, -1.95, 9.85, 2.40, 1.24, 0.86, 1.2], [-5.3, -2.26, 9.90, 2.35, 1.18, 0.84, 2.5],
    [-2.4, -2.58, 9.95, 2.28, 1.12, 0.82, 3.9], [0.4, -2.92, 10.00, 2.15, 1.04, 0.80, 5.3],
    [2.8, -3.22, 10.05, 1.85, 0.90, 0.76, 6.7],
  ]) {
    cutawayRockGroup.add(addSculptedRock(rx, ry, rz, sx, sy, sz, sd, rockMat));
  }
  scene.add(cutawayRockGroup);

  const shoalRock = addSculptedRock(-4.8, -0.66, 3.6, 2.35, 0.45, 1.82, 7.4, rockMat);
  shoalRock.name = '浅浸水蕾丝水沫暗礁丘';
  shoalRock.userData.ftShowcaseMeta = { name: '浅浸水蕾丝水沫暗礁丘', track: 'FTWater 2.0', kind: '波沫交互礁石', material: 'Triplanar Granite' };

  const islandGroup = makeBackendGroup(ctx);
  const baseSlab = makeBackendMesh(ctx, makeBackendBoxGeometry(ctx, 6.8, 0.85, 6.8), slabMat, '水下石堰方台底板');
  baseSlab.userData.ftShowcaseMeta = { name: '水下石堰方台底板', track: 'FTWater 2.0', kind: '半浸水石台基座', material: 'Triplanar Slate' };
  baseSlab.position.set(0, -0.64, 0);
  islandGroup.add(baseSlab);
  let rockIdx = 0;
  for (const t of [-2.55, -1.28, 0.0, 1.28, 2.55]) {
    for (const [bx, bz] of [[t, -2.65], [t, 2.65], [-2.65, t], [2.65, t]]) {
      rockIdx += 1;
      const b = makeBackendMesh(ctx, makeIcosahedronGeometry(ctx, 0.66, 3), rockMat, `半浸水卵石围堰 #${rockIdx}`);
      b.userData.ftShowcaseMeta = { name: `半浸水卵石围堰 #${rockIdx}`, track: 'FTWater 2.0', kind: '岸线波沫卵石', material: 'Triplanar Granite' };
      b.scale.set(1.06, 0.76, 1.06);
      b.position.set(bx, 0.16, bz);
      islandGroup.add(b);
    }
  }
  islandGroup.position.set(2.3, 0.0, -2.2);
  islandGroup.rotation.y = 0.26;
  scene.add(islandGroup);

  const farLeftRock = addSculptedRock(-135.0, 1.8, -72.0, 5.8, 3.8, 4.5, 11.2, rockMat);
  const farRightRock = addSculptedRock(135.0, 2.1, -72.0, 6.2, 4.2, 4.8, 13.8, rockMat);

  return {
    seabedMesh, cutawayRockGroup, islandGroup,
    setCutawayClipEnabled(flag) {
      const on = Boolean(flag);
      cutawayClipUniform.value = on ? 1.0 : 0.0;
      farLeftRock.visible = !on; farRightRock.visible = !on;
    },
  };
}
