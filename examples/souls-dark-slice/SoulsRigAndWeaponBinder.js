// SoulsRigAndWeaponBinder.js — 决策 #132 Wave 2 49 骨魂系角色跨局部轴向四元数重定向（容错忽略 Jaw + 锁水平根漂移）与精确皮肤米制武器握持（<=300L · 0 裸 THREE.*）。

import {
  makeBackendEuler, makeBackendGroup, makeBackendMat4,
  makeBackendQuat, makeBackendVec3, resolveRenderingBackend,
} from '../../backend-adapter/index.js';
import { buildProceduralCharacterRig } from './SoulsAtmosphereAndShaders.js';

const ANIM_GLB_BASE = '/shared-assets/animations/souls-action-pack';
export const SOULS_ANIM_CLIPS = Object.freeze({
  idle: `${ANIM_GLB_BASE}/anim_idle.glb`,
  run: `${ANIM_GLB_BASE}/anim_run.glb`,
  combatIdle: `${ANIM_GLB_BASE}/anim_combat_idle.glb`,
  attackLight: `${ANIM_GLB_BASE}/anim_attack_light_1.glb`,
  attackHeavy: `${ANIM_GLB_BASE}/anim_attack_heavy.glb`,
  roll: `${ANIM_GLB_BASE}/anim_roll_forward.glb`,
  hitReact: `${ANIM_GLB_BASE}/anim_hit_react.glb`,
  death: `${ANIM_GLB_BASE}/anim_death.glb`,
});

const asCtx = (backendOrThree) => resolveRenderingBackend(backendOrThree, backendOrThree);
const optNew = (ctx, name, args, fb = null) => (
  typeof ctx.rawThree?.[name] === 'function' ? new ctx.rawThree[name](...args) : (fb ? fb() : null)
);

/**
 * 精确绑定态世界四元数基变换重定向：
 * 解决 souls-action-pack (+Y 主骨轴) 与 souls_hero_knight / souls_boss_sentinel (+X 主骨轴, 49 骨无 Jaw) 的局部轴系差异，
 * L_tgt(B) = inv(C(parent)) * L_src(B) * C(B)，其中 C(B) = inv(W_src_bind(B)) * W_tgt_bind(B)。
 */
export function retargetClipForCharacter(backendOrThree, clipEntry, _characterRoot, targetBindLookup) {
  const ctx = asCtx(backendOrThree);
  const rawClip = clipEntry.clip;
  const srcRoot = clipEntry.sourceRoot;
  srcRoot.updateMatrixWorld?.(true);

  const srcWorldQuats = new Map();
  const srcLocalPos = new Map();
  srcRoot.traverse?.((n) => {
    if (!n.name) return;
    srcWorldQuats.set(n.name, n.getWorldQuaternion(makeBackendQuat(ctx)));
    srcLocalPos.set(n.name, n.position.clone());
  });

  const basisC = new Map();
  for (const [name, tgtInfo] of targetBindLookup.entries()) {
    const wSrc = srcWorldQuats.get(name);
    if (wSrc) basisC.set(name, wSrc.clone().invert().multiply(tgtInfo.worldQuat));
  }

  const tracks = [];
  const qSrc = makeBackendQuat(ctx);
  const qOut = makeBackendQuat(ctx);
  const identQ = makeBackendQuat(ctx);

  for (let i = 0; i < rawClip.tracks.length; i += 1) {
    const tr = rawClip.tracks[i];
    const dotIdx = tr.name.lastIndexOf('.');
    const nodeName = dotIdx > 0 ? tr.name.slice(0, dotIdx) : tr.name;
    const propName = dotIdx > 0 ? tr.name.slice(dotIdx + 1) : '';
    const tgtInfo = targetBindLookup.get(nodeName);
    if (!tgtInfo || nodeName === 'Armature' || nodeName === 'Root') continue;

    if (propName === 'quaternion') {
      const cBone = basisC.get(nodeName) || identQ;
      const cParentInv = (basisC.get(tgtInfo.parentName) || identQ).clone().invert();
      const srcVals = tr.values;
      const dstVals = new Float32Array(srcVals.length);
      for (let k = 0; k + 3 < srcVals.length; k += 4) {
        qSrc.set(srcVals[k], srcVals[k + 1], srcVals[k + 2], srcVals[k + 3]);
        qOut.copy(cParentInv).multiply(qSrc).multiply(cBone).normalize();
        dstVals[k] = qOut.x; dstVals[k + 1] = qOut.y; dstVals[k + 2] = qOut.z; dstVals[k + 3] = qOut.w;
      }
      const qTrack = optNew(ctx, 'QuaternionKeyframeTrack', [tr.name, Float32Array.from(tr.times), dstVals], () => ({ name: tr.name, times: Float32Array.from(tr.times), values: dstVals }));
      tracks.push(qTrack);
    } else if (propName === 'position' && nodeName === 'Hips') {
      // 仅保留 Hips 垂直起伏增量（厘米转米 * 0.01），锁定 X/Z 防根漂移，绝不覆盖子骨骼绑定长度
      const srcHipsBindY = srcLocalPos.get('Hips')?.y ?? tr.values[1] ?? 87.628;
      const tgtBind = tgtInfo.localPos;
      const srcVals = tr.values;
      const dstVals = new Float32Array(srcVals.length);
      for (let k = 0; k + 2 < srcVals.length; k += 3) {
        dstVals[k] = tgtBind.x;
        dstVals[k + 1] = tgtBind.y + (srcVals[k + 1] - srcHipsBindY) * 0.01;
        dstVals[k + 2] = tgtBind.z;
      }
      const vTrack = optNew(ctx, 'VectorKeyframeTrack', [tr.name, Float32Array.from(tr.times), dstVals], () => ({ name: tr.name, times: Float32Array.from(tr.times), values: dstVals }));
      tracks.push(vTrack);
    }
  }
  return optNew(ctx, 'AnimationClip', [rawClip.name, rawClip.duration, tracks], () => ({ name: rawClip.name, duration: rawClip.duration, tracks }));
}

function captureTargetBindLookup(ctx, characterRoot) {
  characterRoot.updateMatrixWorld?.(true);
  const map = new Map();
  characterRoot.traverse?.((n) => {
    if (!n.name) return;
    map.set(n.name, {
      parentName: n.parent?.name || '',
      worldQuat: n.getWorldQuaternion(makeBackendQuat(ctx)),
      localPos: n.position.clone(),
    });
  });
  return map;
}

export function computeHandPalmBindPosMeters(backendOrThree, skinnedMesh, handBoneName = 'Hand_R') {
  const ctx = asCtx(backendOrThree);
  const skel = skinnedMesh?.skeleton;
  if (!skel) return { boneIndex: -1, palmPos: makeBackendVec3(ctx, -0.78, 1.30, 0.02) };
  const boneIndex = skel.bones.findIndex((b) => b.name === handBoneName);
  if (boneIndex < 0) return { boneIndex: -1, palmPos: makeBackendVec3(ctx, -0.78, 1.30, 0.02) };
  const posAttr = skinnedMesh.geometry.attributes.position;
  const idxAttr = skinnedMesh.geometry.attributes.skinIndex;
  const wtAttr = skinnedMesh.geometry.attributes.skinWeight;
  let sx = 0, sy = 0, sz = 0, sw = 0;
  for (let v = 0; v < posAttr.count; v += 1) {
    for (let k = 0; k < 4; k += 1) {
      const j = idxAttr.getComponent(v, k);
      const w = wtAttr.getComponent(v, k);
      if (j === boneIndex && w > 0.2) {
        sx += posAttr.getX(v) * w; sy += posAttr.getY(v) * w; sz += posAttr.getZ(v) * w; sw += w;
      }
    }
  }
  const palmPos = sw > 0.001
    ? makeBackendVec3(ctx, sx / sw, sy / sw, sz / sw)
    : makeBackendVec3(ctx, -0.78, 1.30, 0.02);
  return { boneIndex, palmPos };
}

export async function loadSoulsSharedClipBank(commercialAvailable, gltfLoader) {
  const rawClipBank = {};
  if (!commercialAvailable || !gltfLoader) return rawClipBank;
  await Promise.all(Object.entries(SOULS_ANIM_CLIPS).map(async ([k, url]) => {
    try {
      const g = await gltfLoader.loadAsync(url);
      if (g.animations?.[0] && g.scene) rawClipBank[k] = { clip: g.animations[0], sourceRoot: g.scene };
    } catch (err) {
      console.debug?.('[SoulsRig] anim fallback:', k, err?.message || err);
    }
  }));
  return rawClipBank;
}

export async function buildAnimatedSoulsFighter({
  THREE = null, backendAdapter = null, scene, commercialAvailable, gltfLoader, loadGlbOrFallback,
  rawClipBank, sharedFogUniforms, mixersOut, sliceGlbBase,
  charGlb, weaponGlb, gripOffsetY, isBoss,
}) {
  const ctx = resolveRenderingBackend(backendAdapter, THREE);
  const holder = makeBackendGroup(ctx);
  const charMats = [], weaponMats = [], actions = {};
  let skinnedMesh = null, mixer = null, activeClipKey = '', procRig = null;

  const charLoaded = await loadGlbOrFallback(
    `${sliceGlbBase}/${charGlb}`,
    () => {
      procRig = buildProceduralCharacterRig(ctx.driver, isBoss, sharedFogUniforms);
      charMats.push(...procRig.materials);
      return procRig.root;
    },
    { isChar: true }
  );
  holder.add(charLoaded.root);
  if (charLoaded.isCommercial) {
    charLoaded.root.traverse?.((c) => {
      if (c.isBone) c.position.multiplyScalar(0.01);
      if (c.isSkinnedMesh) {
        if (!skinnedMesh) skinnedMesh = c;
        c.frustumCulled = false;
        const invs = c.skeleton?.boneInverses || [];
        for (let i = 0; i < invs.length; i += 1) {
          const e = invs[i].elements;
          e[12] *= 0.01; e[13] *= 0.01; e[14] *= 0.01;
        }
      }
      if (c.isMesh) {
        if (Array.isArray(c.material)) charMats.push(...c.material);
        else charMats.push(c.material);
      }
    });
    const bindLookup = captureTargetBindLookup(ctx, charLoaded.root);
    mixer = optNew(ctx, 'AnimationMixer', [charLoaded.root]);
    if (mixer) {
      mixersOut.push(mixer);
      const loopOnce = ctx.rawThree?.LoopOnce ?? 2200;
      for (const [k, clipEntry] of Object.entries(rawClipBank)) {
        const clean = retargetClipForCharacter(ctx.driver, clipEntry, charLoaded.root, bindLookup);
        const act = mixer.clipAction(clean);
        if (k === 'attackLight' || k === 'attackHeavy' || k === 'roll' || k === 'hitReact' || k === 'death') {
          act.setLoop(loopOnce, 1);
          act.clampWhenFinished = true;
        }
        actions[k] = act;
      }
    }
  }

  const weaponPivot = makeBackendGroup(ctx);
  let weaponNode = procRig?.weaponNode || weaponPivot;
  if (commercialAvailable && gltfLoader) {
    const wepLoaded = await loadGlbOrFallback(`${sliceGlbBase}/${weaponGlb}`, () => makeBackendGroup(ctx), { isChar: true, isWeapon: true });
    wepLoaded.root.position.set(0, -gripOffsetY, 0);
    wepLoaded.root.traverse?.((c) => {
      if (c.isMesh) {
        if (Array.isArray(c.material)) weaponMats.push(...c.material);
        else weaponMats.push(c.material);
      }
    });
    weaponPivot.add(wepLoaded.root);
    scene.add(weaponPivot);
    weaponNode = weaponPivot;
  }
  scene.add(holder);

  const handBind = computeHandPalmBindPosMeters(ctx.driver, skinnedMesh, 'Hand_R');
  const skinMatScratch = makeBackendMat4(ctx);
  const palmWorldScratch = makeBackendVec3(ctx);
  const tipWorldScratch = makeBackendVec3(ctx);
  const unitUpScratch = makeBackendVec3(ctx, 0, 1.0, 0);
  const posScratch = makeBackendVec3(ctx);
  const quatScratch = makeBackendQuat(ctx);
  const scaleScratch = makeBackendVec3(ctx);
  const gripEuler = makeBackendEuler(ctx);
  gripEuler.set?.(Math.PI * 0.46, 0.06, -0.08);
  const gripQuatOffset = makeBackendQuat(ctx);
  gripQuatOffset.setFromEuler?.(gripEuler);

  function playClip(key, timeScale = 1.0) {
    if (!mixer || !actions[key]) return;
    if (activeClipKey !== key) {
      const prev = actions[activeClipKey], next = actions[key];
      next.reset(); next.timeScale = timeScale; next.play();
      if (prev) prev.crossFadeTo(next, 0.14, false);
      activeClipKey = key;
    } else {
      actions[key].timeScale = timeScale;
    }
  }

  function syncAnimAndWeapon(dt, state, rimPulse = 0, telegraph = 0, weaponGlow = telegraph) {
    for (let i = 0; i < charMats.length; i += 1) {
      const lu = charMats[i]?.userData?.ftLocalUniforms;
      if (lu) { lu.uHitRimPulse.value = rimPulse; lu.uTelegraphGlow.value = telegraph; }
    }
    for (let i = 0; i < weaponMats.length; i += 1) {
      const lu = weaponMats[i]?.userData?.ftLocalUniforms;
      if (lu) { lu.uHitRimPulse.value = rimPulse * 0.4; lu.uTelegraphGlow.value = weaponGlow; }
    }
    if (mixer) {
      let clipKey = isBoss ? 'combatIdle' : 'idle', spd = 1.0;
      if (state === 'dead') clipKey = 'death';
      else if (state === 'run' || state === 'chase' || state === 'patrol') { clipKey = 'run'; spd = state === 'patrol' ? 0.62 : 1.05; }
      else if (state === 'roll') { clipKey = 'roll'; spd = 1.35; }
      else if (state === 'hit_stagger' || state === 'staggered' || state === 'riposted') { clipKey = 'hitReact'; spd = state === 'staggered' ? 0.35 : 1.0; }
      else if (state.includes('heavy') || state.includes('slam') || state === 'riposte' || state === 'phase2_burst') { clipKey = 'attackHeavy'; spd = state.startsWith('windup_') ? 0.45 : 1.25; }
      else if (state.startsWith('attack_') || state.startsWith('windup_') || state.startsWith('strike_')) { clipKey = 'attackLight'; spd = state.startsWith('windup_') ? 0.38 : 1.32; }
      playClip(clipKey, spd);
      mixer.update(dt);
    } else if (procRig) {
      const t = performance.now() * 0.006;
      procRig.armPivot.rotation.x = (state.startsWith('attack') || state.startsWith('strike')) ? 1.15 : Math.sin(t) * 0.12;
    }

    holder.updateMatrixWorld?.(true);
    if (skinnedMesh && handBind.boneIndex >= 0 && weaponPivot.parent) {
      const bone = skinnedMesh.skeleton.bones[handBind.boneIndex];
      const inv = skinnedMesh.skeleton.boneInverses[handBind.boneIndex];
      skinMatScratch.multiplyMatrices(bone.matrixWorld, inv);
      palmWorldScratch.copy(handBind.palmPos).applyMatrix4(skinMatScratch);
      skinMatScratch.decompose(posScratch, quatScratch, scaleScratch);
      weaponPivot.position.copy(palmWorldScratch);
      weaponPivot.quaternion.copy(quatScratch).multiply(gripQuatOffset);
      weaponPivot.scale.copy(scaleScratch);
      weaponPivot.updateMatrixWorld(true);
      tipWorldScratch.set(0, isBoss ? 1.35 : 1.25, 0).applyMatrix4(weaponPivot.matrixWorld);
    } else {
      weaponNode.getWorldPosition?.(palmWorldScratch);
      tipWorldScratch.copy(palmWorldScratch).add(unitUpScratch);
    }
  }

  return {
    holder, weaponPivot, syncAnimAndWeapon,
    getWeaponWorldPos: () => [palmWorldScratch.x, palmWorldScratch.y, palmWorldScratch.z],
    getWeaponTipPos: () => [tipWorldScratch.x, tipWorldScratch.y, tipWorldScratch.z],
  };
}
