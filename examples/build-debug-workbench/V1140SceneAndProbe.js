// V1140SceneAndProbe.js — v1140 综合实战演练台 3D 目标设备场景与真实 FtRemoteDebugClient 探针装配子模块（<=240L，0 innerHTML）。

import * as THREE from 'three';
import { attachFtRemoteDebugClient } from '../../remote-debugger/index.js';

export function createV1140TargetDeviceScene({ canvas, getThermalPacing, setThermalPacing }) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: true,
  });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x070e1a);
  scene.fog = new THREE.FogExp2(0x070e1a, 0.022);

  const camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.1, 200);
  camera.position.set(0, 5.5, 13.5);
  camera.lookAt(0, 1.8, 0);

  const hemiLight = new THREE.HemisphereLight(0x7dd3fc, 0x1e293b, 1.0);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight(0xfff4e0, 1.8);
  sunLight.name = 'Sun_DirectionalLight';
  sunLight.position.set(8, 14, 9);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(1024, 1024);
  scene.add(sunLight);

  const corePointLight = new THREE.PointLight(0x38bdf8, 3.2, 18, 1.6);
  corePointLight.name = 'Core_PointLight';
  corePointLight.position.set(0, 2.4, 0);
  scene.add(corePointLight);

  const floor = new THREE.Mesh(
    new THREE.CylinderGeometry(11, 11.5, 0.4, 48),
    new THREE.MeshStandardMaterial({ color: 0x111c2e, roughness: 0.35, metalness: 0.65 })
  );
  floor.name = 'Beacon_Platform_Base';
  floor.position.y = -0.2;
  floor.receiveShadow = true;
  scene.add(floor);

  const grid = new THREE.GridHelper(20, 20, 0x38bdf8, 0x1e293b);
  grid.name = 'Calibration_Grid';
  grid.position.y = 0.01;
  scene.add(grid);

  const coreMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x0284c7,
    emissiveIntensity: 0.85,
    roughness: 0.18,
    metalness: 0.82,
  });
  const energyCore = new THREE.Mesh(new THREE.IcosahedronGeometry(1.25, 2), coreMat);
  energyCore.name = 'EnergyCore_Hub';
  energyCore.position.set(0, 2.4, 0);
  energyCore.castShadow = true;
  scene.add(energyCore);

  const ringMat = new THREE.MeshStandardMaterial({ color: 0x34d399, emissive: 0x059669, emissiveIntensity: 0.45, roughness: 0.25, metalness: 0.9 });
  const ringAlpha = new THREE.Mesh(new THREE.TorusGeometry(2.15, 0.08, 16, 64), ringMat);
  ringAlpha.name = 'Orbital_Ring_Alpha';
  ringAlpha.position.set(0, 2.4, 0);
  ringAlpha.castShadow = true;
  scene.add(ringAlpha);

  const ringBeta = new THREE.Mesh(new THREE.TorusGeometry(2.75, 0.06, 16, 64), ringMat);
  ringBeta.name = 'Orbital_Ring_Beta';
  ringBeta.position.set(0, 2.4, 0);
  ringBeta.rotation.x = Math.PI / 3;
  scene.add(ringBeta);

  const monoliths = [];
  const pillarGeo = new THREE.BoxGeometry(0.9, 3.4, 0.9);
  for (let i = 0; i < 4; i += 1) {
    const angle = (i * Math.PI) / 2 + Math.PI / 4;
    const mat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.4, metalness: 0.72 });
    const mesh = new THREE.Mesh(pillarGeo, mat);
    mesh.name = `Relay_Monolith_0${i + 1}`;
    mesh.position.set(Math.cos(angle) * 5.2, 1.7, Math.sin(angle) * 5.2);
    mesh.lookAt(0, 1.7, 0);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
    monoliths.push(mesh);
  }

  const pickTargets = [energyCore, ringAlpha, ringBeta, floor, ...monoliths];
  const nodeRegistry = new Map([
    ['EnergyCore_Hub', energyCore],
    ['Orbital_Ring_Alpha', ringAlpha],
    ['Orbital_Ring_Beta', ringBeta],
    ['Beacon_Platform_Base', floor],
    ...monoliths.map((m) => [m.name, m]),
  ]);

  const liveParams = {
    bloomIntensity: 0.85,
    sunIntensity: 1.8,
    giGain: 1.0,
    shadowsEnabled: true,
    spinSpeed: 1.0,
  };
  let lastFps = 60;
  let lastFrameMs = 16.6;
  let elapsed = 0;

  function stepFrame(dt) {
    const clampedDt = Math.min(0.1, Math.max(0.0005, dt || 0.016));
    elapsed += clampedDt * liveParams.spinSpeed;
    lastFrameMs = clampedDt * 1000;
    lastFps = 1 / clampedDt;

    energyCore.rotation.y = elapsed * 0.9;
    energyCore.rotation.x = Math.sin(elapsed * 0.7) * 0.35;
    energyCore.position.y = 2.4 + Math.sin(elapsed * 1.8) * 0.22;
    ringAlpha.rotation.x = elapsed * 1.1;
    ringAlpha.rotation.y = elapsed * 0.6;
    ringBeta.rotation.z = -elapsed * 0.85;
    renderer.render(scene, camera);
  }

  function buildHierarchySnapshot() {
    const nodes = [{ id: 'SceneRoot', name: 'V1140_TargetDevice_World', type: 'Scene', depth: 0, visible: true }];
    for (const [id, obj] of nodeRegistry.entries()) {
      nodes.push({
        id,
        name: id,
        type: 'FtGameObject',
        depth: 1,
        visible: obj.visible,
        position: obj.position.toArray().map((n) => Number(n.toFixed(2))),
      });
    }
    return {
      nodes,
      soaPools: [
        { name: 'TransformSoA', count: nodes.length },
        { name: 'FtMeshRenderer', count: pickTargets.length },
        { name: 'FtLight', count: 3 },
      ],
    };
  }

  function applyPatch(args = {}) {
    const { key, value } = args;
    if (key === 'thermalPacing' && typeof setThermalPacing === 'function') {
      setThermalPacing(String(value));
    } else if (key === 'bloomIntensity') {
      liveParams.bloomIntensity = Math.max(0, Math.min(3, Number(value) || 0));
      coreMat.emissiveIntensity = liveParams.bloomIntensity;
      ringMat.emissiveIntensity = liveParams.bloomIntensity * 0.55;
      corePointLight.intensity = 1.6 + liveParams.bloomIntensity * 2.0;
    } else if (key === 'sunIntensity') {
      liveParams.sunIntensity = Math.max(0, Math.min(6, Number(value) || 1.8));
      sunLight.intensity = liveParams.sunIntensity;
    } else if (key === 'giGain') {
      liveParams.giGain = Math.max(0, Math.min(3, Number(value) || 1));
      hemiLight.intensity = liveParams.giGain;
    } else if (key === 'shadowsEnabled') {
      liveParams.shadowsEnabled = Boolean(value);
      renderer.shadowMap.enabled = liveParams.shadowsEnabled;
      sunLight.castShadow = liveParams.shadowsEnabled;
    } else if (key === 'spinSpeed') {
      liveParams.spinSpeed = Math.max(0, Math.min(5, Number(value) ?? 1));
    }
    return { ...liveParams, thermalPacing: getThermalPacing?.() || 'vsync_60' };
  }

  const gl = renderer.getContext();
  const dbgExt = gl?.getExtension?.('WEBGL_debug_renderer_info');
  const gpuRenderer = (dbgExt && gl.getParameter(dbgExt.UNMASKED_RENDERER_WEBGL)) || 'WebGL2 Target GPU';

  const debugClient = attachFtRemoteDebugClient({
    appName: 'FTEngine v1140 Target',
    deviceName: window.location.search.includes('deviceOnly=1') ? 'Remote_Sim_Device_Window' : 'Local_Viewport_Target',
    sceneName: 'v1140-build-and-remote-debugger-demo.html',
    gpuRenderer,
    canvas,
    metricsIntervalMs: 450,
    getMetrics: (out) => {
      const info = renderer.info;
      out.fps = Number(lastFps.toFixed(1));
      out.frameMs = Number(lastFrameMs.toFixed(2));
      out.drawCalls = info.render.calls || 8;
      out.triangles = info.render.triangles || 2400;
      out.vramMb = Number(((info.memory.geometries * 0.18 + info.memory.textures * 1.4) + 12.4).toFixed(2));
      out.thermalPacing = getThermalPacing?.() || 'vsync_60';
      out.perPassMs = { shadow: liveParams.shadowsEnabled ? 0.42 : 0.0, forwardPbr: 1.15, postToneMap: 0.24 };
      return out;
    },
    getHierarchy: buildHierarchySnapshot,
    onHierarchyAction: (action, args) => {
      if (action === 'set_node_visible' && nodeRegistry.has(args?.nodeId)) {
        nodeRegistry.get(args.nodeId).visible = Boolean(args.visible);
        return { nodeId: args.nodeId, visible: Boolean(args.visible) };
      }
      return null;
    },
    applyConfigPatch: applyPatch,
    onConsoleCommand: (cmd) => {
      if (cmd === 'help') return '可用远程命令: help | stats | scene.info | spin.toggle';
      if (cmd === 'stats') return `FPS=${lastFps.toFixed(1)}, DC=${renderer.info.render.calls}, Tris=${renderer.info.render.triangles}`;
      if (cmd === 'spin.toggle') { liveParams.spinSpeed = liveParams.spinSpeed > 0 ? 0 : 1; return `spinSpeed=${liveParams.spinSpeed}`; }
      return `Executed "${cmd}" on ${nodeRegistry.size} active scene objects`;
    },
    captureCanvas: ({ quality = 0.8 } = {}) => ({
      imageDataUrl: canvas.toDataURL('image/jpeg', quality),
      rhi: { backend: 'WebGL2', gpuRenderer, geometries: renderer.info.memory.geometries, programs: renderer.info.programs?.length || 0 },
    }),
  });

  return {
    THREE,
    renderer,
    scene,
    camera,
    pickTargets,
    debugClient,
    liveParams,
    stepFrame,
    dispose() {
      debugClient.dispose();
      renderer.dispose();
    },
  };
}
