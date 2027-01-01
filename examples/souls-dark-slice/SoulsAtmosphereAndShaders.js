// SoulsAtmosphereAndShaders.js — 决策 #132 Wave 2 宁姆格福大气散射天空球、三层高度雾着色注入与 --no-commercial 程序化替身（<=220L · 0 裸 THREE.*）。
// 支持随风微摆 Instanced 草浪、76.5m 王城巨塔暗金窗脉自发光，以及局部暗红受击边缘脉冲（严禁整人纯白闪光）。

import {
  FT_MATERIAL_SIDES, attachBackendBufferAttribute, makeBackendBoxGeometry, makeBackendColor,
  makeBackendGroup, makeBackendMesh, makeBackendPbrMaterial, makeBackendPlaneGeometry,
  makeBackendShaderMaterial, makeBackendSphereGeometry, makeBackendTerrainSurfaceMaterial,
  makeBackendVec3, resolveRenderingBackend,
} from '../../backend-adapter/index.js';
import { computeSunDirectionFromTheme } from './SoulsThemeConfigs.js';

const asCtx = (backendOrThree) => resolveRenderingBackend(backendOrThree, backendOrThree);
const optGeo = (ctx, name, args, fb) => (typeof ctx.rawThree?.[name] === 'function' ? new ctx.rawThree[name](...args) : fb());

export function createAtmosphericSkyDome(backendOrThree, theme) {
  const ctx = asCtx(backendOrThree);
  const geo = makeBackendSphereGeometry(ctx, 420, 32, 20);
  const sunDirVec = makeBackendVec3(ctx, ...computeSunDirectionFromTheme(theme));
  sunDirVec.normalize?.();
  const uniforms = {
    uZenith: { value: makeBackendColor(ctx, theme.sky.zenithColor) },
    uMidSky: { value: makeBackendColor(ctx, theme.sky.midSkyColor) },
    uHorizon: { value: makeBackendColor(ctx, theme.sky.horizonColor) },
    uSunGlow: { value: makeBackendColor(ctx, theme.sky.sunGlowColor) },
    uSunDir: { value: sunDirVec },
    uSunSize: { value: theme.sky.sunDiscSize },
    uHazeExp: { value: theme.sky.hazeExponent },
  };
  const mat = makeBackendShaderMaterial(ctx, {
    side: FT_MATERIAL_SIDES.BACK,
    depthWrite: false,
    uniforms,
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vWorldDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uZenith; uniform vec3 uMidSky; uniform vec3 uHorizon; uniform vec3 uSunGlow;
      uniform vec3 uSunDir; uniform float uSunSize; uniform float uHazeExp;
      varying vec3 vWorldDir;
      void main() {
        vec3 dir = normalize(vWorldDir);
        float h = clamp(dir.y, -0.15, 1.0);
        vec3 col = mix(uHorizon, uMidSky, smoothstep(-0.02, 0.28, h));
        col = mix(col, uZenith, smoothstep(0.24, 0.85, h));
        float sunCos = max(dot(dir, normalize(uSunDir)), 0.0);
        float mie = pow(sunCos, 7.0) * 0.48 + pow(sunCos, 42.0) * 0.65;
        float disc = smoothstep(1.0 - uSunSize * 0.45, 1.0 - uSunSize * 0.08, sunCos);
        float horizonGlow = pow(1.0 - clamp(abs(h), 0.0, 1.0), uHazeExp) * (0.28 + 0.55 * sunCos);
        col += uSunGlow * (mie + horizonGlow * 0.45 + disc * 2.1);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const mesh = makeBackendMesh(ctx, geo, mat, 'LimgraveSkyDome');
  mesh.frustumCulled = false;
  return { mesh, geo, mat, uniforms };
}

export function enhanceSoulsMaterial(_backendOrThree, mat, sharedFogUniforms, opts = {}) {
  if (!mat || mat.userData?.ftSoulsEnhanced) return mat;
  mat.userData = { ...(mat.userData || {}), ftSoulsEnhanced: true };
  const localUniforms = {
    uHitRimPulse: { value: 0 }, uTelegraphGlow: { value: 0 },
    uWeaponGlowMul: { value: opts.isWeapon ? 1.0 : 0.0 },
    uSpireGlowMul: { value: opts.isSpire ? 1.0 : 0.0 },
    uGrassWindMul: { value: opts.isGrass ? 1.0 : 0.0 },
  };
  mat.userData.ftLocalUniforms = localUniforms;
  const cacheTag = `souls_v1110_${opts.isSpire ? 'spire' : ''}_${opts.isGrass ? 'grass' : ''}_${opts.isWeapon ? 'wep' : (opts.isChar ? 'char' : '')}`;
  mat.customProgramCacheKey = () => cacheTag;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, sharedFogUniforms, localUniforms);
    shader.vertexShader = `
      uniform float uTime; uniform float uGrassWindMul;
      varying vec3 vSoulsWorldPos;
    \n${shader.vertexShader}`.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      if (uGrassWindMul > 0.5) {
        float hMask = clamp(position.y * 1.25, 0.0, 1.0);
        vec4 wp0 = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          wp0 = instanceMatrix * wp0;
        #endif
        float sway = sin(uTime * 2.25 + wp0.x * 0.38 + wp0.z * 0.31) * 0.14 + cos(uTime * 1.45 + wp0.z * 0.52) * 0.06;
        transformed.x += sway * hMask * hMask;
        transformed.z += sway * 0.55 * hMask * hMask;
      }`
    ).replace(
      '#include <project_vertex>',
      `vec4 soulsWp = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        soulsWp = instanceMatrix * soulsWp;
      #endif
      soulsWp = modelMatrix * soulsWp;
      vSoulsWorldPos = soulsWp.xyz;
      #include <project_vertex>`
    );

    shader.fragmentShader = `
      uniform vec3 uFogNear; uniform vec3 uFogMid; uniform vec3 uFogHorizon; uniform vec3 uSunDir;
      uniform float uFogDensity; uniform float uFogHeightBase; uniform float uFogHeightFalloff; uniform float uFogMax;
      uniform vec3 uSpireEmissive; uniform float uSpireEmissiveInt;
      uniform float uHitRimPulse; uniform float uTelegraphGlow; uniform float uWeaponGlowMul; uniform float uSpireGlowMul;
      varying vec3 vSoulsWorldPos;
    \n${shader.fragmentShader}`.replace(
      '#include <dithering_fragment>',
      `if (uSpireGlowMul > 0.5) {
        float goldMask = smoothstep(0.14, 0.34, gl_FragColor.r - gl_FragColor.b) * smoothstep(0.24, 0.52, gl_FragColor.r);
        gl_FragColor.rgb += uSpireEmissive * (goldMask * uSpireEmissiveInt);
      }
      if (uHitRimPulse > 0.001 || uTelegraphGlow > 0.001) {
        vec3 vDirView = normalize(vViewPosition);
        float rim = pow(1.0 - clamp(abs(dot(normalize(vNormal), vDirView)), 0.0, 1.0), 2.85);
        gl_FragColor.rgb += vec3(0.78, 0.12, 0.08) * (rim * uHitRimPulse * 1.35);
        float wBoost = mix(0.76, 1.45, uWeaponGlowMul);
        gl_FragColor.rgb += vec3(0.92, 0.54, 0.15) * ((rim * wBoost + uWeaponGlowMul * 0.24) * uTelegraphGlow);
      }
      vec3 toFrag = vSoulsWorldPos - cameraPosition;
      float dist = length(toFrag);
      vec3 viewDir = dist > 0.001 ? toFrag / dist : vec3(0.0, 0.0, -1.0);
      float heightFactor = exp(-max(0.0, vSoulsWorldPos.y - uFogHeightBase) * uFogHeightFalloff);
      float distFactor = 1.0 - exp(-dist * uFogDensity * (0.42 + 0.88 * heightFactor));
      float fogAmt = clamp(distFactor, 0.0, uFogMax);
      vec3 fogBase = mix(uFogMid, uFogNear, clamp(heightFactor, 0.0, 1.0));
      float sunAlign = pow(max(dot(viewDir, normalize(uSunDir)), 0.0), 3.2);
      vec3 fogCol = mix(fogBase, uFogHorizon, clamp(sunAlign * 0.65 + smoothstep(45.0, 135.0, dist) * 0.38, 0.0, 0.88));
      gl_FragColor.rgb = mix(gl_FragColor.rgb, fogCol, fogAmt);
      #include <dithering_fragment>`
    );
  };
  return mat;
}

export function buildProceduralTerrainMesh(backendOrThree, heightfield, sharedFogUniforms) {
  const ctx = asCtx(backendOrThree);
  const n = heightfield.gridSize;
  const geo = makeBackendPlaneGeometry(ctx, 160, 160, n - 1, n - 1);
  geo.rotateX?.(-Math.PI * 0.5);
  const pos = geo.attributes?.position;
  const count = pos?.count || 4;
  const colors = new Float32Array(count * 3);
  if (pos?.getX) {
    for (let i = 0; i < count; i += 1) {
      const x = pos.getX(i), z = pos.getZ(i), y = heightfield.sampleHeight(x, z);
      pos.setY(i, y);
      const slope = heightfield.sampleSlopeDeg(x, z);
      const inArena = Math.hypot(x, z + 6) < 20.5;
      let r = 0.16, g = 0.21, b = 0.14;
      if (inArena) { r = 0.22; g = 0.21; b = 0.19; }
      else if (slope > 28) { r = 0.18; g = 0.18; b = 0.20; }
      else if (y > 7.5) { r = 0.21; g = 0.23; b = 0.16; }
      colors[i * 3] = r; colors[i * 3 + 1] = g; colors[i * 3 + 2] = b;
    }
  }
  attachBackendBufferAttribute(ctx, geo, 'color', colors, 3);
  geo.computeVertexNormals?.();
  const mat = enhanceSoulsMaterial(ctx.driver, makeBackendTerrainSurfaceMaterial(ctx, { vertexColors: true, roughness: 0.9, metalness: 0.05 }), sharedFogUniforms);
  const mesh = makeBackendMesh(ctx, geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}

export function buildProceduralCharacterRig(backendOrThree, isBoss, sharedFogUniforms) {
  const ctx = asCtx(backendOrThree);
  const group = makeBackendGroup(ctx);
  const armorMat = enhanceSoulsMaterial(ctx.driver, makeBackendPbrMaterial(ctx, { color: isBoss ? 0x2c2723 : 0x28303a, roughness: 0.42, metalness: 0.72 }), sharedFogUniforms, { isChar: true });
  const capeMat = enhanceSoulsMaterial(ctx.driver, makeBackendPbrMaterial(ctx, { color: isBoss ? 0x5c1916 : 0x1e293b, roughness: 0.82, metalness: 0.1 }), sharedFogUniforms, { isChar: true });
  const torso = makeBackendMesh(ctx, optGeo(ctx, 'CylinderGeometry', [0.24, 0.20, 0.72, 10], () => makeBackendBoxGeometry(ctx, 0.44, 0.72, 0.44)), armorMat);
  torso.position.y = 1.05; torso.castShadow = true;
  const head = makeBackendMesh(ctx, optGeo(ctx, 'ConeGeometry', [0.16, 0.32, 8], () => makeBackendBoxGeometry(ctx, 0.32, 0.32, 0.32)), armorMat);
  head.position.y = 1.60; head.castShadow = true;
  const cape = makeBackendMesh(ctx, makeBackendBoxGeometry(ctx, 0.46, 0.95, 0.06), capeMat);
  cape.position.set(0, 0.92, -0.18); cape.castShadow = true;
  const armPivot = makeBackendGroup(ctx);
  armPivot.position.set(-0.34, 1.24, 0.12);
  const weaponBlade = makeBackendMesh(ctx, makeBackendBoxGeometry(ctx, 0.08, isBoss ? 2.15 : 1.58, 0.14), armorMat);
  weaponBlade.position.set(0, isBoss ? 0.75 : 0.62, 0.35);
  weaponBlade.rotation.x = Math.PI * 0.36; weaponBlade.castShadow = true;
  armPivot.add(weaponBlade);
  [torso, head, cape, armPivot].forEach((n) => group.add(n));
  return { root: group, armPivot, materials: [armorMat, capeMat], weaponNode: weaponBlade };
}

export function buildProceduralLandmarkFallbacks(backendOrThree, sharedFogUniforms) {
  const ctx = asCtx(backendOrThree);
  return {
    spire: () => {
      const g = makeBackendGroup(ctx);
      const m = enhanceSoulsMaterial(ctx.driver, makeBackendPbrMaterial(ctx, { color: 0x262320, roughness: 0.75, metalness: 0.25 }), sharedFogUniforms, { isSpire: true });
      const tower = makeBackendMesh(ctx, optGeo(ctx, 'ConeGeometry', [14, 76.5, 8], () => makeBackendBoxGeometry(ctx, 18, 76.5, 18)), m);
      tower.position.y = 38.25; g.add(tower); return g;
    },
    arch: () => {
      const g = makeBackendGroup(ctx);
      const m = enhanceSoulsMaterial(ctx.driver, makeBackendPbrMaterial(ctx, { color: 0x353330, roughness: 0.85 }), sharedFogUniforms);
      const pL = makeBackendMesh(ctx, makeBackendBoxGeometry(ctx, 1.6, 6.8, 1.3), m); pL.position.set(-3.6, 3.4, 0);
      const pR = makeBackendMesh(ctx, makeBackendBoxGeometry(ctx, 1.6, 6.8, 1.3), m); pR.position.set(3.6, 3.4, 0);
      const top = makeBackendMesh(ctx, makeBackendBoxGeometry(ctx, 9.2, 1.3, 1.3), m); top.position.set(0, 6.6, 0);
      pL.castShadow = true; pR.castShadow = true; top.castShadow = true;
      [pL, pR, top].forEach((n) => g.add(n)); return g;
    },
    bonfire: () => {
      const g = makeBackendGroup(ctx);
      const m = enhanceSoulsMaterial(ctx.driver, makeBackendPbrMaterial(ctx, { color: 0x453a30, roughness: 0.8 }), sharedFogUniforms);
      const base = makeBackendMesh(ctx, optGeo(ctx, 'CylinderGeometry', [0.65, 0.8, 0.35, 8], () => makeBackendBoxGeometry(ctx, 1.4, 0.35, 1.4)), m); base.position.y = 0.18;
      const sword = makeBackendMesh(ctx, makeBackendBoxGeometry(ctx, 0.08, 1.45, 0.14), m); sword.position.y = 0.85; sword.rotation.z = 0.14;
      g.add(base); g.add(sword); return g;
    },
  };
}
