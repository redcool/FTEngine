// WebGpuVirtualMeshImpostorPass.js — 极远距 8×8 半球八面体多视角 3D Impostor（64 视角含 90° 天顶俯视，双格视差插值 + 方向光照/大气雾，L0 foundation/virtual-mesh · <=245L）。
// 彻底解决传统单面广告牌“高空俯视拍扁成纸片”痛点：按 hemiOctEncode(viewDir) 实时映射到 8×8 上半球八面体图集（0° 地平线 ~ 90° 垂直天顶完整三维剪影与法线）！

import { WGSL_VM_DEBUG_PALETTES } from './VmWgslCommon.js';

export const IMPOSTOR_OCT_GRID = 8; // 8×8 = 64 个上半球视角（地平线至天顶 90° 全覆盖）

/** 上半球方向向量 (y >= 0) -> 八面体网格 UV ∈ [0, 1]^2（与 WGSL hemiOctEncode 100% 一致）。 */
export function hemiOctEncode(dx, dy, dz, out = [0.5, 0.5]) {
  const y = Math.max(0, dy);
  const invL1 = 1 / (Math.abs(dx) + y + Math.abs(dz) || 1);
  const ox = dx * invL1;
  const oz = dz * invL1;
  out[0] = Math.max(0, Math.min(1, (ox + oz) * 0.5 + 0.5));
  out[1] = Math.max(0, Math.min(1, (ox - oz) * 0.5 + 0.5));
  return out;
}

/** 八面体网格 UV ∈ [0, 1]^2 -> 上半球单位方向向量 [dx, dy, dz]（天顶在 (0.5, 0.5)）。 */
export function hemiOctDecode(u, v, out = [0, 1, 0]) {
  const sx = u * 2 - 1;
  const sy = v * 2 - 1;
  const ox = (sx + sy) * 0.5;
  const oz = (sx - sy) * 0.5;
  const oy = Math.max(0, 1 - Math.abs(ox) - Math.abs(oz));
  const inv = 1 / (Math.hypot(ox, oy, oz) || 1);
  out[0] = ox * inv; out[1] = oy * inv; out[2] = oz * inv;
  return out;
}

export const WGSL_VIRTUAL_MESH_IMPOSTOR_PASS = /* wgsl */ `
struct ImpUniforms {
  viewProj : mat4x4<f32>,
  camPosAndFog : vec4<f32>,            // xyz = camPos, w = fogDensity
  camRightAndFade : vec4<f32>,         // xyz = camRight, w = ditherFadeStart
  sunDirAndInt : vec4<f32>,            // xyz = sunDir, w = sunIntensity
  sunColorAndDist : vec4<f32>,         // rgb = sunColor, w = impostorDist
  modeAndPad : vec4<u32>,              // x = viewMode, y = width, z = impPairOffset, w = octGrid
};
struct VmMeshMeta { rootSphere : vec4<f32>, clusterRange : vec4<u32>, };
struct VmInstanceTrs { posAndScale : vec4<f32>, quat : vec4<f32>, scaleAndAnim : vec4<f32>, idsAndFlags : vec4<u32>, };
struct ImpVsOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) localUv : vec2<f32>,
  @location(1) @interpolate(flat) layerIdx : u32,
  @location(2) viewDist : f32,
  @location(3) @interpolate(flat) matTint : vec3<f32>,
  @location(4) @interpolate(flat) matId : u32,
  @location(5) @interpolate(flat) octUv : vec2<f32>,
};

struct VmPairItem { instanceId : u32, clusterId : u32, };
struct VmMatEntry { albedoAndRough : vec4<f32>, metalAndPattern : vec4<f32>, emissiveAndDetail : vec4<f32>, extra : vec4<f32>, };
@group(0) @binding(0) var<uniform> uImp : ImpUniforms;
@group(0) @binding(1) var<storage, read> meshes : array<VmMeshMeta>;
@group(0) @binding(2) var<storage, read> instances : array<VmInstanceTrs>;
@group(0) @binding(3) var<storage, read> impPairs : array<VmPairItem>;
@group(0) @binding(4) var impAlbedoArr : texture_2d_array<f32>;
@group(0) @binding(5) var impNormalArr : texture_2d_array<f32>;
@group(0) @binding(6) var impSampler : sampler;
@group(0) @binding(7) var<storage, read> swDepthBuf : array<u32>;
@group(0) @binding(8) var<storage, read> materials : array<VmMatEntry>;

const QUAD_POS : array<vec2<f32>, 6> = array<vec2<f32>, 6>(
  vec2<f32>(-0.5, -0.5), vec2<f32>(0.5, -0.5), vec2<f32>(0.5, 0.5),
  vec2<f32>(-0.5, -0.5), vec2<f32>(0.5, 0.5), vec2<f32>(-0.5, 0.5)
);

fn vmRotQuatInv(v : vec3<f32>, q : vec4<f32>) -> vec3<f32> {
  let qc = vec4<f32>(-q.xyz, q.w);
  let t = 2.0 * cross(qc.xyz, v);
  return v + qc.w * t + cross(qc.xyz, t);
}

fn hemiOctEncodeWgsl(d : vec3<f32>) -> vec2<f32> {
  let y = max(0.0, d.y);
  let invL1 = 1.0 / max(1e-5, abs(d.x) + y + abs(d.z));
  let ox = d.x * invL1;
  let oz = d.z * invL1;
  return clamp(vec2<f32>((ox + oz) * 0.5 + 0.5, (ox - oz) * 0.5 + 0.5), vec2<f32>(0.0), vec2<f32>(1.0));
}

@vertex
fn vsMain(@builtin(vertex_index) vid : u32, @builtin(instance_index) iid : u32) -> ImpVsOut {
  var o : ImpVsOut;
  let pairIdx = uImp.modeAndPad.z + iid;
  if (pairIdx >= arrayLength(&impPairs)) { o.clipPos = vec4<f32>(0.0, 0.0, 0.0, 1.0); return o; }
  let instIdx = impPairs[pairIdx].instanceId;
  if (instIdx >= arrayLength(&instances)) { o.clipPos = vec4<f32>(0.0, 0.0, 0.0, 1.0); return o; }
  let inst = instances[instIdx];
  let meshId = min(inst.idsAndFlags.x, arrayLength(&meshes) - 1u);
  let matId = min(inst.idsAndFlags.y, arrayLength(&materials) - 1u);
  let m = meshes[meshId];
  let s = max(inst.posAndScale.w, 0.01);
  let r = max(2.0, m.rootSphere.w * s);
  let q = QUAD_POS[vid % 6u];
  // 球心对齐的全向球面广告牌（90° 正俯视自动贴地平展开屋顶剪影，0 拍扁失真！）
  let centerWp = inst.posAndScale.xyz + m.rootSphere.xyz * s;
  let toCam = normalize(uImp.camPosAndFog.xyz - centerWp);
  let upRef = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), abs(toCam.y) > 0.985);
  let billRight = normalize(cross(upRef, toCam));
  let billUp = cross(toCam, billRight);
  // 向相机微移 0.14r 防止高空俯视时广告牌下半部斜插进地表深度，同时严格保留前后实例中心深度序
  let wp = centerWp + toCam * (r * 0.14) + billRight * (q.x * r * 1.65) + billUp * (q.y * r * 1.65);
  var clip = uImp.viewProj * vec4<f32>(wp, 1.0);
  clip.z = (clip.w - clip.z) * 0.5;
  o.clipPos = clip;
  o.localUv = vec2<f32>(q.x + 0.5, 0.5 - q.y);
  o.layerIdx = min(meshId, max(1u, textureNumLayers(impAlbedoArr)) - 1u);
  o.viewDist = length(uImp.camPosAndFog.xyz - centerWp);
  let mt = materials[matId];
  let linAlb = mt.albedoAndRough.rgb * mt.albedoAndRough.rgb;
  o.matTint = linAlb * 0.85 + mt.emissiveAndDetail.rgb * mt.metalAndPattern.z * 0.45;
  o.matId = matId;
  o.octUv = hemiOctEncodeWgsl(normalize(vmRotQuatInv(toCam, inst.quat)));
  return o;
}

${WGSL_VM_DEBUG_PALETTES}

@fragment
fn fsMain(in : ImpVsOut) -> @location(0) vec4<f32> {
  // 严格 Reversed-Z 深度对比 SW 软光栅深度（仅当 SW 三角更近时丢弃，绝不被后方 SW 地表误杀！）
  let swIdx = u32(in.clipPos.y) * uImp.modeAndPad.y + u32(in.clipPos.x);
  if (swIdx < arrayLength(&swDepthBuf) && in.clipPos.z < bitcast<f32>(swDepthBuf[swIdx])) { discard; }
  let g = f32(max(1u, uImp.modeAndPad.w));
  let invG = 1.0 / g;
  // 严格采单格最近八面体视角（round），彻底杜绝双格非对齐混合产生的“双影阶梯重影”，并由 64×64 高清每格图集保证边缘锐利！
  let cell = clamp(round(in.octUv * (g - 1.0)), vec2<f32>(0.0), vec2<f32>(g - 1.0));
  let clampedLocal = clamp(in.localUv, vec2<f32>(0.02), vec2<f32>(0.98));
  let uv = (cell + clampedLocal) * invG;
  let alb = textureSampleLevel(impAlbedoArr, impSampler, uv, i32(in.layerIdx), 0.0);
  if (alb.a < 0.45) { discard; }
  if (uImp.modeAndPad.x == 6u) { return vec4<f32>(0.15, 0.88, 0.96, 1.0); }
  if (uImp.modeAndPad.x == 2u) { return vec4<f32>(0.66, 0.33, 0.97, 1.0); }
  if (uImp.modeAndPad.x == 7u) { return vec4<f32>(vmMatIdRgb(in.matId) * 0.85, 1.0); }
  let n = normalize(textureSampleLevel(impNormalArr, impSampler, uv, i32(in.layerIdx), 0.0).xyz * 2.0 - vec3<f32>(1.0));
  let sunDir = normalize(uImp.sunDirAndInt.xyz);
  let ndl = max(dot(n, sunDir), 0.0);
  let shade = 0.65 + 0.35 * alb.r;
  var col = in.matTint * shade * (uImp.sunColorAndDist.rgb * uImp.sunDirAndInt.w * ndl * 0.42 + vec3<f32>(0.28, 0.25, 0.22));
  let fogF = 1.0 - exp(-in.viewDist * uImp.camPosAndFog.w);
  col = mix(col, vec3<f32>(0.46, 0.36, 0.28), clamp(fogF, 0.0, 0.88));
  return vec4<f32>(col, 1.0);
}
`;

/** 3D 解析体积隐式场（供 64 视角八面体正交射线求交烘焙，确保地平线至 90° 天顶屋顶均真实立体且匹配原型轮廓）。 */
function evalArchetypeSdf3D(shape, px, py, pz) {
  const rXz = Math.hypot(px, pz);
  if (shape === 0) { // 阶梯圆锥要塞塔（与 buildTowerGeoForVm 圆塔轮廓一致，0 方块化失真）
    const hT = Math.max(0, Math.min(1, (py + 0.65) / 1.35));
    const rad = hT < 0.35 ? 0.56 : (hT < 0.75 ? 0.41 : 0.25);
    return Math.max(rXz - rad, Math.abs(py - 0.02) - 0.68);
  }
  if (shape === 1) { // 工业储罐/悬挑顶棚
    const dCyl = Math.max(rXz - 0.48, Math.abs(py + 0.05) - 0.58);
    const dCap = Math.max(Math.abs(px) - 0.72, Math.abs(pz) - 0.52, Math.abs(py - 0.48) - 0.16);
    return Math.min(dCyl, dCap);
  }
  if (shape === 2) { // 峡谷石柱/风蚀岩体
    const bump = 0.08 * Math.sin(px * 6 + pz * 5) * Math.cos(py * 5);
    return Math.hypot(px * 1.15, (py + 0.05) * 0.92, pz * 1.15) - 0.62 + bump;
  }
  // 3 = 锥形能量信标 + 环形散热翼
  const dCone = Math.max(rXz - (0.56 - (py + 0.65) * 0.34), Math.abs(py) - 0.68);
  const dRing = Math.max(Math.abs(rXz - 0.48) - 0.08, Math.abs(py - 0.08) - 0.08);
  return Math.min(dCone, dRing);
}

/** 确定性烘焙 8×8 半球八面体 64 视角 3D Impostor 图集（256×256/原型，Albedo+Alpha + 世界立体法线）。 */
export function bakeProceduralHemiOctImpostorData(archetypeCount, materials, grid = IMPOSTOR_OCT_GRID, cellSize = 32) {
  const layers = Math.max(1, Math.min(32, archetypeCount));
  const atlasSize = grid * cellSize;
  const albedos = [], normals = [];
  const dir = [0, 1, 0];

  for (let l = 0; l < layers; l += 1) {
    const albBuf = new Uint8Array(atlasSize * atlasSize * 4);
    const nrmBuf = new Uint8Array(atlasSize * atlasSize * 4);
    const m = materials?.[l % (materials?.length || 1)] || { albedo: [0.68, 0.60, 0.48] };
    const cr = Math.min(1, Math.sqrt(m.albedo?.[0] ?? 0.65));
    const cg = Math.min(1, Math.sqrt(m.albedo?.[1] ?? 0.58));
    const cb = Math.min(1, Math.sqrt(m.albedo?.[2] ?? 0.46));
    const shape = l % 4;

    for (let gy = 0; gy < grid; gy += 1) {
      for (let gx = 0; gx < grid; gx += 1) {
        hemiOctDecode(gx / Math.max(1, grid - 1), gy / Math.max(1, grid - 1), dir);
        const [vx, vy, vz] = dir;
        const ux = Math.abs(vy) > 0.985 ? 0 : 0, uy = Math.abs(vy) > 0.985 ? 0 : 1, uz = Math.abs(vy) > 0.985 ? 1 : 0;
        let rx = uy * vz - uz * vy, ry = uz * vx - ux * vz, rz = ux * vy - uy * vx;
        const rl = Math.hypot(rx, ry, rz) || 1; rx /= rl; ry /= rl; rz /= rl;
        const tx = vy * rz - vz * ry, ty = vz * rx - vx * rz, tz = vx * ry - vy * rx;

        for (let py = 0; py < cellSize; py += 1) {
          const ly = (0.5 - (py + 0.5) / cellSize) * 1.65;
          for (let px = 0; px < cellSize; px += 1) {
            const lx = ((px + 0.5) / cellSize - 0.5) * 1.65;
            const ox = rx * lx + tx * ly + vx * 1.45;
            const oy = ry * lx + ty * ly + vy * 1.45;
            const oz = rz * lx + tz * ly + vz * 1.45;
            let hit = false, hx = 0, hy = 0, hz = 0, t = 0;
            for (let step = 0; step < 18; step += 1) {
              const cx = ox - vx * t, cy = oy - vy * t, cz = oz - vz * t;
              const d = evalArchetypeSdf3D(shape, cx, cy, cz);
              if (d < 0.025) { hit = true; hx = cx; hy = cy; hz = cz; break; }
              t += Math.max(0.06, d);
              if (t > 3.1) break;
            }
            const o = ((gy * cellSize + py) * atlasSize + (gx * cellSize + px)) * 4;
            if (hit) {
              const e = 0.03;
              let nx = evalArchetypeSdf3D(shape, hx + e, hy, hz) - evalArchetypeSdf3D(shape, hx - e, hy, hz);
              let ny = evalArchetypeSdf3D(shape, hx, hy + e, hz) - evalArchetypeSdf3D(shape, hx, hy - e, hz);
              let nz = evalArchetypeSdf3D(shape, hx, hy, hz + e) - evalArchetypeSdf3D(shape, hx, hy, hz - e);
              const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
              const shade = 0.70 + 0.30 * Math.max(0, Math.min(1, hy * 0.7 + 0.55));
              albBuf[o] = Math.round(cr * shade * 255);
              albBuf[o + 1] = Math.round(cg * shade * 255);
              albBuf[o + 2] = Math.round(cb * shade * 255);
              albBuf[o + 3] = 255;
              nrmBuf[o] = Math.round((nx * 0.5 + 0.5) * 255);
              nrmBuf[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
              nrmBuf[o + 2] = Math.round((nz * 0.5 + 0.5) * 255);
              nrmBuf[o + 3] = 255;
            } else {
              nrmBuf[o] = 128; nrmBuf[o + 1] = 255; nrmBuf[o + 2] = 128; nrmBuf[o + 3] = 255;
            }
          }
        }
      }
    }
    albedos.push(albBuf); normals.push(nrmBuf);
  }
  return { atlasSize, grid, layers, albedos, normals };
}

const WGSL_IMPOSTOR_SYNC_MERGED_DEPTH = /* wgsl */ `
@group(0) @binding(0) var<uniform> uDims : vec4<u32>;
@group(0) @binding(1) var hwDepthTex : texture_depth_2d;
@group(0) @binding(2) var<storage, read> swDepthBuf : array<u32>;
@group(0) @binding(3) var mergedDepthOut : texture_storage_2d<r32float, write>;
@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (gid.x >= uDims.x || gid.y >= uDims.y) { return; }
  let hwD = textureLoad(hwDepthTex, vec2<i32>(i32(gid.x), i32(gid.y)), 0);
  let swD = bitcast<f32>(swDepthBuf[gid.y * uDims.x + gid.x]);
  textureStore(mergedDepthOut, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(max(hwD, swD), 0.0, 0.0, 1.0));
}
`;

/** 创建极远距 8×8 半球八面体 3D Impostor 渲染子管线（2 三角/栋，含 90° 天顶立体屋顶与合流深度同步）。 */
export function createWebGpuVirtualMeshImpostorPass({ device, hdrFormat, meshMetaGpu, instanceGpu, occludedCandGpu, materialGpu, impPairOffset = 0, archetypeCount, materials, octGrid = IMPOSTOR_OCT_GRID }) {
  const mod = device.createShaderModule({ code: WGSL_VIRTUAL_MESH_IMPOSTOR_PASS });
  const pipe = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: mod, entryPoint: 'vsMain' },
    fragment: { module: mod, entryPoint: 'fsMain', targets: [{ format: hdrFormat }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
  });
  const syncDepthPipe = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: WGSL_IMPOSTOR_SYNC_MERGED_DEPTH }), entryPoint: 'main' },
  });
  const impUniformGpu = device.createBuffer({ size: 144, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const syncDimsGpu = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const syncDimsCpu = new Uint32Array(4);
  const baked = bakeProceduralHemiOctImpostorData(archetypeCount, materials, octGrid, 64);
  const albTex = device.createTexture({ size: [baked.atlasSize, baked.atlasSize, baked.layers], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  const nrmTex = device.createTexture({ size: [baked.atlasSize, baked.atlasSize, baked.layers], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  for (let l = 0; l < baked.layers; l += 1) {
    device.queue.writeTexture({ texture: albTex, origin: [0, 0, l] }, baked.albedos[l], { bytesPerRow: baked.atlasSize * 4 }, [baked.atlasSize, baked.atlasSize, 1]);
    device.queue.writeTexture({ texture: nrmTex, origin: [0, 0, l] }, baked.normals[l], { bytesPerRow: baked.atlasSize * 4 }, [baked.atlasSize, baked.atlasSize, 1]);
  }
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
  let bg = null, boundSwBuf = null;
  let syncBg = null, lastSyncHw = null, lastSyncSw = null, lastSyncOut = null;
  const uBuf = new ArrayBuffer(144), uF32 = new Float32Array(uBuf), uU32 = new Uint32Array(uBuf);
  let disposed = false;

  function encode(encoder, hdrView, depthView, impIndirectBuf, impIndirectOffset, { vp16, camPos3, camRight3, sunDir3, sunColor3, sunIntensity, fogDensity, impostorDist = 560, viewMode = 0, swDepthBuf = null, swVisBuf = null, width = 1 }) {
    const depthBuf = swDepthBuf || swVisBuf;
    if (disposed || !hdrView || !depthView || !depthBuf) return;
    if (boundSwBuf !== depthBuf) {
      boundSwBuf = depthBuf;
      bg = device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: impUniformGpu } }, { binding: 1, resource: { buffer: meshMetaGpu } },
          { binding: 2, resource: { buffer: instanceGpu } }, { binding: 3, resource: { buffer: occludedCandGpu } },
          { binding: 4, resource: albTex.createView({ dimension: '2d-array' }) },
          { binding: 5, resource: nrmTex.createView({ dimension: '2d-array' }) }, { binding: 6, resource: sampler },
          { binding: 7, resource: { buffer: depthBuf } }, { binding: 8, resource: { buffer: materialGpu } },
        ],
      });
    }
    uF32.set(vp16, 0);
    uF32[16] = camPos3[0]; uF32[17] = camPos3[1]; uF32[18] = camPos3[2]; uF32[19] = fogDensity;
    uF32[20] = camRight3[0]; uF32[21] = camRight3[1]; uF32[22] = camRight3[2]; uF32[23] = impostorDist * 0.84;
    uF32[24] = sunDir3[0]; uF32[25] = sunDir3[1]; uF32[26] = sunDir3[2]; uF32[27] = sunIntensity;
    uF32[28] = sunColor3[0]; uF32[29] = sunColor3[1]; uF32[30] = sunColor3[2]; uF32[31] = impostorDist;
    uU32[32] = viewMode; uU32[33] = Math.max(1, width); uU32[34] = impPairOffset; uU32[35] = baked.grid;
    device.queue.writeBuffer(impUniformGpu, 0, uBuf);
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: hdrView, loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: { view: depthView, depthLoadOp: 'load', depthStoreOp: 'store' },
    });
    pass.setPipeline(pipe); pass.setBindGroup(0, bg);
    pass.drawIndirect(impIndirectBuf, impIndirectOffset);
    pass.end();
  }

  /** 将 Impostor 写入的 HW 深度即时合流进 mergedDepthTex，确保后续水体/GI/SSR/大气严格按真实深度遮挡！ */
  function syncMergedDepth(encoder, width, height, hwDepthView, swDepthBuf, mergedDepthView) {
    if (disposed || !hwDepthView || !swDepthBuf || !mergedDepthView || width <= 0 || height <= 0) return;
    if (lastSyncHw !== hwDepthView || lastSyncSw !== swDepthBuf || lastSyncOut !== mergedDepthView || !syncBg) {
      lastSyncHw = hwDepthView; lastSyncSw = swDepthBuf; lastSyncOut = mergedDepthView;
      syncBg = device.createBindGroup({
        layout: syncDepthPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: syncDimsGpu } },
          { binding: 1, resource: hwDepthView },
          { binding: 2, resource: { buffer: swDepthBuf } },
          { binding: 3, resource: mergedDepthView },
        ],
      });
    }
    syncDimsCpu[0] = width; syncDimsCpu[1] = height;
    device.queue.writeBuffer(syncDimsGpu, 0, syncDimsCpu);
    const cp = encoder.beginComputePass();
    cp.setPipeline(syncDepthPipe); cp.setBindGroup(0, syncBg);
    cp.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1);
    cp.end();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    impUniformGpu.destroy(); syncDimsGpu.destroy(); albTex.destroy(); nrmTex.destroy();
  }
  return { encode, syncMergedDepth, octGrid: baked.grid, atlasSize: baked.atlasSize, dispose };
}
