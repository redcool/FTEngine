#!/usr/bin/env node
// fbx-to-ftvm-cli.mjs — 一键美术资产入库 CLI（FBX/GLB/glTF/OBJ → Blender 拆图+Opaque ORM → Rust Cluster DAG .ftvm v2 → 水密/UV/Skin4 全自动体检 + asset-manifest.json，v0.2.8.0 · <=245L）。

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import {
  FTVM_ATTR_MAT_SLOT,
  FTVM_CLUSTER_META_STRIDE,
  decodeClusterFromPageBytes,
  parseFtvgHeaderAndTables,
} from './FtvmBinaryFormat.js';
import {
  FTAN_MAGIC,
  FTAN_HEADER_BYTES,
  encodeFtvmAnimClipBuffer,
  parseFtvmAnimClipBuffer,
  parseGlbChunks,
  bakeGlbSkinAnimationToFtan,
} from './GlbSkinAnimBaker.js';

export { FTAN_MAGIC, FTAN_HEADER_BYTES, encodeFtvmAnimClipBuffer, parseFtvmAnimClipBuffer };

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const BAKER_CRATE_DIR = path.resolve(THIS_DIR, '../../../FTCommonTools/virtual-mesh/baker-rs');

function quantPosKey(x, y, z) {
  return `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
}

/** 对任意 .ftvm v2 二进制执行工业级自动化体检（水密开放边、UV 跳变、多材质槽、Skin4 权重归一化）。 */
export function auditFtvmBinaryBuffer(rawBytes) {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  const { header, pageTable, clusterMetaF32, clusterMetaU32 } = parseFtvgHeaderAndTables(bytes);
  const lodStats = new Map();
  let skinTotal = 0, skinValid = 0;

  for (let c = 0; c < header.clusterCount; c += 1) {
    const o = c * FTVM_CLUSTER_META_STRIDE;
    const lod = Math.round(clusterMetaF32[o + 10]);
    const pid = clusterMetaU32[o + 12];
    const off = clusterMetaU32[o + 13];
    const vCnt = clusterMetaU32[o + 14];
    const packedTri = clusterMetaU32[o + 15];
    const triCnt = packedTri & 0xffff;
    const subMatId = (packedTri >>> 16) & 0xffff;
    const pEntry = pageTable[pid];
    const dec = decodeClusterFromPageBytes(
      bytes.subarray(pEntry.byteOffset, pEntry.byteOffset + pEntry.byteLength),
      off, vCnt, triCnt, header.attrFlags
    );
    if (!lodStats.has(lod)) {
      lodStats.set(lod, { lod, clusters: 0, tris: 0, edgeCounts: new Map(), subMatSet: new Set(), bigJumpTris: 0, degenerateTris: 0 });
    }
    const st = lodStats.get(lod);
    st.clusters += 1;
    st.tris += triCnt;
    st.subMatSet.add(subMatId);

    const pKeys = new Array(vCnt);
    for (let i = 0; i < vCnt; i += 1) {
      pKeys[i] = quantPosKey(dec.positions[i * 3], dec.positions[i * 3 + 1], dec.positions[i * 3 + 2]);
      if (dec.blendWeights) {
        skinTotal += 1;
        const wSum = dec.blendWeights[i * 4] + dec.blendWeights[i * 4 + 1] + dec.blendWeights[i * 4 + 2] + dec.blendWeights[i * 4 + 3];
        if (wSum >= 248 && wSum <= 262) skinValid += 1;
      }
    }
    for (let t = 0; t < triCnt; t += 1) {
      const i0 = dec.indices[t * 3], i1 = dec.indices[t * 3 + 1], i2 = dec.indices[t * 3 + 2];
      // 检测退化零面积三角形（美术导出常见垃圾面预警）
      const e1x = dec.positions[i1 * 3] - dec.positions[i0 * 3], e1y = dec.positions[i1 * 3 + 1] - dec.positions[i0 * 3 + 1], e1z = dec.positions[i1 * 3 + 2] - dec.positions[i0 * 3 + 2];
      const e2x = dec.positions[i2 * 3] - dec.positions[i0 * 3], e2y = dec.positions[i2 * 3 + 1] - dec.positions[i0 * 3 + 1], e2z = dec.positions[i2 * 3 + 2] - dec.positions[i0 * 3 + 2];
      const cx = e1y * e2z - e1z * e2y, cy = e1z * e2x - e1x * e2z, cz = e1x * e2y - e1y * e2x;
      if ((cx * cx + cy * cy + cz * cz) < 1e-12) st.degenerateTris += 1;
      const triEdges = [[i0, i1], [i1, i2], [i2, i0]];
      for (const [a, b] of triEdges) {
        const ka = pKeys[a], kb = pKeys[b];
        if (ka === kb) continue;
        const ek = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
        st.edgeCounts.set(ek, (st.edgeCounts.get(ek) || 0) + 1);
      }
      if (header.hasUv) {
        const du = Math.max(
          Math.abs(dec.uvs[i0 * 2] - dec.uvs[i1 * 2]),
          Math.abs(dec.uvs[i1 * 2] - dec.uvs[i2 * 2]),
          Math.abs(dec.uvs[i2 * 2] - dec.uvs[i0 * 2]),
        );
        const dv = Math.max(
          Math.abs(dec.uvs[i0 * 2 + 1] - dec.uvs[i1 * 2 + 1]),
          Math.abs(dec.uvs[i1 * 2 + 1] - dec.uvs[i2 * 2 + 1]),
          Math.abs(dec.uvs[i2 * 2 + 1] - dec.uvs[i0 * 2 + 1]),
        );
        if (du > 0.75 || dv > 0.75) st.bigJumpTris += 1;
      }
    }
  }

  const lods = [...lodStats.values()]
    .sort((a, b) => a.lod - b.lod)
    .map((st) => {
      let open3dEdges = 0;
      for (const cnt of st.edgeCounts.values()) { if (cnt === 1) open3dEdges += 1; }
      return {
        lod: st.lod,
        clusters: st.clusters,
        tris: st.tris,
        open3dEdges,
        bigJumpTris: st.bigJumpTris,
        degenerateTris: st.degenerateTris,
        subMaterialIds: [...st.subMatSet].sort((a, b) => a - b),
      };
    });
  const skinInvalid = skinTotal - skinValid;
  const warnings = [];
  if (lods[0] && lods[0].degenerateTris > Math.max(4, lods[0].tris * 0.02)) {
    warnings.push(`LOD0 退化零面积三角过多 (${lods[0].degenerateTris}/${lods[0].tris})`);
  }
  if (lods[0] && lods[0].bigJumpTris > Math.max(4, lods[0].tris * 0.05)) {
    warnings.push(`LOD0 存在 UV 异常跨岛拉伸 (${lods[0].bigJumpTris} tris)`);
  }
  if (skinInvalid > 0) warnings.push(`Skin4 权重未归一化顶点数: ${skinInvalid}`);
  return {
    version: header.version,
    clusterCount: header.clusterCount,
    maxLodLevel: header.maxLodLevel,
    totalLod0Tris: header.totalLod0Tris,
    pageCount: pageTable.length,
    byteLength: bytes.byteLength,
    attrFlags: header.attrFlags,
    hasUv: header.hasUv,
    hasColor0: header.hasColor0,
    hasSkin4: header.hasSkin4,
    hasTangent: header.hasTangent,
    hasMultiMaterial: (header.attrFlags & FTVM_ATTR_MAT_SLOT) !== 0,
    skin4: { totalVerts: skinTotal, normalizedVerts: skinValid, invalidVerts: skinInvalid },
    lods,
    warnings,
    passed: skinInvalid === 0 && lods.length > 0,
  };
}

function resolveRustBakerBinary() {
  const exe = process.platform === 'win32' ? 'ft-virtual-mesh-baker.exe' : 'ft-virtual-mesh-baker';
  const candidates = [
    process.env.FT_VM_BAKER_BIN,
    path.resolve(THIS_DIR, '../../../tmp/baker-target/release', exe),
    path.resolve(BAKER_CRATE_DIR, 'target/release', exe),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  const targetDir = path.resolve(THIS_DIR, '../../../tmp/baker-target');
  execFileSync('cargo', ['build', '--release'], {
    cwd: BAKER_CRATE_DIR,
    env: { ...process.env, CARGO_TARGET_DIR: targetDir },
    stdio: 'pipe',
  });
  return path.join(targetDir, 'release', exe);
}

function buildBlenderFbxExportPy() {
  return [
    'import bpy, json, math, os, struct, sys',
    'from mathutils import Matrix',
    'argv = sys.argv[sys.argv.index("--") + 1:]',
    'in_fbx, out_glb, out_dir, name, tex_sz = argv[0], argv[1], argv[2], argv[3], int(argv[4])',
    'bpy.ops.wm.read_factory_settings(use_empty=True)',
    'bpy.ops.import_scene.fbx(filepath=in_fbx, use_anim=True)',
    'bpy.ops.export_scene.gltf(filepath=out_glb, export_format="GLB", export_texcoords=True, export_normals=True, export_tangents=True, export_skins=True, export_animations=True, export_materials="EXPORT")',
    'os.makedirs(out_dir, exist_ok=True)',
    'arm = next((o for o in bpy.data.objects if o.type == "ARMATURE"), None)',
    'if arm and arm.animation_data and arm.animation_data.action and os.path.exists(out_glb):',
    '    raw = open(out_glb, "rb").read()',
    '    jlen = struct.unpack("<I", raw[12:16])[0]',
    '    gltf = json.loads(raw[20:20 + jlen].decode("utf-8"))',
    '    skins = gltf.get("skins") or []',
    '    if skins:',
    '        nodes = gltf.get("nodes") or []',
    '        jnames = [nodes[ji].get("name", "") for ji in skins[0].get("joints", [])]',
    '        act = arm.animation_data.action',
    '        f0, f1 = int(round(act.frame_range[0])), int(round(act.frame_range[1]))',
    '        fcnt = max(1, f1 - f0 + 1)',
    '        fps = float(bpy.context.scene.render.fps) / max(1e-6, float(bpy.context.scene.render.fps_base))',
    '        C = Matrix.Rotation(-math.pi * 0.5, 4, "X"); C_inv = C.inverted()',
    '        arm_w = arm.matrix_world.copy()',
    '        rest_inv = {b.name: (arm_w @ b.matrix_local).inverted() for b in arm.data.bones}',
    '        ident = Matrix.Identity(4)',
    '        buf = bytearray(struct.pack("<4sIIf", b"FTAN", len(jnames), fcnt, fps))',
    '        for f in range(f0, f1 + 1):',
    '            bpy.context.scene.frame_set(f)',
    '            ea = arm.evaluated_get(bpy.context.evaluated_depsgraph_get())',
    '            ew = ea.matrix_world',
    '            for bn in jnames:',
    '                pb = ea.pose.bones.get(bn); ri = rest_inv.get(bn)',
    '                m = (C @ (ew @ pb.matrix) @ ri @ C_inv) if (pb and ri) else ident',
    '                for col in range(4):',
    '                    for row in range(4): buf.extend(struct.pack("<f", float(m[row][col])))',
    '        open(os.path.join(out_dir, f"{name}.ftan"), "wb").write(buf)',
    'diff_img = nor_img = spec_img = None',
    'for img in bpy.data.images:',
    '    if img.size[0] <= 0:',
    '        try: img.reload()',
    '        except Exception: pass',
    '    if img.size[0] <= 0 and img.packed_file:',
    '        try:',
    '            _t = os.path.join(out_dir, f"__tmp_unpack_{abs(hash(img.name))}.png")',
    '            open(_t, "wb").write(img.packed_file.data)',
    '            img = bpy.data.images.load(_t, check_existing=False)',
    '            os.remove(_t)',
    '        except Exception: continue',
    '    if img.size[0] <= 0: continue',
    '    ln = img.name.lower()',
    '    if "normal" in ln or "norm" in ln or "_n." in ln: nor_img = nor_img or img',
    '    elif "spec" in ln or "gloss" in ln or "rough" in ln or "metal" in ln: spec_img = spec_img or img',
    '    elif "diff" in ln or "albedo" in ln or "base" in ln or "color" in ln: diff_img = diff_img or img',
    'def save_rgb_png(img, dst_path, as_orm=False):',
    '    c = img.copy()',
    '    if c.size[0] > tex_sz or c.size[1] > tex_sz: c.scale(tex_sz, tex_sz)',
    '    px = list(c.pixels)',
    '    if as_orm:',
    '        for i in range(0, len(px), 4):',
    '            g = max(0.0, min(1.0, (px[i] + px[i+1] + px[i+2]) / 3.0))',
    '            px[i], px[i+1], px[i+2], px[i+3] = 1.0, max(0.08, min(0.95, 1.0 - g * 0.65)), 0.04, 1.0',
    '    else:',
    '        for i in range(3, len(px), 4): px[i] = 1.0',
    '    c.pixels = px; c.file_format = "PNG"; c.filepath_raw = dst_path; c.save()',
    '    bpy.data.images.remove(c)',
    'if diff_img: save_rgb_png(diff_img, os.path.join(out_dir, f"{name}_diff.png"), False)',
    'if nor_img: save_rgb_png(nor_img, os.path.join(out_dir, f"{name}_nor.png"), False)',
    'if spec_img: save_rgb_png(spec_img, os.path.join(out_dir, f"{name}_orm.png"), True)',
  ].join('\n');
}

/** 一键执行 FBX/GLB/glTF/OBJ → .ftvm v2 + 贴图抽取 + 自动体检 + manifest 生成。 */
export function runFbxToFtvmPipeline({
  inputPath,
  outDir,
  name = '',
  texSize = 1024,
  autoUv = 'off',
  normalizeHeight = 0,
  packKtx2 = false,
  blenderBin = process.env.BLENDER_BIN || 'blender',
} = {}) {
  if (!inputPath || !outDir) throw new Error('必须指定 --input 与 --out-dir');
  const absIn = path.resolve(inputPath);
  const absOut = path.resolve(outDir);
  fs.mkdirSync(absOut, { recursive: true });
  const stem = name || path.basename(absIn, path.extname(absIn)).replace(/[^a-zA-Z0-9_-]/g, '_');
  const ext = path.extname(absIn).toLowerCase();

  let bakerInput = absIn;
  const textures = {};
  if (ext === '.fbx') {
    const tmpPy = path.join(os.tmpdir(), `ft_fbx2glb_${process.pid}_${Date.now()}.py`);
    const outGlb = path.join(absOut, `${stem}.glb`);
    fs.writeFileSync(tmpPy, buildBlenderFbxExportPy(), 'utf8');
    try {
      execFileSync(blenderBin, ['--background', '--python', tmpPy, '--', absIn, outGlb, absOut, stem, String(texSize)], { stdio: 'pipe' });
    } finally {
      if (fs.existsSync(tmpPy)) fs.unlinkSync(tmpPy);
    }
    bakerInput = outGlb;
    for (const [k, suf] of [['albedo', '_diff.png'], ['normal', '_nor.png'], ['orm', '_orm.png']]) {
      if (fs.existsSync(path.join(absOut, `${stem}${suf}`))) textures[k] = `${stem}${suf}`;
    }
  }
  // 兜底直接从 GLB 内嵌 images bufferView 提取 PNG/JPEG（兼容 Blender 5.x 打包 FBX 贴图与纯 GLB 输入）
  if (path.extname(bakerInput).toLowerCase() === '.glb' && fs.existsSync(bakerInput) && (!textures.albedo || !textures.normal || !textures.orm)) {
    try {
      const { gltf, binBytes: bin } = parseGlbChunks(fs.readFileSync(bakerInput));
      for (const img of (gltf.images || [])) {
        if (img.bufferView === undefined) continue;
        const bv = gltf.bufferViews?.[img.bufferView];
        if (!bv) continue;
        const ln = String(img.name || '').toLowerCase();
        const extImg = String(img.mimeType || '').includes('jpeg') ? '.jpg' : '.png';
        let slot = null, suf = null;
        if (!textures.normal && (ln.includes('normal') || ln.includes('norm'))) { slot = 'normal'; suf = `_nor${extImg}`; }
        else if (!textures.orm && (ln.includes('spec') || ln.includes('gloss') || ln.includes('rough') || ln.includes('metal') || ln.includes('orm'))) { slot = 'orm'; suf = `_orm${extImg}`; }
        else if (!textures.albedo && (ln.includes('diff') || ln.includes('albedo') || ln.includes('base') || ln.includes('color'))) { slot = 'albedo'; suf = `_diff${extImg}`; }
        if (slot && suf) {
          const off = bv.byteOffset || 0;
          fs.writeFileSync(path.join(absOut, `${stem}${suf}`), bin.subarray(off, off + bv.byteLength));
          textures[slot] = `${stem}${suf}`;
        }
      }
    } catch { /* non-fatal */ }
  }

  const bakerBin = resolveRustBakerBinary();
  const ftvmName = `${stem}.ftvm`;
  const ftvmPath = path.join(absOut, ftvmName);
  const colliderName = `${stem}.collider.json`;
  const colliderPath = path.join(absOut, colliderName);
  const args = ['--mode', 'asset', '--input', bakerInput, '--output', ftvmPath, '--export-collider', colliderPath];
  if (autoUv && autoUv !== 'off') args.push('--auto-uv', autoUv);
  if (Number(normalizeHeight) > 0) args.push('--normalize-height', String(normalizeHeight));
  execFileSync(bakerBin, args, { stdio: 'pipe' });

  const ktx2Textures = {};
  if (packKtx2 && Object.keys(textures).length > 0) {
    const ktx2Cli = path.resolve(THIS_DIR, '../../../FTCommonTools/ktx2-pipeline/pack-ktx2.mjs');
    if (fs.existsSync(ktx2Cli)) {
      const ktxDir = path.join(absOut, 'ktx2');
      fs.mkdirSync(ktxDir, { recursive: true });
      execFileSync(process.execPath, [ktx2Cli, '--input-dir', absOut, '--out-dir', ktxDir, '--skip-existing'], { stdio: 'pipe' });
      for (const [k, pngName] of Object.entries(textures)) {
        const ktxName = pngName.replace(/\.png$/i, '.ktx2');
        if (fs.existsSync(path.join(ktxDir, ktxName))) ktx2Textures[k] = `ktx2/${ktxName}`;
      }
    }
  }

  const ftanName = `${stem}.ftan`;
  const ftanPath = path.join(absOut, ftanName);
  let animClipMeta = null;
  if (ext === '.fbx' && fs.existsSync(ftanPath)) {
    const parsed = parseFtvmAnimClipBuffer(fs.readFileSync(ftanPath));
    animClipMeta = { file: ftanName, name: 'blender_evaluated', boneCount: parsed.boneCount, frameCount: parsed.frameCount, fps: parsed.fps };
  } else if (path.extname(bakerInput).toLowerCase() === '.glb' && fs.existsSync(bakerInput)) {
    const bakedAnim = bakeGlbSkinAnimationToFtan(fs.readFileSync(bakerInput), { fps: 30, rootInPlace: true });
    if (bakedAnim?.ftanBytes) {
      fs.writeFileSync(ftanPath, bakedAnim.ftanBytes);
      animClipMeta = { file: ftanName, name: bakedAnim.name, boneCount: bakedAnim.boneCount, frameCount: bakedAnim.frameCount, fps: bakedAnim.fps };
    }
  }

  const audit = auditFtvmBinaryBuffer(fs.readFileSync(ftvmPath));
  const manifest = {
    schemaVersion: 1,
    assetName: stem,
    ftvmFile: ftvmName,
    ftanFile: animClipMeta ? animClipMeta.file : null,
    animClip: animClipMeta,
    colliderFile: fs.existsSync(colliderPath) ? colliderName : null,
    textures,
    ktx2Textures,
    audit,
  };
  fs.writeFileSync(path.join(absOut, 'asset-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { ok: true, outDir: absOut, manifestPath: path.join(absOut, 'asset-manifest.json'), ...manifest };
}

function parseCli(argv) {
  const o = { texSize: 1024, autoUv: 'off', normalizeHeight: 0 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '-h' || a === '--help') o.help = true;
    else if (a === '-i' || a === '--input') o.inputPath = argv[++i];
    else if (a === '-o' || a === '--out-dir') o.outDir = argv[++i];
    else if (a === '--name') o.name = argv[++i];
    else if (a === '--tex-size') o.texSize = Number(argv[++i]) || 1024;
    else if (a === '--auto-uv') o.autoUv = argv[++i];
    else if (a === '--normalize-height') o.normalizeHeight = Number(argv[++i]) || 0;
    else if (a === '--ktx2') o.packKtx2 = true;
    else if (a === '--blender') o.blenderBin = argv[++i];
  }
  return o;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseCli(process.argv.slice(2));
  if (opts.help || !opts.inputPath || !opts.outDir) {
    console.log('用法: node fbx-to-ftvm-cli.mjs --input <model.fbx|glb|gltf|obj> --out-dir <dir> [--name id] [--tex-size 1024] [--auto-uv box|off] [--normalize-height m] [--blender path]');
    process.exit(opts.help ? 0 : 1);
  }
  try {
    process.stdout.write(`${JSON.stringify(runFbxToFtvmPipeline(opts), null, 2)}\n`);
  } catch (err) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: err?.message || String(err) }, null, 2)}\n`);
    process.exit(1);
  }
}
