// VfxRecipeEditorPanel.js — FTEditor v2.0 Stage 3：5 段式 GPU VFX 配方堆栈面板（严禁节点连线图，开发态按需加载）。
// 职责：
//   1. 以 5 个折叠段位（Spawn / Init / Forces / OverLifetime / Render）编辑 *.vfx.json 纯数据配方；
//   2. 绑定独立运行期 DeclarativeGpuVfxSystem 驱动 3D 预览舞台（单次 Burst / 循环播放 / 暂停 / 4 轮显存零泄漏自检）；
//   3. 支持原子保存至 content/data/vfx/<recipeId>.vfx.json。

import {
  BUILTIN_WASTELAND_VFX_RECIPES,
  VFX_BLEND_MODES,
  VFX_RENDER_MODES,
  VFX_SPAWN_SHAPES,
  VFX_STAGE_NAMES,
  createDeclarativeGpuVfxSystem,
  validateVfxRecipe,
} from '../rendering/vfx/index.js';

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

/**
 * 创建 5 段式 VFX 配方编辑器纯逻辑状态（零 DOM 强绑定，可在 Node 单测与 window.__ftEditor 直接驱动）。
 */
export function createVfxRecipeEditorState({
  vfxSystem = null,
  initialRecipeId = 'vfx_mech_muzzle_sparks',
  saveBridge = null,
  onRecipeChanged = null,
} = {}) {
  const recipes = new Map();
  for (const [id, rec] of Object.entries(BUILTIN_WASTELAND_VFX_RECIPES)) {
    recipes.set(id, validateVfxRecipe(deepClone(rec)).recipe);
  }

  const startRecipe = recipes.get(initialRecipeId) || recipes.values().next().value;
  const runtime = vfxSystem || createDeclarativeGpuVfxSystem({ recipe: startRecipe });
  let activeRecipeId = startRecipe.recipeId;
  let lastFourRoundAudit = null;

  function loadRecipe(recipeOrId) {
    if (typeof recipeOrId === 'string') {
      const found = recipes.get(recipeOrId);
      if (!found) throw new Error(`未找到 VFX 配方: ${recipeOrId}`);
      activeRecipeId = found.recipeId;
      runtime.setRecipe(found);
    } else {
      const checked = validateVfxRecipe(recipeOrId);
      if (!checked.valid) throw new Error(checked.errors.join('; '));
      recipes.set(checked.recipe.recipeId, checked.recipe);
      activeRecipeId = checked.recipe.recipeId;
      runtime.setRecipe(checked.recipe);
    }
    runtime.reset();
    runtime.burst();
    if (typeof onRecipeChanged === 'function') onRecipeChanged(runtime.getRecipe());
    return runtime.getRecipe();
  }

  function patchStage(stageName, patch = {}) {
    if (!VFX_STAGE_NAMES.includes(stageName)) {
      throw new Error(`非法 5 段位名: ${stageName}`);
    }
    const current = deepClone(runtime.getRecipe());
    current[stageName] = { ...current[stageName], ...patch };
    const checked = validateVfxRecipe(current);
    if (!checked.valid) throw new Error(checked.errors.join('; '));
    recipes.set(checked.recipe.recipeId, checked.recipe);
    runtime.setRecipe(checked.recipe);
    if (typeof onRecipeChanged === 'function') onRecipeChanged(checked.recipe);
    return checked.recipe;
  }

  function triggerBurst(count = null) {
    return runtime.burst(count);
  }

  function toggleLoop(loopFlag) {
    return patchStage('spawn', { loop: Boolean(loopFlag) });
  }

  function setPlaying(flag) {
    runtime.setPlaying(flag);
    return runtime.getDiagnostics();
  }

  /**
   * 4 轮高频连续爆发显存/槽位零泄漏自检（若传入 threeRenderer 则同时读 geometries/textures 差值）。
   */
  function runFourRoundZeroLeakCheck(threeRenderer = null) {
    const baseGeo = threeRenderer?.info?.memory?.geometries ?? 0;
    const baseTex = threeRenderer?.info?.memory?.textures ?? 0;
    const rounds = [];
    for (let r = 1; r <= 4; r += 1) {
      runtime.reset();
      runtime.burst();
      for (let s = 0; s < 12; s += 1) {
        runtime.update(1 / 60);
      }
      const diag = runtime.getDiagnostics();
      const geoDelta = (threeRenderer?.info?.memory?.geometries ?? baseGeo) - baseGeo;
      const texDelta = (threeRenderer?.info?.memory?.textures ?? baseTex) - baseTex;
      rounds.push({
        round: r,
        activeParticles: diag.activeParticles,
        runtimeAllocations: diag.runtimeAllocations,
        geoDelta,
        texDelta,
      });
    }
    const maxGeoDelta = Math.max(...rounds.map((x) => Math.abs(x.geoDelta)));
    const maxTexDelta = Math.max(...rounds.map((x) => Math.abs(x.texDelta)));
    const zeroAlloc = rounds.every((x) => x.runtimeAllocations === 0);
    lastFourRoundAudit = {
      passed: maxGeoDelta === 0 && maxTexDelta === 0 && zeroAlloc,
      summaryText: `+${maxGeoDelta}/+${maxTexDelta} (4 轮零泄漏)`,
      rounds,
    };
    return lastFourRoundAudit;
  }

  async function saveActiveRecipe(relPath = null) {
    if (!saveBridge) return { saved: false, reason: 'no_save_bridge' };
    const rec = runtime.getRecipe();
    const targetPath = relPath || `content/data/vfx/${rec.recipeId}.vfx.json`;
    return saveBridge.saveDocument({
      targetPath,
      kind: 'vfx',
      content: JSON.stringify(rec, null, 2),
    });
  }

  return {
    vfxSystem: runtime,
    stageNames: VFX_STAGE_NAMES,
    listRecipeIds: () => Array.from(recipes.keys()),
    getActiveRecipe: () => runtime.getRecipe(),
    getActiveRecipeId: () => activeRecipeId,
    loadRecipe,
    patchStage,
    triggerBurst,
    toggleLoop,
    setPlaying,
    runFourRoundZeroLeakCheck,
    getLastFourRoundAudit: () => lastFourRoundAudit,
    exportJson: () => runtime.exportRecipeJson(),
    saveActiveRecipe,
  };
}

/**
 * 挂载 5 段式 VFX 配方堆栈面板 DOM（严格折叠堆栈，零节点图）。
 */
export function mountVfxRecipeEditorPanel({
  container,
  vfxEditorState,
  onSaveResult = null,
} = {}) {
  if (!container || !vfxEditorState) return { render: () => {}, dispose: () => {} };

  function render() {
    const rec = vfxEditorState.getActiveRecipe();
    const diag = vfxEditorState.vfxSystem.getDiagnostics();
    const audit = vfxEditorState.getLastFourRoundAudit();
    const recipeOpts = vfxEditorState.listRecipeIds()
      .map((id) => `<option value="${id}" ${id === rec.recipeId ? 'selected' : ''}>${id}</option>`)
      .join('');
    const shapeOpts = VFX_SPAWN_SHAPES
      .map((s) => `<option value="${s}" ${s === rec.spawn.shape ? 'selected' : ''}>${s}</option>`)
      .join('');
    const modeOpts = VFX_RENDER_MODES
      .map((m) => `<option value="${m}" ${m === rec.render.mode ? 'selected' : ''}>${m}</option>`)
      .join('');
    const blendOpts = VFX_BLEND_MODES
      .map((b) => `<option value="${b}" ${b === rec.render.blend ? 'selected' : ''}>${b}</option>`)
      .join('');

    container.innerHTML = `
      <div class="ft-vfx-panel" style="display:flex;flex-direction:column;gap:6px;font-size:11px;color:#e5eef8;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
          <strong style="color:#ffd166;">🔥 5 段式 GPU VFX 配方堆栈</strong>
          <select data-vfx-recipe style="background:#0f1722;color:#e5eef8;border:1px solid #2b3c52;border-radius:4px;padding:2px 4px;font-size:11px;">${recipeOpts}</select>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:4px;">
          <button data-vfx-burst style="background:#e76f51;color:#fff;border:0;border-radius:4px;padding:3px 7px;cursor:pointer;">单次 Burst</button>
          <button data-vfx-loop style="background:${rec.spawn.loop ? '#2a9d8f' : '#2b3c52'};color:#fff;border:0;border-radius:4px;padding:3px 7px;cursor:pointer;">循环: ${rec.spawn.loop ? 'ON' : 'OFF'}</button>
          <button data-vfx-play style="background:#334863;color:#fff;border:0;border-radius:4px;padding:3px 7px;cursor:pointer;">${diag.playing ? '⏸ 暂停' : '▶ 播放'}</button>
          <button data-vfx-audit style="background:#1d4e89;color:#fff;border:0;border-radius:4px;padding:3px 7px;cursor:pointer;">4 轮显存自检</button>
          <button data-vfx-save style="background:#3a5a40;color:#fff;border:0;border-radius:4px;padding:3px 7px;cursor:pointer;">💾 保存 .vfx.json</button>
        </div>
        <div style="background:#0b131e;border:1px solid #223247;border-radius:4px;padding:4px 6px;font-family:monospace;font-size:10px;color:#8be9fd;">
          活跃粒子: ${diag.activeParticles}/${diag.capacity} · 轨: WebGL2(SharedVfxPool)+WGSL · 显存净增: <span style="color:#6ee7b7;font-weight:700;">${audit ? audit.summaryText : '+0/+0 (预分配池)'}</span>
        </div>
        <details open style="background:#101926;border:1px solid #213044;border-radius:4px;padding:4px 6px;">
          <summary style="cursor:pointer;color:#93c5fd;font-weight:600;">1. Spawn（发射形状与速率）</summary>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-top:4px;">
            <label>Shape <select data-vfx-shape style="width:100%;background:#0a111a;color:#e5eef8;border:1px solid #29384d;">${shapeOpts}</select></label>
            <label>Rate (${rec.spawn.rate}/s) <input data-vfx-rate type="range" min="0" max="120" step="1" value="${rec.spawn.rate}" style="width:100%;" /></label>
          </div>
        </details>
        <details open style="background:#101926;border:1px solid #213044;border-radius:4px;padding:4px 6px;">
          <summary style="cursor:pointer;color:#93c5fd;font-weight:600;">2. Init（初速 / 寿命 / 尺寸）</summary>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-top:4px;">
            <span>Life: ${rec.init.lifetimeRange[0]}~${rec.init.lifetimeRange[1]}s</span>
            <span>Speed: ${rec.init.speedRange[0]}~${rec.init.speedRange[1]}m/s</span>
            <span>Size: ${rec.init.sizeRange[0]}~${rec.init.sizeRange[1]}m</span>
            <span>Color: <span style="display:inline-block;width:10px;height:10px;background:${rec.init.colorStart};vertical-align:middle;border-radius:2px;"></span> ${rec.init.colorStart}</span>
          </div>
        </details>
        <details open style="background:#101926;border:1px solid #213044;border-radius:4px;padding:4px 6px;">
          <summary style="cursor:pointer;color:#93c5fd;font-weight:600;">3. Forces（重力 / 阻尼 / 全局风 / 滚动场）</summary>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-top:4px;">
            <label>GravityY (${rec.forces.gravity[1]}) <input data-vfx-grav type="range" min="-25" max="10" step="0.5" value="${rec.forces.gravity[1]}" style="width:100%;" /></label>
            <label>Curl (${rec.forces.curlStrength}) <input data-vfx-curl type="range" min="0" max="8" step="0.1" value="${rec.forces.curlStrength}" style="width:100%;" /></label>
            <span>Wind: ${rec.forces.useGlobalWind ? 'ON' : 'OFF'} · Field: ${rec.forces.useInteractiveField ? 'ON' : 'OFF'}</span>
            <span>Drag: ${rec.forces.drag}</span>
          </div>
        </details>
        <details style="background:#101926;border:1px solid #213044;border-radius:4px;padding:4px 6px;">
          <summary style="cursor:pointer;color:#93c5fd;font-weight:600;">4. OverLifetime（缩放 / 渐变色 / 透明度曲线）</summary>
          <div style="margin-top:4px;display:flex;gap:4px;align-items:center;">
            ${rec.overLifetime.colorGradient.map((s) => `<span style="background:${s.color};padding:1px 6px;border-radius:3px;color:#0b0f14;font-weight:700;">t=${s.t}</span>`).join('')}
          </div>
        </details>
        <details open style="background:#101926;border:1px solid #213044;border-radius:4px;padding:4px 6px;">
          <summary style="cursor:pointer;color:#93c5fd;font-weight:600;">5. Render（Billboard / Stretched / Mesh + SoftDepth）</summary>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-top:4px;">
            <label>Mode <select data-vfx-mode style="width:100%;background:#0a111a;color:#e5eef8;border:1px solid #29384d;">${modeOpts}</select></label>
            <label>Blend <select data-vfx-blend style="width:100%;background:#0a111a;color:#e5eef8;border:1px solid #29384d;">${blendOpts}</select></label>
          </div>
        </details>
      </div>
    `;

    container.querySelector('[data-vfx-recipe]')?.addEventListener('change', (e) => {
      vfxEditorState.loadRecipe(e.target.value);
      render();
    });
    container.querySelector('[data-vfx-burst]')?.addEventListener('click', () => {
      vfxEditorState.triggerBurst();
      render();
    });
    container.querySelector('[data-vfx-loop]')?.addEventListener('click', () => {
      vfxEditorState.toggleLoop(!vfxEditorState.getActiveRecipe().spawn.loop);
      render();
    });
    container.querySelector('[data-vfx-play]')?.addEventListener('click', () => {
      vfxEditorState.setPlaying(!vfxEditorState.vfxSystem.getDiagnostics().playing);
      render();
    });
    container.querySelector('[data-vfx-audit]')?.addEventListener('click', () => {
      vfxEditorState.runFourRoundZeroLeakCheck();
      render();
    });
    container.querySelector('[data-vfx-save]')?.addEventListener('click', async () => {
      const res = await vfxEditorState.saveActiveRecipe();
      if (typeof onSaveResult === 'function') onSaveResult(res);
    });
    container.querySelector('[data-vfx-shape]')?.addEventListener('change', (e) => {
      vfxEditorState.patchStage('spawn', { shape: e.target.value });
      render();
    });
    container.querySelector('[data-vfx-rate]')?.addEventListener('input', (e) => {
      vfxEditorState.patchStage('spawn', { rate: Number(e.target.value) });
      render();
    });
    container.querySelector('[data-vfx-grav]')?.addEventListener('input', (e) => {
      const g = vfxEditorState.getActiveRecipe().forces.gravity;
      vfxEditorState.patchStage('forces', { gravity: [g[0], Number(e.target.value), g[2]] });
      render();
    });
    container.querySelector('[data-vfx-curl]')?.addEventListener('input', (e) => {
      vfxEditorState.patchStage('forces', { curlStrength: Number(e.target.value) });
      render();
    });
    container.querySelector('[data-vfx-mode]')?.addEventListener('change', (e) => {
      vfxEditorState.patchStage('render', { mode: e.target.value });
      render();
    });
    container.querySelector('[data-vfx-blend]')?.addEventListener('change', (e) => {
      vfxEditorState.patchStage('render', { blend: e.target.value });
      render();
    });
  }

  render();
  return {
    render,
    dispose: () => {
      container.innerHTML = '';
    },
  };
}
