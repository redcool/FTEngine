// FtEngineMcpToolsSpec.js — FTEngine MCP 23 项核心工具（15 基础 + 5 GOM + 3 Agent 试玩桥）JSON Schema 定义、前缀归一化与严格入参校验（<=300L）。
import { FT_GOM_MCP_TOOL_NAMES, FT_GOM_MCP_TOOLS, FT_GOM_MCP_TOOL_NAME_SET, validateGomMcpToolArgs } from './FtSceneAgentTools.js';
import { FT_AGENT_PLAYTEST_MCP_TOOL_NAMES, FT_AGENT_PLAYTEST_MCP_ALIASES, FT_AGENT_PLAYTEST_MCP_TOOLS, FT_AGENT_PLAYTEST_MCP_TOOL_NAME_SET, validateAgentPlaytestMcpArgs } from './FtAgentPlaytestMcpTools.js';

export const FTENGINE_MCP_PREFIX = 'ftengine.';

export const FTENGINE_MCP_TOOL_NAMES = Object.freeze({
  HEALTH: 'ftengine.health', CONSOLE_LOGS: 'ftengine.console.logs', CONSOLE_EXEC: 'ftengine.console.exec',
  SCENE_TREE: 'ftengine.scene.tree', OBJECT_INSPECT: 'ftengine.object.inspect', OBJECT_TRANSFORM: 'ftengine.object.transform',
  OBJECT_SET_VISIBILITY: 'ftengine.object.set_visibility', CAMERA_GET: 'ftengine.camera.get', CAMERA_SET_POSE: 'ftengine.camera.set_pose',
  CAMERA_FOCUS_OBJECT: 'ftengine.camera.focus_object', LIGHTING_GET: 'ftengine.lighting.get', LIGHTING_SET_ENV: 'ftengine.lighting.set_env',
  PERF_SNAPSHOT: 'ftengine.perf.snapshot', SCREENSHOT_CAPTURE: 'ftengine.screenshot.capture', PLAYMODE_TOGGLE: 'ftengine.playmode.toggle',
  ...FT_GOM_MCP_TOOL_NAMES,
  ...FT_AGENT_PLAYTEST_MCP_TOOL_NAMES,
});

const VEC3_SCHEMA = Object.freeze({
  type: 'array',
  items: { type: 'number' },
  minItems: 3,
  maxItems: 3,
});

export const FTENGINE_MCP_TOOLS = Object.freeze([
  {
    name: FTENGINE_MCP_TOOL_NAMES.HEALTH,
    description: 'Check FTEngine MCP bridge status, active browser sessions, engine version, and active scene name.',
    inputSchema: { type: 'object', properties: { sessionId: { type: 'string' } } },
  },
  {
    name: FTENGINE_MCP_TOOL_NAMES.CONSOLE_LOGS,
    description: 'Fetch recent browser/editor console logs and warnings.',
    inputSchema: {
      type: 'object',
      properties: {
        level: { type: 'string', enum: ['all', 'info', 'warn', 'error'] },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        sessionId: { type: 'string' },
      },
    },
  },
  {
    name: FTENGINE_MCP_TOOL_NAMES.CONSOLE_EXEC,
    description: 'Execute a controlled allowlisted FTEngine debug command (e.g. r.ShMode, r.DrawCalls, stat rhi, cam.*).',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', minLength: 1 },
        sessionId: { type: 'string' },
      },
      required: ['command'],
    },
  },
  {
    name: FTENGINE_MCP_TOOL_NAMES.SCENE_TREE,
    description: 'Export lightweight scene graph grouped by the 9 standard FTEditor Outliner categories.',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string' },
        search: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 500 },
        sessionId: { type: 'string' },
      },
    },
  },
  {
    name: FTENGINE_MCP_TOOL_NAMES.OBJECT_INSPECT,
    description: 'Inspect an Object3D or InstancedMesh instance (world transform, bounds, material, visibility, components).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        uuid: { type: 'string' },
        instanceId: { type: 'integer', minimum: 0 },
        sessionId: { type: 'string' },
      },
    },
  },
  {
    name: FTENGINE_MCP_TOOL_NAMES.OBJECT_TRANSFORM,
    description: 'Modify object position, rotationDeg, or scale and record an atomic undo entry on EditorCommandStack.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        uuid: { type: 'string' },
        instanceId: { type: 'integer', minimum: 0 },
        position: VEC3_SCHEMA,
        rotationDeg: VEC3_SCHEMA,
        scale: VEC3_SCHEMA,
        sessionId: { type: 'string' },
      },
    },
  },
  {
    name: FTENGINE_MCP_TOOL_NAMES.OBJECT_SET_VISIBILITY,
    description: 'Set visibility of an Object3D or single InstancedMesh instance (recorded on EditorCommandStack).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        uuid: { type: 'string' },
        instanceId: { type: 'integer', minimum: 0 },
        visible: { type: 'boolean' },
        sessionId: { type: 'string' },
      },
      required: ['visible'],
    },
  },
  {
    name: FTENGINE_MCP_TOOL_NAMES.CAMERA_GET,
    description: 'Read active camera position, look direction/target, fov, near, far, and aspect.',
    inputSchema: { type: 'object', properties: { sessionId: { type: 'string' } } },
  },
  {
    name: FTENGINE_MCP_TOOL_NAMES.CAMERA_SET_POSE,
    description: 'Move active camera to position, optional lookAt target, and optional fov, then render immediately.',
    inputSchema: {
      type: 'object',
      properties: {
        position: VEC3_SCHEMA,
        target: VEC3_SCHEMA,
        fov: { type: 'number', minimum: 10, maximum: 140 },
        sessionId: { type: 'string' },
      },
      required: ['position'],
    },
  },
  {
    name: FTENGINE_MCP_TOOL_NAMES.CAMERA_FOCUS_OBJECT,
    description: 'Frame and focus the active camera onto a target object by name or uuid.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        uuid: { type: 'string' },
        instanceId: { type: 'integer', minimum: 0 },
        sessionId: { type: 'string' },
      },
    },
  },
  {
    name: FTENGINE_MCP_TOOL_NAMES.LIGHTING_GET,
    description: 'Read current lighting & environment parameters (sun, hemi, ambient, fog, SH, IBL, exposure).',
    inputSchema: { type: 'object', properties: { sessionId: { type: 'string' } } },
  },
  {
    name: FTENGINE_MCP_TOOL_NAMES.LIGHTING_SET_ENV,
    description: 'Live-tune lighting & environment (sun direction/angles/intensity/color, hemi/ambient, fog, SH, IBL, exposure).',
    inputSchema: {
      type: 'object',
      properties: {
        sunDirection: VEC3_SCHEMA,
        sunAzimuthDeg: { type: 'number' },
        sunElevationDeg: { type: 'number' },
        sunIntensity: { type: 'number', minimum: 0, maximum: 20 },
        sunColor: { type: 'string' },
        hemiIntensity: { type: 'number', minimum: 0, maximum: 10 },
        ambientIntensity: { type: 'number', minimum: 0, maximum: 10 },
        fogDensity: { type: 'number', minimum: 0, maximum: 1 },
        fogColor: { type: 'string' },
        shMode: { type: 'string', enum: ['16', '9', 'off', 'sh16', 'sh9'] },
        shIntensity: { type: 'number', minimum: 0, maximum: 5 },
        iblIntensity: { type: 'number', minimum: 0, maximum: 5 },
        exposure: { type: 'number', minimum: 0.1, maximum: 4 },
        sessionId: { type: 'string' },
      },
    },
  },
  {
    name: FTENGINE_MCP_TOOL_NAMES.PERF_SNAPSHOT,
    description: 'Capture live performance snapshot (FPS, frameTimeMs, drawCalls, triangles, geometries, textures, VRAM).',
    inputSchema: { type: 'object', properties: { sessionId: { type: 'string' } } },
  },
  {
    name: FTENGINE_MCP_TOOL_NAMES.SCREENSHOT_CAPTURE,
    description: 'Capture live WebGL canvas as an HD PNG saved atomically to a controlled output directory and return filePath.',
    inputSchema: {
      type: 'object',
      properties: {
        filename: { type: 'string' },
        outputDir: { type: 'string' },
        renderNow: { type: 'boolean' },
        sessionId: { type: 'string' },
      },
    },
  },
  {
    name: FTENGINE_MCP_TOOL_NAMES.PLAYMODE_TOGGLE,
    description: 'Control FTEditor playmode & history stack: toggle, play, pause, step, undo, or redo.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['toggle', 'play', 'pause', 'step', 'undo', 'redo'] },
        sessionId: { type: 'string' },
      },
    },
  },
  ...FT_GOM_MCP_TOOLS,
  ...FT_AGENT_PLAYTEST_MCP_TOOLS,
]);

const CANONICAL_NAME_SET = new Set(Object.values(FTENGINE_MCP_TOOL_NAMES));

/** 归一化工具名：兼容 SimpleMcpServer toolsPrefix 叠加（ftengine.ftengine.xxx）、去前缀或试玩下划线别名。 */
export function normalizeMcpToolName(rawName) {
  let s = String(rawName || '').trim();
  while (s.startsWith('ftengine.ftengine.')) s = s.slice(FTENGINE_MCP_PREFIX.length);
  if (FT_AGENT_PLAYTEST_MCP_ALIASES[s]) return FT_AGENT_PLAYTEST_MCP_ALIASES[s];
  if (CANONICAL_NAME_SET.has(s)) return s;
  const prefixed = `${FTENGINE_MCP_PREFIX}${s}`;
  if (CANONICAL_NAME_SET.has(prefixed)) return prefixed;
  return null;
}

export function buildExposedMcpTools({ stripPrefix = false } = {}) {
  if (!stripPrefix) return FTENGINE_MCP_TOOLS;
  return FTENGINE_MCP_TOOLS.map((t) => ({
    ...t,
    name: t.name.startsWith(FTENGINE_MCP_PREFIX) ? t.name.slice(FTENGINE_MCP_PREFIX.length) : t.name,
  }));
}

function isFiniteVec3(v) {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
}

/** 写操作与核心查询参数严格校验（绝不静默吞错）。 */
export function validateMcpToolArgs(canonicalName, args = {}) {
  if (args !== null && typeof args !== 'object') return 'arguments must be a JSON object';
  const a = args || {};
  switch (canonicalName) {
    case FTENGINE_MCP_TOOL_NAMES.CONSOLE_EXEC:
      if (typeof a.command !== 'string' || !a.command.trim()) return 'command must be a non-empty string';
      return null;
    case FTENGINE_MCP_TOOL_NAMES.OBJECT_INSPECT:
    case FTENGINE_MCP_TOOL_NAMES.CAMERA_FOCUS_OBJECT:
      if (!a.name && !a.uuid) return 'either name or uuid is required';
      return null;
    case FTENGINE_MCP_TOOL_NAMES.OBJECT_TRANSFORM:
      if (!a.name && !a.uuid) return 'either name or uuid is required';
      if (a.position !== undefined && !isFiniteVec3(a.position)) return 'position must be [x, y, z] finite numbers';
      if (a.rotationDeg !== undefined && !isFiniteVec3(a.rotationDeg)) return 'rotationDeg must be [x, y, z] finite numbers';
      if (a.scale !== undefined && !isFiniteVec3(a.scale)) return 'scale must be [x, y, z] finite numbers';
      if (a.position === undefined && a.rotationDeg === undefined && a.scale === undefined) {
        return 'at least one of position, rotationDeg, or scale must be provided';
      }
      return null;
    case FTENGINE_MCP_TOOL_NAMES.OBJECT_SET_VISIBILITY:
      if (!a.name && !a.uuid) return 'either name or uuid is required';
      if (typeof a.visible !== 'boolean') return 'visible must be a boolean';
      return null;
    case FTENGINE_MCP_TOOL_NAMES.CAMERA_SET_POSE:
      if (!isFiniteVec3(a.position)) return 'position must be [x, y, z] finite numbers';
      if (a.target !== undefined && !isFiniteVec3(a.target)) return 'target must be [x, y, z] finite numbers';
      if (a.fov !== undefined && (typeof a.fov !== 'number' || !Number.isFinite(a.fov) || a.fov < 10 || a.fov > 140)) {
        return 'fov must be a number in [10, 140]';
      }
      return null;
    case FTENGINE_MCP_TOOL_NAMES.LIGHTING_SET_ENV:
      if (a.sunDirection !== undefined && !isFiniteVec3(a.sunDirection)) return 'sunDirection must be [x, y, z] finite numbers';
      for (const k of ['sunAzimuthDeg', 'sunElevationDeg', 'sunIntensity', 'hemiIntensity', 'ambientIntensity', 'fogDensity', 'shIntensity', 'iblIntensity', 'exposure']) {
        if (a[k] !== undefined && (typeof a[k] !== 'number' || !Number.isFinite(a[k]))) return `${k} must be a finite number`;
      }
      return null;
    case FTENGINE_MCP_TOOL_NAMES.PLAYMODE_TOGGLE: {
      const act = a.action ?? 'toggle';
      if (!['toggle', 'play', 'pause', 'step', 'undo', 'redo'].includes(act)) {
        return `unsupported playmode action: ${String(act)}`;
      }
      return null;
    }
    default:
      if (FT_GOM_MCP_TOOL_NAME_SET.has(canonicalName)) return validateGomMcpToolArgs(canonicalName, a);
      if (FT_AGENT_PLAYTEST_MCP_TOOL_NAME_SET.has(canonicalName)) return validateAgentPlaytestMcpArgs(canonicalName, a);
      return null;
  }
}
