// FtShowcaseHelpModal.js — 全站展示页统一右下角纯粹「？帮助」胶囊按钮与居中磨砂帮助弹窗（<=220L · 0 innerHTML）。
// 自动按当前 URL 匹配 showcase-catalog.js 模块元数据（简介/核心亮点/调参指南/快捷键速查），Esc 或点遮罩即关，dispose 严格 +0/+0。

import { flattenShowcaseFeatures } from '../showcase-catalog.js';

const CATALOG_FEATURES = flattenShowcaseFeatures();

const FT_VM_SHORTCUTS = Object.freeze([
  ['Alt + 左键拖拽', '围绕焦点环绕旋转相机'],
  ['Alt + 右键拖拽 / 滚轮', '平滑推拉缩放视距'],
  ['鼠标中键拖拽', '平行移动观察视口'],
  ['按住右键 + WASD / QE', 'UE5 自由穿模漫游飞行（Shift 加速）'],
  ['左键短按 / F 键', '拾取选中 3D 物体 / 平滑聚焦选中目标'],
  ['右键短按 (移动 ≤5px)', '弹出对象或场景上下文操作菜单'],
  ['O / I / F8 / Esc', '场景大纲 / 属性检视器 / JSON 配置 / 关闭弹窗'],
]);

const NATIVE_GAMEPLAY_SHORTCUTS = Object.freeze([
  ['WASD / 左摇杆', '角色前后左右移动'],
  ['鼠标移动 / 右键视角', '第三人称防晕相机环绕'],
  ['空格 / Shift', '跳跃 / 翻滚闪避或冲刺'],
  ['鼠标左键 / 右键', '轻重攻击、瞄准或交互技能'],
  ['Esc', '关闭帮助弹窗'],
]);

function mk(doc, tag, css = '', text = null) {
  const el = doc.createElement(tag);
  if (css) el.style.cssText = css;
  if (text !== null && text !== undefined) el.textContent = String(text);
  return el;
}

function clearEl(node) {
  while (node && node.firstChild) node.removeChild(node.firstChild);
}

/** 自动根据当前页面 URL 或显式 helpInfo 解析帮助弹窗结构化内容。 */
export function resolveShowcaseHelpInfo({ windowObj = null, doc = null, cameraMode = 'ft_vm', helpInfo = null } = {}) {
  const pathname = String(windowObj?.location?.pathname || '');
  const fileBase = pathname.split('/').pop() || '';
  const matched = fileBase
    ? CATALOG_FEATURES.find((f) => String(f.href || '').replace(/^\.\//, '').split('?')[0] === fileBase)
    : null;

  const base = {
    title: matched?.title || doc?.title || 'FTEngine 交互演示模块',
    badge: matched ? `${matched.domainIndex} · ${matched.domainName} · ${matched.badge}` : 'FTEngine Showcase',
    summary: matched?.summary || '本页面用于实机交互测试 FTEngine 对应子系统的渲染效果、性能指标与参数热更新响应。',
    metrics: Array.isArray(matched?.metrics) ? matched.metrics : ['60Hz 默认护温', 'DPR ≤ 1.5', '零构建原生 ESM'],
    paramsHint: matched?.paramsHint || '可通过页面控制面板或 FTEditor 检视器实时调节参数，底部操控条支持一键切换 60Hz 护温 / 120Hz / 无上限跑分。',
    shortcuts: cameraMode === 'native' ? NATIVE_GAMEPLAY_SHORTCUTS : FT_VM_SHORTCUTS,
  };
  return helpInfo && typeof helpInfo === 'object' ? { ...base, ...helpInfo } : base;
}

/** 创建全站统一右下角「？帮助」按钮与居中精美帮助弹窗（与底部操控条、选中属性浮卡严格 0 px² 重叠）。 */
export function createFtShowcaseHelpModal({
  doc = typeof document !== 'undefined' ? document : null,
  windowObj = typeof window !== 'undefined' ? window : null,
  parent = null,
  cameraMode = 'ft_vm',
  helpInfo = null,
  bottomPx = 10,
  rightPx = 14,
} = {}) {
  const hostEl = parent || doc?.body || null;
  if (!doc || typeof doc.createElement !== 'function' || !hostEl) {
    return { open() {}, close() {}, toggle() {}, setHelpInfo() {}, isOpen: () => false, getButtonElement: () => null, getModalElement: () => null, dispose() {} };
  }

  let disposed = false;
  let modalOpen = false;
  let curInfo = resolveShowcaseHelpInfo({ windowObj, doc, cameraMode, helpInfo });
  const posMode = (doc.body && hostEl !== doc.body) ? 'absolute' : 'fixed';

  const helpBtn = mk(
    doc,
    'button',
    `position:${posMode};right:${Math.max(8, Number(rightPx) || 14)}px;bottom:${Math.max(6, Number(bottomPx) || 10)}px;z-index:var(--z-viewport-hud,300);height:28px;padding:0 11px;border-radius:999px;border:1px solid var(--ft-border,rgba(222,217,206,0.22));background:var(--ft-surface,rgba(23,25,28,0.92));color:var(--ft-text-1,#DED9CE);font:600 11.5px/26px system-ui,"Segoe UI","Microsoft YaHei",sans-serif;cursor:pointer;box-shadow:0 6px 18px rgba(0,0,0,0.46);backdrop-filter:blur(8px);white-space:nowrap;user-select:none;`,
    '？ 帮助',
  );
  helpBtn.type = 'button';
  helpBtn.title = '查看当前页面功能简介、调参指南与快捷键说明';
  helpBtn.dataset.ftShowcaseHelpBtn = '1';

  const backdrop = mk(
    doc,
    'div',
    'position:fixed;inset:0;z-index:var(--z-modal-cmd,900);display:none;align-items:center;justify-content:center;padding:20px;background:rgba(10,11,13,0.68);backdrop-filter:blur(6px);',
  );
  backdrop.dataset.ftShowcaseHelpModal = '1';

  const card = mk(
    doc,
    'div',
    'width:min(560px,calc(100vw - 32px));max-height:min(78vh,640px);overflow-y:auto;padding:18px 20px;border-radius:12px;background:var(--ft-surface-menu,rgba(23,25,28,0.97));border:1px solid var(--ft-border-focus,rgba(90,143,163,0.55));box-shadow:0 22px 54px rgba(0,0,0,0.72);color:var(--ft-text-1,#DED9CE);font:12.5px/1.55 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;',
  );
  backdrop.appendChild(card);

  function renderCardContent() {
    clearEl(card);
    const topRow = mk(doc, 'div', 'display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:10px;');
    const titleBox = mk(doc, 'div', 'min-width:0;flex:1;');
    const badgeEl = mk(doc, 'span', 'display:inline-block;padding:2px 8px;margin-bottom:6px;border-radius:999px;background:var(--ft-accent-bg,rgba(90,143,163,0.18));border:1px solid var(--ft-border-focus,rgba(90,143,163,0.55));color:var(--ft-accent-hi,#72A6B9);font:600 10.5px/1.3 ui-monospace,Consolas,monospace;', curInfo.badge);
    const h3 = mk(doc, 'h3', 'margin:0;font-size:15.5px;line-height:1.35;color:var(--ft-text-1,#DED9CE);', curInfo.title);
    titleBox.appendChild(badgeEl);
    titleBox.appendChild(h3);

    const closeBtn = mk(doc, 'button', 'padding:4px 10px;border-radius:6px;border:1px solid var(--ft-border,rgba(222,217,206,0.18));background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);font-size:11.5px;cursor:pointer;flex-shrink:0;', '✕ 关闭 (Esc)');
    closeBtn.type = 'button';
    closeBtn.dataset.ftHelpClose = '1';
    closeBtn.addEventListener('click', () => close());
    topRow.appendChild(titleBox);
    topRow.appendChild(closeBtn);
    card.appendChild(topRow);

    if (Array.isArray(curInfo.metrics) && curInfo.metrics.length > 0) {
      const chips = mk(doc, 'div', 'display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px;');
      for (const m of curInfo.metrics) {
        chips.appendChild(mk(doc, 'span', 'padding:2px 8px;border-radius:999px;background:var(--ft-play-bg,rgba(90,148,120,0.18));border:1px solid rgba(90,148,120,0.45);color:var(--ft-play-hi,#70AE90);font:600 10.8px/1.35 ui-monospace,Consolas,monospace;', m));
      }
      card.appendChild(chips);
    }

    const secSummary = mk(doc, 'div', 'padding:10px 12px;margin-bottom:10px;border-radius:8px;background:var(--ft-bg-2,#1D2024);border:1px solid var(--ft-border-subtle,rgba(222,217,206,0.1));');
    secSummary.appendChild(mk(doc, 'div', 'font-size:11px;font-weight:700;color:var(--ft-accent-hi,#72A6B9);margin-bottom:4px;', '模块简介'));
    secSummary.appendChild(mk(doc, 'div', 'color:var(--ft-text-2,#9A968D);', curInfo.summary));
    card.appendChild(secSummary);

    const secHint = mk(doc, 'div', 'padding:10px 12px;margin-bottom:10px;border-radius:8px;background:var(--ft-bg-2,#1D2024);border:1px solid var(--ft-border-subtle,rgba(222,217,206,0.1));');
    secHint.appendChild(mk(doc, 'div', 'font-size:11px;font-weight:700;color:var(--ft-gold,#C49B5C);margin-bottom:4px;', '实机操作与调参指南'));
    secHint.appendChild(mk(doc, 'div', 'color:var(--ft-text-1,#DED9CE);', curInfo.paramsHint));
    card.appendChild(secHint);

    if (Array.isArray(curInfo.shortcuts) && curInfo.shortcuts.length > 0) {
      const secKeys = mk(doc, 'div', 'padding:10px 12px;border-radius:8px;background:var(--ft-bg-2,#1D2024);border:1px solid var(--ft-border-subtle,rgba(222,217,206,0.1));');
      secKeys.appendChild(mk(doc, 'div', 'font-size:11px;font-weight:700;color:var(--ft-accent-hi,#72A6B9);margin-bottom:6px;', '统一交互快捷键速查'));
      for (const [k, desc] of curInfo.shortcuts) {
        const r = mk(doc, 'div', 'display:flex;justify-content:space-between;gap:12px;padding:3px 0;border-bottom:1px dashed var(--ft-border-subtle,rgba(222,217,206,0.1));font-size:11.8px;');
        r.appendChild(mk(doc, 'span', 'font-family:ui-monospace,Consolas,monospace;color:var(--ft-text-1,#DED9CE);font-weight:600;', k));
        r.appendChild(mk(doc, 'span', 'color:var(--ft-text-2,#9A968D);text-align:right;', desc));
        secKeys.appendChild(r);
      }
      card.appendChild(secKeys);
    }
  }

  function open() {
    if (disposed) return;
    renderCardContent();
    modalOpen = true;
    backdrop.style.display = 'flex';
  }
  function close() {
    if (!modalOpen) return;
    modalOpen = false;
    backdrop.style.display = 'none';
  }
  const toggle = () => (modalOpen ? (close(), false) : (open(), true));

  const onBtnClick = (ev) => { ev?.stopPropagation?.(); toggle(); };
  const onBackdropClick = (ev) => { if (ev?.target === backdrop) close(); };
  const onKeyDown = (ev) => {
    if (!modalOpen || ev?.code !== 'Escape') return;
    ev.stopImmediatePropagation?.();
    ev.preventDefault?.();
    close();
  };

  helpBtn.addEventListener('click', onBtnClick);
  backdrop.addEventListener('click', onBackdropClick);
  windowObj?.addEventListener?.('keydown', onKeyDown);
  hostEl.appendChild(helpBtn);
  hostEl.appendChild(backdrop);

  return {
    open, close, toggle,
    setHelpInfo(nextInfo) {
      curInfo = resolveShowcaseHelpInfo({ windowObj, doc, cameraMode, helpInfo: nextInfo });
      if (modalOpen) renderCardContent();
    },
    isOpen: () => modalOpen,
    getButtonElement: () => helpBtn,
    getModalElement: () => backdrop,
    dispose() {
      if (disposed) return;
      disposed = true;
      close();
      helpBtn.removeEventListener('click', onBtnClick);
      backdrop.removeEventListener('click', onBackdropClick);
      windowObj?.removeEventListener?.('keydown', onKeyDown);
      helpBtn.remove?.();
      backdrop.remove?.();
    },
  };
}
