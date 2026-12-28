// WebGpuTimestampProfiler.js — 零依赖 WebGPU 硬件 timestamp-query 纳秒级硅片计时器（L0 foundation/virtual-mesh · <=115L）。
// 彻底区分「Windows DWM 交换链上屏 FPS」与「GPU 硅片真实计算+渲染耗时（ms / 理论 GPU FPS）」，支持按任意 Pass 桶名输出真硬件 gpuMs 给 SFC F9 瀑布条！

export function createWebGpuTimestampProfiler(device, { sampleIntervalFrames = 10, maxSlots = 32 } = {}) {
  const supported = Boolean(device?.features?.has?.('timestamp-query') && typeof device.createQuerySet === 'function');
  if (!supported) {
    return {
      supported: false,
      beginFrame: () => null,
      getStats: () => ({ supported: false, totalGpuMs: 0, theoreticalGpuFps: 0, cullMs: 0, visPassMs: 0, resolveMs: 0, byBucket: {} }),
      dispose: () => {},
    };
  }

  const querySet = device.createQuerySet({ type: 'timestamp', count: maxSlots });
  const resolveBuf = device.createBuffer({ size: maxSlots * 8, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
  const readBuf = device.createBuffer({ size: maxSlots * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });

  let mapping = false, disposed = false;
  let totalGpuMs = 0, cullMs = 0, visPassMs = 0, resolveMs = 0;
  const bucketEwma = new Map();

  function beginFrame(frameCounter) {
    if (disposed || mapping || (frameCounter % sampleIntervalFrames !== 3)) return null;
    let cursor = 0;
    const ranges = [];
    return {
      passWrites(bucket) {
        if (cursor + 2 > maxSlots) return undefined;
        const b = cursor, e = cursor + 1;
        cursor += 2;
        ranges.push([bucket, b, e]);
        return { querySet, beginningOfPassWriteIndex: b, endOfPassWriteIndex: e };
      },
      resolve(encoder) {
        if (cursor === 0 || disposed) return false;
        encoder.resolveQuerySet(querySet, 0, cursor, resolveBuf, 0);
        encoder.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, cursor * 8);
        return true;
      },
      pollAfterSubmit(didResolve) {
        if (!didResolve || disposed || mapping) return;
        mapping = true;
        const snapRanges = ranges;
        const byteLen = cursor * 8;
        readBuf.mapAsync(GPUMapMode.READ).then(() => {
          if (!disposed) {
            const u64 = new BigUint64Array(readBuf.getMappedRange(0, byteLen));
            let cSum = 0, vSum = 0, rSum = 0, minT = u64[0], maxT = u64[0];
            const frameBuckets = new Map();
            for (let i = 0; i < snapRanges.length; i += 1) {
              const [bk, s0, s1] = snapRanges[i];
              const t0 = u64[s0], t1 = u64[s1];
              if (t0 < minT) minT = t0;
              if (t1 > maxT) maxT = t1;
              const dt = t1 >= t0 ? Number(t1 - t0) / 1e6 : 0;
              frameBuckets.set(bk, (frameBuckets.get(bk) || 0) + dt);
              if (bk === 'cull') cSum += dt;
              else if (bk === 'vis') vSum += dt;
              else if (bk === 'resolve') rSum += dt;
            }
            const spanMs = maxT >= minT ? Number(maxT - minT) / 1e6 : (cSum + vSum + rSum);
            const alpha = totalGpuMs > 0 ? 0.35 : 1.0;
            totalGpuMs = totalGpuMs * (1 - alpha) + spanMs * alpha;
            cullMs = cullMs * (1 - alpha) + cSum * alpha;
            visPassMs = visPassMs * (1 - alpha) + vSum * alpha;
            resolveMs = resolveMs * (1 - alpha) + rSum * alpha;
            for (const [bk, val] of frameBuckets.entries()) {
              const prev = bucketEwma.get(bk) || 0;
              bucketEwma.set(bk, prev > 0 ? prev * (1 - alpha) + val * alpha : val);
            }
            readBuf.unmap();
          }
          mapping = false;
        }, () => { mapping = false; });
      },
    };
  }

  return {
    supported: true,
    beginFrame,
    getStats: () => {
      const byBucket = {};
      for (const [k, v] of bucketEwma.entries()) byBucket[k] = Number(v.toFixed(3));
      return {
        supported: true,
        totalGpuMs: Number(totalGpuMs.toFixed(3)),
        theoreticalGpuFps: totalGpuMs > 0.005 ? Math.round(1000 / totalGpuMs) : 0,
        cullMs: Number(cullMs.toFixed(3)),
        visPassMs: Number(visPassMs.toFixed(3)),
        resolveMs: Number(resolveMs.toFixed(3)),
        byBucket,
      };
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      bucketEwma.clear();
      querySet.destroy(); resolveBuf.destroy(); readBuf.destroy();
    },
  };
}
