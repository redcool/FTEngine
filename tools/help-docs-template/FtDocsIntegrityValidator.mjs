// FtDocsIntegrityValidator.mjs — 文档清单完整性、零孤儿、零死链与零硬编码盘符守门校验器（<=140L · 0 盘符）。

import fs from 'node:fs';
import path from 'node:path';
import { extractMarkdownRelativeLinks } from './FtDocsHtmlSerializer.mjs';

const DRIVE_LETTER_PATTERN = /file:\/\/\/[A-Za-z]:|(?:^|[^A-Za-z0-9_])[A-Za-z]:\\/;

export function normalizePosixPath(filePath) {
  return String(filePath).replace(/\\/g, '/');
}

export function collectMarkdownFiles(directoryPath, collected = []) {
  if (!fs.existsSync(directoryPath)) return collected;
  for (const directoryEntry of fs.readdirSync(directoryPath, { withFileTypes: true })) {
    const fullPath = path.join(directoryPath, directoryEntry.name);
    if (directoryEntry.isDirectory()) collectMarkdownFiles(fullPath, collected);
    else if (directoryEntry.isFile() && directoryEntry.name.endsWith('.md')) collected.push(fullPath);
  }
  return collected;
}

export function validateDocsIntegrity({ engineRoot, docsRoot = path.join(engineRoot, 'docs') }) {
  const errors = [];
  const manifestPath = path.join(docsRoot, 'docs-manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return { ok: false, errors: ['缺少文档清单文件: docs/docs-manifest.json'], manifest: null, diskMarkdownCount: 0, checkedLinkCount: 0 };
  }

  let manifest = null;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (parseError) {
    return { ok: false, errors: [`docs-manifest.json 解析失败: ${parseError.message}`], manifest: null, diskMarkdownCount: 0, checkedLinkCount: 0 };
  }

  if (manifest.$schema !== 'ft.engine.docs-manifest/v1') {
    errors.push(`docs-manifest.json $schema 非预期值: ${manifest.$schema}`);
  }
  if (!Array.isArray(manifest.categories) || manifest.categories.length === 0) {
    errors.push('docs-manifest.json categories 必须为非空数组');
  }
  if (!Array.isArray(manifest.documents) || manifest.documents.length === 0) {
    errors.push('docs-manifest.json documents 必须为非空数组');
  }

  const categoryIds = new Set((manifest.categories || []).map((category) => category.id));
  const seenDocumentIds = new Set();
  const manifestPathSet = new Set();

  for (const docEntry of (manifest.documents || [])) {
    if (!docEntry.id || !docEntry.title || !docEntry.path || !docEntry.summary) {
      errors.push(`清单文档条目缺少必填字段: ${JSON.stringify(docEntry)}`);
      continue;
    }
    if (seenDocumentIds.has(docEntry.id)) errors.push(`清单存在重复文档 ID: ${docEntry.id}`);
    seenDocumentIds.add(docEntry.id);
    if (!categoryIds.has(docEntry.category)) errors.push(`文档 ${docEntry.id} 引用未知栏目: ${docEntry.category}`);
    if (docEntry.status !== 'active' && docEntry.status !== 'reference') {
      errors.push(`文档 ${docEntry.id} 状态非法: ${docEntry.status}`);
    }
    const normalizedPath = normalizePosixPath(docEntry.path);
    if (!fs.existsSync(path.join(docsRoot, normalizedPath))) {
      errors.push(`清单指向不存在的文档: docs/${normalizedPath}`);
    }
    if (docEntry.supersededBy && !fs.existsSync(path.join(docsRoot, normalizePosixPath(docEntry.supersededBy)))) {
      errors.push(`文档 ${docEntry.id} supersededBy 断链: docs/${docEntry.supersededBy}`);
    }
    manifestPathSet.add(normalizedPath);
  }

  for (const assetEntry of (manifest.assets || [])) {
    const assetPath = path.join(docsRoot, normalizePosixPath(assetEntry.path));
    if (!fs.existsSync(assetPath)) errors.push(`清单登记资源不存在: docs/${assetEntry.path}`);
  }

  const diskMarkdownFiles = collectMarkdownFiles(docsRoot);
  for (const markdownFilePath of diskMarkdownFiles) {
    const relativeDocPath = normalizePosixPath(path.relative(docsRoot, markdownFilePath));
    if (!manifestPathSet.has(relativeDocPath)) {
      errors.push(`发现未纳入 docs-manifest.json 的孤儿文档: docs/${relativeDocPath}`);
    }
  }

  let checkedLinkCount = 0;
  for (const markdownFilePath of diskMarkdownFiles) {
    const relativeDocPath = normalizePosixPath(path.relative(docsRoot, markdownFilePath));
    const markdownContent = fs.readFileSync(markdownFilePath, 'utf8');
    if (DRIVE_LETTER_PATTERN.test(markdownContent)) {
      errors.push(`发现硬编码本地盘符路径: docs/${relativeDocPath}`);
    }
    for (const linkItem of extractMarkdownRelativeLinks(markdownContent)) {
      checkedLinkCount += 1;
      let decodedTarget = linkItem.targetPath;
      try { decodedTarget = decodeURIComponent(linkItem.targetPath); } catch (decodeError) {
        errors.push(`无效 URL 编码链接 (${relativeDocPath}): ${linkItem.rawTarget} (${decodeError.message})`);
        continue;
      }
      const resolvedTarget = path.resolve(path.dirname(markdownFilePath), decodedTarget);
      if (!fs.existsSync(resolvedTarget)) {
        errors.push(`发现断链: docs/${relativeDocPath} -> ${linkItem.rawTarget}`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    manifest,
    diskMarkdownCount: diskMarkdownFiles.length,
    checkedLinkCount,
  };
}
