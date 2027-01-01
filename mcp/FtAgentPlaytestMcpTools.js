// FtAgentPlaytestMcpTools.js — AI Agent 试玩 MCP 3 项桥接工具 Schema 校验与本地执行器（L4 mcp/，--release 0 B 剥离 · <=180L · 决策 #183）。

export const FT_AGENT_PLAYTEST_MCP_TOOL_NAMES = Object.freeze({
  AGENT_PLAYTEST_ENQUEUE_SCRIPT: 'ftengine.agent_playtest.enqueue_script',
  AGENT_PLAYTEST_GET_STATE: 'ftengine.agent_playtest.get_state',
  AGENT_PLAYTEST_TOGGLE_RECORD: 'ftengine.agent_playtest.toggle_record',
});

export const FT_AGENT_PLAYTEST_MCP_ALIASES = Object.freeze({
  agent_playtest_enqueue_script: FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_ENQUEUE_SCRIPT,
  agent_playtest_get_state: FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_GET_STATE,
  agent_playtest_toggle_record: FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_TOGGLE_RECORD,
  'ftengine.agent_playtest_enqueue_script': FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_ENQUEUE_SCRIPT,
  'ftengine.agent_playtest_get_state': FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_GET_STATE,
  'ftengine.agent_playtest_toggle_record': FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_TOGGLE_RECORD,
});

export const FT_AGENT_PLAYTEST_MCP_TOOL_NAME_SET = new Set(Object.values(FT_AGENT_PLAYTEST_MCP_TOOL_NAMES));

export const FT_AGENT_PLAYTEST_MCP_TOOLS = Object.freeze([
  {
    name: FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_ENQUEUE_SCRIPT,
    description: 'Enqueue declarative JSON playtest input steps (moveToward/moveAxis/lookAt/pressAction/holdAction/releaseAction/wait/clear) onto FtAgentPlaytestInputProvider.',
    inputSchema: {
      type: 'object',
      properties: {
        steps: { type: 'array', items: { type: 'object' }, minItems: 1 },
        replace: { type: 'boolean' },
        autoResume: { type: 'boolean' },
        sessionId: { type: 'string' },
      },
      required: ['steps'],
    },
  },
  {
    name: FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_GET_STATE,
    description: 'Read live FtAgentPlaytestInputProvider semantic state, active actions, human takeover status, recording/replay progress, and InputManager diagnostics.',
    inputSchema: {
      type: 'object',
      properties: {
        includeRecordingJson: { type: 'boolean' },
        sessionId: { type: 'string' },
      },
    },
  },
  {
    name: FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_TOGGLE_RECORD,
    description: 'Control deterministic input session recording and frame-accurate replay (start, stop, toggle, export, start_replay, stop_replay, resume_agent).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['start', 'stop', 'toggle', 'export', 'start_replay', 'stop_replay', 'resume_agent'] },
        recordingJson: { type: 'string' },
        loop: { type: 'boolean' },
        meta: { type: 'object' },
        sessionId: { type: 'string' },
      },
    },
  },
]);

const RECORD_ACTIONS = new Set(['start', 'stop', 'toggle', 'export', 'start_replay', 'stop_replay', 'resume_agent']);

/** 严格校验 3 项 Agent 试玩 MCP 工具参数（非法参数即时返回明确错误）。 */
export function validateAgentPlaytestMcpArgs(canonicalName, args = {}) {
  const a = args && typeof args === 'object' ? args : {};
  if (canonicalName === FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_ENQUEUE_SCRIPT) {
    if (!Array.isArray(a.steps) || a.steps.length === 0) return 'steps must be a non-empty array of step objects';
    for (let i = 0; i < a.steps.length; i += 1) {
      if (!a.steps[i] || typeof a.steps[i] !== 'object' || typeof a.steps[i].type !== 'string' || !a.steps[i].type.trim()) {
        return `steps[${i}].type must be a non-empty string`;
      }
    }
    return null;
  }
  if (canonicalName === FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_TOGGLE_RECORD) {
    const act = a.action ?? 'toggle';
    if (!RECORD_ACTIONS.has(act)) return `unsupported playtest record action: ${String(act)}`;
    if (act === 'start_replay' && typeof a.recordingJson !== 'string' && (!a.recording || typeof a.recording !== 'object')) {
      return 'recordingJson string is required for action="start_replay"';
    }
    return null;
  }
  return null;
}

/** 创建可绑定至 FtEngineMcpServer 或浏览器桥接层的 Agent 试玩 MCP 工具执行器。 */
export function createFtAgentPlaytestMcpExecutor({ provider, inputManager = null } = {}) {
  if (!provider || typeof provider.enqueueScript !== 'function') {
    throw new Error('createFtAgentPlaytestMcpExecutor: 需要有效的 FtAgentPlaytestInputProvider 实例');
  }

  function executePlaytestTool(canonicalName, rawArgs = {}) {
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const errMsg = validateAgentPlaytestMcpArgs(canonicalName, args);
    if (errMsg) return { ok: false, tool: canonicalName, code: 'INVALID_ARGS', error: errMsg };

    if (canonicalName === FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_ENQUEUE_SCRIPT) {
      const enqueuedCount = provider.enqueueScript(args.steps, { replace: Boolean(args.replace), autoResume: Boolean(args.autoResume) });
      return { ok: true, enqueuedCount, state: provider.getStateSnapshot() };
    }

    if (canonicalName === FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_GET_STATE) {
      const payload = {
        ok: true,
        state: provider.getStateSnapshot(),
        inputManager: inputManager?.getDiagnostics?.() || null,
      };
      if (args.includeRecordingJson) payload.recordingJson = provider.exportRecordingJson();
      return payload;
    }

    if (canonicalName === FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_TOGGLE_RECORD) {
      const act = args.action ?? 'toggle';
      if (act === 'start') {
        provider.startRecording(args.meta || {});
        return { ok: true, action: 'start', recording: true, state: provider.getStateSnapshot() };
      }
      if (act === 'stop') {
        const res = provider.stopRecording();
        return { ok: true, action: 'stop', recording: false, frameCount: res.frameCount, state: provider.getStateSnapshot() };
      }
      if (act === 'toggle') {
        const wasRec = provider.getStateSnapshot().recording;
        if (wasRec) {
          const res = provider.stopRecording();
          return { ok: true, action: 'stop', recording: false, frameCount: res.frameCount, state: provider.getStateSnapshot() };
        }
        provider.startRecording(args.meta || {});
        return { ok: true, action: 'start', recording: true, state: provider.getStateSnapshot() };
      }
      if (act === 'export') {
        return { ok: true, action: 'export', recordingJson: provider.exportRecordingJson(), state: provider.getStateSnapshot() };
      }
      if (act === 'start_replay') {
        const started = provider.startReplay(args.recordingJson || args.recording, { loop: Boolean(args.loop) });
        return { ok: started, action: 'start_replay', state: provider.getStateSnapshot(), ...(started ? {} : { error: 'INVALID_RECORDING' }) };
      }
      if (act === 'stop_replay') {
        provider.stopReplay();
        return { ok: true, action: 'stop_replay', state: provider.getStateSnapshot() };
      }
      if (act === 'resume_agent') {
        provider.resumeFromHumanYield();
        return { ok: true, action: 'resume_agent', state: provider.getStateSnapshot() };
      }
    }

    return { ok: false, code: 'UNKNOWN_PLAYTEST_TOOL', error: `不支持的试玩工具 "${canonicalName}"` };
  }

  return { executePlaytestTool };
}
