// index.js — 跨平台 Shader 抽象基础库统一出口（对标 Unity ShaderLibrary：Core / SpaceDepth / Color / FragmentUtils，无引擎前缀·驼峰命名）。

import {
  SHADER_PLATFORM_PROFILES,
  resolveShaderPlatformProfile,
  buildPlatformDefinesWgsl,
  buildPlatformDefinesGlsl300,
} from './ShaderApiPlatform.js';
import { buildCoreShaderWgsl, buildCoreShaderGlsl300 } from './CoreShaderLibrary.js';
import {
  buildSpaceDepthShaderWgsl,
  buildSpaceDepthShaderGlsl300,
  buildFragmentUtilsShaderWgsl,
  buildFragmentUtilsShaderGlsl300,
} from './SpaceDepthShaderLibrary.js';
import { buildColorShaderWgsl, buildColorShaderGlsl300 } from './ColorShaderLibrary.js';
import { buildLightingShaderWgsl, buildLightingShaderGlsl300 } from './LightingShaderLibrary.js';

export const SHADER_LIBRARY_MODULES = Object.freeze([
  'core',
  'space_depth',
  'color',
  'lighting',
  'fragment_utils',
]);

/** 按 include 名与目标后端（wgsl / glsl300）解析标准 Shader 抽象库源码（自动按需依赖去重由调用方维护）。 */
export function resolveShaderLibraryModule(moduleName, {
  target = 'wgsl',
  platformProfile = null,
} = {}) {
  const key = String(moduleName || '').toLowerCase().trim();
  const isGlsl = String(target || 'wgsl').toLowerCase().includes('glsl');
  if (key === 'core' || key === 'common') {
    return isGlsl ? buildCoreShaderGlsl300(platformProfile) : buildCoreShaderWgsl(platformProfile);
  }
  if (key === 'space_depth' || key === 'space_transforms' || key === 'depth') {
    return isGlsl ? buildSpaceDepthShaderGlsl300() : buildSpaceDepthShaderWgsl();
  }
  if (key === 'color' || key === 'packing') {
    return isGlsl ? buildColorShaderGlsl300() : buildColorShaderWgsl();
  }
  if (key === 'lighting' || key === 'brdf') {
    return isGlsl ? buildLightingShaderGlsl300() : buildLightingShaderWgsl();
  }
  if (key === 'fragment_utils') {
    return isGlsl ? buildFragmentUtilsShaderGlsl300() : buildFragmentUtilsShaderWgsl();
  }
  return null;
}

/** 规范化 include 列表：若引用了 space_depth 而未显式引用 core，自动前置 core 以保证 PLATFORM_* 常量就绪，并去重保序。 */
export function expandShaderLibraryIncludes(includeNames = []) {
  const seen = new Set();
  const out = [];
  const list = Array.isArray(includeNames) ? includeNames : [];
  const needsCore = list.some((n) => {
    const k = String(n || '').toLowerCase().trim();
    return k === 'space_depth' || k === 'space_transforms' || k === 'depth' || k === 'lighting' || k === 'brdf';
  });
  if (needsCore && !list.some((n) => ['core', 'common'].includes(String(n || '').toLowerCase().trim()))) {
    seen.add('core');
    out.push('core');
  }
  for (const raw of list) {
    const k = String(raw || '').trim();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
  }
  return out;
}

export {
  SHADER_PLATFORM_PROFILES,
  resolveShaderPlatformProfile,
  buildPlatformDefinesWgsl,
  buildPlatformDefinesGlsl300,
  buildCoreShaderWgsl,
  buildCoreShaderGlsl300,
  buildSpaceDepthShaderWgsl,
  buildSpaceDepthShaderGlsl300,
  buildFragmentUtilsShaderWgsl,
  buildFragmentUtilsShaderGlsl300,
  buildColorShaderWgsl,
  buildColorShaderGlsl300,
  buildLightingShaderWgsl,
  buildLightingShaderGlsl300,
};
