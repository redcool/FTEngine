// SimpleBloomPyramidMath.js — SimpleBloom 4 级 Jimenez 13-Tap 双线性下采 + 9-Tap 3x3 Tent 渐进上采金字塔纯数学参考核（L0 · <=160L）。
// 零 Three.js / 零 DOM / 零 WebGPU 对象依赖；与 WGSL 着色器 1:1 数学同构，供无色块/零漏采/单调平滑度验证复用。

export const SIMPLE_BLOOM_PYRAMID_LEVELS = 4;
export const SIMPLE_BLOOM_DEFAULT_SCATTER = 0.65;

const OFFS_13TAP = Object.freeze([
  [-2, -2], [0, -2], [2, -2],
  [-2, 0], [0, 0], [2, 0],
  [-2, 2], [0, 2], [2, 2],
  [-1, -1], [1, -1], [-1, 1], [1, 1],
]);

const TENT_9TAP = Object.freeze([
  [-1, -1, 1], [0, -1, 2], [1, -1, 1],
  [-1, 0, 2], [0, 0, 4], [1, 0, 2],
  [-1, 1, 1], [0, 1, 2], [1, 1, 1],
]);

/** 计算 4 级 Bloom 金字塔尺寸 [1/2, 1/4, 1/8, 1/16]。 */
export function computeSimpleBloomPyramidSizes(width, height, levels = SIMPLE_BLOOM_PYRAMID_LEVELS) {
  const out = [];
  let cw = Math.max(2, Math.trunc(Number(width) || 2));
  let ch = Math.max(2, Math.trunc(Number(height) || 2));
  const n = Math.max(1, Math.min(6, Math.trunc(levels) || SIMPLE_BLOOM_PYRAMID_LEVELS));
  for (let i = 0; i < n; i += 1) {
    cw = Math.max(2, Math.ceil(cw / 2));
    ch = Math.max(2, Math.ceil(ch / 2));
    out.push([cw, ch]);
  }
  return out;
}

export function sampleBilinearRgbCpu(buf, w, h, u, v, out = [0, 0, 0]) {
  const cu = Math.max(0.5 / w, Math.min(1 - 0.5 / w, u));
  const cv = Math.max(0.5 / h, Math.min(1 - 0.5 / h, v));
  const fx = cu * w - 0.5, fy = cv * h - 0.5;
  const x0 = Math.max(0, Math.min(w - 1, Math.floor(fx))), y0 = Math.max(0, Math.min(h - 1, Math.floor(fy)));
  const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
  const tx = Math.max(0, Math.min(1, fx - x0)), ty = Math.max(0, Math.min(1, fy - y0));
  const i00 = (y0 * w + x0) * 3, i10 = (y0 * w + x1) * 3, i01 = (y1 * w + x0) * 3, i11 = (y1 * w + x1) * 3;
  for (let c = 0; c < 3; c += 1) {
    const top = buf[i00 + c] * (1 - tx) + buf[i10 + c] * tx;
    const bot = buf[i01 + c] * (1 - tx) + buf[i11 + c] * tx;
    out[c] = Math.max(0, top * (1 - ty) + bot * ty);
  }
  return out;
}

export function prefilterSoftReinhardCpu(rgb, thresh, kneeRatio, maxVal) {
  const r = Math.max(0, rgb[0]), g = Math.max(0, rgb[1]), b = Math.max(0, rgb[2]);
  const br = Math.max(r, g, b);
  const knee = Math.max(0.001, thresh * kneeRatio);
  const soft = Math.max(0, Math.min(2 * knee, br - thresh + knee));
  const contrib = Math.max((soft * soft) / (4 * knee + 1e-5), br - thresh) / Math.max(br, 1e-5);
  const k = Math.max(0, contrib);
  const er = r * k, eg = g * k, eb = b * k;
  const luma = Math.max(er * 0.2126 + eg * 0.7152 + eb * 0.0722, 1e-4);
  const scale = maxVal / (luma + maxVal);
  return [er * scale, eg * scale, eb * scale];
}

/** CPU 同源 Jimenez 13-Tap 下采样 + 4 级 9-Tap 3x3 Tent 渐进上采样金字塔求值器。 */
export function evaluateSimpleBloomPyramidCpu(srcRgb3, width, height, {
  threshold = 1.15, softKnee = 0.35, intensity = 0.28, bloomClamp = 3.5, scatter = SIMPLE_BLOOM_DEFAULT_SCATTER,
} = {}) {
  const sizes = computeSimpleBloomPyramidSizes(width, height, SIMPLE_BLOOM_PYRAMID_LEVELS);
  const cap = Math.max(0.5, Number(bloomClamp) || 3.5);
  const downBufs = [];
  let prevBuf = srcRgb3, prevW = width, prevH = height;
  const tap = [0, 0, 0];

  for (let lv = 0; lv < sizes.length; lv += 1) {
    const [dw, dh] = sizes[lv];
    const dst = new Float32Array(dw * dh * 3);
    const tx = 1 / prevW, ty = 1 / prevH;
    for (let y = 0; y < dh; y += 1) {
      for (let x = 0; x < dw; x += 1) {
        const u = (x + 0.5) / dw, v = (y + 0.5) / dh;
        const s = OFFS_13TAP.map(([ox, oy]) => {
          sampleBilinearRgbCpu(prevBuf, prevW, prevH, u + ox * tx, v + oy * ty, tap);
          return lv === 0 ? prefilterSoftReinhardCpu(tap, threshold, softKnee, cap) : [tap[0], tap[1], tap[2]];
        });
        const idx = (y * dw + x) * 3;
        if (lv === 0) {
          const grp = [[9, 10, 11, 12], [0, 1, 3, 4], [1, 2, 4, 5], [3, 4, 6, 7], [4, 5, 7, 8]].map((ids) => [
            (s[ids[0]][0] + s[ids[1]][0] + s[ids[2]][0] + s[ids[3]][0]) * 0.25,
            (s[ids[0]][1] + s[ids[1]][1] + s[ids[2]][1] + s[ids[3]][1]) * 0.25,
            (s[ids[0]][2] + s[ids[1]][2] + s[ids[2]][2] + s[ids[3]][2]) * 0.25,
          ]);
          const bw = [0.5, 0.125, 0.125, 0.125, 0.125];
          const kw = grp.map((g, gi) => bw[gi] / (1 + Math.max(0, g[0] * 0.2126 + g[1] * 0.7152 + g[2] * 0.0722)));
          const wSum = Math.max(1e-5, kw[0] + kw[1] + kw[2] + kw[3] + kw[4]);
          for (let c = 0; c < 3; c += 1) dst[idx + c] = (grp[0][c] * kw[0] + grp[1][c] * kw[1] + grp[2][c] * kw[2] + grp[3][c] * kw[3] + grp[4][c] * kw[4]) / wSum;
        } else {
          for (let c = 0; c < 3; c += 1) {
            dst[idx + c] = s[4][c] * 0.125 + (s[0][c] + s[2][c] + s[6][c] + s[8][c]) * 0.03125
              + (s[1][c] + s[3][c] + s[5][c] + s[7][c]) * 0.0625 + (s[9][c] + s[10][c] + s[11][c] + s[12][c]) * 0.125;
          }
        }
      }
    }
    downBufs.push(dst);
    prevBuf = dst; prevW = dw; prevH = dh;
  }

  const tent9 = (buf, bw, bh, u, v) => {
    const dx = 1 / bw, dy = 1 / bh, acc = [0, 0, 0];
    for (const [ox, oy, w] of TENT_9TAP) {
      sampleBilinearRgbCpu(buf, bw, bh, u + ox * dx, v + oy * dy, tap);
      acc[0] += tap[0] * w; acc[1] += tap[1] * w; acc[2] += tap[2] * w;
    }
    return [acc[0] * 0.0625, acc[1] * 0.0625, acc[2] * 0.0625];
  };

  let curUp = downBufs[downBufs.length - 1];
  let curUpW = sizes[sizes.length - 1][0], curUpH = sizes[sizes.length - 1][1];
  for (let lv = sizes.length - 2; lv >= 0; lv -= 1) {
    const [dw, dh] = sizes[lv], high = downBufs[lv], merged = new Float32Array(dw * dh * 3);
    for (let y = 0; y < dh; y += 1) {
      for (let x = 0; x < dw; x += 1) {
        const lowT = tent9(curUp, curUpW, curUpH, (x + 0.5) / dw, (y + 0.5) / dh), idx = (y * dw + x) * 3;
        for (let c = 0; c < 3; c += 1) merged[idx + c] = high[idx + c] * (1 - scatter) + lowT[c] * scatter;
      }
    }
    curUp = merged; curUpW = dw; curUpH = dh;
  }

  const bloomOut = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const b = tent9(curUp, curUpW, curUpH, (x + 0.5) / width, (y + 0.5) / height), idx = (y * width + x) * 3;
      for (let c = 0; c < 3; c += 1) bloomOut[idx + c] = Math.min(cap, b[c] * intensity);
    }
  }
  return { sizes, downBufs, topUpBuf: curUp, bloomOut };
}
