// FtShaderSchema.js — FT Shader Compiler 平台中立着色器 Schema 定义与跨端红线静态校验器（L0 foundation/ft-shader-compiler · <=170L）。
// 零 Three.js / 零 DOM 依赖；统一声明 Uniform / Texture / StorageBuffer / IO 与着色逻辑，编译前静态拦截超槽、非对齐与不透明 discard 违规。

export const FT_SHADER_STAGES = Object.freeze({
  VERTEX: 'vertex',
  FRAGMENT: 'fragment',
  COMPUTE: 'compute',
});

export const FT_SHADER_TARGETS = Object.freeze({
  WGSL: 'wgsl',
  GLSL300: 'glsl300',
  HLSL: 'hlsl',
  MSL: 'msl',
});

export const FT_SHADER_LIMITS = Object.freeze({
  MAX_WEBGPU_STORAGE_BUFFERS: 8,
  MAX_WEBGL2_TEXTURE_UNITS: 16,
});

const WGSL_TYPE_BYTES = Object.freeze({
  f32: 4, i32: 4, u32: 4,
  'vec2<f32>': 8, 'vec2<i32>': 8, 'vec2<u32>': 8,
  'vec3<f32>': 12, 'vec3<i32>': 12, 'vec3<u32>': 12,
  'vec4<f32>': 16, 'vec4<i32>': 16, 'vec4<u32>': 16,
  'mat4x4<f32>': 64,
});

/** 规范化并冻结一份平台中立 FT Shader Schema 描述符。 */
export function defineFtShaderSchema(spec = {}) {
  const stage = Object.values(FT_SHADER_STAGES).includes(spec.stage) ? spec.stage : FT_SHADER_STAGES.FRAGMENT;
  const entryPoint = String(spec.entryPoint || (stage === 'vertex' ? 'vsMain' : (stage === 'compute' ? 'csMain' : 'fsMain')));
  const uniforms = Array.isArray(spec.uniforms) ? spec.uniforms.map((u, idx) => ({
    name: String(u.name || `uBlock${idx}`),
    structName: String(u.structName || `FtUniform${idx}`),
    group: Math.max(0, Math.trunc(Number(u.group) || 0)),
    binding: Math.max(0, Math.trunc(Number(u.binding ?? idx))),
    fields: Array.isArray(u.fields) ? u.fields.map((f) => ({ name: String(f.name), type: String(f.type || 'vec4<f32>') })) : [],
  })) : [];
  const storageBuffers = Array.isArray(spec.storageBuffers) ? spec.storageBuffers.map((b, idx) => ({
    name: String(b.name || `buf${idx}`),
    type: String(b.type || 'array<vec4<f32>>'),
    access: b.access === 'read_write' ? 'read_write' : 'read',
    group: Math.max(0, Math.trunc(Number(b.group) || 0)),
    binding: Math.max(0, Math.trunc(Number(b.binding ?? (uniforms.length + idx)))),
  })) : [];
  const textures = Array.isArray(spec.textures) ? spec.textures.map((t, idx) => ({
    name: String(t.name || `tex${idx}`),
    type: String(t.type || 'texture_2d<f32>'),
    group: Math.max(0, Math.trunc(Number(t.group) || 0)),
    binding: Math.max(0, Math.trunc(Number(t.binding ?? (uniforms.length + storageBuffers.length + idx)))),
  })) : [];
  const samplers = Array.isArray(spec.samplers) ? spec.samplers.map((s, idx) => ({
    name: String(s.name || `samp${idx}`),
    type: s.comparison ? 'sampler_comparison' : 'sampler',
    group: Math.max(0, Math.trunc(Number(s.group) || 0)),
    binding: Math.max(0, Math.trunc(Number(s.binding ?? (uniforms.length + storageBuffers.length + textures.length + idx)))),
  })) : [];
  const inputs = Array.isArray(spec.inputs) ? spec.inputs.map((inp, idx) => ({
    name: String(inp.name || `in${idx}`),
    type: String(inp.type || 'vec3<f32>'),
    location: inp.builtin ? null : Math.max(0, Math.trunc(Number(inp.location ?? idx))),
    builtin: inp.builtin ? String(inp.builtin) : null,
  })) : [];
  const outputs = Array.isArray(spec.outputs) ? spec.outputs.map((out, idx) => ({
    name: String(out.name || `out${idx}`),
    type: String(out.type || 'vec4<f32>'),
    location: out.builtin ? null : Math.max(0, Math.trunc(Number(out.location ?? idx))),
    builtin: out.builtin ? String(out.builtin) : null,
  })) : (stage === FT_SHADER_STAGES.FRAGMENT ? [{ name: 'color', type: 'vec4<f32>', location: 0, builtin: null }] : []);

  return Object.freeze({
    schemaVersion: '1.0',
    name: String(spec.name || 'ft_unnamed_shader'),
    stage,
    entryPoint,
    opaque: spec.opaque !== false,
    workgroupSize: Array.isArray(spec.workgroupSize) && spec.workgroupSize.length === 3
      ? spec.workgroupSize.map((v) => Math.max(1, Math.trunc(Number(v) || 1)))
      : [8, 8, 1],
    includes: Array.isArray(spec.includes) ? spec.includes.map(String) : [],
    uniforms,
    storageBuffers,
    textures,
    samplers,
    inputs,
    outputs,
    helpersWgsl: String(spec.helpersWgsl || ''),
    bodyWgsl: String(spec.bodyWgsl || ''),
  });
}

/** 校验 FT Shader Schema 是否符合 WebGPU / WebGL2 双端架构红线。 */
export function validateFtShaderSchema(schema) {
  const errors = [];
  const warnings = [];
  if (!schema || typeof schema !== 'object') return { valid: false, errors: ['schema must be an object'], warnings };
  if (!schema.name) errors.push('missing schema.name');
  if (!Object.values(FT_SHADER_STAGES).includes(schema.stage)) errors.push(`invalid stage: ${schema.stage}`);
  if (!schema.bodyWgsl || !schema.bodyWgsl.trim()) errors.push('missing bodyWgsl');

  if ((schema.storageBuffers?.length || 0) > FT_SHADER_LIMITS.MAX_WEBGPU_STORAGE_BUFFERS) {
    errors.push(`storageBuffers (${schema.storageBuffers.length}) exceeds WebGPU limit ${FT_SHADER_LIMITS.MAX_WEBGPU_STORAGE_BUFFERS}`);
  }
  if ((schema.textures?.length || 0) > FT_SHADER_LIMITS.MAX_WEBGL2_TEXTURE_UNITS) {
    errors.push(`textures (${schema.textures.length}) exceeds WebGL2 limit ${FT_SHADER_LIMITS.MAX_WEBGL2_TEXTURE_UNITS}`);
  }
  if (schema.stage === FT_SHADER_STAGES.FRAGMENT && schema.opaque && /\bdiscard\s*;/.test(schema.bodyWgsl)) {
    errors.push('opaque fragment shader violates Early-Z contract (contains discard;)');
  }

  // 检查 Uniform 结构体 16B std140/WGSL 对齐与绑定冲突
  const usedBindings = new Set();
  const trackBinding = (g, b, label) => {
    const k = `${g}:${b}`;
    if (usedBindings.has(k)) errors.push(`duplicate binding @group(${g}) @binding(${b}) on ${label}`);
    usedBindings.add(k);
  };
  for (const u of schema.uniforms || []) {
    trackBinding(u.group, u.binding, u.name);
    let bytes = 0;
    for (const f of u.fields || []) bytes += WGSL_TYPE_BYTES[f.type] || 16;
    if (bytes > 0 && (bytes % 16) !== 0) {
      warnings.push(`uniform struct ${u.structName} total size ${bytes}B is not 16B-aligned (recommended padding to vec4<f32>)`);
    }
  }
  for (const s of schema.storageBuffers || []) trackBinding(s.group, s.binding, s.name);
  for (const t of schema.textures || []) trackBinding(t.group, t.binding, t.name);
  for (const sp of schema.samplers || []) trackBinding(sp.group, sp.binding, sp.name);

  return { valid: errors.length === 0, errors, warnings };
}
