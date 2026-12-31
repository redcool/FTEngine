// FtLoadingFlowOverlay.js — FTEditor 3.0 & Showcase 5 阶段渐进加载流前端组件（<=280L · 0 盘符 · 0 Emoji · 4 轮 +0/+0 · --release 0 B）。
// 纯 DOM 消费 L0 `FtLoadingFlowChannel` (ft.loading.state/v1)：Stage 0 暗色骨架 → Stage 1 能力探测/温和降级 → Stage 2 PSO 真实进度 → Stage 3 角落静默微胶囊 → Stage 4 淡出或 3 钮错误恢复卡。

import { injectFtUiTokens } from './FtUiTokens.js';
import { createFtIcon } from './FtIconRegistry.js';

const OVERLAY_STYLE_ID = 'ft-loading-flow-overlay-style-v1';

const STAGE_TITLES = Object.freeze({
  0: 'Stage 0 · 正在初始化界面骨架',
  1: 'Stage 1 · 图形后端与设备能力探测',
  2: 'Stage 2 · 着色器与管线 PSO 预热',
  3: 'Stage 3 · 场景已可交互 · 后台流式补齐',
  4: 'Stage 4 · 加载就绪',
});

function ensureOverlayStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (typeof doc.getElementById === 'function' && doc.getElementById(OVERLAY_STYLE_ID)) return;
  const mount = doc.head || doc.documentElement || null;
  if (!mount || typeof mount.appendChild !== 'function') return;
  const st = doc.createElement('style');
  st.id = OVERLAY_STYLE_ID;
  st.textContent = `
.ft-lf-full{position:fixed;inset:0;z-index:var(--z-loading-overlay,950);display:none;flex-direction:column;background:var(--ft-bg-0);color:var(--ft-text-1);font:12px/1.45 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;transition:opacity .22s ease-out;}
.ft-lf-full.visible{display:flex;}
.ft-lf-toprail{height:2px;width:100%;background:var(--ft-bg-2);overflow:hidden;flex-shrink:0;}
.ft-lf-topfill{height:100%;width:12%;background:linear-gradient(90deg,var(--ft-accent),var(--ft-accent-hi));transition:width .16s ease-out;}
.ft-lf-skel{position:absolute;inset:2px 0 0 0;display:grid;grid-template-columns:260px minmax(0,1fr) 320px;gap:1px;background:var(--ft-border-subtle);opacity:.38;pointer-events:none;}
.ft-lf-skel-col{background:var(--ft-bg-1);}
.ft-lf-skel-mid{background:var(--ft-bg-0);}
.ft-lf-center{position:relative;z-index:2;margin:auto;width:min(520px,calc(100vw - 32px));padding:18px 20px;border-radius:10px;background:var(--ft-surface);border:1px solid var(--ft-border);box-shadow:0 22px 54px rgba(0,0,0,.64);display:flex;flex-direction:column;gap:10px;}
.ft-lf-hdr{display:flex;align-items:center;justify-content:space-between;gap:10px;}
.ft-lf-title{display:inline-flex;align-items:center;gap:7px;font-weight:700;font-size:13.2px;color:var(--ft-text-1);}
.ft-lf-pct{font:700 11.5px ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums;color:var(--ft-accent-hi);}
.ft-lf-msg{font-size:11.6px;color:var(--ft-text-2);line-height:1.45;}
.ft-lf-bar{height:6px;border-radius:99px;background:var(--ft-bg-0);border:1px solid var(--ft-border-subtle);overflow:hidden;}
.ft-lf-fill{height:100%;width:0%;border-radius:99px;background:linear-gradient(90deg,var(--ft-accent),var(--ft-accent-hi));transition:width .16s ease-out;}
.ft-lf-degrade{display:none;align-items:center;gap:7px;padding:7px 10px;border-radius:6px;background:rgba(198,139,78,.16);border:1px solid rgba(198,139,78,.48);color:var(--ft-text-1);font-size:11.2px;}
.ft-lf-degrade.visible{display:flex;}
.ft-lf-tasks{display:flex;flex-wrap:wrap;gap:6px;}
.ft-lf-task{padding:3px 8px;border-radius:4px;background:var(--ft-bg-2);border:1px solid var(--ft-border-subtle);font:10.6px ui-monospace,Consolas,monospace;color:var(--ft-text-2);}
.ft-lf-task.done{border-color:rgba(90,148,120,.48);color:var(--ft-play-hi);}
.ft-lf-task.running{border-color:var(--ft-border-focus);color:var(--ft-text-1);}
.ft-lf-errcode{display:none;padding:6px 9px;border-radius:5px;background:var(--ft-bg-0);border:1px solid rgba(182,91,82,.42);font:10.6px ui-monospace,Consolas,monospace;color:var(--ft-text-2);word-break:break-all;}
.ft-lf-errcode.visible{display:block;}
.ft-lf-actions{display:none;flex-wrap:wrap;gap:7px;margin-top:2px;}
.ft-lf-actions.visible{display:flex;}
.ft-lf-btn{height:28px;padding:0 11px;border-radius:5px;border:1px solid var(--ft-border);background:var(--ft-bg-3);color:var(--ft-text-1);font-size:11.4px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:5px;}
.ft-lf-btn:hover{background:var(--ft-bg-4);border-color:var(--ft-border-focus);}
.ft-lf-btn.primary{background:var(--ft-accent-bg);border-color:var(--ft-border-focus);}
.ft-lf-pill{position:fixed;right:14px;bottom:46px;z-index:var(--z-toast,1000);display:none;align-items:center;gap:8px;height:28px;padding:0 11px;border-radius:999px;background:var(--ft-surface-menu);border:1px solid var(--ft-border-focus);box-shadow:0 8px 22px rgba(0,0,0,.5);color:var(--ft-text-1);font:11px ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums;pointer-events:auto;}
.ft-lf-pill.visible{display:inline-flex;}
.ft-lf-dot{width:7px;height:7px;border-radius:50%;background:var(--ft-accent-hi);flex-shrink:0;}
`.trim();
  mount.appendChild(st);
}

const mk = (doc, tag, cls = '', txt = null) => {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (txt !== null && txt !== undefined) el.textContent = String(txt);
  return el;
};

/** 创建 5 阶段渐进加载体验覆盖层（消费 `FtLoadingFlowChannel`，4 轮 mount/dispose 严格 +0/+0）。 */
export function createFtLoadingFlowOverlay({
  channel = null,
  container = typeof document !== 'undefined' ? document.body : null,
  doc = null,
  windowObj = typeof window !== 'undefined' ? window : null,
  onRecoveryAction = null,
} = {}) {
  const d = doc || container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const host = container || d?.body || null;
  if (!d || typeof d.createElement !== 'function' || !host) {
    return { renderState() {}, getState: () => null, dispose() {}, isDisposed: false };
  }

  ensureOverlayStyles(d);
  let disposed = false;
  let lastState = null;

  // 全屏骨架/进度/错误恢复层
  const fullEl = mk(d, 'div', 'ft-lf-full');
  fullEl.dataset.ftLoadingOverlay = '1';
  const topRail = mk(d, 'div', 'ft-lf-toprail');
  const topFill = mk(d, 'div', 'ft-lf-topfill');
  topRail.appendChild(topFill);

  const skel = mk(d, 'div', 'ft-lf-skel');
  skel.append(mk(d, 'div', 'ft-lf-skel-col'), mk(d, 'div', 'ft-lf-skel-mid'), mk(d, 'div', 'ft-lf-skel-col'));

  const card = mk(d, 'div', 'ft-lf-center');
  card.dataset.ftLoadingCard = '1';
  const hdr = mk(d, 'div', 'ft-lf-hdr');
  const titleWrap = mk(d, 'div', 'ft-lf-title');
  const iconSlot = mk(d, 'span');
  const titleTxt = mk(d, 'span', '', STAGE_TITLES[0]);
  titleWrap.append(iconSlot, titleTxt);
  const pctEl = mk(d, 'span', 'ft-lf-pct', '0%');
  hdr.append(titleWrap, pctEl);

  const bar = mk(d, 'div', 'ft-lf-bar');
  const fill = mk(d, 'div', 'ft-lf-fill');
  bar.appendChild(fill);

  const degradeEl = mk(d, 'div', 'ft-lf-degrade');
  const degradeIco = createFtIcon('warn', { doc: d, size: 14 });
  const degradeTxt = mk(d, 'span');
  if (degradeIco) degradeEl.appendChild(degradeIco);
  degradeEl.appendChild(degradeTxt);

  const msgEl = mk(d, 'div', 'ft-lf-msg', '正在初始化引擎与视口骨架...');
  const tasksEl = mk(d, 'div', 'ft-lf-tasks');
  const errCodeEl = mk(d, 'div', 'ft-lf-errcode');
  const actionsEl = mk(d, 'div', 'ft-lf-actions');

  const btnSpecs = [
    { id: 'retry', label: '重试加载', icon: 'reload', primary: true },
    { id: 'no-commercial', label: '切至程序化降级 (no-commercial)', icon: 'sliders', primary: false },
    { id: 'webgl2', label: '切至 WebGL2 保底轨', icon: 'warn', primary: false },
  ];
  const btnCleanups = [];
  for (const spec of btnSpecs) {
    const b = mk(d, 'button', spec.primary ? 'ft-lf-btn primary' : 'ft-lf-btn');
    b.type = 'button';
    b.dataset.ftRecoveryAction = spec.id;
    const bIco = createFtIcon(spec.icon, { doc: d, size: 13 });
    if (bIco) b.appendChild(bIco);
    b.appendChild(mk(d, 'span', '', spec.label));
    const onClick = () => {
      if (typeof onRecoveryAction === 'function') onRecoveryAction(spec.id, lastState);
      else if (spec.id === 'retry') windowObj?.location?.reload?.();
    };
    b.addEventListener('click', onClick);
    btnCleanups.push(() => b.removeEventListener('click', onClick));
    actionsEl.appendChild(b);
  }

  card.append(hdr, bar, degradeEl, msgEl, tasksEl, errCodeEl, actionsEl);
  fullEl.append(topRail, skel, card);

  // Stage 3 右下角静默微进度胶囊
  const pillEl = mk(d, 'div', 'ft-lf-pill');
  pillEl.dataset.ftLoadingCornerPill = '1';
  const pillDot = mk(d, 'span', 'ft-lf-dot');
  const pillMsg = mk(d, 'span', '', '后台流式加载中');
  const pillPct = mk(d, 'span', '', '0%');
  pillEl.append(pillDot, pillMsg, pillPct);

  host.append(fullEl, pillEl);

  function setHeaderIcon(iconName) {
    while (iconSlot.firstChild) iconSlot.removeChild(iconSlot.firstChild);
    const ico = createFtIcon(iconName, { doc: d, size: 15 });
    if (ico) iconSlot.appendChild(ico);
  }

  function renderState(snap) {
    if (disposed || !snap) return;
    lastState = snap;
    const pres = String(snap.presentation || 'fullscreen');
    const stage = Math.max(0, Math.min(4, Math.trunc(Number(snap.stage) || 0)));
    const pctNum = Math.round(Math.max(0, Math.min(1, Number(snap.progress) || 0)) * 100);
    const isErr = pres === 'error_card';

    fullEl.dataset.ftLoadingStage = String(stage);
    fullEl.dataset.ftLoadingPresentation = pres;
    fullEl.classList.toggle('visible', pres === 'fullscreen' || isErr);
    pillEl.classList.toggle('visible', pres === 'corner_pill');

    const visualPct = stage === 0 && pctNum < 10 ? 12 : pctNum;
    topFill.style.width = `${visualPct}%`;
    fill.style.width = `${visualPct}%`;
    pctEl.textContent = isErr ? String(snap.error?.code || 'ERR') : `${pctNum}%`;

    setHeaderIcon(isErr ? 'warn' : (stage >= 4 ? 'check' : 'ft'));
    titleTxt.textContent = isErr ? `加载受阻 · ${snap.error?.code || 'LOAD_FAILED'}` : (STAGE_TITLES[stage] || STAGE_TITLES[0]);
    msgEl.textContent = String(snap.error?.message || snap.message || STAGE_TITLES[stage] || '');

    const cap = snap.capability || {};
    const showDegrade = Boolean(cap.degraded && !isErr);
    degradeEl.classList.toggle('visible', showDegrade);
    if (showDegrade) degradeTxt.textContent = `温和降级 (${cap.backend || 'webgl2'}): ${cap.reason || '已自动切换兼容渲染轨'}`;

    while (tasksEl.firstChild) tasksEl.removeChild(tasksEl.firstChild);
    const list = Array.isArray(snap.subTasks) ? snap.subTasks : [];
    for (let i = 0; i < list.length; i += 1) {
      const t = list[i];
      const chip = mk(d, 'span', `ft-lf-task ${t.status || ''}`, t.total > 0 ? `${t.label} ${t.done}/${t.total}` : `${t.label}`);
      tasksEl.appendChild(chip);
    }

    errCodeEl.classList.toggle('visible', isErr);
    if (isErr) {
      const tgt = snap.error?.target ? ` · target: ${snap.error.target}` : '';
      errCodeEl.textContent = `code: ${snap.error?.code || 'LOAD_FAILED'}${tgt} · fallbackReady: ${Boolean(snap.error?.fallbackReady)}`;
    }
    actionsEl.classList.toggle('visible', isErr);
    bar.style.display = isErr ? 'none' : '';

    if (pres === 'corner_pill') {
      pillMsg.textContent = String(snap.message || '后台流式补齐高精度资产');
      pillPct.textContent = `${pctNum}%`;
    }
  }

  const unsub = channel && typeof channel.subscribe === 'function'
    ? channel.subscribe(renderState, { emitCurrent: true })
    : () => {};

  return {
    renderState,
    getState: () => lastState,
    getOverlayElement: () => fullEl,
    getCornerPillElement: () => pillEl,
    get isDisposed() { return disposed; },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsub();
      for (const fn of btnCleanups) fn();
      fullEl.remove?.();
      pillEl.remove?.();
      lastState = null;
    },
  };
}
