// WorkerJobPoolWorker.js — L1 核心层纯相对路径 Module Worker 宿主脚本（FTEngine v0.1.1.0 Stage R2）。
// 绝对红线：
//   1. 100% 纯相对路径 ESM，严禁任何裸说明符（因浏览器 Module Worker 不继承 HTML importmap）；
//   2. 严格基于标准 Transferable 零拷贝归还缓冲，无需 COOP / COEP 响应头。

function runBuiltinTask(taskType, payload) {
  if (taskType === 'echo') {
    return { value: payload, transferables: [] };
  }
  if (taskType === 'sum_float32') {
    const buf = payload?.buffer instanceof ArrayBuffer ? payload.buffer : null;
    if (!buf) return { value: { sum: 0, count: 0 }, transferables: [] };
    const view = new Float32Array(buf);
    let sum = 0;
    for (let i = 0; i < view.length; i += 1) sum += view[i];
    return {
      value: { sum, count: view.length, returnedBuffer: buf },
      transferables: [buf],
    };
  }
  if (taskType === 'transform_float32') {
    const buf = payload?.buffer instanceof ArrayBuffer ? payload.buffer : null;
    const scale = Number.isFinite(Number(payload?.scale)) ? Number(payload.scale) : 1.0;
    const bias = Number.isFinite(Number(payload?.bias)) ? Number(payload.bias) : 0.0;
    if (!buf) return { value: { count: 0, returnedBuffer: null }, transferables: [] };
    const view = new Float32Array(buf);
    for (let i = 0; i < view.length; i += 1) {
      view[i] = view[i] * scale + bias;
    }
    return {
      value: { count: view.length, returnedBuffer: buf },
      transferables: [buf],
    };
  }
  if (taskType === 'decode_asset_bytes') {
    const buf = payload?.buffer instanceof ArrayBuffer ? payload.buffer : null;
    const byteLength = buf ? buf.byteLength : 0;
    let checksum = 2166136261 >>> 0;
    if (buf) {
      const bytes = new Uint8Array(buf);
      for (let i = 0; i < bytes.length; i += 1) {
        checksum ^= bytes[i];
        checksum = Math.imul(checksum, 16777619) >>> 0;
      }
    }
    return {
      value: {
        assetId: payload?.assetId || '',
        byteLength,
        checksum,
        decodedBuffer: buf,
      },
      transferables: buf ? [buf] : [],
    };
  }
  throw new Error(`Unknown worker taskType: ${taskType}`);
}

export { runBuiltinTask };

if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof window === 'undefined') {
  self.onmessage = (event) => {
    const msg = event?.data || {};
    const { jobId, taskType, payload } = msg;
    try {
      const { value, transferables } = runBuiltinTask(taskType, payload);
      self.postMessage({ jobId, ok: true, value }, transferables);
    } catch (err) {
      self.postMessage({ jobId, ok: false, error: String(err?.message || err) });
    }
  };
}
