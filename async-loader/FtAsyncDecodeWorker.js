// FtAsyncDecodeWorker.js — 纯相对路径离主线程异步拉取与零拷贝解码 Worker 脚本（0 bare specifier / 0 DOM / 0 Three，<=180L）。
// 职责：
//   1. 支持 AbortController 取消与 HTTP Range 分片拉取大文件（.ftvm / .ftwater.bin）；
//   2. 在 Worker 线程内完成 arraybuffer / json / text / createImageBitmap / ftvm_cluster / ftwater_bin 校验解码；
//   3. 严格通过 Zero-Copy Transferable ([arrayBuffer] / [imageBitmap]) 移交主线程，杜绝主线程解码冻结。

const FTW2_MAGIC_U32 = 0x32575446; // "FTW2"

function makeAbortError(reason = 'aborted') {
  const err = new Error(`AsyncDecode aborted: ${reason}`);
  err.name = 'AbortError';
  err.aborted = true;
  return err;
}

/** 校验并提取 .ftvm 64B 头（完整/头部页）或记录 Range 簇分片元信息，返回零拷贝 Transferable。 */
function decodeFtvmClusterBuffer(ab, meta = {}) {
  const byteLength = ab.byteLength;
  const isRangeSlice = Boolean(meta.range && Number(meta.range.start) > 0);
  let header = null;
  if (!isRangeSlice && byteLength >= 64) {
    const u8 = new Uint8Array(ab, 0, 4);
    const magic = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
    if (magic === 'FTVM' || magic === 'FTVG') {
      const dv = new DataView(ab, 0, 64);
      const version = dv.getUint32(4, true);
      if (version !== 1 && version !== 2) throw new Error(`Unsupported .ftvm version ${version}`);
      header = {
        magic, version,
        clusterCount: dv.getUint32(8, true), groupCount: dv.getUint32(12, true),
        pageCount: dv.getUint32(16, true), maxLodLevel: dv.getUint32(20, true),
        totalLod0Tris: dv.getUint32(24, true), pageBudgetBytes: dv.getUint32(28, true),
        rootSphere: [dv.getFloat32(32, true), dv.getFloat32(36, true), dv.getFloat32(40, true), dv.getFloat32(44, true)],
        pageTableOffset: dv.getUint32(48, true), clusterMetaOffset: dv.getUint32(52, true),
        pagesDataOffset: dv.getUint32(56, true), flags: dv.getUint32(60, true),
      };
    } else if (meta.strictMagic) {
      throw new Error(`Invalid .ftvm magic "${magic}"`);
    }
  }
  return {
    value: { kind: 'ftvm_cluster', buffer: ab, header, range: meta.range || null, byteLength },
    transferables: byteLength > 0 ? [ab] : [],
  };
}

/** 校验 .ftwater.bin (FTW2 64B 固定小端头) 并零拷贝移交 ArrayBuffer。 */
function decodeFtwaterBinBuffer(ab) {
  const byteLength = ab.byteLength;
  if (byteLength < 64) throw new Error(`Invalid FTW2 buffer: length=${byteLength} < 64`);
  const dv = new DataView(ab, 0, 64);
  const magicU32 = dv.getUint32(0, true);
  if (magicU32 !== FTW2_MAGIC_U32) throw new Error(`Invalid FTW2 magic: 0x${magicU32.toString(16)}`);
  const version = dv.getUint32(4, true);
  if (version !== 1) throw new Error(`Unsupported FTW2 version: ${version}`);
  const width = dv.getUint32(8, true), height = dv.getUint32(12, true), layerCount = dv.getUint32(16, true);
  const headerBytes = dv.getUint32(56, true), payloadBytes = dv.getUint32(60, true);
  const expected = width * height * layerCount * 4;
  if (headerBytes !== 64 || payloadBytes !== expected || byteLength < headerBytes + payloadBytes) {
    throw new Error(`FTW2 payload mismatch: ${payloadBytes} vs ${expected}`);
  }
  const header = {
    magic: 'FTW2', version, width, height, layerCount,
    channelPackId: dv.getUint32(20, true), tileMeters: dv.getFloat32(24, true), loopPeriodSec: dv.getFloat32(28, true),
    minDisp: [dv.getFloat32(32, true), dv.getFloat32(36, true), dv.getFloat32(40, true)],
    maxDisp: [dv.getFloat32(44, true), dv.getFloat32(48, true), dv.getFloat32(52, true)],
    headerBytes, payloadBytes,
  };
  return {
    value: { kind: 'ftwater_bin', buffer: ab, header, byteLength },
    transferables: byteLength > 0 ? [ab] : [],
  };
}

/** 根据 decodeType 解码原始字节并返回结果与 Zero-Copy Transferable 清单（Worker 与无 Worker 降级共用）。 */
export async function decodeBufferByKind(ab, decodeType = 'arraybuffer', meta = {}, { createImageBitmapImpl = globalThis.createImageBitmap } = {}) {
  const kind = String(decodeType || 'arraybuffer');
  const byteLength = ab?.byteLength || 0;
  if (kind === 'arraybuffer') return { value: { kind, buffer: ab, byteLength }, transferables: byteLength > 0 ? [ab] : [] };
  if (kind === 'text') return { value: { kind, text: new TextDecoder().decode(ab), byteLength }, transferables: [] };
  if (kind === 'json') return { value: { kind, data: JSON.parse(new TextDecoder().decode(ab)), byteLength }, transferables: [] };
  if (kind === 'ftvm_cluster') return decodeFtvmClusterBuffer(ab, meta);
  if (kind === 'ftwater_bin') return decodeFtwaterBinBuffer(ab);
  if (kind === 'image_bitmap') {
    if (typeof createImageBitmapImpl === 'function' && typeof Blob === 'function') {
      const blob = new Blob([ab], { type: meta.mimeType || 'image/png' });
      const bmp = await createImageBitmapImpl(blob, meta.bitmapOptions || undefined);
      const estBytes = Math.max(byteLength, (Number(bmp?.width) || 0) * (Number(bmp?.height) || 0) * 4);
      // 严禁附加函数属性（真浏览器 Worker postMessage 会因函数无法结构化克隆抛 DataCloneError）
      return {
        value: { kind, imageBitmap: bmp, width: bmp?.width || 0, height: bmp?.height || 0, byteLength: estBytes },
        transferables: bmp ? [bmp] : [],
      };
    }
    return { value: { kind, buffer: ab, imageBitmap: null, byteLength }, transferables: byteLength > 0 ? [ab] : [] };
  }
  return { value: { kind, buffer: ab, byteLength }, transferables: byteLength > 0 ? [ab] : [] };
}

/** 执行单条异步拉取 + 解码任务（支持 HTTP Range 分片、预供 rawBytes 与 AbortSignal 取消）。 */
export async function runAsyncDecodeTask(task, {
  fetchImpl = globalThis.fetch,
  createImageBitmapImpl = globalThis.createImageBitmap,
  signal = null,
} = {}) {
  if (signal?.aborted) throw makeAbortError('pre-aborted');
  let ab = null;
  if (task.rawBytes instanceof ArrayBuffer) {
    ab = task.rawBytes;
  } else if (ArrayBuffer.isView(task.rawBytes)) {
    ab = task.rawBytes.buffer.slice(task.rawBytes.byteOffset, task.rawBytes.byteOffset + task.rawBytes.byteLength);
  } else {
    if (typeof fetchImpl !== 'function') throw new Error('AsyncDecodeWorker: fetch is unavailable');
    const headers = task.headers ? { ...task.headers } : {};
    if (task.range && Number.isFinite(Number(task.range.start))) {
      const s = Math.max(0, Math.trunc(Number(task.range.start)));
      const e = Number.isFinite(Number(task.range.end)) ? Math.max(s, Math.trunc(Number(task.range.end))) : '';
      headers.Range = `bytes=${s}-${e}`;
    }
    const resp = await fetchImpl(task.url, { method: 'GET', headers, signal });
    if (signal?.aborted) throw makeAbortError('aborted-after-fetch');
    if (!resp || (!resp.ok && resp.status !== 206)) {
      const err = new Error(`HTTP ${resp?.status ?? 0} loading ${task.url}`);
      err.status = resp?.status ?? 0;
      throw err;
    }
    ab = await resp.arrayBuffer();
  }
  if (signal?.aborted) throw makeAbortError('aborted-before-decode');
  const decoded = await decodeBufferByKind(ab, task.decodeType, task, { createImageBitmapImpl });
  if (signal?.aborted) {
    decoded.value?.imageBitmap?.close?.();
    throw makeAbortError('aborted-after-decode');
  }
  return decoded;
}

// ─── 真 Web Worker 线程消息循环（仅在 DedicatedWorkerGlobalScope 下自动激活） ───
if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof window === 'undefined') {
  const inflightControllers = new Map();
  self.onmessage = async (ev) => {
    const msg = ev?.data || {};
    if (msg.cmd === 'cancel') {
      const ac = inflightControllers.get(msg.jobId);
      if (ac) { ac.abort(); inflightControllers.delete(msg.jobId); }
      return;
    }
    if (msg.cmd !== 'run') return;
    const ac = new AbortController();
    inflightControllers.set(msg.jobId, ac);
    try {
      const { value, transferables } = await runAsyncDecodeTask(msg.task, { signal: ac.signal });
      self.postMessage({ jobId: msg.jobId, ok: true, value, transferredCount: transferables.length }, transferables);
    } catch (err) {
      self.postMessage({
        jobId: msg.jobId, ok: false, aborted: Boolean(err?.aborted || err?.name === 'AbortError'),
        status: Number(err?.status || 0), error: String(err?.message || err),
      });
    } finally {
      inflightControllers.delete(msg.jobId);
    }
  };
}
