// FtBuildProfileModel.js — Unity 6 Build Profiles 风格跨端打包与发布纯数据模型（<=260L，零 DOM 依赖，100% JSON 可序列化与 Agent 可控）。
// 覆盖 5 大目标平台、Scenes In Build 排序勾选、Player Settings、Build Options（Development Build ↔ Autoconnect 联动）与导出契约。

export const FT_BUILD_PROFILE_CATALOG = Object.freeze([
  Object.freeze({ id: 'web_static', name: 'Web / HTML5', icon: '🌐', subtitle: '离线静态包 · 局域网扫码直连', budgetMb: 80, warnMb: 30, supportsQr: true, supportsAdb: false }),
  Object.freeze({ id: 'android_capacitor', name: 'Android (Capacitor + ADB)', icon: '🤖', subtitle: 'Capacitor 6 原生壳 · ADB 真机探测', budgetMb: 150, warnMb: 80, supportsQr: true, supportsAdb: true }),
  Object.freeze({ id: 'ios_capacitor', name: 'iOS (Capacitor + Xcode)', icon: '🍎', subtitle: 'WKWebView 同源壳 · 局域网扫码联调', budgetMb: 200, warnMb: 80, supportsQr: true, supportsAdb: false }),
  Object.freeze({ id: 'desktop_tauri', name: 'PC / Steam / SteamDeck (Tauri 2)', icon: '🖥️', subtitle: 'Rust 原生薄壳 · 1280×800 SteamDeck 预设', budgetMb: 1024, warnMb: 250, supportsQr: false, supportsAdb: false }),
  Object.freeze({ id: 'minigame_adapter', name: '小游戏适配壳 (微信 / 抖音)', icon: '⚡', subtitle: '4MB 主包红线检查 · 双端 Manifest', budgetMb: 4, warnMb: 3.5, supportsQr: true, supportsAdb: false }),
]);

const VALID_PROFILE_IDS = new Set(FT_BUILD_PROFILE_CATALOG.map((p) => p.id));
const VALID_QUALITY_TIERS = new Set(['low', 'medium', 'high', 'ultra']);
const VALID_COMMERCIAL_MODES = new Set(['procedural-only', 'commercial-bundled']);
const VALID_COMPRESSIONS = new Set(['none', 'gzip', 'brotli']);
const VALID_DEPLOY_MODES = new Set(['local_browser', 'lan_qr', 'adb_device']);

const sanitizeScenePath = (rawPath) =>
  String(rawPath || '').trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\.\.+/g, '');

function bumpVersionString(versionText) {
  const parts = String(versionText || '0.1.0.0').trim().split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length >= 3 && parts.every((n) => Number.isFinite(n) && n >= 0)) {
    parts[parts.length - 1] += 1;
    return parts.join('.');
  }
  return '0.1.0.1';
}

/** 创建独立打包与发布状态模型（支持人类 UI 与 AI Agent JSON 双向无损读写）。 */
export function createFtBuildProfileModel(initial = {}) {
  const listeners = new Set();
  const state = {
    schemaVersion: '1.0.0',
    activeProfileId: 'web_static',
    selectedProfileId: 'web_static',
    scenesInBuild: [
      { path: 'examples/v1130-ft-srp-batcher-statues-demo.html', title: 'v1130 FT-SRPBatcher 雕像广场', enabled: true },
      { path: 'examples/v1120-ftwater2-dual-track-demo.html', title: 'v1120 FTWater 2.0 双轨海面', enabled: false },
    ],
    playerSettings: {
      appName: 'FTEngine Showcase App', companyName: 'FeiTu Studio', bundleId: 'com.feitu.showcase',
      version: '0.34.0.0', buildNumber: 1, qualityTier: 'high', commercialMode: 'procedural-only', compression: 'gzip',
    },
    buildOptions: { developmentBuild: false, autoconnectDebugger: false, deepProfiling: false, offlineZero404Check: true },
    deployTarget: { mode: 'lan_qr', selectedAdbSerial: '', debugHostUrl: '', debugToken: '' },
  };

  function getState() {
    let buildIdx = 0;
    const scenes = state.scenesInBuild.map((s) => ({ ...s, buildIndex: s.enabled ? buildIdx++ : -1 }));
    const enabledScenes = scenes.filter((s) => s.enabled);
    const activeProfile = FT_BUILD_PROFILE_CATALOG.find((p) => p.id === state.activeProfileId) || FT_BUILD_PROFILE_CATALOG[0];
    const selectedProfile = FT_BUILD_PROFILE_CATALOG.find((p) => p.id === state.selectedProfileId) || activeProfile;
    return {
      schemaVersion: state.schemaVersion, activeProfileId: state.activeProfileId, selectedProfileId: state.selectedProfileId,
      activeProfile, selectedProfile, scenesInBuild: scenes, enabledSceneCount: enabledScenes.length,
      entryScenePath: enabledScenes[0]?.path || scenes[0]?.path || 'index.html',
      playerSettings: { ...state.playerSettings }, buildOptions: { ...state.buildOptions }, deployTarget: { ...state.deployTarget },
    };
  }

  const emit = () => { const snap = getState(); for (const fn of Array.from(listeners)) fn(snap); };

  function applyPatchInternal(patch, silent = false) {
    if (!patch || typeof patch !== 'object') return;
    if (patch.activeProfileId && VALID_PROFILE_IDS.has(patch.activeProfileId)) state.activeProfileId = patch.activeProfileId;
    if (patch.selectedProfileId && VALID_PROFILE_IDS.has(patch.selectedProfileId)) state.selectedProfileId = patch.selectedProfileId;
    if (Array.isArray(patch.scenesInBuild)) {
      const normalized = [], seen = new Set();
      for (const item of patch.scenesInBuild) {
        const p = sanitizeScenePath(typeof item === 'string' ? item : item?.path);
        if (!p || !p.toLowerCase().endsWith('.html') || seen.has(p)) continue;
        seen.add(p);
        normalized.push({ path: p, title: String((typeof item === 'object' && item?.title) || p.split('/').pop()), enabled: typeof item === 'object' ? item.enabled !== false : true });
      }
      if (normalized.length > 0) state.scenesInBuild = normalized;
    }
    if (patch.playerSettings && typeof patch.playerSettings === 'object') {
      const ps = patch.playerSettings, cur = state.playerSettings;
      if (ps.appName !== undefined) cur.appName = String(ps.appName).trim() || cur.appName;
      if (ps.companyName !== undefined) cur.companyName = String(ps.companyName).trim() || cur.companyName;
      if (ps.bundleId !== undefined && /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,5}$/.test(String(ps.bundleId).trim().toLowerCase())) {
        cur.bundleId = String(ps.bundleId).trim().toLowerCase();
      }
      if (ps.version !== undefined && /^\d+\.\d+\.\d+(?:\.\d+)?$/.test(String(ps.version).trim())) cur.version = String(ps.version).trim();
      if (ps.buildNumber !== undefined && Number.isFinite(Number(ps.buildNumber))) cur.buildNumber = Math.max(1, Math.floor(Number(ps.buildNumber)));
      if (ps.qualityTier && VALID_QUALITY_TIERS.has(ps.qualityTier)) cur.qualityTier = ps.qualityTier;
      if (ps.commercialMode && VALID_COMMERCIAL_MODES.has(ps.commercialMode)) cur.commercialMode = ps.commercialMode;
      if (ps.compression && VALID_COMPRESSIONS.has(ps.compression)) cur.compression = ps.compression;
    }
    if (patch.buildOptions && typeof patch.buildOptions === 'object') {
      const bo = patch.buildOptions, cur = state.buildOptions;
      if (bo.developmentBuild !== undefined) cur.developmentBuild = Boolean(bo.developmentBuild);
      if (bo.autoconnectDebugger !== undefined) { cur.autoconnectDebugger = Boolean(bo.autoconnectDebugger); if (cur.autoconnectDebugger) cur.developmentBuild = true; }
      if (bo.deepProfiling !== undefined) { cur.deepProfiling = Boolean(bo.deepProfiling); if (cur.deepProfiling) cur.developmentBuild = true; }
      if (!cur.developmentBuild) { cur.autoconnectDebugger = false; cur.deepProfiling = false; }
      if (bo.offlineZero404Check !== undefined) cur.offlineZero404Check = Boolean(bo.offlineZero404Check);
    }
    if (patch.deployTarget && typeof patch.deployTarget === 'object') {
      const dt = patch.deployTarget;
      if (dt.mode && VALID_DEPLOY_MODES.has(dt.mode)) state.deployTarget.mode = dt.mode;
      if (dt.selectedAdbSerial !== undefined) state.deployTarget.selectedAdbSerial = String(dt.selectedAdbSerial || '');
      if (dt.debugHostUrl !== undefined) state.deployTarget.debugHostUrl = String(dt.debugHostUrl || '');
      if (dt.debugToken !== undefined) state.deployTarget.debugToken = String(dt.debugToken || '');
    }
    if (!silent) emit();
  }

  applyPatchInternal(initial, true);
  if (initial.activeProfileId && !initial.selectedProfileId) state.selectedProfileId = state.activeProfileId;

  function selectProfile(profileId) {
    if (VALID_PROFILE_IDS.has(profileId) && state.selectedProfileId !== profileId) { state.selectedProfileId = profileId; emit(); }
  }

  function switchActivePlatform(profileId = state.selectedProfileId) {
    if (!VALID_PROFILE_IDS.has(profileId)) return false;
    state.selectedProfileId = profileId;
    state.activeProfileId = profileId;
    state.deployTarget.mode = profileId === 'android_capacitor' ? 'adb_device' : profileId === 'desktop_tauri' ? 'local_browser' : 'lan_qr';
    emit();
    return true;
  }

  function addScene(rawPath, title = '') {
    const clean = sanitizeScenePath(rawPath);
    if (!clean || !clean.toLowerCase().endsWith('.html')) return false;
    const existing = state.scenesInBuild.find((s) => s.path === clean);
    if (existing) existing.enabled = true;
    else state.scenesInBuild.push({ path: clean, title: String(title || clean.split('/').pop()), enabled: true });
    emit();
    return true;
  }

  function setSceneEnabled(scenePath, enabled) {
    const target = state.scenesInBuild.find((s) => s.path === sanitizeScenePath(scenePath));
    if (!target) return false;
    target.enabled = Boolean(enabled);
    if (!state.scenesInBuild.some((s) => s.enabled)) target.enabled = true;
    emit();
    return true;
  }

  function moveScene(index, delta) {
    const targetIdx = index + delta;
    if (index < 0 || index >= state.scenesInBuild.length || targetIdx < 0 || targetIdx >= state.scenesInBuild.length) return false;
    const copy = [...state.scenesInBuild];
    const [moved] = copy.splice(index, 1);
    copy.splice(targetIdx, 0, moved);
    state.scenesInBuild = copy;
    emit();
    return true;
  }

  function incrementVersion() {
    state.playerSettings.version = bumpVersionString(state.playerSettings.version);
    state.playerSettings.buildNumber += 1;
    emit();
    return state.playerSettings.version;
  }

  function toBuildRequestPayload(extra = {}) {
    const snap = getState();
    return {
      profile: snap.activeProfileId,
      scenesInBuild: snap.scenesInBuild.map((s) => ({ path: s.path, enabled: s.enabled })),
      entryHtml: snap.entryScenePath,
      version: snap.playerSettings.version,
      commercialMode: snap.playerSettings.commercialMode,
      developmentBuild: snap.buildOptions.developmentBuild,
      probeAdb: snap.activeProfileId === 'android_capacitor' || snap.deployTarget.mode === 'adb_device',
      playerSettings: {
        productName: snap.playerSettings.appName, companyName: snap.playerSettings.companyName,
        appIdentifier: snap.playerSettings.bundleId, version: snap.playerSettings.version,
        qualityTier: snap.playerSettings.qualityTier, compression: snap.playerSettings.compression,
      },
      remoteDebugConfig: {
        enabled: snap.buildOptions.developmentBuild, hostUrl: snap.deployTarget.debugHostUrl || '',
        token: snap.deployTarget.debugToken || '', autoconnect: snap.buildOptions.autoconnectDebugger,
        deepProfiling: snap.buildOptions.deepProfiling,
      },
      ...extra,
    };
  }

  return {
    getState, selectProfile, switchActivePlatform, addScene, setSceneEnabled, moveScene, incrementVersion,
    updatePlayerSettings: (ps) => applyPatchInternal({ playerSettings: ps }),
    updateBuildOptions: (bo) => applyPatchInternal({ buildOptions: bo }),
    updateDeployTarget: (dt) => applyPatchInternal({ deployTarget: dt }),
    toBuildRequestPayload,
    exportJson: () => JSON.stringify(getState(), null, 2),
    importJson: (raw) => { applyPatchInternal(typeof raw === 'string' ? JSON.parse(raw) : raw, false); return getState(); },
    onChange(fn) { if (typeof fn !== 'function') return () => {}; listeners.add(fn); return () => listeners.delete(fn); },
    dispose() { listeners.clear(); },
  };
}
