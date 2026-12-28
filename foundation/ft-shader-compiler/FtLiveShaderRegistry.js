// FtLiveShaderRegistry.js — Unity 级毫秒着色器热修改/即时重编译注册中心（L0 foundation/ft-shader-compiler · <=165L）。
// 零 DOM / 零 Three.js 依赖：支持任意 WGSL/GLSL Pass 注册热替换回调；编译失败严格保活旧管线零崩溃，并返回精确行号诊断！

/** 使用 WebGPU 原生 getCompilationInfo() 编译 ShaderModule 并收集行号级错误（~5–25ms）。 */
export async function compileWebGpuModuleWithDiagnostics(device, code) {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (!device || typeof device.createShaderModule !== 'function') {
    return { ok: false, module: null, compileMs: 0, diagnostics: [{ type: 'error', lineNum: 1, linePos: 1, message: 'WebGPU device unavailable' }] };
  }
  const source = String(code ?? '');
  try {
    const module = device.createShaderModule({ code: source });
    const diagnostics = [];
    if (typeof module.getCompilationInfo === 'function') {
      const info = await module.getCompilationInfo();
      for (const m of (info?.messages || [])) {
        diagnostics.push({
          type: String(m.type || 'info'),
          lineNum: Number(m.lineNum) || 0,
          linePos: Number(m.linePos) || 0,
          message: String(m.message || ''),
        });
      }
    }
    const hasError = diagnostics.some((d) => d.type === 'error');
    const compileMs = Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0).toFixed(2));
    return { ok: !hasError, module: hasError ? null : module, compileMs, diagnostics };
  } catch (err) {
    const compileMs = Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0).toFixed(2));
    return { ok: false, module: null, compileMs, diagnostics: [{ type: 'error', lineNum: 1, linePos: 1, message: err?.message || String(err) }] };
  }
}

/** 生成紧凑行号级临时修改 Diff，便于调试定位根因后回写源码。 */
export function buildCompactShaderDiff(originalSource, currentSource) {
  const a = String(originalSource ?? '').split(/\r?\n/);
  const b = String(currentSource ?? '').split(/\r?\n/);
  const maxLen = Math.max(a.length, b.length);
  const out = [];
  for (let i = 0; i < maxLen; i += 1) {
    if (a[i] === b[i]) continue;
    if (a[i] !== undefined) out.push(`- L${i + 1}: ${a[i]}`);
    if (b[i] !== undefined) out.push(`+ L${i + 1}: ${b[i]}`);
  }
  return out.join('\n');
}

/** 创建引擎运行期 Shader 热编译注册表（供编辑器面板、AI Agent 与未来远端真机调试桥共用）。 */
export function createFtLiveShaderRegistry() {
  const entries = new Map();
  const listeners = new Set();

  function emit(event) {
    for (const fn of listeners) fn(event);
  }

  function registerShader({ id, label = '', language = 'wgsl', stage = 'compute', source = '', onRecompile }) {
    const key = String(id || '').trim();
    if (!key) throw new Error('FtLiveShaderRegistry.registerShader: non-empty id required');
    if (typeof onRecompile !== 'function') throw new TypeError(`FtLiveShaderRegistry(${key}): onRecompile function required`);
    const orig = String(source ?? '');
    const record = {
      id: key,
      label: String(label || key),
      language: String(language || 'wgsl'),
      stage: String(stage || 'compute'),
      originalSource: orig,
      currentSource: orig,
      revision: 0,
      dirty: false,
      lastCompileMs: 0,
      lastOk: true,
      lastDiagnostics: [],
      onRecompile,
    };
    entries.set(key, record);
    emit({ type: 'register', id: key });
    return snapshotEntry(record);
  }

  function snapshotEntry(rec) {
    if (!rec) return null;
    return {
      id: rec.id,
      label: rec.label,
      language: rec.language,
      stage: rec.stage,
      originalSource: rec.originalSource,
      currentSource: rec.currentSource,
      revision: rec.revision,
      dirty: rec.dirty,
      lastCompileMs: rec.lastCompileMs,
      lastOk: rec.lastOk,
      lastDiagnostics: rec.lastDiagnostics.map((d) => ({ ...d })),
    };
  }

  async function recompileShader(id, newSource) {
    const rec = entries.get(String(id || ''));
    if (!rec) return { ok: false, compileMs: 0, diagnostics: [{ type: 'error', lineNum: 0, linePos: 0, message: `Unknown shader "${id}"` }] };
    const code = String(newSource ?? '');
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      const res = await rec.onRecompile(code);
      const compileMs = Number.isFinite(res?.compileMs)
        ? Number(res.compileMs.toFixed(2))
        : Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0).toFixed(2));
      const diagnostics = Array.isArray(res?.diagnostics) ? res.diagnostics : [];
      const ok = Boolean(res?.ok);
      rec.lastCompileMs = compileMs;
      rec.lastOk = ok;
      rec.lastDiagnostics = diagnostics;
      if (ok) {
        rec.currentSource = code;
        rec.revision += 1;
        rec.dirty = rec.currentSource !== rec.originalSource;
      }
      emit({ type: 'recompile', id: rec.id, ok, compileMs, revision: rec.revision });
      return { ok, compileMs, diagnostics, revision: rec.revision, dirty: rec.dirty };
    } catch (err) {
      const compileMs = Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0).toFixed(2));
      const diagnostics = [{ type: 'error', lineNum: 1, linePos: 1, message: err?.message || String(err) }];
      rec.lastCompileMs = compileMs;
      rec.lastOk = false;
      rec.lastDiagnostics = diagnostics;
      emit({ type: 'recompile', id: rec.id, ok: false, compileMs, revision: rec.revision });
      return { ok: false, compileMs, diagnostics, revision: rec.revision, dirty: rec.dirty };
    }
  }

  async function revertShader(id) {
    const rec = entries.get(String(id || ''));
    if (!rec) return { ok: false, compileMs: 0, diagnostics: [] };
    return recompileShader(rec.id, rec.originalSource);
  }

  function getDiff(id) {
    const rec = entries.get(String(id || ''));
    if (!rec) return '';
    return buildCompactShaderDiff(rec.originalSource, rec.currentSource);
  }

  function unregisterShader(id) {
    const removed = entries.delete(String(id || ''));
    if (removed) emit({ type: 'unregister', id: String(id) });
    return removed;
  }

  return {
    registerShader,
    unregisterShader,
    recompileShader,
    revertShader,
    getDiff,
    getShader: (id) => snapshotEntry(entries.get(String(id || ''))),
    listShaders: () => [...entries.values()].map(snapshotEntry),
    onChange(fn) {
      if (typeof fn !== 'function') return () => {};
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    dispose() { entries.clear(); listeners.clear(); },
  };
}
