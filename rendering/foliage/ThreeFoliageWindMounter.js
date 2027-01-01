// ThreeFoliageWindMounter.js — L2 植被域真 Three.js 1-DC InstancedMesh 草浪风摆 + 角色踩草弯折薄挂载器（FTEngine v0.4.1.0 · Phase G-B 收敛 FTGraphics <= 350L）。
// 核心纪律：
//   1. 全片草丛严格 1 DrawCall（THREE.InstancedMesh），GPU 顶点着色器直算 SmoothTriangleWave 宏观草浪与角色踩草径向倒伏弯折；
//   2. 统一消费 FTGraphics（支持可选注入 graphics，未传时 createFTGraphicsSync 零破坏兜底），0 硬件 AdditiveBlending、enabled: false 时 0 VRAM / 0 DC、±100m 漂移与 4 轮 +0/+0。

import { SAFE_BLEND_INTENTS } from '../common/GpuTextureAndBufferTools.js';
import { createFTGraphicsSync } from '../graphics/FtGraphicsContext.js';
import {
  resolveRenderingBackend, makeBackendBufferGeometry, makeBackendBufferAttribute,
  makeBackendVec2, makeBackendVec3, makeBackendColor, makeBackendMat4,
  makeBackendShaderMaterialWithBlending, makeBackendInstancedMesh, makeBackendMesh,
  makeBackendObject3D, hasBackendInstancedMeshCtor,
} from '../../backend-adapter/index.js';

export const THREE_GLSL3_FOLIAGE_GRASS_VERT = /* glsl */ `
uniform float uTime;
uniform vec2 uWindDir;
uniform float uWindStrength;
uniform vec2 uOriginOffset;
uniform vec3 uTramplePos;
uniform float uTrampleRadius;
uniform float uTrampleStrength;

out vec2 vUv;
out float vTipWeight;
out float vWaveTone;

float ftSmoothTriWave(float x) {
  float tri = abs(fract(x + 0.5) * 2.0 - 1.0);
  return tri * tri * (3.0 - 2.0 * tri);
}

void main() {
  vUv = uv;
  float tipWeight = clamp(uv.y, 0.0, 1.0);
  vTipWeight = tipWeight;

  vec4 instWorld = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);

  vec2 gxz = instWorld.xz - uOriginOffset;
  vec2 wDir = normalize(uWindDir + vec2(1e-5, 0.0));
  float proj = dot(gxz, wDir);
  float macroWave = ftSmoothTriWave(proj * 0.16 - uTime * (0.45 + uWindStrength * 0.55));
  float gustWave = 0.5 + 0.5 * sin(gxz.x * 0.11 + gxz.y * 0.15 - uTime * 1.4);
  float bend = (macroWave * 0.72 + gustWave * 0.28) * max(0.0, uWindStrength) * tipWeight * tipWeight;

  worldPos.x += wDir.x * bend * 0.42;
  worldPos.y -= bend * bend * 0.12;
  worldPos.z += wDir.y * bend * 0.42;

  // 角色/机甲踩草径向倒伏弯折
  vec2 toBlade = instWorld.xz - uTramplePos.xz;
  float dist = length(toBlade);
  float trample = (1.0 - smoothstep(0.05, max(0.2, uTrampleRadius), dist)) * clamp(uTrampleStrength, 0.0, 1.0) * tipWeight;
  if (trample > 0.001) {
    vec2 pushDir = dist > 1e-4 ? (toBlade / dist) : vec2(1.0, 0.0);
    worldPos.x += pushDir.x * trample * 0.52;
    worldPos.z += pushDir.y * trample * 0.52;
    worldPos.y -= trample * 0.36;
  }

  vWaveTone = clamp(macroWave * 0.7 + gustWave * 0.3, 0.0, 1.0);
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

export const THREE_GLSL3_FOLIAGE_GRASS_FRAG = /* glsl */ `
precision highp float;

in vec2 vUv;
in float vTipWeight;
in float vWaveTone;

uniform vec3 uBaseColor;
uniform vec3 uTipColor;

out vec4 fragColor;

void main() {
  float bladeMask = 1.0 - smoothstep(0.32 * (1.0 - vTipWeight * 0.78), 0.5, abs(vUv.x - 0.5));
  if (bladeMask < 0.15) discard;
  vec3 col = mix(uBaseColor, uTipColor, pow(vTipWeight, 0.85));
  col *= (0.82 + 0.34 * vWaveTone);
  fragColor = vec4(col, 1.0);
}
`;

function createDeterministicPrng(seed = 20261213) {
  let a = (Math.trunc(Number(seed) || 20261213) >>> 0) || 1;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildCrossedGrassBladeGeometry(backendCtx, bladeWidth = 0.18, bladeHeight = 0.68) {
  const hw = bladeWidth * 0.5;
  const hh = bladeHeight;
  // 双十字交叉草片（2 组 4 顶点共 8 顶点、4 三角形），保证全视角丰满不纸片
  const positions = new Float32Array([
    -hw, 0, 0,   hw, 0, 0,   hw * 0.55, hh, 0,   -hw * 0.55, hh, 0,
    0, 0, -hw,   0, 0, hw,   0, hh, hw * 0.55,   0, hh, -hw * 0.55,
  ]);
  const uvs = new Float32Array([
    0, 0, 1, 0, 1, 1, 0, 1,
    0, 0, 1, 0, 1, 1, 0, 1,
  ]);
  const indices = new Uint16Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
  const geo = makeBackendBufferGeometry(backendCtx);
  geo.setAttribute('position', makeBackendBufferAttribute(backendCtx, positions, 3));
  geo.setAttribute('uv', makeBackendBufferAttribute(backendCtx, uvs, 2));
  geo.setIndex(makeBackendBufferAttribute(backendCtx, indices, 1));
  return geo;
}

/**
 * 将风摆草浪与踩草回弹挂载为真实 1-DC InstancedMesh（支持 backendAdapter 与旧版 THREE，enabled: false 0 VRAM，4 轮挂卸 +0/+0）。
 */
export function mountFoliageWindToThree({
  THREE = null,
  backendAdapter = null,
  scene = null,
  graphics = null,
  foliageSystem = null,
  enabled = true,
  deviceProfile = null,
  instanceCount = 900,
  areaSize = [24, 24],
  position = [0, 0, 0],
  bladeWidth = 0.22,
  bladeHeight = 0.72,
  windDir = [0.85, 0.52],
  windStrength = 0.75,
  baseColor = 0x2a4526,
  tipColor = 0x7aa652,
  seed = 20261213,
  heightSampler = null,
} = {}) {
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  if (!backendCtx.hasBackend) throw new Error('mountFoliageWindToThree 需要 backendAdapter 或 THREE 命名空间');

  const count = Math.max(1, Math.min(20000, Math.trunc(Number(instanceCount) || 900)));
  const areaW = Math.max(2, Number(areaSize?.[0] ?? 24) || 24);
  const areaD = Math.max(2, Number(areaSize?.[1] ?? 24) || 24);

  let active = Boolean(enabled);
  let elapsedSeconds = 0;
  let originAccumX = 0;
  let originAccumY = 0;
  let originAccumZ = 0;
  let mesh = null;
  let geometry = null;
  let material = null;
  let disposed = false;
  const ownsGraphics = !graphics;
  const gfx = graphics || createFTGraphicsSync({ THREE, backendAdapter, deviceProfile });
  const blendPolicy = gfx.resolveBlending(SAFE_BLEND_INTENTS.COLD_IRON_OPAQUE, { deviceProfile });

  function allocateGpu() {
    if (mesh || disposed || !active) return;
    geometry = buildCrossedGrassBladeGeometry(backendCtx, bladeWidth, bladeHeight);
    material = makeBackendShaderMaterialWithBlending(backendCtx, {
      glsl3: true,
      side: 'double',
      transparent: false,
      depthWrite: blendPolicy.depthWrite,
      blending: blendPolicy.blending,
      uniforms: {
        uTime: { value: 0 },
        uWindDir: { value: makeBackendVec2(backendCtx, windDir[0] ?? 0.85, windDir[1] ?? 0.52) },
        uWindStrength: { value: windStrength },
        uOriginOffset: { value: makeBackendVec2(backendCtx, originAccumX, originAccumZ) },
        uTramplePos: { value: makeBackendVec3(backendCtx, 9999, 0, 9999) },
        uTrampleRadius: { value: 1.6 },
        uTrampleStrength: { value: 0.0 },
        uBaseColor: { value: makeBackendColor(backendCtx, baseColor) || { hex: baseColor } },
        uTipColor: { value: makeBackendColor(backendCtx, tipColor) || { hex: tipColor } },
      },
      vertexShader: THREE_GLSL3_FOLIAGE_GRASS_VERT,
      fragmentShader: THREE_GLSL3_FOLIAGE_GRASS_FRAG,
    });

    if (hasBackendInstancedMeshCtor(backendCtx)) {
      mesh = makeBackendInstancedMesh(backendCtx, geometry, material, count);
      const rng = createDeterministicPrng(seed);
      const dummy = makeBackendObject3D(backendCtx);
      const mat4 = makeBackendMat4(backendCtx);
      for (let i = 0; i < count; i += 1) {
        const lx = (rng() - 0.5) * areaW;
        const lz = (rng() - 0.5) * areaD;
        const ly = typeof heightSampler === 'function' ? Number(heightSampler(lx + (position[0] || 0), lz + (position[2] || 0))) || 0 : 0;
        const sc = 0.72 + rng() * 0.62;
        if (dummy && typeof mesh.setMatrixAt === 'function') {
          dummy.position.set(lx, ly, lz);
          dummy.rotation.set(0, rng() * Math.PI * 2, 0);
          dummy.scale.set(sc, sc, sc);
          dummy.updateMatrix();
          mesh.setMatrixAt(i, dummy.matrix);
        } else if (mat4 && typeof mesh.setMatrixAt === 'function') {
          mesh.setMatrixAt(i, mat4);
        }
      }
      if (mesh.instanceMatrix) mesh.instanceMatrix.needsUpdate = true;
    } else {
      mesh = makeBackendMesh(backendCtx, geometry, material);
    }

    mesh.position.set((Number(position[0]) || 0) + originAccumX, (Number(position[1]) || 0) + originAccumY, (Number(position[2]) || 0) + originAccumZ);
    mesh.frustumCulled = false;
    if (scene && typeof scene.add === 'function') scene.add(mesh);
  }

  function teardownGpu() {
    if (mesh && scene && typeof scene.remove === 'function') scene.remove(mesh);
    if (mesh && typeof mesh.dispose === 'function') mesh.dispose();
    geometry?.dispose?.();
    material?.dispose?.();
    mesh = null;
    geometry = null;
    material = null;
  }

  if (active) allocateGpu();

  function setEnabled(next) {
    if (disposed) return false;
    const flag = Boolean(next);
    if (flag === active) return active;
    active = flag;
    if (active) allocateGpu();
    else teardownGpu();
    return active;
  }

  function update(dtSeconds = 1 / 60, { tramplePosition = null, trampleRadius = 1.6, trampleStrength = 0.9, windStrengthOverride = null } = {}) {
    if (disposed || !active || !material) return { drawCalls: 0, instanceCount: 0 };
    const dt = Math.max(0, Number(dtSeconds) || 0);
    elapsedSeconds += dt;
    if (foliageSystem && typeof foliageSystem.update === 'function') {
      foliageSystem.update(dt);
    }
    const u = material.uniforms;
    u.uTime.value = elapsedSeconds;
    u.uOriginOffset.value.set(originAccumX, originAccumZ);
    if (windStrengthOverride !== null && Number.isFinite(Number(windStrengthOverride))) {
      u.uWindStrength.value = Math.max(0, Number(windStrengthOverride));
    }
    if (tramplePosition) {
      const tx = Array.isArray(tramplePosition) ? tramplePosition[0] : tramplePosition.x;
      const ty = Array.isArray(tramplePosition) ? tramplePosition[1] : tramplePosition.y;
      const tz = Array.isArray(tramplePosition) ? tramplePosition[2] : tramplePosition.z;
      u.uTramplePos.value.set(Number(tx) || 0, Number(ty) || 0, Number(tz) || 0);
      u.uTrampleRadius.value = Math.max(0.2, Number(trampleRadius) || 1.6);
      u.uTrampleStrength.value = Math.max(0, Math.min(1, Number(trampleStrength) || 0));
    } else {
      u.uTrampleStrength.value = 0;
    }
    return { drawCalls: 1, instanceCount: count };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = Number(dx) || 0;
    const sy = Number(dy) || 0;
    const sz = Number(dz) || 0;
    originAccumX += sx;
    originAccumY += sy;
    originAccumZ += sz;
    if (foliageSystem && typeof foliageSystem.applyOriginShift === 'function') {
      foliageSystem.applyOriginShift(sx, sy, sz);
    }
    if (mesh?.position) {
      mesh.position.x += sx; mesh.position.y += sy; mesh.position.z += sz;
    }
    if (material?.uniforms?.uOriginOffset?.value) {
      material.uniforms.uOriginOffset.value.set(originAccumX, originAccumZ);
    }
  }

  function dispose() {
    if (disposed) return;
    teardownGpu();
    active = false;
    if (ownsGraphics) gfx.dispose();
    disposed = true;
  }

  const instanceBytes = count * 64 + 512;
  return {
    get mesh() { return mesh; },
    get enabled() { return active; },
    get graphics() { return gfx; },
    setEnabled,
    update,
    applyOriginShift,
    getMemoryBytes: () => (active && mesh ? instanceBytes : 0),
    getDiagnostics: () => ({
      mounterName: 'ThreeFoliageWindMounter',
      usesFtGraphics: true,
      renderBackend: gfx.renderBackend,
      enabled: active,
      instanceCount: active ? count : 0,
      usesInstancedMesh: Boolean(mesh && hasBackendInstancedMeshCtor(backendCtx)),
      drawCalls: active && mesh ? 1 : 0,
      memoryBytes: active && mesh ? instanceBytes : 0,
      disposed,
    }),
    dispose,
  };
}
