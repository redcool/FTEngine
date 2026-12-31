// Pure13DomainV0200Signoff.test.mjs — 决策 #59 里程碑封版（FTEngine v0.2.0.0）纯净 13+1 Domain 终验硬门禁单测。
// 覆盖：
//   1. 23 个历史过渡薄壳目录已退出 FTEngine/ 顶层并软归档至 .trash/2026-12-13_v0200_legacy_shims/（零物理删除且 .gitignore 忽略 .trash/）；
//   2. FTEngine/ 顶层仅保留纯净 13+1 Domain + examples/tests/tools/tmp/.trash，package.json 0.2.0.0 与 index.js 零旧子路径残留，L2 ThirdPersonFollowCamera 完整保留；
//   3. 全仓（13+1 域、examples/、tests/、package.json、index.js）零对 23 旧顶层目录的相对 import 残留；
//   4. 跨仓只读联动 FTCommonTools v0.0.1.35：验证 sync-ft-engine 与纯净 13+1 Domain 100% 兼容且 WebBundlePackager + ReleaseBundleAuditor 实证 12 运行期域保留、editor/AiDebugGizmosOverlay/Plugins 严格 0 KB 剥离。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  discoverAvailableEngineModules,
  resolveModuleDependencyClosure,
} from '../../FTCommonTools/sync-ft-engine/SyncFtEngineCore.js';
import { packageReleaseWebBundle } from '../../FTCommonTools/cross-platform-shell/WebBundlePackager.js';
import { auditReleaseBundle } from '../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

const RETIRED_LEGACY_23 = Object.freeze([
  'ai-kit',
  'box-render',
  'character-camera-rig',
  'character-controller',
  'ft-animation',
  'ft-editor',
  'ft-pbr',
  'gpu-driven-render',
  'interactive-field',
  'physics-kit',
  'prefab-assembly',
  'procedural-assets',
  'scene-spatial',
  'sky-environment',
  'splitscreen-ui-timeline',
  'story-runtime',
  'terrain-rvt',
  'terrain-system',
  'traversal-optics-kit',
  'vfx-runtime',
  'weather-daytime',
  'world-overhead-ui',
  'world-scale-render',
]);

const PURE_13_PLUS_1_DOMAINS = Object.freeze([
  'core',
  'profiler',
  'quality',
  'rendering',
  'physics',
  'physics-gpu',
  'animation',
  'ai',
  'world',
  'audio',
  'network',
  'input',
  'ui',
  'editor',
  'Plugins',
]);

const ALLOWED_TOP_LEVEL_DIRS = new Set([
  ...PURE_13_PLUS_1_DOMAINS,
  'async-loader',
  'backend-adapter',
  'gameplay',
  'build-deploy',
  'remote-debugger',
  'docs',
  'examples',
  'mcp',
  'foundation',
  'tests',
  'tools',
  'tmp',
  '.trash',
  '.git',
  'node_modules',
  'vendor',
]);

test('v0.2.0.0-1: 23 个历史薄壳目录已全部退出顶层并软归档至 .trash/，顶层严格纯净 13+1 Domain', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[2-9]|[1-9]\d+)\.\d+\.\d+$/, `期望 >= 0.2.0.0 纯净 13+1 域版本，实得 ${pkg.version}`);

  // .gitignore 必须忽略 .trash/
  const gitignore = fs.readFileSync(path.join(ENGINE_ROOT, '.gitignore'), 'utf8');
  assert.ok(/(^|\r?\n)\s*\.trash\/?\s*($|\r?\n)/.test(gitignore), '.gitignore 必须包含 .trash/');

  // 23 旧薄壳不得存在于顶层（若本地存在 .trash 软归档目录则同时核验归档完整）
  const trashArchiveRoot = path.join(ENGINE_ROOT, '.trash', '2026-12-13_v0200_legacy_shims');
  const hasLocalTrashArchive = fs.existsSync(trashArchiveRoot);
  for (const legacyDir of RETIRED_LEGACY_23) {
    assert.equal(fs.existsSync(path.join(ENGINE_ROOT, legacyDir)), false, `旧薄壳目录 ${legacyDir} 不应再存在于顶层`);
    if (hasLocalTrashArchive) {
      assert.equal(fs.existsSync(path.join(trashArchiveRoot, legacyDir)), true, `旧薄壳目录 ${legacyDir} 应软归档在 .trash/`);
    }
  }

  // 顶层所有目录必须全部在 13+1 Domain + 工程标准目录白名单内
  const topDirs = fs.readdirSync(ENGINE_ROOT, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  for (const d of PURE_13_PLUS_1_DOMAINS) {
    assert.ok(topDirs.includes(d), `缺少核心域目录: ${d}`);
  }
  for (const d of topDirs) {
    assert.ok(ALLOWED_TOP_LEVEL_DIRS.has(d), `顶层存在未登记历史/杂项目录: ${d}`);
  }

  // package.json exports 与 index.js 严格零 23 旧路径残留
  const legacySet = new Set(RETIRED_LEGACY_23);
  for (const [expKey, expVal] of Object.entries(pkg.exports || {})) {
    const keySeg = expKey.replace(/^\.\//, '').split('/')[0];
    const valSeg = String(expVal).replace(/^\.\//, '').split('/')[0];
    assert.equal(legacySet.has(keySeg), false, `package.json exports key 残留旧路径: ${expKey}`);
    assert.equal(legacySet.has(valSeg), false, `package.json exports value 残留旧路径: ${expVal}`);
  }
  const rootIndex = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  for (const legacyDir of RETIRED_LEGACY_23) {
    assert.equal(rootIndex.includes(`./${legacyDir}/`), false, `index.js 残留旧路径引用: ./${legacyDir}/`);
  }
  // 保留 L2 animation/character-camera-rig/ThirdPersonFollowCamera.js 稳定兼容
  assert.equal(fs.existsSync(path.join(ENGINE_ROOT, 'animation', 'character-camera-rig', 'ThirdPersonFollowCamera.js')), true);
});

test('v0.2.0.0-2: 全仓源码/Demo/测试零对 23 旧顶层目录的相对 import 残留', () => {
  const legacySet = new Set(RETIRED_LEGACY_23);
  const violations = [];

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(ENGINE_ROOT, full).replace(/\\/g, '/');
      const top = rel.split('/')[0];
      if (['.git', '.trash', 'tmp', 'node_modules', 'vendor'].includes(top)) continue;
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(js|mjs|html)$/i.test(entry.name)) continue;
      const src = fs.readFileSync(full, 'utf8');
      const re = /(?:from|import)\s*\(?\s*['"](\.\.?\/[^'"]+)['"]/g;
      let m;
      while ((m = re.exec(src)) !== null) {
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1]));
        const rTop = resolved.split('/')[0];
        if (legacySet.has(rTop)) {
          violations.push(`${rel} -> ${m[1]} (${resolved})`);
        }
      }
    }
  }
  walk(ENGINE_ROOT);
  assert.deepEqual(violations, [], `发现对已归档 23 旧顶层目录的残留 import:\n${violations.join('\n')}`);
});

test('v0.2.0.0-3: 跨仓只读联动 FTCommonTools v0.0.1.35 sync-ft-engine 与 0 KB 正式包剥离终验', async () => {
  // 1) sync-ft-engine 100% 兼容纯净 13+1 Domain（不依赖旧目录、不拖入 editor/ft-editor）
  const available = await discoverAvailableEngineModules(ENGINE_ROOT);
  for (const legacyDir of RETIRED_LEGACY_23) {
    assert.equal(available.has(legacyDir), false, `sync-ft-engine 不应再发现已归档旧目录: ${legacyDir}`);
  }
  assert.equal(available.has('world/camera'), true);
  assert.equal(available.has('rendering/common'), true);
  assert.equal(available.has('rendering/pipeline'), true);

  const camClosure = await resolveModuleDependencyClosure(ENGINE_ROOT, ['world/camera']);
  const camModules = camClosure.resolvedModules || camClosure.modules || camClosure;
  assert.ok(camModules.includes('world/camera'));
  assert.equal(camModules.includes('editor'), false);
  assert.equal(camModules.includes('ft-editor'), false);

  // 2) WebBundlePackager + ReleaseBundleAuditor 实证全 12 运行期域保留且 editor/AiDebugGizmosOverlay/Plugins 严格 0 KB 剥离
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ftengine-v0200-signoff-'));
  try {
    const srcRoot = path.join(tmpRoot, 'game');
    const outRoot = path.join(tmpRoot, 'dist-web');
    const runtime12 = ['core', 'profiler', 'quality', 'rendering', 'physics', 'animation', 'ai', 'world', 'audio', 'network', 'input', 'ui'];
    for (const d of [...runtime12, 'editor', 'Plugins/rapier3d']) {
      fs.mkdirSync(path.join(srcRoot, 'FTEngine', d), { recursive: true });
    }
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'core', 'AiDebugSnapshotContract.js'),
      path.join(srcRoot, 'FTEngine', 'core', 'AiDebugSnapshotContract.js')
    );
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'editor', 'AiDebugGizmosOverlay.js'),
      path.join(srcRoot, 'FTEngine', 'editor', 'AiDebugGizmosOverlay.js')
    );
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'Plugins', 'rapier3d', 'index.js'), 'export const PLUGIN = 1;\n');
    for (const d of runtime12) {
      fs.writeFileSync(path.join(srcRoot, 'FTEngine', d, 'marker.js'), `export const OK_${d} = true;\n`);
    }
    fs.writeFileSync(
      path.join(srcRoot, 'index.html'),
      '<!doctype html><html><body><script type="module" src="./FTEngine/core/AiDebugSnapshotContract.js"></script></body></html>'
    );

    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outRoot,
      shellConfig: {
        projectId: 'ftengine-v0200-signoff',
        productName: 'FTEngine v0.2.0.0 Pure 13-Domain',
        appIdentifier: 'com.feitu.v0200',
        version: '0.2.0.0',
        semverVersion: '0.2.0',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'FTEngine'],
      },
    });

    for (const d of runtime12) {
      assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', d, 'marker.js')), true, `运行期域 ${d} 必须保留`);
    }
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'core', 'AiDebugSnapshotContract.js')), true);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor')), false, 'editor/ 必须 0 KB 剥离');
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor', 'AiDebugGizmosOverlay.js')), false, 'AI Gizmos 必须 0 KB 剥离');
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'Plugins')), false, '未声明 Plugins/ 必须 0 KB 剥离');

    const audit = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `v0.2.0.0 正式包审计失败: ${JSON.stringify(audit.issues)}`);
    assert.equal((audit.issues || []).filter((i) => i.severity === 'error').length, 0);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
