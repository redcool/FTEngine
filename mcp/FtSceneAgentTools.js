// FtSceneAgentTools.js — AI Agent 一等可控 GOM MCP 5 项工具 Schema 校验与本地/浏览器通用执行器（L4 mcp/，--release 0 B 物理剥离，<=220L）。

import { FT_TRANSACTION_OPS } from '../foundation/scene-graph/index.js';

export const FT_GOM_MCP_TOOL_NAMES = Object.freeze({
  GOM_SNAPSHOT: 'ftengine.gom.snapshot',
  GOM_SCHEMA_LIST: 'ftengine.gom.schema_list',
  GOM_TRANSACT: 'ftengine.gom.transact',
  GOM_PREFAB_INSTANTIATE: 'ftengine.gom.prefab_instantiate',
  GOM_SCRIPT_HOTSWAP: 'ftengine.gom.script_hotswap',
});

export const FT_GOM_MCP_TOOL_NAME_SET = new Set(Object.values(FT_GOM_MCP_TOOL_NAMES));

export const FT_GOM_MCP_TOOLS = Object.freeze([
  {
    name: FT_GOM_MCP_TOOL_NAMES.GOM_SNAPSHOT,
    description: 'Return a token-compact semantic snapshot of FtGameObject hierarchy, tags, prefab links, and component properties.',
    inputSchema: {
      type: 'object',
      properties: {
        maxObjects: { type: 'integer', minimum: 1, maximum: 512 },
        filterTag: { type: 'string' },
        includeProperties: { type: 'boolean' },
        sessionId: { type: 'string' },
      },
    },
  },
  {
    name: FT_GOM_MCP_TOOL_NAMES.GOM_SCHEMA_LIST,
    description: 'Query registered FtComponentRegistry UProperty schemas and available Prefab blueprints to prevent field hallucination.',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string' },
        sessionId: { type: 'string' },
      },
    },
  },
  {
    name: FT_GOM_MCP_TOOL_NAMES.GOM_TRANSACT,
    description: 'Execute a FtSceneTransactionBus JSON command or atomic batch (spawn/destroy/reparent/setActive/setTags/addComponent/removeComponent/setProperty/instantiatePrefab/revertOverride/applyOverride/batch) or undo/redo.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'object' },
        action: { type: 'string', enum: ['execute', 'undo', 'redo'] },
        sessionId: { type: 'string' },
      },
    },
  },
  {
    name: FT_GOM_MCP_TOOL_NAMES.GOM_PREFAB_INSTANTIATE,
    description: 'Instantiate a registered CDO Prefab with automatic internal objectRef UUID remapping and optional sparse overrides.',
    inputSchema: {
      type: 'object',
      properties: {
        prefabId: { type: 'string', minLength: 1 },
        name: { type: 'string' },
        parentId: { type: 'string' },
        editorFolderPath: { type: 'string' },
        transform: { type: 'object' },
        overrides: { type: 'object' },
        sessionId: { type: 'string' },
      },
      required: ['prefabId'],
    },
  },
  {
    name: FT_GOM_MCP_TOOL_NAMES.GOM_SCRIPT_HOTSWAP,
    description: 'Hot-swap a registered FtScriptBehavior class across all live FtGameObjects while preserving serialized component state.',
    inputSchema: {
      type: 'object',
      properties: {
        componentType: { type: 'string', minLength: 1 },
        variantId: { type: 'string', minLength: 1 },
        sessionId: { type: 'string' },
      },
      required: ['componentType', 'variantId'],
    },
  },
]);

/** 严格校验 5 项 GOM MCP 工具入参（非法参数立即返回可读错误，绝不静默吞错）。 */
export function validateGomMcpToolArgs(canonicalName, args = {}) {
  const a = args && typeof args === 'object' ? args : {};
  switch (canonicalName) {
    case FT_GOM_MCP_TOOL_NAMES.GOM_SNAPSHOT:
      if (a.maxObjects !== undefined && (typeof a.maxObjects !== 'number' || !Number.isFinite(a.maxObjects) || a.maxObjects < 1)) {
        return 'maxObjects must be a positive finite integer';
      }
      return null;
    case FT_GOM_MCP_TOOL_NAMES.GOM_SCHEMA_LIST:
      return null;
    case FT_GOM_MCP_TOOL_NAMES.GOM_TRANSACT: {
      const action = a.action || 'execute';
      if (!['execute', 'undo', 'redo'].includes(action)) return `unsupported transact action: ${String(action)}`;
      if (action === 'execute' && (!a.command || typeof a.command !== 'object' || typeof a.command.op !== 'string')) {
        return 'command object with non-empty op is required for action="execute"';
      }
      return null;
    }
    case FT_GOM_MCP_TOOL_NAMES.GOM_PREFAB_INSTANTIATE:
      if (typeof a.prefabId !== 'string' || !a.prefabId.trim()) return 'prefabId must be a non-empty string';
      return null;
    case FT_GOM_MCP_TOOL_NAMES.GOM_SCRIPT_HOTSWAP:
      if (typeof a.componentType !== 'string' || !a.componentType.trim()) return 'componentType must be a non-empty string';
      if (typeof a.variantId !== 'string' || !a.variantId.trim()) return 'variantId must be a non-empty string';
      return null;
    default:
      return null;
  }
}

/** 创建可直接绑定到 FtEngineMcpServer 或浏览器桥接层的 5 项 GOM MCP 工具执行器。 */
export function createFtSceneAgentToolExecutor({
  world,
  registry,
  prefabLibrary = null,
  bus,
  scriptVariants = {},
  onScriptHotSwapped = null,
} = {}) {
  if (!world || !registry || !bus) throw new Error('createFtSceneAgentToolExecutor: 需要 world、registry 与 bus');
  const variants = new Map(Object.entries(scriptVariants || {}));

  function registerScriptVariant(variantId, ScriptClass) {
    const id = String(variantId || '').trim();
    if (!id || typeof ScriptClass !== 'function') throw new Error('registerScriptVariant: 需要 variantId 与 ScriptClass');
    variants.set(id, ScriptClass);
    return id;
  }

  function executeGomTool(canonicalName, rawArgs = {}) {
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const errMsg = validateGomMcpToolArgs(canonicalName, args);
    if (errMsg) return { ok: false, tool: canonicalName, code: 'INVALID_ARGS', error: errMsg };

    if (canonicalName === FT_GOM_MCP_TOOL_NAMES.GOM_SNAPSHOT) {
      return {
        ok: true,
        snapshot: bus.getAgentWorldSnapshot({
          maxObjects: args.maxObjects ?? 128,
          filterTag: args.filterTag ?? '',
          includeProperties: args.includeProperties !== false,
        }),
        history: bus.getHistoryStats(),
      };
    }

    if (canonicalName === FT_GOM_MCP_TOOL_NAMES.GOM_SCHEMA_LIST) {
      return {
        ok: true,
        schemas: registry.listSchemas({ category: args.category || '' }),
        prefabs: prefabLibrary ? prefabLibrary.listPrefabs() : [],
        scriptVariants: [...variants.keys()],
      };
    }

    if (canonicalName === FT_GOM_MCP_TOOL_NAMES.GOM_TRANSACT) {
      const action = args.action || 'execute';
      if (action === 'undo') return bus.undo();
      if (action === 'redo') return bus.redo();
      return bus.execute(args.command, { source: 'agent' });
    }

    if (canonicalName === FT_GOM_MCP_TOOL_NAMES.GOM_PREFAB_INSTANTIATE) {
      return bus.execute({
        op: FT_TRANSACTION_OPS.INSTANTIATE_PREFAB,
        prefabId: args.prefabId,
        name: args.name || null,
        parentId: args.parentId || null,
        editorFolderPath: args.editorFolderPath ?? null,
        transform: args.transform || null,
        overrides: args.overrides || null,
      }, { source: 'agent' });
    }

    if (canonicalName === FT_GOM_MCP_TOOL_NAMES.GOM_SCRIPT_HOTSWAP) {
      const NextClass = variants.get(args.variantId);
      if (!NextClass) {
        return {
          ok: false,
          code: 'UNKNOWN_SCRIPT_VARIANT',
          error: `未注册的脚本变体 "${args.variantId}"`,
          allowedValues: [...variants.keys()],
        };
      }
      const swapped = registry.hotSwapClass(args.componentType, NextClass, world);
      onScriptHotSwapped?.({ componentType: args.componentType, variantId: args.variantId, ...swapped });
      return { ok: true, variantId: args.variantId, ...swapped };
    }

    return { ok: false, code: 'UNKNOWN_GOM_TOOL', error: `不支持的 GOM 工具 "${canonicalName}"` };
  }

  return {
    executeGomTool,
    registerScriptVariant,
    listScriptVariants: () => [...variants.keys()],
  };
}
