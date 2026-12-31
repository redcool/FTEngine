// FtFrameDebuggerPanel.js — 基于 SFC 管线断点的图形帧调试器（统一 FtPanelFrame 32px [▾][↺][×] + 100% FtUiTokens 零旧蓝 · F10 · <=350L）。
// 零 Three.js 依赖、零侵入底层 Shader、0 动态 HTML 拼接、0 Emoji、--release 0 B 物理剥离。

import { injectFtUiTokens } from './ui-core/FtUiTokens.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';
import { createFrameDebuggerPreviewWidget, resolvePassFramebufferInfo } from './FtFrameDebuggerPreview.js';

const STYLE_ELEMENT_ID = 'ft-frame-debugger-panel-style-v2';

const DEFAULT_CHANNEL_MODES = Object.freeze([
  { id: 'lit', label: '最终色' }, { id: 'ss_shadow', label: '屏幕阴影' },
  { id: 'contact_shadow', label: 'GTAO接触影' }, { id: 'normals', label: '世界法线' },
  { id: 'meshlet', label: 'Cluster簇' }, { id: 'lod', label: '微LOD' },
  { id: 'material', label: '材质ID' }, { id: 'uv', label: 'UV网格' },
]);

function ensureFrameDebuggerStyles(documentObject) {
  if (!documentObject) return;
  injectFtUiTokens(documentObject);
  if (documentObject.getElementById?.(STYLE_ELEMENT_ID)) return;
  const styleElement = documentObject.createElement('style');
  styleElement.id = STYLE_ELEMENT_ID;
  styleElement.textContent = `
.ft-pframe.ft-fd-panel{bottom:14px;left:50%;transform:translateX(-50%);width:820px;max-width:calc(100vw - 24px);height:420px;z-index:var(--z-dock-panel,400);pointer-events:auto;}
.ft-fd-toolbar{display:flex;align-items:center;gap:7px;padding:6px 10px;border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));background:var(--ft-bg-1,#17191C);flex-shrink:0;}
.ft-fd-slider{flex:1;accent-color:var(--ft-gold,#C49B5C);}
.ft-fd-btn{cursor:pointer;padding:3px 8px;border-radius:5px;border:1px solid var(--ft-border,rgba(222,217,206,.18));background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);font-size:11px;white-space:nowrap;}
.ft-fd-btn.active{background:var(--ft-gold-bg,rgba(196,155,92,.22));border-color:var(--ft-gold,#C49B5C);color:var(--ft-gold,#C49B5C);font-weight:600;}
.ft-fd-btn:hover{border-color:var(--ft-border-focus,rgba(90,143,163,.62));}
.ft-fd-body{display:grid;grid-template-columns:1.05fr 1.15fr;flex:1;min-height:0;overflow:hidden;}
.ft-fd-events{overflow-y:auto;border-right:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));padding:6px 8px;display:flex;flex-direction:column;gap:3px;}
.ft-fd-row{cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 7px;border-radius:5px;background:var(--ft-bg-1,#17191C);border:1px solid transparent;color:var(--ft-text-1,#DED9CE);}
.ft-fd-row:hover{border-color:var(--ft-border-focus,rgba(90,143,163,.45));background:var(--ft-bg-3,#24282D);}
.ft-fd-row.selected{background:var(--ft-gold-bg,rgba(196,155,92,.2));border-color:var(--ft-gold,#C49B5C);color:var(--ft-text-1,#DED9CE);font-weight:600;}
.ft-fd-row.disabled{opacity:.45;}
.ft-fd-detail{overflow-y:auto;padding:8px 10px;display:flex;flex-direction:column;gap:6px;min-height:0;}
.ft-fd-box{padding:5px 7px;border-radius:6px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));font-family:ui-monospace,Consolas,monospace;font-size:10.3px;line-height:1.45;white-space:pre-wrap;word-break:break-word;color:var(--ft-text-1,#DED9CE);}
.ft-fd-channels{display:flex;flex-wrap:wrap;gap:4px;}
.ft-fd-preview-wrap{display:flex;flex-direction:column;gap:4px;padding:6px;border-radius:7px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border,rgba(222,217,206,.14));}
.ft-fd-preview-cap{font-size:10.3px;color:var(--ft-accent-hi,#72A6B9);font-family:ui-monospace,Consolas,monospace;line-height:1.35;}
.ft-fd-preview-canvas{width:100%;height:auto;max-height:158px;object-fit:contain;border-radius:5px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.12));display:block;}
.ft-fd-mat-legend{display:flex;flex-wrap:wrap;gap:4px 6px;padding-top:3px;font-size:10px;color:var(--ft-text-2,#9A968D);}
.ft-fd-mat-chip{display:inline-flex;align-items:center;gap:3px;padding:1px 5px;border-radius:4px;background:var(--ft-bg-2,#1D2024);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.12));}
.ft-fd-mat-chip i{display:inline-block;width:8px;height:8px;border-radius:2px;}`;
  (documentObject.head || documentObject.documentElement)?.appendChild?.(styleElement);
}

/** 创建基于 SFC 断点驱动的图形 Frame Debugger 面板（统一 FtPanelFrame 32px [▾][↺][×]）。 */
export function createFtFrameDebuggerPanel({
  pipelineControl,
  container = typeof document !== 'undefined' ? document.body : null,
  windowObject = typeof window !== 'undefined' ? window : null,
  windowManager = null,
  panelId = 'ft_frame_debugger',
  initiallyOpen = false,
  enableHotkeyF10 = true,
  channelModes = DEFAULT_CHANNEL_MODES,
  onViewModeChange = null,
  onVisibilityChange = null,
} = {}) {
  if (!pipelineControl || typeof pipelineControl.listFeatures !== 'function') {
    throw new TypeError('FtFrameDebuggerPanel: missing valid pipelineControl');
  }

  let activePipeline = pipelineControl, isOpen = Boolean(initiallyOpen), isCapturing = false;
  let selectedStepIndex = -1, currentChannelMode = 'lit', disposed = false;
  const documentObject = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let frame = null, panelElement = null, captureButton = null, stepSlider = null, stepCounterLabel = null;
  let eventListElement = null, detailInfoBox = null, detailChannelBox = null, previewWidget = null, unsubscribePipeline = null;

  function getActiveFeatures() { return activePipeline.listFeatures().filter((feature) => feature.enabled); }

  function applyBreakpointForStep(stepIndex) {
    const activeFeatures = getActiveFeatures();
    if (!isCapturing || activeFeatures.length === 0) {
      activePipeline.clearAllInterrupts?.(); selectedStepIndex = -1; return null;
    }
    const clampedIndex = Math.max(0, Math.min(activeFeatures.length - 1, stepIndex | 0));
    selectedStepIndex = clampedIndex;
    const targetFeature = activeFeatures[clampedIndex];
    activePipeline.clearAllInterrupts?.();
    activePipeline.setFeatureInterrupt(targetFeature.id, true);
    return targetFeature;
  }

  function startCapture(initialStep = null) {
    const activeFeatures = getActiveFeatures();
    isCapturing = true;
    const targetIndex = initialStep !== null ? initialStep : Math.max(0, activeFeatures.length - 1);
    const selected = applyBreakpointForStep(targetIndex);
    renderPanel();
    return selected;
  }

  function stopCapture() {
    isCapturing = false; selectedStepIndex = -1;
    activePipeline.clearAllInterrupts?.();
    if (currentChannelMode !== 'lit') { currentChannelMode = 'lit'; onViewModeChange?.('lit'); }
    renderPanel();
  }

  function selectStep(stepIndex) {
    if (!isCapturing) isCapturing = true;
    const selected = applyBreakpointForStep(stepIndex);
    renderPanel();
    return selected;
  }

  const stepPrevious = () => selectStep(Math.max(0, selectedStepIndex - 1));
  const stepNext = () => selectStep(Math.min(Math.max(0, getActiveFeatures().length - 1), selectedStepIndex + 1));
  function setChannelMode(modeId) { currentChannelMode = String(modeId || 'lit'); onViewModeChange?.(currentChannelMode); renderPanel(); }

  function getSnapshot() {
    const activeFeatures = getActiveFeatures();
    const timingsById = new Map(activePipeline.getPassTimings().map((item) => [item.id, item]));
    const selectedFeature = selectedStepIndex >= 0 ? (activeFeatures[selectedStepIndex] || null) : null;
    const selectedTiming = selectedFeature ? (timingsById.get(selectedFeature.id) || null) : null;
    return {
      isOpen, isCapturing, selectedStepIndex, totalActiveSteps: activeFeatures.length,
      selectedFeature, selectedTiming, channelMode: currentChannelMode,
      boundTargets: activePipeline.blackboard?.listTargetNames?.() || [],
      steps: activeFeatures.map((feature, index) => ({
        index, id: feature.id, label: feature.label, type: feature.type,
        gpuMs: timingsById.get(feature.id)?.gpuMs || 0, cpuMs: timingsById.get(feature.id)?.cpuMs || 0,
      })),
    };
  }

  function renderPanel() {
    if (!panelElement || disposed) return;
    panelElement.style.display = isOpen ? 'flex' : 'none';
    if (!isOpen) return;

    const snapshot = getSnapshot();
    captureButton.classList.toggle('active', snapshot.isCapturing);
    captureButton.textContent = snapshot.isCapturing ? '停止单步捕获' : '开启单步捕获';

    stepSlider.min = '0'; stepSlider.max = String(Math.max(0, snapshot.totalActiveSteps - 1));
    stepSlider.value = String(Math.max(0, snapshot.selectedStepIndex));
    stepSlider.disabled = !snapshot.isCapturing || snapshot.totalActiveSteps === 0;
    stepCounterLabel.textContent = snapshot.isCapturing ? `步 ${snapshot.selectedStepIndex + 1}/${snapshot.totalActiveSteps}` : `就绪 (${snapshot.totalActiveSteps} Pass)`;

    eventListElement.textContent = '';
    for (const step of snapshot.steps) {
      const rowElement = documentObject.createElement('div');
      rowElement.className = `ft-fd-row${snapshot.isCapturing && step.index === snapshot.selectedStepIndex ? ' selected' : ''}`;
      const labelSpan = documentObject.createElement('span'); labelSpan.textContent = `${step.index + 1}. ${step.label}`;
      const timeSpan = documentObject.createElement('span');
      timeSpan.style.fontFamily = 'ui-monospace,Consolas,monospace';
      timeSpan.style.color = 'var(--ft-play-hi,#70AE90)';
      timeSpan.textContent = step.gpuMs > 0.001 ? `${step.gpuMs.toFixed(2)}ms` : `${step.cpuMs.toFixed(2)}ms`;
      rowElement.append(labelSpan, timeSpan);
      rowElement.addEventListener('click', () => selectStep(step.index));
      eventListElement.appendChild(rowElement);
    }

    const fbInfo = snapshot.selectedFeature ? resolvePassFramebufferInfo(snapshot.selectedFeature.id, currentChannelMode) : null;
    if (snapshot.selectedFeature) {
      const timing = snapshot.selectedTiming;
      detailInfoBox.textContent = [
        `断点 Pass: ${snapshot.selectedFeature.id} (${snapshot.selectedFeature.type})`,
        `耗时: GPU ${(timing?.gpuMs || 0).toFixed(3)}ms · CPU ${(timing?.cpuMs || 0).toFixed(3)}ms`,
        `目标帧缓存: ${fbInfo.rtLabel}`,
      ].join('\n');
    } else {
      detailInfoBox.textContent = `就绪 (${snapshot.boundTargets.length} 张黑板 RT) · 点左侧任意 Pass 冻结并显示该步帧缓存。`;
    }

    detailChannelBox.textContent = '';
    for (const channel of channelModes) {
      const channelButton = documentObject.createElement('button');
      channelButton.type = 'button';
      channelButton.className = `ft-fd-btn${currentChannelMode === channel.id ? ' active' : ''}`;
      channelButton.textContent = channel.label;
      channelButton.addEventListener('click', () => setChannelMode(channel.id));
      detailChannelBox.appendChild(channelButton);
    }
    previewWidget?.updateMeta({ selectedFeature: snapshot.selectedFeature, isCapturing: snapshot.isCapturing, channelMode: currentChannelMode });
  }

  function setPipelineControl(nextPipeline) {
    unsubscribePipeline?.();
    activePipeline = nextPipeline;
    if (isCapturing) applyBreakpointForStep(selectedStepIndex);
    unsubscribePipeline = activePipeline.onChange(() => { if (isOpen && !disposed) renderPanel(); });
    if (isOpen && !disposed) renderPanel();
  }

  function open() {
    isOpen = true;
    if (windowManager?.allPanelsHidden) windowManager.setAllPanelsHidden(false);
    onVisibilityChange?.(true);
    renderPanel();
    windowManager?.bringToFront?.(panelId);
  }
  function close() { if (isCapturing) stopCapture(); isOpen = false; onVisibilityChange?.(false); renderPanel(); }
  function toggle() { if (isOpen) close(); else open(); }

  function handleKeyDown(event) {
    if (disposed) return;
    if (enableHotkeyF10 && event?.key === 'F10') { event.preventDefault?.(); toggle(); }
    else if (isOpen && isCapturing && event?.key === 'ArrowLeft') { event.preventDefault?.(); stepPrevious(); }
    else if (isOpen && isCapturing && event?.key === 'ArrowRight') { event.preventDefault?.(); stepNext(); }
  }

  setPipelineControl(pipelineControl);

  if (documentObject && container) {
    ensureFrameDebuggerStyles(documentObject);
    const createToolbarButton = (label, onClick) => {
      const button = documentObject.createElement('button');
      button.type = 'button'; button.className = 'ft-fd-btn'; button.textContent = label;
      button.addEventListener('click', onClick);
      return button;
    };
    frame = createFtPanelFrame({
      container, doc: documentObject, windowObj: windowObject, panelId, title: 'Frame Debugger · 帧调试器', icon: 'bug', shortcut: 'F10',
      className: 'ft-fd-panel', windowManager, minWidth: 460, minHeight: 200, maxWidth: 1180, onClose: () => close(),
    });
    panelElement = frame.root;
    panelElement.id = 'ft-frame-debugger-panel';

    const toolbar = documentObject.createElement('div');
    toolbar.className = 'ft-fd-toolbar';
    captureButton = createToolbarButton('', () => (isCapturing ? stopCapture() : startCapture()));
    const previousButton = createToolbarButton('← 上一步', () => stepPrevious());
    stepSlider = documentObject.createElement('input'); stepSlider.type = 'range'; stepSlider.className = 'ft-fd-slider';
    stepSlider.addEventListener('input', () => selectStep(Number(stepSlider.value)));
    const nextButton = createToolbarButton('下一步 →', () => stepNext());
    stepCounterLabel = documentObject.createElement('span');
    stepCounterLabel.style.cssText = 'font-family:ui-monospace,Consolas,monospace;color:var(--ft-text-2,#9A968D);white-space:nowrap;';
    toolbar.append(captureButton, previousButton, stepSlider, nextButton, stepCounterLabel);

    const bodyElement = documentObject.createElement('div'); bodyElement.className = 'ft-fd-body';
    eventListElement = documentObject.createElement('div'); eventListElement.className = 'ft-fd-events';
    const detailElement = documentObject.createElement('div'); detailElement.className = 'ft-fd-detail';
    detailInfoBox = documentObject.createElement('div'); detailInfoBox.className = 'ft-fd-box';
    detailChannelBox = documentObject.createElement('div'); detailChannelBox.className = 'ft-fd-channels';
    previewWidget = createFrameDebuggerPreviewWidget(documentObject);
    detailElement.append(detailInfoBox, detailChannelBox, previewWidget.element);
    bodyElement.append(eventListElement, detailElement);
    frame.body.append(toolbar, bodyElement);
    renderPanel();
  }

  if (windowObject && typeof windowObject.addEventListener === 'function') windowObject.addEventListener('keydown', handleKeyDown);

  return {
    open, close, toggle, startCapture, stopCapture,
    selectStep, stepPrevious, stepNext, setChannelMode, setPipelineControl,
    capturePreviewFrame: (sourceCanvas, options) => (isOpen && !disposed && previewWidget ? previewWidget.captureFromSourceCanvas(sourceCanvas, options) : false),
    refresh: renderPanel, getSnapshot,
    get isOpen() { return isOpen; },
    get isCapturing() { return isCapturing; },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (isCapturing) activePipeline.clearAllInterrupts?.();
      unsubscribePipeline?.();
      windowObject?.removeEventListener?.('keydown', handleKeyDown);
      frame?.dispose?.();
      frame = null; panelElement = null;
    },
  };
}
