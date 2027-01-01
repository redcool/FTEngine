// Water2FloatingBodiesDemo.js — v1120 FTWater 2.2 实景漂浮体（浮标/木箱/小船）、抛物落水与零 GC 涟漪/飞溅视觉挂载器（<=240L · 0 Emoji · 0 innerHTML · 0 裸 THREE）。
import { FT_WATER_BODY_PRESETS, evaluateWetnessPbrOverride } from '../../rendering/water/index.js';

const ARENA_BOUNDS = Object.freeze([-9.5, -12.0, 12.5, 8.8]);
const MAX_RIPPLE_MESHES = 18;
const MAX_DROPLETS = 48;

function buildBuoyMesh(web3d) {
  const grp = new web3d.Group();
  grp.name = '航海浮标 (Buoy)';
  const baseMat = new web3d.MeshStandardMaterial({ color: 0xd9483b, roughness: 0.42, metalness: 0.18 });
  const bandMat = new web3d.MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.36, metalness: 0.12 });
  const lampMat = new web3d.MeshStandardMaterial({ color: 0xffd166, emissive: 0xd97706, emissiveIntensity: 0.85, roughness: 0.2 });
  const hull = new web3d.Mesh(new web3d.CylinderGeometry(0.56, 0.44, 0.62, 16), baseMat);
  const stripe = new web3d.Mesh(new web3d.CylinderGeometry(0.42, 0.50, 0.28, 16), bandMat);
  stripe.position.y = 0.42;
  const mast = new web3d.Mesh(new web3d.CylinderGeometry(0.06, 0.09, 0.95, 10), bandMat);
  mast.position.y = 0.95;
  const lamp = new web3d.Mesh(new web3d.SphereGeometry(0.14, 12, 10), lampMat);
  lamp.position.y = 1.46;
  grp.add(hull, stripe, mast, lamp);
  return { group: grp, wetMat: baseMat, baseColor: [0.85, 0.28, 0.23], baseRoughness: 0.42 };
}

function buildCrateMesh(web3d, colorHex = 0xa97442) {
  const grp = new web3d.Group();
  grp.name = '漂浮木箱 (Crate)';
  const woodMat = new web3d.MeshStandardMaterial({ color: colorHex, roughness: 0.78, metalness: 0.06 });
  const trimMat = new web3d.MeshStandardMaterial({ color: 0x3f464e, roughness: 0.55, metalness: 0.45 });
  const box = new web3d.Mesh(new web3d.BoxGeometry(1.12, 0.78, 1.12), woodMat);
  const bandA = new web3d.Mesh(new web3d.BoxGeometry(1.16, 0.12, 1.16), trimMat);
  bandA.position.y = 0.24;
  const bandB = new web3d.Mesh(new web3d.BoxGeometry(1.16, 0.12, 1.16), trimMat);
  bandB.position.y = -0.24;
  grp.add(box, bandA, bandB);
  const c = new web3d.Color(colorHex);
  return { group: grp, wetMat: woodMat, baseColor: [c.r, c.g, c.b], baseRoughness: 0.78 };
}

function buildBoatMesh(web3d) {
  const grp = new web3d.Group();
  grp.name = '木质小船 (Skiff Boat)';
  const hullMat = new web3d.MeshStandardMaterial({ color: 0x8f5d38, roughness: 0.72, metalness: 0.08 });
  const deckMat = new web3d.MeshStandardMaterial({ color: 0xc9a374, roughness: 0.68, metalness: 0.05 });
  const trimMat = new web3d.MeshStandardMaterial({ color: 0x2f4858, roughness: 0.5, metalness: 0.2 });
  const hull = new web3d.Mesh(new web3d.BoxGeometry(1.48, 0.56, 3.1), hullMat);
  const bow = new web3d.Mesh(new web3d.ConeGeometry(0.76, 1.05, 4), hullMat);
  bow.rotation.x = Math.PI * 0.5; bow.rotation.y = Math.PI * 0.25; bow.position.set(0, 0.02, 2.02);
  const rail = new web3d.Mesh(new web3d.BoxGeometry(1.56, 0.12, 3.14), trimMat);
  rail.position.y = 0.30;
  const seatA = new web3d.Mesh(new web3d.BoxGeometry(1.32, 0.09, 0.34), deckMat);
  seatA.position.set(0, 0.18, 0.62);
  const seatB = new web3d.Mesh(new web3d.BoxGeometry(1.32, 0.09, 0.34), deckMat);
  seatB.position.set(0, 0.18, -0.62);
  grp.add(hull, bow, rail, seatA, seatB);
  return { group: grp, wetMat: hullMat, baseColor: [0.56, 0.36, 0.22], baseRoughness: 0.72 };
}

/** 创建 v1120 实景漂浮体（浮标/木箱/小船）、抛物落水与零 GC 涟漪/水花视觉挂载器。 */
export function createWater2FloatingBodiesDemo(web3d, scene, waterCtrl) {
  const root = new web3d.Group();
  root.name = 'FTWater22_FloatingBodiesAndEffects';
  scene?.add?.(root);

  const bodyEntries = [];
  let dropCount = 0, disposed = false;

  function addTrackedBody(id, kind, meshBuild, bodySpec) {
    waterCtrl.registerFloatingBody({ id, kind, bounds: ARENA_BOUNDS, ...bodySpec });
    meshBuild.group.userData.ftShowcaseMeta = { name: meshBuild.group.name, track: 'FTWater 2.2', kind: '多浮筒漂浮刚体', material: 'Wet-PBR' };
    root.add(meshBuild.group);
    const entry = { id, kind, ...meshBuild };
    bodyEntries.push(entry);
    return entry;
  }

  addTrackedBody('buoy_channel', FT_WATER_BODY_PRESETS.BUOY, buildBuoyMesh(web3d), { position: [-1.8, 0.25, 4.8] });
  addTrackedBody('crate_supply', FT_WATER_BODY_PRESETS.CRATE, buildCrateMesh(web3d, 0xa97442), { position: [-5.4, 0.22, -1.4] });
  addTrackedBody('boat_skiff', FT_WATER_BODY_PRESETS.BOAT, buildBoatMesh(web3d), { position: [5.4, 0.28, 4.6], rotation: [0, -0.45, 0] });

  // 零 GC 动态水面涟漪环池（消费 waterCtrl.getActiveRippleRings）
  const rippleGeo = new web3d.RingGeometry(0.76, 1.0, 28);
  rippleGeo.rotateX(-Math.PI * 0.5);
  const ripplePool = Array.from({ length: MAX_RIPPLE_MESHES }, () => {
    const mat = new web3d.MeshBasicMaterial({ color: 0xe6f8ff, transparent: true, opacity: 0, depthWrite: false, side: web3d.DoubleSide });
    const mesh = new web3d.Mesh(rippleGeo, mat);
    mesh.visible = false; mesh.renderOrder = 14;
    root.add(mesh);
    return { mesh, mat };
  });

  // 零 GC 抛物线飞溅水珠粒子池（消费 waterCtrl.consumeSplashEvents）
  const dropletGeo = new web3d.SphereGeometry(0.085, 6, 5);
  const dropletMat = new web3d.MeshBasicMaterial({ color: 0xecfbff, transparent: true, opacity: 0.88, depthWrite: false });
  const droplets = Array.from({ length: MAX_DROPLETS }, () => {
    const mesh = new web3d.Mesh(dropletGeo, dropletMat);
    mesh.visible = false; mesh.renderOrder = 15;
    root.add(mesh);
    return { mesh, active: false, vx: 0, vy: 0, vz: 0, age: 0, ttl: 0.65 };
  });
  let dropletCursor = 0;

  function spawnDroplets(ev) {
    const n = Math.max(4, Math.min(12, ev.dropletCount || 8));
    for (let i = 0; i < n; i += 1) {
      const d = droplets[dropletCursor];
      dropletCursor = (dropletCursor + 1) % MAX_DROPLETS;
      const ang = (i / n) * Math.PI * 2 + (dropCount * 0.37);
      const spd = (1.2 + (i % 3) * 0.55) * (ev.intensity || 1.0);
      d.active = true; d.age = 0; d.ttl = 0.55 + (i % 3) * 0.14;
      d.mesh.position.set(ev.x, ev.y + 0.08, ev.z);
      d.mesh.scale.setScalar(0.85 + (i % 3) * 0.28);
      d.mesh.visible = true;
      d.vx = Math.cos(ang) * spd + (ev.vx || 0) * 0.25;
      d.vy = (2.4 + (i % 4) * 0.55) * Math.min(1.8, ev.intensity || 1.0);
      d.vz = Math.sin(ang) * spd + (ev.vz || 0) * 0.25;
    }
  }

  let dropEntry = null;
  /** 一键抛物落水：向镜头中心水面抛入测试木箱，触发落水溅射涟漪、水珠与浮力回弹。 */
  function dropTestObject() {
    if (disposed) return null;
    dropCount += 1;
    const ox = -0.8 + ((dropCount % 3) - 1) * 1.45;
    const oz = 2.4 + ((dropCount % 2) - 0.5) * 1.6;
    if (!dropEntry) {
      dropEntry = addTrackedBody('drop_crate_live', FT_WATER_BODY_PRESETS.CRATE, buildCrateMesh(web3d, 0xc96a2b), {
        position: [ox, 4.6, oz], velocity: [0.55, -2.4, 0.25], mass: 58,
      });
    } else {
      const b = waterCtrl.waterInteractionPhysics.getFloatingBody('drop_crate_live');
      if (b) {
        b.position[0] = ox; b.position[1] = 4.6; b.position[2] = oz;
        b.velocity[0] = 0.55; b.velocity[1] = -2.4; b.velocity[2] = 0.25;
        b.angularVelocity[0] = 0.4; b.angularVelocity[2] = -0.35; b.wasInWater = false;
      }
    }
    if (!waterCtrl.isWaterPhysicsEnabled()) {
      waterCtrl.injectWaterImpulse(ox, oz, 1.35, 2.0, { waterY: 0.0, emitSplash: true, impactSpeed: 5.5 });
    }
    return { dropCount, x: ox, z: oz };
  }

  function update(dtSec = 1 / 60) {
    if (disposed) return;
    const dt = Math.max(0, Math.min(0.05, Number(dtSec) || 1 / 60));
    const ip = waterCtrl.waterInteractionPhysics;
    for (let i = 0; i < bodyEntries.length; i += 1) {
      const e = bodyEntries[i];
      const b = ip.getFloatingBody(e.id);
      if (!b) continue;
      e.group.position.set(b.position[0], b.position[1], b.position[2]);
      e.group.rotation.set(b.rotation[0], b.rotation[1], b.rotation[2]);
      if (e.wetMat) {
        const wet = evaluateWetnessPbrOverride({ baseAlbedo: e.baseColor, baseRoughness: e.baseRoughness, localHeightNorm: 0.15, wetHeight: b.wetHeight });
        e.wetMat.color.setRGB(wet.albedo[0], wet.albedo[1], wet.albedo[2]);
        e.wetMat.roughness = wet.roughness;
      }
    }

    const activeRings = waterCtrl.getActiveRippleRings();
    for (let i = 0; i < MAX_RIPPLE_MESHES; i += 1) {
      const slot = ripplePool[i];
      const ring = activeRings[i];
      if (ring && ring.alpha > 0.01) {
        slot.mesh.visible = true;
        slot.mesh.position.set(ring.x, ring.y + 0.05, ring.z);
        slot.mesh.scale.setScalar(ring.radius);
        slot.mat.opacity = Math.min(0.75, ring.alpha * 0.72);
      } else {
        slot.mesh.visible = false;
      }
    }

    const splashes = waterCtrl.consumeSplashEvents();
    if (waterCtrl.isInteractionEnabled()) {
      for (let i = 0; i < splashes.length; i += 1) spawnDroplets(splashes[i]);
    }
    for (let i = 0; i < MAX_DROPLETS; i += 1) {
      const d = droplets[i];
      if (!d.active) continue;
      d.age += dt;
      if (d.age >= d.ttl) { d.active = false; d.mesh.visible = false; continue; }
      d.vy -= 9.81 * dt;
      d.mesh.position.x += d.vx * dt;
      d.mesh.position.y += d.vy * dt;
      d.mesh.position.z += d.vz * dt;
      if (d.mesh.position.y < -0.15) { d.active = false; d.mesh.visible = false; }
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const e of bodyEntries) {
      waterCtrl.unregisterFloatingBody(e.id);
      e.group.traverse?.((obj) => { obj.geometry?.dispose?.(); obj.material?.dispose?.(); });
    }
    bodyEntries.length = 0;
    rippleGeo.dispose(); dropletGeo.dispose(); dropletMat.dispose();
    for (const r of ripplePool) r.mat.dispose();
    scene?.remove?.(root);
  }

  return { root, dropTestObject, update, getDropCount: () => dropCount, dispose };
}
