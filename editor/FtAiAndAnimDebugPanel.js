// FtAiAndAnimDebugPanel.js — 统一 FtPanelFrame 风格 AI 群集感知与动画混合调试面板（<=280L · 0 innerHTML · 0 Emoji · 4 轮 +0/+0）。
// 消费 ft.ai.debug-snapshot/v1 与动画 BlendTree / LayerMask / AnimNotify 快照；宋韵敦煌三主题 0ms 同步，--release 0 B 剥离。

import { getActiveFtUiTheme, injectFtUiTokens, subscribeFtUiTheme } from './ui-core/FtUiTokens.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';
import { createFtSegmentedGroup } from './ui-core/FtUiControls.js';
import { clearDomChildren, createDomEl } from './ui-core/FtSafeDom.js';

export const FT_AI_DEBUG_SNAPSHOT_SCHEMA = 'ft.ai.debug-snapshot/v1';
export const FT_ANIM_DEBUG_SNAPSHOT_SCHEMA = 'ft.anim.debug-snapshot/v1';
const STYLE_ID = 'ft-ai-anim-debug-panel-v1-style';

function nonNeg(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : fallback;
}

export function normalizeFtAiDebugSnapshot(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const crowd = src.crowd && typeof src.crowd === 'object' ? src.crowd : {};
  const alertSrc = src.alertDistribution || src.alertness || src.alertnessDistribution || src.awarenessCounts || {};
  const calm = Math.round(nonNeg(alertSrc.unaware ?? alertSrc.calm ?? src.unawareCount, 0));
  const suspicious = Math.round(nonNeg(alertSrc.suspicious ?? src.suspiciousCount, 0));
  const alerted = Math.round(nonNeg(alertSrc.alerted ?? src.alertedCount, 0));
  const rawAgents = Array.isArray(src.radarAgents) ? src.radarAgents : (Array.isArray(src.agents) ? src.agents : (Array.isArray(src.crowdSamples) ? src.crowdSamples : []));
  const rawPulses = Array.isArray(src.activeAudioPulses) ? src.activeAudioPulses : (Array.isArray(src.soundPulses) ? src.soundPulses : (Array.isArray(src.hearingPulses) ? src.hearingPulses : []));
  const hasWorker = Boolean(src.usingWorker || (Number(crowd.workerDispatches) || 0) > 0);
  return {
    schema: String(src.schema || src.$schema || FT_AI_DEBUG_SNAPSHOT_SCHEMA),
    agentCount: Math.round(nonNeg(crowd.agentCount ?? src.agentCount ?? src.crowdCount ?? rawAgents.length, calm + suspicious + alerted)),
    stepMs: nonNeg(crowd.frameMs ?? src.stepMs ?? src.frameMs ?? src.lastStepMs, 0),
    workerMode: String(src.workerMode ?? src.executionMode ?? (hasWorker ? 'Worker 批调度' : '主线程同步')),
    alertness: { calm, suspicious, alerted },
    soundPulses: rawPulses.slice(0, 12).map((pulse, index) => ({
      source: String(pulse?.source ?? pulse?.eventType ?? pulse?.category ?? pulse?.kind ?? `声源 #${index + 1}`),
      loudnessDb: nonNeg(pulse?.loudnessDb ?? pulse?.effectiveLoudnessDb ?? pulse?.loudness, 0),
      occlusionFactor: Math.min(1, nonNeg(pulse?.occlusionFactor ?? pulse?.occlusion, 0)),
      radius: nonNeg(pulse?.radius ?? pulse?.effectiveRadius, 10),
      ageSec: nonNeg(pulse?.ageSec ?? pulse?.age, 0),
      x: Number(pulse?.x ?? pulse?.position?.[0] ?? 0) || 0,
      z: Number(pulse?.z ?? pulse?.position?.[2] ?? 0) || 0,
    })),
    agents: rawAgents.slice(0, 160).map((agent) => ({
      x: Number(agent?.x) || 0, z: Number(agent?.z) || 0,
      vx: Number(agent?.vx) || 0, vz: Number(agent?.vz) || 0,
      state: String(agent?.state ?? agent?.alertness ?? 'calm').toLowerCase(),
    })),
  };
}

export function normalizeFtAnimDebugSnapshot(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawClips = Array.isArray(src.blendClips) ? src.blendClips : (Array.isArray(src.activeClips) ? src.activeClips : (Array.isArray(src.weights) ? src.weights : []));
  const rawLayers = Array.isArray(src.layerMasks) ? src.layerMasks : (Array.isArray(src.layers) ? src.layers : []);
  const rawNotifies = Array.isArray(src.recentNotifies) ? src.recentNotifies : (Array.isArray(src.notifies) ? src.notifies : []);
  return {
    schema: String(src.$schema || src.schema || FT_ANIM_DEBUG_SNAPSHOT_SCHEMA),
    stateName: String(src.stateName ?? src.currentState ?? 'Idle'),
    nextState: String(src.nextState ?? src.targetState ?? ''),
    transitionProgress: Math.min(1, nonNeg(src.transitionProgress ?? src.crossFadeProgress, 0)),
    syncPhase: Math.min(1, nonNeg(src.syncPhase ?? src.normalizedTime, 0)),
    blendMode: String(src.blendMode ?? src.treeMode ?? '1D/2D BlendTree'),
    blendClips: rawClips.slice(0, 8).map((clip, i) => ({ name: String(clip?.name ?? clip?.clip ?? `Clip_${i}`), weight: Math.min(1, nonNeg(clip?.weight, 0)) })),
    layerMasks: rawLayers.slice(0, 6).map((layer, i) => ({ name: String(layer?.name ?? `Layer_${i}`), mode: String(layer?.mode ?? 'Override'), weight: Math.min(1, nonNeg(layer?.weight, 0)) })),
    recentNotifies: rawNotifies.slice(0, 12).map((evt) => ({ name: String(evt?.name ?? evt?.event ?? 'Notify'), kind: String(evt?.kind ?? evt?.phase ?? 'Notify'), timeSec: nonNeg(evt?.timeSec ?? evt?.time ?? evt?.normalizedTime, 0) })),
  };
}

function injectAiAnimStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const styleEl = doc.createElement('style');
  styleEl.id = STYLE_ID;
  styleEl.textContent = `.ft-pframe.ft-ai-anim-win{top:52px;right:12px;width:336px;max-height:calc(100vh - 96px);z-index:var(--z-dock-panel,400);display:none;user-select:none;}
.ft-pframe.ft-ai-anim-win.open{display:flex;}
.ft-ai-body{padding:8px 9px;display:flex;flex-direction:column;gap:7px;overflow-y:auto;}
.ft-ai-sec{padding:7px 8px;border-radius:6px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));display:flex;flex-direction:column;gap:5px;}
.ft-ai-st{display:flex;align-items:center;justify-content:space-between;font-size:10.2px;font-weight:700;color:var(--ft-gold,#C49B5C);letter-spacing:.25px;}
.ft-ai-grid{display:grid;grid-template-columns:1fr 1fr;gap:5px;}
.ft-ai-kpi{padding:5px 7px;border-radius:5px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.08));display:flex;flex-direction:column;gap:1px;}
.ft-ai-kl{font-size:9.8px;color:var(--ft-text-2,#9A968D);}.ft-ai-kv{font:600 11.4px ui-monospace,Consolas,monospace;color:var(--ft-text-1,#DED9CE);font-variant-numeric:tabular-nums;}
.ft-ai-stack{height:8px;border-radius:99px;background:var(--ft-bg-0,#111214);overflow:hidden;display:flex;gap:1px;}
.ft-ai-seg-calm{background:var(--ft-play,#5A9478);}.ft-ai-seg-susp{background:var(--ft-gold,#C49B5C);}.ft-ai-seg-alert{background:var(--ft-danger,#B65B52);}
.ft-ai-leg{display:flex;justify-content:space-between;gap:6px;font:10.2px ui-monospace,Consolas,monospace;color:var(--ft-text-2,#9A968D);}
.ft-ai-radar{width:100%;height:116px;display:block;border-radius:5px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));}
.ft-ai-bar-row{display:flex;flex-direction:column;gap:2px;}.ft-ai-bar-hd{display:flex;justify-content:space-between;gap:6px;font-size:10.4px;color:var(--ft-text-1,#DED9CE);}
.ft-ai-bar-bg{height:5px;border-radius:99px;background:var(--ft-bg-0,#111214);overflow:hidden;}
.ft-ai-bar-fill{height:100%;border-radius:99px;background:var(--ft-accent,#5A8FA3);}.ft-ai-bar-fill.gold{background:var(--ft-gold,#C49B5C);}
.ft-ai-log{display:flex;flex-direction:column;gap:3px;max-height:92px;overflow-y:auto;}
.ft-ai-log-row{display:flex;justify-content:space-between;gap:6px;padding:3px 6px;border-radius:4px;background:var(--ft-bg-0,#111214);font:10.2px ui-monospace,Consolas,monospace;color:var(--ft-text-1,#DED9CE);}
.ft-ai-muted{font-size:10.4px;color:var(--ft-text-2,#9A968D);}`;
  (doc.head || doc.documentElement)?.appendChild?.(styleEl);
}

/** 创建统一 FtPanelFrame 风格的 AI 群集感知 & 动画状态机混合调试面板（4 轮 +0/+0，0 innerHTML，0 Emoji）。 */
export function createFtAiAndAnimDebugPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  windowObject = typeof window !== 'undefined' ? window : null,
  windowManager = null,
  panelId = 'ft_ai_anim_debugger',
  initiallyOpen = false,
  initialTab = 'ai',
  title = 'AI & 动画调试器',
  onOpenChange = null,
} = {}) {
  let openState = Boolean(initiallyOpen);
  let activeTab = initialTab === 'anim' ? 'anim' : 'ai';
  let disposed = false;
  let aiSnapshot = normalizeFtAiDebugSnapshot({});
  let animSnapshot = normalizeFtAnimDebugSnapshot({});
  let frame = null, bodyWrap = null, tabSwitch = null, contentHost = null, radarCanvas = null, unsubscribeTheme = null;
  const el = (tag, attrs, ...children) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...children);

  function drawCrowdRadar() {
    if (!radarCanvas || typeof radarCanvas.getContext !== 'function') return;
    const ctx = radarCanvas.getContext('2d');
    if (!ctx) return;
    const theme = getActiveFtUiTheme(windowObject, doc);
    const width = radarCanvas.width || 300;
    const height = radarCanvas.height || 116;
    const cx = width * 0.5, cy = height * 0.5, maxR = Math.min(cx, cy) - 8;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = theme.bg0; ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = theme.border; ctx.lineWidth = 1;
    for (const ratio of [0.35, 0.7, 1]) { ctx.beginPath(); ctx.arc(cx, cy, maxR * ratio, 0, Math.PI * 2); ctx.stroke(); }
    ctx.beginPath(); ctx.moveTo(cx - maxR, cy); ctx.lineTo(cx + maxR, cy); ctx.moveTo(cx, cy - maxR); ctx.lineTo(cx, cy + maxR); ctx.stroke();
    const mapCoord = (coord) => Math.max(-maxR, Math.min(maxR, (coord / 40) * maxR));
    for (const pulse of aiSnapshot.soundPulses) {
      ctx.strokeStyle = theme.gold; ctx.beginPath();
      ctx.arc(cx + mapCoord(pulse.x), cy + mapCoord(pulse.z), Math.max(4, Math.min(maxR, (pulse.radius / 40) * maxR)), 0, Math.PI * 2); ctx.stroke();
    }
    for (const agent of aiSnapshot.agents) {
      const ax = cx + mapCoord(agent.x), az = cy + mapCoord(agent.z);
      ctx.fillStyle = agent.state.includes('alert') ? theme.danger : (agent.state.includes('susp') ? theme.gold : theme.play);
      ctx.beginPath(); ctx.arc(ax, az, 2.3, 0, Math.PI * 2); ctx.fill();
      if (Math.abs(agent.vx) + Math.abs(agent.vz) > 0.05) {
        ctx.strokeStyle = theme.accentHi; ctx.beginPath(); ctx.moveTo(ax, az); ctx.lineTo(ax + agent.vx * 2.2, az + agent.vz * 2.2); ctx.stroke();
      }
    }
  }

  function makeBarRow(label, ratio, valueText, goldFill = false) {
    const pct = Math.round(Math.max(0, Math.min(1, ratio)) * 100);
    return el('div', { className: 'ft-ai-bar-row' },
      el('div', { className: 'ft-ai-bar-hd' }, el('span', {}, label), el('span', { className: 'ft-ai-muted' }, valueText)),
      el('div', { className: 'ft-ai-bar-bg' }, el('div', { className: goldFill ? 'ft-ai-bar-fill gold' : 'ft-ai-bar-fill', style: { width: `${pct}%` } })),
    );
  }

  function renderAiView() {
    const { calm, suspicious, alerted } = aiSnapshot.alertness;
    const totalAlert = Math.max(1, calm + suspicious + alerted);
    const kpiGrid = el('div', { className: 'ft-ai-grid' },
      el('div', { className: 'ft-ai-kpi', dataset: { aiMetric: 'agentCount' } }, el('span', { className: 'ft-ai-kl' }, '群集智能体'), el('span', { className: 'ft-ai-kv' }, `${aiSnapshot.agentCount}`)),
      el('div', { className: 'ft-ai-kpi', dataset: { aiMetric: 'stepMs' } }, el('span', { className: 'ft-ai-kl' }, '单帧步进耗时'), el('span', { className: 'ft-ai-kv' }, `${aiSnapshot.stepMs.toFixed(2)} ms`)),
      el('div', { className: 'ft-ai-kpi' }, el('span', { className: 'ft-ai-kl' }, '批调度模式'), el('span', { className: 'ft-ai-kv' }, aiSnapshot.workerMode)),
      el('div', { className: 'ft-ai-kpi' }, el('span', { className: 'ft-ai-kl' }, '活跃听觉脉冲'), el('span', { className: 'ft-ai-kv' }, `${aiSnapshot.soundPulses.length}`)),
    );
    const alertSec = el('div', { className: 'ft-ai-sec', dataset: { aiSection: 'alertness' } },
      el('div', { className: 'ft-ai-st' }, el('span', {}, '警戒态分布'), el('span', { className: 'ft-ai-muted' }, `总计 ${calm + suspicious + alerted}`)),
      el('div', { className: 'ft-ai-stack' },
        el('div', { className: 'ft-ai-seg-calm', style: { width: `${(calm / totalAlert) * 100}%` } }),
        el('div', { className: 'ft-ai-seg-susp', style: { width: `${(suspicious / totalAlert) * 100}%` } }),
        el('div', { className: 'ft-ai-seg-alert', style: { width: `${(alerted / totalAlert) * 100}%` } })),
      el('div', { className: 'ft-ai-leg' }, el('span', {}, `平稳 ${calm}`), el('span', {}, `怀疑 ${suspicious}`), el('span', {}, `警戒 ${alerted}`)),
    );
    radarCanvas = el('canvas', { className: 'ft-ai-radar', width: 300, height: 116, dataset: { aiRadar: '1' } });
    const radarSec = el('div', { className: 'ft-ai-sec' },
      el('div', { className: 'ft-ai-st' }, el('span', {}, '群集流场 / 避障雷达'), el('span', { className: 'ft-ai-muted' }, `${aiSnapshot.agents.length} 采样`)),
      radarCanvas,
    );
    const pulseRows = aiSnapshot.soundPulses.length > 0
      ? aiSnapshot.soundPulses.map((p) => el('div', { className: 'ft-ai-log-row' },
        el('span', {}, `${p.source} · ${p.loudnessDb.toFixed(0)}dB`), el('span', { className: 'ft-ai-muted' }, `遮挡 ${Math.round(p.occlusionFactor * 100)}% · ${p.ageSec.toFixed(1)}s`)))
      : [el('div', { className: 'ft-ai-muted' }, '暂无活跃听觉脉冲事件')];
    contentHost.append(kpiGrid, alertSec, radarSec, el('div', { className: 'ft-ai-sec', dataset: { aiSection: 'soundLog' } },
      el('div', { className: 'ft-ai-st' }, el('span', {}, '听觉感知脉冲日志')), el('div', { className: 'ft-ai-log', dataset: { aiSoundLog: '1' } }, ...pulseRows)));
    drawCrowdRadar();
  }

  function renderAnimView() {
    radarCanvas = null;
    const stateLabel = animSnapshot.nextState ? `${animSnapshot.stateName} → ${animSnapshot.nextState}` : animSnapshot.stateName;
    const stateSec = el('div', { className: 'ft-ai-sec', dataset: { animSection: 'state' } },
      el('div', { className: 'ft-ai-st' }, el('span', {}, '动画状态机'), el('span', { className: 'ft-ai-muted' }, animSnapshot.blendMode)),
      el('div', { className: 'ft-ai-grid' },
        el('div', { className: 'ft-ai-kpi' }, el('span', { className: 'ft-ai-kl' }, '当前状态'), el('span', { className: 'ft-ai-kv' }, stateLabel)),
        el('div', { className: 'ft-ai-kpi' }, el('span', { className: 'ft-ai-kl' }, '同步相位'), el('span', { className: 'ft-ai-kv' }, `${Math.round(animSnapshot.syncPhase * 100)}%`))),
      makeBarRow('状态过渡进度', animSnapshot.transitionProgress, `${Math.round(animSnapshot.transitionProgress * 100)}%`, false),
    );
    const clipNodes = animSnapshot.blendClips.length > 0 ? animSnapshot.blendClips.map((c) => makeBarRow(c.name, c.weight, `${Math.round(c.weight * 100)}%`, false)) : [el('div', { className: 'ft-ai-muted' }, '等待 BlendTree 权重数据')];
    const layerNodes = animSnapshot.layerMasks.length > 0 ? animSnapshot.layerMasks.map((l) => makeBarRow(`${l.name} (${l.mode})`, l.weight, `${Math.round(l.weight * 100)}%`, true)) : [el('div', { className: 'ft-ai-muted' }, '等待上下半身分层蒙版数据')];
    const notifyNodes = animSnapshot.recentNotifies.length > 0
      ? animSnapshot.recentNotifies.map((n) => el('div', { className: 'ft-ai-log-row' }, el('span', {}, `${n.name} [${n.kind}]`), el('span', { className: 'ft-ai-muted' }, `${n.timeSec.toFixed(2)}s`)))
      : [el('div', { className: 'ft-ai-muted' }, '暂无近期 AnimNotify 触发记录')];
    contentHost.append(
      stateSec,
      el('div', { className: 'ft-ai-sec', dataset: { animSection: 'blend' } }, el('div', { className: 'ft-ai-st' }, el('span', {}, '1D/2D BlendTree 片段权重')), ...clipNodes),
      el('div', { className: 'ft-ai-sec', dataset: { animSection: 'layers' } }, el('div', { className: 'ft-ai-st' }, el('span', {}, '上下半身分层蒙版')), ...layerNodes),
      el('div', { className: 'ft-ai-sec', dataset: { animSection: 'notifies' } }, el('div', { className: 'ft-ai-st' }, el('span', {}, 'AnimNotify 事件流')), el('div', { className: 'ft-ai-log' }, ...notifyNodes)),
    );
  }

  function renderContent() { if (!disposed && contentHost && doc) { clearDomChildren(contentHost); if (activeTab === 'ai') renderAiView(); else renderAnimView(); } }
  function syncOpenClass() { if (frame?.root) { frame.root.classList?.toggle?.('open', openState); if (frame.root.style) frame.root.style.display = openState ? 'flex' : 'none'; } }

  if (doc && container) {
    injectAiAnimStyles(doc);
    frame = createFtPanelFrame({
      container, doc, windowObj: windowObject, windowManager, panelId, title, icon: 'spark', badge: 'AI/ANIM',
      className: 'ft-ai-anim-win', minWidth: 316, minHeight: 220,
      onClose: () => { openState = false; syncOpenClass(); onOpenChange?.(false); },
    });
    if (frame.root?.dataset) frame.root.dataset.ftAiAnimDebugPanel = '1';
    bodyWrap = el('div', { className: 'ft-ai-body' });
    tabSwitch = createFtSegmentedGroup({
      doc, fieldKey: 'aiAnimTab', value: activeTab,
      options: [{ value: 'ai', label: 'AI 群集与感知' }, { value: 'anim', label: '动画状态机与混合' }],
      onChange: (nextTab) => { activeTab = nextTab === 'anim' ? 'anim' : 'ai'; renderContent(); },
    });
    contentHost = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px' }, dataset: { aiAnimContent: '1' } });
    bodyWrap.append(tabSwitch.element, contentHost);
    frame.body.appendChild(bodyWrap);
    unsubscribeTheme = subscribeFtUiTheme(() => { if (!disposed && activeTab === 'ai') drawCrowdRadar(); });
    syncOpenClass(); renderContent();
  }

  return {
    get root() { return frame?.root || null; },
    get frame() { return frame; },
    open() { if (disposed) return false; openState = true; syncOpenClass(); renderContent(); onOpenChange?.(true); return true; },
    close() { if (disposed) return false; openState = false; syncOpenClass(); onOpenChange?.(false); return false; },
    toggle() { return openState ? this.close() : this.open(); },
    isOpen: () => openState,
    setTab(tab) { activeTab = tab === 'anim' ? 'anim' : 'ai'; tabSwitch?.setValue(activeTab); renderContent(); return activeTab; },
    getTab: () => activeTab,
    updateAiSnapshot(next) { aiSnapshot = normalizeFtAiDebugSnapshot(next); if (activeTab === 'ai') renderContent(); return aiSnapshot; },
    updateAnimSnapshot(next) { animSnapshot = normalizeFtAnimDebugSnapshot(next); if (activeTab === 'anim') renderContent(); return animSnapshot; },
    updateSnapshot(payload = {}) {
      if (payload?.ai) aiSnapshot = normalizeFtAiDebugSnapshot(payload.ai);
      else if (payload?.$schema === FT_AI_DEBUG_SNAPSHOT_SCHEMA || payload?.agentCount !== undefined) aiSnapshot = normalizeFtAiDebugSnapshot(payload);
      if (payload?.anim) animSnapshot = normalizeFtAnimDebugSnapshot(payload.anim);
      renderContent();
    },
    getState: () => ({ open: openState, activeTab, aiSnapshot, animSnapshot }),
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribeTheme?.(); unsubscribeTheme = null;
      frame?.dispose?.(); frame = null; bodyWrap = null; contentHost = null; radarCanvas = null;
    },
  };
}
