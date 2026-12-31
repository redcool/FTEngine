// FtAssetCompressionBudgetAdvisor.js — build-deploy 5 平台发包前资源压缩与包体预算体检器（零 DOM/Three · --release 0 B 纯发包工具隔离 · <=240L）。

import { FT_BUILD_PROFILE_CATALOG } from './FtBuildProfileModel.js';

export const FT_BUDGET_VERDICTS = Object.freeze({ PASS: 'PASS', WARN: 'WARN', BLOCK: 'BLOCK' });

const MEGABYTE = 1024 * 1024;
const PROFILE_ALIASES = Object.freeze({
  web: 'web_static', html5: 'web_static', web_static: 'web_static',
  android: 'android_capacitor', android_capacitor: 'android_capacitor',
  ios: 'ios_capacitor', ios_capacitor: 'ios_capacitor',
  pc: 'desktop_tauri', desktop: 'desktop_tauri', steam: 'desktop_tauri', steamdeck: 'desktop_tauri', desktop_tauri: 'desktop_tauri',
  minigame: 'minigame_adapter', wechat: 'minigame_adapter', douyin: 'minigame_adapter', minigame_adapter: 'minigame_adapter',
});

const PLATFORM_AUDIT_RULES = Object.freeze({
  web_static: Object.freeze({ preferredTextureCodec: 'KTX2 BC7/ASTC', rawTexWarnBytes: 384 * 1024, rawTexWarnDim: 1024, modelWarnBytes: 1.5 * MEGABYTE, modelWarnTris: 25000, singleAssetWarnRatio: 0.25 }),
  android_capacitor: Object.freeze({ preferredTextureCodec: 'KTX2 ASTC 4x4/6x6', rawTexWarnBytes: 256 * 1024, rawTexWarnDim: 512, modelWarnBytes: 2 * MEGABYTE, modelWarnTris: 25000, singleAssetWarnRatio: 0.20 }),
  ios_capacitor: Object.freeze({ preferredTextureCodec: 'KTX2 ASTC 4x4/6x6', rawTexWarnBytes: 256 * 1024, rawTexWarnDim: 512, modelWarnBytes: 2 * MEGABYTE, modelWarnTris: 30000, singleAssetWarnRatio: 0.20 }),
  desktop_tauri: Object.freeze({ preferredTextureCodec: 'KTX2 BC7', rawTexWarnBytes: 1024 * 1024, rawTexWarnDim: 2048, modelWarnBytes: 8 * MEGABYTE, modelWarnTris: 80000, singleAssetWarnRatio: 0.25 }),
  minigame_adapter: Object.freeze({ preferredTextureCodec: 'KTX2 ASTC 6x6 (主包严控)', rawTexWarnBytes: 128 * 1024, rawTexWarnDim: 512, modelWarnBytes: 400 * 1024, modelWarnTris: 12000, singleAssetWarnRatio: 0.20 }),
});

const UNCOMPRESSED_TEX_EXTS = new Set(['.png', '.jpg', '.jpeg', '.bmp', '.tga', '.webp']);
const MODEL_EXTS = new Set(['.glb', '.gltf', '.ftvm', '.ftvg']);
const AUDIO_EXTS = new Set(['.ogg', '.mp3', '.wav', '.flac', '.m4a', '.ftaud']);

function finiteNonNeg(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : fallback;
}

function getExtension(assetPath) {
  const clean = String(assetPath || '').trim().toLowerCase().split(/[?#]/)[0];
  const dotIdx = clean.lastIndexOf('.');
  return dotIdx >= 0 ? clean.slice(dotIdx) : '';
}

/** 规范化 5 平台 Profile ID 并返回对应的预算与压缩体检基线。 */
export function resolvePlatformBudgetProfile(profileOrAlias = 'web_static') {
  const key = PROFILE_ALIASES[String(profileOrAlias || '').trim().toLowerCase()] || 'web_static';
  const catalogItem = FT_BUILD_PROFILE_CATALOG.find((item) => item.id === key) || FT_BUILD_PROFILE_CATALOG[0];
  const rules = PLATFORM_AUDIT_RULES[catalogItem.id] || PLATFORM_AUDIT_RULES.web_static;
  return {
    id: catalogItem.id, name: catalogItem.name,
    limitBytes: Math.round(catalogItem.budgetMb * MEGABYTE),
    warnBytes: Math.round(catalogItem.warnMb * MEGABYTE),
    ...rules,
  };
}

function classifyExtension(ext) {
  if (ext === '.ktx2' || UNCOMPRESSED_TEX_EXTS.has(ext)) return 'texture';
  if (MODEL_EXTS.has(ext)) return 'model';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  return 'other';
}

/** 针对目标平台对发包资源清单执行压缩与包体预算体检，返回量化省体积估算、Top 巨型资源与 PASS/WARN/BLOCK 裁决。 */
export function auditAssetCompressionAndBudget(assets = [], {
  profileId = 'web_static', topN = 10, budgetOverrideMb = null, warnOverrideMb = null,
} = {}) {
  const profile = resolvePlatformBudgetProfile(profileId);
  const limitBytes = Number(budgetOverrideMb) > 0 ? Math.round(Number(budgetOverrideMb) * MEGABYTE) : profile.limitBytes;
  const warnBytes = Math.min(limitBytes, Number(warnOverrideMb) > 0 ? Math.round(Number(warnOverrideMb) * MEGABYTE) : profile.warnBytes);
  const maxTop = Math.max(1, Math.min(50, Math.trunc(finiteNonNeg(topN, 10))));

  const findings = [];
  const analyzed = [];
  const categoryBytes = { texture: 0, model: 0, audio: 0, other: 0 };
  let totalBytes = 0;
  let estimatedTotalSavingsBytes = 0;

  const list = Array.isArray(assets) ? assets : [];
  for (let i = 0; i < list.length; i += 1) {
    const raw = list[i];
    if (!raw) continue;
    const assetPath = String(raw.path || raw.name || `asset_${i}`).replace(/\\/g, '/');
    const bytes = Math.round(finiteNonNeg(raw.bytes ?? raw.sizeBytes, 0));
    const ext = getExtension(assetPath);
    const category = classifyExtension(ext);
    const width = Math.trunc(finiteNonNeg(raw.width, 0));
    const height = Math.trunc(finiteNonNeg(raw.height, 0));
    const maxDim = Math.max(width, height);
    const triangles = Math.trunc(finiteNonNeg(raw.triangles, 0));

    totalBytes += bytes;
    categoryBytes[category] = (categoryBytes[category] || 0) + bytes;
    let savingsBytes = 0;
    let compressed = ext === '.ktx2' || ext === '.ftvm' || ext === '.ftvg' || ext === '.ogg' || ext === '.mp3' || ext === '.ftaud';

    // 1. 未压缩大图检测（.png / .jpg / .jpeg / .webp 等 → 建议转 KTX2 BC7/ASTC）
    if (UNCOMPRESSED_TEX_EXTS.has(ext) && !raw.ktx2Compressed) {
      if (bytes >= profile.rawTexWarnBytes || maxDim >= profile.rawTexWarnDim) {
        const savingsRatio = ext === '.png' || ext === '.bmp' || ext === '.tga' ? 0.72 : 0.42;
        savingsBytes = Math.round(bytes * savingsRatio);
        findings.push({
          severity: bytes > limitBytes * 0.25 ? FT_BUDGET_VERDICTS.BLOCK : FT_BUDGET_VERDICTS.WARN,
          code: 'UNCOMPRESSED_LARGE_TEXTURE',
          path: assetPath, category, bytes, estimatedSavingsBytes: savingsBytes,
          recommendation: `建议转为 ${profile.preferredTextureCodec}（预计缩减 ~${Math.round(savingsRatio * 100)}% 体积与 ~75% 显存）`,
        });
      }
    }

    // 2. 高面数或大体积未 Meshopt 压缩模型检测（.glb / .gltf）
    if (ext === '.glb' || ext === '.gltf') {
      const hasMeshCompression = Boolean(raw.meshoptCompressed || raw.dracoCompressed);
      compressed = hasMeshCompression;
      if (!hasMeshCompression && (triangles >= profile.modelWarnTris || bytes >= profile.modelWarnBytes)) {
        const savingsRatio = 0.55;
        savingsBytes = Math.round(bytes * savingsRatio);
        findings.push({
          severity: bytes > limitBytes * 0.35 ? FT_BUDGET_VERDICTS.BLOCK : FT_BUDGET_VERDICTS.WARN,
          code: 'UNCOMPRESSED_HIGH_POLY_MODEL',
          path: assetPath, category, bytes, triangles, estimatedSavingsBytes: savingsBytes,
          recommendation: '建议启用 Meshopt 量化压缩或烘焙为 .ftvm VirtualMesh DAG（预计省体积 ~55%）',
        });
      }
    }

    // 3. 未压缩音频检测（.wav / .flac）
    if (ext === '.wav' || ext === '.flac') {
      compressed = false;
      if (bytes >= 128 * 1024) {
        const savingsRatio = 0.85;
        savingsBytes = Math.round(bytes * savingsRatio);
        findings.push({
          severity: FT_BUDGET_VERDICTS.WARN,
          code: 'UNCOMPRESSED_AUDIO_ASSET',
          path: assetPath, category, bytes, estimatedSavingsBytes: savingsBytes,
          recommendation: '建议转为 OGG/AAC 或 .ftaud 压缩音频流（预计省体积 ~85%）',
        });
      }
    }

    estimatedTotalSavingsBytes += savingsBytes;
    analyzed.push({ path: assetPath, ext, category, bytes, compressed, estimatedSavingsBytes: savingsBytes });
  }

  // 4. 平台总预算与单资源超标裁决
  let verdict = FT_BUDGET_VERDICTS.PASS;
  if (totalBytes > limitBytes) {
    verdict = FT_BUDGET_VERDICTS.BLOCK;
    findings.unshift({
      severity: FT_BUDGET_VERDICTS.BLOCK,
      code: 'PLATFORM_BUDGET_EXCEEDED',
      path: '*', category: 'budget', bytes: totalBytes, estimatedSavingsBytes: estimatedTotalSavingsBytes,
      recommendation: `${profile.name} 总包体 ${(totalBytes / MEGABYTE).toFixed(2)}MB 超过硬红线 ${(limitBytes / MEGABYTE).toFixed(2)}MB`,
    });
  } else if (totalBytes >= warnBytes) {
    verdict = FT_BUDGET_VERDICTS.WARN;
    findings.unshift({
      severity: FT_BUDGET_VERDICTS.WARN,
      code: 'PLATFORM_BUDGET_WARNING',
      path: '*', category: 'budget', bytes: totalBytes, estimatedSavingsBytes: estimatedTotalSavingsBytes,
      recommendation: `${profile.name} 总包体 ${(totalBytes / MEGABYTE).toFixed(2)}MB 已触达预警水位 ${(warnBytes / MEGABYTE).toFixed(2)}MB`,
    });
  }

  for (let i = 0; i < findings.length; i += 1) {
    if (findings[i].severity === FT_BUDGET_VERDICTS.BLOCK) verdict = FT_BUDGET_VERDICTS.BLOCK;
    else if (findings[i].severity === FT_BUDGET_VERDICTS.WARN && verdict === FT_BUDGET_VERDICTS.PASS) verdict = FT_BUDGET_VERDICTS.WARN;
  }

  analyzed.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
  const topHeavyAssets = analyzed.slice(0, maxTop).map((item) => ({
    ...item, sharePct: totalBytes > 0 ? Number(((item.bytes / totalBytes) * 100).toFixed(2)) : 0,
  }));

  const projectedCompressedBytes = Math.max(0, totalBytes - estimatedTotalSavingsBytes);
  return {
    profileId: profile.id, profileName: profile.name, preferredTextureCodec: profile.preferredTextureCodec,
    verdict, assetCount: analyzed.length,
    totalBytes, totalMb: Number((totalBytes / MEGABYTE).toFixed(3)),
    budgetWarnBytes: warnBytes, budgetLimitBytes: limitBytes,
    budgetUsagePct: limitBytes > 0 ? Number(((totalBytes / limitBytes) * 100).toFixed(2)) : 0,
    estimatedTotalSavingsBytes,
    estimatedSavingsPct: totalBytes > 0 ? Number(((estimatedTotalSavingsBytes / totalBytes) * 100).toFixed(2)) : 0,
    projectedCompressedBytes,
    projectedBudgetUsagePct: limitBytes > 0 ? Number(((projectedCompressedBytes / limitBytes) * 100).toFixed(2)) : 0,
    categoryBytes, findings, topHeavyAssets,
  };
}

/** 一键对比全部 5 大发包平台（Web / Android / iOS / SteamDeck / 小游戏）的资源压缩与包体预算体检结果。 */
export function auditAcrossAllFivePlatforms(assets = [], options = {}) {
  return FT_BUILD_PROFILE_CATALOG.map((profile) => auditAssetCompressionAndBudget(assets, { ...options, profileId: profile.id }));
}
