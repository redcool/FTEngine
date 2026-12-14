// Ktx2ZlibInflateUnit.js — L2 PBR 向下兼容薄重导出入口（FTEngine v0.4.0.0 · 决策 #66 圆桌条款 #2）。
// 纯无依赖 RFC 1950/1951 ZLIB 解压已统一归口至 rendering/common/Ktx2HeaderAndFormatGuard.js（底层共享 L1 Ktx2BinaryCodec）。

export {
  inflateRawSync,
  inflateZlibSync,
  unpackKtx2LevelPayload,
} from '../common/Ktx2HeaderAndFormatGuard.js';
