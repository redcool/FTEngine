// EditorSaveBridge.js — FTEditor 声明式 JSON 写回桥接（对接 POST /__ft-editor/save + 离线一键复制/导出 JSON 兜底）。
// 严守路径白名单：支持全部 12 类声明式 JSON（prefab/scene/story/world/animation/layout/daytime/weather/audio/vfx/material 及 engineConfig：content/data/worlds/engine-config/*.json 与 content/data/engine-config/*.json），绝不接受绝对盘符与路径穿越。

const SAFE_PREFAB_PATH_REGEX = /^content\/data\/prefabs\/[a-zA-Z0-9._/-]+\.prefab\.json$/;
const SAFE_SCENE_PATH_REGEX = /^content\/data\/scenes\/[a-zA-Z0-9._/-]+\.scene\.json$/;
const SAFE_STORY_PATH_REGEX = /^content\/data\/stories\/[a-zA-Z0-9._/-]+\.story\.json$/;
const SAFE_WORLD_PATH_REGEX = /^content\/data\/worlds\/[a-zA-Z0-9._/-]+\.(world|manifest)\.json$/;
const SAFE_ANIMATION_PATH_REGEX = /^content\/data\/animations\/[a-zA-Z0-9._/-]+\.anim\.json$/;
const SAFE_LAYOUT_PATH_REGEX = /^content\/data\/editor-layouts\/[a-zA-Z0-9._/-]+\.layout\.json$/;
const SAFE_DAYTIME_PATH_REGEX = /^content\/data\/daytime\/[a-zA-Z0-9._/-]+\.daytime\.json$/;
const SAFE_WEATHER_PATH_REGEX = /^content\/data\/weather\/[a-zA-Z0-9._/-]+\.weather\.json$/;
const SAFE_AUDIO_PATH_REGEX = /^content\/data\/audio\/[a-zA-Z0-9._/-]+\.audio\.json$/;
const SAFE_VFX_PATH_REGEX = /^content\/data\/vfx\/[a-zA-Z0-9._/-]+\.vfx\.json$/;
const SAFE_MATERIAL_PATH_REGEX = /^content\/data\/materials\/[a-zA-Z0-9._/-]+\.mat\.json$/;
const SAFE_ENGINE_CONFIG_PATH_REGEX = /^content\/data\/(?:worlds\/engine-config|engine-config)\/[a-zA-Z0-9._/-]+\.json$/;

/**
 * 校验编辑器写回相对路径是否严格处于允许白名单内（对齐 9 类运行期 JSON + editor-layouts 安全白名单）。
 */
export function validateEditorSavePath(targetPath, kind = 'prefab') {
  if (typeof targetPath !== 'string' || !targetPath.trim()) {
    return { valid: false, reason: 'empty_path' };
  }
  const normalized = targetPath.trim().replace(/\\/g, '/');
  if (normalized.includes('..') || /^[a-zA-Z]:/.test(normalized) || normalized.startsWith('/')) {
    return { valid: false, reason: 'path_traversal_or_absolute_forbidden' };
  }
  const regexByKind = {
    prefab: SAFE_PREFAB_PATH_REGEX,
    scene: SAFE_SCENE_PATH_REGEX,
    story: SAFE_STORY_PATH_REGEX,
    world: SAFE_WORLD_PATH_REGEX,
    animation: SAFE_ANIMATION_PATH_REGEX,
    layout: SAFE_LAYOUT_PATH_REGEX,
    daytime: SAFE_DAYTIME_PATH_REGEX,
    weather: SAFE_WEATHER_PATH_REGEX,
    audio: SAFE_AUDIO_PATH_REGEX,
    vfx: SAFE_VFX_PATH_REGEX,
    material: SAFE_MATERIAL_PATH_REGEX,
    engineConfig: SAFE_ENGINE_CONFIG_PATH_REGEX,
  };
  const reasonByKind = {
    prefab: 'prefab 路径必须匹配 content/data/prefabs/<name>.prefab.json',
    scene: 'scene 路径必须匹配 content/data/scenes/<name>.scene.json',
    story: 'story 路径必须匹配 content/data/stories/<name>.story.json',
    world: 'world 路径必须匹配 content/data/worlds/<name>.world.json 或 world.manifest.json',
    animation: 'animation 路径必须匹配 content/data/animations/<name>.anim.json',
    layout: 'layout 路径必须匹配 content/data/editor-layouts/<name>.layout.json',
    daytime: 'daytime 路径必须匹配 content/data/daytime/<name>.daytime.json',
    weather: 'weather 路径必须匹配 content/data/weather/<name>.weather.json',
    audio: 'audio 路径必须匹配 content/data/audio/<name>.audio.json',
    vfx: 'vfx 路径必须匹配 content/data/vfx/<name>.vfx.json',
    material: 'material 路径必须匹配 content/data/materials/<name>.mat.json',
    engineConfig: 'engineConfig 路径必须匹配 content/data/worlds/engine-config/<domain>.json',
  };
  const pattern = regexByKind[kind] || SAFE_PREFAB_PATH_REGEX;
  if (!pattern.test(normalized)) {
    return {
      valid: false,
      reason: reasonByKind[kind] || reasonByKind.prefab,
    };
  }
  return { valid: true, normalizedPath: normalized };
}

/**
 * 创建编辑器保存桥接器。
 */
export function createEditorSaveBridge({
  endpoint = '/__ft-editor/save',
  fetchImpl = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null,
  clipboardImpl = null,
  downloadImpl = null,
} = {}) {
  async function saveDocument({ targetPath, content, kind = 'prefab' }) {
    const pathCheck = validateEditorSavePath(targetPath, kind);
    if (!pathCheck.valid) {
      throw new Error(`非法保存路径 "${String(targetPath)}": ${pathCheck.reason}`);
    }

    const jsonText = typeof content === 'string' ? content : JSON.stringify(content, null, 2);

    if (typeof fetchImpl === 'function') {
      try {
        const res = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({
            path: pathCheck.normalizedPath,
            kind,
            content: jsonText,
          }),
        });
        if (res && res.ok) {
          let serverBody = null;
          try {
            serverBody = await res.json();
          } catch (parseErr) {
            serverBody = { rawParseFailed: String(parseErr?.message || parseErr) };
          }
          return {
            saved: true,
            mode: 'dev_server',
            path: pathCheck.normalizedPath,
            jsonText,
            serverBody,
          };
        }
        return {
          saved: false,
          mode: 'offline_fallback',
          status: res?.status || 0,
          path: pathCheck.normalizedPath,
          jsonText,
        };
      } catch (err) {
        return {
          saved: false,
          mode: 'offline_fallback',
          error: err?.message || String(err),
          path: pathCheck.normalizedPath,
          jsonText,
        };
      }
    }

    return {
      saved: false,
      mode: 'offline_fallback',
      path: pathCheck.normalizedPath,
      jsonText,
    };
  }

  async function copyJsonToClipboard(jsonText) {
    const text = typeof jsonText === 'string' ? jsonText : JSON.stringify(jsonText, null, 2);
    if (clipboardImpl && typeof clipboardImpl.writeText === 'function') {
      await clipboardImpl.writeText(text);
      return { copied: true };
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return { copied: true };
    }
    return { copied: false, reason: 'clipboard_unavailable' };
  }

  function downloadJsonFile(filename, jsonText) {
    const text = typeof jsonText === 'string' ? jsonText : JSON.stringify(jsonText, null, 2);
    if (typeof downloadImpl === 'function') {
      downloadImpl(filename, text);
      return { downloaded: true };
    }
    if (typeof document !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
      const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename || 'ft-editor-export.json';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      return { downloaded: true };
    }
    return { downloaded: false, reason: 'dom_unavailable' };
  }

  return {
    saveDocument,
    copyJsonToClipboard,
    downloadJsonFile,
  };
}
