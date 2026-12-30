// FtEditorTheme.js — FTEditor 统一主题门面（完全复用 ui-core/FtUiTokens.js · 默认 song_dunhuang 宋韵敦煌 · 100% 向后兼容 <=65L）。
// 严格位于 FTEngine/editor/ 内，--release 0 B 物理剥离；0 盘符、0 空 catch、0 动态 HTML 拼接、0 隐式窗口监听副作用。

import {
  FT_UI_THEME_STYLE_ID,
  FT_UI_THEME_STORAGE_KEY,
  FT_UI_THEME_MSG_TYPE,
  FT_UI_DEFAULT_THEME_ID,
  FT_UI_Z_INDEX,
  FT_UI_THEMES,
  listFtUiThemes,
  resolveFtUiThemeId,
  getActiveFtUiTheme,
  buildFtUiThemeCss,
  injectFtUiTokens,
  applyFtUiTheme,
  subscribeFtUiTheme,
  bindFtUiThemeSync,
  createFtThemeSelector,
} from './ui-core/FtUiTokens.js';

export const FT_EDITOR_THEME_STYLE_ID = FT_UI_THEME_STYLE_ID;

/** 保持既有 WebAG 滚动条基准常量导出（对应 studio_slate 对照主题，确保历史单测 100% 兼容）。 */
export const FT_WEBAG_SCROLLBAR_TOKENS = Object.freeze({
  widthPx: 10,
  heightPx: 10,
  trackBg: '#0f1219',
  thumbBg: '#2a3754',
  thumbHoverBg: '#3e5380',
  thumbActiveBg: '#4b77f5',
});

export {
  FT_UI_THEME_STYLE_ID,
  FT_UI_THEME_STORAGE_KEY,
  FT_UI_THEME_MSG_TYPE,
  FT_UI_DEFAULT_THEME_ID,
  FT_UI_Z_INDEX,
  FT_UI_THEMES,
  listFtUiThemes,
  resolveFtUiThemeId,
  getActiveFtUiTheme,
  applyFtUiTheme,
  subscribeFtUiTheme,
  bindFtUiThemeSync,
  createFtThemeSelector,
};

/** 生成包含 3 套可切换主题（默认 song_dunhuang + studio_slate + celadon_mist）与 WebAG 10px 滚动条的完整 CSS 文本。 */
export function buildFtEditorThemeCss() {
  return buildFtUiThemeCss();
}

/** 幂等注入多主题样式表并套用已保存主题（默认 song_dunhuang）；零隐式窗口监听副作用。 */
export function injectFtEditorTheme(doc = typeof document !== 'undefined' ? document : null, opts = null) {
  const styleEl = injectFtUiTokens(doc);
  if (!doc) return styleEl;
  const win = opts?.win || doc.defaultView || (typeof window !== 'undefined' ? window : null);
  const current = getActiveFtUiTheme(win, doc);
  if (doc.documentElement?.dataset && !doc.documentElement.dataset.ftTheme) {
    doc.documentElement.dataset.ftTheme = current.id;
  }
  return styleEl;
}
