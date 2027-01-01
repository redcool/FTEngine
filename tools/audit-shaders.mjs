#!/usr/bin/env node
// audit-shaders.mjs — FTEngine Headless Chromium 真实 WebGL2 gl.compileShader() + 成对 gl.linkProgram() + WGSL 真编译/严格结构审计门禁（v0.2.4.0 · 决策 #62 Phase L2A）。
// 用法：
//   node ./tools/audit-shaders.mjs             # 启动无头 Chromium 执行全仓 GLSL 300 es 真编译 + WGSL 真编译/静态审计
//   node ./tools/audit-shaders.mjs --json      # 输出机器可读 JSON 报告
//   node ./tools/audit-shaders.mjs --wgsl-only # 仅执行 WGSL 严格静态结构审计（无浏览器模式）

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import net from 'node:net';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ENGINE_ROOT = path.resolve(__dirname, '..');

// 自动注册零拷贝工作区 ESM 解析钩子（兼容裸运行 node ./tools/audit-shaders.mjs 与 npm run audit:shaders）
const WORKSPACE_LOADER_PATH = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools', 'static-dev-server', 'FtWorkspaceLoader.mjs');
if (fs.existsSync(WORKSPACE_LOADER_PATH)) {
  const { registerFtWorkspaceHooks } = await import(pathToFileURL(WORKSPACE_LOADER_PATH).href);
  if (typeof registerFtWorkspaceHooks === 'function') {
    registerFtWorkspaceHooks({ workspaceRoot: path.resolve(ENGINE_ROOT, '..') });
  }
}

const RUNTIME_DOMAINS = [
  'foundation',
  'core',
  'profiler',
  'quality',
  'rendering',
  'physics',
  'physics-gpu',
  'animation',
  'ai',
  'world',
  'audio',
  'network',
  'input',
  'ui',
];

function collectRuntimeJsFiles(engineRoot = ENGINE_ROOT) {
  const out = [];
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'tests' || ent.name === '.trash' || ent.name === 'tmp' || ent.name === 'node_modules' || ent.name === 'baker-rs') {
        continue;
      }
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && (ent.name.endsWith('.js') || ent.name.endsWith('.mjs')) && !ent.name.endsWith('.test.mjs') && !ent.name.endsWith('.test.js') && ent.name !== 'ft-vm-bake.mjs' && ent.name !== 'bake-virtual-mesh.mjs') {
        out.push(full);
      }
    }
  }
  for (const dom of RUNTIME_DOMAINS) {
    walk(path.join(engineRoot, dom));
  }
  return out.sort();
}

function classifyGlslStage(exportName, source) {
  const upper = String(exportName || '').toUpperCase();
  if (upper.includes('VERT') || upper.includes('VERTEX')) return 'vertex';
  if (upper.includes('FRAG') || upper.includes('FRAGMENT')) return 'fragment';
  if (/\bgl_Position\b/.test(source)) return 'vertex';
  return 'fragment';
}

function isThreeChunkSnippet(exportName, source) {
  const upper = String(exportName || '').toUpperCase();
  if (/#include\s*</.test(source)) return true;
  if (upper.includes('CHUNK') && !/\bvoid\s+main\s*\(/.test(source)) return true;
  return false;
}

function normalizeThreeGlsl100(source, stage) {
  const raw = String(source || '');
  const isVert = stage === 'vertex';
  const hasPrecision = /\bprecision\s+(?:highp|mediump|lowp)\s+float\s*;/.test(raw);
  const prec = hasPrecision ? '' : 'precision highp float;\n';
  const vertBuiltins = isVert
    ? 'uniform mat4 modelMatrix;\nuniform mat4 modelViewMatrix;\nuniform mat4 projectionMatrix;\nuniform mat4 viewMatrix;\nuniform vec3 cameraPosition;\nattribute vec3 position;\nattribute vec3 normal;\nattribute vec2 uv;\n'
    : '';
  return `${prec}${vertBuiltins}${raw}`;
}

function wrapGlslSnippetForWebGl2(source, stage = 'fragment') {
  const cleaned = String(source || '').replace(/^\s*#version\s+300\s+es\s*\r?\n?/, '');
  const hasPrecision = /\bprecision\s+(?:highp|mediump|lowp)\s+float\s*;/.test(cleaned);
  const precisionHeader = hasPrecision ? '' : 'precision highp float;\nprecision highp int;\n';
  if (stage === 'vertex') {
    return `#version 300 es\n${precisionHeader}${cleaned}\nvoid main() { gl_Position = vec4(0.0, 0.0, 0.0, 1.0); }\n`;
  }
  const hasOut = /\bout\s+vec4\s+\w+\s*;/.test(cleaned);
  return `#version 300 es\n${precisionHeader}${hasOut ? '' : 'out vec4 _ftAuditOut;\n'}${cleaned}\nvoid main() { ${hasOut ? '' : '_ftAuditOut = vec4(1.0);'} }\n`;
}

function normalizeStandaloneGlsl300(source, stage) {
  const raw = String(source || '');
  if (/^\s*#version\s+300\s+es/.test(raw)) {
    return raw;
  }
  // Three.js ShaderMaterial/RawShaderMaterial({ glslVersion: THREE.GLSL3 }) 运行时自动前置 #version 300 es 与内建矩阵/属性/cameraPosition
  const isThreeRawVertex = stage === 'vertex' && /\b(?:modelMatrix|viewMatrix|projectionMatrix|position|uv)\b/.test(raw);
  const needsInstancedMatrix =
    isThreeRawVertex && /\binstanceMatrix\b/.test(raw) && !/\bin\s+mat4\s+instanceMatrix\s*;/.test(raw);
  const threeRawVertDecls = isThreeRawVertex
    ? `uniform mat4 modelMatrix;\nuniform mat4 modelViewMatrix;\nuniform mat4 projectionMatrix;\nuniform mat4 viewMatrix;\nuniform vec3 cameraPosition;\nin vec3 position;\nin vec3 normal;\nin vec2 uv;\n${needsInstancedMatrix ? 'in mat4 instanceMatrix;\n' : ''}`
    : '';
  const needsThreeFragCamPos =
    stage === 'fragment' && /\bcameraPosition\b/.test(raw) && !/\buniform\s+vec3\s+cameraPosition\s*;/.test(raw);
  const threeFragDecls = needsThreeFragCamPos ? 'uniform vec3 cameraPosition;\n' : '';
  const hasPrecision = /\bprecision\s+(?:highp|mediump|lowp)\s+float\s*;/.test(raw);
  const prec = hasPrecision && !threeFragDecls && !threeRawVertDecls ? '' : 'precision highp float;\nprecision highp int;\n';
  return `#version 300 es\n${prec}${threeRawVertDecls}${threeFragDecls}${raw}`;
}

/**
 * 从已收集的 GLSL 着色器清单中自动配对全部成对顶点+片元着色器，供真实 WebGL2 gl.linkProgram() 校验 varying/attribute/uniform 接口一致性。
 */
export function buildGlslProgramPairs(glslShaders = []) {
  const byId = new Map();
  for (const s of glslShaders) byId.set(s.id, s);

  const pairs = [];
  const seenPairs = new Set();

  function addPair(pairId, vert, frag) {
    if (!vert || !frag || seenPairs.has(pairId)) return;
    if (vert.stage !== 'vertex' || frag.stage !== 'fragment') return;
    seenPairs.add(pairId);
    pairs.push({
      pairId,
      vertexId: vert.id,
      fragmentId: frag.id,
      vertexSource: vert.source,
      fragmentSource: frag.source,
    });
  }

  // 1. 命名对称自动配对（*_VERT/*_FRAG、VertexShaderGlsl300/FragmentShaderGlsl300、.vert/.frag）
  for (const v of glslShaders) {
    if (v.stage !== 'vertex' || v.kind === 'snippet_wrapped') continue;
    const candidates = [
      v.id.replace(/_VERT$/, '_FRAG'),
      v.id.replace(/_VERTEX$/, '_FRAGMENT'),
      v.id.replace(/VertexShaderGlsl300\(\)$/, 'FragmentShaderGlsl300()'),
      v.id.replace(/\.vert\)$/, '.frag)'),
    ];
    for (const cid of candidates) {
      if (cid !== v.id && byId.has(cid)) {
        addPair(`${v.id} <-> ${cid.split('::')[1] || cid}`, v, byId.get(cid));
      }
    }
  }

  // 2. 共享全屏顶点着色器多片元配对（PostProcessShaderSources / ThreePostProcessComposer 全套 3 片元）
  const postPrefix = byId.has('rendering/post-process/PostProcessShaderSources.js::THREE_GLSL3_POST_QUAD_VERT')
    ? 'rendering/post-process/PostProcessShaderSources.js'
    : 'rendering/post-process/ThreePostProcessComposer.js';
  const postVert = byId.get(`${postPrefix}::THREE_GLSL3_POST_QUAD_VERT`);
  if (postVert) {
    const postFrags = [
      `${postPrefix}::THREE_GLSL3_BLOOM_DOWNSAMPLE_FRAG`,
      `${postPrefix}::THREE_GLSL3_BLOOM_UPSAMPLE_FRAG`,
      `${postPrefix}::THREE_GLSL3_POST_COMPOSITE_FRAG`,
    ];
    for (const fid of postFrags) {
      if (byId.has(fid)) {
        addPair(`${postVert.id} <-> ${fid.split('::')[1]}`, postVert, byId.get(fid));
      }
    }
  }

  return pairs;
}

/**
 * 动态加载并收集 FTEngine 全部运行期导出的 GLSL 300 es 着色器与 WGSL 着色器。
 */
export async function collectAllEngineShaders(engineRoot = ENGINE_ROOT) {
  const files = collectRuntimeJsFiles(engineRoot);
  const glslShaders = [];
  const wgslShaders = [];
  const seenIds = new Set();

  function addGlsl(id, source, { stage, kind, sourceFile }) {
    if (seenIds.has(id) || !source || typeof source !== 'string') return;
    seenIds.add(id);
    glslShaders.push({ id, stage, kind, sourceFile, source });
  }

  function addWgsl(id, source, { wgslKind, sourceFile }) {
    if (seenIds.has(id) || !source || typeof source !== 'string') return;
    seenIds.add(id);
    wgslShaders.push({ id, wgslKind, sourceFile, source });
  }

  const ZERO_ARG_SHADER_BUILDERS = [
    { file: 'rendering/box-render/BoxRenderShaders.js', fn: 'buildBoxLightingVertexShaderGlsl300', kind: 'standalone', stage: 'vertex' },
    { file: 'rendering/box-render/BoxRenderShaders.js', fn: 'buildBoxLightingFragmentShaderGlsl300', kind: 'standalone', stage: 'fragment' },
    { file: 'rendering/box-render/BoxRenderShaders.js', fn: 'buildBoxPostEffectsVertexShaderGlsl300', kind: 'standalone', stage: 'vertex' },
    { file: 'rendering/box-render/BoxRenderShaders.js', fn: 'buildBoxPostEffectsFragmentShaderGlsl300', kind: 'standalone', stage: 'fragment' },
    { file: 'rendering/box-render/BoxRenderShaders.js', fn: 'buildBoxRenderWebGpuWgslSnippets', kind: 'wgsl_bag' },
    { file: 'rendering/vfx/DeclarativeGpuVfxSystem.js', fn: 'buildVfxComputeWgslContract', kind: 'wgsl_contract' },
  ];

  const loadedModules = new Map();
  for (const absFile of files) {
    const rel = path.relative(engineRoot, absFile).replace(/\\/g, '/');
    const rawText = fs.readFileSync(absFile, 'utf8');
    // 快速预筛：只动态 import 实际含 GLSL / WGSL / 着色器导出的模块，保持毫秒级启动
    const hasShaderExport =
      /export\s+(?:const|function)\s+\w*(?:GLSL|WGSL|Shader|SHADER|VERT|FRAG|COMPUTE|SNIPPET|LIB)/i.test(rawText) ||
      rel === 'rendering/common/ShaderLibTools.js' ||
      rel === 'rendering/pbr/FtPbrShaderCore.js' ||
      rel === 'physics/index.js' ||
      rel === 'physics-gpu/index.js';
    if (!hasShaderExport) continue;

    let mod;
    try {
      mod = await import(pathToFileURL(absFile).href);
      loadedModules.set(rel, mod);
    } catch (err) {
      throw new Error(`无法导入着色器模块 ${rel}: ${err.message}`);
    }

    for (const [exportName, val] of Object.entries(mod)) {
      if (typeof val === 'string') {
        const upper = exportName.toUpperCase();
        const trimmed = val.trim();
        if (!trimmed) continue;

        if (upper.startsWith('GLSL') || upper.startsWith('THREE_GLSL3_') || (/#version\s+300\s+es/.test(trimmed) && !upper.startsWith('WGSL'))) {
          if (isThreeChunkSnippet(exportName, trimmed)) continue;
          const stage = classifyGlslStage(exportName, trimmed);
          const hasMain = /\bvoid\s+main\s*\(/.test(trimmed);
          const isSnippet = !hasMain || upper.includes('SNIPPET') || upper.includes('CHUNK');
          if (isSnippet && !hasMain) {
            addGlsl(`${rel}::${exportName}`, wrapGlslSnippetForWebGl2(trimmed, stage), {
              stage,
              kind: 'snippet_wrapped',
              sourceFile: rel,
            });
          } else {
            addGlsl(`${rel}::${exportName}`, normalizeStandaloneGlsl300(trimmed, stage), {
              stage,
              kind: 'standalone',
              sourceFile: rel,
            });
          }
        } else if (upper.startsWith('THREE_') && /\bvoid\s+main\s*\(/.test(trimmed)) {
          if (isThreeChunkSnippet(exportName, trimmed)) continue;
          const stage = classifyGlslStage(exportName, trimmed);
          const isGlsl3 = /\b(?:in|out)\s+(?:vec|float|int|mat)/.test(trimmed);
          addGlsl(`${rel}::${exportName}`, isGlsl3 ? normalizeStandaloneGlsl300(trimmed, stage) : normalizeThreeGlsl100(trimmed, stage), {
            stage,
            kind: isGlsl3 ? 'standalone' : 'standalone_glsl100',
            sourceFile: rel,
          });
        } else if (upper.startsWith('WGSL') && !upper.endsWith('_FN')) {
          const isCompute = /@compute\b/.test(trimmed);
          const isRender = /@(?:vertex|fragment)\b/.test(trimmed);
          const wgslKind = isCompute ? 'compute_module' : isRender ? 'render_module' : 'snippet';
          addWgsl(`${rel}::${exportName}`, trimmed, { wgslKind, sourceFile: rel });
        }
      } else if (val && typeof val === 'object' && (exportName === 'GLSL300_COMMON_LIB' || exportName === 'CS_LIB_WGSL')) {
        for (const [subKey, subVal] of Object.entries(val)) {
          if (typeof subVal !== 'string') continue;
          if (exportName === 'GLSL300_COMMON_LIB') {
            addGlsl(`${rel}::${exportName}.${subKey}`, wrapGlslSnippetForWebGl2(subVal, 'fragment'), {
              stage: 'fragment',
              kind: 'snippet_wrapped',
              sourceFile: rel,
            });
          } else {
            addWgsl(`${rel}::${exportName}.${subKey}`, subVal, {
              wgslKind: 'snippet',
              sourceFile: rel,
            });
          }
        }
      }
    }
  }

  // 执行零参着色器构建器收集
  for (const b of ZERO_ARG_SHADER_BUILDERS) {
    const mod = loadedModules.get(b.file);
    if (!mod || typeof mod[b.fn] !== 'function') continue;
    const out = mod[b.fn]();
    if (b.kind === 'standalone' && typeof out === 'string') {
      addGlsl(`${b.file}::${b.fn}()`, normalizeStandaloneGlsl300(out, b.stage), {
        stage: b.stage,
        kind: 'standalone',
        sourceFile: b.file,
      });
    } else if (b.kind === 'wgsl_contract' && out && typeof out.wgsl === 'string') {
      addWgsl(`${b.file}::${b.fn}()`, out.wgsl, {
        wgslKind: 'compute_module',
        sourceFile: b.file,
      });
    } else if (b.kind === 'wgsl_bag' && out && typeof out === 'object') {
      for (const [k, v] of Object.entries(out)) {
        if (typeof v !== 'string') continue;
        const isCompute = /@compute\b/.test(v);
        const isRender = /@(?:vertex|fragment)\b/.test(v);
        addWgsl(`${b.file}::${b.fn}().${k}`, v, {
          wgslKind: isCompute ? 'compute_module' : isRender ? 'render_module' : 'snippet',
          sourceFile: b.file,
        });
      }
    }
  }

  // 额外校验 ShaderLibTools.composeShaderSource 组合产物（GLSL 300 es + WGSL Compute）
  const shaderLibMod = loadedModules.get('rendering/common/ShaderLibTools.js');
  if (shaderLibMod && typeof shaderLibMod.composeShaderSource === 'function') {
    const glslComposed = shaderLibMod.composeShaderSource({
      target: 'glsl300',
      header: '#version 300 es\nprecision highp float;\nout vec4 fragColor;',
      modules: ['noise', 'normal', 'viewport'],
      body: `void main() {
  float n = ftIgnNoise(gl_FragCoord.xy) + ftHash12(gl_FragCoord.xy);
  vec3 dec = ftDecodeOctNormal(ftEncodeOctNormal(normalize(vec3(0.2, 0.8, 0.5))));
  vec2 uv = ftClampDrsUvWithBounds(vec2(0.5), vec2(0.001), vec2(0.75));
  float l = ftLumaRec709(ftLinearToSrgb(ftSrgbToLinear(abs(dec)))) * ftSafeSmoothstep(0.0, 1.0, uv.x);
  fragColor = vec4(dec * l + n * 0.001, 1.0);
}`,
    });
    addGlsl('rendering/common/ShaderLibTools.js::composeShaderSource(glsl300_all)', glslComposed, {
      stage: 'fragment',
      kind: 'standalone',
      sourceFile: 'rendering/common/ShaderLibTools.js',
    });

    const wgslComposed = shaderLibMod.composeShaderSource({
      target: 'wgsl',
      modules: ['thread', 'noise', 'normal', 'viewport', 'culling'],
      sharedStructs: [
        'struct AuditUniforms { count: vec4<u32>, planes: array<vec4<f32>, 6>, };',
      ],
      body: `@group(0) @binding(0) var<uniform> uAudit: AuditUniforms;
@group(0) @binding(1) var<storage, read_write> outBuf: array<u32>;
@compute @workgroup_size(64)
fn csAuditCompose(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (ftIsOutOfBounds1D(gid.x, uAudit.count.x)) { return; }
  let oct = ftEncodeOctNormal(vec3<f32>(0.0, 1.0, 0.0));
  let n = ftDecodeOctNormal(oct);
  let k = ftPackPixelKey10_10_12(gid.x, 1u, 10u);
  let xy = ftUnpackPixelKeyXY(k);
  let cull = ftAabbOutsideFrustum(vec3<f32>(0.0), n, uAudit.planes);
  outBuf[gid.x] = select(xy.x, 0u, cull);
}`,
    });
    addWgsl('rendering/common/ShaderLibTools.js::composeShaderSource(wgsl_all)', wgslComposed, {
      wgslKind: 'compute_module',
      sourceFile: 'rendering/common/ShaderLibTools.js',
    });
  }

  // 额外校验 FtPbrShaderCore 全部 Uber 族动态构建的 GLSL 300 es（顶点+片元）与 WGSL 着色器
  const pbrMod = loadedModules.get('rendering/pbr/FtPbrShaderCore.js');
  if (pbrMod) {
    const families = Array.isArray(pbrMod.FT_PBR_UBER_FAMILY_LIST) && pbrMod.FT_PBR_UBER_FAMILY_LIST.length > 0
      ? pbrMod.FT_PBR_UBER_FAMILY_LIST
      : ['standard_pbr'];
    for (const family of families) {
      if (typeof pbrMod.buildFtPbrGlsl300Shader === 'function') {
        const pbrGlsl = pbrMod.buildFtPbrGlsl300Shader({ family });
        if (pbrGlsl && typeof pbrGlsl.vertexSource === 'string') {
          addGlsl(`rendering/pbr/FtPbrShaderCore.js::buildFtPbrGlsl300Shader(${family}.vert)`, normalizeStandaloneGlsl300(pbrGlsl.vertexSource, 'vertex'), {
            stage: 'vertex',
            kind: 'standalone',
            sourceFile: 'rendering/pbr/FtPbrShaderCore.js',
          });
        }
        if (pbrGlsl && typeof pbrGlsl.fragmentSource === 'string') {
          addGlsl(`rendering/pbr/FtPbrShaderCore.js::buildFtPbrGlsl300Shader(${family}.frag)`, normalizeStandaloneGlsl300(pbrGlsl.fragmentSource, 'fragment'), {
            stage: 'fragment',
            kind: 'standalone',
            sourceFile: 'rendering/pbr/FtPbrShaderCore.js',
          });
        }
      }
      if (typeof pbrMod.buildFtPbrWgslShader === 'function') {
        const pbrWgsl = pbrMod.buildFtPbrWgslShader({ family });
        if (pbrWgsl && typeof pbrWgsl.wgslSource === 'string') {
          const wgslSrc = pbrWgsl.wgslSource;
          addWgsl(`rendering/pbr/FtPbrShaderCore.js::buildFtPbrWgslShader(${family})`, wgslSrc, {
            wgslKind: /@compute\b/.test(wgslSrc)
              ? 'compute_module'
              : /@(?:vertex|fragment)\b/.test(wgslSrc)
                ? 'render_module'
                : 'snippet',
            sourceFile: 'rendering/pbr/FtPbrShaderCore.js',
          });
        }
      }
    }
  }

  return { glslShaders, wgslShaders };
}

function stripComments(source) {
  return String(source || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
}

function estimateWgslTypeBytes(rawType) {
  const t = String(rawType || '').replace(/\s+/g, '');
  if (/^(?:f32|u32|i32|atomic<u32>|atomic<i32>)$/.test(t)) return { size: 4, align: 4 };
  if (/^vec2<(?:f32|u32|i32)>$/.test(t)) return { size: 8, align: 8 };
  if (/^vec3<(?:f32|u32|i32)>$/.test(t)) return { size: 12, align: 16 };
  if (/^vec4<(?:f32|u32|i32)>$/.test(t)) return { size: 16, align: 16 };
  if (/^mat4x4<f32>$/.test(t)) return { size: 64, align: 16 };
  if (/^mat3x3<f32>$/.test(t)) return { size: 48, align: 16 };
  const arrMatch = t.match(/^array<([^,]+),(\d+)>$/);
  if (arrMatch) {
    const elem = estimateWgslTypeBytes(arrMatch[1]);
    const count = Number(arrMatch[2]);
    if (elem && Number.isFinite(count)) {
      const stride = Math.ceil(elem.size / elem.align) * elem.align;
      return { size: stride * count, align: elem.align };
    }
  }
  return null;
}

/**
 * 严格 WGSL 结构/语法/入口点/结构体/绑定组/16B 均匀缓冲对齐静态审计器（不冒充真编译器）。
 */
export function auditWgslStatic(shaderId, source, wgslKind = 'compute_module') {
  const errors = [];
  const warnings = [];
  const code = stripComments(source);

  // 1. 括号平衡校验（{}、()、[]）
  const stack = [];
  const pairs = { '{': '}', '(': ')', '[': ']' };
  const closes = new Set(['}', ')', ']']);
  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i];
    if (pairs[ch]) stack.push(pairs[ch]);
    else if (closes.has(ch)) {
      const expected = stack.pop();
      if (expected !== ch) {
        errors.push(`括号不匹配：遇到 '${ch}'，期望 '${expected || 'EOF'}'`);
        break;
      }
    }
  }
  if (stack.length > 0) {
    errors.push(`存在未闭合括号，缺少: ${stack.reverse().join('')}`);
  }

  // 2. 禁止 GLSL 关键字混入 WGSL
  if (/\b(?:sampler2D|gl_FragCoord|gl_Position)\b/.test(code)) {
    errors.push('检测到 GLSL 专属标识符混入 WGSL（sampler2D / gl_FragCoord / gl_Position）');
  }
  if (/\bvec[234]\s*\(/.test(code)) {
    errors.push('检测到 GLSL 无泛型 vec2/3/4() 构造混入 WGSL（应为 vec2<f32> 等）');
  }
  if (/(?:^|\n)\s*#version\s+300\s+es/.test(code)) {
    errors.push('检测到 #version 300 es 混入 WGSL');
  }

  // 3. 结构体重复定义与解析
  const structs = new Map();
  const structRe = /\bstruct\s+([A-Za-z_]\w*)\s*\{([^}]*)\}/g;
  let sm;
  while ((sm = structRe.exec(code)) !== null) {
    const structName = sm[1];
    if (structs.has(structName)) {
      errors.push(`重复声明 WGSL struct: ${structName}`);
    }
    const fieldsBody = sm[2];
    let offset = 0;
    let maxAlign = 4;
    let allKnown = true;
    const fieldLines = fieldsBody
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const fl of fieldLines) {
      const m = fl.match(/^(?:@[\w()]+(?:\s+))?([A-Za-z_]\w*)\s*:\s*([^;]+)$/);
      if (!m) continue;
      const info = estimateWgslTypeBytes(m[2]);
      if (!info) {
        allKnown = false;
        continue;
      }
      maxAlign = Math.max(maxAlign, info.align);
      offset = Math.ceil(offset / info.align) * info.align + info.size;
    }
    const paddedSize = allKnown ? Math.ceil(offset / maxAlign) * maxAlign : null;
    structs.set(structName, { paddedSize, maxAlign });
  }

  // 4. @group(g) @binding(b) 唯一性与 var<uniform> 结构体 16B 对齐校验
  const bindingSet = new Set();
  const bindingRe = /@group\((\d+)\)\s*@binding\((\d+)\)\s*var(?:<([^>]+)>)?\s+([A-Za-z_]\w*)\s*:\s*([^;]+);/g;
  let bm;
  while ((bm = bindingRe.exec(code)) !== null) {
    const groupIdx = Number(bm[1]);
    const bindIdx = Number(bm[2]);
    const addrSpace = String(bm[3] || '').trim();
    const varName = bm[4];
    const varType = bm[5].trim();
    const key = `${groupIdx}:${bindIdx}`;
    if (bindingSet.has(key)) {
      errors.push(`重复的 @group(${groupIdx}) @binding(${bindIdx}) 绑定槽 (${varName})`);
    }
    bindingSet.add(key);

    if (addrSpace === 'uniform' && structs.has(varType)) {
      const st = structs.get(varType);
      if (st.paddedSize !== null && st.paddedSize % 16 !== 0) {
        warnings.push(`uniform struct ${varType} (${varName}) 估算大小 ${st.paddedSize}B 未满足 16B 对齐`);
      }
    }
  }

  // 5. Compute 入口点与 @workgroup_size 校验
  if (wgslKind === 'compute_module') {
    const computeRe = /@compute\s+@workgroup_size\(\s*(\d+)(?:\s*,\s*(\d+))?(?:\s*,\s*(\d+))?\s*\)\s*fn\s+([A-Za-z_]\w*)/g;
    let cm;
    let foundCompute = 0;
    while ((cm = computeRe.exec(code)) !== null) {
      foundCompute += 1;
      const wx = Number(cm[1]);
      const wy = Number(cm[2] || 1);
      const wz = Number(cm[3] || 1);
      const total = wx * wy * wz;
      if (wx <= 0 || wy <= 0 || wz <= 0 || total > 256) {
        errors.push(`@workgroup_size(${wx},${wy},${wz}) 总线程数 ${total} 超过 WebGPU 默认上限 256 (${cm[4]})`);
      }
    }
    if (foundCompute === 0) {
      errors.push('compute_module 缺少合法的 @compute @workgroup_size(...) fn 入口点');
    }
  }

  // 6. 检查是否存在非法同名 fn 重复定义
  const fnNames = new Set();
  const fnRe = /\bfn\s+([A-Za-z_]\w*)\s*\(/g;
  let fm;
  while ((fm = fnRe.exec(code)) !== null) {
    const fnName = fm[1];
    if (fnNames.has(fnName)) {
      errors.push(`同一 WGSL 模块内重复声明函数 fn ${fnName}`);
    }
    fnNames.add(fnName);
  }

  return {
    id: shaderId,
    wgslKind,
    ok: errors.length === 0,
    errors,
    warnings,
    structCount: structs.size,
    bindingCount: bindingSet.size,
    functionCount: fnNames.size,
  };
}

function resolveBrowserBinary(explicitPath = '') {
  const candidates = [
    explicitPath,
    process.env.FT_QA_CHROME_BIN || '',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('未找到可用 Chrome/Edge，请通过 --chrome-bin 或 FT_QA_CHROME_BIN 指定');
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

async function waitForHttp(url, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch (err) { void err; }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`等待 CDP 超时: ${url}`);
}

class SimpleCdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    try { this.ws.close(); } catch (err) { void err; }
  }
}

async function compileShadersInChromium(glslShaders, glslProgramPairs, wgslShaders, { chromeBin = '' } = {}) {
  const binary = resolveBrowserBinary(chromeBin);
  const cdpPort = await getFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-shader-audit-'));
  let proc = null;
  let cdp = null;
  // 本地 127.0.0.1 临时安全上下文页，确保 Chrome 在可用设备上暴露真实 WebGPU Dawn/Tint 编译器（about:blank 非安全上下文会隐藏 navigator.gpu）
  const httpSrv = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>FTEngine Shader Audit</title></head><body></body></html>');
  });
  await new Promise((resolve, reject) => {
    httpSrv.once('error', reject);
    httpSrv.listen(0, '127.0.0.1', resolve);
  });
  const localUrl = `http://127.0.0.1:${httpSrv.address().port}/`;

  try {
    proc = spawn(
      binary,
      [
        '--headless=new',
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${userDataDir}`,
        '--enable-webgl',
        '--ignore-gpu-blocklist',
        '--enable-unsafe-swiftshader',
        '--enable-unsafe-webgpu',
        '--no-first-run',
        '--no-default-browser-check',
        localUrl,
      ],
      { stdio: 'ignore' }
    );

    await waitForHttp(`http://127.0.0.1:${cdpPort}/json/version`);
    const listRes = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
    const targets = await listRes.json();
    const pageTarget = targets.find((t) => t.type === 'page');
    if (!pageTarget) throw new Error('无头 Chromium 未创建 page 目标');

    cdp = new SimpleCdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url: localUrl });
    for (let i = 0; i < 30; i += 1) {
      const hrefRes = await cdp.send('Runtime.evaluate', { expression: 'location.href', returnByValue: true });
      if (String(hrefRes?.result?.value || '').startsWith('http://127.0.0.1')) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    const payloadJson = JSON.stringify({
      glsl: glslShaders.map((s) => ({ id: s.id, stage: s.stage, kind: s.kind, source: s.source })),
      glslPairs: glslProgramPairs.map((p) => ({
        pairId: p.pairId,
        vertexId: p.vertexId,
        fragmentId: p.fragmentId,
        vertexSource: p.vertexSource,
        fragmentSource: p.fragmentSource,
      })),
      wgsl: wgslShaders.map((s) => ({ id: s.id, wgslKind: s.wgslKind, source: s.source })),
    });

    const evalExpr = `(async () => {
      const payload = ${payloadJson};
      const canvas = document.createElement('canvas');
      canvas.width = 16;
      canvas.height = 16;
      const gl = canvas.getContext('webgl2');
      if (!gl) {
        return { fatalError: '无法在 Headless Chromium 创建真实 WebGL2 上下文' };
      }
      const glRenderer = String(gl.getParameter(gl.RENDERER) || '');
      const glVersion = String(gl.getParameter(gl.VERSION) || '');
      const glslResults = [];
      for (const item of payload.glsl) {
        const shaderType = item.stage === 'vertex' ? gl.VERTEX_SHADER : gl.FRAGMENT_SHADER;
        const sh = gl.createShader(shaderType);
        gl.shaderSource(sh, item.source);
        gl.compileShader(sh);
        const ok = Boolean(gl.getShaderParameter(sh, gl.COMPILE_STATUS));
        const infoLog = String(gl.getShaderInfoLog(sh) || '').trim();
        gl.deleteShader(sh);
        glslResults.push({
          shaderId: item.id,
          stage: item.stage,
          kind: item.kind,
          ok,
          infoLog,
        });
      }

      // 成对顶点+片元真实 WebGL2 gl.linkProgram() 校验（捕获 varying/attribute/uniform 接口不匹配）
      const glslLinkResults = [];
      for (const pair of payload.glslPairs || []) {
        const vs = gl.createShader(gl.VERTEX_SHADER);
        const fs = gl.createShader(gl.FRAGMENT_SHADER);
        gl.shaderSource(vs, pair.vertexSource);
        gl.compileShader(vs);
        gl.shaderSource(fs, pair.fragmentSource);
        gl.compileShader(fs);
        const vsOk = Boolean(gl.getShaderParameter(vs, gl.COMPILE_STATUS));
        const fsOk = Boolean(gl.getShaderParameter(fs, gl.COMPILE_STATUS));
        let ok = false;
        let infoLog = '';
        if (vsOk && fsOk) {
          const prog = gl.createProgram();
          gl.attachShader(prog, vs);
          gl.attachShader(prog, fs);
          gl.linkProgram(prog);
          ok = Boolean(gl.getProgramParameter(prog, gl.LINK_STATUS));
          infoLog = String(gl.getProgramInfoLog(prog) || '').trim();
          gl.deleteProgram(prog);
        } else {
          infoLog = \`compile_failed: vs=\${vsOk} fs=\${fsOk}\`;
        }
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        glslLinkResults.push({
          pairId: pair.pairId,
          vertexId: pair.vertexId,
          fragmentId: pair.fragmentId,
          ok,
          infoLog,
        });
      }

      let wgslNativeCompiler = 'unavailable';
      const wgslNativeResults = [];
      try {
        if (navigator.gpu && typeof navigator.gpu.requestAdapter === 'function') {
          let adapter = await navigator.gpu.requestAdapter();
          if (!adapter) {
            adapter = await navigator.gpu.requestAdapter({ forceFallbackAdapter: true });
          }
          if (adapter) {
            const device = await adapter.requestDevice();
            if (device && typeof device.createShaderModule === 'function') {
              wgslNativeCompiler = 'webgpu_native';
              for (const item of payload.wgsl) {
                const mod = device.createShaderModule({ label: item.id, code: item.source });
                const info = typeof mod.getCompilationInfo === 'function' ? await mod.getCompilationInfo() : { messages: [] };
                const errs = (info.messages || []).filter((m) => m.type === 'error').map((m) => \`L\${m.lineNum}:\${m.linePos} \${m.message}\`);
                wgslNativeResults.push({
                  shaderId: item.id,
                  wgslKind: item.wgslKind,
                  ok: errs.length === 0,
                  infoLog: errs.join('; '),
                });
              }
              if (typeof device.destroy === 'function') device.destroy();
            }
          }
        }
      } catch (e) {
        wgslNativeCompiler = 'unavailable';
      }

      return {
        fatalError: null,
        glVersion,
        glRenderer,
        glslResults,
        glslLinkResults,
        wgslNativeCompiler,
        wgslNativeResults,
      };
    })()`;

    const evalRes = await cdp.send('Runtime.evaluate', {
      expression: evalExpr,
      awaitPromise: true,
      returnByValue: true,
    });
    if (evalRes.exceptionDetails) {
      throw new Error(evalRes.exceptionDetails.exception?.description || evalRes.exceptionDetails.text);
    }
    return evalRes.result.value;
  } finally {
    if (cdp) cdp.close();
    if (proc) {
      try { proc.kill(); } catch (err) { void err; }
      await new Promise((r) => setTimeout(r, 250));
    }
    try { httpSrv.close(); } catch (err) { void err; }
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (err) { void err; }
  }
}

/**
 * 执行完整着色器门禁审计（真 WebGL2 gl.compileShader() + WGSL 真编译/严格静态结构校验）。
 */
export async function runShaderAudit({ engineRoot = ENGINE_ROOT, wgslOnly = false, chromeBin = '' } = {}) {
  const { glslShaders, wgslShaders } = await collectAllEngineShaders(engineRoot);
  const glslProgramPairs = buildGlslProgramPairs(glslShaders);

  // 1. WGSL 严格静态结构审计（始终执行）
  const wgslStaticResults = wgslShaders.map((s) => auditWgslStatic(s.id, s.source, s.wgslKind));
  const wgslStaticFailed = wgslStaticResults.filter((r) => !r.ok);

  if (wgslOnly) {
    return {
      passed: wgslStaticFailed.length === 0,
      mode: 'wgsl_static_only',
      glslTotal: glslShaders.length,
      glslCompiled: 0,
      glslFailed: [],
      glslLinkTotal: glslProgramPairs.length,
      glslLinkPassed: 0,
      glslLinkFailed: [],
      wgslTotal: wgslShaders.length,
      wgslNativeCompiler: 'skipped_wgsl_only',
      wgslNativeFailed: [],
      wgslStaticPassed: wgslStaticResults.length - wgslStaticFailed.length,
      wgslStaticFailed,
    };
  }

  // 2. 启动 Headless Chromium 执行真实 WebGL2 gl.compileShader() + gl.linkProgram() + 可选原生 WGSL 编译
  const browserReport = await compileShadersInChromium(glslShaders, glslProgramPairs, wgslShaders, { chromeBin });
  if (browserReport.fatalError) {
    throw new Error(browserReport.fatalError);
  }

  const glslFailed = browserReport.glslResults.filter((r) => !r.ok);
  const glslLinkResults = browserReport.glslLinkResults || [];
  const glslLinkFailed = glslLinkResults.filter((r) => !r.ok);
  const wgslNativeFailed = browserReport.wgslNativeResults.filter((r) => !r.ok);

  const passed =
    glslFailed.length === 0 &&
    glslLinkFailed.length === 0 &&
    wgslStaticFailed.length === 0 &&
    wgslNativeFailed.length === 0;

  return {
    passed,
    mode: 'headless_chromium_webgl2',
    glVersion: browserReport.glVersion,
    glRenderer: browserReport.glRenderer,
    glslTotal: browserReport.glslResults.length,
    glslPassed: browserReport.glslResults.length - glslFailed.length,
    glslFailed,
    glslResults: browserReport.glslResults,
    glslLinkTotal: glslLinkResults.length,
    glslLinkPassed: glslLinkResults.length - glslLinkFailed.length,
    glslLinkFailed,
    glslLinkResults,
    wgslTotal: wgslShaders.length,
    wgslNativeCompiler: browserReport.wgslNativeCompiler,
    wgslNativeChecked: browserReport.wgslNativeResults.length,
    wgslNativeFailed,
    wgslStaticPassed: wgslStaticResults.length - wgslStaticFailed.length,
    wgslStaticFailed,
  };
}

// CLI 入口
const isDirectCli = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectCli) {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log('用法: node ./tools/audit-shaders.mjs [--json] [--wgsl-only] [--chrome-bin <path>]');
    process.exit(0);
  }
  const asJson = args.includes('--json');
  const wgslOnly = args.includes('--wgsl-only');
  const binIdx = args.indexOf('--chrome-bin');
  const chromeBin = binIdx >= 0 ? args[binIdx + 1] || '' : '';

  try {
    const report = await runShaderAudit({ wgslOnly, chromeBin });
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`=== FTEngine 真实着色器编译门禁 (${report.passed ? '✅ PASS' : '❌ FAIL'}) ===`);
      if (report.glVersion) {
        console.log(`- WebGL2 后端: ${report.glVersion} | ${report.glRenderer}`);
        console.log(`- GLSL 300 es 真编译: ${report.glslPassed}/${report.glslTotal} PASS`);
        console.log(`- GLSL 成对 gl.linkProgram 校验: ${report.glslLinkPassed}/${report.glslLinkTotal} PASS`);
      }
      console.log(`- WGSL 原生编译器: ${report.wgslNativeCompiler} (校验 ${report.wgslNativeChecked ?? 0} 个模块, 失败 ${report.wgslNativeFailed.length})`);
      console.log(`- WGSL 严格静态结构审计: ${report.wgslStaticPassed}/${report.wgslTotal} PASS`);
      if (report.glslFailed.length > 0) {
        console.error('\n❌ GLSL 编译失败明细:');
        for (const f of report.glslFailed) {
          console.error(`  [${f.stage}] ${f.shaderId}\n    ${f.infoLog}`);
        }
      }
      if (report.glslLinkFailed && report.glslLinkFailed.length > 0) {
        console.error('\n❌ GLSL gl.linkProgram 失败明细:');
        for (const f of report.glslLinkFailed) {
          console.error(`  [link] ${f.pairId}\n    ${f.infoLog}`);
        }
      }
      if (report.wgslNativeFailed.length > 0) {
        console.error('\n❌ WGSL 原生编译失败明细:');
        for (const f of report.wgslNativeFailed) {
          console.error(`  [${f.wgslKind}] ${f.shaderId}\n    ${f.infoLog}`);
        }
      }
      if (report.wgslStaticFailed.length > 0) {
        console.error('\n❌ WGSL 静态结构审计失败明细:');
        for (const f of report.wgslStaticFailed) {
          console.error(`  [${f.wgslKind}] ${f.id}\n    ${f.errors.join(' | ')}`);
        }
      }
    }
    process.exit(report.passed ? 0 : 1);
  } catch (err) {
    console.error(`❌ audit-shaders 执行异常: ${err.stack || err.message}`);
    process.exit(1);
  }
}
