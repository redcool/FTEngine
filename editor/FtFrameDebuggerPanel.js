// FtFrameDebuggerPanel.js — 基于 SFC 管线断点的图形帧调试器（对标 Unity Frame Debugger，F10 热键 · <=350L）。
// 零 Three.js 依赖、零侵入底层 Shader：
//   - 启用调试后按顺序枚举本帧 SFC 全部 Pass，支持步进滑块与 ←/→ 逐 Pass 单步回放（自动设置单点 interrupt 断点，实时展示执行到第 K 步的 _CameraColorTexture）；
//   - 右侧同步呈现该 Pass 的真硬件 GPU ms / CPU ms、当前黑板绑定的 Unity 规范 RT 清单与一键中间通道切换（最终色 / 屏幕阴影 / GTAO / 法线 / 簇 / LOD / 材质 ID）；
//   - 关闭调试自动清零全部断点并恢复正常渲染。

import { createFrameDebuggerPreviewWidget, resolvePassFramebufferInfo } from './FtFrameDebuggerPreview.js';

const STYLE_ELEMENT_ID = 'ft-frame-debugger-panel-style';

const DEFAULT_CHANNEL_MODES = Object.freeze([
  { id: 'lit', label: '最终色' }, { id: 'ss_shadow', label: '屏幕阴影' },
  { id: 'contact_shadow', label: 'GTAO接触影' }, { id: 'normals', label: '世界法线' },
  { id: 'meshlet', label: 'Cluster簇' }, { id: 'lod', label: '微LOD' },
  { id: 'material', label: '材质ID' }, { id: 'uv', label: 'UV网格' },
]);

function ensureFrameDebuggerStyles(documentObject) {
  if (!documentObject || documentObject.getElementById(STYLE_ELEMENT_ID)) return;
  const styleElement = documentObject.createElement('style');
  styleElement.id = STYLE_ELEMENT_ID;
  styleElement.textContent = `
.ft-fd-panel{position:fixed;bottom:14px;left:50%;transform:translateX(-50%);width:820px;max-width:calc(100vw - 24px);height:420px;z-index:38;display:flex;flex-direction:column;background:rgba(9,14,26,0.95);backdrop-filter:blur(12px);border:1px solid rgba(251,191,36,0.55);border-radius:11px;box-shadow:0 16px 40px rgba(0,0,0,0.68);color:#e2e8f0;font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;font-size:11.5px;pointer-events:auto;overflow:hidden;}
.ft-fd-head{display:flex;align-items:center;gap:8px;padding:7px 10px;border-bottom:1px solid rgba(148,163,184,0.22);background:rgba(15,23,42,0.92);}
.ft-fd-head b{color:#fbbf24;font-size:12.2px;white-space:nowrap;}
.ft-fd-slider{flex:1;accent-color:#f59e0b;}
.ft-fd-btn{cursor:pointer;padding:3px 8px;border-radius:5px;border:1px solid rgba(148,163,184,0.35);background:rgba(30,41,59,0.92);color:#e2e8f0;font-size:11px;white-space:nowrap;}
.ft-fd-btn.active{background:#b45309;border-color:#fbbf24;color:#fff;font-weight:600;}
.ft-fd-btn:hover{border-color:#fbbf24;}
.ft-fd-body{display:grid;grid-template-columns:1.05fr 1.15fr;flex:1;min-height:0;}
.ft-fd-events{overflow-y:auto;border-right:1px solid rgba(148,163,184,0.18);padding:6px 8px;display:flex;flex-direction:column;gap:3px;}
.ft-fd-row{cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 7px;border-radius:5px;background:rgba(15,23,42,0.65);border:1px solid transparent;}
.ft-fd-row:hover{border-color:rgba(251,191,36,0.4);}
.ft-fd-row.selected{background:rgba(180,83,9,0.35);border-color:#fbbf24;color:#fff;font-weight:600;}
.ft-fd-row.disabled{opacity:0.45;}
.ft-fd-detail{overflow-y:auto;padding:8px 10px;display:flex;flex-direction:column;gap:6px;min-height:0;}
.ft-fd-box{padding:5px 7px;border-radius:6px;background:rgba(15,23,42,0.75);border:1px solid rgba(148,163,184,0.18);font-family:ui-monospace,Consolas,monospace;font-size:10.3px;line-height:1.45;white-space:pre-wrap;word-break:break-word;}
.ft-fd-channels{display:flex;flex-wrap:wrap;gap:4px;}
.ft-fd-preview-wrap{display:flex;flex-direction:column;gap:4px;padding:6px;border-radius:7px;background:rgba(2,6,23,0.75);border:1px solid rgba(56,189,248,0.28);}
.ft-fd-preview-cap{font-size:10.3px;color:#7dd3fc;font-family:ui-monospace,Consolas,monospace;line-height:1.35;}
.ft-fd-preview-canvas{width:100%;height:auto;max-height:158px;object-fit:contain;border-radius:5px;background:#020617;border:1px solid rgba(148,163,184,0.2);display:block;}
.ft-fd-mat-legend{display:flex;flex-wrap:wrap;gap:4px 6px;padding-top:3px;font-size:10px;color:#cbd5e1;}
.ft-fd-mat-chip{display:inline-flex;align-items:center;gap:3px;padding:1px 5px;border-radius:4px;background:rgba(15,23,42,0.85);border:1px solid rgba(148,163,184,0.22);}
.ft-fd-mat-chip i{display:inline-block;width:8px;height:8px;border-radius:2px;}
`;
  documentObject.head.appendChild(styleElement);
}

/** 创建基于 SFC 断点驱动的图形 Frame Debugger 面板。 */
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
  let panelElement = null, captureButton = null, stepSlider = null, stepCounterLabel = null;
  let eventListElement = null, detailInfoBox = null, detailChannelBox = null, previewWidget = null, unsubscribePipeline = null;

  function getActiveFeatures() {
    return activePipeline.listFeatures().filter((feature) => feature.enabled);
  }

  function applyBreakpointForStep(stepIndex) {
    const activeFeatures = getActiveFeatures();
    if (!isCapturing || activeFeatures.length === 0) {
      activePipeline.clearAllInterrupts?.();
      selectedStepIndex = -1;
      return null;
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
    isCapturing = false;
    selectedStepIndex = -1;
    activePipeline.clearAllInterrupts?.();
    if (currentChannelMode !== 'lit') {
      currentChannelMode = 'lit';
      onViewModeChange?.('lit');
    }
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

  function setChannelMode(modeId) {
    currentChannelMode = String(modeId || 'lit');
    onViewModeChange?.(currentChannelMode);
    renderPanel();
  }

  function getSnapshot() {
    const activeFeatures = getActiveFeatures();
    const timingsById = new Map(activePipeline.getPassTimings().map((item) => [item.id, item]));
    const selectedFeature = selectedStepIndex >= 0 ? (activeFeatures[selectedStepIndex] || null) : null;
    const selectedTiming = selectedFeature ? (timingsById.get(selectedFeature.id) || null) : null;
    return {
      isOpen,
      isCapturing,
      selectedStepIndex,
      totalActiveSteps: activeFeatures.length,
      selectedFeature,
      selectedTiming,
      channelMode: currentChannelMode,
      boundTargets: activePipeline.blackboard?.listTargetNames?.() || [],
      steps: activeFeatures.map((feature, index) => ({
        index,
        id: feature.id,
        label: feature.label,
        type: feature.type,
        gpuMs: timingsById.get(feature.id)?.gpuMs || 0,
        cpuMs: timingsById.get(feature.id)?.cpuMs || 0,
      })),
    };
  }

  function renderPanel() {
    if (!panelElement || disposed) return;
    panelElement.style.display = isOpen ? 'flex' : 'none';
    if (!isOpen) return;

    const snapshot = getSnapshot();
    captureButton.classList.toggle('active', snapshot.isCapturing);
    captureButton.textContent = snapshot.isCapturing ? '⏹ 停止单步捕获' : '▶ 开启单步捕获';

    stepSlider.min = '0';
    stepSlider.max = String(Math.max(0, snapshot.totalActiveSteps - 1));
    stepSlider.value = String(Math.max(0, snapshot.selectedStepIndex));
    stepSlider.disabled = !snapshot.isCapturing || snapshot.totalActiveSteps === 0;
    stepCounterLabel.textContent = snapshot.isCapturing
      ? `步 ${snapshot.selectedStepIndex + 1}/${snapshot.totalActiveSteps}`
      : `就绪 (${snapshot.totalActiveSteps} Pass)`;

    eventListElement.textContent = '';
    for (const step of snapshot.steps) {
      const rowElement = documentObject.createElement('div');
      rowElement.className = `ft-fd-row${snapshot.isCapturing && step.index === snapshot.selectedStepIndex ? ' selected' : ''}`;
      const labelSpan = documentObject.createElement('span');
      labelSpan.textContent = `${step.index + 1}. ${step.label}`;
      const timeSpan = documentObject.createElement('span');
      timeSpan.style.fontFamily = 'ui-monospace,Consolas,monospace';
      timeSpan.style.color = '#34d399';
      timeSpan.textContent = step.gpuMs > 0.001 ? `${step.gpuMs.toFixed(2)}ms` : `${step.cpuMs.toFixed(2)}ms`;
      rowElement.append(labelSpan, timeSpan);
      rowElement.addEventListener('click', () => selectStep(step.index));
      eventListElement.appendChild(rowElement);
    }

    const fbInfo = snapshot.selectedFeature
      ? resolvePassFramebufferInfo(snapshot.selectedFeature.id, currentChannelMode)
      : null;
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
    previewWidget?.updateMeta({
      selectedFeature: snapshot.selectedFeature,
      isCapturing: snapshot.isCapturing,
      channelMode: currentChannelMode,
    });
  }

  function setPipelineControl(nextPipeline) {
    unsubscribePipeline?.();
    activePipeline = nextPipeline;
    if (isCapturing) applyBreakpointForStep(selectedStepIndex);
    unsubscribePipeline = activePipeline.onChange(() => {
      if (isOpen && !disposed) renderPanel();
    });
    if (isOpen && !disposed) renderPanel();
  }

  function open() {
    isOpen = true;
    if (windowManager?.allPanelsHidden) windowManager.setAllPanelsHidden(false);
    onVisibilityChange?.(true);
    renderPanel();
    windowManager?.bringToFront?.(panelId);
  }

  function close() {
    if (isCapturing) stopCapture();
    isOpen = false;
    onVisibilityChange?.(false);
    renderPanel();
  }

  function toggle() {
    if (isOpen) close();
    else open();
  }

  function handleKeyDown(event) {
    if (disposed) return;
    if (enableHotkeyF10 && event?.key === 'F10') {
      event.preventDefault?.();
      toggle();
    } else if (isOpen && isCapturing && event?.key === 'ArrowLeft') {
      event.preventDefault?.();
      stepPrevious();
    } else if (isOpen && isCapturing && event?.key === 'ArrowRight') {
      event.preventDefault?.();
      stepNext();
    }
  }

  setPipelineControl(pipelineControl);

  if (documentObject && container) {
    ensureFrameDebuggerStyles(documentObject);
    const createToolbarButton = (label, onClick) => {
      const button = documentObject.createElement('button');
      button.type = 'button';
      button.className = 'ft-fd-btn';
      button.textContent = label;
      button.addEventListener('click', onClick);
      return button;
    };
    panelElement = documentObject.createElement('div');
    panelElement.className = 'ft-fd-panel';
    panelElement.id = 'ft-frame-debugger-panel';

    const headerElement = documentObject.createElement('div');
    headerElement.className = 'ft-fd-head';
    const titleElement = documentObject.createElement('b');
    titleElement.textContent = '🔬 Frame Debugger (F10)';

    captureButton = createToolbarButton('', () => (isCapturing ? stopCapture() : startCapture()));
    const previousButton = createToolbarButton('← 上一步', () => stepPrevious());
    stepSlider = documentObject.createElement('input');
    stepSlider.type = 'range';
    stepSlider.className = 'ft-fd-slider';
    stepSlider.addEventListener('input', () => selectStep(Number(stepSlider.value)));
    const nextButton = createToolbarButton('下一步 →', () => stepNext());
    stepCounterLabel = documentObject.createElement('span');
    stepCounterLabel.style.cssText = 'font-family:ui-monospace,Consolas,monospace;color:#94a3b8;';
    const closeButton = createToolbarButton('✕', () => close());

    headerElement.append(titleElement, captureButton, previousButton, stepSlider, nextButton, stepCounterLabel, closeButton);

    const bodyElement = documentObject.createElement('div');
    bodyElement.className = 'ft-fd-body';
    eventListElement = documentObject.createElement('div');
    eventListElement.className = 'ft-fd-events';
    const detailElement = documentObject.createElement('div');
    detailElement.className = 'ft-fd-detail';
    detailInfoBox = documentObject.createElement('div');
    detailInfoBox.className = 'ft-fd-box';
    detailChannelBox = documentObject.createElement('div');
    detailChannelBox.className = 'ft-fd-channels';
    previewWidget = createFrameDebuggerPreviewWidget(documentObject);
    detailElement.append(detailInfoBox, detailChannelBox, previewWidget.element);
    bodyElement.append(eventListElement, detailElement);

    panelElement.append(headerElement, bodyElement);
    container.appendChild(panelElement);
    windowManager?.registerPanel?.(panelId, panelElement, {
      dragHandleEl: headerElement, bodyEl: bodyElement, injectHeaderControls: true,
      minWidth: 460, minHeight: 200, maxWidth: 1180,
    });
    renderPanel();
  }

  if (windowObject && typeof windowObject.addEventListener === 'function') {
    windowObject.addEventListener('keydown', handleKeyDown);
  }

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
      windowManager?.unregisterPanel?.(panelId);
      windowObject?.removeEventListener?.('keydown', handleKeyDown);
      panelElement?.remove?.();
      panelElement = null;
    },
  };
}
