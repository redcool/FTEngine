#!/usr/bin/env node
// cli.mjs — FTEngine MCP stdio JSON-RPC 2.0 服务启动入口（零外部依赖，开箱接入 SimpleMcpServer · FTEngine v0.7.1.0）。
// 用法：
//   node FTEngine/mcp/cli.mjs
//   FTENGINE_MCP_BRIDGE_PORT=45710 node FTEngine/mcp/cli.mjs [--port 45710] [--screenshot-dir <dir>] [--strip-prefix]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFtEngineMcpBridgeHub } from './FtEngineMcpBridgeHub.js';
import { createFtEngineMcpServer } from './FtEngineMcpServer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

function parseCliOptions(argv, env) {
  let port = Number(env.FTENGINE_MCP_BRIDGE_PORT || 45710);
  let screenshotDir = env.FTENGINE_MCP_SCREENSHOT_DIR || path.join(ENGINE_ROOT, 'tmp', 'mcp-screenshots');
  let stripPrefix = env.FTENGINE_MCP_STRIP_PREFIX === '1' || env.FTENGINE_MCP_STRIP_PREFIX === 'true';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if ((arg === '--port' || arg === '-p') && argv[i + 1] !== undefined) {
      port = Number(argv[++i]);
    } else if (arg === '--screenshot-dir' && argv[i + 1] !== undefined) {
      screenshotDir = path.resolve(argv[++i]);
    } else if (arg === '--strip-prefix') {
      stripPrefix = true;
    }
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) port = 45710;
  return { port, screenshotDir, stripPrefix };
}

function readEngineVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
    return String(pkg.version || '0.7.1.0');
  } catch (err) {
    process.stderr.write(`[ftengine-mcp] package.json read warning: ${err.message}\n`);
    return '0.7.1.0';
  }
}

async function main() {
  const opts = parseCliOptions(process.argv.slice(2), process.env);
  const engineVersion = readEngineVersion();

  const bridgeHub = createFtEngineMcpBridgeHub({
    port: opts.port,
    screenshotOutputDir: opts.screenshotDir,
    allowedScreenshotRoots: [path.join(ENGINE_ROOT, 'tmp'), opts.screenshotDir],
    onError: (err) => process.stderr.write(`[ftengine-mcp] bridge error: ${err.message}\n`),
  });

  const info = await bridgeHub.start();
  const mcpServer = createFtEngineMcpServer({
    bridgeHub,
    input: process.stdin,
    output: process.stdout,
    engineVersion,
    stripPrefix: opts.stripPrefix,
  });

  mcpServer.attachStdio();
  process.stderr.write(
    `[ftengine-mcp] ready (v${engineVersion}) · bridge=http://${info.host}:${info.port} · screenshots=${bridgeHub.getDefaultScreenshotDir()}\n`
  );

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    mcpServer.detachStdio();
    await bridgeHub.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.stdin.on('end', shutdown);
}

main().catch((err) => {
  process.stderr.write(`[ftengine-mcp] fatal: ${err.stack || err.message}\n`);
  process.exit(1);
});
