#!/usr/bin/env node
// ft-config-sync.mjs — 项目 JSON 配置初始化与版本演进无损同步 CLI（init 完整拷出引擎默认小 JSON / sync 无损补齐新增字段与范围元数据）。
// 用法：
//   node FTEngine/tools/ft-config-sync.mjs init <projectConfigDir>
//   node FTEngine/tools/ft-config-sync.mjs sync <projectConfigDir>

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ENGINE_CONFIG_DOMAINS,
  ENGINE_DEFAULT_CONFIG_SCHEMAS,
  createFtConfigRegistry,
} from '../foundation/config-system/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ENGINE_DEFAULTS_DIR = path.resolve(__dirname, '..', 'foundation', 'config-system', 'defaults');

/** 初始化项目配置目录：完整拷出引擎全部小 JSON（之后项目完全独立持有并可由 FTEditor 实时修改保存）。 */
export function initProjectConfigDirectory(projectConfigDir, { overwrite = false } = {}) {
  fs.mkdirSync(projectConfigDir, { recursive: true });
  const written = [], skipped = [];
  for (const domain of ENGINE_CONFIG_DOMAINS) {
    const src = path.join(ENGINE_DEFAULTS_DIR, `${domain}.json`);
    const dst = path.join(projectConfigDir, `${domain}.json`);
    if (!overwrite && fs.existsSync(dst)) {
      skipped.push(domain);
      continue;
    }
    fs.copyFileSync(src, dst);
    written.push(domain);
  }
  return { projectConfigDir, written, skipped };
}

/** 引擎升级后无损同步项目配置：保留项目已改的全部 value，仅补齐引擎新增字段与最新范围/说明并钳制越界值。 */
export function syncProjectConfigDirectory(projectConfigDir, { dryRun = false } = {}) {
  fs.mkdirSync(projectConfigDir, { recursive: true });
  const projectMap = {};
  for (const domain of ENGINE_CONFIG_DOMAINS) {
    const p = path.join(projectConfigDir, `${domain}.json`);
    if (fs.existsSync(p)) {
      projectMap[domain] = JSON.parse(fs.readFileSync(p, 'utf8'));
    }
  }
  const collectedLogs = [];
  const reg = createFtConfigRegistry({
    schemas: ENGINE_DEFAULT_CONFIG_SCHEMAS,
    projectConfigs: projectMap,
    logger: {
      info: (_m, e) => collectedLogs.push(e),
      warn: (_m, e) => collectedLogs.push(e),
    },
  });
  const syncedFiles = [];
  if (!dryRun) {
    for (const domain of ENGINE_CONFIG_DOMAINS) {
      const dst = path.join(projectConfigDir, `${domain}.json`);
      fs.writeFileSync(dst, reg.exportDomainJson(domain, 2), 'utf8');
      syncedFiles.push(dst);
    }
  }
  return { projectConfigDir, syncedFiles, logs: collectedLogs, dryRun };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const [cmd, targetDir] = process.argv.slice(2);
  if (!cmd || !targetDir || !['init', 'sync'].includes(cmd)) {
    console.error('用法: node ft-config-sync.mjs <init|sync> <projectConfigDir>');
    process.exit(1);
  }
  const absDir = path.resolve(targetDir);
  if (cmd === 'init') {
    const r = initProjectConfigDirectory(absDir);
    console.log(`[ft-config] init 完成: 写出=${r.written.join(', ') || '无'} | 已存在跳过=${r.skipped.join(', ') || '无'}`);
  } else {
    const r = syncProjectConfigDirectory(absDir);
    for (const l of r.logs) console.log(l.message);
    console.log(`[ft-config] sync 完成: 同步 ${r.syncedFiles.length} 份小 JSON（保留全部项目修改值，补齐新增键与范围元数据）`);
  }
}
