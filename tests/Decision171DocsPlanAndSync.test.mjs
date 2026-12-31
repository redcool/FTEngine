// Decision171DocsPlanAndSync.test.mjs — 决策 #171 Wave 1C 文档计划中枢与全仓文档健康度守门单测（<=200L · 0 盘符 · 0 空 catch）。
// 覆盖：C1 docs/plan 四大计划文档；C2 过时文档清理与历史测试锚定文档归档标记；C3 docs/README.md + docs-manifest.json 0 孤儿/0 死链/0 盘符；--release 0 B。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const DOCS_ROOT = path.join(ENGINE_ROOT, 'docs');

function collectMarkdownFiles(directoryPath, collectedFiles = []) {
  for (const directoryEntry of fs.readdirSync(directoryPath, { withFileTypes: true })) {
    const fullPath = path.join(directoryPath, directoryEntry.name);
    if (directoryEntry.isDirectory()) collectMarkdownFiles(fullPath, collectedFiles);
    else if (directoryEntry.isFile() && directoryEntry.name.endsWith('.md')) collectedFiles.push(fullPath);
  }
  return collectedFiles;
}

test('TC-D171-DOCS-01 [C1 & C3]: docs/plan 四大计划文档完备 + docs/README.md 6 大帮助文档栏目导航对齐 v0.20.x', () => {
  const planFileNames = ['README.md', 'ROADMAP.md', 'NEXT_PLANS.md', 'COMPLETED_MILESTONES.md'];
  for (const fileName of planFileNames) {
    const fullPath = path.join(DOCS_ROOT, 'plan', fileName);
    assert.equal(fs.existsSync(fullPath), true, `缺少计划文档: docs/plan/${fileName}`);
    assert.ok(fs.readFileSync(fullPath, 'utf8').trim().length > 400, `docs/plan/${fileName} 内容过短`);
  }

  const roadmapContent = fs.readFileSync(path.join(DOCS_ROOT, 'plan', 'ROADMAP.md'), 'utf8');
  assert.ok(roadmapContent.includes('v0.20.0.0') && roadmapContent.includes('14 大核心引擎域'), 'ROADMAP 须对齐 v0.20.0.0 与 14 大引擎域');

  const nextPlansContent = fs.readFileSync(path.join(DOCS_ROOT, 'plan', 'NEXT_PLANS.md'), 'utf8');
  for (const milestoneKeyword of ['#171', '#172', '#173', '#174', 'VSM', 'World Partition']) {
    assert.ok(nextPlansContent.includes(milestoneKeyword), `NEXT_PLANS 缺少关键规划词: ${milestoneKeyword}`);
  }

  const completedContent = fs.readFileSync(path.join(DOCS_ROOT, 'plan', 'COMPLETED_MILESTONES.md'), 'utf8');
  for (const milestoneKeyword of ['v0.20.0.0', '3D Clustered', 'FTWater 2.1', 'FtPanelFrame', 'async-loader']) {
    assert.ok(completedContent.includes(milestoneKeyword), `COMPLETED_MILESTONES 缺少核心里程碑: ${milestoneKeyword}`);
  }

  const docsReadmeContent = fs.readFileSync(path.join(DOCS_ROOT, 'README.md'), 'utf8');
  assert.equal(docsReadmeContent.includes('v0.6.4.0'), false, 'docs/README.md 不得再残留陈旧 v0.6.4.0 标题');
  assert.ok(docsReadmeContent.includes('./docs-manifest.json') && docsReadmeContent.includes('./plan/ROADMAP.md'));
  for (const sectionHeading of ['01 引擎规划与路线图', '02 核心架构与规范', '03 图形渲染与相机', '04 物理、动画、输入与 AI', '05 大世界、网络与运行时 UI', '06 编辑器、工具链与设计体系']) {
    assert.ok(docsReadmeContent.includes(sectionHeading), `docs/README.md 缺少帮助栏目: ${sectionHeading}`);
  }
});

test('TC-D171-DOCS-02 [C3]: docs-manifest.json 合法且与 FTEngine/docs/**/*.md 严格 1:1 零孤儿、零幽灵条目', () => {
  const manifestPath = path.join(DOCS_ROOT, 'docs-manifest.json');
  assert.equal(fs.existsSync(manifestPath), true, '缺少 docs/docs-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(manifest.$schema, 'ft.engine.docs-manifest/v1');
  assert.equal(manifest.categories.length, 6, '应定义 6 大帮助文档栏目');
  const categoryIds = new Set(manifest.categories.map((category) => category.id));

  const seenDocumentIds = new Set();
  const manifestPaths = new Set();
  for (const documentEntry of manifest.documents) {
    assert.ok(documentEntry.id && documentEntry.title && documentEntry.path && documentEntry.summary, `清单条目字段缺失: ${JSON.stringify(documentEntry)}`);
    assert.equal(seenDocumentIds.has(documentEntry.id), false, `清单存在重复 id: ${documentEntry.id}`);
    seenDocumentIds.add(documentEntry.id);
    assert.equal(categoryIds.has(documentEntry.category), true, `未知分类 ${documentEntry.category} (${documentEntry.id})`);
    assert.ok(documentEntry.status === 'active' || documentEntry.status === 'reference', `非法状态 ${documentEntry.status} (${documentEntry.id})`);
    assert.equal(Number.isFinite(Number(documentEntry.order)), true, `非法排序 ${documentEntry.order} (${documentEntry.id})`);
    assert.equal(fs.existsSync(path.join(DOCS_ROOT, documentEntry.path)), true, `清单指向不存在文件: ${documentEntry.path}`);
    if (documentEntry.supersededBy) {
      assert.equal(fs.existsSync(path.join(DOCS_ROOT, documentEntry.supersededBy)), true, `supersededBy 断链: ${documentEntry.supersededBy}`);
    }
    manifestPaths.add(documentEntry.path);
  }

  // 磁盘全量 .md 严格 100% 纳入清单（0 孤儿文档）
  const diskMarkdownPaths = collectMarkdownFiles(DOCS_ROOT).map((filePath) => path.relative(DOCS_ROOT, filePath).replace(/\\/g, '/'));
  const orphanDocuments = diskMarkdownPaths.filter((relativePath) => !manifestPaths.has(relativePath));
  assert.deepEqual(orphanDocuments, [], `发现未登记孤儿文档: ${orphanDocuments.join(', ')}`);
  assert.equal(manifestPaths.size, diskMarkdownPaths.length, '清单文档数应与磁盘 .md 数严格一致');

  // 登记资产存在
  assert.ok(Array.isArray(manifest.assets) && manifest.assets.some((assetEntry) => assetEntry.path === 'FT_VM_Demo.jpg'));
  for (const assetEntry of manifest.assets) {
    assert.equal(fs.existsSync(path.join(DOCS_ROOT, assetEntry.path)), true, `资产不存在: ${assetEntry.path}`);
  }
});

test('TC-D171-DOCS-03 [C2 & C4]: 全量 docs/**/*.md 0 死链 / 0 本机盘符 + 过时临时文档已移出至回收站 + 历史锚定文档规范标记', () => {
  // 1. 4 份零引用一次性临时文档/旧审计必须已移出 docs/（按回收站纪律留存于 .trash/docs-cleanup-20261231/）
  const removedDocuments = [
    'FTEngine_v100_下周一逐项实测验收表.md',
    'VirtualMesh_v096_明日逐项实测验收表.md',
    'qa/决策137_FTVM_v0920帧率发热与编辑器缺口诊断报告.md',
    'rendering/渲染核心模块接入前深度审计与项目接入指南-v0.8.1.md',
  ];
  for (const relativePath of removedDocuments) {
    assert.equal(fs.existsSync(path.join(DOCS_ROOT, relativePath)), false, `过时文档未移出 docs/: docs/${relativePath}`);
  }

  // 2. 4 份被既有历史回归单测硬断言的文档须清晰标记为 reference 并声明现役替代总案
  const manifest = JSON.parse(fs.readFileSync(path.join(DOCS_ROOT, 'docs-manifest.json'), 'utf8'));
  const documentsByPath = new Map(manifest.documents.map((documentEntry) => [documentEntry.path, documentEntry]));
  const archivedReferencePaths = [
    'architecture/FTEngine_v0.6.2_时间系统_双屏编辑器_不旋转相机与HybridSoA演进方案.md',
    'editor/FTEditor_Phase1技术设计案.md',
    'editor/FTEditor产品级全功能架构规划方案.md',
    'qa/SHOWCASE_ALL_PAGES_AUDIT_20261230.md',
  ];
  for (const relativePath of archivedReferencePaths) {
    const manifestEntry = documentsByPath.get(relativePath);
    assert.equal(manifestEntry?.status, 'reference', `历史锚定文档应标记为 reference: ${relativePath}`);
    assert.ok(manifestEntry?.supersededBy, `历史锚定文档应声明 supersededBy: ${relativePath}`);
    const headerExcerpt = fs.readFileSync(path.join(DOCS_ROOT, relativePath), 'utf8').slice(0, 600);
    assert.ok(headerExcerpt.includes('HISTORICAL REFERENCE'), `历史锚定文档顶部须标注 HISTORICAL REFERENCE: ${relativePath}`);
  }

  // 3. 扫描全量 docs/**/*.md：0 死链、0 本机盘符
  const driveLetterPattern = /file:\/\/\/[A-Za-z]:|(?:^|[^A-Za-z0-9_])[A-Za-z]:\\/;
  const markdownLinkPattern = /\[[^\]]*\]\(([^)]+)\)/g;
  const brokenLinks = [];
  const driveLetterLeaks = [];
  for (const filePath of collectMarkdownFiles(DOCS_ROOT)) {
    const relativePath = path.relative(DOCS_ROOT, filePath).replace(/\\/g, '/');
    const markdownContent = fs.readFileSync(filePath, 'utf8');
    if (driveLetterPattern.test(markdownContent)) driveLetterLeaks.push(relativePath);
    let linkMatch;
    while ((linkMatch = markdownLinkPattern.exec(markdownContent)) !== null) {
      const targetWithoutAnchor = linkMatch[1].trim().split('#')[0];
      if (!targetWithoutAnchor || /^(https?:|mailto:|#)/i.test(targetWithoutAnchor)) continue;
      const resolvedTargetPath = path.resolve(path.dirname(filePath), decodeURIComponent(targetWithoutAnchor));
      if (!fs.existsSync(resolvedTargetPath)) brokenLinks.push(`${relativePath} -> ${linkMatch[1]}`);
    }
  }
  assert.deepEqual(driveLetterLeaks, [], `发现硬编码盘符: ${driveLetterLeaks.join(', ')}`);
  assert.deepEqual(brokenLinks, [], `发现断链: ${brokenLinks.join(' | ')}`);
});

test('TC-D171-DOCS-04 [C4]: 本单测卫生门禁 (<=200L / 0 空 catch / 0 盘符) + --release 0 B 物理剥离 docs/ 与 plan/', async () => {
  const selfSourceCode = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
  assert.ok(selfSourceCode.split(/\r?\n/).length <= 200, '本单测文件必须 <= 200L');
  assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(selfSourceCode), false, '严禁空 catch');
  assert.equal(/(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//.test(selfSourceCode), false, '严禁硬编码盘符');

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const stagingDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d171-docs-strip-'));
  try {
    const sourceDirectory = path.join(stagingDirectory, 'game');
    const outputDirectory = path.join(stagingDirectory, 'dist');
    fs.mkdirSync(path.join(sourceDirectory, 'FTEngine', 'docs', 'plan'), { recursive: true });
    fs.writeFileSync(path.join(sourceDirectory, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(sourceDirectory, 'main.js'), "console.log('d171-docs-release');\n");
    fs.copyFileSync(path.join(DOCS_ROOT, 'README.md'), path.join(sourceDirectory, 'FTEngine', 'docs', 'README.md'));
    fs.copyFileSync(path.join(DOCS_ROOT, 'docs-manifest.json'), path.join(sourceDirectory, 'FTEngine', 'docs', 'docs-manifest.json'));
    fs.copyFileSync(path.join(DOCS_ROOT, 'plan', 'ROADMAP.md'), path.join(sourceDirectory, 'FTEngine', 'docs', 'plan', 'ROADMAP.md'));
    await packageReleaseWebBundle({
      projectRootDirectory: sourceDirectory, outputDirectory, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd171-docs-strip', productName: 'FTEngine D171 Docs', appIdentifier: 'com.feitu.d171docs', version: '0.20.1.0', semverVersion: '0.20.1', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(outputDirectory, 'FTEngine', 'docs')), false, '--release 必须 0 B 物理剥离 docs/');
    assert.equal(auditReleaseBundle({ bundleDirectory: outputDirectory, targetPlatform: 'web' }).passed, true);
  } finally {
    fs.rmSync(stagingDirectory, { recursive: true, force: true });
  }
});
