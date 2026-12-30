// FtEditorTheme.js — FTEditor 全局统一暗色主题与 WebAG 同款圆角暗蓝滚动条样式表（<=200L · 0 innerHTML · --release 0 B 物理剥离）。
// 严格位于 FTEngine/editor/ 内，一键为全站 FTEditor 面板与展示控制台注入克制、统一的商业级 Unity/UE 暗色视觉语言。

export const FT_EDITOR_THEME_STYLE_ID = 'ft-editor-webag-theme-v1';

export const FT_WEBAG_SCROLLBAR_TOKENS = Object.freeze({
  widthPx: 10,
  heightPx: 10,
  trackBg: '#0f1219',
  thumbBg: '#2a3754',
  thumbHoverBg: '#3e5380',
  thumbActiveBg: '#4b77f5',
});

/** 生成 FTEditor 统一暗色主题与 WebAG 滚动条完整 CSS 文本。 */
export function buildFtEditorThemeCss() {
  return `
:root {
  --ft-ed-bg: #0c111d;
  --ft-ed-surface: rgba(13, 19, 32, 0.96);
  --ft-ed-card: rgba(18, 26, 43, 0.86);
  --ft-ed-hover: rgba(42, 55, 84, 0.55);
  --ft-ed-border: rgba(148, 163, 184, 0.18);
  --ft-ed-border-strong: rgba(75, 119, 245, 0.52);
  --ft-ed-text: #e2e8f0;
  --ft-ed-muted: #94a3b8;
  --ft-ed-accent: #4b77f5;
  --ft-ed-cyan: #38bdf8;
  --ft-ed-ok: #34d399;
  --ft-ed-warn: #fbbf24;
  --ft-ed-danger: #f87171;
}
* {
  scrollbar-width: thin;
  scrollbar-color: #2a3754 #0f1219;
}
::-webkit-scrollbar {
  width: 10px;
  height: 10px;
}
::-webkit-scrollbar-track {
  background: #0f1219;
  border-radius: 99px;
}
::-webkit-scrollbar-thumb {
  background: #2a3754;
  border-radius: 99px;
  border: 2px solid #0f1219;
}
::-webkit-scrollbar-thumb:hover {
  background: #3e5380;
}
::-webkit-scrollbar-thumb:active {
  background: #4b77f5;
}
::-webkit-scrollbar-corner {
  background: #0f1219;
}
.ft-outl-win, .ft-insp-win {
  background: var(--ft-ed-surface) !important;
  border: 1px solid rgba(148, 163, 184, 0.24) !important;
  border-radius: 9px !important;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.62) !important;
}
.ft-outl-hdr, .ft-insp-hdr, .ft-sinsp-hdr {
  background: #111829 !important;
  border-bottom: 1px solid rgba(148, 163, 184, 0.18) !important;
}
.ft-outl-grp, .ft-insp-sec, .ft-sinsp-sec {
  background: var(--ft-ed-card) !important;
  border: 1px solid rgba(148, 163, 184, 0.16) !important;
  border-radius: 7px !important;
}
.ft-outl-grp-h {
  background: rgba(24, 34, 54, 0.85) !important;
  color: #cbd5e1 !important;
  border-bottom: 1px solid rgba(148, 163, 184, 0.12);
}
.ft-outl-item.selected {
  background: rgba(75, 119, 245, 0.28) !important;
  border-color: rgba(75, 119, 245, 0.68) !important;
}
.ft-ctx-menu {
  position: fixed;
  z-index: 23000;
  min-width: 214px;
  max-width: 288px;
  padding: 5px;
  border-radius: 8px;
  background: rgba(13, 18, 29, 0.97);
  border: 1px solid rgba(148, 163, 184, 0.26);
  box-shadow: 0 16px 38px rgba(0, 0, 0, 0.68);
  backdrop-filter: blur(12px);
  color: #e2e8f0;
  font: 12px/1.38 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
  user-select: none;
}
.ft-ctx-hdr {
  padding: 4px 8px 5px;
  margin-bottom: 3px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.16);
  font-size: 10.8px;
  font-weight: 700;
  color: #93c5fd;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ft-ctx-item {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 5px 8px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: #e2e8f0;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.ft-ctx-item:hover:not(:disabled) {
  background: rgba(75, 119, 245, 0.28);
  color: #ffffff;
}
.ft-ctx-item.danger {
  color: #fca5a5;
}
.ft-ctx-item.danger:hover:not(:disabled) {
  background: rgba(239, 68, 68, 0.24);
  color: #fecaca;
}
.ft-ctx-item:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}
.ft-ctx-kbd {
  font: 10.5px ui-monospace, Consolas, monospace;
  color: #94a3b8;
  flex-shrink: 0;
}
.ft-ctx-sep {
  height: 1px;
  margin: 4px 6px;
  background: rgba(148, 163, 184, 0.16);
}
`.trim();
}

/** 幂等向目标 Document 注入 FTEditor 暗色主题与 WebAG 滚动条样式（无 head 的极简 Mock DOM 安全无副作用）。 */
export function injectFtEditorTheme(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc || typeof doc.createElement !== 'function') return null;
  if (typeof doc.getElementById === 'function') {
    const existing = doc.getElementById(FT_EDITOR_THEME_STYLE_ID);
    if (existing) return existing;
  }
  const mountTarget = doc.head || doc.documentElement || null;
  if (!mountTarget || typeof mountTarget.appendChild !== 'function') return null;
  const styleEl = doc.createElement('style');
  styleEl.id = FT_EDITOR_THEME_STYLE_ID;
  styleEl.textContent = buildFtEditorThemeCss();
  mountTarget.appendChild(styleEl);
  return styleEl;
}
