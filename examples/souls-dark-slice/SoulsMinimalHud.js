// SoulsMinimalHud.js — 决策 #132 Wave 2 90% 纯净魂系极简 HUD 与横幅系统（<=280L，纯 createElement + textContent 零动态 HTML 注入）。
// 默认游玩态绝无任何工业黑黄大框、罗盘框、4 行按键说明书或顶部编辑器栏：
// 仅保留左上细红/绿血精条、左下极简圣杯瓶角标、Boss 战底部暗金铭牌血条、右上单行微标与死亡/击杀横幅。

function el(doc, tag, styleText = '', text = null) {
  const node = doc.createElement(tag);
  if (styleText) node.style.cssText = styleText;
  if (text !== null) node.textContent = String(text);
  return node;
}

export function createSoulsMinimalHud({
  mountTarget = document.body,
  onToggleTheme = null,
  onRespawn = null,
  onResume = null,
} = {}) {
  const doc = mountTarget.ownerDocument || document;
  const root = el(
    doc,
    'div',
    'position:fixed;inset:0;pointer-events:none;z-index:20;font-family:"Cinzel","Georgia","Noto Serif SC","Microsoft YaHei",serif;user-select:none;overflow:hidden;'
  );

  // 1. 左上极细魂系血量条 + 精力条（含暗金细边框与延迟残血黄条）
  const topLeft = el(doc, 'div', 'position:absolute;top:20px;left:22px;display:flex;flex-direction:column;gap:6px;');
  const hpWrap = el(
    doc,
    'div',
    'position:relative;width:236px;height:8px;background:rgba(12,10,10,0.72);border:1px solid rgba(198,156,88,0.52);box-shadow:0 1px 6px rgba(0,0,0,0.55);'
  );
  const hpChip = el(doc, 'div', 'position:absolute;inset:0;width:100%;background:#d4a348;transition:width 0.48s ease;');
  const hpFill = el(doc, 'div', 'position:absolute;inset:0;width:100%;background:linear-gradient(90deg,#6b1414,#b91c1c,#dc2626);');
  hpWrap.append(hpChip, hpFill);

  const stWrap = el(
    doc,
    'div',
    'position:relative;width:180px;height:5px;background:rgba(10,14,12,0.70);border:1px solid rgba(168,146,104,0.40);box-shadow:0 1px 4px rgba(0,0,0,0.45);'
  );
  const stFill = el(doc, 'div', 'position:absolute;inset:0;width:100%;background:linear-gradient(90deg,#14532d,#16a34a,#22c55e);');
  stWrap.append(stFill);
  topLeft.append(hpWrap, stWrap);

  // 2. 右上极低调单行遥测与双主题指示徽章
  const topRight = el(
    doc,
    'button',
    'position:absolute;top:16px;right:18px;pointer-events:auto;cursor:pointer;padding:3px 10px;border-radius:999px;background:rgba(9,12,18,0.42);border:1px solid rgba(198,156,88,0.28);color:rgba(232,222,202,0.78);font:500 11px/1.4 ui-monospace,SFMono-Regular,Consolas,monospace;letter-spacing:0.03em;backdrop-filter:blur(4px);',
    '60 FPS · 0 DC · ECS 0 · Dark Fantasy [T]'
  );
  topRight.title = '按 T 键或点击切换双主题对照 (dark_fantasy / wasteland_scifi)';
  topRight.addEventListener('click', (ev) => {
    ev.stopPropagation();
    onToggleTheme?.();
  });

  // 3. 左下极简武器与圣杯血瓶角标
  const bottomLeft = el(
    doc,
    'div',
    'position:absolute;bottom:22px;left:22px;display:flex;align-items:center;gap:10px;'
  );
  const flaskBox = el(
    doc,
    'div',
    'width:40px;height:40px;display:flex;flex-direction:column;align-items:center;justify-content:center;background:rgba(14,12,10,0.62);border:1px solid rgba(204,160,86,0.52);box-shadow:0 2px 10px rgba(0,0,0,0.5);'
  );
  const flaskCountEl = el(doc, 'span', 'font-size:15px;font-weight:700;color:#f5c76b;line-height:1;', '3');
  const flaskKeyEl = el(doc, 'span', 'font-size:9px;color:rgba(226,216,195,0.68);font-family:sans-serif;', 'R');
  flaskBox.append(flaskCountEl, flaskKeyEl);

  const weaponMeta = el(doc, 'div', 'display:flex;flex-direction:column;gap:2px;text-shadow:0 1px 4px rgba(0,0,0,0.85);');
  const weaponNameEl = el(doc, 'div', 'font-size:12px;color:rgba(238,228,206,0.86);letter-spacing:0.06em;', '暗铁双手大剑');
  const subStatusEl = el(doc, 'div', 'font-size:10px;color:rgba(205,172,110,0.72);font-family:sans-serif;', '绯红圣杯瓶');
  weaponMeta.append(weaponNameEl, subStatusEl);
  bottomLeft.append(flaskBox, weaponMeta);

  // 4. 底部居中 Boss 暗金铭牌血条 + 韧性细金线（进入广场触发战斗后淡入，带暗底衬与多层投影防金色冲击波冲淡）
  const bossWrap = el(
    doc,
    'div',
    'position:absolute;bottom:26px;left:50%;transform:translateX(-50%);width:min(620px,72vw);padding:9px 26px 12px;border-radius:4px;background:linear-gradient(90deg,transparent 0%,rgba(6,7,10,0.88) 12%,rgba(6,7,10,0.92) 88%,transparent 100%);opacity:0;transition:opacity 0.25s ease;'
  );
  const bossHeader = el(doc, 'div', 'display:flex;justify-content:space-between;align-items:baseline;margin-bottom:5px;padding:0 2px;');
  const bossNameEl = el(
    doc,
    'span',
    'font-size:14.5px;font-weight:600;color:#fff4d8;letter-spacing:0.12em;text-shadow:0 1px 2px #000,0 0 10px rgba(0,0,0,0.98),0 2px 16px rgba(0,0,0,0.96);',
    '守墓重铠卫士 · 黄金残响'
  );
  const bossDmgEl = el(doc, 'span', 'font-size:13px;font-weight:700;color:#ffe29a;font-family:ui-monospace,Consolas,monospace;text-shadow:0 1px 2px #000,0 0 8px rgba(0,0,0,0.98);', '');
  bossHeader.append(bossNameEl, bossDmgEl);

  const bossBarOuter = el(
    doc,
    'div',
    'position:relative;width:100%;height:8px;background:rgba(12,10,10,0.78);border:1px solid rgba(206,162,88,0.65);box-shadow:0 2px 12px rgba(0,0,0,0.65);'
  );
  const bossChip = el(doc, 'div', 'position:absolute;inset:0;width:100%;background:#e2b354;transition:width 0.5s ease;');
  const bossFill = el(doc, 'div', 'position:absolute;inset:0;width:100%;background:linear-gradient(90deg,#5c1111,#991b1b,#c82828);');
  bossBarOuter.append(bossChip, bossFill);

  const bossPoiseOuter = el(doc, 'div', 'position:relative;width:100%;height:2px;margin-top:3px;background:rgba(24,20,14,0.55);');
  const bossPoiseFill = el(doc, 'div', 'position:absolute;inset:0;width:100%;background:rgba(234,186,92,0.78);transition:width 0.16s ease;');
  bossPoiseOuter.append(bossPoiseFill);
  bossWrap.append(bossHeader, bossBarOuter, bossPoiseOuter);

  // 5. 情境微提示（仅靠近赐福篝火或 Boss 跪地可处决时浮现）
  const contextPrompt = el(
    doc,
    'div',
    'position:absolute;bottom:104px;left:50%;transform:translateX(-50%);padding:4px 16px;background:linear-gradient(90deg,transparent,rgba(10,10,12,0.74),transparent);color:#f0dfba;font-size:12.5px;letter-spacing:0.1em;opacity:0;transition:opacity 0.25s ease;'
  );

  // 6. 锁敌屏幕准星小菱形
  const lockReticle = el(
    doc,
    'div',
    'position:absolute;width:11px;height:11px;margin:-5.5px 0 0 -5.5px;border:1.5px solid rgba(255,244,214,0.92);background:rgba(255,216,128,0.28);transform:rotate(45deg);box-shadow:0 0 8px rgba(255,200,96,0.75);display:none;'
  );

  // 7. 魂系电影仪式横幅（YOU DIED / GREAT ENEMY FELLED / PAUSED）
  const bannerBand = el(
    doc,
    'div',
    'position:absolute;top:44%;left:0;right:0;transform:translateY(-50%);padding:22px 0;background:linear-gradient(90deg,transparent 0%,rgba(4,5,7,0.86) 20%,rgba(4,5,7,0.86) 80%,transparent 100%);display:flex;flex-direction:column;align-items:center;gap:10px;opacity:0;pointer-events:none;transition:opacity 0.6s ease;'
  );
  const bannerTitle = el(doc, 'div', 'font-size:clamp(28px,4vw,44px);letter-spacing:0.26em;font-weight:600;text-shadow:0 2px 18px rgba(0,0,0,0.95);', '');
  const bannerActionBtn = el(
    doc,
    'button',
    'padding:5px 18px;background:rgba(24,20,16,0.78);border:1px solid rgba(204,160,86,0.55);color:#ebd8b0;font-size:12px;letter-spacing:0.12em;cursor:pointer;display:none;',
    ''
  );
  bannerBand.append(bannerTitle, bannerActionBtn);

  let activeBannerMode = '';
  let lastComboDamage = 0;
  let comboTimer = 0;

  bannerActionBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (activeBannerMode === 'dead') onRespawn?.();
    else if (activeBannerMode === 'paused') onResume?.();
  });

  root.append(topLeft, topRight, bottomLeft, bossWrap, contextPrompt, lockReticle, bannerBand);
  mountTarget.appendChild(root);

  function showBanner(mode, text, actionLabel = '') {
    activeBannerMode = mode;
    bannerTitle.textContent = text;
    if (mode === 'dead') bannerTitle.style.color = '#b91c1c';
    else if (mode === 'victory') bannerTitle.style.color = '#eab308';
    else bannerTitle.style.color = '#e5dec9';

    if (actionLabel) {
      bannerActionBtn.textContent = actionLabel;
      bannerActionBtn.style.display = 'inline-block';
      bannerBand.style.pointerEvents = 'auto';
    } else {
      bannerActionBtn.style.display = 'none';
      bannerBand.style.pointerEvents = 'none';
    }
    bannerBand.style.opacity = '1';
  }

  function clearBanner() {
    activeBannerMode = '';
    bannerTitle.textContent = '';
    bannerActionBtn.style.display = 'none';
    bannerBand.style.opacity = '0';
    bannerBand.style.pointerEvents = 'none';
  }

  function notifyBossDamage(dmg) {
    lastComboDamage += Math.max(0, Math.round(dmg));
    comboTimer = 1.6;
    bossDmgEl.textContent = String(lastComboDamage);
  }

  function update({
    dt = 0.016,
    hero = null,
    boss = null,
    nearBonfire = false,
    paused = false,
    fps = 60,
    drawCalls = 0,
    ecsObjectCount = 0,
    themeShortLabel = 'Dark Fantasy',
    lockScreenXY = null,
  } = {}) {
    if (comboTimer > 0) {
      comboTimer -= dt;
      if (comboTimer <= 0) {
        lastComboDamage = 0;
        bossDmgEl.textContent = '';
      }
    }

    if (hero) {
      const hpPct = `${Math.max(0, Math.min(100, (hero.hp / Math.max(1, hero.maxHp)) * 100)).toFixed(1)}%`;
      const stPct = `${Math.max(0, Math.min(100, (hero.stamina / Math.max(1, hero.maxStamina)) * 100)).toFixed(1)}%`;
      hpFill.style.width = hpPct;
      hpChip.style.width = hpPct;
      stFill.style.width = stPct;
      flaskCountEl.textContent = String(hero.flasks);
      flaskCountEl.style.color = hero.flasks > 0 ? '#f5c76b' : '#78716c';
      subStatusEl.textContent = hero.lockedOn ? '◎ 锁定目标' : '绯红圣杯瓶';
    }

    const showBossBar = Boolean(boss && boss.aggro && boss.hp > 0);
    bossWrap.style.opacity = showBossBar ? '1' : '0';
    if (boss) {
      const bPct = `${Math.max(0, Math.min(100, (boss.hp / Math.max(1, boss.maxHp)) * 100)).toFixed(1)}%`;
      const pPct = `${Math.max(0, Math.min(100, (boss.poise / Math.max(1, boss.maxPoise)) * 100)).toFixed(1)}%`;
      bossFill.style.width = bPct;
      bossChip.style.width = bPct;
      bossPoiseFill.style.width = pPct;
      bossPoiseFill.style.background = boss.state === 'staggered' ? '#fff3b0' : 'rgba(234,186,92,0.78)';
      bossNameEl.textContent = boss.phase === 2
        ? '守墓重铠卫士 · 黄金残响  [二阶段]'
        : '守墓重铠卫士 · 黄金残响';
    }

    let promptStr = '';
    if (hero && hero.hp > 0 && !paused) {
      if (boss && boss.state === 'staggered' && boss.hp > 0) {
        promptStr = '[左键] 致命处决';
      } else if (nearBonfire) {
        promptStr = '[E] 触碰赐福休整';
      }
    }
    contextPrompt.textContent = promptStr;
    contextPrompt.style.opacity = promptStr ? '1' : '0';

    if (lockScreenXY && lockScreenXY.visible && hero?.lockedOn && boss?.hp > 0) {
      lockReticle.style.display = 'block';
      lockReticle.style.left = `${lockScreenXY.x.toFixed(1)}px`;
      lockReticle.style.top = `${lockScreenXY.y.toFixed(1)}px`;
    } else {
      lockReticle.style.display = 'none';
    }

    if (paused && activeBannerMode !== 'paused') {
      showBanner('paused', 'PAUSED', '继续 [ESC]');
    } else if (!paused && activeBannerMode === 'paused') {
      clearBanner();
    }

    topRight.textContent = `${Math.round(fps)} FPS · ${drawCalls} DC · ECS ${ecsObjectCount} · ${themeShortLabel} [T]`;
  }

  function getSnapshot() {
    return {
      bossBarVisible: bossWrap.style.opacity === '1',
      bannerMode: activeBannerMode,
      bannerText: bannerTitle.textContent,
      promptText: contextPrompt.textContent,
      telemetryText: topRight.textContent,
    };
  }

  function dispose() {
    root.remove();
  }

  return {
    root,
    showBanner,
    clearBanner,
    notifyBossDamage,
    update,
    getSnapshot,
    dispose,
  };
}
