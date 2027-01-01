// FtEngineMcpHandlers.js — 浏览器端 FTEngine MCP 核心工具主调度核（15 原有 + 5 GOM 事务工具，<=250L）。
// 严格位于 FTEngine/editor/ 内，--release 物理剥离 0 B；场景/对象/相机拆至 FtEngineMcpSceneAndObjectHandlers.js。

import {
  createMcpSceneAndObjectHandlers,
  readVec3,
  round3,
} from './FtEngineMcpSceneAndObjectHandlers.js';

const DEG_TO_RAD = Math.PI / 180;
const ALLOWED_CONSOLE_CMD_RE = /^(?:r\.[a-z0-9_]+|stat(?:\s+[a-z0-9_]+)?|cam\.[a-z0-9_]+|feel\.[a-z0-9_]+|input\.[a-z0-9_]+|anim\.[a-z0-9_]+|phys\.[a-z0-9_]+|help|clear)(?:\s+[^\r\n;`$]+)?$/i;
const GOM_TOOL_SET = new Set(['ftengine.gom.snapshot', 'ftengine.gom.schema_list', 'ftengine.gom.transact', 'ftengine.gom.prefab_instantiate', 'ftengine.gom.script_hotswap']);
const PLAYTEST_TOOL_SET = new Set(['ftengine.agent_playtest.enqueue_script', 'ftengine.agent_playtest.get_state', 'ftengine.agent_playtest.toggle_record']);

function readHexColor(c, fallback = '#ffffff') {
  if (!c) return fallback;
  if (typeof c.getHexString === 'function') return `#${c.getHexString()}`;
  return typeof c === 'string' ? c : fallback;
}

/** 创建浏览器端 15 项 MCP 工具统一执行器。 */
export function createFtEngineMcpHandlers(ctx = {}) {
  const {
    THREE = null, scene = null, camera = null, renderer = null, canvas = null,
    unityWorkspace = null, renderInspector = null, consoleRouter = null, statisticsOverlay = null,
    timeManager = null, sunLight = null, hemiLight = null, ambientLight = null,
    skyAndProbes = null, pipeline = null, physicsWorld = null,
    engineVersion = '0.7.1.0', sceneName = null, renderOnce = null,
    gomExecutor = null, agentPlaytestExecutor = null, agentPlaytestProvider = null, inputManager = null, logBuffer = [],
  } = ctx;

  function triggerRender() {
    if (typeof renderOnce === 'function') { renderOnce(); return; }
    if (renderer && scene && camera && typeof renderer.render === 'function') renderer.render(scene, camera);
  }

  function findPrimaryLight(predicate, fallback = null) {
    if (fallback) return fallback;
    let found = null;
    scene?.traverse?.((obj) => { if (!found && obj && predicate(obj)) found = obj; });
    return found;
  }

  function handleLightingGet() {
    const sun = findPrimaryLight((o) => o.isDirectionalLight, sunLight);
    const hemi = findPrimaryLight((o) => o.isHemisphereLight, hemiLight);
    const amb = findPrimaryLight((o) => o.isAmbientLight, ambientLight);
    const rState = renderInspector?.getState?.() || {};
    return {
      sun: sun ? { position: readVec3(sun.position), intensity: round3(sun.intensity), color: readHexColor(sun.color) } : null,
      hemi: hemi ? { intensity: round3(hemi.intensity), color: readHexColor(hemi.color) } : null,
      ambient: amb ? { intensity: round3(amb.intensity), color: readHexColor(amb.color) } : null,
      fog: scene?.fog ? { type: scene.fog.isFogExp2 ? 'FogExp2' : 'Fog', density: round3(scene.fog.density ?? 0), color: readHexColor(scene.fog.color) } : null,
      shMode: rState.shMode ?? skyAndProbes?.getShMode?.() ?? '16',
      shIntensity: round3(rState.shIntensity ?? 1),
      iblIntensity: round3(rState.iblIntensity ?? 1.2),
      exposure: round3(renderer?.toneMappingExposure ?? rState.exposure ?? 1),
    };
  }

  function handleLightingSetEnv(args = {}) {
    const sun = findPrimaryLight((o) => o.isDirectionalLight, sunLight);
    const hemi = findPrimaryLight((o) => o.isHemisphereLight, hemiLight);
    const amb = findPrimaryLight((o) => o.isAmbientLight, ambientLight);

    if (sun) {
      if (Array.isArray(args.sunDirection)) {
        const [dx, dy, dz] = args.sunDirection;
        const dist = Math.max(20, Math.hypot(sun.position.x, sun.position.y, sun.position.z) || 50);
        const len = Math.hypot(dx, dy, dz) || 1;
        sun.position.set((dx / len) * dist, (dy / len) * dist, (dz / len) * dist);
      } else if (args.sunAzimuthDeg !== undefined || args.sunElevationDeg !== undefined) {
        const az = Number(args.sunAzimuthDeg ?? 45) * DEG_TO_RAD;
        const el = Math.max(2, Math.min(89, Number(args.sunElevationDeg ?? 45))) * DEG_TO_RAD;
        const dist = Math.max(20, Math.hypot(sun.position.x, sun.position.y, sun.position.z) || 50);
        sun.position.set(Math.cos(az) * Math.cos(el) * dist, Math.sin(el) * dist, Math.sin(az) * Math.cos(el) * dist);
      }
      if (args.sunIntensity !== undefined) sun.intensity = args.sunIntensity;
      if (args.sunColor !== undefined) sun.color?.set?.(args.sunColor);
    }
    if (hemi && args.hemiIntensity !== undefined) hemi.intensity = args.hemiIntensity;
    if (amb && args.ambientIntensity !== undefined) amb.intensity = args.ambientIntensity;
    if (scene?.fog) {
      if (args.fogDensity !== undefined && 'density' in scene.fog) scene.fog.density = args.fogDensity;
      if (args.fogColor !== undefined) scene.fog.color?.set?.(args.fogColor);
    }
    if (renderer && args.exposure !== undefined) renderer.toneMappingExposure = args.exposure;
    if (renderInspector?.setParam) {
      for (const k of ['sunIntensity', 'hemiIntensity', 'shMode', 'shIntensity', 'iblIntensity', 'exposure']) {
        if (args[k] !== undefined) renderInspector.setParam(k, k === 'shMode' ? String(args[k]) : args[k]);
      }
    }
    if (consoleRouter?.exec) {
      if (args.shMode !== undefined) consoleRouter.exec(`r.ShMode ${String(args.shMode).replace(/^sh/i, '')}`);
      if (args.shIntensity !== undefined) consoleRouter.exec(`r.ShIntensity ${args.shIntensity}`);
      if (args.iblIntensity !== undefined) consoleRouter.exec(`r.IblIntensity ${args.iblIntensity}`);
    }
    triggerRender();
    return handleLightingGet();
  }

  function handlePerfSnapshot() {
    const info = renderer?.info || {};
    const mem = info.memory || {};
    const ren = info.render || {};
    const statSnap = statisticsOverlay?.getSnapshot?.() || null;
    const geos = Number(mem.geometries || 0);
    const texs = Number(mem.textures || 0);
    return {
      fps: round3(statSnap?.fps ?? 60),
      frameTimeMs: round3(statSnap?.frameTimeMs ?? 16.67),
      drawCalls: Number(statSnap?.sceneDrawCalls ?? ren.calls ?? 0),
      triangles: Number(statSnap?.sceneTriangles ?? ren.triangles ?? 0),
      geometries: geos,
      textures: texs,
      programs: Array.isArray(info.programs) ? info.programs.length : 0,
      vramEstimateMB: round3(statSnap?.vramMB ?? (texs * 1.5 + geos * 0.15)),
      paused: Boolean(unityWorkspace?.isPaused?.() || timeManager?.isPaused?.()),
    };
  }

  function handleScreenshotCapture(args = {}) {
    const targetCanvas = canvas || renderer?.domElement || null;
    if (!targetCanvas || typeof targetCanvas.toDataURL !== 'function') {
      throw new Error('NO_WEBGL_CANVAS: cannot capture screenshot');
    }
    if (args.renderNow !== false) triggerRender();
    return {
      dataUrl: targetCanvas.toDataURL('image/png'),
      width: Number(targetCanvas.width || 0),
      height: Number(targetCanvas.height || 0),
      sceneName: String(sceneName || scene?.name || 'ActiveScene'),
    };
  }

  function handlePlaymodeToggle(args = {}) {
    const action = String(args.action || 'toggle').toLowerCase();
    const stack = unityWorkspace?.commandStack || null;
    if (action === 'undo') {
      const ok = Boolean(unityWorkspace?.undo ? unityWorkspace.undo() : stack?.undo?.());
      triggerRender();
      return { action, applied: ok, undoCount: stack?.getUndoCount?.() ?? 0, redoCount: stack?.getRedoCount?.() ?? 0 };
    }
    if (action === 'redo') {
      const ok = Boolean(unityWorkspace?.redo ? unityWorkspace.redo() : stack?.redo?.());
      triggerRender();
      return { action, applied: ok, undoCount: stack?.getUndoCount?.() ?? 0, redoCount: stack?.getRedoCount?.() ?? 0 };
    }
    if (action === 'step') {
      unityWorkspace?.stepFrame?.();
      triggerRender();
      return { action, paused: Boolean(unityWorkspace?.isPaused?.()) };
    }
    if (action === 'pause') unityWorkspace?.pause?.();
    else if (action === 'play') unityWorkspace?.play?.();
    else if (unityWorkspace?.isPaused?.()) unityWorkspace?.play?.();
    else unityWorkspace?.pause?.();
    triggerRender();
    return { action, paused: Boolean(unityWorkspace?.isPaused?.()) };
  }

  function handleConsoleLogs(args = {}) {
    const level = String(args.level || 'all').toLowerCase();
    const limit = Math.max(1, Math.min(200, Math.floor(Number(args.limit) || 50)));
    const panelEntries = unityWorkspace?.consolePanel?.getEntries?.() || null;
    const source = Array.isArray(panelEntries) && panelEntries.length > 0 ? panelEntries : logBuffer;
    const filtered = level === 'all' ? source : source.filter((e) => String(e.level || 'info').toLowerCase() === level);
    return { total: filtered.length, logs: filtered.slice(-limit) };
  }

  function handleConsoleExec(args = {}) {
    const cmd = String(args.command || '').trim();
    if (!ALLOWED_CONSOLE_CMD_RE.test(cmd)) {
      throw new Error(`COMMAND_NOT_ALLOWLISTED: "${cmd}" is rejected by FTEngine MCP security allowlist`);
    }
    if (statisticsOverlay?.execCommand) return { command: cmd, result: statisticsOverlay.execCommand(cmd) };
    if (consoleRouter?.exec) return { command: cmd, result: consoleRouter.exec(cmd) };
    if (pipeline && cmd.toLowerCase() === 'r.drawcalls') return { command: cmd, result: handlePerfSnapshot() };
    return { command: cmd, result: { ok: true, message: 'executed_without_router' } };
  }

  const sceneObjHandlers = createMcpSceneAndObjectHandlers({
    THREE, scene, camera, unityWorkspace, physicsWorld, sceneName, triggerRender,
  });

  const handlerMap = {
    ...sceneObjHandlers,
    'ftengine.health': () => ({ engineVersion, sceneName: String(sceneName || scene?.name || 'ActiveScene'), paused: Boolean(unityWorkspace?.isPaused?.()), hasRenderer: Boolean(renderer), hasCamera: Boolean(camera), hasWorkspace: Boolean(unityWorkspace) }),
    'ftengine.console.logs': handleConsoleLogs, 'ftengine.console.exec': handleConsoleExec,
    'ftengine.lighting.get': handleLightingGet, 'ftengine.lighting.set_env': handleLightingSetEnv,
    'ftengine.perf.snapshot': handlePerfSnapshot, 'ftengine.screenshot.capture': handleScreenshotCapture, 'ftengine.playmode.toggle': handlePlaymodeToggle,
  };

  return {
    execute(toolName, args = {}) {
      const fn = handlerMap[toolName];
      if (fn) return fn(args);
      if (GOM_TOOL_SET.has(toolName)) {
        const exec = gomExecutor || unityWorkspace?.gomExecutor || null;
        if (!exec || typeof exec.executeGomTool !== 'function') {
          throw new Error(`NO_GOM_EXECUTOR: "${toolName}" requires gomExecutor on FtEngineMcpHandlers`);
        }
        const res = exec.executeGomTool(toolName, args);
        if (res?.ok && toolName !== 'ftengine.gom.snapshot' && toolName !== 'ftengine.gom.schema_list') triggerRender();
        return res;
      }
      if (PLAYTEST_TOOL_SET.has(toolName)) {
        const exec = agentPlaytestExecutor || unityWorkspace?.agentPlaytestExecutor || null;
        if (exec && typeof exec.executePlaytestTool === 'function') return exec.executePlaytestTool(toolName, args);
        const prov = agentPlaytestProvider || unityWorkspace?.agentPlaytestProvider || null;
        if (!prov) throw new Error(`NO_PLAYTEST_EXECUTOR: "${toolName}" requires agentPlaytestExecutor or agentPlaytestProvider`);
        if (toolName === 'ftengine.agent_playtest.enqueue_script') {
          if (!Array.isArray(args.steps) || !args.steps.length) return { ok: false, code: 'INVALID_ARGS', error: 'steps required' };
          return { ok: true, enqueuedCount: prov.enqueueScript(args.steps, { replace: Boolean(args.replace), autoResume: Boolean(args.autoResume) }), state: prov.getStateSnapshot() };
        }
        if (toolName === 'ftengine.agent_playtest.get_state') return { ok: true, state: prov.getStateSnapshot(), inputManager: (inputManager || unityWorkspace?.inputManager)?.getDiagnostics?.() || null, ...(args.includeRecordingJson ? { recordingJson: prov.exportRecordingJson() } : {}) };
        const act = args.action ?? 'toggle';
        if (act === 'start' || (act === 'toggle' && !prov.getStateSnapshot().recording)) { prov.startRecording(args.meta || {}); return { ok: true, action: 'start', recording: true, state: prov.getStateSnapshot() }; }
        if (act === 'stop' || act === 'toggle') { const r = prov.stopRecording(); return { ok: true, action: 'stop', recording: false, frameCount: r.frameCount, state: prov.getStateSnapshot() }; }
        if (act === 'export') return { ok: true, action: 'export', recordingJson: prov.exportRecordingJson(), state: prov.getStateSnapshot() };
        if (act === 'start_replay') return { ok: Boolean(prov.startReplay(args.recordingJson || args.recording, { loop: Boolean(args.loop) })), action: 'start_replay', state: prov.getStateSnapshot() };
        if (act === 'stop_replay') { prov.stopReplay(); return { ok: true, action: 'stop_replay', state: prov.getStateSnapshot() }; }
        if (act === 'resume_agent') { prov.resumeFromHumanYield(); return { ok: true, action: 'resume_agent', state: prov.getStateSnapshot() }; }
        return { ok: false, code: 'INVALID_ARGS', error: `unsupported action: ${act}` };
      }
      throw new Error(`UNSUPPORTED_TOOL: ${toolName}`);
    },
  };
}
