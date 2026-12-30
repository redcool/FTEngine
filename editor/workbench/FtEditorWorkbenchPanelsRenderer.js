// FtEditorWorkbenchPanelsRenderer.js — FTEditor 顶栏/左栏层级树/右栏 Inspector/Story 卡片流面板渲染子模块（L4 开发期专用，正式包 0 KB 剥离）。

import { COLLIDER_TYPES } from '../../world/prefab-assembly/PrefabValidator.js';
import { STORY_RUNNER_STATES } from '../../world/story-runtime/index.js';
import { GIZMO_MODES, GIZMO_SPACES } from '../EditorCameraMath.js';
import { EDITOR_LAYOUT_PRESETS } from '../EditorLayoutManager.js';
import { RIGHT_HAND_PREVIEW_POSES } from '../PrefabStageState.js';
import { renderStoryCardStream, renderStoryInspector, renderStoryLeftPane } from '../StoryEditorPanel.js';
import { clearDomChildren, createDomEl } from '../ui-core/FtSafeDom.js';

export function makeVec3InputHtml(prefix, label, vec) {
  return `<div class="ft-ed-vec3"><label>${label}</label>${[0, 1, 2].map((ax) => `<input class="ft-ed-num" type="number" step="0.05" data-vec="${prefix}" data-axis="${ax}" value="${Number(vec[ax]).toFixed(2)}" />`).join('')}</div>`;
}

function getDoc(node) {
  return node?.ownerDocument || (typeof document !== 'undefined' ? document : null);
}

function mkH(node) {
  const doc = getDoc(node);
  return (tag, attrs, ...ch) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...ch);
}

function setDom(node, ...children) {
  clearDomChildren(node);
  const append = (c) => {
    if (!c) return;
    if (Array.isArray(c)) { for (const x of c) append(x); return; }
    node.appendChild(c);
  };
  for (const ch of children) append(ch);
}

function createVec3InputEl(h, prefix, label, vec, onAxisChange) {
  return h('div', { className: 'ft-ed-vec3' },
    h('label', null, label),
    [0, 1, 2].map((axis) => h('input', {
      className: 'ft-ed-num', type: 'number', step: '0.05',
      'data-vec': prefix, 'data-axis': axis, dataset: { vec: prefix, axis },
      value: Number(vec[axis]).toFixed(2),
      onChange: (e) => {
        const val = Number(e.target.value);
        if (Number.isFinite(val)) onAxisChange(prefix, axis, val);
      },
    }))
  );
}

export function createWorkbenchPanelsRenderer(ctx) {
  function renderTopbar() {
    const {
      topbarEl, commandStack, layoutManager, versionLabel,
      customToolbarActions, flags, viewport, storyRunner,
    } = ctx;
    const h = mkH(topbarEl);
    const activeTab = ctx.getActiveTab();
    const lastStoryRunnerSnapshot = ctx.getLastStoryRunnerSnapshot();
    const hist = commandStack.getHistorySummary();
    const isStoryPlaying = lastStoryRunnerSnapshot?.state === STORY_RUNNER_STATES.RUNNING;
    const isAgentLayout = layoutManager.getState().preset === EDITOR_LAYOUT_PRESETS.AGENT;

    const handleAct = (act) => {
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
      } else if (act === 'toggle-snap') { flags.snapEnabled = !flags.snapEnabled; renderTopbar(); }
      else if (act === 'toggle-collider') { flags.showColliderOverlay = !flags.showColliderOverlay; renderTopbar(); }
      else if (act === 'toggle-walkable') { flags.showWalkableOverlay = !flags.showWalkableOverlay; renderTopbar(); }
      else if (act === 'focus') { viewport.focusSelected(false); ctx.setToast('已 F 键聚焦选中目标'); }
      else if (act === 'undo') { const lbl = commandStack.undo(); if (lbl) ctx.setToast(`已撤销：${lbl}`); renderPanels(); }
      else if (act === 'redo') { const lbl = commandStack.redo(); if (lbl) ctx.setToast(`已重做：${lbl}`); renderPanels(); }
      else if (act === 'save') ctx.triggerSaveCurrent();
      else if (act === 'hide') ctx.setVisible(false);
    };

    const actBtn = (act, label, extraCls = '', extraAttrs = null) => h('button', {
      className: `ft-ed-btn${extraCls ? ` ${extraCls}` : ''}`,
      'data-act': act, dataset: { act }, ...(extraAttrs || {}),
      onClick: () => handleAct(act),
    }, label);
    const sep = () => h('span', { className: 'ft-ed-sep' });

    const modeButtons = activeTab === 'story'
      ? [
        actBtn('story-play', '▶ 从当前节点试演', `green${isStoryPlaying ? ' active' : ''}`),
        actBtn('story-stop', '⏹ 停止试演'),
        actBtn('story-skip', '⏭ 跳过保底提交'),
        actBtn('focus', 'F 聚焦舞台'),
      ]
      : [
        actBtn('gizmo-view', 'Q', flags.gizmoMode === GIZMO_MODES.VIEW ? 'active' : ''),
        actBtn('gizmo-translate', 'W 移', flags.gizmoMode === GIZMO_MODES.TRANSLATE ? 'active' : ''),
        actBtn('gizmo-rotate', 'E 旋', flags.gizmoMode === GIZMO_MODES.ROTATE ? 'active' : ''),
        actBtn('gizmo-scale', 'R 缩', flags.gizmoMode === GIZMO_MODES.SCALE ? 'active' : ''),
        actBtn('toggle-space', flags.gizmoSpace === GIZMO_SPACES.WORLD ? 'World' : 'Local'),
        actBtn('toggle-snap', 'Ctrl吸附', flags.snapEnabled ? 'active' : ''),
        sep(),
        actBtn('toggle-collider', '绿框Collider', `green${flags.showColliderOverlay ? ' active' : ''}`),
        actBtn('toggle-walkable', '蓝面Walkable', flags.showWalkableOverlay ? 'active' : ''),
        actBtn('focus', 'F 聚焦'),
      ];

    const customBtns = customToolbarActions.map((item, idx) => h('button', {
      className: `ft-ed-btn ${item.className ? String(item.className) : ''}`.trim(),
      'data-custom-act': idx, dataset: { customAct: idx },
      title: String(item.title || item.label || ''),
      onClick: () => {
        if (typeof item.onClick === 'function') {
          item.onClick({
            workbenchApi: ctx.getMergedEditorProbe(),
            selectedObject: ctx.getSelectedObject(),
            activeTab: ctx.getActiveTab(),
            layoutState: layoutManager.getState(),
          });
        }
      },
    }, String(item.label || item.id || `Action ${idx + 1}`)));

    setDom(topbarEl,
      h('span', { className: 'ft-ed-brand' }, `FTEditor ${versionLabel}`),
      actBtn('tab-scene', 'Scene', activeTab === 'scene' ? 'active' : ''),
      actBtn('tab-prefab', 'Prefab', activeTab === 'prefab' ? 'active' : ''),
      actBtn('tab-story', 'Story 剧情', activeTab === 'story' ? 'active' : ''),
      sep(),
      modeButtons,
      sep(),
      actBtn('toggle-layout', isAgentLayout ? 'Agent视口' : 'Human布局', isAgentLayout ? 'active' : '', { title: '一键切换 Human / Agent(>=80%视口) 双布局' }),
      customBtns,
      sep(),
      actBtn('undo', `撤销(${hist.undoCount})`, '', { disabled: !hist.canUndo }),
      actBtn('redo', `重做(${hist.redoCount})`, '', { disabled: !hist.canRedo }),
      actBtn('save', 'Ctrl+S 保存', 'amber'),
      actBtn('hide', '隐藏(F1)', '', { style: 'margin-left:auto;' })
    );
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

    const h = mkH(leftEl);
    if (activeTab === 'prefab') {
      const activePrefabId = ctx.getActivePrefabId();
      setDom(leftEl,
        h('div', { className: 'ft-ed-panel-header' }, h('span', null, 'Prefab 独立库'), h('span', null, `${prefabDefinitions.length} 项`)),
        h('div', { id: 'ftEdPrefabList' }, prefabDefinitions.map((def) => h('div', {
          className: `ft-ed-tree-row ${def.id === activePrefabId ? 'selected' : ''}`,
          onClick: () => { ctx.setActivePrefabId(def.id); viewport.focusSelected(true); renderPanels(); },
        }, h('span', null, def.name), h('span', { style: 'color:#7c899b;font-size:10px;' }, def.category))))
      );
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

    const treeNodes = [];
    for (const [cat, items] of groups.entries()) {
      treeNodes.push(h('div', { className: 'ft-ed-group-title' }, `${cat} (${items.length})`));
      items.forEach((obj) => {
        treeNodes.push(h('div', {
          className: `ft-ed-tree-row ${obj.id === selectedObjectId ? 'selected' : ''}`,
          onClick: () => { ctx.setSelectedObjectId(obj.id); renderPanels(); },
        },
        h('span', { style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' }, obj.name),
        h('span', { className: 'ft-ed-tree-actions' },
          h('button', {
            className: `ft-ed-icon-btn ${obj.visible !== false ? 'on' : ''}`,
            'data-eye': '1', dataset: { eye: '1' }, title: '显隐',
            onClick: (e) => { e.stopPropagation(); obj.visible = obj.visible === false; ctx.syncObjectToExternalThree(obj); renderLeftPane(); },
          }, obj.visible !== false ? '显' : '隐'),
          h('button', {
            className: `ft-ed-icon-btn ${obj.locked ? 'on' : ''}`,
            'data-lock': '1', dataset: { lock: '1' }, title: '锁定',
            onClick: (e) => { e.stopPropagation(); obj.locked = !obj.locked; renderLeftPane(); },
          }, obj.locked ? '锁' : '开')
        )));
      });
    }

    setDom(leftEl,
      h('div', { className: 'ft-ed-panel-header' }, h('span', null, 'Hierarchy 层级树'), h('span', null, `${filtered.length}/${sceneObjects.length}`)),
      h('input', {
        className: 'ft-ed-search', id: 'ftEdSearchInput', placeholder: '搜索名称 / 类别...', value: searchQuery,
        onInput: (e) => { ctx.setSearchQuery(e.target.value); renderLeftPane(); },
      }),
      h('div', { id: 'ftEdTreeBody' }, treeNodes)
    );
  }

  function renderPrefabInspector(rightEl, saveBridge) {
    const h = mkH(rightEl);
    const stage = ctx.getActivePrefabStage();
    if (!stage) {
      setDom(rightEl, h('div', { className: 'ft-ed-panel-header' }, h('span', null, 'FTInspector (Prefab)')));
      return;
    }
    const def = stage.getDefinition();
    const preview = stage.getPreviewOptions();
    const valRes = stage.validate();

    const onPrefabVecChange = (vecKey, axis, val) => {
      const cur = stage.getDefinition().visual;
      if (vecKey === 'p_off') { const next = [...cur.offset]; next[axis] = val; stage.setVisualTransform({ offset: next }); }
      else if (vecKey === 'p_rot') { const next = [...cur.rotationDeg]; next[axis] = val; stage.setVisualTransform({ rotationDeg: next }); }
      else if (vecKey === 'p_scl') { const next = [...cur.scale]; next[axis] = val; stage.setVisualTransform({ scale: next }); }
      ctx.setToast(`已更新 Prefab ${def.id} 自由变换`);
      renderInspector();
    };

    const poseBtn = (pose, label) => h('button', {
      className: `ft-ed-btn ${preview.rightHandPose === pose ? 'active' : ''}`,
      'data-pose': pose, dataset: { pose },
      onClick: () => {
        stage.setPreviewOptions({ showRightHandPreview: true, rightHandPose: pose });
        ctx.setToast(`右手试握姿态切换为 ${pose}`);
        renderInspector();
      },
    }, label);

    setDom(rightEl,
      h('div', { className: 'ft-ed-panel-header' },
        h('span', null, 'FTInspector · Prefab 舞台'),
        h('span', { className: valRes.valid ? 'ft-ed-badge-ok' : 'ft-ed-badge-err' }, valRes.valid ? 'Validator PASS' : 'Validator ERR')
      ),
      h('div', { className: 'ft-ed-section' },
        h('div', { className: 'ft-ed-section-title' },
          h('span', null, 'Visual Transform（任意朝向零锁定）'),
          h('button', { className: 'ft-ed-btn', 'data-act': 'reset-prefab-trs', onClick: () => { stage.setVisualTransform({ offset: [0, 0, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1] }); renderInspector(); } }, 'Reset')
        ),
        createVec3InputEl(h, 'p_off', 'Offset m', def.visual.offset, onPrefabVecChange),
        createVec3InputEl(h, 'p_rot', 'Rot °', def.visual.rotationDeg, onPrefabVecChange),
        createVec3InputEl(h, 'p_scl', 'Scale', def.visual.scale, onPrefabVecChange)
      ),
      h('div', { className: 'ft-ed-section' },
        h('div', { className: 'ft-ed-section-title' }, h('span', null, '主角右手实时试握预览')),
        h('div', { className: 'ft-ed-row' }, h('label', null, h('input', { type: 'checkbox', id: 'chkRightHand', checked: Boolean(preview.showRightHandPreview), onChange: (e) => { stage.setPreviewOptions({ showRightHandPreview: e.target.checked }); renderInspector(); } }), ' 挂载原点右手参考模型')),
        h('div', { className: 'ft-ed-row', style: 'justify-content:flex-start;gap:5px;' },
          poseBtn(RIGHT_HAND_PREVIEW_POSES.IDLE, 'Idle 待机'),
          poseBtn(RIGHT_HAND_PREVIEW_POSES.ATTACK, 'Attack 挥砍'),
          poseBtn(RIGHT_HAND_PREVIEW_POSES.ROLL, 'Roll 翻滚')
        ),
        h('div', { className: 'ft-ed-row', style: 'margin-top:6px;' }, h('label', null, h('input', { type: 'checkbox', id: 'chkFallbackOverlay', checked: Boolean(preview.showFallbackOverlay), onChange: (e) => { stage.setPreviewOptions({ showFallbackOverlay: e.target.checked }); renderInspector(); } }), ' 商资/无商资程序化回退叠层对比')),
        h('div', { className: 'ft-ed-row' }, h('label', null, h('input', { type: 'checkbox', id: 'chkPrefabCollider', checked: Boolean(preview.showColliderWireframes), onChange: (e) => { stage.setPreviewOptions({ showColliderWireframes: e.target.checked }); } }), ' 显示绿色 Collider 线框'))
      ),
      h('div', { className: 'ft-ed-section' },
        h('div', { className: 'ft-ed-section-title' },
          h('span', null, `Colliders (${def.colliders.length})`),
          h('button', { className: 'ft-ed-btn', 'data-act': 'add-prefab-box', onClick: () => { stage.addCollider({ type: COLLIDER_TYPES.BOX, offset: [0, 0.3, 0], size: [0.3, 0.3, 0.3] }); renderInspector(); } }, '+ Box')
        ),
        def.colliders.map((c, idx) => h('div', { className: 'ft-ed-collider-card' },
          h('div', { className: 'ft-ed-row' },
            h('strong', { style: 'color:#6ee7b7;' }, `#${idx} ${c.type}`),
            h('button', { className: 'ft-ed-icon-btn', 'data-del-pcol': idx, dataset: { delPcol: idx }, onClick: () => { stage.removeCollider(idx); renderInspector(); } }, '删')
          ),
          h('div', { style: 'font-size:10px;color:#94a3b8;' }, `offset: [${(c.offset || [0, 0, 0]).join(', ')}] · size: [${(c.size || [c.radius || 0.5]).join(', ')}]`)
        ))
      ),
      h('div', { className: 'ft-ed-section' },
        h('div', { className: 'ft-ed-section-title' }, h('span', null, 'JSON 单一真源写回')),
        h('div', { className: 'ft-ed-row', style: 'justify-content:flex-start;gap:6px;' },
          h('button', { className: 'ft-ed-btn amber', 'data-act': 'save-prefab', onClick: () => ctx.triggerSaveCurrent() }, 'Ctrl+S 保存'),
          h('button', { className: 'ft-ed-btn', 'data-act': 'copy-prefab-json', onClick: async () => { const res = await saveBridge.copyJsonToClipboard(stage.serializeToJson(true)); ctx.setToast(res.copied ? 'Prefab JSON 已复制到剪贴板' : '剪贴板受限，请点导出文件'); } }, '复制 JSON'),
          h('button', { className: 'ft-ed-btn', 'data-act': 'export-prefab-json', onClick: () => { saveBridge.downloadJsonFile(`${def.id}.prefab.json`, stage.serializeToJson(true)); ctx.setToast(`已触发导出 ${def.id}.prefab.json`); } }, '导出文件')
        )
      )
    );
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

    const h = mkH(rightEl);
    const obj = ctx.getSelectedObject();
    if (!obj) {
      setDom(rightEl,
        h('div', { className: 'ft-ed-panel-header' }, h('span', null, 'FTInspector')),
        h('div', { className: 'ft-ed-section', style: 'color:#94a3b8;' }, '左键点选场景物体或在左侧 Hierarchy 选择对象以检查属性。')
      );
      return;
    }

    const mat = obj.material || { baseColorHex: '#778899', roughness: 0.7, metalness: 0.2, doubleSided: false };
    const onSceneVecChange = (vecKey, axis, val) => {
      const next = structuredClone(obj.transform);
      if (vecKey === 's_pos') next.position[axis] = val;
      else if (vecKey === 's_rot') next.rotationDeg[axis] = val;
      else if (vecKey === 's_scl') next.scale[axis] = Math.abs(val) < 0.01 ? 0.01 : val;
      ctx.applyObjectTransformWithUndo(obj, next, `Edit ${obj.name}`);
    };
    const numRow = (label, id, step, min, max, value, onChange) => h('div', { className: 'ft-ed-row' },
      h('span', null, label),
      h('input', { className: 'ft-ed-num', style: 'width:90px;', type: 'number', step, min, max, id, value, onChange })
    );

    setDom(rightEl,
      h('div', { className: 'ft-ed-panel-header' },
        h('span', null, `FTInspector · ${obj.name}`),
        h('span', { style: 'color:#94a3b8;font-size:10px;' }, obj.category)
      ),
      h('div', { className: 'ft-ed-section' },
        h('div', { className: 'ft-ed-section-title' },
          h('span', null, 'Transform'),
          h('button', { className: 'ft-ed-btn', 'data-act': 'reset-trs', onClick: () => ctx.applyObjectTransformWithUndo(obj, { position: [0, 0, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1] }, `Reset ${obj.name}`) }, 'Reset')
        ),
        createVec3InputEl(h, 's_pos', 'Pos m', obj.transform.position, onSceneVecChange),
        createVec3InputEl(h, 's_rot', 'Rot °', obj.transform.rotationDeg, onSceneVecChange),
        createVec3InputEl(h, 's_scl', 'Scale', obj.transform.scale, onSceneVecChange)
      ),
      h('div', { className: 'ft-ed-section' },
        h('div', { className: 'ft-ed-section-title' }, h('span', null, 'Material PBR')),
        numRow('Roughness', 'inpRough', '0.05', '0', '1', mat.roughness, (e) => { obj.material.roughness = Math.min(1, Math.max(0, Number(e.target.value) || 0)); ctx.syncObjectToExternalThree(obj); }),
        numRow('Metalness', 'inpMetal', '0.05', '0', '1', mat.metalness, (e) => { obj.material.metalness = Math.min(1, Math.max(0, Number(e.target.value) || 0)); ctx.syncObjectToExternalThree(obj); }),
        h('div', { className: 'ft-ed-row' }, h('label', null, h('input', { type: 'checkbox', id: 'chkDoubleSide', checked: Boolean(mat.doubleSided), onChange: (e) => { obj.material.doubleSided = e.target.checked; ctx.syncObjectToExternalThree(obj); } }), ' DoubleSided 双面防破面'))
      ),
      obj.light ? h('div', { className: 'ft-ed-section' },
        h('div', { className: 'ft-ed-section-title' }, h('span', null, 'Light 参数')),
        numRow('Intensity', 'inpLightInt', '0.1', '0', '20', obj.light.intensity, (e) => { if (obj.light) obj.light.intensity = Math.max(0, Number(e.target.value) || 0); }),
        numRow('Range (m)', 'inpLightRange', '1', '1', '200', obj.light.range, (e) => { if (obj.light) obj.light.range = Math.max(1, Number(e.target.value) || 1); })
      ) : null,
      h('div', { className: 'ft-ed-section' },
        h('div', { className: 'ft-ed-section-title' },
          h('span', null, `Colliders & Walkable (${(obj.colliders || []).length})`),
          h('button', { className: 'ft-ed-btn green', 'data-act': 'add-scene-box', onClick: () => { obj.colliders = obj.colliders || []; obj.colliders.push({ type: COLLIDER_TYPES.BOX, offset: [0, 0.5, 0], size: [1.0, 1.0, 1.0] }); renderInspector(); } }, '+ 绿框 Box')
        ),
        (obj.colliders || []).map((c, idx) => h('div', { className: 'ft-ed-collider-card' },
          h('div', { className: 'ft-ed-row' },
            h('strong', { style: `color:${c.type === COLLIDER_TYPES.WALKABLE_PLATFORM ? '#38bdf8' : '#6ee7b7'};` }, `#${idx} ${c.type}`),
            h('button', { className: 'ft-ed-icon-btn', 'data-del-scol': idx, dataset: { delScol: idx }, onClick: () => { obj.colliders.splice(idx, 1); renderInspector(); } }, '删')
          ),
          c.size
            ? h('div', { className: 'ft-ed-vec3' },
              h('label', null, 'Size'),
              [0, 1, 2].map((axis) => h('input', {
                className: 'ft-ed-num', type: 'number', step: '0.1',
                'data-scol': idx, 'data-saxis': axis, dataset: { scol: idx, saxis: axis },
                value: c.size[axis],
                onChange: (e) => { const val = Math.max(0.05, Number(e.target.value) || 0.1); if (obj.colliders[idx]?.size) obj.colliders[idx].size[axis] = val; },
              }))
            )
            : h('div', { style: 'font-size:10px;color:#94a3b8;' }, `radius=${c.radius}m · height=${c.height}m`)
        ))
      )
    );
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
      const doc = getDoc(subtitleEl);
      const speakerLabel = `${dlg.speaker || dlg.actor || '旁白'}：`;
      clearDomChildren(subtitleEl);
      const strong = createDomEl('strong', { _doc: doc, style: 'color:#facc15;' }, speakerLabel);
      if (strong) subtitleEl.appendChild(strong);
      if (doc && typeof doc.createTextNode === 'function') subtitleEl.appendChild(doc.createTextNode(String(dlg.text ?? '')));
      else subtitleEl.textContent = `${speakerLabel}${dlg.text ?? ''}`;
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
