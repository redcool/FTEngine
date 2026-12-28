// ShaderLibraryAuditFixture.js — 跨平台 Shader 抽象基础库全函数双端真编译自检样板（由 audit:shaders 自动在真实 Chrome WebGPU & WebGL2 中原生编译验证）。

import { FT_SHADER_STAGES, FT_SHADER_TARGETS, defineFtShaderSchema } from '../FtShaderSchema.js';
import { createFtShaderCompiler } from '../FtShaderCompiler.js';

export const SHADER_LIBRARY_AUDIT_SCHEMA = defineFtShaderSchema({
  name: 'shader_library_integration_frag',
  stage: FT_SHADER_STAGES.FRAGMENT,
  entryPoint: 'fsMain',
  opaque: true,
  includes: ['core', 'space_depth', 'color', 'lighting', 'fragment_utils'],
  uniforms: [{
    name: 'uAudit',
    structName: 'ShaderLibAuditUniforms',
    group: 0,
    binding: 0,
    fields: [
      { name: 'invViewProj', type: 'mat4x4<f32>' },
      { name: 'viewProj', type: 'mat4x4<f32>' },
      { name: 'nearFarMaxLum', type: 'vec4<f32>' },
    ],
  }],
  textures: [{ name: 'uDepthTex', type: 'texture_2d<f32>', group: 0, binding: 1 }],
  samplers: [{ name: 'uLinearSamp', type: 'sampler', group: 0, binding: 2 }],
  inputs: [{ name: 'vScreenUv', type: 'vec2<f32>', location: 0 }],
  outputs: [{ name: 'color', type: 'vec4<f32>', location: 0 }],
  bodyWgsl: `
  let rawD : f32 = textureSampleLevel(uDepthTex, uLinearSamp, vScreenUv, 0.0).r;
  let worldPos : vec3<f32> = ComputeWorldSpacePosition(vScreenUv, rawD, uAudit.invViewProj);
  let surfNormal : vec3<f32> = ReconstructWorldNormalFromPosition(worldPos);
  let oct : vec2<f32> = EncodeOctNormal(SafeNormalize(surfNormal));
  let decN : vec3<f32> = DecodeOctNormal(oct);
  let unpackN : vec3<f32> = UnpackNormalRG(oct);
  let eyeZ : f32 = LinearEyeDepth(rawD, uAudit.nearFarMaxLum.x, uAudit.nearFarMaxLum.y);
  let closer : bool = CompareCloserDepth(rawD, 0.5);
  let sky : bool = IsSkyDepth(rawD);
  let clipP : vec4<f32> = uAudit.viewProj * vec4<f32>(worldPos, 1.0);
  let reUv : vec2<f32> = ClipToScreenUv(clipP);
  let dither : f32 = InterleavedGradientNoise(reUv * 512.0);
  let weight : f32 = Smoothstep01(Saturate(SafeRcp(eyeZ + 1.0))) * PositivePow(0.8 + dither * 0.2, 2.2);
  let linCol : vec3<f32> = SRGBToLinear(Saturate3(decN * 0.5 + unpackN * 0.5));
  let litPbr : vec3<f32> = ComputeDirectionalPbr(linCol, 0.25, 0.42, decN, SafeNormalize(-worldPos), SafeNormalize(vec3<f32>(0.5, 0.7, 0.4)), vec3<f32>(2.2, 2.0, 1.8));
  let envF : vec3<f32> = FresnelSchlickRoughness(Saturate(dot(decN, SafeNormalize(-worldPos))), vec3<f32>(0.04), 0.42);
  let hdrCol : vec3<f32> = ClampHdr((litPbr + envF * 0.2) * (weight + select(0.1, 0.5, closer)), uAudit.nearFarMaxLum.z);
  let lum : f32 = Luminance(hdrCol);
  let outCol : vec3<f32> = LinearToSRGB(ACESToneMapping(hdrCol));
  return vec4<f32>(select(outCol, vec3<f32>(lum), sky), 1.0);
`,
});

const _compiled = createFtShaderCompiler().compile(SHADER_LIBRARY_AUDIT_SCHEMA, {
  targets: [FT_SHADER_TARGETS.WGSL, FT_SHADER_TARGETS.GLSL300],
  preferNaga: false,
});

export const WGSL_SHADER_LIBRARY_INTEGRATION_FRAG = _compiled.outputs.wgsl;
export const GLSL300_SHADER_LIBRARY_INTEGRATION_FRAG = _compiled.outputs.glsl300;
