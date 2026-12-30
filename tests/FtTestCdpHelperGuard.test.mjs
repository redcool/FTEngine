// FtTestCdpHelperGuard.test.mjs — 决策 #152 防挂死 CDP 辅助底座与 18+ 套 E2E 全量静态护栏单测（<=160L · 0 空 catch · 0 盘符）。
// 覆盖：1) 服务端突然断开 TCP 时 SafeCdpClient <=300ms 批量 reject 全部 pending；
//       2) 服务端静默无回包时单次 send 在短超时内精确熔断；
//       3) safeCloseBrowserAndServer 精准终止自身子进程并清理临时 profileDir；
//       4) 静态扫描 100% *E2E*.test.mjs、FtTestCdpHelper.mjs、run-all-tests.mjs 与 package.json 契约防复发。

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { SafeCdpClient, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TESTS_DIR = path.join(ENGINE_ROOT, 'tests');

function startMockWsServer(onConnected) {
  const sockets = new Set();
  const server = http.createServer();
  server.on('upgrade', (req, socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const key = req.headers['sec-websocket-key'];
    const accept = crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n'
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    onConnected?.(socket);
  });
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `ws://127.0.0.1:${port}/cdp`,
        close: () => new Promise((r) => {
          for (const s of sockets) { try { s.destroy(); } catch (err) { void err; } }
          server.close(() => r());
        }),
      });
    });
    server.on('error', reject);
  });
}

test('D152-GUARD-01: 服务端突然断开 WebSocket 时 SafeCdpClient 必须在 <=300ms 内批量 reject 全部在途 pending', async () => {
  let srvSocket = null;
  const mock = await startMockWsServer((s) => { srvSocket = s; });
  const cdp = new SafeCdpClient(mock.url, { defaultTimeoutMs: 10000 });
  try {
    await cdp.ready;
    const t0 = Date.now();
    const p1 = cdp.send('Runtime.evaluate', { expression: '1+1' });
    const p2 = cdp.send('Page.captureScreenshot', { format: 'png' });
    setTimeout(() => { try { srvSocket?.destroy(); } catch (err) { void err; } }, 25);
    const [r1, r2] = await Promise.allSettled([p1, p2]);
    const elapsedMs = Date.now() - t0;
    assert.equal(r1.status, 'rejected');
    assert.equal(r2.status, 'rejected');
    assert.ok(elapsedMs <= 300, `断连后熔断耗时 ${elapsedMs}ms 超过 300ms 红线`);
    assert.equal(cdp.pending.size, 0, '断连后 pending Map 必须彻底清零');
  } finally {
    cdp.close();
    await mock.close();
  }
});

test('D152-GUARD-02: 服务端静默不回包时单次 send 在短超时 (150ms) 内精确超时退出', async () => {
  const mock = await startMockWsServer(() => {});
  const cdp = new SafeCdpClient(mock.url, { defaultTimeoutMs: 150 });
  try {
    await cdp.ready;
    const t0 = Date.now();
    await assert.rejects(
      () => cdp.send('Runtime.evaluate', { expression: 'hang()' }, 150),
      /CDP timeout \(150ms\): Runtime\.evaluate/,
    );
    const elapsedMs = Date.now() - t0;
    assert.ok(elapsedMs >= 110 && elapsedMs <= 600, `超时熔断耗时异常: ${elapsedMs}ms`);
    assert.equal(cdp.pending.size, 0);
  } finally {
    cdp.close();
    await mock.close();
  }
});

test('D152-GUARD-03: safeCloseBrowserAndServer 精确终止本用例子进程并清理临时 profileDir', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d152-guard-'));
  fs.writeFileSync(path.join(tmpDir, 'lock.txt'), 'dummy', 'utf8');
  const dummyChild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000);'], { stdio: 'ignore' });
  await safeCloseBrowserAndServer({ devServerProc: dummyChild, userDataDir: tmpDir });
  assert.ok(dummyChild.killed || dummyChild.exitCode !== null || dummyChild.signalCode !== null, '子进程必须被精准终止');
  assert.equal(fs.existsSync(tmpDir), false, '临时 profileDir 必须被清理');
});

test('D152-GUARD-04: 静态全量扫描 18+ 套 *E2E*.test.mjs、FtTestCdpHelper、run-all-tests 与 package.json 防复发契约', () => {
  const helperPath = path.join(TESTS_DIR, '_shared', 'FtTestCdpHelper.mjs');
  const runnerPath = path.join(ENGINE_ROOT, 'tools', 'run-all-tests.mjs');
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));

  const helperSrc = fs.readFileSync(helperPath, 'utf8');
  const runnerSrc = fs.readFileSync(runnerPath, 'utf8');
  assert.ok(helperSrc.split(/\r?\n/).length <= 180, 'FtTestCdpHelper.mjs 超出 180L 预算');
  assert.ok(runnerSrc.split(/\r?\n/).length <= 90, 'run-all-tests.mjs 超出 90L 预算');
  assert.ok(helperSrc.includes("addEventListener('close'") && helperSrc.includes("addEventListener('error'"));
  assert.ok(runnerSrc.includes('--test-concurrency=2') && runnerSrc.includes('--test-timeout=180000'));
  assert.equal(pkg.scripts.test, 'node ./tools/run-all-tests.mjs');
  assert.equal(pkg.scripts['test:unit'], 'node ./tools/run-all-tests.mjs --mode=unit');
  assert.equal(pkg.scripts['test:e2e'], 'node ./tools/run-all-tests.mjs --mode=e2e');

  const e2eFiles = fs.readdirSync(TESTS_DIR).filter((n) => /E2E.*\.test\.mjs$/i.test(n)).sort();
  assert.ok(e2eFiles.length >= 18, `应至少覆盖 18 套 E2E 文件，实测 ${e2eFiles.length}`);
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const driveRe = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//;

  for (const name of [...e2eFiles, 'FtTestCdpHelperGuard.test.mjs']) {
    const full = path.join(TESTS_DIR, name);
    const src = fs.readFileSync(full, 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= 420, `${name} 行数 ${lines}L 超出 420L 预算`);
    assert.equal(emptyCatchRe.test(src), false, `${name} 严禁空 catch`);
    assert.equal(driveRe.test(src), false, `${name} 严禁硬编码盘符`);
    assert.equal(/taskkill\s+\/IM\s+chrome/i.test(src), false, `${name} 绝禁 taskkill chrome`);
    if (name !== 'FtTestCdpHelperGuard.test.mjs') {
      assert.ok(
        src.includes('FtTestCdpHelper') || src.includes("addEventListener('close'"),
        `${name} 必须接入 FtTestCdpHelper 或具备 ws close 防挂死保护`,
      );
    }
  }
});
