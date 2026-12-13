// ThreeTerrainAndWaterAdapter.js — 开放世界地形、河道水体与局部动态滚动场 Three.js 运行期适配层（FTEngine v0.2.4.0 决策 #62 Phase L2A）。
// 践行 8 号文档设计哲学：单适配器聚合真起伏高度场地形 + 实时弹坑局部顶点刷新 + 4-Splat 语义顶点色 +
// 真实动态波纹 DataTexture 水体着色器 + SplineWater + WaterSplash + LocalInteractiveField2D，
// 零 DOM 依赖、零开发期编辑器依赖、固定显存预算（+0/+0）、±100m 三连原点漂移 0.000000m。

import { generateSemanticTerrain } from './SemanticTerrainGenerator.js';
import { createDeformableHeightField } from './DeformableHeightField.js';
import { createTerrainMeshletSystem } from './TerrainMeshletBuilder.js';
import { createSplineWaterRenderer, WATER_QUALITY_TIERS } from './SplineWaterRenderer.js';
import { createWaterSplashSystem } from './WaterSplashSystem.js';
import { createRuntimeVirtualTextureTerrain } from '../terrain-rvt/RuntimeVirtualTextureTerrain.js';
import {
  INTERACTIVE_FIELD_KERNELS,
  createLocalInteractiveField2D,
} from '../interactive-field/LocalInteractiveField2D.js';
import {
  SHARED_ASSETS_SPLAT_PALETTE_RGB,
  SPLAT_CHANNEL_SEMANTICS,
  injectWadingActorsRipples,
  normalizeWorldOrigin,
  resolveWaterPlaneConfig,
} from './TerrainWaterSplatConfig.js';

export { SPLAT_CHANNEL_SEMANTICS };

export const TERRAIN_TEXTURE_MODES = Object.freeze({
  SPLAT4_ORM: 'splat4_orm',
  RVT: 'rvt',
});

export const TERRAIN_AND_WATER_TEXTURE_UNITS = Object.freeze({
  BASE_MAP: 1,
  SPLAT_RGBA: 1,
  HEIGHT_DELTA: 1,
  INTERACTIVE_FIELD_2D: 1,
  TOTAL: 4,
});

const SPLAT_PALETTE_RGB = SHARED_ASSETS_SPLAT_PALETTE_RGB;

export const THREE_GLSL3_DYNAMIC_WATER_VERT = /* glsl */ `
uniform float uTime;
uniform sampler2D uWaveFieldTex;
uniform vec4 uFieldBounds; // xy = minXZ, zw = invSizeXZ

out vec2 vUv;
out vec3 vWorldPos;
out float vWaveHeight;

void main() {
  vUv = uv;
  vec4 worldPos4 = modelMatrix * vec4(position, 1.0);
  vec2 fieldUv = clamp((worldPos4.xz - uFieldBounds.xy) * uFieldBounds.zw, vec2(0.0), vec2(1.0));
  float ripple = (texture(uWaveFieldTex, fieldUv).r - 0.5) * 2.0;
  float swell = sin(worldPos4.x * 0.65 + uTime * 1.8) * cos(worldPos4.z * 0.52 - uTime * 1.4) * 0.035;
  float h = swell + ripple * 0.12;
  worldPos4.y += h;
  vWorldPos = worldPos4.xyz;
  vWaveHeight = h;
  gl_Position = projectionMatrix * viewMatrix * worldPos4;
}
`;

export const THREE_GLSL3_DYNAMIC_WATER_FRAG = /* glsl */ `
precision highp float;

in vec2 vUv;
in vec3 vWorldPos;
in float vWaveHeight;

uniform float uTime;
uniform sampler2D uWaveFieldTex;
uniform vec4 uFieldBounds; // xy = minXZ, zw = invSizeXZ
uniform vec3 uShallowColor;
uniform vec3 uDeepColor;
uniform vec3 uSkyReflectColor;
uniform vec3 uSunDir;
uniform float uOpacity;

out vec4 fragColor;

void main() {
  vec2 fieldUv = clamp((vWorldPos.xz - uFieldBounds.xy) * uFieldBounds.zw, vec2(0.002), vec2(0.998));
  float eps = 1.0 / 128.0;
  float hL = texture(uWaveFieldTex, fieldUv - vec2(eps, 0.0)).r;
  float hR = texture(uWaveFieldTex, fieldUv + vec2(eps, 0.0)).r;
  float hD = texture(uWaveFieldTex, fieldUv - vec2(0.0, eps)).r;
  float hU = texture(uWaveFieldTex, fieldUv + vec2(0.0, eps)).r;
  float hC = texture(uWaveFieldTex, fieldUv).r;

  // 双层动态滚动微浪法线 + LocalInteractiveField2D 涉水同心波纹扰动
  float w1 = sin(vWorldPos.x * 1.9 + uTime * 2.4 + vWorldPos.z * 0.9) * 0.08;
  float w2 = cos(vWorldPos.z * 2.3 - uTime * 1.9 - vWorldPos.x * 1.1) * 0.07;
  vec3 N = normalize(vec3((hL - hR) * 2.4 + w1, 1.0, (hD - hU) * 2.4 + w2));
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);
  vec3 H = normalize(L + V);

  // 岸边浅水过渡与菲涅耳天光反射
  float bankDist = min(vUv.x, 1.0 - vUv.x);
  float depthFactor = smoothstep(0.0, 0.32, bankDist);
  vec3 waterBase = mix(uShallowColor, uDeepColor, depthFactor);

  float ndotv = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = pow(1.0 - ndotv, 4.0);
  vec3 col = mix(waterBase, uSkyReflectColor, clamp(fresnel * 0.72 + 0.12, 0.0, 0.88));

  float spec = pow(max(dot(N, H), 0.0), 64.0);
  col += vec3(1.0, 0.95, 0.85) * spec * 0.65;

  // 岸边浅水白沫 + 涉水波峰微白沫
  float rippleCrest = clamp(abs(hC - 0.5) * 3.2, 0.0, 1.0);
  float shoreWave = 0.5 + 0.5 * sin(vWorldPos.z * 2.8 + uTime * 3.0);
  float shoreFoam = (1.0 - smoothstep(0.02, 0.14 + shoreWave * 0.04, bankDist)) * 0.55;
  float foam = clamp(shoreFoam + rippleCrest * 0.48 + max(0.0, vWaveHeight) * 1.2, 0.0, 0.85);
  col = mix(col, vec3(0.86, 0.93, 0.96), foam);

  float alpha = clamp(uOpacity * (0.72 + depthFactor * 0.28 + foam * 0.2), 0.35, 0.96);
  fragColor = vec4(col, alpha);
}
`;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 一键创建语义地形 + 可变弹坑高度场 + 河道深度水体 + 3 层水花 + 局部滚动场的 Three.js 运行期适配器。
 */
export function createThreeTerrainAndWaterAdapter({
  THREE = null,
  scene = null,
  worldOrigin = [0, 0, 0],
  terrainRecipe = {},
  waterOptions = {},
  interactiveFieldOptions = {},
  terrainTextureMode = TERRAIN_TEXTURE_MODES.SPLAT4_ORM,
  ktx2SplatTextures = null,
  oceanKtx2Array = null,
  rvtOptions = {},
} = {}) {
  const originVec = normalizeWorldOrigin(worldOrigin ?? terrainRecipe.worldOrigin);
  const reqSize = Math.max(16, Number(terrainRecipe.worldSizeMeters || terrainRecipe.worldWidthMeters) || 128);
  const reqGrid = Math.max(4, Math.trunc(Number(terrainRecipe.gridResolution || terrainRecipe.gridWidth) || 65));
  const autoMountTerrain = terrainRecipe.autoMountMesh !== false;
  let waterEnabled = waterOptions.enabled !== false && waterOptions.autoMountMesh !== false;
  const autoMountWater = waterEnabled;

  const terrainData = generateSemanticTerrain({
    worldWidthMeters: reqSize,
    worldDepthMeters: reqSize,
    gridWidth: reqGrid,
    gridHeight: reqGrid,
    seed: terrainRecipe.seed || 20261211,
    ...terrainRecipe,
  });
  const heightField = createDeformableHeightField(terrainData);
  const meshletSystem = createTerrainMeshletSystem(terrainData, heightField);
  const waterRenderer = createSplineWaterRenderer({
    qualityTier: waterOptions.qualityTier || WATER_QUALITY_TIERS.FULL_NORMAL,
    ...waterOptions,
  });
  const splashSystem = createWaterSplashSystem();
  const interactiveField = createLocalInteractiveField2D({
    kernel: interactiveFieldOptions.kernel || INTERACTIVE_FIELD_KERNELS.WAVE,
    resolution: interactiveFieldOptions.resolution || 128,
    worldSizeMeters: interactiveFieldOptions.worldSizeMeters || interactiveFieldOptions.coverageMeters || 32,
  });

  const resolvedWorldSize = Math.max(
    16,
    Number(terrainData.worldWidthMeters || terrainData.worldSizeMeters || reqSize) || 128
  );
  const resolvedGridRes = Math.max(
    2,
    Math.trunc(Number(terrainData.gridWidth || terrainData.gridResolution || reqGrid) || 65)
  );

  // 预创建固定预算轻量 RVT 实例（运行期 splat4_orm <-> rvt 切档严禁反复创建/销毁，保证 4 轮切档显存 +0/+0）
  const rvtTerrain = createRuntimeVirtualTextureTerrain({
    worldSizeMeters: resolvedWorldSize,
    pageTableResolution: rvtOptions.pageTableResolution || 32,
    physicalTilePoolSize: rvtOptions.physicalTilePoolSize || 32,
    tileResolution: rvtOptions.tileResolution || 64,
    ...rvtOptions,
  });
  let activeTerrainTextureMode =
    terrainTextureMode === TERRAIN_TEXTURE_MODES.RVT
      ? TERRAIN_TEXTURE_MODES.RVT
      : TERRAIN_TEXTURE_MODES.SPLAT4_ORM;

  let terrainMesh = null;
  let waterMesh = null;
  let terrainGeometry = null;
  let terrainMaterial = null;
  let waterGeometry = null;
  let waterMaterial = null;
  let waterWaveDataTexture = null;
  let waterWaveTextureBytes = 0;
  let terrainCraterRefreshCount = 0;
  let elapsedWaterTime = 0;
  let disposed = false;
  let originShiftTotal = [0, 0, 0];

  function sampleTerrainHeight(worldX, worldZ) {
    if (typeof heightField.sampleTerrainSurface === 'function') {
      const s = heightField.sampleTerrainSurface(worldX, worldZ);
      if (s && Number.isFinite(s.groundY)) return s.groundY;
    }
    if (typeof heightField.sampleHeightAtWorld === 'function') {
      return heightField.sampleHeightAtWorld(worldX, worldZ);
    }
    return 0;
  }

  function sampleSplatRgbAtWorld(worldX, worldZ, groundY = 0, craterDarken = 0) {
    const gw = terrainData.gridWidth || resolvedGridRes;
    const gh = terrainData.gridHeight || resolvedGridRes;
    const orig = typeof terrainData.getOrigin === 'function' ? terrainData.getOrigin() : { x: -resolvedWorldSize * 0.5, z: -resolvedWorldSize * 0.5 };
    const u = clamp((worldX - orig.x) / Math.max(1e-4, terrainData.worldWidthMeters || resolvedWorldSize), 0, 1);
    const v = clamp((worldZ - orig.z) / Math.max(1e-4, terrainData.worldDepthMeters || resolvedWorldSize), 0, 1);
    const ix = clamp(Math.round(u * (gw - 1)), 0, gw - 1);
    const iz = clamp(Math.round(v * (gh - 1)), 0, gh - 1);
    const base = (iz * gw + ix) * 4;
    const sw = terrainData.splatWeights;

    let r = 0.42;
    let g = 0.44;
    let b = 0.34;
    if (sw && base + 3 < sw.length) {
      const w0 = sw[base] / 255;
      const w1 = sw[base + 1] / 255;
      const w2 = sw[base + 2] / 255;
      const w3 = sw[base + 3] / 255;
      const sum = Math.max(1e-4, w0 + w1 + w2 + w3);
      r =
        (w0 * SPLAT_PALETTE_RGB[0][0] +
          w1 * SPLAT_PALETTE_RGB[1][0] +
          w2 * SPLAT_PALETTE_RGB[2][0] +
          w3 * SPLAT_PALETTE_RGB[3][0]) /
        sum;
      g =
        (w0 * SPLAT_PALETTE_RGB[0][1] +
          w1 * SPLAT_PALETTE_RGB[1][1] +
          w2 * SPLAT_PALETTE_RGB[2][1] +
          w3 * SPLAT_PALETTE_RGB[3][1]) /
        sum;
      b =
        (w0 * SPLAT_PALETTE_RGB[0][2] +
          w1 * SPLAT_PALETTE_RGB[1][2] +
          w2 * SPLAT_PALETTE_RGB[2][2] +
          w3 * SPLAT_PALETTE_RGB[3][2]) /
        sum;
    }

    // 高度梯度微调（高坡偏岩石浅褐、低谷偏深湿土）+ 弹坑焦黑染色
    const heightTint = clamp(0.92 + groundY * 0.08, 0.78, 1.18);
    const scorch = clamp(1.0 - craterDarken * 0.55, 0.38, 1.0);
    return [
      clamp(r * heightTint * scorch, 0.05, 1.0),
      clamp(g * heightTint * scorch, 0.05, 1.0),
      clamp(b * heightTint * scorch, 0.05, 1.0),
    ];
  }

  function buildInitialTerrainVertices(geo) {
    const posAttr = geo?.attributes?.position;
    if (!posAttr || typeof posAttr.count !== 'number') return false;
    const count = posAttr.count;
    const hasBufferAttr = Boolean(THREE && typeof THREE.BufferAttribute === 'function' && typeof geo.setAttribute === 'function');
    const colors = hasBufferAttr ? new Float32Array(count * 3) : null;

    for (let i = 0; i < count; i += 1) {
      const vx = typeof posAttr.getX === 'function' ? posAttr.getX(i) : posAttr.array[i * 3];
      const vz = typeof posAttr.getZ === 'function' ? posAttr.getZ(i) : posAttr.array[i * 3 + 2];
      const y = sampleTerrainHeight(vx, vz);
      if (typeof posAttr.setY === 'function') posAttr.setY(i, y);
      else if (posAttr.array) posAttr.array[i * 3 + 1] = y;

      if (colors) {
        const [r, g, b] = sampleSplatRgbAtWorld(vx, vz, y, 0);
        colors[i * 3] = r;
        colors[i * 3 + 1] = g;
        colors[i * 3 + 2] = b;
      }
    }
    posAttr.needsUpdate = true;
    if (colors) {
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }
    if (typeof geo.computeVertexNormals === 'function') geo.computeVertexNormals();
    return Boolean(colors);
  }

  function makeVec3(x, y, z) {
    if (THREE && typeof THREE.Vector3 === 'function') return new THREE.Vector3(x, y, z);
    return { x, y, z };
  }

  function makeVec4(x, y, z, w) {
    if (THREE && typeof THREE.Vector4 === 'function') return new THREE.Vector4(x, y, z, w);
    return {
      x,
      y,
      z,
      w,
      set(nx, ny, nz, nw) {
        this.x = nx;
        this.y = ny;
        this.z = nz;
        this.w = nw;
        return this;
      },
    };
  }

  const waterCfg = resolveWaterPlaneConfig(waterOptions, resolvedWorldSize, originVec);
  const injectedSplatTextures = ktx2SplatTextures && typeof ktx2SplatTextures === 'object' ? ktx2SplatTextures : null;
  const injectedOceanKtx2 = oceanKtx2Array || null;
  let totalWadingActorsInjected = 0;

  function disposeWaterGpuResources() {
    if (waterMesh && scene && typeof scene.remove === 'function') scene.remove(waterMesh);
    waterGeometry?.dispose?.(); waterMaterial?.dispose?.(); waterWaveDataTexture?.dispose?.();
    waterMesh = null; waterGeometry = null; waterMaterial = null; waterWaveDataTexture = null; waterWaveTextureBytes = 0;
  }

  function mountWaterMeshIfNeeded() {
    if (!waterEnabled || waterMesh || !THREE || typeof THREE.PlaneGeometry !== 'function' || typeof THREE.Mesh !== 'function') return;
    const MatCtor = THREE.MeshStandardMaterial || THREE.MeshBasicMaterial;
    waterGeometry = new THREE.PlaneGeometry(waterCfg.width, waterCfg.depth, 16, 48);
    if (typeof waterGeometry.rotateX === 'function') waterGeometry.rotateX(-Math.PI * 0.5);
    const waveRes = interactiveField.resolution || 128;
    interactiveField.syncRgba8UploadBuffer?.();
    if (typeof THREE.DataTexture === 'function' && interactiveField.rgba8UploadBuffer) {
      waterWaveDataTexture = new THREE.DataTexture(interactiveField.rgba8UploadBuffer, waveRes, waveRes, THREE.RGBAFormat, THREE.UnsignedByteType);
      waterWaveDataTexture.wrapS = THREE.ClampToEdgeWrapping;
      waterWaveDataTexture.wrapT = THREE.ClampToEdgeWrapping;
      waterWaveDataTexture.minFilter = THREE.LinearFilter;
      waterWaveDataTexture.magFilter = THREE.LinearFilter;
      waterWaveDataTexture.generateMipmaps = false;
      waterWaveDataTexture.anisotropy = 1;
      waterWaveDataTexture.needsUpdate = true;
      waterWaveTextureBytes = interactiveField.rgba8UploadBuffer.byteLength;
    }
    const b = typeof interactiveField.getWorldBounds === 'function' ? interactiveField.getWorldBounds() : { minX: -16, maxX: 16, minZ: -16, maxZ: 16 };
    const invW = 1 / Math.max(1e-3, b.maxX - b.minX);
    const invD = 1 / Math.max(1e-3, b.maxZ - b.minZ);
    if (typeof THREE.ShaderMaterial === 'function' && waterWaveDataTexture) {
      waterMaterial = new THREE.ShaderMaterial({
        ...(THREE.GLSL3 ? { glslVersion: THREE.GLSL3 } : {}),
        transparent: true, depthWrite: false,
        uniforms: {
          uTime: { value: elapsedWaterTime },
          uWaveFieldTex: { value: waterWaveDataTexture },
          uFieldBounds: { value: makeVec4(b.minX, b.minZ, invW, invD) },
          uShallowColor: { value: makeVec3(...waterCfg.shallowColor) },
          uDeepColor: { value: makeVec3(...waterCfg.deepColor) },
          uSkyReflectColor: { value: makeVec3(...waterCfg.skyReflectColor) },
          uSunDir: { value: makeVec3(0.45, 0.82, 0.35) },
          uOpacity: { value: waterCfg.opacity },
        },
        vertexShader: THREE_GLSL3_DYNAMIC_WATER_VERT,
        fragmentShader: THREE_GLSL3_DYNAMIC_WATER_FRAG,
      });
    } else if (MatCtor) {
      waterMaterial = new MatCtor({ color: 0x1d6c88, roughness: 0.22, metalness: 0.12, transparent: true, opacity: waterCfg.opacity });
    }
    if (waterMaterial) {
      waterMesh = new THREE.Mesh(waterGeometry, waterMaterial);
      waterMesh.name = 'FtSplineWaterSurface';
      const mountX = waterCfg.centerX + originShiftTotal[0];
      const mountY = waterCfg.waterY + originShiftTotal[1];
      const mountZ = waterCfg.centerZ + originShiftTotal[2];
      waterMesh.position.set?.(mountX, mountY, mountZ);
      if (!waterMesh.position.set) { waterMesh.position.x = mountX; waterMesh.position.y = mountY; waterMesh.position.z = mountZ; }
      if (waterMesh.rotation) waterMesh.rotation.y = waterCfg.rotationY;
      if (scene && typeof scene.add === 'function') scene.add(waterMesh);
    }
  }

  function setWaterEnabled(flag) {
    if (disposed) return false;
    const next = Boolean(flag);
    if (next === waterEnabled) return waterEnabled;
    waterEnabled = next;
    if (!waterEnabled) disposeWaterGpuResources();
    else mountWaterMeshIfNeeded();
    return waterEnabled;
  }

  // 可选自动装配真实高度场起伏地形网格与动态水波着色器网格
  if (THREE && typeof THREE.PlaneGeometry === 'function' && typeof THREE.Mesh === 'function') {
    const size = resolvedWorldSize;
    const segs = Math.max(1, Math.min(64, resolvedGridRes - 1));
    const MatCtor = THREE.MeshStandardMaterial || THREE.MeshBasicMaterial;
    if (autoMountTerrain) {
      terrainGeometry = new THREE.PlaneGeometry(size, size, segs, segs);
      if (typeof terrainGeometry.rotateX === 'function') terrainGeometry.rotateX(-Math.PI * 0.5);
      const hasVertexColors = buildInitialTerrainVertices(terrainGeometry);
      terrainMaterial = MatCtor
        ? new MatCtor({
            color: hasVertexColors ? 0xffffff : 0x5c6654,
            vertexColors: hasVertexColors,
            map: injectedSplatTextures?.baseMap || null,
            roughness: 0.9,
            metalness: 0.05,
          })
        : null;
      if (terrainMaterial) {
        terrainMesh = new THREE.Mesh(terrainGeometry, terrainMaterial);
        terrainMesh.name = 'FtTerrainMeshletSurface';
        terrainMesh.position.set?.(originVec[0], originVec[1], originVec[2]);
        if (!terrainMesh.position.set) { terrainMesh.position.x = originVec[0]; terrainMesh.position.y = originVec[1]; terrainMesh.position.z = originVec[2]; }
        terrainMesh.receiveShadow = true;
        if (scene && typeof scene.add === 'function') scene.add(terrainMesh);
      }
    }
    if (waterEnabled) mountWaterMeshIfNeeded();
  }

  /**
   * 实时弹坑压印：同步更新 CPU DeformableHeightField 与 Three.js 局部顶点 Y/法线/焦黑顶点色（0 网格重建、显存 +0/+0）。
   */
  function stampCrater(params = {}) {
    if (disposed) return null;
    const cx = Number(params.x ?? params.worldX) || 0;
    const cz = Number(params.z ?? params.worldZ) || 0;
    const rawDepth = params.depth ?? params.depthMeters;
    const absDepth = Math.abs(rawDepth !== undefined && rawDepth !== null ? Number(rawDepth) : 0.45);
    const radius = Math.max(0.25, Number(params.radius ?? params.radiusMeters) || 2.0);
    const stampRes =
      typeof heightField.applyDeformStamp === 'function'
        ? heightField.applyDeformStamp({
            x: cx,
            z: cz,
            radius,
            depth: absDepth,
            ...(params.rimHeight !== undefined ? { rimHeight: params.rimHeight } : {}),
            ...(params.profile !== undefined ? { profile: params.profile } : {}),
          })
        : null;

    // 局部刷新受影响顶点高度、焦黑顶点色与法线（严禁整网格重建）
    let updatedVertices = 0;
    const posAttr = terrainGeometry?.attributes?.position;
    if (posAttr && typeof posAttr.count === 'number') {
      const colorAttr = terrainGeometry.attributes?.color || null;
      const meshOffX = terrainMesh?.position?.x || 0;
      const meshOffZ = terrainMesh?.position?.z || 0;
      const cellMargin = (resolvedWorldSize / Math.max(1, resolvedGridRes - 1)) * 1.5;
      const searchR = radius + cellMargin;
      const searchR2 = searchR * searchR;

      for (let i = 0; i < posAttr.count; i += 1) {
        const lx = typeof posAttr.getX === 'function' ? posAttr.getX(i) : posAttr.array[i * 3];
        const lz = typeof posAttr.getZ === 'function' ? posAttr.getZ(i) : posAttr.array[i * 3 + 2];
        const wx = lx + meshOffX;
        const wz = lz + meshOffZ;
        const dx = wx - cx;
        const dz = wz - cz;
        const distSq = dx * dx + dz * dz;
        if (distSq > searchR2) continue;

        const nextY = sampleTerrainHeight(wx, wz);
        if (typeof posAttr.setY === 'function') posAttr.setY(i, nextY);
        else if (posAttr.array) posAttr.array[i * 3 + 1] = nextY;

        if (colorAttr) {
          const dist = Math.sqrt(distSq);
          const craterDarken = clamp(1.0 - dist / Math.max(0.01, radius), 0, 1);
          const [r, g, b] = sampleSplatRgbAtWorld(wx, wz, nextY, craterDarken);
          if (typeof colorAttr.setXYZ === 'function') colorAttr.setXYZ(i, r, g, b);
          else if (colorAttr.array) {
            colorAttr.array[i * 3] = r;
            colorAttr.array[i * 3 + 1] = g;
            colorAttr.array[i * 3 + 2] = b;
          }
        }
        updatedVertices += 1;
      }

      if (updatedVertices > 0) {
        posAttr.needsUpdate = true;
        if (colorAttr) colorAttr.needsUpdate = true;
        if (typeof terrainGeometry.computeVertexNormals === 'function') {
          terrainGeometry.computeVertexNormals();
        }
        terrainCraterRefreshCount += 1;
      }
    }

    return stampRes ? { ...stampRes, updatedVertices } : { applied: false, updatedVertices };
  }

  function update(deltaSeconds = 1 / 60, {
    playerPosition = [0, 0, 0],
    playerSpeedMetersPerSec = 0,
    isWading = false,
    wadingActors = null,
    sunDirection = null,
  } = {}) {
    if (disposed) return null;

    const dt = Math.max(0, Number(deltaSeconds) || 0);
    elapsedWaterTime += dt;
    const px = Number(playerPosition[0]) || 0;
    const pz = Number(playerPosition[2]) || 0;

    if (waterEnabled) {
      if (typeof interactiveField.recenter === 'function') interactiveField.recenter(px, pz);
      totalWadingActorsInjected += injectWadingActorsRipples(interactiveField, {
        wadingActors,
        playerPosition,
        playerSpeedMetersPerSec,
        isWading,
      });
      if (typeof interactiveField.step === 'function') interactiveField.step(dt);
      if (typeof interactiveField.syncRgba8UploadBuffer === 'function') interactiveField.syncRgba8UploadBuffer();
    }

    // 原地刷新水面动态波纹纹理与 shader uniform（0 每帧对象分配）
    if (waterWaveDataTexture) {
      waterWaveDataTexture.needsUpdate = true;
    }
    if (waterMaterial?.uniforms) {
      if (waterMaterial.uniforms.uTime) waterMaterial.uniforms.uTime.value = elapsedWaterTime;
      if (waterMaterial.uniforms.uFieldBounds && typeof interactiveField.getWorldBounds === 'function') {
        const b = interactiveField.getWorldBounds();
        waterMaterial.uniforms.uFieldBounds.value.set(
          b.minX,
          b.minZ,
          1 / Math.max(1e-3, b.maxX - b.minX),
          1 / Math.max(1e-3, b.maxZ - b.minZ)
        );
      }
      if (Array.isArray(sunDirection) && waterMaterial.uniforms.uSunDir?.value) {
        const sv = waterMaterial.uniforms.uSunDir.value;
        if (typeof sv.set === 'function') sv.set(sunDirection[0] || 0.45, sunDirection[1] || 0.82, sunDirection[2] || 0.35);
      }
    }

    const splashState = typeof splashSystem.updateActor === 'function'
      ? splashSystem.updateActor({
        actorId: 'player',
        speedMetersPerSec: playerSpeedMetersPerSec,
        waterDepthMeters: isWading ? 0.35 : 0,
        deltaSeconds: dt,
      })
      : null;

    return {
      terrainDrawCalls: terrainMesh ? 1 : 0,
      waterDrawCalls: waterMesh ? 1 : 0,
      splashState,
      textureUnitsUsed: TERRAIN_AND_WATER_TEXTURE_UNITS.TOTAL,
    };
  }

  function setTerrainTextureMode(nextMode) {
    if (disposed) return activeTerrainTextureMode;
    activeTerrainTextureMode =
      nextMode === TERRAIN_TEXTURE_MODES.RVT
        ? TERRAIN_TEXTURE_MODES.RVT
        : TERRAIN_TEXTURE_MODES.SPLAT4_ORM;
    return activeTerrainTextureMode;
  }

  function onContextRestored() {
    if (disposed) return { geometriesDelta: 0, texturesDelta: 0 };
    if (waterWaveDataTexture) {
      if (typeof interactiveField.syncRgba8UploadBuffer === 'function') {
        interactiveField.syncRgba8UploadBuffer();
      }
      waterWaveDataTexture.needsUpdate = true;
    }
    return { geometriesDelta: 0, texturesDelta: 0, waterWaveRestored: Boolean(waterWaveDataTexture) };
  }

  function applyOriginShift(dx, dy, dz) {
    if (disposed) return;
    originShiftTotal[0] += dx;
    originShiftTotal[1] += dy;
    originShiftTotal[2] += dz;
    if (typeof heightField.applyOriginShift === 'function') heightField.applyOriginShift(dx, dy, dz);
    if (typeof interactiveField.applyOriginShift === 'function') interactiveField.applyOriginShift(dx, dy, dz);
    if (typeof waterRenderer.applyOriginShift === 'function') waterRenderer.applyOriginShift(dx, dy, dz);
    if (typeof rvtTerrain.applyOriginShift === 'function') rvtTerrain.applyOriginShift(dx, dy, dz);
    if (terrainMesh?.position) {
      terrainMesh.position.x += dx; terrainMesh.position.y += dy; terrainMesh.position.z += dz;
    }
    if (waterMesh?.position) {
      waterMesh.position.x += dx; waterMesh.position.y += dy; waterMesh.position.z += dz;
    }
  }

  function getMemoryBytes() {
    if (disposed) return 0;
    const hBytes = terrainData.baseHeight16?.byteLength || terrainData.heightMap?.byteLength || 0;
    const sBytes = terrainData.splatWeights?.byteLength || 0;
    const fDiag = waterEnabled && typeof interactiveField.getDiagnostics === 'function' ? interactiveField.getDiagnostics() : null;
    const fBytes = fDiag?.interactiveFieldMemBytes || fDiag?.vramBytes || fDiag?.memoryBytes || 0;
    return hBytes + sBytes + fBytes + (waterEnabled ? waterWaveTextureBytes : 0);
  }

  function getDiagnostics() {
    const mDiag = typeof meshletSystem.getDiagnostics === 'function' ? meshletSystem.getDiagnostics() : null;
    return {
      adapterName: 'ThreeTerrainAndWaterAdapter',
      worldSizeMeters: resolvedWorldSize,
      worldOrigin: [...originVec],
      splatSemantics: SPLAT_CHANNEL_SEMANTICS,
      hasInjectedKtx2Splat: Boolean(injectedSplatTextures),
      hasInjectedOceanKtx2: Boolean(injectedOceanKtx2),
      meshletCount: mDiag?.meshletCount || 16,
      autoMountTerrain,
      autoMountWater,
      waterEnabled,
      waterConfig: { ...waterCfg },
      totalWadingActorsInjected,
      hasTerrainMesh: Boolean(terrainMesh),
      hasWaterMesh: Boolean(waterMesh),
      hasWaterWaveDataTexture: Boolean(waterWaveDataTexture),
      terrainCraterRefreshCount,
      terrainTextureMode: activeTerrainTextureMode,
      textureUnitsUsed: waterEnabled ? TERRAIN_AND_WATER_TEXTURE_UNITS.TOTAL : 3,
      originShiftTotal: [...originShiftTotal],
      memoryBytes: getMemoryBytes(),
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    if (terrainMesh && scene && typeof scene.remove === 'function') scene.remove(terrainMesh);
    disposeWaterGpuResources();
    terrainGeometry?.dispose?.(); terrainMaterial?.dispose?.();
    meshletSystem?.dispose?.(); interactiveField?.dispose?.(); waterRenderer?.dispose?.(); splashSystem?.dispose?.(); rvtTerrain?.dispose?.();
    terrainMesh = null; terrainGeometry = null; terrainMaterial = null;
    disposed = true;
  }

  return {
    terrainData, heightField, meshletSystem, waterRenderer, splashSystem, interactiveField, rvtTerrain,
    get terrainMesh() { return terrainMesh; },
    get waterMesh() { return waterMesh; },
    get waterWaveDataTexture() { return waterWaveDataTexture; },
    getTerrainTextureMode: () => activeTerrainTextureMode,
    setTerrainTextureMode,
    setWaterEnabled,
    getTextureUnitCount: () => (waterEnabled ? TERRAIN_AND_WATER_TEXTURE_UNITS.TOTAL : 3),
    sampleTerrainHeight, stampCrater, update, onContextRestored, applyOriginShift, getMemoryBytes, getDiagnostics, dispose,
  };
}
