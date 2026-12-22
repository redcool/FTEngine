// FtConsoleCommandRouter.js — L1 UE 风格快捷指令路由器与 window.__ftConsole 桥接（FTEngine v0.7.6.0 · <= 330L）。
// 严守零 DOM 硬依赖（Node 无头单测可直接 exec）、0 空 catch、自动补全与历史记录环。
// 内置指令：stat / stat.Bench / t.MaxFPS / r.ViewMode / r.PbrMode / r.Sh* / r.Bloom|Gtao|Dof|Fog|Drs|CloudRes|Msaa|Wireframe|TextureSlots / anim.* / cam.* / phys.* / input.* / feel.* / editor.*

export const BUILTIN_CONSOLE_COMMANDS = Object.freeze([
  'stat', 'stat.Bench', 't.MaxFPS', 'r.ViewMode', 'r.PbrMode', 'r.ShMode', 'r.ShIntensity', 'r.IblIntensity',
  'r.Bloom', 'r.Gtao', 'r.Dof', 'r.Fog', 'r.Drs', 'r.CloudRes', 'r.Msaa',
  'r.Wireframe', 'r.ShadowBounds', 'r.TextureSlots', 'anim.Mode', 'anim.Stats',
  'cam.DebugSphere', 'cam.LockOnDebug', 'cam.DitherDebug',
  'phys.DebugColliders', 'phys.GpuParticles', 'input.TouchOverlay', 'input.AutoGuard', 'input.AutoJump', 'feel.Preset', 'feel.Status', 'feel.Export', 'editor.Toggle',
]);

function parseBoolArg(token, fallback = true) {
  if (token === undefined || token === null || token === '') return fallback;
  const low = String(token).trim().toLowerCase();
  return low !== '0' && low !== 'false' && low !== 'off';
}

export function createFtConsoleCommandRouter(handlers = {}) {
  const registry = new Map();
  const history = [];
  const maxHistory = Math.max(8, Math.trunc(Number(handlers.maxHistory) || 32));
  const state = {
    statView: 'all', pbrMode: 'ft_pbr', shMode: 'SH16_Radiance', shIntensity: 1.0, iblIntensity: 1.20,
    bloom: true, gtao: true, dof: false, fog: true, drs: 1.0, cloudRes: 64, msaa: 4, wireframe: false, shadowBounds: false,
    animMode: 'gpu', camDebugSphere: false, camLockOnDebug: false, camDitherDebug: false,
    physDebugColliders: false, physGpuParticles: false, inputTouchOverlay: false, inputAutoGuard: false, inputAutoJump: false,
    feelPreset: 'tactical_lyra', maxFps: 60, uncappedFps: false, viewMode: 'lit',
  };

  let targets = {
    statisticsOverlay: handlers.statisticsOverlay || null, pbrAdapter: handlers.pbrAdapter || null,
    skyAndProbes: handlers.skyAndProbes || null, pipeline: handlers.pipeline || null,
    cameraRig: handlers.cameraRig || null, physicsDebugger: handlers.physicsDebugger || null,
    editorHost: handlers.editorHost || null, animController: handlers.animController || null,
    inputController: handlers.inputController || null, touchOverlay: handlers.touchOverlay || null,
    feelPresetStore: handlers.feelPresetStore || null, locomotionKernel: handlers.locomotionKernel || null,
    frameScheduler: handlers.frameScheduler || null, xrayController: handlers.xrayController || null,
    runBenchmark: typeof handlers.runBenchmark === 'function' ? handlers.runBenchmark : null,
    onCommandExecuted: typeof handlers.onCommandExecuted === 'function' ? handlers.onCommandExecuted : null,
  };

  let attachedWindow = null;
  let installedHandle = null;

  function registerCommand(name, description, executor) {
    const key = String(name || '').trim();
    if (!key || typeof executor !== 'function') return false;
    registry.set(key.toLowerCase(), { name: key, description: String(description || ''), executor });
    return true;
  }

  function bindTargets(nextTargets = {}) {
    targets = { ...targets, ...nextTargets };
    return targets;
  }

  // 注册全部标准 UE 风格指令
  registerCommand('stat', '切换 FT Statistics 视图: fps|unit|rhi|anim|phys|none|all', (args) => {
    const mode = String(args[0] || 'all').toLowerCase();
    const valid = ['fps', 'unit', 'rhi', 'anim', 'phys', 'none', 'all'];
    if (!valid.includes(mode)) return { ok: false, message: `未知 stat 视图: ${mode} (可选: ${valid.join('|')})` };
    state.statView = mode;
    targets.statisticsOverlay?.setStatView?.(mode);
    return { ok: true, value: mode, message: `FT Statistics 视图已切换为 stat ${mode}` };
  });

  registerCommand('r.PbrMode', 'AB 诊断切换材质: ft_pbr|standard（默认锁 ft_pbr）', (args) => {
    const mode = String(args[0] || 'ft_pbr').toLowerCase() === 'standard' ? 'standard' : 'ft_pbr';
    state.pbrMode = mode;
    const res = targets.pbrAdapter?.setPbrDiagnosticMode?.(mode);
    const warning = res?.warningBannerText || (mode === 'standard' ? '⚠ AB 诊断模式（MeshStandardMaterial）· 禁止发版' : '');
    targets.statisticsOverlay?.setDiagnosticWarningBanner?.(warning);
    return { ok: true, value: mode, warning, message: mode === 'standard' ? `${warning}` : '已恢复正式主力 FT_PBR 渲染' };
  });

  registerCommand('r.ShMode', '切换 Ambient Probe 球谐模式: 16(默认)|9|off', (args) => {
    const raw = String(args[0] ?? '16').trim().toLowerCase();
    const next = (raw === 'off' || raw === 'none' || raw === '-1') ? 'off'
      : (raw === '9' || raw === 'sh9' || raw === '0' || raw === 'sh9_irradiance') ? 'SH9_Irradiance'
      : 'SH16_Radiance';
    state.shMode = next;
    const sky = targets.skyAndProbes || targets.pipeline?.skyAndProbes || null;
    if (sky?.setShMode) sky.setShMode(next);
    else targets.pbrAdapter?.setShMode?.(next);
    return { ok: true, value: next, message: `r.ShMode = ${next}` };
  });

  registerCommand('r.ShIntensity', '设置 Ambient Probe SH 漫射 GI 强度 (0.0~2.5)', (args) => {
    const val = Math.max(0, Math.min(2.5, Number(args[0] ?? 1.0)));
    if (!Number.isFinite(val)) return { ok: false, message: 'r.ShIntensity 需要 0.0~2.5 数值' };
    state.shIntensity = val;
    const sky = targets.skyAndProbes || targets.pipeline?.skyAndProbes || null;
    if (sky?.setShIntensity) sky.setShIntensity(val);
    else targets.pbrAdapter?.setShIntensity?.(val);
    return { ok: true, value: val, message: `r.ShIntensity = ${val.toFixed(2)}` };
  });

  registerCommand('r.IblIntensity', '设置 Reflection Probe PMREM IBL 镜面反射亮度 (0.0~2.5 或 auto 恢复昼夜自动驱动)', (args) => {
    const raw = String(args[0] ?? '1.20').trim().toLowerCase();
    const sky = targets.skyAndProbes || targets.pipeline?.skyAndProbes || null;
    if (raw === 'auto') {
      const nextVal = sky?.setIblIntensity ? Number(sky.setIblIntensity('auto')) : 1.20;
      state.iblIntensity = Number.isFinite(nextVal) ? nextVal : 1.20;
      return { ok: true, value: 'auto', resolvedIntensity: state.iblIntensity, message: `r.IblIntensity = auto (${state.iblIntensity.toFixed(2)})` };
    }
    const val = Math.max(0, Math.min(2.5, Number(raw)));
    if (!Number.isFinite(val)) return { ok: false, message: 'r.IblIntensity 需要 0.0~2.5 数值或 auto' };
    state.iblIntensity = val;
    if (sky?.setIblIntensity) sky.setIblIntensity(val);
    else targets.pbrAdapter?.setIblIntensity?.(val);
    return { ok: true, value: val, message: `r.IblIntensity = ${val.toFixed(2)}` };
  });

  const bindToggleCmd = (name, desc, key, onApply, asOnOff = false) => {
    registerCommand(name, desc, (args) => {
      state[key] = parseBoolArg(args[0], !state[key]);
      onApply(state[key]);
      return { ok: true, value: state[key], message: `${name} = ${asOnOff ? (state[key] ? 'on' : 'off') : (state[key] ? 1 : 0)}` };
    });
  };
  bindToggleCmd('r.Bloom', '开关 Bloom 后效 (0|1)', 'bloom', (v) => targets.pipeline?.postProcessComposer?.setBloomEnabled?.(v));
  bindToggleCmd('r.Gtao', '开关真深度 GTAO (0|1)', 'gtao', (v) => targets.pipeline?.postProcessComposer?.setGtaoEnabled?.(v));
  bindToggleCmd('r.Dof', '开关景深 SimpleDOF (0|1)', 'dof', (v) => targets.pipeline?.postProcessComposer?.setDofEnabled?.(v));
  bindToggleCmd('r.Fog', '开关雾效 (0|1)', 'fog', (v) => targets.pipeline?.setFogEnabled?.(v));

  registerCommand('r.Drs', '设置动态分辨率缩放 (0.50~1.00)', (args) => {
    const val = Math.max(0.5, Math.min(1.0, Number(args[0] ?? 1.0)));
    if (!Number.isFinite(val)) return { ok: false, message: 'r.Drs 需要 0.50~1.00 数值' };
    state.drs = val;
    targets.pipeline?.setDrsScale?.(val);
    return { ok: true, value: val, message: `r.Drs = ${val.toFixed(2)}` };
  });

  registerCommand('r.CloudRes', '设置 3D 云噪声分辨率 (32|64)', (args) => {
    const res = Number(args[0]) === 32 ? 32 : 64;
    state.cloudRes = res;
    targets.pipeline?.skySystem?.setCloudNoiseResolution?.(res);
    return { ok: true, value: res, message: `r.CloudRes = ${res}³` };
  });

  registerCommand('r.Msaa', '设置离屏 MSAA 采样数 (0|4)', (args) => {
    const samples = Number(args[0]) >= 4 ? 4 : 0;
    state.msaa = samples;
    targets.pipeline?.postProcessComposer?.setMsaaSamples?.(samples);
    return { ok: true, value: samples, message: `r.Msaa = ${samples}x` };
  });

  registerCommand('r.Wireframe', '切换场景材质线框模式 (0|1)', (args) => {
    state.wireframe = parseBoolArg(args[0], !state.wireframe);
    const mats = targets.pbrAdapter?.materials || [];
    for (let i = 0; i < mats.length; i += 1) {
      if (mats[i] && 'wireframe' in mats[i]) mats[i].wireframe = state.wireframe;
    }
    return { ok: true, value: state.wireframe, message: `r.Wireframe = ${state.wireframe ? 1 : 0}` };
  });

  bindToggleCmd('r.ShadowBounds', '开关阴影视锥边界可视化 (0|1)', 'shadowBounds', (v) => targets.pipeline?.setShadowBoundsVisible?.(v));

  registerCommand('r.TextureSlots', '打印当前分 Pass 纹理槽硬账本 (<=16)', () => {
    const used = targets.pbrAdapter?.maxTextureSlotsUsed ?? targets.statisticsOverlay?.getLastSnapshot?.()?.activeTextureUnits ?? 0;
    const within = used <= 16;
    return { ok: true, value: { used, max: 16, withinBudget: within }, message: `r.TextureSlots: max=${used}/16 (${within ? 'PASS' : 'OVERFLOW'})` };
  });

  registerCommand('anim.Mode', '切换动画模式: gpu|cpu', (args) => {
    const mode = String(args[0] || 'gpu').toLowerCase() === 'cpu' ? 'cpu' : 'gpu';
    state.animMode = mode;
    targets.animController?.setMode?.(mode);
    return { ok: true, value: mode, message: `anim.Mode = ${mode}` };
  });

  registerCommand('anim.Stats', '查看 GPU VAT / CPU 骨骼 / rigid_procedural 统计', () => {
    const snap = targets.animController?.getStats?.()
      || targets.statisticsOverlay?.getLastSnapshot?.()?.anim
      || { gpuVatInstances: 0, cpuSkinnedCount: 0, rigidProceduralCount: 0, cpuFallbackWarning: false };
    return { ok: true, value: snap, message: `anim.Stats: GPU_VAT=${snap.gpuVatInstances}, CPU_Skin=${snap.cpuSkinnedCount}, RigidProc=${snap.rigidProceduralCount}` };
  });

  const bindCameraCmd = (cmdName, stateKey) => {
    registerCommand(cmdName, `直连 Phase M2 摄影机调试开关 (${cmdName} 0|1)`, (args) => {
      const enabled = parseBoolArg(args[0], !state[stateKey]);
      state[stateKey] = enabled;
      const res = targets.cameraRig?.executeDebugCommand?.(`${cmdName} ${enabled ? 1 : 0}`);
      return { ok: true, value: enabled, rigResult: res || null, message: `${cmdName} = ${enabled ? 1 : 0}` };
    });
  };
  bindCameraCmd('cam.DebugSphere', 'camDebugSphere');
  bindCameraCmd('cam.LockOnDebug', 'camLockOnDebug');
  bindCameraCmd('cam.DitherDebug', 'camDitherDebug');

  bindToggleCmd('phys.DebugColliders', '开关物理碰撞体线框调试 (0|1)', 'physDebugColliders', (v) => targets.physicsDebugger?.setVisible?.(v));
  bindToggleCmd('phys.GpuParticles', '开关 GPU 粒子物理通道 (0|1)', 'physGpuParticles', (v) => targets.physicsDebugger?.setGpuParticlesEnabled?.(v));
  bindToggleCmd('input.TouchOverlay', '开关 PC 触屏单主钮浮层调试预览 (on|off)', 'inputTouchOverlay', (v) => { targets.inputController?.setTouchSimulated?.(v); targets.touchOverlay?.setTouchSimulated?.(v); }, true);
  bindToggleCmd('input.AutoGuard', '开关全平台静止面对威胁自动防御 (on|off)', 'inputAutoGuard', (v) => targets.inputController?.setAssistOverride?.('autoGuardOnIdle', v), true);
  bindToggleCmd('input.AutoJump', '开关全平台边缘自动跳跃与下落重击 (on|off)', 'inputAutoJump', (v) => targets.inputController?.setAssistOverride?.('autoJumpOnLedge', v), true);

  registerCommand('feel.Preset', '切换 UE5 手感预设: tactical_lyra|souls_weighty', (args) => {
    const raw = String(args[0] || '').trim().toLowerCase();
    const nextId = (raw === 'souls' || raw === 'weighty' || raw === 'souls_weighty') ? 'souls_weighty' : 'tactical_lyra';
    state.feelPreset = nextId;
    const applied = targets.feelPresetStore?.setPreset?.(nextId) || null;
    targets.locomotionKernel?.setPreset?.(applied || nextId);
    targets.cameraRig?.setFeelPreset?.(applied || nextId);
    return { ok: true, value: nextId, message: `feel.Preset = ${nextId}` };
  });

  registerCommand('feel.Status', '查看当前 UE5 运动与相机手感预设摘要', () => {
    const p = targets.feelPresetStore?.getActivePreset?.() || targets.locomotionKernel?.getPreset?.() || { presetId: state.feelPreset };
    return { ok: true, value: p, message: `feel.Status: ${p.presetId} (accel=${p.maxAcceleration ?? '-'}, fric=${p.groundFriction ?? '-'}, lagXZ=${p.camHorizLagSpeed ?? '-'})` };
  });

  registerCommand('feel.Export', '导出当前 UE5 手感预设纯 JSON', () => {
    const json = targets.feelPresetStore?.exportJson?.() || JSON.stringify({ schemaVersion: 1, preset: { presetId: state.feelPreset } });
    return { ok: true, value: json, message: `feel.Export (${json.length} chars)` };
  });

  registerCommand('editor.Toggle', '切换 FTEditor 非发布态抽屉显隐 (F1)', () => ({ ok: true, value: Boolean(targets.editorHost?.toggle?.()), message: 'editor.Toggle 已执行' }));
  registerCommand('editor.Pause', '暂停业务主循环并开启 3D 点选拾取', () => { targets.editorHost?.pause?.(); return { ok: true, value: true, message: 'editor.Pause 已暂停' }; });
  registerCommand('editor.Play', '恢复业务主循环运行', () => { targets.editorHost?.play?.(); return { ok: true, value: false, message: 'editor.Play 已恢复运行' }; });
  registerCommand('editor.Step', '暂停态精确单帧步进 (1/60s)', () => ({ ok: true, value: targets.editorHost?.stepFrame?.() || { fixedStepSeconds: 1 / 60 }, message: 'editor.Step 单帧步进已排队' }));

  registerCommand('r.ViewMode', '切换全局 X-Ray 透视模式: lit|meshlet|lod|earlyz|normals|wireframe', (args) => {
    const mode = String(args[0] || 'lit').trim().toLowerCase();
    const res = targets.xrayController?.setMode?.(mode);
    state.viewMode = res?.mode || mode;
    return { ok: true, value: state.viewMode, affectedCount: res?.affectedCount ?? 0, message: `r.ViewMode = ${state.viewMode}` };
  });

  registerCommand('t.MaxFPS', '设置帧率上限（0=放开 VSync 锁自由跑帧，60/120=限帧）', (args) => {
    const val = Math.max(0, Math.trunc(Number(args[0] ?? 0)));
    if (!Number.isFinite(val)) return { ok: false, message: 't.MaxFPS 需要非负整数（0=无上限）' };
    state.maxFps = val;
    state.uncappedFps = val === 0;
    targets.frameScheduler?.setMaxFps?.(val);
    return { ok: true, value: val, uncapped: state.uncappedFps, message: val === 0 ? 't.MaxFPS = 0 (已放开 60Hz 锁，自由跑帧)' : `t.MaxFPS = ${val}` };
  });

  registerCommand('stat.Bench', '执行真 GPU 同步无上限压测（可选帧数，默认 120 帧）', (args) => {
    const frames = Math.max(10, Math.min(1000, Math.trunc(Number(args[0] ?? 120)) || 120));
    if (typeof targets.runBenchmark !== 'function') {
      return { ok: false, message: '未绑定 runBenchmark（请调用 bindTargets({ runBenchmark })）' };
    }
    const report = targets.runBenchmark(frames);
    return {
      ok: Boolean(report?.ok ?? true),
      value: report,
      message: report?.uncappedFps
        ? `Bench(${report.frames}f): ${report.uncappedFps} FPS | GPU avg=${report.gpuTotalAvgMs}ms p95=${report.p95Ms}ms | ${report.mpixelsPerSec} MPix/s`
        : 'stat.Bench 完成',
    };
  });

  function exec(commandLine) {
    const raw = String(commandLine || '').trim();
    if (!raw) return { ok: false, command: '', message: '空指令' };
    const tokens = raw.split(/\s+/);
    const cmdKey = tokens[0].toLowerCase();
    const args = tokens.slice(1);
    const entry = registry.get(cmdKey);
    let outcome;
    if (!entry) {
      outcome = { ok: false, command: tokens[0], message: `未知指令: ${tokens[0]}（输入前缀按 Tab 补全）` };
    } else {
      try {
        const res = entry.executor(args, raw);
        outcome = { command: entry.name, ...res };
      } catch (err) {
        outcome = { ok: false, command: entry.name, message: `执行异常: ${err?.message || err}` };
        console.warn(`[FtConsoleCommandRouter] ${entry.name} failed:`, err);
      }
    }
    const record = { raw, command: outcome.command, ok: Boolean(outcome.ok), message: outcome.message || '', timestamp: Date.now() };
    history.push(record);
    if (history.length > maxHistory) history.shift();
    if (targets.onCommandExecuted) targets.onCommandExecuted(record, outcome);
    return outcome;
  }

  function autocomplete(prefix = '') {
    const p = String(prefix || '').trim().toLowerCase();
    const matches = [];
    for (const entry of registry.values()) {
      if (!p || entry.name.toLowerCase().startsWith(p)) matches.push(entry.name);
    }
    return matches.sort();
  }

  function attachWindow(win = typeof window !== 'undefined' ? window : null) {
    if (!win) return false;
    attachedWindow = win;
    installedHandle = Object.freeze({
      exec,
      autocomplete,
      getHistory: () => history.slice(),
      getState: () => ({ ...state }),
      listCommands: () => Array.from(registry.values()).map((e) => ({ name: e.name, description: e.description })),
    });
    win.__ftConsole = installedHandle;
    return true;
  }

  function dispose() {
    if (attachedWindow && attachedWindow.__ftConsole === installedHandle) {
      delete attachedWindow.__ftConsole;
    }
    attachedWindow = null;
    installedHandle = null;
    history.length = 0;
  }

  return {
    registerCommand,
    bindTargets,
    exec,
    autocomplete,
    getHistory: () => history.slice(),
    getState: () => ({ ...state }),
    listCommands: () => Array.from(registry.values()).map((e) => ({ name: e.name, description: e.description })),
    attachWindow,
    dispose,
  };
}
