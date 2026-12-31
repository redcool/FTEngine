#!/usr/bin/env node
// build-help-docs.mjs — FTEngine 零外部依赖离线帮助文档静态站点生成编排器（<=240L · 0 盘符）。
// 用法：node tools/build-help-docs.mjs [--out tmp/help-docs] [--check]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizePosixPath, validateDocsIntegrity } from './help-docs-template/FtDocsIntegrityValidator.mjs';
import { parseMarkdownDocument, renderBlocksToHtml, sanitizeHref } from './help-docs-template/FtDocsMarkdownParser.mjs';
import {
  renderPortalIndexHtml,
  renderStaticDocumentPageHtml,
  serializeSafeDocsBundleScript,
} from './help-docs-template/FtHelpDocsTemplate.mjs';

export { validateDocsIntegrity };

const TOOL_FILE_PATH = fileURLToPath(import.meta.url);
const DEFAULT_ENGINE_ROOT = path.resolve(path.dirname(TOOL_FILE_PATH), '..');

export function parseCliArguments(argv = process.argv.slice(2), engineRoot = DEFAULT_ENGINE_ROOT) {
  let checkOnly = false;
  let outputDirectory = path.join(engineRoot, 'tmp', 'help-docs');
  let docsRoot = path.join(engineRoot, 'docs');

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--check') checkOnly = true;
    else if (argument === '--out' && argv[index + 1]) { outputDirectory = path.resolve(engineRoot, argv[index + 1]); index += 1; }
    else if (argument.startsWith('--out=')) outputDirectory = path.resolve(engineRoot, argument.slice('--out='.length));
    else if (argument === '--docs-root' && argv[index + 1]) { docsRoot = path.resolve(engineRoot, argv[index + 1]); index += 1; }
    else if (argument.startsWith('--docs-root=')) docsRoot = path.resolve(engineRoot, argument.slice('--docs-root='.length));
  }
  return { checkOnly, outputDirectory, docsRoot, engineRoot };
}

function createLinkResolver({ currentFilePath, docsRoot, engineRoot, docsByRelativePath, assetPathsSet, mode }) {
  return function resolveLink(rawHref, isImage) {
    const trimmed = String(rawHref ?? '').trim();
    if (!trimmed || trimmed.startsWith('#')) return { kind: 'anchor', href: sanitizeHref(trimmed) };
    if (/^(https?:|mailto:)/i.test(trimmed)) return { kind: 'external', href: sanitizeHref(trimmed) };
    const [targetPart, anchorPart = ''] = trimmed.split('#');
    let decodedPart = targetPart;
    try { decodedPart = decodeURIComponent(targetPart); } catch (decodeError) {
      console.debug?.('[build-help-docs] decodeURIComponent:', decodeError.message);
    }
    const resolvedAbsolute = path.resolve(path.dirname(currentFilePath), decodedPart);
    const relativeFromDocs = normalizePosixPath(path.relative(docsRoot, resolvedAbsolute));
    const insideDocs = !relativeFromDocs.startsWith('..') && !path.isAbsolute(relativeFromDocs);

    if (insideDocs && !isImage && docsByRelativePath.has(relativeFromDocs)) {
      const targetDoc = docsByRelativePath.get(relativeFromDocs);
      const href = mode === 'static'
        ? `./${targetDoc.id}.html${anchorPart ? `#${anchorPart}` : ''}`
        : `#doc=${encodeURIComponent(targetDoc.id)}${anchorPart ? `&h=${encodeURIComponent(anchorPart)}` : ''}`;
      return { kind: 'doc', docId: targetDoc.id, anchor: anchorPart || null, href };
    }
    if (insideDocs && (isImage || assetPathsSet.has(relativeFromDocs))) {
      return { kind: 'asset', href: `${mode === 'static' ? '../assets/' : './assets/'}${relativeFromDocs}` };
    }
    return { kind: 'repo-source', repoPath: normalizePosixPath(path.relative(engineRoot, resolvedAbsolute)), href: '#' };
  };
}

function readEngineVersion(engineRoot, fallbackVersion) {
  const packageJsonPath = path.join(engineRoot, 'package.json');
  if (!fs.existsSync(packageJsonPath)) return fallbackVersion || '0.20.1.0';
  try {
    return JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')).version || fallbackVersion || '0.20.1.0';
  } catch (readError) {
    console.debug?.('[build-help-docs] package.json read:', readError.message);
    return fallbackVersion || '0.20.1.0';
  }
}

export function buildHelpDocsSite({
  engineRoot = DEFAULT_ENGINE_ROOT,
  docsRoot = path.join(engineRoot, 'docs'),
  outputDirectory = path.join(engineRoot, 'tmp', 'help-docs'),
} = {}) {
  const validation = validateDocsIntegrity({ engineRoot, docsRoot });
  if (!validation.ok) return { ok: false, errors: validation.errors, validation };

  const manifest = validation.manifest;
  const sortedCategories = [...manifest.categories].sort((left, right) => left.order - right.order);
  const categoryOrderMap = new Map(sortedCategories.map((category, index) => [category.id, index]));
  const categoryLabelMap = new Map(sortedCategories.map((category) => [category.id, category.label]));

  const sortedDocuments = [...manifest.documents].sort((left, right) => {
    const categoryDelta = (categoryOrderMap.get(left.category) ?? 99) - (categoryOrderMap.get(right.category) ?? 99);
    return categoryDelta !== 0 ? categoryDelta : (left.order ?? 0) - (right.order ?? 0);
  });

  const docsByRelativePath = new Map(sortedDocuments.map((doc) => [normalizePosixPath(doc.path), doc]));
  const assetPathsSet = new Set((manifest.assets || []).map((asset) => normalizePosixPath(asset.path)));
  const pagesDirectory = path.join(outputDirectory, 'pages');
  const assetsDirectory = path.join(outputDirectory, 'assets');
  fs.mkdirSync(pagesDirectory, { recursive: true });
  fs.mkdirSync(assetsDirectory, { recursive: true });

  for (const assetRelativePath of assetPathsSet) {
    const targetAsset = path.join(assetsDirectory, assetRelativePath);
    fs.mkdirSync(path.dirname(targetAsset), { recursive: true });
    fs.copyFileSync(path.join(docsRoot, assetRelativePath), targetAsset);
  }

  const meta = {
    engine: manifest.engine || 'FTEngine',
    version: readEngineVersion(engineRoot, manifest.version),
    defaultDocId: manifest.defaultDocId || sortedDocuments[0].id,
    documentCount: sortedDocuments.length,
    categoryCount: sortedCategories.length,
    generatedAt: new Date().toISOString(),
  };

  const portalDocuments = [];
  const staticHtmlById = new Map();
  const searchIndexItems = [];

  for (const docEntry of sortedDocuments) {
    const normalizedPath = normalizePosixPath(docEntry.path);
    const absoluteFilePath = path.join(docsRoot, normalizedPath);
    const markdownSource = fs.readFileSync(absoluteFilePath, 'utf8');
    const portalParsed = parseMarkdownDocument(markdownSource, {
      resolveLink: createLinkResolver({ currentFilePath: absoluteFilePath, docsRoot, engineRoot, docsByRelativePath, assetPathsSet, mode: 'portal' }),
    });
    const staticParsed = parseMarkdownDocument(markdownSource, {
      resolveLink: createLinkResolver({ currentFilePath: absoluteFilePath, docsRoot, engineRoot, docsByRelativePath, assetPathsSet, mode: 'static' }),
    });
    const staticRoute = `./pages/${docEntry.id}.html`;
    portalDocuments.push({
      id: docEntry.id, title: docEntry.title, path: normalizedPath, category: docEntry.category,
      status: docEntry.status, summary: docEntry.summary, staticRoute, toc: portalParsed.toc, blocks: portalParsed.blocks,
    });
    staticHtmlById.set(docEntry.id, renderBlocksToHtml(staticParsed.blocks));
    searchIndexItems.push({
      id: docEntry.id, title: docEntry.title, path: normalizedPath, category: docEntry.category,
      categoryLabel: categoryLabelMap.get(docEntry.category) || docEntry.category, status: docEntry.status,
      summary: docEntry.summary, headings: portalParsed.toc.map((item) => item.text),
      plainText: portalParsed.plainText, route: `#doc=${encodeURIComponent(docEntry.id)}`, staticRoute,
    });
  }

  for (let index = 0; index < portalDocuments.length; index += 1) {
    const currentDoc = portalDocuments[index];
    const pageHtml = renderStaticDocumentPageHtml({
      meta, categories: sortedCategories, documents: portalDocuments, currentDoc,
      articleHtml: staticHtmlById.get(currentDoc.id),
      prevDoc: index > 0 ? portalDocuments[index - 1] : null,
      nextDoc: index < portalDocuments.length - 1 ? portalDocuments[index + 1] : null,
    });
    fs.writeFileSync(path.join(pagesDirectory, `${currentDoc.id}.html`), pageHtml, 'utf8');
  }

  const searchIndexPayload = {
    $schema: 'ft.engine.help-docs-search-index/v1', engine: meta.engine, version: meta.version,
    generatedAt: meta.generatedAt, count: searchIndexItems.length, items: searchIndexItems,
  };
  fs.writeFileSync(path.join(outputDirectory, 'search-index.json'), JSON.stringify(searchIndexPayload, null, 2), 'utf8');
  fs.writeFileSync(path.join(outputDirectory, 'docs-bundle.js'), serializeSafeDocsBundleScript({
    meta, categories: sortedCategories, documents: portalDocuments, searchIndex: searchIndexItems,
  }), 'utf8');
  fs.writeFileSync(path.join(outputDirectory, 'index.html'), renderPortalIndexHtml({ meta }), 'utf8');

  return { ok: true, errors: [], outputDirectory, meta, validation, generatedPagesCount: portalDocuments.length, copiedAssetsCount: assetPathsSet.size };
}

function runCliMain() {
  const options = parseCliArguments(process.argv.slice(2), DEFAULT_ENGINE_ROOT);
  if (options.checkOnly) {
    const validation = validateDocsIntegrity(options);
    if (!validation.ok) {
      console.error('=== FTEngine 帮助文档健康检查 (FAIL) ===');
      for (const message of validation.errors) console.error(`- ${message}`);
      process.exitCode = 1;
      return;
    }
    console.log(`=== FTEngine 帮助文档健康检查 (PASS) ===\n- 文档总数: ${validation.diskMarkdownCount} | 清单 1:1 零孤儿 | 校验相对链接: ${validation.checkedLinkCount} | 断链: 0 | 盘符泄漏: 0`);
    return;
  }
  const buildResult = buildHelpDocsSite(options);
  if (!buildResult.ok) {
    console.error('=== FTEngine 帮助文档生成失败 (FAIL) ===');
    for (const message of buildResult.errors) console.error(`- ${message}`);
    process.exitCode = 1;
    return;
  }
  const relativeOut = normalizePosixPath(path.relative(options.engineRoot, buildResult.outputDirectory));
  console.log(
    `=== FTEngine 离线帮助文档站点生成成功 (PASS) ===\n` +
    `- 输出目录: ${relativeOut} (双击 index.html 离线浏览)\n` +
    `- 版本: v${buildResult.meta.version} | 文档页: ${buildResult.generatedPagesCount} | 栏目: ${buildResult.meta.categoryCount} | 资源: ${buildResult.copiedAssetsCount} | 校验链接: ${buildResult.validation.checkedLinkCount}`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(TOOL_FILE_PATH)) {
  runCliMain();
}
