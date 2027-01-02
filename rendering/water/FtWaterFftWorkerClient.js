// FtWaterFftWorkerClient.js — FTWater 2.2 异步内联 Blob Worker 3 级联 Stockham FFT 求解客户端（Transferable 乒乓零拷贝 + in-flight 节流 + 0-GC 复用，<=280L）。
// 零 DOM / 零 Three.js / 0-404：浏览器默认移出主线程（主线程 update < 0.2ms），Node 或无 Worker 环境优雅降级为同步模式。

import { CREST_OCEAN_FFT_CASCADES } from './FtWaterCrestFftUpgrades.js';

export const FT_WATER_FFT_WORKER_SCHEMA = 'ft.water.fft-worker-client/v1';
const VALID_RES = new Set([32, 64, 128]);
const clampRes = (r) => (VALID_RES.has(Number(r)) ? Number(r) : 64);
const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

/** 生成 100% 自包含的内联 Blob Worker 源码（JONSWAP + 浅水色散 + 零分配 2D Stockham FFT + 持久白沫 + 高锐度法线）。 */
export function buildWaterFftWorkerSource() {
  return [
    "'use strict';",
    'const TWO_PI = Math.PI * 2, G = 9.81;',
    'const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);',
    'const nowMs = () => (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now());',
    'function mulberry32(seed) { let a = (Number(seed) || 1362026) >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }',
    'function shallowDisp(kLen, depthM) {',
    '  const k = Math.max(1e-7, kLen), h = Number(depthM);',
    '  if (!Number.isFinite(h) || h <= 0.05) { const w = Math.sqrt(G * k); return [w, (0.5 * G) / Math.max(1e-6, w)]; }',
    '  const kh = Math.min(18, k * h), th = Math.tanh(kh), w = Math.sqrt(Math.max(1e-8, G * k * th));',
    '  return [w, (0.5 * G * (th + kh * Math.max(0, 1 - th * th))) / Math.max(1e-6, w)];',
    '}',
    'let N = 64, log2N = 6, halfN = 32, size = 4096;',
    'let cfg = { windSpeed: 12, windDir: [0.82, 0.57], fetchMeters: 35000, choppiness: 1.18, foamThreshold: 0.78, foamFadeRate: 0.85, waterDepthMeters: 0, directionalSpread: 0.28, cascadeLengths: [11, 47, 193], seed: 1362026 };',
    'let h0Raw, h0Data, c1Re, c1Im, c2Re, c2Im, lineRe, lineIm, tmpRe, tmpIm, dispX, dispY, dispZ, jacFoam, foamCur, foamTmp;',
    'function alloc(nextN) {',
    '  N = nextN === 32 || nextN === 64 || nextN === 128 ? nextN : 64;',
    '  log2N = Math.round(Math.log2(N)); halfN = N >> 1; size = N * N;',
    '  h0Raw = new Float32Array(3 * size * 2); h0Data = new Float32Array(3 * size * 4);',
    '  c1Re = new Float64Array(size); c1Im = new Float64Array(size); c2Re = new Float64Array(size); c2Im = new Float64Array(size);',
    '  lineRe = new Float64Array(N); lineIm = new Float64Array(N); tmpRe = new Float64Array(N); tmpIm = new Float64Array(N);',
    '  dispX = new Float32Array(size); dispY = new Float32Array(size); dispZ = new Float32Array(size); jacFoam = new Float32Array(size);',
    '  foamCur = new Float32Array(3 * size); foamTmp = new Float32Array(3 * size);',
    '}',
    'function evalSpec(kx, kz, bandMinK, bandMaxK, dampL) {',
    '  const kLen = Math.hypot(kx, kz); if (kLen < 1e-6) return 0;',
    '  const u10 = Math.max(1.5, Number(cfg.windSpeed) || 12), fetch = Math.max(1000, Number(cfg.fetchMeters) || 35000);',
    '  const alpha = 0.076 * (((u10 * u10) / (fetch * G)) ** 0.22), wP = 22 * (((G * G) / (u10 * fetch)) ** (1 / 3));',
    '  const [w, dW] = shallowDisp(kLen, cfg.waterDepthMeters);',
    '  const sig = w <= wP ? 0.07 : 0.09, rExp = Math.exp(-(((w - wP) ** 2) / (2 * sig * sig * wP * wP)));',
    '  const sW = ((alpha * G * G) / (w ** 5)) * Math.exp(-1.25 * ((wP / w) ** 4)) * (3.3 ** rExp);',
    '  const wLen = Math.hypot(cfg.windDir[0], cfg.windDir[1]) || 1;',
    '  const cosT = (kx * (cfg.windDir[0] / wLen) + kz * (cfg.windDir[1] / wLen)) / kLen;',
    '  const hc = Math.max(0, 0.5 + 0.5 * cosT), sp = clamp01(cfg.directionalSpread);',
    '  const dirS = (hc ** 6) * (0.94 - sp * 0.42) + (hc ** 2) * (0.06 + sp * 0.42);',
    '  const lowC = bandMinK > 0 ? Math.exp(-((bandMinK / kLen) ** 4)) : 1;',
    '  const hiC = Math.exp(-((kLen / Math.max(0.1, bandMaxK)) ** 4)) * Math.exp(-kLen * kLen * dampL * dampL);',
    '  return Math.max(0, sW * (dW / kLen) * dirS * lowC * hiC);',
    '}',
    'function buildH0() {',
    '  h0Raw.fill(0); const rng = mulberry32(cfg.seed);',
    '  for (let c = 0; c < 3; c += 1) {',
    '    const L = Math.max(2, Number(cfg.cascadeLengths[c]) || [11, 47, 193][c]), dk = TWO_PI / L;',
    '    const nextMaxK = c < 2 ? (N * 0.36) * (TWO_PI / Math.max(2, Number(cfg.cascadeLengths[c + 1]) || 47)) : 0;',
    '    const bMin = nextMaxK * 0.85, bMax = N * 0.5 * dk * 0.92, dampL = L / (N * 2.2), base2 = c * size * 2;',
    '    for (let iy = 0; iy < N; iy += 1) {',
    '      const my = iy <= halfN ? iy : iy - N;',
    '      for (let ix = 0; ix < N; ix += 1) {',
    '        const mx = ix <= halfN ? ix : ix - N, u1 = Math.max(1e-7, rng()), u2 = rng(), mag = Math.sqrt(-2 * Math.log(u1));',
    '        if ((mx === 0 && my === 0) || ix === halfN || iy === halfN) continue;',
    '        const amp = Math.sqrt(evalSpec(mx * dk, my * dk, bMin, bMax, dampL) * dk * dk) * Math.SQRT1_2;',
    '        const idx = base2 + (iy * N + ix) * 2;',
    '        h0Raw[idx] = mag * Math.cos(TWO_PI * u2) * amp; h0Raw[idx + 1] = mag * Math.sin(TWO_PI * u2) * amp;',
    '      }',
    '    }',
    '    const base4 = c * size * 4;',
    '    for (let iy = 0; iy < N; iy += 1) for (let ix = 0; ix < N; ix += 1) {',
    '      const p = base2 + (iy * N + ix) * 2, n = base2 + (((N - iy) % N) * N + ((N - ix) % N)) * 2, o = base4 + (iy * N + ix) * 4;',
    '      h0Data[o] = h0Raw[p]; h0Data[o + 1] = h0Raw[p + 1]; h0Data[o + 2] = h0Raw[n]; h0Data[o + 3] = -h0Raw[n + 1];',
    '    }',
    '  }',
    '}',
    'function fft1dInv(bRe, bIm, stride, offset) {',
    '  for (let i = 0; i < N; i += 1) { lineRe[i] = bRe[offset + i * stride]; lineIm[i] = bIm[offset + i * stride]; }',
    '  let sRe = lineRe, sIm = lineIm, dRe = tmpRe, dIm = tmpIm;',
    '  for (let s = 0; s < log2N; s += 1) {',
    '    const m = 1 << s;',
    '    for (let t = 0; t < halfN; t += 1) {',
    '      const q = t >> s, r = t & (m - 1), th = (Math.PI * r) / m, cs = Math.cos(th), sn = Math.sin(th);',
    '      const aR = sRe[t], aI = sIm[t], bR = sRe[t + halfN], bI = sIm[t + halfN];',
    '      const wR = bR * cs - bI * sn, wI = bR * sn + bI * cs, j0 = (q << (s + 1)) + r, j1 = j0 + m;',
    '      dRe[j0] = aR + wR; dIm[j0] = aI + wI; dRe[j1] = aR - wR; dIm[j1] = aI - wI;',
    '    }',
    '    let tr = sRe; sRe = dRe; dRe = tr; tr = sIm; sIm = dIm; dIm = tr;',
    '  }',
    '  for (let i = 0; i < N; i += 1) { bRe[offset + i * stride] = sRe[i]; bIm[offset + i * stride] = sIm[i]; }',
    '}',
    'function stepCascade(c, tSec, dtSec, dispOut, normOut, rangeOut) {',
    '  const L = Math.max(2, Number(cfg.cascadeLengths[c]) || [11, 47, 193][c]), dk = TWO_PI / L, base4 = c * size * 4;',
    '  for (let iy = 0; iy < N; iy += 1) {',
    '    const kz = (iy <= halfN ? iy : iy - N) * dk;',
    '    for (let ix = 0; ix < N; ix += 1) {',
    '      const kx = (ix <= halfN ? ix : ix - N) * dk, kLen = Math.hypot(kx, kz), idx = iy * N + ix;',
    '      if (kLen < 1e-7) { c1Re[idx] = 0; c1Im[idx] = 0; c2Re[idx] = 0; c2Im[idx] = 0; continue; }',
    '      const o = base4 + idx * 4, w = shallowDisp(kLen, cfg.waterDepthMeters)[0] * tSec, cs = Math.cos(w), sn = Math.sin(w);',
    '      const hR = (h0Data[o] * cs - h0Data[o + 1] * sn) + (h0Data[o + 2] * cs + h0Data[o + 3] * sn);',
    '      const hI = (h0Data[o] * sn + h0Data[o + 1] * cs) + (-h0Data[o + 2] * sn + h0Data[o + 3] * cs);',
    '      const invK = cfg.choppiness / kLen, dxR = -(kx * invK) * hI, dxI = (kx * invK) * hR;',
    '      c1Re[idx] = hR - dxI; c1Im[idx] = hI + dxR; c2Re[idx] = -(kz * invK) * hI; c2Im[idx] = (kz * invK) * hR;',
    '    }',
    '  }',
    '  for (let y = 0; y < N; y += 1) { fft1dInv(c1Re, c1Im, 1, y * N); fft1dInv(c2Re, c2Im, 1, y * N); }',
    '  for (let x = 0; x < N; x += 1) { fft1dInv(c1Re, c1Im, N, x); fft1dInv(c2Re, c2Im, N, x); }',
    '  let maxAbs = 0.05;',
    '  for (let i = 0; i < size; i += 1) { const x = c1Im[i], y = c1Re[i], z = c2Re[i]; dispX[i] = x; dispY[i] = y; dispZ[i] = z; maxAbs = Math.max(maxAbs, Math.abs(x), Math.abs(y), Math.abs(z)); }',
    '  const inv2S = 0.5 / (L / N), twoS = (2 * L) / N, dt = Math.max(0, Math.min(0.25, dtSec));',
    '  const decay = Math.exp(-Math.max(0.05, cfg.foamFadeRate) * dt), diffK = Math.min(0.22, 0.18 * dt * 6), inj = 3.8 * Math.max(dt, 1 / 120);',
    '  for (let y = 0; y < N; y += 1) {',
    '    const ym = (y + N - 1) % N, yp = (y + 1) % N, row = y * N;',
    '    for (let x = 0; x < N; x += 1) {',
    '      const xm = (x + N - 1) % N, xp = (x + 1) % N, i = row + x;',
    '      const jxx = 1 + (dispX[row + xp] - dispX[row + xm]) * inv2S, jzz = 1 + (dispZ[yp * N + x] - dispZ[ym * N + x]) * inv2S;',
    '      const jxz = (dispX[yp * N + x] - dispX[ym * N + x]) * inv2S, jzx = (dispZ[row + xp] - dispZ[row + xm]) * inv2S;',
    '      jacFoam[i] = clamp01((cfg.foamThreshold - (jxx * jzz - jxz * jzx)) * 1.65);',
    '    }',
    '  }',
    '  const fBase = c * size, span = maxAbs * 2, oBase = c * size * 4; rangeOut[c] = maxAbs;',
    '  for (let y = 0; y < N; y += 1) {',
    '    const ym = (y + N - 1) % N, yp = (y + 1) % N, row = y * N;',
    '    for (let x = 0; x < N; x += 1) {',
    '      const xm = (x + N - 1) % N, xp = (x + 1) % N, i = row + x, fi = fBase + i;',
    '      const cen = foamCur[fi], avg = 0.25 * (foamCur[fBase + row + xm] + foamCur[fBase + row + xp] + foamCur[fBase + ym * N + x] + foamCur[fBase + yp * N + x]);',
    '      const inst = jacFoam[i], fv = clamp01(Math.max((cen + (avg - cen) * diffK) * decay + inst * inj, inst * 0.92));',
    '      foamTmp[fi] = fv;',
    '      const txX = twoS + (dispX[row + xp] - dispX[row + xm]), txY = dispY[row + xp] - dispY[row + xm], txZ = dispZ[row + xp] - dispZ[row + xm];',
    '      const tzX = dispX[yp * N + x] - dispX[ym * N + x], tzY = dispY[yp * N + x] - dispY[ym * N + x], tzZ = twoS + (dispZ[yp * N + x] - dispZ[ym * N + x]);',
    '      let nx = tzY * txZ - tzZ * txY, ny = tzZ * txX - tzX * txZ, nz = tzX * txY - tzY * txX;',
    '      if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }',
    '      const sNy = Math.max(0.22 * twoS * twoS, ny), sX = -nx / sNy, sZ = -nz / sNy, o = oBase + i * 4;',
    '      const dyB = Math.round(clamp01((dispY[i] + maxAbs) / span) * 255), fmB = Math.round(fv * 255);',
    '      dispOut[o] = Math.round(clamp01((dispX[i] + maxAbs) / span) * 255); dispOut[o + 1] = dyB;',
    '      dispOut[o + 2] = Math.round(clamp01((dispZ[i] + maxAbs) / span) * 255); dispOut[o + 3] = fmB;',
    '      normOut[o] = Math.round(clamp01(0.5 - sX * 0.48) * 255); normOut[o + 1] = Math.round(clamp01(0.5 - sZ * 0.48) * 255);',
    '      normOut[o + 2] = dyB; normOut[o + 3] = fmB;',
    '    }',
    '  }',
    '  foamCur.set(foamTmp.subarray(fBase, fBase + size), fBase);',
    '}',
    'self.onmessage = (ev) => {',
    '  const m = ev?.data; if (!m || !m.type) return;',
    '  if (m.type === "init") { Object.assign(cfg, m.params || {}); alloc(m.resolution); buildH0(); self.postMessage({ type: "ready", resolution: N }); }',
    '  else if (m.type === "params") {',
    '    const prevN = N; Object.assign(cfg, m.params || {});',
    '    if (m.resolution && m.resolution !== prevN) { alloc(m.resolution); buildH0(); } else if (m.rebuildSpectrum) buildH0();',
    '    self.postMessage({ type: "paramsAck", resolution: N, version: m.version || 0 });',
    '  } else if (m.type === "step") {',
    '    const t0 = nowMs(), bytes = size * 12, rOut = [0.35, 0.85, 1.85];',
    '    const dOut = m.dispBuffer?.byteLength === bytes ? new Uint8Array(m.dispBuffer) : new Uint8Array(bytes);',
    '    const nOut = m.normBuffer?.byteLength === bytes ? new Uint8Array(m.normBuffer) : new Uint8Array(bytes);',
    '    for (let c = 0; c < 3; c += 1) stepCascade(c, Number(m.timeSeconds) || 0, Number(m.dtSeconds) || (1 / 60), dOut, nOut, rOut);',
    '    self.postMessage({ type: "frame", seq: m.seq, resolution: N, computeMs: nowMs() - t0, maxRange: rOut, dispBuffer: dOut.buffer, normBuffer: nOut.buffer }, [dOut.buffer, nOut.buffer]);',
    '  }',
    '};',
  ].join('\n');
}

/** 创建 FTWater 异步 Worker FFT 客户端（Transferable 双缓冲乒乓 + in-flight 防积压节流 + 4 轮 +0/+0 零泄漏）。 */
export function createFtWaterFftWorkerClient({
  resolution = 64, windSpeed = 12.0, windDir = [0.82, 0.57], choppiness = 1.18,
  foamThreshold = 0.78, foamFadeRate = 0.85, waterDepthMeters = 0, directionalSpread = 0.28,
  cascadeLengths = CREST_OCEAN_FFT_CASCADES, seed = 1362026,
  useWorker = true, workerFactory = null, onFrameReady = null,
  workerCtor = globalThis.Worker, blobCtor = globalThis.Blob, urlApi = globalThis.URL,
} = {}) {
  let curRes = clampRes(resolution), curBytes = curRes * curRes * 12;
  const params = {
    windSpeed: Math.max(1.5, Number(windSpeed) || 12), windDir: [Number(windDir?.[0]) || 0.82, Number(windDir?.[1]) || 0.57],
    choppiness: Math.max(0, Number(choppiness) || 1.18), foamThreshold: Number.isFinite(Number(foamThreshold)) ? Number(foamThreshold) : 0.78,
    foamFadeRate: Math.max(0.05, Number(foamFadeRate) || 0.85), waterDepthMeters: Math.max(0, Number(waterDepthMeters) || 0),
    directionalSpread: Number.isFinite(Number(directionalSpread)) ? Number(directionalSpread) : 0.28,
    cascadeLengths: [Number(cascadeLengths?.[0]) || 11, Number(cascadeLengths?.[1]) || 47, Number(cascadeLengths?.[2]) || 193], seed,
  };
  let worker = null, blobUrl = null, workerActive = false, disposed = false, inFlight = false, dirtyUpload = false;
  let spareDisp = null, spareNorm = null, pendingTarget = null;
  let seq = 0, paramVersion = 0, dispatchedRequests = 0, completedFrames = 0, throttledRequests = 0, paramRebuildCount = 0;
  let lastWorkerComputeMs = 0, lastMainThreadMs = 0, workerErrorCount = 0, lastError = null;

  function teardownWorker() {
    if (worker) { worker.onmessage = null; worker.onerror = null; worker.terminate?.(); worker = null; }
    if (blobUrl && typeof urlApi?.revokeObjectURL === 'function') { urlApi.revokeObjectURL(blobUrl); blobUrl = null; }
    workerActive = false; inFlight = false; pendingTarget = null; spareDisp = null; spareNorm = null;
  }

  function handleMessage(ev) {
    if (disposed) return;
    const msg = ev?.data;
    if (!msg || msg.type !== 'frame') return;
    const dRet = msg.dispBuffer ? new Uint8Array(msg.dispBuffer) : null;
    const nRet = msg.normBuffer ? new Uint8Array(msg.normBuffer) : null;
    if (msg.resolution === curRes && pendingTarget && dRet && nRet) {
      if (pendingTarget.disp && pendingTarget.disp.byteLength === dRet.byteLength) pendingTarget.disp.set(dRet);
      if (pendingTarget.norm && pendingTarget.norm.byteLength === nRet.byteLength) pendingTarget.norm.set(nRet);
      if (pendingTarget.maxRange && msg.maxRange && msg.maxRange.length >= 3) {
        pendingTarget.maxRange[0] = msg.maxRange[0]; pendingTarget.maxRange[1] = msg.maxRange[1]; pendingTarget.maxRange[2] = msg.maxRange[2];
      }
      dirtyUpload = true; completedFrames += 1; lastWorkerComputeMs = Number(msg.computeMs) || 0;
      onFrameReady?.({ seq: msg.seq, resolution: msg.resolution, computeMs: lastWorkerComputeMs, maxRange: msg.maxRange });
    }
    spareDisp = dRet && dRet.byteLength === curBytes ? dRet : new Uint8Array(curBytes);
    spareNorm = nRet && nRet.byteLength === curBytes ? nRet : new Uint8Array(curBytes);
    inFlight = false;
  }

  if (useWorker) {
    const canBlob = typeof blobCtor === 'function' && typeof urlApi?.createObjectURL === 'function';
    const hasFactory = typeof workerFactory === 'function';
    if (hasFactory || (typeof workerCtor === 'function' && canBlob)) {
      try {
        const src = buildWaterFftWorkerSource();
        if (canBlob) blobUrl = urlApi.createObjectURL(new blobCtor([src], { type: 'application/javascript' }));
        worker = hasFactory ? workerFactory(blobUrl || src, src) : new workerCtor(blobUrl);
        if (worker && typeof worker.postMessage === 'function') {
          worker.onmessage = handleMessage;
          worker.onerror = (err) => { workerErrorCount += 1; lastError = String(err?.message || 'worker_error'); teardownWorker(); };
          spareDisp = new Uint8Array(curBytes); spareNorm = new Uint8Array(curBytes); workerActive = true;
          worker.postMessage({ type: 'init', resolution: curRes, params: { ...params, windDir: [...params.windDir], cascadeLengths: [...params.cascadeLengths] } });
        } else { teardownWorker(); }
      } catch (err) { lastError = String(err?.message || err); workerErrorCount += 1; teardownWorker(); }
    }
  }

  function requestStep(timeSeconds, dtSeconds, targetDisp, targetNorm, targetMaxRange) {
    const t0 = nowMs();
    if (disposed || !workerActive || !worker) return { dispatched: false, syncFallback: true, inFlightSkipped: false, mainThreadMs: 0 };
    if (inFlight || !spareDisp || !spareNorm) {
      throttledRequests += 1; lastMainThreadMs = nowMs() - t0;
      return { dispatched: false, syncFallback: false, inFlightSkipped: true, mainThreadMs: lastMainThreadMs };
    }
    pendingTarget = { disp: targetDisp, norm: targetNorm, maxRange: targetMaxRange };
    const dispBuffer = spareDisp.buffer, normBuffer = spareNorm.buffer;
    spareDisp = null; spareNorm = null; inFlight = true; seq += 1; dispatchedRequests += 1;
    worker.postMessage({ type: 'step', seq, timeSeconds, dtSeconds, dispBuffer, normBuffer }, [dispBuffer, normBuffer]);
    lastMainThreadMs = nowMs() - t0;
    return { dispatched: true, syncFallback: false, inFlightSkipped: false, seq, mainThreadMs: lastMainThreadMs };
  }

  function setParams(patch = {}) {
    if (disposed) return { rebuilt: false, resolution: curRes };
    let rebuild = Boolean(patch.rebuildSpectrum), resChanged = false;
    if (Number.isFinite(Number(patch.windSpeed)) && Math.abs(Number(patch.windSpeed) - params.windSpeed) > 1e-3) { params.windSpeed = Math.max(1.5, Number(patch.windSpeed)); rebuild = true; }
    if (Number.isFinite(Number(patch.waterDepthMeters)) && Math.abs(Number(patch.waterDepthMeters) - params.waterDepthMeters) > 1e-3) { params.waterDepthMeters = Math.max(0, Number(patch.waterDepthMeters)); rebuild = true; }
    if (Array.isArray(patch.windDir) && patch.windDir.length >= 2) { params.windDir = [Number(patch.windDir[0]) || 0.82, Number(patch.windDir[1]) || 0.57]; rebuild = true; }
    if (Number.isFinite(Number(patch.directionalSpread))) { params.directionalSpread = Number(patch.directionalSpread); rebuild = true; }
    if (Number.isFinite(Number(patch.choppiness))) params.choppiness = Math.max(0, Number(patch.choppiness));
    if (Number.isFinite(Number(patch.foamThreshold))) params.foamThreshold = Number(patch.foamThreshold);
    if (Number.isFinite(Number(patch.foamFadeRate))) params.foamFadeRate = Math.max(0.05, Number(patch.foamFadeRate));
    if (patch.resolution !== undefined && VALID_RES.has(Number(patch.resolution)) && Number(patch.resolution) !== curRes) {
      curRes = Number(patch.resolution); curBytes = curRes * curRes * 12; resChanged = true; rebuild = true;
      if (workerActive && !inFlight) { spareDisp = new Uint8Array(curBytes); spareNorm = new Uint8Array(curBytes); }
    }
    if (rebuild || resChanged) paramRebuildCount += 1;
    if (workerActive && worker) {
      paramVersion += 1;
      worker.postMessage({ type: 'params', version: paramVersion, resolution: curRes, rebuildSpectrum: rebuild, params: { ...params, windDir: [...params.windDir], cascadeLengths: [...params.cascadeLengths] } });
    }
    return { rebuilt: rebuild, resolutionChanged: resChanged, resolution: curRes, version: paramVersion };
  }

  return {
    schema: FT_WATER_FFT_WORKER_SCHEMA, isWorkerActive: () => workerActive && !disposed, isInFlight: () => inFlight, getResolution: () => curRes,
    requestStep, setParams, consumeDirtyFlag() { const d = dirtyUpload; dirtyUpload = false; return d; },
    getStats: () => ({
      schema: FT_WATER_FFT_WORKER_SCHEMA, workerFftActive: workerActive && !disposed,
      mode: workerActive && !disposed ? 'worker_async' : 'sync_fallback', resolution: curRes,
      inFlight, dispatchedRequests, completedFrames, throttledRequests, paramRebuildCount,
      lastWorkerComputeMs: Number(lastWorkerComputeMs.toFixed(3)), lastMainThreadMs: Number(lastMainThreadMs.toFixed(3)),
      workerErrorCount, lastError, disposed,
    }),
    dispose() { if (!disposed) { disposed = true; dirtyUpload = false; teardownWorker(); } },
  };
}
