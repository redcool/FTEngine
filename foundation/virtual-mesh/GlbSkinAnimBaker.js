// GlbSkinAnimBaker.js — 零依赖 glTF 2.0 (.glb) 骨骼动画剪辑烘焙器与 .ftan 二进制编解码（纯浏览器+Node同构，供 VirtualMesh GPU 蒙皮纹理 1:1 播放）。
// 严格按 glTF 2.0 规范求值：M_skin[j](t) = inv(M_meshWorld(t)) * M_jointWorld[j](t) * inverseBindMatrix[j]，
// 零 Three.js/DOM/Node 依赖，天然支持 Mixamo 65 骨 / 71 骨机甲等任意层级骨架、STEP/LINEAR/CUBICSPLINE 通道与接地原地循环！

export const FTAN_MAGIC = 'FTAN';
export const FTAN_HEADER_BYTES = 16;

/** 将连续骨骼蒙皮矩阵帧 (frameCount × boneCount × 16 f32) 编码为紧凑 .ftan 二进制剪辑。 */
export function encodeFtvmAnimClipBuffer({ boneCount, frameCount, fps = 30, mat4Data }) {
  const bCnt = Math.max(1, Math.trunc(boneCount));
  const fCnt = Math.max(1, Math.trunc(frameCount));
  const needF32 = bCnt * fCnt * 16;
  if (!mat4Data || mat4Data.length < needF32) throw new Error(`FTAN mat4Data 长度不足 (${mat4Data?.length || 0} < ${needF32})`);
  const out = new Uint8Array(FTAN_HEADER_BYTES + needF32 * 4);
  const dv = new DataView(out.buffer);
  out[0] = 70; out[1] = 84; out[2] = 65; out[3] = 78; // FTAN
  dv.setUint32(4, bCnt, true);
  dv.setUint32(8, fCnt, true);
  dv.setFloat32(12, Math.max(1, Number(fps) || 30), true);
  new Float32Array(out.buffer, FTAN_HEADER_BYTES, needF32).set(mat4Data.subarray ? mat4Data.subarray(0, needF32) : mat4Data.slice(0, needF32));
  return out;
}

/** 解码 .ftan 二进制骨骼动画剪辑，返回值可直接传入 vmRenderer.uploadFromAnimTextureClip(...)。 */
export function parseFtvmAnimClipBuffer(rawBytes) {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  if (bytes.byteLength < FTAN_HEADER_BYTES) throw new Error('Invalid .ftan buffer: too short');
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== FTAN_MAGIC) throw new Error(`Invalid .ftan magic "${magic}"`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const matricesPerFrame = dv.getUint32(4, true);
  const frameCount = dv.getUint32(8, true);
  const fps = dv.getFloat32(12, true);
  const needBytes = matricesPerFrame * frameCount * 64;
  if (bytes.byteLength < FTAN_HEADER_BYTES + needBytes) throw new Error('Truncated .ftan frame payload');
  const aligned = new ArrayBuffer(needBytes);
  new Uint8Array(aligned).set(bytes.subarray(FTAN_HEADER_BYTES, FTAN_HEADER_BYTES + needBytes));
  return { matricesPerFrame, boneCount: matricesPerFrame, frameCount, fps, mat4Data: new Float32Array(aligned) };
}

function mat4Identity(out = new Float32Array(16)) {
  out.fill(0); out[0] = out[5] = out[10] = out[15] = 1; return out;
}

function mat4Mul(a, b, out = new Float32Array(16)) {
  for (let c = 0; c < 4; c += 1) {
    const c4 = c * 4;
    const b0 = b[c4], b1 = b[c4 + 1], b2 = b[c4 + 2], b3 = b[c4 + 3];
    out[c4]     = a[0] * b0 + a[4] * b1 + a[8]  * b2 + a[12] * b3;
    out[c4 + 1] = a[1] * b0 + a[5] * b1 + a[9]  * b2 + a[13] * b3;
    out[c4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[c4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

function mat4FromTrs(t, q, s, out = new Float32Array(16)) {
  const x = q[0], y = q[1], z = q[2], w = q[3];
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const sx = s[0], sy = s[1], sz = s[2];
  out[0] = (1 - (yy + zz)) * sx; out[1] = (xy + wz) * sx;       out[2] = (xz - wy) * sx;       out[3] = 0;
  out[4] = (xy - wz) * sy;       out[5] = (1 - (xx + zz)) * sy; out[6] = (yz + wx) * sy;       out[7] = 0;
  out[8] = (xz + wy) * sz;       out[9] = (yz - wx) * sz;       out[10] = (1 - (xx + yy)) * sz; out[11] = 0;
  out[12] = t[0];                out[13] = t[1];                out[14] = t[2];                out[15] = 1;
  return out;
}

function mat4Invert(m, out = new Float32Array(16)) {
  const m00 = m[0], m01 = m[1], m02 = m[2], m03 = m[3];
  const m10 = m[4], m11 = m[5], m12 = m[6], m13 = m[7];
  const m20 = m[8], m21 = m[9], m22 = m[10], m23 = m[11];
  const m30 = m[12], m31 = m[13], m32 = m[14], m33 = m[15];
  const b00 = m00 * m11 - m01 * m10, b01 = m00 * m12 - m02 * m10, b02 = m00 * m13 - m03 * m10;
  const b03 = m01 * m12 - m02 * m11, b04 = m01 * m13 - m03 * m11, b05 = m02 * m13 - m03 * m12;
  const b06 = m20 * m31 - m21 * m30, b07 = m20 * m32 - m22 * m30, b08 = m20 * m33 - m23 * m30;
  const b09 = m21 * m32 - m22 * m31, b10 = m21 * m33 - m23 * m31, b11 = m22 * m33 - m23 * m32;
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-12) return mat4Identity(out);
  det = 1 / det;
  out[0]  = (m11 * b11 - m12 * b10 + m13 * b09) * det;
  out[1]  = (m02 * b10 - m01 * b11 - m03 * b09) * det;
  out[2]  = (m31 * b05 - m32 * b04 + m33 * b03) * det;
  out[3]  = (m22 * b04 - m21 * b05 - m23 * b03) * det;
  out[4]  = (m12 * b08 - m10 * b11 - m13 * b07) * det;
  out[5]  = (m00 * b11 - m02 * b08 + m03 * b07) * det;
  out[6]  = (m32 * b02 - m30 * b05 - m33 * b01) * det;
  out[7]  = (m20 * b05 - m22 * b02 + m23 * b01) * det;
  out[8]  = (m10 * b10 - m11 * b08 + m13 * b06) * det;
  out[9]  = (m01 * b08 - m00 * b10 - m03 * b06) * det;
  out[10] = (m30 * b04 - m31 * b02 + m33 * b00) * det;
  out[11] = (m21 * b02 - m20 * b04 - m23 * b00) * det;
  out[12] = (m11 * b07 - m10 * b09 - m12 * b06) * det;
  out[13] = (m00 * b09 - m01 * b07 + m02 * b06) * det;
  out[14] = (m31 * b01 - m30 * b03 - m32 * b00) * det;
  out[15] = (m20 * b03 - m21 * b01 + m22 * b00) * det;
  return out;
}

function quatSlerp(a, b, t, out) {
  let ax = a[0], ay = a[1], az = a[2], aw = a[3];
  let bx = b[0], by = b[1], bz = b[2], bw = b[3];
  let cosH = ax * bx + ay * by + az * bz + aw * bw;
  if (cosH < 0) { cosH = -cosH; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  let ra, rb;
  if (1 - cosH > 1e-5) {
    const theta = Math.acos(Math.min(1, cosH));
    const sinT = Math.sin(theta);
    ra = Math.sin((1 - t) * theta) / sinT;
    rb = Math.sin(t * theta) / sinT;
  } else {
    ra = 1 - t; rb = t;
  }
  const rx = ax * ra + bx * rb, ry = ay * ra + by * rb, rz = az * ra + bz * rb, rw = aw * ra + bw * rb;
  const inv = 1 / (Math.hypot(rx, ry, rz, rw) || 1);
  out[0] = rx * inv; out[1] = ry * inv; out[2] = rz * inv; out[3] = rw * inv;
}

function readAccessorFloats(gltf, binBytes, accIdx) {
  const acc = gltf.accessors[accIdx];
  const bv = gltf.bufferViews[acc.bufferView];
  const comps = acc.type === 'SCALAR' ? 1 : (acc.type === 'VEC3' ? 3 : (acc.type === 'VEC4' ? 4 : (acc.type === 'MAT4' ? 16 : 2)));
  const elemBytes = acc.componentType === 5126 ? 4 : (acc.componentType === 5123 || acc.componentType === 5122 ? 2 : 1);
  const stride = bv.byteStride || (comps * elemBytes);
  const baseOff = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const dv = new DataView(binBytes.buffer, binBytes.byteOffset, binBytes.byteLength);
  const out = new Float32Array(acc.count * comps);
  for (let i = 0; i < acc.count; i += 1) {
    const rowOff = baseOff + i * stride;
    for (let c = 0; c < comps; c += 1) {
      const p = rowOff + c * elemBytes;
      let v = 0;
      if (acc.componentType === 5126) v = dv.getFloat32(p, true);
      else if (acc.componentType === 5123) v = acc.normalized ? dv.getUint16(p, true) / 65535 : dv.getUint16(p, true);
      else if (acc.componentType === 5122) v = acc.normalized ? Math.max(-1, dv.getInt16(p, true) / 32767) : dv.getInt16(p, true);
      else if (acc.componentType === 5121) v = acc.normalized ? dv.getUint8(p, true) / 255 : dv.getUint8(p, true);
      else if (acc.componentType === 5120) v = acc.normalized ? Math.max(-1, dv.getInt8(p, true) / 127) : dv.getInt8(p, true);
      out[i * comps + c] = v;
    }
  }
  return { data: out, count: acc.count, comps };
}

/** 解析二进制 .glb 的 JSON chunk 与 BIN chunk。 */
export function parseGlbChunks(glbBytes) {
  const bytes = glbBytes instanceof Uint8Array ? glbBytes : new Uint8Array(glbBytes);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20 || dv.getUint32(0, true) !== 0x46546c67) {
    throw new Error('GlbSkinAnimBaker: invalid GLB magic');
  }
  let off = 12, gltf = null, binBytes = null;
  while (off + 8 <= bytes.byteLength) {
    const len = dv.getUint32(off, true);
    const type = dv.getUint32(off + 4, true);
    const slice = bytes.subarray(off + 8, off + 8 + len);
    if (type === 0x4e4f534a) gltf = JSON.parse(new TextDecoder().decode(slice));
    else if (type === 0x004e4942) binBytes = slice;
    off += 8 + len;
  }
  if (!gltf || !binBytes) throw new Error('GlbSkinAnimBaker: missing JSON or BIN chunk');
  return { gltf, binBytes };
}

function sampleSampler(sampler, t, out) {
  const times = sampler.times, vals = sampler.vals, comps = sampler.comps;
  const n = times.length;
  const isCubic = sampler.interp === 'CUBICSPLINE';
  const stride = isCubic ? comps * 3 : comps;
  const valOff = isCubic ? comps : 0;

  if (n === 1 || t <= times[0]) {
    for (let c = 0; c < comps; c += 1) out[c] = vals[valOff + c];
    return;
  }
  if (t >= times[n - 1]) {
    const b = (n - 1) * stride + valOff;
    for (let c = 0; c < comps; c += 1) out[c] = vals[b + c];
    return;
  }
  let lo = 0, hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid; else hi = mid;
  }
  const dt = Math.max(1e-7, times[hi] - times[lo]);
  const alpha = Math.max(0, Math.min(1, (t - times[lo]) / dt));
  const b0 = lo * stride + valOff;
  if (sampler.interp === 'STEP') {
    for (let c = 0; c < comps; c += 1) out[c] = vals[b0 + c];
    return;
  }
  const b1 = hi * stride + valOff;
  if (comps === 4 && !isCubic) {
    quatSlerp(vals.subarray(b0, b0 + 4), vals.subarray(b1, b1 + 4), alpha, out);
    return;
  }
  if (isCubic) {
    const a2 = alpha * alpha, a3 = a2 * alpha;
    const h00 = 2 * a3 - 3 * a2 + 1, h10 = a3 - 2 * a2 + alpha, h01 = -2 * a3 + 3 * a2, h11 = a3 - a2;
    const outTan0 = lo * stride + comps * 2, inTan1 = hi * stride;
    for (let c = 0; c < comps; c += 1) {
      out[c] = h00 * vals[b0 + c] + h10 * dt * vals[outTan0 + c] + h01 * vals[b1 + c] + h11 * dt * vals[inTan1 + c];
    }
    if (comps === 4) {
      const inv = 1 / (Math.hypot(out[0], out[1], out[2], out[3]) || 1);
      out[0] *= inv; out[1] *= inv; out[2] *= inv; out[3] *= inv;
    }
    return;
  }
  for (let c = 0; c < comps; c += 1) out[c] = vals[b0 + c] * (1 - alpha) + vals[b1 + c] * alpha;
}

/**
 * 从含蒙皮动画的 .glb 二进制直接烘焙出精确 .ftan 骨骼蒙皮帧剪辑（可选原地锁死水平根位移 rootInPlace，避免角色跑出镜头）。
 */
export function bakeGlbSkinAnimationToFtan(glbBytes, {
  animationIndex = 0,
  skinIndex = 0,
  fps = 30,
  maxFrames = 240,
  rootInPlace = true,
  lockFeetToGround = true,
} = {}) {
  const { gltf, binBytes } = parseGlbChunks(glbBytes);
  const skin = gltf.skins?.[skinIndex];
  const anim = gltf.animations?.[animationIndex];
  if (!skin || !anim) return null;

  const joints = skin.joints || [];
  const boneCount = joints.length;
  const nodes = gltf.nodes || [];
  const nodeCount = nodes.length;
  const meshNodeIdx = nodes.findIndex((n) => n.skin === skinIndex && n.mesh !== undefined);

  // 读取每块骨骼的 inverseBindMatrix
  const ibms = new Array(boneCount);
  if (skin.inverseBindMatrices !== undefined) {
    const ibmAcc = readAccessorFloats(gltf, binBytes, skin.inverseBindMatrices);
    for (let j = 0; j < boneCount; j += 1) ibms[j] = ibmAcc.data.subarray(j * 16, (j + 1) * 16);
  } else {
    for (let j = 0; j < boneCount; j += 1) ibms[j] = mat4Identity();
  }

  // 解析父子拓扑与静态 TRS
  const parentOf = new Int32Array(nodeCount).fill(-1);
  for (let i = 0; i < nodeCount; i += 1) {
    for (const ch of (nodes[i].children || [])) parentOf[ch] = i;
  }
  const baseT = nodes.map((n) => Float32Array.from(n.translation || [0, 0, 0]));
  const baseR = nodes.map((n) => Float32Array.from(n.rotation || [0, 0, 0, 1]));
  const baseS = nodes.map((n) => Float32Array.from(n.scale || [1, 1, 1]));
  const baseMat = nodes.map((n) => (Array.isArray(n.matrix) && n.matrix.length === 16 ? Float32Array.from(n.matrix) : null));

  // 解码所有动画采样器与时间范围
  let tMin = Infinity, tMax = -Infinity;
  const samplers = anim.samplers.map((s) => {
    const tAcc = readAccessorFloats(gltf, binBytes, s.input);
    const vAcc = readAccessorFloats(gltf, binBytes, s.output);
    if (tAcc.count > 0) {
      tMin = Math.min(tMin, tAcc.data[0]);
      tMax = Math.max(tMax, tAcc.data[tAcc.count - 1]);
    }
    return { times: tAcc.data, vals: vAcc.data, comps: vAcc.comps, interp: s.interpolation || 'LINEAR' };
  });
  if (!Number.isFinite(tMin) || !Number.isFinite(tMax)) return null;
  const duration = Math.max(0.01, tMax - tMin);
  const safeFps = Math.max(1, Number(fps) || 30);
  const frameCount = Math.max(1, Math.min(maxFrames, Math.round(duration * safeFps) + 1));

  // 两遍求值：当 rootInPlace 开启时先锚定骨盆 XZ 归回绑定原点并精确测出全剪辑最低关节脚底 Y，消除 FBX 世界场景偏移、保证双脚贴地！
  const rootJointNode = joints[0];
  const mat4Data = new Float32Array(frameCount * boneCount * 16);
  const localMats = Array.from({ length: nodeCount }, () => new Float32Array(16));
  const worldMats = Array.from({ length: nodeCount }, () => new Float32Array(16));
  const computed = new Uint8Array(nodeCount);
  const tmpM = new Float32Array(16), invMeshW = new Float32Array(16), skinM = new Float32Array(16);

  function getWorld(ni) {
    if (computed[ni]) return worldMats[ni];
    const p = parentOf[ni];
    if (p < 0) worldMats[ni].set(localMats[ni]);
    else mat4Mul(getWorld(p), localMats[ni], worldMats[ni]);
    computed[ni] = 1;
    return worldMats[ni];
  }

  let groundYShift = 0;
  const frameMinY = new Float32Array(frameCount);
  if (rootInPlace && rootJointNode >= 0) {
    let minJointY = Infinity;
    for (let f = 0; f < frameCount; f += 1) {
      const t = frameCount > 1 ? tMin + (duration * f) / (frameCount - 1) : tMin;
      const curT = baseT.map((v) => Float32Array.from(v));
      const curR = baseR.map((v) => Float32Array.from(v));
      const curS = baseS.map((v) => Float32Array.from(v));
      const touched = new Uint8Array(nodeCount);
      for (const ch of anim.channels) {
        const ni = ch.target?.node;
        if (ni === undefined || ni < 0 || ni >= nodeCount) continue;
        const samp = samplers[ch.sampler];
        if (!samp) continue;
        if (ch.target.path === 'translation') { sampleSampler(samp, t, curT[ni]); touched[ni] = 1; }
        else if (ch.target.path === 'rotation') { sampleSampler(samp, t, curR[ni]); touched[ni] = 1; }
        else if (ch.target.path === 'scale') { sampleSampler(samp, t, curS[ni]); touched[ni] = 1; }
      }
      curT[rootJointNode][0] = baseT[rootJointNode][0];
      curT[rootJointNode][2] = baseT[rootJointNode][2];
      for (let i = 0; i < nodeCount; i += 1) {
        if (baseMat[i] && !touched[i]) localMats[i].set(baseMat[i]);
        else mat4FromTrs(curT[i], curR[i], curS[i], localMats[i]);
      }
      computed.fill(0);
      let fMin = Infinity;
      for (let j = 0; j < boneCount; j += 1) {
        const jy = getWorld(joints[j])[13];
        if (jy < fMin) fMin = jy;
        if (jy < minJointY) minJointY = jy;
      }
      frameMinY[f] = Number.isFinite(fMin) ? fMin : 0;
    }
    if (Number.isFinite(minJointY) && Math.abs(minJointY) > 0.05) {
      groundYShift = minJointY - 0.02;
    }
  }

  for (let f = 0; f < frameCount; f += 1) {
    const t = frameCount > 1 ? tMin + (duration * f) / (frameCount - 1) : tMin;
    const curT = baseT.map((v) => Float32Array.from(v));
    const curR = baseR.map((v) => Float32Array.from(v));
    const curS = baseS.map((v) => Float32Array.from(v));
    const touched = new Uint8Array(nodeCount);

    for (const ch of anim.channels) {
      const ni = ch.target?.node;
      if (ni === undefined || ni < 0 || ni >= nodeCount) continue;
      const samp = samplers[ch.sampler];
      if (!samp) continue;
      if (ch.target.path === 'translation') { sampleSampler(samp, t, curT[ni]); touched[ni] = 1; }
      else if (ch.target.path === 'rotation') { sampleSampler(samp, t, curR[ni]); touched[ni] = 1; }
      else if (ch.target.path === 'scale') { sampleSampler(samp, t, curS[ni]); touched[ni] = 1; }
    }

    if (rootInPlace && rootJointNode >= 0) {
      curT[rootJointNode][0] = baseT[rootJointNode][0];
      curT[rootJointNode][1] -= lockFeetToGround ? (frameMinY[f] - 0.02) : groundYShift;
      curT[rootJointNode][2] = baseT[rootJointNode][2];
    }

    for (let i = 0; i < nodeCount; i += 1) {
      if (baseMat[i] && !touched[i]) localMats[i].set(baseMat[i]);
      else mat4FromTrs(curT[i], curR[i], curS[i], localMats[i]);
    }
    computed.fill(0);
    if (meshNodeIdx >= 0) mat4Invert(getWorld(meshNodeIdx), invMeshW);
    else mat4Identity(invMeshW);

    const frameOff = f * boneCount * 16;
    for (let j = 0; j < boneCount; j += 1) {
      mat4Mul(getWorld(joints[j]), ibms[j], tmpM);
      mat4Mul(invMeshW, tmpM, skinM);
      mat4Data.set(skinM, frameOff + j * 16);
    }
  }

  const ftanBytes = encodeFtvmAnimClipBuffer({ boneCount, frameCount, fps: safeFps, mat4Data });
  return {
    name: anim.name || 'clip_0',
    boneCount,
    frameCount,
    fps: safeFps,
    duration,
    mat4Data,
    ftanBytes,
  };
}
