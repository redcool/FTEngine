// StoryEditorPanel.js — FTEditor 第 4 标签页 Story 轻量剧情编辑器 UI 渲染模块（左剧本列表 / 中竖向指令卡片流 / 右属性表单与实时校验）。
// 严守 KISS 原则：采用清晰竖向卡片流（严禁重型连线节点图），支持 📍场景拾点 与 实时 StorySchemaValidator 绿/红标。

import { STORY_STEP_TYPES } from '../world/story-runtime/StorySchemaValidator.js';

const STEP_TYPE_BADGE = Object.freeze({
  dialogue: { label: 'DIALOGUE', color: '#38bdf8', bg: '#0c2d42' },
  actor_move: { label: 'MOVE', color: '#34d399', bg: '#0b3426' },
  choice: { label: 'CHOICE', color: '#f472b6', bg: '#3f152c' },
  cue: { label: 'CUE', color: '#fbbf24', bg: '#3d2c0a' },
  state: { label: 'STATE', color: '#2dd4bf', bg: '#0d3632' },
  wait: { label: 'WAIT', color: '#94a3b8', bg: '#1e293b' },
  parallel: { label: 'PARALLEL', color: '#c084fc', bg: '#2e1645' },
});

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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
  const stories = storyStage.getStories();
  const sel = storyStage.getSelection();

  container.innerHTML = `
    <div class="ft-ed-panel-header">
      <span>Story 剧本列表</span>
      <span style="display:flex;gap:4px;">
        <button class="ft-ed-icon-btn on" data-sact="new-story">+ 新建</button>
        <button class="ft-ed-icon-btn" data-sact="dup-story">复制</button>
      </span>
    </div>
    <div id="ftEdStoryListBody"></div>
  `;

  container.querySelector('[data-sact="new-story"]')?.addEventListener('click', () => {
    storyStage.createStory();
    onChanged('已新建空白剧情剧本');
  });
  container.querySelector('[data-sact="dup-story"]')?.addEventListener('click', () => {
    storyStage.duplicateActiveStory();
    onChanged('已复制当前剧本副本');
  });

  const body = container.querySelector('#ftEdStoryListBody');
  stories.forEach((story) => {
    const row = document.createElement('div');
    row.className = `ft-ed-tree-row ${story.id === sel.activeStoryId ? 'selected' : ''}`;
    row.style.flexDirection = 'column';
    row.style.alignItems = 'flex-start';
    row.style.gap = '2px';
    row.innerHTML = `
      <div style="font-weight:700;font-size:11px;">${escapeHtml(story.title)}</div>
      <div style="font-size:10px;color:#94a3b8;">${escapeHtml(story.id)} · ${story.steps.length} 步</div>
      <div style="font-size:10px;color:#38bdf8;">trigger: ${escapeHtml(story.trigger?.type || 'manual')} ${story.trigger?.npcId ? `(${escapeHtml(story.trigger.npcId)})` : ''}</div>
    `;
    row.addEventListener('click', () => {
      storyStage.selectStory(story.id);
      onChanged(`已切换剧本：${story.title}`);
    });
    body.appendChild(row);
  });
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
    container.innerHTML = '';
    return;
  }

  const runningIdx =
    runnerSnapshot && runnerSnapshot.activeStoryId === story.id && runnerSnapshot.state === 'running'
      ? runnerSnapshot.currentStepIndex
      : -1;

  container.innerHTML = `
    <div class="ft-ed-story-stream-bar">
      <span style="font-weight:700;color:#93c5fd;">竖向指令卡片流（${story.steps.length} 步）</span>
      <span style="display:flex;gap:4px;flex-wrap:wrap;">
        <button class="ft-ed-btn" data-add="dialogue">+ 台词</button>
        <button class="ft-ed-btn" data-add="actor_move">+ 走位</button>
        <button class="ft-ed-btn" data-add="parallel">+ 并行轨</button>
        <button class="ft-ed-btn" data-add="cue">+ 演出</button>
        <button class="ft-ed-btn" data-add="choice">+ 分支</button>
        <button class="ft-ed-btn" data-add="state">+ 状态</button>
        <button class="ft-ed-btn" data-add="wait">+ 等待</button>
      </span>
    </div>
    <div class="ft-ed-story-cards" id="ftEdStoryCards"></div>
  `;

  container.querySelectorAll('button[data-add]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = storyStage.insertStep(btn.dataset.add);
      onChanged(`已在 #${idx} 插入 ${btn.dataset.add} 指令`);
    });
  });

  const cardsWrap = container.querySelector('#ftEdStoryCards');
  story.steps.forEach((step, idx) => {
    const badge = STEP_TYPE_BADGE[step.type] || STEP_TYPE_BADGE.wait;
    const isSelected = idx === sel.selectedStepIndex;
    const isRunning = idx === runningIdx;
    const card = document.createElement('div');
    card.className = `ft-ed-story-card ${isSelected ? 'selected' : ''} ${isRunning ? 'running' : ''}`;
    card.innerHTML = `
      <div style="display:flex;align-items:center;gap:6px;min-width:0;">
        <span style="color:#64748b;font-family:monospace;font-size:10px;width:20px;">#${idx}</span>
        <span style="padding:1px 6px;border-radius:3px;font-size:10px;font-weight:700;color:${badge.color};background:${badge.bg};border:1px solid ${badge.color}44;">${badge.label}</span>
        <span style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(summarizeStep(step))}</span>
      </div>
      <div style="display:flex;gap:3px;flex-shrink:0;">
        <button class="ft-ed-icon-btn on" data-play="${idx}" title="从此步试演">▶</button>
        <button class="ft-ed-icon-btn" data-up="${idx}" ${idx === 0 ? 'disabled' : ''}>↑</button>
        <button class="ft-ed-icon-btn" data-down="${idx}" ${idx === story.steps.length - 1 ? 'disabled' : ''}>↓</button>
        <button class="ft-ed-icon-btn" data-dup="${idx}">复</button>
        <button class="ft-ed-icon-btn" data-del="${idx}" ${story.steps.length <= 1 ? 'disabled' : ''}>删</button>
      </div>
    `;

    card.addEventListener('click', (e) => {
      if (e.target.dataset.play !== undefined) {
        e.stopPropagation();
        storyStage.selectStep(idx, 0);
        onPlayFromStep?.(idx);
        return;
      }
      if (e.target.dataset.up !== undefined) {
        e.stopPropagation();
        storyStage.moveStep(idx, idx - 1);
        onChanged(`已上移指令 #${idx}`);
        return;
      }
      if (e.target.dataset.down !== undefined) {
        e.stopPropagation();
        storyStage.moveStep(idx, idx + 1);
        onChanged(`已下移指令 #${idx}`);
        return;
      }
      if (e.target.dataset.dup !== undefined) {
        e.stopPropagation();
        storyStage.duplicateStep(idx);
        onChanged(`已复制指令 #${idx}`);
        return;
      }
      if (e.target.dataset.del !== undefined) {
        e.stopPropagation();
        storyStage.deleteStep(idx);
        onChanged(`已删除指令 #${idx}`);
        return;
      }
      storyStage.selectStep(idx, 0);
      onChanged();
    });
    cardsWrap.appendChild(card);
  });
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
  const story = storyStage.getActiveStory();
  const sel = storyStage.getSelection();
  const validation = storyStage.validateActiveStory();
  const step = story?.steps?.[sel.selectedStepIndex] || null;

  if (!story || !step) {
    container.innerHTML = '<div class="ft-ed-panel-header"><span>FTInspector · Story</span></div>';
    return;
  }

  const isParallel = step.type === STORY_STEP_TYPES.PARALLEL;
  const subTracks = isParallel && Array.isArray(step.tracks) ? step.tracks : [];
  const editingTarget = isParallel ? subTracks[sel.selectedSubTrackIndex] || subTracks[0] : step;
  const subTrackIdxForEdit = isParallel ? sel.selectedSubTrackIndex : null;

  let fieldsHtml = '';
  if (editingTarget?.type === STORY_STEP_TYPES.DIALOGUE) {
    fieldsHtml = `
      <div class="ft-ed-row"><span>模式 mode</span>
        <select class="ft-ed-num" style="width:120px;" id="stDlgMode">
          <option value="bark" ${editingTarget.mode !== 'modal' ? 'selected' : ''}>bark (非阻塞气泡)</option>
          <option value="modal" ${editingTarget.mode === 'modal' ? 'selected' : ''}>modal (模态框)</option>
        </select>
      </div>
      <div class="ft-ed-row"><span>说话人</span><input class="ft-ed-num" style="width:155px;" id="stDlgSpeaker" value="${escapeHtml(editingTarget.speaker || '')}" /></div>
      <div class="ft-ed-row"><span>角色 ID</span><input class="ft-ed-num" style="width:155px;" id="stDlgActor" value="${escapeHtml(editingTarget.actor || '')}" /></div>
      <div class="ft-ed-row"><span>时长 (s)</span><input class="ft-ed-num" style="width:90px;" type="number" step="0.2" id="stDlgDur" value="${editingTarget.durationSec ?? 2.4}" /></div>
      <div style="margin-top:4px;"><label style="color:#94a3b8;font-size:10px;">台词内容</label>
        <textarea class="ft-ed-num" id="stDlgText" rows="3" style="margin-top:3px;resize:vertical;">${escapeHtml(editingTarget.text || '')}</textarea>
      </div>
    `;
  } else if (editingTarget?.type === STORY_STEP_TYPES.ACTOR_MOVE) {
    const toVal = Array.isArray(editingTarget.to) ? editingTarget.to.join(', ') : String(editingTarget.to || '');
    fieldsHtml = `
      <div class="ft-ed-row"><span>角色 actor</span><input class="ft-ed-num" style="width:155px;" id="stMoveActor" value="${escapeHtml(editingTarget.actor || '')}" /></div>
      <div class="ft-ed-row"><span>速度 speed</span><input class="ft-ed-num" style="width:120px;" id="stMoveSpeed" value="${escapeHtml(editingTarget.speed || 'walk')}" /></div>
      <div class="ft-ed-row"><span>目标 to</span><input class="ft-ed-num" style="width:155px;" id="stMoveTo" value="${escapeHtml(toVal)}" placeholder="锚点名 或 x, y, z" /></div>
      <div class="ft-ed-row"><span>跟随 follow</span><input class="ft-ed-num" style="width:155px;" id="stMoveFollow" value="${escapeHtml(editingTarget.follow || '')}" placeholder="可选领队 actorId" /></div>
      <div class="ft-ed-row" style="margin-top:6px;">
        <button class="ft-ed-btn ${pickModeActive ? 'active' : 'amber'}" id="btnStoryPickPoint" style="width:100%;">
          ${pickModeActive ? '📍 拾点中：请在 3D 地面点击目标坐标...' : '📍 场景拾点（点击 3D 地面填入坐标）'}
        </button>
      </div>
    `;
  } else if (editingTarget?.type === STORY_STEP_TYPES.STATE) {
    fieldsHtml = `
      <div class="ft-ed-row"><span>推进任务</span><input class="ft-ed-num" style="width:155px;" id="stStateQuest" value="${escapeHtml(editingTarget.questAdvance || '')}" /></div>
      <div style="margin-top:4px;"><label style="color:#94a3b8;font-size:10px;">setFlags (JSON)</label>
        <textarea class="ft-ed-num" id="stStateFlags" rows="3" style="margin-top:3px;">${escapeHtml(JSON.stringify(editingTarget.setFlags || {}))}</textarea>
      </div>
    `;
  } else if (editingTarget?.type === STORY_STEP_TYPES.CUE) {
    fieldsHtml = `
      <div class="ft-ed-row"><span>角色 actor</span><input class="ft-ed-num" style="width:155px;" id="stCueActor" value="${escapeHtml(editingTarget.actor || '')}" /></div>
      <div class="ft-ed-row"><span>动作 anim</span><input class="ft-ed-num" style="width:155px;" id="stCueAnim" value="${escapeHtml(editingTarget.anim || '')}" /></div>
      <div class="ft-ed-row"><span>时长 (s)</span><input class="ft-ed-num" style="width:90px;" type="number" step="0.1" id="stCueDur" value="${editingTarget.durationSec ?? 1.0}" /></div>
    `;
  } else if (editingTarget?.type === STORY_STEP_TYPES.WAIT) {
    fieldsHtml = `
      <div class="ft-ed-row"><span>等待时长 (s)</span><input class="ft-ed-num" style="width:95px;" type="number" step="0.2" id="stWaitDur" value="${editingTarget.durationSec ?? 1.0}" /></div>
      <div class="ft-ed-row"><span>或等待 Flag</span><input class="ft-ed-num" style="width:140px;" id="stWaitFlag" value="${escapeHtml(editingTarget.untilFlag || '')}" /></div>
    `;
  } else if (editingTarget?.type === STORY_STEP_TYPES.CHOICE) {
    fieldsHtml = `
      <div class="ft-ed-row"><span>提示 prompt</span><input class="ft-ed-num" style="width:165px;" id="stChoicePrompt" value="${escapeHtml(editingTarget.prompt || '')}" /></div>
      <div style="font-size:10px;color:#94a3b8;">选项数：${(editingTarget.options || []).length}（${(editingTarget.options || []).map((o) => escapeHtml(o.label)).join(' / ')}）</div>
    `;
  }

  container.innerHTML = `
    <div class="ft-ed-panel-header">
      <span>FTInspector · Story #${sel.selectedStepIndex}</span>
      <span class="${validation.valid ? 'ft-ed-badge-ok' : 'ft-ed-badge-err'}">${validation.valid ? 'Schema PASS' : `ERR (${validation.errors.length})`}</span>
    </div>
    ${
      !validation.valid
        ? `<div class="ft-ed-section" style="background:#2b1114;color:#fca5a5;font-size:10px;">${validation.errors.map((e) => `• ${escapeHtml(e)}`).join('<br/>')}</div>`
        : ''
    }
    ${
      isParallel
        ? `
      <div class="ft-ed-section">
        <div class="ft-ed-section-title"><span>Parallel 子轨 (${subTracks.length}) · waitMode=${escapeHtml(step.waitMode || 'all')}</span></div>
        <div style="display:flex;flex-wrap:wrap;gap:4px;">
          ${subTracks
            .map(
              (tr, ti) =>
                `<button class="ft-ed-btn ${ti === sel.selectedSubTrackIndex ? 'active' : ''}" data-subtrack="${ti}">#${ti} ${escapeHtml(tr.type)} (${escapeHtml(tr.actor || tr.speaker || '')})</button>`
            )
            .join('')}
        </div>
      </div>
    `
        : ''
    }
    <div class="ft-ed-section">
      <div class="ft-ed-section-title"><span>指令属性 · ${escapeHtml(editingTarget?.type || '')}</span></div>
      ${fieldsHtml}
    </div>
    <div class="ft-ed-section">
      <div class="ft-ed-section-title"><span>.story.json 单一真源写回</span></div>
      <div style="font-size:10px;color:#94a3b8;margin-bottom:6px;">content/data/stories/${escapeHtml(story.id)}.story.json</div>
      <div class="ft-ed-row" style="justify-content:flex-start;gap:6px;">
        <button class="ft-ed-btn amber" id="btnStorySave">Ctrl+S 保存</button>
        <button class="ft-ed-btn" id="btnStoryCopy">复制 JSON</button>
        <button class="ft-ed-btn" id="btnStoryExport">导出文件</button>
      </div>
    </div>
  `;

  container.querySelectorAll('button[data-subtrack]').forEach((b) => {
    b.addEventListener('click', () => {
      storyStage.selectStep(sel.selectedStepIndex, Number(b.dataset.subtrack));
      onChanged();
    });
  });

  const commitPatch = (patch) => {
    storyStage.updateStep(sel.selectedStepIndex, patch, subTrackIdxForEdit);
    onChanged('已更新剧情指令属性');
  };

  container.querySelector('#stDlgMode')?.addEventListener('change', (e) => commitPatch({ mode: e.target.value }));
  container.querySelector('#stDlgSpeaker')?.addEventListener('change', (e) => commitPatch({ speaker: e.target.value }));
  container.querySelector('#stDlgActor')?.addEventListener('change', (e) => commitPatch({ actor: e.target.value }));
  container.querySelector('#stDlgDur')?.addEventListener('change', (e) => commitPatch({ durationSec: Math.max(0.2, Number(e.target.value) || 2.0) }));
  container.querySelector('#stDlgText')?.addEventListener('change', (e) => commitPatch({ text: e.target.value }));

  container.querySelector('#stMoveActor')?.addEventListener('change', (e) => commitPatch({ actor: e.target.value }));
  container.querySelector('#stMoveSpeed')?.addEventListener('change', (e) => commitPatch({ speed: e.target.value }));
  container.querySelector('#stMoveFollow')?.addEventListener('change', (e) => commitPatch({ follow: e.target.value.trim() || undefined }));
  container.querySelector('#stMoveTo')?.addEventListener('change', (e) => {
    const raw = e.target.value.trim();
    const parts = raw.split(',').map((n) => Number(n.trim()));
    if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
      commitPatch({ to: parts });
    } else {
      commitPatch({ to: raw || undefined });
    }
  });
  container.querySelector('#btnStoryPickPoint')?.addEventListener('click', () => onTogglePickMode?.());

  container.querySelector('#stStateQuest')?.addEventListener('change', (e) => commitPatch({ questAdvance: e.target.value }));
  container.querySelector('#stStateFlags')?.addEventListener('change', (e) => {
    try {
      const parsed = JSON.parse(e.target.value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) commitPatch({ setFlags: parsed });
    } catch {}
  });
  container.querySelector('#stCueActor')?.addEventListener('change', (e) => commitPatch({ actor: e.target.value }));
  container.querySelector('#stCueAnim')?.addEventListener('change', (e) => commitPatch({ anim: e.target.value }));
  container.querySelector('#stCueDur')?.addEventListener('change', (e) => commitPatch({ durationSec: Math.max(0, Number(e.target.value) || 0) }));
  container.querySelector('#stWaitDur')?.addEventListener('change', (e) => commitPatch({ durationSec: Math.max(0.1, Number(e.target.value) || 1.0) }));
  container.querySelector('#stWaitFlag')?.addEventListener('change', (e) => commitPatch({ untilFlag: e.target.value.trim() || undefined }));
  container.querySelector('#stChoicePrompt')?.addEventListener('change', (e) => commitPatch({ prompt: e.target.value }));

  container.querySelector('#btnStorySave')?.addEventListener('click', () => onSaveStory?.());
  container.querySelector('#btnStoryCopy')?.addEventListener('click', () => onCopyJson?.());
  container.querySelector('#btnStoryExport')?.addEventListener('click', () => onExportJson?.());
}
