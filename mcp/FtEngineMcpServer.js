// FtEngineMcpServer.js — 零外部依赖标准 MCP stdio JSON-RPC 2.0 服务端（FTEngine v0.7.1.0 · 决策 #109 · <=250L）。
// 兼容 NDJSON（换行分隔，MCP SDK 2024-11-05/2025-03-26 默认）与 Content-Length 帧格式，天然对接 SimpleMcpServer！

import {
  FTENGINE_MCP_TOOL_NAMES,
  buildExposedMcpTools,
  normalizeMcpToolName,
  validateMcpToolArgs,
} from './FtEngineMcpToolsSpec.js';
import { FT_GOM_MCP_TOOL_NAME_SET } from './FtSceneAgentTools.js';
import { FT_AGENT_PLAYTEST_MCP_TOOL_NAME_SET } from './FtAgentPlaytestMcpTools.js';

const PROTOCOL_VERSION = '2024-11-05';

function buildToolTextResult(payload, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    isError: Boolean(isError),
  };
}

/**
 * 创建 FTEngine MCP stdio JSON-RPC 2.0 协议处理器。
 */
export function createFtEngineMcpServer(options = {}) {
  const bridgeHub = options.bridgeHub;
  if (!bridgeHub) throw new Error('createFtEngineMcpServer requires bridgeHub');

  const engineVersion = String(options.engineVersion || '0.7.1.0');
  const stripPrefix = Boolean(options.stripPrefix);
  const gomExecutor = options.gomExecutor || null;
  const playtestExecutor = options.playtestExecutor || null;
  const tools = buildExposedMcpTools({ stripPrefix });
  const input = options.input || null;
  const output = options.output || null;

  let framingMode = 'ndjson';
  let rxBuffer = Buffer.alloc(0);
  let attached = false;

  async function executeToolCall(rawToolName, rawArgs = {}) {
    const canonicalName = normalizeMcpToolName(rawToolName);
    if (!canonicalName) {
      return buildToolTextResult({ ok: false, error: `UNKNOWN_TOOL: ${String(rawToolName)}` }, true);
    }

    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const validationError = validateMcpToolArgs(canonicalName, args);
    if (validationError) {
      return buildToolTextResult({ ok: false, tool: canonicalName, error: `INVALID_ARGS: ${validationError}` }, true);
    }

    // ftengine.health 即使当前无浏览器连接也始终诚实返回状态
    if (canonicalName === FTENGINE_MCP_TOOL_NAMES.HEALTH) {
      const sessions = bridgeHub.getSessionsSummary();
      const base = {
        ok: true,
        server: 'ftengine-mcp',
        engineVersion,
        bridgeUrl: `http://${bridgeHub.getHost()}:${bridgeHub.getPort()}`,
        connected: sessions.length > 0,
        sessionCount: sessions.length,
        sessions,
      };
      if (sessions.length > 0) {
        try {
          const live = await bridgeHub.dispatchToBrowser(canonicalName, args, {
            sessionId: args.sessionId || null,
            timeoutMs: 4000,
          });
          return buildToolTextResult({ ...base, live });
        } catch (err) {
          return buildToolTextResult({ ...base, liveWarning: err.message });
        }
      }
      return buildToolTextResult(base);
    }

    // 5 项 GOM 场景事务工具 & 3 项 Agent 试玩工具：若已挂载本地执行器则直连执行，否则转发给已连浏览器会话
    if (FT_GOM_MCP_TOOL_NAME_SET.has(canonicalName) && gomExecutor && typeof gomExecutor.executeGomTool === 'function') {
      const localRes = gomExecutor.executeGomTool(canonicalName, args);
      return buildToolTextResult(localRes, !localRes?.ok);
    }
    if (FT_AGENT_PLAYTEST_MCP_TOOL_NAME_SET.has(canonicalName) && playtestExecutor && typeof playtestExecutor.executePlaytestTool === 'function') {
      const localRes = playtestExecutor.executePlaytestTool(canonicalName, args);
      return buildToolTextResult(localRes, !localRes?.ok);
    }

    try {
      const browserRes = await bridgeHub.dispatchToBrowser(canonicalName, args, {
        sessionId: args.sessionId || null,
        timeoutMs: canonicalName === FTENGINE_MCP_TOOL_NAMES.SCREENSHOT_CAPTURE ? 20000 : 12000,
      });

      if (canonicalName === FTENGINE_MCP_TOOL_NAMES.SCREENSHOT_CAPTURE) {
        const saved = bridgeHub.saveScreenshotDataUrl(browserRes?.dataUrl, {
          filename: args.filename || null,
          outputDir: args.outputDir || null,
        });
        return buildToolTextResult({
          ok: true,
          filePath: saved.filePath,
          width: browserRes?.width || 0,
          height: browserRes?.height || 0,
          bytes: saved.bytes,
          mimeType: saved.mimeType,
          sceneName: browserRes?.sceneName || '',
        });
      }

      const merged = { ok: true, ...(browserRes && typeof browserRes === 'object' ? browserRes : { value: browserRes }) };
      return buildToolTextResult(merged, merged.ok === false);
    } catch (err) {
      return buildToolTextResult({ ok: false, tool: canonicalName, error: err.message }, true);
    }
  }

  /** 处理单条 JSON-RPC 2.0 请求对象，返回响应对象或 null（通知无需回包）。 */
  async function handleJsonRpcMessage(msg) {
    if (!msg || typeof msg !== 'object') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }
    const id = msg.id !== undefined ? msg.id : null;
    const method = String(msg.method || '');

    // JSON-RPC 通知（无 id）不回包
    if (msg.id === undefined) {
      return null;
    }

    if (method === 'initialize') {
      const clientProto = msg.params?.protocolVersion;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: typeof clientProto === 'string' && clientProto ? clientProto : PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'ftengine-mcp', version: engineVersion },
        },
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools } };
    }

    if (method === 'tools/call') {
      const toolName = msg.params?.name;
      const toolArgs = msg.params?.arguments || {};
      const toolResult = await executeToolCall(toolName, toolArgs);
      return { jsonrpc: '2.0', id, result: toolResult };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }

  function writeFrame(payloadObj) {
    if (!output || !payloadObj) return;
    const json = JSON.stringify(payloadObj);
    if (framingMode === 'content-length') {
      const byteLen = Buffer.byteLength(json, 'utf8');
      output.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
    } else {
      output.write(`${json}\n`);
    }
  }

  function processIncomingChunk(chunk) {
    rxBuffer = Buffer.concat([rxBuffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')]);

    while (rxBuffer.length > 0) {
      const asAsciiHead = rxBuffer.subarray(0, Math.min(32, rxBuffer.length)).toString('ascii');
      if (/^Content-Length:/i.test(asAsciiHead.trimStart())) {
        framingMode = 'content-length';
        const sepIdx = rxBuffer.indexOf('\r\n\r\n');
        if (sepIdx < 0) break;
        const headerStr = rxBuffer.subarray(0, sepIdx).toString('ascii');
        const m = /Content-Length:\s*(\d+)/i.exec(headerStr);
        if (!m) {
          rxBuffer = rxBuffer.subarray(sepIdx + 4);
          continue;
        }
        const len = Number(m[1]);
        const bodyStart = sepIdx + 4;
        if (rxBuffer.length < bodyStart + len) break;
        const bodyText = rxBuffer.subarray(bodyStart, bodyStart + len).toString('utf8');
        rxBuffer = rxBuffer.subarray(bodyStart + len);
        dispatchParsedRaw(bodyText);
        continue;
      }

      const nlIdx = rxBuffer.indexOf(0x0a);
      if (nlIdx < 0) break;
      const line = rxBuffer.subarray(0, nlIdx).toString('utf8').trim();
      rxBuffer = rxBuffer.subarray(nlIdx + 1);
      if (!line) continue;
      framingMode = 'ndjson';
      dispatchParsedRaw(line);
    }
  }

  function dispatchParsedRaw(rawJson) {
    let parsed;
    try {
      parsed = JSON.parse(rawJson);
    } catch (err) {
      writeFrame({ jsonrpc: '2.0', id: null, error: { code: -32700, message: `Parse error: ${err.message}` } });
      return;
    }
    handleJsonRpcMessage(parsed)
      .then((resp) => { if (resp) writeFrame(resp); })
      .catch((err) => {
        writeFrame({ jsonrpc: '2.0', id: parsed?.id ?? null, error: { code: -32603, message: err.message } });
      });
  }

  function attachStdio() {
    if (attached || !input) return;
    attached = true;
    input.on('data', processIncomingChunk);
  }

  function detachStdio() {
    if (!attached || !input) return;
    attached = false;
    input.off('data', processIncomingChunk);
  }

  return {
    handleJsonRpcMessage,
    executeToolCall,
    attachStdio,
    detachStdio,
    getTools: () => tools,
  };
}
