// SoulsVfxAndAudioDriver.js — 决策 #132 Wave 2 商业刀光/余烬/砸地冲击波/赐福火光/顿帧微震驱动（<=390L）。
// 组合 SoulsAudioEngine，支持 0.06s 命中顿帧、二阶阻尼镜头微震，以及 --no-commercial 0 404 程序化特效回退。

import { createSoulsAudioEngine } from './SoulsAudioEngine.js';

const VFX_TEX_URLS = Object.freeze({
  slashArc: '/shared-assets/fx/commercial-vfx/slashes/vfx_slash_pro_arc_01.png',
  heavyCircle: '/shared-assets/fx/commercial-vfx/slashes/vfx_slash_toon_circle_02.png',
  hitBurst: '/shared-assets/fx/commercial-vfx/impacts/vfx_impact_pro_burst_01.png',
  shockRing: '/shared-assets/fx/commercial-vfx/explosions/vfx_expl_toon_shockwave_ring.png',
  graceGlow: '/shared-assets/fx/commercial-vfx/auras/vfx_aura_rpg_ring_glow.png',
  dustCloud: '/shared-assets/fx/commercial-vfx/auras/vfx_aura_toon_dust_cloud_2x2.png',
  sparkle: '/shared-assets/fx/synty-particle-fx/textures/synty_fx_sparkle_01.png',
});

const ROCK_SHARD_URL = '/shared-assets/fx/synty-particle-fx/meshes/fx_shard_rock_01.glb';

function createRadialGlowDataTexture(THREE, innerRgba = [255, 232, 168, 255], ringMode = false) {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = (x / (size - 1)) * 2 - 1;
      const dy = (y / (size - 1)) * 2 - 1;
      const r = Math.hypot(dx, dy);
      let a = ringMode ? Math.max(0, 1 - Math.abs(r - 0.72) * 4.2) : Math.max(0, 1 - r);
      a *= a;
      const o = (y * size + x) * 4;
      data[o] = innerRgba[0]; data[o + 1] = innerRgba[1]; data[o + 2] = innerRgba[2];
      data[o + 3] = Math.round(innerRgba[3] * a);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

export function createSoulsVfxAndAudioDriver({
  THREE,
  scene,
  gltfLoader = null,
  textureLoader = null,
  commercialAvailable = false,
  bonfirePos = [4.6, 5.977, 29.0],
  brazierPositions = [],
} = {}) {
  const audio = createSoulsAudioEngine({ commercialAvailable });
  const vfxRoot = new THREE.Group();
  vfxRoot.name = 'SoulsVfxRoot';
  scene.add(vfxRoot);

  const ownedGeos = [];
  const ownedMats = [];
  const ownedTexs = [];
  const activeFx = [];
  const flameNodes = [];
  let hitstopRemaining = 0;
  let shakeTrauma = 0;
  let shakeTime = 0;
  const shakeOffset = [0, 0, 0];
  let disposed = false;

  const fallbackGlowTex = createRadialGlowDataTexture(THREE, [255, 224, 150, 255], false);
  const fallbackRingTex = createRadialGlowDataTexture(THREE, [255, 198, 102, 255], true);
  ownedTexs.push(fallbackGlowTex, fallbackRingTex);
  const texMap = {
    slashArc: fallbackRingTex,
    heavyCircle: fallbackRingTex,
    hitBurst: fallbackGlowTex,
    shockRing: fallbackRingTex,
    graceGlow: fallbackRingTex,
    dustCloud: fallbackGlowTex,
    sparkle: fallbackGlowTex,
  };
  let rockShardProto = null;

  // 1. 全谷飘浮金色余烬粒子（220 颗）
  const emberCount = 220;
  const emberGeo = new THREE.BufferGeometry();
  const emberPos = new Float32Array(emberCount * 3);
  const emberSeed = new Float32Array(emberCount);
  for (let i = 0; i < emberCount; i += 1) {
    const s1 = Math.sin(i * 12.9898) * 43758.5453;
    const s2 = Math.sin(i * 78.233 + 1.7) * 24634.6345;
    emberPos[i * 3] = ((s1 - Math.floor(s1)) * 2 - 1) * 44;
    emberPos[i * 3 + 1] = ((i * 0.37) % 1) * 26 + 0.6;
    emberPos[i * 3 + 2] = ((s2 - Math.floor(s2)) * 2 - 1) * 62 - 6;
    emberSeed[i] = (i * 0.6180339) % 1;
  }
  emberGeo.setAttribute('position', new THREE.BufferAttribute(emberPos, 3));
  ownedGeos.push(emberGeo);
  const emberMat = new THREE.PointsMaterial({
    color: 0xffd478, size: 0.42, map: fallbackGlowTex,
    transparent: true, opacity: 0.82, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  ownedMats.push(emberMat);
  const emberPoints = new THREE.Points(emberGeo, emberMat);
  emberPoints.frustumCulled = false;
  vfxRoot.add(emberPoints);

  // 2. 赐福篝火与火盆火焰 + 地面赐福金环
  const coneGeo = new THREE.ConeGeometry(0.32, 1.05, 7, 1, true);
  const ringPlaneGeo = new THREE.PlaneGeometry(2.6, 2.6);
  const slashGeo = new THREE.RingGeometry(1.15, 2.35, 24, 1, -Math.PI * 0.58, Math.PI * 1.16);
  const shardFallbackGeo = new THREE.DodecahedronGeometry(0.16, 0);
  ownedGeos.push(coneGeo, ringPlaneGeo, slashGeo, shardFallbackGeo);

  const graceRingMat = new THREE.MeshBasicMaterial({
    color: 0xffb84d, map: fallbackRingTex, transparent: true, opacity: 0.72,
    depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  });
  ownedMats.push(graceRingMat);
  const graceRingMesh = new THREE.Mesh(ringPlaneGeo, graceRingMat);
  graceRingMesh.rotation.x = -Math.PI * 0.5;
  graceRingMesh.position.set(bonfirePos[0], bonfirePos[1] + 0.06, bonfirePos[2]);
  vfxRoot.add(graceRingMesh);

  function addFireFlame(px, py, pz, scale = 1.0) {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffa438, map: fallbackGlowTex, transparent: true, opacity: 0.92,
      depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    });
    ownedMats.push(mat);
    const mesh = new THREE.Mesh(ringPlaneGeo, mat);
    mesh.position.set(px, py + 0.55 * scale, pz);
    mesh.scale.set(0.62 * scale, 1.05 * scale, 0.62 * scale);
    vfxRoot.add(mesh);
    flameNodes.push({ mesh, baseScale: scale, phase: flameNodes.length * 1.37 });
  }
  addFireFlame(bonfirePos[0], bonfirePos[1] + 0.32, bonfirePos[2], 1.15);
  for (let i = 0; i < brazierPositions.length; i += 1) {
    const bp = brazierPositions[i];
    addFireFlame(bp[0], bp[1] + 0.86, bp[2], 0.58);
  }

  async function loadCommercialVfx() {
    if (!commercialAvailable || !textureLoader) return;
    await Promise.all(Object.entries(VFX_TEX_URLS).map(async ([key, url]) => {
      try {
        const tex = await textureLoader.loadAsync(url);
        if (disposed) { tex.dispose(); return; }
        tex.colorSpace = THREE.SRGBColorSpace;
        ownedTexs.push(tex);
        texMap[key] = tex;
      } catch (err) {
        console.debug?.('[SoulsVfx] fallback tex:', key, err?.message || err);
      }
    }));
    emberMat.map = texMap.sparkle; emberMat.needsUpdate = true;
    graceRingMat.map = texMap.graceGlow; graceRingMat.needsUpdate = true;
    if (gltfLoader) {
      try {
        const shardGltf = await gltfLoader.loadAsync(ROCK_SHARD_URL);
        shardGltf.scene.traverse((c) => { if (c.isMesh && !rockShardProto) rockShardProto = c.geometry; });
      } catch (err) {
        console.debug?.('[SoulsVfx] fallback rock shard:', err?.message || err);
      }
    }
  }

  function spawnTransientMesh(geo, matOpts, life, updateFn) {
    const mat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, ...matOpts });
    const mesh = new THREE.Mesh(geo, mat);
    vfxRoot.add(mesh);
    activeFx.push({ mesh, mat, age: 0, life, updateFn });
    return mesh;
  }

  function spawnSlashArc({ pos, yaw = 0, radiusScale = 1.0, colorHex = 0xffe0a3, heavy = false, tilt = 0.22 }) {
    const m = spawnTransientMesh(
      slashGeo,
      { color: colorHex, map: heavy ? texMap.heavyCircle : texMap.slashArc, opacity: 0.92, blending: THREE.AdditiveBlending },
      heavy ? 0.32 : 0.22,
      (fx, t) => {
        fx.mesh.scale.setScalar(radiusScale * (0.82 + t * 0.42));
        fx.mesh.rotation.z += 0.16;
        fx.mat.opacity = 0.92 * (1 - t * t);
      }
    );
    m.position.set(pos[0], pos[1], pos[2]);
    m.rotation.set(-Math.PI * 0.5 + tilt, yaw, 0);
  }

  function spawnHitSparks({ pos, heavy = false, crimson = false }) {
    const burstColor = crimson ? 0xdc2626 : (heavy ? 0xffb748 : 0xffe29a);
    const m = spawnTransientMesh(
      ringPlaneGeo,
      { color: burstColor, map: texMap.hitBurst, opacity: 0.95, blending: THREE.AdditiveBlending },
      heavy ? 0.28 : 0.20,
      (fx, t) => {
        fx.mesh.scale.setScalar((heavy ? 1.15 : 0.72) * (0.45 + t * 1.15));
        fx.mat.opacity = (1 - t) * 0.95;
      }
    );
    m.position.set(pos[0], pos[1], pos[2]);
  }

  function spawnShockwave({ pos, maxScale = 4.6, colorHex = 0xffb84d }) {
    const ring = spawnTransientMesh(
      ringPlaneGeo,
      { color: colorHex, map: texMap.shockRing, opacity: 0.78, blending: THREE.AdditiveBlending },
      0.52,
      (fx, t) => {
        const s = 0.5 + t * maxScale;
        fx.mesh.scale.set(s, s, 1);
        fx.mat.opacity = 0.78 * (1 - t);
      }
    );
    ring.rotation.x = -Math.PI * 0.5;
    ring.position.set(pos[0], pos[1] + 0.08, pos[2]);

    const shardGeo = rockShardProto || shardFallbackGeo;
    for (let i = 0; i < 7; i += 1) {
      const ang = (i / 7) * Math.PI * 2 + 0.3;
      const vx = Math.cos(ang) * (3.2 + (i % 3) * 0.9);
      const vz = Math.sin(ang) * (3.2 + (i % 3) * 0.9);
      let vy = 4.2 + (i % 2) * 1.4;
      const shard = spawnTransientMesh(
        shardGeo,
        { color: 0x4b463f, opacity: 1.0, blending: THREE.NormalBlending },
        0.62,
        (fx, _t, dt) => {
          vy -= 14.5 * dt;
          fx.mesh.position.x += vx * dt;
          fx.mesh.position.y = Math.max(pos[1] + 0.05, fx.mesh.position.y + vy * dt);
          fx.mesh.position.z += vz * dt;
          fx.mesh.rotation.x += 5 * dt; fx.mesh.rotation.z += 4 * dt;
          fx.mat.opacity = 1 - fx.age / fx.life;
        }
      );
      shard.position.set(pos[0] + Math.cos(ang) * 0.6, pos[1] + 0.25, pos[2] + Math.sin(ang) * 0.6);
      shard.scale.setScalar(rockShardProto ? 0.42 : 1.0);
    }
  }

  function spawnDustPuff(pos) {
    const m = spawnTransientMesh(
      ringPlaneGeo,
      { color: 0x9b8f7a, map: texMap.dustCloud, opacity: 0.46, blending: THREE.NormalBlending },
      0.38,
      (fx, t) => {
        fx.mesh.scale.setScalar(0.48 + t * 0.95);
        fx.mesh.position.y += 0.012;
        fx.mat.opacity = 0.46 * (1 - t);
      }
    );
    m.rotation.x = -Math.PI * 0.5;
    m.position.set(pos[0], pos[1] + 0.12, pos[2]);
  }

  function triggerHitstop(sec = 0.06, shake = 0.22) {
    hitstopRemaining = Math.max(hitstopRemaining, sec);
    shakeTrauma = Math.min(1.0, shakeTrauma + shake);
  }

  function handleCombatEvent(ev, theme) {
    const acc = theme?.accents || {};
    if (ev.type === 'hero_swing') {
      audio.playSfx('whoosh', 0.36, 320);
      if (ev.pos) spawnSlashArc({ pos: ev.pos, yaw: ev.yaw || 0, radiusScale: ev.heavy ? 1.25 : 0.95, colorHex: ev.heavy ? acc.slashTintHeavy : acc.slashTintPrimary, heavy: Boolean(ev.heavy) });
    } else if (ev.type === 'boss_hit') {
      triggerHitstop(ev.isRiposte ? 0.11 : 0.06, ev.heavy ? 0.34 : 0.18);
      audio.playSfx(ev.isRiposte ? 'metal' : 'hit', 0.48, 160);
      spawnHitSparks({ pos: ev.pos, heavy: ev.heavy, crimson: false });
    } else if (ev.type === 'hero_hit') {
      triggerHitstop(0.06, 0.36);
      audio.playSfx('metal', 0.50, 130);
      spawnHitSparks({ pos: ev.pos, heavy: true, crimson: true });
    } else if (ev.type === 'hero_roll') {
      audio.playSfx('whoosh', 0.24, 240);
      spawnDustPuff(ev.pos);
    } else if (ev.type === 'hero_heal' || ev.type === 'bonfire_rest') {
      audio.playSfx('grace', 0.45, 520);
      spawnShockwave({ pos: ev.pos, maxScale: 1.8, colorHex: 0xffd278 });
      if (ev.type === 'bonfire_rest') audio.switchBgm('bgmExplore');
    } else if (ev.type === 'boss_aggro') {
      audio.switchBgm('bgmBoss');
    } else if (ev.type === 'boss_swing') {
      audio.playSfx('whoosh', 0.46, 150);
      spawnSlashArc({ pos: [ev.pos[0], ev.pos[1] + 1.85, ev.pos[2]], yaw: ev.yaw || 0, radiusScale: 2.05, colorHex: ev.phase === 2 ? acc.bossPhase2AuraColor : 0xffb347, heavy: true, tilt: 0.12 });
    } else if (ev.type === 'boss_slam' || ev.type === 'boss_phase2' || ev.type === 'boss_phase2_shockwave') {
      triggerHitstop(0.07, 0.48);
      audio.playSfx('slam', 0.56, 90);
      spawnShockwave({ pos: ev.pos, maxScale: ev.type === 'boss_slam' ? 4.8 : 5.6, colorHex: acc.bossPhase2AuraColor || 0xffbe45 });
    } else if (ev.type === 'boss_stagger') {
      triggerHitstop(0.08, 0.30);
      audio.playSfx('stagger', 0.52, 280);
      spawnShockwave({ pos: ev.pos, maxScale: 3.1, colorHex: 0xfff0a8 });
    } else if (ev.type === 'boss_felled') {
      triggerHitstop(0.12, 0.42);
      audio.playSfx('victory', 0.55, 440);
      audio.switchBgm('bgmExplore');
    }
  }

  function applyTheme(theme) {
    emberMat.color.set(theme.accents.emberColor);
    graceRingMat.color.set(theme.accents.bonfireLightColor);
  }

  function step(rawDt, camera = null) {
    let simDt = rawDt;
    if (hitstopRemaining > 0) {
      hitstopRemaining = Math.max(0, hitstopRemaining - rawDt);
      simDt = rawDt * 0.06;
    }
    if (shakeTrauma > 0.001) {
      shakeTime += rawDt * 42;
      const amp = shakeTrauma * shakeTrauma * 0.24;
      shakeOffset[0] = Math.sin(shakeTime * 1.1) * amp;
      shakeOffset[1] = Math.cos(shakeTime * 1.7) * amp * 0.75;
      shakeOffset[2] = Math.sin(shakeTime * 0.9) * amp * 0.5;
      shakeTrauma = Math.max(0, shakeTrauma - rawDt * 2.9);
    } else {
      shakeOffset[0] = 0; shakeOffset[1] = 0; shakeOffset[2] = 0;
    }

    const posAttr = emberGeo.attributes.position;
    const arr = posAttr.array;
    const now = performance.now() * 0.001;
    for (let i = 0; i < emberCount; i += 1) {
      const o = i * 3;
      arr[o] += Math.sin(now * 0.9 + emberSeed[i] * 6.28) * rawDt * 0.35;
      arr[o + 1] += (0.55 + emberSeed[i] * 0.65) * rawDt;
      if (arr[o + 1] > 27.0) arr[o + 1] = 0.5;
    }
    posAttr.needsUpdate = true;

    graceRingMesh.rotation.z += rawDt * 0.35;
    for (let i = 0; i < flameNodes.length; i += 1) {
      const f = flameNodes[i];
      const pulse = 1 + Math.sin(now * 9.5 + f.phase) * 0.14 + Math.cos(now * 15.2 + f.phase) * 0.08;
      f.mesh.scale.set(0.62 * f.baseScale * (0.94 + pulse * 0.06), 1.05 * f.baseScale * pulse, 0.62 * f.baseScale);
      if (camera) f.mesh.rotation.y = Math.atan2(camera.position.x - f.mesh.position.x, camera.position.z - f.mesh.position.z);
    }

    for (let i = activeFx.length - 1; i >= 0; i -= 1) {
      const fx = activeFx[i];
      fx.age += rawDt;
      if (fx.age >= fx.life) {
        vfxRoot.remove(fx.mesh);
        fx.mat.dispose();
        activeFx.splice(i, 1);
      } else {
        fx.updateFn(fx, fx.age / fx.life, rawDt);
      }
    }
    return { simDt, shakeOffset };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    audio.dispose();
    for (let i = 0; i < activeFx.length; i += 1) activeFx[i].mat.dispose();
    activeFx.length = 0;
    ownedGeos.forEach((g) => g.dispose());
    ownedMats.forEach((m) => m.dispose());
    ownedTexs.forEach((t) => t.dispose());
    scene.remove(vfxRoot);
  }

  return {
    loadCommercialVfx,
    ensureAudioUnlocked: audio.ensureAudioUnlocked,
    handleCombatEvent,
    spawnSlashArc,
    applyTheme,
    triggerHitstop,
    step,
    getBgmState: audio.getState,
    dispose,
  };
}
