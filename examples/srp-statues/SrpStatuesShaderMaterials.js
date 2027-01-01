// SrpStatuesShaderMaterials.js — FT-SRPBatcher 雕像演示台 6 变体硬件 UBO 着色器与剧场环境构建器（backend-adapter · <=270L）。
// 核心机制：6 套独立 GLSL 300 es Program 对应 FT_PBR_VARIANT_CATALOG[0..5]（Opaque 变体 0/2/4 严格 0 discard 保 Early-Z），
//           顶点与片元直接从 WebGL2 FtSrpPerObjectBlock UBO (144B/256B 对齐) 读取逐物矩阵、逆转置法线与独立 PBR 参数。

import {
  FT_MATERIAL_SIDES, makeBackendColorLinear, makeBackendMesh, makeBackendPlaneGeometry,
  makeBackendShaderMaterial, makeBackendSphereGeometry, makeBackendVec3, resolveRenderingBackend,
} from '../../backend-adapter/index.js';
import { auditOpaqueVariantEarlyZ } from '../../rendering/pbr/FtPbrVariantMatrix.js';
import { SRP_VARIANT_BUCKET_META } from './SrpStatuesSceneBuilder.js';

export const SRP_UBO_BLOCK_NAME = 'FtSrpPerObjectBlock';
export const SRP_UBO_BINDING_INDEX = 7;

export function buildSrpStatueVariantVertexGlsl(bucketIndex = 0) {
  return /* glsl */ `
precision highp float;
precision highp int;
const int BUCKET_ID = ${bucketIndex | 0};

layout(std140) uniform FtSrpPerObjectBlock {
  mat4 uSrpModelMat;
  vec4 uSrpNormalCol0;
  vec4 uSrpNormalCol1;
  vec4 uSrpNormalCol2;
  vec4 uSrpBaseColor;
  vec4 uSrpPbrParams;
};

out vec3 vWorldPos;
out vec3 vLocalPos;
out vec3 vWorldNormal;
out vec4 vBaseColor;
out vec4 vPbrParams;

void main() {
  vLocalPos = position;
  vec4 wp = uSrpModelMat * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  mat3 nMat = mat3(uSrpNormalCol0.xyz, uSrpNormalCol1.xyz, uSrpNormalCol2.xyz);
  vec3 wn = nMat * normal;
  vWorldNormal = dot(wn, wn) > 1e-10 ? normalize(wn) : vec3(0.0, 1.0, 0.0);
  vBaseColor = uSrpBaseColor;
  vPbrParams = uSrpPbrParams + vec4(0.0, 0.0, 0.0, float(BUCKET_ID) * 0.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;
}

export function buildSrpStatueVariantFragmentGlsl(bucketIndex = 0, isCutoutVariant = false) {
  const cutoutSnippet = isCutoutVariant
    ? `
  if (uDitherOpacity < 0.999) {
    float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    if (ign > uDitherOpacity) discard;
  }`
    : '';
  return /* glsl */ `
precision highp float;
precision highp int;
const int BUCKET_ID = ${bucketIndex | 0};

uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyTopColor;
uniform vec3 uGroundBounceColor;
uniform vec3 uFogColor;
uniform vec3 uBucketHeatColor;
uniform float uViewMode;
uniform float uDitherOpacity;
uniform float uCustomRimBoost;
uniform float uCustomEmissiveBoost;

in vec3 vWorldPos;
in vec3 vLocalPos;
in vec3 vWorldNormal;
in vec4 vBaseColor;
in vec4 vPbrParams;

out vec4 outFragColor;

float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float noise3d(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash31(i), n100 = hash31(i + vec3(1,0,0)), n010 = hash31(i + vec3(0,1,0)), n110 = hash31(i + vec3(1,1,0));
  float n001 = hash31(i + vec3(0,0,1)), n101 = hash31(i + vec3(1,0,1)), n011 = hash31(i + vec3(0,1,1)), n111 = hash31(i + vec3(1,1,1));
  return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y), mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);
}

vec3 acesToneMap(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {${cutoutSnippet}
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);
  vec3 H = normalize(V + L);
  float NdotL = max(dot(N, L), 0.0);
  float NdotV = max(dot(N, V), 0.001);
  float NdotH = max(dot(N, H), 0.0);
  float VdotH = max(dot(V, H), 0.0);

  if (uViewMode >= 0.5) {
    float rim = pow(1.0 - NdotV, 2.4);
    float hemi = N.y * 0.5 + 0.5;
    vec3 hCol = uBucketHeatColor * (0.34 + 0.56 * NdotL + 0.16 * hemi) + uBucketHeatColor * rim * 0.34;
    outFragColor = vec4(pow(clamp(hCol, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
    return;
  }

  float n1 = noise3d(vLocalPos * 2.3 + vec3(float(BUCKET_ID) * 1.7));
  float n2 = noise3d(vLocalPos * 6.8 - vec3(n1 * 1.4));
  vec3 albedo = vBaseColor.rgb;
  float rough = clamp(vPbrParams.x, 0.07, 0.95);
  float metal = clamp(vPbrParams.y, 0.0, 0.98);
  vec3 sssGlow = vec3(0.0);

  if (BUCKET_ID == 0) {
    float vein = pow(1.0 - abs(sin(vLocalPos.x * 3.2 + vLocalPos.y * 2.1 + n1 * 4.2)), 5.0);
    albedo = mix(albedo, albedo * vec3(0.56, 0.59, 0.65), vein * 0.52);
    rough = clamp(rough + vein * 0.18 - (n2 - 0.5) * 0.08, 0.08, 0.92);
  } else if (BUCKET_ID == 1) {
    float strata = 0.5 + 0.5 * sin(vLocalPos.y * 14.0 + n1 * 3.2);
    albedo *= (0.88 + 0.20 * strata);
    rough = clamp(rough + (1.0 - strata) * 0.12, 0.25, 0.95);
  } else if (BUCKET_ID == 2) {
    float patina = clamp((n1 - 0.46) * 2.2 + max(0.0, N.y) * 0.22, 0.0, 0.82);
    albedo = mix(albedo * (0.90 + 0.22 * n2), vec3(0.20, 0.49, 0.41), patina);
    metal = mix(metal, 0.12, patina);
    rough = mix(rough, 0.72, patina);
  } else if (BUCKET_ID == 3) {
    albedo *= (0.92 + 0.16 * n2);
    rough = clamp(rough + (n2 - 0.5) * 0.10, 0.08, 0.55);
  } else if (BUCKET_ID == 4) {
    albedo *= (0.82 + 0.34 * n2);
  } else {
    float wrap = pow(clamp(dot(-L, N) * 0.5 + 0.5, 0.0, 1.0), 2.2);
    sssGlow = albedo * wrap * 0.26;
  }

  float baseAo = mix(0.66, 1.0, smoothstep(0.0, 0.65, vLocalPos.y)) * (0.88 + 0.12 * n2);
  vec3 F0 = mix(vec3(0.045), albedo, metal);
  float a = rough * rough;
  float a2 = a * a;
  float denom = NdotH * NdotH * (a2 - 1.0) + 1.0;
  float D = a2 / max(3.14159265 * denom * denom, 1e-5);
  float k = (rough + 1.0) * (rough + 1.0) * 0.125;
  float G = (NdotV / (NdotV * (1.0 - k) + k)) * (NdotL / (NdotL * (1.0 - k) + k));
  vec3 F = F0 + (1.0 - F0) * pow(1.0 - VdotH, 5.0);
  vec3 spec = (D * G * F) / max(4.0 * NdotV * max(NdotL, 0.001), 1e-4);
  vec3 kD = (vec3(1.0) - F) * (1.0 - metal);

  vec3 direct = (kD * albedo / 3.14159265 + spec) * uSunColor * NdotL;
  float hemi = N.y * 0.5 + 0.5;
  vec3 shIrr = mix(uGroundBounceColor, uSkyTopColor, hemi);
  vec3 reflDir = reflect(-V, N);
  vec3 envSpec = mix(uGroundBounceColor * 0.75, uSkyTopColor * 1.35, smoothstep(-0.2, 0.75, reflDir.y));
  vec3 Fenv = F0 + (max(vec3(1.0 - rough), F0) - F0) * pow(1.0 - NdotV, 5.0);
  vec3 ambient = (kD * albedo * shIrr + envSpec * Fenv * (1.0 - rough * 0.55)) * baseAo;
  vec3 rimFill = vec3(0.36, 0.54, 0.78) * pow(1.0 - NdotV, 3.2) * (uCustomRimBoost + 0.25 * (1.0 - rough)) * baseAo;
  vec3 customGlow = uBucketHeatColor * (uCustomEmissiveBoost * 0.65);

  vec3 color = direct + ambient + rimFill + sssGlow + customGlow;
  float dist = length(cameraPosition - vWorldPos);
  float fogF = 1.0 - exp(-max(0.0, dist - 22.0) * 0.0034);
  color = mix(color, uFogColor, clamp(fogF, 0.0, 0.62));
  color = pow(acesToneMap(color * 1.08), vec3(1.0 / 2.2));
  outFragColor = vec4(color, 1.0);
}
`;
}

/** 创建 6 个对应 FT_PBR_VARIANT_CATALOG[0..5] 的独立 GLSL3 ShaderMaterial，并静态校验 Opaque 0-discard。 */
export function createSrpStatueVariantMaterials(backendOrThree, sharedUniformOverrides = {}) {
  const ctx = resolveRenderingBackend(backendOrThree, backendOrThree);
  const sunVec = makeBackendVec3(ctx, 0.54, 0.72, 0.43);
  if (typeof sunVec.normalize === 'function') sunVec.normalize();
  const shared = {
    uSunDir: { value: sunVec },
    uSunColor: { value: makeBackendColorLinear(ctx, 2.75, 2.42, 1.98) },
    uSkyTopColor: { value: makeBackendColorLinear(ctx, 0.36, 0.48, 0.68) },
    uGroundBounceColor: { value: makeBackendColorLinear(ctx, 0.24, 0.20, 0.16) },
    uFogColor: { value: makeBackendColorLinear(ctx, 0.11, 0.16, 0.24) },
    uViewMode: { value: 0.0 },
    uDitherOpacity: { value: 1.0 },
    ...sharedUniformOverrides,
  };
  return SRP_VARIANT_BUCKET_META.map((bMeta, idx) => {
    const isCutout = (idx % 2) === 1;
    const fragmentShader = buildSrpStatueVariantFragmentGlsl(idx, isCutout);
    if (!isCutout && !auditOpaqueVariantEarlyZ(fragmentShader).passed) {
      throw new Error(`Opaque SRP variant bucket ${idx} violated Early-Z 0-discard rule`);
    }
    const mat = makeBackendShaderMaterial(ctx, {
      glsl3: true, vertexShader: buildSrpStatueVariantVertexGlsl(idx), fragmentShader,
      uniforms: {
        ...shared,
        uBucketHeatColor: { value: makeBackendColorLinear(ctx, bMeta.heatRgb[0], bMeta.heatRgb[1], bMeta.heatRgb[2]) },
        uCustomRimBoost: { value: 0.22 },
        uCustomEmissiveBoost: { value: 0.0 },
      },
    });
    mat.name = `FT_SRP_Variant_${bMeta.shortName}`;
    mat.customProgramCacheKey = () => bMeta.variantKey;
    mat.userData = { ftShaderVariantKey: bMeta.variantKey, bucketIndex: idx, isCutout };
    return mat;
  });
}

/** 扫描已编译 WebGLProgram，将 FtSrpPerObjectBlock 幂等绑定至指定 UBO 槽位。 */
export function bindSrpUboOnCompiledPrograms(gl, renderer, boundSet, bindingIndex = SRP_UBO_BINDING_INDEX) {
  const progs = renderer?.info?.programs;
  if (!gl || !Array.isArray(progs)) return 0;
  let newlyBound = 0;
  for (let i = 0; i < progs.length; i += 1) {
    const glProg = progs[i]?.program;
    if (!glProg || boundSet.has(glProg)) continue;
    boundSet.add(glProg);
    const blk = gl.getUniformBlockIndex(glProg, SRP_UBO_BLOCK_NAME);
    if (blk !== gl.INVALID_INDEX && blk !== 0xffffffff) {
      gl.uniformBlockBinding(glProg, blk, bindingIndex);
      newlyBound += 1;
    }
  }
  return newlyBound;
}

/** 创建雕塑剧场天空穹顶与放射石材广场地面（仅 2 个静态环境 DrawCall）。 */
export function createSrpPlazaEnvironment(backendOrThree, scene) {
  const ctx = resolveRenderingBackend(backendOrThree, backendOrThree);
  const skyGeo = makeBackendSphereGeometry(ctx, 520, 28, 16);
  const skyMat = makeBackendShaderMaterial(ctx, {
    side: FT_MATERIAL_SIDES.BACK, depthWrite: false,
    vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: 'varying vec3 vDir; void main(){ float h = clamp(vDir.y * 0.5 + 0.5, 0.0, 1.0); vec3 c = mix(vec3(0.11,0.16,0.24), vec3(0.04,0.08,0.16), pow(h, 0.72)); float sun = pow(max(dot(normalize(vDir), normalize(vec3(0.54,0.72,0.43))), 0.0), 48.0); c += vec3(0.45,0.34,0.20) * sun; gl_FragColor = vec4(c, 1.0); }',
  });
  const skyMesh = makeBackendMesh(ctx, skyGeo, skyMat);
  skyMesh.renderOrder = -10;

  const floorGeo = typeof ctx.rawThree?.CircleGeometry === 'function' ? new ctx.rawThree.CircleGeometry(360, 72) : makeBackendPlaneGeometry(ctx, 720, 720);
  floorGeo.rotateX?.(-Math.PI / 2);
  const floorMat = makeBackendShaderMaterial(ctx, {
    vertexShader: 'varying vec3 vWp; void main(){ vec4 wp = modelMatrix * vec4(position,1.0); vWp = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }',
    fragmentShader: `varying vec3 vWp;
      void main() {
        vec2 p = vWp.xz - vec2(0.0, 28.0);
        float r = length(p), a = atan(p.x, -p.y);
        float ringLine = smoothstep(0.09, 0.0, abs(fract(r / 4.35) - 0.5));
        float rayLine = smoothstep(0.012, 0.0, abs(fract(a / 0.19635) - 0.5));
        vec3 stoneA = vec3(0.17, 0.20, 0.25), stoneB = vec3(0.22, 0.25, 0.30);
        float tile = mod(floor(r / 4.35) + floor(a / 0.19635), 2.0);
        vec3 col = mix(stoneA, stoneB, tile * 0.55) * (1.0 - ringLine * 0.28 - rayLine * 0.18);
        float fog = 1.0 - exp(-max(0.0, length(cameraPosition - vWp) - 24.0) * 0.0038);
        col = mix(col, vec3(0.11, 0.16, 0.24), clamp(fog, 0.0, 0.78));
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const floorMesh = makeBackendMesh(ctx, floorGeo, floorMat);
  floorMesh.position.y = 0; floorMesh.renderOrder = -5;
  scene.add(skyMesh); scene.add(floorMesh);
  return { skyMesh, floorMesh, dispose() { skyGeo.dispose?.(); skyMat.dispose?.(); floorGeo.dispose?.(); floorMat.dispose?.(); } };
}
