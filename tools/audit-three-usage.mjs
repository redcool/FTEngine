#!/usr/bin/env node
// audit-three-usage.mjs — FTEngine 裸 from 'three' / 裸 THREE.* 零泄漏守门脚本（只减不增基线 · <=220L · 决策 #175）。
// 用法：node ./tools/audit-three-usage.mjs [--json] [--update-baseline] [--root=<dir>] [--baseline=<file>]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ENGINE_ROOT = path.resolve(__dirname, '..');
export const DEFAULT_BASELINE_PATH = path.join(__dirname, 'three-usage-baseline.json');

export const EXCLUDED_PREFIXES = Object.freeze([
  'node_modules/', 'tmp/', '.trash/', 'tests/', '.git/',
  'vendor/', 'docs/', 'backend-adapter/three-driver/', 'tools/audit-three-usage.mjs',
]);

const BARE_THREE_IMPORT_RE = /\bfrom\s+['"]three(?:\/[^'"]*)?['"]|\bimport\s*\(\s*['"]three(?:\/[^'"]*)?['"]\s*\)/g;
const BARE_THREE_GLOBAL_RE = /\bTHREE\.[A-Za-z_]\w*/g;

/** 剥离 JS 单行与块级注释，保留字符串字面量，避免注释中的说明文本触发误报。 */
export function stripJsComments(source) {
  const text = String(source || '');
  let output = '';
  let quote = '';
  let inLineComment = false;
  let inBlockComment = false;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    const next = text[index + 1];
    if (inLineComment) {
      if (ch === '\n') { inLineComment = false; output += '\n'; }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') { inBlockComment = false; index += 1; output += ' '; }
      else if (ch === '\n') output += '\n';
      continue;
    }
    if (quote) {
      output += ch;
      if (ch === '\\' && next !== undefined) { output += next; index += 1; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '/' && next === '/') { inLineComment = true; index += 1; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; index += 1; continue; }
    if (ch === '\'' || ch === '"' || ch === '`') quote = ch;
    output += ch;
  }
  return output;
}

function isExcludedRelativePath(relPosix) {
  for (let index = 0; index < EXCLUDED_PREFIXES.length; index += 1) {
    const prefix = EXCLUDED_PREFIXES[index];
    if (prefix.endsWith('/')) {
      if (relPosix.startsWith(prefix)) return true;
    } else if (relPosix === prefix) {
      return true;
    }
  }
  return false;
}

/** 扫描目标工程目录中全部业务脚本，统计裸 from 'three' 与裸 THREE.* 出现次数。 */
export function scanThreeUsage({ engineRoot = ENGINE_ROOT } = {}) {
  const rootAbs = path.resolve(engineRoot);
  const files = {};
  let scannedFileCount = 0;
  let totalBareImports = 0;
  let totalGlobalRefs = 0;

  function walk(currentDir) {
    if (!fs.existsSync(currentDir)) return;
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      const fullPath = path.join(currentDir, entry.name);
      const relPosix = path.relative(rootAbs, fullPath).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        if (isExcludedRelativePath(`${relPosix}/`)) continue;
        walk(fullPath);
        continue;
      }
      if (!entry.isFile() || !/\.(?:js|mjs|cjs)$/i.test(entry.name)) continue;
      if (isExcludedRelativePath(relPosix)) continue;
      scannedFileCount += 1;
      const stripped = stripJsComments(fs.readFileSync(fullPath, 'utf8'));
      const bareImports = (stripped.match(BARE_THREE_IMPORT_RE) || []).length;
      const globalRefs = (stripped.match(BARE_THREE_GLOBAL_RE) || []).length;
      if (bareImports > 0 || globalRefs > 0) {
        files[relPosix] = { bareImports, globalRefs };
        totalBareImports += bareImports;
        totalGlobalRefs += globalRefs;
      }
    }
  }

  walk(rootAbs);
  const sortedFiles = {};
  for (const key of Object.keys(files).sort()) sortedFiles[key] = files[key];
  return { scannedFileCount, totalFiles: Object.keys(sortedFiles).length, totalBareImports, totalGlobalRefs, files: sortedFiles };
}

/** 构造可写入磁盘的基线 JSON 对象（用于初始化或迭代收紧只减不增上限）。 */
export function buildThreeUsageBaselinePayload(scanResult) {
  return {
    schema: 'ft.audit.three-usage-baseline/v1',
    policy: 'monotonically_non_increasing',
    excludedPrefixes: [...EXCLUDED_PREFIXES],
    summary: { totalFiles: scanResult.totalFiles, totalBareImports: scanResult.totalBareImports, totalGlobalRefs: scanResult.totalGlobalRefs },
    files: scanResult.files,
  };
}

/** 执行只减不增零泄漏守门审计，拦截任何新增未登记或引用数反弹的文件。 */
export function runThreeUsageAudit({
  engineRoot = ENGINE_ROOT,
  baselinePath = DEFAULT_BASELINE_PATH,
  updateBaseline = false,
} = {}) {
  const scan = scanThreeUsage({ engineRoot });
  const resolvedBaselinePath = path.resolve(baselinePath);

  if (updateBaseline) {
    const payload = buildThreeUsageBaselinePayload(scan);
    fs.mkdirSync(path.dirname(resolvedBaselinePath), { recursive: true });
    fs.writeFileSync(resolvedBaselinePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    return {
      passed: true,
      updatedBaseline: true,
      baselinePath: resolvedBaselinePath,
      scan,
      violations: [],
      improvedFiles: [],
      clearedFiles: [],
    };
  }

  const violations = [];
  const improvedFiles = [];
  const clearedFiles = [];
  if (!fs.existsSync(resolvedBaselinePath)) {
    violations.push(`[MISSING_BASELINE] 未找到 Three.js 使用基线白名单: ${path.basename(resolvedBaselinePath)}`);
    return { passed: false, updatedBaseline: false, baselinePath: resolvedBaselinePath, scan, violations, improvedFiles, clearedFiles };
  }

  const baseline = JSON.parse(fs.readFileSync(resolvedBaselinePath, 'utf8'));
  const baselineFiles = baseline && typeof baseline.files === 'object' && baseline.files !== null ? baseline.files : {};

  for (const [relPath, current] of Object.entries(scan.files)) {
    const allowed = baselineFiles[relPath];
    if (!allowed) {
      violations.push(`[NEW_THREE_LEAK] ${relPath}: bareImports=${current.bareImports}, globalRefs=${current.globalRefs}`);
      continue;
    }
    const maxImports = Number(allowed.bareImports || 0);
    const maxGlobals = Number(allowed.globalRefs || 0);
    if (current.bareImports > maxImports || current.globalRefs > maxGlobals) {
      violations.push(
        `[THREE_USAGE_INCREASED] ${relPath}: imports ${current.bareImports}/${maxImports}, globals ${current.globalRefs}/${maxGlobals}`
      );
    } else if (current.bareImports < maxImports || current.globalRefs < maxGlobals) {
      improvedFiles.push({ file: relPath, before: allowed, after: current });
    }
  }

  for (const relPath of Object.keys(baselineFiles)) {
    if (!scan.files[relPath]) clearedFiles.push(relPath);
  }

  return { passed: violations.length === 0, updatedBaseline: false, baselinePath: resolvedBaselinePath, scan, violations, improvedFiles, clearedFiles };
}

function parseCliArgs(argv) {
  const parsed = { json: false, updateBaseline: false, engineRoot: ENGINE_ROOT, baselinePath: DEFAULT_BASELINE_PATH };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') parsed.json = true;
    else if (arg === '--update-baseline') parsed.updateBaseline = true;
    else if (arg.startsWith('--root=')) parsed.engineRoot = arg.slice('--root='.length);
    else if (arg.startsWith('--baseline=')) parsed.baselinePath = arg.slice('--baseline='.length);
  }
  return parsed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const cli = parseCliArgs(process.argv.slice(2));
  const result = runThreeUsageAudit(cli);
  if (cli.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    const tag = result.passed ? 'PASS' : 'FAIL';
    console.log(`[audit-three-usage] ${tag} | scanned=${result.scan.scannedFileCount} files=${result.scan.totalFiles} bareImports=${result.scan.totalBareImports} globalRefs=${result.scan.totalGlobalRefs} cleared=${result.clearedFiles.length} improved=${result.improvedFiles.length}`);
    for (const violation of result.violations) console.error(`  - ${violation}`);
  }
  process.exit(result.passed ? 0 : 1);
}
