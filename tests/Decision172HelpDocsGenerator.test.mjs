// Decision172HelpDocsGenerator.test.mjs — 决策 #172 Wave 1C 零依赖离线帮助文档站点生成器与计划同步守门单测（<=240L · 0 盘符）。

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseMarkdownDocument, renderBlocksToHtml } from '../tools/help-docs-template/FtDocsMarkdownParser.mjs';
import { validateDocsIntegrity } from '../tools/build-help-docs.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const DOCS_ROOT = path.join(ENGINE_ROOT, 'docs');
const BUILDER_SCRIPT = path.join(ENGINE_ROOT, 'tools', 'build-help-docs.mjs');

test('TC-D172-DOCS-01 [C1]: build-help-docs.mjs --check 全库通过 + 负例(断链/孤儿/盘符)严苛阻断返回非零', () => {
  const checkStdout = execFileSync(process.execPath, [BUILDER_SCRIPT, '--check'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
  assert.ok(checkStdout.includes('PASS') && checkStdout.includes('断链: 0') && checkStdout.includes('盘符泄漏: 0'));

  const brokenWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d172-broken-docs-'));
  try {
    const fakeDocsRoot = path.join(brokenWorkspace, 'docs');
    fs.mkdirSync(fakeDocsRoot, { recursive: true });
    fs.writeFileSync(path.join(fakeDocsRoot, 'docs-manifest.json'), JSON.stringify({
      $schema: 'ft.engine.docs-manifest/v1',
      categories: [{ id: 'plan', order: 1, label: '规划' }],
      documents: [{ id: 'home', title: '首页', path: 'README.md', category: 'plan', status: 'active', order: 1, summary: '测试' }],
    }), 'utf8');
    const leakedPathSample = ['Z', ':\\', 'secret\\leak.md'].join('');
    fs.writeFileSync(path.join(fakeDocsRoot, 'README.md'), `# 首页\n[断链](./missing.md)\n本地泄露: ${leakedPathSample}\n`, 'utf8');
    fs.writeFileSync(path.join(fakeDocsRoot, 'orphan.md'), '# 孤儿\n', 'utf8');

    const badValidation = validateDocsIntegrity({ engineRoot: brokenWorkspace, docsRoot: fakeDocsRoot });
    assert.equal(badValidation.ok, false);
    assert.ok(badValidation.errors.some((message) => message.includes('孤儿文档')));
    assert.ok(badValidation.errors.some((message) => message.includes('断链')));
    assert.ok(badValidation.errors.some((message) => message.includes('硬编码本地盘符')));

    let cliFailed = false;
    try {
      execFileSync(process.execPath, [BUILDER_SCRIPT, '--check', '--docs-root', fakeDocsRoot], { cwd: ENGINE_ROOT, stdio: 'pipe' });
    } catch (execError) {
      cliFailed = execError.status !== 0;
    }
    assert.equal(cliFailed, true, '--check 发现缺陷时必须以非零退出码阻断');
  } finally {
    fs.rmSync(brokenWorkspace, { recursive: true, force: true });
  }
});

test('TC-D172-DOCS-02 [C1 & C3]: 实生成离线帮助文档站点（三主题/搜索索引/48静态页/表格代码链接/XSS转义）', () => {
  const stagingSiteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d172-help-site-'));
  try {
    const buildStdout = execFileSync(process.execPath, [BUILDER_SCRIPT, '--out', stagingSiteDir], { cwd: ENGINE_ROOT, encoding: 'utf8' });
    assert.ok(buildStdout.includes('PASS'));

    const indexHtml = fs.readFileSync(path.join(stagingSiteDir, 'index.html'), 'utf8');
    for (const requiredToken of ['data-ft-theme="song_dunhuang"', 'studio_slate', 'celadon_mist', 'Ctrl+K', './docs-bundle.js', 'ft-toc-list']) {
      assert.ok(indexHtml.includes(requiredToken), `index.html 缺少核心要素: ${requiredToken}`);
    }
    assert.equal(/<(?:script|link)\b[^>]*(?:src|href)=["']https?:/i.test(indexHtml), false, '严禁任何外部 CDN 依赖');
    assert.equal(indexHtml.includes('.innerHTML'), false, '离线站点脚本严禁使用 .innerHTML');

    const manifest = JSON.parse(fs.readFileSync(path.join(DOCS_ROOT, 'docs-manifest.json'), 'utf8'));
    const searchIndex = JSON.parse(fs.readFileSync(path.join(stagingSiteDir, 'search-index.json'), 'utf8'));
    assert.equal(searchIndex.$schema, 'ft.engine.help-docs-search-index/v1');
    assert.equal(searchIndex.count, manifest.documents.length);

    const indexedPaths = new Set(searchIndex.items.map((entry) => entry.path));
    for (const expectedDocPath of [
      'plan/ROADMAP.md',
      'FT_VirtualMesh_使用必读手册.md',
      'physics/大世界物理与交互体系PhaseH_统一粒子XPBD物理底盘与弹簧臂Dither及Gizmo技术设计案.md',
      'design/DESIGN-TA-FTEDITOR-UX-001.md',
    ]) {
      assert.equal(indexedPaths.has(expectedDocPath), true, `search-index 缺少核心文档: ${expectedDocPath}`);
    }

    for (const docEntry of manifest.documents) {
      const staticPagePath = path.join(stagingSiteDir, 'pages', `${docEntry.id}.html`);
      assert.equal(fs.existsSync(staticPagePath), true, `缺少独立静态页: pages/${docEntry.id}.html`);
    }
    assert.equal(fs.existsSync(path.join(stagingSiteDir, 'assets', 'FT_VM_Demo.jpg')), true, '缺少复制后的参考图资源');

    const roadmapHtml = fs.readFileSync(path.join(stagingSiteDir, 'pages', 'plan-roadmap.html'), 'utf8');
    assert.ok(roadmapHtml.includes('<table>') && roadmapHtml.includes('ft-mermaid-card'), '路线图页面应渲染表格与 Mermaid 容器');
    assert.ok(roadmapHtml.includes('./plan-next.html') && roadmapHtml.includes('./plan-completed.html'), '相对 .md 链接应重写为静态页路由');

    const xssSample = parseMarkdownDocument('# 标题 <script>alert(1)</script>\n\n[恶意](javascript:alert(1))\n\n```js\nconst tag = "<img onerror=alert(1)>";\n```');
    const renderedSafeHtml = renderBlocksToHtml(xssSample.blocks);
    assert.equal(renderedSafeHtml.includes('<script>'), false, 'HTML 标签必须严格转义');
    assert.equal(renderedSafeHtml.includes('javascript:'), false, '危险 javascript: 协议必须被拦截');
    assert.ok(renderedSafeHtml.includes('&lt;script&gt;') && renderedSafeHtml.includes('ft-copy-btn'));
  } finally {
    fs.rmSync(stagingSiteDir, { recursive: true, force: true });
  }
});

test('TC-D172-DOCS-03 [C2]: docs/plan 与 docs/README 同步至 v0.20.1.0（决策 #171 成果归档 + 帮助生成用法）', () => {
  const roadmap = fs.readFileSync(path.join(DOCS_ROOT, 'plan', 'ROADMAP.md'), 'utf8');
  const nextPlans = fs.readFileSync(path.join(DOCS_ROOT, 'plan', 'NEXT_PLANS.md'), 'utf8');
  const completed = fs.readFileSync(path.join(DOCS_ROOT, 'plan', 'COMPLETED_MILESTONES.md'), 'utf8');
  const docsReadme = fs.readFileSync(path.join(DOCS_ROOT, 'README.md'), 'utf8');

  assert.ok(roadmap.includes('v0.20.1.0') && roadmap.includes('FtShadowStaticDynamicCache') && roadmap.includes('FtKinematicCharacterController'));
  assert.ok(nextPlans.includes('v0.20.1.0') && nextPlans.includes('已封版归档') && nextPlans.includes('当前在建'));
  assert.ok(completed.includes('v0.20.1.0') && completed.includes('FtShadowTierPolicy') && completed.includes('FtGamepadAndHapticsAdapter'));
  assert.ok(docsReadme.includes('tools/build-help-docs.mjs --check') && docsReadme.includes('tmp/help-docs/'));
});

test('TC-D172-DOCS-04 [C3]: 生成器全模块行预算/卫生红线(0 innerHTML/0 空 catch/0 盘符) + --release 0 B 剥离', async () => {
  const moduleBudgets = [
    ['tools/build-help-docs.mjs', 340],
    ['tools/help-docs-template/FtDocsMarkdownParser.mjs', 280],
    ['tools/help-docs-template/FtDocsHtmlSerializer.mjs', 340],
    ['tools/help-docs-template/FtDocsIntegrityValidator.mjs', 340],
    ['tools/help-docs-template/FtHelpDocsTemplate.mjs', 300],
    ['tools/help-docs-template/FtHelpDocsStyles.mjs', 340],
    ['tools/help-docs-template/FtHelpDocsDomRenderer.mjs', 340],
    ['tools/help-docs-template/FtHelpDocsClientScript.mjs', 340],
    ['tests/Decision172HelpDocsGenerator.test.mjs', 240],
  ];
  const drivePattern = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//;
  const emptyCatchPattern = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  for (const [relativePath, maxLines] of moduleBudgets) {
    const sourceCode = fs.readFileSync(path.join(ENGINE_ROOT, relativePath), 'utf8');
    const lineCount = sourceCode.split(/\r?\n/).length;
    assert.ok(lineCount <= maxLines, `${relativePath} 超出行预算: ${lineCount}L > ${maxLines}L`);
    assert.equal(emptyCatchPattern.test(sourceCode), false, `${relativePath} 严禁空 catch`);
    assert.equal(drivePattern.test(sourceCode), false, `${relativePath} 严禁硬编码盘符`);
    if (relativePath.startsWith('tools/')) {
      assert.equal(sourceCode.includes('.innerHTML'), false, `${relativePath} 严禁使用 .innerHTML`);
    }
  }

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d172-release-strip-'));
  try {
    const sourceProject = path.join(stagingRoot, 'game');
    const releaseOutput = path.join(stagingRoot, 'dist');
    fs.mkdirSync(path.join(sourceProject, 'FTEngine', 'docs', 'plan'), { recursive: true });
    fs.writeFileSync(path.join(sourceProject, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(sourceProject, 'main.js'), "console.log('d172-release');\n");
    fs.copyFileSync(path.join(DOCS_ROOT, 'README.md'), path.join(sourceProject, 'FTEngine', 'docs', 'README.md'));
    await packageReleaseWebBundle({
      projectRootDirectory: sourceProject, outputDirectory: releaseOutput, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd172-docs', productName: 'FTEngine D172', appIdentifier: 'com.feitu.d172', version: '0.21.0.0', semverVersion: '0.21.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(releaseOutput, 'FTEngine', 'docs')), false, '--release 必须 0 B 物理剥离 docs/');
    assert.equal(auditReleaseBundle({ bundleDirectory: releaseOutput, targetPlatform: 'web' }).passed, true);
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }
});
