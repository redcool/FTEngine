#!/usr/bin/env node
// audit-textures.mjs — FTEngine 构建期全引擎默认压缩纹理（含 UI BC7/ASTC 4×4）策略与清册合规守门脚本（<=220L · 决策 #162）。
// 用法：node ./tools/audit-textures.mjs [--json] [--strict] [--shared-assets=<dir>]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ENGINE_ROOT = path.resolve(__dirname, '..');

const WORKSPACE_LOADER_PATH = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools', 'static-dev-server', 'FtWorkspaceLoader.mjs');
if (fs.existsSync(WORKSPACE_LOADER_PATH)) {
  const { registerFtWorkspaceHooks } = await import(pathToFileURL(WORKSPACE_LOADER_PATH).href);
  if (typeof registerFtWorkspaceHooks === 'function') {
    registerFtWorkspaceHooks({ workspaceRoot: path.resolve(ENGINE_ROOT, '..') });
  }
}

const {
  FT_TEXTURE_SEMANTIC_PROFILES, GPU_TEXTURE_FORMATS,
  resolveDefaultCompressedTexturePolicy, resolveOptimalTextureFormat,
  validateDualNormalFormat, validateUiTextureFormat,
} = await import('../rendering/common/GpuTextureAndBufferTools.js');
const { FT_UI_TEXTURE_FORMATS, resolveUiCompressedTarget } = await import('../ui/FtUiCompressedTextureLoader.js');

const DESKTOP_CAPS = Object.freeze({ bc7: true, bc5: true, astc: false, etc2: false });
const MOBILE_CAPS = Object.freeze({ bc7: false, bc5: false, astc: true, etc2: true });
const FALLBACK_CAPS = Object.freeze({ bc7: false, bc5: false, astc: false, etc2: false });
const REQUIRED_SEMANTIC_IDS = Object.freeze([
  'ui_sprite_srgb', 'ui_atlas_srgb', 'albedo_srgb', 'pbr_orm_linear', 'sky_cubemap',
  'normal_xy_linear', 'dual_normal_rg_ba_linear', 'water_baked_2darray', 'runtime_rt', 'procedural_noise',
]);

function findTextureManifests(rootDir, warnings = [], maxDepth = 4) {
  const out = [];
  function walk(dir, depth) {
    if (depth > maxDepth || !fs.existsSync(dir)) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (err) {
      warnings.push(`[DIR_READ_SKIP] ${path.relative(rootDir, dir) || '.'}: ${err?.message || err}`);
      return;
    }
    for (const ent of entries) {
      if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === '.trash' || ent.name === 'tmp') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full, depth + 1);
      else if (ent.isFile() && ent.name === 'manifest.json') out.push(full);
    }
  }
  walk(rootDir, 0);
  return out;
}

export function runTextureCompressionAudit(options = {}) {
  const engineRoot = path.resolve(options.engineRoot || ENGINE_ROOT);
  const sharedAssetsRoot = options.sharedAssetsRoot ? path.resolve(options.sharedAssetsRoot) : path.resolve(engineRoot, '..', 'SharedAssets');
  const strict = Boolean(options.strict);
  const violations = [];
  const warnings = [];

  for (const id of REQUIRED_SEMANTIC_IDS) {
    if (!FT_TEXTURE_SEMANTIC_PROFILES[id]) violations.push(`[MISSING_PROFILE] 缺少纹理语义策略: ${id}`);
  }

  let uiPolicyPass = true;
  for (const uiUsage of ['ui_sprite_srgb', 'ui_atlas_srgb']) {
    const desk = resolveDefaultCompressedTexturePolicy(uiUsage, DESKTOP_CAPS);
    const mob = resolveDefaultCompressedTexturePolicy(uiUsage, MOBILE_CAPS);
    const fb = resolveDefaultCompressedTexturePolicy(uiUsage, FALLBACK_CAPS);
    const optMob = resolveOptimalTextureFormat(MOBILE_CAPS, { channelLayout: uiUsage, preferredAstcBlock: '8x8' });
    if (desk.targetFormat !== GPU_TEXTURE_FORMATS.BC7_SRGB || mob.targetFormat !== GPU_TEXTURE_FORMATS.ASTC_4X4_SRGB || optMob !== GPU_TEXTURE_FORMATS.ASTC_4X4_SRGB) {
      uiPolicyPass = false;
      violations.push(`[UI_POLICY_REGRESSION] ${uiUsage}: desk=${desk.targetFormat}, mob=${mob.targetFormat}, optMob=${optMob}`);
    }
    if (!fb.isFallbackUncompressed || fb.targetFormat !== GPU_TEXTURE_FORMATS.RGBA8_SRGB) {
      uiPolicyPass = false;
      violations.push(`[UI_FALLBACK_REGRESSION] ${uiUsage}: ${fb.targetFormat}`);
    }
  }
  for (const badFmt of [GPU_TEXTURE_FORMATS.ASTC_6X6_SRGB, GPU_TEXTURE_FORMATS.ASTC_6X6_RGBA, GPU_TEXTURE_FORMATS.ASTC_8X8_SRGB, GPU_TEXTURE_FORMATS.ASTC_8X8_RGBA, GPU_TEXTURE_FORMATS.BC5_RG, GPU_TEXTURE_FORMATS.RGBA8_SRGB, GPU_TEXTURE_FORMATS.RGBA8_UNORM]) {
    if (validateUiTextureFormat(badFmt).valid) { uiPolicyPass = false; violations.push(`[UI_VALIDATOR_BYPASS] ${badFmt}`); }
  }
  if (!validateUiTextureFormat(GPU_TEXTURE_FORMATS.BC7_SRGB).valid || !validateUiTextureFormat(GPU_TEXTURE_FORMATS.ASTC_4X4_SRGB).valid) {
    uiPolicyPass = false; violations.push('[UI_VALIDATOR_FALSE_REJECT] BC7_SRGB / ASTC_4X4_SRGB');
  }
  if (resolveUiCompressedTarget(DESKTOP_CAPS).format !== FT_UI_TEXTURE_FORMATS.BC7_SRGB || resolveUiCompressedTarget(MOBILE_CAPS).format !== FT_UI_TEXTURE_FORMATS.ASTC_4X4_SRGB) {
    uiPolicyPass = false; violations.push('[UI_LOADER_TARGET_MISMATCH]');
  }

  let dualNormalPolicyPass = true;
  const dnDesk = resolveDefaultCompressedTexturePolicy('dual_normal_rg_ba_linear', DESKTOP_CAPS);
  const dnMob = resolveDefaultCompressedTexturePolicy('dual_normal_rg_ba_linear', MOBILE_CAPS);
  if (dnDesk.targetFormat !== GPU_TEXTURE_FORMATS.BC7_RGBA || dnMob.targetFormat !== GPU_TEXTURE_FORMATS.ASTC_4X4_RGBA) {
    dualNormalPolicyPass = false; violations.push(`[DUAL_NORMAL_REGRESSION] desk=${dnDesk.targetFormat}, mob=${dnMob.targetFormat}`);
  }
  if (validateDualNormalFormat(GPU_TEXTURE_FORMATS.BC5_RG).valid || validateDualNormalFormat(GPU_TEXTURE_FORMATS.ASTC_8X8_RGBA).valid) {
    dualNormalPolicyPass = false; violations.push('[DUAL_NORMAL_VALIDATOR_BYPASS]');
  }

  let policyNonExempt = 0; let policyCompressed = 0; let exemptWhitelistPass = true;
  for (const profile of Object.values(FT_TEXTURE_SEMANTIC_PROFILES)) {
    if (profile.exemptUncompressed) {
      if (profile.compressedDefault) { exemptWhitelistPass = false; violations.push(`[EXEMPT_CONFLICT] ${profile.id}`); }
      continue;
    }
    policyNonExempt += 1;
    const d = resolveDefaultCompressedTexturePolicy(profile.id, DESKTOP_CAPS);
    const m = resolveDefaultCompressedTexturePolicy(profile.id, MOBILE_CAPS);
    if (d.isBlockCompressed && m.isBlockCompressed) policyCompressed += 1;
    else violations.push(`[UNCOMPRESSED_DEFAULT] ${profile.id}: desk=${d.targetFormat}, mob=${m.targetFormat}`);
  }
  const policyCoveragePct = policyNonExempt > 0 ? Math.round((policyCompressed / policyNonExempt) * 1000) / 10 : 100;

  const externalAssetsExists = fs.existsSync(sharedAssetsRoot);
  const manifestsScanned = [];
  let totalAssetUnits = 0; let compressedAssetUnits = 0; let uncompressedVramMB = 0; let compressedVramMB = 0;
  if (externalAssetsExists) {
    for (const manifestPath of findTextureManifests(sharedAssetsRoot, warnings)) {
      let data;
      try { data = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); } catch (err) {
        warnings.push(`[MANIFEST_PARSE] ${path.relative(sharedAssetsRoot, manifestPath)}: ${err?.message || err}`);
        continue;
      }
      const tiers = Array.isArray(data?.tiers) ? data.tiers : [];
      const textures = Array.isArray(data?.textures) ? data.textures : [];
      if (tiers.length === 0 && textures.length === 0) continue;
      manifestsScanned.push(path.relative(sharedAssetsRoot, manifestPath).replace(/\\/g, '/'));
      for (const tier of tiers) {
        totalAssetUnits += 1;
        const ktx2Entries = tier?.ktx2Files && typeof tier.ktx2Files === 'object' ? Object.values(tier.ktx2Files) : [];
        const existingKtx2 = ktx2Entries.filter((f) => f?.path && fs.existsSync(path.join(sharedAssetsRoot, f.path)));
        if (existingKtx2.length > 0) compressedAssetUnits += 1;
        else warnings.push(`[TIER_MISSING_KTX2] ${tier.id || 'unknown'}`);
        if (Number.isFinite(tier?.vramComparison?.uncompressedDualRgba8MB)) uncompressedVramMB += tier.vramComparison.uncompressedDualRgba8MB;
        if (Number.isFinite(tier?.vramComparison?.desktopBc7Bc5GpuVramMB)) compressedVramMB += tier.vramComparison.desktopBc7Bc5GpuVramMB;
      }
      for (const tex of textures) {
        if (tex?.usage === 'runtime_rt' || tex?.usage === 'procedural_noise') continue;
        totalAssetUnits += 1;
        const fmt = String(tex?.format || '').toLowerCase();
        if (tex?.usage === 'ui_sprite_srgb' || tex?.usage === 'ui_atlas_srgb') {
          const check = validateUiTextureFormat(fmt);
          if (!check.valid) violations.push(`[ASSET_UI_VIOLATION] ${tex.id || tex.path}: ${check.reason}`);
          else compressedAssetUnits += 1;
        } else if (tex?.ktx2 || (fmt && !fmt.includes('rgba8'))) compressedAssetUnits += 1;
        else warnings.push(`[ASSET_UNCOMPRESSED] ${tex?.id || tex?.path || 'unknown'}`);
      }
    }
  }

  const assetCoveragePct = totalAssetUnits > 0 ? Math.round((compressedAssetUnits / totalAssetUnits) * 1000) / 10 : null;
  const compressedCoveragePct = assetCoveragePct !== null ? assetCoveragePct : policyCoveragePct;
  const assetVramSavingPct = uncompressedVramMB > 0 ? Math.round(((uncompressedVramMB - compressedVramMB) / uncompressedVramMB) * 1000) / 10 : null;
  const ok = violations.length === 0 && (!strict || warnings.length === 0);

  return {
    ok, strict, timestamp: new Date().toISOString(),
    policyCount: Object.keys(FT_TEXTURE_SEMANTIC_PROFILES).length,
    uiPolicyPass, dualNormalPolicyPass, compressedDefaultPass: policyCompressed === policyNonExempt, exemptWhitelistPass,
    policyCoveragePct, compressedCoveragePct,
    externalAssetsChecked: externalAssetsExists, externalAssetsSkipped: !externalAssetsExists,
    manifestsScanned,
    assetSummary: { totalAssetUnits, compressedAssetUnits, uncompressedVramMB, compressedVramMB, assetVramSavingPct },
    warnings, violations,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const args = process.argv.slice(2);
  const jsonMode = args.includes('--json');
  const strict = args.includes('--strict');
  const sharedArg = args.find((a) => a.startsWith('--shared-assets='));
  const report = runTextureCompressionAudit({ strict, sharedAssetsRoot: sharedArg ? sharedArg.slice('--shared-assets='.length) : undefined });
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    console.log(`[audit-textures] ok=${report.ok} policies=${report.policyCount} uiPolicyPass=${report.uiPolicyPass} dualNormalPolicyPass=${report.dualNormalPolicyPass} coverage=${report.compressedCoveragePct}% externalSkipped=${report.externalAssetsSkipped}`);
    if (report.assetSummary.assetVramSavingPct !== null) {
      console.log(`[audit-textures] external manifests=${report.manifestsScanned.length} assets=${report.assetSummary.compressedAssetUnits}/${report.assetSummary.totalAssetUnits} desktopVRAM=${report.assetSummary.compressedVramMB}/${report.assetSummary.uncompressedVramMB}MB (-${report.assetSummary.assetVramSavingPct}%)`);
    }
    for (const w of report.warnings) console.warn(`  WARN: ${w}`);
    for (const v of report.violations) console.error(`  FAIL: ${v}`);
  }
  process.exit(report.ok ? 0 : 1);
}
