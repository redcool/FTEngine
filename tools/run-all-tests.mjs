// run-all-tests.mjs — FTEngine 分层测试统一运行器（决策 #152 · <=90L · 0 空 catch · 0 盘符）。
// 彻底解决默认 18+ 无头 Chromium 并发互踩 GPU 死锁：
//   - test:unit：纯单测快轨（所有非 *E2E*.test.mjs，高并发 + 120s 硬超时）；
//   - test:e2e ：受控 E2E 轨（所有 *E2E*.test.mjs，强制 --test-concurrency=2 --test-timeout=180000）；
//   - test     ：串行执行 unit -> e2e，完整 100% 覆盖并精准汇报各阶段耗时。

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TESTS_DIR = path.join(ENGINE_ROOT, 'tests');
const LOADER_PATH = '../FTCommonTools/static-dev-server/FtWorkspaceLoader.mjs';

const args = process.argv.slice(2);
const modeArg = args.find((a) => a.startsWith('--mode='));
const mode = modeArg ? modeArg.slice('--mode='.length).toLowerCase() : 'all';
const extraArgs = args.filter((a) => !a.startsWith('--mode='));

const allFiles = fs.readdirSync(TESTS_DIR)
  .filter((name) => name.endsWith('.test.mjs'))
  .sort()
  .map((name) => `tests/${name}`);

const e2eFiles = allFiles.filter((rel) => /E2E.*\.test\.mjs$/i.test(rel));
const unitFiles = allFiles.filter((rel) => !/E2E.*\.test\.mjs$/i.test(rel));

function runPhase(label, files, phaseFlags) {
  if (files.length === 0) return { code: 0, sec: '0.00' };
  const t0 = Date.now();
  console.log(`\n=== [FTEngine ${label}] 启动 ${files.length} 份测试 (${phaseFlags.join(' ')}) ===`);
  const nodeArgs = ['--import', LOADER_PATH, '--test', ...phaseFlags, ...extraArgs, ...files];
  const res = spawnSync(process.execPath, nodeArgs, { cwd: ENGINE_ROOT, stdio: 'inherit' });
  const sec = ((Date.now() - t0) / 1000).toFixed(2);
  const code = res.status ?? (res.signal ? 1 : 0);
  console.log(`=== [FTEngine ${label}] 结束 (exit=${code}, 耗时=${sec}s) ===`);
  return { code, sec };
}

const unitFlags = ['--test-timeout=120000'];
const e2eFlags = ['--test-concurrency=2', '--test-timeout=180000'];

if (mode === 'unit') {
  const r = runPhase('test:unit', unitFiles, unitFlags);
  process.exit(r.code);
}
if (mode === 'e2e') {
  const r = runPhase('test:e2e', e2eFiles, e2eFlags);
  process.exit(r.code);
}
if (mode === 'all') {
  const rUnit = runPhase('test:unit', unitFiles, unitFlags);
  if (rUnit.code !== 0) process.exit(rUnit.code);
  const rE2e = runPhase('test:e2e', e2eFiles, e2eFlags);
  console.log(`\n[FTEngine npm test 汇总] unit=${unitFiles.length} 文件 (${rUnit.sec}s) | e2e=${e2eFiles.length} 文件 (${rE2e.sec}s) | exit=${rE2e.code}`);
  process.exit(rE2e.code);
}
console.error(`未知测试模式: ${mode}（仅支持 unit / e2e / all）`);
process.exit(2);
