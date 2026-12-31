// StoryEditorPanel.js — FTEditor 第 4 标签页 Story 轻量剧情编辑器 UI 渲染模块（左剧本列表 / 中竖向指令卡片流 / 右属性表单与实时校验）。
// 严守 KISS 原则：采用清晰竖向卡片流（严禁重型连线节点图），支持 📍场景拾点 与 实时 StorySchemaValidator 绿/红标。

import { STORY_STEP_TYPES } from '../world/story-runtime/StorySchemaValidator.js';
import { clearDomChildren, createDomEl } from './ui-core/FtSafeDom.js';

const STEP_TYPE_BADGE = Object.freeze({
  dialogue: { label: 'DIALOGUE', color: '#72A6B9', bg: '#0c2d42' },
  actor_move: { label: 'MOVE', color: '#34d399', bg: '#0b3426' },
  choice: { label: 'CHOICE', color: '#f472b6', bg: '#3f152c' },
  cue: { label: 'CUE', color: '#fbbf24', bg: '#3d2c0a' },
  state: { label: 'STATE', color: '#2dd4bf', bg: '#0d3632' },
  wait: { label: 'WAIT', color: '#94a3b8', bg: 'var(--ft-bg-3, #24282D)' },
  parallel: { label: 'PARALLEL', color: '#c084fc', bg: '#2e1645' },
});

const ADD_STEP_BUTTONS = Object.freeze([
  ['dialogue', '+ 台词'],
  ['actor_move', '+ 走位'],
  ['parallel', '+ 并行轨'],
  ['cue', '+ 演出'],
  ['choice', '+ 分支'],
  ['state', '+ 状态'],
  ['wait', '+ 等待'],
]);

function mkH(container) {
  const doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  return (tag, attrs, ...ch) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...ch);
}

function setDom(container, ...nodes) {
  clearDomChildren(container);
  for (const n of nodes) {
    if (n) container.appendChild(n);
  }
}

function mkRow(h, label, ctrl) {
  return h('div', { className: 'ft-ed-row' }, h('span', null, label), ctrl);
}

function summarizeStep(step) {
  if (!step) return '';
  if (step.type === STORY_STEP_TYPES.DIALOGUE) {
    return `[${step.mode || 'bark'}] ${step.speaker || step.actor || ''}：「${String(step.text || '').slice(0, 26)}」`;
  }
  if (step.type === STORY_STEP_TYPES.ACTOR_MOVE) {
    const target = step.follow
      ? `跟随 ${step.follow}`
      : Array.isArray(step.to)
        ? `[${step.to.join(', ')}]`
        : String(step.to || '-');
    return `${step.actor || '?'} → ${target} (${step.speed || 'walk'})`;
  }
  if (step.type === STORY_STEP_TYPES.CHOICE) {
    return `${step.prompt || '分支选择'} (${(step.options || []).length} 选项)`;
  }
  if (step.type === STORY_STEP_TYPES.CUE) {
    return `${step.actor || '镜头'} · anim=${step.anim || '-'} · ${step.durationSec ?? 0}s`;
  }
  if (step.type === STORY_STEP_TYPES.STATE) {
    const flags = step.setFlags ? Object.keys(step.setFlags).join(', ') : '-';
    return `flags:[${flags}] · quest:${step.questAdvance || '-'}`;
  }
  if (step.type === STORY_STEP_TYPES.WAIT) {
    return step.untilFlag ? `等待标记 ${step.untilFlag}` : `等待 ${step.durationSec ?? 0}s`;
  }
  if (step.type === STORY_STEP_TYPES.PARALLEL) {
    const tracks = Array.isArray(step.tracks) ? step.tracks : [];
    const inner = tracks.map((t) => `${t.type}(${t.actor || t.speaker || ''})`).join(' + ');
    return `${tracks.length} 轨 (${step.waitMode || 'all'})：${inner.slice(0, 48)}`;
  }
  return step.type;
}

export function renderStoryLeftPane({ container, storyStage, onChanged }) {
  const h = mkH(container);
  const stories = storyStage.getStories();
  const sel = storyStage.getSelection();

  const listBody = h('div', { id: 'ftEdStoryListBody' },
    stories.map((story) => h('div', {
      className: `ft-ed-tree-row ${story.id === sel.activeStoryId ? 'selected' : ''}`,
      style: 'flex-direction:column;align-items:flex-start;gap:2px;',
      onClick: () => { storyStage.selectStory(story.id); onChanged(`已切换剧本：${story.title}`); },
    },
    h('div', { style: 'font-weight:700;font-size:11px;' }, story.title),
    h('div', { style: 'font-size:10px;color:#94a3b8;' }, `${story.id} · ${story.steps.length} 步`),
    h('div', { style: 'font-size:10px;color:#72A6B9;' }, `trigger: ${story.trigger?.type || 'manual'} ${story.trigger?.npcId ? `(${story.trigger.npcId})` : ''}`)
    ))
  );

  setDom(container,
    h('div', { className: 'ft-ed-panel-header' },
      h('span', null, 'Story 剧本列表'),
      h('span', { style: 'display:flex;gap:4px;' },
        h('button', { className: 'ft-ed-icon-btn on', 'data-sact': 'new-story', onClick: () => { storyStage.createStory(); onChanged('已新建空白剧情剧本'); } }, '+ 新建'),
        h('button', { className: 'ft-ed-icon-btn', 'data-sact': 'dup-story', onClick: () => { storyStage.duplicateActiveStory(); onChanged('已复制当前剧本副本'); } }, '复制')
      )
    ),
    listBody
  );
}

export function renderStoryCardStream({
  container,
  storyStage,
  runnerSnapshot,
  onChanged,
  onPlayFromStep,
}) {
  const story = storyStage.getActiveStory();
  const sel = storyStage.getSelection();
  if (!story) {
    clearDomChildren(container);
    return;
  }

  const h = mkH(container);
  const runningIdx =
    runnerSnapshot && runnerSnapshot.activeStoryId === story.id && runnerSnapshot.state === 'running'
      ? runnerSnapshot.currentStepIndex
      : -1;

  const cards = story.steps.map((step, idx) => {
    const badge = STEP_TYPE_BADGE[step.type] || STEP_TYPE_BADGE.wait;
    const isSelected = idx === sel.selectedStepIndex;
    const isRunning = idx === runningIdx;
    const stopAct = (fn) => (e) => { e.stopPropagation(); fn(); };

    return h('div', {
      className: `ft-ed-story-card ${isSelected ? 'selected' : ''} ${isRunning ? 'running' : ''}`,
      onClick: () => { storyStage.selectStep(idx, 0); onChanged(); },
    },
    h('div', { style: 'display:flex;align-items:center;gap:6px;min-width:0;' },
      h('span', { style: 'color:#64748b;font-family:monospace;font-size:10px;width:20px;' }, `#${idx}`),
      h('span', { style: `padding:1px 6px;border-radius:3px;font-size:10px;font-weight:700;color:${badge.color};background:${badge.bg};border:1px solid ${badge.color}44;` }, badge.label),
      h('span', { style: 'font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' }, summarizeStep(step))
    ),
    h('div', { style: 'display:flex;gap:3px;flex-shrink:0;' },
      h('button', { className: 'ft-ed-icon-btn on', 'data-play': idx, dataset: { play: idx }, title: '从此步试演', onClick: stopAct(() => { storyStage.selectStep(idx, 0); onPlayFromStep?.(idx); }) }, '▶'),
      h('button', { className: 'ft-ed-icon-btn', 'data-up': idx, dataset: { up: idx }, disabled: idx === 0, onClick: stopAct(() => { if (idx > 0) { storyStage.moveStep(idx, idx - 1); onChanged(`已上移指令 #${idx}`); } }) }, '↑'),
      h('button', { className: 'ft-ed-icon-btn', 'data-down': idx, dataset: { down: idx }, disabled: idx === story.steps.length - 1, onClick: stopAct(() => { if (idx < story.steps.length - 1) { storyStage.moveStep(idx, idx + 1); onChanged(`已下移指令 #${idx}`); } }) }, '↓'),
      h('button', { className: 'ft-ed-icon-btn', 'data-dup': idx, dataset: { dup: idx }, onClick: stopAct(() => { storyStage.duplicateStep(idx); onChanged(`已复制指令 #${idx}`); }) }, '复'),
      h('button', { className: 'ft-ed-icon-btn', 'data-del': idx, dataset: { del: idx }, disabled: story.steps.length <= 1, onClick: stopAct(() => { if (story.steps.length > 1) { storyStage.deleteStep(idx); onChanged(`已删除指令 #${idx}`); } }) }, '删')
    ));
  });

  setDom(container,
    h('div', { className: 'ft-ed-story-stream-bar' },
      h('span', { style: 'font-weight:700;color:#93c5fd;' }, `竖向指令卡片流（${story.steps.length} 步）`),
      h('span', { style: 'display:flex;gap:4px;flex-wrap:wrap;' },
        ADD_STEP_BUTTONS.map(([type, label]) => h('button', {
          className: 'ft-ed-btn', 'data-add': type, dataset: { add: type },
          onClick: () => { const idx = storyStage.insertStep(type); onChanged(`已在 #${idx} 插入 ${type} 指令`); },
        }, label))
      )
    ),
    h('div', { className: 'ft-ed-story-cards', id: 'ftEdStoryCards' }, cards)
  );
}

export function renderStoryInspector({
  container,
  storyStage,
  pickModeActive,
  onTogglePickMode,
  onSaveStory,
  onCopyJson,
  onExportJson,
  onChanged,
}) {
  const h = mkH(container);
  const story = storyStage.getActiveStory();
  const sel = storyStage.getSelection();
  const validation = storyStage.validateActiveStory();
  const step = story?.steps?.[sel.selectedStepIndex] || null;

  if (!story || !step) {
    setDom(container, h('div', { className: 'ft-ed-panel-header' }, h('span', null, 'FTInspector · Story')));
    return;
  }

  const isParallel = step.type === STORY_STEP_TYPES.PARALLEL;
  const subTracks = isParallel && Array.isArray(step.tracks) ? step.tracks : [];
  const editingTarget = isParallel ? subTracks[sel.selectedSubTrackIndex] || subTracks[0] : step;
  const subTrackIdxForEdit = isParallel ? sel.selectedSubTrackIndex : null;
  const commitPatch = (patch) => {
    storyStage.updateStep(sel.selectedStepIndex, patch, subTrackIdxForEdit);
    onChanged('已更新剧情指令属性');
  };

  const fields = [];
  if (editingTarget?.type === STORY_STEP_TYPES.DIALOGUE) {
    fields.push(
      mkRow(h, '模式 mode', h('select', { className: 'ft-ed-num', style: 'width:120px;', id: 'stDlgMode', onChange: (e) => commitPatch({ mode: e.target.value }) },
        h('option', { value: 'bark', selected: editingTarget.mode !== 'modal' }, 'bark (非阻塞气泡)'),
        h('option', { value: 'modal', selected: editingTarget.mode === 'modal' }, 'modal (模态框)')
      )),
      mkRow(h, '说话人', h('input', { className: 'ft-ed-num', style: 'width:155px;', id: 'stDlgSpeaker', value: editingTarget.speaker || '', onChange: (e) => commitPatch({ speaker: e.target.value }) })),
      mkRow(h, '角色 ID', h('input', { className: 'ft-ed-num', style: 'width:155px;', id: 'stDlgActor', value: editingTarget.actor || '', onChange: (e) => commitPatch({ actor: e.target.value }) })),
      mkRow(h, '时长 (s)', h('input', { className: 'ft-ed-num', style: 'width:90px;', type: 'number', step: '0.2', id: 'stDlgDur', value: editingTarget.durationSec ?? 2.4, onChange: (e) => commitPatch({ durationSec: Math.max(0.2, Number(e.target.value) || 2.0) }) })),
      h('div', { style: 'margin-top:4px;' },
        h('label', { style: 'color:#94a3b8;font-size:10px;' }, '台词内容'),
        h('textarea', { className: 'ft-ed-num', id: 'stDlgText', rows: 3, style: 'margin-top:3px;resize:vertical;', value: editingTarget.text || '', onChange: (e) => commitPatch({ text: e.target.value }) }, editingTarget.text || '')
      )
    );
  } else if (editingTarget?.type === STORY_STEP_TYPES.ACTOR_MOVE) {
    const toVal = Array.isArray(editingTarget.to) ? editingTarget.to.join(', ') : String(editingTarget.to || '');
    fields.push(
      mkRow(h, '角色 actor', h('input', { className: 'ft-ed-num', style: 'width:155px;', id: 'stMoveActor', value: editingTarget.actor || '', onChange: (e) => commitPatch({ actor: e.target.value }) })),
      mkRow(h, '速度 speed', h('input', { className: 'ft-ed-num', style: 'width:120px;', id: 'stMoveSpeed', value: editingTarget.speed || 'walk', onChange: (e) => commitPatch({ speed: e.target.value }) })),
      mkRow(h, '目标 to', h('input', {
        className: 'ft-ed-num', style: 'width:155px;', id: 'stMoveTo', value: toVal, placeholder: '锚点名 或 x, y, z',
        onChange: (e) => {
          const raw = e.target.value.trim();
          const parts = raw.split(',').map((n) => Number(n.trim()));
          commitPatch({ to: parts.length === 3 && parts.every((n) => Number.isFinite(n)) ? parts : raw || undefined });
        },
      })),
      mkRow(h, '跟随 follow', h('input', { className: 'ft-ed-num', style: 'width:155px;', id: 'stMoveFollow', value: editingTarget.follow || '', placeholder: '可选领队 actorId', onChange: (e) => commitPatch({ follow: e.target.value.trim() || undefined }) })),
      h('div', { className: 'ft-ed-row', style: 'margin-top:6px;' },
        h('button', {
          className: `ft-ed-btn ${pickModeActive ? 'active' : 'amber'}`, id: 'btnStoryPickPoint', style: 'width:100%;',
          onClick: () => onTogglePickMode?.(),
        }, pickModeActive ? '📍 拾点中：请在 3D 地面点击目标坐标...' : '📍 场景拾点（点击 3D 地面填入坐标）')
      )
    );
  } else if (editingTarget?.type === STORY_STEP_TYPES.STATE) {
    const flagsStr = JSON.stringify(editingTarget.setFlags || {});
    fields.push(
      mkRow(h, '推进任务', h('input', { className: 'ft-ed-num', style: 'width:155px;', id: 'stStateQuest', value: editingTarget.questAdvance || '', onChange: (e) => commitPatch({ questAdvance: e.target.value }) })),
      h('div', { style: 'margin-top:4px;' },
        h('label', { style: 'color:#94a3b8;font-size:10px;' }, 'setFlags (JSON)'),
        h('textarea', {
          className: 'ft-ed-num', id: 'stStateFlags', rows: 3, style: 'margin-top:3px;', value: flagsStr,
          onChange: (e) => {
            try {
              const parsed = JSON.parse(e.target.value);
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) commitPatch({ setFlags: parsed });
            } catch (err) {
              console.warn?.('[StoryEditorPanel] invalid setFlags JSON:', err?.message || err);
            }
          },
        }, flagsStr)
      )
    );
  } else if (editingTarget?.type === STORY_STEP_TYPES.CUE) {
    fields.push(
      mkRow(h, '角色 actor', h('input', { className: 'ft-ed-num', style: 'width:155px;', id: 'stCueActor', value: editingTarget.actor || '', onChange: (e) => commitPatch({ actor: e.target.value }) })),
      mkRow(h, '动作 anim', h('input', { className: 'ft-ed-num', style: 'width:155px;', id: 'stCueAnim', value: editingTarget.anim || '', onChange: (e) => commitPatch({ anim: e.target.value }) })),
      mkRow(h, '时长 (s)', h('input', { className: 'ft-ed-num', style: 'width:90px;', type: 'number', step: '0.1', id: 'stCueDur', value: editingTarget.durationSec ?? 1.0, onChange: (e) => commitPatch({ durationSec: Math.max(0, Number(e.target.value) || 0) }) }))
    );
  } else if (editingTarget?.type === STORY_STEP_TYPES.WAIT) {
    fields.push(
      mkRow(h, '等待时长 (s)', h('input', { className: 'ft-ed-num', style: 'width:95px;', type: 'number', step: '0.2', id: 'stWaitDur', value: editingTarget.durationSec ?? 1.0, onChange: (e) => commitPatch({ durationSec: Math.max(0.1, Number(e.target.value) || 1.0) }) })),
      mkRow(h, '或等待 Flag', h('input', { className: 'ft-ed-num', style: 'width:140px;', id: 'stWaitFlag', value: editingTarget.untilFlag || '', onChange: (e) => commitPatch({ untilFlag: e.target.value.trim() || undefined }) }))
    );
  } else if (editingTarget?.type === STORY_STEP_TYPES.CHOICE) {
    fields.push(
      mkRow(h, '提示 prompt', h('input', { className: 'ft-ed-num', style: 'width:165px;', id: 'stChoicePrompt', value: editingTarget.prompt || '', onChange: (e) => commitPatch({ prompt: e.target.value }) })),
      h('div', { style: 'font-size:10px;color:#94a3b8;' }, `选项数：${(editingTarget.options || []).length}（${(editingTarget.options || []).map((o) => o.label).join(' / ')}）`)
    );
  }

  setDom(container,
    h('div', { className: 'ft-ed-panel-header' },
      h('span', null, `FTInspector · Story #${sel.selectedStepIndex}`),
      h('span', { className: validation.valid ? 'ft-ed-badge-ok' : 'ft-ed-badge-err' }, validation.valid ? 'Schema PASS' : `ERR (${validation.errors.length})`)
    ),
    !validation.valid ? h('div', { className: 'ft-ed-section', style: 'background:#2b1114;color:#fca5a5;font-size:10px;' },
      validation.errors.flatMap((err, i) => (i > 0 ? [h('br'), `• ${err}`] : [`• ${err}`]))
    ) : null,
    isParallel ? h('div', { className: 'ft-ed-section' },
      h('div', { className: 'ft-ed-section-title' }, h('span', null, `Parallel 子轨 (${subTracks.length}) · waitMode=${step.waitMode || 'all'}`)),
      h('div', { style: 'display:flex;flex-wrap:wrap;gap:4px;' },
        subTracks.map((tr, ti) => h('button', {
          className: `ft-ed-btn ${ti === sel.selectedSubTrackIndex ? 'active' : ''}`,
          'data-subtrack': ti, dataset: { subtrack: ti },
          onClick: () => { storyStage.selectStep(sel.selectedStepIndex, ti); onChanged(); },
        }, `#${ti} ${tr.type} (${tr.actor || tr.speaker || ''})`))
      )
    ) : null,
    h('div', { className: 'ft-ed-section' },
      h('div', { className: 'ft-ed-section-title' }, h('span', null, `指令属性 · ${editingTarget?.type || ''}`)),
      fields
    ),
    h('div', { className: 'ft-ed-section' },
      h('div', { className: 'ft-ed-section-title' }, h('span', null, '.story.json 单一真源写回')),
      h('div', { style: 'font-size:10px;color:#94a3b8;margin-bottom:6px;' }, `content/data/stories/${story.id}.story.json`),
      h('div', { className: 'ft-ed-row', style: 'justify-content:flex-start;gap:6px;' },
        h('button', { className: 'ft-ed-btn amber', id: 'btnStorySave', onClick: () => onSaveStory?.() }, 'Ctrl+S 保存'),
        h('button', { className: 'ft-ed-btn', id: 'btnStoryCopy', onClick: () => onCopyJson?.() }, '复制 JSON'),
        h('button', { className: 'ft-ed-btn', id: 'btnStoryExport', onClick: () => onExportJson?.() }, '导出文件')
      )
    )
  );
}
