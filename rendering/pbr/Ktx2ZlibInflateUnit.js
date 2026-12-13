// Ktx2ZlibInflateUnit.js — L2 PBR 纯无耦合零依赖 ZLIB/DEFLATE (RFC 1950/1951) 同步解压与 KTX2 载荷真实解包单元（FTEngine v0.3.2.0 · R1-DEF-01）。
// 严守 SPEC-ENG-KISS-001：
//   1. 100% 零 DOM、零 node:zlib 裸模块导入（浏览器 ESM 与 Node 同源运行，0 打包污染）；
//   2. 完整实现 RFC 1951 Stored / Fixed Huffman / Dynamic Huffman 解压，同步真实还原 SharedAssets ZLIB(sc=3) KTX2 LUT 与 RGBA8 纹理像素；
//   3. 对 sc=1/2 且 vkFormat=0 缺 WASM 转码器时严禁伪报 isBlockCompressed=true。

const LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
];
const LEN_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
  257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
  7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function buildHuffmanTable(lengths, numSyms) {
  let maxBits = 0;
  const blCount = new Int32Array(16);
  for (let i = 0; i < numSyms; i += 1) {
    const len = lengths[i];
    if (len > 0) {
      blCount[len] += 1;
      if (len > maxBits) maxBits = len;
    }
  }
  if (maxBits === 0) return { table: new Int32Array(1), mask: 0, maxBits: 0 };

  const nextCode = new Int32Array(16);
  let code = 0;
  for (let bits = 1; bits <= maxBits; bits += 1) {
    code = (code + blCount[bits - 1]) << 1;
    nextCode[bits] = code;
  }

  const size = 1 << maxBits;
  const table = new Int32Array(size).fill(-1);
  for (let sym = 0; sym < numSyms; sym += 1) {
    const len = lengths[sym];
    if (len === 0) continue;
    const c = nextCode[len]++;
    // 反转位序以匹配 DEFLATE LSB-first 比特流
    let rev = 0;
    for (let b = 0; b < len; b += 1) {
      rev = (rev << 1) | ((c >>> b) & 1);
    }
    const entry = (sym << 5) | len;
    const step = 1 << len;
    for (let idx = rev; idx < size; idx += step) {
      table[idx] = entry;
    }
  }
  return { table, mask: size - 1, maxBits };
}

const FIXED_LIT_LENGTHS = new Uint8Array(288);
for (let i = 0; i <= 143; i += 1) FIXED_LIT_LENGTHS[i] = 8;
for (let i = 144; i <= 255; i += 1) FIXED_LIT_LENGTHS[i] = 9;
for (let i = 256; i <= 279; i += 1) FIXED_LIT_LENGTHS[i] = 7;
for (let i = 280; i <= 287; i += 1) FIXED_LIT_LENGTHS[i] = 8;
const FIXED_DIST_LENGTHS = new Uint8Array(32).fill(5);

const FIXED_LIT_TABLE = buildHuffmanTable(FIXED_LIT_LENGTHS, 288);
const FIXED_DIST_TABLE = buildHuffmanTable(FIXED_DIST_LENGTHS, 32);

/**
 * 零依赖同步 RFC 1951 raw DEFLATE 解压。
 */
export function inflateRawSync(src, startOffset = 0, expectedSize = 0) {
  const bytes = src instanceof Uint8Array ? src : new Uint8Array(src);
  let bytePos = startOffset;
  let bitBuf = 0;
  let bitCount = 0;

  let out = new Uint8Array(Math.max(256, expectedSize || bytes.byteLength * 3));
  let outPos = 0;

  function ensureCap(extra) {
    if (outPos + extra <= out.length) return;
    let nextLen = out.length * 2;
    while (nextLen < outPos + extra) nextLen *= 2;
    const next = new Uint8Array(nextLen);
    next.set(out.subarray(0, outPos));
    out = next;
  }

  function fillBits(needed) {
    while (bitCount < needed && bytePos < bytes.length) {
      bitBuf |= bytes[bytePos++] << bitCount;
      bitCount += 8;
    }
  }

  function readBits(n) {
    if (n === 0) return 0;
    fillBits(n);
    if (bitCount < n) throw new Error('Unexpected EOF in DEFLATE bitstream');
    const val = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCount -= n;
    return val;
  }

  function decodeSym(ht) {
    if (ht.maxBits <= 0) throw new Error('Empty DEFLATE Huffman table');
    fillBits(ht.maxBits);
    const entry = ht.table[bitBuf & ht.mask];
    if (entry < 0) throw new Error('Invalid DEFLATE Huffman code');
    const len = entry & 31;
    if (len <= 0 || bitCount < len) throw new Error('Truncated DEFLATE Huffman symbol');
    bitBuf >>>= len;
    bitCount -= len;
    return entry >>> 5;
  }

  let isFinal = 0;
  while (!isFinal) {
    isFinal = readBits(1);
    const btype = readBits(2);
    if (btype === 0) {
      // Stored uncompressed block
      bitBuf = 0;
      bitCount = 0;
      if (bytePos + 4 > bytes.length) throw new Error('Truncated stored DEFLATE block');
      const len = bytes[bytePos] | (bytes[bytePos + 1] << 8);
      const nlen = bytes[bytePos + 2] | (bytes[bytePos + 3] << 8);
      bytePos += 4;
      if ((len ^ 0xffff) !== nlen) throw new Error('Corrupt stored DEFLATE length');
      if (bytePos + len > bytes.length) throw new Error('Truncated stored DEFLATE payload');
      ensureCap(len);
      out.set(bytes.subarray(bytePos, bytePos + len), outPos);
      bytePos += len;
      outPos += len;
    } else if (btype === 1 || btype === 2) {
      let litTable = FIXED_LIT_TABLE;
      let distTable = FIXED_DIST_TABLE;
      if (btype === 2) {
        const hlit = readBits(5) + 257;
        const hdist = readBits(5) + 1;
        const hclen = readBits(4) + 4;
        const clLens = new Uint8Array(19);
        for (let i = 0; i < hclen; i += 1) clLens[CL_ORDER[i]] = readBits(3);
        const clTable = buildHuffmanTable(clLens, 19);
        const allLens = new Uint8Array(hlit + hdist);
        let idx = 0;
        while (idx < hlit + hdist) {
          const sym = decodeSym(clTable);
          if (sym < 16) {
            allLens[idx++] = sym;
          } else if (sym === 16) {
            const rep = readBits(2) + 3;
            const prev = idx > 0 ? allLens[idx - 1] : 0;
            for (let r = 0; r < rep && idx < allLens.length; r += 1) allLens[idx++] = prev;
          } else if (sym === 17) {
            const rep = readBits(3) + 3;
            idx += rep;
          } else {
            const rep = readBits(7) + 11;
            idx += rep;
          }
        }
        litTable = buildHuffmanTable(allLens.subarray(0, hlit), hlit);
        distTable = buildHuffmanTable(allLens.subarray(hlit, hlit + hdist), hdist);
      }

      while (true) {
        const sym = decodeSym(litTable);
        if (sym < 256) {
          ensureCap(1);
          out[outPos++] = sym;
        } else if (sym === 256) {
          break;
        } else {
          const lenIdx = sym - 257;
          if (lenIdx < 0 || lenIdx >= LEN_BASE.length) throw new Error('Invalid DEFLATE length symbol');
          const length = LEN_BASE[lenIdx] + readBits(LEN_EXTRA[lenIdx]);
          const distSym = decodeSym(distTable);
          if (distSym < 0 || distSym >= DIST_BASE.length) throw new Error('Invalid DEFLATE distance symbol');
          const dist = DIST_BASE[distSym] + readBits(DIST_EXTRA[distSym]);
          if (dist > outPos) throw new Error('DEFLATE distance exceeds output window');
          ensureCap(length);
          for (let k = 0; k < length; k += 1) {
            out[outPos] = out[outPos - dist];
            outPos += 1;
          }
        }
      }
    } else {
      throw new Error(`Unsupported DEFLATE block type: ${btype}`);
    }
  }

  return out.subarray(0, outPos);
}

function computeAdler32(bytes) {
  let s1 = 1;
  let s2 = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    s1 = (s1 + bytes[i]) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  return ((s2 << 16) | s1) >>> 0;
}

/**
 * 零依赖同步 RFC 1950 ZLIB 解压（兼容 0x789C / 0x7801 / 0x78DA + Adler-32 尾校验，Node 与浏览器完全同源）。
 */
export function inflateZlibSync(src, expectedSize = 0) {
  const bytes = src instanceof Uint8Array ? src : new Uint8Array(src);
  if (bytes.byteLength < 6) throw new Error('ZLIB payload too short');
  const cmf = bytes[0];
  const flg = bytes[1];
  if ((cmf & 0x0f) !== 8 || ((cmf << 8) | flg) % 31 !== 0) {
    throw new Error(`Invalid ZLIB header: 0x${cmf.toString(16)}${flg.toString(16)}`);
  }
  const hasDict = (flg & 0x20) !== 0;
  const startOff = hasDict ? 6 : 2;
  const inflated = inflateRawSync(bytes.subarray(0, bytes.byteLength - 4), startOff, expectedSize);
  const tailOff = bytes.byteLength - 4;
  const expectedAdler =
    ((bytes[tailOff] << 24) | (bytes[tailOff + 1] << 16) | (bytes[tailOff + 2] << 8) | bytes[tailOff + 3]) >>> 0;
  const actualAdler = computeAdler32(inflated);
  if (actualAdler !== expectedAdler) {
    throw new Error(`ZLIB Adler-32 mismatch: expected 0x${expectedAdler.toString(16)}, got 0x${actualAdler.toString(16)}`);
  }
  return inflated;
}

/**
 * 解析单级 KTX2 载荷：真实消费 supercompressionScheme=0（无压缩）/ 3（ZLIB），
 * 并对 sc=1/2 且 vkFormat=0 无 WASM 转码器诚实标识 cannotUseBlockCompressed=true（绝不假标 isBlockCompressed=true）。
 */
export function unpackKtx2LevelPayload(rawSlice, parsedHeader, expectedUncompressedBytes = 0) {
  const sc = Number(parsedHeader?.supercompressionScheme ?? 0);
  const vkFormat = Number(parsedHeader?.vkFormat ?? 0);

  if (sc === 3) {
    const inflated = inflateZlibSync(rawSlice, expectedUncompressedBytes);
    return {
      ok: true,
      decompressed: true,
      supercompressionScheme: 3,
      bytes: inflated,
      requiresWasmTranscoder: vkFormat === 0,
    };
  }

  if (sc === 0) {
    return {
      ok: true,
      decompressed: false,
      supercompressionScheme: 0,
      bytes: rawSlice,
      requiresWasmTranscoder: vkFormat === 0,
    };
  }

  // sc=1 (BasisLZ) / sc=2 (Zstd) 等超级压缩需要 WASM 转码器，绝不可把压缩流伪装成 GPU 块压缩数据
  return {
    ok: false,
    decompressed: false,
    supercompressionScheme: sc,
    bytes: rawSlice,
    requiresWasmTranscoder: true,
  };
}
