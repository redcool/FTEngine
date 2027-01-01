// TriangleFlatBvhBuilder.js — 32B/节点 底层线性 SAH 三角形 BLAS Flat BVH 构建与盒体展开器（L0 零 DOM/零框架/零跨模块 · <=230L）。
// 节点布局（严格 32 字节 = 8 × 32-bit）：[minX, minY, minZ, leftOrTriStart, maxX, maxY, maxZ, rightOrTriCount]。

export const TRIANGLE_BVH_NODE_STRIDE_BYTES = 32;
export const TRIANGLE_BVH_NODE_STRIDE_FLOATS = 8;

const SAH_BINS = 8;

function computeBoxSurfaceArea(mnX, mnY, mnZ, mxX, mxY, mxZ) {
  const dx = Math.max(0, mxX - mnX);
  const dy = Math.max(0, mxY - mnY);
  const dz = Math.max(0, mxZ - mnZ);
  return 2 * (dx * dy + dy * dz + dz * dx);
}

/**
 * 构建 32B/节点 线性 SAH 三角形 BLAS 原始缓冲（返回紧致截断后的 nodeBuffer 与重排后的 triangleBuffer）。
 */
export function buildTriangleFlatBvhBuffers(positions, indices = null, options = {}) {
  const maxLeafSize = Math.max(1, Math.min(16, Math.floor(Number(options.maxLeafSize) || 4)));
  const triCount = indices ? Math.floor(indices.length / 3) : Math.floor((positions?.length || 0) / 9);
  if (triCount <= 0) {
    return {
      nodeBuffer: new ArrayBuffer(0),
      nodeCount: 0,
      triangleBuffer: new ArrayBuffer(0),
      triangleCount: 0,
    };
  }

  const rawTris = new Float32Array(triCount * 9);
  const triMinX = new Float32Array(triCount);
  const triMinY = new Float32Array(triCount);
  const triMinZ = new Float32Array(triCount);
  const triMaxX = new Float32Array(triCount);
  const triMaxY = new Float32Array(triCount);
  const triMaxZ = new Float32Array(triCount);
  const triCenX = new Float32Array(triCount);
  const triCenY = new Float32Array(triCount);
  const triCenZ = new Float32Array(triCount);
  const perm = new Int32Array(triCount);

  for (let t = 0; t < triCount; t += 1) {
    perm[t] = t;
    const i0 = indices ? indices[t * 3] * 3 : t * 9;
    const i1 = indices ? indices[t * 3 + 1] * 3 : t * 9 + 3;
    const i2 = indices ? indices[t * 3 + 2] * 3 : t * 9 + 6;
    const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
    const bx = positions[i1], by = positions[i1 + 1], bz = positions[i1 + 2];
    const cx = positions[i2], cy = positions[i2 + 1], cz = positions[i2 + 2];

    const base = t * 9;
    rawTris[base] = ax; rawTris[base + 1] = ay; rawTris[base + 2] = az;
    rawTris[base + 3] = bx; rawTris[base + 4] = by; rawTris[base + 5] = bz;
    rawTris[base + 6] = cx; rawTris[base + 7] = cy; rawTris[base + 8] = cz;

    const mnX = Math.min(ax, bx, cx), mxX = Math.max(ax, bx, cx);
    const mnY = Math.min(ay, by, cy), mxY = Math.max(ay, by, cy);
    const mnZ = Math.min(az, bz, cz), mxZ = Math.max(az, bz, cz);
    triMinX[t] = mnX; triMinY[t] = mnY; triMinZ[t] = mnZ;
    triMaxX[t] = mxX; triMaxY[t] = mxY; triMaxZ[t] = mxZ;
    triCenX[t] = (mnX + mxX) * 0.5;
    triCenY[t] = (mnY + mxY) * 0.5;
    triCenZ[t] = (mnZ + mxZ) * 0.5;
  }

  const maxNodes = Math.max(1, triCount * 2 - 1);
  const scratchNodeBuf = new ArrayBuffer(maxNodes * TRIANGLE_BVH_NODE_STRIDE_BYTES);
  const nodeF32 = new Float32Array(scratchNodeBuf);
  const nodeI32 = new Int32Array(scratchNodeBuf);
  let nextNode = 0;

  const binCount = new Int32Array(SAH_BINS);
  const binMinX = new Float32Array(SAH_BINS);
  const binMinY = new Float32Array(SAH_BINS);
  const binMinZ = new Float32Array(SAH_BINS);
  const binMaxX = new Float32Array(SAH_BINS);
  const binMaxY = new Float32Array(SAH_BINS);
  const binMaxZ = new Float32Array(SAH_BINS);

  function evaluateBestSahSplit(start, count, bestAxis, axisMin, axisExtent) {
    binCount.fill(0);
    for (let b = 0; b < SAH_BINS; b += 1) {
      binMinX[b] = Infinity; binMinY[b] = Infinity; binMinZ[b] = Infinity;
      binMaxX[b] = -Infinity; binMaxY[b] = -Infinity; binMaxZ[b] = -Infinity;
    }
    const scale = SAH_BINS / axisExtent;
    for (let i = start; i < start + count; i += 1) {
      const t = perm[i];
      const cenVal = bestAxis === 0 ? triCenX[t] : (bestAxis === 1 ? triCenY[t] : triCenZ[t]);
      const b = Math.min(SAH_BINS - 1, Math.max(0, Math.floor((cenVal - axisMin) * scale)));
      binCount[b] += 1;
      if (triMinX[t] < binMinX[b]) binMinX[b] = triMinX[t];
      if (triMinY[t] < binMinY[b]) binMinY[b] = triMinY[t];
      if (triMinZ[t] < binMinZ[b]) binMinZ[b] = triMinZ[t];
      if (triMaxX[t] > binMaxX[b]) binMaxX[b] = triMaxX[t];
      if (triMaxY[t] > binMaxY[b]) binMaxY[b] = triMaxY[t];
      if (triMaxZ[t] > binMaxZ[b]) binMaxZ[b] = triMaxZ[t];
    }

    let bestCost = Infinity;
    let bestSplit = -1;
    for (let split = 1; split < SAH_BINS; split += 1) {
      let lCount = 0, rCount = 0;
      let lMnX = Infinity, lMnY = Infinity, lMnZ = Infinity, lMxX = -Infinity, lMxY = -Infinity, lMxZ = -Infinity;
      let rMnX = Infinity, rMnY = Infinity, rMnZ = Infinity, rMxX = -Infinity, rMxY = -Infinity, rMxZ = -Infinity;
      for (let b = 0; b < split; b += 1) {
        if (binCount[b] === 0) continue;
        lCount += binCount[b];
        if (binMinX[b] < lMnX) lMnX = binMinX[b];
        if (binMinY[b] < lMnY) lMnY = binMinY[b];
        if (binMinZ[b] < lMnZ) lMnZ = binMinZ[b];
        if (binMaxX[b] > lMxX) lMxX = binMaxX[b];
        if (binMaxY[b] > lMxY) lMxY = binMaxY[b];
        if (binMaxZ[b] > lMxZ) lMxZ = binMaxZ[b];
      }
      for (let b = split; b < SAH_BINS; b += 1) {
        if (binCount[b] === 0) continue;
        rCount += binCount[b];
        if (binMinX[b] < rMnX) rMnX = binMinX[b];
        if (binMinY[b] < rMnY) rMnY = binMinY[b];
        if (binMinZ[b] < rMnZ) rMnZ = binMinZ[b];
        if (binMaxX[b] > rMxX) rMxX = binMaxX[b];
        if (binMaxY[b] > rMxY) rMxY = binMaxY[b];
        if (binMaxZ[b] > rMxZ) rMxZ = binMaxZ[b];
      }
      if (lCount === 0 || rCount === 0) continue;
      const cost =
        lCount * computeBoxSurfaceArea(lMnX, lMnY, lMnZ, lMxX, lMxY, lMxZ) +
        rCount * computeBoxSurfaceArea(rMnX, rMnY, rMnZ, rMxX, rMxY, rMxZ);
      if (cost < bestCost) {
        bestCost = cost;
        bestSplit = split;
      }
    }
    return bestSplit;
  }

  function buildNode(start, count) {
    const nodeIdx = nextNode++;
    const off = nodeIdx * TRIANGLE_BVH_NODE_STRIDE_FLOATS;

    let mnX = Infinity, mnY = Infinity, mnZ = Infinity;
    let mxX = -Infinity, mxY = -Infinity, mxZ = -Infinity;
    let cMnX = Infinity, cMnY = Infinity, cMnZ = Infinity;
    let cMxX = -Infinity, cMxY = -Infinity, cMxZ = -Infinity;

    for (let i = start; i < start + count; i += 1) {
      const t = perm[i];
      if (triMinX[t] < mnX) mnX = triMinX[t];
      if (triMinY[t] < mnY) mnY = triMinY[t];
      if (triMinZ[t] < mnZ) mnZ = triMinZ[t];
      if (triMaxX[t] > mxX) mxX = triMaxX[t];
      if (triMaxY[t] > mxY) mxY = triMaxY[t];
      if (triMaxZ[t] > mxZ) mxZ = triMaxZ[t];
      if (triCenX[t] < cMnX) cMnX = triCenX[t];
      if (triCenY[t] < cMnY) cMnY = triCenY[t];
      if (triCenZ[t] < cMnZ) cMnZ = triCenZ[t];
      if (triCenX[t] > cMxX) cMxX = triCenX[t];
      if (triCenY[t] > cMxY) cMxY = triCenY[t];
      if (triCenZ[t] > cMxZ) cMxZ = triCenZ[t];
    }

    nodeF32[off] = mnX; nodeF32[off + 1] = mnY; nodeF32[off + 2] = mnZ;
    nodeF32[off + 4] = mxX; nodeF32[off + 5] = mxY; nodeF32[off + 6] = mxZ;

    if (count <= maxLeafSize) {
      nodeI32[off + 3] = start;
      nodeI32[off + 7] = count;
      return nodeIdx;
    }

    const extX = cMxX - cMnX, extY = cMxY - cMnY, extZ = cMxZ - cMnZ;
    const bestAxis = extX >= extY && extX >= extZ ? 0 : (extY >= extZ ? 1 : 2);
    const axisMin = bestAxis === 0 ? cMnX : (bestAxis === 1 ? cMnY : cMnZ);
    const axisExtent = bestAxis === 0 ? extX : (bestAxis === 1 ? extY : extZ);

    let mid = start + (count >> 1);
    if (axisExtent > 1e-6) {
      const bestSplit = evaluateBestSahSplit(start, count, bestAxis, axisMin, axisExtent);
      if (bestSplit > 0) {
        const splitPos = axisMin + (bestSplit / SAH_BINS) * axisExtent;
        let i = start;
        let j = start + count - 1;
        while (i <= j) {
          const t = perm[i];
          const cenVal = bestAxis === 0 ? triCenX[t] : (bestAxis === 1 ? triCenY[t] : triCenZ[t]);
          if (cenVal < splitPos) {
            i += 1;
          } else {
            const swap = perm[i];
            perm[i] = perm[j];
            perm[j] = swap;
            j -= 1;
          }
        }
        if (i > start && i < start + count) mid = i;
      }
    }

    const leftChild = buildNode(start, mid - start);
    const rightChild = buildNode(mid, start + count - mid);
    nodeI32[off + 3] = leftChild;
    nodeI32[off + 7] = -rightChild;
    return nodeIdx;
  }

  buildNode(0, triCount);

  // 按重排顺序紧致打包三角形缓冲与精确截断节点缓冲
  const finalNodeBuffer = scratchNodeBuf.slice(0, nextNode * TRIANGLE_BVH_NODE_STRIDE_BYTES);
  const finalTriBuffer = new ArrayBuffer(triCount * 9 * 4);
  const finalTriF32 = new Float32Array(finalTriBuffer);
  for (let i = 0; i < triCount; i += 1) {
    const src = perm[i] * 9;
    const dst = i * 9;
    for (let k = 0; k < 9; k += 1) finalTriF32[dst + k] = rawTris[src + k];
  }

  return { nodeBuffer: finalNodeBuffer, nodeCount: nextNode, triangleBuffer: finalTriBuffer, triangleCount: triCount };
}

/**
 * 将一组世界 AABB 盒体展开为三角网格扁平顶点数组（供 buildTriangleFlatBvhFromBoxes 使用）。
 */
export function expandBoxesToTrianglePositions(boxes) {
  const count = boxes?.length || 0;
  const positions = new Float32Array(count * 12 * 9);
  let cursor = 0;
  const pushQuad = (a, b, c, d) => {
    positions[cursor++] = a[0]; positions[cursor++] = a[1]; positions[cursor++] = a[2];
    positions[cursor++] = b[0]; positions[cursor++] = b[1]; positions[cursor++] = b[2];
    positions[cursor++] = c[0]; positions[cursor++] = c[1]; positions[cursor++] = c[2];
    positions[cursor++] = a[0]; positions[cursor++] = a[1]; positions[cursor++] = a[2];
    positions[cursor++] = c[0]; positions[cursor++] = c[1]; positions[cursor++] = c[2];
    positions[cursor++] = d[0]; positions[cursor++] = d[1]; positions[cursor++] = d[2];
  };
  for (let i = 0; i < count; i += 1) {
    const mn = boxes[i].min, mx = boxes[i].max;
    const v0 = [mn.x, mn.y, mn.z], v1 = [mx.x, mn.y, mn.z], v2 = [mx.x, mx.y, mn.z], v3 = [mn.x, mx.y, mn.z];
    const v4 = [mn.x, mn.y, mx.z], v5 = [mx.x, mn.y, mx.z], v6 = [mx.x, mx.y, mx.z], v7 = [mn.x, mx.y, mx.z];
    pushQuad(v4, v5, v6, v7);
    pushQuad(v1, v0, v3, v2);
    pushQuad(v5, v1, v2, v6);
    pushQuad(v0, v4, v7, v3);
    pushQuad(v3, v7, v6, v2);
    pushQuad(v0, v1, v5, v4);
  }
  return positions;
}
