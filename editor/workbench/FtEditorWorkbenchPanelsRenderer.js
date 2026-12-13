// FtEditorWorkbenchPanelsRenderer.js — FTEditor 顶栏/左栏层级树/右栏 Inspector/Story 卡片流面板渲染子模块（L4 开发期专用，正式包 0 KB 剥离）。

import { COLLIDER_TYPES } from '../../world/prefab-assembly/PrefabValidator.js';
import { STORY_RUNNER_STATES } from '../../world/story-runtime/index.js';
import { GIZMO_MODES, GIZMO_SPACES } from '../EditorCameraMath.js';
import { EDITOR_LAYOUT_PRESETS } from '../EditorLayoutManager.js';
import { RIGHT_HAND_PREVIEW_POSES } from '../PrefabStageState.js';
import { renderStoryCardStream, renderStoryInspector, renderStoryLeftPane } from '../StoryEditorPanel.js';

export function makeVec3InputHtml(prefix, label, vec) {
  return `
    <div class="ft-ed-vec3">
      <label>${label}</label>
      <input class="ft-ed-num" type="number" step="0.05" data-vec="${prefix}" data-axis="0" value="${Number(vec[0]).toFixed(2)}" />
      <input class="ft-ed-num" type="number" step="0.05" data-vec="${prefix}" data-axis="1" value="${Number(vec[1]).toFixed(2)}" />
      <input class="ft-ed-num" type="number" step="0.05" data-vec="${prefix}" data-axis="2" value="${Number(vec[2]).toFixed(2)}" />
    </div>
  `;
}

export function createWorkbenchPanelsRenderer(ctx) {
  function renderTopbar() {
    const {
      topbarEl,
      commandStack,
      layoutManager,
      versionLabel,
      customToolbarActions,
      flags,
      viewport,
      storyRunner,
    } = ctx;
    const activeTab = ctx.getActiveTab();
    const lastStoryRunnerSnapshot = ctx.getLastStoryRunnerSnapshot();
    const hist = commandStack.getHistorySummary();
    const isStoryPlaying = lastStoryRunnerSnapshot?.state === STORY_RUNNER_STATES.RUNNING;
    const currentLayoutPreset = layoutManager.getState().preset;
    const isAgentLayout = currentLayoutPreset === EDITOR_LAYOUT_PRESETS.AGENT;
    const customActionButtonsHtml = customToolbarActions
      .map(
        (item, idx) =>
          `<button class="ft-ed-btn ${item.className ? String(item.className) : ''}" data-custom-act="${idx}" title="${String(item.title || item.label || '').replace(/"/g, '&quot;')}">${String(item.label || item.id || `Action ${idx + 1}`)}</button>`
      )
      .join('');

    topbarEl.innerHTML = `
      <span class="ft-ed-brand">FTEditor ${versionLabel}</span>
      <button class="ft-ed-btn ${activeTab === 'scene' ? 'active' : ''}" data-act="tab-scene">Scene</button>
      <button class="ft-ed-btn ${activeTab === 'prefab' ? 'active' : ''}" data-act="tab-prefab">Prefab</button>
      <button class="ft-ed-btn ${activeTab === 'story' ? 'active' : ''}" data-act="tab-story">Story 剧情</button>
      <span class="ft-ed-sep"></span>
      ${
        activeTab === 'story'
          ? `
        <button class="ft-ed-btn green ${isStoryPlaying ? 'active' : ''}" data-act="story-play">▶ 从当前节点试演</button>
        <button class="ft-ed-btn" data-act="story-stop">⏹ 停止试演</button>
        <button class="ft-ed-btn" data-act="story-skip">⏭ 跳过保底提交</button>
        <button class="ft-ed-btn" data-act="focus">F 聚焦舞台</button>
      `
          : `
        <button class="ft-ed-btn ${flags.gizmoMode === GIZMO_MODES.VIEW ? 'active' : ''}" data-act="gizmo-view">Q</button>
        <button class="ft-ed-btn ${flags.gizmoMode === GIZMO_MODES.TRANSLATE ? 'active' : ''}" data-act="gizmo-translate">W 移</button>
        <button class="ft-ed-btn ${flags.gizmoMode === GIZMO_MODES.ROTATE ? 'active' : ''}" data-act="gizmo-rotate">E 旋</button>
        <button class="ft-ed-btn ${flags.gizmoMode === GIZMO_MODES.SCALE ? 'active' : ''}" data-act="gizmo-scale">R 缩</button>
        <button class="ft-ed-btn" data-act="toggle-space">${flags.gizmoSpace === GIZMO_SPACES.WORLD ? 'World' : 'Local'}</button>
        <button class="ft-ed-btn ${flags.snapEnabled ? 'active' : ''}" data-act="toggle-snap">Ctrl吸附</button>
        <span class="ft-ed-sep"></span>
        <button class="ft-ed-btn green ${flags.showColliderOverlay ? 'active' : ''}" data-act="toggle-collider">绿框Collider</button>
        <button class="ft-ed-btn ${flags.showWalkableOverlay ? 'active' : ''}" data-act="toggle-walkable">蓝面Walkable</button>
        <button class="ft-ed-btn" data-act="focus">F 聚焦</button>
      `
      }
      <span class="ft-ed-sep"></span>
      <button class="ft-ed-btn ${isAgentLayout ? 'active' : ''}" data-act="toggle-layout" title="一键切换 Human / Agent(>=80%视口) 双布局">${isAgentLayout ? 'Agent视口' : 'Human布局'}</button>
      ${customActionButtonsHtml}
      <span class="ft-ed-sep"></span>
      <button class="ft-ed-btn" data-act="undo" ${hist.canUndo ? '' : 'disabled'}>撤销(${hist.undoCount})</button>
      <button class="ft-ed-btn" data-act="redo" ${hist.canRedo ? '' : 'disabled'}>重做(${hist.redoCount})</button>
      <button class="ft-ed-btn amber" data-act="save">Ctrl+S 保存</button>
      <button class="ft-ed-btn" data-act="hide" style="margin-left:auto;">隐藏(F1)</button>
    `;

    topbarEl.querySelectorAll('button[data-custom-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.customAct);
        const item = customToolbarActions[idx];
        if (item && typeof item.onClick === 'function') {
          item.onClick({
            workbenchApi: ctx.getMergedEditorProbe(),
            selectedObject: ctx.getSelectedObject(),
            activeTab: ctx.getActiveTab(),
            layoutState: layoutManager.getState(),
          });
        }
      });
    });

    topbarEl.querySelectorAll('button[data-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.act;
        if (act === 'tab-scene') ctx.setTab('scene');
        else if (act === 'tab-prefab') ctx.setTab('prefab');
        else if (act === 'tab-story') ctx.setTab('story');
        else if (act === 'toggle-layout') {
          const next = layoutManager.togglePreset();
          ctx.setToast(`已切换布局预设：${next.preset}（3D视口占比 ${(ctx.getRealViewportMetrics().viewportAreaRatio * 100).toFixed(1)}%）`);
        } else if (act === 'story-play') ctx.startStoryRehearsal();
        else if (act === 'story-stop') ctx.stopStoryRehearsal();
        else if (act === 'story-skip') {
          storyRunner.skip();
          ctx.setLastStoryRunnerSnapshot(storyRunner.getSnapshot());
          renderPanels();
        } else if (act === 'gizmo-view') ctx.setGizmoMode(GIZMO_MODES.VIEW);
        else if (act === 'gizmo-translate') ctx.setGizmoMode(GIZMO_MODES.TRANSLATE);
        else if (act === 'gizmo-rotate') ctx.setGizmoMode(GIZMO_MODES.ROTATE);
        else if (act === 'gizmo-scale') ctx.setGizmoMode(GIZMO_MODES.SCALE);
        else if (act === 'toggle-space') {
          flags.gizmoSpace = flags.gizmoSpace === GIZMO_SPACES.WORLD ? GIZMO_SPACES.LOCAL : GIZMO_SPACES.WORLD;
          renderTopbar();
        } else if (act === 'toggle-snap') {
          flags.snapEnabled = !flags.snapEnabled;
          renderTopbar();
        } else if (act === 'toggle-collider') {
          flags.showColliderOverlay = !flags.showColliderOverlay;
          renderTopbar();
        } else if (act === 'toggle-walkable') {
          flags.showWalkableOverlay = !flags.showWalkableOverlay;
          renderTopbar();
        } else if (act === 'focus') {
          viewport.focusSelected(false);
          ctx.setToast('已 F 键聚焦选中目标');
        } else if (act === 'undo') {
          const lbl = commandStack.undo();
          if (lbl) ctx.setToast(`已撤销：${lbl}`);
          renderPanels();
        } else if (act === 'redo') {
          const lbl = commandStack.redo();
          if (lbl) ctx.setToast(`已重做：${lbl}`);
          renderPanels();
        } else if (act === 'save') {
          ctx.triggerSaveCurrent();
        } else if (act === 'hide') {
          ctx.setVisible(false);
        }
      });
    });
  }

  function renderLeftPane() {
    const { leftEl, storyStage, prefabDefinitions, sceneObjects, viewport } = ctx;
    const activeTab = ctx.getActiveTab();
    if (activeTab === 'story') {
      renderStoryLeftPane({
        container: leftEl,
        storyStage,
        onChanged(msg) {
          if (msg) ctx.setToast(msg);
          renderPanels();
        },
      });
      return;
    }

    if (activeTab === 'prefab') {
      const activePrefabId = ctx.getActivePrefabId();
      leftEl.innerHTML = `
        <div class="ft-ed-panel-header"><span>Prefab 独立库</span><span>${prefabDefinitions.length} 项</span></div>
        <div id="ftEdPrefabList"></div>
      `;
      const listEl = leftEl.querySelector('#ftEdPrefabList');
      prefabDefinitions.forEach((def) => {
        const row = document.createElement('div');
        row.className = `ft-ed-tree-row ${def.id === activePrefabId ? 'selected' : ''}`;
        row.innerHTML = `<span>${def.name}</span><span style="color:#7c899b;font-size:10px;">${def.category}</span>`;
        row.addEventListener('click', () => {
          ctx.setActivePrefabId(def.id);
          viewport.focusSelected(true);
          renderPanels();
        });
        listEl.appendChild(row);
      });
      return;
    }

    const searchQuery = ctx.getSearchQuery();
    const selectedObjectId = ctx.getSelectedObjectId();
    const q = searchQuery.trim().toLowerCase();
    const filtered = sceneObjects.filter(
      (o) => !q || o.name.toLowerCase().includes(q) || o.id.toLowerCase().includes(q) || String(o.category).toLowerCase().includes(q)
    );
    const groups = new Map();
    filtered.forEach((o) => {
      const cat = String(o.category || 'other');
      if (!groups.has(cat)) groups.set(cat, []);
      groups.get(cat).push(o);
    });

    leftEl.innerHTML = `
      <div class="ft-ed-panel-header"><span>Hierarchy 层级树</span><span>${filtered.length}/${sceneObjects.length}</span></div>
      <input class="ft-ed-search" id="ftEdSearchInput" placeholder="搜索名称 / 类别..." value="${searchQuery.replace(/"/g, '&quot;')}" />
      <div id="ftEdTreeBody"></div>
    `;
    const searchInput = leftEl.querySelector('#ftEdSearchInput');
    searchInput.addEventListener('input', (e) => {
      ctx.setSearchQuery(e.target.value);
      renderLeftPane();
    });

    const bodyEl = leftEl.querySelector('#ftEdTreeBody');
    for (const [cat, items] of groups.entries()) {
      const title = document.createElement('div');
      title.className = 'ft-ed-group-title';
      title.textContent = `${cat} (${items.length})`;
      bodyEl.appendChild(title);

      items.forEach((obj) => {
        const row = document.createElement('div');
        row.className = `ft-ed-tree-row ${obj.id === selectedObjectId ? 'selected' : ''}`;
        row.innerHTML = `
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${obj.name}</span>
          <span class="ft-ed-tree-actions">
            <button class="ft-ed-icon-btn ${obj.visible !== false ? 'on' : ''}" data-eye="1" title="显隐">${obj.visible !== false ? '显' : '隐'}</button>
            <button class="ft-ed-icon-btn ${obj.locked ? 'on' : ''}" data-lock="1" title="锁定">${obj.locked ? '锁' : '开'}</button>
          </span>
        `;
        row.addEventListener('click', (e) => {
          if (e.target.dataset.eye) {
            e.stopPropagation();
            obj.visible = obj.visible === false;
            ctx.syncObjectToExternalThree(obj);
            renderLeftPane();
            return;
          }
          if (e.target.dataset.lock) {
            e.stopPropagation();
            obj.locked = !obj.locked;
            renderLeftPane();
            return;
          }
          ctx.setSelectedObjectId(obj.id);
          renderPanels();
        });
        bodyEl.appendChild(row);
      });
    }
  }

  function renderPrefabInspector(rightEl, saveBridge) {
    const stage = ctx.getActivePrefabStage();
    if (!stage) {
      rightEl.innerHTML = '<div class="ft-ed-panel-header"><span>FTInspector (Prefab)</span></div>';
      return;
    }
    const def = stage.getDefinition();
    const preview = stage.getPreviewOptions();
    const valRes = stage.validate();

    rightEl.innerHTML = `
      <div class="ft-ed-panel-header">
        <span>FTInspector · Prefab 舞台</span>
        <span class="${valRes.valid ? 'ft-ed-badge-ok' : 'ft-ed-badge-err'}">${valRes.valid ? 'Validator PASS' : 'Validator ERR'}</span>
      </div>
      <div class="ft-ed-section">
        <div class="ft-ed-section-title">
          <span>Visual Transform（任意朝向零锁定）</span>
          <button class="ft-ed-btn" data-act="reset-prefab-trs">Reset</button>
        </div>
        ${makeVec3InputHtml('p_off', 'Offset m', def.visual.offset)}
        ${makeVec3InputHtml('p_rot', 'Rot °', def.visual.rotationDeg)}
        ${makeVec3InputHtml('p_scl', 'Scale', def.visual.scale)}
      </div>
      <div class="ft-ed-section">
        <div class="ft-ed-section-title"><span>主角右手实时试握预览</span></div>
        <div class="ft-ed-row">
          <label><input type="checkbox" id="chkRightHand" ${preview.showRightHandPreview ? 'checked' : ''} /> 挂载原点右手参考模型</label>
        </div>
        <div class="ft-ed-row" style="justify-content:flex-start;gap:5px;">
          <button class="ft-ed-btn ${preview.rightHandPose === RIGHT_HAND_PREVIEW_POSES.IDLE ? 'active' : ''}" data-pose="idle">Idle 待机</button>
          <button class="ft-ed-btn ${preview.rightHandPose === RIGHT_HAND_PREVIEW_POSES.ATTACK ? 'active' : ''}" data-pose="attack">Attack 挥砍</button>
          <button class="ft-ed-btn ${preview.rightHandPose === RIGHT_HAND_PREVIEW_POSES.ROLL ? 'active' : ''}" data-pose="roll">Roll 翻滚</button>
        </div>
        <div class="ft-ed-row" style="margin-top:6px;">
          <label><input type="checkbox" id="chkFallbackOverlay" ${preview.showFallbackOverlay ? 'checked' : ''} /> 商资/无商资程序化回退叠层对比</label>
        </div>
        <div class="ft-ed-row">
          <label><input type="checkbox" id="chkPrefabCollider" ${preview.showColliderWireframes ? 'checked' : ''} /> 显示绿色 Collider 线框</label>
        </div>
      </div>
      <div class="ft-ed-section">
        <div class="ft-ed-section-title">
          <span>Colliders (${def.colliders.length})</span>
          <button class="ft-ed-btn" data-act="add-prefab-box">+ Box</button>
        </div>
        ${def.colliders
          .map(
            (c, idx) => `
          <div class="ft-ed-collider-card">
            <div class="ft-ed-row">
              <strong style="color:#6ee7b7;">#${idx} ${c.type}</strong>
              <button class="ft-ed-icon-btn" data-del-pcol="${idx}">删</button>
            </div>
            <div style="font-size:10px;color:#94a3b8;">offset: [${(c.offset || [0, 0, 0]).join(', ')}] · size: [${(c.size || [c.radius || 0.5]).join(', ')}]</div>
          </div>
        `
          )
          .join('')}
      </div>
      <div class="ft-ed-section">
        <div class="ft-ed-section-title"><span>JSON 单一真源写回</span></div>
        <div class="ft-ed-row" style="justify-content:flex-start;gap:6px;">
          <button class="ft-ed-btn amber" data-act="save-prefab">Ctrl+S 保存</button>
          <button class="ft-ed-btn" data-act="copy-prefab-json">复制 JSON</button>
          <button class="ft-ed-btn" data-act="export-prefab-json">导出文件</button>
        </div>
      </div>
    `;

    rightEl.querySelectorAll('input[data-vec]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const vecKey = inp.dataset.vec;
        const axis = Number(inp.dataset.axis);
        const val = Number(inp.value);
        if (!Number.isFinite(val)) return;
        const cur = stage.getDefinition().visual;
        if (vecKey === 'p_off') {
          const next = [...cur.offset];
          next[axis] = val;
          stage.setVisualTransform({ offset: next });
        } else if (vecKey === 'p_rot') {
          const next = [...cur.rotationDeg];
          next[axis] = val;
          stage.setVisualTransform({ rotationDeg: next });
        } else if (vecKey === 'p_scl') {
          const next = [...cur.scale];
          next[axis] = val;
          stage.setVisualTransform({ scale: next });
        }
        ctx.setToast(`已更新 Prefab ${def.id} 自由变换`);
        renderInspector();
      });
    });

    rightEl.querySelector('[data-act="reset-prefab-trs"]')?.addEventListener('click', () => {
      stage.setVisualTransform({ offset: [0, 0, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1] });
      renderInspector();
    });
    rightEl.querySelector('#chkRightHand')?.addEventListener('change', (e) => {
      stage.setPreviewOptions({ showRightHandPreview: e.target.checked });
      renderInspector();
    });
    rightEl.querySelectorAll('button[data-pose]').forEach((b) => {
      b.addEventListener('click', () => {
        stage.setPreviewOptions({ showRightHandPreview: true, rightHandPose: b.dataset.pose });
        ctx.setToast(`右手试握姿态切换为 ${b.dataset.pose}`);
        renderInspector();
      });
    });
    rightEl.querySelector('#chkFallbackOverlay')?.addEventListener('change', (e) => {
      stage.setPreviewOptions({ showFallbackOverlay: e.target.checked });
      renderInspector();
    });
    rightEl.querySelector('#chkPrefabCollider')?.addEventListener('change', (e) => {
      stage.setPreviewOptions({ showColliderWireframes: e.target.checked });
    });
    rightEl.querySelector('[data-act="add-prefab-box"]')?.addEventListener('click', () => {
      stage.addCollider({ type: COLLIDER_TYPES.BOX, offset: [0, 0.3, 0], size: [0.3, 0.3, 0.3] });
      renderInspector();
    });
    rightEl.querySelectorAll('button[data-del-pcol]').forEach((b) => {
      b.addEventListener('click', () => {
        stage.removeCollider(Number(b.dataset.delPcol));
        renderInspector();
      });
    });
    rightEl.querySelector('[data-act="save-prefab"]')?.addEventListener('click', () => ctx.triggerSaveCurrent());
    rightEl.querySelector('[data-act="copy-prefab-json"]')?.addEventListener('click', async () => {
      const res = await saveBridge.copyJsonToClipboard(stage.serializeToJson(true));
      ctx.setToast(res.copied ? 'Prefab JSON 已复制到剪贴板' : '剪贴板受限，请点导出文件');
    });
    rightEl.querySelector('[data-act="export-prefab-json"]')?.addEventListener('click', () => {
      saveBridge.downloadJsonFile(`${def.id}.prefab.json`, stage.serializeToJson(true));
      ctx.setToast(`已触发导出 ${def.id}.prefab.json`);
    });
  }

  function renderInspector() {
    const { rightEl, storyStage, saveBridge } = ctx;
    const activeTab = ctx.getActiveTab();
    if (activeTab === 'story') {
      renderStoryInspector({
        container: rightEl,
        storyStage,
        pickModeActive: ctx.getStoryPickModeActive(),
        onTogglePickMode() {
          const next = !ctx.getStoryPickModeActive();
          ctx.setStoryPickModeActive(next);
          ctx.setToast(next ? '📍 场景拾点已激活：请在 3D 视口地面点击目标坐标' : '已取消场景拾点');
          renderPanels();
        },
        onSaveStory: () => ctx.triggerSaveCurrent(),
        onCopyJson: async () => {
          const res = await saveBridge.copyJsonToClipboard(storyStage.serializeActiveStoryJson(true));
          ctx.setToast(res.copied ? 'Story JSON 已复制到剪贴板' : '剪贴板受限，请点导出文件');
        },
        onExportJson: () => {
          const st = storyStage.getActiveStory();
          saveBridge.downloadJsonFile(`${st?.id || 'story'}.story.json`, storyStage.serializeActiveStoryJson(true));
          ctx.setToast(`已导出 ${st?.id || 'story'}.story.json`);
        },
        onChanged(msg) {
          if (msg) ctx.setToast(msg);
          renderPanels();
        },
      });
      return;
    }

    if (activeTab === 'prefab') {
      renderPrefabInspector(rightEl, saveBridge);
      return;
    }

    const obj = ctx.getSelectedObject();
    if (!obj) {
      rightEl.innerHTML = `
        <div class="ft-ed-panel-header"><span>FTInspector</span></div>
        <div class="ft-ed-section" style="color:#94a3b8;">左键点选场景物体或在左侧 Hierarchy 选择对象以检查属性。</div>
      `;
      return;
    }

    const mat = obj.material || { baseColorHex: '#778899', roughness: 0.7, metalness: 0.2, doubleSided: false };
    rightEl.innerHTML = `
      <div class="ft-ed-panel-header">
        <span>FTInspector · ${obj.name}</span>
        <span style="color:#94a3b8;font-size:10px;">${obj.category}</span>
      </div>
      <div class="ft-ed-section">
        <div class="ft-ed-section-title">
          <span>Transform</span>
          <button class="ft-ed-btn" data-act="reset-trs">Reset</button>
        </div>
        ${makeVec3InputHtml('s_pos', 'Pos m', obj.transform.position)}
        ${makeVec3InputHtml('s_rot', 'Rot °', obj.transform.rotationDeg)}
        ${makeVec3InputHtml('s_scl', 'Scale', obj.transform.scale)}
      </div>
      <div class="ft-ed-section">
        <div class="ft-ed-section-title"><span>Material PBR</span></div>
        <div class="ft-ed-row">
          <span>Roughness</span>
          <input class="ft-ed-num" style="width:90px;" type="number" step="0.05" min="0" max="1" id="inpRough" value="${mat.roughness}" />
        </div>
        <div class="ft-ed-row">
          <span>Metalness</span>
          <input class="ft-ed-num" style="width:90px;" type="number" step="0.05" min="0" max="1" id="inpMetal" value="${mat.metalness}" />
        </div>
        <div class="ft-ed-row">
          <label><input type="checkbox" id="chkDoubleSide" ${mat.doubleSided ? 'checked' : ''} /> DoubleSided 双面防破面</label>
        </div>
      </div>
      ${
        obj.light
          ? `
        <div class="ft-ed-section">
          <div class="ft-ed-section-title"><span>Light 参数</span></div>
          <div class="ft-ed-row">
            <span>Intensity</span>
            <input class="ft-ed-num" style="width:90px;" type="number" step="0.1" min="0" max="20" id="inpLightInt" value="${obj.light.intensity}" />
          </div>
          <div class="ft-ed-row">
            <span>Range (m)</span>
            <input class="ft-ed-num" style="width:90px;" type="number" step="1" min="1" max="200" id="inpLightRange" value="${obj.light.range}" />
          </div>
        </div>
      `
          : ''
      }
      <div class="ft-ed-section">
        <div class="ft-ed-section-title">
          <span>Colliders & Walkable (${(obj.colliders || []).length})</span>
          <button class="ft-ed-btn green" data-act="add-scene-box">+ 绿框 Box</button>
        </div>
        ${(obj.colliders || [])
          .map(
            (c, idx) => `
          <div class="ft-ed-collider-card">
            <div class="ft-ed-row">
              <strong style="color:${c.type === COLLIDER_TYPES.WALKABLE_PLATFORM ? '#38bdf8' : '#6ee7b7'};">#${idx} ${c.type}</strong>
              <button class="ft-ed-icon-btn" data-del-scol="${idx}">删</button>
            </div>
            ${
              c.size
                ? `
              <div class="ft-ed-vec3">
                <label>Size</label>
                <input class="ft-ed-num" type="number" step="0.1" data-scol="${idx}" data-saxis="0" value="${c.size[0]}" />
                <input class="ft-ed-num" type="number" step="0.1" data-scol="${idx}" data-saxis="1" value="${c.size[1]}" />
                <input class="ft-ed-num" type="number" step="0.1" data-scol="${idx}" data-saxis="2" value="${c.size[2]}" />
              </div>
            `
                : `<div style="font-size:10px;color:#94a3b8;">radius=${c.radius}m · height=${c.height}m</div>`
            }
          </div>
        `
          )
          .join('')}
      </div>
    `;

    rightEl.querySelectorAll('input[data-vec]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const vecKey = inp.dataset.vec;
        const axis = Number(inp.dataset.axis);
        const val = Number(inp.value);
        if (!Number.isFinite(val)) return;
        const next = structuredClone(obj.transform);
        if (vecKey === 's_pos') next.position[axis] = val;
        else if (vecKey === 's_rot') next.rotationDeg[axis] = val;
        else if (vecKey === 's_scl') next.scale[axis] = Math.abs(val) < 0.01 ? 0.01 : val;
        ctx.applyObjectTransformWithUndo(obj, next, `Edit ${obj.name}`);
      });
    });

    rightEl.querySelector('[data-act="reset-trs"]')?.addEventListener('click', () => {
      ctx.applyObjectTransformWithUndo(
        obj,
        { position: [0, 0, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1] },
        `Reset ${obj.name}`
      );
    });
    rightEl.querySelector('#inpRough')?.addEventListener('change', (e) => {
      obj.material.roughness = Math.min(1, Math.max(0, Number(e.target.value) || 0));
      ctx.syncObjectToExternalThree(obj);
    });
    rightEl.querySelector('#inpMetal')?.addEventListener('change', (e) => {
      obj.material.metalness = Math.min(1, Math.max(0, Number(e.target.value) || 0));
      ctx.syncObjectToExternalThree(obj);
    });
    rightEl.querySelector('#chkDoubleSide')?.addEventListener('change', (e) => {
      obj.material.doubleSided = e.target.checked;
      ctx.syncObjectToExternalThree(obj);
    });
    rightEl.querySelector('#inpLightInt')?.addEventListener('change', (e) => {
      if (obj.light) obj.light.intensity = Math.max(0, Number(e.target.value) || 0);
    });
    rightEl.querySelector('#inpLightRange')?.addEventListener('change', (e) => {
      if (obj.light) obj.light.range = Math.max(1, Number(e.target.value) || 1);
    });
    rightEl.querySelector('[data-act="add-scene-box"]')?.addEventListener('click', () => {
      obj.colliders = obj.colliders || [];
      obj.colliders.push({ type: COLLIDER_TYPES.BOX, offset: [0, 0.5, 0], size: [1.0, 1.0, 1.0] });
      renderInspector();
    });
    rightEl.querySelectorAll('button[data-del-scol]').forEach((b) => {
      b.addEventListener('click', () => {
        obj.colliders.splice(Number(b.dataset.delScol), 1);
        renderInspector();
      });
    });
    rightEl.querySelectorAll('input[data-scol]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const idx = Number(inp.dataset.scol);
        const axis = Number(inp.dataset.saxis);
        const val = Math.max(0.05, Number(inp.value) || 0.1);
        if (obj.colliders[idx]?.size) {
          obj.colliders[idx].size[axis] = val;
        }
      });
    });
  }

  function renderStoryStreamAndSubtitle() {
    const { storyStreamEl, subtitleEl, storyStage } = ctx;
    const isStoryTab = ctx.getActiveTab() === 'story';
    const lastStoryRunnerSnapshot = ctx.getLastStoryRunnerSnapshot();
    storyStreamEl.classList.toggle('show', isStoryTab);
    if (isStoryTab) {
      renderStoryCardStream({
        container: storyStreamEl,
        storyStage,
        runnerSnapshot: lastStoryRunnerSnapshot,
        onChanged(msg) {
          if (msg) ctx.setToast(msg);
          renderPanels();
        },
        onPlayFromStep(idx) {
          ctx.startStoryRehearsal(idx);
        },
      });
    }

    const activeDlgs = isStoryTab ? lastStoryRunnerSnapshot?.activeDialogues || [] : [];
    if (activeDlgs.length > 0) {
      const dlg = activeDlgs[activeDlgs.length - 1];
      subtitleEl.innerHTML = `<strong style="color:#facc15;">${dlg.speaker || dlg.actor || '旁白'}：</strong>${dlg.text}`;
      subtitleEl.classList.add('show');
    } else {
      subtitleEl.classList.remove('show');
    }
  }

  function renderPanels() {
    const { vpBadgeEl, toastEl, flags } = ctx;
    const activeTab = ctx.getActiveTab();
    vpBadgeEl.textContent =
      activeTab === 'prefab'
        ? 'Prefab 舞台 · 1m 网格 · Three.js +X红/+Y绿/-Z蓝前（自由朝向零锁定）'
        : activeTab === 'story'
          ? ctx.getStoryPickModeActive()
            ? '📍 场景拾点模式：点击 3D 地面自动填入 [x, 0, z]'
            : 'Story 试演舞台 · B04 诊所 / 东村口障碍墙 · 绿线=ai-kit A* 绕墙路径'
          : `Scene 视图 · ${flags.gizmoMode.toUpperCase()} (${flags.gizmoSpace}) · 绿框=${flags.showColliderOverlay ? '开' : '关'}`;
    renderTopbar();
    renderLeftPane();
    renderInspector();
    renderStoryStreamAndSubtitle();
    toastEl.textContent = ctx.getStatusToast();
  }

  return {
    renderTopbar,
    renderLeftPane,
    renderInspector,
    renderStoryStreamAndSubtitle,
    renderPanels,
  };
}
